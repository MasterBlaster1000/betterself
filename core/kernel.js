/**
 * @fileoverview Isomorphic microkernel bootstrapper (`core/kernel.js`) powering
 * both Web PWA and Capacitor host targets from a single codebase. Initializes
 * the 6-table SQLite spine, declarative cartridge mount lifecycle, runtime HAL
 * proxy, cryptographic RBAC/entitlement enforcement, Master Profile derivation,
 * scheduling/JITAI hooks, guest/OPFS isolation, and shared media/UI primitives.
 *
 * Main responsibility:
 * Exports `bootKernel({ mode, hal, root })`, returning the shared `ctx` ABI.
 * Bootstraps `#app` JSON manifest config, scrubs URL auth/capability/launch
 *   parameters, and migrates `sessions`, `daily_bio`, `catalog`, `schedule`,
 *   `kv_cfg`, and `vault_items`.
 * Enforces SQL/RPC RBAC boundaries (`BIO=1`, `SESS=2`, `PLAN=4`, `MESH=8`,
 *   `OWN=16`, `SEC=32`; `clinician_ro` read-only, `coach` restricted to
 *   `catalog`/`schedule`, non-`OWN` blocked from secret keys and `photo`/`grant`
 *   vault items) and an allowlisted 10-namespace RPC gate (`db`, `billing`,
 *   `rbac`, `haptics`, `geo`, `ble`, `health`, `notify`, `auth`, `scan`).
 * Manages offline grant unions (14-day grace), 3-tier localized pricing
 *   (7-day `price_quote` cache), `state.liveMask` workout-active paywall
 *   immunity, 24h paywall snoozing, and `ctx.mount` declarative permission,
 *   entitlement, and adaptive-refresh wrapping.
 * Derives `cardioProf`, `athleteConstraints`, and `nutriProf` views from
 *   `kv_cfg('profile')` and exposes `ctx.img` (EXIF/GPS-stripped WebP + optional
 *   32x32 pixel data), `ctx.sched`, `ctx.jitai`, `ctx.notify`, `ctx.guest`,
 *   `ctx.share`, `ctx.clock`, `ctx.audio`, `ctx.ui`, and `ctx.pack`.
 *
 * Side effects:
 * DOM & navigation: mutates `document.title`, sets `documentElement`
 *   `colorScheme`, calls `history.replaceState` to scrub query/hash tokens,
 *   and parses SVG markup into target nodes via `ctx.ui.slotSvg`.
 * Storage & globals: reads/writes `localStorage` (`ui_theme` and `ctx.prefs`),
 *   deletes stale `guest_*` OPFS directories on boot, writes media via
 *   `ctx.assets.put`, and assigns `globalThis.pocketPlug.togglePack`.
 * Database & I/O: executes DDL and reads/writes SQLite (persisting `#grant=`
 *   tokens to `vault_items`, profile/quote/snooze state to `kv_cfg`, and JITAI
 *   outcomes to `daily_bio`), invokes `hal.notify`/`hal.mesh` or queues RPC
 *   calls into the in-memory `outbox`, fetches static packs, and dynamically
 *   imports cartridge/compute modules.
 * Events & media: emits `CustomEvent`s on an internal `EventTarget` bus
 *   (`db:changed`, `profile:*`, `rbac:changed`, `entitle:changed`,
 *   `paywall:open`, `notify:local`, `cart:mounted`, `guest:changed`, `ui:*`),
 *   registers `setInterval` timers, creates `ImageBitmap`/`OffscreenCanvas`
 *   instances, and invokes `speechSynthesis.speak`.
 *
 * Architectural context:
 * Tier 1 orchestrator inside the 5-cartridge stratified architecture
 *   (`core/kernel.js`, `cart/{kinetic,soma,vault}.js`, lazy `opt/edge.js`).
 * Zero-static-import design keeps heavy crypto, SQL fallback, scheduling,
 *   and locale tables out of the kernel file by loading stateless Tier 2/3
 *   packs on demand via `ctx.pack()`.
 * Swaps native Capacitor bindings and web implementations solely through the
 *   injected `hal` object rather than maintaining a separate companion kernel.
 *
 * Dependencies:
 * External npm packages: none (zero static imports).
 * DOM contract: `#app` (or custom `root`) carrying a JSON manifest in
 *   `data-manifest` or `textContent`.
 * Optional injected HAL: `hal.sql`, `hal.billing`, `hal.notify`, `hal.mesh`,
 *   and allowlisted RPC namespace handlers.
 * Lazy compute/data packs (`packs/`): `compute/web-sql.js` (fallback when
 *   `hal.sql` is omitted), `compute/crypto.js` (`verifyToken`, `unionGrants`,
 *   `packLink`), `compute/sched.js` (`plan`, `ripple`, `jitai`),
 *   `data/locales.json`, and caller-referenced schema JSONs.
 * Cartridge modules loaded dynamically: `cfg.carts` (defaulting to
 *   `../cart/kinetic.js`, `../cart/soma.js`, `../cart/vault.js`) and lazy
 *   `../opt/edge.js`.
 * Platform/Web APIs: `EventTarget`, `CustomEvent`, `URL`/`URLSearchParams`,
 *   `history`, `localStorage`, `navigator.storage` (OPFS), `fetch`,
 *   `structuredClone`, `createImageBitmap`, `OffscreenCanvas`, `DOMParser`,
 *   `Intl.DateTimeFormat`, `setInterval`/`clearInterval`, `speechSynthesis`.
 */

