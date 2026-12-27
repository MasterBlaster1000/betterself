/**
 * @fileoverview Systemic physiology, readiness, 3-tier load, AR(1) statistical insights, HRV, circadian sleep, Smart Alarms & Wake-Window Policy, body composition, steps, 12-muscle recovery, Flexible Scheduling, Master Profile / Staged JIT / Adaptive Refresh integration, Unified Entitlements, RBAC, Paywall Placement, and Pricing Localization cartridge.
 *
 * - Consumes Master Profile (`state.profile` / `ctx.profile`) replacing standalone `sleep_prefs`, `step_cfg`, and `report_mute` `kv_cfg` rows (`goals.steps`, `goals.streak`, `goals.sleepMin`, `goals.wakeTargetMin`, `goals.sleepMask`, `goals.sleepRem`, `goals.windMin`, `goals.windDownMin`, `goals.alarm`, `privacy.reportMute`, `bio.cycleTrack`, `bio.kg`, `hr.rhr`).
 * - Gates circadian reminder toggles via `ctx.profile.ensure(['goals.wakeTargetMin', 'goals.sleepMin'])` and surfaces inline `ctx.profile.ensure(['bio.cycleTrack'], { mode: 'inline' })` once when `bio.sex === 'f'`.
 * - Dispatches `ctx.profile.propose(...)` on >=4 bpm 14d RHR shift (`hr.rhr`), >=3% or >=2 kg 7d median weight drift (`bio.kg`), 28d step-goal drift (`goals.steps`: >125% or <65%), and >45m 28d circular wake-target drift (`goals.wakeTargetMin`).
 * - Computes strictly partitioned `(metric:method)` HRV baselines (`state.hrvReadiness`: 7d mean/CV, 60d SWC, 14d calibration gate cleared immediately by backfill), 5-signal daily readiness (`state.dailyReadiness` with illness/injury/travel/taper/race overrides, `+0.35 SD` luteal phase adjustment, and soft reschedule suggestions via `ctx.sched`), 3-tier cross-modality load (`state.cardioLoad`: weekly/WHO, 7d/28d EWMA, `opt-in:pro-lab` 60d z-score SVG & raw bio-ledger), and 28d-gated lag-1 AR(1)-prewhitened Fisher-z + Benjamini-Hochberg FDR insights (`state.loadInsights`).
 * - Enforces Unified Cross-Platform Entitlements (`ctx.entitle` / `ctx.capabilities` reactive over `vault_items` signed grants), contextual Surface A "Aha-Moment" paywall placement (unlocking #1 AR(1)/FDR insight free at `n >= 28` while gating secondary correlations, full diagnostics, 60d z-score SVG, and raw bio-ledger behind `opt-in:pro-lab` with workout-active immunity and 24h soft-teaser snooze), and 3-tier Pricing Localization (native StoreKit 2 / Play Billing `state.billingCatalog`, cached 7d Web MoR PPP quote `kv_cfg('price_quote')`, and deterministic 12-currency offline `Intl` PPP fallback).
 * - Enforces cryptographic RBAC bitmasks (`ctx.can`: `READ_BIO=1`, `READ_SESS=2`, `WRITE_PLAN=4`, `WRITE_OWN=16`) so delegated `coach` sessions can execute soft schedule shifts without mutating personal biometrics/alarms/profile, and `clinician_ro` sessions operate in strict zero-write, zero-OS-alarm read-only mode.
 * - Delegates behavioral nudge policy, snooze shifting, fatigue throttling, contextual suppression, and global daily caps to `ctx.jitai` (`web/kernel.js`), proposing circadian wind-down/wake (`sleep_wind`, `sleep_wake`), Social Jetlag (`sleep_jetlag`), post-wake Morning HRV (`morning_hrv`), and post-session recovery (`recovery_check`) intents and calling `ctx.jitai.record(<id>, 'acted')` on direct UI logs.
 * - Integrates Smart Alarms & Wake-Window Policy (`state.profile.goals.alarm`): circular `atan2` SCS jetlag guardrails ("Bridge Wake"), automatic wind-down anchoring, life-context overrides (`race`/`travel` strict deadline lock, `illness`/sleep-debt "Recovery Shift"), anti-inertia snooze caps, native `notify.alarmSync` OS scheduling, degraded Web Nightstand fallback (`ble:hr` + `DeviceMotionEvent` arousal + `ctx.audio.ramp` + hard deadline), and closed-loop `alarm:dismiss` wake-time auto-fill into `daily_bio`.
 * - Provides manual and CSV raw-R-R/summary HRV logging (`state.hrvMeta`) paired with a 60-day context-annotated baseline SVG and free read-only `hrv:inspect` diagnostic triggers on rejected captures.
 * - Implements the circadian sleep suite, 7-day rolling median body composition & LBM sparklines, Home CSS `conic-gradient` step ring, and bilateral mirrored 12-muscle anatomy SVG driving active-lift focus, tap-to-cycle soreness/hard-sets logging, 36–72h exponential recovery decay (`state.muscleReadiness`), 7-day readiness calendar, guided cooldown timers, and post-workout report sheets.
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
  const isoDay = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);
  const dayOff = n => isoDay(Date.now() - n * 864e5);
  const normMin = m => ((Math.round(m) % 1440) + 1440) % 1440;
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const toMin = hhmm => { const [a, b] = String(hhmm || '00:00').split(':').map(Number); return normMin((a || 0) * 60 + (b || 0)); };
  const fmtMin = m => { const x = normMin(m); return `${String((x / 60) | 0).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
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
    // Tier 1: Authoritative Native StoreKit 2 / Google Play Billing catalog via companion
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
    // Tier 2: Cached 7-day Web Merchant-of-Record PPP / VAT quote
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
    // Tier 3: Deterministic Offline Intl + 12-Currency PPP Band Fallback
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
    return {
      label: `~${fmt}/mo`,
      badge: `${trialDays}d trial · Est. regional price`,
      tier: 'intl-ppp', est: true
    };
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
  const circStats = mins => {
    if (!mins.length) return { mid: 0, R: 0 };
    let cs = 0, sn = 0;
    for (const m of mins) { const th = (m / 1440) * 2 * Math.PI; cs += Math.cos(th); sn += Math.sin(th); }
    const R = Math.hypot(cs, sn) / mins.length, mid = ((Math.atan2(sn, cs) * 1440 / (2 * Math.PI)) % 1440 + 1440) % 1440;
    return { mid, R };
  };
  const circDiff = (a, b) => { const d = Math.abs(a - b) % 1440; return Math.min(d, 1440 - d); };
  const signedCircDiff = (target, base) => (((target - base) % 1440) + 2160) % 1440 - 720;

  // Reactive snapshots
  const bioRows = vState([]), sessRows = vState([]), hrvKey = vState(''), activeMode = vState('recovery');
  const hrvSnap = vState({ keys: [], days: [], m7: 0, cv7: 0, m60: 0, sd60: 0, swc: [0, 0], calibrated: false, count: 0, rejected: [] });
  const readySnap = vState({ score: 75, text: 'Building baseline', ctx: [], subj: null, lutealAdj: false, reschedOffer: null });
  const loadSnap = vState({ wkLoad: 0, whoMin: 0, ew7: 0, ew28: 0, ratio: 1, activeDays: 0, z60: [], ledger: [] });
  const insightSnap = vState({ ready: false, nMax: 0, sigCount: 0, takeaways: [], diag: [] });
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

  let coolClockOff = null, reportMute = false, computing = false;
  let lastAlarmSig = '', lastRemSig = '', lastJetlagDay = '', lastMorningHrvDay = '', recNudgeTimer = null;
  let reschedDismissDay = '', lastReschedSig = '';
  let nightClockOff = null, alarmStop = null, nightWake = null, motHandler = null;
  let nightHrBuf = [], nightMotHits = 0, nightSnoozeUntil = 0;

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

  const applySoftResched = async (items, swapRecovery = false) => {
    if (!canPlan()) return;
    const today = isoDay(), tomorrow = isoDay(Date.now() + 864e5);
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
      if (stmts.length) await db.batch(stmts, ['schedule']);
    }
    reschedDismissDay = today;
    ui.toast(swapRecovery ? 'Swapped today to light recovery & shifted workouts' : 'Planned workouts shifted via Flexible Scheduler');
    recompute();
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

  const prewhiten = arr => {
    const m = mean(arr), z = arr.map(v => v - m);
    let num = 0, den = 0;
    for (let i = 1; i < z.length; i++) { num += z[i] * z[i - 1]; den += z[i - 1] * z[i - 1]; }
    const phi = den > 1e-9 ? Math.max(-0.95, Math.min(0.95, num / den)) : 0;
    const e = [];
    for (let i = 1; i < z.length; i++) e.push(z[i] - phi * z[i - 1]);
    return { phi, e };
  };

  const corrAr1 = (x, y) => {
    const px = prewhiten(x), py = prewhiten(y), n = px.e.length;
    if (n < 27) return null;
    const mx = mean(px.e), my = mean(py.e);
    let sxy = 0, sx = 0, sy = 0;
    for (let i = 0; i < n; i++) { const dx = px.e[i] - mx, dy = py.e[i] - my; sxy += dx * dy; sx += dx * dx; sy += dy * dy; }
    const r = sx > 0 && sy > 0 ? Math.max(-0.999, Math.min(0.999, sxy / Math.sqrt(sx * sy))) : 0;
    const fz = 0.5 * Math.log((1 + r) / (1 - r)) * Math.sqrt(Math.max(1, n - 3));
    const p = erfc(Math.abs(fz) / Math.SQRT2);
    return { r: +r.toFixed(3), p: +p.toFixed(4), n: n + 1, phiX: +px.phi.toFixed(2), phiY: +py.phi.toFixed(2) };
  };

  const recompute = async () => {
    if (computing) return;
    computing = true;
    try {
      const today = isoDay(), cut60 = dayOff(60), cutTs = Date.now() - 62 * 864e5;
      const [bio, sess, cfgs, schedRows] = await Promise.all([
        db.query(`SELECT day,kind,key,val,meta,prio FROM daily_bio WHERE day>=? ORDER BY day ASC`, [cut60]).catch(() => []),
        db.query(`SELECT id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,src FROM sessions WHERE ts>=? AND kind!='ckpt' ORDER BY ts DESC`, [cutTs]).catch(() => []),
        db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('price_quote','paywall_snooze')`).catch(() => []),
        db.query(`SELECT id,day,start_m,dur_m,prio,kind,tpl_id,spec FROM schedule WHERE day=? ORDER BY start_m ASC`, [today]).catch(() => [])
      ]);
      bioRows.val = bio; sessRows.val = sess;
      const cfgMap = Object.fromEntries(cfgs.map(c => [c.k, c.v]));
      quoteSnap.val = jParse(cfgMap.price_quote, null);
      paywallSnoozeTs.val = Number(cfgMap.paywall_snooze || 0);

      // Hydrate all settings exclusively from Master Profile (`state.profile`)
      const prof = readProf();
      profSnap.val = prof;
      const pGoals = prof.goals || {}, pPriv = prof.privacy || {};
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

      // --- Sleep SCS, 7d Circular bedM/wakeM (Quiet Hours Sync), Social Jetlag & Late-Workout Cross-Tag ---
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

      // Cross-tag late workouts within 3h before bedtime (Owner-only RBAC guard)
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

      // --- 5-Signal Readiness & Soft Reschedule Suggestions ---
      const lutealAdj = prof.bio?.cycleTrack !== false && /luteal/i.test(String(state.cyclePhase || ''));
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
        return sp.status !== 'done' && sp.status !== 'shifted' && ['cardio', 'strength', 'kine'].includes(r.kind);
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
      const rdObj = { score, tier, text, ctx: ctxFlags, subj: todayRd?.val ?? null, lutealAdj, reschedOffer };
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

      // Prevent syncing athlete OS alarms/reminders onto delegated Coach or Clinician devices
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

      // --- Body 7d Median & Steps ---
      const bRows = bio.filter(b => b.kind === 'body' && b.val > 0).map(r => ({ ...r, meta: jParse(r.meta, {}) }));
      const med7 = bRows.map((r, i) => ({ day: r.day, raw: r.val, m: med(bRows.slice(Math.max(0, i - 6), i + 1).map(x => x.val)) }));
      bodySnap.val = { list: [...bRows].reverse().slice(0, 14), med7: med7.slice(-30), latest: bRows[bRows.length - 1] || null };

      const stRows = bio.filter(b => b.kind === 'steps'), stMap = new Map(stRows.map(r => [r.day, r.val]));
      let streak = 0;
      for (let i = 0; i < 60; i++) { if ((stMap.get(dayOff(i)) || 0) >= stCfg.target) streak++; else if (i > 0) break; }
      const todaySteps = Math.round(stMap.get(today) || 0);
      stepSnap.val = { today: todaySteps, target: stCfg.target, showStreak: stCfg.showStreak, streak, hist: dayList.slice(-14).reverse().map(d => ({ day: d, steps: Math.round(stMap.get(d) || 0) })) };

      // --- Adaptive Refresh Drift Proposals (Owner-only, throttled by kernel ctx.profile) ---
      if (isOwner) {
        const rhr14Vals = dayList.slice(-14).map(d => rhrMap.get(d)).filter(v => v > 0);
        if (rhr14Vals.length >= 7 && prof.hr?.rhr != null) {
          const rhrMed14 = Math.round(med(rhr14Vals));
          if (Math.abs(rhrMed14 - prof.hr.rhr) >= 4)
            proposeProf('hr.rhr', rhrMed14, `14-day median resting HR shifted to ${rhrMed14} bpm (profile: ${prof.hr.rhr} bpm). Update baseline?`, 2);
        }

        const b7Vals = bRows.filter(r => r.day >= dayOff(6)).map(r => r.val);
        if (b7Vals.length && prof.bio?.kg > 0) {
          const curKg = Number(prof.bio.kg);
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

      // --- 12-Muscle Exponential Decay & 7-Day Calendar ---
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
        h.div({ style: 'display:flex;justify-content:space-between;align-items:baseline;gap:6px;flex-wrap:wrap' },
          h.span(h.b(`Readiness ${r.score}/100`), !isOwner ? h.small({ style: 'margin-left:6px;color:#f59e0b' }, `[${state.activeRole || 'read-only'}]`) : null),
          h.small(`${l.wkLoad} AU · ${l.whoMin}m WHO · EWMA ${l.ratio}x`)
        ),
        h.small(r.text, r.lutealAdj ? ' · Luteal +0.35 SD adjusted' : ''),
        h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap;align-items:center' },
          h.small('Feel:'), ...[1, 2, 3, 4, 5].map(v => h.button({ 'data-on': () => r.subj === v, disabled: !isOwner, style: 'padding:2px 7px', onclick: () => saveCheckIn(v) }, String(v))),
          ...CONTEXTS.map(c => h.button({ 'data-on': () => r.ctx.includes(c), disabled: !isOwner, style: 'padding:2px 6px;font-size:11px', onclick: () => saveCheckIn(null, c) }, c))
        ),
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
              sh.close();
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
        h.div({ style: 'display:flex;gap:6px;align-items:center' },
          h.b({ style: 'margin-right:auto' }, '12-Muscle Anatomy & 36–72h Decay'),
          h.button({ 'data-on': () => activeMode.val === 'recovery', onclick: () => { activeMode.val = 'recovery'; } }, 'Recovery'),
          h.button({ 'data-on': () => activeMode.val === 'focus', onclick: () => { activeMode.val = 'focus'; } }, 'Active Focus'),
          h.button({ onclick: () => openReportSheet() }, 'Last Report')
        ),
        () => {
          const focus = state.kineActive?.muscle ? [state.kineActive.muscle] : jParse(musSnap.val.latestSess?.details, {}).muscles || [];
          ui.slotSvg(svgHost, buildAnatomySvg(musSnap.val.now, focus));
          return svgHost;
        },
        () => h.div({ style: 'display:grid;grid-template-columns:repeat(7,1fr);gap:4px;text-align:center' }, ...musSnap.val.cal7.map(c =>
          h.div({ class: 'pk-card', style: 'padding:4px' }, h.small(c.day.slice(5)), h.div(h.b(`${c.avg}%`)))
        ))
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
        // Surface A ("Aha-Moment"): First personal takeaway unlocked free; secondary correlations & full diagnostics gated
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
        () => canOwn() ? h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, wIn, bfIn, waistIn, h.button({
          'data-on': 'true',
          onclick: async () => {
            if (!canOwn()) return;
            const w = +wIn.value; if (!(w > 0)) return;
            const bf = bfIn.value ? +bfIn.value : null, lbm = bf != null ? +(w * (1 - bf / 100)).toFixed(1) : null;
            await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'body','weight',?,?,1)`,
              [isoDay(), w, JSON.stringify({ bf, lbm, girths: waistIn.value ? { waist: +waistIn.value } : {} })], ['daily_bio']);
            if (readProf().bio?.kg == null) await patchProf({ 'bio.kg': w }, 'manual');
            events.emit('biometrics:daily', { day: isoDay(), kind: 'body', w, lbm });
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
            b.latest ? h.small(`Latest: ${b.latest.val}kg · 7d Median: ${b.med7[b.med7.length - 1]?.m.toFixed(1)}kg${b.latest.meta.lbm ? ` · LBM ${b.latest.meta.lbm}kg` : ''}`) : h.small('No body entries yet'),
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
    if (tags.includes('*') || tags.includes('daily_bio') || tags.includes('sessions') || tags.includes('schedule') || tags.includes('kv_cfg') || tags.includes('profile') || tags.includes('vault_items')) recompute();
  });
  events.on('entitle:changed', () => { entRev.val++; });
  events.on('backup:restored', () => { entRev.val++; recompute(); });
  events.on('biometrics:daily', async d => {
    await recompute();
    if (d?.kind !== 'hrv') maybeProposeMorningHrv(false);
    else recordJitai('morning_hrv', 'acted', { via: 'sync' });
  });
  events.on('wearable:sync', async () => {
    await recompute();
    maybeProposeMorningHrv(false);
  });
  events.on('training:load', async d => {
    await recompute();
    if (d?.id && !d.deleted && !d.updated) {
      if (!reportMute) openReportSheet(d.id);
      scheduleRecoveryNudge();
    }
  });
  events.on('notify:action', onNotifAction);
  events.on('native:action', onNotifAction);

  const dispose = () => { coolClockOff?.(); coolClockOff = null; clearRecNudge(); stopNightstand(); };
  defer(dispose);
  recompute();

  return {
    facets: [
      { kind: 'widget', id: 'readiness', title: 'Readiness & Load', prio: 10, render: renderHomeReadiness },
      { kind: 'widget', id: 'steps', title: 'Daily Steps', prio: 25, render: renderStepsWidget },
      { kind: 'tab', id: 'sleep-suite', pillar: 'Sleep', title: 'Sleep & SCS', render: renderSleep },
      { kind: 'tab', id: 'rec-hub', pillar: 'Recovery', title: 'Anatomy & Recovery', render: renderRecovery },
      { kind: 'tab', id: 'load-insights', pillar: 'Recovery', title: 'Load & Insights', render: renderLoadInsights },
      { kind: 'tab', id: 'body-hrv', pillar: 'Body/More', title: 'Body & HRV', render: renderBodyHrv }
    ],
    dispose
  };
}
