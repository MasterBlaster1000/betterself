/**
* @fileoverview Microkernel substrate, multi-facet cartridge loader, dock shell,
* UI layer, P2P mesh transport, offline SQLite outbox sync, Unified Cross-Platform
* Freemium Entitlement Engine (`ctx.entitle`, `state.entitlement`, `entitle:changed`),
* Cryptographic RBAC & SQLite Boundary Guard (`ctx.rbac`, `ctx.can`, `state.activeRole`,
* `rbac:changed`), Contextual Paywall & 3-Tier Pricing Localization Engine (`paywall:open`),
* Flexible Scheduling Engine (Quiet Hours Enforcement, Conflict Resolution & `kind='meal'`
* lane isolation with locked-slot protection), 5-channel Smart Notification Delivery router,
* Adaptive JITAI Reminder Engine (`ctx.jitai`), Master Profile, Staged Capture
* (Day-0 -> JIT) & Adaptive Refresh Engine (`ctx.profile`, `state.profile`,
* `state.refreshQueue`, derived `state.cardioProf` / `state.athleteConstraints` /
* `state.nutriProf` with EU-14 + US-9 allergen, diet & equipment bitmasks), OAuth/Passkey
* auth boot substrate (`ctx.config.auth`, `state.auth`, `state.authCallback`,
* `auth:changed`), and Guest Preview I/O Virtualizer (`ctx.guest`, `ctx.prefs`, `ctx.opfs`,
* `state.guestMode`, `guest:changed`).
 *
* - Boots from the declarative JSON manifest inside `#app`, applies `document.title` and
*   `ctx.prefs` `ui_theme` (`colorScheme`), resolves `ctx.config.auth` and `ctx.config.billing`,
*   intercepts & scrubs OAuth callback params plus `#grant=` / `#role=` capability tokens from
*   the URL, ingests `?guest=1`, `?view=`, `?act=`, and `#share=` payloads, sweeps stale
*   `guest_*` OPFS directories, and bootstraps the canonical 6-table SQLite spine (`sessions`,
*   `daily_bio`, `catalog`, `schedule`, `kv_cfg`, `vault_items`) supporting `features/nutrition.js`
*   (`catalog` `recipe`/`pantry`, `schedule` `meal`, `daily_bio` `nutrition`, `kv_cfg('nutri_cfg')`,
*   and canonical `nutrition:plan` boundary events).
* - Hydrates versioned Master Profile `kv_cfg('profile')` into `state.profile` with live
*   `van.derive` projections (`state.cardioProf`, `state.athleteConstraints`, `state.nutriProf`),
*   provenance precedence, contextual JIT sheet/inline prompts (7d snooze), and workout-immune
*   Adaptive Refresh banners (72h global cooldown, 30d field snooze, 8s Undo rollback).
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
const W = globalThis, D = document, L = location, N = navigator, S = localStorage, J = JSON, O = Object, F = O.freeze, M = Math, C = crypto.subtle;
W.van = van;
const { tags: h, state: vs, derive, add } = van;

const TBLS = [
  ['sessions', 'id TEXT PRIMARY KEY,day TEXT,ts INT,dur_s INT,kind TEXT,sport TEXT,srpe REAL,trimp REAL,metrics TEXT,details TEXT,track TEXT,src TEXT'],
  ['daily_bio', 'day TEXT,kind TEXT,key TEXT,val REAL,meta TEXT,prio INT DEFAULT 9,PRIMARY KEY(day,kind,key)'],
  ['catalog', 'id TEXT PRIMARY KEY,kind TEXT,name TEXT,muscles TEXT,equip TEXT,swap_id TEXT,spec TEXT'],
  ['schedule', 'id TEXT PRIMARY KEY,day TEXT,start_m INT,dur_m INT,prio INT DEFAULT 2,kind TEXT,tpl_id TEXT,spec TEXT'],
  ['kv_cfg', 'k TEXT PRIMARY KEY,v TEXT'],
  ['vault_items', 'id TEXT PRIMARY KEY,kind TEXT,ts INT,hash TEXT,meta TEXT']
];
const SCHEMA = TBLS.map(([t, c]) => `CREATE TABLE IF NOT EXISTS ${t}(${c})`), ALL = TBLS.map(x => x[0]);
const PERSONAS = ['Holistic Health', 'Runner', 'Strength Lifter', 'Power User'], PILLARS = ['Home', 'Train', 'Sleep', 'Recovery', 'Body/More'];
const PERM = F(O.fromEntries('READ_BIO,READ_SESS,WRITE_PLAN,MESH_POST,WRITE_OWN,VAULT_SEC,COHORT_ADMIN,ROLE_MINT'.split(',').map((k, i) => [k, 1 << i])));
const RMASK = F({ owner: 63, coach: 7, clinician_ro: 3, expired: 0 });
const PPP = F({ USD: [1, 2], EUR: [.95, 2], GBP: [.82, 2], CHF: [.95, 2], CAD: [1.35, 2], AUD: [1.35, 2], PLN: [2.6, 2], BRL: [2.8, 2], MXN: [9.5, 2], INR: [35, 0], JPY: [110, 0], KRW: [950, 0] });
const REGC = F(O.fromEntries('US:USD,GB:GBP,UK:GBP,CH:CHF,LI:CHF,CA:CAD,AU:AUD,PL:PLN,BR:BRL,MX:MXN,IN:INR,JP:JPY,KR:KRW'.split(',').map(x => x.split(':'))));
const EU_RE = /^(DE|FR|IT|ES|NL|BE|AT|IE|PT|FI|GR|LU|SI|SK|EE|LV|LT|HR|CY|MT)$/;
const TZC = [[/^Europe\/(Zurich|Vaduz)/i, 'CHF'], [/^Europe\/(London|Belfast)/i, 'GBP'], [/^Europe\/Warsaw/i, 'PLN'], [/^Europe\//i, 'EUR'], [/^Asia\/Tokyo/i, 'JPY'], [/^Asia\/Seoul/i, 'KRW'], [/^Asia\/(Kolkata|Calcutta)/i, 'INR'], [/^America\/(Sao_Paulo|Fortaleza|Recife|Manaus)/i, 'BRL'], [/^America\/(Mexico_City|Monterrey|Cancun|Tijuana)/i, 'MXN'], [/^America\/(Toronto|Vancouver|Montreal|Edmonton|Halifax)/i, 'CAD'], [/^Australia\//i, 'AUD']];
const ALLERGENS = F('gluten,crustaceans,eggs,fish,peanuts,soy,milk,tree_nuts,celery,mustard,sesame,sulphites,lupin,molluscs,wheat'.split(','));
const DIETS = F('omnivore,pescatarian,vegetarian,vegan,halal,kosher,gluten_free,dairy_free'.split(','));
const EQUIP = F('stove,oven,microwave,blender,air_fryer,slow_cooker,grill,none'.split(','));
const toMask = (arr, list) => (Array.isArray(arr) ? arr : []).reduce((m, k) => { const i = list.indexOf(k); return i >= 0 ? m | 1 << i : m; }, 0);
const detCur = () => {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '', m = TZC.find(([r]) => r.test(tz));
    if (m) return m[1];
    const reg = (N.language || 'en-US').split(/[-_]/)[1]?.toUpperCase();
    return REGC[reg] || (EU_RE.test(reg) ? 'EUR' : 'USD');
  } catch { return 'USD'; }
};
const SPKI = [48, 42, 48, 5, 6, 3, 43, 101, 112, 3, 33, 0], ED = { name: 'Ed25519' };
const CLOAK = 'auth,entitlement,activeRole,roleClaims,cohortRole,priceCatalog,phoneId,roomId,roomPass,cohortId,cohortKey,deadLetters,uiTheme,profile,refreshQueue,nutriCfg,mealPlan,dailyNutrition,dailyReadiness,hrvReadiness,cardioLoad,loadInsights,sleepScs,muscleReadiness,wearableSleep,bleHr,jitaiPassive'.split(',');
const G_CLEAR = 'dailyReadiness,hrvReadiness,cardioLoad,loadInsights,sleepScs,muscleReadiness,mealPlan,dailyNutrition'.split(',');
const USER_W = {
  sessions: `kind != 'ckpt' AND COALESCE(src,'') NOT LIKE 'seed%'`,
  daily_bio: `kind != 'jitai' AND COALESCE(meta,'') NOT LIKE '%"src":"seed"%'`,
  catalog: `id NOT LIKE 'seed%' AND COALESCE(spec,'') NOT LIKE '%"src":"seed"%'`,
  schedule: `id NOT LIKE 'seed%' AND COALESCE(spec,'') NOT LIKE '%"src":"seed"%'`,
  vault_items: `id NOT LIKE 'seed%' AND COALESCE(meta,'') NOT LIKE '%"src":"seed"%'`
};
const DEF_P = F({
  v: 1, persona: null, units: 'metric',
  bio: F({ birthYear: null, sex: null, kg: null, cm: null, cycleTrack: null }),
  hr: F({ max: null, rhr: null, lthr: null, model: 'tanaka', zones: null }),
  train: F({ exp: null, split: 'full', format: 'circuit', tone: 'calm', durMin: 30, tempoBpm: 100, equip: null, injuries: null, calibrated: false }),
  goals: F({ steps: 8000, sleepMin: 480, wakeTargetMin: null, streak: true }),
  nutri: F({ allergens: null, diet: null, equip: null, kcal: null, p: null, c: null, f: null, fib: null, trainKcal: null, trainP: null, trainC: null, trainF: null, freq: 3, prePostSnack: false, ifStartM: null, ifEndM: null, budget: null, currency: null, variety: 0.5 }),
  privacy: F({ cohortShare: false, photoBackup: false, reportMute: false }),
  _meta: F({})
});
const P_FIELDS = F({
  persona: ['Persona', 'select', PERSONAS],
  units: ['Units', 'select', ['metric', 'imperial']],
  'bio.birthYear': ['Birth year', 'number', { min: 1920, max: 2015 }],
  'bio.sex': ['Scoring category (DOTS/Wilks)', 'select', ['f', 'm', 'x']],
  'bio.kg': ['Body weight (kg)', 'number', { step: 0.1, min: 20, max: 350 }],
  'bio.cm': ['Height (cm)', 'number', { min: 100, max: 250 }],
  'bio.cycleTrack': ['Adjust readiness for menstrual cycle?', 'bool'],
  'hr.max': ['Max HR (bpm)', 'number', { min: 110, max: 230 }],
  'hr.rhr': ['Resting HR (bpm)', 'number', { min: 30, max: 110 }],
  'hr.lthr': ['Lactate threshold HR (bpm)', 'number', { min: 90, max: 220 }],
  'hr.model': ['HR zone model', 'select', ['tanaka', 'hrr', 'lthr']],
  'train.exp': ['Training experience', 'select', ['novice', 'int', 'adv']],
  'train.split': ['Training split', 'select', ['full', 'upper_lower', 'ppl']],
  'train.format': ['Session format', 'select', ['circuit', 'straight', 'emom']],
  'train.tone': ['Coaching tone', 'select', ['calm', 'direct', 'playful']],
  'train.durMin': ['Session duration (min)', 'number', { min: 5, max: 180 }],
  'train.tempoBpm': ['Tempo BPM', 'number', { min: 40, max: 200 }],
  'train.equip': ['Available equipment', 'chips', ['bw', 'db', 'kb', 'barbell', 'pullup', 'bench', 'gym']],
  'train.injuries': ['Active limitations', 'chips', ['none', 'knee', 'shoulder', 'low_back', 'ankle', 'wrist']],
  'goals.steps': ['Daily step goal', 'number', { step: 500, min: 1000, max: 50000 }],
  'goals.sleepMin': ['Sleep target (min)', 'number', { step: 15, min: 240, max: 720 }],
  'goals.wakeTargetMin': ['Target wake time', 'time'],
  'goals.streak': ['Show step streak', 'bool'],
  'nutri.allergens': ['Allergens (EU 14 + US 9)', 'chips', ALLERGENS],
  'nutri.diet': ['Dietary pattern', 'chips', DIETS],
  'nutri.equip': ['Kitchen appliances', 'chips', EQUIP],
  'nutri.kcal': ['Rest-day calories (kcal)', 'number', { min: 800, max: 8000, step: 50 }],
  'nutri.p': ['Rest-day protein (g)', 'number', { min: 20, max: 500 }],
  'nutri.c': ['Rest-day carbs (g)', 'number', { min: 0, max: 1200 }],
  'nutri.f': ['Rest-day fat (g)', 'number', { min: 10, max: 300 }],
  'nutri.fib': ['Daily fiber target (g)', 'number', { min: 0, max: 120 }],
  'nutri.trainKcal': ['Training-day calories (kcal)', 'number', { min: 800, max: 8000, step: 50 }],
  'nutri.trainP': ['Training-day protein (g)', 'number', { min: 20, max: 500 }],
  'nutri.trainC': ['Training-day carbs (g)', 'number', { min: 0, max: 1200 }],
  'nutri.trainF': ['Training-day fat (g)', 'number', { min: 10, max: 300 }],
  'nutri.freq': ['Meals per day', 'number', { min: 2, max: 6, step: 1 }],
  'nutri.prePostSnack': ['Include pre/post-workout snack', 'bool'],
  'nutri.ifStartM': ['Fasting window eat start', 'time'],
  'nutri.ifEndM': ['Fasting window eat end', 'time'],
  'nutri.budget': ['Weekly grocery budget', 'number', { min: 0, max: 10000, step: 5 }],
  'nutri.currency': ['Grocery currency (ISO 4217)', 'select', O.keys(PPP)],
  'nutri.variety': ['Variety vs batch prep (0=batch, 1=variety)', 'number', { min: 0, max: 1, step: 0.1 }],
  'privacy.cohortShare': ['Share verified PBs with cohort', 'bool'],
  'privacy.photoBackup': ['Include progress photos in backups', 'bool'],
  'privacy.reportMute': ['Mute post-workout report popup', 'bool']
});
const P_SRC = F({ manual: 4, jit: 4, day0: 4, passive: 3, wearable: 2, default: 1 });
const BAD_K = /^(?:__proto__|constructor|prototype)$/;

const E = new TextEncoder(), TD = new TextDecoder(), enc = s => E.encode(s), dec = b => TD.decode(b);
const err = (m, code) => O.assign(Error(m), code ? { code } : {});
const pp = (r, d) => { if (r == null) return d; try { return J.parse(r); } catch { return r; } };
const pj = (s, d = {}) => typeof s == 'string' ? (() => { try { return J.parse(s); } catch { return d; } })() : (s ?? d);
const cl = v => v && typeof v == 'object' ? J.parse(J.stringify(v)) : v;
const getP = (o, p) => String(p).split('.').reduce((a, k) => BAD_K.test(k) ? void 0 : a?.[k], o);
const setP = (o, p, v) => { const ks = String(p).split('.'); if (ks.some(k => BAD_K.test(k))) return; const k = ks.pop(); ks.reduce((a, c) => (a[c] && typeof a[c] == 'object' ? a[c] : (a[c] = {})), o)[k] = v; };
const mergeP = (b, s) => {
  const o = cl(b);
  if (!s || typeof s != 'object') return o;
  for (const [k, v] of O.entries(s)) if (!BAD_K.test(k))
    o[k] = v && typeof v == 'object' && !Array.isArray(v) && o[k] && typeof o[k] == 'object' && !Array.isArray(o[k]) ? mergeP(o[k], v) : v;
  return o;
};
const day = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
const addD = (i, d) => new Date(Date.parse(i + 'T00:00:00Z') + d * 864e5).toISOString().slice(0, 10);
const fmtM = m => m == null ? '--:--' : `${String(m / 60 | 0).padStart(2, 0)}:${String(m % 60).padStart(2, 0)}`;
const fmtPVal = (path, v) => v == null ? 'unset' : P_FIELDS[path]?.[1] == 'time' ? fmtM(v) : P_FIELDS[path]?.[1] == 'bool' ? (v ? 'Yes' : 'No') : Array.isArray(v) ? (v.length ? v.join(', ') : 'none') : String(v);
const clamp = (v, lo, hi) => M.max(lo, M.min(hi, v));
const cdiff = (a, b) => ((a - b + 720) % 1440 + 1440) % 1440 - 720;
const nowM = (t = Date.now()) => { const d = new Date(t); return d.getHours() * 60 + d.getMinutes(); };
const nextM = m => { const d = new Date(); d.setHours(m / 60 | 0, m % 60, 0, 0); if (+d <= Date.now()) d.setDate(d.getDate() + 1); return +d; };
const qSpans = (s, e) => s < e ? [[s, e]] : [[0, e], [s, 1440]];
const inQ = (m, s, e) => s < e ? m >= s && m < e : m >= s || m < e;
const t64 = u => btoa(u.reduce((s, b) => s + String.fromCharCode(b), '')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const f64 = s => { s = String(s || '').trim().replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(s.padEnd(s.length + (-s.length & 3), '=')), c => c.charCodeAt(0)); };
const pipe = async (u, st) => new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(st)).arrayBuffer());
const sha = async b => [...new Uint8Array(await C.digest('SHA-256', b.arrayBuffer ? await b.arrayBuffer() : b))].map(x => x.toString(16).padStart(2, 0)).join('');
const GS = 'display:grid;gap:10px', FL = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap', MR = 'margin-right:auto', DM = 'font-size:12px;opacity:.75';

let cfg = F({ entitlementPubKey: '', billing: F({ channel: 'auto', skus: F({}) }), auth: F({ rpId: L.hostname, redirectUri: L.origin + L.pathname }) });
const atoms = new Map(), at = (k, d) => atoms.get(k) || atoms.set(k, vs(d)).get(k);
const state = new Proxy({}, { get: (_, k) => typeof k == 'symbol' ? void 0 : k[0] == '$' ? at(k.slice(1)) : at(k).val, set: (_, k, v) => (at(k).val = v, true) });
state.profile = cl(DEF_P);
state.refreshQueue = [];
derive(() => {
  const p = state.profile || DEF_P, b = p.bio || {}, hr = p.hr || {}, tr = p.train || {}, n = p.nutri || {};
  const age = b.birthYear ? new Date().getFullYear() - b.birthYear : null;
  const tanaka = age && age > 5 && age < 110 ? M.round(208 - .7 * age) : null;
  const rawA = toMask(n.allergens, ALLERGENS), aMask = rawA & 1 ? rawA | 1 << 14 : rawA;
  const rest = { kcal: n.kcal ?? null, p: n.p ?? null, c: n.c ?? null, f: n.f ?? null, fib: n.fib ?? null };
  const train = { kcal: n.trainKcal ?? rest.kcal, p: n.trainP ?? rest.p, c: n.trainC ?? rest.c, f: n.trainF ?? rest.f, fib: rest.fib };
  state.cardioProf = { ...hr, birthYear: b.birthYear ?? null, max: hr.max ?? tanaka, maxDerived: hr.max == null && tanaka != null };
  state.athleteConstraints = { equip: Array.isArray(tr.equip) ? tr.equip : [], injuries: Array.isArray(tr.injuries) ? tr.injuries.filter(x => x != 'none') : [] };
  state.nutriProf = { ...n, currency: n.currency || detCur(), aMask, dMask: toMask(n.diet, DIETS), eqMask: toMask(n.equip, EQUIP), targets: { rest, train }, ifWindow: n.ifStartM != null && n.ifEndM != null ? [n.ifStartM, n.ifEndM] : null };
});

const pVer = vs(0);
let memP = null;
const prefs = {
  get: (k, d = null) => (pVer.val, memP ? memP.has(k) ? cl(memP.get(k)) : d : pp(S.getItem(k), d)),
  set: (k, v) => v === void 0 ? prefs.del(k) : (memP ? memP.set(k, cl(v)) : S.setItem(k, J.stringify(v)), pVer.val++, v),
  del: k => (memP ? memP.delete(k) : S.removeItem(k), pVer.val++)
};

const bus = new EventTarget();
let pTags = null, navLaunch = null;
const events = {
  on(t, fn, o) { const cb = e => fn(e.detail, e); bus.addEventListener(t, cb, o); return () => bus.removeEventListener(t, cb, o); },
  emit(t, detail) {
    if (t == 'nav:change') {
      if (detail && typeof detail == 'object' && detail.view) {
        navLaunch = state.pendingLaunch = detail.launch || null;
        if (state.activeView != detail.view) return state.activeView = detail.view, true;
        navLaunch = null;
      } else if (typeof detail == 'string' && state.activeView != detail) return state.activeView = detail, true;
    }
    if (t != 'db:changed') return bus.dispatchEvent(new CustomEvent(t, { detail }));
    const a = Array.isArray(detail) ? detail : [detail || '*'];
    if (pTags) a.forEach(x => pTags.add(x));
    else { pTags = new Set(a); queueMicrotask(() => { const o = [...pTags]; pTags = null; bus.dispatchEvent(new CustomEvent('db:changed', { detail: o })); }); }
  }
};

const cVer = vs(0), liveC = new Set(pp(S.getItem('pk_packs'), ['core'])), disC = new Set(pp(S.getItem('pk_packs_off'), [])), grantC = new Set(), gateC = new Set();
let guestC = null;
const isBill = () => !state.guestMode && !!(cfg.entitlementPubKey || O.keys(cfg.billing?.skus || {}).length);
const isSoc = () => !!(state.cohortId && state.cohortRole != 'revoked');
const hasCap = c => {
  cVer.val;
  if (!c || c == 'core') return true;
  if (state.guestMode) return guestC ? guestC.has(c) || (c == 'cohort:access' && isSoc()) : true;
  if (!isBill()) return true;
  if (c == 'cohort:access' || c == 'opt-in:social') return grantC.has('opt-in:social') || grantC.has('cohort:access') || isSoc();
  return gateC.has(c) ? grantC.has(c) : liveC.has(c) || grantC.has(c);
};
const effCaps = () => {
  cVer.val;
  if (guestC) return new Set([...guestC, ...(isSoc() ? ['opt-in:social', 'cohort:access'] : [])]);
  if (!isBill()) return new Set(['core', ...liveC, ...grantC]);
  const o = new Set(['core']);
  for (const c of liveC) !gateC.has(c) && !disC.has(c) && o.add(c);
  for (const c of grantC) !disC.has(c) && o.add(c);
  if (isSoc() && !disC.has('opt-in:social')) o.add('opt-in:social').add('cohort:access');
  return o;
};
const saveCaps = () => {
  guestC ? memP?.set('pk_packs', [...guestC]) : (S.pk_packs = J.stringify([...liveC]), S.pk_packs_off = J.stringify([...disC]));
  cVer.val++;
};
const capabilities = {
  has: t => effCaps().has(t),
  add(t) {
    if (guestC) return guestC.add(t), saveCaps();
    if (isBill() && gateC.has(t) && !hasCap(t)) return entitle.gate(t, { src: 'pack_add' });
    disC.delete(t); liveC.add(t); saveCaps();
  },
  delete(t) { if (t != 'core') { guestC ? guestC.delete(t) : (liveC.delete(t), disC.add(t)); saveCaps(); } },
  [Symbol.iterator]: () => effCaps()[Symbol.iterator]()
};

const isWkt = () => !!(state.kineActive || state.strWid || state.cardioLive || state.cardioActive);
const effMask = () => {
  const r = state.activeRole || 'owner';
  if (state.roleClaims?.exp && Date.now() / 1e3 > state.roleClaims.exp) return 0;
  let m = RMASK[r] ?? RMASK.clinician_ro;
  if (r == 'owner') {
    if (state.cohortRole == 'guest' || state.cohortRole == 'revoked') m &= ~PERM.MESH_POST;
    if (state.cohortRole == 'admin') m |= PERM.COHORT_ADMIN;
    if (hasCap('role:mint')) m |= PERM.ROLE_MINT;
  }
  return m;
};
const can = q => { const b = typeof q == 'string' ? PERM[q] ?? 0 : +(q || 0); return (effMask() & b) === b; };

const cSubs = new Set();
new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(Date.now()),250)'], { type: 'text/javascript' }))).onmessage = e => cSubs.forEach(f => f(e.data));
const bindClock = sig => {
  const on = fn => { cSubs.add(fn); const off = () => cSubs.delete(fn); sig?.addEventListener('abort', off, { once: true }); return off; };
  return O.assign(on, { on, now: () => Date.now() });
};

let actx, mGain, dTmr;
const ensA = () => (actx ||= ((mGain = (actx = new AudioContext()).createGain()).connect(actx.destination), actx), actx.state == 'suspended' && actx.resume(), actx);
const audio = {
  get gainNode() { return ensA(), mGain; },
  duck(ms = 1e3) {
    if (actx) { mGain.gain.setTargetAtTime(.2, actx.currentTime, .04); clearTimeout(dTmr); dTmr = setTimeout(() => mGain.gain.setTargetAtTime(1, actx.currentTime, .08), ms); }
    events.emit('audio:duck', { ms });
  },
  beep(hz = 880, ms = 90) { const c = ensA(), o = c.createOscillator(), g = c.createGain(); o.frequency.value = hz; g.gain.value = .22; o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + ms / 1e3); },
  say(txt, opts = {}) { if (txt && W.speechSynthesis) { audio.duck(M.max(900, txt.length * 65)); if (opts.interrupt !== false) speechSynthesis.cancel(); speechSynthesis.speak(O.assign(new SpeechSynthesisUtterance(txt), opts)); } },
  ramp(hz = 440, s = 45) {
    const c = ensA(), t0 = c.currentTime, o = c.createOscillator(), g = c.createGain();
    o.setPeriodicWave(c.createPeriodicWave(new Float32Array(4), new Float32Array([0, 1, .3, .1])));
    o.frequency.value = hz; g.gain.setValueAtTime(.001, t0); g.gain.linearRampToValueAtTime(.8, t0 + M.max(1, s));
    o.connect(g); g.connect(mGain); o.start(t0);
    let done;
    return () => { if (!done) { done = 1; try { const t = c.currentTime; g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(1e-4, t, .04); o.stop(t + .15); } catch {} } };
  }
};
const bindAudio = defer => ({ get gainNode() { return audio.gainNode; }, duck: audio.duck, beep: audio.beep, say: audio.say, ramp: (hz, s) => { const st = audio.ramp(hz, s); defer?.(st); return st; } });

const opfsRoot = () => N.storage.getDirectory();
const sweepGuest = async () => { try { const r = await N.storage?.getDirectory?.(); if (r) for await (const [k] of r.entries()) k.startsWith('guest_') && await r.removeEntry(k, { recursive: true }).catch(() => {}); } catch {} };
const opfs = async (n = 'assets', o = { create: true }) => {
  if (!can(PERM.WRITE_OWN) && o?.create) throw err('RBAC: OPFS write denied', 'ERR_RBAC_DENIED');
  const c = String(n).replace(/^guest_/, '');
  return (await opfsRoot()).getDirectoryHandle(state.guestMode ? 'guest_' + c : c, o);
};
const sumDir = async d => { let n = 0; for await (const [, h] of d.entries()) n += h.kind == 'file' ? (await h.getFile()).size : await sumDir(h); return n; };

const G_CAP = 32 << 20;
let memA = new Map();
const sumMem = () => [...memA.values()].reduce((n, b) => n + (b.size || b.byteLength || 0), 0);
const liveAssets = {
  async put(b) { const k = await sha(b), d = await (await opfsRoot()).getDirectoryHandle('assets', { create: true }), w = await (await d.getFileHandle(k, { create: true })).createWritable(); await w.write(b); await w.close(); return k; },
  async get(k) { return (await (await (await opfsRoot()).getDirectoryHandle('assets')).getFileHandle(k)).getFile(); },
  async del(k) { await (await (await opfsRoot()).getDirectoryHandle('assets', { create: true })).removeEntry(k).catch(() => {}); },
  async quota() {
    const r = await opfsRoot(), e = await N.storage?.estimate?.() || {};
    const s = await r.getFileHandle('snap.sqlite').then(f => f.getFile()).then(f => f.size).catch(() => 0);
    const m = await r.getDirectoryHandle('assets').then(sumDir).catch(() => 0) + await r.getDirectoryHandle('cv_clips').then(sumDir).catch(() => 0);
    return { sqliteBytes: s, mediaBytes: m, usage: e.usage || s + m, quota: e.quota || 0 };
  }
};
const assets = {
  async put(b) {
    if (!can(PERM.WRITE_OWN)) throw err('RBAC: Asset write denied', 'ERR_RBAC_DENIED');
    if (!state.guestMode) return liveAssets.put(b);
    if (sumMem() + (b.size || 0) > G_CAP) throw err('Guest asset cap (32 MB) reached');
    const k = await sha(b); memA.set(k, b); return k;
  },
  async get(k) {
    if (!can(PERM.VAULT_SEC)) throw err('RBAC: Private vault asset access denied', 'ERR_RBAC_DENIED');
    if (!state.guestMode) return liveAssets.get(k);
    if (!memA.has(k)) throw err('NotFoundError');
    return memA.get(k);
  },
  async del(k) {
    if (!can(PERM.VAULT_SEC)) throw err('RBAC: Asset delete denied', 'ERR_RBAC_DENIED');
    return state.guestMode ? void memA.delete(k) : liveAssets.del(k);
  },
  async quota() {
    if (!state.guestMode) return liveAssets.quota();
    const e = await N.storage?.estimate?.() || {}, gc = await opfsRoot().then(r => r.getDirectoryHandle('guest_cv_clips')).then(sumDir).catch(() => 0), m = sumMem() + gc;
    return { sqliteBytes: 0, mediaBytes: m, usage: m, quota: e.quota || G_CAP, guestCap: G_CAP };
  }
};

const qrSvg = str => {
  const b = enc(str), V = [[1, 19, 7], [1, 34, 10], [1, 55, 15], [1, 80, 20], [1, 108, 26], [2, 68, 18], [2, 78, 20], [2, 97, 24], [2, 116, 30]], vi = V.findIndex(([k, d]) => b.length + 2 <= k * d);
  if (vi < 0) return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#fff"/><text x="4" y="18" font-size="5">QR</text></svg>';
  const v = vi + 1, [bl, dL, eL] = V[vi], s = 17 + v * 4, tot = bl * dL, buf = new Uint8Array(tot);
  let bp = 0, pb = (x, n) => { for (let i = n; i--; bp++) if (x >> i & 1) buf[bp >> 3] |= 128 >> (bp & 7); };
  pb(4, 4); pb(b.length, 8); b.forEach(x => pb(x, 8)); pb(0, M.min(4, tot * 8 - bp));
  for (let i = bp + 7 >> 3, p = 0; i < tot; i++, p ^= 1) buf[i] = p ? 17 : 236;
  const gfE = new Uint8Array(512), gfL = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) gfE[i] = gfE[i + 255] = x, gfL[x] = i, x = x << 1 ^ (x & 128 ? 285 : 0);
  const mul = (a, c) => a && c ? gfE[gfL[a] + gfL[c]] : 0;
  let gen = [1];
  for (let i = 0; i < eL; i++) { const ng = new Uint8Array(gen.length + 1); gen.forEach((g, j) => (ng[j] ^= g, ng[j + 1] ^= mul(g, gfE[i]))); gen = ng; }
  const dB = [], eB = [], out = [];
  for (let i = 0; i < bl; i++) {
    const sl = buf.subarray(i * dL, (i + 1) * dL), rem = new Uint8Array(eL);
    for (const x of sl) { const f = x ^ rem[0]; rem.copyWithin(0, 1); rem[eL - 1] = 0; for (let j = 0; j < eL; j++) rem[j] ^= mul(gen[j + 1], f); }
    dB.push(sl); eB.push(rem);
  }
  for (let i = 0; i < dL; i++) for (let k = 0; k < bl; k++) out.push(dB[k][i]);
  for (let i = 0; i < eL; i++) for (let k = 0; k < bl; k++) out.push(eB[k][i]);
  const mat = new Uint8Array(s * s), res = new Uint8Array(s * s), sm = (r, c, d) => (mat[r * s + c] = d, res[r * s + c] = 1);
  for (const [oy, ox] of [[0, 0], [0, s - 7], [s - 7, 0]])
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++)
      if (oy + r >= 0 && oy + r < s && ox + c >= 0 && ox + c < s)
        sm(oy + r, ox + c, +(r >= 0 && r < 7 && c >= 0 && c < 7 && (!r || r == 6 || !c || c == 6 || r >= 2 && r <= 4 && c >= 2 && c <= 4)));
  const ac = v < 2 ? [] : v < 7 ? [6, s - 7] : [6, s - 1 >> 1, s - 7];
  for (const ay of ac) for (const ax of ac) if (!res[ay * s + ax])
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) sm(ay + r, ax + c, +(M.max(M.abs(r), M.abs(c)) != 1));
  for (let i = 8; i < s - 8; i++) (!res[6 * s + i] && sm(6, i, ~i & 1), !res[i * s + 6] && sm(i, 6, ~i & 1));
  if (v >= 7) for (let i = 0, vb = [0x7c94, 0x85bc, 0x9a99][v - 7]; i < 18; i++) { const d = vb >> i & 1, a = s - 11 + i % 3, k = i / 3 | 0; sm(a, k, d); sm(k, a, d); }
  const f1 = [0, 1, 2, 3, 4, 5, 7, 8], f2 = [7, 5, 4, 3, 2, 1, 0];
  for (let i = 0; i < 8; i++) sm(8, f1[i], 0x77c4 >> 14 - i & 1), sm(8, s - 8 + i, 0x77c4 >> 7 - i & 1);
  for (let i = 0; i < 7; i++) sm(f2[i], 8, 0x77c4 >> 6 - i & 1), sm(s - 1 - i, 8, 0x77c4 >> 14 - i & 1);
  sm(s - 8, 8, 1);
  for (let c = s - 1, up = 1, bi = 0; c > 0; c -= 2, up = !up) {
    if (c == 6) c = 5;
    for (let k = 0; k < s; k++) for (let d = 0, r = up ? s - 1 - k : k; d < 2; d++) {
      const cc = c - d, idx = r * s + cc;
      if (!res[idx]) mat[idx] = (bi < out.length * 8 ? out[bi >> 3] >> 7 - (bi & 7) & 1 : 0) ^ (~(r + cc) & 1), bi++;
    }
  }
  let p = '';
  for (let r = 0; r < s; r++) for (let c = 0; c < s; c++) if (mat[r * s + c]) p += `M${c + 2},${r + 2}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s + 4} ${s + 4}"><rect width="100%" height="100%" fill="#fff"/><path fill="#000" d="${p}"/></svg>`;
};

const share = {
  packLink: async o => `${L.origin}${L.pathname}#share=${t64(await pipe(enc(J.stringify(o)), new CompressionStream('deflate-raw')))}`,
  unpackLink: async s => J.parse(dec(await pipe(f64(s.includes('#share=') ? s.split('#share=')[1].split('&')[0] : s.replace(/^#?share=/, '')), new DecompressionStream('deflate-raw')))),
  qrSvg
};

const tMap = new Map(), tHost = h.div({ class: 'pk-toasts' });
const openDlg = (cls, node, o = {}) => {
  const prev = D.activeElement, el = h.dialog({ class: cls }, node);
  el.onclick = e => e.target == el && el.close();
  el.onclose = () => (el.remove(), prev?.focus?.(), o.onClose?.());
  D.body.append(el); el.showModal();
  return { el, close: () => el.open && el.close() };
};
const ui = {
  modal: (n, o) => openDlg('pk-modal', n, o),
  sheet: (n, o) => openDlg('pk-sheet', n, o),
  toast(m, fn, ms = 4e3, lbl = 'Undo') {
    const rm = () => { const r = tMap.get(m); if (r) clearTimeout(r.t), r.el.remove(), tMap.delete(m); };
    if (tMap.has(m)) { const c = tMap.get(m); clearTimeout(c.t); c.t = setTimeout(rm, ms); return; }
    if (tMap.size >= 2) { const [k, v] = tMap.entries().next().value; clearTimeout(v.t); v.el.remove(); tMap.delete(k); }
    const el = h.div({ class: 'pk-toast' }, h.span(m), fn ? h.button({ onclick: () => (rm(), fn()) }, lbl) : null);
    tMap.set(m, { el, t: setTimeout(rm, ms) }); tHost.append(el);
  },
  slotSvg(t, s) {
    const BAD = /^(script|foreignobject|iframe|object|embed)$/i;
    const r = new DOMParser().parseFromString(s, 'image/svg+xml').querySelector('svg') || new DOMParser().parseFromString(s, 'text/html').body.firstElementChild;
    if (!r || BAD.test(r.tagName)) return t;
    const w = D.createTreeWalker(r, 1), kill = [];
    for (let n = w.currentNode; n; n = w.nextNode()) {
      if (BAD.test(n.tagName)) { kill.push(n); continue; }
      for (const a of [...n.attributes]) if (/^on/i.test(a.name) || (/^(href|xlink:href|src)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) n.removeAttribute(a.name);
    }
    kill.forEach(n => n.remove());
    t.replaceChildren(D.importNode(r, true));
    return t;
  }
};

const idbP = new Promise((res, rej) => {
  const r = indexedDB.open('pocket_idb', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('cache', { keyPath: 'k' }); r.result.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true }); };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const idb = async (st, m, fn) => { const d = await idbP; return new Promise((res, rej) => { const tx = d.transaction(st, m), r = fn(tx.objectStore(st)); tx.oncomplete = () => res(r?.result); tx.onerror = () => rej(tx.error); }); };

let room, sRpc, sPub, sStr, sRec = 0, flushing, fTmr, sql3M = null, memDb = null, seeder = null, gBlank = false, savedL = null;
const rpcW = new Map();

const flushOutbox = async (rst = false) => {
  if (flushing || state.guestMode) return;
  flushing = 1; clearTimeout(fTmr);
  try {
    const rows = await idb('outbox', 'readonly', s => s.getAll()) || [];
    if (rst) for (const r of rows) if (r.tries < 0) r.tries = 0, await idb('outbox', 'readwrite', s => s.put(r));
    state.deadLetters = rows.filter(r => r.tries < 0).length;
    if (!state.phoneId) return;
    const tags = new Set();
    for (const r of rows) {
      if (r.tries < 0) continue;
      try {
        await liveMesh.rpc('db', 'batch', [r.stmts]);
        await idb('outbox', 'readwrite', s => s.delete(r.id));
        (r.tags || []).forEach(t => tags.add(t));
      } catch {
        r.tries = r.tries + 1 >= 5 ? -1 : r.tries + 1;
        await idb('outbox', 'readwrite', s => s.put(r));
        if (r.tries < 0) state.deadLetters = (state.deadLetters || 0) + 1;
        else { fTmr = setTimeout(() => flushOutbox(false), 2 ** r.tries * 1e3); break; }
      }
    }
    if (tags.size) events.emit('db:changed', [...tags]);
  } finally { flushing = 0; }
};

const connectMesh = async () => {
  await room?.leave?.(); room = sRpc = sPub = null;
  if (state.guestMode || !state.roomId || !joinRoom) return;
  room = joinRoom({ appId: state.appId || 'pocket-v1', password: state.roomPass || '' }, state.roomId);
  const ra = room.makeAction('rpc'), pa = room.makeAction('pub'), sa = room.makeAction('snap');
  sRpc = (p, target) => ra.send(p, { target }); sPub = p => pa.send(p);
  room.onPeerJoin(({ peerId }) => { if (!state.guestMode) { state.phoneId = peerId; ui.toast('Companion linked'); flushOutbox(); entitle?.syncNative?.().catch(() => {}); } });
  room.onPeerLeave(({ peerId }) => { if (state.phoneId == peerId) state.phoneId = null; });
  ra.onMessage(m => {
    if (state.guestMode) return;
    if (!m?.id && m?.event) return events.emit(m.event, m.payload ?? m);
    const p = rpcW.get(m?.id);
    if (p) rpcW.delete(m.id), m.err ? p.rej(err(m.err)) : p.res(m.res);
  });
  pa.onMessage((m, { peerId }) => { if (!state.guestMode) { events.emit('mesh:event', { ...m, peer: peerId }); if (m?.topic) events.emit('mesh:' + m.topic, m.payload); } });
  sa.onMessage(async (ch, { metadata: m = {} }) => {
    if (state.guestMode) return;
    if (!sStr || m.offset === 0) { N.storage?.persist?.(); sRec = 0; sStr = await (await (await opfsRoot()).getFileHandle('snap.sqlite', { create: true })).createWritable(); }
    await sStr.write(ch); sRec += ch.byteLength || ch.length || 0;
    events.emit('mesh:sync-progress', { received: sRec, total: m.total || sRec, done: !!m.done });
    if (m.done) { await sStr.close(); sStr = null; events.emit('db:changed', ['*']); }
  });
};

const liveMesh = {
  rpc(ns, fn, args = []) {
    if (state.phoneId && sRpc) {
      const id = crypto.randomUUID();
      return new Promise((res, rej) => {
        const t = setTimeout(() => (rpcW.delete(id), rej(err('rpc-timeout'))), 12e3);
        const fail = e => (clearTimeout(t), rpcW.delete(id), rej(e));
        rpcW.set(id, { res: v => (clearTimeout(t), res(v)), rej: fail });
        sRpc({ id, ns, fn, args }, state.phoneId).catch(fail);
      });
    }
    if (ns != 'db' && /Mobi|Android|iPhone/i.test(N.userAgent)) return L.href = `pocket://${ns}/${fn}?args=${encodeURIComponent(J.stringify(args))}`, Promise.resolve(null);
    return Promise.reject(err('offline'));
  },
  publish(topic, payload) {
    if (/^(chat|proof)$/i.test(topic) && !can(PERM.MESH_POST)) throw err('RBAC: Mesh post denied', 'ERR_RBAC_DENIED');
    sPub?.({ topic, payload })?.catch?.(() => {});
    events.emit('mesh:event', { topic, payload, local: true });
  },
  flush: (r = true) => flushOutbox(r)
};
const mesh = {
  async rpc(ns, fn, args = []) {
    if (!state.guestMode) return liveMesh.rpc(ns, fn, args);
    if (ns == 'db' && fn == 'exportSnap' && memDb && sql3M?.capi?.sqlite3_js_db_export) return sql3M.capi.sqlite3_js_db_export(memDb);
    if (ns == 'health' && fn == 'sync') { if (gBlank && seeder) { gBlank = false; await seeder(rawDb, state.guestMode); } return { steps: [], hrv: [], rhr: [], sleep: [], workouts: [], body: [], cycle: [] }; }
    if (ns == 'auth') throw err('guest-sandbox');
    return null;
  },
  publish(topic, payload) {
    if (!state.guestMode) return liveMesh.publish(topic, payload);
    events.emit('mesh:event', { topic, payload, local: true, guest: true });
    events.emit('mesh:' + topic, payload);
  },
  flush: (r = true) => state.guestMode ? Promise.resolve() : flushOutbox(r)
};
events.on('mesh:reconnect', connectMesh);
events.on('outbox:flush', () => !state.guestMode && flushOutbox(true));

const inferTags = st => [...new Set(st.flatMap(([s]) => [...s.matchAll(/\b(?:INTO|UPDATE|FROM|TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+([a-z_]+)/gi)].map(m => m[1].toLowerCase())))];
const normBind = p => p?.length ? p.map(v => v === void 0 ? null : typeof v == 'boolean' ? +v : v) : void 0;
const refGCnt = () => state.guestUserCount = !memDb ? 0 : O.entries(USER_W).reduce((n, [t, w]) => {
  try { return n + +(memDb.exec({ sql: `SELECT COUNT(*) AS c FROM ${t} WHERE ${w}`, rowMode: 'object', returnValue: 'resultRows' })?.[0]?.c || 0); } catch { return n; }
}, 0);

const liveDb = {
  async query(sql, p = []) {
    const k = J.stringify([sql, p]);
    if (state.phoneId) try { const r = await liveMesh.rpc('db', 'query', [sql, p]); idb('cache', 'readwrite', s => s.put({ k, rows: r })).catch(() => {}); return r || []; } catch {}
    if (W.sqliteDb?.query) return W.sqliteDb.query(sql, p);
    return (await idb('cache', 'readonly', s => s.get(k)))?.rows || [];
  },
  exec: (sql, p = [], t) => liveDb.batch([[sql, p]], t),
  async batch(st, t) {
    const tg = t?.length ? t : inferTags(st);
    if (W.sqliteDb?.batch) await W.sqliteDb.batch(st);
    if (state.phoneId) try { await liveMesh.rpc('db', 'batch', [st]); return events.emit('db:changed', tg); } catch {}
    await idb('outbox', 'readwrite', s => s.add({ stmts: st, tags: tg, tries: 0 }));
    events.emit('db:changed', tg);
  }
};
const rawDb = {
  async query(sql, p = []) {
    if (!memDb) return liveDb.query(sql, p);
    const bind = normBind(p);
    return memDb.exec({ sql, ...(bind ? { bind } : {}), rowMode: 'object', returnValue: 'resultRows' }) || [];
  },
  exec: (sql, p = [], t) => rawDb.batch([[sql, p]], t),
  async batch(st, t) {
    if (!memDb) return liveDb.batch(st, t);
    if (!st?.length) return;
    const tg = t?.length ? t : inferTags(st);
    memDb.exec('BEGIN');
    try { for (const [sql, p] of st) { const bind = normBind(p); memDb.exec(bind ? { sql, bind } : sql); } memDb.exec('COMMIT'); }
    catch (e) { try { memDb.exec('ROLLBACK'); } catch {} throw e; }
    refGCnt(); events.emit('db:changed', tg);
  }
};

const stripSql = s => String(s || '').replace(/'[^']*'/g, "''").replace(/\/\*[\s\S]*?\*\/|--.*$/gm, ' ').trim().replace(/;+\s*$/, '');
const W_RE = /\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE|ATTACH|DETACH|VACUUM|PRAGMA\s+\w+\s*=)\b/i;
const SEC_KV = /^(pin_hash|vault_auth_key)$/i;
const assertW = st => {
  if (can(PERM.WRITE_OWN)) return;
  if (!can(PERM.WRITE_PLAN)) throw err('RBAC: Read-only session cannot modify database', 'ERR_RBAC_RO');
  for (const [sql] of st || []) {
    const c = stripSql(sql); if (!c) continue;
    if (c.includes(';')) throw err('RBAC: Multi-statement write blocked', 'ERR_RBAC_DENIED');
    const tbl = c.match(/^(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+([a-z_][a-z0-9_]*)\b/i)?.[1]?.toLowerCase();
    if (tbl != 'catalog' && tbl != 'schedule') throw err(`RBAC: Role '${state.activeRole}' may only modify catalog and schedule`, 'ERR_RBAC_DENIED');
  }
};
const db = {
  async query(sql, p = []) {
    const c = stripSql(sql);
    if (W_RE.test(c)) assertW([[sql, p]]);
    if (!can(PERM.READ_BIO) && !can(PERM.READ_SESS)) throw err('RBAC: Delegated session expired', 'ERR_RBAC_EXPIRED');
    if (!can(PERM.VAULT_SEC) && /\bvault_items\b/i.test(c)) return [];
    const r = await rawDb.query(sql, p);
    return !can(PERM.VAULT_SEC) && /\bkv_cfg\b/i.test(c) ? r.filter(x => !SEC_KV.test(x?.k || '')) : r;
  },
  exec: (sql, p = [], t) => db.batch([[sql, p]], t),
  batch: async (st, t) => (assertW(st), rawDb.batch(st, t))
};

const kvPut = (d, k, v, tg = 'kv_cfg') => d.exec('INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)', [k, J.stringify(v)], [tg]);
const vPut = (id, kind, meta, ts = Date.now()) => rawDb.exec('INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)', [id, kind, ts, '', J.stringify(meta)], ['vault_items']);
const edKey = b => { const r = f64(b); return C.importKey('spki', r.length == 32 ? new Uint8Array([...SPKI, ...r]) : r, ED, false, ['verify']); };

const profile = (() => {
  let lastRaw = null;
  const save = async p => { lastRaw = J.stringify(p); state.profile = p; await kvPut(rawDb, 'profile', p, 'profile'); return p; };
  const hydrate = async (force = false) => {
    const r = await rawDb.query(`SELECT v FROM kv_cfg WHERE k='profile'`).catch(() => []), raw = r[0]?.v || '';
    if (!force && raw === lastRaw) return state.profile;
    lastRaw = raw;
    state.profile = raw ? mergeP(DEF_P, pj(raw, null)) : cl(DEF_P);
    return state.profile;
  };
  const patch = async (updates, src = 'manual', o = {}) => {
    if (!can(PERM.WRITE_OWN)) return state.profile;
    const p = cl(state.profile || DEF_P), now = Date.now(); p._meta ||= {}; let chg = 0;
    for (const [path, val] of O.entries(updates || {})) {
      const cur = getP(p, path), cm = p._meta[path];
      if (!o.force && (src == 'default' || src == 'wearable') && cur != null && (P_SRC[cm?.src] || 0) > P_SRC[src]) continue;
      setP(p, path, val); p._meta[path] = { ts: now, src, snoozeUntil: 0 }; chg = 1;
    }
    if (o.touchGlobal) p._meta._globalPromptTs = now, chg = 1;
    return chg ? save(p) : state.profile;
  };
  const snooze = async (paths, ms = 7 * 864e5, touchG = false) => {
    if (!can(PERM.WRITE_OWN)) return;
    const p = cl(state.profile || DEF_P), now = Date.now(); p._meta ||= {};
    for (const k of [].concat(paths || [])) p._meta[k] = { ...(p._meta[k] || {}), snoozeUntil: now + ms };
    if (touchG) p._meta._globalPromptTs = now;
    await save(p);
  };
  const restore = async (path, val, meta, prevG) => {
    if (!can(PERM.WRITE_OWN)) return;
    const p = cl(state.profile || DEF_P); p._meta ||= {};
    setP(p, path, val);
    meta ? p._meta[path] = meta : delete p._meta[path];
    prevG ? p._meta._globalPromptTs = prevG : delete p._meta._globalPromptTs;
    await save(p);
  };
  const mkIn = (path, cur, cb) => {
    const [, typ, arg] = P_FIELDS[path] || [path, 'text'];
    const sty = 'padding:6px 8px;border:1px solid var(--bd);border-radius:8px;background:var(--bg);color:inherit;width:100%';
    if (typ == 'number') return h.input({ type: 'number', style: sty, value: cur ?? '', min: arg?.min, max: arg?.max, step: arg?.step, oninput: e => cb(e.target.value === '' ? null : +e.target.value) });
    if (typ == 'select') return h.select({ style: sty, onchange: e => cb(e.target.value === '' ? null : e.target.value) }, h.option({ value: '', selected: cur == null }, 'Select…'), ...arg.map(v => h.option({ value: v, selected: cur == v }, v)));
    if (typ == 'bool') return h.label({ style: FL }, h.input({ type: 'checkbox', checked: !!cur, onchange: e => cb(e.target.checked) }), h.span('Enabled'));
    if (typ == 'time') return h.input({ type: 'time', style: sty, value: cur != null ? fmtM(cur) : '', oninput: e => { const v = e.target.value; if (!v) return cb(null); const [hh, mm] = v.split(':'); cb(+hh * 60 + +mm); } });
    if (typ == 'chips') {
      const sel = vs(Array.isArray(cur) ? [...cur] : []);
      const tog = c => {
        let a = [...sel.val];
        if (a.includes(c)) a = a.filter(x => x != c);
        else if ((path == 'train.injuries' || path == 'nutri.equip') && c == 'none') a = ['none'];
        else if (path == 'nutri.diet' && /^(omnivore|pescatarian|vegetarian|vegan)$/.test(c)) a = [...a.filter(x => !/^(omnivore|pescatarian|vegetarian|vegan)$/.test(x)), c];
        else a = path == 'train.injuries' || path == 'nutri.equip' ? [...a.filter(x => x != 'none'), c] : [...a, c];
        sel.val = a; cb(a);
      };
      return h.div({ style: FL }, ...arg.map(c => h.button({ type: 'button', 'data-on': () => sel.val.includes(c), onclick: () => tog(c) }, c)));
    }
    return h.input({ type: 'text', style: sty, value: cur ?? '', oninput: e => cb(e.target.value || null) });
  };
  const mkForm = (paths, why, onSubmit, { required = false, overrides = null, inline = false } = {}) => {
    const p = state.profile || DEF_P, vals = {};
    const rows = paths.map(k => {
      const [lbl, typ] = P_FIELDS[k] || [k, 'text'];
      const init = overrides && k in overrides ? overrides[k] : getP(p, k);
      vals[k] = init ?? (typ == 'bool' ? false : typ == 'chips' ? [] : null);
      return h.div({ style: 'display:grid;gap:4px' }, h.label({ style: 'font-size:12.5px;font-weight:600' }, lbl), mkIn(k, vals[k], v => vals[k] = v));
    });
    const el = h.div({ class: inline ? 'pk-card' : '', style: GS },
      why ? h.div({ style: 'font-size:12.5px;opacity:.85' }, why) : null,
      ...rows,
      h.div({ style: FL },
        h.button({ type: 'button', 'data-on': true, onclick: () => onSubmit(vals, false, el) }, 'Save'),
        !required ? h.button({ type: 'button', style: 'margin-left:auto', onclick: () => onSubmit(null, true, el) }, 'Skip (7d)') : null));
    return el;
  };
  const ensure = (paths, { why = '', required = false, mode = 'sheet', onDone } = {}) => {
    if (!can(PERM.WRITE_OWN)) return mode == 'inline' ? null : Promise.resolve(false);
    const p = state.profile || DEF_P, now = Date.now();
    const miss = [].concat(paths || []).filter(k => P_FIELDS[k] && getP(p, k) == null && (required || (p._meta?.[k]?.snoozeUntil || 0) < now));
    if (!miss.length) return mode == 'inline' ? null : Promise.resolve(true);
    if (mode == 'inline') return mkForm(miss, why, async (vals, sk, el) => {
      const clean = vals ? O.fromEntries(O.entries(vals).filter(([, v]) => v !== null)) : {};
      if (!sk && O.keys(clean).length) { await patch(clean, 'jit'); el.remove(); onDone?.(true); }
      else if (sk && !required) { await snooze(miss, 7 * 864e5); el.remove(); onDone?.(false); }
      else if (required) ui.toast('Please complete required fields');
      else { await snooze(miss, 7 * 864e5); el.remove(); onDone?.(false); }
    }, { required, inline: true });
    return new Promise(res => {
      let done = 0;
      const fin = async (vals, sk) => {
        if (done) return;
        const clean = vals ? O.fromEntries(O.entries(vals).filter(([, v]) => v !== null)) : {};
        if (!sk && required && !O.keys(clean).length) return ui.toast('Please complete required fields');
        done = 1; d.close();
        if (!sk && O.keys(clean).length) { await patch(clean, 'jit'); onDone?.(true); res(true); }
        else { if (!required) await snooze(miss, 7 * 864e5); onDone?.(false); res(false); }
      };
      const d = ui.sheet(mkForm(miss, why, fin, { required }), { onClose: () => { if (!done) { done = 1; if (!required) snooze(miss, 7 * 864e5); onDone?.(false); res(false); } } });
    });
  };
  const propose = (path, nextVal, reason = '', prio = 2) => {
    if (!P_FIELDS[path] || !can(PERM.WRITE_OWN) || isWkt()) return false;
    const p = state.profile || DEF_P, now = Date.now(), m = p._meta?.[path] || {};
    if ((m.snoozeUntil || 0) > now || (p._meta?._globalPromptTs || 0) > now - 72 * 36e5) return false;
    const curVal = getP(p, path);
    if (J.stringify(curVal) === J.stringify(nextVal)) return false;
    const q = (state.refreshQueue || []).filter(x => x.path != path);
    state.refreshQueue = [...q, { path, curVal, nextVal, reason, prio, ts: now }].sort((a, b) => a.prio - b.prio).slice(0, 3);
    return true;
  };
  const applyProp = async q => {
    const p = state.profile || DEF_P, prevV = getP(p, q.path), prevM = cl(p._meta?.[q.path] || null), prevG = p._meta?._globalPromptTs || 0;
    await patch({ [q.path]: q.nextVal }, 'passive', { touchGlobal: true, force: true });
    state.refreshQueue = (state.refreshQueue || []).filter(x => x.path != q.path);
    ui.toast(`Updated ${P_FIELDS[q.path]?.[0] || q.path}`, () => restore(q.path, prevV, prevM, prevG), 8e3, 'Undo');
  };
  const editProp = q => {
    const d = ui.sheet(mkForm([q.path], q.reason, async (vals, sk) => {
      d.close();
      if (!sk && vals) { await patch({ [q.path]: vals[q.path] }, 'manual', { touchGlobal: true, force: true }); state.refreshQueue = (state.refreshQueue || []).filter(x => x.path != q.path); }
    }, { required: true, overrides: { [q.path]: q.nextVal } }));
  };
  const dismissProp = async q => {
    await snooze([q.path], 30 * 864e5, true);
    state.refreshQueue = (state.refreshQueue || []).filter(x => x.path != q.path);
  };
  events.on('backup:restored', () => hydrate(true));
  events.on('db:changed', t => (t.includes('*') || t.includes('kv_cfg') || t.includes('profile')) && hydrate());
  return { FIELDS: P_FIELDS, get: path => getP(state.profile || DEF_P, path), patch, ensure, propose, snooze, hydrate, renderField: mkIn, applyProp, editProp, dismissProp };
})();

const VFY = {
  pck1: async (s, m) => cfg.entitlementPubKey && C.verify(ED, await edKey(cfg.entitlementPubKey), s, m),
  pckh: async (s, m, c) => { const sec = state.roomPass || cfg.secret || ''; return sec && (!c.appId || c.appId == state.appId) && C.verify('HMAC', await C.importKey('raw', enc(sec), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']), s, m); },
  pckr: async (s, m, c) => c.iss && C.verify(ED, await edKey(c.iss), s, m)
};
const verifyTok = async (tok, exp) => {
  try {
    if (typeof tok != 'string') return null;
    const [pfx, bP, bS, x] = tok.trim().split('.');
    if (!bS || x !== void 0 || (exp && pfx != exp) || !VFY[pfx]) return null;
    const c = J.parse(dec(f64(bP)));
    if (!(await VFY[pfx](f64(bS), enc(`${pfx}.${bP}`), c))) return null;
    const now = Date.now() / 1e3, gr = !N.onLine ? +(c.grace || (pfx == 'pckr' ? 0 : 1209600)) : 0;
    return c.exp && now > c.exp + gr ? null : { ...c, _pfx: pfx, _inGrace: !!(c.exp && now > c.exp) };
  } catch { return null; }
};

const authKey = async () => {
  const r = await rawDb.query(`SELECT v FROM kv_cfg WHERE k='vault_auth_key'`).catch(() => []), sv = r[0]?.v ? pj(r[0].v, null) : null;
  if (sv?.priv && sv?.pubSpki) return sv;
  const kp = await C.generateKey(ED, true, ['sign', 'verify']);
  const rec = { priv: t64(new Uint8Array(await C.exportKey('pkcs8', kp.privateKey))), pubSpki: t64(new Uint8Array(await C.exportKey('spki', kp.publicKey))), created: Date.now() };
  await kvPut(rawDb, 'vault_auth_key', rec);
  return rec;
};
const signRole = async c => {
  const { priv, pubSpki } = await authKey(), key = await C.importKey('pkcs8', f64(priv), ED, false, ['sign']);
  const claims = { rid: crypto.randomUUID(), iat: Date.now() / 1e3 | 0, iss: pubSpki, ...c }, bP = t64(enc(J.stringify(claims)));
  return { token: `pckr.${bP}.${t64(new Uint8Array(await C.sign(ED, key, enc(`pckr.${bP}`))))}`, claims };
};

const fmtSku = (sku, def, cur) => {
  const [mul, dec] = PPP[cur] || PPP.USD, base = +(def.baseUsd || 0) * mul;
  const amt = dec == 0 ? M.max(cur == 'KRW' ? 100 : 10, M.round(base / (cur == 'KRW' ? 100 : 10)) * (cur == 'KRW' ? 100 : 10))
    : mul != 1 ? M.floor(base) + (base % 1 < .5 ? .49 : .99) : base;
  return { sku, ...def, amount: amt, currency: cur, displayPrice: new Intl.NumberFormat(N.language || 'en-US', { style: 'currency', currency: cur, minimumFractionDigits: dec, maximumFractionDigits: dec }).format(amt) };
};

let pwRenderer = null, recBusy;
const recompute = async () => {
  if (recBusy || state.guestMode) return;
  recBusy = 1;
  try {
    const rows = await rawDb.query(`SELECT id,kind,meta FROM vault_items WHERE kind IN ('grant','role')`).catch(() => []);
    const rev = new Set(), gT = [], rT = [];
    for (const r of rows) { const m = pj(r.meta); m?.revoked && (m.rid || m.gid) ? rev.add(m.rid || m.gid) : r.kind == 'grant' && m?.token ? gT.push(m.token) : r.kind == 'role' && m?.token && rT.push(m.token); }
    const nextC = new Set(), srcs = new Set(), skus = cfg.billing?.skus || {};
    let tier = 'free', maxE = 0, inGrace = false, trial = false;
    for (const t of gT) {
      const c = await verifyTok(t);
      if (!c || (c._pfx != 'pck1' && c._pfx != 'pckh') || (c.gid && rev.has(c.gid))) continue;
      if (c.src) srcs.add(c.src);
      if (c._inGrace) inGrace = true;
      if (c.trial) trial = true;
      if (c.exp > maxE) maxE = c.exp;
      const sd = c.sku ? skus[c.sku] : null, tr = c.tier || sd?.tier || 'pro';
      if (tr == 'coach' || (tr == 'pro' && tier == 'free')) tier = tr;
      for (const k of [...(c.caps || []), ...(sd?.caps || [])]) nextC.add(k);
      for (const k of c.tiers || []) nextC.add(k.includes(':') ? k : 'opt-in:' + k);
    }
    if (state.roleClaims?.rid && rev.has(state.roleClaims.rid)) state.activeRole = 'expired';
    if (state.cohortId) for (const t of rT) {
      const c = await verifyTok(t, 'pckr');
      if (!c || c.cid != state.cohortId) continue;
      if (c.rid && rev.has(c.rid)) { state.cohortRole = 'revoked'; continue; }
      const pin = prefs.get('cohort_iss_' + c.cid, '');
      if (!pin || pin == c.iss) { if (!pin) prefs.set('cohort_iss_' + c.cid, c.iss); state.cohortRole = c.role || 'member'; }
    }
    grantC.clear(); nextC.forEach(c => grantC.add(c)); cVer.val++;
    const ent = { tier, active: tier != 'free', caps: [...grantC], exp: maxE || null, inGrace, trial, sources: [...srcs], enforced: isBill() };
    state.entitlement = ent;
    events.emit('entitle:changed', ent);
    if (mMods.size) await syncPacks();
  } finally { recBusy = 0; }
};

const rbac = {
  PERM, can,
  async mint({ role = 'clinician_ro', cid = '', ttlDays = 30, scope = '' } = {}) {
    if (state.activeRole != 'owner') throw err('RBAC: Only owner can mint role links', 'ERR_RBAC_DENIED');
    if ((role == 'coach' || (cid && role == 'admin')) && !hasCap('role:mint')) return entitle.gate('role:mint', { src: 'mint_' + role }), null;
    if (cid && !can(PERM.COHORT_ADMIN) && !hasCap('role:mint')) throw err('RBAC: Cohort admin required', 'ERR_RBAC_DENIED');
    const exp = (Date.now() / 1e3 | 0) + M.max(1, ttlDays) * 86400;
    const { token, claims } = await signRole({ role, cid: cid || void 0, scope: scope || void 0, exp, ...(cid ? {} : { roomId: state.roomId || void 0, roomPass: state.roomPass || void 0 }) });
    if (cid) prefs.set('cohort_iss_' + cid, claims.iss);
    return { token, claims, url: cid ? await share.packLink({ cohortId: cid, roleToken: token, roomId: state.roomId || void 0 }) : `${L.origin}${L.pathname}#role=${token}` };
  },
  async activateRole(token, { persist = true } = {}) {
    const c = await verifyTok(token, 'pckr');
    if (!c) return ui.toast('Invalid or expired access token'), false;
    if ((await rawDb.query(`SELECT meta FROM vault_items WHERE id=?`, ['rev:' + c.rid]).catch(() => [])).length) return ui.toast('Access token has been revoked'), false;
    if (c.cid) {
      const pin = prefs.get('cohort_iss_' + c.cid, '');
      if (pin && pin != c.iss) return ui.toast('Cohort issuer mismatch'), false;
      if (!pin) prefs.set('cohort_iss_' + c.cid, c.iss);
      state.cohortId = S.pk_cohort = c.cid; state.cohortRole = c.role || 'member';
      if (persist) await vPut('role:' + c.rid, 'role', { rid: c.rid, cid: c.cid, role: c.role, token });
      cVer.val++;
      if (mMods.size) await syncPacks();
      events.emit('rbac:changed', { activeRole: state.activeRole, cohortRole: state.cohortRole, claims: c });
      return true;
    }
    if (c.role == 'coach' || c.role == 'clinician_ro') {
      state.roleClaims = c; state.activeRole = c.role;
      if (c.roomId && !state.guestMode) { state.roomId = c.roomId; state.roomPass = c.roomPass || ''; connectMesh(); }
      events.emit('rbac:changed', { activeRole: c.role, cohortRole: state.cohortRole, claims: c });
      ui.toast(`Viewing as ${c.role == 'coach' ? 'Coach (Plan Write)' : 'Clinician (Read-Only)'}`);
      return true;
    }
    return false;
  },
  async revoke(rid) {
    if (!rid || (!can(PERM.VAULT_SEC) && !can(PERM.COHORT_ADMIN))) throw err('RBAC: Revoke denied', 'ERR_RBAC_DENIED');
    const m = { rid, revoked: true, ts: Date.now() };
    await vPut('rev:' + rid, 'role', m);
    liveMesh.publish('rbac:revoke', m);
    await recompute();
  },
  exitRole() {
    state.roleClaims = null; state.activeRole = 'owner';
    state.roomId = cfg.room || S.pk_room || ''; state.roomPass = cfg.password || cfg.secret || S.pk_pass || '';
    connectMesh();
    events.emit('rbac:changed', { activeRole: 'owner', cohortRole: state.cohortRole, claims: null });
    ui.toast('Returned to Owner Vault');
  }
};

const entitle = {
  has: hasCap,
  isGated: c => isBill() && gateC.has(c),
  setRenderer: fn => pwRenderer = typeof fn == 'function' ? fn : null,
  async quote({ force = false } = {}) {
    const skus = cfg.billing?.skus || {}, ids = O.keys(skus);
    if (!ids.length) return { channel: 'none', currency: 'USD', allowExternalLink: true, items: [] };
    if (!state.guestMode && state.phoneId && cfg.billing?.channel != 'web') try {
      const n = await liveMesh.rpc('billing', 'catalog', [ids]);
      if (n?.items?.length) return state.priceCatalog = { channel: 'native', storefront: n.storefront || '', currency: n.currency || 'USD', allowExternalLink: n.allowExternalLink ?? false, items: n.items.map(i => ({ ...skus[i.sku], ...i })) };
    } catch {}
    if (!force) {
      const r = await rawDb.query(`SELECT v FROM kv_cfg WHERE k='price_quote'`).catch(() => []), cv = r[0]?.v ? pj(r[0].v, null) : null;
      if (cv?.items?.length && Date.now() - (cv.ts || 0) < 7 * 864e5) return state.priceCatalog = cv;
    }
    if (N.onLine && cfg.billing?.quoteUrl) try {
      const u = new URL(cfg.billing.quoteUrl, L.origin);
      u.searchParams.set('skus', ids.join(',')); u.searchParams.set('locale', N.language || 'en-US'); u.searchParams.set('tz', Intl.DateTimeFormat().resolvedOptions().timeZone || '');
      const r = await fetch(u, { signal: AbortSignal.timeout?.(3500) });
      if (r.ok) {
        const q = await r.json();
        if (q?.items?.length) {
          const res = { channel: 'web_mor', currency: q.currency || 'USD', country: q.country || '', vatIncluded: !!q.vatIncluded, pppBadge: q.pppBadge || '', allowExternalLink: true, ts: Date.now(), items: q.items.map(i => ({ ...skus[i.sku], ...i })) };
          if (can(PERM.WRITE_OWN)) kvPut(rawDb, 'price_quote', res, 'price_internal').catch(() => {});
          return state.priceCatalog = res;
        }
      }
    } catch {}
    const cur = detCur();
    return state.priceCatalog = { channel: 'offline_est', currency: cur, estimated: true, allowExternalLink: true, items: ids.map(id => fmtSku(id, skus[id], cur)) };
  },
  async activateGrant(token, { silent = false } = {}) {
    const c = await verifyTok(token);
    if (!c || (c._pfx != 'pck1' && c._pfx != 'pckh')) return !silent && ui.toast('Invalid or expired license key'), false;
    await vPut('grant:' + (c.gid || (await sha(enc(token))).slice(0, 16)), 'grant', { gid: c.gid, tier: c.tier, sku: c.sku, src: c.src || 'web', exp: c.exp, token });
    await recompute();
    if (!silent) ui.toast(`Unlocked ${(state.entitlement?.tier || 'Pro').toUpperCase()} entitlements`);
    return true;
  },
  async syncNative() {
    if (state.guestMode || !state.phoneId) return false;
    const r = await liveMesh.rpc('billing', 'restore', []).catch(() => null), l = Array.isArray(r) ? r : r?.grants || [];
    for (const g of l) if (g?.token || typeof g == 'string') await entitle.activateGrant(g.token || g, { silent: true });
    await recompute();
    return l.length > 0;
  },
  async purchase(sku) {
    const cat = state.priceCatalog || await entitle.quote();
    if (cat.channel == 'native' && state.phoneId) {
      const r = await liveMesh.rpc('billing', 'purchase', [sku]);
      r?.token ? await entitle.activateGrant(r.token) : await recompute();
      return !!r;
    }
    if (cat.channel == 'native' && !cat.allowExternalLink) return ui.toast('Complete purchase through the companion mobile app'), false;
    const base = cfg.billing?.checkoutUrl;
    if (!base) return ui.toast('Paste a pck1... license key below to unlock offline'), false;
    const u = new URL(base, L.origin);
    u.searchParams.set('sku', sku); u.searchParams.set('currency', cat.currency || 'USD'); u.searchParams.set('return_url', L.origin + L.pathname);
    open(u.href, '_blank', 'noopener');
    return true;
  },
  async restore() {
    const ok = await entitle.syncNative(); await recompute();
    ui.toast(state.entitlement?.active ? `Active: ${state.entitlement.tier.toUpperCase()}` : ok ? 'Purchases synced' : 'No active purchases found');
    return !!state.entitlement?.active;
  },
  openPaywall(raw = {}) {
    const m = typeof raw == 'string' ? { cap: raw, src: raw } : raw, cap = m.cap || 'opt-in:pro-lab', src = m.src || cap, wkt = isWkt();
    if (state.activeRole == 'clinician_ro' || (m.soft && (wkt || prefs.get('pw_snooze_' + src, 0) > Date.now()))) return false;
    const req = { ...m, cap, src, workoutActive: wkt, handled: false };
    events.emit('paywall:open', req);
    if (req.handled) return true;
    if (pwRenderer) return pwRenderer(req), true;
    const cur = detCur(), catS = vs(state.priceCatalog || { channel: 'offline_est', currency: cur, estimated: true, items: O.entries(cfg.billing?.skus || {}).map(([i, d]) => fmtSku(i, d, cur)) }), licS = vs('');
    entitle.quote().then(q => catS.val = q).catch(() => {});
    const ttl = { 'role:mint': 'Unlock Coach & Cohort Hosting', 'opt-in:studio': 'Unlock AI Camera Form Studio', 'opt-in:nutrition': 'Unlock Automated Meal Planner' }[cap] || 'Unlock Pro-Lab Analytics';
    const d = ui.sheet(h.div({ style: GS },
      wkt ? h.button({ 'data-on': true, onclick: () => d.close() }, '← Workout Active · Return to Timer') : null,
      h.div(h.b(m.title || ttl), h.div({ style: 'font-size:12.5px;opacity:.8;margin-top:2px' }, 'Your core logs, backups, and exports stay local & free. Upgrade across all paired devices with offline capability tokens.')),
      () => {
        const cat = catS.val, rel = (cat.items || []).filter(i => !cap || (i.caps || []).includes(cap) || i.tier == 'coach'), list = rel.length ? rel : cat.items || [];
        return h.div({ style: 'display:grid;gap:8px' }, ...list.map(i => h.div({ class: 'pk-card', style: FL },
          h.div({ style: MR }, h.b(`${(i.tier || 'Pro').toUpperCase()} · ${i.displayPrice || '$' + i.baseUsd}/${i.period || 'yr'}`),
            h.div({ style: DM }, [i.trialDays && `${i.trialDays}-day free trial`, cat.pppBadge, cat.vatIncluded && 'VAT incl.', cat.estimated && `Est. ${cat.currency} regional price`].filter(Boolean).join(' · ') || 'Cross-device offline license')),
          h.button({ 'data-on': true, onclick: async () => { if (await entitle.purchase(i.sku) && hasCap(cap)) d.close(), m.onUnlock?.(); } }, i.trialDays ? 'Start Trial' : 'Unlock')
        )));
      },
      h.details({ class: 'pk-card' }, h.summary('Activate Offline License Key (pck1...)'),
        h.div({ style: 'display:flex;gap:6px;margin-top:8px' },
          h.input({ placeholder: 'pck1...', style: 'flex:1;padding:6px 8px;border:1px solid var(--bd);border-radius:8px;background:var(--bg);color:inherit', oninput: e => licS.val = e.target.value }),
          h.button({ 'data-on': true, onclick: async () => { if (await entitle.activateGrant(licS.val)) d.close(), m.onUnlock?.(); } }, 'Activate'))),
      h.div({ style: 'display:flex;gap:8px;flex-wrap:wrap' },
        h.button({ onclick: async () => { if (await entitle.restore() && hasCap(cap)) d.close(), m.onUnlock?.(); } }, 'Restore Purchases'),
        !state.guestMode && !wkt ? h.button({ onclick: () => (d.close(), guest.enter()) }, 'Try in Guest Sandbox') : null,
        h.button({ style: 'margin-left:auto', onclick: () => (prefs.set('pw_snooze_' + src, Date.now() + 864e5), d.close()) }, 'Not now (24h)'))
    ));
    return true;
  },
  gate: (cap, raw = {}, pass) => hasCap(cap) ? (pass?.(), true) : (entitle.openPaywall({ ...(typeof raw == 'string' ? { src: raw } : raw), cap, onUnlock: pass }), false)
};

events.on('mesh:rbac:revoke', async d => { if (d?.rid) await vPut('rev:' + d.rid, 'role', { rid: d.rid, revoked: true }, d.ts || Date.now()).catch(() => {}), recompute(); });
events.on('db:changed', t => (t.includes('*') || t.includes('vault_items')) && recompute());
W.addEventListener?.('online', () => (recompute(), flushOutbox(false)));

const DEF_Q = { startM: 1320, endM: 420, syncSleep: true, bufferM: 15, autoShift: true, allow: ['wake_alarm', 'race'] };
const DEF_N = { ch: { inapp: 1, web: 1, native: 1, mesh: 1 }, dailyCap: 3, quiet: [1320, 420], autoSleep: 1, dnd: 0, webhook: '' };
const DEF_J = { capDay: 2, minGapMin: 180, quietStart: 1320, quietEnd: 420, customQuiet: false, paused: false, fired: { day: '', n: 0, ts: 0 } };
const J_COOL = [0, 0, 1, 3, 7], J_ACT = [{ id: 'DONE', title: 'Done' }, { id: 'SNOOZE', title: 'Snooze +15m' }, { id: 'DISMISS', title: 'Dismiss' }];
const J_NORM = { DONE: 'acted', SNOOZE: 'snoozed', DISMISS: 'dismissed', acted: 'acted', snoozed: 'snoozed', dismissed: 'dismissed', expired: 'expired' };

let sched;
const notify = (() => {
  const nCfg = () => ({ ...DEF_N, ...(state.notifCfg || {}) }), qW = c => sched?.quietBounds?.() || c.quiet, tmrs = new Map();
  let log = [], q = [], lastM = -1;
  const save = (k, v) => can(PERM.WRITE_OWN) ? kvPut(rawDb, k, v, 'notif_internal').catch(() => {}) : Promise.resolve();
  const hydrate = async () => {
    log = []; q = []; let fc = null;
    for (const { k, v } of await rawDb.query(`SELECT k,v FROM kv_cfg WHERE k IN ('notif_cfg','notif_log','notif_queue')`).catch(() => [])) {
      const p = pj(v, null);
      if (k == 'notif_cfg' && p) fc = { ...DEF_N, ...p };
      if (k == 'notif_log' && Array.isArray(p)) log = p.slice(-64);
      if (k == 'notif_queue' && Array.isArray(p)) q = p;
    }
    state.notifCfg = fc || { ...DEF_N };
  };
  const dispatch = async n => {
    const c = nCfg(), vis = D.visibilityState == 'visible', g = !!state.guestMode;
    if ((vis && c.ch.inapp && !n.forceNative) || g) {
      if (vis) {
        ui.toast(n.title + (n.body ? ' — ' + n.body : ''), n.undo, n.ttlMs || 4500, n.undoLabel);
        if (n.prio == 'urgent' || n.cat == 'alarm') { audio.duck(600); audio.beep(880, 140); !g && state.phoneId && mesh.rpc('haptics', 'impact', ['HEAVY']).catch(() => {}); }
      }
      return true;
    }
    if (c.ch.native && state.phoneId) mesh.rpc('notify', 'deliver', [n]).catch(() => {});
    else if (c.ch.web && W.Notification?.permission == 'granted') {
      const reg = await N.serviceWorker?.ready.catch(() => null), opts = { body: n.body, tag: n.group || n.dedupKey || n.id, data: n, actions: (n.actions || []).slice(0, 2).map(a => typeof a == 'string' ? { action: a, title: a } : { action: a.id || a.action, title: a.title || a.id }) };
      reg?.showNotification ? reg.showNotification(n.title, opts) : new Notification(n.title, opts);
      N.setAppBadge?.(M.max(1, q.length)).catch(() => {});
    }
    if (c.ch.mesh && (n.prio == 'urgent' || n.cat == 'alarm')) mesh.publish('notify:relay', n);
    if (c.webhook && n.prio != 'low') fetch(c.webhook, { method: 'POST', headers: { Title: n.title, Priority: n.prio || 'default' }, body: n.body || n.title }).catch(() => {});
    return true;
  };
  const send = async n => {
    if (!n?.title) return false;
    const c = nCfg(), d = day(), urg = n.prio == 'urgent' || n.cat == 'alarm';
    if ((c.dnd && !urg) || (n.dedupKey && log.some(e => e.k == n.dedupKey))) return false;
    if (!urg && n.cat == 'nudge' && !n.jitaiManaged) {
      const fl = [].concat(state.dailyReadiness?.ctx || []);
      if (isWkt() || fl.includes('race') || (!n.gentle && fl.some(k => /^(illness|injury|travel)$/.test(k))) || log.filter(e => e.d == d && e.c == 'nudge').length >= c.dailyCap) return false;
    }
    log = [...log.slice(-63), { k: n.dedupKey || n.id, d, c: n.cat || 'nudge' }]; save('notif_log', log);
    if (!urg && !n.bypassQuiet && inQ(nowM(), ...qW(c))) return q = [...q.filter(x => x.id != n.id), n], save('notif_queue', q), 'queued';
    return dispatch(n);
  };
  const flushQueue = async () => {
    const cm = nowM();
    if (!q.length || cm == lastM) return;
    lastM = cm;
    if (inQ(cm, ...qW(nCfg())) || isWkt()) return;
    const b = q.splice(0); save('notif_queue', []);
    await dispatch(b.length == 1 ? b[0] : { id: 'digest:' + day(), cat: 'nudge', prio: 'normal', title: `${b.length} Morning Updates`, body: b.map(x => x.title).join(' · ') });
  };
  const cancel = ids => {
    const l = [].concat(ids || []).filter(Boolean);
    for (const id of l) if (id.endsWith('*')) { const px = id.slice(0, -1); for (const [k, t] of tmrs) if (k.startsWith(px)) clearTimeout(t), tmrs.delete(k); } else clearTimeout(tmrs.get(id)), tmrs.delete(id);
    if (!state.guestMode && state.phoneId && l.length) mesh.rpc('notify', 'cancel', [l]).catch(() => {});
  };
  const schedule = async items => {
    const l = [].concat(items || []).filter(n => n?.id); if (!l.length) return;
    cancel(l.map(n => n.id));
    if (!state.guestMode && state.phoneId && nCfg().ch.native) return mesh.rpc('notify', 'schedule', [Array.isArray(items) ? l : l[0]]).catch(() => {});
    for (const n of l) tmrs.set(n.id, setTimeout(() => (tmrs.delete(n.id), send(n)), clamp((n.at || Date.now()) - Date.now(), 0, 2147483647)));
  };
  bindClock().on(() => flushQueue());
  events.on('native:action', d => events.emit('notify:action', d));
  events.on('mesh:native:action', d => events.emit('native:action', d));
  events.on('mesh:notify:relay', d => d && !D.hidden && dispatch({ ...d, forceNative: false }));
  events.on('backup:restored', hydrate);
  events.on('db:changed', t => t.includes('*') && hydrate());
  N.serviceWorker?.addEventListener('message', e => e.data?.type == 'notify:action' && events.emit('native:action', e.data.payload));
  D.addEventListener('visibilitychange', () => !D.hidden && !state.guestMode && N.clearAppBadge?.().catch(() => {}));
  return { send, schedule, cancel, flushQueue, hydrate };
})();

sched = (() => {
  const qCfg = () => ({ ...DEF_Q, ...(state.quietHours || {}) });
  const quietBounds = () => {
    const q = qCfg();
    if (q.syncSleep) { const s = state.sleepScs, w = state.sleepWindow, bm = s?.bedM ?? s?.bedMin ?? w?.[0], wm = s?.wakeM ?? s?.wakeMin ?? w?.[1]; if (bm != null && wm != null) return [bm, wm]; }
    return [q.startM, q.endM];
  };
  const hydrate = async () => { const r = await db.query(`SELECT v FROM kv_cfg WHERE k='quiet_hours'`).catch(() => []); state.quietHours = { ...DEF_Q, ...pj(r[0]?.v) }; };
  events.on('backup:restored', hydrate);
  events.on('db:changed', t => (t.includes('*') || t.includes('kv_cfg')) && hydrate());
  const up = r => [`INSERT OR REPLACE INTO schedule(id,day,start_m,dur_m,prio,kind,tpl_id,spec) VALUES(?,?,?,?,?,?,?,?)`, [r.id, r.day, r.start_m, r.dur_m ?? 45, r.prio ?? 2, r.kind || 'cardio', r.tpl_id || null, typeof r.spec == 'string' ? r.spec : J.stringify(r.spec || {})]];
  const dayRows = async (d, ex, ov) => {
    const m = new Map();
    for (const r of [...(await db.query('SELECT * FROM schedule WHERE day=?', [d]).catch(() => [])), ...(ov.get(d) || [])]) if (!ex.has(r.id)) m.set(r.id, { ...r, spec: pj(r.spec) });
    return [...m.values()].filter(r => r.spec?.status != 'cancelled');
  };
  const gap = (busy, lo, hi, dur, pref) => {
    let cur = lo, best = null, maxGap = 0, maxGapStart = lo;
    for (const b of [...busy, { a: hi, b: hi }]) {
      const end = M.min(b.a, hi), sp = end - cur;
      if (sp > maxGap) maxGap = sp, maxGapStart = cur;
      if (sp >= dur) { const c = clamp(pref, cur, end - dur); if (best === null || M.abs(c - pref) < M.abs(best - pref)) best = c; }
      cur = M.max(cur, b.b);
    }
    return { best, maxGap, maxGapStart };
  };
  const ready = (d, fl, rows) => {
    if (!qCfg().autoShift || !fl) return true;
    if (d == day()) {
      const rs = state.dailyReadiness?.score, mr = state.muscleReadiness || {};
      if ((fl.readinessMin != null && rs != null && rs < fl.readinessMin) || (fl.muscles || []).some(m => (mr[m] ?? 100) < 60)) return false;
    }
    if (fl.muscles?.length) { const pm = new Set(rows.flatMap(r => r.spec?.flex?.muscles || [])); if (fl.muscles.some(m => pm.has(m))) return false; }
    return true;
  };
  const mkBusy = (list, q, qs, qe, bypass) => [...(bypass ? [] : qSpans(qs, qe).map(([a, b]) => ({ a, b, prio: 0 }))), ...list.filter(r => r.start_m != null).map(r => ({ a: r.start_m - q.bufferM, b: r.start_m + (r.dur_m || 45) + q.bufferM, prio: r.prio ?? 2, row: r }))].sort((x, y) => x.a - y.a);

  const resolve = async (item, ov = new Map(), o = {}, dep = 0) => {
    const q = qCfg(), [qs, qe] = quietBounds(), spec = pj(item.spec), fl = spec.flex || {}, { day: d, dur_m = 45, prio = 2 } = item, isMeal = item.kind == 'meal', inLane = r => isMeal ? r.kind == 'meal' : r.kind != 'meal';
    const lo = fl.minM ?? 0, hi = fl.maxM ?? 1440, shD = o.shiftD ?? fl.shiftD ?? 2, byp = spec.bypassQuiet && (!spec.tag || q.allow.includes(spec.tag));
    const ex = new Set([item.id, ...(o.exclude || [])]), rows = (await dayRows(d, ex, ov)).filter(inLane), pref = item.start_m ?? M.max(lo, qe);
    if (o.forceDay || ready(d, fl, rows)) { const { best } = gap(mkBusy(rows, q, qs, qe, byp), lo, hi, dur_m, pref); if (best !== null) return { day: d, start_m: best, dur_m, displaced: [], shifted: best != item.start_m }; }
    if (dep < 3) for (const v of rows.filter(r => !r.spec?.locked && (r.prio ?? 2) > prio && r.start_m != null).sort((a, b) => (b.prio ?? 2) - (a.prio ?? 2))) {
      const { best } = gap(mkBusy(rows.filter(r => r.id != v.id), q, qs, qe, byp), lo, hi, dur_m, pref);
      if (best === null) continue;
      const nov = new Map(ov); nov.set(d, [...(nov.get(d) || []).filter(x => x.id != v.id && x.id != item.id), { ...item, day: d, start_m: best, dur_m, prio, spec }]);
      const mv = await resolve({ ...v, day: addD(d, 1) }, nov, { exclude: [item.id] }, dep + 1);
      if (mv) return { day: d, start_m: best, dur_m, displaced: [{ ...v, day: mv.day, start_m: mv.start_m, spec: { ...v.spec, status: 'shifted' } }, ...mv.displaced], shifted: true };
    }
    if (shD > 0) {
      const cands = [];
      for (let i = 1; i <= shD; i++) { const nd = addD(d, i), nr = (await dayRows(nd, ex, ov)).filter(inLane); cands.push({ nd, sc: nr.filter(r => (r.prio ?? 2) <= 2).length * 10 + (ready(nd, fl, nr) ? 0 : 25) + i }); }
      for (const { nd } of cands.sort((a, b) => a.sc - b.sc)) { const res = await resolve({ ...item, day: nd }, ov, { ...o, shiftD: 0, forceDay: true }, 3); if (res) return { ...res, shifted: true }; }
    }
    return null;
  };
  const promptClash = async (item, ov) => {
    const q = qCfg(), [qs, qe] = quietBounds(), spec = pj(item.spec), isMeal = item.kind == 'meal', rows = (await dayRows(item.day, new Set([item.id]), ov)).filter(r => isMeal ? r.kind == 'meal' : r.kind != 'meal'), pref = item.start_m ?? qe;
    const clashRow = rows.find(r => r.start_m != null && M.abs(r.start_m - pref) < (item.dur_m || 45) + q.bufferM) || rows[0];
    const { maxGap, maxGapStart } = gap(mkBusy(rows, q, qs, qe, spec.bypassQuiet), 0, 1440, item.dur_m || 45, pref);
    return new Promise(res => {
      let done; const pick = v => !done && (done = 1, d.close(), res(v));
      const d = ui.sheet(h.div({ style: GS },
        h.b(`Schedule Clash on ${item.day}`),
        h.p({ style: 'margin:0;opacity:.8' }, `${spec.title || item.kind} (${item.dur_m || 45}m at ${fmtM(pref)}) overlaps ${clashRow?.spec?.title || clashRow?.kind || 'Quiet Hours'}.`),
        h.div({ style: 'display:flex;flex-wrap:wrap;gap:8px' },
          h.button({ 'data-on': true, onclick: async () => { const r = await resolve(item, ov, { shiftD: 7, forceDay: true }, 3); pick(r ? { mode: 'slide', res: r } : { mode: 'defer' }); } }, 'Auto-Slide'),
          clashRow ? h.button({ onclick: () => pick({ mode: 'swap', clashRow }) }, 'Swap Blocks') : null,
          h.button({ onclick: () => pick({ mode: 'defer' }) }, 'Defer +1d'),
          maxGap >= 15 ? h.button({ onclick: () => pick({ mode: 'shorten', start_m: maxGapStart, dur_m: maxGap }) }, `Shorten (${maxGap}m)`) : null,
          h.button({ onclick: () => pick({ mode: 'keep' }) }, 'Keep Both'))
      ), { onClose: () => !done && (done = 1, res({ mode: 'cancel' })) });
    });
  };
  const commit = async (item, res, ov) => {
    const fin = { ...item, id: item.id || crypto.randomUUID(), day: res.day, start_m: res.start_m, dur_m: res.dur_m ?? item.dur_m ?? 45, prio: item.prio ?? 2, spec: { ...pj(item.spec), status: res.shifted ? 'shifted' : item.spec?.status || 'planned' } };
    const all = [fin, ...(res.displaced || [])];
    if (ov) { for (const r of all) ov.set(r.day, [...(ov.get(r.day) || []).filter(x => x.id != r.id), r]); return { status: res.shifted ? 'shifted' : 'placed', item: fin, displaced: res.displaced || [], all }; }
    await db.batch(all.map(up), ['schedule']);
    return { status: res.shifted ? 'shifted' : 'placed', item: fin, displaced: res.displaced || [] };
  };
  const plan = async (raw, o = {}, ov = null) => {
    if (!can(PERM.WRITE_PLAN)) throw err('RBAC: Schedule write denied', 'ERR_RBAC_RO');
    const item = { id: crypto.randomUUID(), day: day(), dur_m: 45, prio: 2, kind: 'cardio', ...raw, spec: pj(raw.spec) }, map = ov || new Map(), r = await resolve(item, map, o, 0);
    if (r) return commit(item, r, ov);
    if (o.noPrompt) return { status: 'clash', item, displaced: [] };
    const ch = await promptClash(item, map);
    if (ch.mode == 'cancel') return { status: 'cancelled', item, displaced: [] };
    if (ch.mode == 'slide') return commit(item, ch.res, ov);
    if (ch.mode == 'shorten') return commit(item, { day: item.day, start_m: ch.start_m, dur_m: ch.dur_m, displaced: [], shifted: true }, ov);
    if (ch.mode == 'keep') return commit(item, { day: item.day, start_m: item.start_m ?? quietBounds()[1], dur_m: item.dur_m, displaced: [], shifted: false }, ov);
    if (ch.mode == 'defer') return commit(item, { ...(await resolve({ ...item, day: addD(item.day, 1) }, map, { shiftD: 7, forceDay: true }, 3) || { day: addD(item.day, 1), start_m: item.start_m ?? quietBounds()[1], dur_m: item.dur_m, displaced: [] }), shifted: true }, ov);
    if (ch.mode == 'swap' && ch.clashRow) {
      const c = ch.clashRow, mc = await resolve({ ...c, day: addD(c.day, 1) }, map, { shiftD: 7, forceDay: true, exclude: [item.id] }, 3) || { day: addD(c.day, 1), start_m: c.start_m, dur_m: c.dur_m, displaced: [] };
      return commit(item, { day: item.day, start_m: c.start_m, dur_m: c.dur_m, displaced: [{ ...c, day: mc.day, start_m: mc.start_m, spec: { ...c.spec, status: 'shifted' } }], shifted: false }, ov);
    }
    return { status: 'prompted', item, displaced: [] };
  };
  const planBatch = async (items = [], o = {}) => {
    if (!can(PERM.WRITE_PLAN)) throw err('RBAC: Schedule write denied', 'ERR_RBAC_RO');
    const ov = new Map(), st = [], res = [];
    for (const raw of items) { const out = await plan(raw, { noPrompt: true, ...o }, ov); if (out.all) st.push(...out.all.map(up)); res.push(out); }
    if (st.length) await db.batch(st, ['schedule']);
    return res;
  };
  const rippleMissed = async (from = day()) => {
    if (!can(PERM.WRITE_PLAN)) throw err('RBAC: Schedule write denied', 'ERR_RBAC_RO');
    const todo = (await db.query('SELECT * FROM schedule WHERE day < ? ORDER BY day ASC, prio ASC, start_m ASC', [from]).catch(() => [])).map(r => ({ ...r, spec: pj(r.spec) })).filter(r => r.kind != 'meal' && !r.spec.locked && (!r.spec.status || r.spec.status == 'planned' || r.spec.status == 'shifted'));
    if (!todo.length) return [];
    const ov = new Map(), st = [], moved = []; let cur = from;
    for (const r of todo) for (let i = 0; i < 14; i++) {
      const cd = addD(cur, i), dr = (await dayRows(cd, new Set([r.id]), ov)).filter(x => x.kind != 'meal');
      if ((r.prio ?? 2) <= 2 && dr.some(x => (x.prio ?? 2) <= 2)) continue;
      const out = await plan({ ...r, day: cd }, { shiftD: 0, noPrompt: true }, ov);
      if (out.all) { st.push(...out.all.map(up)); moved.push(out.item); cur = addD(cd, 1); break; }
    }
    if (st.length) await db.batch(st, ['schedule']), ui.toast(`Rippled ${moved.length} missed session${moved.length > 1 ? 's' : ''}`);
    return moved;
  };
  const clampN = req => {
    const q = qCfg(), [qs, qe] = quietBounds(), at = req.at || Date.now();
    if (req.cat == 'alarm' || (req.bypassQuiet && (!req.tag || q.allow.includes(req.tag)))) return { ...req, at, bypassQuiet: true };
    const d = new Date(at), m = nowM(at);
    if (!inQ(m, qs, qe)) return { ...req, at };
    if (qs > qe && m >= qs) d.setDate(d.getDate() + 1);
    d.setHours(qe / 60 | 0, qe % 60, 0, 0);
    return { ...req, at: +d, clamped: true };
  };
  const agendaFacet = () => {
    const rs = vs([]), ref = async () => rs.val = (await db.query('SELECT * FROM schedule WHERE day >= ? ORDER BY day ASC, start_m ASC', [addD(day(), -3)]).catch(() => [])).map(r => ({ ...r, spec: pj(r.spec) })).filter(r => r.kind != 'meal' && r.spec.status != 'cancelled');
    events.on('db:changed', t => (t.includes('*') || t.includes('schedule')) && ref()); ref();
    return {
      id: 'train-agenda', kind: 'tab', pillar: 'Train', title: 'Agenda', tier: 'core', _owner: 'web/kernel.js',
      render: () => {
        const [qs, qe] = quietBounds();
        return h.div({ style: GS },
          h.div({ class: 'pk-card', style: FL }, h.b({ style: MR }, `Schedule · Quiet ${fmtM(qs)}–${fmtM(qe)}`), can(PERM.WRITE_PLAN) ? h.button({ onclick: () => rippleMissed() }, 'Ripple Missed') : null),
          () => {
            const l = rs.val, ed = can(PERM.WRITE_PLAN);
            return !l.length ? h.div({ class: 'pk-card', style: 'opacity:.75' }, 'No scheduled workouts yet.') : h.div({ style: 'display:grid;gap:8px' }, ...l.map(r => h.div({ class: 'pk-card', style: FL },
              h.div({ style: MR }, h.b(`${r.day} ${fmtM(r.start_m)} · ${r.spec.title || r.kind}`), h.div({ style: DM }, `${r.dur_m || 45}m · P${r.prio ?? 2} · ${r.spec.status || 'planned'}`)),
              ed && r.spec.status != 'done' ? h.button({ onclick: () => db.exec(...up({ ...r, spec: { ...r.spec, status: 'done' } }), ['schedule']) }, 'Done') : null,
              ed ? h.button({ onclick: () => plan({ ...r, day: addD(r.day, 1) }) }, 'Move +1d') : null,
              ed ? h.button({ onclick: () => db.exec('DELETE FROM schedule WHERE id=?', [r.id], ['schedule']) }, '×') : null)));
          });
      }
    };
  };
  return { plan, planBatch, rippleMissed, notify: r => notify.schedule(Array.isArray(r) ? r.map(clampN) : clampN(r)), quietBounds, hydrate, agendaFacet };
})();

const jitai = (() => {
  let jc = { ...DEF_J, fired: { ...DEF_J.fired } }, mem = {}, lastE = -1;
  const sync = () => (state.jitaiCfg = { ...jc, fired: { ...jc.fired } }, state.jitaiState = { ...mem });
  const setP = (id, v) => { const n = { ...(state.jitaiPassive || {}) }; v ? n[id] = v : delete n[id]; state.jitaiPassive = n; };
  const qW = () => (!jc.customQuiet && sched?.quietBounds?.()) || [jc.quietStart, jc.quietEnd];
  const persist = () => (sync(), can(PERM.WRITE_OWN) ? rawDb.batch([['INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)', ['jitai_cfg', J.stringify(jc)]], ['INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)', ['jitai_state', J.stringify(mem)]]], ['jitai_internal']).catch(() => {}) : Promise.resolve());
  const hydrate = async () => {
    jc = { ...DEF_J, fired: { ...DEF_J.fired } }; mem = {};
    for (const { k, v } of await rawDb.query(`SELECT k,v FROM kv_cfg WHERE k IN ('jitai_cfg','jitai_state')`).catch(() => [])) {
      const p = pj(v, null);
      if (k == 'jitai_cfg' && p) jc = { ...DEF_J, ...p, fired: { ...DEF_J.fired, ...(p.fired || {}) } };
      if (k == 'jitai_state' && p && typeof p == 'object') mem = p;
    }
    sync();
  };
  const osSched = (id, p, at) => notify.schedule({ id: 'jitai:' + id, at, cat: 'nudge', prio: p.prio || 'normal', title: p.title, body: p.body || '', jitaiManaged: true, bypassQuiet: !!p.allowMuted, group: 'jitai:' + id, actionTypeId: 'JITAI_ACTIONS', actions: J_ACT });
  const record = async (id, rawA, ex = {}) => {
    if (!id) return;
    const act = J_NORM[rawA] || rawA, ts = Date.now(), m = nowM(ts);
    const r = mem[id] ||= { baseMin: ex.baseMin ?? m, shiftMin: 0, sSnz: 0, sDis: 0, coolUntil: 0, lastTs: 0, emaAct: null, nAct: 0 };
    const lat = r.lastTs ? M.round((ts - r.lastTs) / 1e3) : -1;
    if (act == 'acted') {
      r.sDis = r.coolUntil = r.sSnz = 0; r.pending = null; r.nAct = (r.nAct || 0) + 1;
      r.emaAct = r.emaAct == null ? m : (r.emaAct + M.round(cdiff(m, r.emaAct) * .3) + 1440) % 1440;
      const df = cdiff(r.emaAct, (r.baseMin + r.shiftMin + 1440) % 1440);
      if (r.nAct >= 3 && M.abs(df) > 15) r.shiftMin = clamp(r.shiftMin + M.sign(df) * 15, -120, 120);
      notify.cancel('jitai:' + id); setP(id, null);
    } else if (act == 'snoozed') {
      const snz = ex.snoozeMin || 15;
      if (++r.sSnz >= 2) r.shiftMin = clamp(r.shiftMin + snz, -120, 120), r.sSnz = 0;
      if (r.lastSpec) { const at = ts + snz * 6e4; r.pending = { ts: at, title: r.lastSpec.title }; osSched(id, r.lastSpec, at); }
    } else if (act == 'dismissed' || act == 'expired') {
      r.sDis = M.min(4, (r.sDis || 0) + 1); r.coolUntil = ts + J_COOL[r.sDis] * 864e5; r.pending = null;
      notify.cancel('jitai:' + id); if (act == 'dismissed') setP(id, null);
    }
    if (can(PERM.WRITE_OWN)) await rawDb.exec('INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,9)', [day(ts), 'jitai', `${id}:${ts}`, act == 'suppressed' || act == 'expired' ? -1 : lat, J.stringify({ act, shiftMin: r.shiftMin, localMin: m, reason: ex.reason || '', ctx: [].concat(state.dailyReadiness?.ctx || []), ...ex })], ['daily_bio']).catch(() => {});
    await persist();
  };
  const propose = async p => {
    if (!p?.id || !p?.title) return false;
    const ts = Date.now(), d = day(ts), m = nowM(ts), baseMin = p.baseMin ?? (p.at ? nowM(p.at) : m);
    const r = mem[p.id] ||= { baseMin, shiftMin: 0, sSnz: 0, sDis: 0, coolUntil: 0, lastTs: 0, emaAct: null, nAct: 0 };
    r.baseMin = baseMin; r.lastSpec = { title: p.title, body: p.body || '', prio: p.prio || 'normal', allowMuted: !!p.allowMuted };
    if (jc.fired.day != d) jc.fired = { day: d, n: 0, ts: 0 };
    const ctxM = isWkt() || (!p.allowMuted && [].concat(state.dailyReadiness?.ctx || []).some(k => /^(illness|injury|race)$/i.test(k)));
    const reason = jc.paused ? 'paused' : ctxM ? 'context' : !p.scheduleOnly && !p.allowMuted && inQ(m, ...qW()) ? 'quiet' : ts < (r.coolUntil || 0) ? 'throttle' : jc.fired.n >= clamp(jc.capDay ?? 2, 0, 4) ? 'cap' : jc.fired.ts && ts - jc.fired.ts < (jc.minGapMin ?? 180) * 6e4 ? 'gap' : p.ctxGate && !p.ctxGate(state) ? 'gate' : '';
    if (reason) return setP(p.id, { id: p.id, title: p.title, body: p.body || '', ts, reason, action: p.action }), await record(p.id, 'suppressed', { reason, baseMin }), false;
    const effAt = p.at ? p.at + r.shiftMin * 6e4 : nextM((baseMin + r.shiftMin + 1440) % 1440);
    r.lastTs = ts; r.pending = { ts: p.scheduleOnly ? effAt : ts, title: p.title }; jc.fired.n++; jc.fired.ts = ts;
    await persist();
    if ((r.sDis || 0) >= 4 || p.channel == 'silent') return setP(p.id, { id: p.id, title: p.title, body: p.body || '', ts, reason: 'demoted', action: p.action }), true;
    setP(p.id, null);
    if (p.scheduleOnly) await osSched(p.id, p, effAt);
    else if (D.visibilityState == 'visible') ui.toast(p.title + (p.body ? ' — ' + p.body : ''), () => record(p.id, 'snoozed', { snoozeMin: 15 }), 6e3, 'Snooze +15m');
    else await notify.send({ id: 'jitai:' + p.id, cat: 'nudge', prio: p.prio || 'normal', title: p.title, body: p.body || '', jitaiManaged: true, bypassQuiet: !!p.allowMuted, actionTypeId: 'JITAI_ACTIONS', actions: J_ACT });
    return true;
  };
  bindClock().on(now => { const cm = now / 6e4 | 0; if (cm != lastE) { lastE = cm; for (const [id, r] of O.entries(mem)) if (r?.pending?.ts && now - r.pending.ts >= 72e5) r.pending = null, record(id, 'expired', { auto: true }); } });
  events.on('native:action', d => {
    if (!d) return;
    const raw = d.id || d.notificationId || '';
    if (d.kind != 'jitai' && !(typeof raw == 'string' && raw.startsWith('jitai:'))) return;
    const id = typeof raw == 'string' ? raw.replace(/^jitai:/, '') : d.id, act = d.act || d.actionId || d.action;
    if (id && act) record(id, act, { snoozeMin: d.snoozeMin || 15, fromNative: true });
  });
  events.on('training:load', () => record('workout', 'acted', { auto: true }));
  events.on('backup:restored', hydrate);
  events.on('db:changed', t => t.includes('*') && hydrate());
  return {
    propose, record, hydrate,
    setCfg: async n => { jc = { ...jc, ...(n || {}) }; if (n?.capDay != null) jc.capDay = clamp(+n.capDay, 0, 4); await persist(); },
    reset: async () => { O.keys(mem).forEach(i => notify.cancel('jitai:' + i)); mem = {}; state.jitaiPassive = {}; await persist(); },
    get cfg() { return jc; }, get state() { return mem; }
  };
})();

const hyAll = (forceP = false) => Promise.all([notify.hydrate(), sched.hydrate(), jitai.hydrate(), profile.hydrate(forceP)]);
const facets = vs([sched.agendaFacet()]), loaded = new Map(), stubs = new Map(), mMods = new Map();
const syncPacks = async () => { for (const [p, m] of mMods) if (m.tier && m.tier != 'core') capabilities.has(m.tier) ? !loaded.has(p) && await load(p, m).catch(() => arm(m)) : loaded.has(p) ? unload(p) : arm(m); };
const loadSql = async () => sql3M ||= await (W.sqlite3InitModule || (await import('sqlite').catch(() => import('https://esm.sh/@sqlite.org/sqlite-wasm@3.49.1-build2'))).default)();

const guest = {
  isGuest: () => !!state.guestMode,
  registerSeeder: fn => typeof fn == 'function' && (seeder = fn),
  async enter(seedFn, persona = cfg.guest?.defaultPersona || 'Holistic Health', o = {}) {
    if (typeof seedFn == 'function') seeder = seedFn;
    events.emit('guest:changed', { active: true, persona, preparing: true });
    let s3;
    try { s3 = await loadSql(); } catch (e) { if (!state.guestMode) events.emit('guest:changed', { active: false }); ui.toast(`Guest SQLite unavailable: ${e.message || 'load failed'}`); return false; }
    if (!state.guestMode) {
      const snap = O.fromEntries(CLOAK.map(k => [k, cl(state[k])]));
      const [cC, oC] = await Promise.all([idb('cache', 'readonly', s => s.count()).catch(() => 0), idb('outbox', 'readonly', s => s.count()).catch(() => 0)]);
      savedL = { snap, cloaked: !!(snap.phoneId || cC > 0 || oC > 0) };
      clearTimeout(fTmr); await room?.leave?.(); room = sRpc = sPub = null;
    }
    memDb?.close(); memDb = new s3.oo1.DB(':memory:'); SCHEMA.forEach(s => memDb.exec(s));
    memA = new Map(); gBlank = false;
    const packs = ['core', 'opt-in:pro-lab', 'opt-in:studio', ...(persona == 'Power User' ? ['opt-in:social', 'role:mint'] : [])];
    memP = new Map([['pk_packs', packs]]); if (state.uiTheme) memP.set('ui_theme', state.uiTheme);
    guestC = new Set(packs); pVer.val++; cVer.val++;
    G_CLEAR.forEach(k => state[k] = null);
    O.assign(state, { phoneId: null, deadLetters: 0, activeRole: 'owner', roleClaims: null, cohortId: persona == 'Power User' ? 'demo-cohort' : '', cohortRole: persona == 'Power User' ? 'admin' : '', cohortKey: '', profile: cl(DEF_P), refreshQueue: [], wearableSleep: null, jitaiPassive: {}, guestCloaked: !!savedL?.cloaked, guestUserCount: 0, guestMode: persona, auth: { status: 'guest', provider: 'preview', user: { name: persona }, unlocked: false }, entitlement: { tier: 'guest', active: true, caps: [...packs], exp: null, inGrace: false, trial: true, sources: ['guest-preview'], enforced: false } });
    if (!o.deferSeed) { const fn = seedFn || seeder; fn ? await fn(rawDb, persona) : events.emit('guest:seed', { db: rawDb, persona }); refGCnt(); }
    await hyAll(true);
    if (mMods.size) await syncPacks();
    events.emit('auth:changed', state.auth); events.emit('entitle:changed', state.entitlement);
    events.emit('rbac:changed', { activeRole: 'owner', cohortRole: state.cohortRole, claims: null });
    events.emit('guest:changed', { active: true, persona }); events.emit('db:changed', [...ALL, '*']);
    return true;
  },
  async reseed(persona = state.guestMode || 'Holistic Health') {
    if (!memDb) return false;
    gBlank = false; seeder ? await seeder(rawDb, persona) : events.emit('guest:seed', { db: rawDb, persona });
    refGCnt(); await hyAll(true); events.emit('db:changed', [...ALL, '*']); return true;
  },
  async clear() {
    if (!memDb || !sql3M) return;
    memDb.close(); memDb = new sql3M.oo1.DB(':memory:'); SCHEMA.forEach(s => memDb.exec(s));
    memA.clear(); gBlank = true; G_CLEAR.forEach(k => state[k] = null); state.refreshQueue = []; state.jitaiPassive = {}; state.guestUserCount = 0;
    await sweepGuest(); await hyAll(true); events.emit('db:changed', [...ALL, '*']); ui.toast('Guest sandbox cleared to blank slate');
  },
  async exit(claim = false) {
    if (!state.guestMode) return;
    const st = [], blobs = [];
    if (claim && memDb && !state.guestCloaked) {
      const tbls = { ...USER_W, ...(gBlank ? { kv_cfg: `k NOT IN ('notif_log','notif_queue','jitai_cfg','jitai_state','vault_auth_key') AND COALESCE(v,'') NOT LIKE '%"src":"seed"%'` } : {}) };
      for (const [t, w] of O.entries(tbls)) for (const r of memDb.exec({ sql: `SELECT * FROM ${t} WHERE ${w}`, rowMode: 'object', returnValue: 'resultRows' }) || []) {
        const cols = O.keys(r); st.push([`INSERT OR REPLACE INTO ${t}(${cols}) VALUES(${cols.map(() => '?')})`, cols.map(c => r[c])]);
        if (t == 'vault_items' && r.hash && memA.has(r.hash)) blobs.push(memA.get(r.hash));
      }
    }
    try { memDb?.close(); } catch {}
    memDb = memP = guestC = null; memA.clear(); gBlank = false; await sweepGuest();
    const snap = savedL?.snap; savedL = null;
    state.guestMode = null; state.guestCloaked = false; state.guestUserCount = 0;
    snap ? CLOAK.forEach(k => state[k] = snap[k]) : O.assign(state, { auth: { status: 'guest', provider: null, user: null, unlocked: false }, activeRole: 'owner', roleClaims: null, profile: cl(DEF_P), refreshQueue: [] });
    pVer.val++; cVer.val++; connectMesh();
    for (const b of blobs) await liveAssets.put(b).catch(() => {});
    if (st.length) await liveDb.batch(st, ALL), ui.toast(`Claimed ${st.length} item${st.length == 1 ? '' : 's'} to Vault outbox`);
    await Promise.all([recompute(), hyAll(true)]); await syncPacks(); flushOutbox(false);
    events.emit('auth:changed', state.auth); events.emit('rbac:changed', { activeRole: state.activeRole, cohortRole: state.cohortRole, claims: state.roleClaims });
    events.emit('guest:changed', { active: false }); events.emit('db:changed', [...ALL, '*']);
    if (claim && !state.phoneId) { const vf = facets.val.find(f => f.kind == 'drawer' && /vault/i.test(f.id)); vf && ui.sheet(safeR(vf)); }
  }
};

const FREE_T = new Set(['hrv:inspect', 'cohort:join']);
const arm = e => {
  if (!e?.triggers?.length || loaded.has(e.path) || stubs.has(e.path)) return;
  const req = e.entitle || (e.tier != 'core' ? e.tier : '');
  stubs.set(e.path, e.triggers.map(tr => events.on(tr, async d => {
    const go = async () => { stubs.get(e.path)?.forEach(f => f()); stubs.delete(e.path); await load(e.path, e); events.emit(tr, d); };
    req && !FREE_T.has(tr) && !hasCap(req) ? entitle.gate(req, { src: 'trigger:' + tr, trigger: tr }, go) : await go();
  })));
};
async function load(path, meta = mMods.get(path) || {}) {
  if (loaded.has(path)) return loaded.get(path).inst;
  stubs.get(path)?.forEach(f => f()); stubs.delete(path);
  const ac = new AbortController(), { signal } = ac, clean = new Set(), defer = f => (clean.add(f), f);
  const ctx = F({
    van, config: cfg, state, capabilities, can, rbac, entitle, prefs, guest, opfs, signal, defer, db, assets, mesh, share, ui, notify,
    profile: { FIELDS: P_FIELDS, get: profile.get, patch: profile.patch, ensure: profile.ensure, propose: profile.propose, snooze: profile.snooze, hydrate: profile.hydrate, renderField: profile.renderField },
    jitai: { propose: jitai.propose, record: jitai.record, setCfg: jitai.setCfg, reset: jitai.reset, get cfg() { return jitai.cfg; }, get state() { return jitai.state; } },
    sched: { plan: sched.plan, planBatch: sched.planBatch, rippleMissed: sched.rippleMissed, notify: sched.notify, quietBounds: sched.quietBounds },
    audio: bindAudio(defer), clock: bindClock(signal),
    events: { emit: events.emit, on: (t, f, o) => events.on(t, f, { ...o, signal }) },
    timer: (f, ms) => { const id = setInterval(f, ms), st = () => clearInterval(id); return defer(st); },
    url: b => { const u = URL.createObjectURL(b); defer(() => URL.revokeObjectURL(u)); return u; },
    wake: async () => { const s = await N.wakeLock?.request?.('screen').catch(() => null); if (s) defer(() => s.release().catch(() => {})); return s; }
  });
  const mod = await import(new URL(path, D.baseURI).href), inst = await (mod.default || mod)(ctx);
  if (typeof inst?.seedGuest == 'function') guest.registerSeeder(inst.seedGuest);
  const fcs = (Array.isArray(inst) ? inst : inst?.facets || []).map(f => (f.hiddenWhenEmpty != null && typeof f.hiddenWhenEmpty != 'function' && console.warn('[dock] non-function hiddenWhenEmpty:', f.id, f.hiddenWhenEmpty), { ...f, _owner: path, tier: f.tier ?? meta.tier }));
  if (fcs.length) facets.val = [...facets.val, ...fcs];
  loaded.set(path, { inst, teardown() { ac.abort(); clean.forEach(f => { try { f(); } catch {} }); facets.val = facets.val.filter(f => f._owner != path); try { inst?.dispose?.(); } catch {} loaded.delete(path); arm(mMods.get(path)); } });
  return inst;
}
const unload = p => loaded.get(p)?.teardown();
const togglePack = async (t, en = !capabilities.has(t)) => {
  if (en && isBill() && gateC.has(t) && !hasCap(t)) return entitle.gate(t, { src: 'pack_toggle' }, () => togglePack(t, true)), false;
  en ? capabilities.add(t) : capabilities.delete(t);
  await syncPacks();
  return capabilities.has(t);
};
W.pocketPlug = { load, unload, togglePack, guest, entitle, rbac, profile };

const normP = p => PILLARS.includes(p) ? p : !p || p == 'Body' || p == 'More' ? 'Body/More' : 'Train';
const hidEmpty = f => { const x = f?.hiddenWhenEmpty; try { return typeof x == 'function' ? !!x() : x && typeof x == 'object' && 'val' in x ? !!x.val : x === true && typeof f.isEmpty == 'function' ? !!f.isEmpty() : false; } catch { return false; } };
const rBadge = b => { try { return typeof b == 'function' ? b() : b && typeof b == 'object' && 'val' in b ? b.val : b; } catch { return 0; } };
const safeR = f => { try { return f.render(); } catch (e) { return h.div({ class: 'pk-card' }, `${f.title || f.id}: ${e.message}`); } };

const renderShell = title => {
  const vis = derive(() => facets.val.filter(f => (!f.tier || capabilities.has(f.tier)) && (!f.perm || can(f.perm)) && !hidEmpty(f)));
  return h.div({ class: 'pk-shell' },
    h.div({ class: 'pk-head' },
      () => {
        const gm = state.guestMode; if (!gm) return h.span();
        const uc = state.guestUserCount || 0, clkd = !!state.guestCloaked, opts = PERSONAS.includes(gm) ? PERSONAS : [gm, ...PERSONAS];
        return h.div({ class: 'pk-guest' },
          h.span({ class: 'pk-gbadge' }, clkd ? 'Guest Preview · Vault Cloaked' : 'Guest Preview · Sandbox'),
          h.select({ 'aria-label': 'Guest Persona', onchange: e => guest.enter(null, e.target.value) }, ...opts.map(p => h.option({ value: p, selected: p == gm }, p))),
          h.button({ onclick: () => guest.clear() }, 'Blank Slate'),
          !clkd && uc > 0 ? h.button({ 'data-on': true, onclick: () => guest.exit(true) }, `Claim & Pair (${uc})`) : null,
          h.button({ onclick: () => guest.exit(false) }, 'Exit Guest'));
      },
      () => {
        const r = state.activeRole; if (!r || r == 'owner' || state.guestMode) return h.span();
        return h.div({ class: 'pk-role' }, h.span({ class: 'pk-gbadge' }, r == 'coach' ? 'Delegated View · Coach (Plan Write)' : r == 'clinician_ro' ? 'Delegated View · Clinician (Read-Only)' : 'Delegated Session Expired'), h.button({ onclick: () => rbac.exitRole() }, 'Exit Role'));
      },
      () => {
        const top = vis.val.filter(f => f.kind == 'action' || f.kind == 'drawer');
        const go = f => { const run = () => f.kind == 'drawer' ? ui.sheet(safeR(f)) : f.run ? f.run() : ui.modal(safeR(f)); return f.entitle ? entitle.gate(f.entitle, { src: 'facet:' + f.id, title: f.title }, run) : run(); };
        return h.header({ class: 'pk-top' }, h.b(title), ...top.map(f => h.button({ onclick: () => go(f) }, f.title || f.id, () => { const b = rBadge(f.badge) || (!state.guestMode && /vault/i.test(f.id) ? state.deadLetters : 0); return b ? ` (${b})` : ''; })));
      },
      () => {
        const q = state.refreshQueue?.[0], pm = state.profile?._meta;
        if (!q || isWkt() || !can(PERM.WRITE_OWN) || (pm?._globalPromptTs || 0) > Date.now() - 72 * 36e5) return h.span();
        const lbl = P_FIELDS[q.path]?.[0] || q.path;
        return h.div({ class: 'pk-role' },
          h.span({ style: MR }, h.b(`${lbl}: `), `${fmtPVal(q.path, q.curVal)} → ${fmtPVal(q.path, q.nextVal)}`, q.reason ? h.span({ style: 'opacity:.8' }, ` · ${q.reason}`) : null),
          h.button({ 'data-on': true, onclick: () => profile.applyProp(q) }, 'Apply'),
          h.button({ onclick: () => profile.editProp(q) }, 'Edit'),
          h.button({ onclick: () => profile.dismissProp(q) }, 'Keep 30d'));
      }
    ),
    () => {
      const p = state.activePillar || 'Home'; if (p == 'Home') return h.span();
      const tabs = vis.val.filter(f => f.kind == 'tab' && normP(f.pillar) == p);
      return tabs.length ? h.nav({ class: 'pk-sub' }, ...tabs.map(t => h.button({ 'data-on': () => state.activeView == t.id, onclick: () => t.entitle ? entitle.gate(t.entitle, { src: 'tab:' + t.id, title: t.title }, () => state.activeView = t.id) : state.activeView = t.id }, t.title || t.id, () => { const b = rBadge(t.badge); return b ? ` (${b})` : ''; }))) : h.span();
    },
    () => {
      const v = state.activeView || 'home';
      if (v != 'home') { const tab = vis.val.find(f => f.kind == 'tab' && f.id == v); return h.main({ class: 'pk-main' }, tab ? safeR(tab) : h.div({ class: 'pk-card' }, 'Select a view')); }
      const allW = vis.val.filter(f => f.kind == 'widget').sort((a, b) => (a.prio ?? 50) - (b.prio ?? 50));
      const hc = prefs.get('home_widgets', null) || { order: allW.map(w => w.id), hidden: allW.slice(5).map(w => w.id) };
      const ord = [...allW].sort((a, b) => ((hc.order.indexOf(a.id) + 1) || 999) - ((hc.order.indexOf(b.id) + 1) || 999));
      const act = ord.filter(w => !hc.hidden.includes(w.id)).slice(0, 6), pas = O.values(state.jitaiPassive || {});
      const mv = (id, d) => { const a = ord.map(w => w.id), i = a.indexOf(id), j = i + d; if (j >= 0 && j < a.length) [a[i], a[j]] = [a[j], a[i]], prefs.set('home_widgets', { order: a, hidden: hc.hidden }); };
      const tog = id => { const hid = hc.hidden.includes(id); if (hid && act.length >= 6) return ui.toast('Max 6 active Home widgets'); prefs.set('home_widgets', { order: ord.map(w => w.id), hidden: hid ? hc.hidden.filter(x => x != id) : [...hc.hidden, id] }); };
      return h.main({ class: 'pk-main' },
        pas.length ? h.section({ class: 'pk-card', style: 'display:grid;gap:6px' }, ...pas.map(n => h.div({ style: FL }, h.span({ style: MR + ';font-size:13px' }, n.title + (n.body ? ' · ' + n.body : '')), h.button({ onclick: () => jitai.record(n.id, 'acted') }, 'Done'), h.button({ onclick: () => jitai.record(n.id, 'dismissed') }, '×')))) : null,
        ...act.map(w => h.section({ class: 'pk-card' }, safeR(w))),
        allW.length ? h.details({ class: 'pk-card' }, h.summary('Customize Home Widgets'), ...ord.map(w => h.div({ style: 'display:flex;gap:6px;align-items:center;margin-top:6px' }, h.span({ style: MR }, w.title || w.id), h.button({ onclick: () => mv(w.id, -1) }, '↑'), h.button({ onclick: () => mv(w.id, 1) }, '↓'), h.button({ onclick: () => tog(w.id) }, hc.hidden.includes(w.id) ? 'Show' : 'Hide')))) : null);
    },
    h.nav({ class: 'pk-dock' }, ...PILLARS.map(p => h.button({ 'data-on': () => (state.activePillar || 'Home') == p, onclick: () => { state.activePillar = p; if (p == 'Home') state.activeView = 'home'; else { const f = vis.val.find(x => x.kind == 'tab' && normP(x.pillar) == p); if (f) state.activeView = f.id; } } }, p))),
    tHost
  );
};

const ingestHash = async () => {
  const hash = L.hash; if (!hash || hash == '#') return null;
  if (hash.startsWith('#share=')) try {
    const p = await share.unpackLink(hash);
    if (!state.guestMode) {
      if (p.roomId) state.roomId = S.pk_room = p.roomId, state.roomPass = S.pk_pass = p.roomPass || '';
      if (p.grant) await entitle.activateGrant(p.grant, { silent: true });
      if (p.roleToken) await rbac.activateRole(p.roleToken);
      else if (p.cohortId) state.cohortId = S.pk_cohort = p.cohortId, state.cohortKey = p.key || '', state.cohortRole ||= 'member', cVer.val++;
    }
    return p;
  } catch { return null; }
  const hp = new URLSearchParams(hash.slice(1)), g = hp.get('grant'), r = hp.get('role');
  if (!g && !r) return null;
  hp.delete('grant'); hp.delete('role'); const rem = '' + hp;
  history.replaceState(null, '', L.pathname + L.search + (rem ? '#' + rem : ''));
  if (g) await entitle.activateGrant(g);
  if (r) await rbac.activateRole(r);
  return null;
};

(async () => {
  await sweepGuest();
  const el = D.getElementById('app'), raw = el?.textContent?.trim(), man = raw?.startsWith('{') ? J.parse(raw) : {}, rA = man.auth || {}, rB = man.billing || {};
  gateC.clear();
  for (const s of O.values(rB.skus || {})) (s.caps || []).forEach(c => gateC.add(c));
  for (const m of man.modules || []) m.entitle ? gateC.add(m.entitle) : m.tier && m.tier != 'core' && (man.entitlementPubKey || rB.skus) && gateC.add(m.tier);

  cfg = F({ ...man, entitlementPubKey: man.entitlementPubKey || '', billing: F({ channel: rB.channel || 'auto', quoteUrl: rB.quoteUrl || '', checkoutUrl: rB.checkoutUrl || '', skus: F({ ...(rB.skus || {}) }) }), auth: F({ ...rA, rpId: !rA.rpId || rA.rpId == 'auto' ? L.hostname : rA.rpId, redirectUri: !rA.redirectUri || rA.redirectUri == 'auto' ? L.origin + L.pathname : rA.redirectUri }) });
  O.assign(state, { auth: { status: 'guest', provider: null, user: null, unlocked: false }, activeRole: 'owner', roleClaims: null, cohortRole: '', entitlement: { tier: 'free', active: false, caps: [], exp: null, inGrace: false, trial: false, sources: [], enforced: isBill() }, appId: man.appId || S.pk_app || 'pocket-v1', roomId: man.room || S.pk_room || '', roomPass: man.password || man.secret || S.pk_pass || '', cohortId: S.pk_cohort || '' });
  if (state.cohortId) state.cohortRole = 'member';

  D.title = man.title || man.name || 'Pocket';
  let prevT = state.uiTheme = prefs.get('ui_theme', '') || '';
  D.documentElement.style.colorScheme = prevT;
  derive(() => { const t = state.uiTheme || ''; D.documentElement.style.colorScheme = t; if (t != prevT) prevT = t, t ? prefs.set('ui_theme', t) : prefs.del('ui_theme'); });

  const qs = new URLSearchParams(L.search), isSh = L.hash.startsWith('#share='), hp = isSh ? new URLSearchParams() : new URLSearchParams(L.hash.slice(1));
  const bG = qs.get('grant') || hp.get('grant') || '', bR = qs.get('role') || hp.get('role') || '';
  const aCb = 'code,id_token,access_token,state,error,error_description'.split(',').reduce((o, k) => { const v = qs.get(k) || hp.get(k); return v ? (o[k] = v, o) : o; }, {});
  if (aCb.code || aCb.id_token || aCb.access_token || aCb.error || bG || bR) {
    if (aCb.code || aCb.id_token || aCb.access_token || aCb.error) state.authCallback = aCb;
    'code,id_token,access_token,state,error,error_description,scope,authuser,prompt,session_state,grant,role'.split(',').forEach(k => (qs.delete(k), hp.delete(k)));
    const cq = '' + qs, ch = isSh ? L.hash : '' + hp ? '#' + hp : '';
    history.replaceState(null, '', L.pathname + (cq ? '?' + cq : '') + ch);
  }
  state.activeView = qs.get('view') || 'home'; state.activePillar = 'Home';
  const uAct = qs.get('act'), bGuest = qs.get('guest') == '1', bPers = qs.get('persona') || man.guest?.defaultPersona || 'Holistic Health';

  add(D.head, h.style(`:root{font:14px/1.45 system-ui,sans-serif;--bg:Canvas;--fg:CanvasText;--bd:#8884;--ac:#2563eb}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);padding-bottom:68px}.pk-head{position:sticky;top:0;background:var(--bg);z-index:6}.pk-guest,.pk-role{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:7px 14px;border-bottom:1px solid var(--bd);background:color-mix(in srgb,var(--ac) 12%,var(--bg));font-size:12.5px;& .pk-gbadge{font-weight:700;margin-right:auto}& select{border:1px solid var(--bd);background:var(--bg);color:inherit;border-radius:8px;padding:4px 8px}}.pk-top{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--bd);& b{margin-right:auto}}.pk-sub{display:flex;gap:6px;padding:8px 14px;overflow-x:auto;border-bottom:1px solid var(--bd)}.pk-main{padding:14px;max-width:860px;margin:0 auto;display:grid;gap:12px}.pk-card{border:1px solid var(--bd);border-radius:12px;padding:12px}.pk-dock{position:fixed;inset:auto 0 0;display:grid;grid-template-columns:repeat(5,1fr);border-top:1px solid var(--bd);background:var(--bg);z-index:9;& button{border:0;background:none;padding:10px 4px;color:inherit;font-weight:600;&[data-on=true]{color:var(--ac)}}}button{cursor:pointer;border:1px solid var(--bd);background:none;color:inherit;border-radius:8px;padding:5px 10px;&[data-on=true]{background:var(--ac);color:#fff;border-color:var(--ac)}}dialog{border:1px solid var(--bd);border-radius:14px;padding:16px;background:var(--bg);color:var(--fg);max-width:min(92vw,540px);width:100%;&::backdrop{background:#0006}}dialog.pk-sheet{margin:auto auto 0;border-radius:16px 16px 0 0;max-width:680px}.pk-toasts{position:fixed;inset:auto 12px 72px;display:grid;gap:8px;z-index:20;justify-items:center}.pk-toast{background:#111d;color:#fff;padding:8px 12px;border-radius:10px;display:flex;gap:10px;align-items:center}`));
  add(el && el.tagName != 'SCRIPT' ? (el.textContent = '', el) : D.body, renderShell(D.title));

  let inG = false;
  if (bGuest) inG = await guest.enter(null, bPers, { deferSeed: true });
  if (!inG) {
    connectMesh();
    await rawDb.batch(SCHEMA.map(s => [s, []]), ['schema']);
    if (bG) await entitle.activateGrant(bG, { silent: false });
    if (bR) await rbac.activateRole(bR);
  }
  const shared = isSh ? await ingestHash() : null;
  if (!inG) await Promise.all([recompute(), hyAll()]);
  for (const m of man.modules || []) {
    mMods.set(m.path, m);
    const ok = !m.tier || capabilities.has(m.tier);
    if (inG && m.tier && m.tier != 'core' && ok) await load(m.path, m).catch(() => arm(m));
    else if (ok && m.defaultBundle !== false && (!m.triggers?.length || !m.tier)) await load(m.path, m);
    else arm(m);
  }
  if (inG) await guest.reseed(bPers);
  W.addEventListener?.('hashchange', async () => { const p = await ingestHash(); if (p) state.pendingShare = p, events.emit('share:join', p); });
  derive(() => {
    const v = state.activeView || 'home', tab = facets.val.find(f => f.kind == 'tab' && f.id == v);
    if (tab) state.activePillar = normP(tab.pillar); else if (v == 'home') state.activePillar = 'Home';
    const p = new URLSearchParams(); if (state.guestMode) p.set('guest', '1'); if (v != 'home') p.set('view', v);
    const q = '' + p; history.replaceState(null, '', L.pathname + (q ? '?' + q : '') + (L.hash || ''));
    const launch = navLaunch; navLaunch = null;
    bus.dispatchEvent(new CustomEvent('nav:change', { detail: launch ? { view: v, launch } : v }));
  });
  if (shared) state.pendingShare = shared, events.emit('share:join', shared);
  if (uAct) events.emit('native:action', { type: uAct, action: uAct, actionId: uAct, fromUrl: true });
})();
