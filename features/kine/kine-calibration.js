/**
 * @fileoverview Estimates user strength tier, experience level, and baseline training load from 5-10 RM, bodyweight, or cardio/RPE calibration inputs. Persists calibrated defaults to the SQLite kineCfg table (id='main'), shows toast feedback, and reloads on db:changed events. Operates as a standalone, zero-import cartridge that unsubscribes all event listeners via dispose().
 */
export default (ctx) => {
  const { van, tags, toast, navigate, db, on } = ctx;
  const { section, details, summary, div, select, option, input, button, small } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const DEF = { tier: "Intermediate", exp: "1-2y", load: 40 };
  const cfg = van.state(DEF), cal = van.state({ m: "rm", a: 60, b: 8 });
  const init = () => db.run("CREATE TABLE IF NOT EXISTS kineCfg(id TEXT PRIMARY KEY,val TEXT)", [], "kine").catch(() => {});
  const load = async () => {
    const r = await db.query("SELECT val FROM kineCfg WHERE id='main'").catch(() => []);
    if (r?.[0]?.val) cfg.val = { ...DEF, ...JSON.parse(r[0].val) };
  };
  const runCal = async () => {
    const { m, a, b } = cal.val;
    const rm = m === "rm" ? a * (1 + b / 30) : m === "bw" ? a * 2.5 : Math.max(20, (a * 10) / Math.max(1, b));
    const tier = rm > 95 ? "Advanced" : rm > 55 ? "Intermediate" : "Beginner";
    const exp = tier === "Advanced" ? "3y+" : tier === "Intermediate" ? "1-2y" : "under 6m";
    const next = { ...cfg.val, tier, exp, load: Math.round(rm * 0.72) };
    cfg.val = next;
    await db.run("INSERT INTO kineCfg(id,val) VALUES('main',?) ON CONFLICT(id) DO UPDATE SET val=excluded.val", [JSON.stringify(next)], "kine");
    toast("Seeded " + tier + " (" + next.load + "kg)", "Calibration");
  };
  init().then(load);
  cl.push(on("db:changed", load));
  const view = () => section(
    details({ style: card, open: true }, summary("JIT Strength & Fitness Calibration"),
      div({ style: row },
        select({ onchange: (e) => (cal.val = { ...cal.val, m: e.target.value }) },
          option({ value: "rm" }, "5-10 RM Estimator"), option({ value: "bw" }, "Bodyweight Benchmark"), option({ value: "cardio" }, "Timed Cardio/RPE")),
        input({ type: "number", value: 60, placeholder: "Load/Reps/Min", oninput: (e) => (cal.val = { ...cal.val, a: +e.target.value }) }),
        input({ type: "number", value: 8, placeholder: "Reps/RPE", oninput: (e) => (cal.val = { ...cal.val, b: +e.target.value }) }),
        button({ onclick: runCal }, "Seed Baseline")),
      small(() => "Current: " + cfg.val.tier + " · " + cfg.val.exp + " · " + cfg.val.load + "kg")));
  const dispose = () => cl.splice(0).forEach((f) => { try { f(); } catch {} });
  return { id: "kine-calibration", dispose };
};
