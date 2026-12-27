/**
 * @fileoverview Systemic physiology, readiness, 3-tier load, AR(1) statistical insights, HRV, circadian sleep, Smart Alarms & Wake-Window Policy, body composition, steps, 12-muscle recovery, Energy/Macro/Hydration Target Engine (Bootstrap + Adaptive TDEE Loop + Nutrition Plan integration), Unified Cross-Domain Interactive Calendar (Month/Week/Agenda, Home 7d mini-strip, drag/touch reschedule + block shift, auto-reconcile, readiness-aware auto-adapt, Day-Inspector sheet, nav:change deep launch, RFC 5545 .ics export), Flexible Scheduling, Master Profile / Staged JIT / Adaptive Refresh integration, Unified Entitlements, RBAC, Paywall Placement, and Pricing Localization cartridge.
 *
 * - Consumes Master Profile (`state.profile` / `ctx.profile`) replacing standalone `sleep_prefs`, `step_cfg`, and `report_mute` `kv_cfg` rows (`goals.steps`, `goals.streak`, `goals.sleepMin`, `goals.wakeTargetMin`, `goals.sleepMask`, `goals.sleepRem`, `goals.windMin`, `goals.windDownMin`, `goals.alarm`, `privacy.reportMute`, `bio.cycleTrack`, `bio.kg`, `bio.sex`, `bio.age`, `bio.hCm`, `hr.rhr`).
 * - Implements the Energy, Macro & Hydration Target Engine over existing `daily_bio` (`kind='body'`, `kind='intake'`, `kind='nutrition'`), `sessions`, `schedule` (including `kind='meal'`), and `kv_cfg('energy_cfg')` with zero new SQLite tables: validity-gated Katch-McArdle (`bfSrc IN ('DXA','BODPOD','MULTI_FREQ_BIA')`) vs Mifflin-St Jeor BMR, Anti-Double-Count TDEE policy, clamped goal offsets & physiological floors, `BMI >= 30` reference-weight macro/beverage allocation, optional iso-caloric `+15%` high-sRPE carb periodization, explicit direct-beverage hydration labeling, and the Day 21+ Closed-Loop Adaptive TDEE engine (Days 1–7 stabilization exclusion, `>=11/14` complete food days + `>=6` weigh-ins with `>=3` per 7-day half sufficiency gate, `alpha=0.35` EMA clamped to `+/-150 kcal`, and 14-day `Apply` / `Keep Current` check-in card), publishing `state.energyTarget` and `state.bodyMed7Kg`.
 * - Integrates `features/nutrition.js` over the 6-table spine: reads `daily_bio(kind='nutrition')` and `schedule(kind='meal')` during sleep/readiness/calendar passes, auto-tags heavy dinners (`kcal >= 600` within 3h of bedtime) inside `sleep-factors` (`daily_bio` `kind='factor'`), supplies 7d median bodyweight (`state.bodyMed7Kg` / `state.energyTarget.wKg`) for nutrition target defaults, reflects 7d weekly energy adherence across Readiness/Fuel/Calendar views, and reacts to `nutrition:plan` events.
 * - Gates circadian reminder toggles via `ctx.profile.ensure(['goals.wakeTargetMin', 'goals.sleepMin'])` and surfaces inline `ctx.profile.ensure(['bio.cycleTrack'], { mode: 'inline' })` once when `bio.sex === 'f'`.
 * - Dispatches `ctx.profile.propose(...)` on >=4 bpm 14d RHR shift (`hr.rhr`), >=3% or >=2 kg 7d median weight drift (`bio.kg`), 28d step-goal drift (`goals.steps`: >125% or <65%), and >45m 28d circular wake-target drift (`goals.wakeTargetMin`).
 * - Computes strictly partitioned `(metric:method)` HRV baselines (`state.hrvReadiness`), 5-signal daily readiness (`state.dailyReadiness`), 3-tier cross-modality load (`state.cardioLoad`), and 28d-gated lag-1 AR(1)-prewhitened Fisher-z + Benjamini-Hochberg FDR insights (`state.loadInsights`).
 * - Owns the Unified Cross-Domain Interactive Calendar, Unified Cross-Platform Entitlements (`ctx.entitle`), cryptographic RBAC bitmasks (`ctx.can`), JITAI nudge delegation (`ctx.jitai`), Smart Alarms & Web Nightstand fallback, HRV/Sleep/Body/Steps suites, and bilateral 12-muscle anatomy/recovery engine.
 */
