/**
* @fileoverview Microkernel substrate, multi-facet cartridge loader, dock shell,
* UI layer, P2P mesh transport, offline SQLite outbox sync, Unified Cross-Platform
* Freemium Entitlement Engine (`ctx.entitle`, `state.entitlement`, `entitle:changed`),
* Cryptographic RBAC & SQLite Boundary Guard (`ctx.rbac`, `ctx.can`, `state.activeRole`,
* `rbac:changed`), Contextual Paywall & 3-Tier Pricing Localization Engine (`paywall:open`),
* Flexible Scheduling Engine (Quiet Hours Enforcement & Conflict Resolution), 5-channel
* Smart Notification Delivery router, Adaptive JITAI Reminder Engine (`ctx.jitai`),
* OAuth/Passkey auth boot substrate (`ctx.config.auth`, `state.auth`, `state.authCallback`,
* `auth:changed`), and Guest Preview I/O Virtualizer (`ctx.guest`, `ctx.prefs`, `ctx.opfs`,
* `state.guestMode`, `guest:changed`).
 *
* - Boots from the declarative JSON manifest inside `#app`, applies `document.title` and
*   `ctx.prefs` `ui_theme` (`colorScheme`), resolves `ctx.config.auth` and `ctx.config.billing`,
*   intercepts & scrubs OAuth callback params plus `#grant=` / `#role=` capability tokens from
*   the URL, ingests `?guest=1`, `?view=`, `?act=`, and `#share=` payloads, sweeps stale
*   `guest_*` OPFS directories, and bootstraps the canonical 6-table SQLite spine (`sessions`,
*   `daily_bio`, `catalog`, `schedule`, `kv_cfg`, `vault_items`).
* - Verifies offline `Ed25519` (`pck1.`) and paired-companion `HMAC-SHA256` (`pckh.`) grants
*   stored in `vault_items(kind='grant')` with offline grace windows and CRDT set union across
*   StoreKit 2, Google Play Billing, and Web MoR checkouts, while preserving read/export access
*   on subscription lapse.
* - Enforces bitmask RBAC (`owner`, `coach`, `clinician_ro`, plus cohort `admin`/`member`/`guest`)
*   via self-sovereign `Ed25519` (`pckr.`) capability tokens and revocation tombstones in
*   `vault_items(kind='role')`, guarding `ctx.db` reads/writes and `ctx.assets` mutations.
* - Intercepts unentitled lazy module triggers and gated facets with workout-active immunity,
*   24-hour soft-teaser snoozing, viral free cohort-join asymmetry, and 3-tier localized pricing
*   (Native StoreKit/Play RPC -> cached 7d Web MoR PPP/VAT quote -> offline 12-currency `Intl` PPP).
 */
