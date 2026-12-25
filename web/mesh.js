/**
 * @fileoverview Provides the Tier 1 encrypted peer-to-peer transport layer, native companion RPC proxy, and offline-tolerant SQLite/event bridge built on Trystero.
 * It routes `native` plugin calls over WebRTC requests to a connected companion phone (falling back to `pocket://` deep links on mobile), caches query results in `localStorage`, and diverts offline writes into the IndexedDB outbox.
 * Initializing this module immediately joins the configured Trystero room, subscribes to `mesh:reconnect`, requests persistent storage to mirror incoming SQLite snapshots to OPFS, and dispatches live connection events and toasts.
 */
import { joinRoom } from "trystero";
import { createOutbox, opfsWrite, toB64u } from "./core.js";

const isMobile = /iPhone|iPad|Android/i.test(navigator.userAgent);

export const createMesh = (app, { state, emit, on, toast }) => {
  const idbPut = createOutbox(app.appId);
  let room, rpc, meshSend;

  const connect = async () => {
    try {
      await room?.leave(); state.phoneId.val = null;
      room = joinRoom({ appId: app.appId, password: state.secret.val }, state.roomId.val);
      room.onError?.((e) => console.warn("Trystero:", e));
      room.onPeerJoin(({ peerId }) => { state.phoneId.val = peerId; emit("outbox:flush"); toast("Pocket Vault connected", "P2P Live", { variant: "success" }); });
      room.onPeerLeave(({ peerId }) => { if (state.phoneId.val === peerId) { state.phoneId.val = null; toast("Phone offline — Outbox active", "Offline", { variant: "warning" }); } });
      rpc = room.makeAction("rpc", { kind: "request" });
      room.makeAction("db:changed").onMessage((i) => emit("db:changed", i));
      room.makeAction("db:snapshot").onMessage(async (bytes, { metadata } = {}) => {
        await navigator.storage?.persist?.();
        await opfsWrite("vault.sqlite", bytes);
        localStorage.setItem("mirror_rev", String(metadata?.rev ?? ""));
      });
      const ch = room.makeAction("mesh:event"); meshSend = ch.send; ch.onMessage((ev) => emit("mesh:event", ev));
    } catch (e) { console.warn("Mesh offline:", e); }
  };
  on("mesh:reconnect", connect); connect();

  const native = new Proxy({}, {
    get: (_, plugin) => new Proxy({}, {
      get: (_, method) => async (args = {}) => {
        if (state.phoneId.val) return rpc.request({ plugin, method, args }, { target: state.phoneId.val, timeoutMs: 15000 });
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
      if (!state.phoneId.val) return JSON.parse(localStorage.getItem(k) || "[]");
      const rows = await native.db.query({ sql, params });
      localStorage.setItem(k, JSON.stringify(rows)); return rows;
    },
    run: async (sql, params = [], tag = "*") => state.phoneId.val
      ? native.db.run({ sql, params, tag })
      : (await idbPut({ id: crypto.randomUUID(), sql, params }), state.outboxCount.val++, emit("db:changed", { tag, queued: true }), { queued: true }),
    batch: (statements, tag = "*") => native.db.batch({ statements, tag })
  };

  const mesh = {
    publish: async (ev) => {
      await db.run("INSERT OR IGNORE INTO events VALUES (?,?,?,?,?,?,?,?,?)", [ev.id, ev.scope, ev.kind, ev.author, ev.ref, ev.prev_hash, JSON.stringify(ev.payload), ev.ts, ev.sig], ev.kind);
      meshSend?.(ev); emit("mesh:event", ev);
    }
  };

  return { native, db, mesh };
};
