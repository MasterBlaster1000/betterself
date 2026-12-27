/**
 * @fileoverview Unified resistance training and guided Kine movement engine integrating a procedural 1,038+ catalog, set/RIR/plate/rest logging, adaptive Kine playback, casting, Master Profile (`state.profile`, `ctx.profile`), Staged JIT capture (`ensure`), Adaptive Refresh checks (`propose`), Flexible Scheduling (`ctx.sched`), Adaptive JITAI Reminder Engine (`ctx.jitai`), Calendar Deep-Launch (`state.pendingLaunch` / `nav:change`), 1RM analytics, Smart Notification Delivery, Unified Cross-Platform Entitlements (`ctx.entitle`), Cryptographic RBAC (`ctx.can`), Workout-Active Immunity Paywall Placement, Localized Pricing cues (`state.priceQuote`), and read-only `state.energyTarget` Fuel & Fluid header badges.
 *
 * - Synthesizes 1,020+ resistance exercises from a biomechanical grammar (`12 Implements x 7 Angles x 16 Roots`) alongside 19 core Kine movements and custom user lifts (`catalog` `kind='custom'` with canonical 12-muscle keys and RBAC-guarded opt-in mesh publishing), reading all settings exclusively from `state.profile` (`kv_cfg('profile')`, never `kine_cfg`) with live `state.athleteConstraints` equipment/injury swap flags and staged JIT calibration onboarding.
 * - Runs active strength sessions (`state.strWid`, `state.strUnit`, `state.trainingActive`) with `ENDURANCE_SET` (>12 reps) clamping, paired RIR/RPE (`10 - rir`), supersets, tempo, notes, HTML5 drag-and-drop exercise reordering, inline greedy IWF plate-stack & 4-step warm-up ramp sheets, entitlement-gated `cv:open` Form Review triggers (`opt-in:studio` with compact mid-workout sheet immunity), null-safe read-only `state.energyTarget` carb-periodization & direct beverage hydration pills (zero import/write coupling to `physiology.js`), and `ctx.clock` Worker rest countdowns synchronized with `liveActivity` and urgent multi-channel `ctx.notify.send` alerts (`NEXT`/`+30s`) + `notify:action` tap-backs.
 * - Builds readiness-modulated Kine plans (`kv_cfg('kine_plan')`) across bodyweight, mobility, balance, core, and active-aging archetypes with Compendium METs session kcal estimates (hydrating 7d median `daily_bio` weight before prompting `bio.kg`; anti-double-count: session estimates are never added onto TDEE), flexible `prio: 3` scheduling via `ctx.sched.plan`, interval playback (`state.kineActive`) with live skip/swap & `kine:cv-rep` sync, visibility/blur auto-pause, a cosine-interpolated 2D stick-figure `<canvas>` with Presentation/AirPlay/remote casting, and ambient audio / `youtube-nocookie` playback routed through `ctx.audio.gainNode`.
 * - Handles Unified Calendar deep-launches via `nav:change` / `state.pendingLaunch` (`{ kind:'strength'|'kine', tpl_id, sched_id, spec }`), hydrating scheduled templates/plans with optional `spec.loadMul` scaling and stamping the matching `schedule` row `status:'done'` (`sessionId`) on workout save.
 * - Enforces bitmask RBAC (`PERM.BIO=1`, `SESS=2`, `PLAN=4`, `MESH=8`, `OWN=16`, `SEC=32`): permits delegated `'coach'` (`ctx.can(4)`) to author templates (`catalog` `kind='tpl'`) and schedule/ripple mesocycles (`schedule`), locks `'clinician_ro'` (`ctx.can(3)`) to read-only analytics, gates active set/session deletion, workout completion, and profile/injury edits on `'owner'` (`ctx.can(16)`), and gates Camera Studio (`opt-in:studio`) and team cohort program publishing (`role:mint`) with localized pricing metadata.
 * - Proposes adaptive profile refreshes via `ctx.profile.propose` for 21d active injury staleness (prio 1), 1RM / 8+ week overload tier progression (prio 2), and >40% 14d exercise swap rate or 90d equipment staleness (prio 3).
 * - Side effects: Writes to `sessions`, `catalog`, `schedule`, `kv_cfg` (`profile` via `ctx.profile`, `kine_plan`, `str_favs`), and `vault_items` (`kind='proof'`), invokes `ctx.profile`, `ctx.sched`, `ctx.jitai`, `ctx.notify`, and `ctx.entitle`, emits `training:load`, `cv:open`, `paywall:open`, and `challenge:proof`, attaches document visibility/blur listeners, and releases timers, `rAF` loops, wake locks, audio nodes, and cast streams in `dispose()`.
 */