import van from 'van';
import { joinRoom } from 'trystero';
globalThis.van = van;
const { tags: h, state: vState, derive, add } = van;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,day TEXT,ts INT,dur_s INT,kind TEXT,sport TEXT,srpe REAL,trimp REAL,metrics TEXT,details TEXT,track TEXT,src TEXT)`,
  `CREATE TABLE IF NOT EXISTS daily_bio(day TEXT,kind TEXT,key TEXT,val REAL,meta TEXT,prio INT DEFAULT 9,PRIMARY KEY(day,kind,key))`,
  `CREATE TABLE IF NOT EXISTS catalog(id TEXT PRIMARY KEY,kind TEXT,name TEXT,muscles TEXT,equip TEXT,swap_id TEXT,spec TEXT)`,
  `CREATE TABLE IF NOT EXISTS schedule(id TEXT PRIMARY KEY,day TEXT,start_m INT,dur_m INT,prio INT DEFAULT 2,kind TEXT,tpl_id TEXT,spec TEXT)`,
  `CREATE TABLE IF NOT EXISTS kv_cfg(k TEXT PRIMARY KEY,v TEXT)`,
  `CREATE TABLE IF NOT EXISTS vault_items(id TEXT PRIMARY KEY,kind TEXT,ts INT,hash TEXT,meta TEXT)`
];
const ALL_TABLES = ['sessions', 'daily_bio', 'catalog', 'schedule', 'kv_cfg', 'vault_items'];
const PERSONAS = ['Holistic Health', 'Runner', 'Strength Lifter', 'Power User'];

const PERM = Object.freeze({
  READ_BIO: 1,
  READ_SESS: 2,
  WRITE_PLAN: 4,
  MESH_POST: 8,
  WRITE_OWN: 16,
  VAULT_SEC: 32,
  COHORT_ADMIN: 64,
  ROLE_MINT: 128
});
const ROLE_MASKS = Object.freeze({
  owner: PERM.READ_BIO | PERM.READ_SESS | PERM.WRITE_PLAN | PERM.MESH_POST | PERM.WRITE_OWN | PERM.VAULT_SEC,
  coach: PERM.READ_BIO | PERM.READ_SESS | PERM.WRITE_PLAN,
  clinician_ro: PERM.READ_BIO | PERM.READ_SESS,
  expired: 0
});

const PPP_BANDS = Object.freeze({
  USD: [1, 2], EUR: [0.95, 2], GBP: [0.82, 2], CHF: [0.95, 2],
  CAD: [1.35, 2], AUD: [1.35, 2], PLN: [2.6, 2], BRL: [2.8, 2],
  MXN: [9.5, 2], INR: [35, 0], JPY: [110, 0], KRW: [950, 0]
});
const REGION_CUR = Object.freeze({
  US: 'USD', GB: 'GBP', UK: 'GBP', CH: 'CHF', LI: 'CHF', CA: 'CAD', AU: 'AUD',
  PL: 'PLN', BR: 'BRL', MX: 'MXN', IN: 'INR', JP: 'JPY', KR: 'KRW',
  DE: 'EUR', FR: 'EUR', IT: 'EUR', ES: 'EUR', NL: 'EUR', BE: 'EUR', AT: 'EUR',
  IE: 'EUR', PT: 'EUR', FI: 'EUR', GR: 'EUR', LU: 'EUR', SI: 'EUR', SK: 'EUR',
  EE: 'EUR', LV: 'EUR', LT: 'EUR', HR: 'EUR', CY: 'EUR', MT: 'EUR'
});
const ED25519_SPKI_PFX = new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]);

let appConfig = Object.freeze({
  entitlementPubKey: '',
  billing: Object.freeze({ channel: 'auto', skus: Object.freeze({}) }),
  auth: Object.freeze({
    rpId: location.hostname,
    redirectUri: `${location.origin}${location.pathname}`
  })
});

const atoms = new Map(), ensure = (k, d) => (atoms.has(k) || atoms.set(k, vState(d)), atoms.get(k));
const state = new Proxy({}, {
  get: (_, k) => typeof k === 'symbol' ? undefined : k[0] === '$' ? ensure(k.slice(1)) : ensure(k).val,
  set: (_, k, v) => (ensure(k).val = v, true)
});

const prefsVer = vState(0);
let memPrefs = null;
const parsePref = (raw, d) => {
  if (raw == null) return d;
  try { return JSON.parse(raw); } catch { return raw; }
};
const cloneVal = v => (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
const prefs = {
  get(k, d = null) {
    prefsVer.val;
    if (memPrefs) return memPrefs.has(k) ? cloneVal(memPrefs.get(k)) : d;
    return parsePref(localStorage.getItem(k), d);
  },
  set(k, v) {
    if (v === undefined) return prefs.del(k);
    if (memPrefs) memPrefs.set(k, cloneVal(v));
    else localStorage.setItem(k, JSON.stringify(v));
    prefsVer.val++;
    return v;
  },
  del(k) {
    if (memPrefs) memPrefs.delete(k);
    else localStorage.removeItem(k);
    prefsVer.val++;
  }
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

const capVer = vState(0);
const liveCapSet = new Set(parsePref(localStorage.getItem('pk_packs'), ['core']));
const disabledCapSet = new Set(parsePref(localStorage.getItem('pk_packs_off'), []));
const grantCapSet = new Set();
const gatedCapSet = new Set();
let guestCapSet = null;

const isBillingEnforced = () => !state.guestMode && Boolean(appConfig.entitlementPubKey || Object.keys(appConfig.billing?.skus || {}).length);
const isSocialInvited = () => Boolean(state.cohortId && state.cohortRole !== 'revoked');

const hasEntitledCap = cap => {
  capVer.val;
  if (!cap || cap === 'core') return true;
  if (state.guestMode) return guestCapSet ? (guestCapSet.has(cap) || (cap === 'cohort:access' && isSocialInvited())) : true;
  if (!isBillingEnforced()) return true;
  if (cap === 'cohort:access' || cap === 'opt-in:social') {
    return grantCapSet.has('opt-in:social') || grantCapSet.has('cohort:access') || isSocialInvited();
  }
  if (gatedCapSet.has(cap)) return grantCapSet.has(cap);
  return liveCapSet.has(cap) || grantCapSet.has(cap);
};

const effectiveCapSet = () => {
  capVer.val;
  if (guestCapSet) return new Set([...guestCapSet, ...(isSocialInvited() ? ['opt-in:social', 'cohort:access'] : [])]);
  if (!isBillingEnforced()) return new Set(['core', ...liveCapSet, ...grantCapSet]);
  const out = new Set(['core']);
  for (const c of liveCapSet) if (!gatedCapSet.has(c) && !disabledCapSet.has(c)) out.add(c);
  for (const c of grantCapSet) if (!disabledCapSet.has(c)) out.add(c);
  if (isSocialInvited() && !disabledCapSet.has('opt-in:social')) {
    out.add('opt-in:social');
    out.add('cohort:access');
  }
  return out;
};

const saveCaps = () => {
  if (guestCapSet) memPrefs?.set('pk_packs', [...guestCapSet]);
  else {
    localStorage.pk_packs = JSON.stringify([...liveCapSet]);
    localStorage.pk_packs_off = JSON.stringify([...disabledCapSet]);
  }
  capVer.val++;
};

const capabilities = {
  has: t => effectiveCapSet().has(t),
  add(t) {
    if (guestCapSet) { guestCapSet.add(t); saveCaps(); return; }
    if (isBillingEnforced() && gatedCapSet.has(t) && !hasEntitledCap(t)) {
      entitle.gate(t, { src: 'pack_add' });
      return;
    }
    disabledCapSet.delete(t);
    liveCapSet.add(t);
    saveCaps();
  },
  delete(t) {
    if (t === 'core') return;
    if (guestCapSet) guestCapSet.delete(t);
    else { liveCapSet.delete(t); disabledCapSet.add(t); }
    saveCaps();
  },
  [Symbol.iterator]: () => effectiveCapSet()[Symbol.iterator]()
};

const isWorkoutActive = () => !!(state.kineActive || state.strWid || state.cardioLive || state.cardioActive);

const effectiveRoleMask = () => {
  const role = state.activeRole || 'owner';
  if (state.roleClaims?.exp && Date.now() / 1e3 > state.roleClaims.exp) return 0;
  let mask = ROLE_MASKS[role] ?? ROLE_MASKS.clinician_ro;
  if (role === 'owner') {
    if (state.cohortRole === 'guest' || state.cohortRole === 'revoked') mask &= ~PERM.MESH_POST;
    if (state.cohortRole === 'admin') mask |= PERM.COHORT_ADMIN;
    if (hasEntitledCap('role:mint')) mask |= PERM.ROLE_MINT;
  }
  return mask;
};

const can = req => {
  const bit = typeof req === 'string' ? (PERM[req] ?? 0) : Number(req || 0);
  return (effectiveRoleMask() & bit) === bit;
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
const sweepGuestOpfs = async () => {
  try {
    const root = await navigator.storage?.getDirectory?.();
    if (!root) return;
    for await (const [k] of root.entries()) {
      if (k.startsWith('guest_')) await root.removeEntry(k, { recursive: true }).catch(() => {});
    }
  } catch {}
};
const opfs = async (name = 'assets', opts = { create: true }) => {
  if (!can(PERM.WRITE_OWN) && opts?.create) throw Object.assign(new Error('RBAC: OPFS write denied'), { code: 'ERR_RBAC_DENIED' });
  const clean = String(name).replace(/^guest_/, '');
  return (await opfsRoot()).getDirectoryHandle(state.guestMode ? `guest_${clean}` : clean, opts);
};
const sha256Hex = async blob => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('');
const sumDir = async dir => {
  let n = 0;
  for await (const [, hdl] of dir.entries()) n += hdl.kind === 'file' ? (await hdl.getFile()).size : await sumDir(hdl);
  return n;
};

const GUEST_ASSET_CAP = 32 * 1024 * 1024;
let memAssets = new Map();
const sumMemAssets = () => {
  let n = 0;
  for (const b of memAssets.values()) n += b.size || b.byteLength || 0;
  return n;
};
const liveAssets = {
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
const assets = {
  async put(blob) {
    if (!can(PERM.WRITE_OWN)) throw Object.assign(new Error('RBAC: Asset write denied'), { code: 'ERR_RBAC_DENIED' });
    if (!state.guestMode) return liveAssets.put(blob);
    const nextBytes = sumMemAssets() + (blob.size || 0);
    if (nextBytes > GUEST_ASSET_CAP) throw new Error('Guest asset cap (32 MB) reached');
    const hash = await sha256Hex(blob);
    memAssets.set(hash, blob);
    return hash;
  },
  async get(hash) {
    if (!can(PERM.VAULT_SEC)) throw Object.assign(new Error('RBAC: Private vault asset access denied'), { code: 'ERR_RBAC_DENIED' });
    if (!state.guestMode) return liveAssets.get(hash);
    if (!memAssets.has(hash)) throw new Error('NotFoundError');
    return memAssets.get(hash);
  },
  async del(hash) {
    if (!can(PERM.VAULT_SEC)) throw Object.assign(new Error('RBAC: Asset delete denied'), { code: 'ERR_RBAC_DENIED' });
    if (!state.guestMode) return liveAssets.del(hash);
    memAssets.delete(hash);
  },
  async quota() {
    if (!state.guestMode) return liveAssets.quota();
    const est = await navigator.storage?.estimate?.() || {};
    const guestCv = await opfsRoot().then(r => r.getDirectoryHandle('guest_cv_clips')).then(sumDir).catch(() => 0);
    const mediaBytes = sumMemAssets() + guestCv;
    return { sqliteBytes: 0, mediaBytes, usage: mediaBytes, quota: est.quota || GUEST_ASSET_CAP, guestCap: GUEST_ASSET_CAP };
  }
};

const pipeStream = async (u8, st) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(st)).arrayBuffer());
const toB64u = u8 => btoa(Array.from(u8, b => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = s => {
  const b64 = String(s || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '=')), c => c.charCodeAt(0));
};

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
  toast(msg, undoFn, ms = 4000, actionLabel = 'Undo') {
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
    const el = h.div({ class: 'pk-toast' }, h.span(msg), undoFn ? h.button({ onclick: () => { dismiss(); undoFn(); } }, actionLabel) : null);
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
let sqlite3Mod = null, memDb = null, registeredSeeder = null, guestBlanked = false, savedLive = null;
const rpcWait = new Map();

const flushOutbox = async (resetDead = false) => {
  if (flushing || state.guestMode) return;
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
        await liveMesh.rpc('db', 'batch', [r.stmts]);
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
  if (state.guestMode || !state.roomId || !joinRoom) return;

  roomInst = joinRoom({ appId: state.appId || 'pocket-v1', password: state.roomPass || '' }, state.roomId);
  const rpcAct = roomInst.makeAction('rpc');
  const pubAct = roomInst.makeAction('pub');
  const snapAct = roomInst.makeAction('snap');

  sendRpc = (payload, target) => rpcAct.send(payload, { target });
  sendPub = payload => pubAct.send(payload);

  roomInst.onPeerJoin(({ peerId }) => {
    if (!state.guestMode) {
      state.phoneId = peerId;
      ui.toast('Companion linked');
      flushOutbox();
      entitle?.syncNative?.().catch(() => {});
    }
  });
  roomInst.onPeerLeave(({ peerId }) => { if (state.phoneId === peerId) state.phoneId = null; });

  rpcAct.onMessage(msg => {
    if (state.guestMode) return;
    if (!msg?.id && msg?.event) { events.emit(msg.event, msg.payload ?? msg); return; }
    const p = rpcWait.get(msg?.id);
    if (p) { rpcWait.delete(msg.id); msg.err ? p.rej(new Error(msg.err)) : p.res(msg.res); }
  });

  pubAct.onMessage((msg, { peerId }) => {
    if (state.guestMode) return;
    events.emit('mesh:event', { ...msg, peer: peerId });
    if (msg?.topic) events.emit(`mesh:${msg.topic}`, msg.payload);
  });

  snapAct.onMessage(async (chunk, { metadata: meta = {} }) => {
    if (state.guestMode) return;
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

const liveMesh = {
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
  publish(topic, payload) {
    if (/^(chat|proof)$/i.test(topic) && !can(PERM.MESH_POST)) throw Object.assign(new Error('RBAC: Mesh post denied'), { code: 'ERR_RBAC_DENIED' });
    sendPub?.({ topic, payload })?.catch?.(() => {});
    events.emit('mesh:event', { topic, payload, local: true });
  },
  flush: (resetDead = true) => flushOutbox(resetDead)
};

const mesh = {
  async rpc(ns, fn, args = []) {
    if (!state.guestMode) return liveMesh.rpc(ns, fn, args);
    if (ns === 'db' && fn === 'exportSnap' && memDb && sqlite3Mod?.capi?.sqlite3_js_db_export) {
      return sqlite3Mod.capi.sqlite3_js_db_export(memDb);
    }
    if (ns === 'health' && fn === 'sync') {
      if (guestBlanked && registeredSeeder) {
        guestBlanked = false;
        await registeredSeeder(rawDb, state.guestMode);
      }
      return { steps: [], hrv: [], rhr: [], sleep: [], workouts: [], body: [], cycle: [] };
    }
    if (ns === 'billing') return null;
    if (ns === 'auth') throw new Error('guest-sandbox');
    return null;
  },
  publish(topic, payload) {
    if (!state.guestMode) return liveMesh.publish(topic, payload);
    events.emit('mesh:event', { topic, payload, local: true, guest: true });
    events.emit(`mesh:${topic}`, payload);
  },
  flush: (resetDead = true) => state.guestMode ? Promise.resolve() : flushOutbox(resetDead)
};
events.on('mesh:reconnect', connectMesh);
events.on('outbox:flush', () => { if (!state.guestMode) flushOutbox(true); });

const inferTags = stmts => {
  const s = new Set();
  for (const [sql] of stmts) for (const m of sql.matchAll(/\b(?:INTO|UPDATE|FROM|TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+([a-z_]+)/gi)) s.add(m[1].toLowerCase());
  return [...s];
};
const normBind = p => p?.length ? p.map(v => v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v) : undefined;

const USER_WHERE = {
  sessions: `kind != 'ckpt' AND COALESCE(src,'') NOT LIKE 'seed%'`,
  daily_bio: `kind != 'jitai' AND COALESCE(meta,'') NOT LIKE '%"src":"seed"%'`,
  catalog: `id NOT LIKE 'seed%' AND COALESCE(spec,'') NOT LIKE '%"src":"seed"%'`,
  schedule: `id NOT LIKE 'seed%' AND COALESCE(spec,'') NOT LIKE '%"src":"seed"%'`,
  vault_items: `id NOT LIKE 'seed%' AND COALESCE(meta,'') NOT LIKE '%"src":"seed"%'`
};
const refreshGuestCount = () => {
  if (!memDb) { state.guestUserCount = 0; return 0; }
  let total = 0;
  for (const [tbl, wh] of Object.entries(USER_WHERE)) {
    try {
      const r = memDb.exec({ sql: `SELECT COUNT(*) AS c FROM ${tbl} WHERE ${wh}`, rowMode: 'object', returnValue: 'resultRows' });
      total += Number(r?.[0]?.c || 0);
    } catch {}
  }
  state.guestUserCount = total;
  return total;
};

const liveDb = {
  async query(sql, p = []) {
    const k = JSON.stringify([sql, p]);
    if (state.phoneId) {
      try {
        const rows = await liveMesh.rpc('db', 'query', [sql, p]);
        idbRun('cache', 'readwrite', s => s.put({ k, rows })).catch(() => {});
        return rows || [];
      } catch {}
    }
    if (globalThis.sqliteDb?.query) return globalThis.sqliteDb.query(sql, p);
    return (await idbRun('cache', 'readonly', s => s.get(k)))?.rows || [];
  },
  exec: (sql, p = [], tags) => liveDb.batch([[sql, p]], tags),
  async batch(stmts, tags) {
    const tg = tags?.length ? tags : inferTags(stmts);
    if (globalThis.sqliteDb?.batch) await globalThis.sqliteDb.batch(stmts);
    if (state.phoneId) {
      try { await liveMesh.rpc('db', 'batch', [stmts]); events.emit('db:changed', tg); return; } catch {}
    }
    await idbRun('outbox', 'readwrite', s => s.add({ stmts, tags: tg, tries: 0 }));
    events.emit('db:changed', tg);
  }
};

const rawDb = {
  async query(sql, p = []) {
    if (!memDb) return liveDb.query(sql, p);
    const bind = normBind(p);
    return memDb.exec({ sql, ...(bind ? { bind } : {}), rowMode: 'object', returnValue: 'resultRows' }) || [];
  },
  exec: (sql, p = [], tags) => rawDb.batch([[sql, p]], tags),
  async batch(stmts, tags) {
    if (!memDb) return liveDb.batch(stmts, tags);
    if (!stmts?.length) return;
    const tg = tags?.length ? tags : inferTags(stmts);
    memDb.exec('BEGIN');
    try {
      for (const [sql, p] of stmts) {
        const bind = normBind(p);
        memDb.exec(bind ? { sql, bind } : sql);
      }
      memDb.exec('COMMIT');
    } catch (e) {
      try { memDb.exec('ROLLBACK'); } catch {}
      throw e;
    }
    refreshGuestCount();
    events.emit('db:changed', tg);
  }
};

const stripSqlLiterals = s => String(s || '').replace(/'[^']*'/g, "''").replace(/\/\*[\s\S]*?\*\/|--.*$/gm, ' ').trim().replace(/;+\s*$/, '');
const WRITE_SQL_RE = /\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE|ATTACH|DETACH|VACUUM|PRAGMA\s+\w+\s*=)\b/i;
const SECRET_KV_RE = /^(pin_hash|vault_auth_key)$/i;

const assertWriteRbac = stmts => {
  if (can(PERM.WRITE_OWN)) return;
  if (!can(PERM.WRITE_PLAN)) {
    throw Object.assign(new Error('RBAC: Read-only session cannot modify database'), { code: 'ERR_RBAC_RO' });
  }
  for (const [sql] of stmts || []) {
    const clean = stripSqlLiterals(sql);
    if (!clean) continue;
    if (clean.includes(';')) throw Object.assign(new Error('RBAC: Multi-statement write blocked'), { code: 'ERR_RBAC_DENIED' });
    const m = clean.match(/^(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+([a-z_][a-z0-9_]*)\b/i);
    const tbl = m?.[1]?.toLowerCase();
    if (tbl !== 'catalog' && tbl !== 'schedule') {
      throw Object.assign(new Error(`RBAC: Role '${state.activeRole}' may only modify catalog and schedule`), { code: 'ERR_RBAC_DENIED' });
    }
  }
};

const db = {
  async query(sql, p = []) {
    const clean = stripSqlLiterals(sql);
    if (WRITE_SQL_RE.test(clean)) {
      assertWriteRbac([[sql, p]]);
    }
    if (!can(PERM.READ_BIO) && !can(PERM.READ_SESS)) {
      throw Object.assign(new Error('RBAC: Delegated session expired'), { code: 'ERR_RBAC_EXPIRED' });
    }
    if (!can(PERM.VAULT_SEC) && /\bvault_items\b/i.test(clean)) return [];
    const rows = await rawDb.query(sql, p);
    if (!can(PERM.VAULT_SEC) && /\bkv_cfg\b/i.test(clean)) {
      return rows.filter(r => !SECRET_KV_RE.test(r?.k || ''));
    }
    return rows;
  },
  exec: (sql, p = [], tags) => db.batch([[sql, p]], tags),
  async batch(stmts, tags) {
    assertWriteRbac(stmts);
    return rawDb.batch(stmts, tags);
  }
};

const importEd25519Pub = async b64 => {
  const raw = fromB64u(b64);
  const spki = raw.length === 32 ? (() => { const u = new Uint8Array(44); u.set(ED25519_SPKI_PFX); u.set(raw, 12); return u; })() : raw;
  return crypto.subtle.importKey('spki', spki, { name: 'Ed25519' }, false, ['verify']);
};

const verifySignedToken = async (tok, expectedPrefix = null) => {
  try {
    if (typeof tok !== 'string') return null;
    const parts = tok.trim().split('.');
    if (parts.length !== 3) return null;
    const [pfx, b64P, b64S] = parts;
    if (expectedPrefix && pfx !== expectedPrefix) return null;
    const msg = new TextEncoder().encode(`${pfx}.${b64P}`);
    const sig = fromB64u(b64S);
    const claims = JSON.parse(new TextDecoder().decode(fromB64u(b64P)));

    if (pfx === 'pck1') {
      if (!appConfig.entitlementPubKey) return null;
      const key = await importEd25519Pub(appConfig.entitlementPubKey);
      if (!(await crypto.subtle.verify('Ed25519', key, sig, msg))) return null;
    } else if (pfx === 'pckh') {
      const sec = state.roomPass || appConfig.secret || '';
      if (!sec || (claims.appId && claims.appId !== state.appId)) return null;
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(sec), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
      if (!(await crypto.subtle.verify('HMAC', key, sig, msg))) return null;
    } else if (pfx === 'pckr') {
      if (!claims.iss) return null;
      const key = await importEd25519Pub(claims.iss);
      if (!(await crypto.subtle.verify('Ed25519', key, sig, msg))) return null;
    } else return null;

    const nowS = Date.now() / 1e3;
    const graceS = !navigator.onLine ? Number(claims.grace || (pfx === 'pckr' ? 0 : 1209600)) : 0;
    if (claims.exp && nowS > claims.exp + graceS) return null;
    return { ...claims, _pfx: pfx, _inGrace: Boolean(claims.exp && nowS > claims.exp) };
  } catch {
    return null;
  }
};

const ensureVaultAuthKey = async () => {
  const rows = await rawDb.query(`SELECT v FROM kv_cfg WHERE k='vault_auth_key'`).catch(() => []);
  const saved = rows[0]?.v ? parseJson(rows[0].v, null) : null;
  if (saved?.priv && saved?.pubSpki) return saved;
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const priv = toB64u(new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey)));
  const pubSpki = toB64u(new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey)));
  const rec = { priv, pubSpki, created: Date.now() };
  await rawDb.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('vault_auth_key',?)`, [JSON.stringify(rec)], ['kv_cfg']);
  return rec;
};

