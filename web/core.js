/**
 * @fileoverview Implements the Tier 0 browser-local substrate for reactive state, pub/sub messaging, URL routing, persistent storage, and compact share-link encoding.
 * Its key responsibilities include exposing a lazy VanJS state proxy, an `EventTarget` bus, content-addressed OPFS asset storage, a cached IndexedDB outbox queue, and deflate-raw Base64URL/QR codecs.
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
  const ls = localStorage, bus = new EventTarget();
  const state = new Proxy({}, { get: (t, k) => typeof k === "symbol" ? t[k] : (t[k] ??= van.state(null)) });
  Object.entries({
    appId: app.appId, outboxCount: 0,
    activeView: new URLSearchParams(location.search).get("v"),
    roomId: ls.getItem("pair_room") || app.room,
    secret: ls.getItem("pair_secret") || app.secret
  }).forEach(([k, v]) => (state[k].val = v));
  if (ls.getItem("ui_theme")) document.documentElement.style.colorScheme = ls.getItem("ui_theme");

  const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));
  const on = (type, fn) => { const h = (e) => fn(e.detail); bus.addEventListener(type, h); return () => bus.removeEventListener(type, h); };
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
    get: async (hash) => (await (await opfsDir("assets")).getFileHandle(hash)).getFile()
  };
  const share = {
    packLink: async (obj) => `${location.origin}${location.pathname}#join=${toB64u(new Uint8Array(await pipe(JSON.stringify(obj), CompressionStream).arrayBuffer()))}`,
    unpackLink: async (h = location.hash) => { const m = h.match(/join=([^&]+)/); return m ? JSON.parse(await pipe(fromB64u(m[1]), DecompressionStream).text()) : null; },
    qrSvg: (txt) => encodeQR(txt, "svg")
  };
  return { state, emit, on, toast, navigate, assets, share };
};
