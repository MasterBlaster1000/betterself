/**
 * @fileoverview Microkernel substrate, multi-facet cartridge loader, dock shell,
 * UI layer, P2P mesh transport, offline SQLite outbox sync, and 5-channel Smart Notification
 * Delivery & Adaptive JITAI Action Relay router.
 *
 * - Boots the application from the declarative JSON manifest inside `#app`, applies `document.title`
 *   and `localStorage.ui_theme` (`colorScheme`), ingests `?view=`, `?act=`, and `#share=` URL payloads,
 *   and initializes the canonical 6-table SQLite spine (`sessions`, `daily_bio`, `catalog`, `schedule`,
 *   `kv_cfg`, `vault_items`, automatically persisting `kv_cfg('jitai_model')` through outbox/backup flows).
 * - Exposes a frozen `ctx` ABI across all sibling cartridges featuring an auto-vivifying VanJS `state`
 *   Proxy, reactive `capabilities` pack registry, microtask-coalesced `db:changed` EventTarget bus,
 *   per-cartridge `AbortController` scoping (`events.on`, `timer`, `url`, `wake`, `audio.ramp`, `defer`),
 *   lazy trigger-stub mounting via `window.pocketPlug`, and unified `ctx.notify` (`send`, single/batch
 *   `schedule`, prefix-aware `cancel` e.g. `jitai_*`, `flushQueue`).
 * - Renders the 5-pillar navigation dock (`Home`, `Train`, `Sleep`, `Recovery`, `Body/More`), enforces
 *   the max-6 Home widget budget persisted in `localStorage.home_widgets`, and provides focus-restoring
 *   `<dialog>` modals/sheets, a deduplicated max-2 Undo toast stack, and `DOMParser`/`TreeWalker` SVG
 *   sanitization.
 * - Owns shared runtime primitives: SHA-256 content-addressed OPFS `assets` with SQLite-mirror vs media
 *   `quota()`, `deflate-raw` Base64URL share-link and inline QR SVG codecs, an inline Blob Web Worker
 *   250ms `clock`, Screen Wake Lock, shared Web Audio master `GainNode` (`duck`, `beep`, `say`, `ramp`
 *   for gentle Smart Alarm dawn escalation), and Smart Notification Policy Gate (dedup, daily nudge cap,
 *   active-session & readiness life-context suppression, circadian `sleepWindow`/`sleepScs` quiet-hour
 *   deferral with alarm bypass, 5-channel waterfall, App Badge, and companion/SW/URL `native:action` ->
 *   `notify:action` relay for JITAI & Smart Alarm feedback attribution).
 * - Side effects: Mutates DOM/CSS and `history.replaceState`, opens IndexedDB (`pocket_idb` `cache`
 *   and `outbox`), joins the configured Trystero WebRTC room (falling back to `pocket://` deep links
 *   on mobile), streams incoming `snap.sqlite` snapshots to OPFS (`mesh:sync-progress`), and drains
 *   offline SQL batches with exponential backoff and 5-failure dead-letter quarantining (`state.deadLetters`).
 */
