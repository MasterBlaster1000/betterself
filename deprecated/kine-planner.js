/**
 * @fileoverview Generates adaptive workout plans modulated by unified state.dailyReadiness (sleep, HRV, muscular recovery) and recent kineLogs, while estimating session calorie burn using Compendium METs. Supports standard bodyweight/home workouts alongside guided mobility, balance, core, and active-aging templates (ACSM 2026–2027 growth segments). Reads/writes SQLite kineCfg, kineLogs, and kineEx idempotently, caches the active plan under kineCfg (id='plan'), and emits kine:start to launch playback. Exposes a standalone planner view, dashboard widget, and quick-start action with full listener cleanup in dispose().
 */
export default (ctx) => {
  const { van, tags, navigate, db, emit, on, state } = ctx;
  const { section, article, div, strong, small, span, button, table, tr, th, td, p } = tags;
  const cl = [];
  let alive = true, busy = false, lastPlanSig = "";
  const card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.45rem;align-items:center";
  const pill = (on) => `padding:.25rem .55rem;border-radius:999px;font-size:.78rem;cursor:pointer;border:1px solid ${on ? "var(--ac)" : "var(--bd)"};background:${on ? "var(--ac)" : "transparent"};color:${on ? "#fff" : "inherit"}`;

  const PROGS = {
    "Full Body": { cat: "Standard", guided: false, restBase: 25, ids: ["sq", "dl", "bp", "row", "plk", "mob"] },
    "Upper/Lower": { cat: "Standard", guided: false, restBase: 30, ids: ["sq", "dl", "bp", "plu", "ohp", "dbg"] },
    PPL: { cat: "Standard", guided: false, restBase: 30, ids: ["bp", "ohp", "pu", "row", "plu", "sq"] },
    Conditioning: { cat: "Standard", guided: false, restBase: 20, ids: ["brp", "jj", "bsq", "pu", "plk", "mob"] },
    "Home Bodyweight": { cat: "Home", guided: false, restBase: 25, ids: ["bsq", "pu", "hng", "glt", "dbg", "plk"] },
    Mobility: { cat: "Mobility", guided: true, restBase: 20, ids: ["mob", "hng", "glt", "ytw", "dbg"] },
    "Guided Mobility Flow": { cat: "Mobility", guided: true, restBase: 15, ids: ["cat", "wgs", "hip90", "trot", "ankm", "sws"] },
    "Balance & Stability": { cat: "Balance", guided: true, restBase: 20, ids: ["sls", "tdw", "bdg", "hlr", "slr", "splk"] },
    "Core Foundations": { cat: "Core", guided: true, restBase: 20, ids: ["dbg", "bdg", "plk", "splk", "gltm", "hlh"] },
    "Active Aging": { cat: "Active Aging", guided: true, restBase: 30, ids: ["sts", "wpu", "shb", "srw", "sup", "fcw"] }
  };

  const FB = [
    { id: "bsq", name: "BW Squat", pat: "squat", mus: "quad", eq: "none", met: 5, plane: "sagittal", joint: "knee", rMin: 100, rMax: 165, lim: "", mode: "reps", cue: "Chest tall, track knees over toes" },
    { id: "hng", name: "Hip Hinge", pat: "hinge", mus: "post", eq: "none", met: 4, plane: "sagittal", joint: "hip", rMin: 115, rMax: 170, lim: "", mode: "reps", cue: "Soft knees, push hips back with neutral spine" },
    { id: "pu", name: "Push-Up", pat: "push", mus: "chest", eq: "none", met: 6, plane: "sagittal", joint: "elbow", rMin: 90, rMax: 165, lim: "", mode: "reps", cue: "Brace core, lower chest in one clean line" },
    { id: "plk", name: "Plank", pat: "core", mus: "core", eq: "none", met: 3.8, plane: "sagittal", joint: "spine", rMin: 165, rMax: 180, lim: "", mode: "hold", cue: "Squeeze glutes, ribs stacked over pelvis" },
    { id: "sq", name: "Goblet Squat", pat: "squat", mus: "quad", eq: "db", met: 5.5, plane: "sagittal", joint: "knee", rMin: 95, rMax: 165, lim: "", mode: "reps", cue: "Hold weight at chest, sit between hips" },
    { id: "dl", name: "Romanian Deadlift", pat: "hinge", mus: "post", eq: "db", met: 5.5, plane: "sagittal", joint: "hip", rMin: 110, rMax: 175, lim: "", mode: "reps", cue: "Keep weights close to shins, neutral back" },
    { id: "bp", name: "Floor DB Press", pat: "push", mus: "chest", eq: "db", met: 5, plane: "sagittal", joint: "elbow", rMin: 90, rMax: 165, lim: "", mode: "reps", cue: "Elbows at 45 deg, press smoothly" },
    { id: "row", name: "Bent-Over DB Row", pat: "pull", mus: "back", eq: "db", met: 5.2, plane: "sagittal", joint: "shoulder", rMin: 85, rMax: 160, lim: "", mode: "reps", cue: "Hinge firmly, draw elbows toward ribs" },
    { id: "ohp", name: "Overhead DB Press", pat: "push", mus: "shoulder", eq: "db", met: 5, plane: "frontal", joint: "shoulder", rMin: 85, rMax: 175, lim: "", mode: "reps", cue: "Brace trunk, press tall without rib flare" },
    { id: "plu", name: "Band Pulldown", pat: "pull", mus: "back", eq: "band", met: 5.2, plane: "frontal", joint: "shoulder", rMin: 80, rMax: 170, lim: "", mode: "reps", cue: "Lead elbows down toward hips, pause 1s" },
    { id: "brp", name: "Step-Back Burpee", pat: "cardio", mus: "full", eq: "none", met: 7.5, plane: "sagittal", joint: "knee", rMin: 95, rMax: 170, lim: "", mode: "reps", cue: "Step back smoothly to control joint impact" },
    { id: "jj", name: "Jumping Jacks", pat: "cardio", mus: "full", eq: "none", met: 6.5, plane: "frontal", joint: "shoulder", rMin: 40, rMax: 170, lim: "", mode: "reps", cue: "Light on feet, steady rhythmic breathing" },
    { id: "glt", name: "Glute Bridge", pat: "hinge", mus: "glute", eq: "none", met: 3.5, plane: "sagittal", joint: "hip", rMin: 120, rMax: 180, lim: "", mode: "reps", cue: "Drive through heels, squeeze glutes at top" },
    { id: "ytw", name: "Prone Y-T-W", pat: "pull", mus: "back", eq: "none", met: 3, plane: "frontal", joint: "shoulder", rMin: 85, rMax: 160, lim: "", mode: "reps", cue: "Set shoulder blades down and back, neck long" },
    { id: "dbg", name: "Dead Bug", pat: "core", mus: "core", eq: "none", met: 3.5, plane: "sagittal", joint: "spine", rMin: 90, rMax: 175, lim: "", mode: "reps", cue: "Keep low back anchored as opposite limbs extend" },
    { id: "mob", name: "Full-Body Mobility Flow", pat: "mobility", mus: "full", eq: "none", met: 2.8, plane: "multi", joint: "hip", rMin: 80, rMax: 170, lim: "", mode: "hold", cue: "Move smoothly through pain-free range, exhale slow" },
    { id: "cat", name: "Cat-Cow Thoracic", pat: "mobility", mus: "spine", eq: "none", met: 2.3, plane: "sagittal", joint: "spine", rMin: 130, rMax: 180, lim: "", mode: "reps", cue: "Inhale open chest, exhale round segment by segment" },
    { id: "wgs", name: "World's Greatest Stretch", pat: "mobility", mus: "hip", eq: "none", met: 3, plane: "multi", joint: "hip", rMin: 85, rMax: 165, lim: "", mode: "hold", cue: "Deep lunge, rotate top arm skyward, breathe slow" },
    { id: "hip90", name: "90/90 Hip Switch", pat: "mobility", mus: "hip", eq: "none", met: 2.5, plane: "transverse", joint: "hip", rMin: 85, rMax: 130, lim: "", mode: "reps", cue: "Tall torso, rotate both knees side to side" },
    { id: "trot", name: "Open-Book Thoracic", pat: "mobility", mus: "spine", eq: "none", met: 2.2, plane: "transverse", joint: "spine", rMin: 75, rMax: 175, lim: "", mode: "reps", cue: "Pin stacked knees, sweep top shoulder open" },
    { id: "ankm", name: "Ankle Dorsiflexion", pat: "mobility", mus: "ankle", eq: "none", met: 2.2, plane: "sagittal", joint: "ankle", rMin: 65, rMax: 110, lim: "", mode: "reps", cue: "Glide knee gently past toes, heel stays flat" },
    { id: "sws", name: "Scapular Wall Slide", pat: "mobility", mus: "shoulder", eq: "none", met: 2.4, plane: "frontal", joint: "shoulder", rMin: 80, rMax: 170, lim: "", mode: "reps", cue: "Keep forearms and ribs light against the wall" },
    { id: "sls", name: "Single-Leg Stance", pat: "balance", mus: "ankle", eq: "none", met: 2.5, plane: "frontal", joint: "ankle", rMin: 165, rMax: 180, lim: "", mode: "hold", cue: "Soft standing knee, steady gaze, wall nearby" },
    { id: "tdw", name: "Tandem Heel-Toe Walk", pat: "balance", mus: "core", eq: "none", met: 2.6, plane: "sagittal", joint: "ankle", rMin: 160, rMax: 180, lim: "", mode: "reps", cue: "Place heel directly in front of toe, tall posture" },
    { id: "bdg", name: "Bird-Dog", pat: "balance", mus: "core", eq: "none", met: 3.2, plane: "multi", joint: "spine", rMin: 150, rMax: 180, lim: "", mode: "reps", cue: "Reach long opposite arm/leg without hip sway" },
    { id: "hlr", name: "Heel-to-Toe Raises", pat: "balance", mus: "calf", eq: "none", met: 2.8, plane: "sagittal", joint: "ankle", rMin: 75, rMax: 135, lim: "", mode: "reps", cue: "Rise onto toes 2s, lower slow, rock to heels" },
    { id: "slr", name: "Single-Leg Clock Reach", pat: "balance", mus: "glute", eq: "none", met: 3.2, plane: "multi", joint: "hip", rMin: 125, rMax: 175, lim: "", mode: "reps", cue: "Tap free toe to 12, 3, and 6 o'clock smoothly" },
    { id: "splk", name: "Side Plank", pat: "core", mus: "oblique", eq: "none", met: 3.6, plane: "frontal", joint: "spine", rMin: 165, rMax: 180, lim: "", mode: "hold", cue: "Stack hips and shoulders; drop bottom knee to scale" },
    { id: "gltm", name: "Glute Bridge March", pat: "core", mus: "glute", eq: "none", met: 3.6, plane: "sagittal", joint: "hip", rMin: 110, rMax: 180, lim: "", mode: "reps", cue: "Keep pelvis level while lifting one knee at a time" },
    { id: "hlh", name: "Modified Hollow Hold", pat: "core", mus: "core", eq: "none", met: 3.8, plane: "sagittal", joint: "spine", rMin: 140, rMax: 175, lim: "", mode: "hold", cue: "Anchor lower back flat, breathe behind brace" },
    { id: "sts", name: "Chair Sit-to-Stand", pat: "squat", mus: "quad", eq: "none", met: 3.8, plane: "sagittal", joint: "knee", rMin: 95, rMax: 170, lim: "", mode: "reps", cue: "Stand tall through midfoot, 3s controlled sit" },
    { id: "wpu", name: "Wall / Incline Push-Up", pat: "push", mus: "chest", eq: "none", met: 3.5, plane: "sagittal", joint: "elbow", rMin: 95, rMax: 165, lim: "", mode: "reps", cue: "Hands at chest height on wall/counter, brace core" },
    { id: "shb", name: "Supported Heel-Toe Hold", pat: "balance", mus: "ankle", eq: "none", met: 2.3, plane: "frontal", joint: "ankle", rMin: 165, rMax: 180, lim: "", mode: "hold", cue: "Light fingertip support on chair, stand tall" },
    { id: "srw", name: "Posture Towel Row", pat: "pull", mus: "back", eq: "none", met: 3.2, plane: "sagittal", joint: "shoulder", rMin: 90, rMax: 160, lim: "", mode: "reps", cue: "Pull towel taut toward ribs, hold squeeze 2s" },
    { id: "sup", name: "Supported Low Step-Up", pat: "squat", mus: "glute", eq: "none", met: 4.2, plane: "sagittal", joint: "knee", rMin: 100, rMax: 170, lim: "", mode: "reps", cue: "Whole foot on low step, drive tall, lower slow" },
    { id: "fcw", name: "Posture Farmer Carry", pat: "carry", mus: "core", eq: "db", met: 3.8, plane: "frontal", joint: "spine", rMin: 165, rMax: 180, lim: "", mode: "hold", cue: "Walk tall with light loads, ribs stacked level" }
  ];
  const FB_MAP = Object.fromEntries(FB.map((x) => [x.id, x]));

  const cfg = van.state({ tier: "Intermediate", goal: "Strength", bw: 75, load: 40, eq: ["none", "db"], lim: [], prog: "Full Body", fmt: "Straight Sets", min: 25 });
  const plan = van.state([]), estKcal = van.state(0);
  const rdState = van.state({ band: "Steady", score: 75, sleep: null, hrv: null, muscle: null, flags: [], setsMod: 1, repsMod: 1, intMod: 1, restBump: 0, source: "kineLogs" });

  const safeParse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
  const uid = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(36).slice(2, 8));

  const normScore = (v) => {
    if (v == null || v === "") return null;
    if (typeof v === "string") {
      const t = v.toLowerCase();
      if (/depress|poor|low|red|fatigue|recover|strained/.test(t)) return 45;
      if (/mod|fair|amber|yellow|caution/.test(t)) return 66;
      if (/opt|high|peak|good|green|prime/.test(t)) return 88;
      v = parseFloat(v);
    }
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    if (n > 0 && n <= 1) return Math.round(n * 100);
    if (n > 1 && n <= 10) return Math.round(n * 10);
    return Math.max(0, Math.min(100, Math.round(n)));
  };

  const getDailyReadiness = () => {
    const r = state?.dailyReadiness;
    return r && typeof r === "object" && "val" in r ? r.val : r;
  };

  const evalReadiness = (lg) => {
    const raw = getDailyReadiness();
    const rpe = lg?.length ? lg.reduce((a, r) => a + (+r.rpe || 7), 0) / lg.length : 7;
    const sore = lg?.length ? lg.reduce((a, r) => a + (+r.sore || 3), 0) / lg.length : 3;
    const logMuscle = Math.max(0, Math.min(100, Math.round(100 - sore * 10)));

    let sleep = null, hrv = null, muscle = null, overall = null;
    if (raw != null) {
      if (typeof raw === "number" || typeof raw === "string") {
        overall = normScore(raw);
      } else if (typeof raw === "object") {
        const hrs = raw.sleepHours ?? raw.sleepHrs;
        if (hrs != null && Number.isFinite(Number(hrs))) sleep = Math.max(0, Math.min(100, Math.round((Number(hrs) / 8) * 100)));
        else if (raw.sleepScore != null || raw.sleepQuality != null) sleep = normScore(raw.sleepScore ?? raw.sleepQuality);
        else if (raw.sleep != null) {
          const sn = Number(raw.sleep);
          sleep = Number.isFinite(sn) && sn > 1 && sn <= 14 ? Math.max(0, Math.min(100, Math.round((sn / 8) * 100))) : normScore(raw.sleep);
        }

        if (raw.hrvScore != null || raw.hrvStatus != null) hrv = normScore(raw.hrvScore ?? raw.hrvStatus);
        else if (raw.hrvDelta != null && Number.isFinite(Number(raw.hrvDelta))) hrv = Math.max(0, Math.min(100, Math.round(75 + Number(raw.hrvDelta) * 1.5)));
        else if (raw.hrv != null && raw.hrvBaseline) hrv = Math.max(0, Math.min(100, Math.round((Number(raw.hrv) / Number(raw.hrvBaseline)) * 80)));
        else if (raw.hrv != null) hrv = normScore(raw.hrv);

        const mRaw = raw.muscularRecovery ?? raw.muscleRecovery ?? raw.recovery ?? raw.muscle;
        if (mRaw != null) muscle = normScore(mRaw);
        else if (raw.soreness != null && Number.isFinite(Number(raw.soreness))) {
          const sv = Number(raw.soreness);
          muscle = Math.max(0, Math.min(100, Math.round(100 - (sv <= 10 ? sv * 10 : sv))));
        }

        overall = normScore(raw.score ?? raw.readiness ?? raw.overall ?? raw.status ?? raw.band);
      }
    }

    const effMuscle = muscle != null ? Math.round(muscle * 0.75 + logMuscle * 0.25) : logMuscle;
    const parts = [sleep, hrv, muscle].filter((v) => v != null);
    const score = overall != null ? overall : parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : Math.max(0, Math.min(100, Math.round((effMuscle + Math.max(0, 100 - (rpe - 5) * 14)) / 2)));

    const flags = [];
    if (sleep != null && sleep < 65) flags.push("Sleep");
    if (hrv != null && hrv < 60) flags.push("HRV");
    if ((muscle != null && muscle < 60) || effMuscle < 55 || sore > 6.5) flags.push("Recovery");
    if (rpe > 8.5) flags.push("High RPE");

    const severe = score < 50 || flags.length >= 2 || (sleep != null && sleep < 45) || (hrv != null && hrv < 45) || effMuscle < 45 || sore > 7.5;
    const depressed = !severe && (score < 68 || flags.length >= 1 || rpe > 8.2);
    const primed = !severe && !depressed && score >= 82 && rpe < 6.8 && sore < 4;

    return {
      source: raw != null ? "dailyReadiness" : "kineLogs",
      band: severe ? "Deload" : depressed ? "Modulated" : primed ? "Primed" : "Steady",
      score, sleep, hrv, muscle: muscle ?? (lg?.length ? logMuscle : null), rpe, sore, flags,
      setsMod: severe ? 0.68 : depressed ? (flags.includes("Sleep") || flags.includes("Recovery") ? 0.8 : 0.86) : primed ? 1.08 : 1,
      repsMod: severe ? 0.76 : depressed ? (flags.includes("Recovery") ? 0.82 : 0.88) : primed ? 1.06 : 1,
      intMod: severe ? 0.72 : depressed ? (flags.includes("HRV") || flags.includes("Recovery") ? 0.8 : 0.88) : primed ? 1.08 : 1,
      restBump: severe ? 20 : depressed ? 12 : 0
    };
  };

  const init = async () => {
    busy = true;
    try {
      await db.batch([
        "CREATE TABLE IF NOT EXISTS kineCfg(id TEXT PRIMARY KEY,val TEXT)",
        "CREATE TABLE IF NOT EXISTS kineLogs(id TEXT PRIMARY KEY,ts INTEGER,prog TEXT,fmt TEXT,min INTEGER,kcal INTEGER,rpe REAL,sore REAL,reps INTEGER)",
        "CREATE TABLE IF NOT EXISTS kineEx(id TEXT PRIMARY KEY,name TEXT,pat TEXT,mus TEXT,eq TEXT,met REAL,plane TEXT,joint TEXT,rMin INTEGER,rMax INTEGER,lim TEXT)"
      ], "kine").catch(() => {});
      await Promise.all(FB.map((x) =>
        db.run(
          "INSERT OR IGNORE INTO kineEx(id,name,pat,mus,eq,met,plane,joint,rMin,rMax,lim) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          [x.id, x.name, x.pat, x.mus, x.eq, x.met, x.plane, x.joint, x.rMin, x.rMax, x.lim],
          "kine"
        ).catch(() => {})
      ));
    } finally {
      busy = false;
    }
  };

  const subEx = (ex, pool, eq, lm) => {
    const ok = (x) => eq.has(x.eq) && (!x.lim || !lm.has(x.lim));
    if (ok(ex)) return { ...ex, sub: "" };
    const alt = pool.find((x) => x.pat === ex.pat && x.mus === ex.mus && ok(x))
      || pool.find((x) => x.pat === ex.pat && ok(x))
      || pool.find(ok)
      || pool[0];
    return { ...alt, sub: ex.name + " -> sub" };
  };

  const load = async () => {
    if (!alive) return;
    const [cf, lg, ex] = await Promise.all([
      "SELECT val FROM kineCfg WHERE id='main'",
      "SELECT rpe,sore FROM kineLogs ORDER BY ts DESC LIMIT 5",
      "SELECT * FROM kineEx"
    ].map((q) => db.query(q).catch(() => [])));
    if (!alive) return;

    const parsedCfg = safeParse(cf?.[0]?.val);
    const c = parsedCfg ? { ...cfg.val, ...parsedCfg } : cfg.val;
    cfg.val = c;

    const exMap = new Map(FB.map((x) => [x.id, x]));
    (ex || []).forEach((r) => exMap.set(r.id, { ...(FB_MAP[r.id] || {}), ...r }));
    const pool = [...exMap.values()];
    const eq = new Set(["none", ...(c.eq || [])]), lm = new Set(c.lim || []);

    const rd = evalReadiness(lg);
    rdState.val = rd;

    const tm = c.tier === "Advanced" ? 1.2 : c.tier === "Beginner" ? 0.8 : 1;
    const meta = PROGS[c.prog] || PROGS["Full Body"];
    const ids = meta.ids, n = Math.max(3, Math.min(ids.length, Math.round(c.min / 5)));

    const items = ids.slice(0, n).map((id, i) => {
      const base = exMap.get(id) || pool[i % pool.length];
      const s = subEx(base, pool, eq, lm);
      const isHold = s.mode === "hold";
      const sets = meta.guided
        ? Math.max(2, Math.round((c.min / (n * 3)) * Math.max(0.8, rd.setsMod)))
        : c.fmt === "Tabata" ? (rd.band === "Deload" ? 6 : 8)
        : c.fmt === "Pyramid" ? (rd.band === "Deload" ? 4 : 5)
        : Math.max(2, Math.round((c.min / (n * 3)) * rd.setsMod));
      const reps = isHold
        ? Math.max(15, Math.round((meta.cat === "Active Aging" ? 25 : meta.guided ? 30 : 40) * rd.repsMod))
        : meta.guided ? Math.max(6, Math.round((meta.cat === "Active Aging" ? 10 : 12) * rd.repsMod))
        : c.fmt === "Tabata" ? Math.max(12, Math.round(20 * rd.repsMod))
        : c.fmt === "AMRAP" ? Math.max(10, Math.round(15 * rd.repsMod))
        : c.fmt === "Pyramid" ? Math.max(6, Math.round([12, 10, 8, 10, 12][i % 5] * rd.repsMod))
        : Math.max(5, Math.round((c.goal === "Strength" ? 8 : 12) * rd.repsMod));
      const loadScale = meta.cat === "Active Aging" ? 0.35 : meta.guided ? 0.5 : 1;
      const loadKg = s.eq === "none" ? 0 : Math.round((c.load || 40) * tm * loadScale * rd.intMod);
      const work = isHold ? reps : c.fmt === "Tabata" ? 20 : c.fmt === "EMOM" ? Math.max(30, Math.round(45 * rd.intMod)) : Math.max(25, Math.round(40 * rd.intMod));
      const rest = (c.fmt === "Tabata" ? 10 : rd.sore > 6 ? Math.max(40, meta.restBase) : meta.restBase) + rd.restBump;
      return { ...s, sets, reps, load: loadKg, work, rest };
    });

    plan.val = items;
    const met = (items.reduce((a, x) => a + (+x.met || 5), 0) / (items.length || 1))
      * (c.fmt === "Tabata" || c.fmt === "AMRAP" ? 1.25 : 1)
      * (meta.guided ? 1 : rd.intMod);
    estKcal.val = Math.round(met * (c.bw || 75) * (c.min / 60));

    const sig = JSON.stringify({ items, kcal: estKcal.val, prog: c.prog, band: rd.band });
    if (sig !== lastPlanSig) {
      lastPlanSig = sig;
      busy = true;
      try {
        await db.run(
          "INSERT INTO kineCfg(id,val) VALUES('plan',?) ON CONFLICT(id) DO UPDATE SET val=excluded.val",
          [JSON.stringify({ planId: uid(), prog: c.prog, items, kcal: estKcal.val, readiness: rd })],
          "kine"
        ).catch(() => {});
      } finally {
        busy = false;
      }
    }
  };

  const selectProg = async (prog) => {
    const next = { ...cfg.val, prog };
    cfg.val = next;
    busy = true;
    try {
      await db.run(
        "INSERT INTO kineCfg(id,val) VALUES('main',?) ON CONFLICT(id) DO UPDATE SET val=excluded.val",
        [JSON.stringify(next)],
        "kine"
      ).catch(() => {});
    } finally {
      busy = false;
    }
    load();
  };

  const start = () => {
    emit("kine:start", { items: plan.val, kcal: estKcal.val, prog: cfg.val.prog, readiness: rdState.val });
    navigate("kine-player");
  };

  init().then(load);
  cl.push(on("db:changed", () => { if (alive && !busy) load(); }));

  if (state?.dailyReadiness && typeof state.dailyReadiness === "object" && "val" in state.dailyReadiness) {
    let seen = false;
    van.derive(() => {
      void state.dailyReadiness.val;
      if (seen && alive) load();
      seen = true;
    });
  }

  const progKeys = Object.keys(PROGS);
  const stdKeys = progKeys.filter((k) => !PROGS[k].guided);
  const guidedKeys = progKeys.filter((k) => PROGS[k].guided);

  const view = () => section(() => {
    const rd = rdState.val, c = cfg.val, meta = PROGS[c.prog] || PROGS["Full Body"];
    const depressed = rd.band === "Deload" || rd.band === "Modulated";
    const metrics = [
      rd.sleep != null ? "Sleep " + rd.sleep : "",
      rd.hrv != null ? "HRV " + rd.hrv : "",
      rd.muscle != null ? "Recovery " + rd.muscle : ""
    ].filter(Boolean).join(" · ");

    return article({ style: card },
      div({ style: row },
        strong(() => "Estimated kcal: " + estKcal.val),
        small("Compendium METs x BW — excluded from active TDEE"),
        button({ style: "margin-left:auto;background:var(--ac);color:#fff", onclick: start }, "Start Player")
      ),
      div({ style: "margin:.5rem 0;padding:.5rem .65rem;border-radius:8px;border:1px solid var(--bd);font-size:.82rem" },
        div({ style: row },
          strong(`Readiness: ${rd.score} (${rd.band})`),
          small(`via ${rd.source}`),
          metrics ? small("· " + metrics) : null,
          rd.flags.length ? span({ style: "margin-left:auto;opacity:.85" }, "Modulated for: " + rd.flags.join(", ")) : null
        ),
        small(`Sets ${Math.round(rd.setsMod * 100)}% · Reps ${Math.round(rd.repsMod * 100)}% · Intensity ${Math.round(rd.intMod * 100)}%${rd.restBump ? ` · +${rd.restBump}s rest` : ""}`),
        depressed && !meta.guided ? div({ style: row + ";margin-top:.4rem" },
          small("Recovery-friendly swap:"),
          button({ style: pill(false), onclick: () => selectProg("Guided Mobility Flow") }, "Guided Mobility Flow"),
          button({ style: pill(false), onclick: () => selectProg("Balance & Stability") }, "Balance & Stability"),
          button({ style: pill(false), onclick: () => selectProg("Active Aging") }, "Active Aging")
        ) : null
      ),
      div({ style: "margin:.45rem 0" },
        div({ style: row + ";margin-bottom:.35rem" },
          small("Strength & Home:"),
          ...stdKeys.map((k) => button({ style: pill(c.prog === k), onclick: () => selectProg(k) }, k))
        ),
        div({ style: row },
          small("Guided Mobility, Balance, Core & Active Aging:"),
          ...guidedKeys.map((k) => button({ style: pill(c.prog === k), onclick: () => selectProg(k) }, k))
        )
      ),
      table(
        tr(th("Exercise"), th("Sets x Reps"), th("Load"), th("Cue / Graph")),
        ...plan.val.map((x) => tr(
          td(x.name),
          td(x.sets + "x" + x.reps + (x.mode === "hold" ? "s" : "")),
          td(x.load ? x.load + "kg" : "BW"),
          td(small(x.sub || x.cue || "Direct"))
        ))
      )
    );
  });

  const widgetView = () => div({ style: card },
    strong(() => cfg.val.prog + " · " + cfg.val.fmt),
    p(() => "Readiness: " + rdState.val.band + " (" + rdState.val.score + ") · Est. kcal: " + estKcal.val),
    button({ onclick: start }, "Start")
  );

  const dispose = () => {
    alive = false;
    cl.splice(0).forEach((f) => { try { f(); } catch {} });
  };

  return { id: "kine-planner", view, dispose, widget: { label: "Workouts", view: widgetView }, action: { label: "Start Workout", icon: "▶", run: start } };
};
