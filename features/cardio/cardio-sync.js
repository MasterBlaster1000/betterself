/**
 * @fileoverview Bridges native Capacitor wearable SDKs (HealthKit, Health Connect, Wear OS, Garmin, pedometer) and OAuth providers (Google Health, Oura) into local SQLite storage.
 * Upserts priority-resolved daily steps into cardio_steps and inserts synced workouts into cardio_sessions, notifying sibling cartridges via db:changed tags.
 * Runs as an independently deletable, zero-import cartridge with toast fallbacks when native or OAuth bridges are unavailable.
 */
export default ({ tags, toast, db, native }) => {
  const { article, div, button, b } = tags;
  const uid = () => crypto.randomUUID(), now = () => Date.now(), day = () => new Date().toISOString().slice(0, 10);
  const isCap = !!globalThis.Capacitor?.isNativePlatform?.();
  const PRIO = { healthkit: 4, healthconnect: 4, pedometer: 3, google_health: 2, garmin: 2, oura: 2, manual: 1 };
  const init = () => db.batch([
    ["CREATE TABLE IF NOT EXISTS cardio_steps(day TEXT PRIMARY KEY,steps INTEGER,src TEXT,prio INTEGER,ts INTEGER)", []],
    ["CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", []]
  ], "cardio:init");
  const bridges = {
    healthconnect: () => native.healthConnect.sync({ rw: true }),
    healthkit: () => native.healthKit.sync({ rw: true }),
    google_health: () => native.oauth.sync({ provider: "google_health" }),
    garmin: () => native.garmin.sync({ trainingApi: true, connectIQ: true }),
    oura: () => native.oauth.sync({ provider: "oura" }),
    wearos: () => native.wearOS.sync({ healthServices: true, dataLayer: true, intervalHaptics: true }),
    pedometer: () => native.pedometer.getSteps({ day: day() })
  };
  const sync = async (src) => {
    try {
      const res = await bridges[src]?.();
      if (res?.steps != null) await db.run("INSERT INTO cardio_steps VALUES(?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET steps=excluded.steps,src=excluded.src,prio=excluded.prio,ts=excluded.ts WHERE excluded.prio>=cardio_steps.prio", [day(), Math.max(0, +res.steps || 0), src, PRIO[src] || 1, now()], "cardio:steps");
      for (const s of res?.sessions || []) await db.run("INSERT OR IGNORE INTO cardio_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [s.id || uid(), s.ts || now(), s.mod || "running", +s.dur || 0, +s.dist || 0, +s.elev || 0, +s.avg_hr || 0, +s.max_hr || 0, +s.watts || 0, +s.cad || 0, +s.rpe || 0, +s.trimp || 0, JSON.stringify(s.zMin || [0, 0, 0, 0, 0]), s.splits || "", JSON.stringify(s.pts || []), src], "cardio:log");
      toast(`Synced ${src}`, "Sync");
    } catch { toast(src === "pedometer" && !isCap ? "Pure web: use manual steps or cloud sync" : `${src} bridge requires native Capacitor / OAuth`, "Sync"); }
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem" },
    b("Wearable & Cloud Sync"),
    div({ style: "display:flex;gap:.3rem;flex-wrap:wrap" }, ...Object.keys(bridges).map(s => button({ type: "button", onclick: () => sync(s) }, s))));
  init();
  return { id: "cardio-sync", dispose() {} };
};
