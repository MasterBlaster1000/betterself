/**
 * @fileoverview Manages core workout configuration including program split, session format, coaching tone, duration, body weight, tempo BPM, equipment, and injury limitations. Writes updates directly to the SQLite kineCfg table (id='main'), stays synchronized with sibling modules via db:changed, and exposes equipment inventory and active injury limitations globally via state.athleteConstraints and the athlete:constraints event. Designed as an independently deletable settings cartridge that cleans up its subscriptions and shared state in dispose().
 */
export default (ctx) => {
  const { van, tags, navigate, db, state, emit, on } = ctx;
  const { section, article, div, select, option, input, label, small } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const DEF = { bw: 75, eq: ["none", "db"], lim: [], prog: "Full Body", fmt: "Straight Sets", min: 25, tone: "Concise", bpm: 60 };
  const cfg = van.state(DEF);
  let alive = true, lastSig = "";
  const buildConstraints = (c = cfg.val) => {
    const equipment = [...new Set(Array.isArray(c.eq) ? c.eq : [])];
    const limitations = [...new Set(Array.isArray(c.lim) ? c.lim : [])];
    return { equipment, injuries: limitations, limitations, eq: equipment, lim: limitations, updatedAt: Date.now() };
  };
  const publishConstraints = (force = false) => {
    if (!alive) return;
    const snap = buildConstraints();
    const sig = JSON.stringify([snap.equipment, snap.limitations]);
    if (!force && sig === lastSig && state?.athleteConstraints) return;
    lastSig = sig;
    if (state) state.athleteConstraints = snap;
    try { emit?.("athlete:constraints", snap); } catch {}
  };
  const init = () => db.run("CREATE TABLE IF NOT EXISTS kineCfg(id TEXT PRIMARY KEY,val TEXT)", [], "kine").catch(() => {});
  const load = async () => {
    const r = await db.query("SELECT val FROM kineCfg WHERE id='main'").catch(() => []);
    if (!alive) return;
    if (r?.[0]?.val) {
      try { cfg.val = { ...DEF, ...JSON.parse(r[0].val) }; } catch {}
    }
    publishConstraints();
  };
  const save = async (p) => {
    if (!alive) return;
    cfg.val = { ...cfg.val, ...p };
    publishConstraints();
    await db.run("INSERT INTO kineCfg(id,val) VALUES('main',?) ON CONFLICT(id) DO UPDATE SET val=excluded.val", [JSON.stringify(cfg.val)], "kine");
  };
  const tog = (k, v) => { const s = new Set(cfg.val[k] || []); s.has(v) ? s.delete(v) : s.add(v); save({ [k]: [...s] }); };
  const sel = (k, a) => select({ value: () => cfg.val[k], onchange: (e) => save({ [k]: e.target.value }) }, ...a.map((v) => option({ value: v }, v)));
  const num = (t, k, mn) => label(t, input({ type: "number", min: mn, value: () => cfg.val[k], onchange: (e) => save({ [k]: Math.max(mn, +e.target.value || mn) }) }));
  const chk = (k, a) => a.map((v) => label(input({ type: "checkbox", checked: () => (cfg.val[k] || []).includes(v), onchange: () => tog(k, v) }), v));
  publishConstraints(true);
  init().then(load);
  cl.push(on("db:changed", load));
  const view = () => section(article({ style: card },
    div({ style: row },
      sel("prog", ["Full Body", "Upper/Lower", "PPL", "Conditioning", "Mobility"]),
      sel("fmt", ["Straight Sets", "Circuits", "AMRAP", "EMOM", "Tabata", "Pyramid"]),
      sel("tone", ["Concise", "Encouraging", "Technical"]),
      num("Min ", "min", 7), num("BW kg ", "bw", 30), num("BPM ", "bpm", 30)),
    div({ style: row }, small("Equip:"), ...chk("eq", ["none", "db", "bb", "band", "bar"]), small("Limits:"), ...chk("lim", ["knee", "back", "shoulder", "wrist"]))));
  const dispose = () => {
    alive = false;
    cl.splice(0).forEach((f) => { try { f(); } catch {} });
    if (state && "athleteConstraints" in state) delete state.athleteConstraints;
    try { emit?.("athlete:constraints", { equipment: [], injuries: [], limitations: [], eq: [], lim: [], updatedAt: Date.now() }); } catch {}
  };
  return { id: "kine-profile", dispose };
};
