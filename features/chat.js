/**
 * @fileoverview Defines the `chat` cartridge, providing a VanJS-powered "Cohort Chat" tab for sending and viewing cohort-scoped messages.
 * Hidden from the default solo-athlete dock unless an active cohort (`state.cohortId`) is joined or the Social pack is enabled.
 * Supports cursor-based pagination ("Load older messages") beyond the initial 50-message page and tracks an unread badge count on the dock entry when active.
 */
export default ({ van, tags: { div, form, input, button, ul, li, b, small }, db, mesh, state, on, registry }) => {
  const PAGE_SIZE = 50;
  const msgs = van.state([]);
  const hasMore = van.state(false);
  const loadingOlder = van.state(false);
  const unread = van.state(0);
  const text = input({ placeholder: "Encrypted cohort message...", required: true });

  let disposed = false;
  let metaReady = false;
  let lastReadTs = 0;
  let loadSeq = 0;
  let rootEl = null;
  const cleanups = [];

  const reactive = (fn) => Object.defineProperty(() => fn(), "val", { get: fn });
  const myAuthor = () => state.myPub?.val || "me";
  const currentScope = () => state.cohortId?.val || "cohort-1";

  const hasSocialPack = () => {
    const packs = state.packs?.val ?? state.enabledPacks?.val ?? registry?.packs?.val;
    if (Array.isArray(packs)) return packs.includes("social");
    if (packs instanceof Set) return packs.has("social");
    if (packs && typeof packs === "object") return Boolean(packs.social);
    return Boolean(
      state.socialPack?.val ||
      state.socialEnabled?.val ||
      registry?.has?.("social") ||
      registry?.isEnabled?.("social")
    );
  };

  const isDockVisible = van.derive(() => Boolean(state.cohortId?.val) || hasSocialPack());

  const isViewingChat = () => {
    const active = state.activeTab?.val ?? state.tab?.val ?? state.route?.val;
    if (active !== undefined && active !== null) return active === "chat";
    return Boolean(rootEl?.isConnected);
  };

  const execSql = async (sql, params = []) => {
    if (typeof db.run === "function") return db.run(sql, params);
    if (typeof db.exec === "function") return params.length ? db.exec(sql, params) : db.exec(sql);
    return db.query(sql, params);
  };

  const ensureMetaTable = async () => {
    if (metaReady) return;
    try {
      await execSql(
        "CREATE TABLE IF NOT EXISTS chat_read_state (scope TEXT PRIMARY KEY, last_read_ts INTEGER NOT NULL DEFAULT 0)"
      );
      metaReady = true;
    } catch {
      // Fall back to in-memory read cursor if schema creation is restricted.
    }
  };

  const readCursor = async (scope) => {
    await ensureMetaTable();
    try {
      const rows = await db.query("SELECT last_read_ts FROM chat_read_state WHERE scope = ?", [scope]);
      return Number(rows?.[0]?.last_read_ts ?? 0);
    } catch {
      return lastReadTs;
    }
  };

  const writeCursor = async (scope, ts) => {
    const nextTs = Math.max(lastReadTs, Number(ts) || 0);
    lastReadTs = nextTs;
    await ensureMetaTable();
    try {
      await execSql(
        "INSERT INTO chat_read_state (scope, last_read_ts) VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET last_read_ts = MAX(chat_read_state.last_read_ts, excluded.last_read_ts)",
        [scope, nextTs]
      );
    } catch {
      // Retain in-memory cursor if read-state persistence is unavailable.
    }
  };

  const sortDesc = (list) =>
    list.sort((a, b) => (Number(b.ts) - Number(a.ts)) || (String(b.id) > String(a.id) ? 1 : String(b.id) < String(a.id) ? -1 : 0));

  const parseText = (payload) => {
    if (payload && typeof payload === "object") return payload.text ?? "";
    try {
      return JSON.parse(payload)?.text ?? "";
    } catch {
      return String(payload ?? "");
    }
  };

  const refreshUnread = async (scope = currentScope()) => {
    if (disposed) return;
    if (!isDockVisible.val || isViewingChat()) {
      unread.val = 0;
      return;
    }
    try {
      const rows = await db.query(
        "SELECT COUNT(*) AS count FROM events WHERE kind = 'msg' AND scope = ? AND ts > ? AND author != ?",
        [scope, lastReadTs, myAuthor()]
      );
      if (disposed || scope !== currentScope()) return;
      unread.val = Number(rows?.[0]?.count ?? rows?.[0]?.["COUNT(*)"] ?? 0);
    } catch {
      // Ignore transient query errors.
    }
  };

  const markRead = async (ts) => {
    if (disposed || !isDockVisible.val) return;
    const scope = currentScope();
    const latestMsgTs = Number(msgs.val[0]?.ts ?? 0);
    const targetTs = Math.max(lastReadTs, latestMsgTs, Number(ts) || 0, Date.now());
    unread.val = 0;
    await writeCursor(scope, targetTs);
  };

  const loadInitial = async (scope = currentScope(), seq = ++loadSeq) => {
    const rows = await db.query(
      "SELECT * FROM events WHERE kind = 'msg' AND scope = ? ORDER BY ts DESC, id DESC LIMIT ?",
      [scope, PAGE_SIZE + 1]
    );
    if (disposed || seq !== loadSeq || scope !== currentScope()) return;
    hasMore.val = rows.length > PAGE_SIZE;
    msgs.val = rows.slice(0, PAGE_SIZE);
  };

  const refreshLatest = async (scope = currentScope()) => {
    if (disposed || scope !== currentScope()) return;
    if (!msgs.val.length) {
      await loadInitial(scope);
      return;
    }
    const rows = await db.query(
      "SELECT * FROM events WHERE kind = 'msg' AND scope = ? ORDER BY ts DESC, id DESC LIMIT ?",
      [scope, PAGE_SIZE]
    );
    if (disposed || scope !== currentScope()) return;
    const byId = new Map(msgs.val.map((m) => [m.id, m]));
    for (const row of rows) byId.set(row.id, row);
    msgs.val = sortDesc(Array.from(byId.values()));
  };

  const loadOlder = async () => {
    if (disposed || loadingOlder.val || !hasMore.val || !msgs.val.length) return;
    const scope = currentScope();
    const oldest = msgs.val[msgs.val.length - 1];
    loadingOlder.val = true;
    try {
      const rows = await db.query(
        "SELECT * FROM events WHERE kind = 'msg' AND scope = ? AND (ts < ? OR (ts = ? AND id < ?)) ORDER BY ts DESC, id DESC LIMIT ?",
        [scope, oldest.ts, oldest.ts, oldest.id, PAGE_SIZE + 1]
      );
      if (disposed || scope !== currentScope()) return;
      hasMore.val = rows.length > PAGE_SIZE;
      const page = rows.slice(0, PAGE_SIZE);
      const seen = new Set(msgs.val.map((m) => m.id));
      const older = page.filter((m) => !seen.has(m.id));
      if (older.length) msgs.val = [...msgs.val, ...older];
    } finally {
      if (!disposed) loadingOlder.val = false;
    }
  };

  const syncScope = async () => {
    if (disposed) return;
    const seq = ++loadSeq;
    const scope = currentScope();
    if (!isDockVisible.val) {
      unread.val = 0;
      return;
    }
    lastReadTs = await readCursor(scope);
    if (disposed || seq !== loadSeq) return;
    await loadInitial(scope, seq);
    if (disposed || seq !== loadSeq) return;
    if (isViewingChat()) {
      await markRead();
    } else {
      await refreshUnread(scope);
    }
  };

  let lastScope = null;
  let lastVisible = null;
  van.derive(() => {
    if (disposed) return;
    const visible = isDockVisible.val;
    const scope = currentScope();
    if (visible !== lastVisible || scope !== lastScope) {
      lastVisible = visible;
      lastScope = scope;
      queueMicrotask(() => {
        if (disposed) return;
        msgs.val = [];
        hasMore.val = false;
        lastReadTs = 0;
        syncScope();
      });
    }
  });

  van.derive(() => {
    if (disposed) return;
    if (isDockVisible.val && isViewingChat()) {
      queueMicrotask(() => {
        if (!disposed && isDockVisible.val && isViewingChat()) markRead();
      });
    }
  });

  const addListener = (event, handler) => {
    if (typeof on !== "function") return;
    const off = on(event, handler);
    if (typeof off === "function") cleanups.push(off);
  };

  addListener("mesh:event", async (e) => {
    if (disposed || !e || e.kind !== "msg") return;
    const scope = currentScope();
    if (e.scope && e.scope !== scope) return;
    if (!isDockVisible.val) return;
    await refreshLatest(scope);
    if (disposed) return;
    if (isViewingChat()) {
      await markRead(e.ts);
    } else {
      await refreshUnread(scope);
    }
  });

  addListener("navigate", (target) => {
    if (disposed) return;
    const id = typeof target === "string" ? target : target?.tab ?? target?.id ?? target?.route;
    if (id === "chat" && isDockVisible.val) markRead();
  });

  const send = async (ev) => {
    ev.preventDefault();
    const body = text.value.trim();
    if (!body || disposed) return;
    const ts = Date.now();
    await mesh.publish({
      id: crypto.randomUUID(),
      scope: currentScope(),
      kind: "msg",
      author: myAuthor(),
      ref: null,
      prev_hash: null,
      payload: { text: body },
      ts,
      sig: "local-sig"
    });
    text.value = "";
    await refreshLatest();
    await markRead(ts);
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    rootEl = null;
    while (cleanups.length) {
      const fn = cleanups.pop();
      try {
        fn();
      } catch {
        // Ignore cleanup errors.
      }
    }
  };

  return {
    id: "chat",
    tab: {
      label: "Cohort Chat",
      visible: reactive(() => isDockVisible.val),
      badge: reactive(() => (isDockVisible.val && unread.val > 0 ? unread.val : null)),
      view: () => {
        if (isDockVisible.val) queueMicrotask(() => markRead());
        rootEl = div(
          form({ onsubmit: send, style: "display:flex;gap:.5rem" }, text, button({ type: "submit" }, "Send")),
          () =>
            msgs.val.length
              ? div(
                  ul(msgs.val.map((m) => li(b(String(m.author || "").slice(0, 6)), ": ", parseText(m.payload)))),
                  hasMore.val
                    ? button(
                        {
                          type: "button",
                          disabled: () => loadingOlder.val,
                          onclick: loadOlder,
                          style: "margin-top:.5rem"
                        },
                        () => (loadingOlder.val ? "Loading..." : "Load older messages")
                      )
                    : null
                )
              : small("No messages yet.")
        );
        return rootEl;
      }
    },
    dispose
  };
};
