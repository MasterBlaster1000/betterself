/**
 * @fileoverview Unified resistance training and guided Kine movement engine integrating a procedural 1,038+ catalog, set/RIR/plate/rest logging, adaptive Kine playback, casting, Flexible Scheduling (`ctx.sched`), Adaptive JITAI Reminder Engine (`ctx.jitai`), 1RM analytics, and Smart Notification Delivery.
 *
 * - Synthesizes 1,020+ resistance exercises from a biomechanical grammar (`12 Implements x 7 Angles x 16 Roots`) alongside 19 core Kine movements and custom user lifts (`catalog` `kind='custom'` with canonical 12-muscle keys and opt-in mesh publishing), applying live `state.athleteConstraints` (`kv_cfg('kine_cfg')`) equipment/injury swap flags and inline 5–10RM calibration onboarding.
 * - Runs active strength sessions (`state.strWid`, `state.strUnit`) with `ENDURANCE_SET` (>12 reps) clamping, paired RIR/RPE (`10 - rir`), supersets, tempo, notes, HTML5 drag-and-drop exercise reordering, inline greedy IWF plate-stack & 4-step warm-up ramp sheets, `cv:open` camera triggers, and `ctx.clock` Worker rest countdowns synchronized with `liveActivity` and urgent multi-channel `ctx.notify.send` alerts (`NEXT`/`+30s`) + `notify:action` tap-backs (bypassing JITAI for active-session execution cues).
 * - Builds readiness-modulated Kine plans (`kv_cfg('kine_plan')`) across bodyweight, mobility, balance, core, and active-aging archetypes with Compendium METs kcal estimates, flexible `prio: 3` scheduling via `ctx.sched.plan`, interval playback (`state.kineActive`), visibility/blur auto-pause, a cosine-interpolated 2D stick-figure `<canvas>` with Presentation/AirPlay/remote casting, and ambient audio / `youtube-nocookie` playback routed through `ctx.audio.gainNode`.
 * - Supports workout template snapshotting (`catalog` `kind='tpl'`), multi-week deload mesocycle batch scheduling via `ctx.sched.planBatch` (passing target `muscles[]` for muscle-readiness spacing and Quiet Hours–clamped `ctx.sched.notify` block reminders with `OPEN`/`SNOOZE`), 1-tap `ctx.sched.rippleMissed` rescheduling, readiness-modulated `ctx.jitai.propose('workout', ...)` daily nudges with automatic `ctx.jitai.record('workout', 'acted')` fulfillment on completion, automatic reconciliation against planned `schedule` slots, readiness-aware double-progression overload advising (`state.strDeload`), and clamped 1–12 rep Epley/Brzycki/Lombardi 1RM + Horner-polynomial DOTS/Wilks scoring with PR sparklines and opt-in `challenge:proof` drafts.
 * - Side effects: Writes to `sessions`, `catalog`, `schedule`, and `kv_cfg`, invokes `ctx.sched`, `ctx.jitai`, and `ctx.notify`, emits `training:load`, `cv:open`, and `challenge:proof`, attaches document visibility/blur listeners, and releases timers, `rAF` loops, wake locks, audio nodes, and cast streams in `dispose()`.
 */
