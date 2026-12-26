/**
 * @fileoverview Displays evidence-based post-session recovery checklists tailored to strength, endurance, mobility, and active-aging modalities plus worked muscle groups, with an integrated guided cooldown timer.
 * Queries the latest modality and worked muscle groups from SQLite `training_load_events` (falling back to `recovery_logs`), reacts live to `training:load`, `db:changed`, and `recovery:logged`, logs completed cooldowns idempotently, and emits `recovery:log` for manual session entry.
 * Functions as a standalone, zero-import vertical cartridge that degrades gracefully without sibling files and cleans up all listeners and timers via `dispose()`.
 */
export default ({ van, tags: T, db, emit, on, toast }) => {
  const { div, section, button, strong, span, small, ul, li } = T;

  const DDL_REC = 'CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day,ts,mod,dur,rpe,fat,sor,sets,meta,notes)';
  const DDL_LOAD = 'CREATE TABLE IF NOT EXISTS training_load_events(id TEXT PRIMARY KEY,day,ts,modality,muscles,dur,rpe,load,meta)';

  const MODS = [
    { key: 'strength', label: 'Strength' },
    { key: 'endurance', label: 'Endurance' },
    { key: 'mobility', label: 'Mobility' },
    { key: 'active-aging', label: 'Active Aging' }
  ];

  const PROTO = {
    strength: [
      'Active Flush: 8–12m Zone 1 walk/spin to clear metabolites without blunting adaptation',
      'Targeted Stretch & PNF: 2×30s contract-relax or static holds on worked primary movers',
      'Myofascial Release: 60s slow passes per sore muscle group (avoid direct tendon/joint pressure)',
      'Nutrition & Sleep: 0.3–0.4g/kg protein within 2h · 35mL/kg + 500mL fluids · 8–9h sleep',
      'Thermal: 15m warm bath/sauna or 3×(2m hot/1m cool) contrast; delay cold plunge >4h if hypertrophy-focused'
    ],
    endurance: [
      'Gradual Cooldown: 10m easy Zone 1 cadence flush + nasal breathing to lower HR',
      'Chain Mobility: 2×30–45s static stretches for hips, calves, hamstrings, quads, and thoracic spine',
      'Foam Roll & Venous Return: 45s/group on quads, calves, glutes + 5m legs elevated',
      'Refuel & Rehydrate: 1.0–1.2g/kg carbs + 20–30g protein · 125–150% sweat loss with Na+ electrolytes · 8h+ sleep',
      'Thermal: 10–12m cool plunge (10–15°C) for quick turnaround, or 15m sauna for plasma-volume adaptation'
    ],
    mobility: [
      'Down-Regulation: 3–5m slow diaphragmatic breathing (4s inhale / 6–8s exhale) to consolidate end-range',
      'End-Range Isometrics: 2×15s light (30–40%) active holds at newly accessed joint ranges',
      'Joint CARs: 3–5 slow, pain-free controlled articular rotations for worked joints',
      'Hydration & Sleep: 500mL water + balanced protein meal · 7.5–9h sleep for motor-pattern retention',
      'Thermal: 10–15m warm shower or gentle heat to preserve tissue compliance; skip aggressive deep bruising'
    ],
    'active-aging': [
      'Gentle Cooldown Walk: 8–10m relaxed pace + standing ankle pumps to prevent post-exercise dizziness',
      'Joint-Friendly Mobility & Balance: 2×20–30s pain-free stretches + 30s supported single-leg balance/side',
      'Soft-Tissue Care: 30–45s light roller or massage stick on worked muscles; avoid bony prominences',
      'Protein, Fluids & Sleep: 30–40g leucine-rich protein (counters anabolic resistance) · steady electrolytes · 7–8.5h sleep',
      'Thermal & Spacing: 10–15m warm bath/shower for joint stiffness; allow 48h before heavy loading the same muscles'
    ]
  };

  const COOLDOWN = {
    strength: [
      { title: 'Zone 1 Parasympathetic Flush', sec: 120, cue: 'Easy walk or light spin with relaxed shoulders and nasal breathing.' },
      { title: 'Targeted Muscle Stretch', sec: 120, cue: 'Hold 2×30s gentle PNF or static stretches on {muscles}.' },
      { title: 'Slow Myofascial Release', sec: 90, cue: 'Roll slowly across {muscles} at 4–5/10 discomfort; breathe steadily.' },
      { title: 'Down-Regulation Breath', sec: 60, cue: '4s nasal inhale, 6–8s slow exhale to shift into recovery state.' }
    ],
    endurance: [
      { title: 'Easy Cadence Taper', sec: 120, cue: 'Drop pace to effortless Zone 1 to bring heart rate down smoothly.' },
      { title: 'Lower-Chain & Worked Stretch', sec: 120, cue: 'Ease into calves, hamstrings, hip flexors, and {muscles} (30s/side).' },
      { title: 'Legs-Up Venous Flush', sec: 90, cue: 'Lie supine with calves elevated and roll out {muscles} gently.' },
      { title: 'Electrolyte & Nasal Reset', sec: 60, cue: 'Sip 250–500mL electrolyte fluid while taking slow 4s/6s breaths.' }
    ],
    mobility: [
      { title: 'Controlled Joint Circles (CARs)', sec: 90, cue: 'Perform 3–5 slow, pain-free circles through {muscles} and adjacent joints.' },
      { title: 'Light End-Range Isometrics', sec: 90, cue: 'Hold 15s gentle (30–40%) active contractions at comfortable end range for {muscles}.' },
      { title: 'Restorative Static Hold', sec: 90, cue: 'Relax passively into your tightest worked angle with zero straining.' },
      { title: 'Extended-Exhale Reset', sec: 90, cue: '4s inhale, 8s exhale to lock in nervous-system tolerance at new range.' }
    ],
    'active-aging': [
      { title: 'Relaxed Walk & Ankle Pumps', sec: 120, cue: 'Walk slowly and finish with 15 gentle heel-toe ankle pumps.' },
      { title: 'Pain-Free Mobility Holds', sec: 120, cue: '2×25s comfortable, supported stretches targeting {muscles}.' },
      { title: 'Supported Balance Reset', sec: 60, cue: 'Hold counter/chair lightly; balance 30s per leg with tall posture.' },
      { title: 'Warmth & Calm Breathing', sec: 60, cue: 'Slow nasal breathing (4s in / 6s out); sip water and plan protein intake.' }
    ]
  };

  const MUSCLE_CUES = {
    quads: 'Half-kneeling quad/hip-flexor stretch (2×30s) + slow anterior thigh roll',
    hamstrings: 'Supine band hamstring stretch (2×30s) + gentle glute/hamstring sweep',
    glutes: 'Figure-4 piriformis stretch (2×30s) + seated glute release',
    calves: 'Straight- & bent-knee wall calf stretch (2×30s) for gastroc & soleus',
    chest: 'Doorway pec stretch (2×30s) + thoracic open-books',
    back: 'Child’s pose lat reach + slow thoracic extension over foam roller',
    lats: 'Overhead supported lat hang/stretch (2×30s) + lateral rib breathing',
    shoulders: 'Cross-body posterior capsule stretch + gentle wall slides',
    biceps: 'Palm-down wall biceps/forearm stretch (2×25s)',
    triceps: 'Overhead triceps stretch (2×25s) + scapular circles',
    core: 'Prone cobra/sphinx breathing (60s) + gentle supine lumbar twists',
    hips: '90/90 hip switches (8 slow reps) + hip-flexor decompression',
    'lower back': 'Supine knee-to-chest rock + 90/90 breathing with calves elevated',
    forearms: 'Wrist flexor & extensor table stretches (2×25s each)'
  };

  const mod = van.state('strength');
  const muscles = van.state([]);
  const source = van.state('default');
  const timerOpen = van.state(false);
  const timerRunning = van.state(false);
  const stepIdx = van.state(0);
  const remaining = van.state(0);
  const timerDone = van.state(false);
  const loggedRun = van.state(false);

  let intervalId = null;
  let runId = null;
  let audioCtx = null;

  const parseJSON = (v) => {
    if (!v || typeof v !== 'string') return null;
    const s = v.trim();
    if (!s.startsWith('{') && !s.startsWith('[')) return null;
    try { return JSON.parse(s); } catch { return null; }
  };

  const normalizeMod = (raw) => {
    if (!raw) return null;
    const s = String(raw).trim().toLowerCase().replace(/[_\s]+/g, '-');
    if (PROTO[s]) return s;
    if (/(active-aging|aging|longev|senior|balance|low-impact|walk)/.test(s)) return 'active-aging';
    if (/(mobil|flexib|yoga|pilates|stretch|prehab)/.test(s)) return 'mobility';
    if (/(endur|cardio|run|cycl|bike|swim|row|aerobic|hiit|condition|tempo|zone-?2)/.test(s)) return 'endurance';
    if (/(strength|resist|hypertroph|power|lift|weight|barbell|kettlebell)/.test(s)) return 'strength';
    return null;
  };

  const parseMuscles = (raw) => {
    if (!raw) return [];
    let items = [];
    if (Array.isArray(raw)) {
      items = raw;
    } else if (typeof raw === 'string') {
      const parsed = parseJSON(raw);
      items = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === 'object'
          ? (parsed.muscles || parsed.muscle_groups || parsed.worked_muscles || Object.keys(parsed).filter((k) => parsed[k]))
          : raw.split(/[,;|/]+/));
    } else if (typeof raw === 'object') {
      items = raw.muscles || raw.muscle_groups || raw.worked_muscles || Object.keys(raw).filter((k) => raw[k]);
    }
    const seen = new Set();
    const out = [];
    for (const item of items) {
      const clean = String(typeof item === 'object' && item ? (item.name || item.muscle || item.group || '') : item)
        .trim()
        .replace(/[_-]+/g, ' ');
      const key = clean.toLowerCase();
      if (clean && !seen.has(key)) {
        seen.add(key);
        out.push(clean);
        if (out.length >= 8) break;
      }
    }
    return out;
  };

  const extractFromRecord = (rec) => {
    if (!rec || typeof rec !== 'object') return { mod: null, muscles: [] };
    const meta = typeof rec.meta === 'object' && rec.meta ? rec.meta : (parseJSON(rec.meta) || {});
    const foundMod = normalizeMod(
      rec.modality ?? rec.mod ?? rec.mode ?? rec.type ?? rec.workout_type ??
      meta.modality ?? meta.mod ?? meta.mode ?? meta.type
    );
    const foundMuscles = parseMuscles(
      rec.muscles ?? rec.muscle_groups ?? rec.worked_muscles ?? rec.muscleGroups ?? rec.groups ??
      meta.muscles ?? meta.muscle_groups ?? meta.worked_muscles ?? meta.muscleGroups ?? meta.groups
    );
    return { mod: foundMod, muscles: foundMuscles };
  };

  const queryLatest = async (table) => {
    try {
      const r = await db.query(`SELECT * FROM ${table} ORDER BY ts DESC LIMIT 1`);
      if (r?.[0]) return r[0];
    } catch {}
    try {
      const r = await db.query(`SELECT * FROM ${table} ORDER BY rowid DESC LIMIT 1`);
      if (r?.[0]) return r[0];
    } catch {}
    return null;
  };

  const load = async () => {
    await db.run(DDL_REC).catch(() => {});
    await db.run(DDL_LOAD).catch(() => {});

    const loadRow = await queryLatest('training_load_events');
    const recRow = await queryLatest('recovery_logs');

    const fromLoad = extractFromRecord(loadRow);
    const fromRec = extractFromRecord(recRow);

    const nextMod = fromLoad.mod || fromRec.mod;
    const nextMuscles = fromLoad.muscles.length ? fromLoad.muscles : fromRec.muscles;

    if (nextMod && PROTO[nextMod]) mod.val = nextMod;
    muscles.val = nextMuscles;
    source.val = (fromLoad.mod || fromLoad.muscles.length)
      ? 'training_load_events'
      : ((fromRec.mod || fromRec.muscles.length) ? 'recovery_logs' : 'default');
  };

  const onTrainingLoad = (payload) => {
    const data = extractFromRecord(payload?.detail || payload);
    if (data.mod || data.muscles.length) {
      if (data.mod && PROTO[data.mod]) mod.val = data.mod;
      if (data.muscles.length) muscles.val = data.muscles;
      source.val = 'training:load';
      if (timerOpen.val && !timerRunning.val) resetTimer(false);
    } else {
      load();
    }
  };

  const getSteps = () => COOLDOWN[mod.val] || COOLDOWN.strength;

  const fmtTime = (s) => {
    const n = Math.max(0, Math.floor(s));
    return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  };

  const beep = (freq = 660, dur = 0.09) => {
    try {
      const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.value = 0.05;
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + dur);
    } catch {}
  };

  const stopInterval = () => {
    if (intervalId != null) {
      clearInterval(intervalId);
      intervalId = null;
    }
    timerRunning.val = false;
  };

  const logCooldown = async () => {
    if (loggedRun.val) return;
    const id = runId || (runId = crypto.randomUUID());
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const totalMin = Math.max(1, Math.round(getSteps().reduce((a, b) => a + b.sec, 0) / 60));
    const meta = JSON.stringify({
      source: 'guided-cooldown',
      modality: mod.val,
      muscles: muscles.val
    });
    try {
      await db.run(DDL_REC);
      await db.run(
        'INSERT OR IGNORE INTO recovery_logs(id,day,ts,mod,dur,rpe,fat,sor,sets,meta,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [id, day, now, mod.val, totalMin, 2, 0, 0, getSteps().length, meta, `Guided ${mod.val} cooldown completed`]
      );
      loggedRun.val = true;
      emit('recovery:logged', { id, mod: mod.val, dur: totalMin, muscles: muscles.val });
      toast?.('Guided cooldown saved');
    } catch {
      toast?.('Could not save cooldown');
    }
  };

  const tick = () => {
    if (remaining.val > 1) {
      remaining.val -= 1;
      return;
    }
    const steps = getSteps();
    if (stepIdx.val + 1 < steps.length) {
      beep(660, 0.08);
      stepIdx.val += 1;
      remaining.val = steps[stepIdx.val].sec;
    } else {
      remaining.val = 0;
      stopInterval();
      timerDone.val = true;
      beep(880, 0.16);
      logCooldown();
    }
  };

  const startTimer = () => {
    if (timerRunning.val) return;
    if (timerDone.val) resetTimer(false);
    const steps = getSteps();
    if (remaining.val <= 0) remaining.val = steps[stepIdx.val]?.sec || 60;
    timerRunning.val = true;
    intervalId = setInterval(tick, 1000);
  };

  const resetTimer = (autoStart = false) => {
    stopInterval();
    runId = crypto.randomUUID();
    stepIdx.val = 0;
    timerDone.val = false;
    loggedRun.val = false;
    remaining.val = getSteps()[0]?.sec || 60;
    if (autoStart) startTimer();
  };

  const skipStep = () => {
    const steps = getSteps();
    if (stepIdx.val + 1 < steps.length) {
      stepIdx.val += 1;
      remaining.val = steps[stepIdx.val].sec;
      timerDone.val = false;
    } else {
      remaining.val = 0;
      stopInterval();
      timerDone.val = true;
      logCooldown();
    }
  };

  const selectMod = (next) => {
    if (!PROTO[next] || mod.val === next) return;
    mod.val = next;
    source.val = 'manual';
    if (timerOpen.val) resetTimer(false);
  };

  const toggleTimer = () => {
    if (timerOpen.val) {
      stopInterval();
      timerOpen.val = false;
    } else {
      timerOpen.val = true;
      resetTimer(true);
    }
  };

  const formatCue = (cue) => {
    const m = muscles.val.length ? muscles.val.join(', ') : 'primary worked muscle groups';
    return cue.replace('{muscles}', m);
  };

  const muscleAdvice = () => {
    const list = muscles.val;
    if (!list.length) return [];
    const tips = [];
    for (const m of list) {
      const k = m.toLowerCase();
      const match = MUSCLE_CUES[k] || Object.entries(MUSCLE_CUES).find(([key]) => k.includes(key))?.[1];
      tips.push(match ? `${m}: ${match}` : `${m}: 2×30s gentle static stretch + 45s slow soft-tissue release`);
    }
    return tips;
  };

  const view = () => section(
    { style: 'display:grid;gap:10px' },
    div(
      { style: 'display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap' },
      div(
        { style: 'display:grid;gap:2px' },
        strong(() => `Recovery Protocols (${MODS.find((m) => m.key === mod.val)?.label || mod.val})`),
        small(
          { style: 'opacity:.7;font-size:.75rem' },
          () => source.val === 'default' ? 'Evidence-based protocol' : `Synced from ${source.val}`
        )
      ),
      div(
        { style: 'display:flex;gap:6px;flex-wrap:wrap' },
        button(
          { onclick: toggleTimer },
          () => timerOpen.val ? 'Close Cooldown' : 'Guided Cooldown'
        ),
        button({ onclick: () => emit('recovery:log') }, '+ Log')
      )
    ),
    div(
      { style: 'display:flex;gap:6px;flex-wrap:wrap' },
      ...MODS.map((m) => button(
        {
          onclick: () => selectMod(m.key),
          style: () => mod.val === m.key
            ? 'font-weight:600;border:1px solid currentColor;padding:3px 8px;border-radius:999px;font-size:.78rem'
            : 'opacity:.75;padding:3px 8px;border-radius:999px;font-size:.78rem'
        },
        m.label
      ))
    ),
    () => muscles.val.length
      ? div(
        { style: 'display:flex;gap:5px;flex-wrap:wrap;align-items:center;font-size:.78rem' },
        strong('Worked muscles:'),
        ...muscles.val.map((m) => span(
          { style: 'padding:2px 7px;border-radius:999px;border:1px solid currentColor;opacity:.85' },
          m
        ))
      )
      : span({ style: 'display:none' }),
    () => {
      if (!timerOpen.val) return span({ style: 'display:none' });
      const steps = getSteps();
      const step = steps[stepIdx.val] || steps[0];
      const totalSec = steps.reduce((a, b) => a + b.sec, 0);
      const elapsedPrior = steps.slice(0, stepIdx.val).reduce((a, b) => a + b.sec, 0);
      const stepElapsed = timerDone.val ? step.sec : Math.max(0, step.sec - remaining.val);
      const pct = Math.min(100, Math.round(((elapsedPrior + stepElapsed) / Math.max(1, totalSec)) * 100));
      return div(
        { style: 'display:grid;gap:8px;padding:10px;border:1px solid currentColor;border-radius:10px' },
        div(
          { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:8px' },
          strong(timerDone.val ? 'Cooldown Complete' : `Step ${stepIdx.val + 1}/${steps.length}: ${step.title}`),
          strong({ style: 'font-variant-numeric:tabular-nums;font-size:1.1rem' }, fmtTime(remaining.val))
        ),
        div(
          { style: 'height:5px;border-radius:999px;background:rgba(128,128,128,.25);overflow:hidden' },
          div({ style: `height:100%;width:${pct}%;background:currentColor;transition:width .3s linear` })
        ),
        small(
          { style: 'font-size:.82rem;opacity:.9' },
          timerDone.val
            ? (loggedRun.val ? 'Great work — cooldown logged to recovery_logs.' : 'Great work — ready to log your cooldown.')
            : formatCue(step.cue)
        ),
        div(
          { style: 'display:flex;gap:6px;flex-wrap:wrap' },
          timerDone.val
            ? button({ onclick: () => resetTimer(true) }, 'Restart')
            : button(
              { onclick: () => timerRunning.val ? stopInterval() : startTimer() },
              timerRunning.val ? 'Pause' : 'Resume'
            ),
          !timerDone.val ? button({ onclick: skipStep }, 'Next Step') : span({ style: 'display:none' }),
          button({ onclick: () => resetTimer(false) }, 'Reset'),
          !loggedRun.val ? button({ onclick: logCooldown }, 'Save Cooldown') : span({ style: 'display:none' })
        )
      );
    },
    () => ul(
      { style: 'margin:0;padding-left:18px;font-size:.85rem;display:grid;gap:4px' },
      ...(PROTO[mod.val] || PROTO.strength).map((t) => li(t))
    ),
    () => {
      const tips = muscleAdvice();
      if (!tips.length) return span({ style: 'display:none' });
      return div(
        { style: 'display:grid;gap:4px;font-size:.82rem;opacity:.92' },
        strong('Targeted Muscle Focus'),
        ul({ style: 'margin:0;padding-left:18px;display:grid;gap:3px' }, ...tips.map((t) => li(t)))
      );
    }
  );

  const offs = [
    on('db:changed', load),
    on('recovery:logged', load),
    on('training:load', onTrainingLoad)
  ];
  load();

  return {
    id: 'recovery-protocols',
    view,
    dispose: () => {
      stopInterval();
      if (audioCtx) {
        audioCtx.close?.().catch?.(() => {});
        audioCtx = null;
      }
      offs.forEach((f) => f && f());
    }
  };
};
