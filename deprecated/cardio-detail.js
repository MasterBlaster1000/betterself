/**
 * @fileoverview Delivers a searchable, modality- and date-filtered session browser with a sheet inspector exposing watts, cadence, HR zones, and splits.
 * Queries up to 200 rows from SQLite cardio_sessions on cardio:log updates and emits cardio:track when forwarding stored GPS paths to map views.
 * Operates as a zero-import, air-gapped cartridge with defensive query fallbacks and complete listener teardown in dispose().
 */
export default ({ van, tags, ui, toast, db, emit, on }) => {
  const { article, div, input, select, option, table, thead, tbody, tr, th, td, button, b, small } = tags, unsubs = [];
  const MODS = ["all", "running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  const all = van.state([]), q = van.state(""), mod = van.state("all"), days = van.state(90);
  const load = async () => {
    try { all.val = (await db.query("SELECT * FROM cardio_sessions ORDER BY ts DESC LIMIT 200")) || []; }
    catch { all.val = []; }
  };
  const filtered = () => {
    const cut = Date.now() - days.val * 864e5, term = q.val.trim().toLowerCase();
    return all.val.filter(s => (mod.val === "all" || s.mod === mod.val) && s.ts >= cut && (!term || `${s.mod} ${s.splits} ${s.src}`.toLowerCase().includes(term)));
  };
  const inspect = (s) => {
    let z = [0, 0, 0, 0, 0], pts = [];
    try { z = JSON.parse(s.zones || "[0,0,0,0,0]"); } catch {}
    try { pts = JSON.parse(s.track || "[]"); } catch {}
    ui.openSheet({
      title: `${s.mod} — ${new Date(s.ts).toLocaleString()}`,
      view: () => div({ style: "display:grid;gap:.45rem" },
        table(tbody(
          tr(th("Duration"), td(`${s.dur} min`), th("Distance"), td(`${(s.dist / 1e3).toFixed(2)} km`)),
          tr(th("Elevation"), td(`${s.elev || 0} m`), th("HR Avg/Max"), td(`${s.avg_hr || "-"} / ${s.max_hr || "-"} bpm`)),
          tr(th("Watts"), td(s.watts || "-"), th("Cadence"), td(s.cad || "-")),
          tr(th("sRPE / TRIMP"), td(`${Math.round((s.rpe || 0) * (s.dur || 0))} / ${s.trimp}`), th("Source"), td(s.src || "-")))),
        b("HR Zones (min)"), small(z.map((m, i) => `Z${i + 1}: ${m}m`).join(" · ")),
        b("Splits"), small(s.splits || "None recorded")),
      actions: pts.length ? [{ label: "Send Track to Map", run: () => { emit("cardio:track", { name: s.mod, pts }); ui.closeSheet(); toast("Track sent to map", "Detail"); } }] : []
    });
  };
  const view = () => article({ style: "display:grid;gap:.5rem" },
    div({ style: "display:flex;gap:.35rem;flex-wrap:wrap;align-items:center" },
      b("Session Inspector"),
      input({ placeholder: "Search splits/source...", value: q, oninput: e => { q.val = e.target.value; } }),
      select({ onchange: e => { mod.val = e.target.value; } }, ...MODS.map(m => option({ value: m }, m))),
      select({ onchange: e => { days.val = +e.target.value; } }, option({ value: 30 }, "30d"), option({ value: 90, selected: true }, "90d"), option({ value: 365 }, "1y"), option({ value: 3650 }, "All"))),
    () => {
      const list = filtered();
      return list.length ? table(thead(tr(th("Date"), th("Mod"), th("Min"), th("Km"), th("Watts"), th("HR"), th("Inspect"))),
        tbody(...list.map(s => tr(td(new Date(s.ts).toISOString().slice(0, 10)), td(s.mod), td(s.dur), td((s.dist / 1e3).toFixed(2)), td(s.watts || "-"), td(s.avg_hr || "-"), td(button({ type: "button", onclick: () => inspect(s) }, "Open")))))) : small("No matching sessions.");
    });
  unsubs.push(on("db:changed", d => { if (d?.tag === "cardio:log") load(); }));
  load();
  return { id: "cardio-detail", dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