const signRoleToken = async claims => {
  const { priv, pubSpki } = await ensureVaultAuthKey();
  const key = await crypto.subtle.importKey('pkcs8', fromB64u(priv), { name: 'Ed25519' }, false, ['sign']);
  const payload = { rid: crypto.randomUUID(), iat: Math.floor(Date.now() / 1e3), iss: pubSpki, ...claims };
  const b64P = toB64u(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(`pckr.${b64P}`)));
  return { token: `pckr.${b64P}.${toB64u(sig)}`, claims: payload };
};

const detectOfflineCurrency = () => {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (/^Europe\/Zurich|^Europe\/Vaduz/i.test(tz)) return 'CHF';
    if (/^Europe\/London|^Europe\/Belfast/i.test(tz)) return 'GBP';
    if (/^Europe\/Warsaw/i.test(tz)) return 'PLN';
    if (/^Europe\//i.test(tz)) return 'EUR';
    if (/^Asia\/Tokyo/i.test(tz)) return 'JPY';
    if (/^Asia\/Seoul/i.test(tz)) return 'KRW';
    if (/^Asia\/(Kolkata|Calcutta)/i.test(tz)) return 'INR';
    if (/^America\/(Sao_Paulo|Fortaleza|Recife|Manaus)/i.test(tz)) return 'BRL';
    if (/^America\/(Mexico_City|Monterrey|Cancun|Tijuana)/i.test(tz)) return 'MXN';
    if (/^America\/(Toronto|Vancouver|Montreal|Edmonton|Halifax)/i.test(tz)) return 'CAD';
    if (/^Australia\//i.test(tz)) return 'AUD';
    const reg = (navigator.language || 'en-US').split(/[-_]/)[1]?.toUpperCase();
    return REGION_CUR[reg] || 'USD';
  } catch {
    return 'USD';
  }
};

const formatPppSku = (skuId, def, cur) => {
  const [mul, dec] = PPP_BANDS[cur] || PPP_BANDS.USD;
  const base = Number(def.baseUsd || 0) * mul;
  let amt = base;
  if (dec === 0) {
    const step = cur === 'KRW' ? 100 : 10;
    amt = Math.max(step, Math.round(base / step) * step);
  } else if (mul !== 1) {
    amt = Math.floor(base) + (base - Math.floor(base) < 0.5 ? 0.49 : 0.99);
  }
  const displayPrice = new Intl.NumberFormat(navigator.language || 'en-US', {
    style: 'currency', currency: cur, minimumFractionDigits: dec, maximumFractionDigits: dec
  }).format(amt);
  return { sku: skuId, ...def, amount: amt, currency: cur, displayPrice };
};

let customPaywallRenderer = null;
let recomputeBusy = false;

const recomputeAccess = async () => {
  if (recomputeBusy || state.guestMode) return;
  recomputeBusy = true;
  try {
    const rows = await rawDb.query(`SELECT id,kind,meta FROM vault_items WHERE kind IN ('grant','role')`).catch(() => []);
    const revokedIds = new Set();
    const grantTokens = [], roleRows = [];

    for (const r of rows) {
      const m = parseJson(r.meta, {});
      if (m?.revoked && (m.rid || m.gid)) revokedIds.add(m.rid || m.gid);
      else if (r.kind === 'grant' && m?.token) grantTokens.push(m.token);
      else if (r.kind === 'role' && m?.token) roleRows.push(m.token);
    }

    const validGrants = [];
    const nextCaps = new Set();
    let topTier = 'free', maxExp = 0, inGrace = false, hasTrial = false;
    const sources = new Set();
    const skusCfg = appConfig.billing?.skus || {};

    for (const tok of grantTokens) {
      const c = await verifySignedToken(tok);
      if (!c || (c._pfx !== 'pck1' && c._pfx !== 'pckh')) continue;
      if (c.gid && revokedIds.has(c.gid)) continue;
      validGrants.push(c);
      if (c.src) sources.add(c.src);
      if (c._inGrace) inGrace = true;
      if (c.trial) hasTrial = true;
      if (c.exp && c.exp > maxExp) maxExp = c.exp;
      const skuDef = c.sku ? skusCfg[c.sku] : null;
      const tier = c.tier || skuDef?.tier || 'pro';
      if (tier === 'coach' || (tier === 'pro' && topTier === 'free')) topTier = tier;
      for (const cap of [...(c.caps || []), ...(skuDef?.caps || [])]) nextCaps.add(cap);
      for (const t of c.tiers || []) nextCaps.add(t.includes(':') ? t : `opt-in:${t}`);
    }

    if (state.roleClaims?.rid && revokedIds.has(state.roleClaims.rid)) {
      state.activeRole = 'expired';
    }
    if (state.cohortId) {
      for (const tok of roleRows) {
        const c = await verifySignedToken(tok, 'pckr');
        if (!c || c.cid !== state.cohortId) continue;
        if (c.rid && revokedIds.has(c.rid)) { state.cohortRole = 'revoked'; continue; }
        const pinnedIss = prefs.get(`cohort_iss_${c.cid}`, '');
        if (!pinnedIss || pinnedIss === c.iss) {
          if (!pinnedIss) prefs.set(`cohort_iss_${c.cid}`, c.iss);
          state.cohortRole = c.role || 'member';
        }
      }
    }

    grantCapSet.clear();
    nextCaps.forEach(c => grantCapSet.add(c));
    capVer.val++;

    const nextEnt = {
      tier: topTier,
      active: topTier !== 'free',
      caps: [...grantCapSet],
      exp: maxExp || null,
      inGrace,
      trial: hasTrial,
      sources: [...sources],
      enforced: isBillingEnforced()
    };
    state.entitlement = nextEnt;
    events.emit('entitle:changed', nextEnt);
    if (manifestMods.size) await syncPackModules();
  } finally {
    recomputeBusy = false;
  }
};

const rbac = {
  PERM,
  can,
  async mint({ role = 'clinician_ro', cid = '', ttlDays = 30, scope = '' } = {}) {
    if (state.activeRole !== 'owner') throw Object.assign(new Error('RBAC: Only owner can mint role links'), { code: 'ERR_RBAC_DENIED' });
    const needsCoachEnt = role === 'coach' || (cid && role === 'admin');
    if (needsCoachEnt && !hasEntitledCap('role:mint')) {
      entitle.gate('role:mint', { src: `mint_${role}` });
      return null;
    }
    if (cid && !can(PERM.COHORT_ADMIN) && !hasEntitledCap('role:mint')) {
      throw Object.assign(new Error('RBAC: Cohort admin required'), { code: 'ERR_RBAC_DENIED' });
    }
    const exp = Math.floor(Date.now() / 1e3) + Math.max(1, ttlDays) * 86400;
    const { token, claims } = await signRoleToken({
      role, cid: cid || undefined, scope: scope || undefined, exp,
      ...(cid ? {} : { roomId: state.roomId || undefined, roomPass: state.roomPass || undefined })
    });
    if (cid) prefs.set(`cohort_iss_${cid}`, claims.iss);
    const url = cid
      ? await share.packLink({ cohortId: cid, roleToken: token, roomId: state.roomId || undefined })
      : `${location.origin}${location.pathname}#role=${token}`;
    return { token, url, claims };
  },
  async activateRole(token, { persist = true } = {}) {
    const c = await verifySignedToken(token, 'pckr');
    if (!c) { ui.toast('Invalid or expired access token'); return false; }
    const revRows = await rawDb.query(`SELECT meta FROM vault_items WHERE id=?`, [`rev:${c.rid}`]).catch(() => []);
    if (revRows.length) { ui.toast('Access token has been revoked'); return false; }

    if (c.cid) {
      const pinned = prefs.get(`cohort_iss_${c.cid}`, '');
      if (pinned && pinned !== c.iss) { ui.toast('Cohort issuer mismatch'); return false; }
      if (!pinned) prefs.set(`cohort_iss_${c.cid}`, c.iss);
      state.cohortId = localStorage.pk_cohort = c.cid;
      state.cohortRole = c.role || 'member';
      if (persist) {
        await rawDb.exec(
          `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`,
          [`role:${c.rid}`, 'role', Date.now(), '', JSON.stringify({ rid: c.rid, cid: c.cid, role: c.role, token })],
          ['vault_items']
        );
      }
      capVer.val++;
      if (manifestMods.size) await syncPackModules();
      events.emit('rbac:changed', { activeRole: state.activeRole, cohortRole: state.cohortRole, claims: c });
      return true;
    }

    if (c.role === 'coach' || c.role === 'clinician_ro') {
      state.roleClaims = c;
      state.activeRole = c.role;
      if (c.roomId && !state.guestMode) {
        state.roomId = c.roomId;
        state.roomPass = c.roomPass || '';
        connectMesh();
      }
      events.emit('rbac:changed', { activeRole: c.role, cohortRole: state.cohortRole, claims: c });
      ui.toast(`Viewing as ${c.role === 'coach' ? 'Coach (Plan Write)' : 'Clinician (Read-Only)'}`);
      return true;
    }
    return false;
  },
  async revoke(rid) {
    if (!rid || (!can(PERM.VAULT_SEC) && !can(PERM.COHORT_ADMIN))) {
      throw Object.assign(new Error('RBAC: Revoke denied'), { code: 'ERR_RBAC_DENIED' });
    }
    const meta = { rid, revoked: true, ts: Date.now() };
    await rawDb.exec(
      `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`,
      [`rev:${rid}`, 'role', Date.now(), '', JSON.stringify(meta)],
      ['vault_items']
    );
    liveMesh.publish('rbac:revoke', meta);
    await recomputeAccess();
  },
  exitRole() {
    state.roleClaims = null;
    state.activeRole = 'owner';
    state.roomId = appConfig.room || localStorage.pk_room || '';
    state.roomPass = appConfig.password || appConfig.secret || localStorage.pk_pass || '';
    connectMesh();
    events.emit('rbac:changed', { activeRole: 'owner', cohortRole: state.cohortRole, claims: null });
    ui.toast('Returned to Owner Vault');
  }
};

const entitle = {
  has: hasEntitledCap,
  isGated: cap => isBillingEnforced() && gatedCapSet.has(cap),
  setRenderer(fn) { customPaywallRenderer = typeof fn === 'function' ? fn : null; },
  async quote({ force = false } = {}) {
    const skusCfg = appConfig.billing?.skus || {};
    const skuIds = Object.keys(skusCfg);
    if (!skuIds.length) return { channel: 'none', currency: 'USD', allowExternalLink: true, items: [] };

    if (!state.guestMode && state.phoneId && appConfig.billing?.channel !== 'web') {
      try {
        const nat = await liveMesh.rpc('billing', 'catalog', [skuIds]);
        if (nat?.items?.length) {
          const res = {
            channel: 'native', storefront: nat.storefront || '', currency: nat.currency || 'USD',
            allowExternalLink: nat.allowExternalLink ?? false,
            items: nat.items.map(it => ({ ...skusCfg[it.sku], ...it }))
          };
          state.priceCatalog = res;
          return res;
        }
      } catch {}
    }

    if (!force) {
      const cachedRows = await rawDb.query(`SELECT v FROM kv_cfg WHERE k='price_quote'`).catch(() => []);
      const cached = cachedRows[0]?.v ? parseJson(cachedRows[0].v, null) : null;
      if (cached?.items?.length && Date.now() - (cached.ts || 0) < 7 * 864e5) {
        state.priceCatalog = cached;
        return cached;
      }
    }

    if (navigator.onLine && appConfig.billing?.quoteUrl) {
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        const u = new URL(appConfig.billing.quoteUrl, location.origin);
        u.searchParams.set('skus', skuIds.join(','));
        u.searchParams.set('locale', navigator.language || 'en-US');
        u.searchParams.set('tz', tz);
        const r = await fetch(u, { signal: AbortSignal.timeout?.(3500) });
        if (r.ok) {
          const q = await r.json();
          if (q?.items?.length) {
            const res = {
              channel: 'web_mor', currency: q.currency || 'USD', country: q.country || '',
              vatIncluded: !!q.vatIncluded, pppBadge: q.pppBadge || '', allowExternalLink: true,
              ts: Date.now(), items: q.items.map(it => ({ ...skusCfg[it.sku], ...it }))
            };
            if (can(PERM.WRITE_OWN)) {
              rawDb.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('price_quote',?)`, [JSON.stringify(res)], ['price_internal']).catch(() => {});
            }
            state.priceCatalog = res;
            return res;
          }
        }
      } catch {}
    }

    const cur = detectOfflineCurrency();
    const fallback = {
      channel: 'offline_est', currency: cur, estimated: true, allowExternalLink: true,
      items: skuIds.map(id => formatPppSku(id, skusCfg[id], cur))
    };
    state.priceCatalog = fallback;
    return fallback;
  },
  async activateGrant(token, { silent = false } = {}) {
    const c = await verifySignedToken(token);
    if (!c || (c._pfx !== 'pck1' && c._pfx !== 'pckh')) {
      if (!silent) ui.toast('Invalid or expired license key');
      return false;
    }
    const id = `grant:${c.gid || (await sha256Hex(new Blob([token]))).slice(0, 16)}`;
    await rawDb.exec(
      `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`,
      [id, 'grant', Date.now(), '', JSON.stringify({ gid: c.gid, tier: c.tier, sku: c.sku, src: c.src || 'web', exp: c.exp, token })],
      ['vault_items']
    );
    await recomputeAccess();
    if (!silent) ui.toast(`Unlocked ${(state.entitlement?.tier || 'Pro').toUpperCase()} entitlements`);
    return true;
  },
  async syncNative() {
    if (state.guestMode || !state.phoneId) return false;
    const res = await liveMesh.rpc('billing', 'restore', []).catch(() => null);
    const list = Array.isArray(res) ? res : (res?.grants || []);
    for (const g of list) if (g?.token || typeof g === 'string') await entitle.activateGrant(g.token || g, { silent: true });
    await recomputeAccess();
    return list.length > 0;
  },
  async purchase(skuId) {
    const cat = state.priceCatalog || await entitle.quote();
    if (cat.channel === 'native' && state.phoneId) {
      const res = await liveMesh.rpc('billing', 'purchase', [skuId]);
      if (res?.token) await entitle.activateGrant(res.token);
      else await recomputeAccess();
      return !!res;
    }
    if (cat.channel === 'native' && !cat.allowExternalLink) {
      ui.toast('Complete purchase through the companion mobile app');
      return false;
    }
    const base = appConfig.billing?.checkoutUrl;
    if (!base) { ui.toast('Paste a pck1... license key below to unlock offline'); return false; }
    const u = new URL(base, location.origin);
    u.searchParams.set('sku', skuId);
    u.searchParams.set('currency', cat.currency || 'USD');
    u.searchParams.set('return_url', `${location.origin}${location.pathname}`);
    window.open(u.href, '_blank', 'noopener');
    return true;
  },
  async restore() {
    const ok = await entitle.syncNative();
    await recomputeAccess();
    ui.toast(state.entitlement?.active ? `Active: ${state.entitlement.tier.toUpperCase()}` : (ok ? 'Purchases synced' : 'No active purchases found'));
    return !!state.entitlement?.active;
  },
  openPaywall(rawMeta = {}) {
    const meta = typeof rawMeta === 'string' ? { cap: rawMeta, src: rawMeta } : rawMeta;
    const cap = meta.cap || 'opt-in:pro-lab';
    const src = meta.src || cap;
    const workout = isWorkoutActive();
    if (state.activeRole === 'clinician_ro') return false;
    if (meta.soft && (workout || prefs.get(`pw_snooze_${src}`, 0) > Date.now())) return false;

    const req = { ...meta, cap, src, workoutActive: workout, handled: false };
    events.emit('paywall:open', req);
    if (req.handled) return true;
    if (customPaywallRenderer) { customPaywallRenderer(req); return true; }

    const catS = vState(state.priceCatalog || {
      channel: 'offline_est', currency: detectOfflineCurrency(), estimated: true,
      items: Object.entries(appConfig.billing?.skus || {}).map(([id, d]) => formatPppSku(id, d, detectOfflineCurrency()))
    });
    entitle.quote().then(q => { catS.val = q; }).catch(() => {});
    const licS = vState('');

    const dlg = ui.sheet(h.div({ style: 'display:grid;gap:10px' },
      workout ? h.button({ 'data-on': true, onclick: () => dlg.close() }, '← Workout Active · Return to Timer') : null,
      h.div(
        h.b(meta.title || (cap === 'role:mint' ? 'Unlock Coach & Cohort Hosting' : cap === 'opt-in:studio' ? 'Unlock AI Camera Form Studio' : 'Unlock Pro-Lab Analytics')),
        h.div({ style: 'font-size:12.5px;opacity:.8;margin-top:2px' },
          'Your core logs, backups, and exports stay local & free. Upgrade across all paired devices with offline capability tokens.')
      ),
      () => {
        const cat = catS.val;
        const rel = (cat.items || []).filter(it => !cap || (it.caps || []).includes(cap) || it.tier === 'coach');
        const list = rel.length ? rel : (cat.items || []);
        return h.div({ style: 'display:grid;gap:8px' },
          ...list.map(it => h.div({ class: 'pk-card', style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' },
            h.div({ style: 'margin-right:auto' },
              h.b(`${(it.tier || 'Pro').toUpperCase()} · ${it.displayPrice || ('$' + it.baseUsd)}/${it.period || 'yr'}`),
              h.div({ style: 'font-size:12px;opacity:.75' },
                [it.trialDays ? `${it.trialDays}-day free trial` : '', cat.pppBadge || '', cat.vatIncluded ? 'VAT incl.' : '', cat.estimated ? `Est. ${cat.currency} regional price` : ''].filter(Boolean).join(' · ') || 'Cross-device offline license')
            ),
            h.button({ 'data-on': true, onclick: async () => {
              const ok = await entitle.purchase(it.sku);
              if (ok && hasEntitledCap(cap)) { dlg.close(); meta.onUnlock?.(); }
            } }, it.trialDays ? 'Start Trial' : 'Unlock')
          ))
        );
      },
      h.details({ class: 'pk-card' },
        h.summary('Activate Offline License Key (pck1...)'),
        h.div({ style: 'display:flex;gap:6px;margin-top:8px' },
          h.input({
            placeholder: 'pck1...', style: 'flex:1;padding:6px 8px;border:1px solid var(--bd);border-radius:8px;background:var(--bg);color:inherit',
            oninput: e => { licS.val = e.target.value; }
          }),
          h.button({ 'data-on': true, onclick: async () => {
            if (await entitle.activateGrant(licS.val)) { dlg.close(); meta.onUnlock?.(); }
          } }, 'Activate')
        )
      ),
      h.div({ style: 'display:flex;gap:8px;flex-wrap:wrap' },
        h.button({ onclick: async () => { if (await entitle.restore() && hasEntitledCap(cap)) { dlg.close(); meta.onUnlock?.(); } } }, 'Restore Purchases'),
        !state.guestMode && !workout ? h.button({ onclick: () => { dlg.close(); guest.enter(); } }, 'Try in Guest Sandbox') : null,
        h.button({ style: 'margin-left:auto', onclick: () => {
          prefs.set(`pw_snooze_${src}`, Date.now() + 864e5);
          dlg.close();
        } }, 'Not now (24h)')
      )
    ));
    return true;
  },
  gate(cap, rawMeta = {}, onPass) {
    if (hasEntitledCap(cap)) { onPass?.(); return true; }
    const meta = typeof rawMeta === 'string' ? { src: rawMeta } : rawMeta;
    entitle.openPaywall({ ...meta, cap, onUnlock: onPass });
    return false;
  }
};

events.on('mesh:rbac:revoke', async d => {
  if (!d?.rid) return;
  await rawDb.exec(
    `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`,
    [`rev:${d.rid}`, 'role', d.ts || Date.now(), '', JSON.stringify({ rid: d.rid, revoked: true })],
    ['vault_items']
  ).catch(() => {});
  recomputeAccess();
});
events.on('db:changed', tags => {
  if (tags.includes('*') || tags.includes('vault_items')) recomputeAccess();
});
globalThis.addEventListener?.('online', () => { recomputeAccess(); flushOutbox(false); });

const DEF_QUIET = { startM: 1320, endM: 420, syncSleep: true, bufferM: 15, autoShift: true, allow: ['wake_alarm', 'race'] };
const quietSpans = (s, e) => s < e ? [[s, e]] : [[0, e], [s, 1440]];
const inQuietM = (m, s, e) => s < e ? (m >= s && m < e) : (m >= s || m < e);
const dayIso = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
const addDays = (iso, d) => new Date(Date.parse(iso + 'T00:00:00Z') + d * 864e5).toISOString().slice(0, 10);
const fmtM = m => m == null ? '--:--' : `${String((m / 60) | 0).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const parseJson = (s, d = {}) => typeof s === 'string' ? (() => { try { return JSON.parse(s); } catch { return d; } })() : (s ?? d);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const circDiffM = (a, b) => { const d = ((a - b + 720) % 1440 + 1440) % 1440 - 720; return d; };
const nextTsForMin = m => { const d = new Date(); d.setHours((m / 60) | 0, m % 60, 0, 0); if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); return d.getTime(); };

const DEF_NOTIF = {
  ch: { inapp: 1, web: 1, native: 1, mesh: 1 },
  dailyCap: 3, quiet: [1320, 420], autoSleep: 1, dnd: 0, webhook: ''
};

const createNotify = ({ db, state, ui, audio, mesh, events, clock, getQuietBounds }) => {
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const cfg = () => ({ ...DEF_NOTIF, ...(state.notifCfg || {}) });
  const quietWin = c => getQuietBounds?.() || c.quiet;
  const activeSession = isWorkoutActive;
  const timers = new Map();
  let log = [], queue = [], lastCheckMin = -1;

  const saveKv = (k, v, tag = 'notif_internal') =>
    can(PERM.WRITE_OWN) ? db.exec('INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)', [k, JSON.stringify(v)], [tag]).catch(() => {}) : Promise.resolve();

  const hydrate = async () => {
    log = []; queue = [];
    const rows = await db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('notif_cfg','notif_log','notif_queue')`).catch(() => []);
    let foundCfg = null;
    for (const { k, v } of rows) {
      const p = parseJson(v, null);
      if (k === 'notif_cfg' && p) foundCfg = { ...DEF_NOTIF, ...p };
      if (k === 'notif_log' && Array.isArray(p)) log = p.slice(-64);
      if (k === 'notif_queue' && Array.isArray(p)) queue = p;
    }
    state.notifCfg = foundCfg || { ...DEF_NOTIF };
  };

  const dispatch = async n => {
    const c = cfg(), vis = document.visibilityState === 'visible', isGuest = !!state.guestMode;
    if ((vis && c.ch.inapp && !n.forceNative) || isGuest) {
      if (vis) {
        ui.toast(`${n.title}${n.body ? ' — ' + n.body : ''}`, n.undo, n.ttlMs || 4500, n.undoLabel);
        if (n.prio === 'urgent' || n.cat === 'alarm') {
          audio.duck(600); audio.beep(880, 140);
          if (!isGuest && state.phoneId) mesh.rpc('haptics', 'impact', ['HEAVY']).catch(() => {});
        }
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
    const c = cfg(), day = dayIso(), urgent = n.prio === 'urgent' || n.cat === 'alarm';
    if (c.dnd && !urgent) return false;
    if (n.dedupKey && log.some(e => e.k === n.dedupKey)) return false;
    if (!urgent && n.cat === 'nudge' && !n.jitaiManaged) {
      if (activeSession()) return false;
      const ctxFlags = [].concat(state.dailyReadiness?.ctx || []);
      if (ctxFlags.includes('race')) return false;
      if (!n.gentle && ctxFlags.some(k => /^(illness|injury|travel)$/.test(k))) return false;
      if (log.filter(e => e.d === day && e.c === 'nudge').length >= c.dailyCap) return false;
    }
    log = [...log.slice(-63), { k: n.dedupKey || n.id, d: day, c: n.cat || 'nudge' }];
    saveKv('notif_log', log);
    const [qs, qe] = quietWin(c);
    if (!urgent && !n.bypassQuiet && inQuietM(nowMin(), qs, qe)) {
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
    const [qs, qe] = quietWin(cfg());
    if (inQuietM(curMin, qs, qe) || activeSession()) return;
    const batch = queue.splice(0);
    saveKv('notif_queue', []);
    await dispatch(batch.length === 1 ? batch[0] : {
      id: 'digest:' + dayIso(), cat: 'nudge', prio: 'normal',
      title: `${batch.length} Morning Updates`, body: batch.map(x => x.title).join(' · ')
    });
  };

  const schedule = async items => {
    const list = [].concat(items || []).filter(n => n?.id);
    if (!list.length) return;
    cancel(list.map(n => n.id));
    if (!state.guestMode && state.phoneId && cfg().ch.native) {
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
    if (!state.guestMode && state.phoneId && list.length) mesh.rpc('notify', 'cancel', [list]).catch(() => {});
  };

  clock.on(() => flushQueue());
  events.on('native:action', d => events.emit('notify:action', d));
  events.on('mesh:native:action', d => events.emit('native:action', d));
  events.on('mesh:notify:relay', d => { if (d && !document.hidden) dispatch({ ...d, forceNative: false }); });
  events.on('backup:restored', hydrate);
  events.on('db:changed', tags => { if (tags.includes('*')) hydrate(); });
  navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.type === 'notify:action') events.emit('native:action', e.data.payload); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !state.guestMode) navigator.clearAppBadge?.().catch(() => {}); });

  return { send, schedule, cancel, flushQueue, hydrate };
};

const DEF_JITAI = {
  capDay: 2, minGapMin: 180, quietStart: 1320, quietEnd: 420,
  customQuiet: false, paused: false, fired: { day: '', n: 0, ts: 0 }
};
const JITAI_COOLS = [0, 0, 1, 3, 7];
const JITAI_ACTIONS = [
  { id: 'DONE', title: 'Done' },
  { id: 'SNOOZE', title: 'Snooze +15m' },
  { id: 'DISMISS', title: 'Dismiss' }
];
const NORM_JITAI_ACT = { DONE: 'acted', SNOOZE: 'snoozed', DISMISS: 'dismissed', acted: 'acted', snoozed: 'snoozed', dismissed: 'dismissed', expired: 'expired' };

const createJitai = ({ db, state, ui, notify, events, clock, getQuietBounds }) => {
  let cfg = { ...DEF_JITAI, fired: { ...DEF_JITAI.fired } }, mem = {}, lastExpMin = -1;
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const syncState = () => { state.jitaiCfg = { ...cfg, fired: { ...cfg.fired } }; state.jitaiState = { ...mem }; };
  const setPassive = (id, entry) => {
    const next = { ...(state.jitaiPassive || {}) };
    entry ? (next[id] = entry) : delete next[id];
    state.jitaiPassive = next;
  };
  const quietWin = () => (!cfg.customQuiet && getQuietBounds?.()) || [cfg.quietStart, cfg.quietEnd];

  const persist = () => {
    syncState();
    if (!can(PERM.WRITE_OWN)) return Promise.resolve();
    return db.batch([
      ['INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)', ['jitai_cfg', JSON.stringify(cfg)]],
      ['INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)', ['jitai_state', JSON.stringify(mem)]]
    ], ['jitai_internal']).catch(() => {});
  };

  const hydrate = async () => {
    cfg = { ...DEF_JITAI, fired: { ...DEF_JITAI.fired } };
    mem = {};
    const rows = await db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('jitai_cfg','jitai_state')`).catch(() => []);
    for (const { k, v } of rows) {
      const p = parseJson(v, null);
      if (k === 'jitai_cfg' && p) cfg = { ...DEF_JITAI, ...p, fired: { ...DEF_JITAI.fired, ...(p.fired || {}) } };
      if (k === 'jitai_state' && p && typeof p === 'object') mem = p;
    }
    syncState();
  };

  const scheduleOs = (id, r, p, atTs) => notify.schedule({
    id: `jitai:${id}`, at: atTs, cat: 'nudge', prio: p.prio || 'normal',
    title: p.title, body: p.body || '', jitaiManaged: true,
    bypassQuiet: !!p.allowMuted, group: `jitai:${id}`,
    actionTypeId: 'JITAI_ACTIONS', actions: JITAI_ACTIONS
  });

  const record = async (id, rawAct, extra = {}) => {
    if (!id) return;
    const act = NORM_JITAI_ACT[rawAct] || rawAct;
    const ts = Date.now(), m = nowMin();
    const r = (mem[id] ||= { baseMin: extra.baseMin ?? m, shiftMin: 0, sSnz: 0, sDis: 0, coolUntil: 0, lastTs: 0, emaAct: null, nAct: 0 });
    const lat = r.lastTs ? Math.round((ts - r.lastTs) / 1e3) : -1;

    if (act === 'acted') {
      r.sDis = 0; r.coolUntil = 0; r.sSnz = 0; r.pending = null;
      r.nAct = (r.nAct || 0) + 1;
      r.emaAct = r.emaAct == null ? m : (r.emaAct + Math.round(circDiffM(m, r.emaAct) * 0.3) + 1440) % 1440;
      const target = (r.baseMin + r.shiftMin + 1440) % 1440;
      const diff = circDiffM(r.emaAct, target);
      if (r.nAct >= 3 && Math.abs(diff) > 15) r.shiftMin = clamp(r.shiftMin + Math.sign(diff) * 15, -120, 120);
      notify.cancel(`jitai:${id}`);
      setPassive(id, null);
    } else if (act === 'snoozed') {
      const snz = extra.snoozeMin || 15;
      if (++r.sSnz >= 2) {
        r.shiftMin = clamp(r.shiftMin + snz, -120, 120);
        r.sSnz = 0;
      }
      if (r.lastSpec) {
        const nextAt = ts + snz * 6e4;
        r.pending = { ts: nextAt, title: r.lastSpec.title };
        scheduleOs(id, r, r.lastSpec, nextAt);
      }
    } else if (act === 'dismissed' || act === 'expired') {
      r.sDis = Math.min(4, (r.sDis || 0) + 1);
      r.coolUntil = ts + JITAI_COOLS[r.sDis] * 864e5;
      r.pending = null;
      notify.cancel(`jitai:${id}`);
      if (act === 'dismissed') setPassive(id, null);
    }

    if (can(PERM.WRITE_OWN)) {
      await db.exec(
        'INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,9)',
        [dayIso(ts), 'jitai', `${id}:${ts}`, act === 'suppressed' || act === 'expired' ? -1 : lat, JSON.stringify({
          act, shiftMin: r.shiftMin, localMin: m, reason: extra.reason || '',
          ctx: [].concat(state.dailyReadiness?.ctx || []), ...extra
        })],
        ['daily_bio']
      ).catch(() => {});
    }
    await persist();
  };

  const propose = async p => {
    if (!p?.id || !p?.title) return false;
    const ts = Date.now(), d = dayIso(ts), m = nowMin();
    const baseMin = p.baseMin ?? (p.at ? (new Date(p.at).getHours() * 60 + new Date(p.at).getMinutes()) : m);
    const r = (mem[p.id] ||= { baseMin, shiftMin: 0, sSnz: 0, sDis: 0, coolUntil: 0, lastTs: 0, emaAct: null, nAct: 0 });
    r.baseMin = baseMin;
    r.lastSpec = { title: p.title, body: p.body || '', prio: p.prio || 'normal', allowMuted: !!p.allowMuted };

    if (cfg.fired.day !== d) cfg.fired = { day: d, n: 0, ts: 0 };
    const [qs, qe] = quietWin();
    const ctxFlags = [].concat(state.dailyReadiness?.ctx || []);
    const active = isWorkoutActive();
    const ctxMute = active || (!p.allowMuted && ctxFlags.some(k => /^(illness|injury|race)$/i.test(k)));
    const reason = cfg.paused ? 'paused'
      : ctxMute ? 'context'
      : (!p.scheduleOnly && !p.allowMuted && inQuietM(m, qs, qe)) ? 'quiet'
      : ts < (r.coolUntil || 0) ? 'throttle'
      : cfg.fired.n >= clamp(cfg.capDay ?? 2, 0, 4) ? 'cap'
      : (cfg.fired.ts && ts - cfg.fired.ts < (cfg.minGapMin ?? 180) * 6e4) ? 'gap'
      : (p.ctxGate && !p.ctxGate(state)) ? 'gate' : '';

    if (reason) {
      setPassive(p.id, { id: p.id, title: p.title, body: p.body || '', ts, reason, action: p.action });
      await record(p.id, 'suppressed', { reason, baseMin });
      return false;
    }

    const effMin = (baseMin + r.shiftMin + 1440) % 1440;
    const effAt = p.at ? (p.at + r.shiftMin * 6e4) : nextTsForMin(effMin);
    r.lastTs = ts;
    r.pending = { ts: p.scheduleOnly ? effAt : ts, title: p.title };
    cfg.fired.n++;
    cfg.fired.ts = ts;
    await persist();

    const silent = (r.sDis || 0) >= 4 || p.channel === 'silent';
    if (silent) {
      setPassive(p.id, { id: p.id, title: p.title, body: p.body || '', ts, reason: 'demoted', action: p.action });
      return true;
    }
    setPassive(p.id, null);
    if (p.scheduleOnly) {
      await scheduleOs(p.id, r, p, effAt);
    } else if (document.visibilityState === 'visible') {
      ui.toast(`${p.title}${p.body ? ' — ' + p.body : ''}`, () => record(p.id, 'snoozed', { snoozeMin: 15 }), 6000, 'Snooze +15m');
    } else {
      await notify.send({
        id: `jitai:${p.id}`, cat: 'nudge', prio: p.prio || 'normal',
        title: p.title, body: p.body || '', jitaiManaged: true,
        bypassQuiet: !!p.allowMuted, actionTypeId: 'JITAI_ACTIONS', actions: JITAI_ACTIONS
      });
    }
    return true;
  };

  clock.on(now => {
    const curMin = (now / 6e4) | 0;
    if (curMin === lastExpMin) return;
    lastExpMin = curMin;
    for (const [id, r] of Object.entries(mem)) {
      if (r?.pending?.ts && now - r.pending.ts >= 72e5) {
        r.pending = null;
        record(id, 'expired', { auto: true });
      }
    }
  });

  events.on('native:action', d => {
    if (!d) return;
    const rawId = d.id || d.notificationId || '';
    const isJitai = d.kind === 'jitai' || (typeof rawId === 'string' && rawId.startsWith('jitai:'));
    if (!isJitai) return;
    const id = typeof rawId === 'string' ? rawId.replace(/^jitai:/, '') : d.id;
    const act = d.act || d.actionId || d.action;
    if (id && act) record(id, act, { snoozeMin: d.snoozeMin || 15, fromNative: true });
  });
  events.on('training:load', () => record('workout', 'acted', { auto: true }));
  events.on('backup:restored', hydrate);
  events.on('db:changed', tags => { if (tags.includes('*')) hydrate(); });

  const setCfg = async next => {
    cfg = { ...cfg, ...(next || {}) };
    if (next?.capDay != null) cfg.capDay = clamp(+next.capDay, 0, 4);
    await persist();
  };
  const reset = async () => {
    for (const id of Object.keys(mem)) notify.cancel(`jitai:${id}`);
    mem = {};
    state.jitaiPassive = {};
    await persist();
  };

  return { propose, record, setCfg, reset, hydrate, get cfg() { return cfg; }, get state() { return mem; } };
};

const createSched = ({ db, state, ui, events, getNotify }) => {
  const qCfg = () => ({ ...DEF_QUIET, ...(state.quietHours || {}) });
  const quietBounds = () => {
    const q = qCfg();
    if (q.syncSleep) {
      const s = state.sleepScs, w = state.sleepWindow;
      const bm = s?.bedM ?? s?.bedMin ?? w?.[0], wm = s?.wakeM ?? s?.wakeMin ?? w?.[1];
      if (bm != null && wm != null) return [bm, wm];
    }
    return [q.startM, q.endM];
  };

  const hydrate = async () => {
    const rows = await db.query(`SELECT v FROM kv_cfg WHERE k='quiet_hours'`).catch(() => []);
    state.quietHours = { ...DEF_QUIET, ...parseJson(rows[0]?.v, {}) };
  };
  events.on('backup:restored', hydrate);
  events.on('db:changed', tags => { if (tags.includes('*') || tags.includes('kv_cfg')) hydrate(); });

  const upsertStmt = r => [
    `INSERT OR REPLACE INTO schedule(id,day,start_m,dur_m,prio,kind,tpl_id,spec) VALUES(?,?,?,?,?,?,?,?)`,
    [r.id, r.day, r.start_m, r.dur_m ?? 45, r.prio ?? 2, r.kind || 'cardio', r.tpl_id || null, typeof r.spec === 'string' ? r.spec : JSON.stringify(r.spec || {})]
  ];

  const rowsForDay = async (day, excludeIds, overlay) => {
    const dbRows = await db.query('SELECT * FROM schedule WHERE day=?', [day]).catch(() => []);
    const map = new Map();
    for (const r of dbRows) if (!excludeIds.has(r.id)) map.set(r.id, { ...r, spec: parseJson(r.spec, {}) });
    for (const r of overlay.get(day) || []) if (!excludeIds.has(r.id)) map.set(r.id, { ...r, spec: parseJson(r.spec, {}) });
    return [...map.values()].filter(r => r.spec?.status !== 'cancelled');
  };

  const findGap = (busy, minM, maxM, durM, pref) => {
    let cur = minM, best = null, maxGap = 0, maxGapStart = minM;
    for (const b of [...busy, { a: maxM, b: maxM }]) {
      const end = Math.min(b.a, maxM), span = end - cur;
      if (span > maxGap) { maxGap = span; maxGapStart = cur; }
      if (span >= durM) {
        const cand = Math.min(Math.max(pref, cur), end - durM);
        if (best === null || Math.abs(cand - pref) < Math.abs(best - pref)) best = cand;
      }
      cur = Math.max(cur, b.b);
    }
    return { best, maxGap, maxGapStart };
  };

  const dayReady = (day, flex, dayRows) => {
    const q = qCfg();
    if (!q.autoShift || !flex) return true;
    if (day === dayIso()) {
      const rScore = state.dailyReadiness?.score;
      if (flex.readinessMin != null && rScore != null && rScore < flex.readinessMin) return false;
      const mReady = state.muscleReadiness || {};
      if ((flex.muscles || []).some(m => (mReady[m] ?? 100) < 60)) return false;
    }
    if (flex.muscles?.length) {
      const plannedM = new Set(dayRows.flatMap(r => r.spec?.flex?.muscles || []));
      if (flex.muscles.some(m => plannedM.has(m))) return false;
    }
    return true;
  };

  const resolveSlot = async (item, overlay = new Map(), opts = {}, depth = 0) => {
    const q = qCfg(), [qs, qe] = quietBounds();
    const spec = parseJson(item.spec, {}), flex = spec.flex || {};
    const { day, dur_m = 45, prio = 2 } = item;
    const minM = flex.minM ?? 0, maxM = flex.maxM ?? 1440;
    const shiftD = opts.shiftD ?? flex.shiftD ?? 2;
    const allowBypass = spec.bypassQuiet && (!spec.tag || q.allow.includes(spec.tag));
    const excl = new Set([item.id, ...(opts.exclude || [])]);
    const dayRows = await rowsForDay(day, excl, overlay);

    const buildBusy = list => [
      ...(allowBypass ? [] : quietSpans(qs, qe).map(([a, b]) => ({ a, b, prio: 0 }))),
      ...list.filter(r => r.start_m != null).map(r => ({
        a: r.start_m - q.bufferM, b: r.start_m + (r.dur_m || 45) + q.bufferM, prio: r.prio ?? 2, row: r
      }))
    ].sort((x, y) => x.a - y.a);

    const busy = buildBusy(dayRows);
    const pref = item.start_m ?? Math.max(minM, qe);

    if (opts.forceDay || dayReady(day, flex, dayRows)) {
      const { best } = findGap(busy, minM, maxM, dur_m, pref);
      if (best !== null) return { day, start_m: best, dur_m, displaced: [], shifted: best !== item.start_m };
    }

    if (depth < 3) {
      const victims = dayRows.filter(r => (r.prio ?? 2) > prio && r.start_m != null)
        .sort((a, b) => (b.prio ?? 2) - (a.prio ?? 2));
      for (const v of victims) {
        const reduced = buildBusy(dayRows.filter(r => r.id !== v.id));
        const { best } = findGap(reduced, minM, maxM, dur_m, pref);
        if (best === null) continue;
        const nextOv = new Map(overlay);
        const placed = { ...item, day, start_m: best, dur_m, prio, spec };
        nextOv.set(day, [...(nextOv.get(day) || []).filter(x => x.id !== v.id && x.id !== item.id), placed]);
        const moved = await resolveSlot({ ...v, day: addDays(day, 1) }, nextOv, { exclude: [item.id] }, depth + 1);
        if (moved) {
          const movedV = { ...v, day: moved.day, start_m: moved.start_m, spec: { ...v.spec, status: 'shifted' } };
          return { day, start_m: best, dur_m, displaced: [movedV, ...moved.displaced], shifted: true };
        }
      }
    }

    if (shiftD > 0) {
      const cands = [];
      for (let d = 1; d <= shiftD; d++) {
        const nd = addDays(day, d), nr = await rowsForDay(nd, excl, overlay);
        const heavy = nr.filter(r => (r.prio ?? 2) <= 2).length;
        cands.push({ nd, score: heavy * 10 + (dayReady(nd, flex, nr) ? 0 : 25) + d });
      }
      cands.sort((a, b) => a.score - b.score);
      for (const { nd } of cands) {
        const res = await resolveSlot({ ...item, day: nd }, overlay, { ...opts, shiftD: 0, forceDay: true }, 3);
        if (res) return { ...res, shifted: true };
      }
    }
    return null;
  };

  const promptClash = async (item, overlay) => {
    const q = qCfg(), [qs, qe] = quietBounds();
    const spec = parseJson(item.spec, {}), excl = new Set([item.id]);
    const dayRows = await rowsForDay(item.day, excl, overlay);
    const busy = [
      ...(spec.bypassQuiet ? [] : quietSpans(qs, qe).map(([a, b]) => ({ a, b, prio: 0 }))),
      ...dayRows.filter(r => r.start_m != null).map(r => ({ a: r.start_m - q.bufferM, b: r.start_m + (r.dur_m || 45) + q.bufferM, row: r }))
    ].sort((x, y) => x.a - y.a);
    const pref = item.start_m ?? qe;
    const clashRow = dayRows.find(r => r.start_m != null && Math.abs(r.start_m - pref) < (item.dur_m || 45) + q.bufferM) || dayRows[0];
    const { maxGap, maxGapStart } = findGap(busy, 0, 1440, item.dur_m || 45, pref);

    return new Promise(resolve => {
      let done = false;
      const pick = val => { if (done) return; done = true; dlg.close(); resolve(val); };
      const dlg = ui.sheet(h.div({ style: 'display:grid;gap:10px' },
        h.b(`Schedule Clash on ${item.day}`),
        h.p({ style: 'margin:0;opacity:.8' }, `${spec.title || item.kind} (${item.dur_m || 45}m at ${fmtM(pref)}) overlaps ${clashRow?.spec?.title || clashRow?.kind || 'Quiet Hours'}.`),
        h.div({ style: 'display:flex;flex-wrap:wrap;gap:8px' },
          h.button({ 'data-on': true, onclick: async () => {
            const r = await resolveSlot(item, overlay, { shiftD: 7, forceDay: true }, 3);
            pick(r ? { mode: 'slide', res: r } : { mode: 'defer' });
          } }, 'Auto-Slide'),
          clashRow ? h.button({ onclick: () => pick({ mode: 'swap', clashRow }) }, 'Swap Blocks') : null,
          h.button({ onclick: () => pick({ mode: 'defer' }) }, 'Defer +1d'),
          maxGap >= 15 ? h.button({ onclick: () => pick({ mode: 'shorten', start_m: maxGapStart, dur_m: maxGap }) }, `Shorten (${maxGap}m)`) : null,
          h.button({ onclick: () => pick({ mode: 'keep' }) }, 'Keep Both')
        )
      ), { onClose: () => { if (!done) { done = true; resolve({ mode: 'cancel' }); } } });
    });
  };

  const commitResolved = async (item, res, overlay) => {
    const spec = { ...parseJson(item.spec, {}), status: res.shifted ? 'shifted' : (item.spec?.status || 'planned') };
    const finalItem = { ...item, id: item.id || crypto.randomUUID(), day: res.day, start_m: res.start_m, dur_m: res.dur_m ?? item.dur_m ?? 45, prio: item.prio ?? 2, spec };
    const all = [finalItem, ...(res.displaced || [])];
    if (overlay) {
      for (const r of all) {
        const list = (overlay.get(r.day) || []).filter(x => x.id !== r.id);
        list.push(r);
        overlay.set(r.day, list);
      }
      return { status: res.shifted ? 'shifted' : 'placed', item: finalItem, displaced: res.displaced || [], all };
    }
    await db.batch(all.map(upsertStmt), ['schedule']);
    return { status: res.shifted ? 'shifted' : 'placed', item: finalItem, displaced: res.displaced || [] };
  };

  const plan = async (raw, opts = {}, overlay = null) => {
    if (!can(PERM.WRITE_PLAN)) throw Object.assign(new Error('RBAC: Schedule write denied'), { code: 'ERR_RBAC_RO' });
    const item = { id: crypto.randomUUID(), day: dayIso(), dur_m: 45, prio: 2, kind: 'cardio', ...raw, spec: parseJson(raw.spec, {}) };
    const res = await resolveSlot(item, overlay || new Map(), opts, 0);
    if (res) return commitResolved(item, res, overlay);
    if (opts.noPrompt) return { status: 'clash', item, displaced: [] };
    const choice = await promptClash(item, overlay || new Map());
    if (choice.mode === 'cancel') return { status: 'cancelled', item, displaced: [] };
    if (choice.mode === 'slide') return commitResolved(item, choice.res, overlay);
    if (choice.mode === 'shorten') return commitResolved(item, { day: item.day, start_m: choice.start_m, dur_m: choice.dur_m, displaced: [], shifted: true }, overlay);
    if (choice.mode === 'keep') return commitResolved(item, { day: item.day, start_m: item.start_m ?? quietBounds()[1], dur_m: item.dur_m, displaced: [], shifted: false }, overlay);
    if (choice.mode === 'defer') {
      const next = await resolveSlot({ ...item, day: addDays(item.day, 1) }, overlay || new Map(), { shiftD: 7, forceDay: true }, 3)
        || { day: addDays(item.day, 1), start_m: item.start_m ?? quietBounds()[1], dur_m: item.dur_m, displaced: [], shifted: true };
      return commitResolved(item, { ...next, shifted: true }, overlay);
    }
    if (choice.mode === 'swap' && choice.clashRow) {
      const c = choice.clashRow;
      const movedC = await resolveSlot({ ...c, day: addDays(c.day, 1) }, overlay || new Map(), { shiftD: 7, forceDay: true, exclude: [item.id] }, 3)
        || { day: addDays(c.day, 1), start_m: c.start_m, dur_m: c.dur_m, displaced: [] };
      const displaced = [{ ...c, day: movedC.day, start_m: movedC.start_m, spec: { ...c.spec, status: 'shifted' } }];
      return commitResolved(item, { day: item.day, start_m: c.start_m, dur_m: item.dur_m, displaced, shifted: false }, overlay);
    }
    return { status: 'prompted', item, displaced: [] };
  };

  const planBatch = async (items = [], opts = {}) => {
    if (!can(PERM.WRITE_PLAN)) throw Object.assign(new Error('RBAC: Schedule write denied'), { code: 'ERR_RBAC_RO' });
    const overlay = new Map(), stmts = [], results = [];
    for (const raw of items) {
      const out = await plan(raw, { noPrompt: true, ...opts }, overlay);
      if (out.all) stmts.push(...out.all.map(upsertStmt));
      results.push(out);
    }
    if (stmts.length) await db.batch(stmts, ['schedule']);
    return results;
  };

  const rippleMissed = async (fromDay = dayIso()) => {
    if (!can(PERM.WRITE_PLAN)) throw Object.assign(new Error('RBAC: Schedule write denied'), { code: 'ERR_RBAC_RO' });
    const missed = await db.query('SELECT * FROM schedule WHERE day < ? ORDER BY day ASC, prio ASC, start_m ASC', [fromDay]).catch(() => []);
    const todo = missed.map(r => ({ ...r, spec: parseJson(r.spec, {}) })).filter(r => !r.spec.status || r.spec.status === 'planned' || r.spec.status === 'shifted');
    if (!todo.length) return [];
    const overlay = new Map(), stmts = [], moved = [];
    let cursor = fromDay;
    for (const r of todo) {
      for (let i = 0; i < 14; i++) {
        const candDay = addDays(cursor, i);
        const dayRows = await rowsForDay(candDay, new Set([r.id]), overlay);
        if ((r.prio ?? 2) <= 2 && dayRows.some(x => (x.prio ?? 2) <= 2)) continue;
        const out = await plan({ ...r, day: candDay }, { shiftD: 0, noPrompt: true }, overlay);
        if (out.all) {
          stmts.push(...out.all.map(upsertStmt));
          moved.push(out.item);
          cursor = addDays(candDay, 1);
          break;
        }
      }
    }
    if (stmts.length) {
      await db.batch(stmts, ['schedule']);
      ui.toast(`Rippled ${moved.length} missed session${moved.length > 1 ? 's' : ''}`);
    }
    return moved;
  };

  const clampNotify = req => {
    const q = qCfg(), [qs, qe] = quietBounds();
    const bypass = req.cat === 'alarm' || (req.bypassQuiet && (!req.tag || q.allow.includes(req.tag)));
    const at = req.at || Date.now();
    if (bypass) return { ...req, at, bypassQuiet: true };
    const d = new Date(at), m = d.getHours() * 60 + d.getMinutes();
    if (!inQuietM(m, qs, qe)) return { ...req, at };
    if (qs > qe && m >= qs) d.setDate(d.getDate() + 1);
    d.setHours((qe / 60) | 0, qe % 60, 0, 0);
    return { ...req, at: d.getTime(), clamped: true };
  };

  const schedNotify = req => {
    const n = getNotify();
    return Array.isArray(req) ? n.schedule(req.map(clampNotify)) : n.schedule(clampNotify(req));
  };

  const agendaFacet = () => {
    const rowsS = vState([]);
    const refresh = async () => {
      const from = addDays(dayIso(), -3);
      const list = await db.query('SELECT * FROM schedule WHERE day >= ? ORDER BY day ASC, start_m ASC', [from]).catch(() => []);
      rowsS.val = list.map(r => ({ ...r, spec: parseJson(r.spec, {}) })).filter(r => r.spec.status !== 'cancelled');
    };
    events.on('db:changed', tags => { if (tags.includes('*') || tags.includes('schedule')) refresh(); });
    refresh();
    return {
      id: 'train-agenda', kind: 'tab', pillar: 'Train', title: 'Agenda', tier: 'core', _owner: 'web/kernel.js',
      render: () => {
        const [qs, qe] = quietBounds(), editable = can(PERM.WRITE_PLAN);
        return h.div({ style: 'display:grid;gap:10px' },
          h.div({ class: 'pk-card', style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' },
            h.b({ style: 'margin-right:auto' }, `Schedule · Quiet ${fmtM(qs)}–${fmtM(qe)}`),
            editable ? h.button({ onclick: () => rippleMissed() }, 'Ripple Missed') : null
          ),
          () => {
            const list = rowsS.val, canEdit = can(PERM.WRITE_PLAN);
            if (!list.length) return h.div({ class: 'pk-card', style: 'opacity:.75' }, 'No scheduled workouts yet.');
            return h.div({ style: 'display:grid;gap:8px' }, ...list.map(r => h.div({ class: 'pk-card', style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' },
              h.div({ style: 'margin-right:auto' },
                h.b(`${r.day} ${fmtM(r.start_m)} · ${r.spec.title || r.kind}`),
                h.div({ style: 'font-size:12px;opacity:.75' }, `${r.dur_m || 45}m · P${r.prio ?? 2} · ${r.spec.status || 'planned'}`)
              ),
              canEdit && r.spec.status !== 'done' ? h.button({ onclick: () => db.exec(...upsertStmt({ ...r, spec: { ...r.spec, status: 'done' } }), ['schedule']) }, 'Done') : null,
              canEdit ? h.button({ onclick: () => plan({ ...r, day: addDays(r.day, 1) }) }, 'Move +1d') : null,
              canEdit ? h.button({ onclick: () => db.exec('DELETE FROM schedule WHERE id=?', [r.id], ['schedule']) }, '×') : null
            )));
          }
        );
      }
    };
  };

  return { plan, planBatch, rippleMissed, notify: schedNotify, quietBounds, hydrate, agendaFacet };
};

let sched;
const notify = createNotify({ db: rawDb, state, ui, audio, mesh, events, clock: bindClock(), getQuietBounds: () => sched?.quietBounds?.() });
sched = createSched({ db, state, ui, events, getNotify: () => notify });
const jitai = createJitai({ db: rawDb, state, ui, notify, events, clock: bindClock(), getQuietBounds: () => sched?.quietBounds?.() });

const facetsList = vState([sched.agendaFacet()]), loaded = new Map(), stubs = new Map(), manifestMods = new Map();

const CLOAK_KEYS = [
  'auth', 'entitlement', 'activeRole', 'roleClaims', 'cohortRole', 'priceCatalog',
  'phoneId', 'roomId', 'roomPass', 'cohortId', 'cohortKey', 'deadLetters', 'uiTheme',
  'dailyReadiness', 'hrvReadiness', 'cardioLoad', 'loadInsights', 'sleepScs', 'muscleReadiness',
  'cardioProf', 'athleteConstraints', 'wearableSleep', 'bleHr', 'jitaiPassive'
];

const syncPackModules = async () => {
  for (const [path, m] of manifestMods) {
    if (!m.tier || m.tier === 'core') continue;
    if (capabilities.has(m.tier)) {
      if (!loaded.has(path)) await load(path, m).catch(() => armTriggers(m));
    } else if (loaded.has(path)) {
      unload(path);
    } else {
      armTriggers(m);
    }
  }
};

const loadSqliteWasm = async () => {
  if (sqlite3Mod) return sqlite3Mod;
  const initFn = globalThis.sqlite3InitModule
    || (await import('sqlite').catch(() => import('https://esm.sh/@sqlite.org/sqlite-wasm@3.49.1-build2'))).default;
  sqlite3Mod = await initFn();
  return sqlite3Mod;
};

const guest = {
  isGuest: () => !!state.guestMode,
  registerSeeder(fn) { if (typeof fn === 'function') registeredSeeder = fn; },
  async enter(seedFn, persona = appConfig.guest?.defaultPersona || 'Holistic Health', opts = {}) {
    if (typeof seedFn === 'function') registeredSeeder = seedFn;
    events.emit('guest:changed', { active: true, persona, preparing: true });
    let sql3;
    try {
      sql3 = await loadSqliteWasm();
    } catch (e) {
      if (!state.guestMode) events.emit('guest:changed', { active: false });
      ui.toast(`Guest SQLite unavailable: ${e.message || 'load failed'}`);
      return false;
    }

    if (!state.guestMode) {
      const snap = {};
      for (const k of CLOAK_KEYS) snap[k] = cloneVal(state[k]);
      const [cCnt, oCnt] = await Promise.all([
        idbRun('cache', 'readonly', s => s.count()).catch(() => 0),
        idbRun('outbox', 'readonly', s => s.count()).catch(() => 0)
      ]);
      savedLive = { snap, cloaked: !!(snap.phoneId || cCnt > 0 || oCnt > 0) };
      clearTimeout(flushTimer);
      await roomInst?.leave?.();
      roomInst = sendRpc = sendPub = null;
    }

    memDb?.close();
    const nextDb = new sql3.oo1.DB(':memory:');
    for (const sql of SCHEMA) nextDb.exec(sql);
    memDb = nextDb;
    memAssets = new Map();
    guestBlanked = false;

    const packs = ['core', 'opt-in:pro-lab', 'opt-in:studio', ...(persona === 'Power User' ? ['opt-in:social', 'role:mint'] : [])];
    memPrefs = new Map([['pk_packs', packs]]);
    if (state.uiTheme) memPrefs.set('ui_theme', state.uiTheme);
    guestCapSet = new Set(packs);
    prefsVer.val++;
    capVer.val++;

    state.phoneId = null;
    state.deadLetters = 0;
    state.activeRole = 'owner';
    state.roleClaims = null;
    state.cohortId = persona === 'Power User' ? 'demo-cohort' : '';
    state.cohortRole = persona === 'Power User' ? 'admin' : '';
    state.cohortKey = '';
    state.dailyReadiness = null;
    state.hrvReadiness = null;
    state.cardioLoad = null;
    state.loadInsights = null;
    state.sleepScs = null;
    state.muscleReadiness = null;
    state.wearableSleep = null;
    state.jitaiPassive = {};
    state.guestCloaked = !!savedLive?.cloaked;
    state.guestUserCount = 0;
    state.guestMode = persona;
    state.auth = { status: 'guest', provider: 'preview', user: { name: persona }, unlocked: false };
    state.entitlement = { tier: 'guest', active: true, caps: [...packs], exp: null, inGrace: false, trial: true, sources: ['guest-preview'], enforced: false };

    if (!opts.deferSeed) {
      const fn = seedFn || registeredSeeder;
      if (fn) await fn(rawDb, persona);
      else events.emit('guest:seed', { db: rawDb, persona });
      refreshGuestCount();
    }

    await Promise.all([notify.hydrate(), sched.hydrate(), jitai.hydrate()]);
    if (manifestMods.size) await syncPackModules();
    events.emit('auth:changed', state.auth);
    events.emit('entitle:changed', state.entitlement);
    events.emit('rbac:changed', { activeRole: 'owner', cohortRole: state.cohortRole, claims: null });
    events.emit('guest:changed', { active: true, persona });
    events.emit('db:changed', [...ALL_TABLES, '*']);
    return true;
  },
  async reseed(persona = state.guestMode || 'Holistic Health') {
    if (!memDb) return false;
    guestBlanked = false;
    if (registeredSeeder) await registeredSeeder(rawDb, persona);
    else events.emit('guest:seed', { db: rawDb, persona });
    refreshGuestCount();
    await Promise.all([notify.hydrate(), sched.hydrate(), jitai.hydrate()]);
    events.emit('db:changed', [...ALL_TABLES, '*']);
    return true;
  },
  async clear() {
    if (!memDb || !sqlite3Mod) return;
    memDb.close();
    const nextDb = new sqlite3Mod.oo1.DB(':memory:');
    for (const sql of SCHEMA) nextDb.exec(sql);
    memDb = nextDb;
    memAssets.clear();
    guestBlanked = true;
    state.dailyReadiness = null;
    state.hrvReadiness = null;
    state.cardioLoad = null;
    state.loadInsights = null;
    state.sleepScs = null;
    state.muscleReadiness = null;
    state.jitaiPassive = {};
    state.guestUserCount = 0;
    await sweepGuestOpfs();
    await Promise.all([notify.hydrate(), sched.hydrate(), jitai.hydrate()]);
    events.emit('db:changed', [...ALL_TABLES, '*']);
    ui.toast('Guest sandbox cleared to blank slate');
  },
  async exit(claim = false) {
    if (!state.guestMode) return;
    const claimStmts = [], claimBlobs = [];
    if (claim && memDb && !state.guestCloaked) {
      const tables = {
        ...USER_WHERE,
        ...(guestBlanked ? { kv_cfg: `k NOT IN ('notif_log','notif_queue','jitai_cfg','jitai_state','vault_auth_key') AND COALESCE(v,'') NOT LIKE '%"src":"seed"%'` } : {})
      };
      for (const [tbl, wh] of Object.entries(tables)) {
        const rows = memDb.exec({ sql: `SELECT * FROM ${tbl} WHERE ${wh}`, rowMode: 'object', returnValue: 'resultRows' }) || [];
        for (const r of rows) {
          const cols = Object.keys(r);
          claimStmts.push([`INSERT OR REPLACE INTO ${tbl}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, cols.map(c => r[c])]);
          if (tbl === 'vault_items' && r.hash && memAssets.has(r.hash)) claimBlobs.push(memAssets.get(r.hash));
        }
      }
    }

    try { memDb?.close(); } catch {}
    memDb = null;
    memAssets.clear();
    memPrefs = null;
    guestCapSet = null;
    guestBlanked = false;
    await sweepGuestOpfs();

    const snap = savedLive?.snap;
    savedLive = null;
    state.guestMode = null;
    state.guestCloaked = false;
    state.guestUserCount = 0;
    if (snap) for (const k of CLOAK_KEYS) state[k] = snap[k];
    else {
      state.auth = { status: 'guest', provider: null, user: null, unlocked: false };
      state.activeRole = 'owner';
      state.roleClaims = null;
    }

    prefsVer.val++;
    capVer.val++;
    connectMesh();

    for (const blob of claimBlobs) await liveAssets.put(blob).catch(() => {});
    if (claimStmts.length) {
      await liveDb.batch(claimStmts, ALL_TABLES);
      ui.toast(`Claimed ${claimStmts.length} item${claimStmts.length === 1 ? '' : 's'} to Vault outbox`);
    }

    await Promise.all([recomputeAccess(), notify.hydrate(), sched.hydrate(), jitai.hydrate()]);
    await syncPackModules();
    flushOutbox(false);
    events.emit('auth:changed', state.auth);
    events.emit('rbac:changed', { activeRole: state.activeRole, cohortRole: state.cohortRole, claims: state.roleClaims });
    events.emit('guest:changed', { active: false });
    events.emit('db:changed', [...ALL_TABLES, '*']);

    if (claim && !state.phoneId) {
      const vf = facetsList.val.find(f => f.kind === 'drawer' && /vault/i.test(f.id));
      if (vf) ui.sheet(safeRender(vf));
    }
  }
};

const FREE_PREVIEW_TRIGGERS = new Set(['hrv:inspect', 'cohort:join']);

const armTriggers = entry => {
  if (!entry?.triggers?.length || loaded.has(entry.path) || stubs.has(entry.path)) return;
  const reqCap = entry.entitle || (entry.tier !== 'core' ? entry.tier : '');
  const offs = entry.triggers.map(trig => events.on(trig, async detail => {
    const runMount = async () => {
      stubs.get(entry.path)?.forEach(off => off());
      stubs.delete(entry.path);
      await load(entry.path, entry);
      events.emit(trig, detail);
    };
    if (reqCap && !FREE_PREVIEW_TRIGGERS.has(trig) && !hasEntitledCap(reqCap)) {
      entitle.gate(reqCap, { src: `trigger:${trig}`, trigger: trig }, runMount);
      return;
    }
    await runMount();
  }));
  stubs.set(entry.path, offs);
};

async function load(path, meta = manifestMods.get(path) || {}) {
  if (loaded.has(path)) return loaded.get(path).inst;
  stubs.get(path)?.forEach(off => off()); stubs.delete(path);
  const ac = new AbortController(), { signal } = ac, clean = new Set(), defer = fn => (clean.add(fn), fn);
  const scopedCtx = Object.freeze({
    van, config: appConfig, state, capabilities, can, rbac, entitle, prefs, guest, opfs,
    signal, defer, db, assets, mesh, share, ui, notify,
    jitai: {
      propose: jitai.propose, record: jitai.record, setCfg: jitai.setCfg, reset: jitai.reset,
      get cfg() { return jitai.cfg; }, get state() { return jitai.state; }
    },
    sched: { plan: sched.plan, planBatch: sched.planBatch, rippleMissed: sched.rippleMissed, notify: sched.notify, quietBounds: sched.quietBounds },
    audio: bindAudio(defer),
    clock: bindClock(signal),
    events: { emit: events.emit, on: (t, fn, o) => events.on(t, fn, { ...o, signal }) },
    timer: (fn, ms) => { const id = setInterval(fn, ms), stop = () => clearInterval(id); defer(stop); return stop; },
    url: b => { const u = URL.createObjectURL(b); defer(() => URL.revokeObjectURL(u)); return u; },
    wake: async () => { const s = await navigator.wakeLock?.request?.('screen').catch(() => null); if (s) defer(() => s.release().catch(() => {})); return s; }
  });
  const mod = await import(new URL(path, document.baseURI).href), inst = await (mod.default || mod)(scopedCtx);
  if (typeof inst?.seedGuest === 'function') guest.registerSeeder(inst.seedGuest);
  const fcs = (Array.isArray(inst) ? inst : inst?.facets || []).map(f => {
    if (f.hiddenWhenEmpty != null && typeof f.hiddenWhenEmpty !== 'function') {
      console.warn('[dock] non-function hiddenWhenEmpty:', f.id, f.hiddenWhenEmpty);
    }
    return { ...f, _owner: path, tier: f.tier ?? meta.tier };
  });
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
  if (enable && isBillingEnforced() && gatedCapSet.has(tier) && !hasEntitledCap(tier)) {
    entitle.gate(tier, { src: 'pack_toggle' }, () => togglePack(tier, true));
    return false;
  }
  enable ? capabilities.add(tier) : capabilities.delete(tier);
  await syncPackModules();
  return capabilities.has(tier);
};
window.pocketPlug = { load, unload, togglePack, guest, entitle, rbac };

const PILLARS = ['Home', 'Train', 'Sleep', 'Recovery', 'Body/More'];
const normPillar = p => PILLARS.includes(p) ? p : (!p || p === 'Body' || p === 'More') ? 'Body/More' : 'Train';
const isHiddenEmpty = f => {
  const hw = f?.hiddenWhenEmpty;
  if (typeof hw === 'function') {
    try { return Boolean(hw()); } catch { return false; }
  }
  if (hw && typeof hw === 'object' && 'val' in hw) return Boolean(hw.val);
  if (hw === true && typeof f.isEmpty === 'function') {
    try { return Boolean(f.isEmpty()); } catch { return false; }
  }
  return false;
};
const readBadge = b => {
  if (typeof b === 'function') {
    try { return b(); } catch { return 0; }
  }
  return b && typeof b === 'object' && 'val' in b ? b.val : b;
};
const safeRender = f => { try { return f.render(); } catch (e) { return h.div({ class: 'pk-card' }, `${f.title || f.id}: ${e.message}`); } };

const injectStyles = () => add(document.head, h.style(`
:root{font:14px/1.45 system-ui,sans-serif;--bg:Canvas;--fg:CanvasText;--bd:#8884;--ac:#2563eb}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);padding-bottom:68px}
.pk-head{position:sticky;top:0;background:var(--bg);z-index:6}
.pk-guest,.pk-role{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:7px 14px;border-bottom:1px solid var(--bd);background:color-mix(in srgb,var(--ac) 12%,var(--bg));font-size:12.5px; & .pk-gbadge{font-weight:700;margin-right:auto} & select{border:1px solid var(--bd);background:var(--bg);color:inherit;border-radius:8px;padding:4px 8px}}
.pk-top{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--bd); & b{margin-right:auto}}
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
  const saveHome = cfg => prefs.set('home_widgets', cfg);
  const vis = derive(() => facetsList.val.filter(f =>
    (!f.tier || capabilities.has(f.tier)) &&
    (!f.perm || can(f.perm)) &&
    !isHiddenEmpty(f)
  ));

  return h.div({ class: 'pk-shell' },
    h.div({ class: 'pk-head' },
      () => {
        const gm = state.guestMode;
        if (!gm) return h.span();
        const uCnt = state.guestUserCount || 0, cloaked = !!state.guestCloaked;
        const opts = PERSONAS.includes(gm) ? PERSONAS : [gm, ...PERSONAS];
        return h.div({ class: 'pk-guest' },
          h.span({ class: 'pk-gbadge' }, cloaked ? 'Guest Preview · Vault Cloaked' : 'Guest Preview · Sandbox'),
          h.select({
            'aria-label': 'Guest Persona',
            onchange: e => guest.enter(null, e.target.value)
          }, ...opts.map(p => h.option({ value: p, selected: p === gm }, p))),
          h.button({ onclick: () => guest.clear() }, 'Blank Slate'),
          (!cloaked && uCnt > 0) ? h.button({ 'data-on': true, onclick: () => guest.exit(true) }, `Claim & Pair (${uCnt})`) : null,
          h.button({ onclick: () => guest.exit(false) }, 'Exit Guest')
        );
      },
      () => {
        const role = state.activeRole;
        if (!role || role === 'owner' || state.guestMode) return h.span();
        const label = role === 'coach' ? 'Delegated View · Coach (Plan Write)'
          : role === 'clinician_ro' ? 'Delegated View · Clinician (Read-Only)'
          : 'Delegated Session Expired';
        return h.div({ class: 'pk-role' },
          h.span({ class: 'pk-gbadge' }, label),
          h.button({ onclick: () => rbac.exitRole() }, 'Exit Role')
        );
      },
      () => {
        const topItems = vis.val.filter(f => f.kind === 'action' || f.kind === 'drawer');
        const invokeTop = f => {
          const run = () => f.kind === 'drawer' ? ui.sheet(safeRender(f)) : (f.run ? f.run() : ui.modal(safeRender(f)));
          return f.entitle ? entitle.gate(f.entitle, { src: `facet:${f.id}`, title: f.title }, run) : run();
        };
        return h.header({ class: 'pk-top' },
          h.b(title),
          ...topItems.map(f => h.button({ onclick: () => invokeTop(f) }, f.title || f.id, () => {
            const b = readBadge(f.badge) || (!state.guestMode && /vault/i.test(f.id) ? state.deadLetters : 0);
            return b ? ` (${b})` : '';
          }))
        );
      }
    ),
    () => {
      const p = state.activePillar || 'Home';
      if (p === 'Home') return h.span();
      const tabs = vis.val.filter(f => f.kind === 'tab' && normPillar(f.pillar) === p);
      return tabs.length ? h.nav({ class: 'pk-sub' }, ...tabs.map(t => h.button({
        'data-on': () => state.activeView === t.id,
        onclick: () => t.entitle ? entitle.gate(t.entitle, { src: `tab:${t.id}`, title: t.title }, () => { state.activeView = t.id; }) : (state.activeView = t.id)
      }, t.title || t.id, () => { const b = readBadge(t.badge); return b ? ` (${b})` : ''; }))) : h.span();
    },
    () => {
      const view = state.activeView || 'home';
      if (view !== 'home') {
        const tab = vis.val.find(f => f.kind === 'tab' && f.id === view);
        return h.main({ class: 'pk-main' }, tab ? safeRender(tab) : h.div({ class: 'pk-card' }, 'Select a view'));
      }
      const allW = vis.val.filter(f => f.kind === 'widget').sort((a, b) => (a.prio ?? 50) - (b.prio ?? 50));
      const cfg = prefs.get('home_widgets', null) || { order: allW.map(w => w.id), hidden: allW.slice(5).map(w => w.id) };
      const ordered = [...allW].sort((a, b) => ((cfg.order.indexOf(a.id) + 1) || 999) - ((cfg.order.indexOf(b.id) + 1) || 999));
      const active = ordered.filter(w => !cfg.hidden.includes(w.id)).slice(0, 6);
      const passive = Object.values(state.jitaiPassive || {});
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
        passive.length ? h.section({ class: 'pk-card', style: 'display:grid;gap:6px' },
          ...passive.map(n => h.div({ style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' },
            h.span({ style: 'margin-right:auto;font-size:13px' }, `${n.title}${n.body ? ' · ' + n.body : ''}`),
            h.button({ onclick: () => jitai.record(n.id, 'acted') }, 'Done'),
            h.button({ onclick: () => jitai.record(n.id, 'dismissed') }, '×')
          ))
        ) : null,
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

const ingestHashPayloads = async () => {
  const hash = location.hash;
  if (!hash || hash === '#') return null;
  if (hash.startsWith('#share=')) {
    try {
      const payload = await share.unpackLink(hash);
      if (!state.guestMode) {
        if (payload.roomId) { state.roomId = localStorage.pk_room = payload.roomId; state.roomPass = localStorage.pk_pass = payload.roomPass || ''; }
        if (payload.grant) await entitle.activateGrant(payload.grant, { silent: true });
        if (payload.roleToken) await rbac.activateRole(payload.roleToken);
        else if (payload.cohortId) {
          state.cohortId = localStorage.pk_cohort = payload.cohortId;
          state.cohortKey = payload.key || '';
          state.cohortRole = state.cohortRole || 'member';
          capVer.val++;
        }
      }
      return payload;
    } catch { return null; }
  }
  const hp = new URLSearchParams(hash.slice(1));
  const gTok = hp.get('grant'), rTok = hp.get('role');
  if (!gTok && !rTok) return null;
  hp.delete('grant'); hp.delete('role');
  const rem = hp.toString();
  history.replaceState(null, '', `${location.pathname}${location.search}${rem ? `#${rem}` : ''}`);
  if (gTok) await entitle.activateGrant(gTok);
  if (rTok) await rbac.activateRole(rTok);
  return null;
};

(async () => {
  await sweepGuestOpfs();
  const appEl = document.getElementById('app'), raw = appEl?.textContent?.trim();
  const manifest = raw?.startsWith('{') ? JSON.parse(raw) : {};
  const rawAuth = manifest.auth || {}, rawBill = manifest.billing || {};

  gatedCapSet.clear();
  for (const sku of Object.values(rawBill.skus || {})) for (const c of sku.caps || []) gatedCapSet.add(c);
  for (const m of manifest.modules || []) {
    if (m.entitle) gatedCapSet.add(m.entitle);
    else if (m.tier && m.tier !== 'core' && (manifest.entitlementPubKey || rawBill.skus)) gatedCapSet.add(m.tier);
  }

  appConfig = Object.freeze({
    ...manifest,
    entitlementPubKey: manifest.entitlementPubKey || '',
    billing: Object.freeze({
      channel: rawBill.channel || 'auto',
      quoteUrl: rawBill.quoteUrl || '',
      checkoutUrl: rawBill.checkoutUrl || '',
      skus: Object.freeze({ ...(rawBill.skus || {}) })
    }),
    auth: Object.freeze({
      ...rawAuth,
      rpId: !rawAuth.rpId || rawAuth.rpId === 'auto' ? location.hostname : rawAuth.rpId,
      redirectUri: !rawAuth.redirectUri || rawAuth.redirectUri === 'auto' ? `${location.origin}${location.pathname}` : rawAuth.redirectUri
    })
  });

  state.auth = { status: 'guest', provider: null, user: null, unlocked: false };
  state.activeRole = 'owner';
  state.roleClaims = null;
  state.cohortRole = '';
  state.entitlement = { tier: 'free', active: false, caps: [], exp: null, inGrace: false, trial: false, sources: [], enforced: isBillingEnforced() };

  document.title = manifest.title || manifest.name || 'Pocket';
  let prevTheme = (state.uiTheme = prefs.get('ui_theme', '') || '');
  document.documentElement.style.colorScheme = prevTheme;
  derive(() => {
    const t = state.uiTheme || '';
    document.documentElement.style.colorScheme = t;
    if (t !== prevTheme) { prevTheme = t; t ? prefs.set('ui_theme', t) : prefs.del('ui_theme'); }
  });
  state.appId = manifest.appId || localStorage.pk_app || 'pocket-v1';
  state.roomId = manifest.room || localStorage.pk_room || '';
  state.roomPass = manifest.password || manifest.secret || localStorage.pk_pass || '';
  state.cohortId = localStorage.pk_cohort || '';
  if (state.cohortId) state.cohortRole = 'member';

  const qs = new URLSearchParams(location.search);
  const isShareHash = location.hash.startsWith('#share=');
  const hp = isShareHash ? new URLSearchParams() : new URLSearchParams(location.hash.slice(1));
  const bootGrant = qs.get('grant') || hp.get('grant') || '';
  const bootRole = qs.get('role') || hp.get('role') || '';
  const authCb = ['code', 'id_token', 'access_token', 'state', 'error', 'error_description'].reduce((o, k) => {
    const v = qs.get(k) || hp.get(k);
    return v ? (o[k] = v, o) : o;
  }, {});

  if (authCb.code || authCb.id_token || authCb.access_token || authCb.error || bootGrant || bootRole) {
    if (authCb.code || authCb.id_token || authCb.access_token || authCb.error) state.authCallback = authCb;
    ['code', 'id_token', 'access_token', 'state', 'error', 'error_description', 'scope', 'authuser', 'prompt', 'session_state', 'grant', 'role'].forEach(k => {
      qs.delete(k); hp.delete(k);
    });
    const cleanQs = qs.toString(), cleanHash = isShareHash ? location.hash : (hp.toString() ? `#${hp}` : '');
    history.replaceState(null, '', `${location.pathname}${cleanQs ? `?${cleanQs}` : ''}${cleanHash}`);
  }

  state.activeView = qs.get('view') || 'home';
  state.activePillar = 'Home';
  const urlAct = qs.get('act');
  const bootGuest = qs.get('guest') === '1';
  const bootPersona = qs.get('persona') || manifest.guest?.defaultPersona || 'Holistic Health';

  injectStyles();
  const root = appEl && appEl.tagName !== 'SCRIPT' ? (appEl.textContent = '', appEl) : document.body;
  add(root, renderShell(document.title));

  let enteredGuest = false;
  if (bootGuest) enteredGuest = await guest.enter(null, bootPersona, { deferSeed: true });
  if (!enteredGuest) {
    connectMesh();
    await rawDb.batch(SCHEMA.map(sql => [sql, []]), ['schema']);
    if (bootGrant) await entitle.activateGrant(bootGrant, { silent: false });
    if (bootRole) await rbac.activateRole(bootRole);
  }

  const sharedPayload = isShareHash ? await ingestHashPayloads() : null;
  if (!enteredGuest) {
    await Promise.all([recomputeAccess(), notify.hydrate(), sched.hydrate(), jitai.hydrate()]);
  }

  for (const m of manifest.modules || []) {
    manifestMods.set(m.path, m);
    const tierOk = !m.tier || capabilities.has(m.tier);
    if (enteredGuest && m.tier && m.tier !== 'core' && tierOk) {
      await load(m.path, m).catch(() => armTriggers(m));
    } else if (tierOk && m.defaultBundle !== false && !m.triggers?.length) {
      await load(m.path, m);
    } else if (tierOk && m.defaultBundle !== false && !m.tier) {
      await load(m.path, m);
    } else {
      armTriggers(m);
    }
  }

  if (enteredGuest) await guest.reseed(bootPersona);

  globalThis.addEventListener?.('hashchange', async () => {
    const p = await ingestHashPayloads();
    if (p) { state.pendingShare = p; events.emit('share:join', p); }
  });

  derive(() => {
    const v = state.activeView || 'home', gm = state.guestMode;
    const tab = facetsList.val.find(f => f.kind === 'tab' && f.id === v);
    if (tab) state.activePillar = normPillar(tab.pillar);
    else if (v === 'home') state.activePillar = 'Home';
    const p = new URLSearchParams();
    if (gm) p.set('guest', '1');
    if (v !== 'home') p.set('view', v);
    const q = p.toString();
    history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash || ''}`);
    events.emit('nav:change', v);
  });

  if (sharedPayload) { state.pendingShare = sharedPayload; events.emit('share:join', sharedPayload); }
  if (urlAct) events.emit('native:action', { type: urlAct, action: urlAct, actionId: urlAct, fromUrl: true });
})();
