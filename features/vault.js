/**
* @fileoverview Vault, Identity, Master Profile & Day-0 Staged Onboarding, 30d Persona Evolution Refresh, Unified Cross-Platform Entitlements, Cryptographic RBAC, Contextual Paywall & 3-Tier Pricing Localization, W3C WebAuthn Level 3 Passkeys (PRF HKDF key derivation & Signal API), OAuth 2.0 PKCE/Native SSO (Google, Sign in with Apple), Guest Preview Privacy Cloak & 45-Day Correlated Biophysical Seeder (including BF% provenance, intake/fluid logs, nutrition plan/pantry/adherence, `nutri_cfg` & `energy_cfg`), Smart Notifications, Adaptive JITAI Reminders, Flexible Scheduling & Quiet Hours preferences, OPFS storage telemetry, Passkey/PIN/biometric EXIF-stripped photo gallery, zero-cloud Store-ZIP backup/restore, and clinician summary exporter (with Nutrition, Meal Plan Adherence & Energy Balance block).
* - Manages the version-1 Master Profile (`kv_cfg('profile')`, `state.profile`, `ctx.profile`), launches a 2-step (<20s) Day-0 onboarding modal when `!state.profile.persona` (Persona, Units, optional 60d wearable backfill, skippable birth year + equipment preset with `'day0'` provenance and Tanaka `'default'` HRmax bootstrap), exposes a collapsible `"Master Profile"` editor with provenance badges (`wearable`/`passive`/`manual`/`jit`/`day0`/`default`), and monitors 30d+ session history on `db:changed` (`sessions`) to trigger `ctx.profile.propose('persona', ...)` when >35% of recent sessions fall outside the current persona focus.
* - Verifies offline cryptographic `pck1.<claims>.<sig>` capability grants (`Ed25519` / `ECDSA P-256` against `#app` `entitlementPubKey`) and StoreKit 2 / Google Play Billing companion transactions in `vault_items(kind='grant')`, computes P2P CRDT grant unions with offline grace windows (`exp + grace`), ingests `#grant=` / `#role=` URL hashes, and preserves ethical downgrade data sovereignty (local SQLite history, Store-ZIP backups, and clinician reports remain permanently free).
* - Enforces bitmask Role-Based Access Control (`owner`, `coach`, `clinician_ro`, `member`, `guest`) across vault UI and write actions, and mints/revokes WebCrypto-signed time-boxed `clinician_ro` (free) and `coach` (`role:mint` gated) delegation links stored in `vault_items(kind='role')`.
* - Hosts the non-hostile Contextual Paywall Sheet (`paywall:open`) with Workout-Active Immunity (`cardioActive` / `kineActive` / `strWid`), 24-hour soft-teaser snoozing (`kv_cfg('paywall_snooze')`), offline `pck1` license redemption, and 3-tier localized pricing: (1) native StoreKit 2 / Play Billing storefront RPC (`billing.catalog`/`purchase`/`restore` with `allowExternalLink` compliance), (2) 7-day cached Web Merchant-of-Record PPP/VAT quote (`kv_cfg('price_quote')`), and (3) offline deterministic 12-currency `Intl` timezone/locale PPP estimation.
* - Manages offline-verifiable WebAuthn L3 Passkeys (`kv_cfg('auth_creds')`) with local ECDSA P-256 assertion checks, `prf` HKDF-SHA256 derivation of in-memory AES-GCM-256 vault keys and optional deterministic Trystero room secrets, Conditional UI autofill, and Signal API credential hygiene, paired with Google & Sign in with Apple OAuth 2.0 PKCE / native `companion.js` SSO (`kv_cfg('auth_session'/'auth_tokens_enc')`, `state.auth`, `auth:changed`).
* - Integrates Guest Preview Mode (`ctx.guest`, `ctx.prefs`, `guest:changed`) for unpaired cold-start onboarding (`guest.autoOfferUnpaired`) and 1-tap owner Vault Privacy Cloaking: zeroes unlocked PIN/PRF/RBAC secrets and photo object URLs on transition, cloaks billing/credentials and the Photo Vault with interactive placeholder silhouette comparison cards, and seeds 45 days of statistically coupled AR(1) HRV/sleep, 320s research/75s ectopic R-R traces, 5.25 km loop GPS tracks, multi-sport sessions, progressive strength sets, steps, body composition (tagged `bfSrc:'CONSUMER_BIA'`), daily food/fluid intake & nutrition plan adherence logs, expiring pantry items, batch-cook/leftover/locked meal schedule slots, 12-muscle soreness data, canonical `kv_cfg('profile')`, `kv_cfg('nutri_cfg')`, and `kv_cfg('energy_cfg')`.
* - Surfaces Trystero room pairing (plus 1-tap PRF room-key derivation), manual outbox flushing with dead-letter quarantine badge (`state.deadLetters`), `colorScheme` theme switching, live OPFS quota bars comparing `snap.sqlite` mirror usage against media assets, entitlement-aware opt-in pack toggles (`window.pocketPlug.togglePack`, dynamically including `opt-in:nutrition` when declared as opt-in in `#app`), and 4 one-tap athlete persona presets updating packs and `ctx.prefs` (`home_widgets`).
* - Embeds collapsible `"Smart Reminders (JITAI)"`, `"Notifications"`, and `"Quiet Hours & Scheduling"` panels configuring JITAI caps/cooldowns/resets, 5-channel delivery toggles, DND override, `"Send Test Alert"` via `ctx.notify`, Quiet Hours & Sleep Window auto-sync, gap buffers, conflict shifting, critical bypasses, and missed-workout rippling via `ctx.sched`.
* - Secures progress photos (`vault_items` `kind='photo'`) behind owner RBAC (`VAULT_SEC`), Passkey PRF unlock, native companion biometric Keychain unlock, or fallback SHA-256 PIN (`kv_cfg('pin_hash')`) with destructive PIN-reset purge, client-side WebP EXIF/GPS stripping, CSS `clip-path` comparison slider, and opt-in backup manifest toggle (`privacy.photoBackup`).
* - Discovers all user tables dynamically via `sqlite_master` (FK-safe order) to bundle JSON dumps (including canonical nutrition recipes, pantry stock, meal plans, and `nutri_cfg`; excluding `auth_tokens_enc`, `rbac_keypair`, and `active_role_sess`) and OPFS media into a zero-dependency Method-0 STORE `.zip` archive with bitwise CRC32, downloads raw `snap.sqlite` binaries via companion RPC, restores `.zip`/`.json` backups idempotently, and exports 30–90d read-only clinician summaries (including Nutrition, Meal Plan Adherence/Budget/Banking & Energy Balance reading `kv_cfg('energy_cfg')`, `kv_cfg('nutri_cfg')`, trailing `daily_bio(kind='intake'|'nutrition')`, and upcoming `race`/`taper` milestones from `schedule`) as standalone `.html` or hidden `@media print` `<iframe>` PDF printouts.
* - Side effects: Reads/writes `kv_cfg`, `vault_items`, all discovered tables, `sessionStorage.pk_oauth`, `ctx.prefs`, and OPFS `assets`; requests optional Notification permission; zeroes unlocked PIN buffers, in-memory `CryptoKey`/PRF/RBAC secrets, closes active modals/sheets, revokes photo object URLs, and locks the gallery inside `dispose()` and on `guest:changed`.
 */
