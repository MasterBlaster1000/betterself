/**
 * @fileoverview Provides a tabbed management view for editing cardio sessions and deleting records across SQLite cardio_sessions, cardio_routes, and cardio_pbs.
 * Opens an Oat sheet for in-place edits, requires confirmation before destructive deletes, and notifies siblings via cardio db:changed tags.
 * Operates as an air-gapped, zero-import cartridge that unsubscribes its db:changed listener in dispose().
 */
export default ({ van, tags, ui, toast, db, on }) => {
  const { article, div, button, input, table, thead, tbody, tr, th, td, b, small } = tags, unsubs = [];
  const tab = van.state("sessions"), rows = van.state([]);
  const load = async () => {
    const q = { sessions: "SELECT id,ts,mod,dur,dist,rpe,splits FROM cardio_sessions ORDER BY ts DESC LIMIT 50", routes: "SELECT id,name,dist,scope FROM cardio_routes ORDER BY ts DESC LIMIT 50", pbs: "SELECT bucket AS id,sec,pace,verified FROM cardio_pbs ORDER BY sec ASC" };
    try { rows.val = (await db.query(q[tab.val])) || []; } catch { rows.val = []; }
  };
  const del = async (r) => {
    if (!(await ui.confirm({ title: "Delete Record", message: `Remove ${tab.val.slice(0, -1)} ${r.mod || r.name || r.id}?`, confirmLabel: "Delete" }))) return;
    const cfg = { sessions: ["DELETE FROM cardio_sessions WHERE id=?", "cardio:log"], routes: ["DELETE FROM cardio_routes WHERE id=?", "cardio:route"], pbs: ["DELETE FROM cardio_pbs WHERE bucket=?", "cardio:pb"] }[tab.val];
    await db.run(cfg[0], [r.id], cfg[1]); toast("Record deleted", "CRUD"); await load();
  };
  const edit = (r) => {
    const f = { dur: r.dur, dist: +(r.dist / 1e3).toFixed(2), rpe: r.rpe, splits: r.splits || "" };
    ui.openSheet({
      title: `Edit ${r.mod}`,
      view: () => div({ style: "display:grid;gap:.45rem" },
        input({ type: "number", step: "0.1", value: f.dur, placeholder: "Duration (min)", oninput: e => { f.dur = +e.target.value; } }),
        input({ type: "number", step: "0.01", value: f.dist, placeholder: "Distance (km)", oninput: e => { f.dist = +e.target.value; } }),
        input({ type: "number", min: 1, max: 10, value: f.rpe, placeholder: "sRPE 1-10", oninput: e => { f.rpe = +e.target.value; } }),
        input({ value: f.splits, placeholder: "Splits", oninput: e => { f.splits = e.target.value; } })),
      actions: [{ label: "Save", run: async () => {
        await db.run("UPDATE cardio_sessions SET dur=?,dist=?,rpe=?,splits=? WHERE id=?", [+f.dur || 0, (+f.dist || 0) * 1e3, +f.rpe || 0, f.splits, r.id], "cardio:log");
        ui.closeSheet(); toast("Session updated", "CRUD"); await load();
      } }]
    });
  };
  const st = "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.5rem";
  const view = () => article({ style: st },
    div({ style: "display:flex;gap:.4rem;align-items:center;flex-wrap:wrap" }, b("Manage Records:"),
      ...["sessions", "routes", "pbs"].map(k => button({ type: "button", style: () => tab.val === k ? "background:var(--ac);color:#fff" : "", onclick: () => { tab.val = k; load(); } }, k))),
    () => rows.val.length ? table(thead(tr(th("Item"), th("Detail"), th("Actions"))),
      tbody(...rows.val.map(r => tr(
        td(r.mod || r.name || r.id),
        td(tab.val === "sessions" ? `${r.dur}m · ${(r.dist / 1e3).toFixed(2)}km · RPE ${r.rpe}` : tab.val === "routes" ? `${(r.dist / 1e3).toFixed(2)}km (${r.scope})` : `${r.sec}s · ${r.pace}m/km`),
        td(div({ style: "display:flex;gap:.3rem" }, tab.val === "sessions" ? button({ type: "button", onclick: () => edit(r) }, "Edit") : "", button({ type: "button", onclick: () => del(r) }, "Del"))))))) : small("No records found."));
  unsubs.push(on("db:changed", d => { if (String(d?.tag || "").startsWith("cardio:")) load(); }));
  load();
  return { id: "cardio-crud", dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