import van from 'van';
import { joinRoom } from 'trystero';
globalThis.van = van;
const { tags: h, state: vState, derive, add } = van;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,day TEXT,ts INT,dur_s INT,kind TEXT,sport TEXT,srpe REAL,trimp REAL,metrics TEXT,details TEXT,track TEXT,src TEXT)`,
  `CREATE TABLE IF NOT EXISTS daily_bio(day TEXT,kind TEXT,key TEXT,val REAL,meta TEXT,prio INT DEFAULT 9,PRIMARY KEY(day,kind,key))`,
  `CREATE TABLE IF NOT EXISTS catalog(id TEXT PRIMARY KEY,kind TEXT,name TEXT,muscles TEXT,equip TEXT,swap_id TEXT,spec TEXT)`,
  `CREATE TABLE IF NOT EXISTS schedule(id TEXT PRIMARY KEY,day TEXT,kind TEXT,tpl_id TEXT,spec TEXT)`,
  `CREATE TABLE IF NOT EXISTS kv_cfg(k TEXT PRIMARY KEY,v TEXT)`,
  `CREATE TABLE IF NOT EXISTS vault_items(id TEXT PRIMARY KEY,kind TEXT,ts INT,hash TEXT,meta TEXT)`
];

const atoms = new Map(), ensure = (k, d) => (atoms.has(k) || atoms.set(k, vState(d)), atoms.get(k));
const state = new Proxy({}, {
  get: (_, k) => typeof k === 'symbol' ? undefined : k[0] === '$' ? ensure(k.slice(1)) : ensure(k).val,
  set: (_, k, v) => (ensure(k).val = v, true)
});

const capVer = vState(0), capSet = new Set(JSON.parse(localStorage.pk_packs || '["core"]'));
const saveCaps = () => { localStorage.pk_packs = JSON.stringify([...capSet]); capVer.val++; };
const capabilities = {
  has: t => (capVer.val, capSet.has(t)),
  add: t => (capSet.add(t), saveCaps()),
  delete: t => (capSet.delete(t), saveCaps()),
  [Symbol.iterator]: () => (capVer.val, capSet[Symbol.iterator]())
};

const bus = new EventTarget();
let pendingTags = null;
const events = {
  on(t, fn, opts) {
    const cb = e => fn(e.detail, e);
    bus.addEventListener(t, cb, opts);
    return () => bus.removeEventListener(t, cb, opts);
  },
  emit(t, detail) {
    if (t !== 'db:changed') return bus.dispatchEvent(new CustomEvent(t, { detail }));
    const list = Array.isArray(detail) ? detail : [detail || '*'];
    if (!pendingTags) {
      pendingTags = new Set(list);
      queueMicrotask(() => {
        const out = [...pendingTags];
        pendingTags = null;
        bus.dispatchEvent(new CustomEvent('db:changed', { detail: out }));
      });
    } else list.forEach(x => pendingTags.add(x));
  }
};

const clockSubs = new Set();
const clockWorker = new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(Date.now()),250)'], { type: 'text/javascript' })));
clockWorker.onmessage = e => clockSubs.forEach(fn => fn(e.data));
const bindClock = signal => {
  const on = fn => {
    clockSubs.add(fn);
    const off = () => clockSubs.delete(fn);
    signal?.addEventListener('abort', off, { once: true });
    return off;
  };
  return Object.assign(on, { on, now: () => Date.now() });
};

let actx, masterGain, duckTimer;
const ensureAudio = () => {
  if (!actx) {
    actx = new AudioContext();
    masterGain = actx.createGain();
    masterGain.connect(actx.destination);
  }
  if (actx.state === 'suspended') actx.resume();
  return actx;
};
const audio = {
  get gainNode() { ensureAudio(); return masterGain; },
  duck(ms = 1000) {
    if (actx) {
      masterGain.gain.setTargetAtTime(0.2, actx.currentTime, 0.04);
      clearTimeout(duckTimer);
      duckTimer = setTimeout(() => masterGain.gain.setTargetAtTime(1, actx.currentTime, 0.08), ms);
    }
    events.emit('audio:duck', { ms });
  },
  beep(hz = 880, ms = 90) {
    const c = ensureAudio(), o = c.createOscillator(), g = c.createGain();
    o.frequency.value = hz; g.gain.value = 0.22;
    o.connect(g); g.connect(c.destination);
    o.start(); o.stop(c.currentTime + ms / 1e3);
  },
  say(txt, opts = {}) {
    if (!txt || !globalThis.speechSynthesis) return;
    audio.duck(Math.max(900, txt.length * 65));
    if (opts.interrupt !== false) speechSynthesis.cancel();
    speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(txt), opts));
  },
  ramp(hz = 440, rampS = 45) {
    const c = ensureAudio(), t0 = c.currentTime, o = c.createOscillator(), g = c.createGain();
    o.setPeriodicWave(c.createPeriodicWave(new Float32Array(4), new Float32Array([0, 1, 0.3, 0.1])));
    o.frequency.value = hz;
    g.gain.setValueAtTime(0.001, t0);
    g.gain.linearRampToValueAtTime(0.8, t0 + Math.max(1, rampS));
    o.connect(g); g.connect(masterGain); o.start(t0);
    let done = false;
    return () => {
      if (done) return; done = true;
      try { const t = c.currentTime; g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(0.0001, t, 0.04); o.stop(t + 0.15); } catch {}
    };
  }
};
const bindAudio = defer => ({
  get gainNode() { return audio.gainNode; },
  duck: audio.duck, beep: audio.beep, say: audio.say,
  ramp: (hz, rampS) => { const stop = audio.ramp(hz, rampS); defer?.(stop); return stop; }
});

const opfsRoot = () => navigator.storage.getDirectory();
const sha256Hex = async blob => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('');
const sumDir = async dir => {
  let n = 0;
  for await (const [, hdl] of dir.entries()) n += hdl.kind === 'file' ? (await hdl.getFile()).size : await sumDir(hdl);
  return n;
};
const assets = {
  async put(blob) {
    const hash = await sha256Hex(blob), dir = await (await opfsRoot()).getDirectoryHandle('assets', { create: true });
    const w = await (await dir.getFileHandle(hash, { create: true })).createWritable();
    await w.write(blob); await w.close();
    return hash;
  },
  async get(hash) {
    const dir = await (await opfsRoot()).getDirectoryHandle('assets');
    return (await dir.getFileHandle(hash)).getFile();
  },
  async del(hash) {
    const dir = await (await opfsRoot()).getDirectoryHandle('assets', { create: true });
    await dir.removeEntry(hash).catch(() => {});
  },
  async quota() {
    const root = await opfsRoot(), est = await navigator.storage?.estimate?.() || {};
    const sqliteBytes = await root.getFileHandle('snap.sqlite').then(f => f.getFile()).then(f => f.size).catch(() => 0);
    const mediaBytes = await root.getDirectoryHandle('assets').then(sumDir).catch(() => 0) + await root.getDirectoryHandle('cv_clips').then(sumDir).catch(() => 0);
    return { sqliteBytes, mediaBytes, usage: est.usage || sqliteBytes + mediaBytes, quota: est.quota || 0 };
  }
};

const pipeStream = async (u8, st) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(st)).arrayBuffer());
const toB64u = u8 => btoa(Array.from(u8, b => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

const qrSvg = str => {
  const bytes = new TextEncoder().encode(str);
  const V = [[1,19,7],[1,34,10],[1,55,15],[1,80,20],[1,108,26],[2,68,18],[2,78,20],[2,97,24],[2,116,30]];
  const vi = V.findIndex(([b, d]) => bytes.length + 2 <= b * d);
  if (vi < 0) return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#fff"/><text x="4" y="18" font-size="5">QR</text></svg>`;
  const v = vi + 1, [blks, dLen, ecLen] = V[vi], s = 17 + v * 4, totD = blks * dLen, buf = new Uint8Array(totD);
  let bitP = 0, putB = (val, n) => { for (let i = n - 1; i >= 0; i--, bitP++) if ((val >> i) & 1) buf[bitP >> 3] |= 128 >> (bitP & 7); };
  putB(4, 4); putB(bytes.length, 8); bytes.forEach(b => putB(b, 8)); putB(0, Math.min(4, totD * 8 - bitP));
  while (bitP & 7) bitP++;
  for (let i = bitP >> 3, p = 0; i < totD; i++, p ^= 1) buf[i] = p ? 0x11 : 0xec;
  const gfE = new Uint8Array(512), gfL = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) { gfE[i] = gfE[i + 255] = x; gfL[x] = i; x = (x << 1) ^ (x & 128 ? 0x11d : 0); }
  const mul = (a, b) => a && b ? gfE[gfL[a] + gfL[b]] : 0;
  let gen = [1];
  for (let i = 0; i < ecLen; i++) {
    const ng = new Uint8Array(gen.length + 1);
    for (let j = 0; j < gen.length; j++) { ng[j] ^= gen[j]; ng[j + 1] ^= mul(gen[j], gfE[i]); }
    gen = ng;
  }
  const dBlks = [], eBlks = [], out = [];
  for (let b = 0; b < blks; b++) {
    const sl = buf.subarray(b * dLen, (b + 1) * dLen), rem = new Uint8Array(ecLen);
    for (const x of sl) { const f = x ^ rem[0]; rem.copyWithin(0, 1); rem[ecLen - 1] = 0; for (let j = 0; j < ecLen; j++) rem[j] ^= mul(gen[j + 1], f); }
    dBlks.push(sl); eBlks.push(rem);
  }
  for (let i = 0; i < dLen; i++) for (let b = 0; b < blks; b++) out.push(dBlks[b][i]);
  for (let i = 0; i < ecLen; i++) for (let b = 0; b < blks; b++) out.push(eBlks[b][i]);
  const mat = new Uint8Array(s * s), res = new Uint8Array(s * s), setM = (r, c, d) => { mat[r * s + c] = d; res[r * s + c] = 1; };
  for (const [oy, ox] of [[0, 0], [0, s - 7], [s - 7, 0]])
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++)
      if (oy + r >= 0 && oy + r < s && ox + c >= 0 && ox + c < s)
        setM(oy + r, ox + c, r >= 0 && r < 7 && c >= 0 && c < 7 && (!r || r === 6 || !c || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)) ? 1 : 0);
  const ac = v < 2 ? [] : v < 7 ? [6, s - 7] : [6, (s - 1) >> 1, s - 7];
  for (const ay of ac) for (const ax of ac) if (!res[ay * s + ax])
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) setM(ay + r, ax + c, Math.max(Math.abs(r), Math.abs(c)) !== 1 ? 1 : 0);
  for (let i = 8; i < s - 8; i++) { if (!res[6 * s + i]) setM(6, i, (i & 1) ^ 1); if (!res[i * s + 6]) setM(i, 6, (i & 1) ^ 1); }
  if (v >= 7) {
    const vb = [0x07c94, 0x085bc, 0x09a99][v - 7];
    for (let i = 0; i < 18; i++) { const d = (vb >> i) & 1, a = s - 11 + (i % 3), b = (i / 3) | 0; setM(a, b, d); setM(b, a, d); }
  }
  const f1 = [0, 1, 2, 3, 4, 5, 7, 8], f2 = [7, 5, 4, 3, 2, 1, 0];
  for (let i = 0; i < 8; i++) { setM(8, f1[i], (0x77c4 >> (14 - i)) & 1); setM(8, s - 8 + i, (0x77c4 >> (7 - i)) & 1); }
  for (let i = 0; i < 7; i++) { setM(f2[i], 8, (0x77c4 >> (6 - i)) & 1); setM(s - 1 - i, 8, (0x77c4 >> (14 - i)) & 1); }
  setM(s - 8, 8, 1);
  for (let c = s - 1, up = true, bi = 0; c > 0; c -= 2, up = !up) {
    if (c === 6) c = 5;
    for (let k = 0; k < s; k++) for (let d = 0, r = up ? s - 1 - k : k; d < 2; d++) {
      const cc = c - d, idx = r * s + cc;
      if (!res[idx]) { const bit = bi < out.length * 8 ? (out[bi >> 3] >> (7 - (bi & 7))) & 1 : 0; bi++; mat[idx] = bit ^ (((r + cc) & 1) ^ 1); }
    }
  }
  let p = '';
  for (let r = 0; r < s; r++) for (let c = 0; c < s; c++) if (mat[r * s + c]) p += `M${c + 2},${r + 2}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s + 4} ${s + 4}"><rect width="100%" height="100%" fill="#fff"/><path fill="#000" d="${p}"/></svg>`;
};

