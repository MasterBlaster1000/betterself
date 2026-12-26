/**
 * @fileoverview Provides the Tier 1 encrypted peer-to-peer transport layer, native companion RPC proxy, and offline-tolerant SQLite/event bridge built on Trystero.
 * It routes `native` plugin calls over WebRTC requests to a connected companion phone (falling back to `pocket://` deep links on mobile), caches query results in IndexedDB alongside the outbox, and diverts offline writes into the IndexedDB outbox.
 * Initializing this module immediately joins the configured Trystero room, subscribes to `mesh:reconnect`, requests persistent storage to mirror incoming SQLite snapshots to OPFS with explicit `mesh:sync-progress` states, and dispatches live connection events and toasts.
 */
import { joinRoom } from "trystero";
import { createOutbox, opfsWrite, toB64u } from "./core.js";

const isMobile = /iPhone|iPad|Android/i.test(navigator.userAgent);
const CACHE_STORE = "queries";
const MEM_LIMIT = 64;

const createQueryCache = (appId) => {
  const dbName = `${appId}:query-cache`;
  const mem = new Map();
  let dbHandle = null;
  let dbPromise = null;
  let closed = false;

  const memSet = (k, v) => {
    if (mem.has(k)) mem.delete(k);
    else if (mem.size >= MEM_LIMIT) mem.delete(mem.keys().next().value);
    mem.set(k, v);
  };

  const openDb = () => {
    if (closed || typeof indexedDB === "undefined") return Promise.resolve(null);
    if (dbHandle) return Promise.resolve(dbHandle);
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => {
          const idb = req.result;
          if (!idb.objectStoreNames.contains(CACHE_STORE)) idb.createObjectStore(CACHE_STORE);
        };
        req.onsuccess = () => {
          const idb = req.result;
          if (closed) {
            idb.close();
            dbPromise = null;
            resolve(null);
            return;
          }
          dbHandle = idb;
          idb.onversionchange = () => {
            idb.close();
            if (dbHandle === idb) dbHandle = null;
            dbPromise = null;
          };
          idb.onclose = () => {
            if (dbHandle === idb) dbHandle = null;
            dbPromise = null;
          };
          resolve(idb);
        };
        req.onerror = () => {
          console.warn("Query cache IDB unavailable:", req.error);
          dbPromise = null;
          resolve(null);
        };
        req.onblocked = () => {
          dbPromise = null;
          resolve(null);
        };
      } catch (e) {
        console.warn("Query cache IDB open failed:", e);
        dbPromise = null;
        resolve(null);
      }
    });
    return dbPromise;
  };

  const runTx = async (mode, op, retried = false) => {
    const idb = await openDb();
    if (!idb) return undefined;
    try {
      return await new Promise((resolve, reject) => {
        const tx = idb.transaction(CACHE_STORE, mode);
        const req = op(tx.objectStore(CACHE_STORE));
        let result;
        if (req) req.onsuccess = () => { result = req.result; };
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error || req?.error);
        tx.onabort = () => reject(tx.error || new Error("Query cache transaction aborted"));
      });
    } catch (e) {
      if (!retried && e?.name === "InvalidStateError") {
        dbHandle = null;
        dbPromise = null;
        return runTx(mode, op, true);
      }
      throw e;
    }
  };

  const put = async (key, rows) => {
    let wroteIdb = false;
    try {
      await runTx("readwrite", (store) => store.put(rows, key));
      wroteIdb = Boolean(dbHandle);
    } catch (e) {
      if (e?.name === "DataCloneError") {
        try {
          const cloned = JSON.parse(JSON.stringify(rows));
          await runTx("readwrite", (store) => store.put(cloned, key));
          wroteIdb = Boolean(dbHandle);
        } catch (inner) {
          console.warn("Query cache clone write fallback:", inner);
        }
      } else {
        console.warn("Query cache write fallback:", e);
      }
    }
    if (!wroteIdb) memSet(key, rows);
    else mem.delete(key);
    try { localStorage.removeItem(key); } catch {}
  };

  const get = async (key) => {
    try {
      const cached = await runTx("readonly", (store) => store.get(key));
      if (cached !== undefined) return cached;
    } catch (e) {
      console.warn("Query cache read fallback:", e);
    }
    if (mem.has(key)) return mem.get(key);
    try {
      const legacy = localStorage.getItem(key);
      if (legacy !== null) {
        const parsed = JSON.parse(legacy);
        put(key, parsed);
        return parsed;
      }
    } catch {
      try { localStorage.removeItem(key); } catch {}
    }
    return [];
  };

  const migrateLegacy = async () => {
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k?.startsWith("rc:")) keys.push(k);
      }
      for (const k of keys) {
        if (closed) break;
        try {
          const raw = localStorage.getItem(k);
          if (raw !== null) await put(k, JSON.parse(raw));
          else localStorage.removeItem(k);
        } catch {
          try { localStorage.removeItem(k); } catch {}
        }
      }
    } catch {}
  };

  const close = () => {
    closed = true;
    mem.clear();
    if (dbHandle) {
      try { dbHandle.close(); } catch {}
      dbHandle = null;
    }
    dbPromise = null;
  };

  return { get, put, migrateLegacy, close };
};

