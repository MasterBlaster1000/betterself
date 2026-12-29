/**
 * @fileoverview Systemic physiology, readiness, 3-tier load, AR(1) statistical insights, HRV, circadian sleep, Smart Alarms & Wake-Window Policy, body composition, steps, 12-muscle recovery, Energy/Macro/Hydration Target Engine (Bootstrap + Adaptive TDEE Loop + Nutrition Plan integration), Human-in-the-Loop Vision-Assisted Meal Capture (strictly zero-hallucination USDA FDC / EFSA canonical resolution, deterministic macro/allergen math, mandatory confirmation sheet), Unified Cross-Domain Interactive Calendar (Month/Week/Agenda, Home 7d mini-strip, drag/touch reschedule + block shift, auto-reconcile, readiness-aware auto-adapt, Day-Inspector sheet, nav:change deep launch, RFC 5545 .ics export), Flexible Scheduling, Master Profile / Staged JIT / Adaptive Refresh integration, Unified Entitlements, RBAC, Paywall Placement, and Pricing Localization cartridge.
 *
 * - Consumes Master Profile (`state.profile` / `ctx.profile`) replacing standalone `sleep_prefs`, `step_cfg`, and `report_mute` `kv_cfg` rows (`goals.steps`, `goals.streak`, `goals.sleepMin`, `goals.wakeTargetMin`, `goals.sleepMask`, `goals.sleepRem`, `goals.windMin`, `goals.windDownMin`, `goals.alarm`, `privacy.reportMute`, `bio.cycleTrack`, `bio.kg`, `bio.sex`, `bio.age`, `bio.hCm`, `hr.rhr`).
 * - Implements the Energy, Macro & Hydration Target Engine over existing `daily_bio` (`kind='body'`, `kind='intake'`, `kind='nutrition'`, `kind='meal'`), `sessions`, `schedule` (including `kind='meal'`), and `kv_cfg('energy_cfg')` with zero new SQLite tables: validity-gated Katch-McArdle (`bfSrc IN ('DXA','BODPOD','MULTI_FREQ_BIA')`) vs Mifflin-St Jeor BMR, Anti-Double-Count TDEE policy, clamped goal offsets & physiological floors, `BMI >= 30` reference-weight macro/beverage allocation, optional iso-caloric `+15%` high-sRPE carb periodization, explicit direct-beverage hydration labeling, and the Day 21+ Closed-Loop Adaptive TDEE engine (Days 1–7 stabilization exclusion, `>=11/14` complete food days + `>=6` weigh-ins with `>=3` per 7-day half sufficiency gate, `alpha=0.35` EMA clamped to `+/-150 kcal`, and 14-day `Apply` / `Keep Current` check-in card), publishing `state.energyTarget` and `state.bodyMed7Kg`.
 * - Enforces Zero-Hallucination Vision-Assisted Meal Capture over existing `catalog(kind='food')`, `daily_bio(kind='meal')`, `kv_cfg('nutri_cfg')`, and opt-in `vault_items(kind='meal_photo')`: triggers `cv:meal` -> listens to `meal:proposed`, strips every non-proposal key (discarding any freehand CV/LLM kcal or macro numbers), resolves items deterministically against verified USDA FoodData Central / EFSA records, blocks commit on any unresolved item, highlights EU-14 / FDA-9 allergen flags against user exclusions, and requires explicit one-tap user confirmation via editable portion-slider sheet before committing to `daily_bio` and rolling up into `daily_bio(kind='intake', key='food')`.
 * - Integrates `features/nutrition.js` over the 6-table spine: reads `daily_bio(kind='nutrition')`, `daily_bio(kind='meal')`, and `schedule(kind='meal')` during sleep/readiness/calendar passes, auto-tags heavy dinners (`kcal >= 600` within 3h of bedtime) inside `sleep-factors` (`daily_bio` `kind='factor'`), supplies 7d median bodyweight (`state.bodyMed7Kg` / `state.energyTarget.wKg`) for nutrition target defaults, reflects 7d weekly energy adherence across Readiness/Fuel/Calendar views, and reacts to `nutrition:plan` events.
 * - Gates circadian reminder toggles via `ctx.profile.ensure(['goals.wakeTargetMin', 'goals.sleepMin'])` and surfaces inline `ctx.profile.ensure(['bio.cycleTrack'], { mode: 'inline' })` once when `bio.sex === 'f'`.
 * - Dispatches `ctx.profile.propose(...)` on >=4 bpm 14d RHR shift (`hr.rhr`), >=3% or >=2 kg 7d median weight drift (`bio.kg`), 28d step-goal drift (`goals.steps`: >125% or <65%), and >45m 28d circular wake-target drift (`goals.wakeTargetMin`).
 * - Computes strictly partitioned `(metric:method)` HRV baselines (`state.hrvReadiness`), 5-signal daily readiness (`state.dailyReadiness`), 3-tier cross-modality load (`state.cardioLoad`), and 28d-gated lag-1 AR(1)-prewhitened Fisher-z + Benjamini-Hochberg FDR insights (`state.loadInsights`).
 * - Owns the Unified Cross-Domain Interactive Calendar, Unified Cross-Platform Entitlements (`ctx.entitle`), cryptographic RBAC bitmasks (`ctx.can`), JITAI nudge delegation (`ctx.jitai`), Smart Alarms & Web Nightstand fallback, HRV/Sleep/Body/Steps suites, and bilateral 12-muscle anatomy/recovery engine.
 */
