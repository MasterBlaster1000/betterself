/**
 * @fileoverview Provides a manual entry sheet, quick action, and command palette trigger for logging training load and daily biometrics.
 * Form submission broadcasts training:load and biometrics:daily events, closes the active sheet, and displays a confirmation toast.
 * It runs as a stateless, air-gapped UI cartridge decoupled from SQLite that responds to load:open_log and releases its listener on dispose.
 */
export default ({ tags, ui, toast, emit, on }) => {
  const { form, input, select, option, button, div } = tags;
  const fld = (n, p, t = "number") => input({ name: n, type: t, ...(t === "number" ? { step: "any" } : {}), placeholder: p });
  const grid = (cols, ...ch) => div({ style: `display:grid;grid-template-columns:${cols};gap:.5rem` }, ...ch);
  const openLog = () => ui.openSheet({
    title: "Emit TrainingLoadEvent / Bio",
    view: () => form({
      style: "display:grid;gap:.5rem",
      onsubmit: e => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.target));
        const day = (f.day || new Date().toISOString()).slice(0, 10);
        if (f.srpe_load || f.edwards_trimp || f.duration_min) {
          emit("training:load", { id: crypto.randomUUID(), day, source: f.source || "Strength", srpe_load: +f.srpe_load || 0, edwards_trimp: +f.edwards_trimp || 0, hard_sets_by_muscle: f.hard_sets_by_muscle || "", duration_min: +f.duration_min || 0, post_session_fatigue: +f.post_session_fatigue || 0, ts: Date.now() });
        }
        if (f.sleep_min || f.sleep_qual || f.rmssd_raw) emit("biometrics:daily", { day, sleep_min: f.sleep_min, sleep_qual: f.sleep_qual, rmssd_raw: f.rmssd_raw });
        ui.closeSheet();
        toast("Ledger synced", "Load × Bio", { variant: "success" });
      }
    },
    grid("1fr 1fr", input({ name: "day", type: "date", value: new Date().toISOString().slice(0, 10) }), select({ name: "source" }, ...["Strength", "Cardio", "Recovery"].map(s => option({ value: s }, s)))),
    grid("1fr 1fr", fld("srpe_load", "sRPE (AU)"), fld("edwards_trimp", "Edwards TRIMP"), fld("duration_min", "Duration (m)"), fld("post_session_fatigue", "Fatigue 1-10")),
    fld("hard_sets_by_muscle", "Hard sets (quads:4,back:3)", "text"),
    grid("1fr 1fr 1fr", fld("sleep_min", "Sleep (m)"), fld("sleep_qual", "Quality"), fld("rmssd_raw", "Raw RMSSD")),
    button({ type: "submit", style: "background:var(--ac);color:var(--bg)" }, "Commit"))
  });
  const off = on("load:open_log", openLog);
  return {
    id: "load-log",
    dispose: () => off?.(),
    action: { label: "Log Load", icon: "+", run: openLog },
    command: { label: "Emit TrainingLoadEvent", group: "Fitness", keywords: ["srpe", "trimp", "rmssd", "sleep", "hrv", "fdr"], run: openLog }
  };
};