export default function init(ctx) {
  const { van, state, capabilities, entitle, can: rawCan, db, mesh, notify, sched, jitai, audio, ui, clock, wake, events, defer, profile } = ctx;
  const { tags: h, state: vState } = van;

  const P_WRITE_PLAN = 4, P_WRITE_OWN = 16;
  const PRO_CAP = 'opt-in:pro-lab';

  const MUSCLES = ['chest', 'lats', 'traps', 'delts', 'biceps', 'triceps', 'forearms', 'core', 'quads', 'hams', 'glutes', 'calves'];
  const M_PATHS = {
    traps: 'M-2,24 L-12,26 L-15,32 L-2,31 Z', delts: 'M-15,32 L-25,36 L-27,48 L-18,48 Z',
    chest: 'M-2,32 L-17,33 L-17,48 L-2,47 Z', lats: 'M-17,48 L-22,52 L-16,70 L-13,64 Z',
    biceps: 'M-20,49 L-28,49 L-31,66 L-23,66 Z', triceps: 'M-28,50 L-33,52 L-35,66 L-31,66 Z',
    forearms: 'M-24,68 L-34,68 L-38,88 L-30,88 Z', core: 'M-2,49 L-14,49 L-12,77 L-2,77 Z',
    glutes: 'M-14,76 L-21,82 L-19,95 L-13,90 Z', quads: 'M-3,80 L-16,80 L-18,116 L-5,116 Z',
    hams: 'M-16,86 L-21,94 L-20,115 L-17,115 Z', calves: 'M-6,120 L-16,120 L-15,146 L-8,146 Z'
  };
  const CONTEXTS = ['illness', 'injury', 'travel', 'taper', 'race'];
  const FACTORS = [['caffeine', -6], ['alcohol', -3], ['meal', -2], ['screen', -1]];
  const BED_CHECKS = ['Dark room', 'Cool 16–19°C', 'No screens 45m', 'Consistent wake', 'Quiet / white noise'];
  const DAYS_LBL = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  const MON_LBL = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
  const CAL_KINDS = ['cardio', 'strength', 'kine', 'recovery', 'deload', 'taper', 'race', 'rest', 'note'];
  const KIND_COL = {
    cardio: '#2563eb', strength: '#7c3aed', kine: '#0d9488', recovery: '#10b981',
    deload: '#64748b', taper: '#f59e0b', race: '#ef4444', rest: '#94a3b8', note: '#0ea5e9', meal: '#84cc16'
  };
  const VALID_BF_SRC = new Set(['DXA', 'BODPOD', 'MULTI_FREQ_BIA']);
  const BF_SOURCES = [
    ['MANUAL', 'Self-estimate'], ['CONSUMER_BIA', 'Consumer scale'], ['NAVY', 'US Navy tape'],
    ['MULTI_FREQ_BIA', 'Multi-freq BIA (clinical)'], ['BODPOD', 'BodPod'], ['DXA', 'DXA scan']
  ];
  const ACT_FACTORS = [
    [1.20, 'Sedentary (1.20)'], [1.375, 'Lightly Active (1.375)'], [1.55, 'Moderately Active (1.55)'], [1.725, 'Very Active (1.725)']
  ];
  const ENERGY_GOALS = [
    ['fat_loss', 'Fat Loss (-10 to -25%)'], ['maintenance', 'Maintenance / Performance (0%)'],
    ['lean_gain', 'Lean Gain (+5 to +15%)'], ['recomp', 'Body Recomp (-5 to 0%)']
  ];
  const ENERGY_MODS = [['sedentary', 'Sedentary'], ['endurance', 'Endurance'], ['strength', 'Strength / Hybrid']];
  const DIET_PREFS = [['balanced', 'Balanced (25–35% fat)'], ['low_carb', 'Low-Carb (~45% fat)'], ['keto', 'Keto (65–70% fat)']];
  const DEF_ENERGY = {
    sex: 'm', age: 32, hCm: 175, actFactor: 1.55, goal: 'maintenance', goalPct: 0,
    modality: 'strength', dietPref: 'balanced', carbCycle: false, targetW: null,
    tdee: null, tdeeMode: 'bootstrap', phaseStart: null, lastEval: null, pendingCheckIn: null
  };
  const DEF_ALARM = {
    enabled: false, deadlineMin: 420, windowMin: 25, daysMask: 62, maxJetlagShiftMin: 45,
    snooze: 'single5', rampS: 45, sensorMode: 'auto', promptHrvOnWake: true, skipDay: ''
  };
  const PROTOCOLS = {
    strength: [['Decompression breathing', 120], ['Worked-muscle static stretch', 180], ['Thoracic / hip opener', 120], ['Protein + hydration', 60]],
    cardio: [['5m easy walk cooldown', 300], ['Calf & hamstring stretch', 120], ['Hip flexor release', 120], ['Electrolytes + carbs', 60]],
    kine: [['Parasympathetic exhale 4-8', 120], ['Gentle spinal wave', 90], ['Hydrate & log soreness', 60]],
    mobility: [['Diaphragmatic reset', 120], ['Joint circles', 90], ['Hydrate', 60]],
    'active-aging': [['Supported balance cooldown', 120], ['Ankle & shoulder mobility', 120], ['Hydrate & rest', 60]]
  };
  const PPP_BANDS = [
    ['GBP', 0.82, /^(GB)$/, /^Europe\/London$/i],
    ['CHF', 0.95, /^(CH|LI)$/, /^Europe\/(Zurich|Vaduz)$/i],
    ['PLN', 2.60, /^(PL)$/, /^Europe\/Warsaw$/i],
    ['EUR', 0.95, /^(DE|FR|IT|ES|NL|BE|AT|IE|FI|PT|GR|LU|EE|LV|LT|SK|SI|HR|CY|MT)$/, /^Europe\/(Berlin|Paris|Rome|Madrid|Amsterdam|Brussels|Vienna|Dublin|Helsinki|Lisbon|Athens|Luxembourg)/i],
    ['CAD', 1.35, /^(CA)$/, /^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax)/i],
    ['AUD', 1.35, /^(AU|NZ)$/, /^(Australia|Pacific\/Auckland)\//i],
    ['JPY', 110, /^(JP)$/, /^Asia\/Tokyo$/i],
    ['KRW', 950, /^(KR)$/, /^Asia\/Seoul$/i],
    ['INR', 35, /^(IN)$/, /^Asia\/(Kolkata|Calcutta)$/i],
    ['BRL', 2.80, /^(BR)$/, /^America\/Sao_Paulo$/i],
    ['MXN', 9.50, /^(MX)$/, /^America\/Mexico_City$/i]
  ];

  const jParse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
  const APP_BILLING = typeof document !== 'undefined' ? jParse(document.getElementById('app')?.textContent, {})?.billing || {} : {};
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const isoDay = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);
  const dayOff = n => isoDay(Date.now() - n * 864e5);
  const addDays = (dayStr, n) => new Date(Date.parse(dayStr + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const diffDays = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);
  const dowOf = dayStr => new Date(dayStr + 'T12:00:00Z').getUTCDay();
  const calRangeOf = (anchor, lens) => {
    if (lens === 'week') {
      const start = addDays(anchor, -((dowOf(anchor) + 6) % 7));
      return { start, end: addDays(start, 6), monthKey: anchor.slice(0, 7) };
    }
    if (lens === 'agenda') return { start: addDays(anchor, -14), end: addDays(anchor, 42), monthKey: anchor.slice(0, 7) };
    const first = anchor.slice(0, 7) + '-01';
    const start = addDays(first, -((dowOf(first) + 6) % 7));
    return { start, end: addDays(start, 41), monthKey: anchor.slice(0, 7) };
  };
  const normMin = m => ((Math.round(m) % 1440) + 1440) % 1440;
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const toMin = hhmm => { const [a, b] = String(hhmm || '00:00').split(':').map(Number); return normMin((a || 0) * 60 + (b || 0)); };
  const fmtMin = m => { const x = normMin(m); return `${String((x / 60) | 0).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
  const icsEsc = s => String(s || '').replace(/\\/g, '\\\\').replace(/([;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
  const proposeJitai = p => jitai?.propose?.(p);
  const recordJitai = (id, act, extra) => jitai?.record?.(id, act, extra);

  // Reactive Entitlement, RBAC, Paywall Immunity & 3-Tier Pricing Localization helpers
  const entRev = vState(0), quoteSnap = vState(null), paywallSnoozeTs = vState(0);
  const can = mask => (state.activeRole, entRev.val, typeof rawCan === 'function' ? Boolean(rawCan(mask)) : (!state.activeRole || state.activeRole === 'owner' ? true : state.activeRole === 'coach' ? Boolean(mask & 7) : Boolean(mask & 3)));
  const canOwn = () => can(P_WRITE_OWN);
  const canPlan = () => can(P_WRITE_PLAN);
  const hasPro = () => (entRev.val, state.entitlementRev, entitle?.has ? Boolean(entitle.has(PRO_CAP)) : Boolean(capabilities?.has?.(PRO_CAP)));
  const isWorkoutActive = () => Boolean(state.cardioActive || state.kineActive || state.strWid);

  // Master Profile (`state.profile` / `ctx.profile`) helpers
  const readProf = () => {
    const r = state.profile;
    const p = r && typeof r === 'object' && 'rawVal' in r ? r.val : r;
    return p && typeof p === 'object' ? p : {};
  };
  const cloneProf = () => jParse(JSON.stringify(readProf()), { v: 1, bio: {}, hr: {}, train: {}, goals: {}, privacy: {}, _meta: {} });
  const profSnap = vState(readProf());
  const cycleInlineNode = vState(null), cycleDismissed = vState(false);
  let cycleEnsureCalled = false;

  const patchProf = async (updates, src = 'manual') => {
    if (!canOwn()) return;
    if (profile?.patch) {
      await profile.patch(updates, src);
    } else {
      const next = cloneProf(), now = Date.now();
      next._meta = next._meta || {};
      for (const [path, val] of Object.entries(updates)) {
        const ks = path.split('.'), k = ks.pop();
        ks.reduce((a, c) => (a[c] = a[c] && typeof a[c] === 'object' ? a[c] : {}), next)[k] = val;
        next._meta[path] = { ts: now, src, snoozeUntil: 0 };
      }
      state.profile = next;
      await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('profile',?)`, [JSON.stringify(next)], ['kv_cfg', 'profile']);
    }
    profSnap.val = readProf();
  };
  const snoozeField = async (path, ms = 7 * 864e5) => {
    if (!canOwn()) return;
    const next = cloneProf();
    next._meta = next._meta || {};
    next._meta[path] = { ...(next._meta[path] || { ts: 0, src: 'default' }), snoozeUntil: Date.now() + ms };
    state.profile = next;
    profSnap.val = next;
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('profile',?)`, [JSON.stringify(next)], ['kv_cfg', 'profile']);
  };
  const ensureProf = (paths, opts) => {
    if (!canOwn()) return Promise.resolve(false);
    if (!profile?.ensure) return Promise.resolve(true);
    return profile.ensure(paths, opts);
  };
  const proposeProf = (path, nextVal, reason, prio = 2) => {
    if (!canOwn() || isWorkoutActive() || !profile?.propose) return;
    profile.propose(path, nextVal, reason, prio);
  };

  const resolveProPrice = () => {
    const skus = APP_BILLING.skus || {};
    const trialDays = skus.pro_y?.trialDays || skus.pro_m?.trialDays || 14;
    const natItems = state.billingCatalog?.items;
    if (Array.isArray(natItems) && natItems.length) {
      const hit = natItems.find(i => i.sku === 'pro_y' || i.sku === 'pro_m') || natItems[0];
      if (hit?.displayPrice) {
        return {
          label: `${hit.displayPrice}/${hit.period || (hit.sku === 'pro_y' ? 'yr' : 'mo')}`,
          badge: hit.introEligible ? `${trialDays}d free trial` : '',
          tier: 'native', est: false
        };
      }
    }
    const q = state.priceQuote || quoteSnap.val;
    if (q && (!q.ts || Date.now() - q.ts < 7 * 864e5)) {
      const plan = q.plans?.pro_m || q.plans?.pro_y || q;
      if (plan?.displayPrice) {
        return {
          label: `${plan.displayPrice}/${plan.period || (q.plans?.pro_m ? 'mo' : 'yr')}`,
          badge: [q.pppBadge ? 'Regional PPP' : '', trialDays ? `${trialDays}d trial` : ''].filter(Boolean).join(' · '),
          tier: 'mor', est: false
        };
      }
    }
    const loc = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
    const reg = (loc.split('-')[1] || '').toUpperCase();
    const tz = (typeof Intl !== 'undefined' && Intl.DateTimeFormat().resolvedOptions().timeZone) || '';
    const band = PPP_BANDS.find(([, , rRe, tzRe]) => rRe.test(reg) || tzRe.test(tz));
    const currency = band ? band[0] : 'USD', mult = band ? band[1] : 1;
    const baseMo = skus.pro_y?.baseUsd ? skus.pro_y.baseUsd / 12 : (skus.pro_m?.baseUsd || 6.99);
    const raw = baseMo * mult;
    let fmt = `$${baseMo.toFixed(2)}`;
    try {
      fmt = new Intl.NumberFormat(loc, { style: 'currency', currency, maximumFractionDigits: mult >= 30 ? 0 : 2 }).format(raw);
    } catch {}
    return { label: `~${fmt}/mo`, badge: `${trialDays}d trial · Est. regional price`, tier: 'intl-ppp', est: true };
  };

  const gatePro = (src, fn = () => { entRev.val++; }) => {
    if (hasPro()) return fn();
    const meta = { src, workoutActive: isWorkoutActive(), priceHint: resolveProPrice() };
    if (entitle?.gate) return entitle.gate(PRO_CAP, meta, () => { entRev.val++; fn(); });
    events.emit('paywall:open', { cap: PRO_CAP, ...meta });
  };

  const snoozeTeaser24h = async () => {
    const until = Date.now() + 864e5;
    paywallSnoozeTs.val = until;
    if (canOwn()) await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('paywall_snooze',?)`, [String(until)], ['kv_cfg']).catch(() => {});
  };

  const nextTs = minOfDay => {
    const m = normMin(minOfDay), d = new Date();
    d.setHours((m / 60) | 0, m % 60, 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d.getTime();
  };
  const nextAlarmTs = (deadlineMin, daysMask, skipDay) => {
    const m = normMin(deadlineMin);
    for (let i = 0; i < 8; i++) {
      const d = new Date(); d.setDate(d.getDate() + i); d.setHours((m / 60) | 0, m % 60, 0, 0);
      if (d.getTime() <= Date.now()) continue;
      if (daysMask && !((daysMask >> d.getDay()) & 1)) continue;
      if (skipDay && isoDay(d.getTime()) === skipDay) continue;
      return d.getTime();
    }
    return nextTs(m);
  };
  const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  const sd = a => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  const med = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
  const erfc = x => {
    const z = Math.abs(x), t = 1 / (1 + 0.3275911 * z);
    const r = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-z * z);
    return x >= 0 ? r : 2 - r;
  };
  const corrAr1 = (xs, ys) => {
    const pre = a => {
      const m = mean(a), z = a.map(v => v - m);
      let num = 0, den = 0;
      for (let i = 1; i < z.length; i++) { num += z[i] * z[i - 1]; den += z[i - 1] * z[i - 1]; }
      const phi = den > 1e-9 ? clamp(num / den, -0.95, 0.95) : 0;
      const e = [];
      for (let i = 1; i < z.length; i++) e.push(z[i] - phi * z[i - 1]);
      return e;
    };
    const ex = pre(xs), ey = pre(ys), n = ex.length;
    if (n < 27) return null;
    const mx = mean(ex), my = mean(ey);
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) { const dx = ex[i] - mx, dy = ey[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
    if (sxx <= 1e-9 || syy <= 1e-9) return null;
    const r = clamp(sxy / Math.sqrt(sxx * syy), -0.999, 0.999);
    const zf = 0.5 * Math.log((1 + r) / (1 - r)) * Math.sqrt(Math.max(1, n - 3));
    const p = Math.min(1, Math.max(1e-6, erfc(Math.abs(zf) / Math.SQRT2)));
    return { n, r: +r.toFixed(3), p: +p.toFixed(4) };
  };
  const circStats = mins => {
    if (!mins.length) return { mid: 0, R: 0 };
    let cs = 0, sn = 0;
    for (const m of mins) { const th = (m / 1440) * 2 * Math.PI; cs += Math.cos(th); sn += Math.sin(th); }
    const R = Math.hypot(cs, sn) / mins.length, mid = ((Math.atan2(sn, cs) * 1440 / (2 * Math.PI)) % 1440 + 1440) % 1440;
    return { mid, R };
  };
  const circDiff = (a, b) => { const d = Math.abs(a - b) % 1440; return Math.min(d, 1440 - d); };
  const signedCircDiff = (target, base) => (((target - base) % 1440) + 2160) % 1440 - 720;

  // --- ENERGY, MACRO & HYDRATION TARGET ENGINE (BOOTSTRAP + ADAPTIVE TDEE LOOP) ---
  const computeEnergyTargets = (cfg, wKg, bfPct, bfSrc, schedHrsToday, highSrpeToday, hiDaysWk, wx) => {
    const w = Math.max(30, Number(wKg) || 75);
    const hCm = Math.max(120, Number(cfg.hCm) || 175);
    const age = Math.max(14, Number(cfg.age) || 32);
    const sex = cfg.sex === 'f' ? 'f' : 'm';
    const kmOk = bfPct > 0 && bfPct < 70 && VALID_BF_SRC.has(bfSrc);
    const bmr = kmOk
      ? 370 + 21.6 * (w * (1 - bfPct / 100))
      : 10 * w + 6.25 * hCm - 5 * age + (sex === 'm' ? 5 : -161);
    // Anti-Double-Count Policy: wearable active kcal are never added on top of active TDEE multiplier
    const bootTdee = Math.round(bmr * clamp(Number(cfg.actFactor) || 1.55, 1.20, 1.725));
    const tdee = cfg.tdeeMode === 'adaptive' && cfg.tdee > 0 ? Math.round(cfg.tdee) : bootTdee;
    const floor = Math.max(sex === 'f' ? 1200 : 1500, bmr);

    let kcal = tdee;
    if (cfg.goal === 'fat_loss') {
      const pct = clamp(Math.abs(Number(cfg.goalPct) || 0.15), 0.10, 0.25);
      const def = clamp(tdee * pct, 2.75 * w, 11.0 * w);
      kcal = Math.max(floor, tdee - def);
    } else if (cfg.goal === 'lean_gain') {
      const pct = clamp(Math.abs(Number(cfg.goalPct) || 0.10), 0.05, 0.15);
      kcal = tdee + clamp(tdee * pct, 2.75 * w, 5.5 * w);
    } else if (cfg.goal === 'recomp') {
      const pct = clamp(Math.abs(Number(cfg.goalPct) || 0.03), 0, 0.05);
      kcal = Math.max(floor, tdee * (1 - pct));
    }
    kcal = Math.round(kcal);

    const hM = hCm / 100, bmi = w / (hM * hM);
    const wRef = bmi >= 30 ? (Number(cfg.targetW) > 35 ? Number(cfg.targetW) : 25 * hM * hM) : w;

    const pGkg = (cfg.goal === 'fat_loss' || cfg.goal === 'recomp') && cfg.modality !== 'sedentary' ? 2.0
      : cfg.modality === 'strength' || cfg.goal === 'lean_gain' ? 1.8
      : cfg.modality === 'endurance' ? 1.6 : 1.1;
    const p = Math.round(pGkg * wRef);

    const fPct = cfg.dietPref === 'keto' ? 0.68 : cfg.dietPref === 'low_carb' ? 0.45 : 0.30;
    const f = Math.round(Math.max(0.65 * wRef, (kcal * 0.20) / 9, (kcal * fPct) / 9));

    const cBase = Math.max(0, (kcal - (4 * p + 9 * f)) / 4);
    const nHi = clamp(hiDaysWk || 2, 1, 6), nRest = 7 - nHi;
    const c = Math.round(cfg.carbCycle
      ? (highSrpeToday ? cBase * 1.15 : Math.max(0, cBase - (0.15 * cBase * nHi) / nRest))
      : cBase);

    const fiber = Math.round(clamp((kcal / 1000) * 14, 22, 45));
    const wxAdd = (wx?.tempC > 25 && wx?.rhPct < 40) ? 500 : (wx?.tempC > 25 || wx?.rhPct < 40) ? 250 : 0;
    const fluidMl = Math.round(Math.min(32 * wRef, 3500) + 500 * (schedHrsToday || 0) + wxAdd);

    return {
      bmr: Math.round(bmr), bmrModel: kmOk ? 'KM' : 'MSJ', bootTdee, tdee, kcal,
      p, f, c, fiber, wRef: +wRef.toFixed(1), bmi: +bmi.toFixed(1),
      carbDay: cfg.carbCycle ? (highSrpeToday ? 'high' : 'rest') : 'base',
      fluidMl, fluidLabel: 'Direct Fluid / Beverage Target (excludes ~20% water from food)',
      wxAdd, schedHrsToday: +(schedHrsToday || 0).toFixed(2)
    };
  };

  const evalAdaptiveTdee = (cfg, foodRows, weightRows, todayStr) => {
    const start = cfg.phaseStart || todayStr;
    const daysInPhase = diffDays(start, todayStr) + 1;
    if (daysInPhase < 21) return { status: 'stabilizing', daysInPhase, neededDays: 21 - daysInPhase };
    if (cfg.lastEval && diffDays(cfg.lastEval, todayStr) < 14) {
      return { status: 'cooldown', daysInPhase, nextIn: 14 - diffDays(cfg.lastEval, todayStr) };
    }

    const bufCut = addDays(start, 7); // Strictly exclude Days 1-7 stabilization buffer
    const winStart = addDays(todayStr, -13);
    const effWinStart = winStart < bufCut ? bufCut : winStart;
    const midSplit = addDays(todayStr, -7);
    const secondStart = addDays(todayStr, -6);

    const validFood = foodRows.filter(r => r.day >= effWinStart && r.day <= todayStr && r.meta?.is_complete_day === true && r.val > 0);
    const wFirst = weightRows.filter(r => r.day >= effWinStart && r.day <= midSplit && r.val > 0);
    const wSecond = weightRows.filter(r => r.day >= secondStart && r.day <= todayStr && r.val > 0);

    if (validFood.length < 11 || (wFirst.length + wSecond.length) < 6 || wFirst.length < 3 || wSecond.length < 3) {
      return {
        status: 'insufficient', daysInPhase,
        foodDays: validFood.length, w1: wFirst.length, w2: wSecond.length
      };
    }

    const eAvg = mean(validFood.map(r => r.val));
    const priorStart = addDays(todayStr, -20), priorEnd = addDays(todayStr, -14);
    const wPrior14 = priorEnd >= bufCut ? weightRows.filter(r => r.day >= (priorStart < bufCut ? bufCut : priorStart) && r.day <= priorEnd && r.val > 0) : [];
    const useFull14 = wPrior14.length >= 3;
    const wStart = med((useFull14 ? wPrior14 : wFirst).map(r => r.val));
    const wEnd = med(wSecond.map(r => r.val));
    const spanDays = useFull14 ? 14 : 7;

    const tdeeObs = eAvg - ((wEnd - wStart) * 7700) / spanDays;
    const prevTdee = cfg.tdee > 0 ? cfg.tdee : 2200;
    const delta = Math.round(clamp(0.35 * (tdeeObs - prevTdee), -150, 150));
    const tdeeNew = Math.max(1100, Math.round(prevTdee + delta));
    const wDelta = +(wEnd - wStart).toFixed(2);
    return {
      status: 'ready', daysInPhase, eAvg: Math.round(eAvg), wDelta, spanDays,
      tdeeObs: Math.round(tdeeObs), prevTdee, tdeeNew, delta,
      summary: `14d avg intake ${Math.round(eAvg)} kcal & ${wDelta >= 0 ? '+' : ''}${wDelta} kg median weight over ${spanDays}d → observed TDEE ~${Math.round(tdeeObs)} kcal (${delta >= 0 ? '+' : ''}${delta} kcal damped).`
    };
  };

  // Reactive snapshots
  const bioRows = vState([]), sessRows = vState([]), hrvKey = vState(''), activeMode = vState('recovery');
  const hrvSnap = vState({ keys: [], days: [], m7: 0, cv7: 0, m60: 0, sd60: 0, swc: [0, 0], calibrated: false, count: 0, rejected: [] });
  const readySnap = vState({ score: 75, text: 'Building baseline', ctx: [], subj: null, lutealAdj: false, reschedOffer: null, wkAdherence: null });
  const loadSnap = vState({ wkLoad: 0, whoMin: 0, ew7: 0, ew28: 0, ratio: 1, activeDays: 0, z60: [], ledger: [] });
  const insightSnap = vState({ ready: false, nMax: 0, sigCount: 0, takeaways: [], diag: [] });
  const energySnap = vState({
    cfg: { ...DEF_ENERGY },
    target: { bmr: 1700, bmrModel: 'MSJ', bootTdee: 2400, tdee: 2400, kcal: 2400, p: 140, f: 80, c: 280, fiber: 34, wRef: 75, bmi: 24.5, carbDay: 'base', fluidMl: 2400, fluidLabel: 'Direct Fluid / Beverage Target (excludes ~20% water from food)', wxAdd: 0, schedHrsToday: 0 },
    todayFood: { kcal: 0, p: 0, f: 0, c: 0, fiber: 0, is_complete_day: false },
    todayFluid: { ml: 0, tempC: null, rhPct: null },
    planToday: null,
    wkAdherence: null,
    adaptive: { status: 'stabilizing', daysInPhase: 1, neededDays: 20 },
    wKg: 75, bfPct: null, bfSrc: 'MANUAL'
  });
  const sleepSnap = vState({
    list: [], scs: 0, jetlag: 0, avgH: 0, avgLat: 0, factors: [],
    prefs: { mask: 0, rem: false, wake: '07:00', wakeTargetMin: null, sleepMin: 480, wind: '22:30', windDownMin: 45, alarm: { ...DEF_ALARM } },
    alarmCtx: { effective: { ...DEF_ALARM }, strictLock: false, bridgeMin: null, driftMin: 0, recoveryOffer: false, autoWind: '22:15' }
  });
  const alarmWakeDraft = vState(null);
  const nightstand = vState({ on: false, ringing: false, trigger: '', snoozes: 0, deadlineTs: 0, troughHr: null });
  const bodySnap = vState({ list: [], med7: [], latest: null });
  const stepSnap = vState({ today: 0, target: 8000, showStreak: true, streak: 0, hist: [] });
  const musSnap = vState({ now: {}, cal7: [], sore: {}, latestSess: null });
  const coolRem = vState(0), coolStep = vState('');

  // Unified Calendar reactive state
  const calLens = vState('month'), calAnchor = vState(isoDay()), calRange = vState(calRangeOf(isoDay(), 'month'));
  const calDays = vState([]), miniDays = vState([]), calIncludeDone = vState(true);
  const moveRow = vState(null), shiftOffer = vState(null);

  let coolClockOff = null, reportMute = false, computing = false, calLoading = false, dragRow = null;
  let lastAlarmSig = '', lastRemSig = '', lastJetlagDay = '', lastMorningHrvDay = '', recNudgeTimer = null;
  let reschedDismissDay = '', lastReschedSig = '';
  let nightClockOff = null, alarmStop = null, nightWake = null, motHandler = null;
  let nightHrBuf = [], nightMotHits = 0, nightSnoozeUntil = 0;

  const saveEnergyCfg = async (patch, resetPhase = false) => {
    if (!canOwn()) return;
    const prev = energySnap.val.cfg, prevKcal = energySnap.val.target.kcal;
    const next = { ...prev, ...patch };
    const nextPreview = computeEnergyTargets(next, energySnap.val.wKg, energySnap.val.bfPct, energySnap.val.bfSrc, 0, false, 2, null);
    const bigShift = prevKcal > 0 && Math.abs(nextPreview.kcal - prevKcal) / prevKcal > 0.20;
    if (resetPhase || (patch.goal && patch.goal !== prev.goal) || bigShift || !next.phaseStart) {
      next.phaseStart = isoDay();
      next.pendingCheckIn = null;
      if (patch.goal && patch.goal !== prev.goal && next.tdeeMode !== 'adaptive') next.tdee = nextPreview.bootTdee;
    }
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('energy_cfg',?)`, [JSON.stringify(next)], ['kv_cfg']);
    await recompute();
  };

  const resolveAdaptiveCheckIn = async apply => {
    if (!canOwn()) return;
    const ad = energySnap.val.adaptive, cfg = energySnap.val.cfg;
    if (ad.status !== 'ready') return;
    const next = {
      ...cfg,
      tdee: apply ? ad.tdeeNew : (cfg.tdee || energySnap.val.target.tdee),
      tdeeMode: apply ? 'adaptive' : cfg.tdeeMode,
      lastEval: isoDay(),
      pendingCheckIn: null
    };
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('energy_cfg',?)`, [JSON.stringify(next)], ['kv_cfg']);
    ui.toast(apply ? `Adaptive TDEE updated to ${ad.tdeeNew} kcal/day` : 'Kept current energy targets for next 14d cycle');
    await recompute();
  };

  const clearRecNudge = () => { if (recNudgeTimer) { clearTimeout(recNudgeTimer); recNudgeTimer = null; } };
  const stopAlarmAudio = () => { alarmStop?.(); alarmStop = null; };
  const stopNightstand = () => {
    stopAlarmAudio();
    nightClockOff?.(); nightClockOff = null;
    if (motHandler) { window.removeEventListener('devicemotion', motHandler); motHandler = null; }
    nightWake?.release?.().catch?.(() => {}); nightWake = null;
    nightHrBuf = []; nightMotHits = 0; nightSnoozeUntil = 0;
    if (nightstand.val.on || nightstand.val.ringing)
      nightstand.val = { on: false, ringing: false, trigger: '', snoozes: 0, deadlineTs: 0, troughHr: null };
  };

  const fireWebAlarm = trigger => {
    if (nightstand.val.ringing) return;
    const eff = sleepSnap.val.alarmCtx.effective;
    nightstand.val = { ...nightstand.val, ringing: true, trigger };
    stopAlarmAudio();
    if (audio?.ramp) alarmStop = audio.ramp(440, eff.rampS || 45);
    else {
      audio?.beep?.(440, 220);
      const id = setInterval(() => audio?.beep?.(440, 220), 1500);
      alarmStop = () => clearInterval(id);
    }
  };

  const dismissWebAlarm = () => {
    const ns = nightstand.val;
    stopNightstand();
    events.emit('native:action', { type: 'alarm:dismiss', ts: Date.now(), trigger: ns.trigger || 'deadline', snoozes: ns.snoozes });
  };

  const snoozeWebAlarm = () => {
    const ns = nightstand.val, eff = sleepSnap.val.alarmCtx.effective;
    if (eff.snooze === 'off' || (eff.snooze === 'single5' && ns.snoozes >= 1)) return;
    stopAlarmAudio();
    const snoozes = ns.snoozes + 1;
    nightSnoozeUntil = Date.now() + 3e5;
    nightstand.val = { ...ns, ringing: false, snoozes };
    events.emit('native:action', { type: 'alarm:snooze', ts: Date.now(), trigger: ns.trigger, snoozes });
    ui.toast('Alarm snoozed 5m (anti-inertia cap)');
  };

  const startNightstand = async () => {
    if (!canOwn()) return;
    const eff = sleepSnap.val.alarmCtx.effective;
    stopNightstand();
    const deadlineTs = nextAlarmTs(eff.deadlineMin, eff.daysMask, eff.skipDay);
    nightWake = await wake?.().catch?.(() => null);
    nightstand.val = { on: true, ringing: false, trigger: '', snoozes: 0, deadlineTs, troughHr: null };

    if (eff.windowMin > 0 && eff.sensorMode !== 'strict' && typeof DeviceMotionEvent !== 'undefined') {
      if (typeof DeviceMotionEvent.requestPermission === 'function') await DeviceMotionEvent.requestPermission().catch(() => {});
      let lastMag = null;
      motHandler = e => {
        const a = e.accelerationIncludingGravity || e.acceleration; if (!a) return;
        const mag = Math.hypot(a.x || 0, a.y || 0, a.z || 0), ns = nightstand.val;
        if (lastMag != null && ns.on && !ns.ringing) {
          const winStart = ns.deadlineTs - eff.windowMin * 6e4;
          if (Date.now() >= winStart && Date.now() < ns.deadlineTs) {
            if (Math.abs(mag - lastMag) > 0.65) { if (++nightMotHits >= 6) fireWebAlarm('arousal_motion'); }
            else nightMotHits = Math.max(0, nightMotHits - 0.25);
          }
        }
        lastMag = mag;
      };
      window.addEventListener('devicemotion', motHandler);
    }

    nightClockOff = clock(now => {
      const ns = nightstand.val;
      if (!ns.on || ns.ringing) return;
      if (nightSnoozeUntil && now >= nightSnoozeUntil) { nightSnoozeUntil = 0; return fireWebAlarm('deadline'); }
      if (!nightSnoozeUntil && now >= ns.deadlineTs) fireWebAlarm('deadline');
    });
  };

  const upsertSched = async row => {
    if (!canPlan()) return;
    const spStr = typeof row.spec === 'string' ? row.spec : JSON.stringify(row.spec || {});
    if (sched?.plan) {
      await sched.plan({
        id: row.id, day: row.day, start_m: row.start_m ?? null, dur_m: row.dur_m ?? 45, prio: row.prio ?? 2,
        kind: row.kind, tpl_id: row.tpl_id ?? null, spec: jParse(spStr, {})
      });
    } else {
      await db.exec(`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,?,?)`,
        [row.id, row.day, row.kind, row.tpl_id ?? null, spStr], ['schedule']);
    }
  };

  const applySoftResched = async (items, swapRecovery = false) => {
    if (!canPlan()) return;
    const today = isoDay(), tomorrow = addDays(today, 1);
    if (sched?.plan) {
      for (const it of items) {
        const sp = jParse(it.spec, {});
        await sched.plan({ ...it, day: tomorrow, spec: { ...sp, status: 'shifted', shiftedFrom: it.day } });
      }
      if (swapRecovery) {
        await sched.plan({
          id: `rec_swap_${today}`, day: today, start_m: items[0]?.start_m ?? null, dur_m: 20, prio: 3,
          kind: 'recovery', tpl_id: null, spec: { title: 'Light Mobility / Recovery', status: 'planned', flex: { shiftD: 0 } }
        });
      }
    } else if (sched?.rippleMissed) {
      await sched.rippleMissed(today);
    } else {
      const stmts = items.map(it => {
        const sp = { ...jParse(it.spec, {}), status: 'shifted', shiftedFrom: it.day };
        return [`UPDATE schedule SET day=?,spec=? WHERE id=?`, [tomorrow, JSON.stringify(sp), it.id]];
      });
      if (swapRecovery) {
        stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,NULL,?)`,
          [`rec_swap_${today}`, today, 'recovery', JSON.stringify({ title: 'Light Mobility / Recovery', status: 'planned' })]]);
      }
      if (stmts.length) await db.batch(stmts, ['schedule']);
    }
    reschedDismissDay = today;
    ui.toast(swapRecovery ? 'Swapped today to light recovery & shifted workouts' : 'Planned workouts shifted via Flexible Scheduler');
    await recompute();
    loadCalendar();
  };

  const maybeProposeMorningHrv = (force = false) => {
    if (!canOwn()) return;
    const today = isoDay();
    if (lastMorningHrvDay === today) return;
    if (bioRows.val.some(b => b.kind === 'hrv' && b.day === today)) return;
    const wakeM = state.sleepScs?.wakeM ?? 420, m = nowMin();
    const diff = signedCircDiff(m, wakeM);
    if (!force && (diff < 0 || diff > 180)) return;
    lastMorningHrvDay = today;
    proposeJitai({
      id: 'morning_hrv', prio: 1, baseMin: normMin(wakeM + 15),
      title: 'Morning HRV & Readiness',
      body: 'Capture a 60s HRV reading or quick readiness check-in to calibrate today.',
      ctxGate: s => !s.hrvTodayDone,
      action: { view: 'body-hrv' }
    });
  };

  const scheduleRecoveryNudge = () => {
    if (!canOwn()) return;
    clearRecNudge();
    const fire = () => {
      if (!canOwn()) return;
      const today = isoDay();
      const hasRecToday = sessRows.val.some(s => s.kind === 'recovery' && s.day === today) || bioRows.val.some(b => b.kind === 'soreness' && b.day === today);
      if (hasRecToday) return;
      proposeJitai({
        id: 'recovery_check', prio: 2, baseMin: normMin(nowMin() + (state.phoneId ? 15 : 0)),
        scheduleOnly: Boolean(state.phoneId), allowMuted: true,
        title: 'Cooldown & Soreness Check',
        body: 'Log worked-muscle soreness or run a brief decompression protocol.',
        ctxGate: s => !s.recTodayDone,
        action: { view: 'rec-hub' }
      });
    };
    if (state.phoneId) fire();
    else recNudgeTimer = setTimeout(fire, 9e5);
  };

  const evalRecoveryAt = (tMs, sessions, soreRows, sysScore) => {
    const sysMul = sysScore < 55 ? 1.25 : sysScore > 80 ? 0.88 : 1;
    const out = {};
    for (const m of MUSCLES) {
      let fat = 0;
      for (const s of sessions) {
        const dtH = (tMs - s.ts) / 36e5;
        if (dtH < 0 || dtH > 96) continue;
        const met = jParse(s.metrics, {}), det = jParse(s.details, {});
        let sets = met.hardSets?.[m] || 0;
        if (!sets && s.kind === 'cardio' && /run|row/.test(s.sport || '') && (m === 'quads' || m === 'hams' || m === 'calves' || m === 'glutes')) sets = Math.min(8, (s.dur_s || 0) / 600);
        if (!sets && det.muscles?.includes(m)) sets = 3;
        if (sets > 0) {
          const rpe = met.rpe ?? 7, tau = (14 + Math.min(14, sets * 1.1 + Math.max(0, rpe - 5) * 1.4)) * sysMul;
          fat += Math.min(70, sets * 7.5) * 0.5 ** (dtH / tau);
        }
      }
      const sr = soreRows.find(r => r.key === m);
      if (sr) {
        const dtH = Math.max(0, (tMs - Date.parse(sr.day + 'T08:00:00Z')) / 36e5);
        if (dtH <= 72) fat += (sr.val || 0) * 11 * 0.5 ** (dtH / (20 * sysMul));
      }
      out[m] = Math.max(0, Math.min(100, Math.round(100 - fat)));
    }
    return out;
  };

  // --- UNIFIED CROSS-DOMAIN INTERACTIVE CALENDAR PROJECTION & ACTIONS ---
  const targetMusclesFor = (row, sp) => {
    if (Array.isArray(sp.muscles) && sp.muscles.length) return sp.muscles.filter(m => MUSCLES.includes(m));
    if (row.kind === 'cardio' && /run|row/i.test(`${sp.sport || ''} ${sp.title || ''}`)) return ['quads', 'hams', 'calves', 'glutes'];
    if (row.kind === 'strength') return MUSCLES;
    return [];
  };

  const evalAdapt = (day, row, sp, projRec, dayBio, todayStr) => {
    if (!['cardio', 'strength'].includes(row.kind)) return null;
    if (sp.status === 'done' || sp.status === 'skipped' || sp.status === 'shifted' || sp.adapted) return null;
    const reasons = [];
    if (day === todayStr) {
      const rd = readySnap.val;
      if (rd.ctx.includes('illness')) reasons.push('Illness logged');
      else if (rd.ctx.includes('injury')) reasons.push('Injury context');
      else if (rd.score < 55) reasons.push(`Low readiness (${rd.score})`);
    } else if (dayBio.ctx.includes('illness') || dayBio.ctx.includes('injury')) {
      reasons.push(dayBio.ctx.includes('illness') ? 'Illness logged' : 'Injury context');
    }
    if (projRec) {
      const tm = targetMusclesFor(row, sp);
      const lowM = tm.filter(m => (projRec.map[m] ?? 100) < 50);
      if (lowM.length) reasons.push(`Low recovery: ${lowM.slice(0, 2).join('/')}`);
    }
    return reasons.length ? reasons.join(' · ') : null;
  };

  const projectCycleLabel = (day, todayStr) => {
    const prof = readProf();
    if (prof.bio?.cycleTrack === false) return '';
    const ph = String(state.cyclePhase || '');
    if (!ph && state.cycleDay == null && !state.cycleStart) return '';
    if (day === todayStr && ph) return ph;
    let cDay = null;
    if (state.cycleStart) cDay = diffDays(state.cycleStart, day);
    else if (Number.isFinite(+state.cycleDay) && +state.cycleDay > 0) cDay = (+state.cycleDay - 1) + diffDays(todayStr, day);
    if (cDay == null || diffDays(todayStr, day) < 0) return '';
    const mod = ((cDay % 28) + 28) % 28;
    return mod >= 14 ? 'luteal (est)' : mod < 5 ? 'menstrual (est)' : 'follicular (est)';
  };

  const mergeByDay = (a, b, ses, sch, bio, sessRecent, soreRecent, sysScore) => {
    const todayStr = isoDay(), days = [];
    const map = new Map();
    const total = Math.max(0, diffDays(a, b)) + 1;
    for (let i = 0; i < total; i++) {
      const d = addDays(a, i);
      const obj = {
        day: d, done: [], plan: [], meals: [], load: 0, hasPr: false,
        bio: { hrvMs: null, hrvDip: false, rhr: null, slpH: null, slpDip: false, readiness: null, ctx: [], factors: [], soreCount: 0, steps: null, kcalIn: null, planKcal: null, nutriAdh: null, fluidMl: null },
        projRec: null, cycleLbl: projectCycleLabel(d, todayStr),
        hasSpan: false, adaptCount: 0
      };
      if (d >= todayStr && diffDays(todayStr, d) <= 7) {
        const rm = evalRecoveryAt(Date.parse(d + 'T12:00:00Z'), sessRecent, soreRecent, sysScore);
        obj.projRec = { avg: Math.round(mean(Object.values(rm))), map: rm };
      }
      map.set(d, obj);
      days.push(obj);
    }

    const hrvBase = hrvSnap.val;
    for (const s of ses) {
      const cell = map.get(s.day); if (!cell) continue;
      const met = jParse(s.metrics, {}), det = jParse(s.details, {});
      const load = Math.round(s.srpe ?? s.trimp ?? (s.dur_s || 0) / 60);
      const pr = Boolean(met.pr || det.pr);
      cell.done.push({ ...s, met, det, load, pr });
      if (['cardio', 'strength', 'kine'].includes(s.kind)) cell.load += load;
      if (pr) cell.hasPr = true;
    }

    for (const r of sch) {
      const cell = map.get(r.day); if (!cell) continue;
      const sp = jParse(r.spec, {});
      if (r.kind === 'meal') {
        cell.meals.push({ ...r, sp });
        if (sp.kcal > 0) cell.bio.planKcal = (cell.bio.planKcal || 0) + Math.round(sp.kcal);
      } else {
        cell.plan.push({ ...r, sp });
        if (['deload', 'taper', 'race'].includes(r.kind)) cell.hasSpan = true;
      }
    }

    for (const row of bio) {
      const cell = map.get(row.day); if (!cell) continue;
      const m = jParse(row.meta, {});
      if (row.kind === 'hrv' && row.val != null && !m.rejected) {
        if (!hrvBase.key || row.key === hrvBase.key || cell.bio.hrvMs == null) {
          cell.bio.hrvMs = Math.round(Math.exp(row.val));
          if (hrvBase.swc?.[0] && row.val < hrvBase.swc[0]) cell.bio.hrvDip = true;
        }
      } else if (row.kind === 'rhr' && row.val > 0) {
        cell.bio.rhr = Math.round(row.val);
      } else if (row.kind === 'sleep' && !m.nap && row.val > 0) {
        const hVal = +(row.val / 60).toFixed(1);
        cell.bio.slpH = hVal;
        if (hVal < 6 || (m.latMin || 0) > 30) cell.bio.slpDip = true;
      } else if (row.kind === 'readiness') {
        cell.bio.readiness = row.val;
        cell.bio.ctx = Array.isArray(m.ctx) ? m.ctx : [];
      } else if (row.kind === 'factor') {
        const fk = String(m.key || row.key).split(':')[0];
        if (!cell.bio.factors.includes(fk)) cell.bio.factors.push(fk);
      } else if (row.kind === 'soreness' && row.val > 0) {
        cell.bio.soreCount++;
      } else if (row.kind === 'steps' && row.val > 0) {
        cell.bio.steps = Math.round(row.val);
      } else if (row.kind === 'intake' && row.key === 'food' && row.val > 0) {
        cell.bio.kcalIn = Math.round(row.val);
      } else if (row.kind === 'intake' && row.key === 'fluid' && row.val > 0) {
        cell.bio.fluidMl = Math.round(row.val);
      } else if (row.kind === 'nutrition') {
        if (row.key === 'plan' && row.val > 0) cell.bio.planKcal = Math.round(row.val);
        else if (row.key === 'logged' && row.val > 0 && cell.bio.kcalIn == null) cell.bio.kcalIn = Math.round(row.val);
        if (m.adherence != null) cell.bio.nutriAdh = Math.round(m.adherence);
      }
    }

    for (const cell of days) {
      cell.plan.sort((x, y) => (x.start_m ?? 9999) - (y.start_m ?? 9999) || (x.prio ?? 9) - (y.prio ?? 9));
      cell.meals.sort((x, y) => (x.sp.timeMin ?? 9999) - (y.sp.timeMin ?? 9999));
      for (const p of cell.plan) {
        p.adaptReason = evalAdapt(cell.day, p, p.sp, cell.projRec, cell.bio, todayStr);
        if (p.adaptReason) cell.adaptCount++;
      }
    }
    return days;
  };

  const loadCalendar = async () => {
    if (calLoading) return;
    calLoading = true;
    try {
      const range = calRangeOf(calAnchor.val, calLens.val);
      calRange.val = range;
      const [ses, sch, bio] = await Promise.all([
        db.query(`SELECT id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,src FROM sessions WHERE day BETWEEN ? AND ? AND kind!='ckpt' ORDER BY ts ASC`, [range.start, range.end]).catch(() => []),
        db.query(`SELECT * FROM schedule WHERE day BETWEEN ? AND ? ORDER BY day ASC`, [range.start, range.end]).catch(() => []),
        db.query(`SELECT day,kind,key,val,meta FROM daily_bio WHERE day BETWEEN ? AND ?`, [range.start, range.end]).catch(() => [])
      ]);
      const soreRecent = bioRows.val.filter(b => b.kind === 'soreness' && b.day >= dayOff(3));
      calDays.val = mergeByDay(range.start, range.end, ses, sch, bio, sessRows.val, soreRecent, readySnap.val.score);
    } finally { calLoading = false; }
  };

  const moveScheduleRow = async (row, targetDay) => {
    if (!canPlan() || !row || !targetDay || row.day === targetDay) { moveRow.val = null; return; }
    const oldDay = row.day, delta = diffDays(oldDay, targetDay), sp = row.sp || jParse(row.spec, {});
    const nextSp = { ...sp, status: sp.status === 'done' ? 'done' : 'planned', shiftedFrom: oldDay };
    await db.exec(`UPDATE schedule SET day=?,spec=? WHERE id=?`, [targetDay, JSON.stringify(nextSp), row.id], ['schedule']);
    moveRow.val = null;
    if (sp.blockId && delta !== 0) {
      const siblings = await db.query(`SELECT * FROM schedule WHERE id!=? AND day>=? AND kind!='meal'`, [row.id, oldDay]).catch(() => []);
      const blockRows = siblings.filter(r => jParse(r.spec, {}).blockId === sp.blockId);
      shiftOffer.val = blockRows.length ? { title: sp.title || row.kind, delta, rows: blockRows } : null;
    } else shiftOffer.val = null;
    ui.toast(`Moved "${sp.title || row.kind}" to ${targetDay}`);
    await recompute();
    await loadCalendar();
  };

  const applyBlockShift = async offer => {
    if (!canPlan() || !offer?.rows?.length) { shiftOffer.val = null; return; }
    const stmts = offer.rows.map(r => {
      const sp = { ...jParse(r.spec, {}), shiftedFrom: r.day };
      return [`UPDATE schedule SET day=?,spec=? WHERE id=?`, [addDays(r.day, offer.delta), JSON.stringify(sp), r.id]];
    });
    await db.batch(stmts, ['schedule']);
    shiftOffer.val = null;
    ui.toast(`Shifted ${stmts.length} remaining block item(s) by ${offer.delta > 0 ? '+' : ''}${offer.delta}d`);
    await recompute();
    await loadCalendar();
  };

  const adaptScheduleItem = async (row, mode) => {
    if (!canPlan()) return;
    const sp = row.sp || jParse(row.spec, {});
    if (mode === 'scale') {
      const nextSp = { ...sp, loadMul: 0.75, adapted: true };
      await db.exec(`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify(nextSp), row.id], ['schedule']);
      ui.toast(`Scaled "${sp.title || row.kind}" to 75% load`);
    } else if (mode === 'swap') {
      const nextDay = addDays(row.day, 1);
      await moveScheduleRow(row, nextDay);
      await upsertSched({
        id: `adapt_${row.day}_${row.id}`, day: row.day, start_m: row.start_m ?? null, dur_m: 20, prio: 3,
        kind: 'recovery', tpl_id: null, spec: { title: 'Mobility / Recovery (Adapted)', status: 'planned', adaptedFrom: row.id }
      });
      ui.toast(`Swapped to recovery & pushed "${sp.title || row.kind}" to ${nextDay}`);
    }
    await recompute();
    await loadCalendar();
  };

  const reconcileSchedule = async d => {
    if (!canPlan() || !d?.id || d.deleted || d.updated) return;
    let day = d.day, kind = d.kind;
    if (!day || !kind) {
      const s = (await db.query(`SELECT day,kind FROM sessions WHERE id=?`, [d.id]).catch(() => []))[0];
      if (!s) return;
      day = day || s.day; kind = kind || s.kind;
    }
    let hit = null;
    if (d.sched_id) {
      hit = (await db.query(`SELECT * FROM schedule WHERE id=?`, [d.sched_id]).catch(() => []))[0];
    } else if (['cardio', 'strength', 'kine', 'recovery'].includes(kind)) {
      const rows = await db.query(`SELECT * FROM schedule WHERE day=? AND kind=?`, [day, kind]).catch(() => []);
      rows.sort((a, b) => (a.start_m ?? 9999) - (b.start_m ?? 9999) || (a.prio ?? 9) - (b.prio ?? 9));
      hit = rows.find(r => { const st = jParse(r.spec, {}).status; return !st || st === 'planned' || st === 'shifted'; });
    }
    if (!hit) return;
    const sp = jParse(hit.spec, {});
    if (sp.status === 'done' && sp.sessionId === d.id) return;
    await db.exec(`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify({ ...sp, status: 'done', sessionId: d.id }), hit.id], ['schedule']);
  };

  const exportIcs = async (includeDone = true) => {
    const range = calRange.val;
    const rows = await db.query(`SELECT * FROM schedule WHERE day BETWEEN ? AND ? AND kind!='meal' ORDER BY day ASC`, [range.start, range.end]).catch(() => []);
    const doneRows = includeDone ? await db.query(`SELECT id,day,kind,sport,dur_s,srpe,trimp FROM sessions WHERE day BETWEEN ? AND ? AND kind!='ckpt' ORDER BY ts ASC`, [range.start, range.end]).catch(() => []) : [];
    const dStr = d => d.replace(/-/g, '');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Zero-Cloud Pocket Hub//Calendar//EN', 'CALSCALE:GREGORIAN'];
    for (const r of rows) {
      const sp = jParse(r.spec, {});
      lines.push('BEGIN:VEVENT', `UID:${r.id}@pocket-hub`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${dStr(r.day)}`, `DTEND;VALUE=DATE:${dStr(addDays(r.day, 1))}`,
        `SUMMARY:${icsEsc(`${sp.status === 'done' ? '[Done] ' : ''}${sp.title || r.kind.toUpperCase()}`)}`,
        `DESCRIPTION:${icsEsc(`Kind: ${r.kind}${sp.loadEst ? ` | Est Load: ${sp.loadEst} AU` : ''}${sp.loadMul ? ` | Scale: ${Math.round(sp.loadMul * 100)}%` : ''}`)}`,
        'END:VEVENT');
    }
    for (const s of doneRows) {
      lines.push('BEGIN:VEVENT', `UID:${s.id}@pocket-hub`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${dStr(s.day)}`, `DTEND;VALUE=DATE:${dStr(addDays(s.day, 1))}`,
        `SUMMARY:${icsEsc(`[Completed] ${s.sport || s.kind} (${Math.round((s.dur_s || 0) / 60)}m)`)}`,
        `DESCRIPTION:${icsEsc(`Load: ${Math.round(s.srpe ?? s.trimp ?? 0)} AU`)}`,
        'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' });
    const a = document.createElement('a'), url = URL.createObjectURL(blob);
    a.href = url; a.download = `pocket-calendar-${range.start}_${range.end}.ics`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5e3);
    ui.toast(`Exported ${rows.length + doneRows.length} event(s) (.ics)`);
  };

  const recompute = async () => {
    if (computing) return;
    computing = true;
    try {
      const today = isoDay(), cut60 = dayOff(60), cutTs = Date.now() - 62 * 864e5;
      const miniStart = dayOff(3), miniEnd = addDays(today, 3), schedStart = dayOff(7);
      const [bio, sess, cfgs, schedWin] = await Promise.all([
        db.query(`SELECT day,kind,key,val,meta,prio FROM daily_bio WHERE day>=? ORDER BY day ASC`, [cut60]).catch(() => []),
        db.query(`SELECT id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,src FROM sessions WHERE ts>=? AND kind!='ckpt' ORDER BY ts DESC`, [cutTs]).catch(() => []),
        db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('price_quote','paywall_snooze','energy_cfg')`).catch(() => []),
        db.query(`SELECT * FROM schedule WHERE day BETWEEN ? AND ? ORDER BY day ASC`, [schedStart, miniEnd]).catch(() => [])
      ]);
      bioRows.val = bio; sessRows.val = sess;
      const mealSched7 = schedWin.filter(r => r.kind === 'meal');
      const schedMini = schedWin.filter(r => r.day >= miniStart && r.day <= miniEnd);
      const schedRows = schedMini.filter(r => r.kind !== 'meal' && r.day === today).sort((a, b) => (a.start_m ?? 9999) - (b.start_m ?? 9999));
      const cfgMap = Object.fromEntries(cfgs.map(c => [c.k, c.v]));
      quoteSnap.val = jParse(cfgMap.price_quote, null);
      paywallSnoozeTs.val = Number(cfgMap.paywall_snooze || 0);

      // Hydrate all settings from Master Profile (`state.profile`)
      const prof = readProf();
      profSnap.val = prof;
      const pGoals = prof.goals || {}, pPriv = prof.privacy || {}, pBio = prof.bio || {};
      reportMute = Boolean(pPriv.reportMute);
      const wakeTargetMin = pGoals.wakeTargetMin != null ? normMin(pGoals.wakeTargetMin) : null;
      const sleepGoalMin = Number(pGoals.sleepMin) || 480;
      const windDownMin = Number(pGoals.windDownMin) || 45;
      const mergedAlarm = { ...DEF_ALARM, ...(pGoals.alarm || {}) };
      const effWakeMin = wakeTargetMin ?? (mergedAlarm.enabled ? mergedAlarm.deadlineMin : 420);
      const effWindMin = pGoals.windMin != null ? normMin(pGoals.windMin) : normMin(effWakeMin - sleepGoalMin - windDownMin);
      const sPrefs = {
        mask: Number(pGoals.sleepMask) || 0,
        rem: Boolean(pGoals.sleepRem),
        wake: fmtMin(effWakeMin),
        wakeTargetMin,
        sleepMin: sleepGoalMin,
        wind: fmtMin(effWindMin),
        windDownMin,
        alarm: mergedAlarm
      };
      const stCfg = { target: Number(pGoals.steps) || 8000, showStreak: pGoals.streak !== false };
      const dayList = Array.from({ length: 60 }, (_, i) => dayOff(59 - i));
      const isOwner = canOwn();

      // --- HRV Baseline partitioned strictly by key (metric:method) ---
      const hrvAll = bio.filter(b => b.kind === 'hrv');
      state.hrvTodayDone = hrvAll.some(b => b.day === today);
      state.recTodayDone = sess.some(s => s.kind === 'recovery' && s.day === today) || bio.some(b => b.kind === 'soreness' && b.day === today);
      const byKey = new Map();
      for (const r of hrvAll) { if (!byKey.has(r.key)) byKey.set(r.key, []); byKey.get(r.key).push({ ...r, meta: jParse(r.meta, {}) }); }
      const keys = [...byKey.keys()];
      if (!hrvKey.val || !byKey.has(hrvKey.val)) hrvKey.val = keys.sort((a, b) => byKey.get(b).length - byKey.get(a).length)[0] || '';
      const part = byKey.get(hrvKey.val) || [], validHrv = part.filter(r => r.val != null && !r.meta.rejected);
      const rejected = part.filter(r => r.meta.rejected || (r.meta.sqi != null && r.meta.sqi < 80)).slice(-5);
      const distinctDays = new Set(validHrv.map(r => r.day)).size;
      const v60 = validHrv.map(r => r.val), m60 = mean(v60), sd60 = sd(v60);
      const v7 = validHrv.filter(r => r.day >= dayOff(6)).map(r => r.val), m7 = mean(v7), cv7 = m7 ? +(sd(v7) / m7 * 100).toFixed(1) : 0;
      const swc = [+(m60 - 0.5 * sd60).toFixed(3), +(m60 + 0.5 * sd60).toFixed(3)];
      const hrvObj = { key: hrvKey.val, keys, days: validHrv, m7: +m7.toFixed(3), cv7, m60: +m60.toFixed(3), sd60: +sd60.toFixed(3), swc, calibrated: distinctDays >= 14, count: distinctDays, rejected };
      hrvSnap.val = hrvObj; state.hrvReadiness = hrvObj;
      events.emit('hrv:baseline-updated', hrvObj);

      // --- Sleep SCS, 7d Circular bedM/wakeM, Social Jetlag & Late-Workout / Heavy-Dinner Cross-Tag ---
      const slpRows = bio.filter(b => b.kind === 'sleep').map(r => ({ ...r, meta: jParse(r.meta, {}) }));
      const mainSlp = slpRows.filter(r => !r.meta.nap && r.val >= 240);
      const slp14 = mainSlp.filter(r => r.day >= dayOff(13));
      const slp7 = mainSlp.filter(r => r.day >= dayOff(6));
      const mids = slp14.filter(r => r.meta.bedMin != null && r.meta.wakeMin != null).map(r => ({
        day: r.day,
        mid: (r.meta.bedMin + ((r.meta.wakeMin - r.meta.bedMin + 1440) % 1440) / 2) % 1440,
        wknd: [0, 6].includes(new Date(r.day + 'T12:00:00Z').getUTCDay())
      }));
      const csAll = circStats(mids.map(x => x.mid));
      const scs = mids.length >= 2 ? Math.round(csAll.R * 100) : 0;
      const wdM = mids.filter(x => !x.wknd).map(x => x.mid), weM = mids.filter(x => x.wknd).map(x => x.mid);
      const jetlag = wdM.length && weM.length ? Math.round(circDiff(circStats(wdM).mid, circStats(weM).mid)) : 0;
      const bedMins = slp14.filter(r => r.meta.bedMin != null).map(r => r.meta.bedMin);
      const wakeMins = slp14.filter(r => r.meta.wakeMin != null).map(r => r.meta.wakeMin);
      const avgBedMin = normMin(bedMins.length ? circStats(bedMins).mid : toMin(sPrefs.wind) + sPrefs.windDownMin);
      const avgWakeMin = normMin(wakeMins.length ? circStats(wakeMins).mid : effWakeMin);
      const bed7 = slp7.filter(r => r.meta.bedMin != null).map(r => r.meta.bedMin);
      const wake7 = slp7.filter(r => r.meta.wakeMin != null).map(r => r.meta.wakeMin);
      const bedM = normMin(bed7.length ? circStats(bed7).mid : avgBedMin);
      const wakeM = normMin(wake7.length ? circStats(wake7).mid : avgWakeMin);
      state.sleepWindow = [bedM, wakeM];
      const avgH = slp7.length ? +(mean(slp7.map(r => r.val)) / 60).toFixed(1) : 0;
      const avgLat = slp7.length ? Math.round(mean(slp7.map(r => r.meta.latMin || 0))) : 0;
      const factors = bio.filter(b => b.kind === 'factor');
      state.sleepScs = { scs, socialJetlagMin: jetlag, avgH, avgLat, bedM, wakeM };

      if (isOwner) {
        const lateStmts = [];
        for (const sl of slpRows.slice(-7)) {
          if (sl.meta.bedMin == null) continue;
          const bedTs = Date.parse(sl.day + 'T00:00:00Z') + (sl.meta.bedMin > 720 ? sl.meta.bedMin - 1440 : sl.meta.bedMin) * 6e4;
          for (const s of sess) {
            const endTs = s.ts + (s.dur_s || 0) * 1e3, diff = bedTs - endTs;
            if (diff >= 0 && diff <= 108e5) {
              const offH = -(diff / 36e5).toFixed(1);
              if (!factors.some(f => f.day === sl.day && f.key === `late_train:${offH}`))
                lateStmts.push([`INSERT OR IGNORE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'factor',?,1,?,3)`, [sl.day, `late_train:${offH}`, JSON.stringify({ off_h: +offH, sid: s.id, auto: true })]]);
            }
          }
          for (const ml of mealSched7) {
            const sp = jParse(ml.spec, {}), kcal = Number(sp.kcal) || 0;
            if (kcal < 600 || sp.timeMin == null) continue;
            const mealTs = Date.parse(ml.day + 'T00:00:00Z') + normMin(sp.timeMin) * 6e4, diff = bedTs - mealTs;
            if (diff >= 0 && diff <= 108e5) {
              const offH = -(diff / 36e5).toFixed(1);
              if (!factors.some(f => f.day === sl.day && f.key === `heavy_meal:${offH}`))
                lateStmts.push([`INSERT OR IGNORE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'factor',?,1,?,3)`, [sl.day, `heavy_meal:${offH}`, JSON.stringify({ off_h: +offH, key: 'meal', mid: ml.id, kcal: Math.round(kcal), auto: true })]]);
            }
          }
        }
        if (lateStmts.length) db.batch(lateStmts, ['daily_bio']).catch(() => {});
      }

      // --- 3-Tier Cross-Modality Load & 60d Z-Scores ---
      const loadByDay = new Map(), minByDay = new Map();
      for (const s of sess) {
        if (!['cardio', 'strength', 'kine'].includes(s.kind)) continue;
        const ld = s.srpe ?? s.trimp ?? (s.dur_s || 0) / 60;
        loadByDay.set(s.day, (loadByDay.get(s.day) || 0) + ld);
        minByDay.set(s.day, (minByDay.get(s.day) || 0) + (s.dur_s || 0) / 60);
      }
      let ew7 = 0, ew28 = 0, wkLoad = 0, whoMin = 0, activeDays = 0;
      const loads60 = dayList.map(d => loadByDay.get(d) || 0);
      const mL = mean(loads60), sdL = sd(loads60) || 1;
      const z60 = loads60.map((v, i) => {
        ew7 += (2 / 8) * (v - ew7); ew28 += (2 / 29) * (v - ew28);
        if (i >= 53) { wkLoad += v; whoMin += minByDay.get(dayList[i]) || 0; if (v > 0) activeDays++; }
        return +((v - mL) / sdL).toFixed(2);
      });
      const ratio = ew28 > 0.5 ? +(ew7 / ew28).toFixed(2) : 1;
      const hrvMap = new Map(validHrv.map(r => [r.day, r.val]));
      const rhrMap = new Map(bio.filter(b => b.kind === 'rhr' && b.val > 0).map(r => [r.day, r.val]));
      const slpMap = new Map(mainSlp.map(r => [r.day, r.val / 60]));
      const rdMap = new Map(bio.filter(b => b.kind === 'readiness').map(r => [r.day, { val: r.val, meta: jParse(r.meta, {}) }]));
      const ledger = dayList.slice(-14).reverse().map(d => ({
        day: d, load: Math.round(loadByDay.get(d) || 0), hrv: hrvMap.has(d) ? Math.exp(hrvMap.get(d)).toFixed(0) : '—',
        rhr: rhrMap.get(d) ?? '—', slp: slpMap.has(d) ? slpMap.get(d).toFixed(1) : '—'
      }));
      const loadObj = { wkLoad: Math.round(wkLoad), whoMin: Math.round(whoMin), ew7: +ew7.toFixed(1), ew28: +ew28.toFixed(1), ratio, activeDays, z60, ledger };
      loadSnap.val = loadObj; state.cardioLoad = loadObj;

      // --- Body 7d Median & Energy/Macro/Hydration Engine (+ Nutrition Plan Adherence) ---
      const bRows = bio.filter(b => b.kind === 'body' && b.val > 0).map(r => ({ ...r, meta: jParse(r.meta, {}) }));
      const med7 = bRows.map((r, i) => ({ day: r.day, raw: r.val, m: med(bRows.slice(Math.max(0, i - 6), i + 1).map(x => x.val)) }));
      const latestBody = bRows[bRows.length - 1] || null;
      bodySnap.val = { list: [...bRows].reverse().slice(0, 14), med7: med7.slice(-30), latest: latestBody };

      const storedECfg = jParse(cfgMap.energy_cfg, {});
      const eCfg = {
        ...DEF_ENERGY,
        sex: pBio.sex === 'f' ? 'f' : (storedECfg.sex || 'm'),
        age: Number(pBio.age) || storedECfg.age || 32,
        hCm: Number(pBio.hCm) || storedECfg.hCm || 175,
        ...storedECfg,
        phaseStart: storedECfg.phaseStart || today
      };
      const latestBfRow = [...bRows].reverse().find(r => r.meta?.bf > 0);
      const curW = latestBody ? (med7[med7.length - 1]?.m || latestBody.val) : (Number(pBio.kg) || 75);
      const curBf = latestBfRow?.meta?.bf ?? null;
      const curBfSrc = latestBfRow?.meta?.bfSrc || 'MANUAL';
      state.bodyMed7Kg = +curW.toFixed(1);

      const foodRows = bio.filter(b => b.kind === 'intake' && b.key === 'food').map(r => ({ ...r, meta: jParse(r.meta, {}) }));
      const fluidRows = bio.filter(b => b.kind === 'intake' && b.key === 'fluid').map(r => ({ ...r, meta: jParse(r.meta, {}) }));
      const nutriRows = bio.filter(b => b.kind === 'nutrition').map(r => ({ ...r, meta: jParse(r.meta, {}) }));
      const nutriPlanMap = new Map(nutriRows.filter(r => r.key === 'plan').map(r => [r.day, r]));
      const nutriLogMap = new Map(nutriRows.filter(r => r.key === 'logged').map(r => [r.day, r]));
      const foodMap = new Map(foodRows.map(r => [r.day, r]));
      const mergedFoodRows = [...foodRows];
      for (const [d, nr] of nutriLogMap) {
        if (!foodMap.has(d) && nr.val > 0) mergedFoodRows.push({ ...nr, meta: { is_complete_day: nr.meta.is_complete_day ?? true, ...nr.meta } });
      }
      const todayFoodRow = foodMap.get(today);
      const todayNutriLog = nutriLogMap.get(today);
      const todayFluidRow = fluidRows.find(r => r.day === today);

      const schedActiveToday = schedRows.filter(r => {
        const sp = jParse(r.spec, {});
        return sp.status !== 'skipped' && ['cardio', 'strength', 'kine'].includes(r.kind);
      });
      const schedHrsToday = schedActiveToday.reduce((sum, r) => sum + ((Number(r.dur_m) || Number(jParse(r.spec, {}).durM) || 45) / 60), 0);
      const todayLoad = loadByDay.get(today) || 0;
      const hiThreshold = Math.max(300, ew28 * 1.15);
      const highSrpeToday = todayLoad >= hiThreshold || schedActiveToday.some(r => r.kind === 'cardio' || r.kind === 'strength');
      const hiDaysWk = dayList.slice(-7).filter(d => (loadByDay.get(d) || 0) >= hiThreshold).length || 2;
      const wxToday = todayFluidRow?.meta ? { tempC: todayFluidRow.meta.tempC, rhPct: todayFluidRow.meta.rhPct } : null;

      const targetObj = computeEnergyTargets(eCfg, curW, curBf, curBfSrc, schedHrsToday, highSrpeToday, hiDaysWk, wxToday);
      const adhVals = [];
      for (const d of dayList.slice(-7)) {
        const nl = nutriLogMap.get(d), np = nutriPlanMap.get(d), fd = foodMap.get(d);
        if (nl?.meta?.adherence != null) { adhVals.push(clamp(+nl.meta.adherence, 0, 100)); continue; }
        const actual = fd?.val > 0 ? fd.val : (nl?.val > 0 ? nl.val : 0);
        const tgt = np?.val > 0 ? np.val : targetObj.kcal;
        if (actual > 0 && tgt > 0) adhVals.push(Math.round(clamp(100 - Math.abs(actual - tgt) / tgt * 100, 0, 100)));
      }
      const wkAdherence = adhVals.length ? Math.round(mean(adhVals)) : null;
      const planTodayRow = nutriPlanMap.get(today);
      const planToday = planTodayRow ? { kcal: Math.round(planTodayRow.val || 0), ...planTodayRow.meta } : null;

      const evalCfg = { ...eCfg, tdee: eCfg.tdee > 0 ? eCfg.tdee : targetObj.bootTdee };
      const adaptiveObj = evalAdaptiveTdee(evalCfg, mergedFoodRows, bRows, today);
      const fullEnergyTarget = {
        ...targetObj, wKg: +curW.toFixed(1), bfPct: curBf, bfSrc: curBfSrc,
        wkAdherence, planToday, adaptive: adaptiveObj, goal: eCfg.goal, tdeeMode: eCfg.tdeeMode
      };
      state.energyTarget = fullEnergyTarget;
      energySnap.val = {
        cfg: evalCfg,
        target: targetObj,
        todayFood: todayFoodRow
          ? { kcal: Math.round(todayFoodRow.val || 0), ...todayFoodRow.meta }
          : todayNutriLog
            ? { kcal: Math.round(todayNutriLog.val || 0), p: todayNutriLog.meta.p || 0, f: todayNutriLog.meta.f || 0, c: todayNutriLog.meta.c || 0, fiber: todayNutriLog.meta.fib ?? todayNutriLog.meta.fiber ?? 0, is_complete_day: Boolean(todayNutriLog.meta.is_complete_day) }
            : { kcal: 0, p: 0, f: 0, c: 0, fiber: 0, is_complete_day: false },
        todayFluid: todayFluidRow ? { ml: Math.round(todayFluidRow.val || 0), tempC: todayFluidRow.meta.tempC ?? null, rhPct: todayFluidRow.meta.rhPct ?? null } : { ml: 0, tempC: null, rhPct: null },
        planToday,
        wkAdherence,
        adaptive: adaptiveObj,
        wKg: +curW.toFixed(1),
        bfPct: curBf,
        bfSrc: curBfSrc
      };

      // --- 5-Signal Readiness & Soft Reschedule Suggestions ---
      const lutealAdj = pBio.cycleTrack !== false && /luteal/i.test(String(state.cyclePhase || ''));
      const todayRd = rdMap.get(today), ctxFlags = todayRd?.meta?.ctx || [];
      const rhrVals = [...rhrMap.values()], rhr7 = mean(dayList.slice(-7).map(d => rhrMap.get(d)).filter(Boolean));
      const sleepGoalH = Math.max(4, sPrefs.sleepMin / 60);
      const sigs = [];
      if (v7.length && sd60 > 0) {
        let zH = (m7 - m60) / sd60 + (lutealAdj ? 0.35 : 0);
        if (rhr7 && rhrVals.length >= 7) zH -= ((rhr7 - mean(rhrVals)) / (sd(rhrVals) || 2)) * 0.5;
        sigs.push([0.32, Math.max(20, Math.min(100, 75 + zH * 15))]);
      }
      if (avgH > 0 || scs > 0) sigs.push([0.24, Math.max(20, Math.min(100, (avgH ? Math.min(100, (avgH / (sleepGoalH * 0.9375)) * 85) : 75) * 0.6 + (scs || 75) * 0.4))]);
      if (ew28 > 0) sigs.push([0.22, Math.max(30, Math.min(100, 88 - Math.abs(ratio - 1.05) * 35))]);
      if (todayRd?.val != null) sigs.push([0.22, todayRd.val * 20]);
      const wSum = sigs.reduce((a, [w]) => a + w, 0);
      let score = wSum ? Math.round(sigs.reduce((a, [w, v]) => a + w * v, 0) / wSum) : 75;
      let text = score >= 80 ? 'Primed for quality or progressive load' : score >= 60 ? 'Steady — train as planned' : 'Elevated fatigue — favor aerobic/mobility';
      if (ctxFlags.includes('illness')) { score = Math.min(score, 35); text = 'Illness logged — prioritize rest & hydration'; }
      else if (ctxFlags.includes('injury')) { score = Math.min(score, 55); text = 'Injury context active — train around limitations'; }
      else if (ctxFlags.includes('race')) text = 'Race-day focus — fatigue alerts muted';
      else if (ctxFlags.includes('taper')) text = 'Taper phase — keep sharpness, lower volume';
      else if (ctxFlags.includes('travel')) text = 'Travel logged — prioritize sleep consistency';

      const plannedToday = schedRows.filter(r => {
        const sp = jParse(r.spec, {});
        return sp.status !== 'done' && sp.status !== 'shifted' && sp.status !== 'skipped' && ['cardio', 'strength', 'kine'].includes(r.kind);
      });
      const lowReadiness = score < 55 || ctxFlags.includes('illness') || ctxFlags.includes('injury');
      const reschedOffer = lowReadiness && plannedToday.length && reschedDismissDay !== today ? {
        reason: ctxFlags.includes('illness') ? 'Illness logged' : ctxFlags.includes('injury') ? 'Injury context active' : `Low readiness (${score}/100)`,
        items: plannedToday
      } : null;
      const rSig = reschedOffer && canPlan() ? `${today}:${reschedOffer.reason}:${plannedToday.map(x => x.id).join(',')}` : '';
      if (rSig && rSig !== lastReschedSig) {
        lastReschedSig = rSig;
        ui.toast(`${reschedOffer.reason} — ${plannedToday.length} planned workout(s) can be shifted`);
      }
      const tier = score >= 80 ? 'high' : score >= 60 ? 'steady' : 'low';
      const rdObj = { score, tier, text, ctx: ctxFlags, subj: todayRd?.val ?? null, lutealAdj, reschedOffer, wkAdherence };
      readySnap.val = rdObj; state.dailyReadiness = rdObj;

      // --- Smart Alarms, Wake-Window Policy & Kernel JITAI Circadian Proposals ---
      const al = sPrefs.alarm;
      const strictLock = ctxFlags.includes('race') || ctxFlags.includes('travel');
      const effAlarm = {
        ...al,
        windowMin: strictLock || al.sensorMode === 'strict' ? 0 : Math.max(0, Math.min(45, +al.windowMin || 0)),
        snooze: strictLock ? 'off' : al.snooze,
        sensorMode: strictLock ? 'strict' : al.sensorMode
      };
      const sDiff = wakeMins.length >= 2 ? signedCircDiff(al.deadlineMin, avgWakeMin) : 0;
      const driftMin = Math.round(Math.abs(sDiff));
      const bridgeMin = driftMin > (al.maxJetlagShiftMin || 45)
        ? normMin(avgWakeMin + Math.sign(sDiff) * Math.min(Math.round(driftMin / 2), al.maxJetlagShiftMin || 45))
        : null;
      const recoveryOffer = Boolean(al.enabled && (ctxFlags.includes('illness') || (avgH > 0 && avgH < Math.max(5.5, sleepGoalH - 2))));
      const autoWind = fmtMin(al.deadlineMin - sPrefs.sleepMin - sPrefs.windDownMin);
      const alarmCtx = { effective: effAlarm, strictLock, bridgeMin, driftMin, recoveryOffer, autoWind };
      sleepSnap.val = { list: [...slpRows].reverse().slice(0, 21), scs, jetlag, avgH, avgLat, factors, prefs: sPrefs, alarmCtx };
      state.alarmPolicy = effAlarm;

      if (isOwner) {
        const alarmSig = JSON.stringify({ ...effAlarm, phone: Boolean(state.phoneId) });
        if (alarmSig !== lastAlarmSig) {
          lastAlarmSig = alarmSig;
          mesh?.rpc?.('notify', 'alarmSync', [effAlarm]).catch?.(() => {});
          notify?.alarmSync?.(effAlarm);
        }

        const windTarget = al.enabled ? autoWind : sPrefs.wind;
        const remSig = sPrefs.rem ? `${windTarget}|${sPrefs.wake}|${sPrefs.sleepMin}` : 'off';
        if (remSig !== lastRemSig) {
          lastRemSig = remSig;
          if (!sPrefs.rem) {
            mesh?.rpc?.('notify', 'cancel', [['jitai:sleep_wind', 'jitai:sleep_wake']]).catch?.(() => {});
            notify?.cancel?.(['jitai:sleep_wind', 'jitai:sleep_wake']);
          } else {
            proposeJitai({
              id: 'sleep_wind', prio: 2, baseMin: toMin(windTarget), scheduleOnly: true, allowMuted: true,
              title: 'Wind-Down Reminder', body: `Dim screens and cool room before Quiet Hours (${fmtMin(bedM)}).`,
              action: { view: 'sleep-suite' }
            });
            proposeJitai({
              id: 'sleep_wake', prio: 1, baseMin: toMin(sPrefs.wake), scheduleOnly: true, allowMuted: true, bypassQuiet: true,
              title: 'Consistent Wake Anchor', body: `Target wake ${sPrefs.wake} to anchor Sleep Consistency.`,
              action: { view: 'sleep-suite' }
            });
          }
        }

        if (jetlag > 45 && lastJetlagDay !== today) {
          lastJetlagDay = today;
          proposeJitai({
            id: 'sleep_jetlag', prio: 2, baseMin: normMin(bedM - 90), allowMuted: true,
            title: `Social Jetlag (${jetlag}m)`,
            body: `Anchor wake time within 30m of weekdays and aim for bed near ${fmtMin(bedM)}.`,
            ctxGate: () => sleepSnap.val.jetlag > 45,
            action: { view: 'sleep-suite' }
          });
        }
      }

      // --- AR(1) Prewhitened + BH-FDR Insights (n >= 28) ---
      const pairs = [['HRV (lnRMSSD)', hrvMap], ['Resting HR', rhrMap], ['Sleep Duration', slpMap], ['Subjective Feel', new Map([...rdMap].map(([k, v]) => [k, v.val]))]];
      const rawDiag = []; let nMax = 0;
      for (const [label, map] of pairs) {
        const xs = [], ys = [];
        for (let i = 0; i < dayList.length - 1; i++) {
          const yv = map.get(dayList[i + 1]);
          if (yv != null) { xs.push(loadByDay.get(dayList[i]) || 0); ys.push(yv); }
        }
        if (xs.length > nMax) nMax = xs.length;
        if (xs.length >= 28) {
          const res = corrAr1(xs, ys);
          if (res) rawDiag.push({ label, ...res });
        }
      }
      rawDiag.sort((a, b) => a.p - b.p);
      const mT = rawDiag.length;
      for (let i = 0; i < mT; i++) rawDiag[i].q = Math.min(1, rawDiag[i].p * mT / (i + 1));
      for (let i = mT - 2; i >= 0; i--) rawDiag[i].q = Math.min(rawDiag[i].q, rawDiag[i + 1].q);
      rawDiag.forEach(d => { d.q = +d.q.toFixed(4); });
      const sigTakeaways = rawDiag.filter(d => d.q <= 0.10).map(d =>
        `Higher training load correlates ${d.r > 0 ? 'positively' : 'negatively'} with next-day ${d.label} (r=${d.r}, FDR q=${d.q}).`
      );
      const fallbackMsg = mT ? 'No statistically robust load-to-biometric lag (q <= 0.10) yet.' : `Need 28+ paired days (${nMax}/28 collected).`;
      const insObj = {
        ready: mT > 0, nMax, sigCount: sigTakeaways.length,
        takeaways: sigTakeaways.length ? sigTakeaways : [fallbackMsg],
        diag: rawDiag
      };
      insightSnap.val = insObj; state.loadInsights = insObj;

      // --- Steps ---
      const stRows = bio.filter(b => b.kind === 'steps'), stMap = new Map(stRows.map(r => [r.day, r.val]));
      let streak = 0;
      for (let i = 0; i < 60; i++) { if ((stMap.get(dayOff(i)) || 0) >= stCfg.target) streak++; else if (i > 0) break; }
      const todaySteps = Math.round(stMap.get(today) || 0);
      stepSnap.val = { today: todaySteps, target: stCfg.target, showStreak: stCfg.showStreak, streak, hist: dayList.slice(-14).reverse().map(d => ({ day: d, steps: Math.round(stMap.get(d) || 0) })) };

      // --- Adaptive Refresh Drift Proposals ---
      if (isOwner) {
        const rhr14Vals = dayList.slice(-14).map(d => rhrMap.get(d)).filter(v => v > 0);
        if (rhr14Vals.length >= 7 && prof.hr?.rhr != null) {
          const rhrMed14 = Math.round(med(rhr14Vals));
          if (Math.abs(rhrMed14 - prof.hr.rhr) >= 4)
            proposeProf('hr.rhr', rhrMed14, `14-day median resting HR shifted to ${rhrMed14} bpm (profile: ${prof.hr.rhr} bpm). Update baseline?`, 2);
        }
        const b7Vals = bRows.filter(r => r.day >= dayOff(6)).map(r => r.val);
        if (b7Vals.length && pBio.kg > 0) {
          const curKg = Number(pBio.kg);
          const medW = +(b7Vals.length >= 2 ? med(b7Vals) : med7[med7.length - 1].m).toFixed(1);
          const diffKg = Math.abs(medW - curKg);
          if (diffKg >= 2 || diffKg / curKg >= 0.03)
            proposeProf('bio.kg', medW, `7-day median weight is ${medW} kg (profile: ${curKg} kg). Sync for DOTS/Wilks & kcal?`, 2);
        }
        const st28Vals = dayList.slice(-28).map(d => stMap.get(d)).filter(v => v > 0);
        if (st28Vals.length >= 14 && stCfg.target > 0) {
          const stMed28 = med(st28Vals);
          if (stMed28 > stCfg.target * 1.25 || stMed28 < stCfg.target * 0.65) {
            const suggested = Math.max(2000, Math.round(stMed28 / 500) * 500);
            if (suggested !== stCfg.target)
              proposeProf('goals.steps', suggested, `28-day median is ${Math.round(stMed28).toLocaleString()} steps (${Math.round(stMed28 / stCfg.target * 100)}% of goal). Recalibrate target?`, 3);
          }
        }
        const wake28 = mainSlp.filter(r => r.day >= dayOff(27) && r.meta.wakeMin != null).map(r => r.meta.wakeMin);
        if (wake28.length >= 10 && wakeTargetMin != null) {
          const wakeMed28 = normMin(circStats(wake28).mid);
          const wDrift = Math.round(circDiff(wakeMed28, wakeTargetMin));
          if (wDrift > 45)
            proposeProf('goals.wakeTargetMin', normMin(Math.round(wakeMed28 / 15) * 15), `28-day wake time averages ${fmtMin(wakeMed28)} (${wDrift}m from ${fmtMin(wakeTargetMin)}). Update wake target?`, 3);
        }
      }

      // --- 12-Muscle Exponential Decay & Embedded Home 7d Mini-Strip ---
      const soreRecent = bio.filter(b => b.kind === 'soreness' && b.day >= dayOff(3));
      const soreToday = Object.fromEntries(soreRecent.filter(r => r.day === today).map(r => [r.key, { sev: r.val || 0, sets: jParse(r.meta, {}).sets || 0 }]));
      for (const s of sess.filter(x => x.day === today)) {
        for (const [m, cnt] of Object.entries(jParse(s.metrics, {}).hardSets || {}))
          soreToday[m] = { sev: soreToday[m]?.sev || 0, sets: Math.max(soreToday[m]?.sets || 0, cnt) };
      }
      const nowRec = evalRecoveryAt(Date.now(), sess, soreRecent, score);
      const cal7 = Array.from({ length: 7 }, (_, i) => {
        const t = Date.now() + i * 864e5, rec = evalRecoveryAt(t, sess, soreRecent, score);
        return { day: isoDay(t), avg: Math.round(mean(Object.values(rec))), low: MUSCLES.filter(m => rec[m] < 65) };
      });
      state.muscleReadiness = nowRec;
      musSnap.val = { now: nowRec, cal7, sore: soreToday, latestSess: sess[0] || null };

      const miniSes = sess.filter(s => s.day >= miniStart && s.day <= miniEnd);
      const miniBio = bio.filter(b => b.day >= miniStart && b.day <= miniEnd);
      miniDays.val = mergeByDay(miniStart, miniEnd, miniSes, schedMini, miniBio, sess, soreRecent, score);
    } finally { computing = false; }
  };

  // --- POST-WORKOUT REPORT SHEET ---
  const openReportSheet = async sessId => {
    const rows = sessId ? await db.query(`SELECT * FROM sessions WHERE id=?`, [sessId]) : sessRows.val.slice(0, 1);
    const s = rows[0]; if (!s) return;
    const prev = (await db.query(`SELECT * FROM sessions WHERE kind=? AND sport=? AND ts<? ORDER BY ts DESC LIMIT 1`, [s.kind, s.sport, s.ts]).catch(() => []))[0];
    const m = jParse(s.metrics, {}), pm = prev ? jParse(prev.metrics, {}) : null, zones = m.zones || [];
    const zSum = zones.reduce((a, b) => a + b, 0), zCols = ['#94a3b8', '#3b82f6', '#10b981', '#f59e0b', '#ef4444'];
    const kcal = m.kcal ?? Math.round((s.dur_s || 0) / 60 * (s.kind === 'cardio' ? 9 : 6));
    const load = Math.round(s.srpe ?? s.trimp ?? 0), pLoad = prev ? Math.round(prev.srpe ?? prev.trimp ?? 0) : null;
    ui.sheet(h.div({ style: 'display:grid;gap:10px' },
      h.h3({ style: 'margin:0' }, `Post-Workout Report · ${s.sport || s.kind}`),
      h.div({ style: 'display:grid;grid-template-columns:repeat(3,1fr);gap:6px' },
        h.div({ class: 'pk-card' }, h.small('Duration'), h.div(h.b(`${Math.round((s.dur_s || 0) / 60)}m`), prev ? h.small(` (${Math.round(((s.dur_s - prev.dur_s) / 60))}m)`) : '')),
        h.div({ class: 'pk-card' }, h.small('Load / kcal'), h.div(h.b(`${load} AU`), h.small(` · ~${kcal}kcal`), pLoad != null ? h.small(` (${load - pLoad >= 0 ? '+' : ''}${load - pLoad})`) : '')),
        h.div({ class: 'pk-card' }, h.small(m.volLoad ? 'Volume' : 'Distance'), h.div(h.b(m.volLoad ? `${m.volLoad} kg` : m.distM ? `${(m.distM / 1e3).toFixed(2)}km` : '—'), (pm && ((m.volLoad && m.volLoad > (pm.volLoad || 0)) || (m.distM && m.distM > (pm.distM || 0)))) ? h.small({ style: 'color:#10b981' }, ' PR↑') : ''))
      ),
      zSum > 0 ? h.div(
        h.small('5-Zone HR Distribution'),
        h.div({ style: 'display:flex;height:14px;border-radius:6px;overflow:hidden;margin-top:4px' }, ...zones.map((v, i) =>
          h.div({ style: `width:${(v / zSum * 100).toFixed(1)}%;background:${zCols[i]}`, title: `Z${i + 1}: ${Math.round(v / 60)}m` })
        ))
      ) : null,
      canOwn() ? h.label(h.input({
        type: 'checkbox', checked: reportMute,
        onchange: async e => {
          if (!canOwn()) return;
          reportMute = e.target.checked;
          await patchProf({ 'privacy.reportMute': reportMute }, 'manual');
        }
      }), ' Mute auto-open report sheets') : null
    ));
  };

  // --- UNIFIED DAY-INSPECTOR SHEET ---
  const openDaySheet = async day => {
    const [ses, sch, bio, cat] = await Promise.all([
      db.query(`SELECT id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,src FROM sessions WHERE day=? AND kind!='ckpt' ORDER BY ts ASC`, [day]).catch(() => []),
      db.query(`SELECT * FROM schedule WHERE day=?`, [day]).catch(() => []),
      db.query(`SELECT day,kind,key,val,meta FROM daily_bio WHERE day=?`, [day]).catch(() => []),
      canPlan() ? db.query(`SELECT id,kind,name,muscles,spec FROM catalog WHERE kind IN ('interval','tpl','kine') LIMIT 100`).catch(() => []) : Promise.resolve([])
    ]);
    const soreRecent = bioRows.val.filter(b => b.kind === 'soreness' && b.day >= dayOff(3));
    const cell = mergeByDay(day, day, ses, sch, bio, sessRows.val, soreRecent, readySnap.val.score)[0];
    const isOwner = canOwn(), mayPlan = canPlan(), todayStr = isoDay();
    const wkLbl = DAYS_LBL[dowOf(day)];
    let sh = null;
    const refreshBoth = async () => { await recompute(); await loadCalendar(); };

    const toggleRem = async r => {
      if (!canOwn()) return;
      const sp = r.sp || jParse(r.spec, {});
      if (sp.notifyId) {
        mesh?.rpc?.('notify', 'cancel', [[sp.notifyId]]).catch?.(() => {});
        notify?.cancel?.([sp.notifyId]);
        delete sp.notifyId;
        await db.exec(`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify(sp), r.id], ['schedule']);
        ui.toast('Reminder cleared');
      } else {
        const nid = `cal:${r.id}`, mins = normMin((r.start_m ?? 480) - 15);
        const at = Date.parse(`${r.day}T00:00:00`) + mins * 6e4;
        const payload = { id: nid, at, title: sp.title || `Planned ${r.kind}`, body: `Scheduled for ${r.day}` };
        mesh?.rpc?.('notify', 'schedule', [payload]).catch?.(() => {});
        notify?.schedule?.(payload);
        await db.exec(`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify({ ...sp, notifyId: nid }), r.id], ['schedule']);
        ui.toast(`Reminder set for ${r.day} ${fmtMin(mins)}`);
      }
      await refreshBoth(); sh?.close?.(); openDaySheet(day);
    };

    const toggleDayCtx = async flag => {
      if (!canOwn()) return;
      const cur = cell.bio.ctx || [];
      const nextCtx = cur.includes(flag) ? cur.filter(x => x !== flag) : [...cur, flag];
      await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'readiness','main',?,?,1)`,
        [day, cell.bio.readiness ?? 3, JSON.stringify({ ctx: nextCtx })], ['daily_bio']);
      events.emit('biometrics:daily', { day, kind: 'readiness' });
      await refreshBoth(); sh?.close?.(); openDaySheet(day);
    };

    const tplSel = h.select({ style: 'max-width:200px' },
      h.option({ value: '' }, 'Custom / Manual entry'),
      ...cat.map(c => h.option({ value: c.id }, `[${c.kind}] ${c.name}`))
    );
    const kindSel = h.select({}, ...CAL_KINDS.map(k => h.option({ value: k }, k)));
    const titleIn = h.input({ type: 'text', placeholder: 'Title (e.g. Tempo Run / 10K Race)', style: 'flex:1;min-width:140px' });
    const taperChk = h.input({ type: 'checkbox', checked: true });
    const taperDays = h.select({}, h.option({ value: '7' }, '7d Taper'), h.option({ value: '14' }, '14d Taper'));
    const showTaper = vState(false);
    kindSel.addEventListener('change', () => { showTaper.val = kindSel.value === 'race'; });

    sh = ui.sheet(h.div({ style: 'display:grid;gap:10px' },
      h.div({ style: 'display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:6px' },
        h.h3({ style: 'margin:0' }, `${wkLbl} · ${day}${day === todayStr ? ' (Today)' : ''}`),
        h.small([
          day === todayStr ? `Readiness ${readySnap.val.score}/100` : cell.bio.readiness != null ? `Feel ${cell.bio.readiness}/5` : '',
          cell.projRec ? `Proj. Rec ${cell.projRec.avg}%` : '',
          cell.cycleLbl ? `Cycle: ${cell.cycleLbl}` : ''
        ].filter(Boolean).join(' · '))
      ),
      h.div({ class: 'pk-card', style: 'padding:8px;display:grid;gap:4px' },
        h.div({ style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px' },
          h.small([
            cell.bio.hrvMs != null ? `HRV ${cell.bio.hrvMs}ms${cell.bio.hrvDip ? '↓' : ''}` : 'HRV —',
            cell.bio.rhr != null ? `RHR ${cell.bio.rhr}` : '',
            cell.bio.slpH != null ? `Sleep ${cell.bio.slpH}h${cell.bio.slpDip ? '↓' : ''}` : 'Sleep —',
            cell.bio.steps != null ? `${cell.bio.steps.toLocaleString()} steps` : '',
            cell.bio.kcalIn != null ? `${cell.bio.kcalIn} kcal` : '',
            cell.bio.planKcal != null ? `Plan ${cell.bio.planKcal} kcal` : '',
            cell.bio.nutriAdh != null ? `Adh ${cell.bio.nutriAdh}%` : '',
            cell.bio.fluidMl != null ? `${cell.bio.fluidMl}ml fluid` : '',
            cell.bio.soreCount ? `${cell.bio.soreCount} sore` : ''
          ].filter(Boolean).join(' · ')),
          h.button({ style: 'padding:2px 8px;font-size:11px', onclick: () => { sh?.close?.(); state.activeView = 'rec-hub'; } }, 'Soreness')
        ),
        isOwner ? h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' },
          ...CONTEXTS.map(c => h.button({ 'data-on': () => cell.bio.ctx.includes(c), style: 'padding:1px 6px;font-size:11px', onclick: () => toggleDayCtx(c) }, c))
        ) : (cell.bio.ctx.length ? h.small(`Context: ${cell.bio.ctx.join(', ')}`) : null)
      ),
      cell.meals.length ? h.div({ class: 'pk-card', style: 'padding:8px;display:grid;gap:4px;border-left:4px solid #84cc16' },
        h.div({ style: 'display:flex;justify-content:space-between;align-items:center' },
          h.b(`Meal Plan (${cell.meals.length} · ${cell.bio.planKcal || 0} kcal)`),
          h.button({ style: 'padding:2px 8px;font-size:11px', onclick: () => { sh?.close?.(); events.emit('nav:change', { view: 'nutri-plan', day }); } }, 'Open Planner')
        ),
        ...cell.meals.map(m => h.small(`${m.sp.timeMin != null ? fmtMin(m.sp.timeMin) + ' · ' : ''}${m.sp.label || m.sp.slot || 'Meal'}${m.sp.leftoverOf ? ' [Leftover]' : ''} (${Math.round(m.sp.kcal || 0)} kcal · P${Math.round(m.sp.p || 0)}g)`))
      ) : null,
      cell.done.length ? h.div({ style: 'display:grid;gap:6px' },
        h.b('Completed Sessions'),
        ...cell.done.map(s => h.div({ class: 'pk-card', style: `padding:8px;display:flex;justify-content:space-between;align-items:center;gap:6px;border-left:4px solid ${KIND_COL[s.kind] || '#64748b'}` },
          h.div({ style: 'cursor:pointer;flex:1', onclick: () => { sh?.close?.(); openReportSheet(s.id); } },
            h.b(`${s.sport || s.kind}${s.pr ? ' ★PR' : ''}`),
            h.div(h.small(`${Math.round((s.dur_s || 0) / 60)}m · ${s.load} AU · ${s.src || 'live'}`))
          ),
          (s.kind === 'cardio' || s.met.distM > 0) ? h.button({
            style: 'padding:2px 8px;font-size:11px',
            title: 'Inspect / Edit Track on OSM Map',
            onclick: () => { sh?.close?.(); events.emit('cardio:track', { id: s.id, sessionId: s.id }); }
          }, 'Track Map') : null
        ))
      ) : null,
      h.div({ style: 'display:grid;gap:6px' },
        h.b(`Planned (${cell.plan.length})`),
        cell.plan.length ? h.div({ style: 'display:grid;gap:6px' }, ...cell.plan.map(r => {
          const sp = r.sp, col = KIND_COL[r.kind] || '#64748b', launchable = ['cardio', 'strength', 'kine'].includes(r.kind) && sp.status !== 'done';
          return h.div({ class: 'pk-card', style: `padding:8px;display:grid;gap:6px;border:1px dashed ${col}` },
            h.div({ style: 'display:flex;justify-content:space-between;align-items:baseline;gap:6px;flex-wrap:wrap' },
              h.span(h.b(sp.title || r.kind.toUpperCase()), sp.loadMul ? h.small(` · ${Math.round(sp.loadMul * 100)}% scale`) : ''),
              h.small(`${r.kind} · ${sp.status || 'planned'}${sp.blockId ? ` · #${sp.blockId.slice(-5)}` : ''}`)
            ),
            r.adaptReason ? h.small({ style: 'color:#f59e0b' }, `Auto-Adapt suggested: ${r.adaptReason}`) : null,
            h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' },
              launchable && isOwner ? h.button({
                'data-on': 'true', style: 'padding:2px 8px;font-size:11px',
                onclick: () => {
                  const view = r.kind === 'cardio' ? 'cardio-live' : r.kind === 'kine' ? 'kine-play' : 'str-log';
                  sh?.close?.();
                  events.emit('nav:change', { view, launch: { kind: r.kind, tpl_id: r.tpl_id, sched_id: r.id, spec: sp } });
                }
              }, 'Start Now') : null,
              r.adaptReason && mayPlan ? h.button({ style: 'padding:2px 8px;font-size:11px', onclick: async () => { await adaptScheduleItem(r, 'swap'); sh?.close?.(); } }, 'Swap +1d') : null,
              r.adaptReason && mayPlan ? h.button({ style: 'padding:2px 8px;font-size:11px', onclick: async () => { await adaptScheduleItem(r, 'scale'); sh?.close?.(); openDaySheet(day); } }, 'Scale 75%') : null,
              mayPlan && sp.status !== 'done' ? h.button({ style: 'padding:2px 8px;font-size:11px', onclick: () => { moveRow.val = r; sh?.close?.(); state.activeView = 'calendar'; } }, 'Move') : null,
              mayPlan && sp.status !== 'done' ? h.button({
                style: 'padding:2px 8px;font-size:11px',
                onclick: async () => {
                  const st = sp.status === 'skipped' ? 'planned' : 'skipped';
                  await db.exec(`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify({ ...sp, status: st }), r.id], ['schedule']);
                  await refreshBoth(); sh?.close?.(); openDaySheet(day);
                }
              }, sp.status === 'skipped' ? 'Unskip' : 'Skip') : null,
              isOwner && sp.status !== 'done' ? h.button({ style: 'padding:2px 8px;font-size:11px', onclick: () => toggleRem(r) }, sp.notifyId ? 'Clear Alert' : 'Remind') : null,
              mayPlan ? h.button({
                style: 'padding:2px 8px;font-size:11px',
                onclick: async () => {
                  await db.exec(`DELETE FROM schedule WHERE id=?`, [r.id], ['schedule']);
                  await refreshBoth(); sh?.close?.(); openDaySheet(day);
                }
              }, 'Delete') : null
            )
          );
        })) : h.small('Nothing scheduled for this day.')
      ),
      mayPlan ? h.details({ class: 'pk-card', style: 'padding:8px' },
        h.summary('Quick Add Workout, Race or Context'),
        h.div({ style: 'display:grid;gap:6px;margin-top:8px' },
          cat.length ? h.label('Template ', tplSel) : null,
          h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, kindSel, titleIn),
          () => showTaper.val ? h.div({ style: 'display:flex;gap:8px;align-items:center;font-size:12px' },
            h.label(taperChk, ' Auto-add Taper ribbon'), taperDays
          ) : null,
          h.button({
            'data-on': 'true',
            onclick: async () => {
              if (!canPlan()) return;
              const picked = cat.find(c => c.id === tplSel.value);
              const kind = picked ? (picked.kind === 'interval' ? 'cardio' : picked.kind === 'tpl' ? 'strength' : 'kine') : kindSel.value;
              const title = titleIn.value.trim() || picked?.name || kind.toUpperCase();
              const id = `sch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
              const blockId = kind === 'race' ? `race_${id.slice(-6)}` : undefined;
              await upsertSched({
                id, day, kind, tpl_id: picked?.id || null,
                spec: { title, status: 'planned', blockId, muscles: picked?.muscles ? jParse(picked.muscles, []) : undefined }
              });
              if (kind === 'race' && taperChk.checked) {
                const n = Number(taperDays.value) || 7;
                const stmts = [];
                for (let i = n; i >= 1; i--) {
                  const td = addDays(day, -i);
                  stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,NULL,?)`,
                    [`tap_${blockId}_${i}`, td, 'taper', JSON.stringify({ title: `Taper D-${i} (${title})`, status: 'planned', blockId, loadMul: 0.65 })]]);
                }
                if (stmts.length) await db.batch(stmts, ['schedule']);
              }
              ui.toast(`Scheduled "${title}" on ${day}`);
              await refreshBoth(); sh?.close?.(); openDaySheet(day);
            }
          }, 'Add to Calendar')
        )
      ) : h.small('Read-only calendar view — scheduling disabled.')
    ));
  };

  // --- SVG HELPERS ---
  const buildAnatomySvg = (recMap, focusMuscles = []) => {
    const color = m => {
      if (activeMode.val === 'focus') return focusMuscles.includes(m) ? '#2563eb' : '#94a3b844';
      const v = recMap[m] ?? 100;
      return v >= 80 ? '#10b981' : v >= 55 ? '#f59e0b' : '#ef4444';
    };
    const paths = MUSCLES.map(m => `<path d="${M_PATHS[m]}" fill="${color(m)}" stroke="#0004" stroke-width="0.8"><title>${m}: ${recMap[m] ?? 100}%</title></path>`).join('');
    return `<svg viewBox="-46 0 92 155" style="width:150px;height:210px;display:block;margin:0 auto"><circle cx="0" cy="12" r="9" fill="#94a3b866"/><g id="L">${paths}</g><use href="#L" transform="scale(-1,1)"/></svg>`;
  };

  const buildHrvSvg = snap => {
    const pts = snap.days;
    if (!pts.length) return `<svg viewBox="0 0 100 44" style="width:100%;height:110px"><text x="8" y="24" font-size="6" fill="currentColor">Log or sync HRV to plot 60d baseline</text></svg>`;
    const vals = pts.map(p => p.val), mn = Math.min(...vals, snap.swc[0]) - 0.15, mx = Math.max(...vals, snap.swc[1]) + 0.15;
    const yOf = v => +(40 - (v - mn) / (mx - mn || 1) * 34).toFixed(1);
    const xOf = day => +(4 + (59 - Math.min(59, Math.max(0, Math.round((Date.now() - Date.parse(day + 'T12:00:00Z')) / 864e5)))) / 59 * 92).toFixed(1);
    const yHi = yOf(snap.swc[1]), yLo = yOf(snap.swc[0]);
    const roll = pts.map((p, i) => i >= 2 ? `${xOf(p.day)},${yOf(mean(pts.slice(Math.max(0, i - 6), i + 1).map(x => x.val)))}` : '').filter(Boolean).join(' ');
    const dots = pts.map(p => `<circle cx="${xOf(p.day)}" cy="${yOf(p.val)}" r="1.4" fill="#2563eb"/>`).join('');
    const ctxDays = new Set(sleepSnap.val.factors.map(f => f.day));
    const badges = pts.filter(p => ctxDays.has(p.day)).map(p => `<circle cx="${xOf(p.day)}" cy="42" r="1.2" fill="#f59e0b"/>`).join('');
    return `<svg viewBox="0 0 100 44" style="width:100%;height:116px;border:1px solid #8883;border-radius:8px"><rect x="4" y="${yHi}" width="92" height="${Math.max(1, yLo - yHi)}" fill="#10b98122"/>${roll ? `<polyline fill="none" stroke="#10b981" stroke-width="1.6" vector-effect="non-scaling-stroke" points="${roll}"/>` : ''}${dots}${badges}</svg>`;
  };

  // --- FACET RENDERS ---
  const renderAdaptiveCard = () => {
    const es = energySnap.val, ad = es.adaptive, isOwner = canOwn();
    if (ad.status !== 'ready') return null;
    return h.div({ class: 'pk-card', style: 'padding:8px;display:grid;gap:6px;border-color:var(--ac)' },
      h.div({ style: 'display:flex;justify-content:space-between;align-items:baseline;gap:6px;flex-wrap:wrap' },
        h.b('14-Day Adaptive TDEE Check-In'),
        h.small(`${ad.prevTdee} → ${ad.tdeeNew} kcal (${ad.delta >= 0 ? '+' : ''}${ad.delta})`)
      ),
      h.small(ad.summary),
      isOwner ? h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
        h.button({ 'data-on': 'true', style: 'padding:2px 8px;font-size:12px', onclick: () => resolveAdaptiveCheckIn(true) }, 'Apply'),
        h.button({ style: 'padding:2px 8px;font-size:12px', onclick: () => resolveAdaptiveCheckIn(false) }, 'Keep Current')
      ) : h.small('Owner confirmation required to update TDEE.')
    );
  };

  const renderMiniStrip = () => {
    const list = miniDays.val, todayStr = isoDay();
    if (!list.length) return null;
    return h.div({ style: 'display:grid;grid-template-columns:repeat(7,1fr);gap:3px' }, ...list.map(d => {
      const isToday = d.day === todayStr;
      const tint = d.projRec ? (d.projRec.avg >= 80 ? '#10b98122' : d.projRec.avg >= 55 ? '#f59e0b22' : '#ef444422')
        : (d.bio.readiness != null ? (d.bio.readiness >= 4 ? '#10b98122' : d.bio.readiness >= 3 ? '#f59e0b22' : '#ef444422') : '#8881');
      return h.button({
        style: `padding:4px 2px;display:grid;place-items:center;gap:2px;background:${tint};border:${isToday ? '2px solid var(--ac)' : '1px solid #8883'};border-radius:6px;font-size:10px`,
        title: `${d.day} · Tap to inspect`,
        onclick: () => openDaySheet(d.day)
      },
        h.span(DAYS_LBL[dowOf(d.day)]),
        h.b(d.day.slice(8)),
        h.div({ style: 'display:flex;gap:2px;height:6px;align-items:center' },
          ...d.done.slice(0, 3).map(s => h.span({ style: `width:5px;height:5px;border-radius:50%;background:${KIND_COL[s.kind] || '#64748b'}` })),
          ...d.plan.filter(p => p.sp.status !== 'done').slice(0, 3).map(p => h.span({ style: `width:5px;height:5px;border-radius:50%;border:1px solid ${KIND_COL[p.kind] || '#64748b'}` })),
          d.hasPr ? h.span({ style: 'width:5px;height:5px;background:#eab308;border-radius:1px' }) : null
        )
      );
    }));
  };

  const renderCalendar = () => {
    loadCalendar();
    const shiftAnchor = n => {
      const a = calAnchor.val, lens = calLens.val;
      if (lens === 'week') calAnchor.val = addDays(a, n * 7);
      else if (lens === 'agenda') calAnchor.val = addDays(a, n * 28);
      else {
        const d = new Date(Date.parse(a.slice(0, 7) + '-15T12:00:00Z'));
        d.setUTCMonth(d.getUTCMonth() + n);
        calAnchor.val = d.toISOString().slice(0, 10);
      }
      loadCalendar();
    };
    const pillEl = (p, compact = false) => {
      const col = KIND_COL[p.kind] || '#64748b', isDone = p.sp.status === 'done', isSkip = p.sp.status === 'skipped';
      const title = p.sp.title || p.kind;
      return h.div({
        draggable: canPlan() && !isDone,
        title: `${title} (${p.kind}${p.adaptReason ? ` · ${p.adaptReason}` : ''})`,
        style: `font-size:${compact ? '9.5px' : '11px'};padding:1px 4px;border-radius:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:${isSkip ? 0.45 : 1};border:${isDone ? '1px solid ' + col : '1px dashed ' + col};background:${['deload', 'taper', 'race'].includes(p.kind) ? col + '33' : 'transparent'};cursor:${canPlan() && !isDone ? 'grab' : 'pointer'}`,
        ondragstart: e => { if (!canPlan() || isDone) return; dragRow = p; e.dataTransfer?.setData('text/plain', p.id); e.stopPropagation(); },
        ondragend: () => { dragRow = null; },
        onclick: e => { e.stopPropagation(); if (moveRow.val) moveScheduleRow(moveRow.val, p.day); else openDaySheet(p.day); }
      }, `${isDone ? '✓ ' : p.adaptReason ? '⚠ ' : ''}${title}`);
    };
    const doneEl = (s, compact = false) => h.div({
      title: `${s.sport || s.kind} · ${s.load} AU`,
      style: `font-size:${compact ? '9.5px' : '11px'};padding:1px 4px;border-radius:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#fff;background:${KIND_COL[s.kind] || '#64748b'}`,
      onclick: e => { e.stopPropagation(); if (moveRow.val) moveScheduleRow(moveRow.val, s.day); else openDaySheet(s.day); }
    }, `${s.pr ? '★ ' : ''}${s.sport || s.kind}`);

    return h.div({ style: 'display:grid;gap:10px' },
      h.div({ class: 'pk-card', style: 'padding:8px;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap' },
        h.div({ style: 'display:flex;gap:4px;align-items:center' },
          h.button({ style: 'padding:2px 8px', onclick: () => shiftAnchor(-1) }, '‹'),
          h.button({ style: 'padding:2px 8px', onclick: () => { calAnchor.val = isoDay(); loadCalendar(); } }, 'Today'),
          h.button({ style: 'padding:2px 8px', onclick: () => shiftAnchor(1) }, '›'),
          () => h.b({ style: 'margin-left:6px;font-size:13px' }, calLens.val === 'week' ? `${calRange.val.start.slice(5)}–${calRange.val.end.slice(5)}` : calAnchor.val.slice(0, 7))
        ),
        h.div({ style: 'display:flex;gap:4px;align-items:center;flex-wrap:wrap' },
          ...['month', 'week', 'agenda'].map(l => h.button({
            'data-on': () => calLens.val === l, style: 'padding:2px 8px;font-size:12px',
            onclick: () => { calLens.val = l; loadCalendar(); }
          }, l[0].toUpperCase() + l.slice(1))),
          h.label({ style: 'font-size:11px;margin-left:4px' },
            h.input({ type: 'checkbox', checked: () => calIncludeDone.val, onchange: e => { calIncludeDone.val = e.target.checked; } }), ' Done'
          ),
          h.button({ style: 'padding:2px 8px;font-size:11px', onclick: () => exportIcs(calIncludeDone.val) }, '.ics')
        )
      ),
      () => moveRow.val ? h.div({ class: 'pk-card', style: 'padding:6px 10px;border-color:var(--ac);display:flex;justify-content:space-between;align-items:center' },
        h.small(`Tap target day to move "${jParse(moveRow.val.spec, {}).title || moveRow.val.kind}"`),
        h.button({ style: 'padding:2px 8px;font-size:11px', onclick: () => { moveRow.val = null; } }, 'Cancel')
      ) : null,
      () => shiftOffer.val ? h.div({ class: 'pk-card', style: 'padding:6px 10px;border-color:#f59e0b;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap' },
        h.small(`Moved "${shiftOffer.val.title}" (${shiftOffer.val.delta > 0 ? '+' : ''}${shiftOffer.val.delta}d). Shift ${shiftOffer.val.rows.length} remaining block item(s)?`),
        h.div({ style: 'display:flex;gap:4px' },
          h.button({ 'data-on': 'true', style: 'padding:2px 8px;font-size:11px', onclick: () => applyBlockShift(shiftOffer.val) }, `Shift ${shiftOffer.val.delta > 0 ? '+' : ''}${shiftOffer.val.delta}d`),
          h.button({ style: 'padding:2px 8px;font-size:11px', onclick: () => { shiftOffer.val = null; } }, 'Skip')
        )
      ) : null,
      () => {
        const lens = calLens.val, days = calDays.val, todayStr = isoDay(), mk = calRange.val.monthKey, mayPlan = canPlan();
        if (!days.length) return h.div({ class: 'pk-card' }, h.small('Loading calendar…'));

        if (lens === 'month') {
          return h.div({ style: 'display:grid;gap:4px' },
            h.div({ style: 'display:grid;grid-template-columns:repeat(7,1fr);gap:3px;text-align:center;font-size:11px;opacity:0.7' }, ...MON_LBL.map(w => h.span(w))),
            h.div({ style: 'display:grid;grid-template-columns:repeat(7,1fr);gap:3px' }, ...days.map(d => {
              const inMo = d.day.slice(0, 7) === mk, isToday = d.day === todayStr;
              const recTint = d.projRec ? (d.projRec.avg >= 80 ? '#10b98114' : d.projRec.avg >= 55 ? '#f59e0b14' : '#ef444418') : 'transparent';
              const badges = [
                d.bio.slpDip ? 'Z↓' : '',
                d.bio.hrvDip ? 'H↓' : '',
                d.bio.ctx[0] ? d.bio.ctx[0].slice(0, 3) : '',
                d.cycleLbl && d.cycleLbl.includes('luteal') ? 'Lu' : ''
              ].filter(Boolean);
              return h.div({
                style: `min-height:74px;padding:3px;border-radius:6px;background:${recTint};border:${isToday ? '2px solid var(--ac)' : moveRow.val ? '1px dashed var(--ac)' : '1px solid #8883'};opacity:${inMo ? 1 : 0.45};display:grid;align-content:start;gap:2px;cursor:pointer;overflow:hidden`,
                ondragover: e => { if (mayPlan && dragRow) e.preventDefault(); },
                ondrop: e => { e.preventDefault(); if (dragRow && mayPlan) { const r = dragRow; dragRow = null; moveScheduleRow(r, d.day); } },
                onclick: () => moveRow.val ? moveScheduleRow(moveRow.val, d.day) : openDaySheet(d.day)
              },
                h.div({ style: 'display:flex;justify-content:space-between;align-items:center;font-size:10px' },
                  h.b(d.day.slice(8)),
                  h.small({ style: 'font-size:9px;opacity:0.8' }, badges.join(' '))
                ),
                ...d.done.slice(0, 2).map(s => doneEl(s, true)),
                ...d.plan.slice(0, 2).map(p => pillEl(p, true)),
                (d.done.length + d.plan.length) > 4 ? h.small({ style: 'font-size:9px;opacity:0.7' }, `+${d.done.length + d.plan.length - 4}`) : null
              );
            }))
          );
        }

        if (lens === 'week') {
          const maxLoad = Math.max(60, ...days.map(d => d.load));
          return h.div({ style: 'display:grid;gap:6px' }, ...days.map(d => {
            const isToday = d.day === todayStr, pct = Math.min(100, Math.round(d.load / maxLoad * 100));
            return h.div({
              class: 'pk-card',
              style: `padding:8px;display:grid;gap:6px;border:${isToday ? '2px solid var(--ac)' : moveRow.val ? '1px dashed var(--ac)' : ''};cursor:pointer`,
              ondragover: e => { if (mayPlan && dragRow) e.preventDefault(); },
              ondrop: e => { e.preventDefault(); if (dragRow && mayPlan) { const r = dragRow; dragRow = null; moveScheduleRow(r, d.day); } },
              onclick: () => moveRow.val ? moveScheduleRow(moveRow.val, d.day) : openDaySheet(d.day)
            },
              h.div({ style: 'display:flex;justify-content:space-between;align-items:baseline;gap:6px;flex-wrap:wrap' },
                h.b(`${DAYS_LBL[dowOf(d.day)]} ${d.day.slice(5)}${isToday ? ' · Today' : ''}`),
                h.small([
                  d.load ? `${d.load} AU` : '',
                  d.bio.slpH != null ? `Sleep ${d.bio.slpH}h` : '',
                  d.bio.hrvMs != null ? `HRV ${d.bio.hrvMs}` : '',
                  d.bio.planKcal != null ? `Plan ${d.bio.planKcal}kcal` : '',
                  d.projRec ? `Rec ${d.projRec.avg}%` : '',
                  d.bio.ctx.join('/')
                ].filter(Boolean).join(' · '))
              ),
              d.load > 0 ? h.div({ style: 'height:6px;border-radius:3px;background:#8882;overflow:hidden' },
                h.div({ style: `width:${pct}%;height:100%;background:var(--ac)` })
              ) : null,
              h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' },
                ...d.done.map(s => doneEl(s, false)),
                ...d.plan.map(p => pillEl(p, false))
              )
            );
          }));
        }

        const items = days.filter(d => d.done.length || d.plan.length || d.bio.ctx.length || d.day === todayStr);
        return h.div({ style: 'display:grid;gap:6px' },
          ...(items.length ? items.map(d => h.div({ class: 'pk-card', style: `padding:8px;display:grid;gap:6px;border-color:${d.day === todayStr ? 'var(--ac)' : ''}` },
            h.div({ style: 'display:flex;justify-content:space-between;align-items:center;cursor:pointer', onclick: () => openDaySheet(d.day) },
              h.b(`${DAYS_LBL[dowOf(d.day)]} · ${d.day}${d.day === todayStr ? ' (Today)' : ''}`),
              h.small(d.projRec ? `Proj Rec ${d.projRec.avg}%` : d.load ? `${d.load} AU` : d.bio.ctx.join(', '))
            ),
            h.div({ style: 'display:grid;gap:4px' },
              ...d.done.map(s => doneEl(s, false)),
              ...d.plan.map(p => h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px' },
                h.div({ style: 'flex:1;min-width:0' }, pillEl(p, false)),
                p.adaptReason && mayPlan ? h.button({ style: 'padding:1px 6px;font-size:10px', onclick: () => adaptScheduleItem(p, 'swap') }, 'Adapt') : null
              ))
            )
          )) : [h.small({ class: 'pk-card' }, 'No scheduled or completed items in this window.')])
        );
      }
    );
  };

  const renderHomeReadiness = () => h.div({ style: 'display:grid;gap:8px' },
    () => {
      const r = readySnap.val, l = loadSnap.val, m = musSnap.val.now, ins = insightSnap.val, pCur = profSnap.val;
      const isOwner = canOwn(), mayPlan = canPlan(), pro = hasPro(), pNudge = isOwner ? state.jitaiPassive : null;
      const showAhaTeaser = isOwner && !pro && !isWorkoutActive() && ins.sigCount > 1 && Date.now() > paywallSnoozeTs.val;
      const showCycleInline = isOwner && pCur.bio?.sex === 'f' && pCur.bio?.cycleTrack == null && !cycleDismissed.val && (pCur._meta?.['bio.cycleTrack']?.snoozeUntil || 0) < Date.now();
      const saveCheckIn = async (val, flag) => {
        if (!canOwn()) return;
        const nextCtx = flag ? (r.ctx.includes(flag) ? r.ctx.filter(x => x !== flag) : [...r.ctx, flag]) : r.ctx;
        await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'readiness','main',?,?,1)`,
          [isoDay(), val ?? r.subj ?? 3, JSON.stringify({ ctx: nextCtx })], ['daily_bio']);
        recordJitai('morning_hrv', 'acted', { via: 'readiness' });
        events.emit('biometrics:daily', { day: isoDay(), kind: 'readiness' });
        const cp = readProf();
        if (!cycleEnsureCalled && cp.bio?.sex === 'f' && cp.bio?.cycleTrack == null && (cp._meta?.['bio.cycleTrack']?.snoozeUntil || 0) < Date.now()) {
          cycleEnsureCalled = true;
          const res = ensureProf(['bio.cycleTrack'], { mode: 'inline', why: 'Adjust HRV/RHR tolerance for luteal phase?' });
          if (res && typeof res.nodeType === 'number') cycleInlineNode.val = res;
          else if (res && typeof res.then === 'function') res.then(v => { if (v && typeof v.nodeType === 'number') cycleInlineNode.val = v; });
        }
      };
      return h.div({ style: 'display:grid;gap:6px' },
        renderMiniStrip(),
        h.div({ style: 'display:flex;justify-content:space-between;align-items:baseline;gap:6px;flex-wrap:wrap' },
          h.span(h.b(`Readiness ${r.score}/100`), !isOwner ? h.small({ style: 'margin-left:6px;color:#f59e0b' }, `[${state.activeRole || 'read-only'}]`) : null),
          h.small(`${l.wkLoad} AU · ${l.whoMin}m WHO · EWMA ${l.ratio}x${r.wkAdherence != null ? ` · Fuel ${r.wkAdherence}%` : ''}`)
        ),
        h.small(r.text, r.lutealAdj ? ' · Luteal +0.35 SD adjusted' : ''),
        h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap;align-items:center' },
          h.small('Feel:'), ...[1, 2, 3, 4, 5].map(v => h.button({ 'data-on': () => r.subj === v, disabled: !isOwner, style: 'padding:2px 7px', onclick: () => saveCheckIn(v) }, String(v))),
          ...CONTEXTS.map(c => h.button({ 'data-on': () => r.ctx.includes(c), disabled: !isOwner, style: 'padding:2px 6px;font-size:11px', onclick: () => saveCheckIn(null, c) }, c))
        ),
        renderAdaptiveCard(),
        showCycleInline ? (cycleInlineNode.val ? cycleInlineNode.val : h.div({ class: 'pk-card', style: 'padding:6px 8px;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap' },
          h.small('Adjust HRV/RHR tolerance for luteal phase?'),
          h.div({ style: 'display:flex;gap:4px' },
            h.button({ 'data-on': 'true', style: 'padding:2px 8px;font-size:11px', onclick: () => patchProf({ 'bio.cycleTrack': true }, 'jit') }, 'Enable'),
            h.button({ style: 'padding:2px 8px;font-size:11px', onclick: () => patchProf({ 'bio.cycleTrack': false }, 'jit') }, 'Off'),
            h.button({ style: 'padding:2px 6px;font-size:11px', title: 'Snooze 7d', onclick: () => { cycleDismissed.val = true; snoozeField('bio.cycleTrack', 7 * 864e5); } }, '×')
          )
        )) : null,
        r.reschedOffer ? h.div({ class: 'pk-card', style: 'padding:8px;display:grid;gap:6px;border-color:#f59e0b' },
          h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px' },
            h.b('Soft Reschedule Suggestion'), h.small(r.reschedOffer.reason)
          ),
          h.small(`${r.reschedOffer.items.length} planned workout(s) today (${r.reschedOffer.items.map(x => jParse(x.spec, {}).title || x.kind).join(', ')}).`),
          mayPlan ? h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
            h.button({ 'data-on': 'true', style: 'padding:2px 8px;font-size:12px', onclick: () => applySoftResched(r.reschedOffer.items, false) }, 'Shift +1d'),
            h.button({ style: 'padding:2px 8px;font-size:12px', onclick: () => applySoftResched(r.reschedOffer.items, true) }, 'Swap to Recovery'),
            h.button({ style: 'padding:2px 8px;font-size:12px', onclick: () => { reschedDismissDay = isoDay(); readySnap.val = { ...r, reschedOffer: null }; } }, 'Keep Plan')
          ) : h.small('Read-only clinical view — schedule changes disabled.')
        ) : null,
        showAhaTeaser ? (() => {
          const ph = resolveProPrice();
          return h.div({ class: 'pk-card', style: 'padding:6px 8px;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap' },
            h.small(`${ins.sigCount - 1} more personal load-recovery correlation${ins.sigCount - 1 > 1 ? 's' : ''} + 60d Z-Score ready`),
            h.div({ style: 'display:flex;gap:4px;align-items:center' },
              h.button({ 'data-on': 'true', style: 'padding:2px 8px;font-size:11px', onclick: () => { state.activeView = 'load-insights'; } }, `Preview · ${ph.label}`),
              h.button({ style: 'padding:2px 6px;font-size:11px', title: 'Snooze 24h', onclick: snoozeTeaser24h }, '×')
            )
          );
        })() : null,
        pNudge ? h.div({ class: 'pk-card', style: 'padding:8px;display:grid;gap:6px;border-color:var(--ac)' },
          h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px' },
            h.b(pNudge.title), h.small(pNudge.reason ? `Quiet (${pNudge.reason})` : 'Smart Reminder')
          ),
          pNudge.body ? h.small(pNudge.body) : null,
          h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
            h.button({ 'data-on': 'true', style: 'padding:2px 8px;font-size:12px', onclick: () => { recordJitai(pNudge.id, 'acted'); if (pNudge.action?.view) state.activeView = pNudge.action.view; state.jitaiPassive = null; } }, 'Done'),
            h.button({ style: 'padding:2px 8px;font-size:12px', onclick: () => { recordJitai(pNudge.id, 'snoozed', { snoozeMin: 15 }); state.jitaiPassive = null; } }, 'Snooze +15m'),
            h.button({ style: 'padding:2px 8px;font-size:12px', onclick: () => { recordJitai(pNudge.id, 'dismissed'); state.jitaiPassive = null; } }, 'Dismiss')
          )
        ) : null,
        h.div({ style: 'display:flex;gap:4px;overflow-x:auto;padding-top:2px' }, ...MUSCLES.slice(0, 8).map(k =>
          h.small({ style: `padding:2px 5px;border-radius:6px;background:${(m[k] ?? 100) >= 80 ? '#10b98133' : (m[k] ?? 100) >= 55 ? '#f59e0b33' : '#ef444433'}` }, `${k.slice(0, 4)} ${m[k] ?? 100}%`)
        ))
      );
    }
  );

  const renderEnergyWidget = () => () => {
    const es = energySnap.val, t = es.target, f = es.todayFood, fl = es.todayFluid;
    const kPct = Math.min(100, Math.round((f.kcal || 0) / Math.max(1, t.kcal) * 100));
    const flPct = Math.min(100, Math.round((fl.ml || 0) / Math.max(1, t.fluidMl) * 100));
    return h.div({ style: 'display:grid;gap:6px;cursor:pointer', onclick: () => { state.activeView = 'energy-hub'; } },
      h.div({ style: 'display:flex;justify-content:space-between;align-items:baseline;gap:6px;flex-wrap:wrap' },
        h.b(`${f.kcal || 0} / ${t.kcal} kcal`),
        h.small(`${t.bmrModel} · ${es.cfg.tdeeMode === 'adaptive' ? 'Adaptive' : 'Bootstrap'} TDEE ${t.tdee}${t.carbDay !== 'base' ? ` · ${t.carbDay === 'high' ? 'High-Carb' : 'Rest-Carb'}` : ''}${es.wkAdherence != null ? ` · 7d Adh ${es.wkAdherence}%` : ''}`)
      ),
      h.div({ style: 'height:6px;border-radius:3px;background:#8882;overflow:hidden' },
        h.div({ style: `width:${kPct}%;height:100%;background:var(--ac)` })
      ),
      h.small(`P ${f.p || 0}/${t.p}g · C ${f.c || 0}/${t.c}g · F ${f.f || 0}/${t.f}g · Fiber ${f.fiber || 0}/${t.fiber}g${es.planToday ? ` · Plan ${es.planToday.kcal}kcal` : ''}`),
      h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px' },
        h.small(`Beverages: ${fl.ml || 0} / ${t.fluidMl} ml (${flPct}%)`),
        canOwn() ? h.button({
          style: 'padding:1px 7px;font-size:11px',
          onclick: async e => {
            e.stopPropagation();
            const nextMl = (fl.ml || 0) + 250;
            await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'intake','fluid',?,?,1)`,
              [isoDay(), nextMl, JSON.stringify({ tempC: fl.tempC, rhPct: fl.rhPct })], ['daily_bio']);
            ui.toast(`+250 ml beverage (${nextMl} ml)`);
          }
        }, '+250ml') : null
      )
    );
  };

  const renderEnergyHub = () => {
    const kcalIn = h.input({ type: 'number', placeholder: 'kcal', style: 'width:76px' });
    const pIn = h.input({ type: 'number', placeholder: 'P g', style: 'width:62px' });
    const cIn = h.input({ type: 'number', placeholder: 'C g', style: 'width:62px' });
    const fIn = h.input({ type: 'number', placeholder: 'F g', style: 'width:62px' });
    const fibIn = h.input({ type: 'number', placeholder: 'Fib g', style: 'width:62px' });
    const compChk = h.input({ type: 'checkbox' });
    const tempIn = h.input({ type: 'number', placeholder: '°C', style: 'width:58px' });
    const rhIn = h.input({ type: 'number', placeholder: 'RH%', style: 'width:62px' });

    const logFood = async (add = false) => {
      if (!canOwn()) return;
      const cur = energySnap.val.todayFood;
      const kcal = (add ? cur.kcal || 0 : 0) + (Number(kcalIn.value) || 0);
      const p = (add ? cur.p || 0 : 0) + (Number(pIn.value) || 0);
      const c = (add ? cur.c || 0 : 0) + (Number(cIn.value) || 0);
      const f = (add ? cur.f || 0 : 0) + (Number(fIn.value) || 0);
      const fiber = (add ? cur.fiber || 0 : 0) + (Number(fibIn.value) || 0);
      const is_complete_day = compChk.checked;
      await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'intake','food',?,?,1)`,
        [isoDay(), kcal, JSON.stringify({ p, f, c, fiber, is_complete_day })], ['daily_bio']);
      events.emit('biometrics:daily', { day: isoDay(), kind: 'intake', kcal, is_complete_day });
      kcalIn.value = pIn.value = cIn.value = fIn.value = fibIn.value = '';
      ui.toast(`Intake saved (${kcal} kcal${is_complete_day ? ' · Complete day' : ''})`);
    };

    const addFluid = async deltaMl => {
      if (!canOwn()) return;
      const cur = energySnap.val.todayFluid;
      const nextMl = Math.max(0, (cur.ml || 0) + deltaMl);
      const tempC = tempIn.value !== '' ? +tempIn.value : cur.tempC;
      const rhPct = rhIn.value !== '' ? +rhIn.value : cur.rhPct;
      await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'intake','fluid',?,?,1)`,
        [isoDay(), nextMl, JSON.stringify({ tempC, rhPct })], ['daily_bio']);
      ui.toast(`Direct fluid: ${nextMl} ml`);
    };

    return h.div({ style: 'display:grid;gap:12px' },
      () => {
        const es = energySnap.val, t = es.target, cfg = es.cfg, ad = es.adaptive, isOwner = canOwn();
        return h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
          h.div({ style: 'display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:6px' },
            h.b(`Daily Energy Target: ${t.kcal} kcal`),
            h.small(`BMR ${t.bmr} (${t.bmrModel === 'KM' ? `Katch-McArdle · ${es.bfSrc}` : 'Mifflin-St Jeor'}) · TDEE ${t.tdee}${es.wkAdherence != null ? ` · 7d Adh ${es.wkAdherence}%` : ''}`)
          ),
          h.div({ style: 'display:grid;grid-template-columns:repeat(4,1fr);gap:6px' },
            h.div({ class: 'pk-card', style: 'padding:6px' }, h.small('Protein'), h.div(h.b(`${t.p}g`))),
            h.div({ class: 'pk-card', style: 'padding:6px' }, h.small(`Carbs${t.carbDay !== 'base' ? ` (${t.carbDay})` : ''}`), h.div(h.b(`${t.c}g`))),
            h.div({ class: 'pk-card', style: 'padding:6px' }, h.small('Fat'), h.div(h.b(`${t.f}g`))),
            h.div({ class: 'pk-card', style: 'padding:6px' }, h.small('Fiber'), h.div(h.b(`${t.fiber}g`)))
          ),
          es.planToday ? h.div({ class: 'pk-card', style: 'padding:6px 8px;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap' },
            h.small(`Active Meal Plan today: ${es.planToday.kcal} kcal (P${Math.round(es.planToday.p || 0)}g · C${Math.round(es.planToday.c || 0)}g · F${Math.round(es.planToday.f || 0)}g)`),
            h.button({ style: 'padding:2px 8px;font-size:11px', onclick: () => events.emit('nav:change', { view: 'nutri-plan' }) }, 'Meal Plan')
          ) : null,
          h.small(`Anti-Double-Count Policy active: wearable active kcal inform activity tier / carb cycling only (never added on top of TDEE).${t.bmi >= 30 ? ` BMI ${t.bmi} → using W_ref ${t.wRef} kg.` : ''}`),
          h.div({ class: 'pk-card', style: 'padding:8px;display:grid;gap:4px' },
            h.div({ style: 'display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap' },
              h.b(`Hydration: ${es.todayFluid.ml || 0} / ${t.fluidMl} ml`),
              h.small(`Exercise +${Math.round(500 * t.schedHrsToday)}ml${t.wxAdd ? ` · Weather +${t.wxAdd}ml` : ''}`)
            ),
            h.small(t.fluidLabel),
            isOwner ? h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:4px' },
              ...[250, 500, 750].map(v => h.button({ style: 'padding:2px 8px;font-size:12px', onclick: () => addFluid(v) }, `+${v}ml`)),
              h.button({ style: 'padding:2px 8px;font-size:12px', onclick: () => addFluid(-250) }, '-250ml'),
              tempIn, rhIn,
              h.button({ style: 'padding:2px 8px;font-size:11px', onclick: () => addFluid(0) }, 'Apply Wx')
            ) : null
          ),
          ad.status === 'ready' ? renderAdaptiveCard() : h.small({ class: 'pk-card', style: 'padding:6px 8px' },
            ad.status === 'stabilizing'
              ? `Adaptive TDEE Loop: Day ${ad.daysInPhase}/21 (Days 1–7 stabilization buffer excluded; first evaluation on Day 21).`
              : ad.status === 'insufficient'
                ? `Adaptive TDEE held — log consistency needed (${ad.foodDays}/11 complete food days; weigh-ins ${ad.w1}/3 wk1, ${ad.w2}/3 wk2).`
                : `Adaptive TDEE active (${cfg.tdee} kcal) — next 14-day check-in in ${ad.nextIn}d.`
          ),
          isOwner ? h.details({ style: 'margin-top:4px' },
            h.summary('Energy, Goal & Periodization Settings'),
            h.div({ style: 'display:grid;gap:6px;margin-top:8px;font-size:13px' },
              h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
                h.select({ onchange: e => saveEnergyCfg({ sex: e.target.value }) }, h.option({ value: 'm', selected: cfg.sex === 'm' }, 'Male'), h.option({ value: 'f', selected: cfg.sex === 'f' }, 'Female')),
                h.label('Age ', h.input({ type: 'number', value: cfg.age, style: 'width:54px', onchange: e => saveEnergyCfg({ age: +e.target.value || 32 }) })),
                h.label('Height(cm) ', h.input({ type: 'number', value: cfg.hCm, style: 'width:62px', onchange: e => saveEnergyCfg({ hCm: +e.target.value || 175 }) })),
                h.label('Target W(kg) ', h.input({ type: 'number', step: '0.5', value: cfg.targetW || '', placeholder: 'BMI>=30', style: 'width:70px', onchange: e => saveEnergyCfg({ targetW: e.target.value ? +e.target.value : null }) }))
              ),
              h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
                h.select({ onchange: e => saveEnergyCfg({ actFactor: +e.target.value }) }, ...ACT_FACTORS.map(([v, l]) => h.option({ value: v, selected: Math.abs(cfg.actFactor - v) < 0.01 }, l))),
                h.select({ onchange: e => saveEnergyCfg({ goal: e.target.value, goalPct: e.target.value === 'fat_loss' ? -0.15 : e.target.value === 'lean_gain' ? 0.10 : e.target.value === 'recomp' ? -0.03 : 0 }, true) }, ...ENERGY_GOALS.map(([v, l]) => h.option({ value: v, selected: cfg.goal === v }, l))),
                h.label('Offset% ', h.input({ type: 'number', step: 1, min: -25, max: 15, value: Math.round((cfg.goalPct || 0) * 100), style: 'width:56px', onchange: e => saveEnergyCfg({ goalPct: (+e.target.value || 0) / 100 }) }))
              ),
              h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
                h.select({ onchange: e => saveEnergyCfg({ modality: e.target.value }) }, ...ENERGY_MODS.map(([v, l]) => h.option({ value: v, selected: cfg.modality === v }, l))),
                h.select({ onchange: e => saveEnergyCfg({ dietPref: e.target.value }) }, ...DIET_PREFS.map(([v, l]) => h.option({ value: v, selected: cfg.dietPref === v }, l))),
                h.label(h.input({ type: 'checkbox', checked: cfg.carbCycle, onchange: e => saveEnergyCfg({ carbCycle: e.target.checked }) }), ' High-sRPE Carb Cycling (+15%)')
              )
            )
          ) : null
        );
      },
      () => canOwn() ? h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.div({ style: 'display:flex;justify-content:space-between;align-items:center' },
          h.b(`Today's Food Log (${energySnap.val.todayFood.kcal || 0} kcal)`),
          h.button({
            style: 'padding:2px 8px;font-size:11px',
            onclick: async () => {
              const res = await mesh?.rpc?.('scan', 'barcodeScan', []).catch?.(() => null);
              if (res?.code) ui.toast(`Scanned barcode ${res.code} — enter nutrition values`);
              else ui.toast('Companion barcode scanner unavailable');
            }
          }, 'Scan Barcode')
        ),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
          kcalIn, pIn, cIn, fIn, fibIn,
          h.label({ style: 'font-size:12px' }, compChk, ' Complete day'),
          h.button({ 'data-on': 'true', onclick: () => logFood(true) }, '+ Add'),
          h.button({ onclick: () => logFood(false) }, 'Set Total')
        )
      ) : h.small({ class: 'pk-card' }, 'Read-only nutrition view — intake logging disabled.')
    );
  };

  const renderStepsWidget = () => () => {
    const s = stepSnap.val, pct = Math.min(100, Math.round(s.today / Math.max(1, s.target) * 100)), isOwner = canOwn();
    const openDetail = () => {
      const tIn = h.input({ type: 'number', step: 500, value: s.target, disabled: !isOwner, style: 'width:84px' });
      const stCheck = h.input({
        type: 'checkbox', checked: s.showStreak,
        onchange: e => patchProf({ 'goals.streak': e.target.checked }, 'manual')
      });
      const sh = ui.sheet(h.div({ style: 'display:grid;gap:8px' },
        h.h3({ style: 'margin:0' }, 'Daily Steps'),
        isOwner ? h.div({ style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
          h.label('Target ', tIn),
          h.label(stCheck, ' Show streak'),
          h.button({
            'data-on': 'true',
            onclick: async () => {
              await patchProf({ 'goals.steps': Math.max(500, +tIn.value || 8000), 'goals.streak': stCheck.checked }, 'manual');
              sh?.close?.();
            }
          }, 'Save')
        ) : h.small(`Target: ${s.target.toLocaleString()} steps (read-only)`),
        ...s.hist.map(x => h.div({ style: 'display:flex;justify-content:space-between;font-size:13px' }, h.span(x.day), h.b(`${x.steps.toLocaleString()} steps`)))
      ));
    };
    return h.div({ style: 'display:flex;gap:12px;align-items:center;cursor:pointer', onclick: openDetail },
      h.div({ style: `width:48px;height:48px;border-radius:50%;display:grid;place-items:center;background:conic-gradient(var(--ac) ${pct}%, #8883 0)` },
        h.div({ style: 'width:36px;height:36px;border-radius:50%;background:var(--bg);display:grid;place-items:center;font-size:11px;font-weight:700' }, `${pct}%`)
      ),
      h.div(h.b(`${s.today.toLocaleString()} / ${s.target.toLocaleString()} steps`), h.div(h.small(s.showStreak ? `Streak: ${s.streak}d · Tap for details` : 'Tap for 14d history')))
    );
  };

  const renderSleep = () => {
    const defBed = state.wearableSleep?.bedMin != null ? fmtMin(state.wearableSleep.bedMin) : '23:00';
    const wakeIn = h.input({ name: 'wake', type: 'time', value: () => alarmWakeDraft.val ? fmtMin(alarmWakeDraft.val.wakeMin) : (state.wearableSleep?.wakeMin != null ? fmtMin(state.wearableSleep.wakeMin) : '07:00') });
    const f = h.form({
      class: 'pk-card', style: 'display:grid;gap:8px',
      onsubmit: async e => {
        e.preventDefault();
        if (!canOwn()) return;
        const fd = Object.fromEntries(new FormData(f)), bedMin = toMin(fd.bed), wakeMin = toMin(fd.wake);
        const latMin = +fd.lat || 0, awakeMin = +fd.awake || 0;
        const net = Math.max(0, ((wakeMin - bedMin + 1440) % 1440) - latMin - awakeMin), nap = net < 240;
        const key = nap ? `nap:${Date.now()}` : 'manual', day = fd.day || isoDay();
        const draft = alarmWakeDraft.val && alarmWakeDraft.val.day === day ? { alarmFiredMin: alarmWakeDraft.val.alarmFiredMin, trigger: alarmWakeDraft.val.trigger, snoozes: alarmWakeDraft.val.snoozes } : {};
        await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'sleep',?,?,?,1)`,
          [day, key, net, JSON.stringify({ bedMin, wakeMin, latMin, awakeMin, nap, src: 'manual', ...draft })], ['daily_bio']);
        if (draft.trigger) alarmWakeDraft.val = null;
        if (!nap) {
          recordJitai('sleep_wind', 'acted');
          if (sleepSnap.val.jetlag > 45) recordJitai('sleep_jetlag', 'acted');
        }
        events.emit('biometrics:daily', { day, kind: 'sleep', net, nap });
        ui.toast(nap ? `Nap logged (${net}m)` : `Sleep saved (${(net / 60).toFixed(1)}h)`);
      }
    },
      h.b('Sleep Logger'),
      () => alarmWakeDraft.val ? h.small({ style: 'color:var(--ac)' }, `Alarm wake pre-filled (${fmtMin(alarmWakeDraft.val.wakeMin)} · ${alarmWakeDraft.val.trigger} · snoozes ${alarmWakeDraft.val.snoozes})`) : null,
      h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
        h.input({ name: 'day', type: 'date', value: isoDay() }),
        h.label('Bed ', h.input({ name: 'bed', type: 'time', value: defBed })),
        h.label('Wake ', wakeIn),
        h.input({ name: 'lat', type: 'number', value: 15, style: 'width:62px', placeholder: 'Lat m' }),
        h.input({ name: 'awake', type: 'number', value: 10, style: 'width:68px', placeholder: 'Awake m' }),
        h.button({ type: 'submit', 'data-on': 'true' }, 'Save')
      )
    );
    return h.div({ style: 'display:grid;gap:12px' },
      () => {
        const s = sleepSnap.val, p = s.prefs, al = p.alarm, ac = s.alarmCtx, ns = nightstand.val, isOwner = canOwn();
        const savePrefs = async next => {
          if (!canOwn()) return;
          const updates = {};
          if ('rem' in next) updates['goals.sleepRem'] = Boolean(next.rem);
          if ('mask' in next) updates['goals.sleepMask'] = next.mask;
          if ('wake' in next) updates['goals.wakeTargetMin'] = toMin(next.wake);
          if ('wind' in next) updates['goals.windMin'] = toMin(next.wind);
          if ('sleepMin' in next) updates['goals.sleepMin'] = Math.max(240, Math.min(720, Math.round(+next.sleepMin || 480)));
          if ('windDownMin' in next) updates['goals.windDownMin'] = Math.max(10, Math.min(120, Math.round(+next.windDownMin || 45)));
          if ('alarm' in next) updates['goals.alarm'] = next.alarm;
          lastAlarmSig = ''; lastRemSig = '';
          await patchProf(updates, 'manual');
        };
        const saveAlarm = patch => {
          if (!canOwn()) return;
          const nextAl = { ...al, ...patch };
          const upd = { alarm: nextAl };
          if ('deadlineMin' in patch) {
            upd.wake = fmtMin(nextAl.deadlineMin);
            upd.wind = fmtMin(nextAl.deadlineMin - (p.sleepMin || 480) - (p.windDownMin || 45));
          }
          return savePrefs(upd);
        };
        return h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
          h.div({ style: 'display:flex;justify-content:space-between;flex-wrap:wrap' },
            h.b(`Sleep Consistency Score: ${s.scs}/100`),
            h.small(`7d Avg ${s.avgH}h · Social Jetlag ${s.jetlag}m · Lat ${s.avgLat}m`)
          ),
          (s.avgLat > 30 || s.jetlag > 45) ? h.div({ class: 'pk-card', style: 'border-color:#f59e0b' },
            h.b('CBT-I Focus: '),
            s.avgLat > 30 ? 'High onset latency (>30m): leave bed if awake >20m, return only when sleepy. ' : '',
            s.jetlag > 45 ? 'Social Jetlag (>45m): anchor weekend wake time within 30m of weekdays.' : ''
          ) : null,
          h.div({ class: 'pk-card', style: 'display:grid;gap:6px;padding:8px' },
            h.div({ style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px' },
              h.label(h.input({ type: 'checkbox', checked: al.enabled, disabled: !isOwner, onchange: e => saveAlarm({ enabled: e.target.checked }) }), h.b(' Smart Alarm & Wake-Window')),
              h.small(ac.strictLock ? 'Locked: Strict Deadline (race/travel)' : al.enabled ? `Window ${fmtMin(al.deadlineMin - ac.effective.windowMin)}–${fmtMin(al.deadlineMin)} · Wind-down ${ac.autoWind}` : 'Off')
            ),
            h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;font-size:13px' },
              h.label('Deadline ', h.input({ type: 'time', value: fmtMin(al.deadlineMin), disabled: !isOwner, onchange: e => saveAlarm({ deadlineMin: toMin(e.target.value), skipDay: '' }) })),
              h.label('Win(m) ', h.input({ type: 'number', min: 0, max: 45, step: 5, value: al.windowMin, disabled: !isOwner, style: 'width:54px', onchange: e => saveAlarm({ windowMin: Math.max(0, Math.min(45, +e.target.value || 0)) }) })),
              h.select({ disabled: !isOwner, onchange: e => saveAlarm({ sensorMode: e.target.value }) }, ...[['auto', 'Auto sensor'], ['staged_os', 'Staged OS'], ['strict', 'Strict']].map(([v, l]) => h.option({ value: v, selected: al.sensorMode === v }, l))),
              h.select({ disabled: !isOwner, onchange: e => saveAlarm({ snooze: e.target.value }) }, ...[['off', 'No snooze'], ['single5', '1×5m cap'], ['ramp', 'Gentle ramp']].map(([v, l]) => h.option({ value: v, selected: al.snooze === v }, l))),
              h.label('Ramp(s) ', h.input({ type: 'number', min: 10, max: 120, value: al.rampS, disabled: !isOwner, style: 'width:56px', onchange: e => saveAlarm({ rampS: Math.max(10, Math.min(120, +e.target.value || 45)) }) }))
            ),
            h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap;align-items:center' },
              ...DAYS_LBL.map((d, i) => h.button({ 'data-on': () => Boolean((al.daysMask >> i) & 1), disabled: !isOwner, style: 'padding:2px 6px;font-size:11px', onclick: () => saveAlarm({ daysMask: al.daysMask ^ (1 << i) }) }, d)),
              h.label({ style: 'margin-left:6px;font-size:12px' }, h.input({ type: 'checkbox', checked: al.promptHrvOnWake, disabled: !isOwner, onchange: e => saveAlarm({ promptHrvOnWake: e.target.checked }) }), ' Morning HRV handoff'),
              h.label({ style: 'font-size:12px' }, ' Max drift(m) ', h.input({ type: 'number', min: 15, max: 90, value: al.maxJetlagShiftMin, disabled: !isOwner, style: 'width:50px', onchange: e => saveAlarm({ maxJetlagShiftMin: Math.max(15, Math.min(90, +e.target.value || 45)) }) }))
            ),
            isOwner && ac.bridgeMin != null ? h.div({ style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px;color:#f59e0b' },
              h.span(`Wake shifts ${ac.driftMin}m from 14d anchor (> ${al.maxJetlagShiftMin}m SCS cap).`),
              h.button({ style: 'padding:2px 8px', onclick: () => { saveAlarm({ deadlineMin: ac.bridgeMin }); ui.toast(`Bridged wake to ${fmtMin(ac.bridgeMin)}`); } }, `Bridge Wake (${fmtMin(ac.bridgeMin)})`)
            ) : null,
            isOwner && ac.recoveryOffer ? h.div({ style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px;color:var(--ac)' },
              h.span(readySnap.val.ctx.includes('illness') ? 'Illness active — suspend next non-essential alarm?' : `Low 7d sleep (${s.avgH}h) — widen wake window?`),
              h.button({
                style: 'padding:2px 8px',
                onclick: () => readySnap.val.ctx.includes('illness')
                  ? (saveAlarm({ skipDay: isoDay(nextAlarmTs(al.deadlineMin, al.daysMask, '')) }), ui.toast('Next morning alarm suspended'))
                  : (saveAlarm({ windowMin: 45, deadlineMin: normMin(al.deadlineMin + 30) }), ui.toast('Recovery Shift applied (+30m / 45m window)'))
              }, 'Recovery Shift')
            ) : null,
            isOwner && !state.phoneId && al.enabled ? h.div({ style: 'display:grid;gap:6px;padding-top:4px;border-top:1px dashed #8884;font-size:12px' },
              h.small('Web fallback (no companion paired): keep plugged in & tab open for Nightstand arousal wake.'),
              ns.ringing ? h.div({ style: 'display:flex;gap:8px;align-items:center' },
                h.b(`Wake (${ns.trigger})`),
                h.button({ 'data-on': 'true', onclick: dismissWebAlarm }, 'Dismiss'),
                ac.effective.snooze !== 'off' && (ac.effective.snooze !== 'single5' || ns.snoozes < 1) ? h.button({ onclick: snoozeWebAlarm }, 'Snooze 5m') : null
              ) : h.div({ style: 'display:flex;gap:8px;align-items:center' },
                h.button({ 'data-on': () => ns.on, onclick: () => ns.on ? stopNightstand() : startNightstand() }, ns.on ? `Nightstand Armed (${fmtMin(al.deadlineMin)})` : 'Arm Web Nightstand'),
                ns.on && ns.troughHr ? h.small(`HR trough ${ns.troughHr} bpm`) : null
              )
            ) : null
          ),
          h.div({ style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
            h.label(h.input({
              type: 'checkbox', checked: p.rem, disabled: !isOwner,
              onchange: async e => {
                if (!canOwn()) return;
                if (e.target.checked) {
                  const ok = await ensureProf(['goals.wakeTargetMin', 'goals.sleepMin'], {
                    why: 'Needed to anchor circadian wake and wind-down reminders.'
                  });
                  if (!ok) { e.target.checked = false; return; }
                }
                await savePrefs({ rem: e.target.checked });
              }
            }), ' Circadian Reminders (JITAI)'),
            h.input({ type: 'time', value: p.wind, disabled: !isOwner, onchange: e => savePrefs({ wind: e.target.value }) }),
            h.input({ type: 'time', value: p.wake, disabled: !isOwner, onchange: e => savePrefs({ wake: e.target.value }) }),
            h.label({ style: 'font-size:12px' }, 'Goal(h) ', h.input({ type: 'number', min: 4, max: 12, step: 0.5, value: +(p.sleepMin / 60).toFixed(1), disabled: !isOwner, style: 'width:52px', onchange: e => savePrefs({ sleepMin: (+e.target.value || 8) * 60 }) }))
          ),
          h.details(h.summary('Bedroom Environment Checklist'),
            h.div({ style: 'display:grid;gap:4px;margin-top:6px' }, ...BED_CHECKS.map((lbl, i) => h.label(
              h.input({ type: 'checkbox', checked: Boolean((p.mask >> i) & 1), disabled: !isOwner, onchange: () => savePrefs({ mask: p.mask ^ (1 << i) }) }), ` ${lbl}`
            )))
          )
        );
      },
      () => canOwn() ? f : h.small({ class: 'pk-card' }, `Read-only sleep view (${state.activeRole || 'delegated'}) — manual logging disabled.`),
      () => canOwn() ? h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Pre-Sleep Factors (Tap to Log Today)'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, ...FACTORS.map(([k, off]) => h.button({
          onclick: async () => {
            if (!canOwn()) return;
            await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'factor',?,1,?,1)`,
              [isoDay(), `${k}:${off}`, JSON.stringify({ off_h: off, key: k })], ['daily_bio']);
            ui.toast(`Logged ${k} (${off}h before bed)`);
          }
        }, `${k} (${off}h)`)))
      ) : null,
      h.div({ class: 'pk-card', style: 'display:grid;gap:4px' },
        h.b('Sleep History'),
        () => h.div({ style: 'display:grid;gap:4px' }, ...sleepSnap.val.list.map(r => h.div({ style: 'display:flex;justify-content:space-between;font-size:13px' },
          h.span(`${r.day} ${r.meta.nap ? '[Nap]' : ''} [${r.meta.src || r.key}]${r.meta.trigger ? ` · ${r.meta.trigger}` : ''}`),
          h.b(`${(r.val / 60).toFixed(1)}h`)
        )))
      )
    );
  };

  const renderRecovery = () => {
    const svgHost = h.div();
    const startCooldown = (steps, sport) => {
      if (!canOwn()) return;
      coolClockOff?.(); let idx = 0, rem = steps[0][1], lastMs = Date.now();
      coolStep.val = steps[0][0]; coolRem.val = rem;
      coolClockOff = clock(async now => {
        const dt = (now - lastMs) / 1e3; lastMs = now; rem -= dt; coolRem.val = Math.max(0, Math.ceil(rem));
        if (rem <= 0) {
          audio.beep(660, 100);
          if (++idx < steps.length) { rem = steps[idx][1]; coolStep.val = steps[idx][0]; audio.say(coolStep.val); }
          else {
            coolClockOff?.(); coolClockOff = null; coolStep.val = 'Cooldown complete';
            if (canOwn()) {
              const dur = steps.reduce((a, b) => a + b[1], 0);
              await db.exec(`INSERT OR IGNORE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,metrics,details,src) VALUES(?,?,?,?,'recovery',?,1,'{}','{}','live')`,
                [`rec_${Date.now()}`, isoDay(), Date.now(), dur, sport || 'mobility'], ['sessions']);
              clearRecNudge();
              recordJitai('recovery_check', 'acted', { via: 'cooldown' });
              ui.toast('Cooldown logged');
            }
          }
        }
      });
    };

    return h.div({ style: 'display:grid;gap:12px' },
      h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.b({ style: 'margin-right:auto' }, '12-Muscle Anatomy & 36–72h Decay'),
          h.button({ 'data-on': () => activeMode.val === 'recovery', onclick: () => { activeMode.val = 'recovery'; } }, 'Recovery'),
          h.button({ 'data-on': () => activeMode.val === 'focus', onclick: () => { activeMode.val = 'focus'; } }, 'Active Focus'),
          h.button({ onclick: () => { state.activeView = 'calendar'; } }, 'Calendar'),
          h.button({ onclick: () => openReportSheet() }, 'Last Report')
        ),
        () => {
          const focus = state.kineActive?.muscle ? [state.kineActive.muscle] : jParse(musSnap.val.latestSess?.details, {}).muscles || [];
          ui.slotSvg(svgHost, buildAnatomySvg(musSnap.val.now, focus));
          return svgHost;
        }
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.b('Soreness (Tap 0–3) & Hard Sets'),
        () => {
          const isOwner = canOwn();
          return h.div({ style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(115px,1fr));gap:6px' }, ...MUSCLES.map(m => {
            const cur = musSnap.val.sore[m] || { sev: 0, sets: 0 }, rec = musSnap.val.now[m] ?? 100;
            const saveS = async (sev, sets) => {
              if (!canOwn()) return;
              await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'soreness',?,?,?,1)`,
                [isoDay(), m, sev, JSON.stringify({ sets, sessionId: musSnap.val.latestSess?.day === isoDay() ? musSnap.val.latestSess.id : null })], ['daily_bio']);
              clearRecNudge();
              recordJitai('recovery_check', 'acted', { via: 'soreness' });
            };
            return h.div({ class: 'pk-card', style: `padding:6px;display:flex;justify-content:space-between;align-items:center;border-color:${['#8884', '#10b981', '#f59e0b', '#ef4444'][cur.sev]}` },
              h.span({ style: isOwner ? 'cursor:pointer' : 'default', onclick: () => isOwner && saveS((cur.sev + 1) % 4, cur.sets) }, h.b(m), h.div(h.small(`${rec}% · S${cur.sev}`))),
              h.button({ style: 'padding:2px 6px', disabled: !isOwner, onclick: () => saveS(cur.sev, cur.sets + 1) }, `+${cur.sets}`)
            );
          }));
        }
      ),
      () => {
        const s = musSnap.val.latestSess, key = PROTOCOLS[s?.sport] ? s.sport : (PROTOCOLS[s?.kind] ? s.kind : 'mobility'), steps = PROTOCOLS[key], isOwner = canOwn();
        return h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
          h.div({ style: 'display:flex;justify-content:space-between;align-items:center' },
            h.b(`Recovery Protocol (${key})`),
            h.button({ 'data-on': 'true', disabled: !isOwner, onclick: () => coolClockOff ? (coolClockOff(), coolClockOff = null, coolRem.val = 0) : startCooldown(steps, key) }, () => coolRem.val ? `${coolStep.val} (${coolRem.val}s)` : 'Start Cooldown')
          ),
          ...steps.map(([txt, sec]) => h.label(h.input({ type: 'checkbox', disabled: !isOwner }), ` ${txt} (${Math.round(sec / 60)}m)`))
        );
      }
    );
  };

  const renderLoadInsights = () => {
    const zHost = h.div();
    return h.div({ style: 'display:grid;gap:12px' },
      () => {
        const l = loadSnap.val, pro = hasPro(), isOwner = canOwn(), ph = resolveProPrice();
        return h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
          h.b('3-Tier Cross-Modality Load'),
          h.div(`Tier 1 (Weekly): ${l.wkLoad} AU · ${l.whoMin} WHO active min (${l.activeDays} active days)`),
          h.div(`Tier 2 (EWMA): 7d ${l.ew7} vs 28d ${l.ew28} (Ratio ${l.ratio}x — steady pacing)`),
          pro ? (() => {
            const pts = l.z60.map((z, i) => `${(i / 59 * 100).toFixed(1)},${(20 - Math.max(-3, Math.min(3, z)) * 5.5).toFixed(1)}`).join(' ');
            ui.slotSvg(zHost, `<svg viewBox="0 0 100 40" style="width:100%;height:76px;border:1px solid #8883;border-radius:8px"><line x1="0" y1="20" x2="100" y2="20" stroke="#8884" stroke-dasharray="2"/><polyline fill="none" stroke="#2563eb" stroke-width="1.6" vector-effect="non-scaling-stroke" points="${pts}"/></svg>`);
            return h.div({ style: 'display:grid;gap:6px' },
              h.small('Tier 3 (Pro-Lab): 60-Day Rolling Load Z-Score'), zHost,
              h.details(h.summary('Raw Bio-Ledger (14d)'),
                h.table({ style: 'width:100%;font-size:12px' },
                  h.tr(h.th('Day'), h.th('Load'), h.th('HRV'), h.th('RHR'), h.th('Sleep')),
                  ...l.ledger.map(r => h.tr(h.td(r.day.slice(5)), h.td(r.load), h.td(r.hrv), h.td(r.rhr), h.td(r.slp)))
                )
              )
            );
          })() : isOwner ? h.div({ class: 'pk-card', style: 'padding:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
            h.div(
              h.b('Tier 3: 60-Day Rolling Z-Score & 14d Raw Bio-Ledger'),
              ph.badge ? h.div(h.small(ph.badge)) : null
            ),
            h.button({ 'data-on': 'true', onclick: () => gatePro('tier3_load') }, `Unlock Pro-Lab · ${ph.label}`)
          ) : h.small('Tier 3 (60d z-score & Raw Bio-Ledger) locked on this vault.')
        );
      },
      () => {
        const ins = insightSnap.val, pro = hasPro(), isOwner = canOwn(), ph = resolveProPrice();
        if (pro || !ins.ready) {
          return h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
            h.b('Load-to-Biometric Insights (AR(1) + BH-FDR)'),
            ...ins.takeaways.map(t => h.div(t)),
            h.details(h.summary('Technical AR(1) / FDR Diagnostics'),
              ins.diag.length ? h.table({ style: 'width:100%;font-size:12px;margin-top:6px' },
                h.tr(h.th('Biometric'), h.th('n'), h.th('r'), h.th('p'), h.th('FDR q')),
                ...ins.diag.map(d => h.tr(h.td(d.label), h.td(d.n), h.td(d.r), h.td(d.p), h.td(d.q)))
              ) : h.small(`Waiting for 28+ paired days (${ins.nMax}/28).`)
            )
          );
        }
        const remCount = Math.max(0, ins.sigCount - 1);
        const teaserTitle = remCount > 0
          ? `${remCount} more personal load-recovery correlation${remCount > 1 ? 's' : ''} + 60d Z-Score ready`
          : `Full ${ins.diag.length}-signal AR(1)/FDR lag diagnostics + 60d Z-Score ready`;
        return h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
          h.b('Load-to-Biometric Insights (AR(1) + BH-FDR)'),
          h.div(ins.takeaways[0]),
          remCount > 0 ? h.div({ style: 'display:grid;gap:4px;filter:blur(3.5px);user-select:none;opacity:0.65', 'aria-hidden': 'true' },
            ...Array.from({ length: remCount }, (_, i) => h.div(`Personal lag correlation #${i + 2} (${ins.diag[i + 1]?.label || 'Biometric'}) ready in Pro-Lab.`))
          ) : null,
          h.div({ class: 'pk-card', style: 'padding:8px;display:grid;gap:6px;border-color:var(--ac)' },
            h.div({ style: 'display:flex;justify-content:space-between;align-items:baseline;gap:6px;flex-wrap:wrap' },
              h.b(teaserTitle),
              ph.badge ? h.small(ph.badge) : null
            ),
            isOwner
              ? h.button({ 'data-on': 'true', onclick: () => gatePro('ar1_aha') }, `Unlock Your Full Load-Recovery Matrix · ${ph.label}`)
              : h.small('Pro-Lab diagnostics locked on this vault.')
          )
        );
      }
    );
  };

  const renderBodyHrv = () => {
    const hrvSvgHost = h.div(), bodySvgHost = h.div();
    const wIn = h.input({ type: 'number', step: '0.1', placeholder: 'Weight kg', style: 'width:90px' });
    const bfIn = h.input({ type: 'number', step: '0.1', placeholder: 'BF %', style: 'width:68px' });
    const bfSrcSel = h.select({ title: 'Body-fat measurement source (gates Katch-McArdle BMR)' }, ...BF_SOURCES.map(([v, l]) => h.option({ value: v }, l)));
    const waistIn = h.input({ type: 'number', step: '0.1', placeholder: 'Waist cm', style: 'width:80px' });
    const mHrvIn = h.input({ type: 'number', step: '0.1', placeholder: 'RMSSD ms', style: 'width:90px' });
    const mRhrIn = h.input({ type: 'number', placeholder: 'RHR', style: 'width:66px' });
    const csvIn = h.textarea({ rows: 2, placeholder: 'Paste raw R-R ms values OR YYYY-MM-DD,rmssd rows' });

    return h.div({ style: 'display:grid;gap:12px' },
      h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        () => {
          const s = hrvSnap.val;
          ui.slotSvg(hrvSvgHost, buildHrvSvg(s));
          return h.div({ style: 'display:grid;gap:6px' },
            h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
              h.b('HRV 60-Day Baseline'),
              s.keys.length > 1 ? h.select({ onchange: e => { hrvKey.val = e.target.value; recompute(); } }, ...s.keys.map(k => h.option({ value: k, selected: k === s.key }, k))) : h.small(s.key || 'none'),
              h.small(s.calibrated ? `7d ${Math.exp(s.m7).toFixed(0)}ms · CV ${s.cv7}%` : `Building baseline (${s.count}/14d)`)
            ),
            hrvSvgHost,
            ...s.rejected.map(r => h.div({ style: 'display:flex;justify-content:space-between;align-items:center' },
              h.small(`Rejected ${r.day} (${r.key}, SQI ${r.meta.sqi ?? 0}%)`),
              h.button({ onclick: () => events.emit('hrv:inspect', { day: r.day, key: r.key }) }, 'Inspect Signal')
            ))
          );
        },
        () => canOwn() ? h.div({ style: 'display:grid;gap:8px' },
          h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
            h.select({ onchange: e => { state.hrvMeta = { ...(state.hrvMeta || {}), posture: e.target.value }; } }, ...['seated', 'supine', 'standing'].map(p => h.option({ value: p }, p))),
            mHrvIn, mRhrIn,
            h.button({
              'data-on': 'true',
              onclick: async () => {
                if (!canOwn()) return;
                const v = +mHrvIn.value; if (!(v > 0)) return;
                await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'hrv','rmssd:manual',?,?,3)`,
                  [isoDay(), +Math.log(v).toFixed(4), JSON.stringify({ ...(state.hrvMeta || {}), rawMs: v, rhr: +mRhrIn.value || null, sqi: 100, src: 'manual' })], ['daily_bio']);
                recordJitai('morning_hrv', 'acted', { via: 'manual' });
                events.emit('biometrics:daily', { day: isoDay(), kind: 'hrv' });
                mHrvIn.value = ''; ui.toast('Manual HRV saved');
              }
            }, 'Log HRV')
          ),
          h.details(h.summary('Advanced CSV R-R / Summary Import'),
            h.div({ style: 'display:grid;gap:6px;margin-top:6px' }, csvIn, h.button({
              onclick: async () => {
                if (!canOwn()) return;
                const lines = csvIn.value.trim().split(/\r?\n/).filter(Boolean), stmts = [];
                const nums = csvIn.value.match(/\b\d+(?:\.\d+)?\b/g)?.map(Number) || [];
                if (lines.length && /^\d{4}-\d{2}-\d{2}/.test(lines[0])) {
                  for (const l of lines) { const [d, v] = l.split(/[,;\t ]+/); if (+v > 0) stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'hrv','rmssd:csv',?,?,3)`, [d, +Math.log(+v).toFixed(4), JSON.stringify({ rawMs: +v, sqi: 100, src: 'csv' })]]); }
                } else {
                  const rr = nums.map(x => x > 0.25 && x < 2.2 ? x * 1000 : x).filter(x => x >= 250 && x <= 2200);
                  if (rr.length >= 20) stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'hrv','rmssd:csv',NULL,?,3)`, [isoDay(), JSON.stringify({ ...(state.hrvMeta || {}), rr, src: 'csv' })]]);
                }
                if (stmts.length) {
                  await db.batch(stmts, ['daily_bio']);
                  recordJitai('morning_hrv', 'acted', { via: 'csv' });
                  csvIn.value = ''; ui.toast(`Imported ${stmts.length} HRV record(s)`);
                }
              }
            }, 'Import CSV'))
          )
        ) : null
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.b('Body Composition (7d Rolling Median)'),
        () => canOwn() ? h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' }, wIn, bfIn, bfSrcSel, waistIn, h.button({
          'data-on': 'true',
          onclick: async () => {
            if (!canOwn()) return;
            const w = +wIn.value; if (!(w > 0)) return;
            const bf = bfIn.value ? +bfIn.value : null;
            const bfSrc = bf != null ? bfSrcSel.value : 'MANUAL';
            const lbm = bf != null ? +(w * (1 - bf / 100)).toFixed(1) : null;
            await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'body','weight',?,?,1)`,
              [isoDay(), w, JSON.stringify({ bf, bfSrc, lbm, girths: waistIn.value ? { waist: +waistIn.value } : {} })], ['daily_bio']);
            if (readProf().bio?.kg == null) await patchProf({ 'bio.kg': w }, 'manual');
            events.emit('biometrics:daily', { day: isoDay(), kind: 'body', w, bf, bfSrc, lbm });
            wIn.value = bfIn.value = waistIn.value = ''; ui.toast('Body check-in saved');
          }
        }, 'Log')) : null,
        () => {
          const b = bodySnap.val;
          if (b.med7.length >= 2) {
            const all = b.med7.flatMap(x => [x.raw, x.m]), mn = Math.min(...all) - 0.5, mx = Math.max(...all) + 0.5;
            const y = v => (34 - (v - mn) / (mx - mn || 1) * 30).toFixed(1), x = i => (4 + i / (b.med7.length - 1) * 92).toFixed(1);
            const poly = b.med7.map((p, i) => `${x(i)},${y(p.m)}`).join(' ');
            const dots = b.med7.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.raw)}" r="1.2" fill="#94a3b8"/>`).join('');
            ui.slotSvg(bodySvgHost, `<svg viewBox="0 0 100 38" style="width:100%;height:72px">${dots}<polyline fill="none" stroke="#2563eb" stroke-width="2" vector-effect="non-scaling-stroke" points="${poly}"/></svg>`);
          }
          return h.div(
            b.latest ? h.small(`Latest: ${b.latest.val}kg · 7d Median: ${b.med7[b.med7.length - 1]?.m.toFixed(1)}kg${b.latest.meta.lbm ? ` · LBM ${b.latest.meta.lbm}kg (${b.latest.meta.bfSrc || 'MANUAL'})` : ''}`) : h.small('No body entries yet'),
            bodySvgHost
          );
        }
      )
    );
  };

  const onNotifAction = async a => {
    const type = String(a?.type || a?.action || '');
    if (type === 'alarm:dismiss') {
      if (!canOwn()) return;
      const ts = a?.ts || Date.now(), d = new Date(ts), day = isoDay(ts);
      const wakeMin = d.getHours() * 60 + d.getMinutes();
      const patch = { alarmFiredMin: wakeMin, trigger: a?.trigger || a?.data?.trigger || 'deadline', snoozes: Number(a?.snoozes ?? a?.data?.snoozes ?? 0) };
      alarmWakeDraft.val = { day, wakeMin, ...patch };
      recordJitai('sleep_wake', 'acted', { via: 'alarm' });
      const ex = (await db.query(`SELECT key,val,meta,prio FROM daily_bio WHERE day=? AND kind='sleep' ORDER BY prio ASC LIMIT 1`, [day]).catch(() => []))[0];
      if (ex) {
        const meta = { ...jParse(ex.meta, {}), ...patch };
        await db.exec(`UPDATE daily_bio SET meta=? WHERE day=? AND kind='sleep' AND key=?`, [JSON.stringify(meta), day, ex.key], ['daily_bio']).catch(() => {});
      }
      if (sleepSnap.val.prefs.alarm.promptHrvOnWake) maybeProposeMorningHrv(true);
      return;
    }
    const id = String(a?.id || '');
    if (/^(jitai:)?(sleep|jetlag)/.test(id) && a?.actionId === 'OPEN') state.activeView = 'sleep-suite';
    else if (id.startsWith('cal:') && a?.actionId === 'OPEN') state.activeView = 'calendar';
  };

  events.on('ble:hr', f => {
    const ns = nightstand.val, eff = sleepSnap.val.alarmCtx.effective;
    if (!ns.on || ns.ringing || !f?.bpm || eff.windowMin <= 0 || eff.sensorMode === 'strict') return;
    const now = Date.now();
    nightHrBuf.push({ ts: now, bpm: f.bpm });
    nightHrBuf = nightHrBuf.filter(x => now - x.ts <= 6e4);
    if (nightHrBuf.length < 5) return;
    const avg60 = mean(nightHrBuf.map(x => x.bpm));
    const winStart = ns.deadlineTs - eff.windowMin * 6e4;
    if (now < winStart) {
      const nextTrough = ns.troughHr == null ? Math.round(avg60) : Math.min(ns.troughHr, Math.round(avg60));
      if (nextTrough !== ns.troughHr) nightstand.val = { ...ns, troughHr: nextTrough };
    } else if (now < ns.deadlineTs && ns.troughHr != null && avg60 >= ns.troughHr + 5) {
      fireWebAlarm('arousal_hr');
    }
  });

  events.on('db:changed', tags => {
    if (tags.includes('*') || tags.includes('vault_items')) entRev.val++;
    if (tags.includes('*') || tags.includes('daily_bio') || tags.includes('sessions') || tags.includes('schedule') || tags.includes('kv_cfg') || tags.includes('profile') || tags.includes('vault_items')) {
      recompute();
      loadCalendar();
    }
  });
  events.on('nutrition:plan', () => { recompute(); loadCalendar(); });
  events.on('entitle:changed', () => { entRev.val++; });
  events.on('backup:restored', () => { entRev.val++; recompute(); loadCalendar(); });
  events.on('biometrics:daily', async d => {
    await recompute();
    loadCalendar();
    if (d?.kind !== 'hrv') maybeProposeMorningHrv(false);
    else recordJitai('morning_hrv', 'acted', { via: 'sync' });
  });
  events.on('wearable:sync', async () => {
    await recompute();
    loadCalendar();
    maybeProposeMorningHrv(false);
  });
  events.on('training:load', async d => {
    if (d?.id && !d.deleted && !d.updated) await reconcileSchedule(d);
    await recompute();
    loadCalendar();
    if (d?.id && !d.deleted && !d.updated) {
      if (!reportMute) openReportSheet(d.id);
      scheduleRecoveryNudge();
    }
  });
  events.on('notify:action', onNotifAction);
  events.on('native:action', onNotifAction);

  const dispose = () => { coolClockOff?.(); coolClockOff = null; clearRecNudge(); stopNightstand(); dragRow = null; };
  defer(dispose);
  recompute();

  return {
    facets: [
      { kind: 'widget', id: 'readiness', title: 'Readiness & Load', prio: 10, render: renderHomeReadiness },
      { kind: 'widget', id: 'energy', title: 'Fuel & Fluid', prio: 20, render: renderEnergyWidget },
      { kind: 'widget', id: 'steps', title: 'Daily Steps', prio: 25, render: renderStepsWidget },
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