export const createMesh = (app, { state, emit, on, toast }) => {
  const idbPut = createOutbox(app.appId);
  const queryCache = createQueryCache(app.appId);
  let room = null;
  let rpc = null;
  let meshSend = null;
  let activeSync = null;
  let roomUnsubs = [];
  let connectSeq = 0;
  let disposed = false;

  queryCache.migrateLegacy();

  const emitSyncProgress = (syncState, details = {}) => {
    const rawProgress = Number.isFinite(details.progress) ? details.progress : 0;
    const progress = Math.max(0, Math.min(1, rawProgress > 1 ? rawProgress / 100 : rawProgress));
    const pct = details.pct ?? Math.round(progress * 100);
    const total = details.total ?? 0;
    const loaded = details.loaded ?? (total > 0 ? Math.round(progress * total) : 0);
    const active = syncState === "receiving" || syncState === "writing";
    const done = syncState === "complete";
    const payload = {
      state: syncState,
      status: syncState,
      phase: syncState,
      progress,
      pct,
      percent: pct,
      loaded,
      bytesReceived: loaded,
      total,
      byteLength: total,
      rev: String(details.rev ?? ""),
      source: details.source || "snap.sqlite",
      file: details.file || "vault.sqlite",
      persisted: Boolean(details.persisted),
      active,
      done,
      error: details.error || null,
      ts: Date.now()
    };
    if (state.syncProgress && typeof state.syncProgress === "object" && "val" in state.syncProgress) {
      state.syncProgress.val = payload;
    }
    emit("mesh:sync-progress", payload);
    return payload;
  };

  const trackUnsub = (fn) => {
    if (typeof fn === "function") roomUnsubs.push(fn);
  };

  const clearRoomListeners = () => {
    while (roomUnsubs.length) {
      const off = roomUnsubs.pop();
      try { off(); } catch {}
    }
    rpc = null;
    meshSend = null;
  };

  const failActiveSync = (reason) => {
    if (!activeSync) return;
    const cur = activeSync;
    activeSync = null;
    emitSyncProgress("error", {
      progress: cur.progress,
      loaded: cur.loaded,
      total: cur.total,
      rev: cur.rev,
      source: cur.source,
      error: reason
    });
  };

  const connect = async () => {
    if (disposed) return;
    const seq = ++connectSeq;
    try {
      clearRoomListeners();
      failActiveSync("Mesh reconnecting");
      const prev = room;
      room = null;
      state.phoneId.val = null;
      await prev?.leave();
      if (disposed || seq !== connectSeq) return;

      const nextRoom = joinRoom({ appId: app.appId, password: state.secret.val }, state.roomId.val);
      room = nextRoom;

      trackUnsub(nextRoom.onError?.((e) => console.warn("Trystero:", e)));
      trackUnsub(nextRoom.onPeerJoin(({ peerId }) => {
        if (disposed || room !== nextRoom) return;
        state.phoneId.val = peerId;
        emit("outbox:flush");
        toast("Pocket Vault connected", "P2P Live", { variant: "success" });
      }));
      trackUnsub(nextRoom.onPeerLeave(({ peerId }) => {
        if (state.phoneId.val === peerId) {
          state.phoneId.val = null;
          failActiveSync("Companion phone disconnected");
          toast("Phone offline — Outbox active", "Offline", { variant: "warning" });
        }
      }));

      rpc = nextRoom.makeAction("rpc", { kind: "request" });
      trackUnsub(nextRoom.makeAction("db:changed").onMessage((i) => emit("db:changed", i)));

      const snap = nextRoom.makeAction("db:snapshot");
      trackUnsub(snap.onReceive?.(({ byteLength, metadata, signal } = {}) => {
        const syncId = crypto.randomUUID();
        const total = byteLength ?? metadata?.byteLength ?? 0;
        const rev = String(metadata?.rev ?? "");
        const source = metadata?.name || "snap.sqlite";
        activeSync = { id: syncId, total, loaded: 0, progress: 0, rev, source };
        emitSyncProgress("receiving", { progress: 0, loaded: 0, total, rev, source });

        signal?.addEventListener?.("abort", () => {
          if (activeSync?.id === syncId) failActiveSync("Snapshot transfer aborted");
        }, { once: true });

        return true;
      }));

      trackUnsub(snap.onReceiveProgress?.((progress, { metadata } = {}) => {
        const raw = Number.isFinite(progress) ? progress : 0;
        const ratio = Math.max(0, Math.min(1, raw > 1 ? raw / 100 : raw));
        const total = activeSync?.total || metadata?.byteLength || 0;
        const loaded = total > 0 ? Math.round(ratio * total) : 0;
        const rev = String(metadata?.rev ?? activeSync?.rev ?? "");
        const source = metadata?.name || activeSync?.source || "snap.sqlite";
        if (activeSync) {
          activeSync.progress = ratio;
          activeSync.loaded = loaded;
          activeSync.total = total;
          activeSync.rev = rev;
        } else {
          activeSync = { id: crypto.randomUUID(), total, loaded, progress: ratio, rev, source };
        }
        emitSyncProgress("receiving", { progress: ratio, loaded, total, rev, source });
      }));

      trackUnsub(snap.onMessage(async (bytes, { metadata } = {}) => {
        const total = bytes?.byteLength ?? bytes?.length ?? activeSync?.total ?? 0;
        const rev = String(metadata?.rev ?? activeSync?.rev ?? "");
        const source = metadata?.name || activeSync?.source || "snap.sqlite";

        if (!activeSync) {
          activeSync = { id: crypto.randomUUID(), total, loaded: 0, progress: 0, rev, source };
          emitSyncProgress("receiving", { progress: 0, loaded: 0, total, rev, source });
        }

        const syncId = activeSync.id;
        activeSync.progress = 1;
        activeSync.loaded = total;
        activeSync.total = total;
        emitSyncProgress("writing", { progress: 1, loaded: total, total, rev, source });

        try {
          const persisted = Boolean(await navigator.storage?.persist?.());
          await opfsWrite("vault.sqlite", bytes);
          try { localStorage.setItem("mirror_rev", rev); } catch (e) { console.warn("mirror_rev storage:", e); }
          if (state.mirrorRev && typeof state.mirrorRev === "object" && "val" in state.mirrorRev) {
            state.mirrorRev.val = rev;
          }
          if (activeSync?.id === syncId) activeSync = null;
          emitSyncProgress("complete", { progress: 1, loaded: total, total, rev, source, persisted });
        } catch (err) {
          if (activeSync?.id === syncId) activeSync = null;
          console.warn("OPFS snapshot mirror failed:", err);
          emitSyncProgress("error", {
            progress: 1,
            loaded: total,
            total,
            rev,
            source,
            error: err?.message || String(err)
          });
        }
      }));

      const ch = nextRoom.makeAction("mesh:event");
      meshSend = ch.send;
      trackUnsub(ch.onMessage((ev) => emit("mesh:event", ev)));
    } catch (e) {
      console.warn("Mesh offline:", e);
    }
  };

  const offReconnect = on("mesh:reconnect", connect);
  connect();

  const native = new Proxy({}, {
    get: (_, plugin) => new Proxy({}, {
      get: (_, method) => async (args = {}) => {
        if (state.phoneId.val && rpc) {
          return rpc.request({ plugin, method, args }, { target: state.phoneId.val, timeoutMs: 15000 });
        }
        if (isMobile) {
          location.href = `pocket://rpc?req=${toB64u(JSON.stringify({ id: crypto.randomUUID(), plugin, method, args }))}&cb=${encodeURIComponent(location.origin + location.pathname + location.search)}`;
          return { bounced: true };
        }
        throw new Error("Companion phone offline");
      }
    })
  });

  const db = {
    query: async (sql, params = []) => {
      const k = `rc:${sql}:${JSON.stringify(params)}`;
      if (!state.phoneId.val) return queryCache.get(k);
      const rows = await native.db.query({ sql, params });
      if (!rows?.bounced) await queryCache.put(k, rows);
      return rows;
    },
    run: async (sql, params = [], tag = "*") => state.phoneId.val
      ? native.db.run({ sql, params, tag })
      : (await idbPut({ id: crypto.randomUUID(), sql, params }), state.outboxCount.val++, emit("db:changed", { tag, queued: true }), { queued: true }),
    batch: (statements, tag = "*") => native.db.batch({ statements, tag })
  };

  const mesh = {
    publish: async (ev) => {
      await db.run(
        "INSERT OR IGNORE INTO events VALUES (?,?,?,?,?,?,?,?,?)",
        [ev.id, ev.scope, ev.kind, ev.author, ev.ref, ev.prev_hash, JSON.stringify(ev.payload), ev.ts, ev.sig],
        ev.kind
      );
      meshSend?.(ev);
      emit("mesh:event", ev);
    }
  };

  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    connectSeq++;
    try { offReconnect?.(); } catch {}
    clearRoomListeners();
    failActiveSync("Mesh disposed");
    state.phoneId.val = null;
    const prev = room;
    room = null;
    try { await prev?.leave(); } catch {}
    queryCache.close();
  };

  return { id: "mesh", native, db, mesh, dispose };
};
