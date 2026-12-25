/**
 * @fileoverview Logs body weight, body fat percentage, and girth measurements while computing 7-day rolling medians and estimated lean body mass. Initializes and writes records to the SQLite kineBody table, emits kine:body, triggers toast notifications, and refreshes state on db:changed. Ships as a self-contained anthropometrics cartridge providing both a full logging view and dashboard widget, unsubscribing listeners in dispose().
 */
export default (ctx) => {
  const { van, tags, toast, navigate, db, emit, on } = ctx;
  const { section, article, h3, div, input, button, table, tr, th, td, small, strong, p } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const KEYS = ["wt", "bf", "waist", "hip", "chest", "arms", "thighs"];
  const med = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
  const rows = van.state([]);
  const init = () => db.run("CREATE TABLE IF NOT EXISTS kineBody(id TEXT PRIMARY KEY,ts INTEGER,wt REAL,bf REAL,waist REAL,hip REAL,chest REAL,arms REAL,thighs REAL)", [], "kine").catch(() => {});
  const load = async () => { rows.val = (await db.query("SELECT * FROM kineBody ORDER BY ts DESC LIMIT 90").catch(() => [])) || []; };
  const logBody = async (f) => {
    await db.run("INSERT OR IGNORE INTO kineBody VALUES(?,?,?,?,?,?,?,?,?)", [crypto.randomUUID(), Date.now(), ...KEYS.map((k) => +f[k] || 0)], "kine");
    emit("kine:body", { wt: +f.wt || 0 }); toast("Saved anthropometrics");
  };
  const med7 = () => {
    const b = rows.val; if (!b.length) return {};
    const w = b.filter((r) => r.ts >= b[0].ts - 604800000), m = (k) => +med(w.map((r) => +r[k])).toFixed(1), wt = m("wt"), bf = m("bf");
    return { wt, bf, lean: +(wt * (1 - bf / 100)).toFixed(1), waist: m("waist"), hip: m("hip"), chest: m("chest"), arms: m("arms"), thighs: m("thighs"), n: w.length };
  };
  init().then(load); cl.push(on("db:changed", load));
  const view = () => {
    const f = Object.fromEntries(KEYS.map((k) => [k, ""]));
    return section(article({ style: card }, h3("Anthropometrics (7-Day Rolling Medians)"),
      div({ style: row }, ...KEYS.map((k) => input({ type: "number", step: "0.1", placeholder: k, style: "width:5.5rem", oninput: (e) => (f[k] = e.target.value) })), button({ onclick: () => logBody(f) }, "Log")),
      () => { const m = med7(); return div(m.n ? table(tr(th("Wt"), th("BF%"), th("Lean"), th("Waist"), th("Hip"), th("Chest"), th("Arms"), th("Thighs")), tr(td(m.wt), td(m.bf), td(m.lean), td(m.waist), td(m.hip), td(m.chest), td(m.arms), td(m.thighs))) : small("No entries yet.")); }));
  };
  const widgetView = () => div({ style: card }, strong("Body Medians (7d)"), p(() => { const m = med7(); return m.n ? "Wt: " + m.wt + "kg · Lean: " + m.lean + "kg" : "No entries"; }));
  const dispose = () => cl.splice(0).forEach((f) => { try { f(); } catch {} });
  return { id: "kine-body", dispose, widget: { label: "Body", view: widgetView } };
};
