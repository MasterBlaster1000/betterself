/**
 * @fileoverview Implements the `kernel-sync` cartridge to manage offline
 * IndexedDB outbox flushing with exponential backoff, dead-letter quarantining,
 * coalesced `db:changed` batch emissions, and URL hash payload ingestion for
 * the application kernel. When a `phoneId` session is active, queued SQL write
 * batches are drained into `db.batch()`; repeated failures back off
 * exponentially before transitioning poison batches into a dead-letter state
 * surfaced via the Vault drawer badge instead of looping every 15 seconds.
 * Multi-statement and rapid back-to-back outbox flushes coalesce affected
 * table/domain tags into a single `db:changed` event array emission so
 * unrelated cartridges avoid simultaneous SQLite re-queries on reconnect.
 */
export default ({ van, tags, db, state: s, emit, on, toast }) => {
  const POLL_MS = 15000;
  const BASE_BACKOFF_MS = 15000;
  const MAX_BACKOFF_MS = 300000;
  const MAX_ATTEMPTS = 4;
  const COALESCE_MS = 50;
  const SQL_TARGET_RE =
    /\b(?:(DO\s+)?UPDATE(?:\s+OR\s+\w+)?\s+(?!SET\b)|(?:INSERT(?:\s+OR\s+\w+)?|REPLACE)\s+INTO\s+|DELETE\s+FROM\s+|(?:CREATE|ALTER|DROP)\s+TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?\s+)(?:[\w"`[\]]+\.)?["`[]?([a-zA-Z_][\w-]*)["`\]]?/gi;

  const mkState = (v) => (van?.state ? van.state(v) : { val: v });
  s.outboxCount ??= mkState(0);
  s.deadLetterCount ??= mkState(0);
  s.deadLetters ??= mkState([]);

  const deadBadge = van?.derive
    ? van.derive(() => (s.deadLetterCount.val > 0 ? String(s.deadLetterCount.val) : ""))
    : mkState("");

  const idb = (fn, rw) =>
    new Promise((res, rej) => {
      const q = indexedDB.open(`${s.appId?.val || "zero-cloud-pocket"}-k`, 1);
      q.onupgradeneeded = () => q.result.createObjectStore("outbox", { keyPath: "id" });
      q.onerror = () => rej(q.error);
      q.onsuccess = () => {
        const conn = q.result;
        const tx = conn.transaction("outbox", rw ? "readwrite" : "readonly");
        const r = fn(tx.objectStore("outbox"));
        tx.oncomplete = () => {
          conn?.close?.();
          res(r?.result);
        };
        tx.onerror = () => {
          conn?.close?.();
          rej(tx.error);
        };
      };
    });

  const b64 = (v) =>
    Uint8Array.from(atob(v.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const unzip = (b) =>
    new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).json();
  const clean = () => history.replaceState(null, "", location.pathname + location.search);

  const meta = new Map();
  const pendingChanges = new Map();
  const badges = [];
  let pendingTotal = 0;
  let busy = 0;
  let rerun = 0;
  let pendingReset = 0;
  let selfEmit = 0;
  let disposed = 0;
  let retryTimer = null;
  let emitTimer = null;
  let mo = null;
  let domQueued = 0;

  const extractTags = (row) => {
    if (Array.isArray(row?.tags) && row.tags.length) return row.tags.map(String);
    if (row?.tag && row.tag !== "*") return [String(row.tag)];
    if (row?.table) return [String(row.table)];
    const sql = String(row?.sql || "");
    const found = new Set();
    for (const m of sql.matchAll(SQL_TARGET_RE)) {
      if (!m[1] && m[2]) found.add(m[2].toLowerCase());
    }
    return found.size ? [...found] : ["*"];
  };

  const makeEl = (tag, props, text) => {
    if (tags?.[tag]) return tags[tag](props, text);
    const el = document.createElement(tag);
    Object.entries(props).forEach(([k, v]) => {
      if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "style") el.style.cssText = v;
      else el.setAttribute(k, v);
    });
    el.textContent = text;
    return el;
  };

  const renderVaultBadges = (deadRows = s.deadLetters.val || []) => {
    if (typeof document === "undefined" || disposed) return;
    const count = deadRows.length;
    const lastErr = deadRows[count - 1]?.lastError || "Repeated db.batch() failure";

    if (!count) {
      mo?.disconnect();
      mo = null;
      badges.forEach((el) => {
        el.style.display = "none";
        el.textContent = "";
      });
      return;
    }

    const trigger =
      document.querySelector(
        '#vault-btn, [data-vault-btn], [data-drawer="vault"], [data-target*="vault" i], button[aria-controls*="vault" i], button[aria-label*="vault" i], .vault-btn'
      ) ||
      [...document.querySelectorAll("header button, nav button, button")].find(
        (b) =>
          !b.hasAttribute("data-zcp-dl") &&
          /\bvault\b/i.test(`${b.textContent || ""} ${b.title || ""} ${b.getAttribute("aria-label") || ""}`)
      );

    if (trigger) {
      let pill = trigger.querySelector('[data-zcp-dl="trigger"]');
      if (!pill) {
        pill = makeEl(
          "span",
          {
            "data-zcp-dl": "trigger",
            class: "badge vault-dead-badge",
            style:
              "display:inline-flex;align-items:center;justify-content:center;margin-left:6px;padding:1px 6px;border-radius:999px;background:#dc2626;color:#fff;font-size:11px;font-weight:700;line-height:1.3;"
          },
          String(count)
        );
        trigger.appendChild(pill);
        badges.push(pill);
      }
      pill.textContent = String(count);
      pill.title = `${count} dead-lettered SQL write(s): ${lastErr}`;
      pill.style.display = "inline-flex";
    }

    const syncBtn = [...document.querySelectorAll("button, [role='button']")].find(
      (b) => !b.hasAttribute("data-zcp-dl") && b.textContent?.includes("Sync Outbox")
    );
    const drawer =
      document.querySelector(
        '#vault-drawer, .vault-drawer, [data-vault-drawer], [data-drawer-panel="vault"], aside[id*="vault" i], dialog[id*="vault" i], div[id*="vault" i][class*="drawer" i]'
      ) || syncBtn?.closest("aside, dialog, [class*='drawer' i], [id*='drawer' i], section, div");

    if (drawer) {
      let chip = drawer.querySelector('[data-zcp-dl="drawer"]');
      if (!chip) {
        const onActivate = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (ev.shiftKey) clearDead();
          else retryDead();
        };
        chip = makeEl(
          "span",
          {
            "data-zcp-dl": "drawer",
            role: "button",
            tabindex: "0",
            class: "badge vault-dead-action",
            style:
              "display:inline-flex;align-items:center;gap:4px;margin:4px 0 4px 6px;padding:2px 8px;border-radius:999px;background:#dc2626;color:#fff;font-size:11px;font-weight:700;cursor:pointer;",
            onclick: onActivate,
            onkeydown: (ev) => {
              if (ev.key === "Enter" || ev.key === " ") onActivate(ev);
            }
          },
          ""
        );
        if (syncBtn?.parentNode) syncBtn.after(chip);
        else drawer.prepend(chip);
        badges.push(chip);
      }
      chip.textContent = `⚠ ${count} Dead-Letter`;
      chip.title = `${lastErr} — Click to retry dead-lettered batch, Shift+Click to dismiss`;
      chip.style.display = "inline-flex";
    }

    if ((!trigger || !drawer) && !mo && document.body && typeof MutationObserver !== "undefined") {
      mo = new MutationObserver(() => {
        if (domQueued || disposed) return;
        domQueued = 1;
        queueMicrotask(() => {
          domQueued = 0;
          renderVaultBadges();
        });
      });
      mo.observe(document.body, { childList: true, subtree: true });
    } else if (trigger && drawer && mo) {
      mo.disconnect();
      mo = null;
    }
  };

  const setDead = (deadRows) => {
    s.deadLetters.val = deadRows;
    s.deadLetterCount.val = deadRows.length;
    if (!van?.derive) deadBadge.val = deadRows.length > 0 ? String(deadRows.length) : "";
    renderVaultBadges(deadRows);
  };

  const hydrateRows = (raw) =>
    (raw || []).map((r) => {
      const id = r?.id ?? crypto.randomUUID();
      const m = meta.get(id);
      return m ? { ...r, id, ...m } : { ...r, id };
    });

  const sync = async () => {
    if (disposed) return;
    const rows = hydrateRows(
      await idb((o) => (typeof o.getAll === "function" ? o.getAll() : o.count())).catch(() => [])
    );
    if (Array.isArray(rows)) {
      const dead = rows.filter((r) => r.dead);
      s.outboxCount.val = rows.length - dead.length;
      setDead(dead);
    }
  };

  const flushDbChanged = () => {
    emitTimer = null;
    if (disposed || !pendingChanges.size) return;
    if (busy) {
      emitTimer = setTimeout(flushDbChanged, COALESCE_MS);
      return;
    }
    const events = [...pendingChanges.values()].map(({ tag, flushed, ids }) => ({
      tag,
      table: tag,
      flushed,
      ids: [...ids]
    }));
    const total = pendingTotal;
    pendingChanges.clear();
    pendingTotal = 0;
    selfEmit = 1;
    try {
      emit("db:changed", events);
    } finally {
      selfEmit = 0;
    }
    toast?.(`Flushed ${total} write(s)`, "Synced", { variant: "success" });
  };

  const queueDbChanged = (flushedRows) => {
    for (const r of flushedRows) {
      pendingTotal++;
      for (const tag of extractTags(r)) {
        let entry = pendingChanges.get(tag);
        if (!entry) pendingChanges.set(tag, (entry = { tag, flushed: 0, ids: new Set() }));
        entry.flushed++;
        if (r.id != null) entry.ids.add(r.id);
      }
    }
    clearTimeout(emitTimer);
    emitTimer = setTimeout(flushDbChanged, COALESCE_MS);
  };

  const scheduleRetry = (delayMs) => {
    clearTimeout(retryTimer);
    retryTimer = null;
    if (disposed || delayMs <= 0) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!disposed && s.phoneId?.val) drain();
    }, delayMs);
  };

  const drainOnce = async (resetBackoff) => {
    const rows = hydrateRows(await idb((o) => o.getAll()).catch(() => []));
    const dead = rows.filter((r) => r.dead);
    const live = rows.filter((r) => !r.dead);
    s.outboxCount.val = live.length;
    setDead(dead);

    if (!live.length) {
      clearTimeout(retryTimer);
      retryTimer = null;
      return;
    }

    const now = Date.now();
    if (!resetBackoff) {
      const waitUntil = live.reduce((max, r) => Math.max(max, r.nextAt || 0), 0);
      if (waitUntil > now) {
        scheduleRetry(waitUntil - now);
        return;
      }
    }

    try {
      await db.batch(live.map(({ sql, params }) => ({ sql, params })));
      clearTimeout(retryTimer);
      retryTimer = null;
      live.forEach((r) => meta.delete(r.id));
      await idb((o) => live.forEach((i) => o.delete(i.id)), 1);
      if (!disposed) {
        queueDbChanged(live);
        await sync();
      }
    } catch (e) {
      const errMsg = e?.message || String(e);
      const failedAt = Date.now();
      const newlyDead = [];
      let maxDelay = 0;

      const updated = live.map((r) => {
        const attempts = (r.attempts || 0) + 1;
        if (attempts >= MAX_ATTEMPTS) {
          const patch = { attempts, dead: 1, nextAt: 0, lastError: errMsg, failedAt };
          meta.set(r.id, patch);
          const item = { ...r, ...patch };
          newlyDead.push(item);
          return item;
        }
        const delay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempts);
        if (delay > maxDelay) maxDelay = delay;
        const patch = { attempts, dead: 0, nextAt: failedAt + delay, lastError: errMsg, failedAt };
        meta.set(r.id, patch);
        return { ...r, ...patch };
      });

      await idb((o) => {
        if (typeof o.put === "function") updated.forEach((u) => o.put(u));
      }, 1).catch(() => {});

      if (disposed) return;

      const allDead = [...dead, ...newlyDead];
      s.outboxCount.val = live.length - newlyDead.length;
      setDead(allDead);

      if (newlyDead.length) {
        emit("outbox:deadletter", {
          count: allDead.length,
          added: newlyDead.length,
          error: errMsg,
          ids: newlyDead.map((r) => r.id)
        });
        toast?.(
          `Quarantined ${newlyDead.length} failed write(s) after ${MAX_ATTEMPTS} attempts: ${errMsg}`,
          "Dead-Lettered",
          { variant: "error" }
        );
      }

      if (maxDelay > 0) {
        scheduleRetry(maxDelay);
        if (!newlyDead.length) {
          toast?.(`${errMsg} (retry in ${Math.round(maxDelay / 1000)}s)`, "Sync Deferred", {
            variant: "warning"
          });
        }
      } else {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    }
  };

  const drain = async (opts = {}) => {
    if (disposed) return;
    if (opts?.resetBackoff) pendingReset = 1;
    if (!s.phoneId?.val) return sync();
    if (busy) {
      rerun = 1;
      return;
    }
    busy = 1;
    try {
      do {
        rerun = 0;
        const reset = pendingReset;
        pendingReset = 0;
        await drainOnce(reset);
      } while (rerun && !disposed && s.phoneId?.val);
    } finally {
      busy = 0;
    }
  };

  const retryDead = async () => {
    if (disposed) return;
    const rows = hydrateRows(await idb((o) => o.getAll()).catch(() => []));
    const dead = rows.filter((r) => r.dead);
    if (!dead.length) return drain({ resetBackoff: true });
    const revived = dead.map(({ dead: _d, attempts: _a, nextAt: _n, lastError: _e, failedAt: _f, ...rest }) => {
      meta.delete(rest.id);
      return { ...rest, attempts: 0, dead: 0, nextAt: 0 };
    });
    await idb((o) => {
      if (typeof o.put === "function") revived.forEach((r) => o.put(r));
    }, 1).catch(() => {});
    await sync();
    return drain({ resetBackoff: true });
  };

  const clearDead = async () => {
    if (disposed) return;
    const rows = hydrateRows(await idb((o) => o.getAll()).catch(() => []));
    const dead = rows.filter((r) => r.dead);
    dead.forEach((r) => meta.delete(r.id));
    if (dead.length) {
      await idb((o) => dead.forEach((i) => o.delete(i.id)), 1).catch(() => {});
    }
    await sync();
  };

  const onHash = async () => {
    const h = location.hash;
    const r = h.match(/rpc_res=([^&]+)/)?.[1];
    const j = h.match(/join=([^&]+)/)?.[1];
    if (r) {
      try {
        const { id, res, err } = await new Response(b64(r)).json();
        clean();
        emit(`bounce:${id}`, { res, err });
        if (!err) toast?.("Vault updated", "Synced", { variant: "success" });
      } catch {}
    } else if (j) {
      try {
        const join = await unzip(b64(j));
        clean();
        s.pendingJoin.val = join;
        emit("share:join", join);
      } catch {}
    }
  };

  const onNet = () => {
    emit("mesh:reconnect");
    return drain({ resetBackoff: true });
  };

  const evs = [
    ["hashchange", onHash],
    ["online", onNet]
  ];
  evs.forEach((e) => addEventListener(...e));

  const timer = setInterval(() => {
    if (!busy) s.phoneId?.val ? drain() : sync();
  }, POLL_MS);

  const offs = [
    on("outbox:flush", () => drain()),
    on("outbox:retry-dead", retryDead),
    on("outbox:clear-dead", clearDead),
    on("db:changed", () => {
      if (!selfEmit) sync();
    })
  ];

  sync();
  onHash();

  return {
    id: "kernel-sync",
    badge: deadBadge,
    action: { label: "Sync Outbox", icon: "↻", badge: deadBadge, run: onNet },
    dispose: () => {
      disposed = 1;
      clearInterval(timer);
      clearTimeout(retryTimer);
      clearTimeout(emitTimer);
      mo?.disconnect();
      mo = null;
      badges.splice(0).forEach((el) => el.remove());
      offs.forEach((f) => f?.());
      evs.forEach((e) => removeEventListener(...e));
    }
  };
};
