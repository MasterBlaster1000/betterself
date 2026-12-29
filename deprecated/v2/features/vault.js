/**
 * @fileoverview Vault, Identity, Master Profile & Day-0 Staged Onboarding, 30d Persona Evolution Refresh, Unified Cross-Platform Entitlements, Cryptographic RBAC, Contextual Paywall & 3-Tier Pricing Localization, W3C WebAuthn Level 3 Passkeys (PRF HKDF key derivation & Signal API), OAuth 2.0 PKCE/Native SSO (Google, Sign in with Apple), Guest Preview Privacy Cloak & 45-Day Correlated Biophysical Seeder (including BF% provenance, intake/fluid logs, vision-confirmed canonical meal sample, nutrition plan/pantry/adherence, `nutri_cfg` & `energy_cfg`), Vision Meal Capture privacy/allergen config (`cvMode`, `zeroRetention`, `cvUrl`, `savePhoto`, `allergens`), Smart Notifications, Adaptive JITAI Reminders, Flexible Scheduling & Quiet Hours preferences, OPFS storage telemetry, Passkey/PIN/biometric EXIF-stripped photo gallery, zero-cloud Store-ZIP backup/restore, and clinician summary exporter (with Nutrition, Logged Intake/Macro Split/Protein g/kg/Vision-Confirmed Meals, Meal Plan Adherence & Energy Balance block).
 * - Manages the version-1 Master Profile (`kv_cfg('profile')`, `state.profile`, `ctx.profile`), launches a 2-step (<20s) Day-0 onboarding modal when `!state.profile.persona` (Persona, Units, optional 60d wearable backfill, skippable birth year + equipment preset with `'day0'` provenance and Tanaka `'default'` HRmax bootstrap), exposes a collapsible `"Master Profile"` editor with provenance badges (`wearable`/`passive`/`manual`/`jit`/`day0`/`default`), and monitors 30d+ session history on `db:changed` (`sessions`) to trigger `ctx.profile.propose('persona', ...)` when >35% of recent sessions fall outside the current persona focus.
 * - Verifies offline cryptographic `pck1.<claims>.<sig>` capability grants (`Ed25519` / `ECDSA P-256` against `#app` `entitlementPubKey`) and StoreKit 2 / Google Play Billing companion transactions in `vault_items(kind='grant')`, computes P2P CRDT grant unions with offline grace windows (`exp + grace`), ingests `#grant=` / `#role=` URL hashes, and preserves ethical downgrade data sovereignty (local SQLite history, Store-ZIP backups, and clinician reports remain permanently free).
 * - Enforces bitmask Role-Based Access Control (`owner`, `coach`, `clinician_ro`, `member`, `guest`) across vault UI and write actions, and mints/revokes WebCrypto-signed time-boxed `clinician_ro` (free) and `coach` (`role:mint` gated) delegation links stored in `vault_items(kind='role')`.
 * - Hosts the non-hostile Contextual Paywall Sheet (`paywall:open`) with Workout-Active Immunity (`cardioActive` / `kineActive` / `strWid`), 24-hour soft-teaser snoozing (`kv_cfg('paywall_snooze')`), offline `pck1` license redemption, and 3-tier localized pricing: (1) native StoreKit 2 / Play Billing storefront RPC (`billing.catalog`/`purchase`/`restore` with `allowExternalLink` compliance), (2) 7-day cached Web Merchant-of-Record PPP/VAT quote (`kv_cfg('price_quote')`), and (3) offline deterministic 12-currency `Intl` timezone/locale PPP estimation.
 * - Manages offline-verifiable WebAuthn L3 Passkeys (`kv_cfg('auth_creds')`) with local ECDSA P-256 assertion checks, `prf` HKDF-SHA256 derivation of in-memory AES-GCM-256 vault keys and optional deterministic Trystero room secrets, Conditional UI autofill, and Signal API credential hygiene, paired with Google & Sign in with Apple OAuth 2.0 PKCE / native `companion.js` SSO (`kv_cfg('auth_session'/'auth_tokens_enc')`, `state.auth`, `auth:changed`).
 * - Integrates Guest Preview Mode (`ctx.guest`, `ctx.prefs`, `guest:changed`) for unpaired cold-start onboarding (`guest.autoOfferUnpaired`) and 1-tap owner Vault Privacy Cloaking: zeroes unlocked PIN/PRF/RBAC secrets and photo object URLs on transition, cloaks billing/credentials/vision endpoint URL and the Photo Vault with interactive placeholder silhouette comparison cards, and seeds 45 days of statistically coupled AR(1) HRV/sleep, 320s research/75s ectopic R-R traces, 5.25 km loop GPS tracks, multi-sport sessions, progressive strength sets, steps, body composition (tagged `bfSrc:'CONSUMER_BIA'`), daily food/fluid intake, a canonical USDA-backed `vision_confirmed` meal entry, nutrition plan adherence logs, expiring pantry items, batch-cook/leftover/locked meal schedule slots, 12-muscle soreness data, canonical `kv_cfg('profile')`, `kv_cfg('nutri_cfg')`, and `kv_cfg('energy_cfg')`.
 * - Surfaces Trystero room pairing (plus 1-tap PRF room-key derivation), manual outbox flushing with dead-letter quarantine badge (`state.deadLetters`), `colorScheme` theme switching, live OPFS quota bars comparing `snap.sqlite` mirror usage against media assets, entitlement-aware opt-in pack toggles (`window.pocketPlug.togglePack`, dynamically including `opt-in:nutrition` when declared as opt-in in `#app`), and 4 one-tap athlete persona presets updating packs and `ctx.prefs` (`home_widgets`).
 * - Embeds collapsible `"Vision Meal Capture"` (On-Device vs Zero-Retention remote endpoint, `savePhoto` default Off zero-retention toggle with OPFS `meal_photo` purge, EU-14/FDA-9 allergen exclusion chips, and `"Snap Meal"` `cv:meal` trigger), `"Smart Reminders (JITAI)"`, `"Notifications"`, and `"Quiet Hours & Scheduling"` panels configuring JITAI caps/cooldowns/resets, 5-channel delivery toggles, DND override, `"Send Test Alert"` via `ctx.notify`, Quiet Hours & Sleep Window auto-sync, gap buffers, conflict shifting, critical bypasses, and missed-workout rippling via `ctx.sched`.
 * - Secures progress photos (`vault_items` `kind='photo'`) behind owner RBAC (`VAULT_SEC`), Passkey PRF unlock, native companion biometric Keychain unlock, or fallback SHA-256 PIN (`kv_cfg('pin_hash')`) with destructive PIN-reset purge, client-side WebP EXIF/GPS stripping, CSS `clip-path` comparison slider, and opt-in backup manifest toggle (`privacy.photoBackup`, gating both `photo` and opt-in `meal_photo` blobs).
 * - Discovers all user tables dynamically via `sqlite_master` (FK-safe order) to bundle JSON dumps (including canonical nutrition recipes, pantry stock, meal plans, and `nutri_cfg`; excluding `auth_tokens_enc`, `rbac_keypair`, `active_role_sess`, and non-owner `photo`/`meal_photo` rows) and OPFS media into a zero-dependency Method-0 STORE `.zip` archive with bitwise CRC32, downloads raw `snap.sqlite` binaries via companion RPC, restores `.zip`/`.json` backups idempotently, and exports 30–90d read-only clinician summaries (including Nutrition, Mean Daily Intake, Protein g/kg, Macro Split, Vision-Confirmed Meal count, Meal Plan Adherence/Budget/Banking & Energy Balance reading `kv_cfg('energy_cfg')`, `kv_cfg('nutri_cfg')`, trailing `daily_bio(kind='intake'|'nutrition'|'meal')`, and upcoming `race`/`taper` milestones from `schedule`) as standalone `.html` or hidden `@media print` `<iframe>` PDF printouts.
 * - Side effects: Reads/writes `kv_cfg`, `vault_items`, all discovered tables, `sessionStorage.pk_oauth`, `ctx.prefs`, and OPFS `assets`; requests optional Notification permission; zeroes unlocked PIN buffers, in-memory `CryptoKey`/PRF/RBAC secrets, closes active modals/sheets, revokes photo object URLs, and locks the gallery inside `dispose()` and on `guest:changed`.
 */
