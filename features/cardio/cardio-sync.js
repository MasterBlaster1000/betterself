/**
- @fileoverview Bridges native Capacitor wearable SDKs (HealthKit, Health Connect, Wear OS, Garmin, pedometer) and OAuth providers (Google Health, Oura) into local SQLite storage.
- Upserts priority-resolved daily steps into cardio_steps, overnight HRV/RHR into cardio_readiness, and deduplicated/telemetry-merged workouts into cardio_sessions, notifying sibling cartridges via db:changed tags.
- Runs as an independently deletable, zero-import cartridge with toast fallbacks when native or OAuth bridges are unavailable.
 */
export default ({ tags, toast, db, native }) => {
  const { article, div, button, b } = tags;
  const uid = () => crypto.randomUUID(), now = () => Date.now();
  const dayKey = (ts = now()) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const isCap = !!globalThis.Capacitor?.isNativePlatform?.();
  const STEP_PRIO = { healthkit: 4, healthconnect: 4, pedometer: 3, google_health: 2, garmin: 2, oura: 2, wearos: 3, manual: 1 };
  const HRV_PRIO = { oura: 5, garmin: 5, healthkit: 4, healthconnect: 4, wearos: 3, google_health: 2, ble_manual: 1 };
  const SESS_PRIO = { garmin: 5, gps_live: 5, ble_live: 4, healthkit: 4, healthconnect: 4, wearos: 4, oura: 3, google_health: 3, file_import: 3, timer_live: 2, manual: 1 };

  const normMod = (m = "") => {
    const s = String(m).toLowerCase();
    if (/run|jog|trail|treadmill/.test(s)) return "running";
    if (/cycl|bik|ride|spin/.test(s)) return "cycling";
    if (/row|erg/.test(s)) return "rowing";
    if (/swim/.test(s)) return "swimming";
    if (/ellip|cross/.test(s)) return "elliptical";
    if (/hiit|interval|circuit/.test(s)) return "HIIT";
    if (/walk|hike/.test(s)) return "walking";
    return s || "other";
  };
  const jArr = (v) => { if (Array.isArray(v)) return v; try { const a = JSON.parse(v || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };

  const isDupSession = (a, b) => {
    if (a.id && b.id && a.id === b.id) return true;
    const mA = normMod(a.mod), mB = normMod(b.mod);
    if (mA !== mB && mA !== "other" && mB !== "other") return false;
    const durA = Math.max(1, +a.dur || 0), durB = Math.max(1, +b.dur || 0);
    const durTol = Math.max(3, 0.25 * Math.max(durA, durB));
    const tsA = +a.ts || 0, tsB = +b.ts || 0;
    const msA = durA * 6e4, msB = durB * 6e4;
    const closeStart = Math.abs(tsA - tsB) <= 5 * 6e4;
    const startVsEnd = Math.abs((tsA - msA) - tsB) <= 5 * 6e4 || Math.abs(tsA - (tsB - msB)) <= 5 * 6e4;
    const ov = Math.min(tsA + msA, tsB + msB) - Math.max(tsA, tsB);
    const strongOverlap = ov >= 0.6 * Math.min(msA, msB);
    if (!(strongOverlap || ((closeStart || startVsEnd) && Math.abs(durA - durB) <= durTol))) return false;
    const dA = +a.dist || 0, dB = +b.dist || 0;
    if (dA > 0 && dB > 0) {
      const diff = Math.abs(dA - dB);
      if (diff > 500 && diff / Math.max(dA, dB) > 0.35) return false;
    }
    return true;
  };

  const buildMergeStmt = (ex, inc, src) => {
    const pEx = SESS_PRIO[ex.src] || 1, pInc = SESS_PRIO[src] || 1;
    const pick = (a, b) => (b > 0 && (a <= 0 || pInc > pEx)) ? b : a;
    const exPts = jArr(ex.track), incPts = jArr(inc.pts);
    const exZ = jArr(ex.zones), incZ = jArr(inc.zMin);
    const hasZ = (z) => z.some(v => +v > 0);
    const next = {
      mod: ex.mod && normMod(ex.mod) !== "other" ? ex.mod : (inc.mod || ex.mod || "running"),
      dur: pick(+ex.dur || 0, +inc.dur || 0),
      dist: pick(+ex.dist || 0, +inc.dist || 0),
      elev: pick(+ex.elev || 0, +inc.elev || 0),
      avg_hr: pick(+ex.avg_hr || 0, +inc.avg_hr || 0),
      max_hr: pick(+ex.max_hr || 0, +inc.max_hr || 0),
      watts: pick(+ex.watts || 0, +inc.watts || 0),
      cad: pick(+ex.cad || 0, +inc.cad || 0),
      rpe: (+ex.rpe || 0) > 0 ? +ex.rpe : (+inc.rpe || 0),
      trimp: pick(+ex.trimp || 0, +inc.trimp || 0),
      zones: JSON.stringify(hasZ(exZ) && (pEx >= pInc || !hasZ(incZ)) ? exZ : (hasZ(incZ) ? incZ : (exZ.length ? exZ : [0, 0, 0, 0, 0]))),
      splits: ex.splits || inc.splits || "",
      track: JSON.stringify(incPts.length > exPts.length ? incPts : exPts)
    };
    const changed = ["mod", "dur", "dist", "elev", "avg_hr", "max_hr", "watts", "cad", "rpe", "trimp", "zones", "splits", "track"]
      .some(k => String(next[k]) !== String(ex[k] ?? ""));
    if (!changed) return null;
    Object.assign(ex, next);
    return [
      "UPDATE cardio_sessions SET mod=?,dur=?,dist=?,elev=?,avg_hr=?,max_hr=?,watts=?,cad=?,rpe=?,trimp=?,zones=?,splits=?,track=? WHERE id=?",
      [next.mod, next.dur, next.dist, next.elev, next.avg_hr, next.max_hr, next.watts, next.cad, next.rpe, next.trimp, next.zones, next.splits, next.track, ex.id]
    ];
  };

  const init = async () => {
    await db.batch([
      ["CREATE TABLE IF NOT EXISTS cardio_steps(day TEXT PRIMARY KEY,steps INTEGER,src TEXT,prio INTEGER,ts INTEGER)", []],
      ["CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", []],
      ["CREATE TABLE IF NOT EXISTS cardio_readiness(day TEXT PRIMARY KEY,rmssd REAL,goal_min INTEGER,acwr REAL,ts INTEGER,rhr REAL,hrv_src TEXT,hrv_prio INTEGER,feel INTEGER,flags TEXT)", []]
    ], "cardio:init");
    for (const col of ["rhr REAL", "hrv_src TEXT", "hrv_prio INTEGER", "feel INTEGER", "flags TEXT"]) {
      try { await db.run(`ALTER TABLE cardio_readiness ADD COLUMN ${col}`, [], "cardio:init"); } catch {}
    }
  };

  const bridges = {
    healthconnect: () => native.healthConnect.sync({ rw: true, hrv: true, rhr: true }),
    healthkit: () => native.healthKit.sync({ rw: true, hrv: true, rhr: true }),
    google_health: () => native.oauth.sync({ provider: "google_health", hrv: true, rhr: true }),
    garmin: () => native.garmin.sync({ trainingApi: true, connectIQ: true, hrv: true, rhr: true }),
    oura: () => native.oauth.sync({ provider: "oura", hrv: true, rhr: true }),
    wearos: () => native.wearOS.sync({ healthServices: true, dataLayer: true, intervalHaptics: true, hrv: true, rhr: true }),
    pedometer: () => native.pedometer.getSteps({ day: dayKey() })
  };

  const upsertReadinessSql =
    "INSERT INTO cardio_readiness(day,rmssd,rhr,hrv_src,hrv_prio,ts) VALUES(?,?,?,?,?,?) " +
    "ON CONFLICT(day) DO UPDATE SET " +
    "rmssd=CASE WHEN excluded.rmssd>0 AND excluded.hrv_prio>=COALESCE(cardio_readiness.hrv_prio,0) THEN excluded.rmssd ELSE cardio_readiness.rmssd END," +
    "rhr=CASE WHEN excluded.rhr>0 AND excluded.hrv_prio>=COALESCE(cardio_readiness.hrv_prio,0) THEN excluded.rhr ELSE cardio_readiness.rhr END," +
    "hrv_src=CASE WHEN excluded.hrv_prio>=COALESCE(cardio_readiness.hrv_prio,0) THEN excluded.hrv_src ELSE cardio_readiness.hrv_src END," +
    "hrv_prio=MAX(COALESCE(cardio_readiness.hrv_prio,0),excluded.hrv_prio)," +
    "ts=excluded.ts";

  const sync = async (src) => {
    try {
      const res = await bridges[src]?.();
      const ts = now(), today = dayKey(ts), parts = [];

      if (res?.steps != null) {
        await db.run(
          "INSERT INTO cardio_steps VALUES(?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET steps=excluded.steps,src=excluded.src,prio=excluded.prio,ts=excluded.ts WHERE excluded.prio>=cardio_steps.prio",
          [today, Math.max(0, +res.steps || 0), src, STEP_PRIO[src] || 1, ts],
          "cardio:steps"
        );
        parts.push("steps");
      }

      const incoming = Array.isArray(res?.sessions) ? res.sessions : [];
      if (incoming.length) {
        const tss = incoming.map(s => +s.ts || ts);
        const minTs = Math.min(...tss) - 6 * 36e5, maxTs = Math.max(...tss) + 6 * 36e5;
        const existing = (await db.query("SELECT * FROM cardio_sessions WHERE ts BETWEEN ? AND ?", [minTs, maxTs])) || [];
        const sessStmts = [];
        let added = 0, merged = 0, skipped = 0;

        for (const s of incoming) {
          const cand = {
            id: s.id || uid(), ts: +s.ts || ts, mod: normMod(s.mod || "running"),
            dur: +s.dur || 0, dist: +s.dist || 0, elev: +s.elev || 0,
            avg_hr: +s.avg_hr || 0, max_hr: +s.max_hr || 0, watts: +s.watts || 0, cad: +s.cad || 0,
            rpe: +s.rpe || 0, trimp: +s.trimp || 0,
            zones: JSON.stringify(s.zMin || [0, 0, 0, 0, 0]), splits: s.splits || "", track: JSON.stringify(s.pts || []), src
          };
          const dup = existing.find(ex => isDupSession(ex, cand));
          if (dup) {
            const upd = buildMergeStmt(dup, s, src);
            if (upd) { sessStmts.push(upd); merged++; }
            else skipped++;
            continue;
          }
          existing.push(cand);
          sessStmts.push([
            "INSERT OR IGNORE INTO cardio_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [cand.id, cand.ts, cand.mod, cand.dur, cand.dist, cand.elev, cand.avg_hr, cand.max_hr, cand.watts, cand.cad, cand.rpe, cand.trimp, cand.zones, cand.splits, cand.track, src]
          ]);
          added++;
        }
        if (sessStmts.length) await db.batch(sessStmts, "cardio:log");
        if (added) parts.push(`${added} new`);
        if (merged) parts.push(`${merged} merged`);
        if (skipped) parts.push(`${skipped} dup skipped`);
      }

      const nights = [
        ...(Array.isArray(res?.readiness) ? res.readiness : []),
        ...(Array.isArray(res?.nights) ? res.nights : []),
        ...(res?.rmssd != null || res?.hrv != null || res?.rhr != null ? [{ day: res.day || today, rmssd: res.rmssd ?? res.hrv, rhr: res.rhr, ts }] : [])
      ];
      const hrvPrio = HRV_PRIO[src] || 1;
      const rStmts = [];
      for (const n of nights) {
        const rmssd = +(n.rmssd ?? n.hrv) || 0;
        const rhr = +(n.rhr ?? n.restingHr) || 0;
        const validRmssd = rmssd > 5 && rmssd < 300 ? +rmssd.toFixed(1) : 0;
        const validRhr = rhr > 30 && rhr < 110 ? Math.round(rhr) : 0;
        if (!validRmssd && !validRhr) continue;
        const d = typeof n.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(n.day) ? n.day : dayKey(n.ts || ts);
        rStmts.push([upsertReadinessSql, [d, validRmssd, validRhr, src, hrvPrio, n.ts || ts]]);
      }
      if (rStmts.length) {
        await db.batch(rStmts, "cardio:readiness");
        parts.push("overnight HRV/RHR");
      }

      toast(`Synced ${src}${parts.length ? ` (${parts.join(", ")})` : ""}`, "Sync");
    } catch {
      toast(src === "pedometer" && !isCap ? "Pure web: use manual steps or cloud sync" : `${src} bridge requires native Capacitor / OAuth`, "Sync");
    }
  };

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem" },
    b("Wearable & Cloud Sync"),
    div({ style: "display:flex;gap:.3rem;flex-wrap:wrap" }, ...Object.keys(bridges).map(s => button({ type: "button", onclick: () => sync(s) }, s))));

  init();
  return { id: "cardio-sync", view, dispose() {} };
};
