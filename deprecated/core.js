/**
 * @fileoverview Implements the Tier 0 browser-local substrate for reactive state, pub/sub messaging, URL routing, persistent storage, and compact share-link encoding.
 * Its key responsibilities include exposing a lazy VanJS state proxy, an `EventTarget` bus with microtask-batched/debounced `db:changed` table-tag coalescing, content-addressed OPFS asset storage with footprint/quota telemetry, a cached IndexedDB outbox queue, and deflate-raw Base64URL/QR codecs.
 * Upon initialization, it hydrates session defaults from `localStorage` and `location.search`, applies any saved `ui_theme` to `document.documentElement.style.colorScheme`, and mutates browser history via `history.replaceState` during navigation.
 */
import van from "van";
import encodeQR from "qr";

const opfsDir = async (sub) => {
  const r = await navigator.storage.getDirectory();
  return sub ? r.getDirectoryHandle(sub, { create: true }) : r;
};

export const opfsWrite = async (name, data, sub) => {
  const w = await (await (await opfsDir(sub)).getFileHandle(name, { create: true })).createWritable();
  await w.write(data); await w.close();
};

export const toB64u = (d) => {
  const b = d instanceof Uint8Array ? d : new TextEncoder().encode(d);
  return b.toBase64
    ? b.toBase64({ alphabet: "base64url", omitPadding: true })
    : btoa(Array.from(b, (c) => String.fromCharCode(c)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromB64u = (s) => Uint8Array.fromBase64
  ? Uint8Array.fromBase64(s, { alphabet: "base64url" })
  : Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

const pipe = (d, S) => new Response(new Blob([d]).stream().pipeThrough(new S("deflate-raw")));

const addTags = (set, v) => {
  if (!v) return false;
  if (typeof v === "string") return v === "*" ? "wild" : (set.add(v), true);
  if (Array.isArray(v) || v instanceof Set) {
    let n = 0;
    for (const x of v) {
      if (x === "*") return "wild";
      if (typeof x === "string" && x) { set.add(x); n++; }
    }
    return n > 0;
  }
  return false;
};

export const createOutbox = (appId) => {
  let dbp;
  return async (row) => {
    const d = await (dbp ??= new Promise((ok, no) => {
      const q = indexedDB.open(`${appId}-k`, 1);
      q.onupgradeneeded = () => q.result.createObjectStore("outbox", { keyPath: "id" });
      q.onsuccess = () => ok(q.result);
      q.onerror = () => (dbp = null, no(q.error));
    }));
    const { promise, resolve, reject } = Promise.withResolvers();
    const tx = d.transaction("outbox", "readwrite");
    tx.objectStore("outbox").put(row);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    return promise;
  };
};

export const createCore = (app) => {
  const ls = localStorage, bus = new EventTarget(), ac = new AbortController();
  const pending = new Map(), watchedTables = new Set();
  const state = new Proxy({}, { get: (t, k) => typeof k === "symbol" ? t[k] : (t[k] ??= van.state(null)) });
  Object.entries({
    appId: app.appId, outboxCount: 0,
    activeView: new URLSearchParams(location.search).get("v"),
    roomId: ls.getItem("pair_room") || app.room,
    secret: ls.getItem("pair_secret") || app.secret
  }).forEach(([k, v]) => (state[k].val = v));
  if (ls.getItem("ui_theme")) document.documentElement.style.colorScheme = ls.getItem("ui_theme");

  const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));

  const flushType = (key) => {
    const entry = pending.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(key);
    if (key === "db:changed") {
      const tags = entry.tags, wild = entry.wildcard, arr = wild ? null : [...tags];
      const has = wild ? () => true : (t) => Array.isArray(t) ? t.some((x) => tags.has(x)) : tags.has(t);
      const payload = {
        ...(entry.extra || {}),
        table: arr?.length === 1 ? arr[0] : null,
        tables: arr,
        tags: arr,
        all: wild,
        has
      };
      emit("db:changed", payload);
      for (const t of (wild ? watchedTables : tags)) {
        if (watchedTables.has(t)) emit(`db:changed:${t}`, payload);
      }
    } else {
      emit(key, entry.detail);
    }
  };

  const flush = (type) => {
    if (type) flushType(type.startsWith("db:changed:") ? "db:changed" : type);
    else for (const k of [...pending.keys()]) flushType(k);
  };

  const emitDebounced = (type, detail, ms = 0) => {
    if (ac.signal.aborted) return;
    const scoped = type.startsWith("db:changed:") ? type.slice(11) : null;
    const key = scoped ? "db:changed" : type;
    let entry = pending.get(key);
    if (!entry) {
      entry = { tags: new Set(), wildcard: false, extra: null, detail: undefined, timer: null, micro: false };
      pending.set(key, entry);
    }
    if (key === "db:changed") {
      if (scoped) {
        if (scoped === "*") entry.wildcard = true;
        else entry.tags.add(scoped);
        if (detail && typeof detail === "object" && !Array.isArray(detail) && !(detail instanceof Set)) {
          for (const [k, v] of Object.entries(detail)) {
            if (k !== "table" && k !== "tables" && k !== "tag" && k !== "tags" && k !== "all") (entry.extra ??= {})[k] = v;
          }
        }
      } else if (detail == null) {
        entry.wildcard = true;
      } else if (typeof detail === "string" || Array.isArray(detail) || detail instanceof Set) {
        const r = addTags(entry.tags, detail);
        if (!r || r === "wild") entry.wildcard = true;
      } else if (typeof detail === "object") {
        let found = false, wild = Boolean(detail.all);
        for (const k of ["table", "tables", "tag", "tags"]) {
          if (k in detail) {
            const r = addTags(entry.tags, detail[k]);
            if (r === "wild") wild = true;
            else if (r) found = true;
          }
        }
        if (wild || !found) entry.wildcard = true;
        for (const [k, v] of Object.entries(detail)) {
          if (k !== "table" && k !== "tables" && k !== "tag" && k !== "tags" && k !== "all") (entry.extra ??= {})[k] = v;
        }
      } else {
        entry.wildcard = true;
      }
    } else {
      entry.detail = detail;
    }

    if (ms > 0) {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => flushType(key), ms);
    } else if (!entry.timer && !entry.micro) {
      entry.micro = true;
      queueMicrotask(() => {
        entry.micro = false;
        if (pending.get(key) === entry && !entry.timer) flushType(key);
      });
    }
  };

  const on = (type, tagsOrFn, maybeFn) => {
    if (type.startsWith("db:changed:")) watchedTables.add(type.slice(11));
    const fn = typeof tagsOrFn === "function" ? tagsOrFn : maybeFn;
    const filter = typeof tagsOrFn === "function" || tagsOrFn == null
      ? null
      : new Set(Array.isArray(tagsOrFn) ? tagsOrFn : [tagsOrFn]);
    const h = (e) => {
      const d = e.detail;
      if (filter && d && !d.all) {
        const list = d.tables || d.tags || (d.table ? [d.table] : null);
        if (list && !list.some((t) => filter.has(t))) return;
      }
      fn(d);
    };
    bus.addEventListener(type, h, { signal: ac.signal });
    return () => bus.removeEventListener(type, h);
  };

  emit.debounced = emitDebounced;
  emit.flush = flush;
  emitDebounced.flush = flush;
  Object.assign(bus, { emit, emitDebounced, flush, on });

  const toast = (m, t, o) => window.ot?.toast?.(m, t, o);
  const navigate = (v) => {
    state.activeView.val = v;
    const u = new URL(location.href); v ? u.searchParams.set("v", v) : u.searchParams.delete("v");
    history.replaceState(null, "", u.pathname + u.search + u.hash);
    emit("nav:change", { viewId: v });
  };

  const assets = {
    put: async (blob) => {
      const buf = await blob.arrayBuffer(), b = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
      const hash = b.toHex ? b.toHex() : [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
      await opfsWrite(hash, buf, "assets"); return hash;
    },
    get: async (hash) => (await (await opfsDir("assets")).getFileHandle(hash)).getFile(),
    usage: async () => {
      const walk = async (dir) => {
        let bytes = 0, files = 0;
        for await (const h of dir.values()) {
          if (h.kind === "file") {
            try { bytes += (await h.getFile()).size; files++; } catch {}
          } else if (h.kind === "directory") {
            const s = await walk(h);
            bytes += s.bytes; files += s.files;
          }
        }
        return { bytes, files };
      };
      const scanOpfs = async () => {
        let opfsBytes = 0, assetsBytes = 0, count = 0, files = 0;
        try {
          if (!navigator.storage?.getDirectory) return { opfsBytes, assetsBytes, count, files };
          const root = await opfsDir();
          for await (const [name, h] of root.entries()) {
            if (h.kind === "file") {
              try { opfsBytes += (await h.getFile()).size; files++; } catch {}
            } else if (h.kind === "directory") {
              const s = await walk(h);
              opfsBytes += s.bytes; files += s.files;
              if (name === "assets") { assetsBytes = s.bytes; count = s.files; }
            }
          }
        } catch {}
        return { opfsBytes, assetsBytes, count, files };
      };
      const [{ opfsBytes, assetsBytes, count, files }, est, persisted] = await Promise.all([
        scanOpfs(),
        (async () => { try { return (await navigator.storage?.estimate?.()) || {}; } catch { return {}; } })(),
        (async () => { try { return Boolean(await navigator.storage?.persisted?.()); } catch { return false; } })()
      ]);
      const quota = Number(est.quota) || 0;
      const usage = Math.max(Number(est.usage) || 0, opfsBytes);
      const available = quota > usage ? quota - usage : 0;
      const ratio = quota > 0 ? Math.min(1, usage / quota) : 0;
      return {
        bytes: opfsBytes,
        used: opfsBytes,
        opfsBytes,
        assetsBytes,
        usage,
        quota,
        available,
        free: available,
        count,
        files,
        ratio,
        percent: ratio * 100,
        persisted
      };
    }
  };

  const share = {
    packLink: async (obj) => `${location.origin}${location.pathname}#join=${toB64u(new Uint8Array(await pipe(JSON.stringify(obj), CompressionStream).arrayBuffer()))}`,
    unpackLink: async (h = location.hash) => { const m = h.match(/join=([^&]+)/); return m ? JSON.parse(await pipe(fromB64u(m[1]), DecompressionStream).text()) : null; },
    qrSvg: (txt) => encodeQR(txt, "svg")
  };

  const dispose = () => {
    for (const entry of pending.values()) clearTimeout(entry.timer);
    pending.clear();
    watchedTables.clear();
    ac.abort();
  };

  return { bus, state, emit, emitDebounced, on, toast, navigate, assets, share, dispose };
};