export default function init(ctx) {
  const { van, state, capabilities: caps, config, db, assets, mesh, share, entitle, can: ctxCan, prefs, guest, notify, sched, jitai, profile, events, ui, url, defer } = ctx;
  const { tags: h, state: vs } = van, enc = new TextEncoder(), dec = new TextDecoder(), CS = crypto.subtle;

  const HAS_NUTRI = !!config?.modules?.some(m => m.tier === 'opt-in:nutrition');
  const PACKS = ['opt-in:pro-lab', 'opt-in:studio', 'opt-in:social', ...(HAS_NUTRI ? ['opt-in:nutrition'] : [])];
  const DIETS = ['Omnivore', 'Pescatarian', 'Vegetarian', 'Vegan', 'Halal', 'Kosher', 'Gluten-Free', 'Dairy-Free'];
  const ALG_LIST = ['gluten', 'crustaceans', 'eggs', 'fish', 'peanut', 'soy', 'dairy', 'tree_nuts', 'celery', 'mustard', 'sesame', 'sulfites', 'lupin', 'molluscs'];
  const VALID_BF = new Set(['DXA', 'BODPOD', 'MULTI_FREQ_BIA']);
  const isPhotoK = k => k === 'photo' || k === 'meal_photo';
  const P = { RB: 1, RS: 2, WP: 4, MP: 8, WO: 16, VS: 32 };
  const RMASK = { owner: 255, coach: 7, clinician_ro: 3, member: 9, guest: 1 };
  const SEC_K = new Set(['auth_tokens_enc', 'rbac_keypair', 'active_role_sess']);
  const DEF_SKUS = {
    pro_y: { tier: 'pro', label: 'Pro Annual', baseUsd: 49.99, period: 'yr', trialDays: 14, caps: ['opt-in:pro-lab', 'opt-in:studio'] },
    pro_m: { tier: 'pro', label: 'Pro Monthly', baseUsd: 6.99, period: 'mo', caps: ['opt-in:pro-lab', 'opt-in:studio'] },
    coach_y: { tier: 'coach', label: 'Coach & Team', baseUsd: 99.99, period: 'yr', caps: ['opt-in:pro-lab', 'opt-in:studio', 'opt-in:social', 'role:mint'] }
  };
  const PPP = [
    ['INR', 35, 0, /^Asia\/(Kolkata|Calcutta)|-IN$/i],
    ['BRL', 2.8, 2, /^America\/(Sao_Paulo|Fortaleza|Recife|Manaus)|-BR$/i],
    ['MXN', 9.5, 0, /^America\/(Mexico_City|Monterrey|Cancun|Tijuana)|-MX$/i],
    ['PLN', 2.6, 2, /^Europe\/Warsaw|-PL$/i],
    ['KRW', 950, 0, /^Asia\/Seoul|-KR$/i],
    ['JPY', 110, 0, /^Asia\/Tokyo|-JP$/i],
    ['GBP', 0.82, 2, /^Europe\/London|-GB$/i],
    ['CHF', 0.95, 2, /^Europe\/Zurich|-CH$/i],
    ['CAD', 1.35, 2, /^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax)|-CA$/i],
    ['AUD', 1.35, 2, /^Australia\/|-AU$/i],
    ['EUR', 0.95, 2, /^Europe\/(Berlin|Paris|Madrid|Rome|Amsterdam|Brussels|Vienna|Dublin|Lisbon|Helsinki|Athens)|-(DE|FR|ES|IT|NL|BE|AT|IE|PT|FI|GR)$/i],
    ['USD', 1, 2, /./]
  ];
  const PW_COPY = {
    'opt-in:pro-lab': ['Unlock Pro Lab Analytics & Research DSP', 'Full 28-day AR(1)/FDR personal load-recovery correlations, 60-day rolling Z-Score & raw Bio-Ledger, 5-minute Poincare/DFA a1/Spectral HRV Lab, rear-camera PPG, and batch .GPX/.TCX exports.'],
    'opt-in:studio': ['Unlock Camera Coach & Form Studio', 'Zero-cloud on-device Pose Worker rep & tempo voice coaching, opt-in zero-retention vision meal capture proposals, and 150 MB headroom-safe OPFS video form review.'],
    'role:mint': ['Unlock Coach Hosting & Delegation', 'Create private P2P cohorts, mint signed Coach write-plan access links, and host cooperative team leaderboards. (Joining an invited cohort is free.)'],
    'opt-in:social': ['Unlock Cohort Social Pack', 'Host P2P cohort rooms, shared team schedules, and cooperative consistency leagues.']
  };
  const DEF_PROF = {
    v: 1, persona: null, units: 'metric',
    bio: { birthYear: null, sex: null, kg: null, cm: null, cycleTrack: null },
    hr: { max: null, rhr: null, lthr: null, model: 'tanaka', zones: null },
    train: { exp: null, split: 'full', format: 'circuit', tone: 'calm', durMin: 30, tempoBpm: 100, equip: null, injuries: null, calibrated: false },
    goals: { steps: 8000, sleepMin: 480, wakeTargetMin: null, streak: true },
    privacy: { cohortShare: false, photoBackup: false, reportMute: false },
    _meta: {}
  };
  const EQ_OPTS = ['bw', 'db', 'kb', 'barbell', 'pullup', 'bench', 'gym'];
  const INJ_OPTS = ['none', 'knee', 'shoulder', 'low_back', 'ankle', 'wrist'];
  const EQ_PRE = { Bodyweight: ['bw'], 'Home DB/KB': ['bw', 'db', 'kb'], 'Full Gym': EQ_OPTS };
  const DEF_NOTIF = { ch: { inapp: 1, web: 1, native: 1, mesh: 1 }, dailyCap: 3, quiet: [1320, 420], autoSleep: 1, dnd: 0, webhook: '' };
  const DEF_QUIET = { startM: 1320, endM: 420, syncSleep: true, bufferM: 15, autoShift: true, allow: ['wake_alarm', 'race'] };
  const DEF_JITAI = { capDay: 2, minGapMin: 180, quietStart: 1320, quietEnd: 420, paused: false, fired: { day: '', n: 0, ts: 0 } };
  const DEF_NUTRI_CV = { cvMode: 'on-device', zeroRetention: true, savePhoto: false, cvUrl: '', allergens: [] };
  const PERSONAS = {
    Runner: [[], ['readiness', 'cardio-recent', 'steps', 'cardio-load', 'sleep-scs']],
    'Strength Lifter': [[], ['readiness', 'strength-plan', 'muscle-readiness', 'steps', 'cardio-load']],
    'Holistic Health': [HAS_NUTRI ? ['opt-in:nutrition'] : [], ['readiness', 'steps', 'sleep-scs', 'kine-plan', 'body-trend', 'nutrition-fuel']],
    'Power User': [PACKS, ['readiness', 'cardio-load', 'cardio-recent', 'strength-plan', 'steps', 'sleep-scs']]
  };
  const SILS = [
    ['guest_a', 'Day 1 Baseline', '#475569', 'M50 18a11 11 0 1 0 0 22 11 11 0 0 0 0-22zm-20 30c-4 0-7 3-7 7v32h8V62h3v78h13V96h6v44h13V62h3v25h8V55c0-4-3-7-7-7H30z'],
    ['guest_b', 'Day 45 Preview', '#10b981', 'M50 18a11 11 0 1 0 0 22 11 11 0 0 0 0-22zm-23 29c-4 0-7 3-7 7v33h8V61h5v79h13V95h8v45h13V61h5v26h8V54c0-4-3-7-7-7H27z']
  ].map(([id, label, f, d]) => ({
    id, label,
    src: `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 160"><rect width="100" height="160" fill="#0f172a"/><path d="${d}" fill="${f}" opacity="0.88"/><text x="50" y="153" font-family="system-ui,sans-serif" font-size="7" fill="#cbd5e1" text-anchor="middle">${label}</text></svg>`)}`
  }));

  const unv = x => x && typeof x === 'object' && 'val' in x ? x.val : x;
  const gVal = () => unv(state.guestMode), isG = () => !!gVal(), inW = () => !!(state.cardioActive || state.kineActive || state.strWid);
  const J = (s, d = null) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
  const Q = (q, a) => db.query(q, a).catch(() => []);
  const kvW = (k, v, t = ['kv_cfg']) => db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)`, [k, typeof v === 'string' ? v : JSON.stringify(v)], t);
  const viW = (id, kind, meta, hash = '') => db.exec(`INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`, [id, kind, Date.now(), hash, JSON.stringify(meta)], ['vault_items']);
  const iso = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
  const getP = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
  const setP = (o, p, v) => { const ks = p.split('.'), k = ks.pop(); ks.reduce((a, c) => (a[c] ??= {}), o)[k] = v; };
  const mergeProf = r => {
    const b = structuredClone(DEF_PROF);
    if (!r || typeof r !== 'object') return b;
    for (const k of ['bio', 'hr', 'train', 'goals', 'privacy', '_meta']) b[k] = { ...b[k], ...r[k] };
    return { ...b, ...r, bio: b.bio, hr: b.hr, train: b.train, goals: b.goals, privacy: b.privacy, _meta: b._meta };
  };
  const defPer = () => PERSONAS[config?.guest?.defaultPersona] ? config.guest.defaultPersona : 'Holistic Health';
  const setPref = (k, v) => prefs?.set ? prefs.set(k, v) : localStorage.setItem(k, JSON.stringify(v));
  const authCfg = () => {
    const a = config?.auth || {};
    return {
      rpId: !a.rpId || a.rpId === 'auto' ? location.hostname : a.rpId,
      redirectUri: !a.redirectUri || a.redirectUri === 'auto' ? location.origin + location.pathname : a.redirectUri,
      googleClientId: a.googleClientId || '', appleClientId: a.appleClientId || '', brokerUrl: a.brokerUrl || ''
    };
  };
  const billCfg = () => {
    const b = config?.billing || {};
    return { pubKey: config?.entitlementPubKey || b.pubKey || '', channel: b.channel || 'auto', quoteUrl: b.quoteUrl || '', checkoutUrl: b.checkoutUrl || '', skus: { ...DEF_SKUS, ...b.skus } };
  };

  const st = {
    prof: vs(mergeProf(unv(state.profile))), quota: vs({ sqliteBytes: 0, mediaBytes: 0, usage: 0, quota: 1 }),
    jCfg: vs({ ...DEF_JITAI }), jMem: vs({}), nutri: vs({ ...DEF_NUTRI_CV }), mpCnt: vs(0),
    creds: vs([]), aCaps: vs({}), aSess: vs(null), prfRoom: vs(false),
    pin: vs(''), pBak: vs(false), unl: vs(false), photos: vs([]), cmpA: vs(''), cmpB: vs(''), split: vs(50),
    sDays: vs(30), per: vs(defPer()), wDis: vs(false),
    d0S: vs(1), d0P: vs(defPer()), d0U: vs('metric'), d0B: vs(''), d0E: vs('Home DB/KB'), d0Sy: vs(false),
    ent: vs(new Set()), tier: vs('free'), pMeta: vs({ exp: 0, inGrace: false, count: 0 }),
    role: vs('owner'), rSess: vs(null), rList: vs([]), rDays: vs(30),
    price: vs({ currency: 'USD', tierSrc: 'intl_est', allowExternalLink: true, vatIncluded: false, pppBadge: '', items: {} }),
    snooze: vs({})
  };

  const pUrls = new Map(), dlg = {};
  const closeDlg = k => { dlg[k]?.close?.(); dlg[k] = null; };
  let secBuf = '', vKey = null, prfSec = '', encTok = '', rbacKey = '', condAb = null, lastPer = null, evoBusy = false, lastEvo = '';

  const rand = n => crypto.getRandomValues(new Uint8Array(n));
  const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b instanceof ArrayBuffer ? b : b.buffer ? b.subarray?.(0) || b : b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const ub64u = s => Uint8Array.from(atob((s += '').replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), c => c.charCodeAt(0));
  const shaB = b => CS.digest('SHA-256', typeof b === 'string' ? enc.encode(b) : b);
  const sha = async t => [...new Uint8Array(await shaB(t))].map(x => x.toString(16).padStart(2, '0')).join('');
  const fmtMB = b => `${(b / 1048576).toFixed(1)} MB`;
  const fmtM = m => `${String(Math.floor((m ?? 0) / 60) % 24).padStart(2, '0')}:${String((m ?? 0) % 60).padStart(2, '0')}`;
  const parseM = s => { const [hr, mn] = String(s || '0:0').split(':').map(Number); return ((hr || 0) * 60 + (mn || 0)) % 1440; };
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dl = (b, n) => h.a({ href: url(b), download: n }).click();
  const pop = n => { let c = 0; for (n >>>= 0; n; n &= n - 1) c++; return c; };
  const fmtC = (a, c = 'USD') => { try { return new Intl.NumberFormat(navigator.language || 'en-US', { style: 'currency', currency: c, maximumFractionDigits: 2 }).format(a); } catch { return `${c} ${(+a || 0).toFixed(2)}`; } };
  const tanaka = y => { const n = +y, a = new Date().getUTCFullYear() - n; return Number.isFinite(n) && n >= 1920 && n <= 2015 && a >= 10 && a <= 105 ? Math.round(208 - 0.7 * a) : null; };

  const G = (g = 6, e = '') => ({ style: `display:grid;gap:${g}px${e ? ';' + e : ''}` });
  const F = (g = 6, e = '') => ({ style: `display:flex;gap:${g}px;flex-wrap:wrap;align-items:center${e ? ';' + e : ''}` });
  const C = (g = 6, e = '') => ({ class: 'pk-card', ...G(g, e) });
  const B = (t, onclick, o = {}) => h.button({ type: 'button', onclick, ...o }, t);
  const can = m => typeof ctxCan === 'function' ? !!ctxCan(m) : (st.rSess.val?.exp && Date.now() / 1e3 > st.rSess.val.exp ? false : ((RMASK[st.role.val] ?? 255) & m) === m);

  const getProf = () => st.prof.val || mergeProf(unv(state.profile));
  const syncProf = p => {
    st.prof.val = p;
    try { state.profile && typeof state.profile === 'object' && 'val' in state.profile ? (state.profile.val = p) : (state.profile = p); } catch {}
  };
  const profPatch = async (up, src = 'manual') => {
    if (!isG() && !can(P.WO)) return ui.toast('Read-only delegated view');
    if (profile?.patch) { await profile.patch(up, src); st.prof.val = mergeProf(unv(state.profile)); }
    else {
      const p = structuredClone(getProf()), now = Date.now();
      p._meta ||= {};
      for (const [k, v] of Object.entries(up)) { setP(p, k, v); p._meta[k] = { ts: now, src, snoozeUntil: 0 }; }
      syncProf(p);
      await kvW('profile', p, ['kv_cfg', 'profile']);
    }
    if ('privacy.photoBackup' in up) st.pBak.val = !!up['privacy.photoBackup'];
    if (up.persona) st.per.val = lastPer = up.persona;
  };
  const provBadge = (p, path) => {
    const m = p?._meta?.[path], s = m?.src;
    if (!s) return null;
    const col = { wearable: '#0284c7', passive: '#10b981', default: '#64748b' }[s] || '#8b5cf6';
    return h.small({ title: m.ts ? `${s} · ${iso(m.ts)}` : s, style: `font-size:10px;padding:1px 5px;border-radius:999px;background:${col}22;color:${col};border:1px solid ${col}44;white-space:nowrap` }, s);
  };

  const getNutri = () => ({ ...DEF_NUTRI_CV, ...st.nutri.val });
  const saveNutri = async pt => {
    if (!isG() && !can(P.WO)) return ui.toast('Read-only delegated view');
    const raw = J((await Q(`SELECT v FROM kv_cfg WHERE k='nutri_cfg'`))[0]?.v, {});
    const nx = { ...DEF_NUTRI_CV, ...raw, ...pt };
    if (isG()) { nx.cvUrl = ''; nx.savePhoto = false; nx.zeroRetention = true; }
    else {
      nx.zeroRetention = !nx.savePhoto;
      if (nx.cvUrl && !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$))/i.test(nx.cvUrl)) {
        return ui.toast('Zero-retention endpoint must use https://');
      }
    }
    st.nutri.val = nx;
    try { state.nutriCfg = nx; } catch {}
    await kvW('nutri_cfg', nx);
  };
  const purgeMealPhotos = async () => {
    if (isG() || !can(P.VS) || !confirm('Delete all saved meal photos from OPFS? (Your logged nutrition entries remain intact.)')) return;
    for (const r of await Q(`SELECT hash FROM vault_items WHERE kind='meal_photo'`)) if (r.hash) await assets.del(r.hash).catch(() => {});
    await db.exec(`DELETE FROM vault_items WHERE kind='meal_photo'`, [], ['vault_items']);
    st.mpCnt.val = 0; await refQuota(); ui.toast('Saved meal photos purged');
  };

  const der2raw = d => {
    const u = new Uint8Array(d);
    if (u.length === 64 && u[0] - 48) return u;
    const rL = u[3], sO = 6 + rL, o = new Uint8Array(64),
      cp = (a, b, t) => { const s = u.subarray(a, b), x = s.length > 32 ? s.subarray(-32) : s; o.set(x, t + 32 - x.length); };
    return cp(4, 4 + rL, 0), cp(sO, sO + u[sO - 1], 32), o;
  };
  const verifyPck1 = async (tok, spkiB64) => {
    try {
      const [v, p, s] = String(tok || '').trim().split('.');
      if (v !== 'pck1' || !p || !s || !spkiB64) return null;
      const spki = ub64u(spkiB64), sig = ub64u(s), data = enc.encode(`pck1.${p}`);
      let ok = false;
      try { ok = await CS.verify('Ed25519', await CS.importKey('spki', spki, { name: 'Ed25519' }, false, ['verify']), sig, data); }
      catch { ok = await CS.verify({ name: 'ECDSA', hash: 'SHA-256' }, await CS.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']), der2raw(sig), data); }
      return ok ? J(dec.decode(ub64u(p))) : null;
    } catch { return null; }
  };
  const ensureRbacKp = async () => {
    if (rbacKey) {
      const { privJwk, pubSpki } = J(rbacKey);
      return { priv: await CS.importKey('jwk', privJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']), pubSpki };
    }
    const kp = await CS.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const pubSpki = b64u(await CS.exportKey('spki', kp.publicKey));
    rbacKey = JSON.stringify({ privJwk: await CS.exportKey('jwk', kp.privateKey), pubSpki });
    await kvW('rbac_keypair', rbacKey);
    return { priv: kp.privateKey, pubSpki };
  };
  const signPck1 = async (claims, priv) => {
    const p = b64u(enc.encode(JSON.stringify(claims)));
    return `pck1.${p}.${b64u(await CS.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, enc.encode(`pck1.${p}`)))}`;
  };

  const pppPrice = (usd, period) => {
    const loc = navigator.language || 'en-US', tag = `${Intl.DateTimeFormat().resolvedOptions().timeZone || ''}|${loc}`;
    const [currency, mul, f] = PPP.find(([, , , re]) => re.test(tag)) || PPP.at(-1);
    const raw = usd * mul, amt = f ? Math.max(0.99, Math.floor(raw) + 0.99) : Math.max(1, Math.round(raw / 10) * 10);
    let displayPrice;
    try { displayPrice = new Intl.NumberFormat(loc, { style: 'currency', currency, minimumFractionDigits: f, maximumFractionDigits: f }).format(amt); }
    catch { displayPrice = `${currency} ${amt.toFixed(f)}`; }
    return { currency, displayPrice, period, pppBadge: mul - 1 ? `Regional PPP (${currency})` : '' };
  };
  const mapItems = (skus, getM) => Object.fromEntries(Object.entries(skus).map(([k, d]) => {
    const m = getM?.(k);
    return [k, { ...d, sku: k, displayPrice: m?.displayPrice || pppPrice(d.baseUsd, d.period).displayPrice, introEligible: m?.introEligible ?? !!d.trialDays }];
  }));
  const resolvePricing = async (force = false) => {
    const bc = billCfg(), ks = Object.keys(bc.skus);
    if (state.phoneId && bc.channel !== 'web') {
      try {
        const n = await mesh.rpc('billing', 'catalog', [ks]);
        if (n?.items?.length) {
          return (st.price.val = {
            currency: n.currency || 'USD', tierSrc: 'native', storefront: n.storefront || '',
            allowExternalLink: n.allowExternalLink === true, vatIncluded: true,
            pppBadge: n.storefront ? `Storefront (${n.storefront})` : 'App Store / Play',
            items: mapItems(bc.skus, k => n.items.find(x => x.sku === k))
          });
        }
      } catch {}
    }
    if (!force) {
      const q = J((await Q(`SELECT v FROM kv_cfg WHERE k='price_quote'`))[0]?.v);
      if (q?.ts && Date.now() - q.ts < 7 * 864e5 && q.items) return (st.price.val = q);
    }
    if (navigator.onLine && bc.quoteUrl) {
      try {
        const ac = new AbortController(), t = setTimeout(() => ac.abort(), 3500);
        const r = await fetch(`${bc.quoteUrl}?skus=${encodeURIComponent(ks.join(','))}`, { signal: ac.signal });
        clearTimeout(t);
        if (r.ok) {
          const q = await r.json();
          const nx = {
            currency: q.currency || 'USD', tierSrc: 'mor_quote', allowExternalLink: true,
            vatIncluded: !!q.vatIncluded, pppBadge: q.pppBadge || '', ts: Date.now(),
            items: mapItems(bc.skus, k => q.items?.[k] || (Array.isArray(q.items) ? q.items.find(x => x.sku === k) : null))
          };
          st.price.val = nx;
          if (!isG() && can(P.WO)) await kvW('price_quote', nx).catch(() => {});
          return nx;
        }
      } catch {}
    }
    const items = mapItems(bc.skus), first = pppPrice(10, 'mo');
    return (st.price.val = { currency: first.currency, tierSrc: 'intl_est', allowExternalLink: true, vatIncluded: false, pppBadge: first.pppBadge, items });
  };

  const skuCaps = c => {
    const { skus } = billCfg(), s = new Set(Array.isArray(c.caps) ? c.caps : []);
    skus[c.sku]?.caps?.forEach(x => s.add(x));
    const tMap = { pro: ['opt-in:pro-lab', 'opt-in:studio'], 'pro-lab': ['opt-in:pro-lab'], studio: ['opt-in:studio'], social: ['opt-in:social'], coach: ['opt-in:pro-lab', 'opt-in:studio', 'opt-in:social', 'role:mint'] };
    for (const t of Array.isArray(c.tiers) ? c.tiers : c.tier ? [c.tier] : []) (tMap[t] || (t.startsWith('opt-in:') || t === 'role:mint' ? [t] : [])).forEach(x => s.add(x));
    return [...s];
  };

  const loadEntRoles = async () => {
    if (isG()) {
      st.ent.val = new Set(PACKS); st.tier.val = 'guest-preview'; st.pMeta.val = { exp: 0, inGrace: false, count: 0 };
      st.role.val = 'owner'; st.rSess.val = null; st.rList.val = [];
      return;
    }
    const [vR, kR] = await Promise.all([
      Q(`SELECT id,kind,ts,hash,meta FROM vault_items WHERE kind IN ('grant','role') ORDER BY ts DESC`),
      Q(`SELECT k,v FROM kv_cfg WHERE k IN ('active_role_sess','paywall_snooze','rbac_keypair')`)
    ]);
    const km = Object.fromEntries(kR.map(r => [r.k, r.v]));
    rbacKey = km.rbac_keypair || '';
    st.snooze.val = J(km.paywall_snooze, {});
    const nowS = Date.now() / 1e3, { pubKey } = billCfg(), cSet = new Set(), revR = new Set(), rOut = [];
    let rank = 0, maxE = 0, grace = false, cnt = 0;

    for (const r of vR) {
      const m = J(r.meta, {});
      if (r.kind === 'role') {
        if (m.revoked) revR.add(m.rid || r.id);
        rOut.push({ id: r.id, rid: m.rid || r.id, role: m.role || 'clinician_ro', exp: m.exp || 0, revoked: !!m.revoked, label: m.label || '' });
        continue;
      }
      const cl = m.tok ? await verifyPck1(m.tok, pubKey) : m.nativeVerified && (m.src === 'sk2' || m.src === 'gpb') ? m : null;
      if (!cl || cl.rev) continue;
      const exp = +(cl.exp || 0), gr = +(cl.grace ?? 1209600), live = !exp || nowS <= exp, inG = !live && !navigator.onLine && nowS <= exp + gr;
      if (!live && !inG) continue;
      cnt++; grace ||= inG; maxE = Math.max(maxE, exp);
      const clist = skuCaps(cl);
      clist.forEach(x => cSet.add(x));
      rank = Math.max(rank, clist.includes('role:mint') || cl.tier === 'coach' ? 2 : clist.length ? 1 : 0);
    }

    st.rList.val = rOut; st.ent.val = cSet; st.tier.val = ['free', 'pro', 'coach'][rank];
    st.pMeta.val = { exp: maxE, inGrace: grace, count: cnt };
    state.entitlements = { tier: st.tier.val, caps: [...cSet], exp: maxE, inGrace: grace, count: cnt };

    for (const p of PACKS) {
      if (p !== 'opt-in:nutrition' && caps.has(p) && !cSet.has(p) && !(p === 'opt-in:social' && state.cohortId)) {
        await window.pocketPlug?.togglePack?.(p, false);
        caps.delete?.(p);
      }
    }

    let rS = null;
    const rawS = J(km.active_role_sess);
    if (rawS?.tok && rawS?.pubSpki) {
      const vf = await verifyPck1(rawS.tok, rawS.pubSpki);
      if (vf && (!vf.exp || nowS <= vf.exp) && !revR.has(vf.rid)) rS = { ...vf, tok: rawS.tok, pubSpki: rawS.pubSpki };
    }
    st.rSess.val = rS; st.role.val = state.activeRole = rS?.role || 'owner';
    if (rS && st.unl.val && !can(P.VS)) lockVault();
  };

  const hasCap = c => !c || c === 'core' || c === 'opt-in:nutrition' ? true : isG() ? c !== 'role:mint'
    : (c === 'cohort:access' && (state.cohortId || st.ent.val.has('opt-in:social') || st.ent.val.has('role:mint'))) || st.ent.val.has(c);

  const importGrant = async (rawTok, onPass = null, bcast = true) => {
    if (isG()) return ui.toast('Exit Guest Preview to activate licenses');
    if (!can(P.VS)) return ui.toast('Only the vault owner can modify licenses');
    const tok = String(rawTok || '').trim(), cl = await verifyPck1(tok, billCfg().pubKey);
    if (!cl) return ui.toast('Invalid or unverified pck1 license signature');
    if (cl.exp && Date.now() / 1e3 > cl.exp + +(cl.grace ?? 0)) return ui.toast('License token has expired');
    const gid = `grant_${cl.gid || (await sha(tok)).slice(0, 16)}`;
    await viW(gid, 'grant', { gid: cl.gid || gid, tok, tier: cl.tier || 'pro', exp: cl.exp || 0, grace: cl.grace ?? 1209600, src: cl.src || 'web' });
    if (bcast) mesh.publish?.('vault:grant', { id: gid, tok });
    await loadEntRoles();
    for (const c of skuCaps(cl)) if (PACKS.includes(c)) await window.pocketPlug?.togglePack?.(c, true);
    closeDlg('pw'); ui.toast(`Activated ${String(cl.tier || 'Pro').toUpperCase()} entitlement`); onPass?.();
    return true;
  };

  const ingestNativeGrants = async (list, defSku = '') => {
    const stmts = []; let n = 0;
    for (const g of list) {
      if (g.tok) { if (await importGrant(g.tok, null)) n++; }
      else if (g.gid || g.sku || defSku) {
        const sku = g.sku || defSku;
        stmts.push([`INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`, [`grant_${g.gid || sku}`, 'grant', Date.now(), '', JSON.stringify({ ...g, sku, nativeVerified: true })]]);
        n++;
      }
    }
    if (stmts.length) await db.batch(stmts, ['vault_items']);
    return n;
  };

  const purchaseNative = async (sku, onPass = null) => {
    try {
      const res = await mesh.rpc('billing', 'purchase', [sku]);
      if (!res) return;
      await ingestNativeGrants(Array.isArray(res) ? res : [res], sku);
      await loadEntRoles();
      for (const c of billCfg().skus[sku]?.caps || []) if (PACKS.includes(c)) await window.pocketPlug?.togglePack?.(c, true);
      closeDlg('pw'); ui.toast('Subscription active & synced across mesh'); onPass?.();
    } catch (e) { ui.toast(`Purchase cancelled or unavailable: ${e?.message || 'error'}`); }
  };

  const restorePurchases = async (onPass = null) => {
    if (isG()) return ui.toast('Exit Guest Preview to restore purchases');
    let n = 0;
    if (state.phoneId) {
      try { const r = await mesh.rpc('billing', 'restore', []); n = await ingestNativeGrants(Array.isArray(r) ? r : r ? [r] : []); } catch {}
    }
    await loadEntRoles();
    if (st.tier.val !== 'free') { closeDlg('pw'); onPass?.(); ui.toast(`Active ${st.tier.val.toUpperCase()} entitlement verified`); }
    else ui.toast(n ? 'Restored grants' : 'No active native or P2P grants found');
  };

  const snoozePw = async (src = 'global') => {
    const nx = { ...st.snooze.val, [src]: Date.now() + 864e5 };
    st.snooze.val = nx;
    if (!isG() && can(P.WO)) await kvW('paywall_snooze', nx).catch(() => {});
    closeDlg('pw'); ui.toast('Reminders snoozed for 24h');
  };

  const openPaywall = ({ cap = 'opt-in:pro-lab', src = 'direct', soft = false, onPass = null } = {}) => {
    if (hasCap(cap)) return onPass?.();
    const wAct = inW(), isSoft = soft || src === 'ar1_aha' || src === 'teaser';
    if (wAct && isSoft) return;
    if (isSoft && (st.snooze.val[src] > Date.now() || st.snooze.val.global > Date.now())) return;
    resolvePricing(); closeDlg('pw');
    const [hl, desc] = PW_COPY[cap] || PW_COPY['opt-in:pro-lab'], licIn = h.input({ placeholder: 'pck1.eyJ...', style: 'width:100%' }), bc = billCfg();
    dlg.pw = (ui.sheet || ui.modal)(h.div(G(10, 'max-width:460px'),
      h.div(F(8, 'justify-content:space-between'), h.b(hl), B(wAct ? 'Back to Workout' : 'Not Now', () => closeDlg('pw'))),
      h.small(desc),
      () => {
        const ps = st.price.val, skus = Object.values(ps.items || {}).length ? Object.values(ps.items) : Object.values(mapItems(bc.skus));
        const sub = [ps.pppBadge, ps.tierSrc === 'intl_est' ? 'Estimated regional price' : ps.vatIncluded ? 'Tax/VAT included' : ''].filter(Boolean).join(' · ');
        return h.div(G(8),
          sub ? h.small({ style: 'opacity:0.8' }, sub) : null,
          ...skus.filter(s => cap !== 'role:mint' || (s.caps || []).includes('role:mint')).map(s =>
            h.div({ class: 'pk-card', ...F(8, 'justify-content:space-between') },
              h.div(G(2), h.b(`${s.label || s.tier.toUpperCase()}${s.introEligible && s.trialDays ? ` · ${s.trialDays}d Free Trial` : ''}`), h.small(`${s.displayPrice} / ${s.period}`)),
              ps.tierSrc === 'native' ? B(s.introEligible && s.trialDays ? 'Start Trial' : 'Subscribe', () => purchaseNative(s.sku, onPass))
                : ps.allowExternalLink && bc.checkoutUrl ? B('Checkout', () => window.open(`${bc.checkoutUrl}?sku=${encodeURIComponent(s.sku)}&currency=${encodeURIComponent(ps.currency)}&return_url=${encodeURIComponent(location.origin + location.pathname)}`, '_blank', 'noopener'))
                : h.small('Redeem license or pair mobile app')
            )
          )
        );
      },
      !wAct ? h.details({ class: 'pk-card' }, h.summary(h.small('Redeem Offline License Key (pck1...)')), h.div(F(6, 'margin-top:6px;flex-wrap:nowrap'), licIn, B('Activate', () => importGrant(licIn.value, onPass)))) : null,
      h.div(F(6, 'justify-content:space-between'), B('Restore Purchases', () => restorePurchases(onPass)), isSoft ? B('Snooze 24h', () => snoozePw(src)) : null),
      h.small({ style: 'opacity:0.75' }, 'Core trackers, your local SQLite data, Store-ZIP backups, and Clinician exports remain free.')
    ));
  };

  const gateCap = (cap, meta = {}, onPass = null) => hasCap(cap) ? (onPass?.(), true) : (entitle?.gate && !dlg.pw ? events.emit('paywall:open', { cap, ...meta, onPass }) : openPaywall({ cap, ...meta, onPass }), false);

  const mintRole = async (role = 'clinician_ro', days = 30) => {
    if (isG()) return ui.toast('Exit Guest Preview to issue delegation links');
    if (!can(P.VS)) return ui.toast('Only the vault owner can mint access links');
    const go = async () => {
      const { priv, pubSpki } = await ensureRbacKp(), nowS = Date.now() / 1e3 | 0, exp = nowS + days * 86400, rid = crypto.randomUUID().slice(0, 12);
      const tok = await signPck1({ rid, role, iat: nowS, exp, room: state.roomId || '' }, priv);
      await viW(`role_${rid}`, 'role', { rid, role, exp, revoked: false });
      await loadEntRoles();
      const pl = { tok, pubSpki, room: state.roomId || '' };
      const full = `${location.origin}${location.pathname}#role=${share?.packLink ? await share.packLink(pl) : b64u(enc.encode(JSON.stringify(pl)))}`;
      closeDlg('role');
      const qr = h.div({ style: 'max-width:180px;margin:0 auto' });
      if (share?.qrSvg && ui.slotSvg) try { ui.slotSvg(qr, await share.qrSvg(full)); } catch {}
      dlg.role = ui.modal(h.div(G(10, 'min-width:260px'),
        h.h3({ style: 'margin:0' }, role === 'coach' ? 'Coach Plan-Write Link' : 'Clinician Read-Only Link'),
        h.small(`Expires ${iso(exp * 1e3)} · Scope: ${role === 'coach' ? 'Read Metrics + Write Plans/Schedules' : 'Strict Read-Only Summary'}`),
        qr,
        h.code({ style: 'font-size:11px;word-break:break-all;padding:6px;background:#8882;border-radius:6px' }, `${full.slice(0, 68)}...`),
        h.div(F(6, 'justify-content:flex-end'), B('Close', () => closeDlg('role')), B('Copy Link', async () => { await navigator.clipboard?.writeText?.(full).catch(() => {}); closeDlg('role'); ui.toast('Delegation link copied'); }))
      ));
    };
    return role === 'coach' ? gateCap('role:mint', { src: 'delegate_coach' }, go) : go();
  };

  const revokeRole = async rid => {
    if (isG() || !can(P.VS)) return;
    const cur = st.rList.val.find(r => r.rid === rid);
    await viW(`role_${rid}`, 'role', { rid, role: cur?.role || 'clinician_ro', exp: cur?.exp || 0, revoked: true, revTs: Date.now() });
    mesh.publish?.('role:revoke', { rid });
    await loadEntRoles(); ui.toast('Delegated access revoked');
  };

  const exitRole = async () => {
    await db.exec(`DELETE FROM kv_cfg WHERE k='active_role_sess'`, [], ['kv_cfg']).catch(() => {});
    st.rSess.val = null; st.role.val = state.activeRole = 'owner'; ui.toast('Exited delegated view');
  };

  const consumeHash = async () => {
    if (isG()) return;
    const raw = location.hash.slice(1), sp = new URLSearchParams(raw), gT = sp.get('grant') || state.grantCallback, rP = sp.get('role') || state.roleCallback;
    if (!gT && !rP) return;
    state.grantCallback = state.roleCallback = null;
    if (raw && (sp.has('grant') || sp.has('role'))) {
      sp.delete('grant'); sp.delete('role');
      history.replaceState(null, '', `${location.pathname}${location.search}${sp.toString() ? '#' + sp : ''}`);
    }
    if (gT) await importGrant(gT);
    if (rP) {
      try {
        const o = typeof rP === 'object' ? rP : share?.unpackLink ? await share.unpackLink(rP) : J(dec.decode(ub64u(rP)));
        const cl = await verifyPck1(o?.tok, o?.pubSpki);
        if (!cl || (cl.exp && Date.now() / 1e3 > cl.exp)) return ui.toast('Delegation link invalid or expired');
        if (J((await Q(`SELECT meta FROM vault_items WHERE id=? AND kind='role'`, [`role_${cl.rid}`]))[0]?.meta)?.revoked) return ui.toast('Delegation link has been revoked');
        await kvW('active_role_sess', { tok: o.tok, pubSpki: o.pubSpki });
        if (o.room && !state.roomId) { state.roomId = o.room; events.emit('mesh:reconnect'); }
        await loadEntRoles(); ui.toast(`Delegated ${cl.role.replace('_', ' ')} session active`);
      } catch { ui.toast('Could not parse role delegation link'); }
    }
  };

  const seedGuest = async (tDb = db, persona = st.per.val || defPer()) => {
    let s = 42;
    const rnd = () => ((s = (s + 0x6d2b79f5) | 0, Math.imul(s ^ (s >>> 15), 1 | s)) >>> 0) / 4294967296;
    const now = Date.now(), yr = new Date(now).getUTCFullYear(), dStr = d => iso(now + d * 864e5);
    const isR = persona === 'Runner', isL = persona === 'Strength Lifter';
    const q = [
      [`DELETE FROM sessions WHERE src='seed'`, []],
      [`DELETE FROM daily_bio WHERE meta LIKE '%"src":"seed"%'`, []],
      [`DELETE FROM catalog WHERE id LIKE 'seed_%'`, []],
      [`DELETE FROM schedule WHERE id LIKE 'seed_%'`, []]
    ];
    const addB = (day, k, key, v, m, pr = 1) => q.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`, [day, k, key, v, typeof m === 'string' ? m : JSON.stringify(m), pr]]);
    const addC = (id, k, n, mu, eq, sp) => q.push([`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,?,?,?,?,?,?)`, [id, k, n, mu, eq, '', typeof sp === 'string' ? sp : JSON.stringify(sp)]]);
    const addS = (id, day, k, tpl, sp) => q.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,?,?)`, [id, day, k, tpl, typeof sp === 'string' ? sp : JSON.stringify(sp)]]);
    let lnP = 4.15, pLoad = 220;

    for (let d = -44; d <= 0; d++) {
      const day = dStr(d), ts = now + d * 864e5, dow = new Date(ts).getUTCDay(), rest = dow === 5 && d !== 0;
      const mode = rest ? 'rest' : d === -3 ? 'run' : d === -6 ? 'cycle' : d === -10 ? 'swim'
        : isR ? (d % 4 === 0 ? 'lift' : d % 5 === 0 ? 'kine' : 'run')
        : isL ? (d % 4 === 0 ? 'run' : d % 5 === 0 ? 'kine' : 'lift')
        : ['run', 'lift', 'kine'][((d % 3) + 3) % 3];
      const dur = rest ? 0 : mode === 'run' ? (d === -3 ? 22 : isR ? 52 : 38) : mode === 'cycle' ? 65 : mode === 'swim' ? 34 : mode === 'lift' ? (isL ? 58 : 46) : 28;
      const rpe = rest ? 0 : +(d === -3 || dow === 6 ? 8.6 : 5.8 + rnd() * 2.1).toFixed(1), load = Math.round(dur * rpe);

      if (!rest) {
        const lp = mode === 'run' && d === -3, wk = (d + 44) >> 3;
        const trk = lp ? Array.from({ length: 265 }, (_, i) => {
          const a = (i / 264) * Math.PI * 2;
          return [+(50.1109 + 0.00751 * Math.sin(a)).toFixed(6), +(8.6821 + 0.0117 * Math.cos(a)).toFixed(6), +(98 + 6 * Math.sin(a * 3)).toFixed(1), ts + i * 5e3, Math.round(154 + 18 * (i / 264) + 3 * Math.sin(i * 0.2)), 178, Math.round(282 + 12 * Math.sin(a * 2)), 6];
        }) : null;
        const met = mode === 'run' ? { distM: lp ? 5245 : Math.round(dur * (isR ? 205 : 185)), eleGainM: lp ? 48 : 74, hrAvg: lp ? 168 : 152, hrMax: lp ? 183 : 174, cadAvg: 176, wattsAvg: lp ? 284 : 246, kcal: Math.round(dur * 11.4), zones: [120, 660, 920, 480, 140], rpe }
          : mode === 'cycle' ? { distM: 34200, eleGainM: 310, hrAvg: 149, hrMax: 176, wattsAvg: 228, wattsMax: 540, cadAvg: 89, kcal: 690, zones: [300, 1400, 1300, 700, 200], rpe }
          : mode === 'swim' ? { distM: 1800, hrAvg: 144, hrMax: 166, kcal: 390, zones: [180, 780, 720, 300, 60], rpe }
          : mode === 'lift' ? { volLoad: Math.round(6400 + wk * 380), kcal: Math.round(dur * 6.8), hardSets: { quads: 4, chest: 4, lats: 3, glutes: 3, shoulders: 2 }, rpe }
          : { kcal: Math.round(dur * 4.2), hardSets: { core: 3, glutes: 2 }, rpe };
        const det = mode === 'lift' ? {
          muscles: ['quads', 'chest', 'lats', 'glutes', 'shoulders'],
          sets: [['bb_flat_press', 80 + wk * 2.5, 6, 1.5], ['bb_back_squat', 105 + wk * 2.5, 5, 1.5], ['db_row', 32 + wk, 8, 2]].map(([exId, w, r, rir]) => ({ exId, w, r, unit: 'kg', rir, done: 1 }))
        } : lp ? { splits: [248, 251, 253, 250, 246] } : { muscles: mode === 'kine' ? ['core', 'glutes', 'hips'] : ['quads', 'calves'] };
        q.push([`INSERT OR REPLACE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          [`seed_${d}`, day, ts, dur * 60, mode === 'lift' ? 'strength' : mode === 'kine' ? 'kine' : 'cardio', mode === 'kine' ? 'mobility' : mode, load, +(load * 0.68).toFixed(1), JSON.stringify(met), JSON.stringify(det), trk ? JSON.stringify(trk) : null, 'seed']]);
      }

      const ln = +(4.16 + 0.45 * (lnP - 4.16) - 0.00048 * pLoad + (rnd() - 0.5) * 0.065).toFixed(3);
      const rmssd = +Math.exp(ln).toFixed(1), rhr = Math.round(51 + (4.2 - ln) * 16);
      const rr320 = d === 0 ? Array.from({ length: 410 }, (_, i) => Math.round(785 + 34 * Math.sin(i * 1.23) + 26 * Math.sin(i * 0.49) + (rnd() - 0.5) * 8)) : null;
      addB(day, 'hrv', 'rmssd:ble', ln, { rmssd, ln, rhr, sqi: d === 0 ? 98 : 94, durS: d === 0 ? 322 : 90, posture: 'seated', rejected: false, rr: rr320, src: 'seed' });
      if (d === -1) addB(day, 'hrv', 'rmssd:ppg', +(ln - 0.12).toFixed(3), { rmssd: +(rmssd * 0.88).toFixed(1), ln: +(ln - 0.12).toFixed(3), rhr: rhr + 2, sqi: 74, durS: 75, posture: 'seated', rejected: true, rr: Array.from({ length: 96 }, (_, i) => i % 6 ? Math.round(785 + (rnd() - 0.5) * 18) : 1395), src: 'seed' }, 4);
      addB(day, 'rhr', 'ble', rhr, '{"src":"seed"}');

      const ws = dow === 0 || dow === 6 ? 42 : 0, late = pLoad > 310;
      addB(day, 'sleep', 'main', Math.round(458 - pLoad * 0.065 + (rnd() - 0.5) * 22), { bedMin: (1390 + ws) % 1440, wakeMin: 430 + ws, latMin: Math.round(11 + (late ? 21 : 0) + rnd() * 6), awakeMin: 14, nap: false, src: 'seed' });
      if (late) addB(day, 'factor', 'late_workout:-120', 1, { off_h: -2, key: 'late_workout', qty: 1, unit: 'session', src: 'seed' }, 2);
      if (dow === 6) addB(day, 'factor', 'caffeine:-240', 2, { off_h: -4, key: 'caffeine', qty: 2, unit: 'cups', src: 'seed' }, 2);
      addB(day, 'steps', 'main', Math.round((isR ? 8900 : 7300) + rnd() * 5100), '{"src":"seed"}');

      const pKcal = Math.round((isR ? 2720 : 2500) + (rest ? -120 : 80)), kIn = Math.round(pKcal + (rnd() - 0.5) * 240);
      const pG = 152, fG = 78, cG = Math.max(0, Math.round((kIn - 4 * pG - 9 * fG) / 4)), fib = Math.round(Math.min(45, Math.max(22, kIn * 0.014)));
      addB(day, 'intake', 'food', kIn, { p: pG, f: fG, c: cG, fiber: fib, is_complete_day: d !== -11 && d !== -23, items: [], src: 'seed' });
      if (d >= -13) addB(day, 'nutrition', 'plan', pKcal, { p: pG, c: Math.max(0, Math.round((pKcal - 4 * pG - 9 * fG) / 4)), f: fG, fib, spend: +(12.5 + rnd() * 4.5).toFixed(2), currency: 'USD', bankedDelta: d === 0 ? -85 : 0, adherence: Math.max(70, Math.min(100, Math.round(100 - Math.abs(kIn - pKcal) / Math.max(1, pKcal) * 100))), src: 'seed' });
      addB(day, 'intake', 'fluid', Math.round(2500 + (rest ? 0 : dur * 8.3) + (rnd() - 0.5) * 250), { tempC: 21, rhPct: 50, src: 'seed' });
      if (d % 2 === 0 || d === 0) {
        const kg = +(76.9 - ((d + 44) / 44) * 0.7 + (rnd() - 0.5) * 0.35).toFixed(1), bf = +(14.6 - ((d + 44) / 44) * 0.4).toFixed(1);
        addB(day, 'body', 'weight', kg, { bf, bfSrc: 'CONSUMER_BIA', lbm: +(kg * (1 - bf / 100)).toFixed(1), girths: { waist: 81 }, src: 'seed' });
      }
      lnP = ln; pLoad = load;
    }

    const td = dStr(0), tK = isR ? 2800 : 2580, rK = tK - 200;
    addB(td, 'meal', `meal_${now - 144e5}`, 511.3, {
      ts: now - 144e5, label: 'Lunch', origin: 'vision_confirmed', confirmedAt: now - 144e5, alg: [], src: 'seed',
      items: [
        { id: 'fdc:171477', g: 150, k: 247.5, p: 46.5, c: 0, f: 5.4, fib: 0, alg: [] },
        { id: 'fdc:168878', g: 180, k: 234, p: 4.8, c: 50.7, f: 0.5, fib: 0.7, alg: [] },
        { id: 'fdc:169967', g: 85, k: 29.8, p: 2, c: 6.1, f: 0.3, fib: 2.8, alg: [] }
      ],
      tot: { k: 511.3, p: 53.3, c: 56.8, f: 6.2, fib: 3.5 }
    });
    for (const [m, sev, sets] of [['quads', 2, 4], ['chest', 1, 4], ['lats', 1, 3], ['glutes', 2, 3], ['hamstrings', 1, 2], ['shoulders', 0, 2]]) addB(td, 'soreness', m, sev, { sev, sets, src: 'seed' });
    addB(td, 'readiness', 'main', 84, '{"subj":4,"ctx":[],"src":"seed"}');
    addC('seed_iv_1', 'interval', '6x3m VO2 Cruise', 'quads,calves', 'none', '{"steps":"6x(180@4:Work,90@2:Rest)"}');
    addC('seed_tpl_1', 'tpl', 'Upper / Lower Prime', 'quads,chest,lats', 'barbell,dumbbell', '{"sets":[["bb_flat_press",4,6],["bb_back_squat",4,5],["db_row",3,8]]}');
    for (const [i, n, qty, ed, cpu] of [[1, 'Baby Spinach', 250, 2, 0.012], [2, 'Chicken Breast', 600, 3, 0.011], [3, 'Greek Yogurt', 500, 5, 0.008]])
      addC(`seed_pantry_${i}`, 'pantry', n, '', '', { qty, unit: 'g', expTs: now + ed * 864e5, costPerUnit: cpu, src: 'seed' });
    addS('seed_sch_1', dStr(1), isL ? 'strength' : 'cardio', isL ? 'seed_tpl_1' : 'seed_iv_1', '{"src":"seed"}');
    addS('seed_meal_0_0', td, 'meal', 'manual', { slot: 'breakfast', timeMin: 480, scale: 1, locked: false, batchMult: 1, prepMin: 10, label: 'Greek Yogurt Oat Bowl', kcal: 620, p: 42, c: 76, f: 16, fib: 10, cost: 3.4, src: 'seed' });
    addS('seed_meal_0_1', td, 'meal', 'manual', { slot: 'dinner', timeMin: 1140, scale: 1.2, locked: false, batchMult: 2, prepMin: 25, label: 'Herb Chicken, Rice & Spinach Bowl', kcal: 840, p: 58, c: 92, f: 24, fib: 11, cost: 5.2, src: 'seed' });
    addS('seed_meal_1_1', dStr(1), 'meal', 'manual', { slot: 'lunch', timeMin: 780, scale: 1.2, locked: false, leftoverOf: 'seed_meal_0_1', batchMult: 1, prepMin: 0, label: 'Herb Chicken, Rice & Spinach Bowl (Leftover)', kcal: 840, p: 58, c: 92, f: 24, fib: 11, cost: 0, src: 'seed' });
    addS('seed_meal_3_2', dStr(3), 'meal', 'manual', { slot: 'dinner', timeMin: 1170, scale: 1, locked: true, batchMult: 1, prepMin: 0, label: 'Friday Pizza (Dining Out)', kcal: 900, p: 36, c: 104, f: 36, fib: 6, cost: 18, src: 'seed' });

    const mkM = s => ({ ts: now, src: s, snoozeUntil: 0 });
    for (const [k, v] of [
      ['profile', {
        v: 1, persona, units: 'metric', bio: { birthYear: yr - 32, sex: null, kg: 76.2, cm: 178, cycleTrack: null },
        hr: { max: 186, rhr: 51, lthr: 171, model: 'karvonen', zones: null },
        train: { exp: isL ? 'int' : 'novice', split: 'upper_lower', format: 'circuit', tone: 'concise', durMin: 35, tempoBpm: 60, equip: ['bw', 'db', 'barbell', 'pullup'], injuries: [], calibrated: true },
        goals: { steps: 8000, sleepMin: 480, wakeTargetMin: 430, streak: true }, privacy: { cohortShare: false, photoBackup: false, reportMute: false },
        _meta: { persona: mkM('day0'), 'bio.birthYear': mkM('day0'), 'bio.kg': mkM('wearable'), 'hr.rhr': mkM('wearable'), 'hr.max': mkM('passive'), 'hr.lthr': mkM('passive'), 'train.equip': mkM('day0') }
      }],
      ['energy_cfg', { sex: 'm', age: 32, hCm: 178, actFactor: isR ? 1.725 : 1.55, goal: isL ? 'lean_gain' : 'recomp', goalPct: isL ? 0.08 : -0.03, modality: isR ? 'endurance' : 'strength', dietPref: 'balanced', carbCycle: true, targetW: 76, tdee: isR ? 2840 : 2620, tdeeMode: 'adaptive', phaseStart: dStr(-44), lastEval: dStr(-7), pendingCheckIn: null }],
      ['nutri_cfg', { aMask: 0, allergens: [], dMask: 1, eqMask: 0b10011111, excludedIngs: [], slotMaxMin: { breakfast: 15, lunch: 25, dinner: 40, snack: 10 }, ifWindow: null, targets: { train: { kcal: tK, p: 152, c: Math.round((tK - 1310) / 4), f: 78, fib: 36 }, rest: { kcal: rK, p: 152, c: Math.round((rK - 1310) / 4), f: 78, fib: 34 } }, freq: 3, prePostSnack: true, budget: 110, currency: 'USD', themes: [0, 4, 0, 0, 0, 0, 0], variety: 0.35, cvMode: 'on-device', zeroRetention: true, savePhoto: false, cvUrl: '' }]
    ]) q.push([`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)`, [k, JSON.stringify(v)]]);

    await tDb.batch(q, ['sessions', 'daily_bio', 'catalog', 'schedule', 'kv_cfg', 'profile']);
  };

  const enterGuest = async (per = st.per.val || defPer()) => {
    if (!guest?.enter) return ui.toast('Guest virtualizer unavailable in kernel');
    st.per.val = per;
    await guest.enter(seedGuest, per);
    setPref('home_widgets', { order: (PERSONAS[per] || PERSONAS['Holistic Health'])[1], hidden: [] });
    ui.toast(`Guest Preview active (${per})`);
  };
  const clearSeed = async () => {
    if (!isG()) return;
    await db.batch([
      [`DELETE FROM sessions WHERE src='seed'`, []], [`DELETE FROM daily_bio WHERE meta LIKE '%"src":"seed"%'`, []],
      [`DELETE FROM catalog WHERE id LIKE 'seed_%'`, []], [`DELETE FROM schedule WHERE id LIKE 'seed_%'`, []]
    ], ['sessions', 'daily_bio', 'catalog', 'schedule']);
    ui.toast('Demo data cleared — blank slate ready');
  };
  const exitGuest = async (claim = false) => {
    if (!guest?.exit) return;
    await guest.exit(claim);
    ui.toast(claim ? 'Your logged entries were claimed into the pairing outbox' : 'Exited Guest Preview');
  };

  const aesEnc = async o => {
    if (!vKey) return null;
    const iv = rand(12);
    return JSON.stringify({ iv: b64u(iv), ct: b64u(await CS.encrypt({ name: 'AES-GCM', iv }, vKey, enc.encode(JSON.stringify(o)))) });
  };
  const aesDec = async r => {
    if (!vKey || !r) return null;
    const { iv, ct } = J(r);
    return J(dec.decode(await CS.decrypt({ name: 'AES-GCM', iv: ub64u(iv) }, vKey, ub64u(ct))));
  };
  const derivePrf = async prf => {
    if (!prf || isG() || !can(P.VS)) return;
    const raw = prf instanceof Uint8Array || prf instanceof ArrayBuffer ? prf : ub64u(prf);
    const base = await CS.importKey('raw', raw, 'HKDF', false, ['deriveKey', 'deriveBits']);
    const salt = enc.encode(`pocket-vault-v1:${authCfg().rpId}`);
    vKey = await CS.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('aes-gcm-vault') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    prfSec = b64u(await CS.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('trystero-room') }, base, 256));
    st.prfRoom.val = true;
  };

  const syncAuth = async (toks = null) => {
    if (isG()) return void (state.auth = { status: 'guest-preview', provider: null, user: { sub: 'guest', name: `${gVal()} Preview`, email: '' }, unlocked: false, accessToken: null });
    const s = st.aSess.val, t = toks || (vKey && encTok ? await aesDec(encTok).catch(() => null) : null);
    state.auth = {
      status: s ? 'signed-in' : 'guest', provider: s?.provider || (st.unl.val && vKey ? 'passkey' : null),
      user: s ? { sub: s.sub, name: s.name, email: s.email } : null, unlocked: !!(st.unl.val || vKey),
      role: st.role.val, tier: st.tier.val, accessToken: t?.accessToken || state.auth?.accessToken || null
    };
    events.emit('auth:changed', { status: state.auth.status, provider: state.auth.provider, unlocked: state.auth.unlocked, role: st.role.val, tier: st.tier.val });
  };

  const parsePK = (j, create) => {
    const fn = PublicKeyCredential[create ? 'parseCreationOptionsFromJSON' : 'parseRequestOptionsFromJSON'];
    if (fn) return fn.call(PublicKeyCredential, j);
    const k = create ? 'excludeCredentials' : 'allowCredentials';
    return {
      ...j, challenge: ub64u(j.challenge),
      ...(create ? { user: { ...j.user, id: ub64u(j.user.id) } } : {}),
      [k]: (j[k] || []).map(c => ({ ...c, id: ub64u(c.id) })),
      extensions: j.extensions?.prf ? { prf: { eval: { first: ub64u(j.extensions.prf.eval.first) } } } : undefined
    };
  };

  const regPasskey = async () => {
    if (isG() || !can(P.VS)) return ui.toast('Owner vault required to register passkeys');
    try {
      const { rpId } = authCfg(), salt = b64u(rand(32)), u = st.aSess.val;
      const opt = {
        rp: { id: rpId, name: config?.name || 'Zero-Cloud Pocket Hub' },
        user: { id: b64u(rand(16)), name: u?.email || 'athlete@local', displayName: u?.name || 'Pocket Athlete' },
        challenge: b64u(rand(32)), pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: st.creds.val.map(c => ({ type: 'public-key', id: c.id })),
        extensions: { prf: { eval: { first: salt } } }
      };
      const nat = state.phoneId ? await mesh.rpc('auth', 'passkey', ['create', opt]).catch(() => null) : null;
      let id, spki = '', prf;
      if (nat?.id) { id = nat.id; spki = nat.response?.publicKey || ''; prf = nat.clientExtensionResults?.prf?.results?.first; }
      else {
        const cr = await navigator.credentials.create({ publicKey: parsePK(opt, 1) });
        id = cr.id || b64u(cr.rawId);
        const pk = cr.response.getPublicKey?.();
        if (pk) spki = b64u(pk);
        prf = cr.getClientExtensionResults?.()?.prf?.results?.first;
      }
      const nx = [...st.creds.val, { id, spki, salt, label: `Passkey ${st.creds.val.length + 1}`, createdAt: Date.now() }];
      st.creds.val = nx;
      await kvW('auth_creds', nx);
      if (prf) { await derivePrf(prf); st.unl.val = true; await loadPhotos(); }
      await syncAuth();
      ui.toast(prf ? 'Passkey created & vault unlocked (PRF)' : 'Passkey created');
    } catch (e) { ui.toast(`Passkey setup failed: ${e?.message || 'cancelled'}`); }
  };

  const unlockPasskey = async (med = 'optional') => {
    if (isG() || !can(P.VS)) return;
    const cs = st.creds.val;
    if (!cs.length && med !== 'conditional') return ui.toast('No passkeys registered yet');
    try {
      const { rpId } = authCfg(), opt = {
        rpId, challenge: b64u(rand(32)), userVerification: 'required',
        ...(med === 'conditional' ? {} : { allowCredentials: cs.map(c => ({ type: 'public-key', id: c.id })) }),
        extensions: { prf: { eval: { first: cs[0]?.salt || b64u(rand(32)) } } }
      };
      const nat = med !== 'conditional' && state.phoneId ? await mesh.rpc('auth', 'passkey', ['get', opt]).catch(() => null) : null;
      let id, ad, cd, sig, prf;
      if (nat?.id) {
        id = nat.id; ad = ub64u(nat.response.authenticatorData); cd = ub64u(nat.response.clientDataJSON);
        sig = ub64u(nat.response.signature); prf = nat.clientExtensionResults?.prf?.results?.first;
      } else {
        condAb?.abort(); condAb = new AbortController();
        const cr = await navigator.credentials.get({ publicKey: parsePK(opt, 0), mediation: med, signal: condAb.signal });
        if (!cr) return;
        id = cr.id || b64u(cr.rawId); ad = new Uint8Array(cr.response.authenticatorData); cd = new Uint8Array(cr.response.clientDataJSON);
        sig = new Uint8Array(cr.response.signature); prf = cr.getClientExtensionResults?.()?.prf?.results?.first;
      }
      const rec = cs.find(c => c.id === id);
      if (rec?.spki) {
        const ch = new Uint8Array(await shaB(cd)), msg = new Uint8Array(ad.length + ch.length);
        msg.set(ad); msg.set(ch, ad.length);
        const pub = await CS.importKey('spki', ub64u(rec.spki), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
        if (!await CS.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, der2raw(sig), msg)) throw Error('Offline signature verification failed');
      }
      if (prf) await derivePrf(prf);
      st.unl.val = true;
      await Promise.all([loadPhotos(), syncAuth()]);
      if (med !== 'conditional') ui.toast(prf ? 'Vault unlocked via Passkey PRF' : 'Unlocked via Passkey');
    } catch (e) { if (med !== 'conditional' && e?.name !== 'AbortError') ui.toast(`Passkey unlock failed: ${e?.message || 'cancelled'}`); }
  };

  const revokePasskey = async id => {
    if (isG() || !can(P.VS)) return;
    const { rpId } = authCfg(), nx = st.creds.val.filter(c => c.id !== id);
    st.creds.val = nx;
    await kvW('auth_creds', nx);
    await PublicKeyCredential?.signalUnknownCredential?.({ rpId, credentialId: id }).catch(() => {});
    if (st.aSess.val?.sub) await PublicKeyCredential?.signalAllAcceptedCredentials?.({ rpId, userId: b64u(enc.encode(st.aSess.val.sub)), allAcceptedCredentialIds: nx.map(c => c.id) }).catch(() => {});
    ui.toast('Passkey removed');
  };

  const applySso = async ({ provider, idToken, accessToken, refreshToken, user, expectedNonce }) => {
    let u = user || {};
    if (idToken) {
      const p = J(dec.decode(ub64u(idToken.split('.')[1] || '')), {});
      if (expectedNonce && p.nonce && p.nonce !== expectedNonce) throw Error('OAuth nonce mismatch');
      u = { sub: p.sub || u.sub, email: p.email || u.email || '', name: p.name || u.name || p.email?.split('@')[0] || provider, exp: p.exp || 0 };
    }
    const sess = { provider, sub: u.sub || crypto.randomUUID(), name: u.name || provider, email: u.email || '', exp: u.exp || 0 };
    st.aSess.val = sess;
    const q = [[`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('auth_session',?)`, [JSON.stringify(sess)]]];
    if (accessToken || refreshToken) {
      const w = await aesEnc({ accessToken, refreshToken });
      if (w) { encTok = w; q.push([`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('auth_tokens_enc',?)`, [w]]); }
    }
    await db.batch(q, ['kv_cfg']);
    await syncAuth({ accessToken, refreshToken });
    ui.toast(`Signed in with ${provider === 'apple' ? 'Apple' : 'Google'}`);
  };

  const startSso = async prv => {
    if (isG() || !can(P.VS)) return ui.toast('Owner vault required to sign in');
    const c = authCfg();
    if (state.phoneId) {
      try {
        const r = await mesh.rpc('auth', 'sso', [prv, prv === 'google' ? ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/fitness.activity.read'] : ['email', 'name']]);
        if (r?.idToken || r?.user) return applySso({ ...r, provider: prv });
      } catch {}
    }
    const cid = prv === 'google' ? c.googleClientId : c.appleClientId;
    if (!cid) return ui.toast(`Configure ${prv}ClientId in #app auth`);
    const s = b64u(rand(16)), n = b64u(rand(16)), v = b64u(rand(48));
    sessionStorage.pk_oauth = JSON.stringify({ provider: prv, st: s, nonce: n, verifier: v, ts: Date.now() });
    const q = new URLSearchParams({
      client_id: cid, redirect_uri: c.brokerUrl || c.redirectUri, state: s, nonce: n,
      ...(prv === 'google'
        ? { response_type: 'code', code_challenge: b64u(await shaB(v)), code_challenge_method: 'S256', scope: 'openid email profile' }
        : { response_type: 'code id_token', response_mode: c.brokerUrl ? 'form_post' : 'fragment', scope: c.brokerUrl ? 'name email' : 'openid' })
    });
    location.assign(`${prv === 'google' ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://appleid.apple.com/auth/authorize'}?${q}`);
  };

  const consumeAuthCb = async () => {
    if (isG() || !can(P.VS) || !state.authCallback) return;
    const cb = state.authCallback; state.authCallback = null;
    if (cb.error) return ui.toast(`SSO error: ${cb.error}`);
    const sv = J(sessionStorage.pk_oauth); sessionStorage.removeItem('pk_oauth');
    if (!sv || sv.st !== cb.state || Date.now() - sv.ts > 6e5) return ui.toast('OAuth state expired or invalid');
    try {
      let idToken = cb.id_token, accessToken = cb.access_token, refreshToken = '';
      if (cb.code && !idToken) {
        const c = authCfg(), ep = c.brokerUrl || (sv.provider === 'google' ? 'https://oauth2.googleapis.com/token' : '');
        if (!ep) throw Error('Broker URL required for code exchange');
        const r = await fetch(ep, {
          method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code', code: cb.code, code_verifier: sv.verifier, client_id: sv.provider === 'google' ? c.googleClientId : c.appleClientId, redirect_uri: c.brokerUrl || c.redirectUri })
        });
        if (!r.ok) throw Error(`Token exchange ${r.status}`);
        const tk = await r.json();
        idToken ||= tk.id_token; accessToken ||= tk.access_token; refreshToken = tk.refresh_token || '';
      }
      await applySso({ provider: sv.provider, idToken, accessToken, refreshToken, expectedNonce: sv.nonce });
    } catch (e) { ui.toast(`SSO sign-in failed: ${e?.message || 'error'}`); }
  };

  const signOut = async () => {
    if (!can(P.VS)) return;
    st.aSess.val = null; encTok = '';
    await db.batch([[`DELETE FROM kv_cfg WHERE k IN ('auth_session','auth_tokens_enc')`, []]], ['kv_cfg']);
    lockVault();
    state.auth = { status: 'guest', provider: null, user: null, unlocked: false, role: st.role.val, tier: st.tier.val, accessToken: null };
    events.emit('auth:changed', { status: 'guest', provider: null, unlocked: false, role: st.role.val, tier: st.tier.val });
    ui.toast('Signed out');
  };

  const crc32 = u => (~u.reduce((c, b) => { c ^= b; for (let i = 8; i--;) c = (c >>> 1) ^ (-(c & 1) & 0xedb88320); return c; }, -1)) >>> 0;
  const zipStore = es => {
    const ls = [], cs = [], wr = (n, ops) => {
      const a = new Uint8Array(n), v = new DataView(a.buffer);
      for (const [o, w, x] of ops) v[`setUint${w}`](o, x, true);
      return a;
    };
    let off = 0, cd = 0;
    for (const { name, data } of es) {
      const nb = enc.encode(name), c = crc32(data), z = data.byteLength, l = nb.length;
      const lh = wr(30 + l, [[0, 32, 0x04034b50], [4, 16, 20], [6, 16, 0x800], [14, 32, c], [18, 32, z], [22, 32, z], [26, 16, l]]);
      lh.set(nb, 30);
      const ch = wr(46 + l, [[0, 32, 0x02014b50], [4, 16, 20], [6, 16, 20], [8, 16, 0x800], [16, 32, c], [20, 32, z], [24, 32, z], [28, 16, l], [42, 32, off]]);
      ch.set(nb, 46);
      ls.push(lh, data); cs.push(ch); off += lh.length + z; cd += ch.length;
    }
    return new Blob([...ls, ...cs, wr(22, [[0, 32, 0x06054b50], [8, 16, es.length], [10, 16, es.length], [12, 32, cd], [16, 32, off]])], { type: 'application/zip' });
  };
  const unzipStore = u => {
    const v = new DataView(u.buffer, u.byteOffset, u.byteLength), f = {}, g16 = o => v.getUint16(o, true), g32 = o => v.getUint32(o, true);
    let e = u.length - 22;
    while (e >= 0 && g32(e) !== 0x06054b50) e--;
    if (e < 0) throw Error('Invalid ZIP archive');
    for (let p = g32(e + 16), n = g16(e + 10); n--;) {
      const m = g16(p + 10), z = g32(p + 20), nl = g16(p + 28), lh = g32(p + 42), o = lh + 30 + g16(lh + 26) + g16(lh + 28);
      if (!m) f[dec.decode(u.subarray(p + 46, p + 46 + nl))] = u.subarray(o, o + z);
      p += 46 + nl + g16(p + 30) + g16(p + 32);
    }
    return f;
  };

  const refQuota = async () => { st.quota.val = await assets.quota().catch(() => st.quota.val); };
  const lockVault = () => {
    condAb?.abort(); condAb = null;
    for (const k of Object.keys(dlg)) closeDlg(k);
    secBuf = prfSec = encTok = rbacKey = ''; vKey = null; st.prfRoom.val = st.unl.val = false; st.mpCnt.val = 0;
    st.nutri.val = { ...DEF_NUTRI_CV, ...st.nutri.val, cvUrl: '' };
    pUrls.forEach(URL.revokeObjectURL); pUrls.clear(); st.photos.val = [];
    if (state.auth) state.auth = { ...state.auth, unlocked: false, accessToken: null };
  };

  const getNotif = () => ({ ...DEF_NOTIF, ...state.notifCfg, ch: { ...DEF_NOTIF.ch, ...state.notifCfg?.ch } });
  const getQuiet = () => ({ ...DEF_QUIET, ...state.quietHours, allow: [...(state.quietHours?.allow || DEF_QUIET.allow)] });
  const saveNotif = async pt => {
    if (!can(P.WO)) return ui.toast('Read-only delegated view');
    const c = getNotif(), nx = { ...c, ...pt, ch: { ...c.ch, ...pt.ch } };
    state.notifCfg = nx; await kvW('notif_cfg', nx);
  };
  const saveQuiet = async pt => {
    if (!can(P.WO)) return ui.toast('Read-only delegated view');
    const c = getQuiet(), nx = { ...c, ...pt, allow: pt.allow ? [...pt.allow] : c.allow };
    const nn = { ...getNotif(), quiet: [nx.startM, nx.endM], autoSleep: nx.syncSleep ? 1 : 0 };
    state.quietHours = nx; state.notifCfg = nn;
    await db.batch([[`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('quiet_hours',?)`, [JSON.stringify(nx)]], [`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('notif_cfg',?)`, [JSON.stringify(nn)]]], ['kv_cfg']);
  };
  const saveJitai = async pt => {
    if (!can(P.WO)) return ui.toast('Read-only delegated view');
    const nx = { ...st.jCfg.val, ...pt };
    st.jCfg.val = nx;
    jitai?.setCfg ? await jitai.setCfg(pt) : await kvW('jitai_cfg', nx);
  };
  const resetJitai = async () => {
    if (!can(P.WO)) return;
    st.jMem.val = {};
    jitai?.reset ? await jitai.reset() : await kvW('jitai_state', '{}');
    ui.toast('Learned reminder timings reset');
  };
  const toggleNCh = async (k, on) => {
    if (!can(P.WO)) return;
    if (k === 'web' && on && globalThis.Notification?.permission === 'default' && (await Notification.requestPermission().catch(() => 'denied')) !== 'granted') return ui.toast('Browser notifications denied');
    await saveNotif({ ch: { [k]: on ? 1 : 0 } });
  };

  const applyPersona = async (name, { silentGate = false, skipPatch = false } = {}) => {
    if (!PERSONAS[name]) return;
    const [pks, wids] = PERSONAS[name];
    const go = async () => {
      st.per.val = lastPer = name;
      for (const p of PACKS) await window.pocketPlug?.togglePack?.(p, isG() || (pks.includes(p) && hasCap(p === 'opt-in:social' && state.cohortId ? 'cohort:access' : p)));
      setPref('home_widgets', { order: wids, hidden: [] });
      if (!skipPatch) await profPatch({ persona: name }, 'manual');
      if (isG()) await seedGuest(db, name);
      ui.toast(`Applied ${name} preset${isG() ? ' (re-seeded 45d demo)' : ''}`);
    };
    if (!silentGate && !isG() && pks.includes('opt-in:pro-lab') && !hasCap('opt-in:pro-lab')) {
      setPref('home_widgets', { order: wids, hidden: [] });
      return gateCap('opt-in:pro-lab', { src: 'persona_power' }, go);
    }
    await go();
  };

  const loadCfg = async (reset = false) => {
    const m = Object.fromEntries((await Q(`SELECT k,v FROM kv_cfg WHERE k IN ('profile','pin_hash','photo_backup','notif_cfg','quiet_hours','jitai_cfg','jitai_state','nutri_cfg','auth_creds','auth_session','auth_tokens_enc')`)).map(r => [r.k, r.v]));
    const own = !isG() && st.role.val === 'owner', rawP = J(m.profile);
    const mp = rawP ? mergeProf(rawP) : mergeProf(reset ? null : unv(state.profile));
    if (rawP?.privacy?.photoBackup == null && m.photo_backup === '1') mp.privacy.photoBackup = true;
    const prev = lastPer;
    syncProf(mp);
    if (mp.persona) { st.per.val = mp.persona; if (prev === null) lastPer = mp.persona; }
    st.pin.val = own ? (m.pin_hash || '') : '';
    st.pBak.val = own && !!mp.privacy.photoBackup;
    encTok = own ? (m.auth_tokens_enc || '') : '';
    st.creds.val = own ? J(m.auth_creds, []) : [];
    st.aSess.val = own ? J(m.auth_session) : null;
    const rn = J(m.nutri_cfg, {});
    const nn = { ...DEF_NUTRI_CV, ...rn, zeroRetention: !rn.savePhoto, ...(own ? {} : { cvUrl: '', savePhoto: false, zeroRetention: true }) };
    st.nutri.val = nn;
    try { state.nutriCfg = nn; } catch {}
    st.mpCnt.val = own ? (+((await Q(`SELECT COUNT(*) AS n FROM vault_items WHERE kind='meal_photo'`))[0]?.n) || 0) : 0;
    state.notifCfg = m.notif_cfg ? { ...DEF_NOTIF, ...J(m.notif_cfg, {}) } : (state.notifCfg || { ...DEF_NOTIF });
    const nc = getNotif();
    state.quietHours = m.quiet_hours ? { ...DEF_QUIET, ...J(m.quiet_hours, {}) } : (state.quietHours || { ...DEF_QUIET, startM: nc.quiet[0], endM: nc.quiet[1], syncSleep: !!nc.autoSleep });
    st.jCfg.val = { ...DEF_JITAI, ...jitai?.cfg, ...J(m.jitai_cfg, {}) };
    st.jMem.val = { ...jitai?.state, ...J(m.jitai_state, {}) };
    await loadEntRoles();
    await syncAuth();
    if (!isG() && can(P.WO) && prev !== null && mp.persona && mp.persona !== prev && mp._meta?.persona?.src === 'passive') {
      await applyPersona(mp.persona, { silentGate: true, skipPatch: true });
    }
  };

  const checkEvo = async () => {
    if (evoBusy || isG() || !can(P.WO) || inW()) return;
    const cur = getProf().persona;
    if (!cur || cur === 'Power User' || !PERSONAS[cur]) return;
    evoBusy = true;
    try {
      const rows = await Q(`SELECT ts,kind FROM sessions WHERE kind IN ('cardio','strength','kine') AND src!='seed' ORDER BY ts ASC`);
      const now = Date.now(), sig = `${cur}:${rows.length}:${rows.at(-1)?.ts || 0}`;
      if (rows.length < 8 || sig === lastEvo || now - +(rows[0].ts || now) < 30 * 864e5) return;
      lastEvo = sig;
      const rec = rows.filter(r => +(r.ts || 0) >= now - 30 * 864e5), tot = rec.length;
      if (tot < 6) return;
      const cnt = { cardio: 0, strength: 0, kine: 0 };
      for (const r of rec) cnt[r.kind]++;
      let sug = null, pct = 0;
      const hyb = cnt.cardio / tot >= 0.25 && cnt.strength / tot >= 0.25;
      if (cur === 'Runner' && (cnt.strength + cnt.kine) / tot > 0.35) {
        pct = Math.round(((cnt.strength + cnt.kine) / tot) * 100);
        sug = hyb ? 'Power User' : cnt.strength >= cnt.kine ? 'Strength Lifter' : 'Holistic Health';
      } else if (cur === 'Strength Lifter' && (cnt.cardio + cnt.kine) / tot > 0.35) {
        pct = Math.round(((cnt.cardio + cnt.kine) / tot) * 100);
        sug = hyb ? 'Power User' : cnt.cardio >= cnt.kine ? 'Runner' : 'Holistic Health';
      } else if (cur === 'Holistic Health') {
        if (cnt.cardio / tot > 0.55) { sug = 'Runner'; pct = Math.round((cnt.cardio / tot) * 100); }
        else if (cnt.strength / tot > 0.55) { sug = 'Strength Lifter'; pct = Math.round((cnt.strength / tot) * 100); }
        else if (hyb && cnt.kine / tot < 0.2) { sug = 'Power User'; pct = Math.round(((cnt.cardio + cnt.strength) / tot) * 100); }
      }
      if (sug && sug !== cur) profile?.propose?.('persona', sug, `${pct}% of your last 30d sessions fall outside ${cur} — switch preset to ${sug}?`, 3);
    } finally { evoBusy = false; }
  };

  const loadPhotos = async () => {
    if (!st.unl.val || isG() || !can(P.VS)) return;
    const rows = await Q(`SELECT id,ts,hash,meta FROM vault_items WHERE kind='photo' ORDER BY ts DESC`), list = [];
    for (const r of rows) {
      let src = pUrls.get(r.hash);
      if (!src) { const f = await assets.get(r.hash).catch(() => null); if (f) pUrls.set(r.hash, src = URL.createObjectURL(f)); }
      list.push({ ...r, src, meta: J(r.meta, {}) });
    }
    st.photos.val = list;
    if (!st.cmpA.val && list[0]) st.cmpA.val = list[0].id;
    if (!st.cmpB.val && list[1]) st.cmpB.val = list[1].id;
  };

  const uploadPhoto = async file => {
    if (!file || isG() || !can(P.VS)) return;
    const bmp = await createImageBitmap(file), cv = new OffscreenCanvas(bmp.width, bmp.height);
    cv.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
    const hash = await assets.put(await cv.convertToBlob({ type: 'image/webp', quality: 0.82 }));
    await db.exec(`INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`, [crypto.randomUUID(), 'photo', Date.now(), hash, JSON.stringify({ day: iso() })], ['vault_items']);
    await Promise.all([loadPhotos(), refQuota()]);
    ui.toast('Photo saved (EXIF stripped)');
  };

  const resetPin = async () => {
    if (isG() || !can(P.VS) || !confirm('Resetting a forgotten PIN permanently deletes all encrypted progress photos. Continue?')) return;
    for (const r of await Q(`SELECT hash FROM vault_items WHERE kind='photo'`)) if (r.hash) await assets.del(r.hash);
    await db.batch([[`DELETE FROM vault_items WHERE kind='photo'`, []], [`DELETE FROM kv_cfg WHERE k='pin_hash'`, []]], ['vault_items', 'kv_cfg']);
    st.pin.val = ''; lockVault(); await refQuota(); ui.toast('PIN reset and photos purged');
  };

  const discTables = async () => (await db.query(`SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`))
    .filter(r => /^[a-zA-Z_]\w*$/.test(r.name)).sort((a, b) => /\bREFERENCES\b/i.test(a.sql) - /\bREFERENCES\b/i.test(b.sql));

  const exportBackup = async () => {
    if (!can(P.WO) && !isG()) return ui.toast('Full archive export requires owner access');
    const dump = { v: 1, ts: Date.now(), tables: {}, manifest: { photosIncluded: st.pBak.val, visionMealMode: getNutri().cvMode } };
    for (const { name } of await discTables()) {
      const rs = await db.query(`SELECT * FROM ${name}`);
      dump.tables[name] = name === 'kv_cfg' ? rs.filter(r => !SEC_K.has(r.k)) : name === 'vault_items' && !can(P.VS) ? rs.filter(r => !isPhotoK(r.kind)) : rs;
    }
    const es = [{ name: 'db.json', data: enc.encode(JSON.stringify(dump)) }];
    for (const r of (dump.tables.vault_items || []).filter(x => x.hash && (!isPhotoK(x.kind) || (st.pBak.val && can(P.VS))))) {
      const b = await assets.get(r.hash).catch(() => null);
      if (b) es.push({ name: `assets/${r.hash}`, data: new Uint8Array(await b.arrayBuffer()) });
    }
    dl(zipStore(es), `pocket-backup-${iso()}.zip`);
    ui.toast(`Backup exported (${es.length - 1} assets)`);
  };

  const exportSnap = async () => {
    if (isG()) return ui.toast('snap.sqlite requires a live paired companion');
    if (!can(P.VS)) return ui.toast('Raw SQLite snapshot requires owner access');
    try {
      const raw = await mesh.rpc('db', 'exportSnap', []);
      dl(raw instanceof Blob ? raw : new Blob(Array.isArray(raw) ? raw : [raw], { type: 'application/x-sqlite3' }), `snap-${iso()}.sqlite`);
    } catch { ui.toast('Companion offline for snap.sqlite'); }
  };

  const restoreBackup = async file => {
    if (!file) return;
    if (!can(P.WO)) return ui.toast('Restore blocked in delegated read/plan view');
    const u8 = new Uint8Array(await file.arrayBuffer());
    let dump;
    if (u8[0] === 80 && u8[1] === 75) {
      const fm = unzipStore(u8); dump = J(dec.decode(fm['db.json']));
      for (const [k, v] of Object.entries(fm)) if (k.startsWith('assets/')) await assets.put(new Blob([v]));
    } else dump = J(dec.decode(u8));
    const sc = await discTables(), ord = sc.map(s => s.name), idT = new Set(sc.filter(s => /\bid\s+TEXT\s+PRIMARY\s+KEY/i.test(s.sql)).map(s => s.name));
    const stmts = [], touched = [];
    for (const t of [...ord, ...Object.keys(dump.tables || {}).filter(x => !ord.includes(x))]) {
      const rows = dump.tables?.[t];
      if (!/^[a-zA-Z_]\w*$/.test(t) || !rows?.length) continue;
      touched.push(t);
      for (const r of rows) {
        if (t === 'kv_cfg' && SEC_K.has(r.k)) continue;
        const row = idT.has(t) && !r.id ? { ...r, id: crypto.randomUUID() } : r;
        const cs = Object.keys(row).filter(c => /^[a-zA-Z_]\w*$/.test(c));
        stmts.push([`INSERT OR IGNORE INTO ${t}(${cs}) VALUES(${cs.map(() => '?')})`, cs.map(c => row[c])]);
      }
    }
    if (stmts.length) await db.batch(stmts, touched);
    events.emit('backup:restored', { tables: touched, rows: stmts.length });
    await Promise.all([loadCfg(), refQuota()]);
    ui.toast(`Restored ${stmts.length} rows`);
  };

  const buildClinician = async days => {
    if (!can(P.RB | P.RS)) throw Error('Insufficient permissions for summary');
    const now = Date.now(), cutTs = now - days * 864e5, cutD = iso(cutTs), td = iso(now);
    const [bio, sess, schR, cfgR] = await Promise.all([
      Q(`SELECT day,kind,key,val,meta FROM daily_bio WHERE day>=? ORDER BY day ASC`, [cutD]),
      Q(`SELECT day,sport,kind,dur_s,srpe,trimp,metrics FROM sessions WHERE ts>=? AND kind!='ckpt' ORDER BY ts DESC`, [cutTs]),
      Q(`SELECT day,kind,spec FROM schedule WHERE kind IN ('race','taper') AND day>=? ORDER BY day ASC`, [td]),
      Q(`SELECT k,v FROM kv_cfg WHERE k IN ('energy_cfg','nutri_cfg')`)
    ]);
    const avg = a => a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : '—';
    const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
    const dMs = d => Date.parse(`${d}T00:00:00Z`), dLoad = new Map();
    for (const s of sess) dLoad.set(s.day, (dLoad.get(s.day) || 0) + (s.srpe || s.trimp || (s.dur_s || 0) / 60));
    let ew7 = 0, ew28 = 0;
    for (let i = days - 1; i >= 0; i--) { const v = dLoad.get(iso(now - i * 864e5)) || 0; ew7 += (2 / 8) * (v - ew7); ew28 += (2 / 29) * (v - ew28); }
    const wkLoad = [...dLoad].filter(([d]) => d >= iso(now - 7 * 864e5)).reduce((a, [, v]) => a + v, 0);
    const cm = Object.fromEntries(cfgR.map(r => [r.k, J(r.v)])), eC = cm.energy_cfg, nC = cm.nutri_cfg, et = unv(state.energyTarget);
    const [c14, c7, c14x, c20] = [13, 6, 14, 20].map(k => iso(now - k * 864e5));
    const bR = bio.filter(b => b.kind === 'body' && b.key === 'weight' && b.val != null), lastB = bR.at(-1);
    const fAll = bio.filter(b => b.kind === 'intake' && b.key === 'food' && b.val != null).map(r => {
      const mt = J(r.meta, {});
      return { day: r.day, kcal: +r.val || 0, p: +mt.p || 0, c: +mt.c || 0, f: +mt.f || 0, fib: +(mt.fiber ?? mt.fib) || 0, ok: mt.is_complete_day === true };
    });
    const f14 = fAll.filter(r => r.day >= c14), ok14 = f14.filter(r => r.ok);
    const mAll = bio.filter(b => b.kind === 'meal' && b.val != null).map(r => {
      const mt = J(r.meta, {});
      return { day: r.day, kcal: +r.val || 0, tot: mt.tot || {}, src: mt.origin || mt.src || '', alg: Array.isArray(mt.alg) ? mt.alg : [] };
    });
    const fl14 = bio.filter(b => b.kind === 'intake' && b.key === 'fluid' && b.val != null && b.day >= c14).map(r => +r.val || 0);
    const nu14 = bio.filter(b => b.kind === 'nutrition' && b.val != null && b.day >= c14).map(r => ({ day: r.day, key: r.key, kcal: +r.val || 0, ...J(r.meta, {}) }));

    let nutrH = '';
    if (eC || et || f14.length || fl14.length || nC || nu14.length || mAll.length) {
      const lbm = J(lastB?.meta, {}), bfOk = +lbm.bf > 0 && VALID_BF.has(lbm.bfSrc);
      const mLbl = (et?.bmrModel || (bfOk ? 'KM' : 'MSJ')) === 'KM' ? `Katch-McArdle (${esc(lbm.bfSrc || 'validated')})` : `Mifflin-St Jeor${lbm.bfSrc ? ` (${esc(lbm.bfSrc)} gated)` : ''}`;
      const pMs = /^\d{4}-\d{2}-\d{2}$/.test(eC?.phaseStart || '') ? dMs(eC.phaseStart) : null;
      const bufD = pMs != null ? iso(pMs + 7 * 864e5) : '', dip = pMs != null ? Math.max(1, Math.floor((dMs(td) - pMs) / 864e5) + 1) : null;
      const okP = bufD ? ok14.filter(r => r.day >= bufD) : ok14, wP = bR.filter(r => !bufD || r.day >= bufD);
      const w1 = wP.filter(r => r.day >= (bufD > c14 ? bufD : c14) && r.day < c7).map(r => +r.val);
      const w2 = wP.filter(r => r.day >= c7 && r.day <= td).map(r => +r.val);
      const wPr = wP.filter(r => r.day >= (bufD > c20 ? bufD : c20) && r.day <= c14x).map(r => +r.val);
      const u14 = wPr.length >= 3, wS = med(u14 ? wPr : w1), wE = med(w2);
      let obs = 'Insufficient post-buffer data';
      if (dip != null && dip < 21) obs = `Stabilizing (Day ${dip}/21; Days 1–7 excluded)`;
      else if (okP.length >= 11 && w1.length >= 3 && w2.length >= 3 && wS != null && wE != null) {
        const eA = okP.reduce((s, r) => s + r.kcal, 0) / okP.length, sp = u14 ? 14 : 7, dw = wE - wS;
        obs = `~${Math.round(eA - (dw * 7700) / sp)} kcal/d (${sp}d Δ${dw >= 0 ? '+' : ''}${dw.toFixed(2)} kg, avg in ${Math.round(eA)} kcal)`;
      }
      let { kcal: kT, p: pT, f: fT, c: cT, fiber: fiT, fluidMl: flT, tdee: tdV } = et || {};
      tdV ??= eC?.tdee;
      if ((kT == null || pT == null) && eC && lastB?.val > 0 && eC.hCm > 0 && eC.age > 0) {
        const w = +lastB.val, bmr = bfOk ? 370 + 21.6 * w * (1 - +lbm.bf / 100) : 10 * w + 6.25 * eC.hCm - 5 * eC.age + (eC.sex === 'm' ? 5 : -161);
        tdV = eC.tdeeMode === 'adaptive' && eC.tdee ? eC.tdee : Math.round(bmr * Math.min(1.725, Math.max(1.2, eC.actFactor || 1.55)));
        const flr = Math.max(eC.sex === 'f' ? 1200 : 1500, bmr);
        kT = Math.round(eC.goal === 'fat_loss' ? Math.max(flr, tdV - Math.min(11 * w, Math.max(2.75 * w, tdV * Math.min(0.25, Math.max(0.1, Math.abs(eC.goalPct || 0.15))))))
          : eC.goal === 'lean_gain' ? tdV + Math.min(5.5 * w, Math.max(2.75 * w, tdV * Math.min(0.15, Math.max(0.05, eC.goalPct || 0.1))))
          : eC.goal === 'recomp' ? Math.max(flr, tdV * (1 - Math.min(0.05, Math.abs(eC.goalPct || 0.03)))) : tdV);
        const hM = eC.hCm / 100, wR = w / (hM * hM) >= 30 ? (eC.targetW || 25 * hM * hM) : w;
        pT = Math.round(((eC.goal === 'fat_loss' || eC.goal === 'recomp') && eC.modality !== 'sedentary' ? 2 : eC.modality === 'strength' || eC.goal === 'lean_gain' ? 1.8 : eC.modality === 'endurance' ? 1.6 : 1.1) * wR);
        fT = Math.round(Math.max(0.65 * wR, (kT * 0.2) / 9, (kT * ({ keto: 0.68, low_carb: 0.45 }[eC.dietPref] || 0.3)) / 9));
        cT = Math.round(Math.max(0, (kT - 4 * pT - 9 * fT) / 4));
        fiT = Math.round(Math.min(45, Math.max(22, kT * 0.014)));
        flT = Math.round(Math.min(32 * wR, 3500));
      }
      const byDM = new Map();
      for (const m of mAll) {
        const a = byDM.get(m.day) || { kcal: 0, p: 0, c: 0, f: 0, fib: 0 };
        a.kcal += m.kcal; a.p += +m.tot.p || 0; a.c += +m.tot.c || 0; a.f += +m.tot.f || 0; a.fib += +(m.tot.fib ?? m.tot.fiber) || 0;
        byDM.set(m.day, a);
      }
      const byDI = new Map(fAll.map(r => [r.day, r]));
      const lRows = [...new Set([...fAll.filter(r => r.ok).map(r => r.day), ...[...byDM.keys()].filter(d => !byDI.has(d))])].map(d => byDI.get(d) || byDM.get(d)).filter(Boolean);
      const avgL = k => lRows.length ? lRows.reduce((a, r) => a + (+r[k] || 0), 0) / lRows.length : 0;
      const lK = avgL('kcal'), lP = avgL('p'), lC = avgL('c'), lF = avgL('f'), mK = lP * 4 + lC * 4 + lF * 9;
      const visN = mAll.filter(m => m.src === 'vision_confirmed').length, algN = mAll.filter(m => m.alg.length > 0).length;
      const inParts = [
        lRows.length ? `Avg ${Math.round(lK)} kcal/d (${lRows.length}d)` : '—',
        lRows.length && lastB?.val > 0 && `${(lP / +lastB.val).toFixed(2)} g/kg P`,
        lRows.length && mK > 0 && `Split ${Math.round(lP * 400 / mK)}P/${Math.round(lC * 400 / mK)}C/${Math.round(lF * 900 / mK)}F`,
        visN && `${visN} vision-confirmed (USDA/EFSA)`,
        algN && `${algN} w/ allergen flag${algN === 1 ? '' : 's'}`
      ].filter(Boolean);
      const cvRow = nC ? `<tr><th>Vision Meal Capture</th><td>${esc(`${nC.cvMode === 'zero-retention' ? 'Zero-retention remote' : 'On-device local'} · Photos: ${nC.savePhoto ? 'Saved (EXIF-stripped OPFS)' : 'Zero-retention (Off)'}`)}</td></tr>` : '';
      let pRow = '';
      if (nC || nu14.length) {
        const pS = nu14.filter(r => r.key === 'plan'), src = pS.length ? pS : nu14;
        let adhs = src.map(r => +r.adherence).filter(Number.isFinite);
        if (!adhs.length && src.length && ok14.length) {
          const byD = new Map(ok14.map(r => [r.day, r.kcal]));
          adhs = src.filter(r => byD.has(r.day) && r.kcal > 0).map(r => Math.max(0, Math.round(100 - Math.abs(byD.get(r.day) - r.kcal) / r.kcal * 100)));
        }
        const cur = src.at(-1)?.currency || nC?.currency || 'USD', wkSp = src.filter(r => r.day >= c7).reduce((a, r) => a + (+r.spend || 0), 0);
        const bk = src.length ? +src.at(-1).bankedDelta : 0, ds = nC?.dMask ? DIETS.filter((_, i) => nC.dMask & (1 << i)) : [];
        const alArr = Array.isArray(nC?.allergens) ? nC.allergens.filter(Boolean) : [], ac = nC?.aMask ? pop(nC.aMask) : 0;
        const algLbl = alArr.length ? `${alArr.length} allergen${alArr.length === 1 ? '' : 's'} excluded (${alArr.join(', ')})` : ac ? `${ac} allergen${ac === 1 ? '' : 's'} excluded` : '';
        const pts = [
          adhs.length && `14d adherence ${Math.round(adhs.reduce((a, b) => a + b, 0) / adhs.length)}% (${adhs.length}d)`,
          (wkSp > 0 || nC?.budget) && `7d spend ${fmtC(wkSp, cur)}${nC?.budget ? ` / ${fmtC(nC.budget, cur)} budget` : ''}`,
          Number.isFinite(bk) && bk !== 0 && `calorie bank ${bk > 0 ? '+' : ''}${Math.round(bk)} kcal`,
          (ds.length || algLbl) && `${ds.join(', ') || 'Standard'}${algLbl ? ` · ${algLbl}` : ''}`,
          nC?.variety != null && (nC.variety < 0.7 ? 'Batch-prep mode' : 'High-variety mode')
        ].filter(Boolean);
        pRow = `<tr><th>Meal Plan &amp; Adherence</th><td>${esc(pts.join(' · ') || 'Configured')}</td></tr>`;
      }
      nutrH = `<h2>Nutrition &amp; Energy Balance</h2><div class="grid">
<div class="box"><b>TDEE (${eC?.tdeeMode === 'adaptive' ? 'Adaptive' : 'Bootstrap'})</b><br>${tdV ?? '—'} kcal/d · ${eC?.goal ? `${esc(eC.goal.replace('_', ' '))}${dip != null ? ` · Day ${dip}` : ''}` : '—'}${esc(eC?.pendingCheckIn?.delta != null ? ` · Pending: ${eC.pendingCheckIn.delta >= 0 ? '+' : ''}${eC.pendingCheckIn.delta} kcal` : '')}</div>
<div class="box"><b>BMR Model</b><br>${mLbl}</div>
<div class="box"><b>14d Food Completeness</b><br>${ok14.length}/14 complete · avg ${ok14.length ? `${Math.round(ok14.reduce((a, r) => a + r.kcal, 0) / ok14.length)} kcal/d` : '—'}</div>
<div class="box"><b>14d Adaptive Trend</b><br>${esc(obs)}</div>
</div><table><tbody>
<tr><th>Macro &amp; Fiber Targets</th><td>${esc(kT != null ? `${kT} kcal · P ${pT}g / F ${fT}g / C ${cT}g · Fiber ${fiT}g` : 'Not configured')}</td></tr>
<tr><th>Logged Intake &amp; Split</th><td>${esc(inParts.join(' · '))}</td></tr>
${cvRow}
${pRow}
<tr><th>Hydration Target</th><td>${esc(flT != null ? `${flT} ml/d Direct Fluid / Beverage Target (${et?.fluidMl != null ? 'incl. schedule/weather; ' : 'base; '}excludes ~20% water from food)` : '—')} · 14d logged avg: ${esc(fl14.length ? `${Math.round(fl14.reduce((a, b) => a + b, 0) / fl14.length)} ml/d` : '—')}</td></tr>
<tr><th>Anti-Double-Count Policy</th><td>Wearable active kcal excluded from TDEE multiplier</td></tr>
</tbody></table>`;
    }

    const ms = [];
    for (const r of schR) {
      const sp = J(r.spec, {});
      if (sp.status === 'skipped' || sp.status === 'done') continue;
      const t = sp.title || (r.kind === 'race' ? 'Target Race' : 'Taper');
      const prev = sp.blockId && ms.find(m => m.kind === r.kind && m.blockId === sp.blockId && m.title === t);
      prev ? (prev.end = r.day) : ms.push({ start: r.day, end: r.day, kind: r.kind, title: t, blockId: sp.blockId || '' });
    }
    const msH = ms.length ? `<h2>Upcoming Race &amp; Taper Milestones</h2><table><thead><tr><th>Date</th><th>Type</th><th>Milestone</th></tr></thead><tbody>${ms.map(m => `<tr><td>${esc(m.start)}${m.end !== m.start ? ` – ${esc(m.end)}` : ''}</td><td>${esc(m.kind)}</td><td>${esc(m.title)}</td></tr>`).join('')}</tbody></table>` : '';
    const rowsH = sess.slice(0, 60).map(s => `<tr><td>${esc(s.day)}</td><td>${esc(s.sport || s.kind)}</td><td>${Math.round((s.dur_s || 0) / 60)}m</td><td>${(s.srpe || s.trimp || 0).toFixed(0)}</td></tr>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Clinician Summary (${days}d)</title><style>
body{font:13px/1.5 system-ui,sans-serif;max-width:760px;margin:24px auto;color:#111}
h2{font-size:14px;margin:16px 0 4px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0}.box{border:1px solid #ccc;border-radius:8px;padding:10px}
table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border-bottom:1px solid #ddd;padding:6px;text-align:left}
@media print{body{margin:0;max-width:none}.box{break-inside:avoid}}
</style></head><body><h1>Athlete Health & Load Summary (${days} Days)</h1>
<p>Generated ${td} · Read-only local export${isG() ? ' (Guest Preview)' : st.role.val !== 'owner' ? ` (${esc(st.role.val)})` : ''}</p>
<div class="grid">
<div class="box"><b>HRV / RHR</b><br>${avg(bio.filter(b => b.kind === 'hrv' && b.val != null).map(b => Math.exp(b.val)))} ms · ${avg(bio.filter(b => b.kind === 'rhr' && b.val != null).map(b => b.val))} bpm</div>
<div class="box"><b>Sleep / SCS</b><br>${avg(bio.filter(b => b.kind === 'sleep' && b.val != null).map(b => b.val / 60))} h · SCS ${state.sleepScs?.scs ?? '—'}</div>
<div class="box"><b>7d Load</b><br>${wkLoad.toFixed(0)} AU</div>
<div class="box"><b>EWMA 7d / 28d</b><br>${ew7.toFixed(1)} / ${ew28.toFixed(1)}</div>
</div><table><thead><tr><th>Date</th><th>Modality</th><th>Duration</th><th>Load</th></tr></thead><tbody>${rowsH || '<tr><td colspan="4">No sessions in range</td></tr>'}</tbody></table>${nutrH}${msH}</body></html>`;
  };

  const exportClinician = async (pdf = false) => {
    try {
      const html = await buildClinician(st.sDays.val);
      if (!pdf) return dl(new Blob([html], { type: 'text/html' }), `clinician-summary-${st.sDays.val}d.html`);
      const f = h.iframe({ style: 'position:fixed;width:0;height:0;border:0', srcdoc: html });
      f.onload = () => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 2e3); };
      document.body.append(f);
    } catch (e) { ui.toast(e?.message || 'Unable to export summary'); }
  };

  const togglePack = p => caps.has(p) ? window.pocketPlug?.togglePack?.(p, false)
    : isG() || p === 'opt-in:nutrition' ? window.pocketPlug?.togglePack?.(p, true)
    : gateCap(p === 'opt-in:social' && state.cohortId ? 'cohort:access' : p, { src: 'vault_pack' }, () => window.pocketPlug?.togglePack?.(p, true));

  const openPair = () => {
    if (!can(P.VS)) return ui.toast('Pairing requires owner vault');
    const rI = h.input({ placeholder: 'Room ID', value: state.roomId || '' }), pI = h.input({ type: 'password', placeholder: 'Room password', value: '' });
    closeDlg('pair');
    dlg.pair = ui.modal(h.div(G(10, 'min-width:260px'), h.h3({ style: 'margin:0' }, 'Pair Companion Phone'), rI, pI,
      h.div(F(6, 'justify-content:flex-end'), B('Cancel', () => closeDlg('pair')), B('Pair Now', async () => {
        if (isG()) await exitGuest(false);
        state.roomId = localStorage.pk_room = rI.value.trim(); state.roomPass = localStorage.pk_pass = pI.value;
        events.emit('mesh:reconnect'); closeDlg('pair'); ui.toast('Connecting to companion room');
      }))
    ));
  };

  const openDay0 = (force = false) => {
    if (!force && (isG() || st.role.val !== 'owner' || !can(P.WO) || getProf().persona)) return;
    if (!isG() && !can(P.WO)) return ui.toast('Read-only delegated view');
    const cur = getProf();
    st.d0S.val = 1; st.d0P.val = cur.persona && PERSONAS[cur.persona] ? cur.persona : defPer();
    st.d0U.val = cur.units || 'metric'; st.d0B.val = cur.bio?.birthYear ? String(cur.bio.birthYear) : ''; st.d0E.val = 'Home DB/KB';
    closeDlg('d0');

    const syncW = async () => {
      if (st.d0Sy.val) return;
      st.d0Sy.val = true;
      try {
        if (typeof state.wearableSync === 'function') { await state.wearableSync({ days: 60, backfill: true }); ui.toast('Wearable synced & baseline hydrated'); }
        else if (state.phoneId) { events.emit('wearable:sync-req', { days: 60, backfill: true }); ui.toast('60-day wearable backfill started'); }
        else ui.toast('Pair companion phone in Vault to sync wearables');
      } catch { ui.toast('Wearable sync unavailable'); } finally { st.d0Sy.val = false; }
    };
    const finish = async (opt = false) => {
      const up = { persona: st.d0P.val, units: st.d0U.val };
      let dMax = null;
      if (opt) {
        if (EQ_PRE[st.d0E.val]) up['train.equip'] = EQ_PRE[st.d0E.val];
        const by = +st.d0B.val;
        if (st.d0B.val.trim() && Number.isFinite(by) && by >= 1920 && by <= 2015) {
          up['bio.birthYear'] = Math.round(by);
          const pn = getProf();
          if (pn.hr.max == null || pn._meta?.['hr.max']?.src === 'default') dMax = tanaka(Math.round(by));
        }
      }
      await profPatch(up, 'day0');
      if (dMax != null) await profPatch({ 'hr.max': dMax, 'hr.model': 'tanaka' }, 'default');
      await applyPersona(st.d0P.val, { silentGate: true, skipPatch: true });
      closeDlg('d0');
    };
    const pick = (v, k, lbl, pad = '') => B(lbl, () => (v.val = k), { 'data-on': () => v.val === k, style: () => `${pad}border:1px solid ${v.val === k ? '#2563eb' : '#8885'}` });

    dlg.d0 = ui.modal(h.div(G(12, 'max-width:440px'), () => st.d0S.val === 1
      ? h.div(G(10),
        h.div(F(8, 'justify-content:space-between'), h.h3({ style: 'margin:0' }, 'Quick Setup (1/2)'), B('Not Now', () => closeDlg('d0'))),
        h.small('Pick your focus to personalize Home widgets and defaults. Takes under 20 seconds.'),
        h.div(G(6, 'grid-template-columns:repeat(2,1fr)'), ...Object.keys(PERSONAS).map(k => pick(st.d0P, k, k, 'padding:10px;'))),
        h.div(F(6), h.small('Units:'), pick(st.d0U, 'metric', 'Metric (kg/km)'), pick(st.d0U, 'imperial', 'Imperial (lb/mi)')),
        B(() => st.d0Sy.val ? 'Syncing Wearable...' : 'Connect Wearable (Optional 60d Backfill)', syncW, { disabled: () => st.d0Sy.val }),
        h.div(F(6, 'justify-content:flex-end'), B('Next', () => (st.d0S.val = 2)))
      )
      : h.div(G(10),
        h.h3({ style: 'margin:0' }, 'Optional Baseline (2/2)'),
        h.small('Skip anything now — we only prompt later when a tool actually needs it.'),
        h.label(G(4),
          h.small(() => { const m = st.d0B.val.trim() ? tanaka(st.d0B.val) : null; return `Birth Year${m ? ` · Est. Max HR ${m} bpm (Tanaka)` : ''}`; }),
          h.input({ type: 'number', min: 1920, max: 2015, placeholder: 'e.g. 1992', value: st.d0B.val, oninput: e => (st.d0B.val = e.target.value) })
        ),
        h.div(G(4), h.small('Equipment Preset'), h.div(F(6), ...Object.keys(EQ_PRE).map(k => pick(st.d0E, k, k)))),
        h.div(F(6, 'justify-content:space-between'), B('Back', () => (st.d0S.val = 1)), h.div(F(6), B('Skip & Start', () => finish(false)), B('Finish', () => finish(true))))
      )
    ));
  };

  const renderProf = () => h.details({ class: 'pk-card' }, h.summary(h.b('Master Profile')), () => {
    const p = getProf(), ro = !isG() && !can(P.WO);
    const fld = (l, pt, el) => h.div(G(3), h.div(F(6, 'justify-content:space-between;flex-wrap:nowrap'), h.small(l), provBadge(p, pt)), el);
    const numF = (l, pt, min, max, opt = {}, af) => fld(l, pt, h.input({
      type: 'number', min, max, value: getP(p, pt) ?? opt.def ?? '', ...opt,
      onchange: async e => {
        const s = e.target.value.trim();
        if (!s) return profPatch({ [pt]: null }, 'manual');
        const n = +s;
        if (!Number.isFinite(n) || n < min || n > max) return ui.toast(`Invalid value for ${pt}`);
        await profPatch({ [pt]: n }, 'manual');
        if (af) await af(n);
      }
    }));
    const selF = (l, pt, opts, fn) => fld(l, pt, h.select({ onchange: e => fn ? fn(e.target.value) : profPatch({ [pt]: e.target.value || null }, 'manual') },
      ...opts.map(([v, t]) => h.option({ value: v, selected: (getP(p, pt) ?? '') === v }, t))
    ));
    const chips = (l, pt, opts, col, none) => {
      const a = Array.isArray(getP(p, pt)) ? getP(p, pt) : [];
      return fld(l, pt, h.div(F(4), ...opts.map(x => B(x, () => {
        const cur = Array.isArray(getP(getProf(), pt)) ? [...getP(getProf(), pt)] : [];
        const b = none ? cur.filter(y => y !== none) : cur;
        return profPatch({ [pt]: none && x === none ? (cur.includes(none) ? [] : [none]) : b.includes(x) ? b.filter(y => y !== x) : [...b, x] }, 'manual');
      }, { 'data-on': a.includes(x), style: `font-size:11px;padding:3px 7px;border:1px solid ${a.includes(x) ? col : '#8885'}` }))));
    };
    const chk = (l, pt) => h.label(h.input({ type: 'checkbox', checked: !!getP(p, pt), onchange: e => profPatch({ [pt]: e.target.checked }, 'manual') }), ` ${l}`);
    const g2 = { style: 'display:grid;grid-template-columns:repeat(2,minmax(120px,1fr));gap:8px' };
    const sec = t => h.small({ style: 'font-weight:600;opacity:0.85' }, t);

    return h.fieldset({ disabled: ro, style: 'border:0;padding:0;margin:8px 0 0;display:grid;gap:10px' },
      isG() ? h.small({ style: 'opacity:0.8' }, 'Editing ephemeral Guest Preview profile (resets on exit).') : null,
      h.div(g2,
        selF('Persona', 'persona', [['', 'Unset'], ...Object.keys(PERSONAS).map(k => [k, k])], v => v ? applyPersona(v) : profPatch({ persona: null }, 'manual')),
        selF('Units', 'units', [['metric', 'Metric (kg/km)'], ['imperial', 'Imperial (lb/mi)']], v => profPatch({ units: v }, 'manual'))
      ),
      sec('Biometrics'),
      h.div(g2,
        numF('Birth Year', 'bio.birthYear', 1920, 2015, { placeholder: '1992' }, async by => {
          const c = getProf(), mx = tanaka(by);
          if (mx != null && (c.hr.max == null || c._meta?.['hr.max']?.src === 'default')) await profPatch({ 'hr.max': mx, 'hr.model': 'tanaka' }, 'default');
        }),
        selF('Category (DOTS/Wilks)', 'bio.sex', [['', 'Unset'], ['f', 'Female'], ['m', 'Male'], ['x', 'Other / Skip']]),
        numF('Weight (kg)', 'bio.kg', 25, 300, { step: 0.1 }),
        numF('Height (cm)', 'bio.cm', 100, 250, { step: 1 })
      ),
      h.div(F(6, 'justify-content:space-between'), chk('Adjust readiness for menstrual cycle', 'bio.cycleTrack'), provBadge(p, 'bio.cycleTrack')),
      sec('Heart Rate & Zones'),
      h.div(g2,
        numF('Max HR (bpm)', 'hr.max', 110, 230), numF('Resting HR (bpm)', 'hr.rhr', 30, 110), numF('LTHR (bpm)', 'hr.lthr', 90, 215),
        selF('Zone Model', 'hr.model', ['tanaka', 'karvonen', 'lthr', 'custom'].map(x => [x, x]), v => profPatch({ 'hr.model': v }, 'manual'))
      ),
      fld('Custom Zone Caps (5 BPM values)', 'hr.zones', h.input({
        placeholder: 'e.g. 122, 141, 158, 173, 186', value: Array.isArray(p.hr.zones) ? p.hr.zones.join(', ') : '',
        onchange: e => {
          const r = e.target.value.trim();
          if (!r) return profPatch({ 'hr.zones': null }, 'manual');
          const ns = r.split(/[\s,]+/).map(Number).filter(n => Number.isFinite(n) && n >= 40 && n <= 230);
          return ns.length === 5 ? profPatch({ 'hr.zones': ns.sort((a, b) => a - b) }, 'manual') : ui.toast('Enter 5 BPM values or leave blank');
        }
      })),
      sec('Training Preferences'),
      h.div(g2,
        selF('Experience', 'train.exp', [['', 'Unset'], ['novice', 'Novice'], ['int', 'Intermediate'], ['adv', 'Advanced']]),
        selF('Split', 'train.split', ['full', 'upper_lower', 'ppl', 'custom'].map(x => [x, x]), v => profPatch({ 'train.split': v }, 'manual')),
        selF('Format', 'train.format', ['circuit', 'straight', 'superset', 'emom'].map(x => [x, x]), v => profPatch({ 'train.format': v }, 'manual')),
        selF('Coaching Tone', 'train.tone', ['calm', 'concise', 'direct', 'silent'].map(x => [x, x]), v => profPatch({ 'train.tone': v }, 'manual')),
        numF('Default Duration (min)', 'train.durMin', 5, 180, { def: 30 }), numF('Tempo BPM', 'train.tempoBpm', 40, 180, { def: 100 })
      ),
      chips('Equipment', 'train.equip', EQ_OPTS, '#2563eb'),
      chips('Active Limitations', 'train.injuries', INJ_OPTS, '#f59e0b', 'none'),
      h.div(F(6, 'justify-content:space-between'), chk('Strength calibration completed', 'train.calibrated'), provBadge(p, 'train.calibrated')),
      sec('Goals & Privacy'),
      h.div({ style: 'display:grid;grid-template-columns:repeat(3,minmax(90px,1fr));gap:8px' },
        numF('Daily Steps', 'goals.steps', 1000, 50000, { step: 500, def: 8000 }),
        numF('Sleep Goal (m)', 'goals.sleepMin', 240, 720, { step: 15, def: 480 }),
        fld('Target Wake', 'goals.wakeTargetMin', h.input({ type: 'time', value: p.goals.wakeTargetMin != null ? fmtM(p.goals.wakeTargetMin) : '', onchange: e => profPatch({ 'goals.wakeTargetMin': e.target.value ? parseM(e.target.value) : null }, 'manual') }))
      ),
      h.div(F(10), chk('Show step streak', 'goals.streak'), chk('Cohort PR proofs', 'privacy.cohortShare'), chk('Backup photos', 'privacy.photoBackup'), chk('Mute auto report', 'privacy.reportMute')),
      h.div(F(6, 'justify-content:flex-end'), B('Run Day-0 Setup', () => openDay0(true)))
    );
  });

  const perSel = (cur, fn) => h.select({ onchange: e => fn(e.target.value) }, ...Object.keys(PERSONAS).map(k => h.option({ value: k, selected: cur === k }, k)));

  const renderWelcome = () => h.div(() => config?.guest?.autoOfferUnpaired === false || state.phoneId || isG() || st.wDis.val || st.role.val !== 'owner'
    ? h.span({ style: 'display:none' })
    : h.div(C(8, 'border:1px solid #2563eb66'),
      h.div(F(8, 'justify-content:space-between'), h.b('Zero-Cloud Companion Unpaired'), B('Dismiss', () => (st.wDis.val = true))),
      h.small('Pair your encrypted companion phone or explore a live 45-day in-memory biometric & GPS sandbox with zero cloud traffic.'),
      h.div(F(6), perSel(st.per.val, v => (st.per.val = v)), B('Explore 45-Day Guest Preview', () => enterGuest(st.per.val)), B('Pair Companion Phone', openPair))
    ));

  const renderDrawer = () => {
    refQuota();
    const roV = isG() || !can(P.VS);
    const rIn = h.input({ placeholder: 'Room ID', value: roV ? '' : (state.roomId || '') });
    const pIn = h.input({ type: 'password', placeholder: 'Room password', value: roV ? '' : (state.roomPass || '') });
    const fIn = h.input({ type: 'file', accept: '.zip,.json', style: 'display:none', onchange: e => restoreBackup(e.target.files[0]) });

    return h.div(G(12),
      h.h3({ style: 'margin:0' }, 'Vault & Identity'),
      h.div(() => {
        const r = st.role.val, s = st.rSess.val;
        return isG() || r === 'owner' ? h.span({ style: 'display:none' }) : h.div({ class: 'pk-card', ...F(8, 'justify-content:space-between;border:1px solid #f59e0b88') },
          h.div(G(2), h.b(`Delegated Session: ${r.replace('_', ' ').toUpperCase()}`), h.small(`${r === 'coach' ? 'Read biometrics/sessions + write templates & schedules' : 'Strict read-only summary access'}${s?.exp ? ` · Expires ${iso(s.exp * 1e3)}` : ''}`)),
          B('Exit Delegated View', exitRole)
        );
      }),
      h.div(C(8), h.b('Guest Preview & Privacy Cloak'), () => !isG() && !can(P.VS) ? h.small('Guest Preview mode is managed by the vault owner.')
        : isG() ? h.div(G(6),
          h.small(`Active (${gVal()}) · Ephemeral :memory: SQLite · Live vault & photos cloaked`),
          h.div(F(6), perSel(gVal(), enterGuest), B('Blank Slate', clearSeed), !state.phoneId ? B('Claim & Pair', () => exitGuest(true)) : null, B('Exit Guest', () => exitGuest(false)))
        ) : h.div(G(6),
          h.small(state.phoneId ? 'Temporarily cloak your live vault, credentials, and progress photos behind a 45-day sandbox before handing your device to a coach or friend.' : 'Launch a 45-day multi-sport, AR(1) HRV/sleep, GPS PB, nutrition planner, and 12-muscle recovery sandbox in RAM.'),
          h.div(F(6), perSel(st.per.val, v => (st.per.val = v)), B(state.phoneId ? 'Guest Preview (Cloak My Vault)' : 'Explore 45-Day Guest Preview', () => enterGuest(st.per.val)))
        )),
      h.div(C(8), h.b('Plans, Licenses & Delegated Access (RBAC)'), () => {
        if (isG()) return h.small('Owner entitlements, offline pck1 licenses, and Coach/Clinician RBAC keys are cloaked during Guest Preview.');
        if (!can(P.VS)) return h.small('Billing, license keys, and role minting are restricted to the vault owner.');
        const t = st.tier.val, pm = st.pMeta.val, rs = st.rList.val.filter(r => !r.revoked);
        return h.div(G(8),
          h.small(`Active Tier: ${t.toUpperCase()}${pm.exp ? ` · Valid through ${iso(pm.exp * 1e3)}${pm.inGrace ? ' (Offline Grace)' : ''}` : ''}`),
          h.div(F(6), B(t === 'free' ? 'Upgrade / Compare Plans' : 'Manage Plans & License', () => openPaywall({ cap: t === 'pro' ? 'role:mint' : 'opt-in:pro-lab', src: 'vault_plans' })), B('Restore Purchases', () => restorePurchases())),
          h.div(F(6), h.small('Delegate:'), h.select({ onchange: e => (st.rDays.val = +e.target.value) }, ...[7, 30, 90].map(d => h.option({ value: d, selected: st.rDays.val === d }, `${d}d`))), B('+ Clinician Read-Only (Free)', () => mintRole('clinician_ro', st.rDays.val)), B('+ Coach Plan-Write', () => mintRole('coach', st.rDays.val))),
          rs.length ? h.div(G(4), ...rs.map(r => h.div(F(6, 'justify-content:space-between'), h.small(`${r.role} · exp ${r.exp ? iso(r.exp * 1e3) : '—'}`), B('Revoke', () => revokeRole(r.rid))))) : null
        );
      }),
      h.div(C(8), h.b('Identity, Passkeys & SSO'), () => {
        if (isG()) return h.small('Owner passkeys, OAuth sessions, and PRF vault keys are cloaked during Guest Preview.');
        if (!can(P.VS)) return h.small('Passkeys and OAuth credentials are restricted to the vault owner.');
        const s = st.aSess.val, cs = st.creds.val;
        return h.div(G(6),
          h.small(s ? `Signed in (${s.provider}): ${s.name}${s.email ? ` · ${s.email}` : ''}` : `Local guest · ${cs.length} passkey${cs.length === 1 ? '' : 's'}${st.aCaps.val['extension:prf'] ? ' · PRF ready' : ''}`),
          h.div(F(6), B('+ Add Passkey', regPasskey), cs.length ? B(st.unl.val ? 'Re-Verify Passkey' : 'Unlock Passkey', () => unlockPasskey('optional')) : null, B('Google SSO', () => startSso('google')), B('Apple SSO', () => startSso('apple')), s || st.unl.val ? B('Sign Out', signOut) : null),
          cs.length ? h.div(G(4), ...cs.map(c => h.div(F(6, 'justify-content:space-between'), h.small(`${c.label} (${iso(c.createdAt)})`), B('Revoke', () => revokePasskey(c.id))))) : null
        );
      }),
      renderProf(),
      h.div(C(6), h.b('Peer Mesh & Outbox'), () => isG() ? h.small('Trystero P2P transport and live IndexedDB outbox are suspended while Guest Preview is active.')
        : !can(P.VS) ? h.small('Mesh room credentials are restricted to the vault owner.')
        : h.div(G(6),
          h.div({ style: 'display:flex;gap:6px' }, rIn, pIn),
          h.div(F(6),
            B('Pair / Reconnect', () => { state.roomId = localStorage.pk_room = rIn.value.trim(); state.roomPass = localStorage.pk_pass = pI.value; events.emit('mesh:reconnect'); ui.toast('Reconnecting mesh'); }),
            st.prfRoom.val ? B('Derive Key from PRF', () => { pIn.value = state.roomPass = localStorage.pk_pass = prfSec; events.emit('mesh:reconnect'); ui.toast('Room key derived from Passkey PRF'); }) : null,
            B(() => `Flush Outbox${state.deadLetters ? ` (${state.deadLetters} dead)` : ''}`, () => mesh.flush(true))
          )
        )),
      h.div(C(6), h.b('Theme & OPFS Storage'),
        h.div(F(6), ...['light dark', 'light', 'dark'].map(t => B(t === 'light dark' ? 'System' : t, () => { state.uiTheme = t; setPref('ui_theme', t); }, { 'data-on': () => (state.uiTheme || 'light dark') === t }))),
        () => {
          const q = st.quota.val, tot = Math.max(q.quota || 1, q.sqliteBytes + q.mediaBytes, 1), sP = Math.min(100, q.sqliteBytes / tot * 100), mP = Math.min(100 - sP, q.mediaBytes / tot * 100);
          return h.div(h.small(`SQLite: ${fmtMB(q.sqliteBytes)} · Media: ${fmtMB(q.mediaBytes)} / ${fmtMB(q.quota)}`), h.div({ style: 'height:8px;background:#8883;border-radius:4px;overflow:hidden;display:flex;margin-top:4px' }, h.div({ style: `width:${sP}%;background:#2563eb` }), h.div({ style: `width:${mP}%;background:#10b981` })));
        }
      ),
      h.details({ class: 'pk-card' }, h.summary(h.b('Vision Meal Capture')), () => {
        const n = getNutri(), ro = !isG() && !can(P.WO);
        return h.fieldset({ disabled: ro, style: 'border:0;padding:0;margin:8px 0 0;display:grid;gap:8px' },
          h.label(F(6), h.small('Vision Meal Mode'),
            h.select({ onchange: e => saveNutri({ cvMode: e.target.value }) },
              h.option({ value: 'on-device', selected: n.cvMode !== 'zero-retention' }, 'On-Device (Local Worker)'),
              h.option({ value: 'zero-retention', selected: n.cvMode === 'zero-retention' }, 'Zero-Retention (Remote)')
            )
          ),
          n.cvMode === 'zero-retention'
            ? (isG() ? h.small('Remote endpoint configuration is disabled during Guest Preview.')
              : !can(P.VS) ? h.small('Remote vision endpoint URL is restricted to the vault owner.')
              : h.input({ type: 'url', placeholder: 'Zero-retention vision endpoint (https://...)', value: roV ? '' : (n.cvUrl || ''), onchange: e => saveNutri({ cvUrl: e.target.value.trim() }) }))
            : null,
          h.div(F(8, 'justify-content:space-between'),
            h.label(h.input({ type: 'checkbox', disabled: roV, checked: !!n.savePhoto, onchange: e => saveNutri({ savePhoto: e.target.checked }) }),
              ` Save Meal Photos (${n.savePhoto ? 'On — EXIF-stripped OPFS' : 'Off — Zero-Retention'})`),
            !roV && st.mpCnt.val > 0 ? B(`Purge (${st.mpCnt.val})`, purgeMealPhotos) : null
          ),
          h.div(G(4),
            h.small('Declared Allergens (flagged on meal confirmation):'),
            h.div(F(4), ...ALG_LIST.map(a => {
              const on = (n.allergens || []).includes(a);
              return B(a.replace('_', ' '), () => {
                const cur = new Set(getNutri().allergens || []);
                cur.has(a) ? cur.delete(a) : cur.add(a);
                saveNutri({ allergens: [...cur] });
              }, { 'data-on': on, style: `font-size:11px;padding:2px 6px;border:1px solid ${on ? '#ef4444' : '#8885'}` });
            }))
          ),
          h.div(F(6, 'justify-content:space-between'),
            B('Snap Meal', () => gateCap('opt-in:studio', { src: 'vault_meal_cv' }, () => events.emit('cv:meal'))),
            h.small('CV proposes items & grams only; kcal/macros resolve strictly via USDA/EFSA catalog before confirmation.')
          )
        );
      }),
      h.details({ class: 'pk-card' }, h.summary(h.b('Smart Reminders (JITAI)')), () => {
        const c = st.jCfg.val, now = Date.now(), fN = c.fired?.day === iso(now) ? (c.fired.n || 0) : 0;
        const ns = Object.entries(st.jMem.val).flatMap(([id, r]) => {
          const ps = [r?.shiftMin && `${r.shiftMin > 0 ? '+' : ''}${r.shiftMin}m`, (r?.coolUntil || 0) > now && `cool ${Math.ceil((r.coolUntil - now) / 36e5)}h`, (r?.sDis || 0) >= 4 && 'badge-only'].filter(Boolean);
          return ps.length ? [`${id}: ${ps.join(', ')}`] : [];
        });
        return h.fieldset({ disabled: !can(P.WO), style: 'border:0;padding:0;margin:8px 0 0;display:grid;gap:8px' },
          h.div(F(10),
            h.label(`Daily Cap: ${c.capDay} `, h.input({ type: 'range', min: 0, max: 4, value: c.capDay, oninput: e => saveJitai({ capDay: +e.target.value }) })),
            h.label('Quiet ', h.input({ type: 'time', value: fmtM(c.quietStart), onchange: e => saveJitai({ quietStart: parseM(e.target.value) }) })),
            h.label('to ', h.input({ type: 'time', value: fmtM(c.quietEnd), onchange: e => saveJitai({ quietEnd: parseM(e.target.value) }) }))
          ),
          h.small(ns.length ? `Learned: ${ns.join(' · ')}` : `No active shifts or cooldowns (${fN}/${c.capDay} sent today)`),
          h.div(F(8), h.label(h.input({ type: 'checkbox', checked: !!c.paused, onchange: e => saveJitai({ paused: e.target.checked }) }), ' Pause All'), B('Reset Learned Timings', resetJitai))
        );
      }),
      h.details({ class: 'pk-card' }, h.summary(h.b('Quiet Hours & Scheduling')), () => {
        const q = getQuiet(), ro = !can(P.WO), act = q.syncSleep && state.sleepScs?.bedM != null ? [state.sleepScs.bedM, state.sleepScs.wakeM] : [q.startM, q.endM];
        return h.div(G(8, 'margin-top:8px'),
          h.label(h.input({ type: 'checkbox', disabled: ro, checked: !!q.syncSleep, onchange: e => saveQuiet({ syncSleep: e.target.checked }) }), ' Auto-Sync with Sleep Window'),
          h.div(F(6),
            h.label('Quiet ', h.input({ type: 'time', value: fmtM(act[0]), disabled: ro || !!q.syncSleep, onchange: e => saveQuiet({ startM: parseM(e.target.value) }) })),
            h.label('to ', h.input({ type: 'time', value: fmtM(act[1]), disabled: ro || !!q.syncSleep, onchange: e => saveQuiet({ endM: parseM(e.target.value) }) }))
          ),
          h.div(F(10),
            h.label('Gap Buffer ', h.select({ disabled: ro, onchange: e => saveQuiet({ bufferM: +e.target.value }) }, ...[0, 15, 30].map(m => h.option({ value: m, selected: q.bufferM === m }, `${m}m`)))),
            h.label(h.input({ type: 'checkbox', disabled: ro, checked: !!q.autoShift, onchange: e => saveQuiet({ autoShift: e.target.checked }) }), ' Auto-Shift Conflicts')
          ),
          h.div(F(8), h.small('Allow Bypass:'), ...[['wake_alarm', 'Wake Alarm'], ['race', 'Race / Fixed']].map(([tg, l]) =>
            h.label(h.input({ type: 'checkbox', disabled: ro, checked: q.allow.includes(tg), onchange: e => { const s = new Set(getQuiet().allow); e.target.checked ? s.add(tg) : s.delete(tg); saveQuiet({ allow: [...s] }); } }), ` ${l}`))),
          sched?.rippleMissed && can(P.WP) ? B('Ripple Missed Workouts', async () => ui.toast(`Rippled ${(await sched.rippleMissed(iso()))?.moved ?? 0} missed workouts`)) : null
        );
      }),
      h.details({ class: 'pk-card' }, h.summary(h.b('Smart Notifications')), () => {
        const c = getNotif();
        return h.fieldset({ disabled: !can(P.WO), style: 'border:0;padding:0;margin:8px 0 0;display:grid;gap:8px' },
          h.label(h.input({ type: 'checkbox', checked: !!c.dnd, onchange: e => saveNotif({ dnd: e.target.checked ? 1 : 0 }) }), ' Do Not Disturb (urgent timers bypass)'),
          h.div(F(8), ...[['inapp', 'In-App'], ['web', 'Browser/PWA'], ['native', 'Phone/Watch'], ['mesh', 'P2P Relay']].map(([k, l]) =>
            h.label(h.input({ type: 'checkbox', checked: !!c.ch[k], onchange: e => toggleNCh(k, e.target.checked) }), ` ${l}`))),
          h.label(`Daily Nudge Cap: ${c.dailyCap} `, h.input({ type: 'range', min: 1, max: 6, value: c.dailyCap, oninput: e => saveNotif({ dailyCap: +e.target.value }) })),
          h.input({ type: 'url', placeholder: 'Self-hosted webhook (e.g. https://ntfy.sh/topic)', value: c.webhook || '', onchange: e => saveNotif({ webhook: e.target.value.trim() }) }),
          h.div(F(6),
            B('Send Test Alert', () => notify ? notify.send({ id: `test:${Date.now()}`, cat: 'urgent', prio: 'urgent', title: 'Pocket Hub Test Alert', body: 'Smart multi-channel delivery active.' }) : ui.toast('Notify router unavailable')),
            h.small('Nudges auto-mute during illness, injury, travel, or race day.')
          )
        );
      }),
      h.div(C(6), h.b('Modules, Packs & Personas'),
        h.div(F(6), ...PACKS.map(p => B(() => `${p.replace('opt-in:', '')}${!hasCap(p === 'opt-in:social' && state.cohortId ? 'cohort:access' : p) ? ' (Pro)' : ''}`, () => togglePack(p), { 'data-on': () => caps.has(p) }))),
        h.div(F(6), ...Object.keys(PERSONAS).map(k => B(k, () => applyPersona(k))))
      ),
      h.div(C(6), h.b('Zero-Cloud Backup & Clinician Report'),
        () => can(P.WO) || isG() ? h.div(F(6), B('Export ZIP', exportBackup), can(P.VS) ? B('snap.sqlite', exportSnap) : null, B('Restore', () => fIn.click()), fIn) : h.small('Full ZIP/SQLite archive controls are reserved for the vault owner.'),
        h.div(F(6), h.select({ onchange: e => (st.sDays.val = +e.target.value) }, ...[30, 60, 90].map(d => h.option({ value: d }, `${d}d`))), B('Summary HTML', () => exportClinician(false)), B('Print / PDF', () => exportClinician(true)))
      )
    );
  };

  const sliderCard = (sA, sB, aA = '', aB = '') => h.div(C(6),
    h.div({ style: `position:relative;aspect-ratio:3/4;max-height:360px;overflow:hidden;border-radius:8px;--split:${st.split.val}%` },
      h.img({ src: sA, alt: aA, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover' }),
      h.img({ src: sB, alt: aB, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 0 0 var(--split))' })
    ),
    h.input({ type: 'range', min: 0, max: 100, value: st.split, oninput: e => (st.split.val = +e.target.value) })
  );

  const renderPhotos = () => h.div(G(12), () => {
    if (isG()) {
      const [a, b] = SILS;
      return h.div(G(10),
        h.div({ class: 'pk-card', ...F(8, 'justify-content:space-between') },
          h.div(G(2), h.b('Progress Photos (Guest Preview Cloak)'), h.small('Owner PIN, Keychain biometrics, and real OPFS photos are cloaked. Drag the slider below to preview split-screen comparison.')),
          B('Exit Guest', () => exitGuest(false))
        ),
        sliderCard(a.src, b.src, a.label, b.label),
        h.div({ style: 'display:grid;grid-template-columns:repeat(2,minmax(100px,160px));gap:8px' }, ...SILS.map(p =>
          h.div(C(4, 'padding:6px'), h.img({ src: p.src, alt: p.label, style: 'width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:6px' }), h.small(p.label))
        ))
      );
    }
    if (!can(P.VS)) return h.div(C(6), h.b('Progress Photos Vault (Restricted)'), h.small('Progress photos are protected by owner RBAC isolation and are never shared with Coach or Clinician views.'));
    if (!st.unl.val) {
      const pI = h.input({ type: 'password', inputmode: 'numeric', autocomplete: 'username webauthn', placeholder: st.pin.val ? 'Enter PIN' : 'Create Vault PIN' });
      const sub = async () => {
        secBuf = pI.value.trim(); pI.value = '';
        if (secBuf.length < 4) return ui.toast('PIN must be 4+ digits');
        const hsh = await sha(secBuf); secBuf = '';
        if (!st.pin.val) { await kvW('pin_hash', hsh); st.pin.val = hsh; st.unl.val = true; await Promise.all([loadPhotos(), syncAuth()]); }
        else if (hsh === st.pin.val) { st.unl.val = true; await Promise.all([loadPhotos(), syncAuth()]); }
        else ui.toast('Incorrect PIN');
      };
      return h.div(C(8), h.b('Progress Photos Vault (Locked)'), pI, h.div(F(6),
        B(st.pin.val ? 'Unlock' : 'Set PIN', sub),
        st.creds.val.length ? B('Unlock with Passkey', () => unlockPasskey('optional')) : null,
        st.pin.val ? B('Biometric Unlock', async () => { try { if (await mesh.rpc('auth', 'unlock', ['photo_pin'])) { st.unl.val = true; await Promise.all([loadPhotos(), syncAuth()]); } } catch { ui.toast('Biometric unlock unavailable'); } }) : null,
        st.pin.val ? B('Reset PIN (Purge)', resetPin) : null
      ));
    }
    const up = h.input({ type: 'file', accept: 'image/*', style: 'display:none', onchange: e => uploadPhoto(e.target.files[0]) });
    const a = st.photos.val.find(p => p.id === st.cmpA.val), b = st.photos.val.find(p => p.id === st.cmpB.val);
    return h.div(G(10),
      h.div({ class: 'pk-card', ...F(8) },
        B('+ Add Photo', () => up.click()), up,
        h.label(h.input({ type: 'checkbox', checked: st.pBak.val, onchange: e => profPatch({ 'privacy.photoBackup': st.pBak.val = e.target.checked }, 'manual') }), ' Include in ZIP backup'),
        B('Lock', lockVault, { style: 'margin-left:auto' })
      ),
      a?.src && b?.src ? sliderCard(a.src, b.src) : null,
      h.div({ style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(100px,1fr));gap:8px' }, ...st.photos.val.map(p =>
        h.div(C(4, 'padding:6px'),
          p.src ? h.img({ src: p.src, style: 'width:100%;aspect-ratio:1;object-fit:cover;border-radius:6px' }) : null,
          h.small(p.meta.day || ''),
          h.div(F(4), B('A', () => (st.cmpA.val = p.id), { 'data-on': () => st.cmpA.val === p.id }), B('B', () => (st.cmpB.val = p.id), { 'data-on': () => st.cmpB.val === p.id }))
        )
      ))
    );
  });

  events.on('paywall:open', e => openPaywall(e?.detail || e || {}));
  events.on('mesh:event', async e => {
    const m = e?.detail || e;
    if (isG()) return;
    if (m?.topic === 'vault:grant' && m.payload?.tok) await importGrant(m.payload.tok, null, false);
    if (m?.topic === 'role:revoke' && m.payload?.rid) {
      await viW(`role_${m.payload.rid}`, 'role', { rid: m.payload.rid, revoked: true, revTs: Date.now() }).catch(() => {});
      await loadEntRoles();
    }
  });
  events.on('guest:changed', async () => { lastPer = null; lastEvo = ''; lockVault(); await Promise.all([loadCfg(true), refQuota()]); });
  events.on('guest:seed', e => seedGuest(db, e?.detail?.persona || e?.persona || gVal() || defPer()));
  events.on('db:changed', t => {
    const all = t.includes('*');
    if (all || t.includes('kv_cfg') || t.includes('profile')) loadCfg();
    if (all || t.includes('vault_items')) {
      loadEntRoles();
      if (!isG() && can(P.VS)) {
        if (st.unl.val) loadPhotos();
        Q(`SELECT COUNT(*) AS n FROM vault_items WHERE kind='meal_photo'`).then(r => (st.mpCnt.val = +(r[0]?.n) || 0));
      }
    }
    if (all || t.includes('sessions')) checkEvo();
  });
  events.on('vault:backup', exportBackup);
  globalThis.addEventListener?.('hashchange', consumeHash);
  defer(() => globalThis.removeEventListener?.('hashchange', consumeHash));
  guest?.registerSeeder?.(seedGuest);
  defer(lockVault);

  (async () => {
    st.aCaps.val = await globalThis.PublicKeyCredential?.getClientCapabilities?.().catch(() => ({})) || {};
    if (new URLSearchParams(location.search).get('guest') === '1' && !isG() && guest?.enter) await enterGuest(defPer());
    else if (isG() && !((await Q(`SELECT COUNT(*) AS n FROM sessions`))[0]?.n > 0)) await seedGuest(db, gVal() || defPer());
    await loadCfg(); await consumeHash(); await consumeAuthCb();
    resolvePricing(); refQuota();
    if (!isG() && can(P.VS) && st.aCaps.val.conditionalGet && st.creds.val.length && !st.unl.val) unlockPasskey('conditional');
    if (!isG() && st.role.val === 'owner' && can(P.WO) && !getProf().persona && !dlg.pw && !dlg.role && !dlg.pair && !inW()) openDay0();
  })();

  return {
    facets: [
      { kind: 'drawer', id: 'vault', title: 'Vault', badge: () => (isG() || !can(P.VS) ? 0 : state.deadLetters || 0), render: renderDrawer },
      { kind: 'widget', id: 'guest-welcome', title: 'Welcome', prio: 0, hiddenWhenEmpty: true, render: renderWelcome },
      { kind: 'tab', id: 'vault-photos', pillar: 'Body/More', title: 'Photos', render: renderPhotos },
      { kind: 'action', id: 'vault-plans-cmd', title: 'Plans, Licenses & Access', run: () => openPaywall({ cap: 'opt-in:pro-lab', src: 'cmd_palette' }) },
      { kind: 'action', id: 'vault-meal-cmd', title: 'Snap Meal (Vision Capture)', run: () => gateCap('opt-in:studio', { src: 'cmd_palette' }, () => events.emit('cv:meal')) },
      { kind: 'action', id: 'vault-guest-cmd', title: 'Guest Preview (Cloak My Vault)', run: () => (isG() ? exitGuest(false) : enterGuest(st.per.val)) },
      { kind: 'action', id: 'vault-setup-cmd', title: 'Run Day-0 Profile Setup', run: () => openDay0(true) },
      { kind: 'action', id: 'vault-backup-cmd', title: 'Backup', run: exportBackup }
    ],
    dispose: lockVault
  };
}