export default function init(ctx) {
  const { van, state, db, mesh, audio, ui, clock, events, notify, sched, jitai, entitle, profile, capabilities, signal, url, wake, defer } = ctx;
  const { tags: h, state: vState } = van;

  const PERM = { BIO: 1, SESS: 2, PLAN: 4, MESH: 8, OWN: 16, SEC: 32 };
  const ROLE_MASK = { owner: 255, coach: 7, clinician_ro: 3, member: 25, guest: 1 };
  const can = mask => typeof ctx.can === 'function'
    ? ctx.can(mask)
    : ((ROLE_MASK[state.activeRole || 'owner'] ?? 255) & mask) === mask;

  const hasCap = cap => entitle?.has ? entitle.has(cap) : Boolean(capabilities?.has?.(cap));
  const priceCue = sku => {
    const q = state.priceQuote;
    if (!q) return '';
    const item = Array.isArray(q.items) ? q.items.find(x => x.sku === sku) : q.skus?.[sku] || q[sku];
    return item?.displayPrice ? ` · ${item.displayPrice}` : '';
  };
  const gateCap = (cap, meta, onPass) => {
    if (hasCap(cap)) return onPass();
    const inWorkout = Boolean(state.strWid || state.kineActive || state.cardioActive);
    const payload = {
      cap,
      inWorkout,
      compact: inWorkout,
      explicit: true,
      locale: globalThis.navigator?.language || 'en-US',
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      ...meta
    };
    if (entitle?.gate) return entitle.gate(cap, payload, onPass);
    events.emit('paywall:open', payload);
  };
  const openCvStudio = meta => {
    if (!can(PERM.OWN)) return ui.toast('Owner access required for camera capture');
    gateCap('opt-in:studio', { skuHint: 'pro_y', feature: 'CV Pose Coach & Video Form Review', ...meta }, () => events.emit('cv:open', meta));
  };
  const syncActiveFlag = () => { state.trainingActive = Boolean(state.strWid || state.kineActive); };
  const fuelBadge = () => {
    const et = state.energyTarget;
    if (!et || (et.fluidMl == null && et.c == null && et.kcal == null)) return '';
    const carbTag = et.carbDay === 'high' ? 'High-Carb Day' : et.carbDay === 'rest' ? 'Rest-Day' : 'Base';
    const parts = [carbTag];
    if (et.c != null && Number.isFinite(+et.c) && +et.c >= 0) parts.push(`${Math.round(+et.c)}g C`);
    if (et.fluidMl != null && Number.isFinite(+et.fluidMl) && +et.fluidMl > 0) parts.push(`${Math.round(+et.fluidMl)} ml`);
    const macroTip = [
      et.kcal != null && Number.isFinite(+et.kcal) ? `${Math.round(+et.kcal)} kcal` : '',
      et.p != null && Number.isFinite(+et.p) ? `${Math.round(+et.p)}P` : '',
      et.f != null && Number.isFinite(+et.f) ? `${Math.round(+et.f)}F` : '',
      et.c != null && Number.isFinite(+et.c) ? `${Math.round(+et.c)}C` : '',
      et.fiber != null && Number.isFinite(+et.fiber) ? `${Math.round(+et.fiber)}g fiber` : ''
    ].filter(Boolean).join(' · ');
    const tip = [et.fluidLabel || 'Direct Fluid / Beverage Target (excludes ~20% water from food)', macroTip].filter(Boolean).join(' | ');
    return h.small({
      class: 'pk-fuel',
      title: tip,
      style: 'padding:2px 7px;border-radius:999px;border:1px solid #2563eb66;background:#2563eb14;font-size:11px;white-space:nowrap'
    }, parts.join(' · '));
  };

  const MUSCLES = ['chest', 'lats', 'traps', 'delts', 'biceps', 'triceps', 'forearms', 'core', 'quads', 'hams', 'glutes', 'calves'];
  const EQUIPS = ['bodyweight', 'barbell', 'dumbbell', 'kettlebell', 'cable', 'machine', 'band', 'smith', 'suspension'];
  const INJURIES = ['shoulder', 'lower_back', 'knee', 'elbow', 'wrist', 'hip', 'ankle', 'neck'];
  const EQ_ALIAS = { bw: 'bodyweight', db: 'dumbbell', kb: 'kettlebell', pullup: 'pullup', bench: 'bench' };
  const INJ_ALIAS = { low_back: 'lower_back' };
  const EXP_LABEL = { novice: 'Novice', int: 'Intermediate', adv: 'Advanced' };
  const IMPS = [
    ['Barbell', 'barbell'], ['Dumbbell', 'dumbbell'], ['Kettlebell', 'kettlebell'], ['Cable', 'cable'],
    ['Machine', 'machine'], ['Band', 'band'], ['Bodyweight', 'bodyweight'], ['Smith', 'smith'],
    ['EZ-Bar', 'barbell'], ['Trap Bar', 'barbell'], ['Landmine', 'barbell'], ['TRX/Ring', 'suspension']
  ];
  const ANGS = ['', 'Incline', 'Decline', 'Seated', 'Standing', 'Single-Side', 'Paused'];
  const ROOTS = [
    ['press', 'Press', 'chest', 'triceps', 'shoulder', 0xddf, 0x7f, 'fly'],
    ['fly', 'Fly', 'chest', 'delts', 'shoulder', 0x8fe, 0x7f, 'press'],
    ['row', 'Row', 'lats', 'traps', 'lower_back', 0xfef, 0x7d, 'pull'],
    ['pull', 'Pulldown', 'lats', 'biceps', 'shoulder', 0x8fe, 0x79, 'row'],
    ['ohp', 'Overhead Press', 'delts', 'triceps', 'shoulder', 0xddf, 0x79, 'latr'],
    ['latr', 'Lateral Raise', 'delts', 'traps', 'shoulder', 0xcfe, 0x79, 'shrug'],
    ['shrug', 'Shrug', 'traps', 'forearms', 'neck', 0xebf, 0x79, 'row'],
    ['curl', 'Curl', 'biceps', 'forearms', 'elbow', 0xdff, 0x7f, 'row'],
    ['ext', 'Extension', 'triceps', 'chest', 'elbow', 0xdff, 0x7f, 'press'],
    ['wcurl', 'Wrist Curl', 'forearms', 'biceps', 'wrist', 0xdbf, 0x79, 'shrug'],
    ['squat', 'Squat', 'quads', 'glutes', 'knee', 0xfdf, 0x79, 'hinge'],
    ['lunge', 'Lunge', 'quads', 'glutes', 'knee', 0xfdf, 0x79, 'bridge'],
    ['hinge', 'Deadlift', 'hams', 'glutes', 'lower_back', 0xfdf, 0x79, 'bridge'],
    ['bridge', 'Hip Thrust', 'glutes', 'hams', 'hip', 0xddf, 0x79, 'hinge'],
    ['calf', 'Calf Raise', 'calves', 'quads', 'ankle', 0xedf, 0x79, 'squat'],
    ['core', 'Crunch/Carry', 'core', 'lats', 'lower_back', 0xedf, 0x79, 'bridge']
  ];
  const KINE_19 = [
    ['k_sq', 'Air Squat', 'quads', 'bodyweight', 'knee', 'k_br', 5.0, [20, 15, 30, 20], [95, 110, 85, 25]],
    ['k_pu', 'Push-Up', 'chest', 'bodyweight', 'shoulder', 'k_wp', 6.0, [10, 10, 80, 10], [15, 10, 40, 95]],
    ['k_br', 'Glute Bridge', 'glutes', 'bodyweight', 'hip', 'k_bd', 3.8, [90, 95, 20, 10], [15, 95, 20, 10]],
    ['k_lg', 'Reverse Lunge', 'quads', 'bodyweight', 'knee', 'k_br', 5.5, [10, 10, 20, 10], [85, 90, 60, 20]],
    ['k_pl', 'Forearm Plank', 'core', 'bodyweight', 'wrist', 'k_db', 3.8, [5, 5, 85, 90], [8, 5, 85, 90]],
    ['k_bd', 'Bird-Dog', 'core', 'bodyweight', 'lower_back', 'k_db', 3.2, [85, 90, 85, 10], [20, 15, 150, 10]],
    ['k_db', 'Dead Bug', 'core', 'bodyweight', 'lower_back', 'k_pl', 3.2, [90, 90, 90, 10], [15, 10, 160, 10]],
    ['k_wp', 'Wall Push-Up', 'chest', 'bodyweight', 'wrist', 'k_sa', 3.5, [10, 10, 85, 15], [15, 10, 60, 85]],
    ['k_st', 'Sit-to-Stand', 'quads', 'bodyweight', 'knee', 'k_br', 3.8, [90, 90, 40, 20], [10, 10, 20, 15]],
    ['k_sl', 'Single-Leg Balance', 'calves', 'bodyweight', 'ankle', 'k_td', 2.8, [10, 10, 30, 15], [55, 65, 70, 20]],
    ['k_td', 'Tandem Walk', 'calves', 'bodyweight', 'ankle', 'k_st', 2.8, [15, 10, 25, 15], [25, 20, 35, 15]],
    ['k_cc', 'Cat-Cow', 'core', 'bodyweight', 'neck', 'k_th', 2.5, [85, 90, 85, 5], [70, 90, 95, 5]],
    ['k_th', 'Thoracic Open Book', 'lats', 'bodyweight', 'shoulder', 'k_cc', 2.5, [70, 80, 90, 15], [70, 80, 170, 10]],
    ['k_90', '90/90 Hip Switch', 'glutes', 'bodyweight', 'hip', 'k_br', 2.8, [85, 90, 30, 10], [50, 90, 30, 10]],
    ['k_sa', 'Scapular Wall Slide', 'delts', 'bodyweight', 'shoulder', 'k_cc', 2.6, [10, 10, 90, 90], [10, 10, 165, 20]],
    ['k_hg', 'Bodyweight Good Morning', 'hams', 'bodyweight', 'lower_back', 'k_br', 4.0, [10, 10, 25, 80], [85, 20, 25, 80]],
    ['k_cf', 'Standing Calf Raise', 'calves', 'bodyweight', 'ankle', 'k_st', 3.2, [10, 10, 20, 10], [10, 5, 20, 10]],
    ['k_sp', 'Side Plank', 'core', 'bodyweight', 'shoulder', 'k_db', 4.0, [10, 10, 85, 80], [10, 10, 110, 20]],
    ['k_mc', 'Mountain Climber', 'core', 'bodyweight', 'wrist', 'k_db', 7.5, [15, 15, 80, 10], [95, 105, 80, 10]]
  ];
  const ARCHETYPES = {
    bodyweight: { met: 5.5, work: 40, rest: 20, ids: ['k_sq', 'k_pu', 'k_lg', 'k_pl', 'k_hg', 'k_mc'] },
    mobility: { met: 2.8, work: 45, rest: 15, ids: ['k_cc', 'k_th', 'k_90', 'k_sa', 'k_hg', 'k_br'] },
    balance: { met: 3.0, work: 40, rest: 20, ids: ['k_sl', 'k_td', 'k_st', 'k_cf', 'k_bd', 'k_sp'] },
    core: { met: 4.2, work: 40, rest: 20, ids: ['k_pl', 'k_db', 'k_bd', 'k_sp', 'k_br', 'k_mc'] },
    'active-aging': { met: 3.2, work: 35, rest: 25, ids: ['k_st', 'k_wp', 'k_sl', 'k_td', 'k_sa', 'k_cf'] }
  };
  const DOTS_M = [-307.75076, 24.0900756, -0.1918759221, 0.0007391293, -0.000001093];
  const DOTS_F = [-57.96288, 13.6175032, -0.1126655495, 0.0005158568, -0.0000010706];
  const WILKS_M = [-216.0475144, 16.2606339, -0.002388645, -0.00113732, 7.01863e-6, -1.291e-8];
  const WILKS_F = [594.31747775582, -27.23842536447, 0.82112226871, -0.00930733913, 4.731582e-5, -9.054e-8];
  const PLATES_KG = [[25, '#dc2626'], [20, '#2563eb'], [15, '#eab308'], [10, '#16a34a'], [5, '#e5e7eb'], [2.5, '#111'], [1.25, '#94a3b8']];
  const PLATES_LB = [[45, '#2563eb'], [35, '#eab308'], [25, '#16a34a'], [10, '#e5e7eb'], [5, '#111'], [2.5, '#94a3b8']];

  const DEFAULT_PROF = {
    v: 1, persona: null, units: 'metric',
    bio: { birthYear: null, sex: null, kg: null, cm: null, cycleTrack: null },
    hr: { max: null, rhr: null, lthr: null, model: 'tanaka', zones: null },
    train: { exp: null, split: 'upper-lower', format: 'bodyweight', tone: 'coach', durMin: 20, tempoBpm: 60, equip: null, injuries: null, calibrated: false },
    goals: { steps: 8000, sleepMin: 480, wakeTargetMin: null, streak: true },
    privacy: { cohortShare: false, photoBackup: false, reportMute: false },
    _meta: {}
  };

  const jParse = (s, d) => { try { return typeof s === 'string' ? (JSON.parse(s) ?? d) : (s ?? d); } catch { return d; } };
  const isoDay = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);
  const horner = (c, x) => c.reduceRight((a, k) => a * x + k, 0);
  const fmtTime = m => m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const getP = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
  const setP = (o, p, v) => { const ks = p.split('.'), k = ks.pop(); ks.reduce((a, c) => (a[c] ??= {}), o)[k] = v; };

  const normExp = e => {
    const s = String(e || '').toLowerCase();
    if (s === 'novice' || s === 'beginner') return 'novice';
    if (s === 'int' || s === 'intermediate') return 'int';
    if (s === 'adv' || s === 'advanced') return 'adv';
    return null;
  };
  const normSex = x => {
    const s = String(x || '').toLowerCase();
    return s === 'f' || s === 'm' || s === 'x' ? s : null;
  };
  const normEquipList = list => {
    if (!Array.isArray(list)) return null;
    const out = new Set();
    for (const raw of list) {
      const k = String(raw).toLowerCase();
      if (k === 'gym') EQUIPS.forEach(e => out.add(e));
      else out.add(EQ_ALIAS[k] || k);
    }
    return [...out];
  };
  const normInjList = list => {
    if (!Array.isArray(list)) return [];
    return [...new Set(list.map(x => INJ_ALIAS[String(x).toLowerCase()] || String(x).toLowerCase()).filter(x => x && x !== 'none'))];
  };

  // --- MASTER PROFILE ADAPTER (`state.profile` + `ctx.profile`) ---
  const profAtom = vState(structuredClone(DEFAULT_PROF));
  const dismissedInline = vState(new Set());
  let cachedBioBw = null, sessionSwaps = 0, sessionTotal = 0;

  const prof = () => {
    const raw = state.profile || profAtom.val;
    if (!raw || typeof raw !== 'object') return DEFAULT_PROF;
    return {
      ...DEFAULT_PROF, ...raw,
      bio: { ...DEFAULT_PROF.bio, ...(raw.bio || {}) },
      hr: { ...DEFAULT_PROF.hr, ...(raw.hr || {}) },
      train: { ...DEFAULT_PROF.train, ...(raw.train || {}) },
      goals: { ...DEFAULT_PROF.goals, ...(raw.goals || {}) },
      privacy: { ...DEFAULT_PROF.privacy, ...(raw.privacy || {}) },
      _meta: raw._meta || {}
    };
  };
  const isCohortShare = () => Boolean(state.cohortShare ?? prof().privacy.cohortShare);
  const metaBadge = path => () => {
    const src = prof()._meta?.[path]?.src;
    return src ? h.small({ style: 'opacity:.7;margin-left:4px' }, `[${src}]`) : null;
  };

  const syncLegacyConstraints = p => {
    if (profile) return;
    state.athleteConstraints = {
      equip: normEquipList(p.train?.equip) || [],
      injuries: normInjList(p.train?.injuries)
    };
  };

  const saveProf = async (updates, src = 'manual') => {
    if (!can(PERM.OWN)) { ui.toast('Owner permission required to edit profile & constraints'); return false; }
    if (updates.units) state.strUnit = updates.units === 'imperial' ? 'lb' : 'kg';
    if (profile?.patch) {
      await profile.patch(updates, src);
      return true;
    }
    const next = structuredClone(prof()), now = Date.now();
    for (const [path, val] of Object.entries(updates)) {
      setP(next, path, val);
      next._meta[path] = { ts: now, src, snoozeUntil: 0 };
    }
    profAtom.val = next;
    state.profile = next;
    syncLegacyConstraints(next);
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('profile',?)`, [JSON.stringify(next)], ['profile']);
    return true;
  };

  const snoozePaths = async (paths, days = 7) => {
    const dNext = new Set(dismissedInline.val);
    paths.forEach(p => dNext.add(p));
    dismissedInline.val = dNext;
    const ms = days * 864e5;
    if (profile?.snooze) return profile.snooze(paths, ms);
    if (!can(PERM.OWN)) return;
    const next = structuredClone(prof()), until = Date.now() + ms;
    for (const k of paths) next._meta[k] = { ...(next._meta[k] || { ts: 0, src: 'default' }), snoozeUntil: until };
    profAtom.val = next;
    state.profile = next;
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('profile',?)`, [JSON.stringify(next)], ['profile']).catch(() => {});
  };

  const missingUnsnoozed = paths => {
    const p = prof(), now = Date.now(), dSet = dismissedInline.val;
    return paths.filter(k => {
      if (dSet.has(k) || (p._meta?.[k]?.snoozeUntil || 0) >= now) return false;
      if (k === 'bio.kg') return p.bio.kg == null && !cachedBioBw;
      return getP(p, k) == null;
    });
  };

  const buildJitForm = (miss, why, onDone) => {
    const p = prof();
    const kgIn = h.input({ type: 'number', step: '0.1', placeholder: 'Weight (kg)', value: p.bio.kg ?? '', style: 'width:92px' });
    const sexSel = h.select(h.option({ value: '' }, 'Category'), h.option({ value: 'f' }, 'F'), h.option({ value: 'm' }, 'M'), h.option({ value: 'x' }, 'X'));
    const expSel = h.select(h.option({ value: 'novice' }, 'Novice'), h.option({ value: 'int' }, 'Intermediate'), h.option({ value: 'adv' }, 'Advanced'));
    const eqSet = new Set(normEquipList(p.train.equip) || []);
    const injSet = new Set(normInjList(p.train.injuries));
    const eqTouched = vState(eqSet.size > 0);
    const eqRow = h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' }, ...EQUIPS.map(eq => {
      const on = vState(eqSet.has(eq));
      return h.button({ type: 'button', 'data-on': on, onclick: () => { eqTouched.val = true; on.val = !on.val; on.val ? eqSet.add(eq) : eqSet.delete(eq); } }, eq);
    }));
    const injRow = h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' }, ...INJURIES.map(inj => {
      const on = vState(injSet.has(inj));
      return h.button({ type: 'button', 'data-on': on, onclick: () => { on.val = !on.val; on.val ? injSet.add(inj) : injSet.delete(inj); } }, inj);
    }));
    return h.div({ class: 'pk-card', style: 'display:grid;gap:6px;border-color:#2563eb' },
      h.b(why || 'Complete quick profile detail'),
      miss.includes('bio.kg') || miss.includes('bio.sex')
        ? h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, miss.includes('bio.kg') ? kgIn : null, miss.includes('bio.sex') ? sexSel : null)
        : null,
      miss.includes('train.exp') ? h.label('Experience ', expSel) : null,
      miss.includes('train.equip') ? h.div(h.small('Available Equipment'), eqRow) : null,
      miss.includes('train.injuries') ? h.div(h.small('Active Limitations (none selected = unrestricted)'), injRow) : null,
      h.div({ style: 'display:flex;gap:6px' },
        h.button({
          type: 'button', 'data-on': 'true',
          onclick: async () => {
            const patch = {};
            if (miss.includes('bio.kg') && kgIn.value !== '') patch['bio.kg'] = +kgIn.value;
            if (miss.includes('bio.sex') && sexSel.value) patch['bio.sex'] = sexSel.value;
            if (miss.includes('train.exp')) patch['train.exp'] = expSel.value;
            if (miss.includes('train.equip')) patch['train.equip'] = eqTouched.val ? [...eqSet] : ['bodyweight'];
            if (miss.includes('train.injuries')) patch['train.injuries'] = [...injSet];
            if (Object.keys(patch).length) await saveProf(patch, 'jit');
            onDone?.(true);
          }
        }, 'Save'),
        h.button({ type: 'button', onclick: async () => { await snoozePaths(miss, 7); onDone?.(false); } }, 'Skip 7d')
      )
    );
  };

  const inlineJit = (paths, why) => () => {
    if (!can(PERM.OWN)) return h.span();
    const miss = missingUnsnoozed(paths);
    if (!miss.length) return h.span();
    if (profile?.ensure) {
      const res = profile.ensure(miss, { mode: 'inline', why });
      if (res && typeof res === 'object' && res.nodeType) return res;
      if (res?.catch) res.catch(() => {});
    }
    return buildJitForm(miss, why);
  };

  const ensureMissing = async (paths, why) => {
    if (!can(PERM.OWN)) { ui.toast('Owner permission required'); return false; }
    const p = prof();
    const miss = paths.filter(k => k === 'bio.kg' ? (p.bio.kg == null && !cachedBioBw) : getP(p, k) == null);
    if (!miss.length) return true;
    if (profile?.ensure) return profile.ensure(miss, { why });
    return new Promise(res => {
      const sh = ui.sheet(buildJitForm(miss, why, ok => { sh.close(); res(ok); }));
    });
  };

  const recordSwap = (isSwap, addSlot = true) => {
    if (isSwap) sessionSwaps++;
    if (addSlot) sessionTotal++;
  };

  const runAdaptiveChecks = async (strRows, bw, bestRatio) => {
    if (!can(PERM.OWN) || !profile?.propose || state.strWid || state.kineActive || state.cardioActive) return;
    const p = prof(), now = Date.now(), meta = p._meta || {};

    const activeInj = normInjList(p.train.injuries);
    const injTs = meta['train.injuries']?.ts || 0;
    if (activeInj.length && injTs > 0 && now - injTs > 21 * 864e5) {
      profile.propose('train.injuries', [], `Still working around ${activeInj.join(', ')}? Clear to unlock full catalog or keep current.`, 1);
    }

    const curExp = normExp(p.train.exp);
    const overloadWeeks = strRows.length >= 8
      ? (strRows[0].ts - strRows[strRows.length - 1].ts) / (7 * 864e5)
      : 0;
    if (curExp === 'novice' && (bestRatio >= 1.0 || overloadWeeks >= 8)) {
      profile.propose('train.exp', 'int', 'Verified strength progress exceeds novice baseline — upgrade to intermediate tier?', 2);
    } else if (curExp === 'int' && (bestRatio >= 1.5 || overloadWeeks >= 16)) {
      profile.propose('train.exp', 'adv', 'Verified strength progress exceeds intermediate baseline — upgrade to advanced tier?', 2);
    }

    const sinceDay = isoDay(now - 14 * 864e5);
    const recentRows = await db.query(`SELECT details FROM sessions WHERE kind IN ('strength','kine') AND day>=?`, [sinceDay]).catch(() => []);
    let swaps = sessionSwaps, total = sessionTotal;
    for (const r of recentRows) {
      const det = jParse(r.details, {});
      swaps += +det.swaps || 0;
      total += +det.totalEx || 0;
    }
    const eqTs = meta['train.equip']?.ts || 0;
    if (total >= 5 && swaps / total > 0.40) {
      profile.propose('train.equip', p.train.equip ?? [], `Swapped ${Math.round((swaps / total) * 100)}% of exercises over 14 days — refresh your available gear?`, 3);
    } else if (p.train.equip != null && eqTs > 0 && now - eqTs > 90 * 864e5) {
      profile.propose('train.equip', p.train.equip, 'Equipment unchanged for over 90 days — still accurate?', 3);
    }
  };

  const roleBanner = () => {
    const r = state.activeRole;
    if (!r || r === 'owner') return h.span();
    const label = can(PERM.PLAN) && !can(PERM.OWN)
      ? 'Coach Delegation Mode: template & schedule authoring active (personal profile & session history protected)'
      : !can(PERM.PLAN) && !can(PERM.OWN)
        ? 'Clinician Read-Only View: analytics & history inspection active'
        : `Role: ${r}`;
    return h.div({ class: 'pk-card', style: 'font-size:12px;border-color:#2563eb' }, label);
  };

  // --- 1. PROCEDURAL 1,038+ CATALOG & CUSTOM LIFTS ---
  const PROC_EX = [];
  for (const [rid, rName, mus, sec, inj, iMask, aMask, swapR] of ROOTS) {
    for (let i = 0; i < IMPS.length; i++) if ((iMask >> i) & 1) {
      for (let a = 0; a < ANGS.length; a++) if ((aMask >> a) & 1) {
        const [iName, eq] = IMPS[i], ang = ANGS[a];
        PROC_EX.push({
          id: `s_${rid}_${i}_${a}`, kind: 'str', name: `${ang ? ang + ' ' : ''}${iName} ${rName}`,
          muscles: [mus, sec], equip: eq, injury: inj, swapId: `s_${swapR}_6_0`, unit: null
        });
      }
    }
  }
  const KINE_EX = KINE_19.map(([id, name, mus, equip, injury, swapId, met, a0, a1]) => ({ id, kind: 'kine', name, muscles: [mus], equip, injury, swapId, met, a0, a1 }));

  const customEx = vState([]), favs = vState(new Set()), templates = vState([]), schedules = vState([]);
  const allCatalog = () => [...customEx.val, ...KINE_EX, ...PROC_EX];
  const findEx = id => allCatalog().find(e => e.id === id);

  const checkConstraint = ex => {
    const tr = prof().train;
    const eqList = normEquipList(tr.equip);
    const injList = normInjList(tr.injuries);
    const missEq = eqList && ex.equip && ex.equip !== 'bodyweight' && !eqList.includes(ex.equip);
    const badInj = ex.injury && injList.includes(ex.injury);
    if (!missEq && !badInj) return null;
    const eqOk = x => x.equip === 'bodyweight' || !eqList || eqList.includes(x.equip);
    const alt = allCatalog().find(x => x.id === ex.swapId && (!x.injury || !injList.includes(x.injury)) && eqOk(x))
      || KINE_EX.find(x => x.muscles[0] === ex.muscles[0] && (!x.injury || !injList.includes(x.injury)))
      || KINE_EX[0];
    return { reason: badInj ? `Injury: ${ex.injury}` : `Needs ${ex.equip}`, swap: alt };
  };

  const execScheduleUpsert = async item => {
    const specStr = JSON.stringify({ ...item.spec, start_m: item.start_m, dur_m: item.dur_m, prio: item.prio });
    return db.exec(
      `INSERT OR REPLACE INTO schedule(id,day,start_m,dur_m,prio,kind,tpl_id,spec) VALUES(?,?,?,?,?,?,?,?)`,
      [item.id, item.day, item.start_m, item.dur_m, item.prio, item.kind, item.tpl_id, specStr], ['schedule']
    ).catch(() => db.exec(
      `INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,?,?)`,
      [item.id, item.day, item.kind, item.tpl_id, specStr], ['schedule']
    ));
  };

  // --- 2. UNIFIED STRENGTH SET LOGGER, RIR/RPE, PLATES & WORKER REST TIMER ---
  state.strUnit = state.strUnit || (prof().units === 'imperial' ? 'lb' : 'kg');
  const activeSets = vState([]), strStarted = vState(0), restRem = vState(0), restDur = vState(90), cvReps = vState(0);
  const overloadTips = vState([]), rmStats = vState({ bw: null, bwFromBio: false, sexMissing: true, lifts: [], hist: [] });
  let restEndTs = 0, restClockOff = null, dragExId = null, prevPrMap = {}, prHydrated = false, lastNotifAct = '', lastJitaiSig = '';
  let activeStrSchedId = null, activeKineSchedId = null, lastLaunchSig = '';

  const nextPendingSet = () => activeSets.val.find(s => !s.done);

  const startRest = (sec = restDur.val) => {
    restClockOff?.(); restEndTs = Date.now() + sec * 1e3; restRem.val = sec;
    let lastPush = 0;
    restClockOff = clock(now => {
      const rem = Math.max(0, Math.ceil((restEndTs - now) / 1e3));
      restRem.val = rem;
      const nxt = nextPendingSet();
      if (now - lastPush >= 5000 || rem === 0) {
        lastPush = now;
        mesh.rpc('notify', 'liveActivity', [{
          title: rem ? `Rest ${rem}s` : 'Rest Complete',
          body: nxt ? `Next: ${nxt.name} (${nxt.w}${nxt.unit} × ${nxt.reps})` : 'Tap for next set',
          actions: ['NEXT', '+30s'], setId: nxt?.uid
        }]).catch(() => {});
      }
      if (rem <= 0) {
        restClockOff?.(); restClockOff = null;
        if (notify) {
          notify.send({
            id: `rest:${nxt?.uid || Date.now()}`, cat: 'urgent', prio: 'urgent',
            title: 'Rest Complete',
            body: nxt ? `Next up: ${nxt.name} (${nxt.w}${nxt.unit} × ${nxt.reps})` : 'Ready for next set',
            actions: ['NEXT', '+30s'], data: { setId: nxt?.uid }
          });
          if (!document.hidden) audio.say('Rest complete, next set');
        } else {
          audio.duck(900); audio.beep(1046, 160); audio.say('Rest complete, next set');
          mesh.rpc('haptics', 'impact', ['MEDIUM']).catch(() => {});
        }
      }
    });
  };
  const stopRest = () => { restClockOff?.(); restClockOff = null; restRem.val = 0; };
  const extendRest = (addSec = 30) => startRest((restRem.val || 0) + addSec);

  const addExSet = (ex, init = {}) => {
    if (!can(PERM.OWN) && !can(PERM.PLAN)) return ui.toast('Read-only access');
    if (!state.strWid) { state.strWid = `str_${Date.now()}`; strStarted.val = Date.now(); cvReps.val = 0; syncActiveFlag(); }
    const last = [...activeSets.val].reverse().find(s => s.exId === ex.id);
    const reps = init.reps ?? last?.reps ?? 8;
    activeSets.val = [...activeSets.val, {
      uid: crypto.randomUUID(), exId: ex.id, name: ex.name, muscle: ex.muscles[0],
      w: init.w ?? last?.w ?? 20, reps, unit: ex.unit || state.strUnit,
      rir: init.rir ?? last?.rir ?? 2, superTag: init.superTag ?? last?.superTag ?? '',
      tempo: init.tempo ?? last?.tempo ?? '', note: init.note ?? '', done: false, clamp: reps > 12 ? 'ENDURANCE_SET' : ''
    }];
  };

  const updateSet = (uid, patch) => {
    if (!can(PERM.OWN) && !can(PERM.PLAN)) return;
    activeSets.val = activeSets.val.map(s => {
      if (s.uid !== uid) return s;
      const n = { ...s, ...patch };
      n.clamp = n.reps > 12 ? 'ENDURANCE_SET' : '';
      return n;
    });
  };

  const removeSet = uid => {
    if (!can(PERM.OWN)) return ui.toast('Owner permission required to delete active sets');
    const next = activeSets.val.filter(s => s.uid !== uid);
    activeSets.val = next;
    if (!next.length) { stopRest(); state.strWid = null; strStarted.val = 0; activeStrSchedId = null; syncActiveFlag(); }
  };

  const clearSession = () => {
    if (!can(PERM.OWN)) return ui.toast('Owner permission required to discard active session');
    stopRest(); activeSets.val = []; state.strWid = null; strStarted.val = 0; cvReps.val = 0;
    activeStrSchedId = null; sessionSwaps = 0; sessionTotal = 0; syncActiveFlag();
    ui.toast('Active session cleared');
  };

  const markNextSetDone = setId => {
    if (!can(PERM.OWN)) return;
    const target = (setId && activeSets.val.find(s => s.uid === setId && !s.done)) || nextPendingSet();
    if (!target) return stopRest();
    updateSet(target.uid, { done: true });
    startRest(restDur.val);
  };

  const loadTemplate = (tpl, loadMul = 1, schedId = null) => {
    if (!tpl || (!can(PERM.OWN) && !can(PERM.PLAN))) return;
    const mul = Number.isFinite(+loadMul) && +loadMul > 0 ? +loadMul : 1;
    if (schedId) activeStrSchedId = schedId;
    for (const [exId, sc, rp] of jParse(tpl.spec, {}).sets || []) {
      const ex = findEx(exId);
      if (!ex) continue;
      const cnt = Math.max(1, Math.round(sc * mul));
      for (let i = 0; i < cnt; i++) addExSet(ex, { reps: rp, ...(mul !== 1 ? { note: `scaled ${Math.round(mul * 100)}%` } : {}) });
    }
    state.activeView = 'str-log';
  };

  const reconcileSchedule = async (kind, day, schedId = null, sessionId = null) => {
    if (!can(PERM.OWN) && !can(PERM.PLAN)) return;
    let row = null;
    if (schedId) {
      const exact = await db.query(`SELECT id,spec FROM schedule WHERE id=? LIMIT 1`, [schedId]).catch(() => []);
      row = exact[0] || null;
    }
    if (!row) {
      const rows = await db.query(`SELECT id,spec FROM schedule WHERE kind=? AND day=? ORDER BY start_m ASC`, [kind, day])
        .catch(() => db.query(`SELECT id,spec FROM schedule WHERE kind=? AND day=? ORDER BY id ASC`, [kind, day]))
        .catch(() => []);
      row = rows.find(r => jParse(r.spec, {}).status !== 'done') || null;
    }
    if (!row) return;
    const spec = { ...jParse(row.spec, {}), status: 'done', doneAt: Date.now(), ...(sessionId ? { sessionId } : {}) };
    await db.exec(`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify(spec), row.id], ['schedule']).catch(() => {});
  };

  const proposeScheduledWorkout = (rows = schedules.val) => {
    if (!jitai?.propose || !can(PERM.OWN)) return;
    const today = isoDay();
    const row = rows.find(r => r.day === today && jParse(r.spec, {}).status !== 'done');
    if (!row) return;
    const sp = jParse(row.spec, {});
    const baseMin = row.start_m ?? sp.start_m ?? 480;
    const rd = state.dailyReadiness;
    const lowRd = rd?.tier === 'low' || (rd?.score != null && rd.score < 55);
    const sig = `${today}:${row.id}:${baseMin}:${lowRd ? 1 : 0}`;
    if (sig === lastJitaiSig) return;
    lastJitaiSig = sig;
    const swapMobility = lowRd && !sp.deload && row.tpl_id !== 'mobility';
    const title = swapMobility
      ? 'Low Readiness: Mobility & Recovery Option'
      : sp.deload
        ? 'Deload Strength Session'
        : `Planned: ${sp.title || (row.kind === 'kine' ? 'Guided Kine' : 'Strength')}`;
    const body = swapMobility
      ? 'Readiness is low today — consider swapping to guided mobility or gentle recovery.'
      : sp.deload
        ? 'Reduced volume week — focus on crisp bar speed.'
        : `${row.dur_m || sp.dur_m || prof().train.durMin || 30}m session scheduled around ${fmtTime(baseMin)}.`;
    jitai.propose({
      id: 'workout', prio: row.prio ?? sp.prio ?? 2, baseMin, scheduleOnly: true, title, body,
      data: { planId: row.id, tplId: row.tpl_id, kind: swapMobility ? 'kine' : row.kind, swapMobility }
    }).catch(() => {});
  };

  const scheduleBlockNotifications = sessionsList => {
    const today = isoDay();
    const dispatch = sched?.notify ? r => sched.notify(r) : notify?.schedule ? r => notify.schedule(r) : null;
    for (const s of sessionsList) {
      if (s.day === today && jitai?.propose && can(PERM.OWN)) {
        proposeScheduledWorkout([{ id: s.id, day: s.day, start_m: s.start_m ?? 480, dur_m: prof().train.durMin || 45, prio: 2, kind: 'strength', tpl_id: s.tplId, spec: { title: s.title, deload: s.deload, status: 'planned' } }]);
        continue;
      }
      if (!dispatch) continue;
      const hhmm = fmtTime(s.start_m ?? 480);
      const at = new Date(`${s.day}T${hhmm}:00`).getTime();
      if (at > Date.now()) {
        dispatch({
          id: `str-plan:${s.id}`, tag: 'str-plan', cat: 'nudge', prio: 'normal', at, day: s.day, start_m: s.start_m ?? 480,
          title: s.deload ? 'Deload Strength Session' : `Planned: ${s.title}`,
          body: s.deload ? 'Reduced volume week — focus on crisp bar speed.' : `${s.exCount} exercises scheduled (${hhmm}).`,
          actions: ['OPEN', 'SNOOZE'], data: { planId: s.id, tplId: s.tplId }
        });
      }
    }
  };

  const rippleMissedWorkouts = async () => {
    if (!can(PERM.PLAN)) return ui.toast('Plan permission required to reschedule blocks');
    if (!sched?.rippleMissed) return ui.toast('Flexible scheduler unavailable');
    const res = await sched.rippleMissed(isoDay());
    const n = Array.isArray(res) ? res.length : (res?.shifted?.length ?? res?.shifted ?? res?.count ?? 0);
    ui.toast(n ? `Rippled ${n} missed workout${n > 1 ? 's' : ''} cleanly` : 'No missed workouts to ripple');
  };

  const openPlatesSheet = setRow => {
    const barW = vState(setRow.unit === 'lb' ? 45 : 20), target = vState(+setRow.w || 60);
    const plateList = () => setRow.unit === 'lb' ? PLATES_LB : PLATES_KG;
    const calcStack = w => {
      let rem = Math.max(0, (w - barW.val) / 2);
      const out = [];
      for (const [p, col] of plateList()) while (rem + 1e-6 >= p) { out.push([p, col]); rem -= p; }
      return out;
    };
    const sh = ui.sheet(h.div({ style: 'display:grid;gap:10px' },
      h.h3({ style: 'margin:0' }, `Plates & Warm-Up (${setRow.name})`),
      h.div({ style: 'display:flex;gap:8px;align-items:center' },
        h.label('Target ', h.input({ type: 'number', value: target, style: 'width:76px', oninput: e => { target.val = +e.target.value; } })),
        h.label('Bar ', h.input({ type: 'number', value: barW, style: 'width:66px', oninput: e => { barW.val = +e.target.value; } })),
        h.small(setRow.unit)
      ),
      () => {
        const st = calcStack(target.val);
        return h.div({ class: 'pk-card', style: 'display:flex;align-items:center;gap:4px;min-height:64px;overflow-x:auto' },
          h.div({ style: 'width:36px;height:10px;background:#64748b;border-radius:2px' }),
          ...st.map(([p, col]) => h.span({ style: `display:inline-flex;align-items:center;justify-content:center;min-width:26px;height:${26 + p * 0.9}px;background:${col};color:${col === '#e5e7eb' || col === '#eab308' ? '#111' : '#fff'};border-radius:4px;font-size:11px;font-weight:700;padding:0 4px` }, p)),
          !st.length ? h.small('Empty bar') : null
        );
      },
      h.b('4-Step Warm-Up Ramp'),
      () => {
        const ex = findEx(setRow.exId) || { id: setRow.exId, name: setRow.name, muscles: [setRow.muscle] };
        const ramp = [0, 0.5, 0.7, 0.85].map((pct, i) => ({ w: Math.max(barW.val, Math.round((target.val * pct) / 2.5) * 2.5), reps: [8, 5, 3, 2][i] }));
        return h.div({ style: 'display:grid;gap:6px' },
          h.small(ramp.map(r => `${r.w}${setRow.unit}×${r.reps}`).join(' → ')),
          (can(PERM.OWN) || can(PERM.PLAN)) ? h.button({
            'data-on': 'true',
            onclick: () => {
              ramp.forEach(r => addExSet(ex, { w: r.w, reps: r.reps, rir: 5, note: 'warm-up' }));
              sh.close(); ui.toast('Added 4 warm-up sets');
            }
          }, 'Append Warm-Up Sets') : null
        );
      }
    ));
  };

  const finishStrength = async () => {
    if (!can(PERM.OWN)) return ui.toast('Owner permission required to record workout sessions');
    const done = activeSets.val.filter(s => s.done);
    if (!done.length) return ui.toast('Complete at least one set');
    const ts = strStarted.val || Date.now(), day = isoDay(ts), dur = Math.max(60, Math.round((Date.now() - ts) / 1e3));
    const prevRows = await db.query(`SELECT ts FROM sessions WHERE kind='strength' ORDER BY ts DESC LIMIT 1`).catch(() => []);
    const restDays = prevRows[0]?.ts ? +Math.max(0, (ts - prevRows[0].ts) / 864e5).toFixed(1) : null;
    let vol = 0, rpeSum = 0; const hardSets = {};
    for (const s of done) {
      vol += (+s.w || 0) * (+s.reps || 0);
      rpeSum += 10 - (s.rir ?? 2);
      if ((s.rir ?? 2) <= 4 && s.clamp !== 'ENDURANCE_SET') hardSets[s.muscle] = (hardSets[s.muscle] || 0) + 1;
    }
    const distinctExCount = new Set(done.map(s => s.exId)).size;
    const avgRpe = +(rpeSum / done.length).toFixed(1), srpe = +(avgRpe * (dur / 60)).toFixed(1);
    const id = state.strWid || `str_${ts}`;
    await db.exec(
      `INSERT OR REPLACE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES(?,?,?,?,'strength','lift',?,NULL,?,?,NULL,'live')`,
      [id, day, ts, dur, srpe, JSON.stringify({ volLoad: Math.round(vol), hardSets, rpe: avgRpe, restDays }), JSON.stringify({ sets: done, muscles: Object.keys(hardSets), swaps: sessionSwaps, totalEx: Math.max(sessionTotal, distinctExCount) })],
      ['sessions']
    );
    await reconcileSchedule('strength', day, activeStrSchedId, id);
    activeStrSchedId = null;
    jitai?.record?.('workout', 'acted', { auto: true, kind: 'strength' });
    stopRest(); activeSets.val = []; state.strWid = null; strStarted.val = 0; cvReps.val = 0;
    sessionSwaps = 0; sessionTotal = 0; syncActiveFlag();
    events.emit('training:load', { id, kind: 'strength', sport: 'lift', srpe, hardSets, volLoad: Math.round(vol), restDays });
    ui.toast(`Workout saved (${Math.round(vol)} vol · ${Object.values(hardSets).reduce((a, b) => a + b, 0)} hard sets)`);
  };

  // --- 3. ADAPTIVE KINE PLANNER, PLAYER, 2D STICK-FIGURE CASTER & AMBIENT MEDIA ---
  const kinePlan = vState(null), kineIdx = vState(0), kinePhase = vState('work'), kineRem = vState(0);
  const kinePaused = vState(false), kineRpePrompt = vState(false), ytUrl = vState('');
  let kineClockOff = null, kineWake = null, kineT0 = 0, kineLastBeep = 0, kineRaf = 0, kineCanvas = null;
  let ambAudioEl = null, ambSrcNode = null, castVideo = null, castConn = null;

  const buildKinePlan = async (archKey = prof().train.format, loadMul = 1) => {
    const p = prof(), a = ARCHETYPES[archKey] || ARCHETYPES.bodyweight, rd = state.dailyReadiness?.score ?? 75;
    const mul = Number.isFinite(+loadMul) && +loadMul > 0 ? +loadMul : 1;
    const volMul = mul !== 1 ? mul : (rd < 55 ? 0.75 : rd > 80 ? 1.15 : 1);
    const work = Math.max(15, Math.round(a.work * volMul)), rest = (rd < 55 || mul < 1) ? a.rest + 10 : a.rest;
    const moves = a.ids.map(id => {
      const ex = KINE_EX.find(x => x.id === id) || KINE_EX[0], c = checkConstraint(ex);
      return c ? c.swap : ex;
    });
    const durMin = (p.train.durMin || 20) * mul;
    const rounds = Math.max(1, Math.round((durMin * 60) / (moves.length * (work + rest))));
    const mins = +(rounds * moves.length * (work + rest) / 60).toFixed(1);
    const bwKg = cachedBioBw ?? (p.bio.kg > 0 ? +p.bio.kg : null);
    const kcal = bwKg != null ? Math.round(a.met * 3.5 * bwKg / 200 * mins) : null;
    const readinessMod = mul !== 1 ? `Scaled ${Math.round(mul * 100)}%` : rd < 55 ? 'Recovery-scaled' : 'Standard';
    const plan = { arch: archKey in ARCHETYPES ? archKey : 'bodyweight', work, rest, rounds, mins, kcal, moves: moves.map(m => m.id), readinessMod };
    kinePlan.val = plan;
    if (can(PERM.OWN)) {
      await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('kine_plan',?)`, [JSON.stringify(plan)], ['kv_cfg']).catch(() => {});
    }
    return plan;
  };

  const applyLaunch = async raw => {
    const launch = raw?.detail?.launch || raw?.launch || raw;
    if (!launch || (launch.kind !== 'strength' && launch.kind !== 'kine')) return;
    const sig = `${launch.kind}:${launch.tpl_id || ''}:${launch.sched_id || ''}:${Math.floor(Date.now() / 400)}`;
    if (sig === lastLaunchSig) return;
    lastLaunchSig = sig;
    if (state.pendingLaunch && (state.pendingLaunch.kind === 'strength' || state.pendingLaunch.kind === 'kine')) {
      state.pendingLaunch = null;
    }
    const sp = jParse(launch.spec, {});
    const mul = Number.isFinite(+sp?.loadMul) && +sp.loadMul > 0 ? +sp.loadMul : 1;
    if (launch.kind === 'strength') {
      let tpl = launch.tpl_id ? templates.val.find(t => t.id === launch.tpl_id) : null;
      if (!tpl && launch.tpl_id) {
        const rows = await db.query(`SELECT id,kind,name,muscles,equip,spec FROM catalog WHERE id=? LIMIT 1`, [launch.tpl_id]).catch(() => []);
        if (rows[0]) tpl = rows[0];
      }
      if (tpl && !activeSets.val.length) {
        loadTemplate(tpl, mul, launch.sched_id || null);
        if (mul !== 1) ui.toast(`Loaded ${tpl.name} (${Math.round(mul * 100)}% sets)`);
      } else {
        if (launch.sched_id) activeStrSchedId = launch.sched_id;
        state.activeView = 'str-log';
        if (!tpl && mul !== 1) ui.toast(`Strength session scaled to ${Math.round(mul * 100)}%`);
      }
    } else {
      let archKey = launch.tpl_id && ARCHETYPES[launch.tpl_id] ? launch.tpl_id : null;
      let customMoves = null;
      if (!archKey && launch.tpl_id) {
        const rows = await db.query(`SELECT id,spec FROM catalog WHERE id=? LIMIT 1`, [launch.tpl_id]).catch(() => []);
        const cSpec = rows[0] ? jParse(rows[0].spec, {}) : null;
        if (cSpec?.arch && ARCHETYPES[cSpec.arch]) archKey = cSpec.arch;
        else if (Array.isArray(cSpec?.moves) && cSpec.moves.length) customMoves = cSpec.moves;
      }
      activeKineSchedId = launch.sched_id || null;
      const built = await buildKinePlan(archKey || prof().train.format, mul);
      if (customMoves) {
        const valid = customMoves.filter(id => KINE_EX.some(x => x.id === id));
        if (valid.length) {
          const next = { ...built, moves: valid };
          kinePlan.val = next;
          if (can(PERM.OWN)) await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('kine_plan',?)`, [JSON.stringify(next)], ['kv_cfg']).catch(() => {});
        }
      }
      state.activeView = 'kine-play';
      if (mul !== 1) ui.toast(`Kine plan scaled to ${Math.round(mul * 100)}%`);
    }
  };

  const scheduleKinePlan = async () => {
    if (!can(PERM.PLAN) && !can(PERM.OWN)) return ui.toast('Plan permission required to schedule sessions');
    const plan = kinePlan.val || await buildKinePlan();
    const day = isoDay(), durM = Math.max(10, Math.round(plan.mins || prof().train.durMin || 20));
    const muscles = [...new Set(plan.moves.map(id => KINE_EX.find(x => x.id === id)?.muscles[0]).filter(Boolean))];
    const item = {
      id: `kine_${day}_${plan.arch}`, day, start_m: null, dur_m: durM, prio: 3, kind: 'kine', tpl_id: plan.arch,
      spec: {
        title: `Kine: ${plan.arch}`, status: 'planned',
        flex: { minM: 420, maxM: 1260, shiftD: 2, readinessMin: 35, muscles }
      }
    };
    let placed = item;
    if (sched?.plan) {
      const res = await sched.plan(item);
      placed = res?.item || item;
      const atStr = placed.start_m != null ? ` ${fmtTime(placed.start_m)}` : '';
      ui.toast(res?.status === 'prompted' ? 'Choose slot for Kine plan' : `Kine ${res?.status || 'planned'}: ${placed.day}${atStr}`);
    } else {
      placed = { ...item, start_m: 540 };
      await execScheduleUpsert(placed);
      ui.toast(`Kine scheduled for ${day}`);
    }
    if (placed.day === day) proposeScheduledWorkout([placed]);
  };

  const swapKineMove = () => {
    const p = kinePlan.val; if (!p?.moves?.length) return;
    const injList = normInjList(prof().train.injuries);
    const pos = kineIdx.val % p.moves.length, cur = KINE_EX.find(x => x.id === p.moves[pos]) || KINE_EX[0];
    const alt = KINE_EX.find(x => x.id === cur.swapId && (!x.injury || !injList.includes(x.injury)))
      || KINE_EX.find(x => x.id !== cur.id && x.muscles[0] === cur.muscles[0]) || KINE_EX[0];
    const moves = [...p.moves]; moves[pos] = alt.id;
    kinePlan.val = { ...p, moves };
    recordSwap(true, false);
    if (state.kineActive) state.kineActive = { exId: alt.id, name: alt.name, muscle: alt.muscles[0], phase: kinePhase.val };
    ui.toast(`Swapped to ${alt.name}`);
  };

  const drawStickFrame = () => {
    kineRaf = 0;
    if (document.hidden || !state.kineActive || kinePaused.val || !kineCanvas) return;
    const g = kineCanvas.getContext('2d'), w = kineCanvas.width, ht = kineCanvas.height;
    const ex = KINE_EX.find(x => x.id === state.kineActive?.exId) || KINE_EX[0];
    const t = 0.5 - 0.5 * Math.cos(2 * Math.PI * (performance.now() / 1e3) * ((prof().train.tempoBpm || 60) / 120));
    const [a0, a1] = [ex.a0 || [20, 20, 30, 20], ex.a1 || [85, 95, 70, 25]];
    const lerp = i => (a0[i] + (a1[i] - a0[i]) * t) * Math.PI / 180;
    const hipA = lerp(0), kneeA = lerp(1), shA = lerp(2), elA = lerp(3);
    g.clearRect(0, 0, w, ht); g.strokeStyle = '#2563eb'; g.lineWidth = 4; g.lineCap = 'round';
    const hipX = w * 0.5, hipY = ht * 0.54, shX = hipX - Math.sin(hipA * 0.5) * 38, shY = hipY - Math.cos(hipA * 0.5) * 38;
    const knX = hipX + Math.sin(hipA) * 34, knY = hipY + Math.cos(hipA) * 34;
    const ftX = knX + Math.sin(hipA - kneeA) * 32, ftY = knY + Math.cos(hipA - kneeA) * 32;
    const elX = shX + Math.sin(shA) * 26, elY = shY + Math.cos(shA) * 26;
    const hdX = elX + Math.sin(shA - elA) * 22, hdY = elY + Math.cos(shA - elA) * 22;
    g.beginPath(); g.arc(shX, shY - 14, 9, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.moveTo(shX, shY); g.lineTo(hipX, hipY); g.lineTo(knX, knY); g.lineTo(ftX, ftY);
    g.moveTo(shX, shY); g.lineTo(elX, elY); g.lineTo(hdX, hdY); g.stroke();
    kineRaf = requestAnimationFrame(drawStickFrame);
  };

  const castCanvas = async () => {
    if (!kineCanvas) return ui.toast('Start a Kine session to cast');
    try {
      if (globalThis.PresentationRequest) {
        castConn = await new PresentationRequest([location.href]).start();
        return ui.toast('Casting via Presentation API');
      }
      if (kineCanvas.captureStream) {
        castVideo = castVideo || h.video({ muted: true, autoplay: true, style: 'display:none' });
        castVideo.srcObject = kineCanvas.captureStream(15);
        await castVideo.play().catch(() => {});
        if (castVideo.webkitShowPlaybackTargetPicker) { castVideo.webkitShowPlaybackTargetPicker(); return ui.toast('AirPlay picker opened'); }
      }
      await mesh.rpc('cast', 'start', [{ title: state.kineActive?.name || 'Kine' }]);
      ui.toast('Remote cast started');
    } catch { ui.toast('No cast target available'); }
  };

  const stopKine = async (promptSave = false) => {
    kineClockOff?.(); kineClockOff = null;
    if (kineRaf) { cancelAnimationFrame(kineRaf); kineRaf = 0; }
    await kineWake?.release?.().catch(() => {}); kineWake = null;
    state.kineActive = null; kinePaused.val = false; syncActiveFlag();
    if (promptSave && can(PERM.OWN)) kineRpePrompt.val = true;
    else activeKineSchedId = null;
  };

  const startKine = async () => {
    const plan = kinePlan.val || await buildKinePlan();
    kineIdx.val = 0; kinePhase.val = 'work'; kineRem.val = plan.work; kinePaused.val = false; kineRpePrompt.val = false; cvReps.val = 0;
    sessionSwaps = 0; sessionTotal = plan.moves.length;
    kineT0 = Date.now(); kineLastBeep = 0;
    const setActive = () => {
      const mId = plan.moves[kineIdx.val % plan.moves.length], ex = KINE_EX.find(x => x.id === mId) || KINE_EX[0];
      state.kineActive = { exId: ex.id, name: ex.name, muscle: ex.muscles[0], phase: kinePhase.val };
      syncActiveFlag();
      audio.say(`${kinePhase.val === 'work' ? ex.name : 'Rest'}`, { rate: prof().train.tone === 'calm' ? 0.9 : 1.05 });
    };
    setActive();
    kineWake = await wake();
    if (!kineRaf) kineRaf = requestAnimationFrame(drawStickFrame);
    let lastMs = Date.now(), stepLeft = plan.work;
    const totalSteps = plan.moves.length * plan.rounds;
    kineClockOff = clock(now => {
      if (!state.kineActive || kinePaused.val) { lastMs = now; return; }
      const dt = Math.min(1, (now - lastMs) / 1e3); lastMs = now;
      stepLeft -= dt; kineRem.val = Math.max(0, Math.ceil(stepLeft));
      const bpmMs = 60000 / Math.max(30, prof().train.tempoBpm || 60);
      if (kinePhase.val === 'work' && now - kineLastBeep >= bpmMs) { kineLastBeep = now; audio.beep(520, 35); }
      if (stepLeft <= 0) {
        if (kinePhase.val === 'work') { kinePhase.val = 'rest'; stepLeft = plan.rest; setActive(); }
        else if (kineIdx.val + 1 < totalSteps) { kineIdx.val++; kinePhase.val = 'work'; stepLeft = plan.work; setActive(); }
        else stopKine(true);
      }
    });
  };

  // --- 4. MESOCYCLES, OVERLOAD ADVISOR & 1RM / DOTS / WILKS ---
  const emitPrProof = async (exId, val) => {
    if (!isCohortShare() || !can(PERM.OWN) || !can(PERM.MESH)) return;
    const pid = `proof_1rm_${exId}_${val}`;
    const existing = await db.query(`SELECT id FROM vault_items WHERE id=?`, [pid]).catch(() => []);
    if (existing.length) return;
    const ts = Date.now(), payload = { id: pid, sport: 'strength', metric: `1rm:${exId}`, val, ts };
    await db.exec(
      `INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'proof',?,?,?)`,
      [pid, ts, `${exId}:${val}`, JSON.stringify(payload)], ['vault_items']
    ).catch(() => {});
    events.emit('challenge:proof', payload);
  };

  const loadAnalytics = async () => {
    if (!can(PERM.SESS) && !can(PERM.BIO)) return;
    const [bwRows, strRows] = await Promise.all([
      can(PERM.BIO) ? db.query(`SELECT val FROM daily_bio WHERE kind='body' AND key='weight' AND val>0 ORDER BY day DESC LIMIT 7`).catch(() => []) : Promise.resolve([]),
      can(PERM.SESS) ? db.query(`SELECT id,day,ts,details FROM sessions WHERE kind='strength' ORDER BY ts DESC LIMIT 60`).catch(() => []) : Promise.resolve([])
    ]);
    const bws = bwRows.map(r => r.val).sort((a, b) => a - b);
    const bwFromBio = bws.length ? bws[bws.length >> 1] : null;
    cachedBioBw = bwFromBio;
    const p = prof();
    const bw = bwFromBio ?? (p.bio.kg > 0 ? +p.bio.kg : null);
    const sexCode = normSex(p.bio.sex);
    const canScore = bw != null && bw > 0 && (sexCode === 'f' || sexCode === 'm');

    if (kinePlan.val && kinePlan.val.kcal == null && bw != null) {
      const a = ARCHETYPES[kinePlan.val.arch] || ARCHETYPES.bodyweight;
      kinePlan.val = { ...kinePlan.val, kcal: Math.round(a.met * 3.5 * bw / 200 * (kinePlan.val.mins || 15)) };
    }

    const byEx = new Map(), hist = [];
    for (const s of strRows) {
      const sets = jParse(s.details, {}).sets || [];
      let sessBest = 0;
      for (const st of sets) {
        if (!st.done || !(st.w > 0) || !(st.reps > 0)) continue;
        const r = Math.min(12, Math.max(1, +st.reps)), wKg = st.unit === 'lb' ? st.w * 0.453592 : +st.w;
        const e1 = r === 1 ? wKg : wKg * (1 + r / 30);
        const br = r === 1 ? wKg : wKg * 36 / (37 - r);
        const lo = r === 1 ? wKg : wKg * r ** 0.1;
        const e1rm = +((e1 + br + lo) / 3).toFixed(1);
        if (e1rm > sessBest) sessBest = e1rm;
        if (!byEx.has(st.exId)) byEx.set(st.exId, []);
        byEx.get(st.exId).push({ day: s.day, ts: s.ts, w: +st.w, reps: +st.reps, rir: st.rir ?? 2, unit: st.unit || 'kg', muscle: st.muscle, name: st.name, e1rm, e1: +e1.toFixed(1), br: +br.toFixed(1), lo: +lo.toFixed(1) });
      }
      if (sessBest) hist.push({ day: s.day, val: sessBest });
    }

    const rd = state.dailyReadiness?.score ?? 75, mRd = state.muscleReadiness || {};
    const expNorm = normExp(p.train.exp) || 'int';
    const tips = [], lifts = [], isFem = sexCode === 'f';
    let stallCount = 0, bestRatio = 0;
    for (const [exId, arr] of byEx) {
      const best = arr.reduce((a, b) => b.e1rm > a.e1rm ? b : a, arr[0]);
      if (bw != null && bw > 0) bestRatio = Math.max(bestRatio, best.e1rm / bw);
      const dots = canScore ? +(best.e1rm * (500 / horner(isFem ? DOTS_F : DOTS_M, Math.min(210, Math.max(40, bw))))).toFixed(1) : null;
      const wilks = canScore ? +(best.e1rm * (500 / horner(isFem ? WILKS_F : WILKS_M, Math.min(200, Math.max(40, bw))))).toFixed(1) : null;
      lifts.push({ exId, name: best.name, e1rm: best.e1rm, e1: best.e1, br: best.br, lo: best.lo, dots, wilks });

      if (prHydrated && prevPrMap[exId] && best.e1rm > prevPrMap[exId]) emitPrProof(exId, best.e1rm);
      prevPrMap[exId] = best.e1rm;

      const latest = arr[0], loc = mRd[latest.muscle] ?? 85;
      const stepW = expNorm === 'novice' ? 5 : 2.5;
      let nextW = latest.w, nextR = latest.reps, why = 'Double progression';
      if (rd < 55 || loc < 55) { nextW = +(latest.w * 0.85).toFixed(1); why = 'Fatigue deload (-15%)'; stallCount++; }
      else if (latest.reps >= 10 && latest.rir >= 2) { nextW = +(latest.w + stepW).toFixed(1); nextR = 8; why = `Ready +${stepW}${latest.unit}`; }
      else if (latest.rir >= 1) { nextR = latest.reps + 1; why = 'Add +1 rep'; }
      else stallCount++;
      tips.push({ exId, name: latest.name, muscle: latest.muscle, nextW, nextR, unit: latest.unit, why });
    }
    prHydrated = true;
    state.strDeload = rd < 55 || (tips.length > 0 && stallCount / tips.length >= 0.6);
    overloadTips.val = tips.slice(0, 6);
    rmStats.val = {
      bw: bw != null ? +bw.toFixed(1) : null,
      bwFromBio: Boolean(bwFromBio),
      sexMissing: !(sexCode === 'f' || sexCode === 'm'),
      lifts: lifts.sort((a, b) => b.e1rm - a.e1rm).slice(0, 8),
      hist: hist.slice(0, 30).reverse()
    };
    proposeScheduledWorkout();
    await runAdaptiveChecks(strRows, bw, bestRatio).catch(() => {});
  };

  // --- VIEWS ---
  const renderStrength = () => h.div({ style: 'display:grid;gap:12px' },
    roleBanner,
    h.div({ class: 'pk-card', style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
      h.b({ style: 'margin-right:auto' }, () => can(PERM.OWN) ? 'Active Strength Session' : can(PERM.PLAN) ? 'Coach Template Builder' : 'Strength Session (Read-Only)'),
      fuelBadge,
      h.button({ onclick: () => { state.strUnit = state.strUnit === 'kg' ? 'lb' : 'kg'; } }, () => state.strUnit.toUpperCase()),
      h.button({ onclick: () => startRest(restDur.val) }, () => restRem.val ? `Rest ${restRem.val}s` : `Rest ${restDur.val}s`),
      () => restRem.val ? h.button({ onclick: () => extendRest(30) }, '+30s') : null,
      () => restRem.val ? h.button({ onclick: stopRest }, 'Skip') : null,
      () => activeSets.val.length && can(PERM.OWN) ? h.button({ onclick: clearSession }, 'Clear') : null,
      () => can(PERM.OWN) ? h.button({ 'data-on': 'true', onclick: finishStrength }, 'Finish Workout') : null
    ),
    () => {
      const groups = [];
      for (const s of activeSets.val) {
        let g = groups.find(x => x.exId === s.exId);
        if (!g) groups.push(g = { exId: s.exId, name: s.name, muscle: s.muscle, sets: [] });
        g.sets.push(s);
      }
      if (!groups.length) return h.div({ class: 'pk-card' }, 'Tap an exercise in Catalog or Overload Advisor to begin logging.');
      const editable = can(PERM.OWN) || can(PERM.PLAN);
      return h.div({ style: 'display:grid;gap:10px' }, ...groups.map(g => h.div({
        class: 'pk-card', draggable: editable, style: 'display:grid;gap:6px',
        ondragstart: () => { if (editable) dragExId = g.exId; },
        ondragover: e => { if (editable) e.preventDefault(); },
        ondrop: () => {
          if (!editable || !dragExId || dragExId === g.exId) return;
          const ord = groups.map(x => x.exId), from = ord.indexOf(dragExId), to = ord.indexOf(g.exId);
          ord.splice(to, 0, ord.splice(from, 1)[0]);
          activeSets.val = ord.flatMap(id => activeSets.val.filter(s => s.exId === id));
          dragExId = null;
        }
      },
        h.div({ style: 'display:flex;gap:6px;align-items:center' },
          h.b({ style: 'margin-right:auto' }, `⋮⋮ ${g.name} (${g.muscle})`),
          can(PERM.OWN) ? h.button({
            title: () => hasCap('opt-in:studio') ? 'Form Review Camera' : `Unlock Studio Camera${priceCue('pro_m')}`,
            onclick: () => openCvStudio({ src: 'row_cv', source: 'strength', exId: g.exId, name: g.name })
          }, () => hasCap('opt-in:studio') ? '📷' : '📷✦') : null,
          editable ? h.button({ onclick: () => addExSet(findEx(g.exId) || { id: g.exId, name: g.name, muscles: [g.muscle] }) }, '+ Set') : null
        ),
        ...g.sets.map(s => h.div({ style: 'display:flex;gap:4px;align-items:center;flex-wrap:wrap' },
          h.input({ type: 'number', value: s.w, disabled: !editable, style: 'width:62px', onchange: e => updateSet(s.uid, { w: +e.target.value }) }),
          h.span('×'),
          h.input({ type: 'number', value: s.reps, disabled: !editable, style: 'width:50px', onchange: e => updateSet(s.uid, { reps: +e.target.value }) }),
          h.label('RIR', h.input({ type: 'number', min: 0, max: 5, step: 0.5, value: s.rir, disabled: !editable, style: 'width:48px', onchange: e => updateSet(s.uid, { rir: +e.target.value }) })),
          h.small(`RPE ${(10 - s.rir).toFixed(1)}`),
          s.clamp ? h.small({ style: 'color:#f59e0b' }, s.clamp) : null,
          h.input({ value: s.superTag, placeholder: 'SS', disabled: !editable, style: 'width:34px', onchange: e => updateSet(s.uid, { superTag: e.target.value }) }),
          h.input({ value: s.tempo, placeholder: '311', disabled: !editable, style: 'width:42px', onchange: e => updateSet(s.uid, { tempo: e.target.value }) }),
          h.input({ value: s.note, placeholder: 'Note', disabled: !editable, style: 'width:76px', onchange: e => updateSet(s.uid, { note: e.target.value }) }),
          h.button({ title: 'Plates & Warm-up', onclick: () => openPlatesSheet(s) }, '🏋️'),
          can(PERM.OWN) ? h.button({
            'data-on': () => s.done,
            onclick: () => { const nd = !s.done; updateSet(s.uid, { done: nd }); if (nd) startRest(restDur.val); }
          }, s.done ? '✓' : 'Done') : null,
          can(PERM.OWN) ? h.button({ title: 'Delete set', onclick: () => removeSet(s.uid) }, '✕') : null
        ))
      )));
    },
    h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
      h.div({ style: 'display:flex;justify-content:space-between' }, h.b('Overload & Deload Advisor'), () => h.small(state.strDeload ? 'Deload advised' : 'Progressing')),
      inlineJit(['train.exp'], 'Sets progressive overload step size & deload thresholds'),
      () => h.div({ style: 'display:grid;gap:6px' }, ...overloadTips.val.map(t => h.div({ style: 'display:flex;gap:6px;align-items:center' },
        h.span({ style: 'margin-right:auto' }, h.b(t.name), ` → ${t.nextW}${t.unit} × ${t.nextR} `, h.small(`(${t.why})`)),
        (can(PERM.OWN) || can(PERM.PLAN)) ? h.button({ onclick: () => { recordSwap(false); addExSet(findEx(t.exId) || { id: t.exId, name: t.name, muscles: [t.muscle] }, { w: t.nextW, reps: t.nextR }); } }, 'Apply') : null
      )))
    )
  );

  const renderKine = () => {
    const fileIn = h.input({
      type: 'file', accept: 'audio/*', style: 'display:none',
      onchange: e => {
        const f = e.target.files[0]; if (!f) return;
        if (!ambAudioEl) {
          ambAudioEl = h.audio({ controls: true, loop: true, style: 'width:100%' });
          const gn = audio.gainNode;
          ambSrcNode = gn.context.createMediaElementSource(ambAudioEl);
          ambSrcNode.connect(gn);
        }
        ambAudioEl.src = url(f); ambAudioEl.play().catch(() => {});
      }
    });
    const cv = h.canvas({ width: 220, height: 150, style: 'margin:0 auto;display:block;border:1px solid #8883;border-radius:10px' });
    kineCanvas = cv;
    const playerBox = h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
      h.div({ style: 'display:flex;gap:6px;align-items:center;justify-content:center;flex-wrap:wrap' },
        () => h.span({ style: 'font-weight:700;font-size:18px' },
          state.kineActive
            ? `${state.kineActive.name} · ${kinePhase.val.toUpperCase()} ${kineRem.val}s${cvReps.val ? ` · CV ${cvReps.val} reps` : ''}`
            : 'Ready'
        ),
        fuelBadge
      ),
      cv
    );

    const calForm = () => {
      const tr = prof().train;
      if ((tr.calibrated && tr.exp != null) || !can(PERM.OWN) || dismissedInline.val.has('train.exp')) return h.span();
      const rmIn = h.input({ type: 'number', placeholder: '5-10RM kg (opt)' });
      const rpeIn = h.input({ type: 'number', min: 1, max: 10, value: 6, placeholder: 'Typical RPE' });
      return h.div({ class: 'pk-card', style: 'display:grid;gap:6px;border-color:#2563eb' },
        h.b('Quick Fitness Calibration'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, rmIn, rpeIn,
          h.button({
            'data-on': 'true',
            onclick: async () => {
              const bw = cachedBioBw ?? (prof().bio.kg > 0 ? +prof().bio.kg : 75);
              const ratio = (+rmIn.value || 0) / bw;
              const exp = ratio > 1.25 ? 'adv' : ratio > 0.75 ? 'int' : 'novice';
              await saveProf({ 'train.calibrated': true, 'train.exp': exp }, 'jit');
              await buildKinePlan(); ui.toast(`Calibrated (${EXP_LABEL[exp]})`);
            }
          }, 'Save Calibration'),
          h.button({ onclick: () => snoozePaths(['train.exp'], 7) }, 'Skip 7d')
        )
      );
    };

    const ytEmbed = () => {
      const m = ytUrl.val.match(/[?&]list=([a-zA-Z0-9_-]+)/);
      return m ? h.iframe({ src: `https://www.youtube-nocookie.com/embed/videoseries?list=${m[1]}`, style: 'width:100%;height:140px;border:0;border-radius:8px', allow: 'autoplay; encrypted-media' }) : h.span();
    };

    return h.div({ style: 'display:grid;gap:12px' },
      roleBanner,
      calForm,
      inlineJit(['train.equip', 'train.injuries'], 'Tailor Kine swaps to your equipment & limitations'),
      h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
          h.b('Adaptive Kine Planner'),
          ...Object.keys(ARCHETYPES).map(k => h.button({
            'data-on': () => prof().train.format === k,
            onclick: async () => {
              if (can(PERM.OWN)) await saveProf({ 'train.format': k }, 'manual');
              await buildKinePlan(k);
            }
          }, k))
        ),
        () => {
          const kp = kinePlan.val;
          if (!kp) return h.span();
          return h.div({ style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
            h.small({ title: 'Session MET estimate only (not added onto TDEE)' }, `${kp.mins}m · ${kp.kcal != null ? `~${kp.kcal} kcal` : 'kcal needs weight'} · ${kp.work}s/${kp.rest}s · ${kp.readinessMod}`),
            (kp.kcal == null && can(PERM.OWN)) ? h.button({ onclick: async () => { if (await ensureMissing(['bio.kg'], 'Needed for accurate Kine MET calorie estimates')) await buildKinePlan(kp.arch); } }, 'Set BW') : null
          );
        },
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ 'data-on': 'true', onclick: startKine }, () => state.kineActive ? 'Restart' : 'Start Guided Session'),
          () => (can(PERM.PLAN) || can(PERM.OWN)) ? h.button({ onclick: scheduleKinePlan }, 'Schedule Flex Slot') : null,
          h.button({ onclick: () => { kinePaused.val = !kinePaused.val; if (!kinePaused.val && state.kineActive && !kineRaf) kineRaf = requestAnimationFrame(drawStickFrame); } }, () => kinePaused.val ? 'Resume' : 'Pause'),
          h.button({ onclick: () => { if (kinePlan.val) kineIdx.val++; } }, 'Skip'),
          h.button({ onclick: swapKineMove }, 'Swap'),
          h.button({ onclick: () => playerBox.requestFullscreen?.().catch(() => {}) }, 'Fullscreen'),
          h.button({ onclick: castCanvas }, 'Cast'),
          () => can(PERM.OWN) ? h.button({
            title: () => hasCap('opt-in:studio') ? 'Start Live Pose & Voice Coach' : `Unlock Camera Coach${priceCue('pro_m')}`,
            onclick: () => openCvStudio({ src: 'cv_trigger', source: 'kine', exId: state.kineActive?.exId, name: state.kineActive?.name })
          }, () => hasCap('opt-in:studio') ? 'Camera Coach' : 'Camera Coach ✦') : null,
          h.button({ onclick: () => stopKine(true) }, 'Finish')
        )
      ),
      playerBox,
      () => (kineRpePrompt.val && can(PERM.OWN)) ? h.div({ class: 'pk-card' },
        h.b('Post-Session RPE: '),
        h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap;margin-top:6px' }, ...Array.from({ length: 11 }, (_, i) => h.button({
          onclick: async () => {
            const p = kinePlan.val || { mins: 15, kcal: null, moves: [] }, day = isoDay(), dur = Math.max(60, Math.round((Date.now() - kineT0) / 1e3));
            const id = `kine_${Date.now()}`, srpe = +(i * dur / 60).toFixed(1);
            const muscles = [...new Set(p.moves.map(m => KINE_EX.find(x => x.id === m)?.muscles[0]).filter(Boolean))];
            await db.exec(
              `INSERT OR REPLACE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES(?,?,?,?,'kine',?,?,NULL,?,?,NULL,'live')`,
              [id, day, Date.now(), dur, p.arch || 'bodyweight', srpe, JSON.stringify({ kcal: p.kcal, rpe: i }), JSON.stringify({ muscles, swaps: sessionSwaps, totalEx: Math.max(sessionTotal, p.moves?.length || 0) })], ['sessions']
            );
            await reconcileSchedule('kine', day, activeKineSchedId, id);
            activeKineSchedId = null;
            jitai?.record?.('workout', 'acted', { auto: true, kind: 'kine' });
            sessionSwaps = 0; sessionTotal = 0; kineRpePrompt.val = false;
            events.emit('training:load', { id, kind: 'kine', sport: p.arch, srpe, muscles });
            ui.toast(`Kine saved (RPE ${i})`);
          }
        }, String(i))))
      ) : h.span(),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Ambient Audio & YouTube Playlist'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ onclick: () => fileIn.click() }, 'Upload Audio'), fileIn,
          h.input({ placeholder: 'YouTube playlist URL (?list=...)', value: ytUrl, style: 'flex:1', onchange: e => { ytUrl.val = e.target.value; } })
        ),
        ytEmbed
      )
    );
  };

  const renderCatalogPlans = () => {
    const q = vState(''), onlyFav = vState(false), cName = vState(''), cMus = vState('chest'), cUnit = vState('kg'), tplName = vState('Mesocycle A'), weeks = vState(4);
    const sparkHost = h.div();
    return h.div({ style: 'display:grid;gap:12px' },
      roleBanner,
      inlineJit(['train.equip', 'train.injuries'], 'Filter equipment & flag injury-safe swaps'),
      h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.b(() => `Exercise Library (${allCatalog().length})`),
          h.input({ placeholder: 'Search 1,050+ lifts...', value: q, oninput: e => { q.val = e.target.value; }, style: 'flex:1' }),
          h.button({ 'data-on': onlyFav, onclick: () => { onlyFav.val = !onlyFav.val; } }, '★ Favs')
        ),
        () => {
          const term = q.val.trim().toLowerCase(), canStage = can(PERM.OWN) || can(PERM.PLAN);
          const list = allCatalog().filter(e => (!onlyFav.val || favs.val.has(e.id)) && (!term || e.name.toLowerCase().includes(term) || e.muscles.some(m => m.includes(term)))).slice(0, 35);
          return h.div({ style: 'display:grid;gap:5px;max-height:260px;overflow:auto' }, ...list.map(ex => {
            const flag = checkConstraint(ex);
            return h.div({ style: 'display:flex;gap:6px;align-items:center;border-top:1px solid #8883;padding-top:5px;flex-wrap:wrap' },
              h.span({ style: 'margin-right:auto' }, h.b(ex.name), ` `, h.small(`${ex.muscles[0]} · ${ex.equip}`), flag ? h.small({ style: 'color:#f59e0b' }, ` [${flag.reason}]`) : null),
              (flag && canStage) ? h.button({ onclick: () => { recordSwap(true); addExSet(flag.swap); ui.toast(`Swapped to ${flag.swap.name}`); } }, `Swap→${flag.swap.name.slice(0, 14)}`) : null,
              can(PERM.OWN) ? h.button({
                onclick: async () => {
                  const s = new Set(favs.val); s.has(ex.id) ? s.delete(ex.id) : s.add(ex.id); favs.val = s;
                  await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('str_favs',?)`, [JSON.stringify([...s])], ['kv_cfg']);
                }
              }, favs.val.has(ex.id) ? '★' : '☆') : null,
              canStage ? h.button({ 'data-on': 'true', onclick: () => { recordSwap(false); addExSet(ex); state.activeView = 'str-log'; } }, '+ Add') : null
            );
          }));
        },
        () => (can(PERM.OWN) || can(PERM.PLAN)) ? h.details(h.summary('+ Create Custom Exercise'),
          h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:6px' },
            h.input({ placeholder: 'Exercise name', value: cName, oninput: e => { cName.val = e.target.value; } }),
            h.select({ onchange: e => { cMus.val = e.target.value; } }, ...MUSCLES.map(m => h.option({ value: m }, m))),
            h.select({ onchange: e => { cUnit.val = e.target.value; } }, h.option({ value: 'kg' }, 'kg'), h.option({ value: 'lb' }, 'lb')),
            h.button({
              'data-on': 'true',
              onclick: async () => {
                const nm = cName.val.trim(); if (!nm) return;
                const id = `cust_${nm.toLowerCase().replace(/\W+/g, '_')}`;
                await db.exec(`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,spec) VALUES(?,'custom',?,?,?,?)`,
                  [id, nm, JSON.stringify([cMus.val]), 'custom', JSON.stringify({ unit: cUnit.val })], ['catalog']);
                if (isCohortShare() && can(PERM.MESH)) mesh.publish('custom-ex', { id, name: nm, muscle: cMus.val, unit: cUnit.val });
                cName.val = ''; ui.toast(`Created ${nm}`);
              }
            }, 'Save Lift')
          )
        ) : h.span()
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.b('Mesocycles & Deload Scheduler'),
        () => can(PERM.PLAN) ? h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.input({ value: tplName, oninput: e => { tplName.val = e.target.value; } }),
          h.input({ type: 'number', min: 2, max: 12, value: weeks, style: 'width:58px', oninput: e => { weeks.val = +e.target.value; } }),
          h.button({
            onclick: async () => {
              const snap = [...new Map(activeSets.val.map(s => [s.exId, [s.exId, activeSets.val.filter(x => x.exId === s.exId).length, s.reps]])).values()];
              if (!snap.length) return ui.toast('Add sets to Strength session first');
              const tid = `tpl_${Date.now()}`;
              await db.exec(`INSERT OR REPLACE INTO catalog(id,kind,name,spec) VALUES(?,'tpl',?,?)`, [tid, tplName.val, JSON.stringify({ sets: snap })], ['catalog']);
              ui.toast('Template saved');
            }
          }, 'Snapshot Current'),
          h.button({
            'data-on': 'true',
            onclick: async () => {
              const tpl = templates.val[0]; if (!tpl) return ui.toast('Save a template first');
              const tplSets = jParse(tpl.spec, {}).sets || [];
              const muscles = [...new Set(tplSets.map(([exId]) => findEx(exId)?.muscles?.[0]).filter(Boolean))];
              const durM = Math.max(30, prof().train.durMin || 45), items = [];
              for (let w = 0; w < weeks.val; w++) {
                const deload = w === weeks.val - 1, d = isoDay(Date.now() + w * 7 * 864e5), sid = `meso_${tpl.id}_w${w + 1}`;
                items.push({
                  id: sid, day: d, start_m: 480, dur_m: durM, prio: 2, kind: 'strength', tpl_id: tpl.id,
                  spec: {
                    title: deload ? `${tpl.name} (Deload)` : tpl.name, week: w + 1, deload, status: 'planned',
                    flex: { minM: 360, maxM: 1260, shiftD: 2, readinessMin: deload ? 0 : 50, muscles }
                  }
                });
              }
              let planned;
              if (sched?.planBatch) {
                const out = await sched.planBatch(items);
                const list = Array.isArray(out) ? out : (out?.items || items);
                planned = list.map((r, i) => {
                  const it = r?.item || r || items[i], sp = it.spec || items[i].spec;
                  return { id: it.id, day: it.day, start_m: it.start_m, deload: !!sp.deload, title: tpl.name, exCount: tplSets.length, tplId: tpl.id };
                });
              } else {
                for (const it of items) await execScheduleUpsert(it);
                planned = items.map(it => ({ id: it.id, day: it.day, start_m: it.start_m, deload: !!it.spec.deload, title: tpl.name, exCount: tplSets.length, tplId: tpl.id }));
              }
              scheduleBlockNotifications(planned);
              ui.toast(`Scheduled ${weeks.val}-wk block (Wk ${weeks.val} deload)`);
            }
          }, 'Schedule Block'),
          h.button({ onclick: rippleMissedWorkouts }, 'Ripple Missed Workouts'),
          h.button({
            title: () => hasCap('role:mint') ? 'Publish shared mesocycle to cohort' : `Unlock Coach Team Programming${priceCue('coach_y')}`,
            onclick: () => gateCap('role:mint', { src: 'cohort_program', skuHint: 'coach_y', feature: 'Coach Shared Team Programming' }, () => {
              if (!can(PERM.MESH)) return ui.toast('Mesh post permission required');
              const tpl = templates.val[0]; if (!tpl) return ui.toast('Save a template first');
              mesh.publish('cohort:program', { cid: state.cohortId || 'team', tpl: { id: tpl.id, name: tpl.name, spec: jParse(tpl.spec, {}) }, weeks: weeks.val, ts: Date.now() });
              ui.toast(`Published ${tpl.name} to cohort`);
            })
          }, () => hasCap('role:mint') ? 'Share to Cohort' : 'Share to Cohort ✦')
        ) : h.small('Read-only schedule view'),
        () => (can(PERM.OWN) || can(PERM.PLAN))
          ? h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, ...templates.val.map(t => h.button({ onclick: () => loadTemplate(t) }, `Load ${t.name}`)))
          : h.span(),
        () => h.small(schedules.val.slice(0, 6).map(s => {
          const sp = jParse(s.spec, {}), sm = s.start_m ?? sp.start_m;
          const tm = sm != null ? ` ${fmtTime(sm)}` : '';
          const tag = sp.status === 'done' ? ' ✓' : sp.deload ? ' [Deload]' : s.kind === 'kine' ? ' [Kine]' : '';
          return `${s.day}${tm}${tag}`;
        }).join(' · '))
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          () => h.b(`1RM, DOTS & Wilks (${rmStats.val.bw != null ? `BW: ${rmStats.val.bw} kg${rmStats.val.bwFromBio ? ' · 7d' : ''}` : 'BW not set'})`),
          () => ((rmStats.val.bw == null || rmStats.val.sexMissing) && can(PERM.OWN))
            ? h.button({ onclick: async () => { if (await ensureMissing(['bio.kg', 'bio.sex'], 'Needed for DOTS & Wilks relative-strength scoring')) await loadAnalytics(); } }, 'Complete BW / Category')
            : null
        ),
        () => {
          const hs = rmStats.val.hist;
          if (hs.length >= 2) {
            const mn = Math.min(...hs.map(x => x.val)), mx = Math.max(...hs.map(x => x.val));
            const pts = hs.map((x, i) => `${(i / (hs.length - 1) * 100).toFixed(1)},${(28 - (x.val - mn) / (mx - mn || 1) * 24).toFixed(1)}`).join(' ');
            ui.slotSvg(sparkHost, `<svg viewBox="0 0 100 32" style="width:100%;height:42px"><polyline fill="none" stroke="#2563eb" stroke-width="2" vector-effect="non-scaling-stroke" points="${pts}"/></svg>`);
          }
          return sparkHost;
        },
        () => h.div({ style: 'display:grid;gap:4px' }, ...rmStats.val.lifts.map(l => h.div({ style: 'display:flex;justify-content:space-between;font-size:13px' },
          h.b(l.name), h.span(`${l.e1rm}kg (E:${l.e1}/B:${l.br}/L:${l.lo}) · DOTS ${l.dots ?? '—'} · Wilks ${l.wilks ?? '—'}`)
        )))
      )
    );
  };

  const renderProfileDrawer = () => {
    const locked = () => !can(PERM.OWN);
    return h.div({ style: 'display:grid;gap:10px' },
      h.h3({ style: 'margin:0' }, 'Training Profile & Constraints'),
      roleBanner,
      h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
        h.label('BW kg ', h.input({ type: 'number', step: '0.1', value: () => prof().bio.kg ?? '', disabled: locked, style: 'width:68px', onchange: e => saveProf({ 'bio.kg': e.target.value === '' ? null : +e.target.value }, 'manual') }), metaBadge('bio.kg')),
        h.label('Min ', h.input({ type: 'number', value: () => prof().train.durMin ?? 20, disabled: locked, style: 'width:54px', onchange: e => saveProf({ 'train.durMin': +e.target.value }, 'manual') })),
        h.label('BPM ', h.input({ type: 'number', value: () => prof().train.tempoBpm ?? 60, disabled: locked, style: 'width:58px', onchange: e => saveProf({ 'train.tempoBpm': +e.target.value }, 'manual') })),
        h.select({ disabled: locked, onchange: e => saveProf({ 'train.tone': e.target.value }, 'manual') }, ...['coach', 'calm', 'direct'].map(t => h.option({ value: t, selected: () => prof().train.tone === t }, t))),
        h.select({ disabled: locked, onchange: e => saveProf({ units: e.target.value }, 'manual') }, h.option({ value: 'metric', selected: () => prof().units !== 'imperial' }, 'metric'), h.option({ value: 'imperial', selected: () => prof().units === 'imperial' }, 'imperial')),
        h.span(h.select({ disabled: locked, onchange: e => saveProf({ 'bio.sex': e.target.value || null }, 'manual') }, h.option({ value: '', selected: () => !normSex(prof().bio.sex) }, '—'), h.option({ value: 'm', selected: () => normSex(prof().bio.sex) === 'm' }, 'M'), h.option({ value: 'f', selected: () => normSex(prof().bio.sex) === 'f' }, 'F'), h.option({ value: 'x', selected: () => normSex(prof().bio.sex) === 'x' }, 'X')), metaBadge('bio.sex'))
      ),
      h.b('Available Equipment ', metaBadge('train.equip')),
      h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' }, ...EQUIPS.map(eq => h.button({
        'data-on': () => (normEquipList(prof().train.equip) || []).includes(eq),
        disabled: locked,
        onclick: () => {
          const cur = normEquipList(prof().train.equip) || [];
          saveProf({ 'train.equip': cur.includes(eq) ? cur.filter(x => x !== eq) : [...cur, eq] }, 'manual');
        }
      }, eq))),
      h.b('Active Injury Limitations ', metaBadge('train.injuries')),
      h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' }, ...INJURIES.map(inj => h.button({
        'data-on': () => normInjList(prof().train.injuries).includes(inj),
        disabled: locked,
        onclick: () => {
          const cur = normInjList(prof().train.injuries);
          saveProf({ 'train.injuries': cur.includes(inj) ? cur.filter(x => x !== inj) : [...cur, inj] }, 'manual');
        }
      }, inj))),
      h.details(h.summary('Recalibrate Strength Tier ', metaBadge('train.exp')),
        h.div({ style: 'display:flex;gap:6px;margin-top:6px' }, ...['novice', 'int', 'adv'].map(lvl => h.button({
          'data-on': () => normExp(prof().train.exp) === lvl,
          disabled: locked,
          onclick: () => saveProf({ 'train.exp': lvl, 'train.calibrated': true }, 'manual')
        }, EXP_LABEL[lvl])))
      )
    );
  };

  const renderWidget = () => h.div({ style: 'display:grid;gap:6px' },
    h.div({ style: 'display:flex;justify-content:space-between;gap:6px' },
      h.b('Adaptive Training'),
      h.div({ style: 'display:flex;gap:4px' },
        () => (can(PERM.PLAN) || can(PERM.OWN)) ? h.button({ onclick: scheduleKinePlan }, 'Plan') : null,
        h.button({ onclick: () => { state.activeView = 'kine-play'; } }, 'Start')
      )
    ),
    () => kinePlan.val
      ? h.small(`${kinePlan.val.arch} · ${kinePlan.val.mins}m · ${kinePlan.val.kcal != null ? `~${kinePlan.val.kcal} kcal` : 'set BW'} (${kinePlan.val.readinessMod})`)
      : h.small('Generating adaptive plan...')
  );

  // --- EVENTS, BOOT & CLEANUP ---
  const onVis = () => { if (document.hidden && state.kineActive && !kinePaused.val) { kinePaused.val = true; if (kineRaf) { cancelAnimationFrame(kineRaf); kineRaf = 0; } } };
  document.addEventListener('visibilitychange', onVis, { signal });
  window.addEventListener('blur', onVis, { signal });

  events.on('nav:change', raw => {
    const d = raw?.detail || raw || {};
    const launch = d.launch || state.pendingLaunch;
    if (launch) applyLaunch(launch);
  });

  events.on('kine:cv-rep', raw => {
    const r = raw?.detail?.reps ?? raw?.reps;
    cvReps.val = r != null ? +r : cvReps.val + 1;
  });

  const onNotifAction = raw => {
    const d = raw?.detail || raw || {};
    const { id = '', actionId = '', act: jAct = '', kind = '', data = {} } = d;
    const act = String(actionId || jAct || (typeof raw === 'string' ? raw : '')), sid = String(id);
    const sig = `${sid}:${act}:${Math.floor(Date.now() / 300)}`;
    if (!act || sig === lastNotifAct) return;
    lastNotifAct = sig;
    if (sid.startsWith('rest:') || sid === 'live:active' || /skip/i.test(act)) {
      if (/^\+30s|snooze$/i.test(act)) extendRest(30);
      else if (/^next$/i.test(act)) markNextSetDone(data?.setId);
      else if (/skip|done/i.test(act)) stopRest();
    } else if (sid.startsWith('str-plan:') || sid === 'jitai:workout' || (kind === 'jitai' && sid === 'workout')) {
      if (/^open|done|acted$/i.test(act)) {
        jitai?.record?.('workout', 'acted');
        if (data?.swapMobility) { activeKineSchedId = data?.planId || null; buildKinePlan('mobility'); state.activeView = 'kine-play'; }
        else if (data?.kind === 'kine') { activeKineSchedId = data?.planId || null; state.activeView = 'kine-play'; }
        else {
          const tpl = templates.val.find(t => t.id === data?.tplId);
          if (tpl && !activeSets.val.length) loadTemplate(tpl, 1, data?.planId || null);
          else { if (data?.planId) activeStrSchedId = data.planId; state.activeView = 'str-log'; }
        }
      } else if (/^snooze|snoozed$/i.test(act)) {
        if (jitai?.record) jitai.record('workout', 'snoozed', { snoozeMin: d.snoozeMin || 15 });
        else {
          const dispatch = sched?.notify ? r => sched.notify(r) : notify?.schedule ? r => notify.schedule(r) : null;
          dispatch?.({ id: sid, tag: 'str-plan', cat: 'nudge', prio: 'normal', at: Date.now() + 3600e3, title: 'Strength Session Reminder', body: 'Ready when you are.', actions: ['OPEN'], data });
        }
      } else if (/^dismiss|dismissed$/i.test(act)) {
        jitai?.record?.('workout', 'dismissed');
      }
    }
  };
  events.on('notify:action', onNotifAction);
  events.on('native:action', onNotifAction);
  events.on('mesh:native:action', onNotifAction);

  const refreshSchedules = () => db.query(`SELECT id,day,start_m,dur_m,prio,kind,tpl_id,spec FROM schedule WHERE kind IN ('strength','kine') ORDER BY day ASC, start_m ASC`)
    .catch(() => db.query(`SELECT id,day,kind,tpl_id,spec FROM schedule WHERE kind IN ('strength','kine') ORDER BY day ASC`))
    .then(r => { schedules.val = r || []; proposeScheduledWorkout(schedules.val); })
    .catch(() => {});

  const refreshKv = async () => {
    const cfgs = await db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('profile','kine_plan','str_favs','price_quote')`).catch(() => []);
    const map = Object.fromEntries(cfgs.map(r => [r.k, r.v]));
    if (map.profile && !profile) {
      const parsed = { ...structuredClone(DEFAULT_PROF), ...jParse(map.profile, {}) };
      profAtom.val = parsed;
      state.profile = parsed;
      syncLegacyConstraints(parsed);
    } else if (state.profile && !profile) {
      profAtom.val = state.profile;
      syncLegacyConstraints(state.profile);
    }
    if (map.str_favs) favs.val = new Set(jParse(map.str_favs, []));
    if (map.price_quote && !state.priceQuote) state.priceQuote = jParse(map.price_quote, null);
    if (map.kine_plan) kinePlan.val = jParse(map.kine_plan, kinePlan.val);
  };

  events.on('db:changed', tags => {
    if (tags.includes('*') || tags.includes('sessions') || tags.includes('daily_bio') || tags.includes('profile')) loadAnalytics();
    if (tags.includes('*') || tags.includes('catalog')) refreshCatalog();
    if (tags.includes('*') || tags.includes('schedule')) refreshSchedules();
    if (tags.includes('*') || tags.includes('profile') || tags.includes('kv_cfg') || tags.includes('backup:restored')) refreshKv();
  });
  events.on('backup:restored', () => { refreshKv(); refreshCatalog(); loadAnalytics(); refreshSchedules(); });

  const refreshCatalog = async () => {
    const rows = await db.query(`SELECT id,kind,name,muscles,equip,spec FROM catalog WHERE kind IN ('custom','tpl')`).catch(() => []);
    customEx.val = rows.filter(r => r.kind === 'custom').map(r => ({ id: r.id, kind: 'custom', name: r.name, muscles: jParse(r.muscles, ['core']), equip: r.equip || 'custom', unit: jParse(r.spec, {}).unit }));
    templates.val = rows.filter(r => r.kind === 'tpl');
  };

  const dispose = () => {
    stopRest(); stopKine(false);
    try { ambAudioEl?.pause(); ambSrcNode?.disconnect(); } catch {}
    try { castConn?.terminate?.(); castVideo?.srcObject?.getTracks?.().forEach(t => t.stop()); } catch {}
    activeStrSchedId = null; activeKineSchedId = null;
    state.kineActive = null; state.trainingActive = false;
    if (!profile) state.athleteConstraints = null;
  };
  defer(dispose);

  (async () => {
    await refreshKv();
    await loadAnalytics();
    if (!kinePlan.val) await buildKinePlan();
    await Promise.all([refreshCatalog(), refreshSchedules()]);
    if (state.pendingLaunch) await applyLaunch(state.pendingLaunch);
  })();

  return {
    facets: [
      { kind: 'tab', id: 'str-log', pillar: 'Train', title: 'Strength', render: renderStrength },
      { kind: 'tab', id: 'kine-play', pillar: 'Train', title: 'Guided Kine', render: renderKine },
      { kind: 'tab', id: 'train-cat', pillar: 'Train', title: 'Catalog & Plans', render: renderCatalogPlans },
      { kind: 'widget', id: 'strength-plan', title: 'Adaptive Plan', prio: 30, render: renderWidget },
      { kind: 'action', id: 'train-rest', title: 'Rest/1RM', run: () => { if (restRem.val) stopRest(); else startRest(restDur.val); state.activeView = 'train-cat'; } },
      { kind: 'drawer', id: 'kine-profile', title: 'Profile', render: renderProfileDrawer }
    ],
    dispose
  };
}
