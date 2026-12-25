/**
 * @fileoverview Evaluates recent running sessions using a sliding-window Haversine split algorithm to compute verified personal bests across 1K, 5K, 10K, HM, and Marathon distances.
 * Batch-upserts improved times into SQLite cardio_pbs on cardio:log updates and emits cardio:pb-new events for newly GPS-verified records.
 * Operates as an air-gapped, zero-import cartridge that cleans up its db:changed subscription on dispose().
 */
export default ({ van, tags, db, state, emit, on }) => {
  const { article, table, thead, tbody, tr, th, td, b } = tags, unsubs = [];
  const now = () => Date.now(), sq = (x) => x * x;
  const fm = (s) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
  const PBS = [["1K", 1e3], ["5K", 5e3], ["10K", 1e4], ["HM", 21097.5], ["M", 42195]];
  const pbs = van.state([]);
  const hav = (a, b) => { const r = Math.PI / 180; return 12742e3 * Math.asin(Math.sqrt(sq(Math.sin((b[0] - a[0]) * r / 2)) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * sq(Math.sin((b[1] - a[1]) * r / 2)))); };
  const bestSplit = (pts, dm) => {
    if (pts.length < 2) return 0;
    let d = 0, l = 0, best = Infinity; const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      d += hav(pts[i - 1], pts[i]); cum.push(d);
      while (l + 1 < i && cum[i] - cum[l + 1] >= dm) l++;
      if (cum[i] - cum[l] >= dm) best = Math.min(best, (pts[i][3] - pts[l][3]) / 1e3);
    }
    return best < Infinity && best > 0 ? best : 0;
  };
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_pbs(bucket TEXT PRIMARY KEY,sec REAL,pace REAL,sid TEXT,verified INTEGER,shared INTEGER,ts INTEGER)", [], "cardio:init");
  const load = async () => { pbs.val = (await db.query("SELECT * FROM cardio_pbs ORDER BY sec ASC")) || []; };
  const scan = async (emitNew) => {
    let rows = []; try { rows = (await db.query("SELECT id,dur,dist,track FROM cardio_sessions WHERE mod='running' ORDER BY ts DESC LIMIT 20")) || []; } catch {}
    const cur = Object.fromEntries(((await db.query("SELECT bucket,sec FROM cardio_pbs")) || []).map(r => [r.bucket, r.sec]));
    const stmts = [], fresh = [], optIn = state?.cardioProf?.val?.pbOptIn ? 1 : 0;
    for (const s of rows) {
      let pts = []; try { pts = JSON.parse(s.track || "[]"); } catch {}
      for (const [bk, dm] of PBS) if (s.dist >= dm) {
        const sp = bestSplit(pts, dm), sec = +(sp || (s.dur * 60 * dm / s.dist)).toFixed(1), ver = sp > 0 ? 1 : 0, pace = +(sec / (dm / 1e3) / 60).toFixed(2);
        if (sec > 0 && sec < (cur[bk] ?? Infinity)) {
          cur[bk] = sec;
          stmts.push(["INSERT OR REPLACE INTO cardio_pbs VALUES(?,?,?,?,?,?,?)", [bk, sec, pace, s.id, ver, optIn, now()]]);
          if (emitNew && ver) fresh.push({ sid: s.id, bucket: bk, sec, pace, verified: ver });
        }
      }
    }
    if (stmts.length) await db.batch(stmts, "cardio:pb");
    for (const x of fresh) emit("cardio:pb-new", x);
    await load();
  };
  const view = () => article({ style: "display:grid;gap:.45rem" }, b("Verified Personal Bests"),
    table(thead(tr(th("PB"), th("Time"), th("Pace"), th("Verified"))),
      () => tbody(...pbs.val.map(x => tr(td(x.bucket), td(fm(x.sec)), td(`${x.pace} m/km`), td(x.verified ? "GPS" : "Est"))))));
  unsubs.push(on("db:changed", (d) => { if (d?.tag === "cardio:log") scan(true); else if (d?.tag === "cardio:pb") load(); }));
  init().then(() => scan(false));
  return { id: "cardio-pbs", dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