export default function init(ctx) {
  const { van, state, capabilities, config, db, assets, mesh, share, entitle, can: ctxCan, prefs, guest, notify, sched, jitai, profile, events, ui, url, defer } = ctx;
  const { tags: h, state: vState } = van;
  const enc = new TextEncoder(), dec = new TextDecoder();

  const HAS_NUTRI_PACK = !!config?.modules?.some(m => m.tier === 'opt-in:nutrition');
  const PACKS = ['opt-in:pro-lab', 'opt-in:studio', 'opt-in:social', ...(HAS_NUTRI_PACK ? ['opt-in:nutrition'] : [])];
  const DIET_LABELS = ['Omnivore', 'Pescatarian', 'Vegetarian', 'Vegan', 'Halal', 'Kosher', 'Gluten-Free', 'Dairy-Free'];
  const VALID_BF = new Set(['DXA', 'BODPOD', 'MULTI_FREQ_BIA']);
  const PERM = { READ_BIO: 1, READ_SESS: 2, WRITE_PLAN: 4, MESH_POST: 8, WRITE_OWN: 16, VAULT_SEC: 32 };
  const ROLE_MASK = { owner: 255, coach: 7, clinician_ro: 3, member: 9, guest: 1 };
  const DEF_SKUS = {
    pro_y: { tier: 'pro', label: 'Pro Annual', baseUsd: 49.99, period: 'yr', trialDays: 14, caps: ['opt-in:pro-lab', 'opt-in:studio'] },
    pro_m: { tier: 'pro', label: 'Pro Monthly', baseUsd: 6.99, period: 'mo', caps: ['opt-in:pro-lab', 'opt-in:studio'] },
    coach_y: { tier: 'coach', label: 'Coach & Team', baseUsd: 99.99, period: 'yr', caps: ['opt-in:pro-lab', 'opt-in:studio', 'opt-in:social', 'role:mint'] }
  };
  const PPP_BANDS = [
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
    ['USD', 1, 2, /.*/]
  ];
  const PAYWALL_COPY = {
    'opt-in:pro-lab': ['Unlock Pro Lab Analytics & Research DSP', 'Full 28-day AR(1)/FDR personal load-recovery correlations, 60-day rolling Z-Score & raw Bio-Ledger, 5-minute Poincare/DFA a1/Spectral HRV Lab, rear-camera PPG, and batch .GPX/.TCX exports.'],
    'opt-in:studio': ['Unlock Camera Coach & Form Studio', 'Zero-cloud on-device Pose Worker rep & tempo voice coaching plus 150 MB headroom-safe OPFS video form review.'],
    'role:mint': ['Unlock Coach Hosting & Delegation', 'Create private P2P cohorts, mint signed Coach write-plan access links, and host cooperative team leaderboards. (Joining an invited cohort is free.)'],
    'opt-in:social': ['Unlock Cohort Social Pack', 'Host P2P cohort rooms, shared team schedules, and cooperative consistency leagues.']
  };
  const DEF_PROFILE = {
    v: 1,
    persona: null,
    units: 'metric',
    bio: { birthYear: null, sex: null, kg: null, cm: null, cycleTrack: null },
    hr: { max: null, rhr: null, lthr: null, model: 'tanaka', zones: null },
    train: {
      exp: null, split: 'full', format: 'circuit', tone: 'calm',
      durMin: 30, tempoBpm: 100, equip: null, injuries: null, calibrated: false
    },
    goals: { steps: 8000, sleepMin: 480, wakeTargetMin: null, streak: true },
    privacy: { cohortShare: false, photoBackup: false, reportMute: false },
    _meta: {}
  };
  const EQUIP_OPTS = ['bw', 'db', 'kb', 'barbell', 'pullup', 'bench', 'gym'];
  const INJURY_OPTS = ['none', 'knee', 'shoulder', 'low_back', 'ankle', 'wrist'];
  const EQUIP_PRESETS = {
    Bodyweight: ['bw'],
    'Home DB/KB': ['bw', 'db', 'kb'],
    'Full Gym': ['bw', 'db', 'kb', 'barbell', 'pullup', 'bench', 'gym']
  };
  const DEF_NOTIF = { ch: { inapp: 1, web: 1, native: 1, mesh: 1 }, dailyCap: 3, quiet: [1320, 420], autoSleep: 1, dnd: 0, webhook: '' };
  const DEF_QUIET = { startM: 1320, endM: 420, syncSleep: true, bufferM: 15, autoShift: true, allow: ['wake_alarm', 'race'] };
  const DEF_JITAI = { capDay: 2, minGapMin: 180, quietStart: 1320, quietEnd: 420, paused: false, fired: { day: '', n: 0, ts: 0 } };
  const PERSONAS = {
    Runner: [[], ['readiness', 'cardio-recent', 'steps', 'cardio-load', 'sleep-scs']],
    'Strength Lifter': [[], ['readiness', 'strength-plan', 'muscle-readiness', 'steps', 'cardio-load']],
    'Holistic Health': [HAS_NUTRI_PACK ? ['opt-in:nutrition'] : [], ['readiness', 'steps', 'sleep-scs', 'kine-plan', 'body-trend', 'nutrition-fuel']],
    'Power User': [PACKS, ['readiness', 'cardio-load', 'cardio-recent', 'strength-plan', 'steps', 'sleep-scs']]
  };
  const SILHOUETTES = [
    ['guest_a', 'Day 1 Baseline', '#475569', 'M50 18a11 11 0 1 0 0 22 11 11 0 0 0 0-22zm-20 30c-4 0-7 3-7 7v32h8V62h3v78h13V96h6v44h13V62h3v25h8V55c0-4-3-7-7-7H30z'],
    ['guest_b', 'Day 45 Preview', '#10b981', 'M50 18a11 11 0 1 0 0 22 11 11 0 0 0 0-22zm-23 29c-4 0-7 3-7 7v33h8V61h5v79h13V95h8v45h13V61h5v26h8V54c0-4-3-7-7-7H27z']
  ].map(([id, label, fill, path]) => ({
    id, label,
    src: `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 160"><rect width="100" height="160" fill="#0f172a"/><path d="${path}" fill="${fill}" opacity="0.88"/><text x="50" y="153" font-family="system-ui,sans-serif" font-size="7" fill="#cbd5e1" text-anchor="middle">${label}</text></svg>`)}`
  }));

  const guestVal = () => {
    const g = state.guestMode;
    return typeof g === 'object' && g !== null && 'val' in g ? g.val : g;
  };
  const isGuest = () => !!guestVal();
  const profileVal = () => {
    const p = state.profile;
    return p && typeof p === 'object' && 'val' in p ? p.val : p;
  };
  const getP = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
  const setP = (o, p, v) => {
    const ks = p.split('.'), k = ks.pop();
    ks.reduce((a, c) => (a[c] ??= {}), o)[k] = v;
  };
  const mergeProf = raw => {
    const base = structuredClone(DEF_PROFILE);
    if (!raw || typeof raw !== 'object') return base;
    return {
      ...base, ...raw,
      bio: { ...base.bio, ...(raw.bio || {}) },
      hr: { ...base.hr, ...(raw.hr || {}) },
      train: { ...base.train, ...(raw.train || {}) },
      goals: { ...base.goals, ...(raw.goals || {}) },
      privacy: { ...base.privacy, ...(raw.privacy || {}) },
      _meta: { ...(raw._meta || {}) }
    };
  };
  const defPersona = () => (PERSONAS[config?.guest?.defaultPersona] ? config.guest.defaultPersona : 'Holistic Health');
  const setPref = (k, v) => (prefs?.set ? prefs.set(k, v) : localStorage.setItem(k, JSON.stringify(v)));

  const authCfg = () => {
    const a = config?.auth || {};
    return {
      rpId: !a.rpId || a.rpId === 'auto' ? location.hostname : a.rpId,
      redirectUri: !a.redirectUri || a.redirectUri === 'auto' ? location.origin + location.pathname : a.redirectUri,
      googleClientId: a.googleClientId || '',
      appleClientId: a.appleClientId || '',
      brokerUrl: a.brokerUrl || ''
    };
  };

  const billingCfg = () => {
    const b = config?.billing || {};
    return {
      pubKey: config?.entitlementPubKey || b.pubKey || '',
      channel: b.channel || 'auto',
      quoteUrl: b.quoteUrl || '',
      checkoutUrl: b.checkoutUrl || '',
      skus: { ...DEF_SKUS, ...(b.skus || {}) }
    };
  };

  const profState = vState(mergeProf(profileVal()));
  const quota = vState({ sqliteBytes: 0, mediaBytes: 0, usage: 0, quota: 1 });
  const jitaiCfg = vState({ ...DEF_JITAI }), jitaiMem = vState({});
  const authCreds = vState([]), authCaps = vState({}), authSess = vState(null), hasPrfRoom = vState(false);
  const pinHash = vState(''), photoBak = vState(false), unlocked = vState(false);
  const photos = vState([]), cmpA = vState(''), cmpB = vState(''), split = vState(50), summaryDays = vState(30);
  const pickedPersona = vState(defPersona()), welcomeDismissed = vState(false);

  const day0Step = vState(1), day0Persona = vState(defPersona()), day0Units = vState('metric');
  const day0By = vState(''), day0Equip = vState('Home DB/KB'), day0Syncing = vState(false);

  const entitledSet = vState(new Set()), planTier = vState('free'), planMeta = vState({ exp: 0, inGrace: false, count: 0 });
  const activeRole = vState('owner'), roleSess = vState(null), issuedRoles = vState([]), roleDays = vState(30);
  const priceState = vState({ currency: 'USD', tierSrc: 'intl_est', allowExternalLink: true, vatIncluded: false, pppBadge: '', items: {} });
  const paywallSnooze = vState({});

  const photoUrls = new Map();
  let secretBuf = '', vaultKey = null, prfRoomSecret = '', encTokensRaw = '', rbacKeyRaw = '', condAbort = null;
  let paywallDlg = null, roleDlg = null, pairDlg = null, day0Dlg = null;
  let lastAppliedPersona = null, evoBusy = false, lastEvoSig = '';

  const rand = n => crypto.getRandomValues(new Uint8Array(n));
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf instanceof ArrayBuffer ? buf : buf.buffer ? buf.subarray?.(0) || buf : buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const ub64u = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(String(s).length / 4) * 4, '=')), c => c.charCodeAt(0));
  const sha256Buf = buf => crypto.subtle.digest('SHA-256', typeof buf === 'string' ? enc.encode(buf) : buf);
  const sha256 = async txt => [...new Uint8Array(await sha256Buf(txt))].map(b => b.toString(16).padStart(2, '0')).join('');
  const fmtMB = b => `${(b / 1048576).toFixed(1)} MB`;
  const fmtMin = m => `${String(Math.floor((m ?? 0) / 60) % 24).padStart(2, '0')}:${String((m ?? 0) % 60).padStart(2, '0')}`;
  const parseMin = hhmm => { const [hr, mn] = String(hhmm || '00:00').split(':').map(Number); return ((hr || 0) * 60 + (mn || 0)) % 1440; };
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dlBlob = (blob, name) => { const a = h.a({ href: url(blob), download: name }); a.click(); };
  const popcnt = n => { let c = 0, x = n >>> 0; while (x) { x &= x - 1; c++; } return c; };
  const fmtCur = (amt, cur = 'USD') => {
    try { return new Intl.NumberFormat(navigator.language || 'en-US', { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(amt); }
    catch { return `${cur} ${Number(amt || 0).toFixed(2)}`; }
  };

  const can = mask => {
    if (typeof ctxCan === 'function') return !!ctxCan(mask);
    const s = roleSess.val;
    if (s?.exp && Date.now() / 1000 > s.exp) return false;
    return ((ROLE_MASK[activeRole.val] ?? 255) & mask) === mask;
  };

  const getProf = () => profState.val || mergeProf(profileVal());
  const syncProfState = p => {
    profState.val = p;
    try {
      if (state.profile && typeof state.profile === 'object' && 'val' in state.profile) state.profile.val = p;
      else state.profile = p;
    } catch {}
  };

  const profPatch = async (updates, src = 'manual') => {
    if (!isGuest() && !can(PERM.WRITE_OWN)) return ui.toast('Read-only delegated view');
    if (profile?.patch) {
      await profile.patch(updates, src);
      profState.val = mergeProf(profileVal());
    } else {
      const p = structuredClone(getProf()), now = Date.now();
      p._meta = p._meta || {};
      for (const [path, val] of Object.entries(updates)) {
        setP(p, path, val);
        p._meta[path] = { ts: now, src, snoozeUntil: 0 };
      }
      syncProfState(p);
      await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('profile',?)`, [JSON.stringify(p)], ['kv_cfg', 'profile']);
    }
    if ('privacy.photoBackup' in updates) photoBak.val = !!updates['privacy.photoBackup'];
    if ('persona' in updates && updates.persona) {
      pickedPersona.val = updates.persona;
      lastAppliedPersona = updates.persona;
    }
  };

  const profPropose = (path, nextVal, reason, prio = 3) => {
    if (isGuest() || !can(PERM.WRITE_OWN)) return;
    profile?.propose?.(path, nextVal, reason, prio);
  };

  const provBadge = (p, path) => {
    const src = p?._meta?.[path]?.src;
    if (!src) return null;
    const col = src === 'wearable' ? '#0284c7' : src === 'passive' ? '#10b981' : src === 'default' ? '#64748b' : '#8b5cf6';
    const ts = p._meta[path].ts;
    const title = ts ? `${src} · ${new Date(ts).toISOString().slice(0, 10)}` : src;
    return h.small({ title, style: `font-size:10px;padding:1px 5px;border-radius:999px;background:${col}22;color:${col};border:1px solid ${col}44;white-space:nowrap` }, src);
  };

  const tanakaFromYear = by => {
    const yr = Number(by);
    if (!Number.isFinite(yr) || yr < 1920 || yr > 2015) return null;
    const age = new Date().getUTCFullYear() - yr;
    return age >= 10 && age <= 105 ? Math.round(208 - 0.7 * age) : null;
  };

  const derToRawP256 = der => {
    const u = new Uint8Array(der);
    if (u.length === 64 && u[0] !== 0x30) return u;
    const rLen = u[3], rStart = 4, sOff = rStart + rLen + 2, sLen = u[sOff - 1];
    const pad = (src, out, off) => { const s = src.length > 32 ? src.subarray(src.length - 32) : src; out.set(s, off + (32 - s.length)); };
    const raw = new Uint8Array(64);
    pad(u.subarray(rStart, rStart + rLen), raw, 0);
    pad(u.subarray(sOff, sOff + sLen), raw, 32);
    return raw;
  };

  const verifyPck1 = async (tok, pubSpkiB64) => {
    try {
      const [ver, b64P, b64S] = String(tok || '').trim().split('.');
      if (ver !== 'pck1' || !b64P || !b64S || !pubSpkiB64) return null;
      const spki = ub64u(pubSpkiB64), sig = ub64u(b64S), data = enc.encode(`pck1.${b64P}`);
      let ok = false;
      try {
        const kEd = await crypto.subtle.importKey('spki', spki, { name: 'Ed25519' }, false, ['verify']);
        ok = await crypto.subtle.verify('Ed25519', kEd, sig, data);
      } catch {
        const kEc = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
        ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, kEc, derToRawP256(sig), data);
      }
      if (!ok) return null;
      return JSON.parse(dec.decode(ub64u(b64P)));
    } catch { return null; }
  };

  const ensureRbacKeypair = async () => {
    if (rbacKeyRaw) {
      const parsed = JSON.parse(rbacKeyRaw);
      const priv = await crypto.subtle.importKey('jwk', parsed.privJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
      return { priv, pubSpki: parsed.pubSpki };
    }
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const privJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
    const pubSpki = b64u(await crypto.subtle.exportKey('spki', kp.publicKey));
    rbacKeyRaw = JSON.stringify({ privJwk, pubSpki });
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('rbac_keypair',?)`, [rbacKeyRaw], ['kv_cfg']);
    return { priv: kp.privateKey, pubSpki };
  };

  const signPck1 = async (claims, privKey) => {
    const b64P = b64u(enc.encode(JSON.stringify(claims)));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privKey, enc.encode(`pck1.${b64P}`));
    return `pck1.${b64P}.${b64u(sig)}`;
  };

  const offlinePppPrice = (baseUsd, period) => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const loc = navigator.language || 'en-US';
    const tag = `${tz}|${loc}`;
    const [currency, mult, frac] = PPP_BANDS.find(([, , , re]) => re.test(tag)) || PPP_BANDS[PPP_BANDS.length - 1];
    const raw = baseUsd * mult;
    const amt = frac === 0 ? Math.max(1, Math.round(raw / 10) * 10) : Math.max(0.99, Math.floor(raw) + 0.99);
    let displayPrice;
    try {
      displayPrice = new Intl.NumberFormat(loc, { style: 'currency', currency, minimumFractionDigits: frac, maximumFractionDigits: frac }).format(amt);
    } catch { displayPrice = `${currency} ${amt.toFixed(frac)}`; }
    return { currency, displayPrice, period, pppBadge: mult !== 1 ? `Regional PPP (${currency})` : '' };
  };

  const buildOfflineCatalog = () => {
    const { skus } = billingCfg(), items = {};
    let currency = 'USD', pppBadge = '';
    for (const [sku, def] of Object.entries(skus)) {
      const p = offlinePppPrice(def.baseUsd, def.period);
      currency = p.currency;
      if (p.pppBadge) pppBadge = p.pppBadge;
      items[sku] = { ...def, sku, displayPrice: p.displayPrice, introEligible: !!def.trialDays };
    }
    return { currency, tierSrc: 'intl_est', allowExternalLink: true, vatIncluded: false, pppBadge, items };
  };

  const resolvePricing = async (force = false) => {
    const bCfg = billingCfg(), skuKeys = Object.keys(bCfg.skus);
    if (state.phoneId && bCfg.channel !== 'web') {
      try {
        const nat = await mesh.rpc('billing', 'catalog', [skuKeys]);
        if (nat?.items?.length) {
          const items = {};
          for (const [k, def] of Object.entries(bCfg.skus)) {
            const m = nat.items.find(x => x.sku === k);
            items[k] = { ...def, sku: k, displayPrice: m?.displayPrice || offlinePppPrice(def.baseUsd, def.period).displayPrice, introEligible: m?.introEligible ?? !!def.trialDays };
          }
          priceState.val = {
            currency: nat.currency || 'USD',
            tierSrc: 'native',
            storefront: nat.storefront || '',
            allowExternalLink: nat.allowExternalLink === true,
            vatIncluded: true,
            pppBadge: nat.storefront ? `Storefront (${nat.storefront})` : 'App Store / Play',
            items
          };
          return priceState.val;
        }
      } catch {}
    }
    if (!force) {
      const cached = await db.query(`SELECT v FROM kv_cfg WHERE k='price_quote'`).catch(() => []);
      if (cached[0]?.v) {
        try {
          const q = JSON.parse(cached[0].v);
          if (q?.ts && Date.now() - q.ts < 7 * 864e5 && q.items) {
            priceState.val = q;
            return q;
          }
        } catch {}
      }
    }
    if (navigator.onLine && bCfg.quoteUrl) {
      try {
        const ctrl = new AbortController(), tid = setTimeout(() => ctrl.abort(), 3500);
        const r = await fetch(`${bCfg.quoteUrl}?skus=${encodeURIComponent(skuKeys.join(','))}`, { signal: ctrl.signal });
        clearTimeout(tid);
        if (r.ok) {
          const q = await r.json(), items = {};
          for (const [k, def] of Object.entries(bCfg.skus)) {
            const m = q.items?.[k] || (Array.isArray(q.items) ? q.items.find(x => x.sku === k) : null);
            items[k] = { ...def, sku: k, displayPrice: m?.displayPrice || offlinePppPrice(def.baseUsd, def.period).displayPrice, introEligible: m?.introEligible ?? !!def.trialDays };
          }
          const next = {
            currency: q.currency || 'USD',
            tierSrc: 'mor_quote',
            allowExternalLink: true,
            vatIncluded: !!q.vatIncluded,
            pppBadge: q.pppBadge || '',
            ts: Date.now(),
            items
          };
          priceState.val = next;
          if (!isGuest() && can(PERM.WRITE_OWN)) {
            await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('price_quote',?)`, [JSON.stringify(next)], ['kv_cfg']).catch(() => {});
          }
          return next;
        }
      } catch {}
    }
    const est = buildOfflineCatalog();
    priceState.val = est;
    return est;
  };

  const skuCapsFor = claims => {
    const { skus } = billingCfg(), set = new Set(Array.isArray(claims.caps) ? claims.caps : []);
    if (claims.sku && skus[claims.sku]?.caps) skus[claims.sku].caps.forEach(c => set.add(c));
    const tiers = Array.isArray(claims.tiers) ? claims.tiers : claims.tier ? [claims.tier] : [];
    for (const t of tiers) {
      if (t === 'pro' || t === 'pro-lab') set.add('opt-in:pro-lab');
      if (t === 'pro' || t === 'studio') set.add('opt-in:studio');
      if (t === 'coach') { set.add('opt-in:pro-lab'); set.add('opt-in:studio'); set.add('opt-in:social'); set.add('role:mint'); }
      if (t === 'social') set.add('opt-in:social');
      if (t.startsWith('opt-in:') || t === 'role:mint') set.add(t);
    }
    return [...set];
  };

  const loadEntitlementsAndRoles = async () => {
    if (isGuest()) {
      entitledSet.val = new Set(PACKS);
      planTier.val = 'guest-preview';
      planMeta.val = { exp: 0, inGrace: false, count: 0 };
      activeRole.val = 'owner';
      roleSess.val = null;
      issuedRoles.val = [];
      return;
    }
    const [vRows, kRows] = await Promise.all([
      db.query(`SELECT id,kind,ts,hash,meta FROM vault_items WHERE kind IN ('grant','role') ORDER BY ts DESC`).catch(() => []),
      db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('active_role_sess','paywall_snooze','rbac_keypair')`).catch(() => [])
    ]);
    const kMap = Object.fromEntries(kRows.map(r => [r.k, r.v]));
    rbacKeyRaw = kMap.rbac_keypair || '';
    try { paywallSnooze.val = kMap.paywall_snooze ? JSON.parse(kMap.paywall_snooze) : {}; } catch { paywallSnooze.val = {}; }

    const nowSec = Date.now() / 1000, { pubKey } = billingCfg();
    const caps = new Set(), revokedRoles = new Set(), rolesOut = [];
    let tierRank = 0, maxExp = 0, graceUsed = false, validCount = 0;

    for (const r of vRows) {
      let m = {};
      try { m = JSON.parse(r.meta || '{}'); } catch {}
      if (r.kind === 'role') {
        if (m.revoked) revokedRoles.add(m.rid || r.id);
        rolesOut.push({ id: r.id, rid: m.rid || r.id, role: m.role || 'clinician_ro', exp: m.exp || 0, revoked: !!m.revoked, label: m.label || '' });
        continue;
      }
      let claims = null;
      if (m.tok) claims = await verifyPck1(m.tok, pubKey);
      else if (m.nativeVerified && (m.src === 'sk2' || m.src === 'gpb')) claims = m;
      if (!claims || claims.rev) continue;
      const exp = Number(claims.exp || 0), grace = Number(claims.grace ?? 1209600);
      const live = exp === 0 || nowSec <= exp;
      const inG = !live && !navigator.onLine && nowSec <= exp + grace;
      if (!live && !inG) continue;
      validCount++;
      if (inG) graceUsed = true;
      if (exp > maxExp) maxExp = exp;
      const cList = skuCapsFor(claims);
      cList.forEach(c => caps.add(c));
      if (cList.includes('role:mint') || claims.tier === 'coach') tierRank = Math.max(tierRank, 2);
      else if (cList.length) tierRank = Math.max(tierRank, 1);
    }

    issuedRoles.val = rolesOut;
    entitledSet.val = caps;
    planTier.val = tierRank === 2 ? 'coach' : tierRank === 1 ? 'pro' : 'free';
    planMeta.val = { exp: maxExp, inGrace: graceUsed, count: validCount };
    state.entitlements = { tier: planTier.val, caps: [...caps], exp: maxExp, inGrace: graceUsed, count: validCount };

    for (const p of PACKS) {
      if (p === 'opt-in:nutrition') continue;
      if (capabilities.has(p) && !caps.has(p) && !(p === 'opt-in:social' && state.cohortId)) {
        await window.pocketPlug?.togglePack?.(p, false);
        capabilities.delete?.(p);
      }
    }

    let rSess = null;
    if (kMap.active_role_sess) {
      try {
        const parsed = JSON.parse(kMap.active_role_sess);
        const verified = parsed?.tok && parsed?.pubSpki ? await verifyPck1(parsed.tok, parsed.pubSpki) : null;
        if (verified && (!verified.exp || nowSec <= verified.exp) && !revokedRoles.has(verified.rid)) {
          rSess = { ...verified, tok: parsed.tok, pubSpki: parsed.pubSpki };
        }
      } catch {}
    }
    roleSess.val = rSess;
    activeRole.val = rSess?.role || 'owner';
    state.activeRole = activeRole.val;
    if (rSess && unlocked.val && !can(PERM.VAULT_SEC)) lockVault();
  };

  const hasCap = cap => {
    if (!cap || cap === 'core' || cap === 'opt-in:nutrition') return true;
    if (isGuest()) return cap !== 'role:mint';
    if (cap === 'cohort:access' && (state.cohortId || entitledSet.val.has('opt-in:social') || entitledSet.val.has('role:mint'))) return true;
    return entitledSet.val.has(cap);
  };

  const importGrantToken = async (rawTok, onPass = null, broadcast = true) => {
    if (isGuest()) return ui.toast('Exit Guest Preview to activate licenses');
    if (!can(PERM.VAULT_SEC)) return ui.toast('Only the vault owner can modify licenses');
    const tok = String(rawTok || '').trim();
    const claims = await verifyPck1(tok, billingCfg().pubKey);
    if (!claims) return ui.toast('Invalid or unverified pck1 license signature');
    const nowSec = Date.now() / 1000;
    if (claims.exp && nowSec > claims.exp + Number(claims.grace ?? 0)) return ui.toast('License token has expired');
    const gid = `grant_${claims.gid || (await sha256(tok)).slice(0, 16)}`;
    const meta = JSON.stringify({ gid: claims.gid || gid, tok, tier: claims.tier || 'pro', exp: claims.exp || 0, grace: claims.grace ?? 1209600, src: claims.src || 'web' });
    await db.exec(`INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`, [gid, 'grant', Date.now(), '', meta], ['vault_items']);
    if (broadcast) mesh.publish?.('vault:grant', { id: gid, tok });
    await loadEntitlementsAndRoles();
    for (const c of skuCapsFor(claims)) {
      if (PACKS.includes(c)) await window.pocketPlug?.togglePack?.(c, true);
    }
    paywallDlg?.close?.(); paywallDlg = null;
    ui.toast(`Activated ${String(claims.tier || 'Pro').toUpperCase()} entitlement`);
    onPass?.();
    return true;
  };

  const purchaseNative = async (sku, onPass = null) => {
    try {
      const res = await mesh.rpc('billing', 'purchase', [sku]);
      if (!res) return;
      const list = Array.isArray(res) ? res : [res];
      const stmts = [];
      for (const g of list) {
        if (g.tok) { await importGrantToken(g.tok, null); continue; }
        const id = `grant_${g.gid || sku}`;
        stmts.push([`INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`, [id, 'grant', Date.now(), '', JSON.stringify({ ...g, sku, nativeVerified: true })]]);
      }
      if (stmts.length) await db.batch(stmts, ['vault_items']);
      await loadEntitlementsAndRoles();
      for (const c of billingCfg().skus[sku]?.caps || []) {
        if (PACKS.includes(c)) await window.pocketPlug?.togglePack?.(c, true);
      }
      paywallDlg?.close?.(); paywallDlg = null;
      ui.toast('Subscription active & synced across mesh');
      onPass?.();
    } catch (e) { ui.toast(`Purchase cancelled or unavailable: ${e?.message || 'error'}`); }
  };

  const restorePurchases = async (onPass = null) => {
    if (isGuest()) return ui.toast('Exit Guest Preview to restore purchases');
    let restored = 0;
    if (state.phoneId) {
      try {
        const res = await mesh.rpc('billing', 'restore', []);
        const list = Array.isArray(res) ? res : res ? [res] : [];
        const stmts = [];
        for (const g of list) {
          if (g.tok) { if (await importGrantToken(g.tok, null)) restored++; }
          else if (g.gid || g.sku) {
            const id = `grant_${g.gid || g.sku}`;
            stmts.push([`INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`, [id, 'grant', Date.now(), '', JSON.stringify({ ...g, nativeVerified: true })]]);
            restored++;
          }
        }
        if (stmts.length) await db.batch(stmts, ['vault_items']);
      } catch {}
    }
    await loadEntitlementsAndRoles();
    if (planTier.val !== 'free') {
      paywallDlg?.close?.(); paywallDlg = null;
      onPass?.();
      ui.toast(`Active ${planTier.val.toUpperCase()} entitlement verified`);
    } else ui.toast(restored ? 'Restored grants' : 'No active native or P2P grants found');
  };

  const snoozePaywall = async (src = 'global') => {
    const next = { ...paywallSnooze.val, [src]: Date.now() + 864e5 };
    paywallSnooze.val = next;
    if (!isGuest() && can(PERM.WRITE_OWN)) {
      await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('paywall_snooze',?)`, [JSON.stringify(next)], ['kv_cfg']).catch(() => {});
    }
    paywallDlg?.close?.(); paywallDlg = null;
    ui.toast('Reminders snoozed for 24h');
  };

  const openPaywall = ({ cap = 'opt-in:pro-lab', src = 'direct', soft = false, onPass = null } = {}) => {
    if (hasCap(cap)) { onPass?.(); return; }
    const inWorkout = !!(state.cardioActive || state.kineActive || state.strWid);
    const isSoft = soft || src === 'ar1_aha' || src === 'teaser';
    if (inWorkout && isSoft) return;
    if (isSoft && (paywallSnooze.val[src] > Date.now() || paywallSnooze.val.global > Date.now())) return;

    resolvePricing();
    paywallDlg?.close?.();
    const [headline, desc] = PAYWALL_COPY[cap] || PAYWALL_COPY['opt-in:pro-lab'];
    const licIn = h.input({ placeholder: 'pck1.eyJ...', style: 'width:100%' });
    const bCfg = billingCfg();

    const node = h.div({ style: 'display:grid;gap:10px;max-width:460px' },
      h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:8px' },
        h.b(headline),
        h.button({ type: 'button', onclick: () => { paywallDlg?.close?.(); paywallDlg = null; } }, inWorkout ? 'Back to Workout' : 'Not Now')
      ),
      h.small(desc),
      () => {
        const ps = priceState.val, skus = Object.values(ps.items || {}).length ? Object.values(ps.items) : Object.entries(bCfg.skus).map(([sku, d]) => ({ ...d, sku, ...offlinePppPrice(d.baseUsd, d.period) }));
        const subNote = [
          ps.pppBadge,
          ps.tierSrc === 'intl_est' ? 'Estimated regional price' : ps.vatIncluded ? 'Tax/VAT included' : ''
        ].filter(Boolean).join(' · ');
        return h.div({ style: 'display:grid;gap:8px' },
          subNote ? h.small({ style: 'opacity:0.8' }, subNote) : null,
          ...skus.filter(s => cap !== 'role:mint' || (s.caps || []).includes('role:mint')).map(s =>
            h.div({ class: 'pk-card', style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
              h.div({ style: 'display:grid;gap:2px' },
                h.b(`${s.label || s.tier.toUpperCase()}${s.introEligible && s.trialDays ? ` · ${s.trialDays}d Free Trial` : ''}`),
                h.small(`${s.displayPrice} / ${s.period}`)
              ),
              ps.tierSrc === 'native'
                ? h.button({ type: 'button', onclick: () => purchaseNative(s.sku, onPass) }, s.introEligible && s.trialDays ? 'Start Trial' : 'Subscribe')
                : ps.allowExternalLink && bCfg.checkoutUrl
                ? h.button({
                  type: 'button',
                  onclick: () => {
                    const ret = encodeURIComponent(location.origin + location.pathname);
                    window.open(`${bCfg.checkoutUrl}?sku=${encodeURIComponent(s.sku)}&currency=${encodeURIComponent(ps.currency)}&return_url=${ret}`, '_blank', 'noopener');
                  }
                }, 'Checkout')
                : h.small('Redeem license or pair mobile app')
            )
          )
        );
      },
      !inWorkout ? h.details({ class: 'pk-card' },
        h.summary(h.small('Redeem Offline License Key (pck1...)')),
        h.div({ style: 'display:flex;gap:6px;margin-top:6px' },
          licIn,
          h.button({ type: 'button', onclick: () => importGrantToken(licIn.value, onPass) }, 'Activate')
        )
      ) : null,
      h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap' },
        h.button({ type: 'button', onclick: () => restorePurchases(onPass) }, 'Restore Purchases'),
        isSoft ? h.button({ type: 'button', onclick: () => snoozePaywall(src) }, 'Snooze 24h') : null
      ),
      h.small({ style: 'opacity:0.75' }, 'Core trackers, your local SQLite data, Store-ZIP backups, and Clinician exports remain free.')
    );
    paywallDlg = (ui.sheet || ui.modal)(node);
  };

  const gateCap = (cap, meta = {}, onPass = null) => {
    if (hasCap(cap)) { onPass?.(); return true; }
    if (entitle?.gate && !paywallDlg) {
      events.emit('paywall:open', { cap, ...meta, onPass });
      return false;
    }
    openPaywall({ cap, ...meta, onPass });
    return false;
  };

  const mintRoleLink = async (role = 'clinician_ro', days = 30) => {
    if (isGuest()) return ui.toast('Exit Guest Preview to issue delegation links');
    if (!can(PERM.VAULT_SEC)) return ui.toast('Only the vault owner can mint access links');
    const execMint = async () => {
      const { priv, pubSpki } = await ensureRbacKeypair();
      const nowSec = Math.floor(Date.now() / 1000), exp = nowSec + days * 86400, rid = crypto.randomUUID().slice(0, 12);
      const claims = { rid, role, iat: nowSec, exp, room: state.roomId || '' };
      const tok = await signPck1(claims, priv);
      await db.exec(
        `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`,
        [`role_${rid}`, 'role', Date.now(), '', JSON.stringify({ rid, role, exp, revoked: false })],
        ['vault_items']
      );
      await loadEntitlementsAndRoles();
      const payload = { tok, pubSpki, room: state.roomId || '' };
      const packed = share?.packLink ? await share.packLink(payload) : b64u(enc.encode(JSON.stringify(payload)));
      const fullUrl = `${location.origin}${location.pathname}#role=${packed}`;
      roleDlg?.close?.();
      const qrBox = h.div({ style: 'max-width:180px;margin:0 auto' });
      if (share?.qrSvg && ui.slotSvg) {
        try { ui.slotSvg(qrBox, await share.qrSvg(fullUrl)); } catch {}
      }
      const box = h.div({ style: 'display:grid;gap:10px;min-width:260px' },
        h.h3({ style: 'margin:0' }, role === 'coach' ? 'Coach Plan-Write Link' : 'Clinician Read-Only Link'),
        h.small(`Expires ${new Date(exp * 1000).toISOString().slice(0, 10)} · Scope: ${role === 'coach' ? 'Read Metrics + Write Plans/Schedules' : 'Strict Read-Only Summary'}`),
        qrBox,
        h.code({ style: 'font-size:11px;word-break:break-all;padding:6px;background:#8882;border-radius:6px' }, `${fullUrl.slice(0, 68)}...`),
        h.div({ style: 'display:flex;gap:6px;justify-content:flex-end' },
          h.button({ type: 'button', onclick: () => { roleDlg?.close?.(); roleDlg = null; } }, 'Close'),
          h.button({
            type: 'button',
            onclick: async () => {
              await navigator.clipboard?.writeText?.(fullUrl).catch(() => {});
              roleDlg?.close?.(); roleDlg = null;
              ui.toast('Delegation link copied');
            }
          }, 'Copy Link')
        )
      );
      roleDlg = ui.modal(box);
    };
    if (role === 'coach') return gateCap('role:mint', { src: 'delegate_coach' }, execMint);
    return execMint();
  };

  const revokeRole = async rid => {
    if (isGuest() || !can(PERM.VAULT_SEC)) return;
    const cur = issuedRoles.val.find(r => r.rid === rid);
    const meta = JSON.stringify({ rid, role: cur?.role || 'clinician_ro', exp: cur?.exp || 0, revoked: true, revTs: Date.now() });
    await db.exec(`INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`, [`role_${rid}`, 'role', Date.now(), '', meta], ['vault_items']);
    mesh.publish?.('role:revoke', { rid });
    await loadEntitlementsAndRoles();
    ui.toast('Delegated access revoked');
  };

  const exitDelegatedRole = async () => {
    await db.exec(`DELETE FROM kv_cfg WHERE k='active_role_sess'`, [], ['kv_cfg']).catch(() => {});
    roleSess.val = null;
    activeRole.val = 'owner';
    state.activeRole = 'owner';
    ui.toast('Exited delegated view');
  };

  const consumeHashTokens = async () => {
    if (isGuest()) return;
    const rawHash = location.hash.startsWith('#') ? location.hash.slice(1) : '';
    const params = new URLSearchParams(rawHash);
    const gTok = params.get('grant') || state.grantCallback;
    const rPack = params.get('role') || state.roleCallback;
    if (!gTok && !rPack) return;
    state.grantCallback = null; state.roleCallback = null;
    if (rawHash && (params.has('grant') || params.has('role'))) {
      params.delete('grant'); params.delete('role');
      const rem = params.toString();
      history.replaceState(null, '', `${location.pathname}${location.search}${rem ? `#${rem}` : ''}`);
    }
    if (gTok) await importGrantToken(gTok);
    if (rPack) {
      try {
        const obj = typeof rPack === 'object' ? rPack : share?.unpackLink ? await share.unpackLink(rPack) : JSON.parse(dec.decode(ub64u(rPack)));
        const claims = await verifyPck1(obj?.tok, obj?.pubSpki);
        if (!claims || (claims.exp && Date.now() / 1000 > claims.exp)) return ui.toast('Delegation link invalid or expired');
        const rev = await db.query(`SELECT meta FROM vault_items WHERE id=? AND kind='role'`, [`role_${claims.rid}`]).catch(() => []);
        if (rev[0]?.meta && JSON.parse(rev[0].meta).revoked) return ui.toast('Delegation link has been revoked');
        await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('active_role_sess',?)`, [JSON.stringify({ tok: obj.tok, pubSpki: obj.pubSpki })], ['kv_cfg']);
        if (obj.room && !state.roomId) { state.roomId = obj.room; events.emit('mesh:reconnect'); }
        await loadEntitlementsAndRoles();
        ui.toast(`Delegated ${claims.role.replace('_', ' ')} session active`);
      } catch { ui.toast('Could not parse role delegation link'); }
    }
  };

  const seedGuest = async (targetDb = db, persona = pickedPersona.val || defPersona()) => {
    let s = 42;
    const rnd = () => ((s = (s + 0x6d2b79f5) | 0, Math.imul(s ^ (s >>> 15), 1 | s)) >>> 0) / 4294967296;
    const now = Date.now(), yrNow = new Date(now).getUTCFullYear();
    const dayStr = d => new Date(now + d * 864e5).toISOString().slice(0, 10);
    const isRunner = persona === 'Runner', isLifter = persona === 'Strength Lifter';
    const stmts = [
      [`DELETE FROM sessions WHERE src='seed'`, []],
      [`DELETE FROM daily_bio WHERE meta LIKE '%"src":"seed"%'`, []],
      [`DELETE FROM catalog WHERE id LIKE 'seed_%'`, []],
      [`DELETE FROM schedule WHERE id LIKE 'seed_%'`, []]
    ];
    let lnPrev = 4.15, prevLoad = 220;

    for (let d = -44; d <= 0; d++) {
      const day = dayStr(d), ts = now + d * 864e5, dow = new Date(ts).getUTCDay();
      const rest = dow === 5 && d !== 0;
      const mode = rest ? 'rest'
        : d === -3 ? 'run'
        : d === -6 ? 'cycle'
        : d === -10 ? 'swim'
        : isRunner ? (d % 4 === 0 ? 'lift' : d % 5 === 0 ? 'kine' : 'run')
        : isLifter ? (d % 4 === 0 ? 'run' : d % 5 === 0 ? 'kine' : 'lift')
        : (d % 3 === 0 ? 'run' : d % 3 === 1 ? 'lift' : 'kine');

      const durMin = rest ? 0 : mode === 'run' ? (d === -3 ? 22 : isRunner ? 52 : 38) : mode === 'cycle' ? 65 : mode === 'swim' ? 34 : mode === 'lift' ? (isLifter ? 58 : 46) : 28;
      const rpe = rest ? 0 : +(d === -3 || dow === 6 ? 8.6 : 5.8 + rnd() * 2.1).toFixed(1);
      const load = Math.round(durMin * rpe);

      if (!rest) {
        const isLoop = mode === 'run' && d === -3;
        const track = isLoop ? Array.from({ length: 265 }, (_, i) => {
          const a = (i / 264) * Math.PI * 2;
          return [
            +(50.1109 + 0.00751 * Math.sin(a)).toFixed(6),
            +(8.6821 + 0.0117 * Math.cos(a)).toFixed(6),
            +(98 + 6 * Math.sin(a * 3)).toFixed(1),
            ts + i * 5000,
            Math.round(154 + 18 * (i / 264) + 3 * Math.sin(i * 0.2)),
            178,
            Math.round(282 + 12 * Math.sin(a * 2)),
            6
          ];
        }) : null;

        const wkIdx = (d + 44) >> 3;
        const metrics = mode === 'run'
          ? { distM: isLoop ? 5245 : Math.round(durMin * (isRunner ? 205 : 185)), eleGainM: isLoop ? 48 : 74, hrAvg: isLoop ? 168 : 152, hrMax: isLoop ? 183 : 174, cadAvg: 176, wattsAvg: isLoop ? 284 : 246, kcal: Math.round(durMin * 11.4), zones: [120, 660, 920, 480, 140], rpe }
          : mode === 'cycle'
          ? { distM: 34200, eleGainM: 310, hrAvg: 149, hrMax: 176, wattsAvg: 228, wattsMax: 540, cadAvg: 89, kcal: 690, zones: [300, 1400, 1300, 700, 200], rpe }
          : mode === 'swim'
          ? { distM: 1800, hrAvg: 144, hrMax: 166, kcal: 390, zones: [180, 780, 720, 300, 60], rpe }
          : mode === 'lift'
          ? { volLoad: Math.round(6400 + wkIdx * 380), kcal: Math.round(durMin * 6.8), hardSets: { quads: 4, chest: 4, lats: 3, glutes: 3, shoulders: 2 }, rpe }
          : { kcal: Math.round(durMin * 4.2), hardSets: { core: 3, glutes: 2 }, rpe };

        const details = mode === 'lift'
          ? {
            muscles: ['quads', 'chest', 'lats', 'glutes', 'shoulders'],
            sets: [
              { exId: 'bb_flat_press', w: 80 + wkIdx * 2.5, r: 6, unit: 'kg', rir: 1.5, done: 1 },
              { exId: 'bb_back_squat', w: 105 + wkIdx * 2.5, r: 5, unit: 'kg', rir: 1.5, done: 1 },
              { exId: 'db_row', w: 32 + wkIdx * 1, r: 8, unit: 'kg', rir: 2, done: 1 }
            ]
          }
          : isLoop ? { splits: [248, 251, 253, 250, 246] } : { muscles: mode === 'kine' ? ['core', 'glutes', 'hips'] : ['quads', 'calves'] };

        stmts.push([
          `INSERT OR REPLACE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          [`seed_${d}`, day, ts, durMin * 60, mode === 'lift' ? 'strength' : mode === 'kine' ? 'kine' : 'cardio', mode === 'kine' ? 'mobility' : mode, load, +(load * 0.68).toFixed(1), JSON.stringify(metrics), JSON.stringify(details), track ? JSON.stringify(track) : null, 'seed']
        ]);
      }

      const ln = +(4.16 + 0.45 * (lnPrev - 4.16) - 0.00048 * prevLoad + (rnd() - 0.5) * 0.065).toFixed(3);
      const rmssd = +Math.exp(ln).toFixed(1), rhr = Math.round(51 + (4.2 - ln) * 16);
      const rr320 = d === 0 ? Array.from({ length: 410 }, (_, i) => Math.round(785 + 34 * Math.sin(i * 1.23) + 26 * Math.sin(i * 0.49) + (rnd() - 0.5) * 8)) : null;
      stmts.push([
        `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
        [day, 'hrv', 'rmssd:ble', ln, JSON.stringify({ rmssd, ln, rhr, sqi: d === 0 ? 98 : 94, durS: d === 0 ? 322 : 90, posture: 'seated', rejected: false, rr: rr320, src: 'seed' }), 1]
      ]);
      if (d === -1) {
        const rrRej = Array.from({ length: 96 }, (_, i) => (i % 6 === 0 ? 1395 : Math.round(785 + (rnd() - 0.5) * 18)));
        stmts.push([
          `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
          [day, 'hrv', 'rmssd:ppg', +(ln - 0.12).toFixed(3), JSON.stringify({ rmssd: +(rmssd * 0.88).toFixed(1), ln: +(ln - 0.12).toFixed(3), rhr: rhr + 2, sqi: 74, durS: 75, posture: 'seated', rejected: true, rr: rrRej, src: 'seed' }), 4]
        ]);
      }
      stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`, [day, 'rhr', 'ble', rhr, '{"src":"seed"}', 1]]);

      const wkndShift = dow === 0 || dow === 6 ? 42 : 0, lateLoad = prevLoad > 310;
      const latMin = Math.round(11 + (lateLoad ? 21 : 0) + rnd() * 6), netMin = Math.round(458 - prevLoad * 0.065 + (rnd() - 0.5) * 22);
      stmts.push([
        `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
        [day, 'sleep', 'main', netMin, JSON.stringify({ bedMin: (1390 + wkndShift) % 1440, wakeMin: 430 + wkndShift, latMin, awakeMin: 14, nap: false, src: 'seed' }), 1]
      ]);
      if (lateLoad) {
        stmts.push([
          `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
          [day, 'factor', 'late_workout:-120', 1, JSON.stringify({ off_h: -2, key: 'late_workout', qty: 1, unit: 'session', src: 'seed' }), 2]
        ]);
      }
      if (dow === 6) {
        stmts.push([
          `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
          [day, 'factor', 'caffeine:-240', 2, JSON.stringify({ off_h: -4, key: 'caffeine', qty: 2, unit: 'cups', src: 'seed' }), 2]
        ]);
      }
      stmts.push([
        `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
        [day, 'steps', 'main', Math.round((isRunner ? 8900 : 7300) + rnd() * 5100), '{"src":"seed"}', 1]
      ]);
      const baseIn = (isRunner ? 2840 : 2620) - 120;
      const planKcal = Math.round(baseIn + (rest ? -120 : 80));
      const kcalIn = Math.round(planKcal + (rnd() - 0.5) * 240);
      const pG = 152, fG = 78, cG = Math.max(0, Math.round((kcalIn - 4 * pG - 9 * fG) / 4));
      const fibG = Math.round(Math.min(45, Math.max(22, (kcalIn / 1000) * 14)));
      stmts.push([
        `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
        [day, 'intake', 'food', kcalIn, JSON.stringify({ p: pG, f: fG, c: cG, fiber: fibG, is_complete_day: d !== -11 && d !== -23, items: [], src: 'seed' }), 1]
      ]);
      if (d >= -13) {
        const adh = Math.max(70, Math.min(100, Math.round(100 - (Math.abs(kcalIn - planKcal) / Math.max(1, planKcal)) * 100)));
        const spend = +(12.5 + rnd() * 4.5).toFixed(2);
        stmts.push([
          `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
          [day, 'nutrition', 'plan', planKcal, JSON.stringify({ p: pG, c: Math.max(0, Math.round((planKcal - 4 * pG - 9 * fG) / 4)), f: fG, fib: fibG, spend, currency: 'USD', bankedDelta: d === 0 ? -85 : 0, adherence: adh, src: 'seed' }), 1]
        ]);
      }
      stmts.push([
        `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
        [day, 'intake', 'fluid', Math.round(2500 + (rest ? 0 : durMin * 8.3) + (rnd() - 0.5) * 250), JSON.stringify({ tempC: 21, rhPct: 50, src: 'seed' }), 1]
      ]);
      if (d % 2 === 0 || d === 0) {
        const kg = +(76.9 - ((d + 44) / 44) * 0.7 + (rnd() - 0.5) * 0.35).toFixed(1), bf = +(14.6 - ((d + 44) / 44) * 0.4).toFixed(1);
        stmts.push([
          `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
          [day, 'body', 'weight', kg, JSON.stringify({ bf, bfSrc: 'CONSUMER_BIA', lbm: +(kg * (1 - bf / 100)).toFixed(1), girths: { waist: 81 }, src: 'seed' }), 1]
        ]);
      }
      lnPrev = ln; prevLoad = load;
    }

    const today = dayStr(0);
    for (const [m, sev, sets] of [['quads', 2, 4], ['chest', 1, 4], ['lats', 1, 3], ['glutes', 2, 3], ['hamstrings', 1, 2], ['shoulders', 0, 2]]) {
      stmts.push([
        `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
        [today, 'soreness', m, sev, JSON.stringify({ sev, sets, src: 'seed' }), 1]
      ]);
    }
    stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`, [today, 'readiness', 'main', 84, '{"subj":4,"ctx":[],"src":"seed"}', 1]]);
    stmts.push([`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,?,?,?,?,?,?)`, ['seed_iv_1', 'interval', '6x3m VO2 Cruise', 'quads,calves', 'none', '', '{"steps":"6x(180@4:Work,90@2:Rest)"}']]);
    stmts.push([`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,?,?,?,?,?,?)`, ['seed_tpl_1', 'tpl', 'Upper / Lower Prime', 'quads,chest,lats', 'barbell,dumbbell', '', '{"sets":[["bb_flat_press",4,6],["bb_back_squat",4,5],["db_row",3,8]]}']]);
    stmts.push([`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,?,?,?,?,?,?)`, ['seed_pantry_1', 'pantry', 'Baby Spinach', '', '', '', JSON.stringify({ qty: 250, unit: 'g', expTs: now + 2 * 864e5, costPerUnit: 0.012, src: 'seed' })]]);
    stmts.push([`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,?,?,?,?,?,?)`, ['seed_pantry_2', 'pantry', 'Chicken Breast', '', '', '', JSON.stringify({ qty: 600, unit: 'g', expTs: now + 3 * 864e5, costPerUnit: 0.011, src: 'seed' })]]);
    stmts.push([`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,?,?,?,?,?,?)`, ['seed_pantry_3', 'pantry', 'Greek Yogurt', '', '', '', JSON.stringify({ qty: 500, unit: 'g', expTs: now + 5 * 864e5, costPerUnit: 0.008, src: 'seed' })]]);
    stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,?,?)`, ['seed_sch_1', dayStr(1), isLifter ? 'strength' : 'cardio', isLifter ? 'seed_tpl_1' : 'seed_iv_1', '{"src":"seed"}']]);
    stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,?,?)`, ['seed_meal_0_0', today, 'meal', 'manual', JSON.stringify({ slot: 'breakfast', timeMin: 480, scale: 1, locked: false, batchMult: 1, prepMin: 10, label: 'Greek Yogurt Oat Bowl', kcal: 620, p: 42, c: 76, f: 16, fib: 10, cost: 3.4, src: 'seed' })]]);
    stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,?,?)`, ['seed_meal_0_1', today, 'meal', 'manual', JSON.stringify({ slot: 'dinner', timeMin: 1140, scale: 1.2, locked: false, batchMult: 2, prepMin: 25, label: 'Herb Chicken, Rice & Spinach Bowl', kcal: 840, p: 58, c: 92, f: 24, fib: 11, cost: 5.2, src: 'seed' })]]);
    stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,?,?)`, ['seed_meal_1_1', dayStr(1), 'meal', 'manual', JSON.stringify({ slot: 'lunch', timeMin: 780, scale: 1.2, locked: false, leftoverOf: 'seed_meal_0_1', batchMult: 1, prepMin: 0, label: 'Herb Chicken, Rice & Spinach Bowl (Leftover)', kcal: 840, p: 58, c: 92, f: 24, fib: 11, cost: 0, src: 'seed' })]]);
    stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,?,?)`, ['seed_meal_3_2', dayStr(3), 'meal', 'manual', JSON.stringify({ slot: 'dinner', timeMin: 1170, scale: 1, locked: true, batchMult: 1, prepMin: 0, label: 'Friday Pizza (Dining Out)', kcal: 900, p: 36, c: 104, f: 36, fib: 6, cost: 18, src: 'seed' })]]);

    const seedProf = {
      v: 1,
      persona,
      units: 'metric',
      bio: { birthYear: yrNow - 32, sex: null, kg: 76.2, cm: 178, cycleTrack: null },
      hr: { max: 186, rhr: 51, lthr: 171, model: 'karvonen', zones: null },
      train: {
        exp: isLifter ? 'int' : 'novice', split: 'upper_lower', format: 'circuit', tone: 'concise',
        durMin: 35, tempoBpm: 60, equip: ['bw', 'db', 'barbell', 'pullup'], injuries: [], calibrated: true
      },
      goals: { steps: 8000, sleepMin: 480, wakeTargetMin: 430, streak: true },
      privacy: { cohortShare: false, photoBackup: false, reportMute: false },
      _meta: {
        persona: { ts: now, src: 'day0', snoozeUntil: 0 },
        'bio.birthYear': { ts: now, src: 'day0', snoozeUntil: 0 },
        'bio.kg': { ts: now, src: 'wearable', snoozeUntil: 0 },
        'hr.rhr': { ts: now, src: 'wearable', snoozeUntil: 0 },
        'hr.max': { ts: now, src: 'passive', snoozeUntil: 0 },
        'hr.lthr': { ts: now, src: 'passive', snoozeUntil: 0 },
        'train.equip': { ts: now, src: 'day0', snoozeUntil: 0 }
      }
    };
    const seedEnergy = {
      sex: 'm', age: 32, hCm: 178, actFactor: isRunner ? 1.725 : 1.55,
      goal: isLifter ? 'lean_gain' : 'recomp', goalPct: isLifter ? 0.08 : -0.03,
      modality: isRunner ? 'endurance' : 'strength',
      dietPref: 'balanced', carbCycle: true, targetW: 76,
      tdee: isRunner ? 2840 : 2620, tdeeMode: 'adaptive', phaseStart: dayStr(-44),
      lastEval: dayStr(-7), pendingCheckIn: null
    };
    const tKcal = isRunner ? 2800 : 2580, rKcal = tKcal - 200;
    const seedNutri = {
      aMask: 0, dMask: 1, eqMask: 0b10011111, excludedIngs: [],
      slotMaxMin: { breakfast: 15, lunch: 25, dinner: 40, snack: 10 },
      ifWindow: null,
      targets: {
        train: { kcal: tKcal, p: 152, c: Math.round((tKcal - 152 * 4 - 78 * 9) / 4), f: 78, fib: 36 },
        rest: { kcal: rKcal, p: 152, c: Math.round((rKcal - 152 * 4 - 78 * 9) / 4), f: 78, fib: 34 }
      },
      freq: 3, prePostSnack: true, budget: 110, currency: 'USD',
      themes: [0, 4, 0, 0, 0, 0, 0], variety: 0.35
    };
    stmts.push([`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)`, ['profile', JSON.stringify(seedProf)]]);
    stmts.push([`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)`, ['energy_cfg', JSON.stringify(seedEnergy)]]);
    stmts.push([`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)`, ['nutri_cfg', JSON.stringify(seedNutri)]]);

    await targetDb.batch(stmts, ['sessions', 'daily_bio', 'catalog', 'schedule', 'kv_cfg', 'profile']);
  };

  const enterGuest = async (persona = pickedPersona.val || defPersona()) => {
    if (!guest?.enter) return ui.toast('Guest virtualizer unavailable in kernel');
    pickedPersona.val = persona;
    await guest.enter(seedGuest, persona);
    const [, widgets] = PERSONAS[persona] || PERSONAS['Holistic Health'];
    setPref('home_widgets', { order: widgets, hidden: [] });
    ui.toast(`Guest Preview active (${persona})`);
  };

  const clearGuestSeed = async () => {
    if (!isGuest()) return;
    await db.batch([
      [`DELETE FROM sessions WHERE src='seed'`, []],
      [`DELETE FROM daily_bio WHERE meta LIKE '%"src":"seed"%'`, []],
      [`DELETE FROM catalog WHERE id LIKE 'seed_%'`, []],
      [`DELETE FROM schedule WHERE id LIKE 'seed_%'`, []]
    ], ['sessions', 'daily_bio', 'catalog', 'schedule']);
    ui.toast('Demo data cleared — blank slate ready');
  };

  const exitGuest = async (claim = false) => {
    if (!guest?.exit) return;
    await guest.exit(claim);
    ui.toast(claim ? 'Your logged entries were claimed into the pairing outbox' : 'Exited Guest Preview');
  };

  const aesEnc = async obj => {
    if (!vaultKey) return null;
    const iv = rand(12), ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, vaultKey, enc.encode(JSON.stringify(obj)));
    return JSON.stringify({ iv: b64u(iv), ct: b64u(ct) });
  };

  const aesDec = async raw => {
    if (!vaultKey || !raw) return null;
    const { iv, ct } = JSON.parse(raw);
    return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ub64u(iv) }, vaultKey, ub64u(ct))));
  };

  const derivePrf = async prfBytes => {
    if (!prfBytes || isGuest() || !can(PERM.VAULT_SEC)) return;
    const raw = prfBytes instanceof Uint8Array || prfBytes instanceof ArrayBuffer ? prfBytes : ub64u(prfBytes);
    const base = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey', 'deriveBits']);
    const salt = enc.encode(`pocket-vault-v1:${authCfg().rpId}`);
    vaultKey = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('aes-gcm-vault') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const roomBits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('trystero-room') }, base, 256);
    prfRoomSecret = b64u(roomBits);
    hasPrfRoom.val = true;
  };

  const syncAuthState = async (tokens = null) => {
    if (isGuest()) {
      state.auth = { status: 'guest-preview', provider: null, user: { sub: 'guest', name: `${guestVal()} Preview`, email: '' }, unlocked: false, accessToken: null };
      return;
    }
    const s = authSess.val;
    let t = tokens;
    if (!t && vaultKey && encTokensRaw) t = await aesDec(encTokensRaw).catch(() => null);
    state.auth = {
      status: s ? 'signed-in' : 'guest',
      provider: s?.provider || (unlocked.val && vaultKey ? 'passkey' : null),
      user: s ? { sub: s.sub, name: s.name, email: s.email } : null,
      unlocked: !!(unlocked.val || vaultKey),
      role: activeRole.val,
      tier: planTier.val,
      accessToken: t?.accessToken || state.auth?.accessToken || null
    };
    events.emit('auth:changed', { status: state.auth.status, provider: state.auth.provider, unlocked: state.auth.unlocked, role: activeRole.val, tier: planTier.val });
  };

  const parseCreateOpts = j => PublicKeyCredential.parseCreationOptionsFromJSON ? PublicKeyCredential.parseCreationOptionsFromJSON(j) : {
    ...j, challenge: ub64u(j.challenge), user: { ...j.user, id: ub64u(j.user.id) },
    excludeCredentials: (j.excludeCredentials || []).map(c => ({ ...c, id: ub64u(c.id) })),
    extensions: j.extensions?.prf ? { prf: { eval: { first: ub64u(j.extensions.prf.eval.first) } } } : undefined
  };

  const parseGetOpts = j => PublicKeyCredential.parseRequestOptionsFromJSON ? PublicKeyCredential.parseRequestOptionsFromJSON(j) : {
    ...j, challenge: ub64u(j.challenge),
    allowCredentials: (j.allowCredentials || []).map(c => ({ ...c, id: ub64u(c.id) })),
    extensions: j.extensions?.prf ? { prf: { eval: { first: ub64u(j.extensions.prf.eval.first) } } } : undefined
  };

  const registerPasskey = async () => {
    if (isGuest() || !can(PERM.VAULT_SEC)) return ui.toast('Owner vault required to register passkeys');
    try {
      const { rpId } = authCfg(), salt = b64u(rand(32)), u = authSess.val;
      const jsonOpts = {
        rp: { id: rpId, name: config?.name || 'Zero-Cloud Pocket Hub' },
        user: { id: b64u(rand(16)), name: u?.email || 'athlete@local', displayName: u?.name || 'Pocket Athlete' },
        challenge: b64u(rand(32)),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: authCreds.val.map(c => ({ type: 'public-key', id: c.id })),
        extensions: { prf: { eval: { first: salt } } }
      };
      const native = state.phoneId ? await mesh.rpc('auth', 'passkey', ['create', jsonOpts]).catch(() => null) : null;
      let id, spki = '', prfOut;
      if (native?.id) {
        id = native.id;
        spki = native.response?.publicKey || '';
        prfOut = native.clientExtensionResults?.prf?.results?.first;
      } else {
        const cred = await navigator.credentials.create({ publicKey: parseCreateOpts(jsonOpts) });
        id = cred.id || b64u(cred.rawId);
        const pk = cred.response.getPublicKey?.();
        if (pk) spki = b64u(pk);
        prfOut = cred.getClientExtensionResults?.()?.prf?.results?.first;
      }
      const next = [...authCreds.val, { id, spki, salt, label: `Passkey ${authCreds.val.length + 1}`, createdAt: Date.now() }];
      authCreds.val = next;
      await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('auth_creds',?)`, [JSON.stringify(next)], ['kv_cfg']);
      if (prfOut) { await derivePrf(prfOut); unlocked.val = true; await loadPhotos(); }
      await syncAuthState();
      ui.toast(prfOut ? 'Passkey created & vault unlocked (PRF)' : 'Passkey created');
    } catch (e) { ui.toast(`Passkey setup failed: ${e?.message || 'cancelled'}`); }
  };

  const unlockPasskey = async (mediation = 'optional') => {
    if (isGuest() || !can(PERM.VAULT_SEC)) return;
    const creds = authCreds.val;
    if (!creds.length && mediation !== 'conditional') return ui.toast('No passkeys registered yet');
    try {
      const { rpId } = authCfg(), chal = b64u(rand(32)), primarySalt = creds[0]?.salt || b64u(rand(32));
      const jsonOpts = {
        rpId, challenge: chal, userVerification: 'required',
        ...(mediation === 'conditional' ? {} : { allowCredentials: creds.map(c => ({ type: 'public-key', id: c.id })) }),
        extensions: { prf: { eval: { first: primarySalt } } }
      };
      const native = mediation !== 'conditional' && state.phoneId ? await mesh.rpc('auth', 'passkey', ['get', jsonOpts]).catch(() => null) : null;
      let id, authData, clientData, sig, prfOut;
      if (native?.id) {
        id = native.id;
        authData = ub64u(native.response.authenticatorData);
        clientData = ub64u(native.response.clientDataJSON);
        sig = ub64u(native.response.signature);
        prfOut = native.clientExtensionResults?.prf?.results?.first;
      } else {
        condAbort?.abort();
        condAbort = new AbortController();
        const cred = await navigator.credentials.get({ publicKey: parseGetOpts(jsonOpts), mediation, signal: condAbort.signal });
        if (!cred) return;
        id = cred.id || b64u(cred.rawId);
        authData = new Uint8Array(cred.response.authenticatorData);
        clientData = new Uint8Array(cred.response.clientDataJSON);
        sig = new Uint8Array(cred.response.signature);
        prfOut = cred.getClientExtensionResults?.()?.prf?.results?.first;
      }
      const rec = creds.find(c => c.id === id);
      if (rec?.spki) {
        const cdHash = new Uint8Array(await sha256Buf(clientData));
        const signed = new Uint8Array(authData.length + cdHash.length);
        signed.set(authData, 0); signed.set(cdHash, authData.length);
        const pub = await crypto.subtle.importKey('spki', ub64u(rec.spki), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
        const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, derToRawP256(sig), signed);
        if (!ok) throw new Error('Offline signature verification failed');
      }
      if (prfOut) await derivePrf(prfOut);
      unlocked.val = true;
      await Promise.all([loadPhotos(), syncAuthState()]);
      if (mediation !== 'conditional') ui.toast(prfOut ? 'Vault unlocked via Passkey PRF' : 'Unlocked via Passkey');
    } catch (e) {
      if (mediation !== 'conditional' && e?.name !== 'AbortError') ui.toast(`Passkey unlock failed: ${e?.message || 'cancelled'}`);
    }
  };

  const revokePasskey = async id => {
    if (isGuest() || !can(PERM.VAULT_SEC)) return;
    const { rpId } = authCfg();
    const next = authCreds.val.filter(c => c.id !== id);
    authCreds.val = next;
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('auth_creds',?)`, [JSON.stringify(next)], ['kv_cfg']);
    await PublicKeyCredential?.signalUnknownCredential?.({ rpId, credentialId: id }).catch(() => {});
    if (authSess.val?.sub) {
      await PublicKeyCredential?.signalAllAcceptedCredentials?.({ rpId, userId: b64u(enc.encode(authSess.val.sub)), allAcceptedCredentialIds: next.map(c => c.id) }).catch(() => {});
    }
    ui.toast('Passkey removed');
  };

  const applySsoSession = async ({ provider, idToken, accessToken, refreshToken, user, expectedNonce }) => {
    let u = user || {};
    if (idToken) {
      const p = JSON.parse(dec.decode(ub64u(idToken.split('.')[1] || '')));
      if (expectedNonce && p.nonce && p.nonce !== expectedNonce) throw new Error('OAuth nonce mismatch');
      u = { sub: p.sub || u.sub, email: p.email || u.email || '', name: p.name || u.name || p.email?.split('@')[0] || provider, exp: p.exp || 0 };
    }
    const sess = { provider, sub: u.sub || crypto.randomUUID(), name: u.name || provider, email: u.email || '', exp: u.exp || 0 };
    authSess.val = sess;
    const stmts = [[`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('auth_session',?)`, [JSON.stringify(sess)]]];
    if (accessToken || refreshToken) {
      const wrapped = await aesEnc({ accessToken, refreshToken });
      if (wrapped) { encTokensRaw = wrapped; stmts.push([`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('auth_tokens_enc',?)`, [wrapped]]); }
    }
    await db.batch(stmts, ['kv_cfg']);
    await syncAuthState({ accessToken, refreshToken });
    ui.toast(`Signed in with ${provider === 'apple' ? 'Apple' : 'Google'}`);
  };

  const startSso = async provider => {
    if (isGuest() || !can(PERM.VAULT_SEC)) return ui.toast('Owner vault required to sign in');
    const cfg = authCfg();
    if (state.phoneId) {
      try {
        const res = await mesh.rpc('auth', 'sso', [provider, provider === 'google' ? ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/fitness.activity.read'] : ['email', 'name']]);
        if (res?.idToken || res?.user) return applySsoSession({ ...res, provider });
      } catch {}
    }
    const clientId = provider === 'google' ? cfg.googleClientId : cfg.appleClientId;
    if (!clientId) return ui.toast(`Configure ${provider}ClientId in #app auth`);
    const st = b64u(rand(16)), nonce = b64u(rand(16)), verifier = b64u(rand(48));
    const challenge = b64u(await sha256Buf(verifier));
    sessionStorage.pk_oauth = JSON.stringify({ provider, st, nonce, verifier, ts: Date.now() });
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: cfg.brokerUrl || cfg.redirectUri, state: st, nonce });
    if (provider === 'google') {
      q.set('response_type', 'code'); q.set('code_challenge', challenge); q.set('code_challenge_method', 'S256');
      q.set('scope', 'openid email profile');
      location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
    } else {
      q.set('response_type', 'code id_token');
      q.set('response_mode', cfg.brokerUrl ? 'form_post' : 'fragment');
      q.set('scope', cfg.brokerUrl ? 'name email' : 'openid');
      location.assign(`https://appleid.apple.com/auth/authorize?${q}`);
    }
  };

  const consumeAuthCallback = async () => {
    if (isGuest() || !can(PERM.VAULT_SEC)) return;
    const cb = state.authCallback;
    if (!cb) return;
    state.authCallback = null;
    if (cb.error) return ui.toast(`SSO error: ${cb.error}`);
    let saved = null;
    try { saved = JSON.parse(sessionStorage.pk_oauth || 'null'); } catch {}
    sessionStorage.removeItem('pk_oauth');
    if (!saved || saved.st !== cb.state || Date.now() - saved.ts > 600000) return ui.toast('OAuth state expired or invalid');
    try {
      let idToken = cb.id_token, accessToken = cb.access_token, refreshToken = '';
      if (cb.code && !idToken) {
        const cfg = authCfg(), ep = cfg.brokerUrl || (saved.provider === 'google' ? 'https://oauth2.googleapis.com/token' : '');
        if (!ep) throw new Error('Broker URL required for code exchange');
        const body = new URLSearchParams({
          grant_type: 'authorization_code', code: cb.code, code_verifier: saved.verifier,
          client_id: saved.provider === 'google' ? cfg.googleClientId : cfg.appleClientId,
          redirect_uri: cfg.brokerUrl || cfg.redirectUri
        });
        const r = await fetch(ep, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
        if (!r.ok) throw new Error(`Token exchange ${r.status}`);
        const tok = await r.json();
        idToken = tok.id_token || idToken; accessToken = tok.access_token || accessToken; refreshToken = tok.refresh_token || '';
      }
      await applySsoSession({ provider: saved.provider, idToken, accessToken, refreshToken, expectedNonce: saved.nonce });
    } catch (e) { ui.toast(`SSO sign-in failed: ${e?.message || 'error'}`); }
  };

  const signOut = async () => {
    if (!can(PERM.VAULT_SEC)) return;
    authSess.val = null; encTokensRaw = '';
    await db.batch([[`DELETE FROM kv_cfg WHERE k IN ('auth_session','auth_tokens_enc')`, []]], ['kv_cfg']);
    lockVault();
    state.auth = { status: 'guest', provider: null, user: null, unlocked: false, role: activeRole.val, tier: planTier.val, accessToken: null };
    events.emit('auth:changed', { status: 'guest', provider: null, unlocked: false, role: activeRole.val, tier: planTier.val });
    ui.toast('Signed out');
  };

  const crc32 = u8 => {
    let c = 0xffffffff;
    for (const b of u8) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
    return (c ^ 0xffffffff) >>> 0;
  };

  const zipStore = entries => {
    const locals = [], cds = [];
    let off = 0, cdLen = 0;
    for (const { name, data } of entries) {
      const nb = enc.encode(name), crc = crc32(data), sz = data.byteLength;
      const lh = new Uint8Array(30 + nb.length), ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true); ldv.setUint16(4, 20, true); ldv.setUint16(6, 0x0800, true);
      ldv.setUint32(14, crc, true); ldv.setUint32(18, sz, true); ldv.setUint32(22, sz, true); ldv.setUint16(26, nb.length, true);
      lh.set(nb, 30); locals.push(lh, data);
      const ch = new Uint8Array(46 + nb.length), cdv = new DataView(ch.buffer);
      cdv.setUint32(0, 0x02014b50, true); cdv.setUint16(4, 20, true); cdv.setUint16(6, 20, true); cdv.setUint16(8, 0x0800, true);
      cdv.setUint32(16, crc, true); cdv.setUint32(20, sz, true); cdv.setUint32(24, sz, true);
      cdv.setUint16(28, nb.length, true); cdv.setUint32(42, off, true);
      ch.set(nb, 46); cds.push(ch); off += lh.length + sz; cdLen += ch.length;
    }
    const eo = new Uint8Array(22), edv = new DataView(eo.buffer);
    edv.setUint32(0, 0x06054b50, true); edv.setUint16(8, entries.length, true); edv.setUint16(10, entries.length, true);
    edv.setUint32(12, cdLen, true); edv.setUint32(16, off, true);
    return new Blob([...locals, ...cds, eo], { type: 'application/zip' });
  };

  const unzipStore = u8 => {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), files = {};
    let e = u8.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('Invalid ZIP archive');
    let p = dv.getUint32(e + 16, true), n = dv.getUint16(e + 10, true);
    for (let i = 0; i < n; i++) {
      const m = dv.getUint16(p + 10, true), sz = dv.getUint32(p + 20, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      const lh = dv.getUint32(p + 42, true), name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
      const off = lh + 30 + dv.getUint16(lh + 26, true) + dv.getUint16(lh + 28, true);
      if (m === 0) files[name] = u8.subarray(off, off + sz);
      p += 46 + nl + el + cl;
    }
    return files;
  };

  const refreshQuota = async () => { quota.val = await assets.quota().catch(() => quota.val); };
  const clearPhotoUrls = () => { photoUrls.forEach(u => URL.revokeObjectURL(u)); photoUrls.clear(); };
  const lockVault = () => {
    condAbort?.abort(); condAbort = null;
    paywallDlg?.close?.(); paywallDlg = null;
    roleDlg?.close?.(); roleDlg = null;
    pairDlg?.close?.(); pairDlg = null;
    day0Dlg?.close?.(); day0Dlg = null;
    secretBuf = ''; vaultKey = null; prfRoomSecret = ''; encTokensRaw = ''; rbacKeyRaw = ''; hasPrfRoom.val = false;
    unlocked.val = false; clearPhotoUrls(); photos.val = [];
    if (state.auth) state.auth = { ...state.auth, unlocked: false, accessToken: null };
  };

  const getNotifCfg = () => ({ ...DEF_NOTIF, ...(state.notifCfg || {}), ch: { ...DEF_NOTIF.ch, ...(state.notifCfg?.ch || {}) } });
  const getQuietCfg = () => ({ ...DEF_QUIET, ...(state.quietHours || {}), allow: [...(state.quietHours?.allow || DEF_QUIET.allow)] });

  const saveNotifCfg = async patch => {
    if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only delegated view');
    const cur = getNotifCfg(), next = { ...cur, ...patch, ch: { ...cur.ch, ...(patch.ch || {}) } };
    state.notifCfg = next;
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('notif_cfg',?)`, [JSON.stringify(next)], ['kv_cfg']);
  };

  const saveQuietCfg = async patch => {
    if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only delegated view');
    const cur = getQuietCfg(), next = { ...cur, ...patch, allow: patch.allow ? [...patch.allow] : cur.allow };
    const nNext = { ...getNotifCfg(), quiet: [next.startM, next.endM], autoSleep: next.syncSleep ? 1 : 0 };
    state.quietHours = next;
    state.notifCfg = nNext;
    await db.batch([
      [`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('quiet_hours',?)`, [JSON.stringify(next)]],
      [`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('notif_cfg',?)`, [JSON.stringify(nNext)]]
    ], ['kv_cfg']);
  };

  const saveJitaiCfg = async patch => {
    if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only delegated view');
    const next = { ...jitaiCfg.val, ...patch };
    jitaiCfg.val = next;
    if (jitai?.setCfg) await jitai.setCfg(patch);
    else await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('jitai_cfg',?)`, [JSON.stringify(next)], ['kv_cfg']);
  };

  const resetJitai = async () => {
    if (!can(PERM.WRITE_OWN)) return;
    jitaiMem.val = {};
    if (jitai?.reset) await jitai.reset();
    else await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('jitai_state','{}')`, [], ['kv_cfg']);
    ui.toast('Learned reminder timings reset');
  };

  const toggleQuietAllow = (tag, checked) => {
    const set = new Set(getQuietCfg().allow);
    checked ? set.add(tag) : set.delete(tag);
    return saveQuietCfg({ allow: [...set] });
  };

  const toggleNotifCh = async (key, checked) => {
    if (!can(PERM.WRITE_OWN)) return;
    if (key === 'web' && checked && globalThis.Notification?.permission === 'default') {
      const p = await Notification.requestPermission().catch(() => 'denied');
      if (p !== 'granted') return ui.toast('Browser notifications denied');
    }
    await saveNotifCfg({ ch: { [key]: checked ? 1 : 0 } });
  };

  const applyPersona = async (name, { silentGate = false, skipPatch = false } = {}) => {
    if (!PERSONAS[name]) return;
    const [packs, widgets] = PERSONAS[name];
    const execApply = async () => {
      pickedPersona.val = name;
      lastAppliedPersona = name;
      for (const p of PACKS) {
        const want = isGuest() || (packs.includes(p) && hasCap(p === 'opt-in:social' && state.cohortId ? 'cohort:access' : p));
        await window.pocketPlug?.togglePack?.(p, want);
      }
      setPref('home_widgets', { order: widgets, hidden: [] });
      if (!skipPatch) await profPatch({ persona: name }, 'manual');
      if (isGuest()) await seedGuest(db, name);
      ui.toast(`Applied ${name} preset${isGuest() ? ' (re-seeded 45d demo)' : ''}`);
    };
    if (!silentGate && !isGuest() && packs.includes('opt-in:pro-lab') && !hasCap('opt-in:pro-lab')) {
      setPref('home_widgets', { order: widgets, hidden: [] });
      return gateCap('opt-in:pro-lab', { src: 'persona_power' }, execApply);
    }
    await execApply();
  };

  const loadCfg = async (resetIfMissing = false) => {
    const rows = await db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('profile','pin_hash','photo_backup','notif_cfg','quiet_hours','jitai_cfg','jitai_state','auth_creds','auth_session','auth_tokens_enc')`).catch(() => []);
    const map = Object.fromEntries(rows.map(r => [r.k, r.v]));
    const ownerOk = !isGuest() && activeRole.val === 'owner';

    let rawProf = null;
    try { rawProf = map.profile ? JSON.parse(map.profile) : null; } catch {}
    const mergedP = rawProf ? mergeProf(rawProf) : resetIfMissing ? mergeProf(null) : mergeProf(profileVal());
    if (rawProf?.privacy?.photoBackup == null && map.photo_backup === '1') mergedP.privacy.photoBackup = true;
    const prevApplied = lastAppliedPersona;
    syncProfState(mergedP);
    if (mergedP.persona) {
      pickedPersona.val = mergedP.persona;
      if (prevApplied === null) lastAppliedPersona = mergedP.persona;
    }

    pinHash.val = ownerOk ? (map.pin_hash || '') : '';
    photoBak.val = ownerOk && !!mergedP.privacy.photoBackup;
    encTokensRaw = ownerOk ? (map.auth_tokens_enc || '') : '';
    try { authCreds.val = ownerOk ? (map.auth_creds ? JSON.parse(map.auth_creds) : []) : []; } catch { authCreds.val = []; }
    try { authSess.val = ownerOk ? (map.auth_session ? JSON.parse(map.auth_session) : null) : null; } catch { authSess.val = null; }
    if (map.notif_cfg) {
      try { state.notifCfg = { ...DEF_NOTIF, ...JSON.parse(map.notif_cfg) }; } catch {}
    } else if (!state.notifCfg) state.notifCfg = { ...DEF_NOTIF };
    if (map.quiet_hours) {
      try { state.quietHours = { ...DEF_QUIET, ...JSON.parse(map.quiet_hours) }; } catch {}
    } else if (!state.quietHours) {
      const n = getNotifCfg();
      state.quietHours = { ...DEF_QUIET, startM: n.quiet[0], endM: n.quiet[1], syncSleep: !!n.autoSleep };
    }
    try { jitaiCfg.val = { ...DEF_JITAI, ...(jitai?.cfg || {}), ...(map.jitai_cfg ? JSON.parse(map.jitai_cfg) : {}) }; } catch {}
    try { jitaiMem.val = { ...(jitai?.state || {}), ...(map.jitai_state ? JSON.parse(map.jitai_state) : {}) }; } catch {}
    await loadEntitlementsAndRoles();
    await syncAuthState();

    if (!isGuest() && can(PERM.WRITE_OWN) && prevApplied !== null && mergedP.persona && mergedP.persona !== prevApplied && mergedP._meta?.persona?.src === 'passive') {
      await applyPersona(mergedP.persona, { silentGate: true, skipPatch: true });
    }
  };

  const checkPersonaEvolution = async () => {
    if (evoBusy || isGuest() || !can(PERM.WRITE_OWN) || state.cardioActive || state.kineActive || state.strWid) return;
    const cur = getProf().persona;
    if (!cur || cur === 'Power User' || !PERSONAS[cur]) return;
    evoBusy = true;
    try {
      const rows = await db.query(`SELECT ts,kind FROM sessions WHERE kind IN ('cardio','strength','kine') AND src!='seed' ORDER BY ts ASC`).catch(() => []);
      if (rows.length < 8) return;
      const now = Date.now(), sig = `${cur}:${rows.length}:${rows[rows.length - 1]?.ts || 0}`;
      if (sig === lastEvoSig || now - Number(rows[0].ts || now) < 30 * 864e5) return;
      lastEvoSig = sig;
      const recent = rows.filter(r => Number(r.ts || 0) >= now - 30 * 864e5), tot = recent.length;
      if (tot < 6) return;
      let cardio = 0, strength = 0, kine = 0;
      for (const r of recent) {
        if (r.kind === 'cardio') cardio++;
        else if (r.kind === 'strength') strength++;
        else if (r.kind === 'kine') kine++;
      }
      let suggested = null, pct = 0;
      if (cur === 'Runner') {
        const out = strength + kine;
        if (out / tot > 0.35) {
          pct = Math.round((out / tot) * 100);
          suggested = strength / tot >= 0.25 && cardio / tot >= 0.25 ? 'Power User' : strength >= kine ? 'Strength Lifter' : 'Holistic Health';
        }
      } else if (cur === 'Strength Lifter') {
        const out = cardio + kine;
        if (out / tot > 0.35) {
          pct = Math.round((out / tot) * 100);
          suggested = cardio / tot >= 0.25 && strength / tot >= 0.25 ? 'Power User' : cardio >= kine ? 'Runner' : 'Holistic Health';
        }
      } else if (cur === 'Holistic Health') {
        if (cardio / tot > 0.55) { suggested = 'Runner'; pct = Math.round((cardio / tot) * 100); }
        else if (strength / tot > 0.55) { suggested = 'Strength Lifter'; pct = Math.round((strength / tot) * 100); }
        else if (cardio / tot >= 0.25 && strength / tot >= 0.25 && kine / tot < 0.2) { suggested = 'Power User'; pct = Math.round(((cardio + strength) / tot) * 100); }
      }
      if (suggested && suggested !== cur) {
        profPropose('persona', suggested, `${pct}% of your last 30d sessions fall outside ${cur} — switch preset to ${suggested}?`, 3);
      }
    } finally { evoBusy = false; }
  };

  const loadPhotos = async () => {
    if (!unlocked.val || isGuest() || !can(PERM.VAULT_SEC)) return;
    const rows = await db.query(`SELECT id,ts,hash,meta FROM vault_items WHERE kind='photo' ORDER BY ts DESC`).catch(() => []);
    const list = [];
    for (const r of rows) {
      let src = photoUrls.get(r.hash);
      if (!src) {
        const f = await assets.get(r.hash).catch(() => null);
        if (f) { src = URL.createObjectURL(f); photoUrls.set(r.hash, src); }
      }
      list.push({ ...r, src, meta: JSON.parse(r.meta || '{}') });
    }
    photos.val = list;
    if (!cmpA.val && list[0]) cmpA.val = list[0].id;
    if (!cmpB.val && list[1]) cmpB.val = list[1].id;
  };

  const uploadPhoto = async file => {
    if (!file || isGuest() || !can(PERM.VAULT_SEC)) return;
    const bmp = await createImageBitmap(file);
    const cv = new OffscreenCanvas(bmp.width, bmp.height);
    cv.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
    const webp = await cv.convertToBlob({ type: 'image/webp', quality: 0.82 });
    const hash = await assets.put(webp), day = new Date().toISOString().slice(0, 10);
    await db.exec(
      `INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`,
      [crypto.randomUUID(), 'photo', Date.now(), hash, JSON.stringify({ day })],
      ['vault_items']
    );
    await Promise.all([loadPhotos(), refreshQuota()]);
    ui.toast('Photo saved (EXIF stripped)');
  };

  const destructivePinReset = async () => {
    if (isGuest() || !can(PERM.VAULT_SEC)) return;
    if (!confirm('Resetting a forgotten PIN permanently deletes all encrypted progress photos. Continue?')) return;
    const rows = await db.query(`SELECT hash FROM vault_items WHERE kind='photo'`).catch(() => []);
    for (const r of rows) if (r.hash) await assets.del(r.hash);
    await db.batch([[`DELETE FROM vault_items WHERE kind='photo'`, []], [`DELETE FROM kv_cfg WHERE k='pin_hash'`, []]], ['vault_items', 'kv_cfg']);
    pinHash.val = ''; lockVault(); await refreshQuota();
    ui.toast('PIN reset and photos purged');
  };

  const discoverTables = async () => {
    const rows = await db.query(`SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`);
    return rows.filter(r => /^[a-zA-Z_]\w*$/.test(r.name)).sort((a, b) => /\bREFERENCES\b/i.test(a.sql) - /\bREFERENCES\b/i.test(b.sql));
  };

  const exportBackup = async () => {
    if (!can(PERM.WRITE_OWN) && !isGuest()) return ui.toast('Full archive export requires owner access');
    const tables = await discoverTables(), dump = { v: 1, ts: Date.now(), tables: {}, manifest: { photosIncluded: photoBak.val } };
    for (const { name } of tables) {
      const rows = await db.query(`SELECT * FROM ${name}`);
      dump.tables[name] = name === 'kv_cfg'
        ? rows.filter(r => !['auth_tokens_enc', 'rbac_keypair', 'active_role_sess'].includes(r.k))
        : name === 'vault_items' && !can(PERM.VAULT_SEC)
        ? rows.filter(r => r.kind !== 'photo')
        : rows;
    }
    const entries = [{ name: 'db.json', data: enc.encode(JSON.stringify(dump)) }];
    const items = (dump.tables.vault_items || []).filter(r => r.hash && (r.kind !== 'photo' || (photoBak.val && can(PERM.VAULT_SEC))));
    for (const r of items) {
      const blob = await assets.get(r.hash).catch(() => null);
      if (blob) entries.push({ name: `assets/${r.hash}`, data: new Uint8Array(await blob.arrayBuffer()) });
    }
    dlBlob(zipStore(entries), `pocket-backup-${new Date().toISOString().slice(0, 10)}.zip`);
    ui.toast(`Backup exported (${entries.length - 1} assets)`);
  };

  const exportSnap = async () => {
    if (isGuest()) return ui.toast('snap.sqlite requires a live paired companion');
    if (!can(PERM.VAULT_SEC)) return ui.toast('Raw SQLite snapshot requires owner access');
    try {
      const raw = await mesh.rpc('db', 'exportSnap', []);
      const blob = raw instanceof Blob ? raw : new Blob(Array.isArray(raw) ? raw : [raw], { type: 'application/x-sqlite3' });
      dlBlob(blob, `snap-${new Date().toISOString().slice(0, 10)}.sqlite`);
    } catch { ui.toast('Companion offline for snap.sqlite'); }
  };

  const restoreBackup = async file => {
    if (!file) return;
    if (!can(PERM.WRITE_OWN)) return ui.toast('Restore blocked in delegated read/plan view');
    const u8 = new Uint8Array(await file.arrayBuffer());
    let dump, fileMap = {};
    if (u8[0] === 0x50 && u8[1] === 0x4b) {
      fileMap = unzipStore(u8);
      dump = JSON.parse(dec.decode(fileMap['db.json']));
      for (const [k, v] of Object.entries(fileMap)) if (k.startsWith('assets/')) await assets.put(new Blob([v]));
    } else dump = JSON.parse(dec.decode(u8));
    const schema = await discoverTables(), order = schema.map(s => s.name);
    const idTables = new Set(schema.filter(s => /\bid\s+TEXT\s+PRIMARY\s+KEY/i.test(s.sql)).map(s => s.name));
    const stmts = [], touched = [];
    for (const t of [...order, ...Object.keys(dump.tables || {}).filter(x => !order.includes(x))]) {
      const rows = dump.tables?.[t];
      if (!/^[a-zA-Z_]\w*$/.test(t) || !rows?.length) continue;
      touched.push(t);
      for (const r of rows) {
        if (t === 'kv_cfg' && ['auth_tokens_enc', 'rbac_keypair', 'active_role_sess'].includes(r.k)) continue;
        const row = { ...r };
        if (idTables.has(t) && !row.id) row.id = crypto.randomUUID();
        const cols = Object.keys(row).filter(c => /^[a-zA-Z_]\w*$/.test(c));
        stmts.push([`INSERT OR IGNORE INTO ${t}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, cols.map(c => row[c])]);
      }
    }
    if (stmts.length) await db.batch(stmts, touched);
    events.emit('backup:restored', { tables: touched, rows: stmts.length });
    await Promise.all([loadCfg(), refreshQuota()]);
    ui.toast(`Restored ${stmts.length} rows`);
  };

  const buildClinicianHtml = async days => {
    if (!can(PERM.READ_BIO | PERM.READ_SESS)) throw new Error('Insufficient permissions for summary');
    const now = Date.now(), cutTs = now - days * 864e5, cutDay = new Date(cutTs).toISOString().slice(0, 10), today = new Date(now).toISOString().slice(0, 10);
    const [bio, sess, schedRows, cfgRows] = await Promise.all([
      db.query(`SELECT day,kind,key,val,meta FROM daily_bio WHERE day>=? ORDER BY day ASC`, [cutDay]).catch(() => []),
      db.query(`SELECT day,sport,kind,dur_s,srpe,trimp,metrics FROM sessions WHERE ts>=? AND kind!='ckpt' ORDER BY ts DESC`, [cutTs]).catch(() => []),
      db.query(`SELECT day,kind,spec FROM schedule WHERE kind IN ('race','taper') AND day>=? ORDER BY day ASC`, [today]).catch(() => []),
      db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('energy_cfg','nutri_cfg')`).catch(() => [])
    ]);
    const avg = arr => arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1) : '—';
    const medNum = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
    const dayMs = d => Date.parse(`${d}T00:00:00Z`);
    const validDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
    const hrvVals = bio.filter(b => b.kind === 'hrv' && b.val != null).map(b => Math.exp(b.val));
    const rhrVals = bio.filter(b => b.kind === 'rhr' && b.val != null).map(b => b.val);
    const slpVals = bio.filter(b => b.kind === 'sleep' && b.val != null).map(b => b.val / 60);
    const dayLoad = new Map();
    for (const s of sess) dayLoad.set(s.day, (dayLoad.get(s.day) || 0) + (s.srpe || s.trimp || (s.dur_s || 0) / 60));
    let ew7 = 0, ew28 = 0;
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(now - i * 864e5).toISOString().slice(0, 10), v = dayLoad.get(d) || 0;
      ew7 += (2 / 8) * (v - ew7); ew28 += (2 / 29) * (v - ew28);
    }
    const wkLoad = [...dayLoad.entries()].filter(([d]) => d >= new Date(now - 7 * 864e5).toISOString().slice(0, 10)).reduce((a, [, v]) => a + v, 0);
    const rowsHtml = sess.slice(0, 60).map(s => `<tr><td>${esc(s.day)}</td><td>${esc(s.sport || s.kind)}</td><td>${Math.round((s.dur_s || 0) / 60)}m</td><td>${(s.srpe || s.trimp || 0).toFixed(0)}</td></tr>`).join('');

    const cfgMap = Object.fromEntries(cfgRows.map(r => [r.k, r.v]));
    let eCfg = null, nCfg = null;
    try { eCfg = cfgMap.energy_cfg ? JSON.parse(cfgMap.energy_cfg) : null; } catch {}
    try { nCfg = cfgMap.nutri_cfg ? JSON.parse(cfgMap.nutri_cfg) : null; } catch {}
    const etRaw = state.energyTarget;
    const et = etRaw && typeof etRaw === 'object' ? (etRaw.val ?? etRaw) : null;
    const cut14 = new Date(now - 13 * 864e5).toISOString().slice(0, 10);
    const cut7 = new Date(now - 6 * 864e5).toISOString().slice(0, 10);
    const cut14Ex = new Date(now - 14 * 864e5).toISOString().slice(0, 10);
    const cut20 = new Date(now - 20 * 864e5).toISOString().slice(0, 10);
    const bodyRows = bio.filter(b => b.kind === 'body' && b.key === 'weight' && b.val != null);
    const lastBody = bodyRows[bodyRows.length - 1];
    const food14 = bio.filter(b => b.kind === 'intake' && b.key === 'food' && b.val != null && b.day >= cut14).map(r => {
      let m = {}; try { m = JSON.parse(r.meta || '{}'); } catch {}
      return { day: r.day, kcal: Number(r.val) || 0, isComplete: m.is_complete_day === true };
    });
    const complete14 = food14.filter(r => r.isComplete);
    const fluid14 = bio.filter(b => b.kind === 'intake' && b.key === 'fluid' && b.val != null && b.day >= cut14).map(r => Number(r.val) || 0);
    const nutri14 = bio.filter(b => b.kind === 'nutrition' && b.val != null && b.day >= cut14).map(r => {
      let m = {}; try { m = JSON.parse(r.meta || '{}'); } catch {}
      return { day: r.day, key: r.key, kcal: Number(r.val) || 0, ...m };
    });

    let nutrHtml = '';
    if (eCfg || et || food14.length || fluid14.length || nCfg || nutri14.length) {
      let lbm = {};
      try { lbm = lastBody?.meta ? JSON.parse(lastBody.meta) : {}; } catch {}
      const bfOk = Number(lbm.bf) > 0 && VALID_BF.has(lbm.bfSrc);
      const modelRaw = et?.bmrModel || (bfOk ? 'KM' : 'MSJ');
      const modelLbl = modelRaw === 'KM'
        ? `Katch-McArdle (${esc(lbm.bfSrc || 'validated')})`
        : `Mifflin-St Jeor${lbm.bfSrc ? ` (${esc(lbm.bfSrc)} gated)` : ''}`;
      const phaseMs = validDay(eCfg?.phaseStart) ? dayMs(eCfg.phaseStart) : null;
      const bufCutDay = phaseMs != null ? new Date(phaseMs + 7 * 864e5).toISOString().slice(0, 10) : '';
      const daysInPhase = phaseMs != null ? Math.max(1, Math.floor((dayMs(today) - phaseMs) / 864e5) + 1) : null;
      const completePostBuf = bufCutDay ? complete14.filter(r => r.day >= bufCutDay) : complete14;
      const wPost = bodyRows.filter(r => !bufCutDay || r.day >= bufCutDay);
      const wFirst = wPost.filter(r => r.day >= (bufCutDay && bufCutDay > cut14 ? bufCutDay : cut14) && r.day < cut7).map(r => Number(r.val));
      const wSecond = wPost.filter(r => r.day >= cut7 && r.day <= today).map(r => Number(r.val));
      const wPrior14 = wPost.filter(r => r.day >= (bufCutDay && bufCutDay > cut20 ? bufCutDay : cut20) && r.day <= cut14Ex).map(r => Number(r.val));
      const useFull14 = wPrior14.length >= 3;
      const wStart = medNum(useFull14 ? wPrior14 : wFirst), wEnd = medNum(wSecond);
      let obsTdeeTxt = 'Insufficient post-buffer data';
      if (daysInPhase != null && daysInPhase < 21) {
        obsTdeeTxt = `Stabilizing (Day ${daysInPhase}/21; Days 1–7 excluded)`;
      } else if (completePostBuf.length >= 11 && wFirst.length >= 3 && wSecond.length >= 3 && wStart != null && wEnd != null) {
        const eAvg = completePostBuf.reduce((s, r) => s + r.kcal, 0) / completePostBuf.length;
        const span = useFull14 ? 14 : 7, dw = wEnd - wStart;
        const tdeeObs = Math.round(eAvg - (dw * 7700) / span);
        obsTdeeTxt = `~${tdeeObs} kcal/d (${span}d Δ${dw >= 0 ? '+' : ''}${dw.toFixed(2)} kg, avg in ${Math.round(eAvg)} kcal)`;
      }
      const modeLbl = eCfg?.tdeeMode === 'adaptive' ? 'Adaptive' : 'Bootstrap';
      const goalLbl = eCfg?.goal ? `${esc(eCfg.goal.replace('_', ' '))}${daysInPhase != null ? ` · Day ${daysInPhase}` : ''}` : '—';
      const pendTxt = eCfg?.pendingCheckIn?.delta != null ? ` · Pending: ${eCfg.pendingCheckIn.delta >= 0 ? '+' : ''}${eCfg.pendingCheckIn.delta} kcal` : '';
      let kcalT = et?.kcal, pT = et?.p, fT = et?.f, cT = et?.c, fibT = et?.fiber, flT = et?.fluidMl, tdeeVal = et?.tdee ?? eCfg?.tdee;
      if ((kcalT == null || pT == null) && eCfg && lastBody?.val > 0 && eCfg.hCm > 0 && eCfg.age > 0) {
        const w = Number(lastBody.val);
        const bmr = bfOk ? 370 + 21.6 * (w * (1 - Number(lbm.bf) / 100)) : 10 * w + 6.25 * eCfg.hCm - 5 * eCfg.age + (eCfg.sex === 'm' ? 5 : -161);
        tdeeVal = eCfg.tdeeMode === 'adaptive' && eCfg.tdee ? eCfg.tdee : Math.round(bmr * Math.min(1.725, Math.max(1.2, eCfg.actFactor || 1.55)));
        const floor = Math.max(eCfg.sex === 'f' ? 1200 : 1500, bmr);
        kcalT = Math.round(
          eCfg.goal === 'fat_loss' ? Math.max(floor, tdeeVal - Math.min(11 * w, Math.max(2.75 * w, tdeeVal * Math.min(0.25, Math.max(0.10, Math.abs(eCfg.goalPct || 0.15))))))
          : eCfg.goal === 'lean_gain' ? tdeeVal + Math.min(5.5 * w, Math.max(2.75 * w, tdeeVal * Math.min(0.15, Math.max(0.05, eCfg.goalPct || 0.10))))
          : eCfg.goal === 'recomp' ? Math.max(floor, tdeeVal * (1 - Math.min(0.05, Math.abs(eCfg.goalPct || 0.03))))
          : tdeeVal
        );
        const bmi = w / ((eCfg.hCm / 100) ** 2), wRef = bmi >= 30 ? (eCfg.targetW || 25 * ((eCfg.hCm / 100) ** 2)) : w;
        const pGkg = (eCfg.goal === 'fat_loss' || eCfg.goal === 'recomp') && eCfg.modality !== 'sedentary' ? 2.0 : eCfg.modality === 'strength' || eCfg.goal === 'lean_gain' ? 1.8 : eCfg.modality === 'endurance' ? 1.6 : 1.1;
        pT = Math.round(pGkg * wRef);
        const fPct = eCfg.dietPref === 'keto' ? 0.68 : eCfg.dietPref === 'low_carb' ? 0.45 : 0.30;
        fT = Math.round(Math.max(0.65 * wRef, (kcalT * 0.20) / 9, (kcalT * fPct) / 9));
        cT = Math.round(Math.max(0, (kcalT - (4 * pT + 9 * fT)) / 4));
        fibT = Math.round(Math.min(45, Math.max(22, (kcalT / 1000) * 14)));
        flT = Math.round(Math.min(32 * wRef, 3500));
      }
      const macroTxt = kcalT != null ? `${kcalT} kcal · P ${pT}g / F ${fT}g / C ${cT}g · Fiber ${fibT}g` : 'Not configured';
      const fluidTxt = flT != null
        ? `${flT} ml/d Direct Fluid / Beverage Target (${et?.fluidMl != null ? 'incl. schedule/weather; ' : 'base; '}excludes ~20% water from food)`
        : '—';
      const avgIn = complete14.length ? `${Math.round(complete14.reduce((s, r) => s + r.kcal, 0) / complete14.length)} kcal/d` : '—';
      const avgFluid = fluid14.length ? `${Math.round(fluid14.reduce((a, b) => a + b, 0) / fluid14.length)} ml/d` : '—';

      let planRowHtml = '';
      if (nCfg || nutri14.length) {
        const plan14 = nutri14.filter(r => r.key === 'plan');
        const pSrc = plan14.length ? plan14 : nutri14;
        let adhVals = pSrc.map(r => Number(r.adherence)).filter(Number.isFinite);
        if (!adhVals.length && pSrc.length && complete14.length) {
          const byDay = new Map(complete14.map(r => [r.day, r.kcal]));
          adhVals = pSrc.filter(r => byDay.has(r.day) && r.kcal > 0).map(r => Math.max(0, Math.round(100 - (Math.abs(byDay.get(r.day) - r.kcal) / r.kcal) * 100)));
        }
        const curCode = pSrc[pSrc.length - 1]?.currency || nCfg?.currency || 'USD';
        const wkSpend = pSrc.filter(r => r.day >= cut7).reduce((s, r) => s + (Number(r.spend) || 0), 0);
        const lastBank = pSrc.length ? Number(pSrc[pSrc.length - 1].bankedDelta) : 0;
        const diets = nCfg?.dMask ? DIET_LABELS.filter((_, i) => (nCfg.dMask & (1 << i)) !== 0) : [];
        const aCnt = nCfg?.aMask ? popcnt(nCfg.aMask) : 0;
        const parts = [];
        if (adhVals.length) parts.push(`14d adherence ${Math.round(adhVals.reduce((a, b) => a + b, 0) / adhVals.length)}% (${adhVals.length}d)`);
        if (wkSpend > 0 || nCfg?.budget) parts.push(`7d spend ${fmtCur(wkSpend, curCode)}${nCfg?.budget ? ` / ${fmtCur(nCfg.budget, curCode)} budget` : ''}`);
        if (Number.isFinite(lastBank) && lastBank !== 0) parts.push(`calorie bank ${lastBank > 0 ? '+' : ''}${Math.round(lastBank)} kcal`);
        if (diets.length || aCnt) parts.push(`${diets.join(', ') || 'Standard'}${aCnt ? ` · ${aCnt} allergen${aCnt === 1 ? '' : 's'} excluded` : ''}`);
        if (nCfg?.variety != null) parts.push(nCfg.variety < 0.7 ? 'Batch-prep mode' : 'High-variety mode');
        planRowHtml = `<tr><th>Meal Plan &amp; Adherence</th><td>${esc(parts.join(' · ') || 'Configured')}</td></tr>`;
      }

      nutrHtml = `<h2>Nutrition &amp; Energy Balance</h2><div class="grid">
<div class="box"><b>TDEE (${modeLbl})</b><br>${tdeeVal ?? '—'} kcal/d · ${goalLbl}${esc(pendTxt)}</div>
<div class="box"><b>BMR Model</b><br>${modelLbl}</div>
<div class="box"><b>14d Food Completeness</b><br>${complete14.length}/14 complete · avg ${avgIn}</div>
<div class="box"><b>14d Adaptive Trend</b><br>${esc(obsTdeeTxt)}</div>
</div><table><tbody>
<tr><th>Macro &amp; Fiber Targets</th><td>${esc(macroTxt)}</td></tr>
${planRowHtml}
<tr><th>Hydration Target</th><td>${esc(fluidTxt)} · 14d logged avg: ${esc(avgFluid)}</td></tr>
<tr><th>Anti-Double-Count Policy</th><td>Wearable active kcal excluded from TDEE multiplier</td></tr>
</tbody></table>`;
    }

    const msList = [];
    for (const r of schedRows) {
      let sp = {};
      try { sp = JSON.parse(r.spec || '{}'); } catch {}
      if (sp.status === 'skipped' || sp.status === 'done') continue;
      const title = sp.title || (r.kind === 'race' ? 'Target Race' : 'Taper');
      const prev = sp.blockId && msList.find(m => m.kind === r.kind && m.blockId === sp.blockId && m.title === title);
      if (prev) prev.end = r.day;
      else msList.push({ start: r.day, end: r.day, kind: r.kind, title, blockId: sp.blockId || '' });
    }
    const msHtml = msList.length
      ? `<h2>Upcoming Race &amp; Taper Milestones</h2><table><thead><tr><th>Date</th><th>Type</th><th>Milestone</th></tr></thead><tbody>${msList.map(m => `<tr><td>${esc(m.start)}${m.end !== m.start ? ` – ${esc(m.end)}` : ''}</td><td>${esc(m.kind)}</td><td>${esc(m.title)}</td></tr>`).join('')}</tbody></table>`
      : '';
    return `<!doctype html><html><head><meta charset="utf-8"><title>Clinician Summary (${days}d)</title><style>
body{font:13px/1.5 system-ui,sans-serif;max-width:760px;margin:24px auto;color:#111}
h2{font-size:14px;margin:16px 0 4px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0}.box{border:1px solid #ccc;border-radius:8px;padding:10px}
table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border-bottom:1px solid #ddd;padding:6px;text-align:left}
@media print{body{margin:0;max-width:none}.box{break-inside:avoid}}
</style></head><body><h1>Athlete Health & Load Summary (${days} Days)</h1>
<p>Generated ${today} · Read-only local export${isGuest() ? ' (Guest Preview)' : activeRole.val !== 'owner' ? ` (${esc(activeRole.val)})` : ''}</p>
<div class="grid">
<div class="box"><b>HRV / RHR</b><br>${avg(hrvVals)} ms · ${avg(rhrVals)} bpm</div>
<div class="box"><b>Sleep / SCS</b><br>${avg(slpVals)} h · SCS ${state.sleepScs?.scs ?? '—'}</div>
<div class="box"><b>7d Load</b><br>${wkLoad.toFixed(0)} AU</div>
<div class="box"><b>EWMA 7d / 28d</b><br>${ew7.toFixed(1)} / ${ew28.toFixed(1)}</div>
</div><table><thead><tr><th>Date</th><th>Modality</th><th>Duration</th><th>Load</th></tr></thead><tbody>${rowsHtml || '<tr><td colspan="4">No sessions in range</td></tr>'}</tbody></table>${nutrHtml}${msHtml}</body></html>`;
  };

  const exportClinician = async (asPdf = false) => {
    try {
      const html = await buildClinicianHtml(summaryDays.val);
      if (!asPdf) return dlBlob(new Blob([html], { type: 'text/html' }), `clinician-summary-${summaryDays.val}d.html`);
      const ifr = h.iframe({ style: 'position:fixed;width:0;height:0;border:0', srcdoc: html });
      ifr.onload = () => { ifr.contentWindow.focus(); ifr.contentWindow.print(); setTimeout(() => ifr.remove(), 2000); };
      document.body.append(ifr);
    } catch (e) { ui.toast(e?.message || 'Unable to export summary'); }
  };

  const togglePackGated = p => {
    if (capabilities.has(p)) return window.pocketPlug?.togglePack?.(p, false);
    if (isGuest() || p === 'opt-in:nutrition') return window.pocketPlug?.togglePack?.(p, true);
    const reqCap = p === 'opt-in:social' && state.cohortId ? 'cohort:access' : p;
    gateCap(reqCap, { src: 'vault_pack' }, () => window.pocketPlug?.togglePack?.(p, true));
  };

  const openPairModal = () => {
    if (!can(PERM.VAULT_SEC)) return ui.toast('Pairing requires owner vault');
    const rIn = h.input({ placeholder: 'Room ID', value: state.roomId || '' });
    const pIn = h.input({ type: 'password', placeholder: 'Room password', value: '' });
    pairDlg?.close?.();
    const node = h.div({ style: 'display:grid;gap:10px;min-width:260px' },
      h.h3({ style: 'margin:0' }, 'Pair Companion Phone'),
      rIn, pIn,
      h.div({ style: 'display:flex;gap:6px;justify-content:flex-end' },
        h.button({ type: 'button', onclick: () => { pairDlg?.close?.(); pairDlg = null; } }, 'Cancel'),
        h.button({
          type: 'button',
          onclick: async () => {
            if (isGuest()) await exitGuest(false);
            state.roomId = localStorage.pk_room = rIn.value.trim();
            state.roomPass = localStorage.pk_pass = pIn.value;
            events.emit('mesh:reconnect');
            pairDlg?.close?.(); pairDlg = null;
            ui.toast('Connecting to companion room');
          }
        }, 'Pair Now')
      )
    );
    pairDlg = ui.modal(node);
  };

  const openDay0Modal = (force = false) => {
    if (!force && (isGuest() || activeRole.val !== 'owner' || !can(PERM.WRITE_OWN) || getProf().persona)) return;
    if (!isGuest() && !can(PERM.WRITE_OWN)) return ui.toast('Read-only delegated view');
    const cur = getProf();
    day0Step.val = 1;
    day0Persona.val = cur.persona && PERSONAS[cur.persona] ? cur.persona : defPersona();
    day0Units.val = cur.units || 'metric';
    day0By.val = cur.bio?.birthYear ? String(cur.bio.birthYear) : '';
    day0Equip.val = 'Home DB/KB';
    day0Dlg?.close?.();

    const triggerWearableBackfill = async () => {
      if (day0Syncing.val) return;
      day0Syncing.val = true;
      try {
        if (typeof state.wearableSync === 'function') {
          await state.wearableSync({ days: 60, backfill: true });
          ui.toast('Wearable synced & baseline hydrated');
        } else if (state.phoneId) {
          events.emit('wearable:sync-req', { days: 60, backfill: true });
          ui.toast('60-day wearable backfill started');
        } else {
          ui.toast('Pair companion phone in Vault to sync wearables');
        }
      } catch {
        ui.toast('Wearable sync unavailable');
      } finally {
        day0Syncing.val = false;
      }
    };

    const finishDay0 = async (withOptional = false) => {
      const updates = { persona: day0Persona.val, units: day0Units.val };
      let derivedMax = null;
      if (withOptional) {
        if (day0Equip.val && EQUIP_PRESETS[day0Equip.val]) updates['train.equip'] = EQUIP_PRESETS[day0Equip.val];
        const by = Number(day0By.val);
        if (day0By.val.trim() && Number.isFinite(by) && by >= 1920 && by <= 2015) {
          updates['bio.birthYear'] = Math.round(by);
          const pNow = getProf();
          if (pNow.hr.max == null || pNow._meta?.['hr.max']?.src === 'default') derivedMax = tanakaFromYear(Math.round(by));
        }
      }
      await profPatch(updates, 'day0');
      if (derivedMax != null) await profPatch({ 'hr.max': derivedMax, 'hr.model': 'tanaka' }, 'default');
      await applyPersona(day0Persona.val, { silentGate: true, skipPatch: true });
      day0Dlg?.close?.(); day0Dlg = null;
    };

    const node = h.div({ style: 'display:grid;gap:12px;max-width:440px' }, () => {
      if (day0Step.val === 1) {
        return h.div({ style: 'display:grid;gap:10px' },
          h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:8px' },
            h.h3({ style: 'margin:0' }, 'Quick Setup (1/2)'),
            h.button({ type: 'button', onclick: () => { day0Dlg?.close?.(); day0Dlg = null; } }, 'Not Now')
          ),
          h.small('Pick your focus to personalize Home widgets and defaults. Takes under 20 seconds.'),
          h.div({ style: 'display:grid;grid-template-columns:repeat(2,1fr);gap:6px' },
            ...Object.keys(PERSONAS).map(k => h.button({
              type: 'button',
              'data-on': () => day0Persona.val === k,
              style: `padding:10px;border:1px solid ${day0Persona.val === k ? '#2563eb' : '#8885'}`,
              onclick: () => { day0Persona.val = k; }
            }, k))
          ),
          h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
            h.small('Units:'),
            ...[['metric', 'Metric (kg/km)'], ['imperial', 'Imperial (lb/mi)']].map(([u, lbl]) => h.button({
              type: 'button',
              'data-on': () => day0Units.val === u,
              style: `border:1px solid ${day0Units.val === u ? '#2563eb' : '#8885'}`,
              onclick: () => { day0Units.val = u; }
            }, lbl))
          ),
          h.button({ type: 'button', disabled: day0Syncing.val, onclick: triggerWearableBackfill },
            day0Syncing.val ? 'Syncing Wearable...' : 'Connect Wearable (Optional 60d Backfill)'
          ),
          h.div({ style: 'display:flex;gap:6px;justify-content:flex-end' },
            h.button({ type: 'button', onclick: () => { day0Step.val = 2; } }, 'Next')
          )
        );
      }
      const estMax = day0By.val.trim() ? tanakaFromYear(day0By.val) : null;
      return h.div({ style: 'display:grid;gap:10px' },
        h.h3({ style: 'margin:0' }, 'Optional Baseline (2/2)'),
        h.small('Skip anything now — we only prompt later when a tool actually needs it.'),
        h.label({ style: 'display:grid;gap:4px' },
          h.small(`Birth Year${estMax ? ` · Est. Max HR ${estMax} bpm (Tanaka)` : ''}`),
          h.input({
            type: 'number', min: 1920, max: 2015, placeholder: 'e.g. 1992',
            value: day0By.val,
            oninput: e => { day0By.val = e.target.value; }
          })
        ),
        h.div({ style: 'display:grid;gap:4px' },
          h.small('Equipment Preset'),
          h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
            ...Object.keys(EQUIP_PRESETS).map(preset => h.button({
              type: 'button',
              'data-on': () => day0Equip.val === preset,
              style: `border:1px solid ${day0Equip.val === preset ? '#2563eb' : '#8885'}`,
              onclick: () => { day0Equip.val = preset; }
            }, preset))
          )
        ),
        h.div({ style: 'display:flex;gap:6px;justify-content:space-between;flex-wrap:wrap' },
          h.button({ type: 'button', onclick: () => { day0Step.val = 1; } }, 'Back'),
          h.div({ style: 'display:flex;gap:6px' },
            h.button({ type: 'button', onclick: () => finishDay0(false) }, 'Skip & Start'),
            h.button({ type: 'button', onclick: () => finishDay0(true) }, 'Finish')
          )
        )
      );
    });
    day0Dlg = ui.modal(node);
  };

  const renderProfileSection = () => h.details({ class: 'pk-card' },
    h.summary(h.b('Master Profile')),
    () => {
      const p = getProf(), ro = !isGuest() && !can(PERM.WRITE_OWN);
      const fld = (label, path, control) => h.div({ style: 'display:grid;gap:3px' },
        h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px' },
          h.small(label), provBadge(p, path)
        ),
        control
      );
      const numPatch = (path, raw, min, max, afterFn) => {
        const s = String(raw ?? '').trim();
        if (!s) return profPatch({ [path]: null }, 'manual');
        const n = Number(s);
        if (!Number.isFinite(n) || (min != null && n < min) || (max != null && n > max)) return ui.toast(`Invalid value for ${path}`);
        return (async () => {
          await profPatch({ [path]: n }, 'manual');
          if (afterFn) await afterFn(n);
        })();
      };
      const toggleChip = (path, chip, noneVal = null) => {
        const cur = Array.isArray(getP(getProf(), path)) ? [...getP(getProf(), path)] : [];
        let next;
        if (noneVal && chip === noneVal) next = cur.includes(noneVal) ? [] : [noneVal];
        else {
          const base = noneVal ? cur.filter(x => x !== noneVal) : cur;
          next = base.includes(chip) ? base.filter(x => x !== chip) : [...base, chip];
        }
        return profPatch({ [path]: next }, 'manual');
      };
      const equipArr = Array.isArray(p.train.equip) ? p.train.equip : [];
      const injArr = Array.isArray(p.train.injuries) ? p.train.injuries : [];

      return h.fieldset({ disabled: ro, style: 'border:0;padding:0;margin:8px 0 0;display:grid;gap:10px' },
        isGuest() ? h.small({ style: 'opacity:0.8' }, 'Editing ephemeral Guest Preview profile (resets on exit).') : null,
        h.div({ style: 'display:grid;grid-template-columns:repeat(2,minmax(120px,1fr));gap:8px' },
          fld('Persona', 'persona', h.select({ onchange: e => e.target.value ? applyPersona(e.target.value) : profPatch({ persona: null }, 'manual') },
            h.option({ value: '', selected: !p.persona }, 'Unset'),
            ...Object.keys(PERSONAS).map(k => h.option({ value: k, selected: p.persona === k }, k))
          )),
          fld('Units', 'units', h.select({ onchange: e => profPatch({ units: e.target.value }, 'manual') },
            h.option({ value: 'metric', selected: p.units === 'metric' }, 'Metric (kg/km)'),
            h.option({ value: 'imperial', selected: p.units === 'imperial' }, 'Imperial (lb/mi)')
          ))
        ),
        h.small({ style: 'font-weight:600;opacity:0.85' }, 'Biometrics'),
        h.div({ style: 'display:grid;grid-template-columns:repeat(2,minmax(120px,1fr));gap:8px' },
          fld('Birth Year', 'bio.birthYear', h.input({
            type: 'number', min: 1920, max: 2015, placeholder: '1992', value: p.bio.birthYear ?? '',
            onchange: e => numPatch('bio.birthYear', e.target.value, 1920, 2015, async by => {
              const cur = getProf();
              if (cur.hr.max == null || cur._meta?.['hr.max']?.src === 'default') {
                const mx = tanakaFromYear(by);
                if (mx != null) await profPatch({ 'hr.max': mx, 'hr.model': 'tanaka' }, 'default');
              }
            })
          })),
          fld('Category (DOTS/Wilks)', 'bio.sex', h.select({ onchange: e => profPatch({ 'bio.sex': e.target.value || null }, 'manual') },
            h.option({ value: '', selected: !p.bio.sex }, 'Unset'),
            ...[['f', 'Female'], ['m', 'Male'], ['x', 'Other / Skip']].map(([v, l]) => h.option({ value: v, selected: p.bio.sex === v }, l))
          )),
          fld('Weight (kg)', 'bio.kg', h.input({ type: 'number', step: 0.1, min: 25, max: 300, value: p.bio.kg ?? '', onchange: e => numPatch('bio.kg', e.target.value, 25, 300) })),
          fld('Height (cm)', 'bio.cm', h.input({ type: 'number', step: 1, min: 100, max: 250, value: p.bio.cm ?? '', onchange: e => numPatch('bio.cm', e.target.value, 100, 250) }))
        ),
        h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px' },
          h.label(h.input({ type: 'checkbox', checked: !!p.bio.cycleTrack, onchange: e => profPatch({ 'bio.cycleTrack': e.target.checked }, 'manual') }), ' Adjust readiness for menstrual cycle'),
          provBadge(p, 'bio.cycleTrack')
        ),
        h.small({ style: 'font-weight:600;opacity:0.85' }, 'Heart Rate & Zones'),
        h.div({ style: 'display:grid;grid-template-columns:repeat(2,minmax(120px,1fr));gap:8px' },
          fld('Max HR (bpm)', 'hr.max', h.input({ type: 'number', min: 110, max: 230, value: p.hr.max ?? '', onchange: e => numPatch('hr.max', e.target.value, 110, 230) })),
          fld('Resting HR (bpm)', 'hr.rhr', h.input({ type: 'number', min: 30, max: 110, value: p.hr.rhr ?? '', onchange: e => numPatch('hr.rhr', e.target.value, 30, 110) })),
          fld('LTHR (bpm)', 'hr.lthr', h.input({ type: 'number', min: 90, max: 215, value: p.hr.lthr ?? '', onchange: e => numPatch('hr.lthr', e.target.value, 90, 215) })),
          fld('Zone Model', 'hr.model', h.select({ onchange: e => profPatch({ 'hr.model': e.target.value }, 'manual') },
            ...['tanaka', 'karvonen', 'lthr', 'custom'].map(m => h.option({ value: m, selected: p.hr.model === m }, m))
          ))
        ),
        fld('Custom Zone Caps (5 BPM values)', 'hr.zones', h.input({
          placeholder: 'e.g. 122, 141, 158, 173, 186',
          value: Array.isArray(p.hr.zones) ? p.hr.zones.join(', ') : '',
          onchange: e => {
            const raw = e.target.value.trim();
            if (!raw) return profPatch({ 'hr.zones': null }, 'manual');
            const nums = raw.split(/[\s,]+/).map(Number).filter(n => Number.isFinite(n) && n >= 40 && n <= 230);
            if (nums.length !== 5) return ui.toast('Enter 5 BPM values or leave blank');
            return profPatch({ 'hr.zones': nums.sort((a, b) => a - b) }, 'manual');
          }
        })),
        h.small({ style: 'font-weight:600;opacity:0.85' }, 'Training Preferences'),
        h.div({ style: 'display:grid;grid-template-columns:repeat(2,minmax(120px,1fr));gap:8px' },
          fld('Experience', 'train.exp', h.select({ onchange: e => profPatch({ 'train.exp': e.target.value || null }, 'manual') },
            h.option({ value: '', selected: !p.train.exp }, 'Unset'),
            ...[['novice', 'Novice'], ['int', 'Intermediate'], ['adv', 'Advanced']].map(([v, l]) => h.option({ value: v, selected: p.train.exp === v }, l))
          )),
          fld('Split', 'train.split', h.select({ onchange: e => profPatch({ 'train.split': e.target.value }, 'manual') },
            ...['full', 'upper_lower', 'ppl', 'custom'].map(v => h.option({ value: v, selected: p.train.split === v }, v))
          )),
          fld('Format', 'train.format', h.select({ onchange: e => profPatch({ 'train.format': e.target.value }, 'manual') },
            ...['circuit', 'straight', 'superset', 'emom'].map(v => h.option({ value: v, selected: p.train.format === v }, v))
          )),
          fld('Coaching Tone', 'train.tone', h.select({ onchange: e => profPatch({ 'train.tone': e.target.value }, 'manual') },
            ...['calm', 'concise', 'direct', 'silent'].map(v => h.option({ value: v, selected: p.train.tone === v }, v))
          )),
          fld('Default Duration (min)', 'train.durMin', h.input({ type: 'number', min: 5, max: 180, value: p.train.durMin ?? 30, onchange: e => numPatch('train.durMin', e.target.value, 5, 180) })),
          fld('Tempo BPM', 'train.tempoBpm', h.input({ type: 'number', min: 40, max: 180, value: p.train.tempoBpm ?? 100, onchange: e => numPatch('train.tempoBpm', e.target.value, 40, 180) }))
        ),
        fld('Equipment', 'train.equip', h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' },
          ...EQUIP_OPTS.map(eq => h.button({
            type: 'button',
            'data-on': equipArr.includes(eq),
            style: `font-size:11px;padding:3px 7px;border:1px solid ${equipArr.includes(eq) ? '#2563eb' : '#8885'}`,
            onclick: () => toggleChip('train.equip', eq)
          }, eq))
        )),
        fld('Active Limitations', 'train.injuries', h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' },
          ...INJURY_OPTS.map(inj => h.button({
            type: 'button',
            'data-on': injArr.includes(inj),
            style: `font-size:11px;padding:3px 7px;border:1px solid ${injArr.includes(inj) ? '#f59e0b' : '#8885'}`,
            onclick: () => toggleChip('train.injuries', inj, 'none')
          }, inj))
        )),
        h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px' },
          h.label(h.input({ type: 'checkbox', checked: !!p.train.calibrated, onchange: e => profPatch({ 'train.calibrated': e.target.checked }, 'manual') }), ' Strength calibration completed'),
          provBadge(p, 'train.calibrated')
        ),
        h.small({ style: 'font-weight:600;opacity:0.85' }, 'Goals & Privacy'),
        h.div({ style: 'display:grid;grid-template-columns:repeat(3,minmax(90px,1fr));gap:8px' },
          fld('Daily Steps', 'goals.steps', h.input({ type: 'number', step: 500, min: 1000, max: 50000, value: p.goals.steps ?? 8000, onchange: e => numPatch('goals.steps', e.target.value, 1000, 50000) })),
          fld('Sleep Goal (m)', 'goals.sleepMin', h.input({ type: 'number', step: 15, min: 240, max: 720, value: p.goals.sleepMin ?? 480, onchange: e => numPatch('goals.sleepMin', e.target.value, 240, 720) })),
          fld('Target Wake', 'goals.wakeTargetMin', h.input({
            type: 'time', value: p.goals.wakeTargetMin != null ? fmtMin(p.goals.wakeTargetMin) : '',
            onchange: e => profPatch({ 'goals.wakeTargetMin': e.target.value ? parseMin(e.target.value) : null }, 'manual')
          }))
        ),
        h.div({ style: 'display:flex;gap:10px;flex-wrap:wrap;align-items:center' },
          h.label(h.input({ type: 'checkbox', checked: !!p.goals.streak, onchange: e => profPatch({ 'goals.streak': e.target.checked }, 'manual') }), ' Show step streak'),
          h.label(h.input({ type: 'checkbox', checked: !!p.privacy.cohortShare, onchange: e => profPatch({ 'privacy.cohortShare': e.target.checked }, 'manual') }), ' Cohort PR proofs'),
          h.label(h.input({ type: 'checkbox', checked: !!p.privacy.photoBackup, onchange: e => profPatch({ 'privacy.photoBackup': e.target.checked }, 'manual') }), ' Backup photos'),
          h.label(h.input({ type: 'checkbox', checked: !!p.privacy.reportMute, onchange: e => profPatch({ 'privacy.reportMute': e.target.checked }, 'manual') }), ' Mute auto report')
        ),
        h.div({ style: 'display:flex;justify-content:flex-end' },
          h.button({ type: 'button', onclick: () => openDay0Modal(true) }, 'Run Day-0 Setup')
        )
      );
    }
  );

  const renderWelcomeWidget = () => h.div(() => {
    if (config?.guest?.autoOfferUnpaired === false || state.phoneId || isGuest() || welcomeDismissed.val || activeRole.val !== 'owner') return h.span({ style: 'display:none' });
    return h.div({ class: 'pk-card', style: 'display:grid;gap:8px;border:1px solid #2563eb66' },
      h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:8px' },
        h.b('Zero-Cloud Companion Unpaired'),
        h.button({ type: 'button', onclick: () => { welcomeDismissed.val = true; } }, 'Dismiss')
      ),
      h.small('Pair your encrypted companion phone or explore a live 45-day in-memory biometric & GPS sandbox with zero cloud traffic.'),
      h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
        h.select({ onchange: e => { pickedPersona.val = e.target.value; } },
          ...Object.keys(PERSONAS).map(k => h.option({ value: k, selected: pickedPersona.val === k }, k))
        ),
        h.button({ type: 'button', onclick: () => enterGuest(pickedPersona.val) }, 'Explore 45-Day Guest Preview'),
        h.button({ type: 'button', onclick: openPairModal }, 'Pair Companion Phone')
      )
    );
  });

  const renderRbacBanner = () => h.div(() => {
    const r = activeRole.val, s = roleSess.val;
    if (isGuest() || r === 'owner') return h.span({ style: 'display:none' });
    return h.div({ class: 'pk-card', style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;border:1px solid #f59e0b88' },
      h.div({ style: 'display:grid;gap:2px' },
        h.b(`Delegated Session: ${r.replace('_', ' ').toUpperCase()}`),
        h.small(`${r === 'coach' ? 'Read biometrics/sessions + write templates & schedules' : 'Strict read-only summary access'}${s?.exp ? ` · Expires ${new Date(s.exp * 1000).toISOString().slice(0, 10)}` : ''}`)
      ),
      h.button({ type: 'button', onclick: exitDelegatedRole }, 'Exit Delegated View')
    );
  });

  const renderEntitlementSection = () => h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
    h.b('Plans, Licenses & Delegated Access (RBAC)'),
    () => {
      if (isGuest()) return h.small('Owner entitlements, offline pck1 licenses, and Coach/Clinician RBAC keys are cloaked during Guest Preview.');
      if (!can(PERM.VAULT_SEC)) return h.small('Billing, license keys, and role minting are restricted to the vault owner.');
      const tier = planTier.val, pm = planMeta.val, roles = issuedRoles.val.filter(r => !r.revoked);
      const expTxt = pm.exp ? ` · Valid through ${new Date(pm.exp * 1000).toISOString().slice(0, 10)}${pm.inGrace ? ' (Offline Grace)' : ''}` : '';
      return h.div({ style: 'display:grid;gap:8px' },
        h.small(`Active Tier: ${tier.toUpperCase()}${expTxt}`),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ type: 'button', onclick: () => openPaywall({ cap: tier === 'pro' ? 'role:mint' : 'opt-in:pro-lab', src: 'vault_plans' }) }, tier === 'free' ? 'Upgrade / Compare Plans' : 'Manage Plans & License'),
          h.button({ type: 'button', onclick: () => restorePurchases() }, 'Restore Purchases')
        ),
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.small('Delegate:'),
          h.select({ onchange: e => { roleDays.val = +e.target.value; } },
            ...[7, 30, 90].map(d => h.option({ value: d, selected: roleDays.val === d }, `${d}d`))
          ),
          h.button({ type: 'button', onclick: () => mintRoleLink('clinician_ro', roleDays.val) }, '+ Clinician Read-Only (Free)'),
          h.button({ type: 'button', onclick: () => mintRoleLink('coach', roleDays.val) }, '+ Coach Plan-Write')
        ),
        roles.length ? h.div({ style: 'display:grid;gap:4px' }, ...roles.map(r =>
          h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px' },
            h.small(`${r.role} · exp ${r.exp ? new Date(r.exp * 1000).toISOString().slice(0, 10) : '—'}`),
            h.button({ type: 'button', onclick: () => revokeRole(r.rid) }, 'Revoke')
          )
        )) : null
      );
    }
  );

  const renderGuestSection = () => h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
    h.b('Guest Preview & Privacy Cloak'),
    () => {
      if (!isGuest() && !can(PERM.VAULT_SEC)) return h.small('Guest Preview mode is managed by the vault owner.');
      if (isGuest()) {
        return h.div({ style: 'display:grid;gap:6px' },
          h.small(`Active (${guestVal()}) · Ephemeral :memory: SQLite · Live vault & photos cloaked`),
          h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
            h.select({ onchange: e => enterGuest(e.target.value) },
              ...Object.keys(PERSONAS).map(k => h.option({ value: k, selected: guestVal() === k }, k))
            ),
            h.button({ type: 'button', onclick: clearGuestSeed }, 'Blank Slate'),
            !state.phoneId ? h.button({ type: 'button', onclick: () => exitGuest(true) }, 'Claim & Pair') : null,
            h.button({ type: 'button', onclick: () => exitGuest(false) }, 'Exit Guest')
          )
        );
      }
      return h.div({ style: 'display:grid;gap:6px' },
        h.small(state.phoneId
          ? 'Temporarily cloak your live vault, credentials, and progress photos behind a 45-day sandbox before handing your device to a coach or friend.'
          : 'Launch a 45-day multi-sport, AR(1) HRV/sleep, GPS PB, nutrition planner, and 12-muscle recovery sandbox in RAM.'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
          h.select({ onchange: e => { pickedPersona.val = e.target.value; } },
            ...Object.keys(PERSONAS).map(k => h.option({ value: k, selected: pickedPersona.val === k }, k))
          ),
          h.button({ type: 'button', onclick: () => enterGuest(pickedPersona.val) },
            state.phoneId ? 'Guest Preview (Cloak My Vault)' : 'Explore 45-Day Guest Preview')
        )
      );
    }
  );

  const renderAuthSection = () => h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
    h.b('Identity, Passkeys & SSO'),
    () => {
      if (isGuest()) return h.small('Owner passkeys, OAuth sessions, and PRF vault keys are cloaked during Guest Preview.');
      if (!can(PERM.VAULT_SEC)) return h.small('Passkeys and OAuth credentials are restricted to the vault owner.');
      const s = authSess.val, creds = authCreds.val, caps = authCaps.val;
      return h.div({ style: 'display:grid;gap:6px' },
        h.small(s ? `Signed in (${s.provider}): ${s.name}${s.email ? ` · ${s.email}` : ''}` : `Local guest · ${creds.length} passkey${creds.length === 1 ? '' : 's'}${caps['extension:prf'] ? ' · PRF ready' : ''}`),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ type: 'button', onclick: registerPasskey }, '+ Add Passkey'),
          creds.length ? h.button({ type: 'button', onclick: () => unlockPasskey('optional') }, unlocked.val ? 'Re-Verify Passkey' : 'Unlock Passkey') : null,
          h.button({ type: 'button', onclick: () => startSso('google') }, 'Google SSO'),
          h.button({ type: 'button', onclick: () => startSso('apple') }, 'Apple SSO'),
          s || unlocked.val ? h.button({ type: 'button', onclick: signOut }, 'Sign Out') : null
        ),
        creds.length ? h.div({ style: 'display:grid;gap:4px' }, ...creds.map(c =>
          h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px' },
            h.small(`${c.label} (${new Date(c.createdAt).toISOString().slice(0, 10)})`),
            h.button({ type: 'button', onclick: () => revokePasskey(c.id) }, 'Revoke')
          )
        )) : null
      );
    }
  );

  const renderJitaiSection = () => h.details({ class: 'pk-card' },
    h.summary(h.b('Smart Reminders (JITAI)')),
    () => {
      const c = jitaiCfg.val, mem = jitaiMem.val, now = Date.now(), today = new Date().toISOString().slice(0, 10), ro = !can(PERM.WRITE_OWN);
      const firedN = c.fired?.day === today ? (c.fired.n || 0) : 0;
      const notes = Object.entries(mem).flatMap(([id, r]) => {
        const parts = [];
        if (r?.shiftMin) parts.push(`${r.shiftMin > 0 ? '+' : ''}${r.shiftMin}m`);
        if ((r?.coolUntil || 0) > now) parts.push(`cool ${Math.ceil((r.coolUntil - now) / 36e5)}h`);
        if ((r?.sDis || 0) >= 4) parts.push('badge-only');
        return parts.length ? [`${id}: ${parts.join(', ')}`] : [];
      });
      return h.fieldset({ disabled: ro, style: 'border:0;padding:0;margin:8px 0 0;display:grid;gap:8px' },
        h.div({ style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
          h.label(`Daily Cap: ${c.capDay} `, h.input({ type: 'range', min: 0, max: 4, value: c.capDay, oninput: e => saveJitaiCfg({ capDay: +e.target.value }) })),
          h.label('Quiet ', h.input({ type: 'time', value: fmtMin(c.quietStart), onchange: e => saveJitaiCfg({ quietStart: parseMin(e.target.value) }) })),
          h.label('to ', h.input({ type: 'time', value: fmtMin(c.quietEnd), onchange: e => saveJitaiCfg({ quietEnd: parseMin(e.target.value) }) }))
        ),
        h.small(notes.length ? `Learned: ${notes.join(' · ')}` : `No active shifts or cooldowns (${firedN}/${c.capDay} sent today)`),
        h.div({ style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
          h.label(h.input({ type: 'checkbox', checked: !!c.paused, onchange: e => saveJitaiCfg({ paused: e.target.checked }) }), ' Pause All'),
          h.button({ type: 'button', onclick: resetJitai }, 'Reset Learned Timings')
        )
      );
    }
  );

  const renderQuietSchedSection = () => h.details({ class: 'pk-card' },
    h.summary(h.b('Quiet Hours & Scheduling')),
    () => {
      const q = getQuietCfg(), ro = !can(PERM.WRITE_OWN), canPlan = can(PERM.WRITE_PLAN);
      const active = q.syncSleep && state.sleepScs?.bedM != null ? [state.sleepScs.bedM, state.sleepScs.wakeM] : [q.startM, q.endM];
      return h.div({ style: 'display:grid;gap:8px;margin-top:8px' },
        h.label(h.input({ type: 'checkbox', disabled: ro, checked: !!q.syncSleep, onchange: e => saveQuietCfg({ syncSleep: e.target.checked }) }), ' Auto-Sync with Sleep Window'),
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.label('Quiet ', h.input({ type: 'time', value: fmtMin(active[0]), disabled: ro || !!q.syncSleep, onchange: e => saveQuietCfg({ startM: parseMin(e.target.value) }) })),
          h.label('to ', h.input({ type: 'time', value: fmtMin(active[1]), disabled: ro || !!q.syncSleep, onchange: e => saveQuietCfg({ endM: parseMin(e.target.value) }) }))
        ),
        h.div({ style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
          h.label('Gap Buffer ', h.select({ disabled: ro, onchange: e => saveQuietCfg({ bufferM: +e.target.value }) },
            ...[0, 15, 30].map(m => h.option({ value: m, selected: q.bufferM === m }, `${m}m`))
          )),
          h.label(h.input({ type: 'checkbox', disabled: ro, checked: !!q.autoShift, onchange: e => saveQuietCfg({ autoShift: e.target.checked }) }), ' Auto-Shift Conflicts')
        ),
        h.div({ style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
          h.small('Allow Bypass:'),
          ...[['wake_alarm', 'Wake Alarm'], ['race', 'Race / Fixed']].map(([tag, lbl]) =>
            h.label(h.input({ type: 'checkbox', disabled: ro, checked: q.allow.includes(tag), onchange: e => toggleQuietAllow(tag, e.target.checked) }), ` ${lbl}`)
          )
        ),
        sched?.rippleMissed && canPlan ? h.button({
          type: 'button',
          onclick: async () => { const res = await sched.rippleMissed(new Date().toISOString().slice(0, 10)); ui.toast(`Rippled ${res?.moved ?? 0} missed workouts`); }
        }, 'Ripple Missed Workouts') : null
      );
    }
  );

  const renderNotifSection = () => h.details({ class: 'pk-card' },
    h.summary(h.b('Smart Notifications')),
    () => {
      const c = getNotifCfg(), ro = !can(PERM.WRITE_OWN);
      return h.fieldset({ disabled: ro, style: 'border:0;padding:0;margin:8px 0 0;display:grid;gap:8px' },
        h.label(h.input({ type: 'checkbox', checked: !!c.dnd, onchange: e => saveNotifCfg({ dnd: e.target.checked ? 1 : 0 }) }), ' Do Not Disturb (urgent timers bypass)'),
        h.div({ style: 'display:flex;gap:8px;flex-wrap:wrap' },
          ...[['inapp', 'In-App'], ['web', 'Browser/PWA'], ['native', 'Phone/Watch'], ['mesh', 'P2P Relay']].map(([k, lbl]) =>
            h.label(h.input({ type: 'checkbox', checked: !!c.ch[k], onchange: e => toggleNotifCh(k, e.target.checked) }), ` ${lbl}`)
          )
        ),
        h.label(`Daily Nudge Cap: ${c.dailyCap} `, h.input({ type: 'range', min: 1, max: 6, value: c.dailyCap, oninput: e => saveNotifCfg({ dailyCap: +e.target.value }) })),
        h.input({ type: 'url', placeholder: 'Self-hosted webhook (e.g. https://ntfy.sh/topic)', value: c.webhook || '', onchange: e => saveNotifCfg({ webhook: e.target.value.trim() }) }),
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.button({
            type: 'button',
            onclick: () => notify ? notify.send({ id: `test:${Date.now()}`, cat: 'urgent', prio: 'urgent', title: 'Pocket Hub Test Alert', body: 'Smart multi-channel delivery active.' }) : ui.toast('Notify router unavailable')
          }, 'Send Test Alert'),
          h.small('Nudges auto-mute during illness, injury, travel, or race day.')
        )
      );
    }
  );

  const renderDrawer = () => {
    refreshQuota();
    const rIn = h.input({ placeholder: 'Room ID', value: isGuest() || !can(PERM.VAULT_SEC) ? '' : (state.roomId || '') });
    const pIn = h.input({ type: 'password', placeholder: 'Room password', value: isGuest() || !can(PERM.VAULT_SEC) ? '' : (state.roomPass || '') });
    const fIn = h.input({ type: 'file', accept: '.zip,.json', style: 'display:none', onchange: e => restoreBackup(e.target.files[0]) });
    return h.div({ style: 'display:grid;gap:12px' },
      h.h3({ style: 'margin:0' }, 'Vault & Identity'),
      renderRbacBanner(),
      renderGuestSection(),
      renderEntitlementSection(),
      renderAuthSection(),
      renderProfileSection(),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Peer Mesh & Outbox'),
        () => isGuest()
          ? h.small('Trystero P2P transport and live IndexedDB outbox are suspended while Guest Preview is active.')
          : !can(PERM.VAULT_SEC)
          ? h.small('Mesh room credentials are restricted to the vault owner.')
          : h.div({ style: 'display:grid;gap:6px' },
            h.div({ style: 'display:flex;gap:6px' }, rIn, pIn),
            h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
              h.button({ onclick: () => { state.roomId = localStorage.pk_room = rIn.value.trim(); state.roomPass = localStorage.pk_pass = pIn.value; events.emit('mesh:reconnect'); ui.toast('Reconnecting mesh'); } }, 'Pair / Reconnect'),
              hasPrfRoom.val ? h.button({ onclick: () => { pIn.value = prfRoomSecret; state.roomPass = localStorage.pk_pass = prfRoomSecret; events.emit('mesh:reconnect'); ui.toast('Room key derived from Passkey PRF'); } }, 'Derive Key from PRF') : null,
              h.button({ onclick: () => mesh.flush(true) }, () => `Flush Outbox${state.deadLetters ? ` (${state.deadLetters} dead)` : ''}`)
            )
          )
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Theme & OPFS Storage'),
        h.div({ style: 'display:flex;gap:6px' }, ...['light dark', 'light', 'dark'].map(t => h.button({
          'data-on': () => (state.uiTheme || 'light dark') === t,
          onclick: () => { state.uiTheme = t; setPref('ui_theme', t); }
        }, t === 'light dark' ? 'System' : t))),
        () => {
          const q = quota.val, tot = Math.max(q.quota || 1, q.sqliteBytes + q.mediaBytes, 1);
          const sP = Math.min(100, (q.sqliteBytes / tot) * 100), mP = Math.min(100 - sP, (q.mediaBytes / tot) * 100);
          return h.div(
            h.small(`SQLite: ${fmtMB(q.sqliteBytes)} · Media: ${fmtMB(q.mediaBytes)} / ${fmtMB(q.quota)}`),
            h.div({ style: 'height:8px;background:#8883;border-radius:4px;overflow:hidden;display:flex;margin-top:4px' },
              h.div({ style: `width:${sP}%;background:#2563eb` }), h.div({ style: `width:${mP}%;background:#10b981` }))
          );
        }
      ),
      renderJitaiSection(),
      renderQuietSchedSection(),
      renderNotifSection(),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Modules, Packs & Personas'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, ...PACKS.map(p => h.button({
          'data-on': () => capabilities.has(p),
          onclick: () => togglePackGated(p)
        }, () => `${p.replace('opt-in:', '')}${!hasCap(p === 'opt-in:social' && state.cohortId ? 'cohort:access' : p) ? ' (Pro)' : ''}`))),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, ...Object.keys(PERSONAS).map(k => h.button({ onclick: () => applyPersona(k) }, k)))
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Zero-Cloud Backup & Clinician Report'),
        () => can(PERM.WRITE_OWN) || isGuest() ? h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ onclick: exportBackup }, 'Export ZIP'),
          can(PERM.VAULT_SEC) ? h.button({ onclick: exportSnap }, 'snap.sqlite') : null,
          h.button({ onclick: () => fIn.click() }, 'Restore'), fIn
        ) : h.small('Full ZIP/SQLite archive controls are reserved for the vault owner.'),
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.select({ onchange: e => { summaryDays.val = +e.target.value; } }, ...[30, 60, 90].map(d => h.option({ value: d }, `${d}d`))),
          h.button({ onclick: () => exportClinician(false) }, 'Summary HTML'),
          h.button({ onclick: () => exportClinician(true) }, 'Print / PDF')
        )
      )
    );
  };

  const renderPhotos = () => h.div({ style: 'display:grid;gap:12px' }, () => {
    if (isGuest()) {
      const [silA, silB] = SILHOUETTES;
      return h.div({ style: 'display:grid;gap:10px' },
        h.div({ class: 'pk-card', style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
          h.div({ style: 'display:grid;gap:2px' },
            h.b('Progress Photos (Guest Preview Cloak)'),
            h.small('Owner PIN, Keychain biometrics, and real OPFS photos are cloaked. Drag the slider below to preview split-screen comparison.')
          ),
          h.button({ type: 'button', onclick: () => exitGuest(false) }, 'Exit Guest')
        ),
        h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
          h.div({ style: `position:relative;aspect-ratio:3/4;max-height:360px;overflow:hidden;border-radius:8px;--split:${split.val}%` },
            h.img({ src: silA.src, alt: silA.label, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover' }),
            h.img({ src: silB.src, alt: silB.label, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 0 0 var(--split))' })
          ),
          h.input({ type: 'range', min: 0, max: 100, value: split, oninput: e => { split.val = +e.target.value; } })
        ),
        h.div({ style: 'display:grid;grid-template-columns:repeat(2,minmax(100px,160px));gap:8px' }, ...SILHOUETTES.map(p =>
          h.div({ class: 'pk-card', style: 'padding:6px;display:grid;gap:4px' },
            h.img({ src: p.src, alt: p.label, style: 'width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:6px' }),
            h.small(p.label)
          )
        ))
      );
    }
    if (!can(PERM.VAULT_SEC)) {
      return h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Progress Photos Vault (Restricted)'),
        h.small('Progress photos are protected by owner RBAC isolation and are never shared with Coach or Clinician views.')
      );
    }
    if (!unlocked.val) {
      const pIn = h.input({ type: 'password', inputmode: 'numeric', autocomplete: 'username webauthn', placeholder: pinHash.val ? 'Enter PIN' : 'Create Vault PIN' });
      const submit = async () => {
        secretBuf = pIn.value.trim(); pIn.value = '';
        if (secretBuf.length < 4) return ui.toast('PIN must be 4+ digits');
        const hsh = await sha256(secretBuf); secretBuf = '';
        if (!pinHash.val) {
          await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('pin_hash',?)`, [hsh], ['kv_cfg']);
          pinHash.val = hsh; unlocked.val = true; await Promise.all([loadPhotos(), syncAuthState()]);
        } else if (hsh === pinHash.val) {
          unlocked.val = true; await Promise.all([loadPhotos(), syncAuthState()]);
        } else ui.toast('Incorrect PIN');
      };
      const bioUnlock = async () => {
        try {
          if (await mesh.rpc('auth', 'unlock', ['photo_pin'])) { unlocked.val = true; await Promise.all([loadPhotos(), syncAuthState()]); }
        } catch { ui.toast('Biometric unlock unavailable'); }
      };
      return h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.b('Progress Photos Vault (Locked)'), pIn,
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ onclick: submit }, pinHash.val ? 'Unlock' : 'Set PIN'),
          authCreds.val.length ? h.button({ onclick: () => unlockPasskey('optional') }, 'Unlock with Passkey') : null,
          pinHash.val ? h.button({ onclick: bioUnlock }, 'Biometric Unlock') : null,
          pinHash.val ? h.button({ onclick: destructivePinReset }, 'Reset PIN (Purge)') : null
        )
      );
    }
    const upIn = h.input({ type: 'file', accept: 'image/*', style: 'display:none', onchange: e => uploadPhoto(e.target.files[0]) });
    const a = photos.val.find(p => p.id === cmpA.val), b = photos.val.find(p => p.id === cmpB.val);
    return h.div({ style: 'display:grid;gap:10px' },
      h.div({ class: 'pk-card', style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
        h.button({ onclick: () => upIn.click() }, '+ Add Photo'), upIn,
        h.label(h.input({
          type: 'checkbox', checked: photoBak.val,
          onchange: async e => { photoBak.val = e.target.checked; await profPatch({ 'privacy.photoBackup': photoBak.val }, 'manual'); }
        }), ' Include in ZIP backup'),
        h.button({ style: 'margin-left:auto', onclick: lockVault }, 'Lock')
      ),
      a && b && a.src && b.src ? h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.div({ style: `position:relative;aspect-ratio:3/4;max-height:360px;overflow:hidden;border-radius:8px;--split:${split.val}%` },
          h.img({ src: a.src, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover' }),
          h.img({ src: b.src, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 0 0 var(--split))' })
        ),
        h.input({ type: 'range', min: 0, max: 100, value: split, oninput: e => { split.val = +e.target.value; } })
      ) : null,
      h.div({ style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(100px,1fr));gap:8px' }, ...photos.val.map(p =>
        h.div({ class: 'pk-card', style: 'padding:6px;display:grid;gap:4px' },
          p.src ? h.img({ src: p.src, style: 'width:100%;aspect-ratio:1;object-fit:cover;border-radius:6px' }) : null,
          h.small(p.meta.day || ''),
          h.div({ style: 'display:flex;gap:4px' },
            h.button({ 'data-on': () => cmpA.val === p.id, onclick: () => { cmpA.val = p.id; } }, 'A'),
            h.button({ 'data-on': () => cmpB.val === p.id, onclick: () => { cmpB.val = p.id; } }, 'B')
          )
        )
      ))
    );
  });

  events.on('paywall:open', e => openPaywall(e?.detail || e || {}));
  events.on('mesh:event', async e => {
    const m = e?.detail || e;
    if (isGuest()) return;
    if (m?.topic === 'vault:grant' && m.payload?.tok) await importGrantToken(m.payload.tok, null, false);
    if (m?.topic === 'role:revoke' && m.payload?.rid) {
      await db.exec(
        `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`,
        [`role_${m.payload.rid}`, 'role', Date.now(), '', JSON.stringify({ rid: m.payload.rid, revoked: true, revTs: Date.now() })],
        ['vault_items']
      ).catch(() => {});
      await loadEntitlementsAndRoles();
    }
  });
  events.on('guest:changed', async () => {
    lastAppliedPersona = null;
    lastEvoSig = '';
    lockVault();
    await Promise.all([loadCfg(true), refreshQuota()]);
  });
  events.on('guest:seed', e => seedGuest(db, e?.detail?.persona || e?.persona || guestVal() || defPersona()));
  events.on('db:changed', tags => {
    const all = tags.includes('*');
    if (all || tags.includes('kv_cfg') || tags.includes('profile')) loadCfg();
    if (all || tags.includes('vault_items')) {
      loadEntitlementsAndRoles();
      if (unlocked.val && !isGuest() && can(PERM.VAULT_SEC)) loadPhotos();
    }
    if (all || tags.includes('sessions')) checkPersonaEvolution();
  });
  events.on('vault:backup', exportBackup);
  const onHash = () => consumeHashTokens();
  globalThis.addEventListener?.('hashchange', onHash);
  defer(() => globalThis.removeEventListener?.('hashchange', onHash));
  guest?.registerSeeder?.(seedGuest);
  defer(lockVault);

  (async () => {
    authCaps.val = await globalThis.PublicKeyCredential?.getClientCapabilities?.().catch(() => ({})) || {};
    if (new URLSearchParams(location.search).get('guest') === '1' && !isGuest() && guest?.enter) {
      await enterGuest(defPersona());
    } else if (isGuest()) {
      const cnt = await db.query(`SELECT COUNT(*) AS n FROM sessions`).catch(() => [{ n: 0 }]);
      if (!(cnt[0]?.n > 0)) await seedGuest(db, guestVal() || defPersona());
    }
    await loadCfg();
    await consumeHashTokens();
    await consumeAuthCallback();
    resolvePricing();
    refreshQuota();
    if (!isGuest() && can(PERM.VAULT_SEC) && authCaps.val.conditionalGet && authCreds.val.length && !unlocked.val) unlockPasskey('conditional');
    if (!isGuest() && activeRole.val === 'owner' && can(PERM.WRITE_OWN) && !getProf().persona && !paywallDlg && !roleDlg && !pairDlg && !(state.cardioActive || state.kineActive || state.strWid)) {
      openDay0Modal();
    }
  })();

  return {
    facets: [
      { kind: 'drawer', id: 'vault', title: 'Vault', badge: () => (isGuest() || !can(PERM.VAULT_SEC) ? 0 : state.deadLetters || 0), render: renderDrawer },
      { kind: 'widget', id: 'guest-welcome', title: 'Welcome', prio: 0, hiddenWhenEmpty: true, render: renderWelcomeWidget },
      { kind: 'tab', id: 'vault-photos', pillar: 'Body/More', title: 'Photos', render: renderPhotos },
      { kind: 'action', id: 'vault-plans-cmd', title: 'Plans, Licenses & Access', run: () => openPaywall({ cap: 'opt-in:pro-lab', src: 'cmd_palette' }) },
      { kind: 'action', id: 'vault-guest-cmd', title: 'Guest Preview (Cloak My Vault)', run: () => (isGuest() ? exitGuest(false) : enterGuest(pickedPersona.val)) },
      { kind: 'action', id: 'vault-setup-cmd', title: 'Run Day-0 Profile Setup', run: () => openDay0Modal(true) },
      { kind: 'action', id: 'vault-backup-cmd', title: 'Backup', run: exportBackup }
    ],
    dispose: lockVault
  };
}