const share = {
  async packLink(obj) {
    const raw = new TextEncoder().encode(JSON.stringify(obj));
    const b64 = toB64u(await pipeStream(raw, new CompressionStream('deflate-raw')));
    return `${location.origin}${location.pathname}#share=${b64}`;
  },
  async unpackLink(str) {
    const raw = str.includes('#share=') ? str.split('#share=')[1].split('&')[0] : str.replace(/^#?share=/, '');
    const dec = await pipeStream(fromB64u(raw), new DecompressionStream('deflate-raw'));
    return JSON.parse(new TextDecoder().decode(dec));
  },
  qrSvg
};

const toastMap = new Map(), toastHost = h.div({ class: 'pk-toasts' });
const openDlg = (cls, node, opts = {}) => {
  const prev = document.activeElement, dlg = h.dialog({ class: cls }, node);
  dlg.onclick = e => { if (e.target === dlg) dlg.close(); };
  dlg.onclose = () => { dlg.remove(); prev?.focus?.(); opts.onClose?.(); };
  document.body.append(dlg); dlg.showModal();
  return { el: dlg, close: () => dlg.open && dlg.close() };
};
const ui = {
  modal: (node, opts) => openDlg('pk-modal', node, opts),
  sheet: (node, opts) => openDlg('pk-sheet', node, opts),
  toast(msg, undoFn, ms = 4000) {
    if (toastMap.has(msg)) {
      const cur = toastMap.get(msg);
      clearTimeout(cur.t);
      cur.t = setTimeout(() => { cur.el.remove(); toastMap.delete(msg); }, ms);
      return;
    }
    if (toastMap.size >= 2) {
      const [oldK, oldV] = toastMap.entries().next().value;
      clearTimeout(oldV.t); oldV.el.remove(); toastMap.delete(oldK);
    }
    const dismiss = () => { const r = toastMap.get(msg); if (r) { clearTimeout(r.t); r.el.remove(); toastMap.delete(msg); } };
    const el = h.div({ class: 'pk-toast' }, h.span(msg), undoFn ? h.button({ onclick: () => { dismiss(); undoFn(); } }, 'Undo') : null);
    toastMap.set(msg, { el, t: setTimeout(dismiss, ms) });
    toastHost.append(el);
  },
  slotSvg(target, svgStr) {
    const doc = new DOMParser().parseFromString(svgStr, 'image/svg+xml');
    const root = doc.querySelector('svg') || new DOMParser().parseFromString(svgStr, 'text/html').body.firstElementChild;
    if (!root || /^(script|foreignobject|iframe|object|embed)$/i.test(root.tagName)) return target;
    const w = document.createTreeWalker(root, 1), kill = [];
    for (let n = w.currentNode; n; n = w.nextNode()) {
      if (/^(script|foreignobject|iframe|object|embed)$/i.test(n.tagName)) { kill.push(n); continue; }
      for (const a of [...n.attributes])
        if (/^on/i.test(a.name) || (/^(href|xlink:href|src)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) n.removeAttribute(a.name);
    }
    kill.forEach(n => n.remove());
    target.replaceChildren(document.importNode(root, true));
    return target;
  }
};

const idbP = new Promise((res, rej) => {
  const r = indexedDB.open('pocket_idb', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('cache', { keyPath: 'k' });
    r.result.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
  };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const idbRun = async (store, mode, fn) => {
  const d = await idbP;
  return new Promise((res, rej) => {
    const tx = d.transaction(store, mode), req = fn(tx.objectStore(store));
    tx.oncomplete = () => res(req?.result); tx.onerror = () => rej(tx.error);
  });
};

let roomInst, sendRpc, sendPub, snapStream, snapRecv = 0, flushing = false, flushTimer;
const rpcWait = new Map();

const flushOutbox = async (resetDead = false) => {
  if (flushing) return;
  flushing = true;
  clearTimeout(flushTimer);
  try {
    const rows = await idbRun('outbox', 'readonly', s => s.getAll()) || [];
    if (resetDead) for (const r of rows) if (r.tries < 0) { r.tries = 0; await idbRun('outbox', 'readwrite', s => s.put(r)); }
    state.deadLetters = rows.filter(r => r.tries < 0).length;
    if (!state.phoneId) return;
    const tags = new Set();
    for (const r of rows) {
      if (r.tries < 0) continue;
      try {
        await mesh.rpc('db', 'batch', [r.stmts]);
        await idbRun('outbox', 'readwrite', s => s.delete(r.id));
        (r.tags || []).forEach(t => tags.add(t));
      } catch {
        r.tries = r.tries + 1 >= 5 ? -1 : r.tries + 1;
        await idbRun('outbox', 'readwrite', s => s.put(r));
        if (r.tries < 0) state.deadLetters = (state.deadLetters || 0) + 1;
        else { flushTimer = setTimeout(() => flushOutbox(false), 2 ** r.tries * 1000); break; }
      }
    }
    if (tags.size) events.emit('db:changed', [...tags]);
  } finally { flushing = false; }
};

const connectMesh = async () => {
  await roomInst?.leave?.();
  roomInst = sendRpc = sendPub = null;
  if (!state.roomId || !joinRoom) return;

  roomInst = joinRoom({ appId: state.appId || 'pocket-v1', password: state.roomPass || '' }, state.roomId);
  const rpcAct = roomInst.makeAction('rpc');
  const pubAct = roomInst.makeAction('pub');
  const snapAct = roomInst.makeAction('snap');

  sendRpc = (payload, target) => rpcAct.send(payload, { target });
  sendPub = payload => pubAct.send(payload);

  roomInst.onPeerJoin(({ peerId }) => { state.phoneId = peerId; ui.toast('Companion linked'); flushOutbox(); });
  roomInst.onPeerLeave(({ peerId }) => { if (state.phoneId === peerId) state.phoneId = null; });

  rpcAct.onMessage(msg => {
    if (!msg?.id && msg?.event) { events.emit(msg.event, msg.payload ?? msg); return; }
    const p = rpcWait.get(msg?.id);
    if (p) { rpcWait.delete(msg.id); msg.err ? p.rej(new Error(msg.err)) : p.res(msg.res); }
  });

  pubAct.onMessage((msg, { peerId }) => {
    events.emit('mesh:event', { ...msg, peer: peerId });
    if (msg?.topic) events.emit(`mesh:${msg.topic}`, msg.payload);
  });

  snapAct.onMessage(async (chunk, { metadata: meta = {} }) => {
    if (!snapStream || meta.offset === 0) {
      navigator.storage?.persist?.();
      snapRecv = 0;
      snapStream = await (await (await opfsRoot()).getFileHandle('snap.sqlite', { create: true })).createWritable();
    }
    await snapStream.write(chunk);
    snapRecv += chunk.byteLength || chunk.length || 0;
    events.emit('mesh:sync-progress', { received: snapRecv, total: meta.total || snapRecv, done: !!meta.done });
    if (meta.done) { await snapStream.close(); snapStream = null; events.emit('db:changed', ['*']); }
  });
};

const mesh = {
  rpc(ns, fn, args = []) {
    if (state.phoneId && sendRpc) {
      const id = crypto.randomUUID();
      return new Promise((res, rej) => {
        const t = setTimeout(() => { rpcWait.delete(id); rej(new Error('rpc-timeout')); }, 12000);
        const fail = e => { clearTimeout(t); rpcWait.delete(id); rej(e); };
        rpcWait.set(id, { res: v => (clearTimeout(t), res(v)), rej: fail });
        sendRpc({ id, ns, fn, args }, state.phoneId).catch(fail);
      });
    }
    if (ns !== 'db' && /Mobi|Android|iPhone/i.test(navigator.userAgent)) {
      location.href = `pocket://${ns}/${fn}?args=${encodeURIComponent(JSON.stringify(args))}`;
      return Promise.resolve(null);
    }
    return Promise.reject(new Error('offline'));
  },
  publish(topic, payload) { sendPub?.({ topic, payload })?.catch?.(() => {}); events.emit('mesh:event', { topic, payload, local: true }); },
  flush: (resetDead = true) => flushOutbox(resetDead)
};
events.on('mesh:reconnect', connectMesh);
events.on('outbox:flush', () => flushOutbox(true));

const inferTags = stmts => {
  const s = new Set();
  for (const [sql] of stmts) for (const m of sql.matchAll(/\b(?:INTO|UPDATE|FROM|TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+([a-z_]+)/gi)) s.add(m[1].toLowerCase());
  return [...s];
};
const db = {
  async query(sql, p = []) {
    const k = JSON.stringify([sql, p]);
    if (state.phoneId) {
      try {
        const rows = await mesh.rpc('db', 'query', [sql, p]);
        idbRun('cache', 'readwrite', s => s.put({ k, rows })).catch(() => {});
        return rows || [];
      } catch {}
    }
    if (globalThis.sqliteDb?.query) return globalThis.sqliteDb.query(sql, p);
    return (await idbRun('cache', 'readonly', s => s.get(k)))?.rows || [];
  },
  exec: (sql, p = [], tags) => db.batch([[sql, p]], tags),
  async batch(stmts, tags) {
    const tg = tags?.length ? tags : inferTags(stmts);
    if (globalThis.sqliteDb?.batch) await globalThis.sqliteDb.batch(stmts);
    if (state.phoneId) {
      try { await mesh.rpc('db', 'batch', [stmts]); events.emit('db:changed', tg); return; } catch {}
    }
    await idbRun('outbox', 'readwrite', s => s.add({ stmts, tags: tg, tries: 0 }));
    events.emit('db:changed', tg);
  }
};

const DEF_NOTIF = {
  ch: { inapp: 1, web: 1, native: 1, mesh: 1 },
  dailyCap: 3, quiet: [1350, 420], autoSleep: 1, dnd: 0, webhook: ''
};

const createNotify = ({ db, state, ui, audio, mesh, events, clock }) => {
  const dayOf = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const cfg = () => ({ ...DEF_NOTIF, ...(state.notifCfg || {}) });
  const sleepWin = () => state.sleepWindow || (state.sleepScs?.bedMin != null && state.sleepScs?.wakeMin != null ? [state.sleepScs.bedMin, state.sleepScs.wakeMin] : null);
  const quietWin = c => (c.autoSleep && sleepWin()) || c.quiet;
  const inQuiet = ([s, e]) => { const m = nowMin(); return s > e ? (m >= s || m < e) : (m >= s && m < e); };
  const activeSession = () => !!(state.kineActive || state.strWid || state.cardioLive);
  const timers = new Map();
  let log = [], queue = [], lastCheckMin = -1;

  const saveKv = (k, v, tag = 'notif_internal') =>
    db.exec('INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)', [k, JSON.stringify(v)], [tag]).catch(() => {});

  const hydrate = async () => {
    const rows = await db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('notif_cfg','notif_log','notif_queue')`).catch(() => []);
    for (const { k, v } of rows) {
      try {
        const p = JSON.parse(v || 'null');
        if (k === 'notif_cfg' && p) state.notifCfg = { ...DEF_NOTIF, ...p };
        if (k === 'notif_log' && Array.isArray(p)) log = p.slice(-64);
        if (k === 'notif_queue' && Array.isArray(p)) queue = p;
      } catch {}
    }
    if (!state.notifCfg) state.notifCfg = { ...DEF_NOTIF };
  };

  const dispatch = async n => {
    const c = cfg(), vis = document.visibilityState === 'visible';
    if (vis && c.ch.inapp && !n.forceNative) {
      ui.toast(`${n.title}${n.body ? ' — ' + n.body : ''}`, n.undo, n.ttlMs || 4500);
      if (n.prio === 'urgent' || n.cat === 'alarm') {
        audio.duck(600); audio.beep(880, 140);
        if (state.phoneId) mesh.rpc('haptics', 'impact', ['HEAVY']).catch(() => {});
      }
      return true;
    }
    if (c.ch.native && state.phoneId) {
      mesh.rpc('notify', 'deliver', [n]).catch(() => {});
    } else if (c.ch.web && globalThis.Notification?.permission === 'granted') {
      const reg = await navigator.serviceWorker?.ready.catch(() => null);
      const opts = {
        body: n.body, tag: n.group || n.dedupKey || n.id, data: n,
        actions: (n.actions || []).slice(0, 2).map(a => typeof a === 'string' ? { action: a, title: a } : { action: a.id || a.action, title: a.title || a.id })
      };
      reg?.showNotification ? reg.showNotification(n.title, opts) : new Notification(n.title, opts);
      navigator.setAppBadge?.(Math.max(1, queue.length)).catch(() => {});
    }
    if (c.ch.mesh && (n.prio === 'urgent' || n.cat === 'alarm')) mesh.publish('notify:relay', n);
    if (c.webhook && n.prio !== 'low') {
      fetch(c.webhook, { method: 'POST', headers: { Title: n.title, Priority: n.prio || 'default' }, body: n.body || n.title }).catch(() => {});
    }
    return true;
  };

  const send = async n => {
    if (!n?.title) return false;
    const c = cfg(), day = dayOf(), urgent = n.prio === 'urgent' || n.cat === 'alarm';
    if (c.dnd && !urgent) return false;
    if (n.dedupKey && log.some(e => e.k === n.dedupKey)) return false;
    if (!urgent && n.cat === 'nudge') {
      if (activeSession()) return false;
      const ctxFlags = state.dailyReadiness?.ctx || [];
      if (ctxFlags.includes('race')) return false;
      if (!n.gentle && ctxFlags.some(k => /^(illness|injury|travel)$/.test(k))) return false;
      if (log.filter(e => e.d === day && e.c === 'nudge').length >= c.dailyCap) return false;
    }
    log = [...log.slice(-63), { k: n.dedupKey || n.id, d: day, c: n.cat || 'nudge' }];
    saveKv('notif_log', log);
    if (!urgent && inQuiet(quietWin(c))) {
      queue = [...queue.filter(q => q.id !== n.id), n];
      saveKv('notif_queue', queue);
      return 'queued';
    }
    return dispatch(n);
  };

  const flushQueue = async () => {
    if (!queue.length) return;
    const curMin = nowMin();
    if (curMin === lastCheckMin) return;
    lastCheckMin = curMin;
    if (inQuiet(quietWin(cfg())) || activeSession()) return;
    const batch = queue.splice(0);
    saveKv('notif_queue', []);
    await dispatch(batch.length === 1 ? batch[0] : {
      id: 'digest:' + dayOf(), cat: 'nudge', prio: 'normal',
      title: `${batch.length} Morning Updates`, body: batch.map(x => x.title).join(' · ')
    });
  };

  const schedule = async items => {
    const list = [].concat(items || []).filter(n => n?.id);
    if (!list.length) return;
    cancel(list.map(n => n.id));
    if (state.phoneId && cfg().ch.native) {
      return mesh.rpc('notify', 'schedule', [Array.isArray(items) ? list : list[0]]).catch(() => {});
    }
    for (const n of list) {
      const wait = Math.max(0, (n.at || Date.now()) - Date.now());
      timers.set(n.id, setTimeout(() => { timers.delete(n.id); send(n); }, Math.min(wait, 2147483647)));
    }
  };

  const cancel = ids => {
    const list = [].concat(ids || []).filter(Boolean);
    for (const id of list) {
      if (id.endsWith('*')) {
        const pfx = id.slice(0, -1);
        for (const [k, t] of timers) if (k.startsWith(pfx)) { clearTimeout(t); timers.delete(k); }
      } else {
        clearTimeout(timers.get(id)); timers.delete(id);
      }
    }
    if (state.phoneId && list.length) mesh.rpc('notify', 'cancel', [list]).catch(() => {});
  };

  clock.on(() => flushQueue());
  events.on('native:action', d => events.emit('notify:action', d));
  events.on('mesh:native:action', d => events.emit('native:action', d));
  events.on('mesh:notify:relay', d => { if (d && !document.hidden) dispatch({ ...d, forceNative: false }); });
  events.on('backup:restored', hydrate);
  events.on('db:changed', tags => { if (tags.includes('*')) hydrate(); });
  navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.type === 'notify:action') events.emit('native:action', e.data.payload); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) navigator.clearAppBadge?.().catch(() => {}); });

  return { send, schedule, cancel, flushQueue, hydrate };
};

const notify = createNotify({ db, state, ui, audio, mesh, events, clock: bindClock() });

const facetsList = vState([]), loaded = new Map(), stubs = new Map(), manifestMods = new Map();
const armTriggers = entry => {
  if (!entry?.triggers?.length || loaded.has(entry.path) || stubs.has(entry.path)) return;
  const offs = entry.triggers.map(trig => events.on(trig, async detail => {
    stubs.get(entry.path)?.forEach(off => off()); stubs.delete(entry.path);
    await load(entry.path, entry);
    events.emit(trig, detail);
  }));
  stubs.set(entry.path, offs);
};

async function load(path, meta = manifestMods.get(path) || {}) {
  if (loaded.has(path)) return loaded.get(path).inst;
  stubs.get(path)?.forEach(off => off()); stubs.delete(path);
  const ac = new AbortController(), { signal } = ac, clean = new Set(), defer = fn => (clean.add(fn), fn);
  const scopedCtx = Object.freeze({
    van, state, capabilities, signal, defer, db, assets, mesh, share, ui, notify,
    audio: bindAudio(defer),
    clock: bindClock(signal),
    events: { emit: events.emit, on: (t, fn, o) => events.on(t, fn, { ...o, signal }) },
    timer: (fn, ms) => { const id = setInterval(fn, ms), stop = () => clearInterval(id); defer(stop); return stop; },
    url: b => { const u = URL.createObjectURL(b); defer(() => URL.revokeObjectURL(u)); return u; },
    wake: async () => { const s = await navigator.wakeLock?.request?.('screen').catch(() => null); if (s) defer(() => s.release().catch(() => {})); return s; }
  });
  const mod = await import(new URL(path, document.baseURI).href), inst = await (mod.default || mod)(scopedCtx);
  const fcs = (Array.isArray(inst) ? inst : inst?.facets || []).map(f => ({ ...f, _owner: path, tier: f.tier ?? meta.tier }));
  if (fcs.length) facetsList.val = [...facetsList.val, ...fcs];
  loaded.set(path, {
    inst,
    teardown() {
      ac.abort();
      clean.forEach(fn => { try { fn(); } catch {} });
      facetsList.val = facetsList.val.filter(f => f._owner !== path);
      try { inst?.dispose?.(); } catch {}
      loaded.delete(path);
      armTriggers(manifestMods.get(path));
    }
  });
  return inst;
}

const unload = path => loaded.get(path)?.teardown();
const togglePack = async (tier, enable = !capabilities.has(tier)) => {
  enable ? capabilities.add(tier) : capabilities.delete(tier);
  for (const [path, m] of manifestMods) {
    if (m.tier !== tier) continue;
    if (enable) await load(path, m);
    else if (loaded.has(path)) unload(path);
  }
};
window.pocketPlug = { load, unload, togglePack };

const PILLARS = ['Home', 'Train', 'Sleep', 'Recovery', 'Body/More'];
const normPillar = p => PILLARS.includes(p) ? p : (!p || p === 'Body' || p === 'More') ? 'Body/More' : 'Train';
const safeRender = f => { try { return f.render(); } catch (e) { return h.div({ class: 'pk-card' }, `${f.title || f.id}: ${e.message}`); } };

const injectStyles = () => add(document.head, h.style(`
:root{font:14px/1.45 system-ui,sans-serif;--bg:Canvas;--fg:CanvasText;--bd:#8884;--ac:#2563eb}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);padding-bottom:68px}
.pk-top{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--bd);position:sticky;top:0;background:var(--bg);z-index:5; & b{margin-right:auto}}
.pk-sub{display:flex;gap:6px;padding:8px 14px;overflow-x:auto;border-bottom:1px solid var(--bd)}
.pk-main{padding:14px;max-width:860px;margin:0 auto;display:grid;gap:12px}
.pk-card{border:1px solid var(--bd);border-radius:12px;padding:12px}
.pk-dock{position:fixed;inset:auto 0 0;display:grid;grid-template-columns:repeat(5,1fr);border-top:1px solid var(--bd);background:var(--bg);z-index:9; & button{border:0;background:none;padding:10px 4px;color:inherit;font-weight:600; &[data-on=true]{color:var(--ac)}}}
button{cursor:pointer;border:1px solid var(--bd);background:none;color:inherit;border-radius:8px;padding:5px 10px; &[data-on=true]{background:var(--ac);color:#fff;border-color:var(--ac)}}
dialog{border:1px solid var(--bd);border-radius:14px;padding:16px;background:var(--bg);color:var(--fg);max-width:min(92vw,540px);width:100%; &::backdrop{background:#0006}}
dialog.pk-sheet{margin:auto auto 0;border-radius:16px 16px 0 0;max-width:680px}
.pk-toasts{position:fixed;inset:auto 12px 72px;display:grid;gap:8px;z-index:20;justify-items:center}
.pk-toast{background:#111d;color:#fff;padding:8px 12px;border-radius:10px;display:flex;gap:10px;align-items:center}
`));

const renderShell = title => {
  const homeCfg = vState(JSON.parse(localStorage.home_widgets || 'null'));
  const saveHome = cfg => { localStorage.home_widgets = JSON.stringify(cfg); homeCfg.val = cfg; };
  const vis = derive(() => facetsList.val.filter(f => (!f.tier || capabilities.has(f.tier)) && !f.hiddenWhenEmpty?.()));

  return h.div({ class: 'pk-shell' },
    () => {
      const topItems = vis.val.filter(f => f.kind === 'action' || f.kind === 'drawer');
      return h.header({ class: 'pk-top' },
        h.b(title),
        ...topItems.map(f => h.button({
          onclick: () => f.kind === 'drawer' ? ui.sheet(safeRender(f)) : (f.run ? f.run() : ui.modal(safeRender(f)))
        }, f.title || f.id, () => {
          const b = f.badge?.() || (/vault/i.test(f.id) ? state.deadLetters : 0);
          return b ? ` (${b})` : '';
        }))
      );
    },
    () => {
      const p = state.activePillar || 'Home';
      if (p === 'Home') return h.span();
      const tabs = vis.val.filter(f => f.kind === 'tab' && normPillar(f.pillar) === p);
      return tabs.length ? h.nav({ class: 'pk-sub' }, ...tabs.map(t => h.button({
        'data-on': () => state.activeView === t.id,
        onclick: () => { state.activeView = t.id; }
      }, t.title || t.id, () => { const b = t.badge?.(); return b ? ` (${b})` : ''; }))) : h.span();
    },
    () => {
      const view = state.activeView || 'home';
      if (view !== 'home') {
        const tab = vis.val.find(f => f.kind === 'tab' && f.id === view);
        return h.main({ class: 'pk-main' }, tab ? safeRender(tab) : h.div({ class: 'pk-card' }, 'Select a view'));
      }
      const allW = vis.val.filter(f => f.kind === 'widget').sort((a, b) => (a.prio ?? 50) - (b.prio ?? 50));
      const cfg = homeCfg.val || { order: allW.map(w => w.id), hidden: allW.slice(5).map(w => w.id) };
      const ordered = [...allW].sort((a, b) => ((cfg.order.indexOf(a.id) + 1) || 999) - ((cfg.order.indexOf(b.id) + 1) || 999));
      const active = ordered.filter(w => !cfg.hidden.includes(w.id)).slice(0, 6);
      const move = (id, dir) => {
        const ord = ordered.map(w => w.id), i = ord.indexOf(id), j = i + dir;
        if (j < 0 || j >= ord.length) return;
        [ord[i], ord[j]] = [ord[j], ord[i]];
        saveHome({ order: ord, hidden: cfg.hidden });
      };
      const toggleW = id => {
        const isHid = cfg.hidden.includes(id);
        if (isHid && active.length >= 6) return ui.toast('Max 6 active Home widgets');
        saveHome({ order: ordered.map(w => w.id), hidden: isHid ? cfg.hidden.filter(x => x !== id) : [...cfg.hidden, id] });
      };
      return h.main({ class: 'pk-main' },
        ...active.map(w => h.section({ class: 'pk-card' }, safeRender(w))),
        allW.length ? h.details({ class: 'pk-card' },
          h.summary('Customize Home Widgets'),
          ...ordered.map(w => h.div({ style: 'display:flex;gap:6px;align-items:center;margin-top:6px' },
            h.span({ style: 'margin-right:auto' }, w.title || w.id),
            h.button({ onclick: () => move(w.id, -1) }, '↑'),
            h.button({ onclick: () => move(w.id, 1) }, '↓'),
            h.button({ onclick: () => toggleW(w.id) }, cfg.hidden.includes(w.id) ? 'Show' : 'Hide')
          ))
        ) : null
      );
    },
    h.nav({ class: 'pk-dock' }, ...PILLARS.map(p => h.button({
      'data-on': () => (state.activePillar || 'Home') === p,
      onclick: () => {
        state.activePillar = p;
        if (p === 'Home') state.activeView = 'home';
        else {
          const first = vis.val.find(f => f.kind === 'tab' && normPillar(f.pillar) === p);
          if (first) state.activeView = first.id;
        }
      }
    }, p))),
    toastHost
  );
};

(async () => {
  const appEl = document.getElementById('app'), raw = appEl?.textContent?.trim();
  const manifest = raw?.startsWith('{') ? JSON.parse(raw) : {};
  document.title = manifest.title || manifest.name || 'Pocket';
  state.uiTheme = localStorage.ui_theme || '';
  derive(() => {
    if (state.uiTheme) { localStorage.ui_theme = state.uiTheme; document.documentElement.style.colorScheme = state.uiTheme; }
  });
  state.appId = manifest.appId || localStorage.pk_app || 'pocket-v1';
  state.roomId = manifest.room || localStorage.pk_room || '';
  state.roomPass = manifest.password || manifest.secret || localStorage.pk_pass || '';
  state.cohortId = localStorage.pk_cohort || '';
  const qs = new URLSearchParams(location.search);
  state.activeView = qs.get('view') || 'home';
  state.activePillar = 'Home';
  const urlAct = qs.get('act');

  let sharedPayload = null;
  if (location.hash.startsWith('#share=')) {
    try {
      sharedPayload = await share.unpackLink(location.hash);
      if (sharedPayload.roomId) { state.roomId = localStorage.pk_room = sharedPayload.roomId; state.roomPass = localStorage.pk_pass = sharedPayload.roomPass || ''; }
      if (sharedPayload.cohortId) { state.cohortId = localStorage.pk_cohort = sharedPayload.cohortId; state.cohortKey = sharedPayload.key || ''; }
    } catch {}
  }

  injectStyles();
  const root = appEl && appEl.tagName !== 'SCRIPT' ? (appEl.textContent = '', appEl) : document.body;
  add(root, renderShell(document.title));
  connectMesh();
  await db.batch(SCHEMA.map(sql => [sql, []]), ['schema']);
  await notify.hydrate();

  for (const m of manifest.modules || []) {
    manifestMods.set(m.path, m);
    const tierOk = !m.tier || capabilities.has(m.tier);
    if (tierOk && m.defaultBundle !== false && !m.triggers?.length) await load(m.path, m);
    else if (tierOk && m.defaultBundle !== false && !m.tier) await load(m.path, m);
    else armTriggers(m);
  }

  derive(() => {
    const v = state.activeView || 'home';
    const tab = facetsList.val.find(f => f.kind === 'tab' && f.id === v);
    if (tab) state.activePillar = normPillar(tab.pillar);
    else if (v === 'home') state.activePillar = 'Home';
    history.replaceState(null, '', v === 'home' ? location.pathname : `${location.pathname}?view=${encodeURIComponent(v)}`);
    events.emit('nav:change', v);
  });

  if (sharedPayload) { state.pendingShare = sharedPayload; events.emit('share:join', sharedPayload); }
  if (urlAct) events.emit('native:action', { type: urlAct, action: urlAct, actionId: urlAct, fromUrl: true });
})();
