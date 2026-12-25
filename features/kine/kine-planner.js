/**
 * @fileoverview Generates adaptive workout plans with fatigue-modulated sets, reps, and loads while estimating session calorie burn using Compendium METs. Reads SQLite kineCfg, kineLogs, and kineEx tables, caches the active plan under kineCfg (id='plan'), and emits kine:start to launch playback. Exposes a standalone planner view, dashboard widget, and quick-start action with built-in fallback exercises and listener cleanup in dispose().
 */
export default (ctx) => {
  const { van, tags, navigate, db, emit, on } = ctx;
  const { section, article, div, strong, small, button, table, tr, th, td, p } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const PROGS = { "Full Body": ["sq", "dl", "bp", "row", "plk", "mob"], "Upper/Lower": ["sq", "dl", "bp", "plu", "ohp", "dbg"], PPL: ["bp", "ohp", "pu", "row", "plu", "sq"], Conditioning: ["brp", "jj", "bsq", "pu", "plk", "mob"], Mobility: ["mob", "hng", "glt", "ytw", "dbg"] };
  const FB = [{ id: "bsq", name: "BW Squat", pat: "squat", mus: "quad", eq: "none", met: 5, plane: "sagittal", joint: "knee", rMin: 100, rMax: 165, lim: "" }, { id: "hng", name: "Hip Hinge", pat: "hinge", mus: "post", eq: "none", met: 4, plane: "sagittal", joint: "hip", rMin: 115, rMax: 170, lim: "" }, { id: "pu", name: "Push-Up", pat: "push", mus: "chest", eq: "none", met: 6, plane: "sagittal", joint: "elbow", rMin: 90, rMax: 165, lim: "" }, { id: "plk", name: "Plank", pat: "core", mus: "core", eq: "none", met: 3.8, plane: "sagittal", joint: "spine", rMin: 165, rMax: 180, lim: "" }];
  const cfg = van.state({ tier: "Intermediate", goal: "Strength", bw: 75, load: 40, eq: ["none", "db"], lim: [], prog: "Full Body", fmt: "Straight Sets", min: 25 });
  const plan = van.state([]), estKcal = van.state(0);
  const init = () => db.batch(["CREATE TABLE IF NOT EXISTS kineCfg(id TEXT PRIMARY KEY,val TEXT)", "CREATE TABLE IF NOT EXISTS kineLogs(id TEXT PRIMARY KEY,ts INTEGER,prog TEXT,fmt TEXT,min INTEGER,kcal INTEGER,rpe REAL,sore REAL,reps INTEGER)", "CREATE TABLE IF NOT EXISTS kineEx(id TEXT PRIMARY KEY,name TEXT,pat TEXT,mus TEXT,eq TEXT,met REAL,plane TEXT,joint TEXT,rMin INTEGER,rMax INTEGER,lim TEXT)"], "kine").catch(() => {});
  const subEx = (ex, pool, eq, lm) => (eq.has(ex.eq) && !lm.has(ex.lim) ? { ...ex, sub: "" } : { ...(pool.find((x) => x.pat === ex.pat && x.mus === ex.mus && eq.has(x.eq) && !lm.has(x.lim)) || pool.find((x) => x.pat === ex.pat && eq.has(x.eq) && !lm.has(x.lim)) || pool.find((x) => eq.has(x.eq) && !lm.has(x.lim)) || pool[0]), sub: ex.name + " -> sub" });
  const load = async () => {
    const [cf, lg, ex] = await Promise.all(["SELECT val FROM kineCfg WHERE id='main'", "SELECT rpe,sore FROM kineLogs ORDER BY ts DESC LIMIT 5", "SELECT * FROM kineEx"].map((q) => db.query(q).catch(() => [])));
    const c = cf?.[0]?.val ? { ...cfg.val, ...JSON.parse(cf[0].val) } : cfg.val; cfg.val = c;
    const pool = ex?.length ? ex : FB, eq = new Set(["none", ...(c.eq || [])]), lm = new Set(c.lim || []);
    const rpe = lg?.length ? lg.reduce((a, r) => a + (+r.rpe || 7), 0) / lg.length : 7, sore = lg?.length ? lg.reduce((a, r) => a + (+r.sore || 3), 0) / lg.length : 3;
    const mod = rpe > 8.5 || sore > 7 ? 0.8 : rpe < 6.5 && sore < 4 ? 1.08 : 1, tm = c.tier === "Advanced" ? 1.2 : c.tier === "Beginner" ? 0.8 : 1;
    const ids = PROGS[c.prog] || PROGS["Full Body"], n = Math.max(3, Math.min(ids.length, Math.round(c.min / 5)));
    const items = ids.slice(0, n).map((id, i) => {
      const s = subEx(pool.find((x) => x.id === id) || pool[i % pool.length], pool, eq, lm);
      const sets = c.fmt === "Tabata" ? 8 : c.fmt === "Pyramid" ? 5 : Math.max(2, Math.round((c.min / (n * 3)) * mod));
      const reps = c.fmt === "Tabata" ? 20 : c.fmt === "AMRAP" ? 15 : c.fmt === "Pyramid" ? [12, 10, 8, 10, 12][i % 5] : Math.max(6, Math.round((c.goal === "Strength" ? 8 : 12) * mod));
      return { ...s, sets, reps, load: s.eq === "none" ? 0 : Math.round((c.load || 40) * tm * mod), work: c.fmt === "Tabata" ? 20 : c.fmt === "EMOM" ? 45 : 40, rest: c.fmt === "Tabata" ? 10 : sore > 6 ? 45 : 25 };
    });
    plan.val = items;
    const met = (items.reduce((a, x) => a + (+x.met || 5), 0) / (items.length || 1)) * (c.fmt === "Tabata" || c.fmt === "AMRAP" ? 1.25 : 1);
    estKcal.val = Math.round(met * (c.bw || 75) * (c.min / 60));
    await db.run("INSERT INTO kineCfg(id,val) VALUES('plan',?) ON CONFLICT(id) DO UPDATE SET val=excluded.val", [JSON.stringify({ items, kcal: estKcal.val })], "kine").catch(() => {});
  };
  const start = () => { emit("kine:start", { items: plan.val, kcal: estKcal.val }); navigate("kine-player"); };
  init().then(load); cl.push(on("db:changed", load));
  const view = () => section(() => article({ style: card }, div({ style: row }, strong(() => "Estimated kcal: " + estKcal.val), small("Compendium METs x BW — excluded from active TDEE"), button({ style: "margin-left:auto;background:var(--ac);color:#fff", onclick: start }, "Start Player")), table(tr(th("Exercise"), th("Sets x Reps"), th("Load"), th("Graph")), ...plan.val.map((x) => tr(td(x.name), td(x.sets + "x" + x.reps), td(x.load ? x.load + "kg" : "BW"), td(small(x.sub || "Direct")))))));
  const widgetView = () => div({ style: card }, strong(() => cfg.val.prog + " · " + cfg.val.fmt), p(() => "Est. kcal: " + estKcal.val), button({ onclick: start }, "Start"));
  const dispose = () => cl.splice(0).forEach((f) => { try { f(); } catch {} });
  return { id: "kine-planner", dispose, widget: { label: "Workouts", view: widgetView }, action: { label: "Start Workout", icon: "▶", run: start } };
};
