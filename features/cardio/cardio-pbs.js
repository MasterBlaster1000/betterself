/**
 * @fileoverview Evaluates running sessions using a sliding-window Haversine split algorithm to compute verified personal bests across 1K, 5K, 10K, HM, and Marathon distances.
 * Automatically reconciles deleted or edited source sessions on cardio:log updates, supports per-PB exclusion/removal with runner-up promotion, and emits cardio:pb-new for newly GPS-verified records.
 * Operates as an air-gapped, zero-import cartridge that cleans up its db:changed subscription on dispose().
 */
export default ({ van, tags, toast, db, state, emit, on }) => {
  const { article, div, table, thead, tbody, tr, th, td, button, b, small } = tags, unsubs = [];
  const now = () => Date.now(), sq = (x) => x * x;
  const fm = (s) => {
    const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
  };
  const PBS = [["1K", 1e3], ["5K", 5e3], ["10K", 1e4], ["HM", 21097.5], ["M", 42195]];
  const BUCKET_DM = Object.fromEntries(PBS);
  const pbs = van.state([]), exclCount = van.state(0), confirmDel = van.state(null);

  const hav = (a, b) => {
    const r = Math.PI / 180;
    return 12742e3 * Math.asin(Math.sqrt(sq(Math.sin((b[0] - a[0]) * r / 2)) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * sq(Math.sin((b[1] - a[1]) * r / 2))));
  };
  const bestSplit = (pts, dm) => {
    if (pts.length < 2) return 0;
    let d = 0, l = 0, best = Infinity; const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      d += hav(pts[i - 1], pts[i]); cum.push(d);
      while (l + 1 < i && cum[i] - cum[l + 1] >= dm) l++;
      if (cum[i] - cum[l] >= dm && pts[i]?.[3] != null && pts[l]?.[3] != null) {
        const dt = (pts[i][3] - pts[l][3]) / 1e3;
        if (dt > 0) best = Math.min(best, dt);
      }
    }
    return best < Infinity && best > 0 ? best : 0;
  };
  const evalSession = (s, dm) => {
    if (!s || s.dist < dm || !(s.dur > 0)) return null;
    let pts = []; try { pts = JSON.parse(s.track || "[]"); } catch {}
    const sp = bestSplit(pts, dm);
    const sec = +(sp || (s.dur * 60 * dm / s.dist)).toFixed(1);
    if (!(sec > 0)) return null;
    return { sid: s.id, sec, ver: sp > 0 ? 1 : 0, pace: +(sec / (dm / 1e3) / 60).toFixed(2) };
  };

  const init = async () => {
    await db.run("CREATE TABLE IF NOT EXISTS cardio_pbs(bucket TEXT PRIMARY KEY,sec REAL,pace REAL,sid TEXT,verified INTEGER,shared INTEGER,ts INTEGER)", [], "cardio:init");
    await db.run("CREATE TABLE IF NOT EXISTS cardio_pb_exclusions(bucket TEXT,sid TEXT,ts INTEGER,PRIMARY KEY(bucket,sid))", [], "cardio:init");
  };
  const load = async () => {
    pbs.val = (await db.query("SELECT * FROM cardio_pbs ORDER BY sec ASC")) || [];
    const ex = (await db.query("SELECT COUNT(*) AS n FROM cardio_pb_exclusions"))?.[0];
    exclCount.val = ex?.n || 0;
    if (confirmDel.val && !pbs.val.some(x => x.bucket === confirmDel.val.bucket)) confirmDel.val = null;
  };

  const scan = async (emitNew, forceFull = false) => {
    const curRows = (await db.query("SELECT * FROM cardio_pbs")) || [];
    const curMap = Object.fromEntries(curRows.map(r => [r.bucket, r]));
    const exclRows = (await db.query("SELECT bucket,sid FROM cardio_pb_exclusions")) || [];
    const excluded = new Set(exclRows.map(e => `${e.bucket}:${e.sid}`));

    let needsFull = forceFull;
    if (!needsFull && curRows.length) {
      try {
        const sids = [...new Set(curRows.map(r => r.sid).filter(Boolean))];
        const srcMap = {};
        if (sids.length) {
          const ph = sids.map(() => "?").join(",");
          const found = (await db.query(`SELECT id,mod,dur,dist,track FROM cardio_sessions WHERE id IN (${ph})`, sids)) || [];
          for (const f of found) srcMap[f.id] = f;
        }
        for (const r of curRows) {
          const dm = BUCKET_DM[r.bucket];
          if (!dm || excluded.has(`${r.bucket}:${r.sid}`)) { needsFull = true; break; }
          if (!r.sid) continue;
          const src = srcMap[r.sid];
          const re = src && src.mod === "running" ? evalSession(src, dm) : null;
          if (!re || Math.abs(re.sec - r.sec) > 0.15) { needsFull = true; break; }
        }
      } catch {
        return load();
      }
    }

    let rows = [];
    try {
      rows = (await db.query(needsFull
        ? "SELECT id,dur,dist,track FROM cardio_sessions WHERE mod='running' ORDER BY ts DESC"
        : "SELECT id,dur,dist,track FROM cardio_sessions WHERE mod='running' ORDER BY ts DESC LIMIT 20")) || [];
    } catch {
      return load();
    }

    const stmts = [], fresh = [], optIn = state?.cardioProf?.val?.pbOptIn ? 1 : 0, ts = now();

    if (needsFull) {
      const best = {};
      for (const s of rows) {
        for (const [bk, dm] of PBS) {
          if (excluded.has(`${bk}:${s.id}`)) continue;
          const ev = evalSession(s, dm);
          if (ev && (!best[bk] || ev.sec < best[bk].sec)) best[bk] = ev;
        }
      }
      for (const [bk] of PBS) {
        const bBest = best[bk], prev = curMap[bk];
        if (bBest) {
          const changed = !prev || Math.abs(prev.sec - bBest.sec) > 0.05 || prev.sid !== bBest.sid || prev.verified !== bBest.ver;
          if (changed) {
            stmts.push(["INSERT OR REPLACE INTO cardio_pbs VALUES(?,?,?,?,?,?,?)", [bk, bBest.sec, bBest.pace, bBest.sid, bBest.ver, optIn, ts]]);
            if (emitNew && bBest.ver && (!prev || bBest.sec < prev.sec)) {
              fresh.push({ sid: bBest.sid, bucket: bk, sec: bBest.sec, pace: bBest.pace, verified: bBest.ver });
            }
          }
        } else if (prev) {
          stmts.push(["DELETE FROM cardio_pbs WHERE bucket=?", [bk]]);
        }
      }
    } else {
      const curSec = Object.fromEntries(curRows.map(r => [r.bucket, r.sec]));
      for (const s of rows) {
        for (const [bk, dm] of PBS) {
          if (excluded.has(`${bk}:${s.id}`)) continue;
          const ev = evalSession(s, dm);
          if (ev && ev.sec < (curSec[bk] ?? Infinity)) {
            curSec[bk] = ev.sec;
            stmts.push(["INSERT OR REPLACE INTO cardio_pbs VALUES(?,?,?,?,?,?,?)", [bk, ev.sec, ev.pace, ev.sid, ev.ver, optIn, ts]]);
            if (emitNew && ev.ver) fresh.push({ sid: ev.sid, bucket: bk, sec: ev.sec, pace: ev.pace, verified: ev.ver });
          }
        }
      }
    }

    if (stmts.length) await db.batch(stmts, "cardio:pb");
    for (const x of fresh) emit("cardio:pb-new", x);
    await load();
  };

  const removePb = async (pb) => {
    if (pb.sid) {
      await db.run("INSERT OR REPLACE INTO cardio_pb_exclusions(bucket,sid,ts) VALUES(?,?,?)", [pb.bucket, pb.sid, now()], "cardio:pb");
    } else {
      await db.run("DELETE FROM cardio_pbs WHERE bucket=?", [pb.bucket], "cardio:pb");
    }
    confirmDel.val = null;
    await scan(false, true);
    const next = pbs.val.find(x => x.bucket === pb.bucket);
    toast?.(next ? `Removed ${pb.bucket} PB — promoted ${fm(next.sec)}` : `Removed ${pb.bucket} PB`, "Personal Bests");
  };

  const clearExclusions = async () => {
    await db.run("DELETE FROM cardio_pb_exclusions", [], "cardio:pb");
    await scan(false, true);
    toast?.("Restored excluded runs and recalculated PBs", "Personal Bests");
  };

  const view = () => article({ style: "display:grid;gap:.45rem" },
    div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.45rem;flex-wrap:wrap" },
      b("Verified Personal Bests"),
      div({ style: "display:flex;gap:.35rem;flex-wrap:wrap" },
        () => exclCount.val > 0
          ? button({ type: "button", onclick: clearExclusions }, `Restore Excluded (${exclCount.val})`)
          : "",
        button({ type: "button", onclick: async () => { await scan(false, true); toast?.("Recalculated personal bests", "Personal Bests"); } }, "Recalculate"))),
    () => {
      const c = confirmDel.val;
      if (!c) return "";
      return div({ style: "border:1px solid #dc2626;padding:.45rem .55rem;border-radius:6px;display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap" },
        small(b(`Remove ${c.bucket} PB (${fm(c.sec)})?`), c.sid ? " This run will be excluded and your next-best run promoted." : " This cannot be undone."),
        div({ style: "display:flex;gap:.35rem" },
          button({ type: "button", style: "background:#dc2626;color:#fff;border:1px solid #dc2626", onclick: () => removePb(c) }, "Remove PB"),
          button({ type: "button", onclick: () => { confirmDel.val = null; } }, "Keep PB")));
    },
    () => pbs.val.length
      ? table(
          thead(tr(th("PB"), th("Time"), th("Pace"), th("Verified"), th(""))),
          tbody(...pbs.val.map(x => tr(
            td(x.bucket),
            td(fm(x.sec)),
            td(`${x.pace} m/km`),
            td(x.verified ? "GPS" : "Est"),
            td(button({ type: "button", style: "color:#dc2626;border:1px solid var(--bd);background:transparent;font-size:.8rem;padding:.15rem .4rem", onclick: () => { confirmDel.val = x; } }, "Remove"))))))
      : small("Log a running session of at least 1 km to compute personal bests."));

  unsubs.push(on("db:changed", (d) => {
    if (d?.tag === "cardio:log") scan(true);
    else if (d?.tag === "cardio:pb") load();
  }));
  init().then(() => scan(false));
  return { id: "cardio-pbs", view, dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
