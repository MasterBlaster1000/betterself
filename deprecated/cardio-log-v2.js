/**
 * @fileoverview Provides a low-friction 2-tap quick workout logger (modality, duration, optional sRPE and muscle-group fatigue tag) with granular telemetry (distance, elevation, HR, watts, cadence, splits) tucked inside an expandable drawer.
 * Reads zone thresholds from null-safe state.cardioProf or cardio:prof events, derives TRIMP/sRPE load, inserts idempotent records into SQLite cardio_sessions with tag cardio:log, and emits canonical training:load events for load-ingest.js, recovery-report.js, and recovery-decay.js.
 * Operates as an isolated, zero-import cartridge that unsubscribes all listeners on dispose().
 */
export default ({ tags, toast, navigate, db, state, emit, on }) => {
  const { article, details, summary, form, div, select, option, input, button, b } = tags, unsubs = [];
  const uid = () => crypto.randomUUID(), now = () => Date.now();
  const MODS = ["running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  const MUSCLE_OPTS = [
    ["", "Muscle fatigue (opt)"],
    ["quads", "Quads (Hills / Cycling)"],
    ["calves", "Calves (Trail / Track)"],
    ["hamstrings", "Hamstrings / Glutes"],
    ["posterior_chain", "Posterior Chain (Rowing)"],
    ["lower_body", "Lower Body (High-Impact)"],
    ["upper_body", "Upper Body (Swim / Pull)"],
    ["core", "Core / Trunk"],
    ["full_body", "Full Body (HIIT / Row)"]
  ];
  const MUSCLE_MAP = {
    quads: ["quads"],
    calves: ["calves"],
    hamstrings: ["hamstrings", "glutes"],
    posterior_chain: ["back", "hamstrings", "glutes"],
    lower_body: ["quads", "hamstrings", "glutes", "calves"],
    upper_body: ["back", "shoulders", "arms"],
    core: ["core"],
    full_body: ["quads", "hamstrings", "glutes", "back", "shoulders", "core"]
  };
  let prof = { rhr: 58, mhr: 190, lthr: 0 };
  const hrZone = (hr) => {
    const { rhr, mhr, lthr } = state?.cardioProf?.val || prof;
    const [r, th] = rhr > 0 && mhr > rhr ? [(hr - rhr) / (mhr - rhr), [.5, .6, .7, .8, .9]] : lthr > 0 ? [hr / lthr, [.81, .89, .93, .99, 1.06]] : [hr / (mhr || 190), [.5, .6, .7, .8, .9]];
    return th.filter(t => r >= t).length;
  };
  const init = async () => {
    await db.run(
      "CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT,muscle TEXT)",
      [],
      "cardio:init"
    );
    try { await db.run("ALTER TABLE cardio_sessions ADD COLUMN muscle TEXT"); } catch {}
  };
  const ready = init();
  const submit = async (e) => {
    e.preventDefault();
    await ready;
    const f = new FormData(e.target), dur = +f.get("dur") || 0;
    if (!(dur > 0)) return;
    const ahr = +f.get("ahr") || 0, rpe = +f.get("rpe") || 0, mod = String(f.get("mod") || "running");
    const distM = (+f.get("dist") || 0) * 1e3, elev = +f.get("elev") || 0, maxHr = +f.get("mhr") || 0;
    const watts = +f.get("w") || 0, cad = +f.get("cad") || 0, splits = String(f.get("splits") || "");
    const muscle = String(f.get("muscle") || "").trim();
    const zMin = [0, 0, 0, 0, 0], z = ahr ? hrZone(ahr) : 0;
    if (z) zMin[z - 1] = dur;
    const tr = +(zMin.reduce((a, m, i) => a + m * (i + 1), 0)).toFixed(1);
    const srpe = rpe > 0 ? +(dur * rpe).toFixed(1) : 0;
    const load = tr > 0 ? tr : srpe > 0 ? srpe : +(dur * 2).toFixed(1);
    const muscles = muscle ? (MUSCLE_MAP[muscle] || [muscle]) : [];
    const muscularLoad = muscles.length ? +(load * 0.6).toFixed(1) : 0;
    const id = uid(), ts = now();
    await db.run(
      "INSERT OR IGNORE INTO cardio_sessions(id,ts,mod,dur,dist,elev,avg_hr,max_hr,watts,cad,rpe,trimp,zones,splits,track,src,muscle) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [id, ts, mod, dur, distM, elev, ahr, maxHr, watts, cad, rpe, tr, JSON.stringify(zMin), splits, "[]", "manual", muscle],
      "cardio:log"
    );
    emit?.("training:load", {
      id,
      ts,
      source: "cardio-log",
      kind: "cardio",
      modality: mod,
      duration: dur,
      rpe,
      srpe,
      trimp: tr,
      load,
      metric: tr > 0 ? "trimp" : srpe > 0 ? "srpe" : "est",
      zones: zMin,
      muscle: muscle || null,
      muscles,
      muscleGroups: muscles,
      muscularLoad,
      highImpact: muscles.length > 0,
      meta: { dist: distM, elev, avgHr: ahr, maxHr, watts, cad, splits, src: "manual" }
    });
    e.target.reset();
    const mTag = muscle ? ` · ${muscle.replace(/_/g, " ")}` : "";
    toast(
      tr > 0
        ? `Saved ${mod} (${dur} min · ${tr} TRIMP${mTag})`
        : srpe > 0
          ? `Saved ${mod} (${dur} min · ${srpe} sRPE${mTag})`
          : `Saved ${mod} (${dur} min${mTag})`,
      "Cardio"
    );
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.75rem;border-radius:8px;display:grid;gap:.5rem" },
    b("Quick Cardio Log"),
    form({ onsubmit: submit, style: "display:grid;gap:.5rem" },
      div({ style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(115px,1fr));gap:.35rem" },
        select({ name: "mod" }, ...MODS.map(m => option({ value: m }, m))),
        input({ name: "dur", type: "number", step: "0.1", min: "0.1", placeholder: "Duration (min)", required: true }),
        input({ name: "rpe", type: "number", min: 1, max: 10, placeholder: "RPE 1–10 (opt)" }),
        select({ name: "muscle", title: "Optional muscle fatigue tag for high-impact sessions" },
          ...MUSCLE_OPTS.map(([v, label]) => option({ value: v }, label))),
        button({ type: "submit", style: "background:var(--ac);color:#fff" }, "Log Session")),
      details(
        summary({ style: "cursor:pointer;font-size:.85rem;opacity:.85" }, "Advanced Metrics (Distance, HR, Watts, Cadence, Splits)"),
        div({ style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(115px,1fr));gap:.35rem;margin-top:.45rem" },
          input({ name: "dist", type: "number", step: "0.01", placeholder: "Distance (km)" }),
          input({ name: "elev", type: "number", placeholder: "Elev (m)" }),
          input({ name: "ahr", type: "number", placeholder: "Avg HR" }),
          input({ name: "mhr", type: "number", placeholder: "Max HR" }),
          input({ name: "w", type: "number", placeholder: "Watts" }),
          input({ name: "cad", type: "number", placeholder: "Cadence" }),
          input({ name: "splits", placeholder: "Splits (4x1k@4:05)" })))));
  unsubs.push(on("cardio:prof", p => { if (p) prof = { ...prof, ...p }; }));
  return {
    id: "cardio-log",
    view,
    dispose() { unsubs.splice(0).forEach(u => u?.()); },
    command: { label: "Cardio Quick Log & Sync", group: "Training", keywords: "cardio running cycling trimp srpe ble gps garmin wearos healthkit steps", run: () => navigate("cardio-log") }
  };
};