export default function init(ctx) {
  const { van: { tags: h, state: S }, state, capabilities, entitle, can: rawCan, db, mesh, notify, sched, jitai, audio, ui, clock, wake, events, defer, assets, profile } = ctx;
  const PRO = 'opt-in:pro-lab', J = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } }, JS = JSON.stringify;
  const split = (s, c = ' ') => s.split(c), cl = (v, a, b) => Math.min(b, Math.max(a, v)), r1 = v => Math.round((+v || 0) * 10) / 10;
  const MUSCLES = split('chest lats traps delts biceps triceps forearms core quads hams glutes calves');
  const M_PATHS = Object.fromEntries(MUSCLES.map((m, i) => [m, 'M' + split('-2,32 L-17,33 L-17,48 L-2,47|-17,48 L-22,52 L-16,70 L-13,64|-2,24 L-12,26 L-15,32 L-2,31|-15,32 L-25,36 L-27,48 L-18,48|-20,49 L-28,49 L-31,66 L-23,66|-28,50 L-33,52 L-35,66 L-31,66|-24,68 L-34,68 L-38,88 L-30,88|-2,49 L-14,49 L-12,77 L-2,77|-3,80 L-16,80 L-18,116 L-5,116|-16,86 L-21,94 L-20,115 L-17,115|-14,76 L-21,82 L-19,95 L-13,90|-6,120 L-16,120 L-15,146 L-8,146', '|')[i] + ' Z']));
  const CTX = split('illness injury travel taper race'), DAYS = split('Su Mo Tu We Th Fr Sa'), MON = [...DAYS.slice(1), DAYS[0]];
  const C_KINDS = split('cardio strength kine recovery deload taper race rest note');
  const K_COL = Object.fromEntries([...C_KINDS, 'meal'].map((k, i) => [k, '#' + split('2563eb 7c3aed 0d9488 10b981 64748b f59e0b ef4444 94a3b8 0ea5e9 84cc16')[i]]));
  const FACTORS = [['caffeine', -6], ['alcohol', -3], ['meal', -2], ['screen', -1]];
  const BED_CHK = split('Dark room|Cool 16–19°C|No screens 45m|Consistent wake|Quiet / white noise', '|');
  const V_BF = new Set(split('DXA BODPOD MULTI_FREQ_BIA'));
  const pairs = s => split(s, '|').map(x => split(x, '~'));
  const BF_SRC = pairs('MANUAL~Self-estimate|CONSUMER_BIA~Consumer scale|NAVY~US Navy tape|MULTI_FREQ_BIA~Multi-freq BIA (clinical)|BODPOD~BodPod|DXA~DXA scan');
  const ACT_F = [[1.2, 'Sedentary (1.20)'], [1.375, 'Lightly Active (1.375)'], [1.55, 'Moderately Active (1.55)'], [1.725, 'Very Active (1.725)']];
  const E_GOALS = pairs('fat_loss~Fat Loss (-10 to -25%)|maintenance~Maintenance / Performance (0%)|lean_gain~Lean Gain (+5 to +15%)|recomp~Body Recomp (-5 to 0%)');
  const E_MODS = pairs('sedentary~Sedentary|endurance~Endurance|strength~Strength / Hybrid');
  const DIETS = pairs('balanced~Balanced (25–35% fat)|low_carb~Low-Carb (~45% fat)|keto~Keto (65–70% fat)');
  const ALG_CODES = split('milk egg fish shellfish tree_nuts peanuts wheat soy sesame gluten celery mustard lupin molluscs sulfites');
  const DEF_NUTRI = { allergens: [], cvMode: 'on-device', zeroRetention: true, savePhoto: false };
  const PREP_RE = /^(grilled|steamed|boiled|baked|roasted|seared|fried|cooked|fresh|plain|raw|whole|drained|enriched|farmed|dry|heat|meat|only|long|grain|with|without|salt|all|commercial)$/;
  const COOK_RE = /\b(grilled|steamed|boiled|baked|roasted|seared|fried|cooked)\b/i;
  // Verified USDA FoodData Central SR Legacy reference rows per 100g: [id, name, group, allergens, refG, k, p, c, f, fib, na, src]
  const SEED_FOODS = [
    ['fdc:171477', 'Chicken breast, cooked, roasted', 'poultry', '', 172, 165, 31, 0, 3.6, 0, 74, 'USDA'],
    ['fdc:171077', 'Chicken breast, raw', 'poultry', '', 113, 120, 22.5, 0, 2.6, 0, null, 'USDA'],
    ['fdc:168878', 'Rice, white, long-grain, enriched, cooked', 'grain', '', 158, 130, 2.69, 28.17, 0.28, 0.4, 1, 'USDA'],
    ['fdc:169967', 'Broccoli, cooked, boiled, drained', 'veg', '', 156, 35, 2.38, 7.18, 0.41, 3.3, 41, 'USDA'],
    ['fdc:175168', 'Salmon, Atlantic, farmed, cooked', 'fish', 'fish', 85, 206, 22.1, 0, 12.4, 0, 61, 'USDA'],
    ['fdc:173424', 'Egg, whole, cooked, hard-boiled', 'egg', 'egg', 50, 155, 12.6, 1.1, 10.6, 0, 124, 'USDA'],
    ['fdc:170894', 'Yogurt, Greek, plain, nonfat', 'dairy', 'milk', 170, 59, 10.2, 3.6, 0.4, 0, 36, 'USDA'],
    ['fdc:172475', 'Tofu, raw, firm, calcium sulfate', 'legume', 'soy', 126, 144, 17.3, 2.8, 8.7, 2.3, 14, 'USDA'],
    ['fdc:173735', 'Black beans, cooked, boiled', 'legume', '', 172, 132, 8.9, 23.7, 0.5, 8.7, 1, 'USDA'],
    ['fdc:168917', 'Quinoa, cooked', 'grain', '', 185, 120, 4.4, 21.3, 1.9, 2.8, 7, 'USDA'],
    ['fdc:171705', 'Avocado, raw', 'fruit', '', 100, 160, 2, 8.5, 14.7, 6.7, 7, 'USDA'],
    ['fdc:173944', 'Banana, raw', 'fruit', '', 118, 89, 1.1, 22.8, 0.3, 2.6, null, 'USDA'],
    ['fdc:168483', 'Sweet potato, baked', 'veg', '', 114, 90, 2, 20.7, 0.2, 3.3, 36, 'USDA'],
    ['fdc:170567', 'Almonds, raw', 'nut', 'tree_nuts', 28, 579, 21.1, 21.5, 49.9, 12.9, 1, 'USDA'],
    ['fdc:171413', 'Olive oil', 'oil', '', 14, 884, 0, 0, 100, 0, 2, 'USDA']
  ];
  const foodRowObj = ([id, name, muscles, equip, refG, k, p, c, f, fib, na, src]) => ({
    id, kind: 'food', name, muscles, equip, swap_id: null,
    spec: JS({ k, p, c, f, fib, na, src, refG })
  });
  const DEF_E = { sex: 'm', age: 32, hCm: 175, actFactor: 1.55, goal: 'maintenance', goalPct: 0, modality: 'strength', dietPref: 'balanced', carbCycle: false, targetW: null, tdee: null, tdeeMode: 'bootstrap', phaseStart: null, lastEval: null, pendingCheckIn: null };
  const DEF_AL = { enabled: false, deadlineMin: 420, windowMin: 25, daysMask: 62, maxJetlagShiftMin: 45, snooze: 'single5', rampS: 45, sensorMode: 'auto', promptHrvOnWake: true, skipDay: '' };
  const PROTOS = {
    strength: [['Decompression breathing', 120], ['Worked-muscle static stretch', 180], ['Thoracic / hip opener', 120], ['Protein + hydration', 60]],
    cardio: [['5m easy walk cooldown', 300], ['Calf & hamstring stretch', 120], ['Hip flexor release', 120], ['Electrolytes + carbs', 60]],
    kine: [['Parasympathetic exhale 4-8', 120], ['Gentle spinal wave', 90], ['Hydrate & log soreness', 60]],
    mobility: [['Diaphragmatic reset', 120], ['Joint circles', 90], ['Hydrate', 60]],
    'active-aging': [['Supported balance cooldown', 120], ['Ankle & shoulder mobility', 120], ['Hydrate & rest', 60]]
  };
  const PPP = [
    ['GBP', .82, /^(GB)$/, /^Europe\/London$/i], ['CHF', .95, /^(CH|LI)$/, /^Europe\/(Zurich|Vaduz)$/i], ['PLN', 2.6, /^(PL)$/, /^Europe\/Warsaw$/i],
    ['EUR', .95, /^(DE|FR|IT|ES|NL|BE|AT|IE|FI|PT|GR|LU|EE|LV|LT|SK|SI|HR|CY|MT)$/, /^Europe\/(Berlin|Paris|Rome|Madrid|Amsterdam|Brussels|Vienna|Dublin|Helsinki|Lisbon|Athens|Luxembourg)/i],
    ['CAD', 1.35, /^(CA)$/, /^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax)/i], ['AUD', 1.35, /^(AU|NZ)$/, /^(Australia|Pacific\/Auckland)\//i],
    ['JPY', 110, /^(JP)$/, /^Asia\/Tokyo$/i], ['KRW', 950, /^(KR)$/, /^Asia\/Seoul$/i], ['INR', 35, /^(IN)$/, /^Asia\/(Kolkata|Calcutta)$/i],
    ['BRL', 2.8, /^(BR)$/, /^America\/Sao_Paulo$/i], ['MXN', 9.5, /^(MX)$/, /^America\/Mexico_City$/i]
  ];

  // Compact DOM, DB & time combinators
  const APP_BILL = typeof document < 'u' ? J(document.getElementById('app')?.textContent, {})?.billing || {} : {};
  const D = 864e5, iso = (t = Date.now()) => new Date(t).toISOString().slice(0, 10), dOff = n => iso(Date.now() - n * D);
  const addD = (s, n) => iso(Date.parse(s + 'T12:00:00Z') + n * D), diffD = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / D);
  const dow = s => new Date(s + 'T12:00:00Z').getUTCDay(), nm = m => ((Math.round(m) % 1440) + 1440) % 1440;
  const nowM = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const toM = s => { const [a, b] = String(s || '0:0').split(':').map(Number); return nm((a || 0) * 60 + (b || 0)); };
  const fM = m => { const x = nm(m); return `${String(x / 60 | 0).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
  const guessSlot = (m = nowM()) => m < 630 ? 'Breakfast' : m < 930 ? 'Lunch' : m < 1260 ? 'Dinner' : 'Snack';
  const calRng = (a, l) => {
    const mk = a.slice(0, 7);
    if (l === 'week') { const s = addD(a, -((dow(a) + 6) % 7)); return { start: s, end: addD(s, 6), monthKey: mk }; }
    if (l === 'agenda') return { start: addD(a, -14), end: addD(a, 42), monthKey: mk };
    const f = mk + '-01', s = addD(f, -((dow(f) + 6) % 7)); return { start: s, end: addD(s, 41), monthKey: mk };
  };
  const icsEsc = s => String(s || '').replace(/\\/g, '\\\\').replace(/([;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
  const q = (s, a) => db.query(s, a).catch(() => []), ex = (s, a, t) => db.exec(s, a, t);
  const putBio = (d, k, ky, v, m, p = 1) => ex('INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)', [d, k, ky, v, typeof m === 'string' ? m : JS(m), p], ['daily_bio']);
  const putKv = (k, v, t = ['kv_cfg']) => ex('INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)', [k, typeof v === 'string' ? v : JS(v)], t);
  const upSch = (sp, id) => ex('UPDATE schedule SET spec=? WHERE id=?', [JS(sp), id], ['schedule']);
  const mN = (m, a) => (mesh?.rpc?.('notify', m, a).catch?.(() => {}), notify?.[m]?.(...a));
  const pJit = p => jitai?.propose?.(p), rJit = (i, a, e) => jitai?.record?.(i, a, e);
  const G = (gap, ...c) => h.div({ style: `display:grid;gap:${gap}px` }, ...c);
  const Card = (st, ...c) => h.div({ class: 'pk-card', style: st }, ...c);
  const Row = (st, ...c) => h.div({ style: `display:flex;gap:6px;flex-wrap:wrap;align-items:center;${st}` }, ...c);
  const Btn = (t, fn, p = {}) => h.button({ ...p, onclick: fn }, t);
  const SBtn = (t, fn, p = {}) => Btn(t, fn, { style: 'padding:2px 8px;font-size:11px', ...p });
  const Sel = (opts, cur, fn, p = {}) => h.select({ ...p, onchange: e => fn(e.target.value, e) }, ...opts.map(([v, l]) => h.option({ value: v, selected: typeof cur === 'function' ? cur(v) : cur === v }, l ?? v)));

  // Entitlements, RBAC, Profile & 3-Tier Pricing
  const entRev = S(0), quoteS = S(null), pwSnooze = S(0);
  const can = m => (state.activeRole, entRev.val, typeof rawCan === 'function' ? !!rawCan(m) : !state.activeRole || state.activeRole === 'owner' ? true : state.activeRole === 'coach' ? !!(m & 7) : !!(m & 3));
  const canOwn = () => can(16), canPlan = () => can(4), isLive = () => !!(state.cardioActive || state.kineActive || state.strWid);
  const hasPro = () => (entRev.val, state.entitlementRev, entitle?.has ? !!entitle.has(PRO) : !!capabilities?.has?.(PRO));
  const readProf = () => { const r = state.profile, p = r && typeof r === 'object' && 'rawVal' in r ? r.val : r; return p && typeof p === 'object' ? p : {}; };
  const cloneProf = () => J(JS(readProf()), { v: 1, bio: {}, hr: {}, train: {}, goals: {}, privacy: {}, _meta: {} });
  const profS = S(readProf()), cycNode = S(null), cycOff = S(false); let cycCalled = false;

  const patchProf = async (u, src = 'manual') => {
    if (!canOwn()) return;
    if (profile?.patch) await profile.patch(u, src);
    else {
      const n = cloneProf(), t = Date.now(); n._meta ||= {};
      for (const [p, v] of Object.entries(u)) {
        const ks = p.split('.'), k = ks.pop();
        ks.reduce((a, c) => a[c] = a[c] && typeof a[c] === 'object' ? a[c] : {}, n)[k] = v;
        n._meta[p] = { ts: t, src, snoozeUntil: 0 };
      }
      state.profile = n; await putKv('profile', n, ['kv_cfg', 'profile']);
    }
    profS.val = readProf();
  };
  const snoozeField = async (p, ms = 7 * D) => {
    if (!canOwn()) return;
    const n = cloneProf(); (n._meta ||= {})[p] = { ...(n._meta[p] || { ts: 0, src: 'default' }), snoozeUntil: Date.now() + ms };
    state.profile = profS.val = n; await putKv('profile', n, ['kv_cfg', 'profile']);
  };
  const ensureProf = (ps, o) => !canOwn() ? Promise.resolve(false) : profile?.ensure ? profile.ensure(ps, o) : Promise.resolve(true);
  const proposeProf = (p, v, r, pr = 2) => { if (canOwn() && !isLive() && profile?.propose) profile.propose(p, v, r, pr); };

  const resolvePrice = () => {
    const sk = APP_BILL.skus || {}, td = sk.pro_y?.trialDays || sk.pro_m?.trialDays || 14, ni = state.billingCatalog?.items;
    if (Array.isArray(ni) && ni.length) {
      const x = ni.find(i => i.sku === 'pro_y' || i.sku === 'pro_m') || ni[0];
      if (x?.displayPrice) return { label: `${x.displayPrice}/${x.period || (x.sku === 'pro_y' ? 'yr' : 'mo')}`, badge: x.introEligible ? `${td}d free trial` : '', tier: 'native', est: false };
    }
    const qv = state.priceQuote || quoteS.val;
    if (qv && (!qv.ts || Date.now() - qv.ts < 7 * D)) {
      const pl = qv.plans?.pro_m || qv.plans?.pro_y || qv;
      if (pl?.displayPrice) return { label: `${pl.displayPrice}/${pl.period || (qv.plans?.pro_m ? 'mo' : 'yr')}`, badge: [qv.pppBadge ? 'Regional PPP' : '', td ? `${td}d trial` : ''].filter(Boolean).join(' · '), tier: 'mor', est: false };
    }
    const loc = (typeof navigator < 'u' && navigator.language) || 'en-US', reg = (loc.split('-')[1] || '').toUpperCase();
    const tz = (typeof Intl < 'u' && Intl.DateTimeFormat().resolvedOptions().timeZone) || '';
    const [cur, mul] = PPP.find(([, , r, z]) => r.test(reg) || z.test(tz)) || ['USD', 1];
    const base = sk.pro_y?.baseUsd ? sk.pro_y.baseUsd / 12 : sk.pro_m?.baseUsd || 6.99;
    let f = `$${base.toFixed(2)}`;
    try { f = new Intl.NumberFormat(loc, { style: 'currency', currency: cur, maximumFractionDigits: mul >= 30 ? 0 : 2 }).format(base * mul); } catch {}
    return { label: `~${f}/mo`, badge: `${td}d trial · Est. regional price`, tier: 'intl-ppp', est: true };
  };
  const gatePro = (src, fn = () => entRev.val++) => hasPro() ? fn() : (meta => entitle?.gate ? entitle.gate(PRO, meta, () => (entRev.val++, fn())) : events.emit('paywall:open', { cap: PRO, ...meta }))({ src, workoutActive: isLive(), priceHint: resolvePrice() });
  const snooze24h = async () => { const u = Date.now() + D; pwSnooze.val = u; if (canOwn()) await putKv('paywall_snooze', String(u)).catch(() => {}); };

  // Math, Circular Stats & AR(1) Prewhitening
  const nextTs = m => { const x = nm(m), d = new Date(); d.setHours(x / 60 | 0, x % 60, 0, 0); if (d <= Date.now()) d.setDate(d.getDate() + 1); return +d; };
  const nextAlTs = (m, mask, skip) => {
    const x = nm(m);
    for (let i = 0; i < 8; i++) {
      const d = new Date(); d.setDate(d.getDate() + i); d.setHours(x / 60 | 0, x % 60, 0, 0);
      if (d <= Date.now() || (mask && !((mask >> d.getDay()) & 1)) || (skip && iso(+d) === skip)) continue;
      return +d;
    }
    return nextTs(x);
  };
  const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  const sd = a => a.length < 2 ? 0 : (m => Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)))(mean(a));
  const med = a => a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0;
  const erfc = x => { const z = Math.abs(x), t = 1 / (1 + .3275911 * z), r = t * (.254829592 + t * (-.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-z * z); return x >= 0 ? r : 2 - r; };
  const corrAr1 = (xs, ys) => {
    const pre = a => {
      const m = mean(a), z = a.map(v => v - m); let nu = 0, de = 0;
      for (let i = 1; i < z.length; i++) nu += z[i] * z[i - 1], de += z[i - 1] ** 2;
      const phi = de > 1e-9 ? cl(nu / de, -.95, .95) : 0;
      return z.slice(1).map((v, i) => v - phi * z[i]);
    };
    const ex = pre(xs), ey = pre(ys), n = ex.length; if (n < 27) return null;
    const mx = mean(ex), my = mean(ey); let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) { const dx = ex[i] - mx, dy = ey[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
    if (sxx <= 1e-9 || syy <= 1e-9) return null;
    const r = cl(sxy / Math.sqrt(sxx * syy), -.999, .999), zf = .5 * Math.log((1 + r) / (1 - r)) * Math.sqrt(Math.max(1, n - 3));
    return { n, r: +r.toFixed(3), p: +cl(erfc(Math.abs(zf) / Math.SQRT2), 1e-6, 1).toFixed(4) };
  };
  const circ = mins => {
    if (!mins.length) return { mid: 0, R: 0 }; let c = 0, s = 0;
    for (const m of mins) { const t = m / 1440 * 2 * Math.PI; c += Math.cos(t); s += Math.sin(t); }
    return { mid: ((Math.atan2(s, c) * 1440 / (2 * Math.PI)) % 1440 + 1440) % 1440, R: Math.hypot(c, s) / mins.length };
  };
  const cDiff = (a, b) => (d => Math.min(d, 1440 - d))(Math.abs(a - b) % 1440);
  const sDiff = (t, b) => (((t - b) % 1440) + 2160) % 1440 - 720;

  // Energy, Macro, Hydration & Adaptive TDEE Engine
  const calcEnergy = (c, wKg, bf, bfSrc, hrs, hiToday, hiWk, wx) => {
    const w = Math.max(30, +wKg || 75), hCm = Math.max(120, +c.hCm || 175), age = Math.max(14, +c.age || 32), sex = c.sex === 'f' ? 'f' : 'm';
    const km = bf > 0 && bf < 70 && V_BF.has(bfSrc);
    const bmr = km ? 370 + 21.6 * w * (1 - bf / 100) : 10 * w + 6.25 * hCm - 5 * age + (sex === 'm' ? 5 : -161);
    const bootTdee = Math.round(bmr * cl(+c.actFactor || 1.55, 1.2, 1.725));
    const tdee = c.tdeeMode === 'adaptive' && c.tdee > 0 ? Math.round(c.tdee) : bootTdee;
    const flr = Math.max(sex === 'f' ? 1200 : 1500, bmr), gp = Math.abs(+c.goalPct || 0);
    const kcal = Math.round(
      c.goal === 'fat_loss' ? Math.max(flr, tdee - cl(tdee * cl(gp || .15, .1, .25), 2.75 * w, 11 * w)) :
      c.goal === 'lean_gain' ? tdee + cl(tdee * cl(gp || .1, .05, .15), 2.75 * w, 5.5 * w) :
      c.goal === 'recomp' ? Math.max(flr, tdee * (1 - cl(gp || .03, 0, .05))) : tdee
    );
    const hM = hCm / 100, bmi = w / (hM * hM), wRef = bmi >= 30 ? (+c.targetW > 35 ? +c.targetW : 25 * hM * hM) : w;
    const pG = (c.goal === 'fat_loss' || c.goal === 'recomp') && c.modality !== 'sedentary' ? 2 : c.modality === 'strength' || c.goal === 'lean_gain' ? 1.8 : c.modality === 'endurance' ? 1.6 : 1.1;
    const p = Math.round(pG * wRef), fP = c.dietPref === 'keto' ? .68 : c.dietPref === 'low_carb' ? .45 : .3;
    const f = Math.round(Math.max(.65 * wRef, kcal * .2 / 9, kcal * fP / 9)), cB = Math.max(0, (kcal - 4 * p - 9 * f) / 4);
    const nH = cl(hiWk || 2, 1, 6), cb = Math.round(c.carbCycle ? (hiToday ? cB * 1.15 : Math.max(0, cB - .15 * cB * nH / (7 - nH))) : cB);
    const fiber = Math.round(cl(kcal / 1e3 * 14, 22, 45));
    const wxAdd = wx?.tempC > 25 && wx?.rhPct < 40 ? 500 : wx?.tempC > 25 || wx?.rhPct < 40 ? 250 : 0;
    const fluidMl = Math.round(Math.min(32 * wRef, 3500) + 500 * (hrs || 0) + wxAdd);
    return { bmr: Math.round(bmr), bmrModel: km ? 'KM' : 'MSJ', bootTdee, tdee, kcal, p, f, c: cb, fiber, wRef: +wRef.toFixed(1), bmi: +bmi.toFixed(1), carbDay: c.carbCycle ? (hiToday ? 'high' : 'rest') : 'base', fluidMl, fluidLabel: 'Direct Fluid / Beverage Target (excludes ~20% water from food)', wxAdd, schedHrsToday: +(hrs || 0).toFixed(2) };
  };

  const evalAdaptTdee = (c, foods, weights, today) => {
    const st = c.phaseStart || today, dip = diffD(st, today) + 1;
    if (dip < 21) return { status: 'stabilizing', daysInPhase: dip, neededDays: 21 - dip };
    if (c.lastEval && diffD(c.lastEval, today) < 14) return { status: 'cooldown', daysInPhase: dip, nextIn: 14 - diffD(c.lastEval, today) };
    const cut = addD(st, 7), wS = addD(today, -13), eS = wS < cut ? cut : wS, mid = addD(today, -7), s2 = addD(today, -6);
    const vf = foods.filter(r => r.day >= eS && r.day <= today && r.meta?.is_complete_day === true && r.val > 0);
    const w1 = weights.filter(r => r.day >= eS && r.day <= mid && r.val > 0), w2 = weights.filter(r => r.day >= s2 && r.day <= today && r.val > 0);
    if (vf.length < 11 || w1.length + w2.length < 6 || w1.length < 3 || w2.length < 3) return { status: 'insufficient', daysInPhase: dip, foodDays: vf.length, w1: w1.length, w2: w2.length };
    const eAvg = mean(vf.map(r => r.val)), pS = addD(today, -20), pE = addD(today, -14);
    const wp = pE >= cut ? weights.filter(r => r.day >= (pS < cut ? cut : pS) && r.day <= pE && r.val > 0) : [], f14 = wp.length >= 3;
    const ws = med((f14 ? wp : w1).map(r => r.val)), we = med(w2.map(r => r.val)), sp = f14 ? 14 : 7;
    const obs = eAvg - (we - ws) * 7700 / sp, prev = c.tdee > 0 ? c.tdee : 2200, delta = Math.round(cl(.35 * (obs - prev), -150, 150));
    const tdeeNew = Math.max(1100, Math.round(prev + delta)), wDelta = +(we - ws).toFixed(2);
    return { status: 'ready', daysInPhase: dip, eAvg: Math.round(eAvg), wDelta, spanDays: sp, tdeeObs: Math.round(obs), prevTdee: prev, tdeeNew, delta, summary: `14d avg intake ${Math.round(eAvg)} kcal & ${wDelta >= 0 ? '+' : ''}${wDelta} kg median weight over ${sp}d → observed TDEE ~${Math.round(obs)} kcal (${delta >= 0 ? '+' : ''}${delta} kcal damped).` };
  };

  // Zero-Hallucination Vision-Assisted Meal Capture (Deterministic USDA FDC / EFSA Resolver)
  const normToks = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const coreToks = s => { const t = normToks(s), c = t.filter(w => !PREP_RE.test(w)); return c.length ? c : t; };
  const scoreFood = (rawLabel, foodName) => {
    const qC = coreToks(rawLabel), fC = coreToks(foodName);
    if (!qC.length || !fC.length) return 0;
    const fSet = new Set(fC);
    const hits = qC.filter(w => fSet.has(w) || fC.some(x => x.length >= 3 && w.length >= 3 && (x.startsWith(w) || w.startsWith(x)))).length;
    if (!hits) return 0;
    const qCov = hits / qC.length, dice = (2 * hits) / (qC.length + fC.length);
    const qCook = COOK_RE.test(rawLabel), fCook = COOK_RE.test(foodName), fRaw = /\braw\b/i.test(foodName);
    const prepBonus = qCook && fCook ? .05 : !qCook && /\braw\b/i.test(rawLabel) && fRaw ? .05 : qCook && fRaw ? -.04 : 0;
    return cl(.65 * qCov + .35 * dice + prepBonus, 0, 1);
  };
  // Strict boundary sanitizer: unconditionally drops any kcal/macro/allergen fields emitted by CV/LLM models
  const sanitizeProposals = rawList => (Array.isArray(rawList) ? rawList : []).slice(0, 24).map(p => ({
    label: String(p?.label ?? '').trim().slice(0, 120),
    grams: cl(Math.round(+p?.grams || 100), 1, 2000),
    volMl: p?.volMl != null && Number.isFinite(+p.volMl) ? cl(Math.round(+p.volMl), 0, 5000) : null,
    conf: Number.isFinite(+p?.conf) ? cl(+p.conf, 0, 1) : 0,
    bbox: Array.isArray(p?.bbox) && p.bbox.length === 4 ? p.bbox.map(n => cl(+n || 0, 0, 1)) : null,
    resolvedId: typeof p?.resolvedId === 'string' && /^(fdc|efsa|gtin):/.test(p.resolvedId) ? p.resolvedId : null
  })).filter(p => p.label.length > 0);
  // Pure deterministic calculation from canonical catalog.spec per-100g vector
  const calcFood = (food, g) => {
    const sp = typeof food.spec === 'string' ? J(food.spec, {}) : (food.spec || {});
    const gr = cl(+g || 0, 0, 2000), s = v => v == null ? null : r1((+v || 0) * gr / 100);
    return {
      id: food.id, name: food.name, g: Math.round(gr),
      k: Math.round((+sp.k || 0) * gr / 10) / 10, p: s(sp.p) ?? 0, c: s(sp.c) ?? 0, f: s(sp.f) ?? 0, fib: s(sp.fib) ?? 0, na: s(sp.na),
      src: sp.src || (food.id.startsWith('efsa:') ? 'EFSA' : 'USDA'), refG: +sp.refG || 100,
      alg: String(food.equip || '').split(',').map(x => x.trim()).filter(Boolean)
    };
  };
  const sumItems = (items, userAlgSet) => {
    const tot = { k: 0, p: 0, c: 0, f: 0, fib: 0, na: 0 }, alg = new Set(); let hasNa = false;
    for (const it of items) {
      tot.k = r1(tot.k + it.k); tot.p = r1(tot.p + it.p); tot.c = r1(tot.c + it.c); tot.f = r1(tot.f + it.f); tot.fib = r1(tot.fib + it.fib);
      if (it.na != null) { hasNa = true; tot.na = Math.round(tot.na + it.na); }
      for (const a of it.alg) alg.add(a);
    }
    const allAlg = [...alg], algHits = allAlg.filter(a => userAlgSet.has(a));
    return { tot: { ...tot, na: hasNa ? tot.na : null }, alg: allAlg, algHits };
  };
  const resolveFood = (label, foods, preferredId = null) => {
    if (preferredId) {
      const exact = foods.find(f => f.id === preferredId);
      if (exact) return { match: exact, score: 1, cands: [exact, ...foods.filter(f => f.id !== exact.id).slice(0, 4)] };
    }
    const ranked = foods.map(f => [scoreFood(label, f.name), f]).sort((a, b) => b[0] - a[0]);
    const top = ranked.slice(0, 5), best = top[0];
    return { match: best && best[0] >= .45 ? best[1] : null, score: best ? best[0] : 0, cands: top.map(x => x[1]) };
  };

  let foodSeeded = false;
  const seedFoods = async () => {
    if (foodSeeded || !canOwn()) return;
    foodSeeded = true;
    const st = SEED_FOODS.map(r => {
      const o = foodRowObj(r);
      return ['INSERT OR IGNORE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,?,?,?,?,?,?)', [o.id, o.kind, o.name, o.muscles, o.equip, o.swap_id, o.spec]];
    });
    await db.batch(st, ['catalog']).catch(() => { foodSeeded = false; });
  };
  const loadFoods = async () => {
    const rows = await q(`SELECT id,kind,name,muscles,equip,swap_id,spec FROM catalog WHERE kind='food' ORDER BY name ASC`);
    return rows.length ? rows : SEED_FOODS.map(foodRowObj);
  };
  const syncIntakeFromMeals = async (day, forceComplete = null) => {
    const ms = await q(`SELECT key,val,meta FROM daily_bio WHERE day=? AND kind='meal'`, [day]);
    const exF = (await q(`SELECT val,meta FROM daily_bio WHERE day=? AND kind='intake' AND key='food'`, [day]))[0];
    const exM = J(exF?.meta, {}), tot = { k: 0, p: 0, c: 0, f: 0, fiber: 0 };
    for (const r of ms) {
      const t = J(r.meta, {}).tot || {};
      tot.k = r1(tot.k + (+r.val || +t.k || 0)); tot.p = r1(tot.p + (+t.p || 0));
      tot.c = r1(tot.c + (+t.c || 0)); tot.f = r1(tot.f + (+t.f || 0)); tot.fiber = r1(tot.fiber + (+t.fib || 0));
    }
    const is_complete_day = forceComplete != null ? !!forceComplete : !!exM.is_complete_day;
    if (!ms.length && !exF) return;
    await putBio(day, 'intake', 'food', tot.k, { p: tot.p, f: tot.f, c: tot.c, fiber: tot.fiber, is_complete_day, fromMeals: ms.length > 0, mealCount: ms.length });
  };
  const deleteMeal = async (day, key) => {
    if (!canOwn()) return;
    await ex(`DELETE FROM daily_bio WHERE day=? AND kind='meal' AND key=?`, [day, key], ['daily_bio']);
    await syncIntakeFromMeals(day);
    events.emit('biometrics:daily', { day, kind: 'meal', deleted: true });
    ui.toast('Logged meal removed & daily intake recalculated');
  };

  // Reactive Snapshots
  const bioS = S([]), sessS = S([]), hrvK = S(''), modeS = S('recovery');
  const hrvS = S({ keys: [], days: [], m7: 0, cv7: 0, m60: 0, sd60: 0, swc: [0, 0], calibrated: false, count: 0, rejected: [] });
  const rdS = S({ score: 75, text: 'Building baseline', ctx: [], subj: null, lutealAdj: false, reschedOffer: null, wkAdherence: null });
  const ldS = S({ wkLoad: 0, whoMin: 0, ew7: 0, ew28: 0, ratio: 1, activeDays: 0, z60: [], ledger: [] });
  const insS = S({ ready: false, nMax: 0, sigCount: 0, takeaways: [], diag: [] });
  const nutriS = S({ ...DEF_NUTRI }), mealTdS = S([]);
  const enS = S({ cfg: { ...DEF_E }, target: calcEnergy(DEF_E, 75, null, 'MANUAL', 0, false, 2, null), todayFood: { kcal: 0, p: 0, f: 0, c: 0, fiber: 0, is_complete_day: false }, todayFluid: { ml: 0, tempC: null, rhPct: null }, planToday: null, wkAdherence: null, adaptive: { status: 'stabilizing', daysInPhase: 1, neededDays: 20 }, wKg: 75, bfPct: null, bfSrc: 'MANUAL' });
  const slpS = S({ list: [], scs: 0, jetlag: 0, avgH: 0, avgLat: 0, factors: [], prefs: { mask: 0, rem: false, wake: '07:00', wakeTargetMin: null, sleepMin: 480, wind: '22:30', windDownMin: 45, alarm: { ...DEF_AL } }, alarmCtx: { effective: { ...DEF_AL }, strictLock: false, bridgeMin: null, driftMin: 0, recoveryOffer: false, autoWind: '22:15' } });
  const alDraft = S(null), nsS = S({ on: false, ringing: false, trigger: '', snoozes: 0, deadlineTs: 0, troughHr: null });
  const bodyS = S({ list: [], med7: [], latest: null }), stpS = S({ today: 0, target: 8000, showStreak: true, streak: 0, hist: [] });
  const musS = S({ now: {}, cal7: [], sore: {}, latestSess: null }), cRem = S(0), cStep = S('');
  const cLens = S('month'), cAnc = S(iso()), cRng = S(calRng(iso(), 'month')), cDays = S([]), mDays = S([]), cIncDone = S(true), mvRow = S(null), shOff = S(null);

  let cClk = null, repMute = false, busy = false, cBusy = false, dragR = null;
  let lAlSig = '', lRmSig = '', lJlDay = '', lHrvDay = '', recTmr = null, rsDisDay = '', lRsSig = '';
  let nClk = null, alStop = null, nWake = null, motH = null, nHr = [], nMot = 0, nSnz = 0;
  const tempUrls = new Set();
  const revokeTempUrl = u => { if (u && tempUrls.has(u)) { try { URL.revokeObjectURL(u); } catch {} tempUrls.delete(u); } };

  const saveNutriCfg = async p => {
    if (!canOwn()) return;
    const n = { ...DEF_NUTRI, ...nutriS.val, ...p };
    nutriS.val = n;
    await putKv('nutri_cfg', n);
  };
  const saveECfg = async (p, rst = false) => {
    if (!canOwn()) return;
    const prev = enS.val.cfg, pk = enS.val.target.kcal, n = { ...prev, ...p };
    const pv = calcEnergy(n, enS.val.wKg, enS.val.bfPct, enS.val.bfSrc, 0, false, 2, null);
    if (rst || (p.goal && p.goal !== prev.goal) || (pk > 0 && Math.abs(pv.kcal - pk) / pk > .2) || !n.phaseStart) {
      n.phaseStart = iso(); n.pendingCheckIn = null;
      if (p.goal && p.goal !== prev.goal && n.tdeeMode !== 'adaptive') n.tdee = pv.bootTdee;
    }
    await putKv('energy_cfg', n); await recompute();
  };
  const resolveCheckIn = async apply => {
    if (!canOwn()) return;
    const ad = enS.val.adaptive, c = enS.val.cfg; if (ad.status !== 'ready') return;
    await putKv('energy_cfg', { ...c, tdee: apply ? ad.tdeeNew : c.tdee || enS.val.target.tdee, tdeeMode: apply ? 'adaptive' : c.tdeeMode, lastEval: iso(), pendingCheckIn: null });
    ui.toast(apply ? `Adaptive TDEE updated to ${ad.tdeeNew} kcal/day` : 'Kept current energy targets for next 14d cycle');
    await recompute();
  };

  // Mandatory Human-in-the-Loop Meal Confirmation Sheet
  const openMealConfirm = async (payload = {}) => {
    const foods = await loadFoods();
    const cfg = { ...DEF_NUTRI, ...nutriS.val }, userAlg = new Set(cfg.allergens || []);
    const isOwn = canOwn(), day = payload.day || iso(), srcTag = payload.src || 'vision_confirmed';
    const rawProps = sanitizeProposals(payload.proposals);
    const thumb = typeof payload.thumbUrl === 'string' ? payload.thumbUrl : (payload.photoBlob && typeof URL < 'u' ? (u => (tempUrls.add(u), u))(URL.createObjectURL(payload.photoBlob)) : '');
    const slotS = S(payload.label || guessSlot()), compS = S(!!enS.val.todayFood?.is_complete_day);
    const addQ = S(''), addSel = S(foods[0]?.id || '');

    const makeRow = (raw, g, conf, prefId = null, customFood = null) => {
      const res = customFood ? { match: customFood, score: 1, cands: [customFood] } : resolveFood(raw, foods, prefId);
      return { rid: Math.random().toString(36).slice(2, 9), raw, conf, score: res.score, g: cl(Math.round(+g || res.match && J(res.match.spec, {}).refG || 100), 0, 2000), food: res.match, cands: res.cands };
    };
    const rowsS = S(rawProps.map(p => makeRow(p.label, p.grams, p.conf, p.resolvedId)));
    const totS = ctx.van.derive(() => {
      const rs = rowsS.val, items = []; let unresolved = 0;
      for (const r of rs) {
        if (!r.food) { unresolved++; continue; }
        items.push(calcFood(r.food, r.g));
      }
      return { items, unresolved, ...sumItems(items, userAlg) };
    });

    const patchRow = (rid, fn) => rowsS.val = rowsS.val.map(r => r.rid === rid ? fn(r) : r);
    const rmRow = rid => rowsS.val = rowsS.val.filter(r => r.rid !== rid);
    const rowView = r => {
      const gS = S(r.g), fS = S(r.food), refG = +(J((fS.val || r.cands[0])?.spec, {}).refG || 100);
      const numIn = h.input({ type: 'number', min: 0, max: 2000, step: 5, value: r.g, disabled: !isOwn, style: 'width:68px', oninput: e => { const v = cl(Math.round(+e.target.value || 0), 0, 2000); gS.val = v; slIn.value = String(Math.min(600, v)); patchRow(r.rid, x => ({ ...x, g: v })); } });
      const slIn = h.input({ type: 'range', min: 0, max: 600, step: 5, value: Math.min(600, r.g), disabled: !isOwn, style: 'flex:1;min-width:120px', oninput: e => { const v = +e.target.value; gS.val = v; numIn.value = String(v); patchRow(r.rid, x => ({ ...x, g: v })); } });
      const setG = v => { const gv = cl(Math.round(v), 0, 2000); gS.val = gv; numIn.value = String(gv); slIn.value = String(Math.min(600, gv)); patchRow(r.rid, x => ({ ...x, g: gv })); };
      const candIds = new Set(r.cands.map(c => c.id)), allOpts = [...r.cands, ...foods.filter(f => !candIds.has(f.id))];
      return Card(`padding:8px;display:grid;gap:6px;border-left:4px solid ${() => fS.val ? '#10b981' : '#ef4444'}`,
        Row('justify-content:space-between;align-items:baseline',
          h.span(h.b(r.raw), r.conf > 0 ? h.small(` · CV ${Math.round(r.conf * 100)}%`) : null),
          Row('gap:4px',
            () => fS.val ? h.small({ style: 'color:#10b981;font-weight:600' }, `${J(fS.val.spec, {}).src || 'USDA'} · ${fS.val.id}`) : h.small({ style: 'color:#ef4444;font-weight:600' }, 'UNRESOLVED — Pick verified match'),
            isOwn ? Btn('×', () => rmRow(r.rid), { style: 'padding:1px 6px;font-size:11px', title: 'Remove item' }) : null
          )
        ),
        h.select({
          disabled: !isOwn, style: 'width:100%',
          onchange: e => { const nf = foods.find(f => f.id === e.target.value) || null; fS.val = nf; patchRow(r.rid, x => ({ ...x, food: nf })); }
        },
          h.option({ value: '', selected: !r.food }, '— Select verified USDA / EFSA food —'),
          ...allOpts.map(f => h.option({ value: f.id, selected: r.food?.id === f.id }, `${f.name} [${f.id}]`))
        ),
        Row('gap:6px', slIn, numIn, h.small('g'), ...[.5, 1, 1.5].map(m => SBtn(`${m}×`, () => setG(refG * m), { disabled: !isOwn, title: `${Math.round(refG * m)}g` }))),
        () => {
          const cf = fS.val; if (!cf) return h.small({ style: 'color:#ef4444' }, 'Deterministic macros paused until matched to a canonical catalog record.');
          const d = calcFood(cf, gS.val), hit = d.alg.filter(a => userAlg.has(a));
          return Row('justify-content:space-between;font-size:12px',
            h.span(`${d.k} kcal · P ${d.p}g · C ${d.c}g · F ${d.f}g · Fib ${d.fib}g`),
            d.alg.length ? h.small({ style: `padding:1px 6px;border-radius:6px;background:${hit.length ? '#ef444433' : '#f59e0b33'};color:${hit.length ? '#ef4444' : '#d97706'}` }, `${hit.length ? '⚠ ' : ''}Allergen: ${d.alg.join(', ')}`) : null
          );
        }
      );
    };

    const listBox = G(8);
    const syncedRids = new Set();
    const renderRows = () => {
      const cur = rowsS.val;
      if (!cur.length) return h.small({ class: 'pk-card' }, 'No items yet — add a verified USDA/EFSA food below.');
      return G(8, ...cur.map(r => rowView(r)));
    };
    const addVerified = () => {
      const f = foods.find(x => x.id === addSel.val); if (!f) return;
      const sp = J(f.spec, {});
      rowsS.val = [...rowsS.val, makeRow(f.name, sp.refG || 100, 1, f.id, f)];
      syncedRids.add(f.id);
    };

    let sh = null, closed = false;
    const closeClean = () => { if (!closed) { closed = true; revokeTempUrl(thumb); sh?.close?.(); } };
    const commitMeal = async () => {
      if (!canOwn()) return;
      const sum = totS.val;
      if (!sum.items.length || sum.unresolved > 0) return;
      const ts = Date.now(), key = `meal_${ts}`;
      let photoHash = null;
      if (cfg.savePhoto && payload.photoBlob && assets?.put) {
        try {
          photoHash = await assets.put(payload.photoBlob);
          if (photoHash) await ex(`INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`, [`mph_${ts}`, 'meal_photo', ts, photoHash, JS({ day, mealKey: key })], ['vault_items']);
        } catch {}
      }
      const meta = { ts, label: slotS.val, items: sum.items, tot: sum.tot, alg: sum.alg, algHits: sum.algHits, src: srcTag, confirmedAt: Date.now(), ...(photoHash ? { photoHash } : {}) };
      await putBio(day, 'meal', key, sum.tot.k, meta, 1);
      await syncIntakeFromMeals(day, compS.val);
      events.emit('biometrics:daily', { day, kind: 'meal', kcal: sum.tot.k });
      ui.toast(`Confirmed ${slotS.val}: ${Math.round(sum.tot.k)} kcal (${sum.items.length} item${sum.items.length > 1 ? 's' : ''})`);
      closeClean();
    };

    sh = ui.sheet(G(10,
      Row('justify-content:space-between;align-items:baseline',
        h.h3({ style: 'margin:0' }, 'Confirm Meal (Zero-Hallucination Math)'),
        h.small(cfg.savePhoto ? 'Photo saved only on confirm' : 'Zero-Retention · frame discarded')
      ),
      thumb ? h.img({ src: thumb, alt: 'Meal preview', style: 'width:100%;max-height:160px;object-fit:cover;border-radius:8px' }) : null,
      Row('gap:8px',
        Sel(['Breakfast', 'Lunch', 'Dinner', 'Snack'].map(x => [x]), slotS.val, v => slotS.val = v, { disabled: !isOwn }),
        h.label({ style: 'font-size:12px' }, h.input({ type: 'checkbox', checked: compS.val, disabled: !isOwn, onchange: e => compS.val = e.target.checked }), ' Complete day (Adaptive TDEE)'),
        h.small({ style: 'margin-left:auto' }, day)
      ),
      () => { const cur = rowsS.val; return cur.length ? G(8, ...cur.map(r => rowView(r))) : h.small({ class: 'pk-card' }, 'No items yet — add a verified USDA/EFSA food below.'); },
      isOwn ? Card('padding:8px;display:grid;gap:6px',
        h.small('Add Verified USDA / EFSA Food'),
        Row('gap:6px',
          h.input({ type: 'search', placeholder: 'Filter catalog…', style: 'width:120px', oninput: e => { addQ.val = e.target.value.toLowerCase(); const hit = foods.find(f => f.name.toLowerCase().includes(addQ.val)); if (hit) addSel.val = hit.id; } }),
          () => { const flt = addQ.val ? foods.filter(f => f.name.toLowerCase().includes(addQ.val) || f.id.includes(addQ.val)) : foods; return Sel(flt.map(f => [f.id, `${f.name} (${J(f.spec, {}).src || 'USDA'})`]), addSel.val, v => addSel.val = v, { style: 'flex:1;min-width:150px' }); },
          SBtn('+ Add Item', addVerified)
        )
      ) : null,
      () => {
        const t = totS.val;
        return Card(`padding:10px;display:grid;gap:6px;border-color:${t.algHits.length ? '#ef4444' : t.unresolved ? '#f59e0b' : 'var(--ac)'}`,
          t.algHits.length ? h.b({ style: 'color:#ef4444;font-size:12px' }, `⚠ Allergen Alert (Your Profile): ${t.algHits.join(', ')}`) : t.alg.length ? h.small({ style: 'color:#d97706' }, `Contains EU-14/FDA-9 flags: ${t.alg.join(', ')}`) : null,
          Row('justify-content:space-between;align-items:baseline',
            h.b(`Total: ${Math.round(t.tot.k)} kcal`),
            h.small(`P ${t.tot.p}g · C ${t.tot.c}g · F ${t.tot.f}g · Fib ${t.tot.fib}g${t.tot.na != null ? ` · Na ${t.tot.na}mg` : ''}`)
          ),
          t.unresolved ? h.small({ style: 'color:#ef4444' }, `${t.unresolved} unresolved item(s) — match or remove before logging.`) : h.small('All macros computed deterministically from canonical catalog IDs.'),
          Row('justify-content:flex-end;gap:8px',
            Btn('Cancel', closeClean),
            Btn('Confirm & Log Meal', commitMeal, { 'data-on': 'true', disabled: !isOwn || !t.items.length || t.unresolved > 0 })
          )
        );
      }
    ));
  };

  // Smart Alarm & Web Nightstand
  const clrRec = () => { if (recTmr) clearTimeout(recTmr), recTmr = null; };
  const stopAlAu = () => { alStop?.(); alStop = null; };
  const stopNS = () => {
    stopAlAu(); nClk?.(); nClk = null;
    if (motH) window.removeEventListener('devicemotion', motH), motH = null;
    nWake?.release?.().catch?.(() => {}); nWake = null; nHr = []; nMot = 0; nSnz = 0;
    if (nsS.val.on || nsS.val.ringing) nsS.val = { on: false, ringing: false, trigger: '', snoozes: 0, deadlineTs: 0, troughHr: null };
  };
  const fireAl = tr => {
    if (nsS.val.ringing) return;
    const e = slpS.val.alarmCtx.effective; nsS.val = { ...nsS.val, ringing: true, trigger: tr }; stopAlAu();
    alStop = audio?.ramp ? audio.ramp(440, e.rampS || 45) : (audio?.beep?.(440, 220), (id => () => clearInterval(id))(setInterval(() => audio?.beep?.(440, 220), 1500)));
  };
  const dismissAl = () => { const n = nsS.val; stopNS(); events.emit('native:action', { type: 'alarm:dismiss', ts: Date.now(), trigger: n.trigger || 'deadline', snoozes: n.snoozes }); };
  const snoozeAl = () => {
    const n = nsS.val, e = slpS.val.alarmCtx.effective;
    if (e.snooze === 'off' || (e.snooze === 'single5' && n.snoozes >= 1)) return;
    stopAlAu(); const sn = n.snoozes + 1; nSnz = Date.now() + 3e5; nsS.val = { ...n, ringing: false, snoozes: sn };
    events.emit('native:action', { type: 'alarm:snooze', ts: Date.now(), trigger: n.trigger, snoozes: sn }); ui.toast('Alarm snoozed 5m (anti-inertia cap)');
  };
  const startNS = async () => {
    if (!canOwn()) return;
    const e = slpS.val.alarmCtx.effective; stopNS();
    const dl = nextAlTs(e.deadlineMin, e.daysMask, e.skipDay);
    nWake = await wake?.().catch?.(() => null); nsS.val = { on: true, ringing: false, trigger: '', snoozes: 0, deadlineTs: dl, troughHr: null };
    if (e.windowMin > 0 && e.sensorMode !== 'strict' && typeof DeviceMotionEvent < 'u') {
      if (typeof DeviceMotionEvent.requestPermission === 'function') await DeviceMotionEvent.requestPermission().catch(() => {});
      let lm = null;
      motH = ev => {
        const a = ev.accelerationIncludingGravity || ev.acceleration; if (!a) return;
        const mg = Math.hypot(a.x || 0, a.y || 0, a.z || 0), n = nsS.val;
        if (lm != null && n.on && !n.ringing && Date.now() >= n.deadlineTs - e.windowMin * 6e4 && Date.now() < n.deadlineTs)
          Math.abs(mg - lm) > .65 ? ++nMot >= 6 && fireAl('arousal_motion') : (nMot = Math.max(0, nMot - .25));
        lm = mg;
      };
      window.addEventListener('devicemotion', motH);
    }
    nClk = clock(now => {
      const n = nsS.val; if (!n.on || n.ringing) return;
      if (nSnz && now >= nSnz) return nSnz = 0, fireAl('deadline');
      if (!nSnz && now >= n.deadlineTs) fireAl('deadline');
    });
  };

  // Flexible Scheduler & Recovery Decay
  const upsertSch = async r => {
    if (!canPlan()) return;
    const sp = typeof r.spec === 'string' ? r.spec : JS(r.spec || {});
    if (sched?.plan) await sched.plan({ id: r.id, day: r.day, start_m: r.start_m ?? null, dur_m: r.dur_m ?? 45, prio: r.prio ?? 2, kind: r.kind, tpl_id: r.tpl_id ?? null, spec: J(sp, {}) });
    else await ex('INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,?,?)', [r.id, r.day, r.kind, r.tpl_id ?? null, sp], ['schedule']);
  };
  const softResched = async (items, swap = false) => {
    if (!canPlan()) return;
    const td = iso(), tm = addD(td, 1);
    if (sched?.plan) {
      for (const it of items) await sched.plan({ ...it, day: tm, spec: { ...J(it.spec, {}), status: 'shifted', shiftedFrom: it.day } });
      if (swap) await sched.plan({ id: `rec_swap_${td}`, day: td, start_m: items[0]?.start_m ?? null, dur_m: 20, prio: 3, kind: 'recovery', tpl_id: null, spec: { title: 'Light Mobility / Recovery', status: 'planned', flex: { shiftD: 0 } } });
    } else if (sched?.rippleMissed) await sched.rippleMissed(td);
    else {
      const st = items.map(it => ['UPDATE schedule SET day=?,spec=? WHERE id=?', [tm, JS({ ...J(it.spec, {}), status: 'shifted', shiftedFrom: it.day }), it.id]]);
      if (swap) st.push(['INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,NULL,?)', [`rec_swap_${td}`, td, 'recovery', JS({ title: 'Light Mobility / Recovery', status: 'planned' })]]);
      if (st.length) await db.batch(st, ['schedule']);
    }
    rsDisDay = td; ui.toast(swap ? 'Swapped today to light recovery & shifted workouts' : 'Planned workouts shifted via Flexible Scheduler');
    await recompute(); loadCal();
  };
  const propHrv = (force = false) => {
    if (!canOwn()) return; const td = iso();
    if (lHrvDay === td || bioS.val.some(b => b.kind === 'hrv' && b.day === td)) return;
    const wm = state.sleepScs?.wakeM ?? 420, df = sDiff(nowM(), wm);
    if (!force && (df < 0 || df > 180)) return;
    lHrvDay = td;
    pJit({ id: 'morning_hrv', prio: 1, baseMin: nm(wm + 15), title: 'Morning HRV & Readiness', body: 'Capture a 60s HRV reading or quick readiness check-in to calibrate today.', ctxGate: s => !s.hrvTodayDone, action: { view: 'body-hrv' } });
  };
  const schedRecNudge = () => {
    if (!canOwn()) return; clrRec();
    const go = () => {
      if (!canOwn()) return; const td = iso();
      if (sessS.val.some(s => s.kind === 'recovery' && s.day === td) || bioS.val.some(b => b.kind === 'soreness' && b.day === td)) return;
      pJit({ id: 'recovery_check', prio: 2, baseMin: nm(nowM() + (state.phoneId ? 15 : 0)), scheduleOnly: !!state.phoneId, allowMuted: true, title: 'Cooldown & Soreness Check', body: 'Log worked-muscle soreness or run a brief decompression protocol.', ctxGate: s => !s.recTodayDone, action: { view: 'rec-hub' } });
    };
    state.phoneId ? go() : (recTmr = setTimeout(go, 9e5));
  };
  const evalRec = (tMs, ses, srs, sc) => {
    const mul = sc < 55 ? 1.25 : sc > 80 ? .88 : 1, out = {};
    for (const m of MUSCLES) {
      let fat = 0;
      for (const s of ses) {
        const dt = (tMs - s.ts) / 36e5; if (dt < 0 || dt > 96) continue;
        const met = J(s.metrics, {}), det = J(s.details, {});
        let st = met.hardSets?.[m] || 0;
        if (!st && s.kind === 'cardio' && /run|row/.test(s.sport || '') && /quads|hams|calves|glutes/.test(m)) st = Math.min(8, (s.dur_s || 0) / 600);
        if (!st && det.muscles?.includes(m)) st = 3;
        if (st > 0) fat += Math.min(70, st * 7.5) * .5 ** (dt / ((14 + Math.min(14, st * 1.1 + Math.max(0, (met.rpe ?? 7) - 5) * 1.4)) * mul));
      }
      const sr = srs.find(r => r.key === m);
      if (sr) { const dt = Math.max(0, (tMs - Date.parse(sr.day + 'T08:00:00Z')) / 36e5); if (dt <= 72) fat += (sr.val || 0) * 11 * .5 ** (dt / (20 * mul)); }
      out[m] = cl(Math.round(100 - fat), 0, 100);
    }
    return out;
  };

  // Unified Calendar Projection & Actions
  const tMuscles = (r, sp) => Array.isArray(sp.muscles) && sp.muscles.length ? sp.muscles.filter(m => MUSCLES.includes(m)) : r.kind === 'cardio' && /run|row/i.test(`${sp.sport || ''} ${sp.title || ''}`) ? split('quads hams calves glutes') : r.kind === 'strength' ? MUSCLES : [];
  const evalAdapt = (day, r, sp, pRec, dBio, td) => {
    if (!['cardio', 'strength'].includes(r.kind) || /^(done|skipped|shifted)$/.test(sp.status || '') || sp.adapted) return null;
    const rs = [];
    if (day === td) {
      const rd = rdS.val;
      if (rd.ctx.includes('illness')) rs.push('Illness logged');
      else if (rd.ctx.includes('injury')) rs.push('Injury context');
      else if (rd.score < 55) rs.push(`Low readiness (${rd.score})`);
    } else if (dBio.ctx.includes('illness') || dBio.ctx.includes('injury')) rs.push(dBio.ctx.includes('illness') ? 'Illness logged' : 'Injury context');
    if (pRec) { const lo = tMuscles(r, sp).filter(m => (pRec.map[m] ?? 100) < 50); if (lo.length) rs.push(`Low recovery: ${lo.slice(0, 2).join('/')}`); }
    return rs.length ? rs.join(' · ') : null;
  };
  const projCyc = (day, td) => {
    if (readProf().bio?.cycleTrack === false) return '';
    const ph = String(state.cyclePhase || ''); if (!ph && state.cycleDay == null && !state.cycleStart) return '';
    if (day === td && ph) return ph;
    const cd = state.cycleStart ? diffD(state.cycleStart, day) : Number.isFinite(+state.cycleDay) && +state.cycleDay > 0 ? (+state.cycleDay - 1) + diffD(td, day) : null;
    if (cd == null || diffD(td, day) < 0) return '';
    const m = ((cd % 28) + 28) % 28; return m >= 14 ? 'luteal (est)' : m < 5 ? 'menstrual (est)' : 'follicular (est)';
  };
  const mergeDays = (a, b, ses, sch, bio, sRec, soreR, sc) => {
    const td = iso(), days = [], mp = new Map(), tot = Math.max(0, diffD(a, b)) + 1;
    for (let i = 0; i < tot; i++) {
      const d = addD(a, i), rm = d >= td && diffD(td, d) <= 7 ? evalRec(Date.parse(d + 'T12:00:00Z'), sRec, soreR, sc) : null;
      const o = { day: d, done: [], plan: [], meals: [], loggedMeals: [], load: 0, hasPr: false, bio: { hrvMs: null, hrvDip: false, rhr: null, slpH: null, slpDip: false, readiness: null, ctx: [], factors: [], soreCount: 0, steps: null, kcalIn: null, planKcal: null, nutriAdh: null, fluidMl: null }, projRec: rm && { avg: Math.round(mean(Object.values(rm))), map: rm }, cycleLbl: projCyc(d, td), hasSpan: false, adaptCount: 0 };
      mp.set(d, o); days.push(o);
    }
    const hb = hrvS.val;
    for (const s of ses) {
      const c = mp.get(s.day); if (!c) continue;
      const met = J(s.metrics, {}), det = J(s.details, {}), load = Math.round(s.srpe ?? s.trimp ?? (s.dur_s || 0) / 60), pr = !!(met.pr || det.pr);
      c.done.push({ ...s, met, det, load, pr });
      if (/^(cardio|strength|kine)$/.test(s.kind)) c.load += load;
      if (pr) c.hasPr = true;
    }
    for (const r of sch) {
      const c = mp.get(r.day); if (!c) continue;
      const sp = J(r.spec, {});
      if (r.kind === 'meal') { c.meals.push({ ...r, sp }); if (sp.kcal > 0) c.bio.planKcal = (c.bio.planKcal || 0) + Math.round(sp.kcal); }
      else { c.plan.push({ ...r, sp }); if (/^(deload|taper|race)$/.test(r.kind)) c.hasSpan = true; }
    }
    for (const r of bio) {
      const c = mp.get(r.day); if (!c) continue;
      const m = J(r.meta, {}), b = c.bio;
      if (r.kind === 'hrv' && r.val != null && !m.rejected && (!hb.key || r.key === hb.key || b.hrvMs == null)) { b.hrvMs = Math.round(Math.exp(r.val)); if (hb.swc?.[0] && r.val < hb.swc[0]) b.hrvDip = true; }
      else if (r.kind === 'rhr' && r.val > 0) b.rhr = Math.round(r.val);
      else if (r.kind === 'sleep' && !m.nap && r.val > 0) { b.slpH = +(r.val / 60).toFixed(1); if (b.slpH < 6 || (m.latMin || 0) > 30) b.slpDip = true; }
      else if (r.kind === 'readiness') { b.readiness = r.val; b.ctx = Array.isArray(m.ctx) ? m.ctx : []; }
      else if (r.kind === 'factor') { const fk = String(m.key || r.key).split(':')[0]; if (!b.factors.includes(fk)) b.factors.push(fk); }
      else if (r.kind === 'soreness' && r.val > 0) b.soreCount++;
      else if (r.kind === 'steps' && r.val > 0) b.steps = Math.round(r.val);
      else if (r.kind === 'intake' && r.key === 'food' && r.val > 0) b.kcalIn = Math.round(r.val);
      else if (r.kind === 'intake' && r.key === 'fluid' && r.val > 0) b.fluidMl = Math.round(r.val);
      else if (r.kind === 'meal') c.loggedMeals.push({ key: r.key, kcal: Math.round(r.val || 0), ...m });
      else if (r.kind === 'nutrition') { if (r.key === 'plan' && r.val > 0) b.planKcal = Math.round(r.val); else if (r.key === 'logged' && r.val > 0 && b.kcalIn == null) b.kcalIn = Math.round(r.val); if (m.adherence != null) b.nutriAdh = Math.round(m.adherence); }
    }
    for (const c of days) {
      c.plan.sort((x, y) => (x.start_m ?? 9999) - (y.start_m ?? 9999) || (x.prio ?? 9) - (y.prio ?? 9));
      c.meals.sort((x, y) => (x.sp.timeMin ?? 9999) - (y.sp.timeMin ?? 9999));
      c.loggedMeals.sort((x, y) => (x.ts || 0) - (y.ts || 0));
      for (const p of c.plan) if (p.adaptReason = evalAdapt(c.day, p, p.sp, c.projRec, c.bio, td)) c.adaptCount++;
    }
    return days;
  };
  const loadCal = async () => {
    if (cBusy) return; cBusy = true;
    try {
      const r = calRng(cAnc.val, cLens.val); cRng.val = r;
      const [ses, sch, bio] = await Promise.all([
        q(`SELECT id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,src FROM sessions WHERE day BETWEEN ? AND ? AND kind!='ckpt' ORDER BY ts ASC`, [r.start, r.end]),
        q(`SELECT * FROM schedule WHERE day BETWEEN ? AND ? ORDER BY day ASC`, [r.start, r.end]),
        q(`SELECT day,kind,key,val,meta FROM daily_bio WHERE day BETWEEN ? AND ?`, [r.start, r.end])
      ]);
      cDays.val = mergeDays(r.start, r.end, ses, sch, bio, sessS.val, bioS.val.filter(b => b.kind === 'soreness' && b.day >= dOff(3)), rdS.val.score);
    } finally { cBusy = false; }
  };
  const moveSch = async (r, to) => {
    if (!canPlan() || !r || !to || r.day === to) return mvRow.val = null;
    const old = r.day, df = diffD(old, to), sp = r.sp || J(r.spec, {});
    await ex('UPDATE schedule SET day=?,spec=? WHERE id=?', [to, JS({ ...sp, status: sp.status === 'done' ? 'done' : 'planned', shiftedFrom: old }), r.id], ['schedule']);
    mvRow.val = null;
    if (sp.blockId && df) {
      const br = (await q(`SELECT * FROM schedule WHERE id!=? AND day>=? AND kind!='meal'`, [r.id, old])).filter(x => J(x.spec, {}).blockId === sp.blockId);
      shOff.val = br.length ? { title: sp.title || r.kind, delta: df, rows: br } : null;
    } else shOff.val = null;
    ui.toast(`Moved "${sp.title || r.kind}" to ${to}`); await recompute(); await loadCal();
  };
  const applyBlkShift = async o => {
    if (!canPlan() || !o?.rows?.length) return shOff.val = null;
    const st = o.rows.map(r => ['UPDATE schedule SET day=?,spec=? WHERE id=?', [addD(r.day, o.delta), JS({ ...J(r.spec, {}), shiftedFrom: r.day }), r.id]]);
    await db.batch(st, ['schedule']); shOff.val = null;
    ui.toast(`Shifted ${st.length} remaining block item(s) by ${o.delta > 0 ? '+' : ''}${o.delta}d`); await recompute(); await loadCal();
  };
  const adaptItem = async (r, m) => {
    if (!canPlan()) return; const sp = r.sp || J(r.spec, {});
    if (m === 'scale') { await upSch({ ...sp, loadMul: .75, adapted: true }, r.id); ui.toast(`Scaled "${sp.title || r.kind}" to 75% load`); }
    else if (m === 'swap') {
      const nd = addD(r.day, 1); await moveSch(r, nd);
      await upsertSch({ id: `adapt_${r.day}_${r.id}`, day: r.day, start_m: r.start_m ?? null, dur_m: 20, prio: 3, kind: 'recovery', tpl_id: null, spec: { title: 'Mobility / Recovery (Adapted)', status: 'planned', adaptedFrom: r.id } });
      ui.toast(`Swapped to recovery & pushed "${sp.title || r.kind}" to ${nd}`);
    }
    await recompute(); await loadCal();
  };
  const reconcileSch = async d => {
    if (!canPlan() || !d?.id || d.deleted || d.updated) return;
    let { day, kind } = d;
    if (!day || !kind) { const s = (await q('SELECT day,kind FROM sessions WHERE id=?', [d.id]))[0]; if (!s) return; day ||= s.day; kind ||= s.kind; }
    let hit = d.sched_id ? (await q('SELECT * FROM schedule WHERE id=?', [d.sched_id]))[0]
      : /^(cardio|strength|kine|recovery)$/.test(kind)
        ? (await q('SELECT * FROM schedule WHERE day=? AND kind=?', [day, kind])).sort((a, b) => (a.start_m ?? 9999) - (b.start_m ?? 9999) || (a.prio ?? 9) - (b.prio ?? 9)).find(r => /^(|planned|shifted)$/.test(J(r.spec, {}).status || ''))
        : null;
    if (!hit) return;
    const sp = J(hit.spec, {}); if (sp.status === 'done' && sp.sessionId === d.id) return;
    await upSch({ ...sp, status: 'done', sessionId: d.id }, hit.id);
  };
  const exportIcs = async (inc = true) => {
    const r = cRng.val, rows = await q(`SELECT * FROM schedule WHERE day BETWEEN ? AND ? AND kind!='meal' ORDER BY day ASC`, [r.start, r.end]);
    const done = inc ? await q(`SELECT id,day,kind,sport,dur_s,srpe,trimp FROM sessions WHERE day BETWEEN ? AND ? AND kind!='ckpt' ORDER BY ts ASC`, [r.start, r.end]) : [];
    const ds = d => d.replace(/-/g, ''), st = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    const ev = (id, day, sum, desc) => ['BEGIN:VEVENT', `UID:${id}@pocket-hub`, `DTSTAMP:${st}`, `DTSTART;VALUE=DATE:${ds(day)}`, `DTEND;VALUE=DATE:${ds(addD(day, 1))}`, `SUMMARY:${icsEsc(sum)}`, `DESCRIPTION:${icsEsc(desc)}`, 'END:VEVENT'];
    const ls = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Zero-Cloud Pocket Hub//Calendar//EN', 'CALSCALE:GREGORIAN',
      ...rows.flatMap(x => { const sp = J(x.spec, {}); return ev(x.id, x.day, `${sp.status === 'done' ? '[Done] ' : ''}${sp.title || x.kind.toUpperCase()}`, `Kind: ${x.kind}${sp.loadEst ? ` | Est Load: ${sp.loadEst} AU` : ''}${sp.loadMul ? ` | Scale: ${Math.round(sp.loadMul * 100)}%` : ''}`); }),
      ...done.flatMap(s => ev(s.id, s.day, `[Completed] ${s.sport || s.kind} (${Math.round((s.dur_s || 0) / 60)}m)`, `Load: ${Math.round(s.srpe ?? s.trimp ?? 0)} AU`)),
      'END:VCALENDAR'];
    const a = document.createElement('a'), u = URL.createObjectURL(new Blob([ls.join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' }));
    a.href = u; a.download = `pocket-calendar-${r.start}_${r.end}.ics`; a.click(); setTimeout(() => URL.revokeObjectURL(u), 5e3);
    ui.toast(`Exported ${rows.length + done.length} event(s) (.ics)`);
  };

  // Core Systemic Recompute Pass
  const recompute = async () => {
    if (busy) return; busy = true;
    try {
      const td = iso(), c60 = dOff(60), mS = dOff(3), mE = addD(td, 3);
      const [bio, sess, cfgs, schW] = await Promise.all([
        q('SELECT day,kind,key,val,meta,prio FROM daily_bio WHERE day>=? ORDER BY day ASC', [c60]),
        q(`SELECT id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,src FROM sessions WHERE ts>=? AND kind!='ckpt' ORDER BY ts DESC`, [Date.now() - 62 * D]),
        q(`SELECT k,v FROM kv_cfg WHERE k IN ('price_quote','paywall_snooze','energy_cfg','nutri_cfg')`),
        q('SELECT * FROM schedule WHERE day BETWEEN ? AND ? ORDER BY day ASC', [dOff(7), mE])
      ]);
      bioS.val = bio; sessS.val = sess;
      const meal7 = schW.filter(r => r.kind === 'meal'), schMini = schW.filter(r => r.day >= mS && r.day <= mE);
      const schTd = schMini.filter(r => r.kind !== 'meal' && r.day === td).sort((a, b) => (a.start_m ?? 9999) - (b.start_m ?? 9999));
      const cm = Object.fromEntries(cfgs.map(c => [c.k, c.v]));
      quoteS.val = J(cm.price_quote, null); pwSnooze.val = +(cm.paywall_snooze || 0);
      nutriS.val = { ...DEF_NUTRI, ...J(cm.nutri_cfg, {}) };
      const allMeals = bio.filter(b => b.kind === 'meal').map(r => ({ day: r.day, key: r.key, kcal: Math.round(r.val || 0), ...J(r.meta, {}) }));
      mealTdS.val = allMeals.filter(m => m.day === td).sort((a, b) => (a.ts || 0) - (b.ts || 0));

      const prof = profS.val = readProf(), pG = prof.goals || {}, pP = prof.privacy || {}, pB = prof.bio || {};
      repMute = !!pP.reportMute;
      const wTgt = pG.wakeTargetMin != null ? nm(pG.wakeTargetMin) : null, slpMin = +pG.sleepMin || 480, wdMin = +pG.windDownMin || 45;
      const mAl = { ...DEF_AL, ...(pG.alarm || {}) }, eWk = wTgt ?? (mAl.enabled ? mAl.deadlineMin : 420);
      const eWd = pG.windMin != null ? nm(pG.windMin) : nm(eWk - slpMin - wdMin);
      const sPr = { mask: +pG.sleepMask || 0, rem: !!pG.sleepRem, wake: fM(eWk), wakeTargetMin: wTgt, sleepMin: slpMin, wind: fM(eWd), windDownMin: wdMin, alarm: mAl };
      const stCfg = { target: +pG.steps || 8000, showStreak: pG.streak !== false };
      const d60 = Array.from({ length: 60 }, (_, i) => dOff(59 - i)), isOwn = canOwn();

      // HRV strictly partitioned by metric:method
      const hAll = bio.filter(b => b.kind === 'hrv');
      state.hrvTodayDone = hAll.some(b => b.day === td);
      state.recTodayDone = sess.some(s => s.kind === 'recovery' && s.day === td) || bio.some(b => b.kind === 'soreness' && b.day === td);
      const byK = new Map();
      for (const r of hAll) (byK.get(r.key) || byK.set(r.key, []).get(r.key)).push({ ...r, meta: J(r.meta, {}) });
      const ks = [...byK.keys()];
      if (!hrvK.val || !byK.has(hrvK.val)) hrvK.val = ks.sort((a, b) => byK.get(b).length - byK.get(a).length)[0] || '';
      const part = byK.get(hrvK.val) || [], vHrv = part.filter(r => r.val != null && !r.meta.rejected);
      const rej = part.filter(r => r.meta.rejected || (r.meta.sqi != null && r.meta.sqi < 80)).slice(-5);
      const nD = new Set(vHrv.map(r => r.day)).size, v60 = vHrv.map(r => r.val), m60 = mean(v60), sd60 = sd(v60);
      const v7 = vHrv.filter(r => r.day >= dOff(6)).map(r => r.val), m7 = mean(v7);
      const hObj = { key: hrvK.val, keys: ks, days: vHrv, m7: +m7.toFixed(3), cv7: m7 ? +(sd(v7) / m7 * 100).toFixed(1) : 0, m60: +m60.toFixed(3), sd60: +sd60.toFixed(3), swc: [+(m60 - .5 * sd60).toFixed(3), +(m60 + .5 * sd60).toFixed(3)], calibrated: nD >= 14, count: nD, rejected: rej };
      state.hrvReadiness = hrvS.val = hObj; events.emit('hrv:baseline-updated', hObj);

      // Sleep SCS, circular bedM/wakeM, social jetlag & auto-tagging late workouts / heavy dinners
      const slps = bio.filter(b => b.kind === 'sleep').map(r => ({ ...r, meta: J(r.meta, {}) }));
      const mSlp = slps.filter(r => !r.meta.nap && r.val >= 240), s14 = mSlp.filter(r => r.day >= dOff(13)), s7 = mSlp.filter(r => r.day >= dOff(6));
      const mids = s14.filter(r => r.meta.bedMin != null && r.meta.wakeMin != null).map(r => ({ day: r.day, mid: (r.meta.bedMin + ((r.meta.wakeMin - r.meta.bedMin + 1440) % 1440) / 2) % 1440, wknd: [0, 6].includes(dow(r.day)) }));
      const scs = mids.length >= 2 ? Math.round(circ(mids.map(x => x.mid)).R * 100) : 0;
      const wdM = mids.filter(x => !x.wknd).map(x => x.mid), weM = mids.filter(x => x.wknd).map(x => x.mid);
      const jl = wdM.length && weM.length ? Math.round(cDiff(circ(wdM).mid, circ(weM).mid)) : 0;
      const bm14 = s14.map(r => r.meta.bedMin).filter(v => v != null), wm14 = s14.map(r => r.meta.wakeMin).filter(v => v != null);
      const aBed = nm(bm14.length ? circ(bm14).mid : toM(sPr.wind) + sPr.windDownMin), aWk = nm(wm14.length ? circ(wm14).mid : eWk);
      const bm7 = s7.map(r => r.meta.bedMin).filter(v => v != null), wm7 = s7.map(r => r.meta.wakeMin).filter(v => v != null);
      const bedM = nm(bm7.length ? circ(bm7).mid : aBed), wakeM = nm(wm7.length ? circ(wm7).mid : aWk);
      state.sleepWindow = [bedM, wakeM];
      const avgH = s7.length ? +(mean(s7.map(r => r.val)) / 60).toFixed(1) : 0, avgLat = s7.length ? Math.round(mean(s7.map(r => r.meta.latMin || 0))) : 0;
      const facs = bio.filter(b => b.kind === 'factor');
      state.sleepScs = { scs, socialJetlagMin: jl, avgH, avgLat, bedM, wakeM };
      if (isOwn) {
        const ls = [];
        for (const sl of slps.slice(-7)) {
          if (sl.meta.bedMin == null) continue;
          const bTs = Date.parse(sl.day + 'T00:00:00Z') + (sl.meta.bedMin > 720 ? sl.meta.bedMin - 1440 : sl.meta.bedMin) * 6e4;
          const tag = (k, diff, meta) => {
            if (diff < 0 || diff > 108e5) return;
            const oh = -(diff / 36e5).toFixed(1), fk = `${k}:${oh}`;
            if (!facs.some(f => f.day === sl.day && f.key === fk))
              ls.push([`INSERT OR IGNORE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'factor',?,1,?,3)`, [sl.day, fk, JS({ off_h: +oh, ...meta, auto: true })]]);
          };
          for (const s of sess) tag('late_train', bTs - (s.ts + (s.dur_s || 0) * 1e3), { sid: s.id });
          for (const ml of meal7) {
            const sp = J(ml.spec, {}), kc = +sp.kcal || 0;
            if (kc >= 600 && sp.timeMin != null) tag('heavy_meal', bTs - (Date.parse(ml.day + 'T00:00:00Z') + nm(sp.timeMin) * 6e4), { key: 'meal', mid: ml.id, kcal: Math.round(kc) });
          }
          for (const lm of allMeals.filter(m => m.day >= dOff(7))) {
            if (lm.kcal >= 600 && lm.ts > 0) tag('heavy_meal', bTs - lm.ts, { key: 'meal', mid: lm.key, kcal: lm.kcal });
          }
        }
        if (ls.length) db.batch(ls, ['daily_bio']).catch(() => {});
      }

      // 3-Tier Cross-Modality Load & 60d Z-Scores
      const ldM = new Map(), mnM = new Map();
      for (const s of sess) {
        if (!/^(cardio|strength|kine)$/.test(s.kind)) continue;
        ldM.set(s.day, (ldM.get(s.day) || 0) + (s.srpe ?? s.trimp ?? (s.dur_s || 0) / 60));
        mnM.set(s.day, (mnM.get(s.day) || 0) + (s.dur_s || 0) / 60);
      }
      let ew7 = 0, ew28 = 0, wkL = 0, who = 0, actD = 0;
      const l60 = d60.map(d => ldM.get(d) || 0), mL = mean(l60), sdL = sd(l60) || 1;
      const z60 = l60.map((v, i) => {
        ew7 += (2 / 8) * (v - ew7); ew28 += (2 / 29) * (v - ew28);
        if (i >= 53) { wkL += v; who += mnM.get(d60[i]) || 0; if (v > 0) actD++; }
        return +((v - mL) / sdL).toFixed(2);
      });
      const ratio = ew28 > .5 ? +(ew7 / ew28).toFixed(2) : 1;
      const hMap = new Map(vHrv.map(r => [r.day, r.val])), rMap = new Map(bio.filter(b => b.kind === 'rhr' && b.val > 0).map(r => [r.day, r.val]));
      const slMap = new Map(mSlp.map(r => [r.day, r.val / 60])), rdMap = new Map(bio.filter(b => b.kind === 'readiness').map(r => [r.day, { val: r.val, meta: J(r.meta, {}) }]));
      const ledger = d60.slice(-14).reverse().map(d => ({ day: d, load: Math.round(ldM.get(d) || 0), hrv: hMap.has(d) ? Math.exp(hMap.get(d)).toFixed(0) : '—', rhr: rMap.get(d) ?? '—', slp: slMap.has(d) ? slMap.get(d).toFixed(1) : '—' }));
      state.cardioLoad = ldS.val = { wkLoad: Math.round(wkL), whoMin: Math.round(who), ew7: +ew7.toFixed(1), ew28: +ew28.toFixed(1), ratio, activeDays: actD, z60, ledger };

      // Body 7d Median & Energy/Macro/Hydration + Nutrition Adherence
      const bRows = bio.filter(b => b.kind === 'body' && b.val > 0).map(r => ({ ...r, meta: J(r.meta, {}) }));
      const med7 = bRows.map((r, i) => ({ day: r.day, raw: r.val, m: med(bRows.slice(Math.max(0, i - 6), i + 1).map(x => x.val)) }));
      const latB = bRows[bRows.length - 1] || null;
      bodyS.val = { list: [...bRows].reverse().slice(0, 14), med7: med7.slice(-30), latest: latB };

      const stEC = J(cm.energy_cfg, {});
      const eCfg = { ...DEF_E, sex: pB.sex === 'f' ? 'f' : stEC.sex || 'm', age: +pB.age || stEC.age || 32, hCm: +pB.hCm || stEC.hCm || 175, ...stEC, phaseStart: stEC.phaseStart || td };
      const latBf = [...bRows].reverse().find(r => r.meta?.bf > 0), curW = latB ? med7[med7.length - 1]?.m || latB.val : +pB.kg || 75;
      const curBf = latBf?.meta?.bf ?? null, curBfSrc = latBf?.meta?.bfSrc || 'MANUAL';
      state.bodyMed7Kg = +curW.toFixed(1);

      const foods = bio.filter(b => b.kind === 'intake' && b.key === 'food').map(r => ({ ...r, meta: J(r.meta, {}) }));
      const fluids = bio.filter(b => b.kind === 'intake' && b.key === 'fluid').map(r => ({ ...r, meta: J(r.meta, {}) }));
      const nutris = bio.filter(b => b.kind === 'nutrition').map(r => ({ ...r, meta: J(r.meta, {}) }));
      const nPlan = new Map(nutris.filter(r => r.key === 'plan').map(r => [r.day, r])), nLog = new Map(nutris.filter(r => r.key === 'logged').map(r => [r.day, r]));
      const fMap = new Map(foods.map(r => [r.day, r])), mFoods = [...foods];
      for (const [d, nr] of nLog) if (!fMap.has(d) && nr.val > 0) mFoods.push({ ...nr, meta: { is_complete_day: nr.meta.is_complete_day ?? true, ...nr.meta } });
      const tdF = fMap.get(td), tdNL = nLog.get(td), tdFl = fluids.find(r => r.day === td);

      const actTd = schTd.filter(r => J(r.spec, {}).status !== 'skipped' && /^(cardio|strength|kine)$/.test(r.kind));
      const sHrs = actTd.reduce((s, r) => s + ((+r.dur_m || +J(r.spec, {}).durM || 45) / 60), 0);
      const hiTh = Math.max(300, ew28 * 1.15), hiTd = (ldM.get(td) || 0) >= hiTh || actTd.some(r => r.kind === 'cardio' || r.kind === 'strength');
      const hiWk = d60.slice(-7).filter(d => (ldM.get(d) || 0) >= hiTh).length || 2;
      const tgt = calcEnergy(eCfg, curW, curBf, curBfSrc, sHrs, hiTd, hiWk, tdFl?.meta && { tempC: tdFl.meta.tempC, rhPct: tdFl.meta.rhPct });

      const adhs = [];
      for (const d of d60.slice(-7)) {
        const nl = nLog.get(d), np = nPlan.get(d), fd = fMap.get(d);
        if (nl?.meta?.adherence != null) { adhs.push(cl(+nl.meta.adherence, 0, 100)); continue; }
        const ac = fd?.val > 0 ? fd.val : nl?.val > 0 ? nl.val : 0, tg = np?.val > 0 ? np.val : tgt.kcal;
        if (ac > 0 && tg > 0) adhs.push(Math.round(cl(100 - Math.abs(ac - tg) / tg * 100, 0, 100)));
      }
      const wkAdh = adhs.length ? Math.round(mean(adhs)) : null, pTdR = nPlan.get(td), pTd = pTdR ? { kcal: Math.round(pTdR.val || 0), ...pTdR.meta } : null;
      const evCfg = { ...eCfg, tdee: eCfg.tdee > 0 ? eCfg.tdee : tgt.bootTdee }, adObj = evalAdaptTdee(evCfg, mFoods, bRows, td);
      state.energyTarget = { ...tgt, wKg: +curW.toFixed(1), bfPct: curBf, bfSrc: curBfSrc, wkAdherence: wkAdh, planToday: pTd, adaptive: adObj, goal: eCfg.goal, tdeeMode: eCfg.tdeeMode };
      enS.val = {
        cfg: evCfg, target: tgt, planToday: pTd, wkAdherence: wkAdh, adaptive: adObj, wKg: +curW.toFixed(1), bfPct: curBf, bfSrc: curBfSrc,
        todayFood: tdF ? { kcal: Math.round(tdF.val || 0), ...tdF.meta } : tdNL ? { kcal: Math.round(tdNL.val || 0), p: tdNL.meta.p || 0, f: tdNL.meta.f || 0, c: tdNL.meta.c || 0, fiber: tdNL.meta.fib ?? tdNL.meta.fiber ?? 0, is_complete_day: !!tdNL.meta.is_complete_day } : { kcal: 0, p: 0, f: 0, c: 0, fiber: 0, is_complete_day: false },
        todayFluid: tdFl ? { ml: Math.round(tdFl.val || 0), tempC: tdFl.meta.tempC ?? null, rhPct: tdFl.meta.rhPct ?? null } : { ml: 0, tempC: null, rhPct: null }
      };

      // 5-Signal Readiness & Soft Reschedule
      const lut = pB.cycleTrack !== false && /luteal/i.test(String(state.cyclePhase || ''));
      const tdRd = rdMap.get(td), cFl = tdRd?.meta?.ctx || [], rVals = [...rMap.values()], r7 = mean(d60.slice(-7).map(d => rMap.get(d)).filter(Boolean));
      const sgH = Math.max(4, sPr.sleepMin / 60), sigs = [];
      if (v7.length && sd60 > 0) sigs.push([.32, cl(75 + ((m7 - m60) / sd60 + (lut ? .35 : 0) - (r7 && rVals.length >= 7 ? ((r7 - mean(rVals)) / (sd(rVals) || 2)) * .5 : 0)) * 15, 20, 100)]);
      if (avgH > 0 || scs > 0) sigs.push([.24, cl((avgH ? Math.min(100, avgH / (sgH * .9375) * 85) : 75) * .6 + (scs || 75) * .4, 20, 100)]);
      if (ew28 > 0) sigs.push([.22, cl(88 - Math.abs(ratio - 1.05) * 35, 30, 100)]);
      if (tdRd?.val != null) sigs.push([.22, tdRd.val * 20]);
      const wSum = sigs.reduce((a, [w]) => a + w, 0);
      let sc = wSum ? Math.round(sigs.reduce((a, [w, v]) => a + w * v, 0) / wSum) : 75;
      let txt = sc >= 80 ? 'Primed for quality or progressive load' : sc >= 60 ? 'Steady — train as planned' : 'Elevated fatigue — favor aerobic/mobility';
      if (cFl.includes('illness')) sc = Math.min(sc, 35), txt = 'Illness logged — prioritize rest & hydration';
      else if (cFl.includes('injury')) sc = Math.min(sc, 55), txt = 'Injury context active — train around limitations';
      else if (cFl.includes('race')) txt = 'Race-day focus — fatigue alerts muted';
      else if (cFl.includes('taper')) txt = 'Taper phase — keep sharpness, lower volume';
      else if (cFl.includes('travel')) txt = 'Travel logged — prioritize sleep consistency';

      const plTd = schTd.filter(r => !/^(done|shifted|skipped)$/.test(J(r.spec, {}).status || '') && /^(cardio|strength|kine)$/.test(r.kind));
      const rsOff = (sc < 55 || cFl.includes('illness') || cFl.includes('injury')) && plTd.length && rsDisDay !== td
        ? { reason: cFl.includes('illness') ? 'Illness logged' : cFl.includes('injury') ? 'Injury context active' : `Low readiness (${sc}/100)`, items: plTd } : null;
      const rSig = rsOff && canPlan() ? `${td}:${rsOff.reason}:${plTd.map(x => x.id).join(',')}` : '';
      if (rSig && rSig !== lRsSig) lRsSig = rSig, ui.toast(`${rsOff.reason} — ${plTd.length} planned workout(s) can be shifted`);
      state.dailyReadiness = rdS.val = { score: sc, tier: sc >= 80 ? 'high' : sc >= 60 ? 'steady' : 'low', text: txt, ctx: cFl, subj: tdRd?.val ?? null, lutealAdj: lut, reschedOffer: rsOff, wkAdherence: wkAdh };

      // Smart Alarms, Wake-Window Policy & JITAI Circadian Proposals
      const al = sPr.alarm, sLock = cFl.includes('race') || cFl.includes('travel');
      const eAl = { ...al, windowMin: sLock || al.sensorMode === 'strict' ? 0 : cl(+al.windowMin || 0, 0, 45), snooze: sLock ? 'off' : al.snooze, sensorMode: sLock ? 'strict' : al.sensorMode };
      const sdA = wm14.length >= 2 ? sDiff(al.deadlineMin, aWk) : 0, drM = Math.round(Math.abs(sdA)), mSh = al.maxJetlagShiftMin || 45;
      const brM = drM > mSh ? nm(aWk + Math.sign(sdA) * Math.min(Math.round(drM / 2), mSh)) : null;
      const recOff = !!(al.enabled && (cFl.includes('illness') || (avgH > 0 && avgH < Math.max(5.5, sgH - 2))));
      const aWind = fM(al.deadlineMin - sPr.sleepMin - sPr.windDownMin);
      slpS.val = { list: [...slps].reverse().slice(0, 21), scs, jetlag: jl, avgH, avgLat, factors: facs, prefs: sPr, alarmCtx: { effective: eAl, strictLock: sLock, bridgeMin: brM, driftMin: drM, recoveryOffer: recOff, autoWind: aWind } };
      state.alarmPolicy = eAl;

      if (isOwn) {
        const aSig = JS({ ...eAl, phone: !!state.phoneId });
        if (aSig !== lAlSig) lAlSig = aSig, mN('alarmSync', [eAl]);
        const wT = al.enabled ? aWind : sPr.wind, rmSig = sPr.rem ? `${wT}|${sPr.wake}|${sPr.sleepMin}` : 'off';
        if (rmSig !== lRmSig) {
          lRmSig = rmSig;
          if (!sPr.rem) mN('cancel', [['jitai:sleep_wind', 'jitai:sleep_wake']]);
          else {
            pJit({ id: 'sleep_wind', prio: 2, baseMin: toM(wT), scheduleOnly: true, allowMuted: true, title: 'Wind-Down Reminder', body: `Dim screens and cool room before Quiet Hours (${fM(bedM)}).`, action: { view: 'sleep-suite' } });
            pJit({ id: 'sleep_wake', prio: 1, baseMin: toM(sPr.wake), scheduleOnly: true, allowMuted: true, bypassQuiet: true, title: 'Consistent Wake Anchor', body: `Target wake ${sPr.wake} to anchor Sleep Consistency.`, action: { view: 'sleep-suite' } });
          }
        }
        if (jl > 45 && lJlDay !== td) {
          lJlDay = td;
          pJit({ id: 'sleep_jetlag', prio: 2, baseMin: nm(bedM - 90), allowMuted: true, title: `Social Jetlag (${jl}m)`, body: `Anchor wake time within 30m of weekdays and aim for bed near ${fM(bedM)}.`, ctxGate: () => slpS.val.jetlag > 45, action: { view: 'sleep-suite' } });
        }
      }

      // AR(1) Prewhitened + BH-FDR Insights (n >= 28)
      const diag = []; let nMax = 0;
      for (const [lbl, mp] of [['HRV (lnRMSSD)', hMap], ['Resting HR', rMap], ['Sleep Duration', slMap], ['Subjective Feel', new Map([...rdMap].map(([k, v]) => [k, v.val]))]]) {
        const xs = [], ys = [];
        for (let i = 0; i < 59; i++) { const y = mp.get(d60[i + 1]); if (y != null) xs.push(ldM.get(d60[i]) || 0), ys.push(y); }
        nMax = Math.max(nMax, xs.length);
        if (xs.length >= 28) { const r = corrAr1(xs, ys); if (r) diag.push({ label: lbl, ...r }); }
      }
      diag.sort((a, b) => a.p - b.p);
      const mT = diag.length;
      for (let i = 0; i < mT; i++) diag[i].q = Math.min(1, diag[i].p * mT / (i + 1));
      for (let i = mT - 2; i >= 0; i--) diag[i].q = Math.min(diag[i].q, diag[i + 1].q);
      diag.forEach(d => d.q = +d.q.toFixed(4));
      const sigT = diag.filter(d => d.q <= .1).map(d => `Higher training load correlates ${d.r > 0 ? 'positively' : 'negatively'} with next-day ${d.label} (r=${d.r}, FDR q=${d.q}).`);
      state.loadInsights = insS.val = { ready: mT > 0, nMax, sigCount: sigT.length, takeaways: sigT.length ? sigT : [mT ? 'No statistically robust load-to-biometric lag (q <= 0.10) yet.' : `Need 28+ paired days (${nMax}/28 collected).`], diag };

      // Steps & Adaptive Refresh Proposals
      const stMap = new Map(bio.filter(b => b.kind === 'steps').map(r => [r.day, r.val]));
      let stk = 0; for (let i = 0; i < 60; i++) { if ((stMap.get(dOff(i)) || 0) >= stCfg.target) stk++; else if (i > 0) break; }
      stpS.val = { today: Math.round(stMap.get(td) || 0), target: stCfg.target, showStreak: stCfg.showStreak, streak: stk, hist: d60.slice(-14).reverse().map(d => ({ day: d, steps: Math.round(stMap.get(d) || 0) })) };

      if (isOwn) {
        const r14 = d60.slice(-14).map(d => rMap.get(d)).filter(v => v > 0);
        if (r14.length >= 7 && prof.hr?.rhr != null) { const m = Math.round(med(r14)); if (Math.abs(m - prof.hr.rhr) >= 4) proposeProf('hr.rhr', m, `14-day median resting HR shifted to ${m} bpm (profile: ${prof.hr.rhr} bpm). Update baseline?`, 2); }
        const b7 = bRows.filter(r => r.day >= dOff(6)).map(r => r.val);
        if (b7.length && pB.kg > 0) { const ck = +pB.kg, mw = +(b7.length >= 2 ? med(b7) : med7[med7.length - 1].m).toFixed(1), dk = Math.abs(mw - ck); if (dk >= 2 || dk / ck >= .03) proposeProf('bio.kg', mw, `7-day median weight is ${mw} kg (profile: ${ck} kg). Sync for DOTS/Wilks & kcal?`, 2); }
        const st28 = d60.slice(-28).map(d => stMap.get(d)).filter(v => v > 0);
        if (st28.length >= 14 && stCfg.target > 0) { const sm = med(st28); if (sm > stCfg.target * 1.25 || sm < stCfg.target * .65) { const sg = Math.max(2000, Math.round(sm / 500) * 500); if (sg !== stCfg.target) proposeProf('goals.steps', sg, `28-day median is ${Math.round(sm).toLocaleString()} steps (${Math.round(sm / stCfg.target * 100)}% of goal). Recalibrate target?`, 3); } }
        const w28 = mSlp.filter(r => r.day >= dOff(27) && r.meta.wakeMin != null).map(r => r.meta.wakeMin);
        if (w28.length >= 10 && wTgt != null) { const wm = nm(circ(w28).mid), wd = Math.round(cDiff(wm, wTgt)); if (wd > 45) proposeProf('goals.wakeTargetMin', nm(Math.round(wm / 15) * 15), `28-day wake time averages ${fM(wm)} (${wd}m from ${fM(wTgt)}). Update wake target?`, 3); }
      }

      // 12-Muscle Decay & 7d Mini-Strip
      const soreR = bio.filter(b => b.kind === 'soreness' && b.day >= dOff(3));
      const soreTd = Object.fromEntries(soreR.filter(r => r.day === td).map(r => [r.key, { sev: r.val || 0, sets: J(r.meta, {}).sets || 0 }]));
      for (const s of sess.filter(x => x.day === td)) for (const [m, c] of Object.entries(J(s.metrics, {}).hardSets || {})) soreTd[m] = { sev: soreTd[m]?.sev || 0, sets: Math.max(soreTd[m]?.sets || 0, c) };
      const nowR = evalRec(Date.now(), sess, soreR, sc);
      state.muscleReadiness = nowR;
      musS.val = { now: nowR, cal7: Array.from({ length: 7 }, (_, i) => { const t = Date.now() + i * D, rc = evalRec(t, sess, soreR, sc); return { day: iso(t), avg: Math.round(mean(Object.values(rc))), low: MUSCLES.filter(m => rc[m] < 65) }; }), sore: soreTd, latestSess: sess[0] || null };
      mDays.val = mergeDays(mS, mE, sess.filter(s => s.day >= mS && s.day <= mE), schMini, bio.filter(b => b.day >= mS && b.day <= mE), sess, soreR, sc);
    } finally { busy = false; }
  };

  // Post-Workout Report Sheet
  const openRep = async id => {
    const s = (id ? await q('SELECT * FROM sessions WHERE id=?', [id]) : sessS.val.slice(0, 1))[0]; if (!s) return;
    const pv = (await q('SELECT * FROM sessions WHERE kind=? AND sport=? AND ts<? ORDER BY ts DESC LIMIT 1', [s.kind, s.sport, s.ts]))[0];
    const m = J(s.metrics, {}), pm = pv && J(pv.metrics, {}), zs = m.zones || [], zS = zs.reduce((a, b) => a + b, 0);
    const kc = m.kcal ?? Math.round((s.dur_s || 0) / 60 * (s.kind === 'cardio' ? 9 : 6)), ld = Math.round(s.srpe ?? s.trimp ?? 0), pL = pv ? Math.round(pv.srpe ?? pv.trimp ?? 0) : null;
    ui.sheet(G(10,
      h.h3({ style: 'margin:0' }, `Post-Workout Report · ${s.sport || s.kind}`),
      h.div({ style: 'display:grid;grid-template-columns:repeat(3,1fr);gap:6px' },
        Card('', h.small('Duration'), h.div(h.b(`${Math.round((s.dur_s || 0) / 60)}m`), pv ? h.small(` (${Math.round((s.dur_s - pv.dur_s) / 60)}m)`) : '')),
        Card('', h.small('Load / kcal'), h.div(h.b(`${ld} AU`), h.small(` · ~${kc}kcal`), pL != null ? h.small(` (${ld - pL >= 0 ? '+' : ''}${ld - pL})`) : '')),
        Card('', h.small(m.volLoad ? 'Volume' : 'Distance'), h.div(h.b(m.volLoad ? `${m.volLoad} kg` : m.distM ? `${(m.distM / 1e3).toFixed(2)}km` : '—'), pm && ((m.volLoad && m.volLoad > (pm.volLoad || 0)) || (m.distM && m.distM > (pm.distM || 0))) ? h.small({ style: 'color:#10b981' }, ' PR↑') : ''))
      ),
      zS > 0 ? h.div(h.small('5-Zone HR Distribution'), h.div({ style: 'display:flex;height:14px;border-radius:6px;overflow:hidden;margin-top:4px' }, ...zs.map((v, i) => h.div({ style: `width:${(v / zS * 100).toFixed(1)}%;background:#${split('94a3b8 3b82f6 10b981 f59e0b ef4444')[i]}`, title: `Z${i + 1}: ${Math.round(v / 60)}m` })))) : null,
      canOwn() ? h.label(h.input({ type: 'checkbox', checked: repMute, onchange: async e => { if (!canOwn()) return; repMute = e.target.checked; await patchProf({ 'privacy.reportMute': repMute }); } }), ' Mute auto-open report sheets') : null
    ));
  };

  // Unified Day-Inspector Sheet
  const openDay = async day => {
    const [ses, sch, bio, cat] = await Promise.all([
      q(`SELECT id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,src FROM sessions WHERE day=? AND kind!='ckpt' ORDER BY ts ASC`, [day]),
      q('SELECT * FROM schedule WHERE day=?', [day]), q('SELECT day,kind,key,val,meta FROM daily_bio WHERE day=?', [day]),
      canPlan() ? q(`SELECT id,kind,name,muscles,spec FROM catalog WHERE kind IN ('interval','tpl','kine') LIMIT 100`) : Promise.resolve([])
    ]);
    const c = mergeDays(day, day, ses, sch, bio, sessS.val, bioS.val.filter(b => b.kind === 'soreness' && b.day >= dOff(3)), rdS.val.score)[0];
    const isOwn = canOwn(), mPl = canPlan(), td = iso(); let sh = null;
    const ref = async (re = true) => { await recompute(); await loadCal(); if (re) sh?.close?.(), openDay(day); };
    const tRem = async r => {
      if (!canOwn()) return; const sp = r.sp || J(r.spec, {});
      if (sp.notifyId) { mN('cancel', [[sp.notifyId]]); delete sp.notifyId; await upSch(sp, r.id); ui.toast('Reminder cleared'); }
      else {
        const nid = `cal:${r.id}`, ms = nm((r.start_m ?? 480) - 15), pl = { id: nid, at: Date.parse(`${r.day}T00:00:00`) + ms * 6e4, title: sp.title || `Planned ${r.kind}`, body: `Scheduled for ${r.day}` };
        mN('schedule', [pl]); await upSch({ ...sp, notifyId: nid }, r.id); ui.toast(`Reminder set for ${r.day} ${fM(ms)}`);
      }
      await ref();
    };
    const tCtx = async fl => {
      if (!canOwn()) return; const cur = c.bio.ctx || [], nx = cur.includes(fl) ? cur.filter(x => x !== fl) : [...cur, fl];
      await putBio(day, 'readiness', 'main', c.bio.readiness ?? 3, { ctx: nx }); events.emit('biometrics:daily', { day, kind: 'readiness' }); await ref();
    };
    const tplS = h.select({ style: 'max-width:200px' }, h.option({ value: '' }, 'Custom / Manual entry'), ...cat.map(x => h.option({ value: x.id }, `[${x.kind}] ${x.name}`)));
    const showT = S(false), kSel = Sel(C_KINDS.map(k => [k]), 'cardio', v => showT.val = v === 'race');
    const tIn = h.input({ type: 'text', placeholder: 'Title (e.g. Tempo Run / 10K Race)', style: 'flex:1;min-width:140px' });
    const tChk = h.input({ type: 'checkbox', checked: true }), tDays = Sel([['7', '7d Taper'], ['14', '14d Taper']], '7', () => {});

    sh = ui.sheet(G(10,
      Row('justify-content:space-between;align-items:baseline',
        h.h3({ style: 'margin:0' }, `${DAYS[dow(day)]} · ${day}${day === td ? ' (Today)' : ''}`),
        h.small([day === td ? `Readiness ${rdS.val.score}/100` : c.bio.readiness != null ? `Feel ${c.bio.readiness}/5` : '', c.projRec ? `Proj. Rec ${c.projRec.avg}%` : '', c.cycleLbl ? `Cycle: ${c.cycleLbl}` : ''].filter(Boolean).join(' · '))
      ),
      Card('padding:8px;display:grid;gap:4px',
        Row('justify-content:space-between',
          h.small([c.bio.hrvMs != null ? `HRV ${c.bio.hrvMs}ms${c.bio.hrvDip ? '↓' : ''}` : 'HRV —', c.bio.rhr != null ? `RHR ${c.bio.rhr}` : '', c.bio.slpH != null ? `Sleep ${c.bio.slpH}h${c.bio.slpDip ? '↓' : ''}` : 'Sleep —', c.bio.steps != null ? `${c.bio.steps.toLocaleString()} steps` : '', c.bio.kcalIn != null ? `${c.bio.kcalIn} kcal` : '', c.bio.planKcal != null ? `Plan ${c.bio.planKcal} kcal` : '', c.bio.nutriAdh != null ? `Adh ${c.bio.nutriAdh}%` : '', c.bio.fluidMl != null ? `${c.bio.fluidMl}ml fluid` : '', c.bio.soreCount ? `${c.bio.soreCount} sore` : ''].filter(Boolean).join(' · ')),
          SBtn('Soreness', () => { sh?.close?.(); state.activeView = 'rec-hub'; })
        ),
        isOwn ? Row('gap:4px', ...CTX.map(x => Btn(x, () => tCtx(x), { 'data-on': () => c.bio.ctx.includes(x), style: 'padding:1px 6px;font-size:11px' }))) : c.bio.ctx.length ? h.small(`Context: ${c.bio.ctx.join(', ')}`) : null
      ),
      c.loggedMeals.length ? Card('padding:8px;display:grid;gap:4px;border-left:4px solid #10b981',
        Row('justify-content:space-between', h.b(`Confirmed Meals (${c.loggedMeals.length})`), isOwn ? SBtn('Snap Meal', () => { sh?.close?.(); events.emit('cv:meal', { day, source: 'calendar' }); }) : null),
        ...c.loggedMeals.map(m => h.small(`${m.label || 'Meal'} · ${m.kcal} kcal (P${m.tot?.p ?? 0} C${m.tot?.c ?? 0} F${m.tot?.f ?? 0})${m.algHits?.length ? ` · ⚠ ${m.algHits.join(',')}` : ''}`))
      ) : null,
      c.meals.length ? Card('padding:8px;display:grid;gap:4px;border-left:4px solid #84cc16',
        Row('justify-content:space-between', h.b(`Meal Plan (${c.meals.length} · ${c.bio.planKcal || 0} kcal)`), SBtn('Open Planner', () => { sh?.close?.(); events.emit('nav:change', { view: 'nutri-plan', day }); })),
        ...c.meals.map(m => h.small(`${m.sp.timeMin != null ? fM(m.sp.timeMin) + ' · ' : ''}${m.sp.label || m.sp.slot || 'Meal'}${m.sp.leftoverOf ? ' [Leftover]' : ''} (${Math.round(m.sp.kcal || 0)} kcal · P${Math.round(m.sp.p || 0)}g)`))
      ) : null,
      c.done.length ? G(6, h.b('Completed Sessions'), ...c.done.map(s => Card(`padding:8px;display:flex;justify-content:space-between;align-items:center;gap:6px;border-left:4px solid ${K_COL[s.kind] || '#64748b'}`,
        h.div({ style: 'cursor:pointer;flex:1', onclick: () => { sh?.close?.(); openRep(s.id); } }, h.b(`${s.sport || s.kind}${s.pr ? ' ★PR' : ''}`), h.div(h.small(`${Math.round((s.dur_s || 0) / 60)}m · ${s.load} AU · ${s.src || 'live'}`))),
        s.kind === 'cardio' || s.met.distM > 0 ? SBtn('Track Map', () => { sh?.close?.(); events.emit('cardio:track', { id: s.id, sessionId: s.id }); }, { title: 'Inspect / Edit Track on OSM Map' }) : null
      ))) : null,
      G(6, h.b(`Planned (${c.plan.length})`), c.plan.length ? G(6, ...c.plan.map(r => {
        const sp = r.sp, col = K_COL[r.kind] || '#64748b', ln = /^(cardio|strength|kine)$/.test(r.kind) && sp.status !== 'done';
        return Card(`padding:8px;display:grid;gap:6px;border:1px dashed ${col}`,
          Row('justify-content:space-between;align-items:baseline', h.span(h.b(sp.title || r.kind.toUpperCase()), sp.loadMul ? h.small(` · ${Math.round(sp.loadMul * 100)}% scale`) : ''), h.small(`${r.kind} · ${sp.status || 'planned'}${sp.blockId ? ` · #${sp.blockId.slice(-5)}` : ''}`)),
          r.adaptReason ? h.small({ style: 'color:#f59e0b' }, `Auto-Adapt suggested: ${r.adaptReason}`) : null,
          Row('gap:4px',
            ln && isOwn ? SBtn('Start Now', () => { sh?.close?.(); events.emit('nav:change', { view: r.kind === 'cardio' ? 'cardio-live' : r.kind === 'kine' ? 'kine-play' : 'str-log', launch: { kind: r.kind, tpl_id: r.tpl_id, sched_id: r.id, spec: sp } }); }, { 'data-on': 'true' }) : null,
            r.adaptReason && mPl ? SBtn('Swap +1d', async () => { await adaptItem(r, 'swap'); sh?.close?.(); }) : null,
            r.adaptReason && mPl ? SBtn('Scale 75%', async () => { await adaptItem(r, 'scale'); sh?.close?.(); openDay(day); }) : null,
            mPl && sp.status !== 'done' ? SBtn('Move', () => { mvRow.val = r; sh?.close?.(); state.activeView = 'calendar'; }) : null,
            mPl && sp.status !== 'done' ? SBtn(sp.status === 'skipped' ? 'Unskip' : 'Skip', async () => { await upSch({ ...sp, status: sp.status === 'skipped' ? 'planned' : 'skipped' }, r.id); await ref(); }) : null,
            isOwn && sp.status !== 'done' ? SBtn(sp.notifyId ? 'Clear Alert' : 'Remind', () => tRem(r)) : null,
            mPl ? SBtn('Delete', async () => { await ex('DELETE FROM schedule WHERE id=?', [r.id], ['schedule']); await ref(); }) : null
          )
        );
      })) : h.small('Nothing scheduled for this day.')),
      mPl ? h.details({ class: 'pk-card', style: 'padding:8px' }, h.summary('Quick Add Workout, Race or Context'), G(6,
        cat.length ? h.label({ style: 'margin-top:8px' }, 'Template ', tplS) : null,
        Row('margin-top:4px', kSel, tIn),
        () => showT.val ? Row('gap:8px;font-size:12px', h.label(tChk, ' Auto-add Taper ribbon'), tDays) : null,
        Btn('Add to Calendar', async () => {
          if (!canPlan()) return;
          const pk = cat.find(x => x.id === tplS.value), kind = pk ? (pk.kind === 'interval' ? 'cardio' : pk.kind === 'tpl' ? 'strength' : 'kine') : kSel.value;
          const title = tIn.value.trim() || pk?.name || kind.toUpperCase(), id = `sch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, bId = kind === 'race' ? `race_${id.slice(-6)}` : undefined;
          await upsertSch({ id, day, kind, tpl_id: pk?.id || null, spec: { title, status: 'planned', blockId: bId, muscles: pk?.muscles ? J(pk.muscles, []) : undefined } });
          if (kind === 'race' && tChk.checked) {
            const n = +tDays.value || 7, st = Array.from({ length: n }, (_, i) => { const k = n - i; return ['INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,NULL,?)', [`tap_${bId}_${k}`, addD(day, -k), 'taper', JS({ title: `Taper D-${k} (${title})`, status: 'planned', blockId: bId, loadMul: .65 })]]; });
            if (st.length) await db.batch(st, ['schedule']);
          }
          ui.toast(`Scheduled "${title}" on ${day}`); await ref();
        }, { 'data-on': 'true' })
      )) : h.small('Read-only calendar view — scheduling disabled.')
    ));
  };

  // SVG Generators
  const svgAnat = (rm, foc = []) => `<svg viewBox="-46 0 92 155" style="width:150px;height:210px;display:block;margin:0 auto"><circle cx="0" cy="12" r="9" fill="#94a3b866"/><g id="L">${MUSCLES.map(m => { const v = rm[m] ?? 100, col = modeS.val === 'focus' ? (foc.includes(m) ? '#2563eb' : '#94a3b844') : v >= 80 ? '#10b981' : v >= 55 ? '#f59e0b' : '#ef4444'; return `<path d="${M_PATHS[m]}" fill="${col}" stroke="#0004" stroke-width="0.8"><title>${m}: ${v}%</title></path>`; }).join('')}</g><use href="#L" transform="scale(-1,1)"/></svg>`;
  const svgHrv = s => {
    const pts = s.days; if (!pts.length) return `<svg viewBox="0 0 100 44" style="width:100%;height:110px"><text x="8" y="24" font-size="6" fill="currentColor">Log or sync HRV to plot 60d baseline</text></svg>`;
    const vs = pts.map(p => p.val), mn = Math.min(...vs, s.swc[0]) - .15, mx = Math.max(...vs, s.swc[1]) + .15;
    const Y = v => +(40 - (v - mn) / (mx - mn || 1) * 34).toFixed(1), X = d => +(4 + (59 - cl(Math.round((Date.now() - Date.parse(d + 'T12:00:00Z')) / D), 0, 59)) / 59 * 92).toFixed(1);
    const yH = Y(s.swc[1]), yL = Y(s.swc[0]), fD = new Set(slpS.val.factors.map(f => f.day));
    const rl = pts.map((p, i) => i >= 2 ? `${X(p.day)},${Y(mean(pts.slice(Math.max(0, i - 6), i + 1).map(x => x.val)))}` : '').filter(Boolean).join(' ');
    return `<svg viewBox="0 0 100 44" style="width:100%;height:116px;border:1px solid #8883;border-radius:8px"><rect x="4" y="${yH}" width="92" height="${Math.max(1, yL - yH)}" fill="#10b98122"/>${rl ? `<polyline fill="none" stroke="#10b981" stroke-width="1.6" vector-effect="non-scaling-stroke" points="${rl}"/>` : ''}${pts.map(p => `<circle cx="${X(p.day)}" cy="${Y(p.val)}" r="1.4" fill="#2563eb"/>`).join('')}${pts.filter(p => fD.has(p.day)).map(p => `<circle cx="${X(p.day)}" cy="42" r="1.2" fill="#f59e0b"/>`).join('')}</svg>`;
  };

  // Facet Views
  const adaptCard = () => {
    const ad = enS.val.adaptive; if (ad.status !== 'ready') return null;
    return Card('padding:8px;display:grid;gap:6px;border-color:var(--ac)',
      Row('justify-content:space-between;align-items:baseline', h.b('14-Day Adaptive TDEE Check-In'), h.small(`${ad.prevTdee} → ${ad.tdeeNew} kcal (${ad.delta >= 0 ? '+' : ''}${ad.delta})`)),
      h.small(ad.summary),
      canOwn() ? Row('', Btn('Apply', () => resolveCheckIn(true), { 'data-on': 'true', style: 'padding:2px 8px;font-size:12px' }), Btn('Keep Current', () => resolveCheckIn(false), { style: 'padding:2px 8px;font-size:12px' })) : h.small('Owner confirmation required to update TDEE.')
    );
  };
  const miniStrip = () => {
    const ls = mDays.val, td = iso(); if (!ls.length) return null;
    return h.div({ style: 'display:grid;grid-template-columns:repeat(7,1fr);gap:3px' }, ...ls.map(d => {
      const tint = d.projRec ? (d.projRec.avg >= 80 ? '#10b98122' : d.projRec.avg >= 55 ? '#f59e0b22' : '#ef444422') : d.bio.readiness != null ? (d.bio.readiness >= 4 ? '#10b98122' : d.bio.readiness >= 3 ? '#f59e0b22' : '#ef444422') : '#8881';
      return h.button({ style: `padding:4px 2px;display:grid;place-items:center;gap:2px;background:${tint};border:${d.day === td ? '2px solid var(--ac)' : '1px solid #8883'};border-radius:6px;font-size:10px`, title: `${d.day} · Tap to inspect`, onclick: () => openDay(d.day) },
        h.span(DAYS[dow(d.day)]), h.b(d.day.slice(8)),
        h.div({ style: 'display:flex;gap:2px;height:6px;align-items:center' },
          ...d.done.slice(0, 3).map(s => h.span({ style: `width:5px;height:5px;border-radius:50%;background:${K_COL[s.kind] || '#64748b'}` })),
          ...d.plan.filter(p => p.sp.status !== 'done').slice(0, 3).map(p => h.span({ style: `width:5px;height:5px;border-radius:50%;border:1px solid ${K_COL[p.kind] || '#64748b'}` })),
          d.hasPr ? h.span({ style: 'width:5px;height:5px;background:#eab308;border-radius:1px' }) : null
        )
      );
    }));
  };

  const renderCalendar = () => {
    loadCal();
    const shA = n => { const a = cAnc.val, l = cLens.val; cAnc.val = l === 'week' ? addD(a, n * 7) : l === 'agenda' ? addD(a, n * 28) : (d => (d.setUTCMonth(d.getUTCMonth() + n), iso(+d)))(new Date(Date.parse(a.slice(0, 7) + '-15T12:00:00Z'))); loadCal(); };
    const pill = (p, cp = false) => {
      const col = K_COL[p.kind] || '#64748b', dn = p.sp.status === 'done', sk = p.sp.status === 'skipped', t = p.sp.title || p.kind;
      return h.div({ draggable: canPlan() && !dn, title: `${t} (${p.kind}${p.adaptReason ? ` · ${p.adaptReason}` : ''})`, style: `font-size:${cp ? '9.5px' : '11px'};padding:1px 4px;border-radius:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:${sk ? .45 : 1};border:${dn ? '1px solid ' + col : '1px dashed ' + col};background:${/^(deload|taper|race)$/.test(p.kind) ? col + '33' : 'transparent'};cursor:${canPlan() && !dn ? 'grab' : 'pointer'}`, ondragstart: e => { if (!canPlan() || dn) return; dragR = p; e.dataTransfer?.setData('text/plain', p.id); e.stopPropagation(); }, ondragend: () => dragR = null, onclick: e => { e.stopPropagation(); mvRow.val ? moveSch(mvRow.val, p.day) : openDay(p.day); } }, `${dn ? '✓ ' : p.adaptReason ? '⚠ ' : ''}${t}`);
    };
    const dnEl = (s, cp = false) => h.div({ title: `${s.sport || s.kind} · ${s.load} AU`, style: `font-size:${cp ? '9.5px' : '11px'};padding:1px 4px;border-radius:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#fff;background:${K_COL[s.kind] || '#64748b'}`, onclick: e => { e.stopPropagation(); mvRow.val ? moveSch(mvRow.val, s.day) : openDay(s.day); } }, `${s.pr ? '★ ' : ''}${s.sport || s.kind}`);
    const dp = (d, mPl) => ({ ondragover: e => mPl && dragR && e.preventDefault(), ondrop: e => { e.preventDefault(); if (dragR && mPl) { const r = dragR; dragR = null; moveSch(r, d.day); } }, onclick: () => mvRow.val ? moveSch(mvRow.val, d.day) : openDay(d.day) });
    return G(10,
      Card('padding:8px;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap',
        Row('gap:4px', Btn('‹', () => shA(-1), { style: 'padding:2px 8px' }), Btn('Today', () => { cAnc.val = iso(); loadCal(); }, { style: 'padding:2px 8px' }), Btn('›', () => shA(1), { style: 'padding:2px 8px' }), () => h.b({ style: 'margin-left:6px;font-size:13px' }, cLens.val === 'week' ? `${cRng.val.start.slice(5)}–${cRng.val.end.slice(5)}` : cAnc.val.slice(0, 7))),
        Row('gap:4px', ...split('month week agenda').map(l => Btn(l[0].toUpperCase() + l.slice(1), () => { cLens.val = l; loadCal(); }, { 'data-on': () => cLens.val === l, style: 'padding:2px 8px;font-size:12px' })), h.label({ style: 'font-size:11px;margin-left:4px' }, h.input({ type: 'checkbox', checked: () => cIncDone.val, onchange: e => cIncDone.val = e.target.checked }), ' Done'), SBtn('.ics', () => exportIcs(cIncDone.val)))
      ),
      () => mvRow.val ? Card('padding:6px 10px;border-color:var(--ac);display:flex;justify-content:space-between;align-items:center', h.small(`Tap target day to move "${J(mvRow.val.spec, {}).title || mvRow.val.kind}"`), SBtn('Cancel', () => mvRow.val = null)) : null,
      () => shOff.val ? Card('padding:6px 10px;border-color:#f59e0b;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap', h.small(`Moved "${shOff.val.title}" (${shOff.val.delta > 0 ? '+' : ''}${shOff.val.delta}d). Shift ${shOff.val.rows.length} remaining block item(s)?`), Row('gap:4px', SBtn(`Shift ${shOff.val.delta > 0 ? '+' : ''}${shOff.val.delta}d`, () => applyBlkShift(shOff.val), { 'data-on': 'true' }), SBtn('Skip', () => shOff.val = null))) : null,
      () => {
        const l = cLens.val, ds = cDays.val, td = iso(), mk = cRng.val.monthKey, mPl = canPlan();
        if (!ds.length) return Card('', h.small('Loading calendar…'));
        if (l === 'month') return G(4, h.div({ style: 'display:grid;grid-template-columns:repeat(7,1fr);gap:3px;text-align:center;font-size:11px;opacity:.7' }, ...MON.map(w => h.span(w))), h.div({ style: 'display:grid;grid-template-columns:repeat(7,1fr);gap:3px' }, ...ds.map(d => {
          const bg = d.projRec ? (d.projRec.avg >= 80 ? '#10b98114' : d.projRec.avg >= 55 ? '#f59e0b14' : '#ef444418') : 'transparent';
          const bd = [d.bio.slpDip && 'Z↓', d.bio.hrvDip && 'H↓', d.bio.ctx[0]?.slice(0, 3), d.cycleLbl.includes('luteal') && 'Lu'].filter(Boolean);
          return h.div({ style: `min-height:74px;padding:3px;border-radius:6px;background:${bg};border:${d.day === td ? '2px solid var(--ac)' : mvRow.val ? '1px dashed var(--ac)' : '1px solid #8883'};opacity:${d.day.slice(0, 7) === mk ? 1 : .45};display:grid;align-content:start;gap:2px;cursor:pointer;overflow:hidden`, ...dp(d, mPl) },
            Row('justify-content:space-between;font-size:10px', h.b(d.day.slice(8)), h.small({ style: 'font-size:9px;opacity:.8' }, bd.join(' '))),
            ...d.done.slice(0, 2).map(s => dnEl(s, true)), ...d.plan.slice(0, 2).map(p => pill(p, true)),
            d.done.length + d.plan.length > 4 ? h.small({ style: 'font-size:9px;opacity:.7' }, `+${d.done.length + d.plan.length - 4}`) : null
          );
        })));
        if (l === 'week') {
          const mx = Math.max(60, ...ds.map(d => d.load));
          return G(6, ...ds.map(d => h.div({ class: 'pk-card', style: `padding:8px;display:grid;gap:6px;border:${d.day === td ? '2px solid var(--ac)' : mvRow.val ? '1px dashed var(--ac)' : ''};cursor:pointer`, ...dp(d, mPl) },
            Row('justify-content:space-between;align-items:baseline', h.b(`${DAYS[dow(d.day)]} ${d.day.slice(5)}${d.day === td ? ' · Today' : ''}`), h.small([d.load && `${d.load} AU`, d.bio.slpH != null && `Sleep ${d.bio.slpH}h`, d.bio.hrvMs != null && `HRV ${d.bio.hrvMs}`, d.bio.planKcal != null && `Plan ${d.bio.planKcal}kcal`, d.projRec && `Rec ${d.projRec.avg}%`, d.bio.ctx.join('/')].filter(Boolean).join(' · '))),
            d.load > 0 ? h.div({ style: 'height:6px;border-radius:3px;background:#8882;overflow:hidden' }, h.div({ style: `width:${Math.min(100, Math.round(d.load / mx * 100))}%;height:100%;background:var(--ac)` })) : null,
            Row('gap:4px', ...d.done.map(s => dnEl(s)), ...d.plan.map(p => pill(p)))
          )));
        }
        const its = ds.filter(d => d.done.length || d.plan.length || d.bio.ctx.length || d.day === td);
        return G(6, ...(its.length ? its.map(d => Card(`padding:8px;display:grid;gap:6px;border-color:${d.day === td ? 'var(--ac)' : ''}`,
          h.div({ style: 'display:flex;justify-content:space-between;align-items:center;cursor:pointer', onclick: () => openDay(d.day) }, h.b(`${DAYS[dow(d.day)]} · ${d.day}${d.day === td ? ' (Today)' : ''}`), h.small(d.projRec ? `Proj Rec ${d.projRec.avg}%` : d.load ? `${d.load} AU` : d.bio.ctx.join(', '))),
          G(4, ...d.done.map(s => dnEl(s)), ...d.plan.map(p => Row('justify-content:space-between', h.div({ style: 'flex:1;min-width:0' }, pill(p)), p.adaptReason && mPl ? Btn('Adapt', () => adaptItem(p, 'swap'), { style: 'padding:1px 6px;font-size:10px' }) : null)))
        )) : [h.small({ class: 'pk-card' }, 'No scheduled or completed items in this window.')]));
      }
    );
  };

  const renderHomeReadiness = () => G(8, () => {
    const r = rdS.val, l = ldS.val, m = musS.val.now, ins = insS.val, pC = profS.val;
    const isOwn = canOwn(), mPl = canPlan(), pro = hasPro(), pn = isOwn ? state.jitaiPassive : null;
    const aha = isOwn && !pro && !isLive() && ins.sigCount > 1 && Date.now() > pwSnooze.val;
    const cyc = isOwn && pC.bio?.sex === 'f' && pC.bio?.cycleTrack == null && !cycOff.val && (pC._meta?.['bio.cycleTrack']?.snoozeUntil || 0) < Date.now();
    const saveCI = async (v, fl) => {
      if (!canOwn()) return;
      const nx = fl ? (r.ctx.includes(fl) ? r.ctx.filter(x => x !== fl) : [...r.ctx, fl]) : r.ctx;
      await putBio(iso(), 'readiness', 'main', v ?? r.subj ?? 3, { ctx: nx });
      rJit('morning_hrv', 'acted', { via: 'readiness' }); events.emit('biometrics:daily', { day: iso(), kind: 'readiness' });
      const cp = readProf();
      if (!cycCalled && cp.bio?.sex === 'f' && cp.bio?.cycleTrack == null && (cp._meta?.['bio.cycleTrack']?.snoozeUntil || 0) < Date.now()) {
        cycCalled = true;
        const res = ensureProf(['bio.cycleTrack'], { mode: 'inline', why: 'Adjust HRV/RHR tolerance for luteal phase?' });
        if (res?.nodeType) cycNode.val = res; else res?.then?.(x => x?.nodeType && (cycNode.val = x));
      }
    };
    return G(6,
      miniStrip(),
      Row('justify-content:space-between;align-items:baseline',
        h.span(h.b(`Readiness ${r.score}/100`), !isOwn ? h.small({ style: 'margin-left:6px;color:#f59e0b' }, `[${state.activeRole || 'read-only'}]`) : null),
        h.small(`${l.wkLoad} AU · ${l.whoMin}m WHO · EWMA ${l.ratio}x${r.wkAdherence != null ? ` · Fuel ${r.wkAdherence}%` : ''}`)
      ),
      h.small(r.text, r.lutealAdj ? ' · Luteal +0.35 SD adjusted' : ''),
      Row('gap:4px', h.small('Feel:'), ...[1, 2, 3, 4, 5].map(v => Btn(String(v), () => saveCI(v), { 'data-on': () => r.subj === v, disabled: !isOwn, style: 'padding:2px 7px' })), ...CTX.map(c => Btn(c, () => saveCI(null, c), { 'data-on': () => r.ctx.includes(c), disabled: !isOwn, style: 'padding:2px 6px;font-size:11px' }))),
      adaptCard(),
      cyc ? (cycNode.val || Card('padding:6px 8px;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap', h.small('Adjust HRV/RHR tolerance for luteal phase?'), Row('gap:4px', SBtn('Enable', () => patchProf({ 'bio.cycleTrack': true }, 'jit'), { 'data-on': 'true' }), SBtn('Off', () => patchProf({ 'bio.cycleTrack': false }, 'jit')), Btn('×', () => { cycOff.val = true; snoozeField('bio.cycleTrack', 7 * D); }, { style: 'padding:2px 6px;font-size:11px', title: 'Snooze 7d' })))) : null,
      r.reschedOffer ? Card('padding:8px;display:grid;gap:6px;border-color:#f59e0b',
        Row('justify-content:space-between', h.b('Soft Reschedule Suggestion'), h.small(r.reschedOffer.reason)),
        h.small(`${r.reschedOffer.items.length} planned workout(s) today (${r.reschedOffer.items.map(x => J(x.spec, {}).title || x.kind).join(', ')}).`),
        mPl ? Row('', Btn('Shift +1d', () => softResched(r.reschedOffer.items, false), { 'data-on': 'true', style: 'padding:2px 8px;font-size:12px' }), Btn('Swap to Recovery', () => softResched(r.reschedOffer.items, true), { style: 'padding:2px 8px;font-size:12px' }), Btn('Keep Plan', () => { rsDisDay = iso(); rdS.val = { ...r, reschedOffer: null }; }, { style: 'padding:2px 8px;font-size:12px' })) : h.small('Read-only clinical view — schedule changes disabled.')
      ) : null,
      aha ? (ph => Card('padding:6px 8px;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap', h.small(`${ins.sigCount - 1} more personal load-recovery correlation${ins.sigCount - 1 > 1 ? 's' : ''} + 60d Z-Score ready`), Row('gap:4px', SBtn(`Preview · ${ph.label}`, () => state.activeView = 'load-insights', { 'data-on': 'true' }), Btn('×', snooze24h, { style: 'padding:2px 6px;font-size:11px', title: 'Snooze 24h' }))))(resolvePrice()) : null,
      pn ? Card('padding:8px;display:grid;gap:6px;border-color:var(--ac)',
        Row('justify-content:space-between', h.b(pn.title), h.small(pn.reason ? `Quiet (${pn.reason})` : 'Smart Reminder')),
        pn.body ? h.small(pn.body) : null,
        Row('', Btn('Done', () => { rJit(pn.id, 'acted'); if (pn.action?.view) state.activeView = pn.action.view; state.jitaiPassive = null; }, { 'data-on': 'true', style: 'padding:2px 8px;font-size:12px' }), Btn('Snooze +15m', () => { rJit(pn.id, 'snoozed', { snoozeMin: 15 }); state.jitaiPassive = null; }, { style: 'padding:2px 8px;font-size:12px' }), Btn('Dismiss', () => { rJit(pn.id, 'dismissed'); state.jitaiPassive = null; }, { style: 'padding:2px 8px;font-size:12px' }))
      ) : null,
      h.div({ style: 'display:flex;gap:4px;overflow-x:auto;padding-top:2px' }, ...MUSCLES.slice(0, 8).map(k => h.small({ style: `padding:2px 5px;border-radius:6px;background:${(m[k] ?? 100) >= 80 ? '#10b98133' : (m[k] ?? 100) >= 55 ? '#f59e0b33' : '#ef444433'}` }, `${k.slice(0, 4)} ${m[k] ?? 100}%`)))
    );
  });

  const renderEnergyWidget = () => () => {
    const es = enS.val, t = es.target, f = es.todayFood, fl = es.todayFluid;
    return h.div({ style: 'display:grid;gap:6px;cursor:pointer', onclick: () => state.activeView = 'energy-hub' },
      Row('justify-content:space-between;align-items:baseline', h.b(`${f.kcal || 0} / ${t.kcal} kcal`), h.small(`${t.bmrModel} · ${es.cfg.tdeeMode === 'adaptive' ? 'Adaptive' : 'Bootstrap'} TDEE ${t.tdee}${t.carbDay !== 'base' ? ` · ${t.carbDay === 'high' ? 'High-Carb' : 'Rest-Carb'}` : ''}${es.wkAdherence != null ? ` · 7d Adh ${es.wkAdherence}%` : ''}`)),
      h.div({ style: 'height:6px;border-radius:3px;background:#8882;overflow:hidden' }, h.div({ style: `width:${Math.min(100, Math.round((f.kcal || 0) / Math.max(1, t.kcal) * 100))}%;height:100%;background:var(--ac)` })),
      h.small(`P ${f.p || 0}/${t.p}g · C ${f.c || 0}/${t.c}g · F ${f.f || 0}/${t.f}g · Fiber ${f.fiber || 0}/${t.fiber}g${es.planToday ? ` · Plan ${es.planToday.kcal}kcal` : ''}`),
      Row('justify-content:space-between', h.small(`Beverages: ${fl.ml || 0} / ${t.fluidMl} ml (${Math.min(100, Math.round((fl.ml || 0) / Math.max(1, t.fluidMl) * 100))}%)`),
        canOwn() ? Row('gap:4px',
          Btn('Snap Meal', e => { e.stopPropagation(); events.emit('cv:meal', { day: iso(), source: 'widget' }); }, { style: 'padding:1px 7px;font-size:11px', 'data-on': 'true' }),
          Btn('+250ml', async e => { e.stopPropagation(); const n = (fl.ml || 0) + 250; await putBio(iso(), 'intake', 'fluid', n, { tempC: fl.tempC, rhPct: fl.rhPct }); ui.toast(`+250 ml beverage (${n} ml)`); }, { style: 'padding:1px 7px;font-size:11px' })
        ) : null
      )
    );
  };

  const renderEnergyHub = () => {
    const nIn = (ph, w) => h.input({ type: 'number', placeholder: ph, style: `width:${w}px` });
    const [kI, pI, cI, fI, fbI, tI, rI] = [['kcal', 76], ['P g', 62], ['C g', 62], ['F g', 62], ['Fib g', 62], ['°C', 58], ['RH%', 62]].map(x => nIn(...x)), cChk = h.input({ type: 'checkbox' });
    const logF = async add => {
      if (!canOwn()) return; const cu = enS.val.todayFood, v = (i, k) => (add ? cu[k] || 0 : 0) + (+i.value || 0);
      const kcal = v(kI, 'kcal'), is_complete_day = cChk.checked;
      await putBio(iso(), 'intake', 'food', kcal, { p: v(pI, 'p'), f: v(fI, 'f'), c: v(cI, 'c'), fiber: v(fbI, 'fiber'), is_complete_day });
      events.emit('biometrics:daily', { day: iso(), kind: 'intake', kcal, is_complete_day });
      [kI, pI, cI, fI, fbI].forEach(x => x.value = ''); ui.toast(`Intake saved (${kcal} kcal${is_complete_day ? ' · Complete day' : ''})`);
    };
    const addFl = async d => {
      if (!canOwn()) return; const cu = enS.val.todayFluid, n = Math.max(0, (cu.ml || 0) + d);
      await putBio(iso(), 'intake', 'fluid', n, { tempC: tI.value !== '' ? +tI.value : cu.tempC, rhPct: rI.value !== '' ? +rI.value : cu.rhPct }); ui.toast(`Direct fluid: ${n} ml`);
    };
    const scanBar = async () => {
      if (!canOwn()) return;
      const r = await mesh?.rpc?.('scan', 'barcodeScan', []).catch?.(() => null);
      if (!r?.code) return ui.toast('Companion barcode scanner unavailable');
      const gtin = `gtin:${r.code}`, hit = (await q(`SELECT * FROM catalog WHERE kind='food' AND (id=? OR swap_id=?) LIMIT 1`, [gtin, gtin]))[0];
      if (hit) openMealConfirm({ proposals: [{ label: hit.name, grams: J(hit.spec, {}).refG || 100, conf: 1, resolvedId: hit.id }], src: 'barcode_confirmed' });
      else ui.toast(`Scanned barcode ${r.code} — not in verified local catalog`);
    };
    return G(12,
      () => {
        const es = enS.val, t = es.target, c = es.cfg, ad = es.adaptive, nc = nutriS.val, isOwn = canOwn();
        return Card('display:grid;gap:8px',
          Row('justify-content:space-between;align-items:baseline', h.b(`Daily Energy Target: ${t.kcal} kcal`), h.small(`BMR ${t.bmr} (${t.bmrModel === 'KM' ? `Katch-McArdle · ${es.bfSrc}` : 'Mifflin-St Jeor'}) · TDEE ${t.tdee}${es.wkAdherence != null ? ` · 7d Adh ${es.wkAdherence}%` : ''}`)),
          h.div({ style: 'display:grid;grid-template-columns:repeat(4,1fr);gap:6px' }, ...[['Protein', t.p], [`Carbs${t.carbDay !== 'base' ? ` (${t.carbDay})` : ''}`, t.c], ['Fat', t.f], ['Fiber', t.fiber]].map(([l, v]) => Card('padding:6px', h.small(l), h.div(h.b(`${v}g`))))),
          es.planToday ? Card('padding:6px 8px;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap', h.small(`Active Meal Plan today: ${es.planToday.kcal} kcal (P${Math.round(es.planToday.p || 0)}g · C${Math.round(es.planToday.c || 0)}g · F${Math.round(es.planToday.f || 0)}g)`), SBtn('Meal Plan', () => events.emit('nav:change', { view: 'nutri-plan' }))) : null,
          h.small(`Anti-Double-Count Policy active: wearable active kcal inform activity tier / carb cycling only (never added on top of TDEE).${t.bmi >= 30 ? ` BMI ${t.bmi} → using W_ref ${t.wRef} kg.` : ''}`),
          Card('padding:8px;display:grid;gap:4px',
            Row('justify-content:space-between;align-items:baseline', h.b(`Hydration: ${es.todayFluid.ml || 0} / ${t.fluidMl} ml`), h.small(`Exercise +${Math.round(500 * t.schedHrsToday)}ml${t.wxAdd ? ` · Weather +${t.wxAdd}ml` : ''}`)),
            h.small(t.fluidLabel),
            isOwn ? Row('margin-top:4px', ...[250, 500, 750].map(v => Btn(`+${v}ml`, () => addFl(v), { style: 'padding:2px 8px;font-size:12px' })), Btn('-250ml', () => addFl(-250), { style: 'padding:2px 8px;font-size:12px' }), tI, rI, SBtn('Apply Wx', () => addFl(0))) : null
          ),
          ad.status === 'ready' ? adaptCard() : h.small({ class: 'pk-card', style: 'padding:6px 8px' }, ad.status === 'stabilizing' ? `Adaptive TDEE Loop: Day ${ad.daysInPhase}/21 (Days 1–7 stabilization buffer excluded; first evaluation on Day 21).` : ad.status === 'insufficient' ? `Adaptive TDEE held — log consistency needed (${ad.foodDays}/11 complete food days; weigh-ins ${ad.w1}/3 wk1, ${ad.w2}/3 wk2).` : `Adaptive TDEE active (${c.tdee} kcal) — next 14-day check-in in ${ad.nextIn}d.`),
          isOwn ? h.details({ style: 'margin-top:4px' }, h.summary('Energy, Goal & Periodization Settings'), G(6,
            Row('margin-top:8px;font-size:13px', Sel([['m', 'Male'], ['f', 'Female']], c.sex, v => saveECfg({ sex: v })), h.label('Age ', h.input({ type: 'number', value: c.age, style: 'width:54px', onchange: e => saveECfg({ age: +e.target.value || 32 }) })), h.label('Height(cm) ', h.input({ type: 'number', value: c.hCm, style: 'width:62px', onchange: e => saveECfg({ hCm: +e.target.value || 175 }) })), h.label('Target W(kg) ', h.input({ type: 'number', step: '.5', value: c.targetW || '', placeholder: 'BMI>=30', style: 'width:70px', onchange: e => saveECfg({ targetW: e.target.value ? +e.target.value : null }) }))),
            Row('font-size:13px', Sel(ACT_F, v => Math.abs(c.actFactor - v) < .01, v => saveECfg({ actFactor: +v })), Sel(E_GOALS, c.goal, v => saveECfg({ goal: v, goalPct: v === 'fat_loss' ? -.15 : v === 'lean_gain' ? .1 : v === 'recomp' ? -.03 : 0 }, true)), h.label('Offset% ', h.input({ type: 'number', step: 1, min: -25, max: 15, value: Math.round((c.goalPct || 0) * 100), style: 'width:56px', onchange: e => saveECfg({ goalPct: (+e.target.value || 0) / 100 }) }))),
            Row('font-size:13px', Sel(E_MODS, c.modality, v => saveECfg({ modality: v })), Sel(DIETS, c.dietPref, v => saveECfg({ dietPref: v })), h.label(h.input({ type: 'checkbox', checked: c.carbCycle, onchange: e => saveECfg({ carbCycle: e.target.checked }) }), ' High-sRPE Carb Cycling (+15%)'))
          )) : null,
          isOwn ? h.details(h.summary('Vision Meal Capture & Allergen Alerts (EU-14 / FDA-9)'), G(6,
            Row('margin-top:8px;font-size:12px',
              Sel([['on-device', 'On-Device CV (default)'], ['zero-retention', 'Zero-Retention Endpoint']], nc.cvMode, v => saveNutriCfg({ cvMode: v })),
              h.label(h.input({ type: 'checkbox', checked: !!nc.savePhoto, onchange: e => saveNutriCfg({ savePhoto: e.target.checked, zeroRetention: !e.target.checked }) }), ' Save confirmed meal photos')
            ),
            h.small('My Allergens (highlighted red on confirmation sheet):'),
            Row('gap:4px', ...ALG_CODES.map(a => Btn(a, () => { const cur = nc.allergens || [], nx = cur.includes(a) ? cur.filter(x => x !== a) : [...cur, a]; saveNutriCfg({ allergens: nx }); }, { 'data-on': () => (nc.allergens || []).includes(a), style: 'padding:1px 6px;font-size:11px' })))
          )) : null
        );
      },
      () => canOwn() ? Card('display:grid;gap:8px',
        Row('justify-content:space-between', h.b(`Today's Food Log (${enS.val.todayFood.kcal || 0} kcal)`),
          Row('gap:4px',
            SBtn('Snap Meal', () => events.emit('cv:meal', { day: iso(), source: 'energy-hub' }), { 'data-on': 'true' }),
            SBtn('Log Verified', () => openMealConfirm({ proposals: [], src: 'catalog_confirmed' })),
            SBtn('Scan Barcode', scanBar)
          )
        ),
        () => {
          const ms = mealTdS.val; if (!ms.length) return null;
          return G(4, ...ms.map(m => Card('padding:6px 8px;display:grid;gap:3px;border-left:3px solid #10b981',
            Row('justify-content:space-between;font-size:12px',
              h.span(h.b(`${m.label || 'Meal'} · ${m.kcal} kcal`), h.small(` [${m.src || 'confirmed'}]`)),
              SBtn('×', () => deleteMeal(m.day, m.key), { title: 'Delete confirmed meal' })
            ),
            h.small((m.items || []).map(i => `${i.name} ${i.g}g`).join(' · ')),
            m.algHits?.length ? h.small({ style: 'color:#ef4444' }, `⚠ Allergen hit: ${m.algHits.join(', ')}`) : null
          )));
        },
        h.details(h.summary('Quick Manual Macro Override'), Row('margin-top:6px', kI, pI, cI, fI, fbI, h.label({ style: 'font-size:12px' }, cChk, ' Complete day'), Btn('+ Add', () => logF(true), { 'data-on': 'true' }), Btn('Set Total', () => logF(false))))
      ) : h.small({ class: 'pk-card' }, 'Read-only nutrition view — intake logging disabled.')
    );
  };

  const renderSteps = () => () => {
    const s = stpS.val, pct = Math.min(100, Math.round(s.today / Math.max(1, s.target) * 100)), isOwn = canOwn();
    const open = () => {
      const tIn = h.input({ type: 'number', step: 500, value: s.target, disabled: !isOwn, style: 'width:84px' });
      const stC = h.input({ type: 'checkbox', checked: s.showStreak, onchange: e => patchProf({ 'goals.streak': e.target.checked }) });
      const sh = ui.sheet(G(8, h.h3({ style: 'margin:0' }, 'Daily Steps'),
        isOwn ? Row('gap:8px', h.label('Target ', tIn), h.label(stC, ' Show streak'), Btn('Save', async () => { await patchProf({ 'goals.steps': Math.max(500, +tIn.value || 8000), 'goals.streak': stC.checked }); sh?.close?.(); }, { 'data-on': 'true' })) : h.small(`Target: ${s.target.toLocaleString()} steps (read-only)`),
        ...s.hist.map(x => Row('justify-content:space-between;font-size:13px', h.span(x.day), h.b(`${x.steps.toLocaleString()} steps`)))
      ));
    };
    return h.div({ style: 'display:flex;gap:12px;align-items:center;cursor:pointer', onclick: open },
      h.div({ style: `width:48px;height:48px;border-radius:50%;display:grid;place-items:center;background:conic-gradient(var(--ac) ${pct}%, #8883 0)` }, h.div({ style: 'width:36px;height:36px;border-radius:50%;background:var(--bg);display:grid;place-items:center;font-size:11px;font-weight:700' }, `${pct}%`)),
      h.div(h.b(`${s.today.toLocaleString()} / ${s.target.toLocaleString()} steps`), h.div(h.small(s.showStreak ? `Streak: ${s.streak}d · Tap for details` : 'Tap for 14d history')))
    );
  };

  const renderSleep = () => {
    const defB = state.wearableSleep?.bedMin != null ? fM(state.wearableSleep.bedMin) : '23:00';
    const wIn = h.input({ name: 'wake', type: 'time', value: () => alDraft.val ? fM(alDraft.val.wakeMin) : state.wearableSleep?.wakeMin != null ? fM(state.wearableSleep.wakeMin) : '07:00' });
    const fm = h.form({
      class: 'pk-card', style: 'display:grid;gap:8px',
      onsubmit: async e => {
        e.preventDefault(); if (!canOwn()) return;
        const fd = Object.fromEntries(new FormData(fm)), bM = toM(fd.bed), wM = toM(fd.wake), lM = +fd.lat || 0, aM = +fd.awake || 0;
        const net = Math.max(0, ((wM - bM + 1440) % 1440) - lM - aM), nap = net < 240, day = fd.day || iso();
        const dr = alDraft.val?.day === day ? { alarmFiredMin: alDraft.val.alarmFiredMin, trigger: alDraft.val.trigger, snoozes: alDraft.val.snoozes } : {};
        await putBio(day, 'sleep', nap ? `nap:${Date.now()}` : 'manual', net, { bedMin: bM, wakeMin: wM, latMin: lM, awakeMin: aM, nap, src: 'manual', ...dr });
        if (dr.trigger) alDraft.val = null;
        if (!nap) { rJit('sleep_wind', 'acted'); if (slpS.val.jetlag > 45) rJit('sleep_jetlag', 'acted'); }
        events.emit('biometrics:daily', { day, kind: 'sleep', net, nap }); ui.toast(nap ? `Nap logged (${net}m)` : `Sleep saved (${(net / 60).toFixed(1)}h)`);
      }
    },
      h.b('Sleep Logger'),
      () => alDraft.val ? h.small({ style: 'color:var(--ac)' }, `Alarm wake pre-filled (${fM(alDraft.val.wakeMin)} · ${alDraft.val.trigger} · snoozes ${alDraft.val.snoozes})`) : null,
      Row('', h.input({ name: 'day', type: 'date', value: iso() }), h.label('Bed ', h.input({ name: 'bed', type: 'time', value: defB })), h.label('Wake ', wIn), h.input({ name: 'lat', type: 'number', value: 15, style: 'width:62px', placeholder: 'Lat m' }), h.input({ name: 'awake', type: 'number', value: 10, style: 'width:68px', placeholder: 'Awake m' }), h.button({ type: 'submit', 'data-on': 'true' }, 'Save'))
    );
    return G(12,
      () => {
        const s = slpS.val, p = s.prefs, al = p.alarm, ac = s.alarmCtx, ns = nsS.val, isOwn = canOwn();
        const svP = async nx => {
          if (!canOwn()) return; const u = {};
          if ('rem' in nx) u['goals.sleepRem'] = !!nx.rem; if ('mask' in nx) u['goals.sleepMask'] = nx.mask;
          if ('wake' in nx) u['goals.wakeTargetMin'] = toM(nx.wake); if ('wind' in nx) u['goals.windMin'] = toM(nx.wind);
          if ('sleepMin' in nx) u['goals.sleepMin'] = cl(Math.round(+nx.sleepMin || 480), 240, 720);
          if ('windDownMin' in nx) u['goals.windDownMin'] = cl(Math.round(+nx.windDownMin || 45), 10, 120);
          if ('alarm' in nx) u['goals.alarm'] = nx.alarm;
          lAlSig = lRmSig = ''; await patchProf(u);
        };
        const svAl = pt => {
          if (!canOwn()) return; const na = { ...al, ...pt }, u = { alarm: na };
          if ('deadlineMin' in pt) u.wake = fM(na.deadlineMin), u.wind = fM(na.deadlineMin - (p.sleepMin || 480) - (p.windDownMin || 45));
          return svP(u);
        };
        return Card('display:grid;gap:8px',
          Row('justify-content:space-between', h.b(`Sleep Consistency Score: ${s.scs}/100`), h.small(`7d Avg ${s.avgH}h · Social Jetlag ${s.jetlag}m · Lat ${s.avgLat}m`)),
          s.avgLat > 30 || s.jetlag > 45 ? Card('border-color:#f59e0b', h.b('CBT-I Focus: '), s.avgLat > 30 ? 'High onset latency (>30m): leave bed if awake >20m, return only when sleepy. ' : '', s.jetlag > 45 ? 'Social Jetlag (>45m): anchor weekend wake time within 30m of weekdays.' : '') : null,
          Card('display:grid;gap:6px;padding:8px',
            Row('justify-content:space-between', h.label(h.input({ type: 'checkbox', checked: al.enabled, disabled: !isOwn, onchange: e => svAl({ enabled: e.target.checked }) }), h.b(' Smart Alarm & Wake-Window')), h.small(ac.strictLock ? 'Locked: Strict Deadline (race/travel)' : al.enabled ? `Window ${fM(al.deadlineMin - ac.effective.windowMin)}–${fM(al.deadlineMin)} · Wind-down ${ac.autoWind}` : 'Off')),
            Row('font-size:13px', h.label('Deadline ', h.input({ type: 'time', value: fM(al.deadlineMin), disabled: !isOwn, onchange: e => svAl({ deadlineMin: toM(e.target.value), skipDay: '' }) })), h.label('Win(m) ', h.input({ type: 'number', min: 0, max: 45, step: 5, value: al.windowMin, disabled: !isOwn, style: 'width:54px', onchange: e => svAl({ windowMin: cl(+e.target.value || 0, 0, 45) }) })), Sel(pairs('auto~Auto sensor|staged_os~Staged OS|strict~Strict'), al.sensorMode, v => svAl({ sensorMode: v }), { disabled: !isOwn }), Sel(pairs('off~No snooze|single5~1×5m cap|ramp~Gentle ramp'), al.snooze, v => svAl({ snooze: v }), { disabled: !isOwn }), h.label('Ramp(s) ', h.input({ type: 'number', min: 10, max: 120, value: al.rampS, disabled: !isOwn, style: 'width:56px', onchange: e => svAl({ rampS: cl(+e.target.value || 45, 10, 120) }) }))),
            Row('gap:4px', ...DAYS.map((d, i) => Btn(d, () => svAl({ daysMask: al.daysMask ^ (1 << i) }), { 'data-on': () => !!((al.daysMask >> i) & 1), disabled: !isOwn, style: 'padding:2px 6px;font-size:11px' })), h.label({ style: 'margin-left:6px;font-size:12px' }, h.input({ type: 'checkbox', checked: al.promptHrvOnWake, disabled: !isOwn, onchange: e => svAl({ promptHrvOnWake: e.target.checked }) }), ' Morning HRV handoff'), h.label({ style: 'font-size:12px' }, ' Max drift(m) ', h.input({ type: 'number', min: 15, max: 90, value: al.maxJetlagShiftMin, disabled: !isOwn, style: 'width:50px', onchange: e => svAl({ maxJetlagShiftMin: cl(+e.target.value || 45, 15, 90) }) }))),
            isOwn && ac.bridgeMin != null ? Row('gap:8px;font-size:12px;color:#f59e0b', h.span(`Wake shifts ${ac.driftMin}m from 14d anchor (> ${al.maxJetlagShiftMin}m SCS cap).`), Btn(`Bridge Wake (${fM(ac.bridgeMin)})`, () => { svAl({ deadlineMin: ac.bridgeMin }); ui.toast(`Bridged wake to ${fM(ac.bridgeMin)}`); }, { style: 'padding:2px 8px' })) : null,
            isOwn && ac.recoveryOffer ? Row('gap:8px;font-size:12px;color:var(--ac)', h.span(rdS.val.ctx.includes('illness') ? 'Illness active — suspend next non-essential alarm?' : `Low 7d sleep (${s.avgH}h) — widen wake window?`), Btn('Recovery Shift', () => rdS.val.ctx.includes('illness') ? (svAl({ skipDay: iso(nextAlTs(al.deadlineMin, al.daysMask, '')) }), ui.toast('Next morning alarm suspended')) : (svAl({ windowMin: 45, deadlineMin: nm(al.deadlineMin + 30) }), ui.toast('Recovery Shift applied (+30m / 45m window)')), { style: 'padding:2px 8px' })) : null,
            isOwn && !state.phoneId && al.enabled ? G(6, h.small({ style: 'padding-top:4px;border-top:1px dashed #8884;font-size:12px' }, 'Web fallback (no companion paired): keep plugged in & tab open for Nightstand arousal wake.'),
              ns.ringing ? Row('gap:8px', h.b(`Wake (${ns.trigger})`), Btn('Dismiss', dismissAl, { 'data-on': 'true' }), ac.effective.snooze !== 'off' && (ac.effective.snooze !== 'single5' || ns.snoozes < 1) ? Btn('Snooze 5m', snoozeAl) : null)
                : Row('gap:8px', Btn(ns.on ? `Nightstand Armed (${fM(al.deadlineMin)})` : 'Arm Web Nightstand', () => ns.on ? stopNS() : startNS(), { 'data-on': () => ns.on }), ns.on && ns.troughHr ? h.small(`HR trough ${ns.troughHr} bpm`) : null)
            ) : null
          ),
          Row('gap:8px',
            h.label(h.input({ type: 'checkbox', checked: p.rem, disabled: !isOwn, onchange: async e => { if (!canOwn()) return; if (e.target.checked && !(await ensureProf(['goals.wakeTargetMin', 'goals.sleepMin'], { why: 'Needed to anchor circadian wake and wind-down reminders.' }))) return e.target.checked = false; await svP({ rem: e.target.checked }); } }), ' Circadian Reminders (JITAI)'),
            h.input({ type: 'time', value: p.wind, disabled: !isOwn, onchange: e => svP({ wind: e.target.value }) }),
            h.input({ type: 'time', value: p.wake, disabled: !isOwn, onchange: e => svP({ wake: e.target.value }) }),
            h.label({ style: 'font-size:12px' }, 'Goal(h) ', h.input({ type: 'number', min: 4, max: 12, step: .5, value: +(p.sleepMin / 60).toFixed(1), disabled: !isOwn, style: 'width:52px', onchange: e => svP({ sleepMin: (+e.target.value || 8) * 60 }) }))
          ),
          h.details(h.summary('Bedroom Environment Checklist'), G(4, ...BED_CHK.map((l, i) => h.label({ style: i ? '' : 'margin-top:6px' }, h.input({ type: 'checkbox', checked: !!((p.mask >> i) & 1), disabled: !isOwn, onchange: () => svP({ mask: p.mask ^ (1 << i) }) }), ` ${l}`))))
        );
      },
      () => canOwn() ? fm : h.small({ class: 'pk-card' }, `Read-only sleep view (${state.activeRole || 'delegated'}) — manual logging disabled.`),
      () => canOwn() ? Card('display:grid;gap:6px', h.b('Pre-Sleep Factors (Tap to Log Today)'), Row('', ...FACTORS.map(([k, o]) => Btn(`${k} (${o}h)`, async () => { if (!canOwn()) return; await putBio(iso(), 'factor', `${k}:${o}`, 1, { off_h: o, key: k }); ui.toast(`Logged ${k} (${o}h before bed)`); })))) : null,
      Card('display:grid;gap:4px', h.b('Sleep History'), () => G(4, ...slpS.val.list.map(r => Row('justify-content:space-between;font-size:13px', h.span(`${r.day} ${r.meta.nap ? '[Nap]' : ''} [${r.meta.src || r.key}]${r.meta.trigger ? ` · ${r.meta.trigger}` : ''}`), h.b(`${(r.val / 60).toFixed(1)}h`)))))
    );
  };

  const renderRecovery = () => {
    const svgH = h.div();
    const startCD = (steps, sp) => {
      if (!canOwn()) return; cClk?.(); let i = 0, rem = steps[0][1], lm = Date.now();
      cStep.val = steps[0][0]; cRem.val = rem;
      cClk = clock(async now => {
        rem -= (now - lm) / 1e3; lm = now; cRem.val = Math.max(0, Math.ceil(rem));
        if (rem <= 0) {
          audio.beep(660, 100);
          if (++i < steps.length) rem = steps[i][1], cStep.val = steps[i][0], audio.say(cStep.val);
          else {
            cClk?.(); cClk = null; cStep.val = 'Cooldown complete';
            if (canOwn()) {
              await ex(`INSERT OR IGNORE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,metrics,details,src) VALUES(?,?,?,?,'recovery',?,1,'{}','{}','live')`, [`rec_${Date.now()}`, iso(), Date.now(), steps.reduce((a, b) => a + b[1], 0), sp || 'mobility'], ['sessions']);
              clrRec(); rJit('recovery_check', 'acted', { via: 'cooldown' }); ui.toast('Cooldown logged');
            }
          }
        }
      });
    };
    return G(12,
      Card('display:grid;gap:8px',
        Row('', h.b({ style: 'margin-right:auto' }, '12-Muscle Anatomy & 36–72h Decay'), Btn('Recovery', () => modeS.val = 'recovery', { 'data-on': () => modeS.val === 'recovery' }), Btn('Active Focus', () => modeS.val = 'focus', { 'data-on': () => modeS.val === 'focus' }), Btn('Calendar', () => state.activeView = 'calendar'), Btn('Last Report', () => openRep())),
        () => { ui.slotSvg(svgH, svgAnat(musS.val.now, state.kineActive?.muscle ? [state.kineActive.muscle] : J(musS.val.latestSess?.details, {}).muscles || [])); return svgH; }
      ),
      Card('display:grid;gap:8px', h.b('Soreness (Tap 0–3) & Hard Sets'), () => {
        const isOwn = canOwn();
        return h.div({ style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(115px,1fr));gap:6px' }, ...MUSCLES.map(m => {
          const cur = musS.val.sore[m] || { sev: 0, sets: 0 }, rc = musS.val.now[m] ?? 100;
          const svS = async (sev, sets) => { if (!canOwn()) return; await putBio(iso(), 'soreness', m, sev, { sets, sessionId: musS.val.latestSess?.day === iso() ? musS.val.latestSess.id : null }); clrRec(); rJit('recovery_check', 'acted', { via: 'soreness' }); };
          return Card(`padding:6px;display:flex;justify-content:space-between;align-items:center;border-color:${['#8884', '#10b981', '#f59e0b', '#ef4444'][cur.sev]}`,
            h.span({ style: isOwn ? 'cursor:pointer' : 'default', onclick: () => isOwn && svS((cur.sev + 1) % 4, cur.sets) }, h.b(m), h.div(h.small(`${rc}% · S${cur.sev}`))),
            Btn(`+${cur.sets}`, () => svS(cur.sev, cur.sets + 1), { style: 'padding:2px 6px', disabled: !isOwn })
          );
        }));
      }),
      () => {
        const s = musS.val.latestSess, k = PROTOS[s?.sport] ? s.sport : PROTOS[s?.kind] ? s.kind : 'mobility', st = PROTOS[k], isOwn = canOwn();
        return Card('display:grid;gap:6px',
          Row('justify-content:space-between', h.b(`Recovery Protocol (${k})`), Btn(() => cRem.val ? `${cStep.val} (${cRem.val}s)` : 'Start Cooldown', () => cClk ? (cClk(), cClk = null, cRem.val = 0) : startCD(st, k), { 'data-on': 'true', disabled: !isOwn })),
          ...st.map(([t, sc]) => h.label(h.input({ type: 'checkbox', disabled: !isOwn }), ` ${t} (${Math.round(sc / 60)}m)`))
        );
      }
    );
  };

  const renderLoadInsights = () => {
    const zH = h.div();
    return G(12,
      () => {
        const l = ldS.val, pro = hasPro(), isOwn = canOwn(), ph = resolvePrice();
        return Card('display:grid;gap:6px', h.b('3-Tier Cross-Modality Load'),
          h.div(`Tier 1 (Weekly): ${l.wkLoad} AU · ${l.whoMin} WHO active min (${l.activeDays} active days)`),
          h.div(`Tier 2 (EWMA): 7d ${l.ew7} vs 28d ${l.ew28} (Ratio ${l.ratio}x — steady pacing)`),
          pro ? (() => {
            ui.slotSvg(zH, `<svg viewBox="0 0 100 40" style="width:100%;height:76px;border:1px solid #8883;border-radius:8px"><line x1="0" y1="20" x2="100" y2="20" stroke="#8884" stroke-dasharray="2"/><polyline fill="none" stroke="#2563eb" stroke-width="1.6" vector-effect="non-scaling-stroke" points="${l.z60.map((z, i) => `${(i / 59 * 100).toFixed(1)},${(20 - cl(z, -3, 3) * 5.5).toFixed(1)}`).join(' ')}"/></svg>`);
            return G(6, h.small('Tier 3 (Pro-Lab): 60-Day Rolling Load Z-Score'), zH, h.details(h.summary('Raw Bio-Ledger (14d)'), h.table({ style: 'width:100%;font-size:12px' }, h.tr(...split('Day Load HRV RHR Sleep').map(t => h.th(t))), ...l.ledger.map(r => h.tr(h.td(r.day.slice(5)), h.td(r.load), h.td(r.hrv), h.td(r.rhr), h.td(r.slp))))));
          })() : isOwn ? Card('padding:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap', h.div(h.b('Tier 3: 60-Day Rolling Z-Score & 14d Raw Bio-Ledger'), ph.badge ? h.div(h.small(ph.badge)) : null), Btn(`Unlock Pro-Lab · ${ph.label}`, () => gatePro('tier3_load'), { 'data-on': 'true' })) : h.small('Tier 3 (60d z-score & Raw Bio-Ledger) locked on this vault.')
        );
      },
      () => {
        const ins = insS.val, pro = hasPro(), isOwn = canOwn(), ph = resolvePrice();
        if (pro || !ins.ready) return Card('display:grid;gap:6px', h.b('Load-to-Biometric Insights (AR(1) + BH-FDR)'), ...ins.takeaways.map(t => h.div(t)), h.details(h.summary('Technical AR(1) / FDR Diagnostics'), ins.diag.length ? h.table({ style: 'width:100%;font-size:12px;margin-top:6px' }, h.tr(...split('Biometric|n|r|p|FDR q', '|').map(t => h.th(t))), ...ins.diag.map(d => h.tr(h.td(d.label), h.td(d.n), h.td(d.r), h.td(d.p), h.td(d.q)))) : h.small(`Waiting for 28+ paired days (${ins.nMax}/28).`)));
        const rem = Math.max(0, ins.sigCount - 1), tt = rem > 0 ? `${rem} more personal load-recovery correlation${rem > 1 ? 's' : ''} + 60d Z-Score ready` : `Full ${ins.diag.length}-signal AR(1)/FDR lag diagnostics + 60d Z-Score ready`;
        return Card('display:grid;gap:8px', h.b('Load-to-Biometric Insights (AR(1) + BH-FDR)'), h.div(ins.takeaways[0]),
          rem > 0 ? h.div({ style: 'display:grid;gap:4px;filter:blur(3.5px);user-select:none;opacity:.65', 'aria-hidden': 'true' }, ...Array.from({ length: rem }, (_, i) => h.div(`Personal lag correlation #${i + 2} (${ins.diag[i + 1]?.label || 'Biometric'}) ready in Pro-Lab.`))) : null,
          Card('padding:8px;display:grid;gap:6px;border-color:var(--ac)', Row('justify-content:space-between;align-items:baseline', h.b(tt), ph.badge ? h.small(ph.badge) : null), isOwn ? Btn(`Unlock Your Full Load-Recovery Matrix · ${ph.label}`, () => gatePro('ar1_aha'), { 'data-on': 'true' }) : h.small('Pro-Lab diagnostics locked on this vault.'))
        );
      }
    );
  };

  const renderBodyHrv = () => {
    const hH = h.div(), bH = h.div(), inp = (p, w, s = '.1') => h.input({ type: 'number', ...(s ? { step: s } : {}), placeholder: p, style: `width:${w}px` });
    const [wI, bfI, wsI, mHI, mRI] = [inp('Weight kg', 90), inp('BF %', 68), inp('Waist cm', 80), inp('RMSSD ms', 90), inp('RHR', 66, '')];
    const bfSel = Sel(BF_SRC, 'MANUAL', () => {}, { title: 'Body-fat measurement source (gates Katch-McArdle BMR)' }), csvI = h.textarea({ rows: 2, placeholder: 'Paste raw R-R ms values OR YYYY-MM-DD,rmssd rows' });
    return G(12,
      Card('display:grid;gap:8px',
        () => {
          const s = hrvS.val; ui.slotSvg(hH, svgHrv(s));
          return G(6,
            Row('', h.b('HRV 60-Day Baseline'), s.keys.length > 1 ? Sel(s.keys.map(k => [k]), s.key, v => { hrvK.val = v; recompute(); }) : h.small(s.key || 'none'), h.small(s.calibrated ? `7d ${Math.exp(s.m7).toFixed(0)}ms · CV ${s.cv7}%` : `Building baseline (${s.count}/14d)`)),
            hH, ...s.rejected.map(r => Row('justify-content:space-between', h.small(`Rejected ${r.day} (${r.key}, SQI ${r.meta.sqi ?? 0}%)`), Btn('Inspect Signal', () => events.emit('hrv:inspect', { day: r.day, key: r.key }))))
          );
        },
        () => canOwn() ? G(8,
          Row('', Sel(split('seated supine standing').map(p => [p]), 'seated', v => state.hrvMeta = { ...(state.hrvMeta || {}), posture: v }), mHI, mRI, Btn('Log HRV', async () => {
            if (!canOwn()) return; const v = +mHI.value; if (!(v > 0)) return;
            await putBio(iso(), 'hrv', 'rmssd:manual', +Math.log(v).toFixed(4), { ...(state.hrvMeta || {}), rawMs: v, rhr: +mRI.value || null, sqi: 100, src: 'manual' }, 3);
            rJit('morning_hrv', 'acted', { via: 'manual' }); events.emit('biometrics:daily', { day: iso(), kind: 'hrv' }); mHI.value = ''; ui.toast('Manual HRV saved');
          }, { 'data-on': 'true' })),
          h.details(h.summary('Advanced CSV R-R / Summary Import'), G(6, csvI, Btn('Import CSV', async () => {
            if (!canOwn()) return; const ls = csvI.value.trim().split(/\r?\n/).filter(Boolean), st = [], ns = csvI.value.match(/\b\d+(?:\.\d+)?\b/g)?.map(Number) || [];
            if (ls.length && /^\d{4}-\d{2}-\d{2}/.test(ls[0])) for (const l of ls) { const [d, v] = l.split(/[,;\t ]+/); if (+v > 0) st.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'hrv','rmssd:csv',?,?,3)`, [d, +Math.log(+v).toFixed(4), JS({ rawMs: +v, sqi: 100, src: 'csv' })]]); }
            else { const rr = ns.map(x => x > .25 && x < 2.2 ? x * 1e3 : x).filter(x => x >= 250 && x <= 2200); if (rr.length >= 20) st.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'hrv','rmssd:csv',NULL,?,3)`, [iso(), JS({ ...(state.hrvMeta || {}), rr, src: 'csv' })]]); }
            if (st.length) { await db.batch(st, ['daily_bio']); rJit('morning_hrv', 'acted', { via: 'csv' }); csvI.value = ''; ui.toast(`Imported ${st.length} HRV record(s)`); }
          })))
        ) : null
      ),
      Card('display:grid;gap:8px', h.b('Body Composition (7d Rolling Median)'),
        () => canOwn() ? Row('', wI, bfI, bfSel, wsI, Btn('Log', async () => {
          if (!canOwn()) return; const w = +wI.value; if (!(w > 0)) return;
          const bf = bfI.value ? +bfI.value : null, bfSrc = bf != null ? bfSel.value : 'MANUAL', lbm = bf != null ? +(w * (1 - bf / 100)).toFixed(1) : null;
          await putBio(iso(), 'body', 'weight', w, { bf, bfSrc, lbm, girths: wsI.value ? { waist: +wsI.value } : {} });
          if (readProf().bio?.kg == null) await patchProf({ 'bio.kg': w });
          events.emit('biometrics:daily', { day: iso(), kind: 'body', w, bf, bfSrc, lbm }); wI.value = bfI.value = wsI.value = ''; ui.toast('Body check-in saved');
        }, { 'data-on': 'true' })) : null,
        () => {
          const b = bodyS.val;
          if (b.med7.length >= 2) {
            const all = b.med7.flatMap(x => [x.raw, x.m]), mn = Math.min(...all) - .5, mx = Math.max(...all) + .5;
            const Y = v => (34 - (v - mn) / (mx - mn || 1) * 30).toFixed(1), X = i => (4 + i / (b.med7.length - 1) * 92).toFixed(1);
            ui.slotSvg(bH, `<svg viewBox="0 0 100 38" style="width:100%;height:72px">${b.med7.map((p, i) => `<circle cx="${X(i)}" cy="${Y(p.raw)}" r="1.2" fill="#94a3b8"/>`).join('')}<polyline fill="none" stroke="#2563eb" stroke-width="2" vector-effect="non-scaling-stroke" points="${b.med7.map((p, i) => `${X(i)},${Y(p.m)}`).join(' ')}"/></svg>`);
          }
          return h.div(b.latest ? h.small(`Latest: ${b.latest.val}kg · 7d Median: ${b.med7[b.med7.length - 1]?.m.toFixed(1)}kg${b.latest.meta.lbm ? ` · LBM ${b.latest.meta.lbm}kg (${b.latest.meta.bfSrc || 'MANUAL'})` : ''}`) : h.small('No body entries yet'), bH);
        }
      )
    );
  };

  // Event Bus & Lifecycle
  const onNotif = async a => {
    const ty = String(a?.type || a?.action || '');
    if (ty === 'alarm:dismiss') {
      if (!canOwn()) return;
      const ts = a?.ts || Date.now(), d = new Date(ts), day = iso(ts), wm = d.getHours() * 60 + d.getMinutes();
      const pt = { alarmFiredMin: wm, trigger: a?.trigger || a?.data?.trigger || 'deadline', snoozes: +(a?.snoozes ?? a?.data?.snoozes ?? 0) };
      alDraft.val = { day, wakeMin: wm, ...pt }; rJit('sleep_wake', 'acted', { via: 'alarm' });
      const cur = (await q(`SELECT key,meta FROM daily_bio WHERE day=? AND kind='sleep' ORDER BY prio ASC LIMIT 1`, [day]))[0];
      if (cur) await ex(`UPDATE daily_bio SET meta=? WHERE day=? AND kind='sleep' AND key=?`, [JS({ ...J(cur.meta, {}), ...pt }), day, cur.key], ['daily_bio']).catch(() => {});
      if (slpS.val.prefs.alarm.promptHrvOnWake) propHrv(true);
      return;
    }
    const id = String(a?.id || '');
    if (a?.actionId === 'OPEN') { if (/^(jitai:)?(sleep|jetlag)/.test(id)) state.activeView = 'sleep-suite'; else if (id.startsWith('cal:')) state.activeView = 'calendar'; }
  };

  events.on('ble:hr', f => {
    const ns = nsS.val, e = slpS.val.alarmCtx.effective;
    if (!ns.on || ns.ringing || !f?.bpm || e.windowMin <= 0 || e.sensorMode === 'strict') return;
    const now = Date.now(); nHr = [...nHr, { ts: now, bpm: f.bpm }].filter(x => now - x.ts <= 6e4);
    if (nHr.length < 5) return;
    const avg = mean(nHr.map(x => x.bpm)), wS = ns.deadlineTs - e.windowMin * 6e4;
    if (now < wS) { const tr = ns.troughHr == null ? Math.round(avg) : Math.min(ns.troughHr, Math.round(avg)); if (tr !== ns.troughHr) nsS.val = { ...ns, troughHr: tr }; }
    else if (now < ns.deadlineTs && ns.troughHr != null && avg >= ns.troughHr + 5) fireAl('arousal_hr');
  });
  events.on('meal:proposed', payload => openMealConfirm(payload));
  events.on('db:changed', t => {
    if (t.some(x => x === '*' || x === 'vault_items')) entRev.val++;
    if (t.some(x => /^(\*|daily_bio|sessions|schedule|kv_cfg|profile|vault_items)$/.test(x))) recompute(), loadCal();
  });
  events.on('nutrition:plan', () => (recompute(), loadCal()));
  events.on('entitle:changed', () => entRev.val++);
  events.on('backup:restored', () => (entRev.val++, foodSeeded = false, seedFoods(), recompute(), loadCal()));
  events.on('biometrics:daily', async d => { await recompute(); loadCal(); d?.kind !== 'hrv' ? propHrv(false) : rJit('morning_hrv', 'acted', { via: 'sync' }); });
  events.on('wearable:sync', async () => { await recompute(); loadCal(); propHrv(false); });
  events.on('training:load', async d => {
    const fresh = d?.id && !d.deleted && !d.updated;
    if (fresh) await reconcileSch(d);
    await recompute(); loadCal();
    if (fresh) { if (!repMute) openRep(d.id); schedRecNudge(); }
  });
  events.on('notify:action', onNotif); events.on('native:action', onNotif);

  const dispose = () => {
    cClk?.(); cClk = null; clrRec(); stopNS(); dragR = null;
    for (const u of tempUrls) try { URL.revokeObjectURL(u); } catch {}
    tempUrls.clear();
  };
  defer(dispose); seedFoods(); recompute();

  return {
    facets: [
      { kind: 'widget', id: 'readiness', title: 'Readiness & Load', prio: 10, render: renderHomeReadiness },
      { kind: 'widget', id: 'energy', title: 'Fuel & Fluid', prio: 20, render: renderEnergyWidget },
      { kind: 'widget', id: 'steps', title: 'Daily Steps', prio: 25, render: renderSteps },
      { kind: 'tab', id: 'calendar', pillar: 'Train', title: 'Calendar', render: renderCalendar },
      { kind: 'tab', id: 'sleep-suite', pillar: 'Sleep', title: 'Sleep & SCS', render: renderSleep },
      { kind: 'tab', id: 'rec-hub', pillar: 'Recovery', title: 'Anatomy & Recovery', render: renderRecovery },
      { kind: 'tab', id: 'load-insights', pillar: 'Recovery', title: 'Load & Insights', render: renderLoadInsights },
      { kind: 'tab', id: 'energy-hub', pillar: 'Body/More', title: 'Fuel & Fluid', render: renderEnergyHub },
      { kind: 'tab', id: 'body-hrv', pillar: 'Body/More', title: 'Body & HRV', render: renderBodyHrv }
    ],
    dispose
  };
}
