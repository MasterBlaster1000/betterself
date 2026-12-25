/**
 * @fileoverview Computes non-running personal bests across cycling, rowing, swimming, and HIIT sessions including peak power, longest distance, swim pace, and peak TRIMP.
 * Automatically reconciles deleted or edited source sessions on cardio:log changes, supports per-PB exclusion/removal with runner-up promotion, and emits cardio:multi-pb on actual changes.
 * Functions as an independently deletable, zero-import cartridge that unsubscribes its db:changed handler in dispose().
 */
export default ({ van, tags, toast, db, emit, on }) => {
  const { article, div, table, thead, tbody, tr, th, td, button, b, small } = tags, unsubs = [];
  const now = () => Date.now();
  const pbs = van.state([]), exclCount = van.state(0), confirmDel = van.state(null);

  const RULES = [
    ["cycling", "Peak Power", "W", "max", s => s.watts],
    ["cycling", "Longest Ride", "km", "max", s => +(s.dist / 1e3).toFixed(2)],
    ["rowing", "Peak Power", "W", "max", s => s.watts],
    ["rowing", "Longest Row", "km", "max", s => +(s.dist / 1e3).toFixed(2)],
    ["swimming", "Longest Swim", "m", "max", s => Math.round(s.dist)],
    ["swimming", "Best Pace", "min/100m", "min", s => s.dist >= 100 && s.dur > 0 ? +(s.dur / (s.dist / 100)).toFixed(2) : 0],
    ["HIIT", "Peak TRIMP", "TRIMP", "max", s => s.trimp]
  ];
  const RULE_IDS = new Set(RULES.map(([mod, metric]) => `${mod}:${metric}`));

  const init = async () => {
    await db.run("CREATE TABLE IF NOT EXISTS cardio_multi_pbs(id TEXT PRIMARY KEY,mod TEXT,metric TEXT,val REAL,unit TEXT,sid TEXT,ts INTEGER)", [], "cardio:init");
    await db.run("CREATE TABLE IF NOT EXISTS cardio_multi_pb_exclusions(pb_id TEXT,sid TEXT,ts INTEGER,PRIMARY KEY(pb_id,sid))", [], "cardio:init");
  };

  const load = async () => {
    pbs.val = (await db.query("SELECT * FROM cardio_multi_pbs ORDER BY mod,metric")) || [];
    const ex = (await db.query("SELECT COUNT(*) AS n FROM cardio_multi_pb_exclusions"))?.[0];
    exclCount.val = ex?.n || 0;
    if (confirmDel.val && !pbs.val.some(x => x.id === confirmDel.val.id)) confirmDel.val = null;
  };

  const scan = async (emitChanged = true) => {
    let rows = [];
    try {
      rows = (await db.query("SELECT id,mod,dur,dist,watts,trimp FROM cardio_sessions WHERE mod IN ('cycling','rowing','swimming','HIIT') ORDER BY ts DESC")) || [];
    } catch {
      return load();
    }

    const curRows = (await db.query("SELECT * FROM cardio_multi_pbs")) || [];
    const curMap = Object.fromEntries(curRows.map(r => [r.id, r]));
    const exclRows = (await db.query("SELECT pb_id,sid FROM cardio_multi_pb_exclusions")) || [];
    const excluded = new Set(exclRows.map(e => `${e.pb_id}:${e.sid}`));

    const best = {};
    for (const s of rows) {
      for (const [mod, metric, unit, dir, fn] of RULES) {
        if (s.mod !== mod) continue;
        const id = `${mod}:${metric}`;
        if (excluded.has(`${id}:${s.id}`)) continue;
        const v = +fn(s) || 0;
        if (v <= 0) continue;
        if (!best[id] || (dir === "max" ? v > best[id].val : v < best[id].val)) {
          best[id] = { id, mod, metric, val: v, unit, sid: s.id };
        }
      }
    }

    const stmts = [], ts = now();
    for (const id of RULE_IDS) {
      const bBest = best[id], prev = curMap[id];
      if (bBest) {
        const changed = !prev || Math.abs(prev.val - bBest.val) > 1e-6 || prev.sid !== bBest.sid || prev.unit !== bBest.unit;
        if (changed) {
          stmts.push([
            "INSERT INTO cardio_multi_pbs VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET val=excluded.val,unit=excluded.unit,sid=excluded.sid,ts=excluded.ts",
            [bBest.id, bBest.mod, bBest.metric, bBest.val, bBest.unit, bBest.sid, ts]
          ]);
        }
      } else if (prev) {
        stmts.push(["DELETE FROM cardio_multi_pbs WHERE id=?", [id]]);
      }
    }
    for (const prev of curRows) {
      if (!RULE_IDS.has(prev.id)) stmts.push(["DELETE FROM cardio_multi_pbs WHERE id=?", [prev.id]]);
    }

    if (stmts.length) {
      await db.batch(stmts, "cardio:multi-pb");
      if (emitChanged) emit("cardio:multi-pb", Object.values(best));
    }
    await load();
  };

  const removePb = async (pb) => {
    if (pb.sid) {
      await db.run("INSERT OR REPLACE INTO cardio_multi_pb_exclusions(pb_id,sid,ts) VALUES(?,?,?)", [pb.id, pb.sid, now()], "cardio:multi-pb");
    } else {
      await db.run("DELETE FROM cardio_multi_pbs WHERE id=?", [pb.id], "cardio:multi-pb");
    }
    confirmDel.val = null;
    await scan(true);
    const next = pbs.val.find(x => x.id === pb.id);
    toast?.(
      next ? `Removed ${pb.mod} ${pb.metric} — promoted ${next.val} ${next.unit}` : `Removed ${pb.mod} ${pb.metric}`,
      "Multi-Sport PBs"
    );
  };

  const clearExclusions = async () => {
    await db.run("DELETE FROM cardio_multi_pb_exclusions", [], "cardio:multi-pb");
    await scan(true);
    toast?.("Restored excluded sessions and recalculated multi-sport PBs", "Multi-Sport PBs");
  };

  const view = () => article({ style: "display:grid;gap:.45rem" },
    div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.45rem;flex-wrap:wrap" },
      b("Multi-Sport Personal Bests"),
      div({ style: "display:flex;gap:.35rem;flex-wrap:wrap" },
        () => exclCount.val > 0
          ? button({ type: "button", onclick: clearExclusions }, `Restore Excluded (${exclCount.val})`)
          : "",
        button({ type: "button", onclick: async () => { await scan(true); toast?.("Recalculated multi-sport PBs", "Multi-Sport PBs"); } }, "Recalculate"))),
    () => {
      const c = confirmDel.val;
      if (!c) return "";
      return div({ style: "border:1px solid #dc2626;padding:.45rem .55rem;border-radius:6px;display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap" },
        small(b(`Remove ${c.mod} ${c.metric} (${c.val} ${c.unit})?`), c.sid ? " This session will be excluded and your next-best session promoted." : " This cannot be undone."),
        div({ style: "display:flex;gap:.35rem" },
          button({ type: "button", style: "background:#dc2626;color:#fff;border:1px solid #dc2626", onclick: () => removePb(c) }, "Remove PB"),
          button({ type: "button", onclick: () => { confirmDel.val = null; } }, "Keep PB")));
    },
    () => pbs.val.length
      ? table(
          thead(tr(th("Modality"), th("Metric"), th("Best"), th("Updated"), th(""))),
          tbody(...pbs.val.map(x => tr(
            td(x.mod),
            td(x.metric),
            td(`${x.val} ${x.unit}`),
            td(new Date(x.ts).toISOString().slice(0, 10)),
            td(button({ type: "button", style: "color:#dc2626;border:1px solid var(--bd);background:transparent;font-size:.8rem;padding:.15rem .4rem", onclick: () => { confirmDel.val = x; } }, "Remove"))))))
      : small("Log cycling, rowing, swimming, or HIIT sessions to compute PBs."));

  unsubs.push(on("db:changed", d => {
    if (d?.tag === "cardio:log") scan(true);
    else if (d?.tag === "cardio:multi-pb") load();
  }));
  init().then(() => scan(false));
  return { id: "cardio-multi-pbs", view, dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
