/**
 * @fileoverview Bridges native Capacitor wearable SDKs (HealthKit, Health Connect, Wear OS, Garmin, pedometer) and OAuth providers (Google Health, Oura) into local SQLite storage.
 * Upserts priority-resolved daily steps into cardio_steps, overnight HRV/RHR into cardio_readiness, and synced workouts into cardio_sessions, notifying sibling cartridges via db:changed tags.
 * Runs as an independently deletable, zero-import cartridge with toast fallbacks when native or OAuth bridges are unavailable.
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

      const sessStmts = (res?.sessions || []).map(s => [
        "INSERT OR IGNORE INTO cardio_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [s.id || uid(), s.ts || ts, s.mod || "running", +s.dur || 0, +s.dist || 0, +s.elev || 0, +s.avg_hr || 0, +s.max_hr || 0, +s.watts || 0, +s.cad || 0, +s.rpe || 0, +s.trimp || 0, JSON.stringify(s.zMin || [0, 0, 0, 0, 0]), s.splits || "", JSON.stringify(s.pts || []), src]
      ]);
      if (sessStmts.length) {
        await db.batch(sessStmts, "cardio:log");
        parts.push(`${sessStmts.length} workout${sessStmts.length > 1 ? "s" : ""}`);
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