const P = { BIO: 1, SESS: 2, PLAN: 4, MESH: 8, OWN: 16, SEC: 32 };
const RPC = new Set(['db','billing','rbac','haptics','geo','ble','health','notify','auth','scan']);
const SEC = /pin_hash|auth_tokens_enc|rbac_keypair|active_role_sess/i;
const DDL = `CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,kind,ts,dur_s,meta);
CREATE TABLE IF NOT EXISTS daily_bio(day,kind,k,val,meta,PRIMARY KEY(day,kind,k));
CREATE TABLE IF NOT EXISTS catalog(id TEXT PRIMARY KEY,kind,name,meta);
CREATE TABLE IF NOT EXISTS schedule(id TEXT PRIMARY KEY,kind,ref_id,day,start_m,dur_m,prio,status,meta);
CREATE TABLE IF NOT EXISTS kv_cfg(k TEXT PRIMARY KEY,v);
CREATE TABLE IF NOT EXISTS vault_items(id TEXT PRIMARY KEY,kind,ts,meta);`;

export async function bootKernel({ mode = 'web', hal = {}, root = '#app' } = {}) {
  const el = globalThis.document?.querySelector(root);
  const cfg = JSON.parse(el?.dataset.manifest || el?.textContent || '{}');
  const bus = new EventTarget(), packs = new Map(), carts = new Map(), outbox = [];
  const on = (e, fn) => (bus.addEventListener(e, ev => fn(ev.detail)), () => bus.removeEventListener(e, fn));
  const emit = (e, detail) => bus.dispatchEvent(new CustomEvent(e, { detail }));
  const pack = id => packs.get(id) || packs.set(id, id.endsWith('.js')
    ? import(`../packs/${id}`)
    : fetch(`packs/${id}`).then(r => id.endsWith('.json') ? r.json() : r.arrayBuffer())).get(id);

  const u = globalThis.location ? new URL(location.href) : null;
  const q = u?.searchParams, h = new URLSearchParams(u?.hash.slice(1) || '');
  const state = {
    mode, liveMask: 0, guestMode: q?.get('guest') === '1', activeRole: { role: 'owner', mask: 63 },
    entitlement: { caps: new Set(), graceEnd: 0 }, profile: {}, refreshQueue: [], deadLetters: [],
    auth: null, authCallback: q?.get('code') ? Object.fromEntries(q) : null, priceQuote: null,
    pendingLaunch: q?.get('view') || q?.get('act') ? { view: q.get('view'), act: q.get('act') } : null
  };
  const initTokens = { grant: h.get('grant'), role: h.get('role'), share: h.get('share') };
  if (u) {
    document.title = cfg.title || document.title;
    document.documentElement.style.colorScheme = localStorage.getItem('ui_theme') || cfg.theme || 'auto';
    history.replaceState({}, '', u.pathname);
  }
  const opfsRoot = await navigator.storage?.getDirectory?.().catch(() => null);
  if (opfsRoot) for await (const [n] of opfsRoot.entries()) if (n.startsWith('guest_')) await opfsRoot.removeEntry(n, { recursive: true }).catch(() => {});

  const can = m => (state.activeRole.mask & m) === m;
  const sqlGuard = (sql, p = []) => {
    const w = /^\s*(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP)/i.test(sql), r = state.activeRole.role;
    if (r === 'clinician_ro' && w) throw new Error('RBAC_RO');
    if (r === 'coach' && w && !/\b(catalog|schedule)\b/i.test(sql)) throw new Error('RBAC_COACH');
    if (!can(P.OWN) && (SEC.test(sql) || p.some(x => SEC.test(String(x))) || /\bvault_items\b/i.test(sql) && /photo|grant/i.test(sql + p))) throw new Error('RBAC_SEC');
  };
  const rawSql = hal.sql || (await pack('compute/web-sql.js')).openSql;
  const dbConn = await rawSql(state.guestMode ? ':memory:' : cfg.db || 'pocket.db');
  await dbConn.exec(DDL);
  const db = {
    query: (s, p) => (sqlGuard(s, p), dbConn.query(s, p)),
    run: async (s, p, tag) => { sqlGuard(s, p); const r = await dbConn.run(s, p); tag && emit('db:changed', { tag }); return r; },
    batch: async (ops, tag) => { ops.forEach(([s, p]) => sqlGuard(s, p)); const r = await dbConn.batch(ops); tag && emit('db:changed', { tag }); return r; },
    kvGet: async (k, d = null) => JSON.parse((await db.query('SELECT v FROM kv_cfg WHERE k=?', [k]))[0]?.v ?? 'null') ?? d,
    kvSet: (k, v) => db.run('INSERT OR REPLACE INTO kv_cfg VALUES(?,?)', [k, JSON.stringify(v)], `kv:${k}`)
  };

  const deriveProf = p => {
    state.profile = p;
    state.cardioProf = { ...p.hr, birthYear: p.bio?.birthYear, privacy: p.privacy };
    state.athleteConstraints = { equip: p.equipMask | 0, injuries: p.injuries || [] };
    state.nutriProf = { allergens: p.allergenMask | 0, diet: p.dietMask | 0, equip: p.equipMask | 0 };
  };
  deriveProf(await db.kvGet('profile', {}));
  const profile = {
    patch: async (d, src = 'manual') => {
      const p = structuredClone(state.profile);
      for (const [k, v] of Object.entries(d)) if (src !== 'wearable' || p[k] == null) p[k] = v;
      p._src = { ...p._src, ...Object.fromEntries(Object.keys(d).map(k => [k, src])) };
      await db.kvSet('profile', p); deriveProf(p); emit('profile:changed', p);
    },
    ensure: (fields, opts = {}) => emit('profile:ensure', { fields, snoozeDays: 7, ...opts }),
    propose: (field, val, prio = 2) => !state.liveMask && (state.refreshQueue.push({ field, val, prio, ts: Date.now(), undoMs: 8e3 }), emit('profile:refresh', state.refreshQueue))
  };

  const rbac = {
    async verify(tok) {
      const { verifyToken } = await pack('compute/crypto.js');
      const rev = await db.query("SELECT id FROM vault_items WHERE kind='role'");
      state.activeRole = await verifyToken(tok, cfg.entitlementPubKey, rev);
      emit('rbac:changed', state.activeRole);
    }
  };
  const entitle = {
    has: cap => state.entitlement.caps.has(cap) || Date.now() < state.entitlement.graceEnd,
    async refresh() {
      const { unionGrants } = await pack('compute/crypto.js');
      const rows = await db.query("SELECT meta FROM vault_items WHERE kind='grant'");
      state.entitlement = await unionGrants(rows, cfg.entitlementPubKey, 14);
      emit('entitle:changed', state.entitlement);
    },
    async quote() {
      if (hal.billing?.catalog) return state.priceQuote = await hal.billing.catalog();
      const cached = await db.kvGet('price_quote');
      if (cached && Date.now() - cached.ts < 6048e5) return state.priceQuote = cached;
      const loc = await pack('data/locales.json');
      return state.priceQuote = loc[Intl.DateTimeFormat().resolvedOptions().timeZone] || loc.USD;
    },
    gate: async (cap, meta = {}, fn) => {
      if (entitle.has(cap)) return fn?.();
      if (state.liveMask && !meta.explicit) return false;
      const snz = await db.kvGet('paywall_snooze', {});
      if (!meta.explicit && snz[cap] > Date.now()) return false;
      emit('paywall:open', { cap, ...meta, quote: await entitle.quote() }); return false;
    }
  };

  const sched = {
    plan: async (item) => (await pack('compute/sched.js')).plan(item, db, state.profile),
    rippleMissed: async (day) => (await pack('compute/sched.js')).ripple(day, db, state.profile)
  };
  const notify = { send: (msg) => hal.notify ? hal.notify.send(msg) : emit('notify:local', msg) };
  const jitai = {
    propose: async (p) => (await pack('compute/sched.js')).jitai(p, state, notify),
    record: (id, act) => db.run('INSERT OR REPLACE INTO daily_bio VALUES(?,?,?,?,?)', [new Date().toISOString().slice(0,10), 'jitai', id, act, '{}'])
  };
  const img = async (blob, { max = 1024, q = .82, hsv } = {}) => {
    const bm = await createImageBitmap(blob), s = Math.min(1, max / Math.max(bm.width, bm.height));
    const c = new OffscreenCanvas(bm.width * s | 0, bm.height * s | 0);
    c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height);
    let bins; if (hsv) { const h = new OffscreenCanvas(32, 32), g = h.getContext('2d'); g.drawImage(bm, 0, 0, 32, 32); bins = g.getImageData(0, 0, 32, 32).data; }
    bm.close(); return { blob: await c.convertToBlob({ type: 'image/webp', quality: q }), hsv: bins };
  };
  const mesh = {
    rpc: async (ns, fn, args = []) => { if (!RPC.has(ns)) throw new Error('RPC_DENY'); return hal[ns]?.[fn]?.(...args) ?? outbox.push({ ns, fn, args }); },
    publish: (ch, msg) => (can(P.MESH) ? hal.mesh?.publish(ch, msg) : null)
  };
  const mount = (id, spec) => {
    const wrap = (fn, [pm = 0, cap, src] = []) => (...a) => (!pm || can(pm)) && (cap ? entitle.gate(cap, { src }, () => fn(...a)) : fn(...a));
    spec.actions = Object.fromEntries(Object.entries(spec.actions || {}).map(([k, [g, fn]]) => [k, wrap(fn, g)]));
    spec.refreshes?.forEach(([f, pr, pred]) => on('db:changed', () => { const v = pred(state); if (v != null) profile.propose(f, v, pr); }));
    carts.set(id, spec); emit('cart:mounted', { id, facets: spec.facets || [] });
  };

  const ctx = {
    P, state, config: cfg, hal, on, emit, db, pack, mount, can, rbac, entitle, profile, sched, notify, jitai, img, mesh,
    guest: { set: v => (state.guestMode = v, emit('guest:changed', v)) },
    prefs: { get: k => localStorage.getItem(k), set: (k, v) => localStorage.setItem(k, v) },
    opfs: opfsRoot, assets: { put: async (k, b) => opfsRoot && (await (await opfsRoot.getFileHandle(k, { create: true })).createWritable()).write(b) },
    clock: { start: (ms, fn) => setInterval(fn, ms), stop: id => clearInterval(id) },
    audio: { duck: () => {}, say: t => globalThis.speechSynthesis?.speak(new SpeechSynthesisUtterance(t)) },
    ui: { toast: m => emit('ui:toast', m), slotSvg: (el, s) => el.replaceChildren(new DOMParser().parseFromString(s, 'image/svg+xml').documentElement), renderSchema: async (p, d) => emit('ui:schema', { schema: await pack(p), data: d }) },
    share: { packLink: async p => (await pack('compute/crypto.js')).packLink(p) }
  };
  if (initTokens.grant) await db.run("INSERT OR REPLACE INTO vault_items VALUES(?,?,?,?)", [`g_${Date.now()}`, 'grant', Date.now(), initTokens.grant]);
  if (initTokens.role) await rbac.verify(initTokens.role);
  await entitle.refresh();
  const loadCart = async p => (await import(p)).init(ctx);
  globalThis.pocketPlug = { togglePack: async (cap, p = '../opt/edge.js') => entitle.gate(cap, { explicit: true }, () => loadCart(p)) };
  for (const c of cfg.carts || ['../cart/kinetic.js', '../cart/soma.js', '../cart/vault.js']) await loadCart(c);
  return ctx;
}