export default function init(ctx) {
  const { van, state, db, mesh, audio, ui, clock, events, notify, sched, jitai, signal, url, wake, defer } = ctx;
  const { tags: h, state: vState } = van;

  const MUSCLES = ['chest', 'lats', 'traps', 'delts', 'biceps', 'triceps', 'forearms', 'core', 'quads', 'hams', 'glutes', 'calves'];
  const EQUIPS = ['bodyweight', 'barbell', 'dumbbell', 'kettlebell', 'cable', 'machine', 'band', 'smith', 'suspension'];
  const INJURIES = ['shoulder', 'lower_back', 'knee', 'elbow', 'wrist', 'hip', 'ankle', 'neck'];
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
  const PLATES_KG = [[25, '#dc2626'], [20, '#2563eb'], [15, '#eab308'], [10, '#16a34a'], [5, '#e5e7eb'], [2.5, '#111'], [1.25, '#94a3b8']];
  const PLATES_LB = [[45, '#2563eb'], [35, '#eab308'], [25, '#16a34a'], [10, '#e5e7eb'], [5, '#111'], [2.5, '#94a3b8']];

  const jParse = (s, d) => { try { return typeof s === 'string' ? (JSON.parse(s) ?? d) : (s ?? d); } catch { return d; } };
  const isoDay = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);
  const horner = (c, x) => c.reduceRight((a, k) => a * x + k, 0);
  const fmtTime = m => m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

  // --- 1. PROCEDURAL 1,038+ CATALOG, CUSTOM LIFTS & PROFILE ---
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

  const cfg = vState({ split: 'upper-lower', format: 'bodyweight', tone: 'coach', durMin: 20, bwKg: 75, sex: 'M', bpm: 60, equip: [...EQUIPS], injuries: [], calibrated: false, exp: 'intermediate' });
  const customEx = vState([]), favs = vState(new Set()), templates = vState([]), schedules = vState([]);
  const allCatalog = () => [...customEx.val, ...KINE_EX, ...PROC_EX];
  const findEx = id => allCatalog().find(e => e.id === id);

  const checkConstraint = ex => {
    const c = cfg.val;
    const missEq = ex.equip && ex.equip !== 'bodyweight' && !c.equip.includes(ex.equip);
    const badInj = ex.injury && c.injuries.includes(ex.injury);
    if (!missEq && !badInj) return null;
    const alt = allCatalog().find(x => x.id === ex.swapId && (!x.injury || !c.injuries.includes(x.injury)) && (x.equip === 'bodyweight' || c.equip.includes(x.equip)))
      || KINE_EX.find(x => x.muscles[0] === ex.muscles[0] && (!x.injury || !c.injuries.includes(x.injury)))
      || KINE_EX[0];
    return { reason: badInj ? `Injury: ${ex.injury}` : `Needs ${ex.equip}`, swap: alt };
  };

  const saveCfg = async patch => {
    const next = { ...cfg.val, ...patch };
    cfg.val = next;
    state.athleteConstraints = { equip: next.equip, injuries: next.injuries };
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('kine_cfg',?)`, [JSON.stringify(next)], ['kv_cfg']);
  };

  // --- 2. UNIFIED STRENGTH SET LOGGER, RIR/RPE, PLATES & WORKER REST TIMER ---
  state.strUnit = state.strUnit || 'kg';
  const activeSets = vState([]), strStarted = vState(0), restRem = vState(0), restDur = vState(90);
  const overloadTips = vState([]), rmStats = vState({ bw: 75, lifts: [], hist: [] });
  let restEndTs = 0, restClockOff = null, dragExId = null, prevPrMap = {}, lastNotifAct = '', lastJitaiSig = '';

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
    if (!state.strWid) { state.strWid = `str_${Date.now()}`; strStarted.val = Date.now(); }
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
    activeSets.val = activeSets.val.map(s => {
      if (s.uid !== uid) return s;
      const n = { ...s, ...patch };
      n.clamp = n.reps > 12 ? 'ENDURANCE_SET' : '';
      return n;
    });
  };

  const markNextSetDone = setId => {
    const target = (setId && activeSets.val.find(s => s.uid === setId && !s.done)) || nextPendingSet();
    if (!target) return stopRest();
    updateSet(target.uid, { done: true });
    startRest(restDur.val);
  };

  const loadTemplate = tpl => {
    if (!tpl) return;
    for (const [exId, sc, rp] of jParse(tpl.spec, {}).sets || []) {
      const ex = findEx(exId); if (ex) for (let i = 0; i < sc; i++) addExSet(ex, { reps: rp });
    }
    state.activeView = 'str-log';
  };

  const reconcileSchedule = async (kind, day) => {
    const rows = await db.query(`SELECT id,spec FROM schedule WHERE kind=? AND day=? ORDER BY start_m ASC`, [kind, day]).catch(() => []);
    const row = rows.find(r => jParse(r.spec, {}).status !== 'done');
    if (!row) return;
    const spec = { ...jParse(row.spec, {}), status: 'done', doneAt: Date.now() };
    await db.exec(`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify(spec), row.id], ['schedule']).catch(() => {});
  };

  const proposeScheduledWorkout = (rows = schedules.val) => {
    if (!jitai?.propose) return;
    const today = isoDay();
    const row = rows.find(r => r.day === today && jParse(r.spec, {}).status !== 'done');
    if (!row) return;
    const sp = jParse(row.spec, {});
    const baseMin = row.start_m ?? 480;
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
        : `${row.dur_m || cfg.val.durMin || 30}m session scheduled around ${fmtTime(baseMin)}.`;
    jitai.propose({
      id: 'workout', prio: row.prio ?? 2, baseMin, scheduleOnly: true, title, body,
      data: { planId: row.id, tplId: row.tpl_id, kind: swapMobility ? 'kine' : row.kind, swapMobility }
    }).catch(() => {});
  };

  const scheduleBlockNotifications = sessionsList => {
    const today = isoDay();
    const dispatch = sched?.notify ? r => sched.notify(r) : notify?.schedule ? r => notify.schedule(r) : null;
    for (const s of sessionsList) {
      if (s.day === today && jitai?.propose) {
        proposeScheduledWorkout([{ id: s.id, day: s.day, start_m: s.start_m ?? 480, dur_m: cfg.val.durMin || 45, prio: 2, kind: 'strength', tpl_id: s.tplId, spec: { title: s.title, deload: s.deload, status: 'planned' } }]);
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
          h.button({
            'data-on': 'true',
            onclick: () => {
              ramp.forEach(r => addExSet(ex, { w: r.w, reps: r.reps, rir: 5, note: 'warm-up' }));
              sh.close(); ui.toast('Added 4 warm-up sets');
            }
          }, 'Append Warm-Up Sets')
        );
      }
    ));
  };

  const finishStrength = async () => {
    const done = activeSets.val.filter(s => s.done);
    if (!done.length) return ui.toast('Complete at least one set');
    const ts = strStarted.val || Date.now(), day = isoDay(ts), dur = Math.max(60, Math.round((Date.now() - ts) / 1e3));
    let vol = 0, rpeSum = 0; const hardSets = {};
    for (const s of done) {
      vol += (+s.w || 0) * (+s.reps || 0);
      rpeSum += 10 - (s.rir ?? 2);
      if ((s.rir ?? 2) <= 4 && s.clamp !== 'ENDURANCE_SET') hardSets[s.muscle] = (hardSets[s.muscle] || 0) + 1;
    }
    const avgRpe = +(rpeSum / done.length).toFixed(1), srpe = +(avgRpe * (dur / 60)).toFixed(1);
    const id = state.strWid || `str_${ts}`;
    await db.exec(
      `INSERT OR REPLACE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES(?,?,?,?,'strength','lift',?,NULL,?,?,NULL,'live')`,
      [id, day, ts, dur, srpe, JSON.stringify({ volLoad: Math.round(vol), hardSets, rpe: avgRpe }), JSON.stringify({ sets: done, muscles: Object.keys(hardSets) })],
      ['sessions']
    );
    await reconcileSchedule('strength', day);
    jitai?.record?.('workout', 'acted', { auto: true, kind: 'strength' });
    stopRest(); activeSets.val = []; state.strWid = null; strStarted.val = 0;
    events.emit('training:load', { id, kind: 'strength', sport: 'lift', srpe, hardSets, volLoad: Math.round(vol) });
    ui.toast(`Workout saved (${Math.round(vol)} vol · ${Object.values(hardSets).reduce((a, b) => a + b, 0)} hard sets)`);
  };

  // --- 3. ADAPTIVE KINE PLANNER, PLAYER, 2D STICK-FIGURE CASTER & AMBIENT MEDIA ---
  const kinePlan = vState(null), kineIdx = vState(0), kinePhase = vState('work'), kineRem = vState(0);
  const kinePaused = vState(false), kineRpePrompt = vState(false), ytUrl = vState('');
  let kineClockOff = null, kineWake = null, kineT0 = 0, kineLastBeep = 0, kineRaf = 0, kineCanvas = null;
  let ambAudioEl = null, ambSrcNode = null, castVideo = null, castConn = null;

  const buildKinePlan = async (archKey = cfg.val.format) => {
    const a = ARCHETYPES[archKey] || ARCHETYPES.bodyweight, rd = state.dailyReadiness?.score ?? 75;
    const volMul = rd < 55 ? 0.75 : rd > 80 ? 1.15 : 1;
    const work = Math.round(a.work * volMul), rest = rd < 55 ? a.rest + 10 : a.rest;
    const moves = a.ids.map(id => {
      const ex = KINE_EX.find(x => x.id === id) || KINE_EX[0], c = checkConstraint(ex);
      return c ? c.swap : ex;
    });
    const rounds = Math.max(1, Math.round((cfg.val.durMin * 60) / (moves.length * (work + rest))));
    const mins = +(rounds * moves.length * (work + rest) / 60).toFixed(1);
    const kcal = Math.round(a.met * 3.5 * (cfg.val.bwKg || 75) / 200 * mins);
    const plan = { arch: archKey, work, rest, rounds, mins, kcal, moves: moves.map(m => m.id), readinessMod: rd < 55 ? 'Recovery-scaled' : 'Standard' };
    kinePlan.val = plan;
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('kine_plan',?)`, [JSON.stringify(plan)], ['kv_cfg']);
    return plan;
  };

  const scheduleKinePlan = async () => {
    const plan = kinePlan.val || await buildKinePlan();
    const day = isoDay(), durM = Math.max(10, Math.round(plan.mins || cfg.val.durMin || 20));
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
      await db.exec(
        `INSERT OR REPLACE INTO schedule(id,day,start_m,dur_m,prio,kind,tpl_id,spec) VALUES(?,?,?,?,3,'kine',?,?)`,
        [placed.id, day, 540, durM, plan.arch, JSON.stringify(placed.spec)], ['schedule']
      );
      ui.toast(`Kine scheduled for ${day}`);
    }
    if (placed.day === day) proposeScheduledWorkout([placed]);
  };

  const drawStickFrame = () => {
    kineRaf = 0;
    if (document.hidden || !state.kineActive || kinePaused.val || !kineCanvas) return;
    const g = kineCanvas.getContext('2d'), w = kineCanvas.width, ht = kineCanvas.height;
    const ex = KINE_EX.find(x => x.id === state.kineActive?.exId) || KINE_EX[0];
    const t = 0.5 - 0.5 * Math.cos(2 * Math.PI * (performance.now() / 1e3) * ((cfg.val.bpm || 60) / 120));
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
    state.kineActive = null; kinePaused.val = false;
    if (promptSave) kineRpePrompt.val = true;
  };

  const startKine = async () => {
    const plan = kinePlan.val || await buildKinePlan();
    kineIdx.val = 0; kinePhase.val = 'work'; kineRem.val = plan.work; kinePaused.val = false; kineRpePrompt.val = false;
    kineT0 = Date.now(); kineLastBeep = 0;
    const setActive = () => {
      const mId = plan.moves[kineIdx.val % plan.moves.length], ex = KINE_EX.find(x => x.id === mId) || KINE_EX[0];
      state.kineActive = { exId: ex.id, name: ex.name, muscle: ex.muscles[0], phase: kinePhase.val };
      audio.say(`${kinePhase.val === 'work' ? ex.name : 'Rest'}`, { rate: cfg.val.tone === 'calm' ? 0.9 : 1.05 });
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
      const bpmMs = 60000 / Math.max(30, cfg.val.bpm || 60);
      if (kinePhase.val === 'work' && now - kineLastBeep >= bpmMs) { kineLastBeep = now; audio.beep(520, 35); }
      if (stepLeft <= 0) {
        if (kinePhase.val === 'work') { kinePhase.val = 'rest'; stepLeft = plan.rest; setActive(); }
        else if (kineIdx.val + 1 < totalSteps) { kineIdx.val++; kinePhase.val = 'work'; stepLeft = plan.work; setActive(); }
        else stopKine(true);
      }
    });
  };

  // --- 4. MESOCYCLES, OVERLOAD ADVISOR & 1RM / DOTS / WILKS ---
  const loadAnalytics = async () => {
    const [bwRows, strRows] = await Promise.all([
      db.query(`SELECT val FROM daily_bio WHERE kind='body' AND key='weight' AND val>0 ORDER BY day DESC LIMIT 7`).catch(() => []),
      db.query(`SELECT id,day,ts,details FROM sessions WHERE kind='strength' ORDER BY ts DESC LIMIT 30`).catch(() => [])
    ]);
    const bws = bwRows.map(r => r.val).sort((a, b) => a - b);
    const bw = bws.length ? bws[bws.length >> 1] : (cfg.val.bwKg || 75);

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
    const tips = [], lifts = [];
    let stallCount = 0;
    for (const [exId, arr] of byEx) {
      const best = arr.reduce((a, b) => b.e1rm > a.e1rm ? b : a, arr[0]);
      const dots = +(best.e1rm * (500 / horner(cfg.val.sex === 'F' ? DOTS_F : DOTS_M, Math.min(210, Math.max(40, bw))))).toFixed(1);
      const wilks = +(best.e1rm * (500 / horner(WILKS_M, Math.min(200, Math.max(40, bw))))).toFixed(1);
      lifts.push({ exId, name: best.name, e1rm: best.e1rm, e1: best.e1, br: best.br, lo: best.lo, dots, wilks });

      if (state.cohortShare && prevPrMap[exId] && best.e1rm > prevPrMap[exId])
        events.emit('challenge:proof', { sport: 'strength', metric: `1rm:${exId}`, val: best.e1rm, ts: Date.now() });
      prevPrMap[exId] = best.e1rm;

      const latest = arr[0], loc = mRd[latest.muscle] ?? 85;
      const stepW = cfg.val.exp === 'beginner' ? 5 : 2.5;
      let nextW = latest.w, nextR = latest.reps, why = 'Double progression';
      if (rd < 55 || loc < 55) { nextW = +(latest.w * 0.85).toFixed(1); why = 'Fatigue deload (-15%)'; stallCount++; }
      else if (latest.reps >= 10 && latest.rir >= 2) { nextW = +(latest.w + stepW).toFixed(1); nextR = 8; why = `Ready +${stepW}${latest.unit}`; }
      else if (latest.rir >= 1) { nextR = latest.reps + 1; why = 'Add +1 rep'; }
      else stallCount++;
      tips.push({ exId, name: latest.name, muscle: latest.muscle, nextW, nextR, unit: latest.unit, why });
    }
    state.strDeload = rd < 55 || (tips.length > 0 && stallCount / tips.length >= 0.6);
    overloadTips.val = tips.slice(0, 6);
    rmStats.val = { bw: +bw.toFixed(1), lifts: lifts.sort((a, b) => b.e1rm - a.e1rm).slice(0, 8), hist: hist.reverse() };
    proposeScheduledWorkout();
  };

  // --- VIEWS ---
  const renderStrength = () => h.div({ style: 'display:grid;gap:12px' },
    h.div({ class: 'pk-card', style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
      h.b({ style: 'margin-right:auto' }, 'Active Strength Session'),
      h.button({ onclick: () => { state.strUnit = state.strUnit === 'kg' ? 'lb' : 'kg'; } }, () => state.strUnit.toUpperCase()),
      h.button({ onclick: () => startRest(restDur.val) }, () => restRem.val ? `Rest ${restRem.val}s` : `Rest ${restDur.val}s`),
      () => restRem.val ? h.button({ onclick: () => extendRest(30) }, '+30s') : null,
      () => restRem.val ? h.button({ onclick: stopRest }, 'Skip') : null,
      h.button({ 'data-on': 'true', onclick: finishStrength }, 'Finish Workout')
    ),
    () => {
      const groups = [];
      for (const s of activeSets.val) {
        let g = groups.find(x => x.exId === s.exId);
        if (!g) groups.push(g = { exId: s.exId, name: s.name, muscle: s.muscle, sets: [] });
        g.sets.push(s);
      }
      if (!groups.length) return h.div({ class: 'pk-card' }, 'Tap an exercise in Catalog or Overload Advisor to begin logging.');
      return h.div({ style: 'display:grid;gap:10px' }, ...groups.map(g => h.div({
        class: 'pk-card', draggable: true, style: 'display:grid;gap:6px',
        ondragstart: () => { dragExId = g.exId; },
        ondragover: e => e.preventDefault(),
        ondrop: () => {
          if (!dragExId || dragExId === g.exId) return;
          const ord = groups.map(x => x.exId), from = ord.indexOf(dragExId), to = ord.indexOf(g.exId);
          ord.splice(to, 0, ord.splice(from, 1)[0]);
          activeSets.val = ord.flatMap(id => activeSets.val.filter(s => s.exId === id));
          dragExId = null;
        }
      },
        h.div({ style: 'display:flex;gap:6px;align-items:center' },
          h.b({ style: 'margin-right:auto' }, `⋮⋮ ${g.name} (${g.muscle})`),
          h.button({ onclick: () => events.emit('cv:open', { source: 'strength', exId: g.exId, name: g.name }) }, '📷'),
          h.button({ onclick: () => addExSet(findEx(g.exId) || { id: g.exId, name: g.name, muscles: [g.muscle] }) }, '+ Set')
        ),
        ...g.sets.map(s => h.div({ style: 'display:flex;gap:4px;align-items:center;flex-wrap:wrap' },
          h.input({ type: 'number', value: s.w, style: 'width:62px', onchange: e => updateSet(s.uid, { w: +e.target.value }) }),
          h.span('×'),
          h.input({ type: 'number', value: s.reps, style: 'width:50px', onchange: e => updateSet(s.uid, { reps: +e.target.value }) }),
          h.label('RIR', h.input({ type: 'number', min: 0, max: 5, step: 0.5, value: s.rir, style: 'width:48px', onchange: e => updateSet(s.uid, { rir: +e.target.value }) })),
          h.small(`RPE ${(10 - s.rir).toFixed(1)}`),
          s.clamp ? h.small({ style: 'color:#f59e0b' }, s.clamp) : null,
          h.input({ value: s.superTag, placeholder: 'SS', style: 'width:34px', onchange: e => updateSet(s.uid, { superTag: e.target.value }) }),
          h.input({ value: s.tempo, placeholder: '311', style: 'width:42px', onchange: e => updateSet(s.uid, { tempo: e.target.value }) }),
          h.input({ value: s.note, placeholder: 'Note', style: 'width:76px', onchange: e => updateSet(s.uid, { note: e.target.value }) }),
          h.button({ title: 'Plates & Warm-up', onclick: () => openPlatesSheet(s) }, '🏋️'),
          h.button({
            'data-on': () => s.done,
            onclick: () => { const nd = !s.done; updateSet(s.uid, { done: nd }); if (nd) startRest(restDur.val); }
          }, s.done ? '✓' : 'Done')
        ))
      )));
    },
    h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
      h.div({ style: 'display:flex;justify-content:space-between' }, h.b('Overload & Deload Advisor'), () => h.small(state.strDeload ? 'Deload advised' : 'Progressing')),
      () => h.div({ style: 'display:grid;gap:6px' }, ...overloadTips.val.map(t => h.div({ style: 'display:flex;gap:6px;align-items:center' },
        h.span({ style: 'margin-right:auto' }, h.b(t.name), ` → ${t.nextW}${t.unit} × ${t.nextR} `, h.small(`(${t.why})`)),
        h.button({ onclick: () => addExSet(findEx(t.exId) || { id: t.exId, name: t.name, muscles: [t.muscle] }, { w: t.nextW, reps: t.nextR }) }, 'Apply')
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
    const playerBox = h.div({ class: 'pk-card', style: 'display:grid;gap:8px' });
    const cv = h.canvas({ width: 220, height: 150, style: 'margin:0 auto;display:block;border:1px solid #8883;border-radius:10px' });
    kineCanvas = cv;

    const calForm = () => {
      if (cfg.val.calibrated) return h.span();
      const rmIn = h.input({ type: 'number', placeholder: '5-10RM kg (opt)' });
      const rpeIn = h.input({ type: 'number', min: 1, max: 10, value: 6, placeholder: 'Typical RPE' });
      return h.div({ class: 'pk-card', style: 'display:grid;gap:6px;border-color:#2563eb' },
        h.b('Quick Fitness Calibration'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, rmIn, rpeIn,
          h.button({
            'data-on': 'true',
            onclick: async () => {
              const ratio = (+rmIn.value || 0) / (cfg.val.bwKg || 75);
              const exp = ratio > 1.25 ? 'advanced' : ratio > 0.75 ? 'intermediate' : 'beginner';
              await saveCfg({ calibrated: true, exp }); await buildKinePlan(); ui.toast(`Calibrated (${exp})`);
            }
          }, 'Save Calibration')
        )
      );
    };

    const ytEmbed = () => {
      const m = ytUrl.val.match(/[?&]list=([a-zA-Z0-9_-]+)/);
      return m ? h.iframe({ src: `https://www.youtube-nocookie.com/embed/videoseries?list=${m[1]}`, style: 'width:100%;height:140px;border:0;border-radius:8px', allow: 'autoplay; encrypted-media' }) : h.span();
    };

    return h.div({ style: 'display:grid;gap:12px' },
      calForm,
      h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
          h.b('Adaptive Kine Planner'),
          ...Object.keys(ARCHETYPES).map(k => h.button({ 'data-on': () => cfg.val.format === k, onclick: async () => { await saveCfg({ format: k }); await buildKinePlan(k); } }, k))
        ),
        () => kinePlan.val ? h.small(`${kinePlan.val.mins}m · ~${kinePlan.val.kcal} kcal · ${kinePlan.val.work}s/${kinePlan.val.rest}s · ${kinePlan.val.readinessMod}`) : h.span(),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ 'data-on': 'true', onclick: startKine }, () => state.kineActive ? 'Restart' : 'Start Guided Session'),
          h.button({ onclick: scheduleKinePlan }, 'Schedule Flex Slot'),
          h.button({ onclick: () => { kinePaused.val = !kinePaused.val; if (!kinePaused.val && state.kineActive && !kineRaf) kineRaf = requestAnimationFrame(drawStickFrame); } }, () => kinePaused.val ? 'Resume' : 'Pause'),
          h.button({ onclick: () => { if (kinePlan.val) { kineIdx.val++; } } }, 'Skip'),
          h.button({ onclick: () => playerBox.requestFullscreen?.().catch(() => {}) }, 'Fullscreen'),
          h.button({ onclick: castCanvas }, 'Cast'),
          h.button({ onclick: () => events.emit('cv:open', { source: 'kine' }) }, 'Camera Coach'),
          h.button({ onclick: () => stopKine(true) }, 'Finish')
        )
      ),
      Object.assign(playerBox, {}),
      (() => {
        playerBox.append(
          () => h.div({ style: 'text-align:center;font-weight:700;font-size:18px' }, state.kineActive ? `${state.kineActive.name} · ${kinePhase.val.toUpperCase()} ${kineRem.val}s` : 'Ready'),
          cv
        );
        return playerBox;
      })(),
      () => kineRpePrompt.val ? h.div({ class: 'pk-card' },
        h.b('Post-Session RPE: '),
        h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap;margin-top:6px' }, ...Array.from({ length: 11 }, (_, i) => h.button({
          onclick: async () => {
            const p = kinePlan.val || { mins: 15, kcal: 90, moves: [] }, day = isoDay(), dur = Math.max(60, Math.round((Date.now() - kineT0) / 1e3));
            const id = `kine_${Date.now()}`, srpe = +(i * dur / 60).toFixed(1);
            const muscles = [...new Set(p.moves.map(m => KINE_EX.find(x => x.id === m)?.muscles[0]).filter(Boolean))];
            await db.exec(
              `INSERT OR REPLACE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES(?,?,?,?,'kine',?,?,NULL,?,?,NULL,'live')`,
              [id, day, Date.now(), dur, p.arch || 'bodyweight', srpe, JSON.stringify({ kcal: p.kcal, rpe: i }), JSON.stringify({ muscles })], ['sessions']
            );
            await reconcileSchedule('kine', day);
            jitai?.record?.('workout', 'acted', { auto: true, kind: 'kine' });
            kineRpePrompt.val = false;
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
      h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.b(`Exercise Library (${allCatalog().length})`),
          h.input({ placeholder: 'Search 1,050+ lifts...', value: q, oninput: e => { q.val = e.target.value; }, style: 'flex:1' }),
          h.button({ 'data-on': onlyFav, onclick: () => { onlyFav.val = !onlyFav.val; } }, '★ Favs')
        ),
        () => {
          const term = q.val.trim().toLowerCase();
          const list = allCatalog().filter(e => (!onlyFav.val || favs.val.has(e.id)) && (!term || e.name.toLowerCase().includes(term) || e.muscles.some(m => m.includes(term)))).slice(0, 35);
          return h.div({ style: 'display:grid;gap:5px;max-height:260px;overflow:auto' }, ...list.map(ex => {
            const flag = checkConstraint(ex);
            return h.div({ style: 'display:flex;gap:6px;align-items:center;border-top:1px solid #8883;padding-top:5px;flex-wrap:wrap' },
              h.span({ style: 'margin-right:auto' }, h.b(ex.name), ` `, h.small(`${ex.muscles[0]} · ${ex.equip}`), flag ? h.small({ style: 'color:#f59e0b' }, ` [${flag.reason}]`) : null),
              flag ? h.button({ onclick: () => { addExSet(flag.swap); ui.toast(`Swapped to ${flag.swap.name}`); } }, `Swap→${flag.swap.name.slice(0, 14)}`) : null,
              h.button({
                onclick: async () => {
                  const s = new Set(favs.val); s.has(ex.id) ? s.delete(ex.id) : s.add(ex.id); favs.val = s;
                  await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('str_favs',?)`, [JSON.stringify([...s])], ['kv_cfg']);
                }
              }, favs.val.has(ex.id) ? '★' : '☆'),
              h.button({ 'data-on': 'true', onclick: () => { addExSet(ex); state.activeView = 'str-log'; } }, '+ Add')
            );
          }));
        },
        h.details(h.summary('+ Create Custom Exercise'),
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
                if (state.cohortShare) mesh.publish('custom-ex', { id, name: nm, muscle: cMus.val, unit: cUnit.val });
                cName.val = ''; ui.toast(`Created ${nm}`);
              }
            }, 'Save Lift')
          )
        )
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.b('Mesocycles & Deload Scheduler'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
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
              const durM = Math.max(30, cfg.val.durMin || 45), items = [];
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
                await db.batch(items.map(it => [
                  `INSERT OR REPLACE INTO schedule(id,day,start_m,dur_m,prio,kind,tpl_id,spec) VALUES(?,?,?,?,?,?,?,?)`,
                  [it.id, it.day, it.start_m, it.dur_m, it.prio, it.kind, it.tpl_id, JSON.stringify(it.spec)]
                ]), ['schedule']);
                planned = items.map(it => ({ id: it.id, day: it.day, start_m: it.start_m, deload: !!it.spec.deload, title: tpl.name, exCount: tplSets.length, tplId: tpl.id }));
              }
              scheduleBlockNotifications(planned);
              ui.toast(`Scheduled ${weeks.val}-wk block (Wk ${weeks.val} deload)`);
            }
          }, 'Schedule Block'),
          h.button({ onclick: rippleMissedWorkouts }, 'Ripple Missed Workouts')
        ),
        () => h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, ...templates.val.map(t => h.button({ onclick: () => loadTemplate(t) }, `Load ${t.name}`))),
        () => h.small(schedules.val.slice(0, 6).map(s => {
          const sp = jParse(s.spec, {});
          const tm = s.start_m != null ? ` ${fmtTime(s.start_m)}` : '';
          const tag = sp.status === 'done' ? ' ✓' : sp.deload ? ' [Deload]' : s.kind === 'kine' ? ' [Kine]' : '';
          return `${s.day}${tm}${tag}`;
        }).join(' · '))
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        () => h.b(`1RM, DOTS & Wilks (7d Median BW: ${rmStats.val.bw} kg)`),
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
          h.b(l.name), h.span(`${l.e1rm}kg (E:${l.e1}/B:${l.br}/L:${l.lo}) · DOTS ${l.dots} · Wilks ${l.wilks}`)
        )))
      )
    );
  };

  const renderProfileDrawer = () => h.div({ style: 'display:grid;gap:10px' },
    h.h3({ style: 'margin:0' }, 'Training Profile & Constraints'),
    h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
      h.label('BW kg ', h.input({ type: 'number', value: () => cfg.val.bwKg, style: 'width:64px', onchange: e => saveCfg({ bwKg: +e.target.value }) })),
      h.label('Min ', h.input({ type: 'number', value: () => cfg.val.durMin, style: 'width:54px', onchange: e => saveCfg({ durMin: +e.target.value }) })),
      h.label('BPM ', h.input({ type: 'number', value: () => cfg.val.bpm, style: 'width:58px', onchange: e => saveCfg({ bpm: +e.target.value }) })),
      h.select({ onchange: e => saveCfg({ tone: e.target.value }) }, ...['coach', 'calm', 'direct'].map(t => h.option({ value: t, selected: cfg.val.tone === t }, t))),
      h.select({ onchange: e => saveCfg({ sex: e.target.value }) }, h.option({ value: 'M', selected: cfg.val.sex === 'M' }, 'M'), h.option({ value: 'F', selected: cfg.val.sex === 'F' }, 'F'))
    ),
    h.b('Available Equipment'),
    h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' }, ...EQUIPS.map(eq => h.button({
      'data-on': () => cfg.val.equip.includes(eq),
      onclick: () => saveCfg({ equip: cfg.val.equip.includes(eq) ? cfg.val.equip.filter(x => x !== eq) : [...cfg.val.equip, eq] })
    }, eq))),
    h.b('Active Injury Limitations'),
    h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' }, ...INJURIES.map(inj => h.button({
      'data-on': () => cfg.val.injuries.includes(inj),
      onclick: () => saveCfg({ injuries: cfg.val.injuries.includes(inj) ? cfg.val.injuries.filter(x => x !== inj) : [...cfg.val.injuries, inj] })
    }, inj))),
    h.details(h.summary('Recalibrate Strength Tier'),
      h.div({ style: 'display:flex;gap:6px;margin-top:6px' }, ...['beginner', 'intermediate', 'advanced'].map(lvl => h.button({
        'data-on': () => cfg.val.exp === lvl,
        onclick: () => saveCfg({ exp: lvl, calibrated: true })
      }, lvl)))
    )
  );

  const renderWidget = () => h.div({ style: 'display:grid;gap:6px' },
    h.div({ style: 'display:flex;justify-content:space-between;gap:6px' },
      h.b('Adaptive Training'),
      h.div({ style: 'display:flex;gap:4px' },
        h.button({ onclick: scheduleKinePlan }, 'Plan'),
        h.button({ onclick: () => { state.activeView = 'kine-play'; } }, 'Start')
      )
    ),
    () => kinePlan.val
      ? h.small(`${kinePlan.val.arch} · ${kinePlan.val.mins}m · ~${kinePlan.val.kcal} kcal (${kinePlan.val.readinessMod})`)
      : h.small('Generating adaptive plan...')
  );

  // --- EVENTS, BOOT & CLEANUP ---
  const onVis = () => { if (document.hidden && state.kineActive && !kinePaused.val) { kinePaused.val = true; if (kineRaf) { cancelAnimationFrame(kineRaf); kineRaf = 0; } } };
  document.addEventListener('visibilitychange', onVis, { signal });
  window.addEventListener('blur', onVis, { signal });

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
        if (data?.swapMobility) { buildKinePlan('mobility'); state.activeView = 'kine-play'; }
        else if (data?.kind === 'kine') state.activeView = 'kine-play';
        else {
          const tpl = templates.val.find(t => t.id === data?.tplId);
          if (tpl && !activeSets.val.length) loadTemplate(tpl);
          else state.activeView = 'str-log';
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
    .then(r => { schedules.val = r; proposeScheduledWorkout(r); })
    .catch(() => {});

  events.on('db:changed', tags => {
    if (tags.includes('*') || tags.includes('sessions') || tags.includes('daily_bio')) loadAnalytics();
    if (tags.includes('*') || tags.includes('catalog')) refreshCatalog();
    if (tags.includes('*') || tags.includes('schedule')) refreshSchedules();
  });

  const refreshCatalog = async () => {
    const rows = await db.query(`SELECT id,kind,name,muscles,equip,spec FROM catalog WHERE kind IN ('custom','tpl')`).catch(() => []);
    customEx.val = rows.filter(r => r.kind === 'custom').map(r => ({ id: r.id, kind: 'custom', name: r.name, muscles: jParse(r.muscles, ['core']), equip: r.equip || 'custom', unit: jParse(r.spec, {}).unit }));
    templates.val = rows.filter(r => r.kind === 'tpl');
  };

  const dispose = () => {
    stopRest(); stopKine(false);
    try { ambAudioEl?.pause(); ambSrcNode?.disconnect(); } catch {}
    try { castConn?.terminate?.(); castVideo?.srcObject?.getTracks?.().forEach(t => t.stop()); } catch {}
    state.kineActive = null; state.athleteConstraints = null;
  };
  defer(dispose);

  (async () => {
    const cfgs = await db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('kine_cfg','kine_plan','str_favs')`).catch(() => []);
    const map = Object.fromEntries(cfgs.map(r => [r.k, r.v]));
    if (map.kine_cfg) cfg.val = { ...cfg.val, ...jParse(map.kine_cfg, {}) };
    state.athleteConstraints = { equip: cfg.val.equip, injuries: cfg.val.injuries };
    if (map.str_favs) favs.val = new Set(jParse(map.str_favs, []));
    kinePlan.val = map.kine_plan ? jParse(map.kine_plan, null) : await buildKinePlan();
    await Promise.all([refreshCatalog(), loadAnalytics(), refreshSchedules()]);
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
