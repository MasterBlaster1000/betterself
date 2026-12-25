/**
 * @fileoverview Renders the 15 most recent workouts from SQLite cardio_sessions in a tabular log view paired with a recent-activity dashboard widget.
 * Refreshes automatically on cardio:log db:changed events and emits cardio:track when a user selects a recorded GPS track to map.
 * Runs as a zero-import, air-gapped cartridge with defensive query fallbacks and full listener cleanup in dispose().
 */
export default ({ van, tags, toast, db, emit, on }) => {
  const { article, table, thead, tbody, tr, th, td, button, div, b, small } = tags, unsubs = [];
  const sess = van.state([]);
  const refresh = async () => {
    try { sess.val = (await db.query("SELECT * FROM cardio_sessions ORDER BY ts DESC LIMIT 15")) || []; }
    catch { sess.val = []; }
  };
  const sendMap = (s) => {
    try {
      const pts = JSON.parse(s.track || "[]");
      if (!pts.length) return toast("No GPS track on this session", "Map");
      emit("cardio:track", { name: s.mod, pts });
      toast(`Sent ${s.mod} track to map`, "Map");
    } catch {}
  };
  const view = () => article({ style: "display:grid;gap:.45rem" }, b("Recent Cardio Sessions"),
    table(thead(tr(th("Mod"), th("Min"), th("Km"), th("HR"), th("sRPE"), th("TRIMP"), th("Track"))),
      () => tbody(...sess.val.map(s => tr(td(s.mod), td(s.dur), td((s.dist / 1e3).toFixed(2)), td(s.avg_hr || "-"), td(Math.round((s.rpe || 0) * (s.dur || 0))), td(s.trimp), td(button({ type: "button", onclick: () => sendMap(s) }, "Map")))))));
  unsubs.push(on("db:changed", (d) => { if (d?.tag === "cardio:log") refresh(); }));
  refresh();
  return {
    id: "cardio-history",
    dispose() { unsubs.splice(0).forEach(u => u?.()); },
    widget: { label: "Cardio Sessions", view: () => div({ style: "border:1px solid var(--bd);background:var(--bg);padding:.5rem;border-radius:6px" }, b(() => `${sess.val.length} recent sessions`), small(() => sess.val[0] ? ` · last: ${sess.val[0].mod}` : "")) }
  };
};
