/**
 * @fileoverview Provides a low-friction 2-tap quick workout logger (modality, duration, optional sRPE) with granular telemetry (distance, elevation, HR, watts, cadence, splits) tucked inside an expandable drawer.
 * Reads zone thresholds from null-safe state.cardioProf or cardio:prof events, derives TRIMP, and inserts records into SQLite cardio_sessions with tag cardio:log.
 * Operates as an isolated, zero-import cartridge that unsubscribes all listeners on dispose().
 */
export default ({ tags, toast, navigate, db, state, on }) => {
  const { article, details, summary, form, div, select, option, input, button, b } = tags, unsubs = [];
  const uid = () => crypto.randomUUID(), now = () => Date.now();
  const MODS = ["running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  let prof = { rhr: 58, mhr: 190, lthr: 0 };
  const hrZone = (hr) => {
    const { rhr, mhr, lthr } = state?.cardioProf?.val || prof;
    const [r, th] = rhr > 0 && mhr > rhr ? [(hr - rhr) / (mhr - rhr), [.5, .6, .7, .8, .9]] : lthr > 0 ? [hr / lthr, [.81, .89, .93, .99, 1.06]] : [hr / (mhr || 190), [.5, .6, .7, .8, .9]];
    return th.filter(t => r >= t).length;
  };
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", [], "cardio:init");
  const submit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target), dur = +f.get("dur") || 0, ahr = +f.get("ahr") || 0, zMin = [0, 0, 0, 0, 0], z = ahr ? hrZone(ahr) : 0;
    if (z) zMin[z - 1] = dur;
    const tr = +(zMin.reduce((a, m, i) => a + m * (i + 1), 0)).toFixed(1), mod = f.get("mod");
    await db.run(
      "INSERT INTO cardio_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [uid(), now(), mod, dur, (+f.get("dist") || 0) * 1e3, +f.get("elev") || 0, ahr, +f.get("mhr") || 0, +f.get("w") || 0, +f.get("cad") || 0, +f.get("rpe") || 0, tr, JSON.stringify(zMin), f.get("splits") || "", "[]", "manual"],
      "cardio:log"
    );
    e.target.reset();
    toast(tr > 0 ? `Saved ${mod} (${dur} min · ${tr} TRIMP)` : `Saved ${mod} (${dur} min)`, "Cardio");
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.75rem;border-radius:8px;display:grid;gap:.5rem" },
    b("Quick Cardio Log"),
    form({ onsubmit: submit, style: "display:grid;gap:.5rem" },
      div({ style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(115px,1fr));gap:.35rem" },
        select({ name: "mod" }, ...MODS.map(m => option({ value: m }, m))),
        input({ name: "dur", type: "number", step: "0.1", min: "0.1", placeholder: "Duration (min)", required: true }),
        input({ name: "rpe", type: "number", min: 1, max: 10, placeholder: "RPE 1–10 (opt)" }),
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
  init();
  return {
    id: "cardio-log",
    view,
    dispose() { unsubs.splice(0).forEach(u => u?.()); },
    command: { label: "Cardio Quick Log & Sync", group: "Training", keywords: "cardio running cycling trimp srpe ble gps garmin wearos healthkit steps", run: () => navigate("cardio-log") }
  };
};
