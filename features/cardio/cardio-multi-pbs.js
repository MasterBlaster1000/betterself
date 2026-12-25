/**
 * @fileoverview Computes non-running personal bests across cycling, rowing, swimming, and HIIT sessions including peak power, longest distance, swim pace, and peak TRIMP.
 * Scans SQLite cardio_sessions on cardio:log changes, batch-upserts records into cardio_multi_pbs, and emits cardio:multi-pb notifications.
 * Functions as an independently deletable, zero-import cartridge that unsubscribes its db:changed handler in dispose().
 */
export default ({ van, tags, db, emit, on }) => {
  const { article, table, thead, tbody, tr, th, td, b, small } = tags, unsubs = [];
  const pbs = van.state([]);
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_multi_pbs(id TEXT PRIMARY KEY,mod TEXT,metric TEXT,val REAL,unit TEXT,sid TEXT,ts INTEGER)", [], "cardio:init");
  const load = async () => { pbs.val = (await db.query("SELECT * FROM cardio_multi_pbs ORDER BY mod,metric")) || []; };
  const RULES = [
    ["cycling", "Peak Power", "W", "max", s => s.watts],
    ["cycling", "Longest Ride", "km", "max", s => +(s.dist / 1e3).toFixed(2)],
    ["rowing", "Peak Power", "W", "max", s => s.watts],
    ["rowing", "Longest Row", "km", "max", s => +(s.dist / 1e3).toFixed(2)],
    ["swimming", "Longest Swim", "m", "max", s => Math.round(s.dist)],
    ["swimming", "Best Pace", "min/100m", "min", s => s.dist >= 100 && s.dur > 0 ? +(s.dur / (s.dist / 100)).toFixed(2) : 0],
    ["HIIT", "Peak TRIMP", "TRIMP", "max", s => s.trimp]
  ];
  const scan = async () => {
    let rows = []; try { rows = (await db.query("SELECT id,mod,dur,dist,watts,trimp FROM cardio_sessions ORDER BY ts DESC LIMIT 200")) || []; } catch {}
    const best = {};
    for (const s of rows) for (const [mod, metric, unit, dir, fn] of RULES) {
      if (s.mod !== mod) continue;
      const v = +fn(s) || 0, id = `${mod}:${metric}`;
      if (v <= 0) continue;
      if (!best[id] || (dir === "max" ? v > best[id].val : v < best[id].val)) best[id] = { id, mod, metric, val: v, unit, sid: s.id };
    }
    const stmts = Object.values(best).map(x => [
      "INSERT INTO cardio_multi_pbs VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET val=excluded.val,sid=excluded.sid,ts=excluded.ts",
      [x.id, x.mod, x.metric, x.val, x.unit, x.sid, Date.now()]
    ]);
    if (stmts.length) { await db.batch(stmts, "cardio:multi-pb"); emit("cardio:multi-pb", Object.values(best)); }
    await load();
  };
  const view = () => article({ style: "display:grid;gap:.45rem" }, b("Multi-Sport Personal Bests"),
    () => pbs.val.length ? table(thead(tr(th("Modality"), th("Metric"), th("Best"), th("Updated"))),
      tbody(...pbs.val.map(x => tr(td(x.mod), td(x.metric), td(`${x.val} ${x.unit}`), td(new Date(x.ts).toISOString().slice(0, 10)))))) : small("Log cycling, rowing, swimming, or HIIT sessions to compute PBs."));
  unsubs.push(on("db:changed", d => { if (d?.tag === "cardio:log") scan(); else if (d?.tag === "cardio:multi-pb") load(); }));
  init().then(scan);
  return { id: "cardio-multi-pbs", dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
