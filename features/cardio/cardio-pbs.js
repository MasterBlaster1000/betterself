/**
 * @fileoverview Evaluates running sessions using a sliding-window Haversine split algorithm to compute verified personal bests across 1K, 5K, 10K, HM, and Marathon distances.
 * Rejects GPS trackpoints with poor horizontal accuracy (>25m) or impossible speed spikes (>12 m/s) prior to split evaluation.
 * Automatically reconciles deleted or edited source sessions on cardio:log updates, supports per-PB exclusion/removal with runner-up promotion, emits cardio:pb-new for newly GPS-verified records, and optionally emits opt-in challenge:proof payloads when cohort challenges are enabled.
 * Operates as an air-gapped, zero-import cartridge that cleans up its db:changed subscription on dispose().
 */
export default ({ van, tags, toast, db, state, emit, on }) => {
  const { article, div, table, thead, tbody, tr, th, td, button, b, small, label, input } = tags, unsubs = [];
  const now = () => Date.now(), sq = (x) => x * x;
  const fm = (s) => {
    const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
  };
  const PBS = [["1K", 1e3], ["5K", 5e3], ["10K", 1e4], ["HM", 21097.5], ["M", 42195]];
  const BUCKET_DM = Object.fromEntries(PBS);
  const MAX_ACC_M = 25;
  const MAX_SPEED_MPS = 12;
  const UPSERT_PB_SQL = "INSERT INTO cardio_pbs(bucket,sec,pace,sid,verified,shared,ts) VALUES(?,?,?,?,?,?,?) ON CONFLICT(bucket) DO UPDATE SET sec=excluded.sec,pace=excluded.pace,sid=excluded.sid,verified=excluded.verified,shared=excluded.shared,ts=excluded.ts";

  const pbs = van.state([]), exclCount = van.state(0), confirmDel = van.state(null), cohortOptIn = van.state(false);
  let disposed = false;

  const hav = (a, b) => {
    const r = Math.PI / 180;
    return 12742e3 * Math.asin(Math.sqrt(sq(Math.sin((b[0] - a[0]) * r / 2)) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * sq(Math.sin((b[1] - a[1]) * r / 2))));
  };

  const parsePoint = (p) => {
    let lat, lon, acc = null, ts;
    if (Array.isArray(p)) {
      lat = Number(p[0]);
      lon = Number(p[1]);
      const rawAcc = p.length >= 5 ? p[4] : p[2];
      acc = rawAcc == null ? null : Number(rawAcc);
      ts = p[3] == null ? NaN : Number(p[3]);
    } else if (p && typeof p === "object") {
      lat = Number(p.lat ?? p.latitude);
      lon = Number(p.lon ?? p.lng ?? p.longitude);
      const rawAcc = p.acc ?? p.accuracy ?? p.hAcc;
      acc = rawAcc == null ? null : Number(rawAcc);
      const rawTs = p.ts ?? p.t ?? p.time;
      ts = rawTs == null ? NaN : Number(rawTs);
    } else {
      return null;
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !Number.isFinite(ts)) {
      return null;
    }
    return [lat, lon, acc, ts];
  };

  const filterTrack = (rawPts) => {
    if (!Array.isArray(rawPts) || !rawPts.length) return { pts: [], rejected: 0 };
    const accValid = [];
    let rejected = 0;
    for (const raw of rawPts) {
      const p = parsePoint(raw);
      if (!p) { rejected++; continue; }
      if (p[2] != null && (!Number.isFinite(p[2]) || p[2] < 0 || p[2] > MAX_ACC_M)) {
        rejected++;
        continue;
      }
      accValid.push(p);
    }
    if (accValid.length < 2) return { pts: accValid, rejected };

    const clean = [accValid[0]];
    for (let i = 1; i < accValid.length; i++) {
      const prev = clean[clean.length - 1];
      const cur = accValid[i];
      const dt = (cur[3] - prev[3]) / 1e3;
      if (!(dt > 0)) { rejected++; continue; }
      if (hav(prev, cur) / dt > MAX_SPEED_MPS) {
        if (clean.length === 1 && i + 1 < accValid.length) {
          const nxt = accValid[i + 1];
          const ndt = (nxt[3] - cur[3]) / 1e3;
          if (ndt > 0 && hav(cur, nxt) / ndt <= MAX_SPEED_MPS) {
            clean[0] = cur;
            rejected++;
            continue;
          }
        }
        rejected++;
        continue;
      }
      clean.push(cur);
    }
    return { pts: clean, rejected };
  };

  const parseFilteredTrack = (track) => {
    let raw = [];
    try { raw = JSON.parse(track || "[]"); } catch {}
    return filterTrack(raw);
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

  const evalSession = (s, dm, filtered) => {
    if (!s || s.dist < dm || !(s.dur > 0)) return null;
    const clean = filtered || parseFilteredTrack(s.track);
    const sp = bestSplit(clean.pts, dm);
    const sec = +(sp || (s.dur * 60 * dm / s.dist)).toFixed(1);
    if (!(sec > 0)) return null;
    return {
      sid: s.id,
      sec,
      ver: sp > 0 ? 1 : 0,
      pace: +(sec / (dm / 1e3) / 60).toFixed(2),
      validPts: clean.pts.length,
      rejectedPts: clean.rejected
    };
  };

  const extCohortFlag = () => {
    const c = state?.cohortChallenges?.val;
    if (typeof c === "boolean") return c;
    if (c && typeof c === "object" && "enabled" in c) return Boolean(c.enabled);
    const ch = state?.challenges?.val;
    if (ch && typeof ch === "object") {
      if ("cohortEnabled" in ch) return Boolean(ch.cohortEnabled);
      if ("enabled" in ch) return Boolean(ch.enabled);
    }
    const co = state?.cohort?.val;
    if (co && typeof co === "object" && "enabled" in co) return Boolean(co.enabled);
    const prof = state?.cardioProf?.val;
    if (prof && typeof prof === "object" && "cohortChallenges" in prof) return Boolean(prof.cohortChallenges);
    return null;
  };

  const isCohortEnabled = () => {
    const ext = extCohortFlag();
    return ext === null ? cohortOptIn.val : ext;
  };

  const canEmitProof = () => isCohortEnabled() && Boolean(cohortOptIn.val || state?.cardioProf?.val?.pbOptIn);

  const sha256Hex = async (text) => {
    try {
      if (globalThis.crypto?.subtle) {
        const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
        return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, "0")).join("");
      }
    } catch {}
    let h1 = 0x811c9dc5, h2 = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ (c + i), 0x01000193);
    }
    return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
  };

  const emitChallengeProof = async (pb, manual = false) => {
    if (disposed || !pb || !pb.verified || !canEmitProof()) return false;
    const dm = BUCKET_DM[pb.bucket];
    if (!dm) return false;
    const sid = pb.sid || "";
    const existing = (await db.query(
      "SELECT id,digest FROM cardio_pb_proofs WHERE bucket=? AND sid=? AND ABS(sec-?)<0.05 LIMIT 1",
      [pb.bucket, sid, pb.sec]
    ))?.[0];
    if (existing && !manual) return false;
    const proofId = existing?.id || crypto.randomUUID();
    const digest = existing?.digest || await sha256Hex(
      `cardio-pbs|${pb.bucket}|${dm}|${pb.sec}|${sid}|${MAX_ACC_M}|${MAX_SPEED_MPS}`
    );
    const ts = now();
    await db.run(
      "INSERT OR IGNORE INTO cardio_pb_proofs(id,bucket,sid,sec,digest,ts) VALUES(?,?,?,?,?,?)",
      [proofId, pb.bucket, sid, pb.sec, digest, ts],
      "cardio:pb"
    );
    if (disposed) return false;
    const cohortId = state?.cohortChallenges?.val?.cohortId ?? state?.cohort?.val?.id ?? state?.challenges?.val?.cohortId ?? null;
    emit("challenge:proof", {
      id: proofId,
      type: "distance-pb",
      source: "cardio-pbs",
      cohortId,
      bucket: pb.bucket,
      distanceM: dm,
      sec: pb.sec,
      pace: pb.pace,
      sid: pb.sid || null,
      verified: true,
      filters: {
        maxAccM: MAX_ACC_M,
        maxSpeedMps: MAX_SPEED_MPS,
        ...(pb.validPts != null ? { validPts: pb.validPts, rejectedPts: pb.rejectedPts ?? 0 } : {})
      },
      digest,
      ts
    });
    return true;
  };

  const init = async () => {
    await db.run("CREATE TABLE IF NOT EXISTS cardio_pbs(bucket TEXT PRIMARY KEY,sec REAL,pace REAL,sid TEXT,verified INTEGER,shared INTEGER,ts INTEGER)", [], "cardio:init");
    await db.run("CREATE TABLE IF NOT EXISTS cardio_pb_exclusions(bucket TEXT,sid TEXT,ts INTEGER,PRIMARY KEY(bucket,sid))", [], "cardio:init");
    await db.run("CREATE TABLE IF NOT EXISTS cardio_pb_settings(key TEXT PRIMARY KEY,val TEXT,ts INTEGER)", [], "cardio:init");
    await db.run("CREATE TABLE IF NOT EXISTS cardio_pb_proofs(id TEXT PRIMARY KEY,bucket TEXT,sid TEXT,sec REAL,digest TEXT,ts INTEGER,UNIQUE(bucket,sid,sec))", [], "cardio:init");
    const pref = (await db.query("SELECT val FROM cardio_pb_settings WHERE key='cohort_proof_opt_in'"))?.[0];
    if (!disposed) cohortOptIn.val = pref?.val === "1";
  };

  const load = async () => {
    if (disposed) return;
    pbs.val = (await db.query("SELECT * FROM cardio_pbs ORDER BY sec ASC")) || [];
    const ex = (await db.query("SELECT COUNT(*) AS n FROM cardio_pb_exclusions"))?.[0];
    exclCount.val = ex?.n || 0;
    if (confirmDel.val && !pbs.val.some(x => x.bucket === confirmDel.val.bucket)) confirmDel.val = null;
  };

  const toggleCohortOptIn = async (checked) => {
    cohortOptIn.val = Boolean(checked);
    await db.run(
      "INSERT INTO cardio_pb_settings(key,val,ts) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET val=excluded.val,ts=excluded.ts",
      ["cohort_proof_opt_in", checked ? "1" : "0", now()],
      "cardio:pb"
    );
    toast?.(
      checked ? "Opted in to cohort challenge PB proofs" : "Disabled cohort challenge PB proofs",
      "Personal Bests"
    );
  };

  const scan = async (emitNew, forceFull = false) => {
    if (disposed) return;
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
          for (const f of found) srcMap[f.id] = { s: f, clean: parseFilteredTrack(f.track) };
        }
        for (const r of curRows) {
          const dm = BUCKET_DM[r.bucket];
          if (!dm || excluded.has(`${r.bucket}:${r.sid}`)) { needsFull = true; break; }
          if (!r.sid) continue;
          const entry = srcMap[r.sid];
          const re = entry && entry.s.mod === "running" ? evalSession(entry.s, dm, entry.clean) : null;
          if (!re || Math.abs(re.sec - r.sec) > 0.15 || re.ver !== r.verified) { needsFull = true; break; }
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

    const stmts = [], fresh = [], optIn = (state?.cardioProf?.val?.pbOptIn || cohortOptIn.val) ? 1 : 0, ts = now();

    if (needsFull) {
      const best = {};
      for (const s of rows) {
        const clean = parseFilteredTrack(s.track);
        for (const [bk, dm] of PBS) {
          if (excluded.has(`${bk}:${s.id}`)) continue;
          const ev = evalSession(s, dm, clean);
          if (ev && (!best[bk] || ev.sec < best[bk].sec)) best[bk] = ev;
        }
      }
      for (const [bk] of PBS) {
        const bBest = best[bk], prev = curMap[bk];
        if (bBest) {
          const changed = !prev || Math.abs(prev.sec - bBest.sec) > 0.05 || prev.sid !== bBest.sid || prev.verified !== bBest.ver;
          if (changed) {
            stmts.push([UPSERT_PB_SQL, [bk, bBest.sec, bBest.pace, bBest.sid, bBest.ver, optIn, ts]]);
            if (emitNew && bBest.ver && (!prev || bBest.sec < prev.sec)) {
              fresh.push({
                pb: { sid: bBest.sid, bucket: bk, sec: bBest.sec, pace: bBest.pace, verified: bBest.ver },
                meta: { validPts: bBest.validPts, rejectedPts: bBest.rejectedPts }
              });
            }
          }
        } else if (prev) {
          stmts.push(["DELETE FROM cardio_pbs WHERE bucket=?", [bk]]);
        }
      }
    } else {
      const curSec = Object.fromEntries(curRows.map(r => [r.bucket, r.sec]));
      const bestNew = {};
      for (const s of rows) {
        const clean = parseFilteredTrack(s.track);
        for (const [bk, dm] of PBS) {
          if (excluded.has(`${bk}:${s.id}`)) continue;
          const ev = evalSession(s, dm, clean);
          if (ev && ev.sec < (curSec[bk] ?? Infinity)) {
            curSec[bk] = ev.sec;
            bestNew[bk] = ev;
          }
        }
      }
      for (const [bk, ev] of Object.entries(bestNew)) {
        stmts.push([UPSERT_PB_SQL, [bk, ev.sec, ev.pace, ev.sid, ev.ver, optIn, ts]]);
        if (emitNew && ev.ver) {
          fresh.push({
            pb: { sid: ev.sid, bucket: bk, sec: ev.sec, pace: ev.pace, verified: ev.ver },
            meta: { validPts: ev.validPts, rejectedPts: ev.rejectedPts }
          });
        }
      }
    }

    if (stmts.length) await db.batch(stmts, "cardio:pb");
    if (disposed) return;
    for (const { pb, meta } of fresh) {
      emit("cardio:pb-new", pb);
      await emitChallengeProof({ ...pb, ...meta });
    }
    await load();
  };

  const removePb = async (pb) => {
    if (pb.sid) {
      await db.run(
        "INSERT INTO cardio_pb_exclusions(bucket,sid,ts) VALUES(?,?,?) ON CONFLICT(bucket,sid) DO UPDATE SET ts=excluded.ts",
        [pb.bucket, pb.sid, now()],
        "cardio:pb"
      );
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
      div({ style: "display:flex;gap:.35rem;align-items:center;flex-wrap:wrap" },
        () => {
          const ext = extCohortFlag();
          return label({ style: "display:inline-flex;align-items:center;gap:.25rem;font-size:.8rem;cursor:pointer" },
            input({
              type: "checkbox",
              checked: () => cohortOptIn.val,
              disabled: ext === false,
              onchange: (e) => toggleCohortOptIn(e.target.checked)
            }),
            small(ext === false ? "Cohort Proofs (off)" : "Cohort Proofs"));
        },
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
            td(div({ style: "display:flex;gap:.25rem;justify-content:flex-end" },
              x.verified && canEmitProof()
                ? button({
                    type: "button",
                    style: "border:1px solid var(--bd);background:transparent;font-size:.8rem;padding:.15rem .4rem",
                    onclick: async () => {
                      const ok = await emitChallengeProof(x, true);
                      if (ok) toast?.(`Emitted cohort proof for ${x.bucket} PB`, "Personal Bests");
                    }
                  }, "Proof")
                : "",
              button({
                type: "button",
                style: "color:#dc2626;border:1px solid var(--bd);background:transparent;font-size:.8rem;padding:.15rem .4rem",
                onclick: () => { confirmDel.val = x; }
              }, "Remove")))))))
      : small("Log a running session of at least 1 km to compute personal bests."));

  unsubs.push(on("db:changed", (d) => {
    if (d?.tag === "cardio:log") scan(true);
    else if (d?.tag === "cardio:pb") load();
  }));
  init().then(() => scan(false));
  return {
    id: "cardio-pbs",
    view,
    dispose() {
      disposed = true;
      unsubs.splice(0).forEach(u => u?.());
    }
  };
};
