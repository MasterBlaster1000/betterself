/**
 * @fileoverview Bridges native Capacitor wearable SDKs (HealthKit, Health Connect, Wear OS, Garmin, pedometer) and OAuth providers (Google Health, Oura) into local SQLite storage in a single unified pass.
 * Upserts priority-resolved daily steps into cardio_steps, overnight HRV (RMSSD and isolated HealthKit SDNN) into hrv_logs, overnight RHR/RMSSD into cardio_readiness, sleep sessions/efficiency into sleep_logs + state.wearableSleep, and deduplicated/telemetry-merged workouts into cardio_sessions.
 * Performs Day-1 30-to-60-day historical backfill on initial provider connection to eliminate cold-start lockouts in hrv-readiness, cardio-load, sleep-scs, and load-analytics, emitting wearable:sync, biometrics:daily, and training:load events.
 */
export default ({ van, tags, toast, db, native, state, emit, on }) => {
  const { article, div, button, b, span, select, option } = tags;
  const uid = () => crypto.randomUUID(), now = () => Date.now();
  const DAY_MS = 864e5;
  const dayKey = (ts = now()) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const validDay = (v, fallbackTs = now()) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : dayKey(fallbackTs));
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const isCap = !!globalThis.Capacitor?.isNativePlatform?.();

  const STEP_PRIO = { healthkit: 4, healthconnect: 4, pedometer: 3, wearos: 3, google_health: 2, garmin: 2, oura: 2, manual: 1 };
  const HRV_PRIO = { oura: 5, garmin: 5, healthkit: 4, healthconnect: 4, wearos: 3, google_health: 2, ble_manual: 1 };
  const SLEEP_PRIO = { oura: 5, garmin: 5, healthkit: 4, healthconnect: 4, wearos: 3, google_health: 2, manual: 1 };
  const SESS_PRIO = { garmin: 5, gps_live: 5, ble_live: 4, healthkit: 4, healthconnect: 4, wearos: 4, oura: 3, google_health: 3, file_import: 3, timer_live: 2, manual: 1 };
  const BACKFILL_MIN = 30, BACKFILL_MAX = 60, MAX_PAGES = 10;

  let disposed = false;
  const unsubs = [];
  const inFlight = new Set();
  const syncMeta = van?.state ? van.state({}) : { val: {} };
  const busyMap = van?.state ? van.state({}) : { val: {} };
  const backfillWindow = van?.state ? van.state(60) : { val: 60 };
  const lastSummary = van?.state ? van.state("") : { val: "" };

  const setSharedState = (key, value) => {
    if (!state || disposed) return;
    const cur = state[key];
    if (cur && typeof cur === "object" && "val" in cur) cur.val = value;
    else state[key] = value;
  };

  const normMod = (m = "") => {
    const s = String(m).toLowerCase();
    if (/run|jog|trail|treadmill/.test(s)) return "running";
    if (/cycl|bik|ride|spin/.test(s)) return "cycling";
    if (/row|erg/.test(s)) return "rowing";
    if (/swim/.test(s)) return "swimming";
    if (/ellip|cross/.test(s)) return "elliptical";
    if (/hiit|interval|circuit/.test(s)) return "HIIT";
    if (/walk|hike/.test(s)) return "walking";
    if (/strength|lift|weight|resist/.test(s)) return "strength";
    return s || "other";
  };

  const jArr = (v) => {
    if (Array.isArray(v)) return v;
    try { const a = JSON.parse(v || "[]"); return Array.isArray(a) ? a : []; } catch { return []; }
  };

  const estTrimp = (dur, avgHr, rpe) => {
    const d = +dur || 0;
    if (d <= 0) return 0;
    const hr = +avgHr || 0;
    if (hr > 60 && hr < 230) {
      const hrr = clamp((hr - 60) / 130, 0.15, 1);
      return +(d * hrr * 0.64 * Math.exp(1.92 * hrr)).toFixed(1);
    }
    const r = +rpe || 0;
    if (r > 0) return +(d * r).toFixed(1);
    return +d.toFixed(1);
  };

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
    const exPts = jArr(ex.track), incPts = jArr(inc.pts || inc.track);
    const exZ = jArr(ex.zones), incZ = jArr(inc.zMin || inc.zones);
    const hasZ = (z) => z.some(v => +v > 0);
    const nextDur = pick(+ex.dur || 0, +inc.dur || 0);
    const nextAvgHr = pick(+ex.avg_hr || 0, +inc.avg_hr || 0);
    const nextRpe = (+ex.rpe || 0) > 0 ? +ex.rpe : (+inc.rpe || 0);
    const nextTrimp = pick(+ex.trimp || 0, +inc.trimp || 0) || estTrimp(nextDur, nextAvgHr, nextRpe);
    const next = {
      mod: ex.mod && normMod(ex.mod) !== "other" ? ex.mod : (inc.mod || ex.mod || "running"),
      dur: nextDur,
      dist: pick(+ex.dist || 0, +inc.dist || 0),
      elev: pick(+ex.elev || 0, +inc.elev || 0),
      avg_hr: nextAvgHr,
      max_hr: pick(+ex.max_hr || 0, +inc.max_hr || 0),
      watts: pick(+ex.watts || 0, +inc.watts || 0),
      cad: pick(+ex.cad || 0, +inc.cad || 0),
      rpe: nextRpe,
      trimp: nextTrimp,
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

  const normWorkout = (s, fallbackTs) => {
    const durMin = +(s.dur ?? s.dur_min ?? s.durationMin ?? (s.durationSec ? +s.durationSec / 60 : 0) ?? (s.duration_sec ? +s.duration_sec / 60 : 0)) || 0;
    const avgHr = +(s.avg_hr ?? s.avgHr ?? s.averageHeartRate) || 0;
    const maxHr = +(s.max_hr ?? s.maxHr ?? s.maxHeartRate) || 0;
    const rpe = +(s.rpe ?? s.sRpe) || 0;
    const rawTrimp = +(s.trimp ?? s.load ?? s.trainingLoad) || 0;
    return {
      id: s.id || s.externalId || uid(),
      ts: +(s.ts ?? s.startTs ?? s.start_ts ?? s.startTime) || fallbackTs,
      mod: normMod(s.mod ?? s.type ?? s.sport ?? s.activityType ?? "running"),
      dur: +durMin.toFixed(2),
      dist: +(s.dist ?? s.distance ?? s.distanceMeters) || 0,
      elev: +(s.elev ?? s.elevationGain ?? s.elevGain) || 0,
      avg_hr: avgHr,
      max_hr: maxHr,
      watts: +(s.watts ?? s.avgWatts ?? s.avgPower) || 0,
      cad: +(s.cad ?? s.cadence ?? s.avgCadence) || 0,
      rpe,
      trimp: rawTrimp > 0 ? +rawTrimp.toFixed(1) : estTrimp(durMin, avgHr, rpe),
      zMin: jArr(s.zMin ?? s.zones ?? [0, 0, 0, 0, 0]),
      splits: typeof s.splits === "string" ? s.splits : (s.splits ? JSON.stringify(s.splits) : ""),
      pts: jArr(s.pts ?? s.track ?? [])
    };
  };

  const extractHrv = (rec, src) => {
    const rawRmssd = +(rec.rmssd ?? rec.hrv_rmssd ?? rec.overnight_rmssd) || 0;
    const rawSdnn = +(rec.sdnn ?? rec.hrv_sdnn ?? rec.hk_sdnn) || 0;
    const rawGen = +(rec.hrv ?? rec.overnight_hrv ?? rec.hrvMs ?? rec.val) || 0;
    const metricTag = String(rec.metric ?? rec.hrv_metric ?? rec.hrvType ?? "").toLowerCase();
    let rmssd = 0, sdnn = 0;

    if (src === "healthkit") {
      // Isolate HealthKit SDNN so it never contaminates RMSSD readiness baselines
      if (rawSdnn > 0) sdnn = rawSdnn;
      if (rawRmssd > 0) rmssd = rawRmssd;
      if (rawGen > 0) {
        if (metricTag === "rmssd" && !rmssd) rmssd = rawGen;
        else if (!sdnn) sdnn = rawGen;
      }
    } else {
      if (metricTag === "sdnn") {
        sdnn = rawSdnn || rawGen;
        rmssd = rawRmssd;
      } else {
        rmssd = rawRmssd || rawGen;
        sdnn = rawSdnn;
      }
    }

    const validRmssd = rmssd > 5 && rmssd < 300 ? +rmssd.toFixed(1) : 0;
    const validSdnn = sdnn > 5 && sdnn < 300 ? +sdnn.toFixed(1) : 0;
    const rawRhr = +(rec.rhr ?? rec.restingHr ?? rec.resting_hr ?? rec.overnight_rhr) || 0;
    const validRhr = rawRhr > 30 && rawRhr < 110 ? Math.round(rawRhr) : 0;
    return { rmssd: validRmssd, sdnn: validSdnn, rhr: validRhr };
  };

  const normSleep = (s, src, fallbackTs) => {
    if (!s || typeof s !== "object") return null;
    const startTs = +(s.start_ts ?? s.startTs ?? s.bedtime ?? s.bedtimeTs ?? s.start) || 0;
    const endTs = +(s.end_ts ?? s.endTs ?? s.wakeTs ?? s.wake_ts ?? s.end) || 0;
    const recTs = +(s.ts ?? endTs ?? startTs) || fallbackTs;
    const d = validDay(s.day ?? s.date, endTs || recTs);
    const deep = +(s.deep_min ?? s.deepMin ?? (s.deepSec ? +s.deepSec / 60 : 0)) || 0;
    const rem = +(s.rem_min ?? s.remMin ?? (s.remSec ? +s.remSec / 60 : 0)) || 0;
    const light = +(s.light_min ?? s.lightMin ?? (s.lightSec ? +s.lightSec / 60 : 0)) || 0;
    const awake = +(s.awake_min ?? s.awakeMin ?? (s.awakeSec ? +s.awakeSec / 60 : 0)) || 0;
    const latency = +(s.latency_min ?? s.latencyMin ?? (s.latencySec ? +s.latencySec / 60 : 0)) || 0;
    const waso = +(s.waso_min ?? s.wasoMin ?? awake) || 0;
    let durMin = +(s.dur_min ?? s.durationMin ?? s.tst ?? s.asleepMin ?? (s.durationSec ? +s.durationSec / 60 : 0) ?? (s.durHr ? +s.durHr * 60 : 0)) || 0;
    if (durMin <= 0 && (deep + rem + light) > 0) durMin = deep + rem + light;
    let inBedMin = +(s.in_bed_min ?? s.inBedMin ?? s.tib ?? (s.inBedSec ? +s.inBedSec / 60 : 0) ?? (startTs > 0 && endTs > startTs ? (endTs - startTs) / 6e4 : 0)) || 0;
    if (inBedMin < durMin && durMin > 0) inBedMin = durMin + awake + latency;
    let rawEff = +(s.eff ?? s.efficiency ?? s.sleepEfficiency) || 0;
    if (rawEff > 0 && rawEff <= 1) rawEff *= 100;
    const eff = rawEff > 0 && rawEff <= 100
      ? +rawEff.toFixed(1)
      : (durMin > 0 && inBedMin > 0 ? +clamp((durMin / inBedMin) * 100, 1, 100).toFixed(1) : 0);
    const score = +(s.score ?? s.sleepScore) || 0;
    if (durMin <= 0 && inBedMin <= 0 && eff <= 0) return null;
    const bio = extractHrv(s, src);
    return {
      id: s.id || uid(),
      day: d,
      start_ts: startTs || (endTs && inBedMin ? Math.round(endTs - inBedMin * 6e4) : 0),
      end_ts: endTs || (startTs && inBedMin ? Math.round(startTs + inBedMin * 6e4) : recTs),
      dur_min: +durMin.toFixed(1),
      in_bed_min: +inBedMin.toFixed(1),
      eff,
      deep_min: +deep.toFixed(1),
      rem_min: +rem.toFixed(1),
      light_min: +light.toFixed(1),
      awake_min: +awake.toFixed(1),
      latency_min: +latency.toFixed(1),
      waso_min: +waso.toFixed(1),
      score: score > 0 ? +clamp(score, 0, 100).toFixed(1) : 0,
      rhr: bio.rhr,
      hrv: bio.rmssd || bio.sdnn || 0,
      _bio: bio,
      src,
      prio: SLEEP_PRIO[src] || 1,
      ts: recTs
    };
  };

  const hydrateSleepState = async (src = null, syncedAt = now()) => {
    if (disposed) return null;
    const rows = (await db.query(
      "SELECT id,day,start_ts,end_ts,dur_min,in_bed_min,eff,deep_min,rem_min,light_min,awake_min,latency_min,waso_min,score,rhr,hrv,src,prio,ts FROM sleep_logs ORDER BY day DESC LIMIT 60",
      []
    )) || [];
    if (!rows.length) return null;
    const byDay = {};
    for (const r of rows) byDay[r.day] = r;
    const latest = rows[0];
    const payload = {
      ...latest,
      src: src || latest.src,
      syncedAt,
      latest,
      byDay,
      nights: rows
    };
    setSharedState("wearableSleep", payload);
    return payload;
  };

  const loadSyncMeta = async () => {
    if (disposed) return;
    const rows = (await db.query("SELECT * FROM wearable_sync_state", [])) || [];
    const map = {};
    for (const r of rows) map[r.src] = r;
    syncMeta.val = map;
  };

  const init = async () => {
    await db.batch([
      ["CREATE TABLE IF NOT EXISTS cardio_steps(day TEXT PRIMARY KEY,steps INTEGER,src TEXT,prio INTEGER,ts INTEGER)", []],
      ["CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", []],
      ["CREATE TABLE IF NOT EXISTS cardio_readiness(day TEXT PRIMARY KEY,rmssd REAL,goal_min INTEGER,acwr REAL,ts INTEGER,rhr REAL,hrv_src TEXT,hrv_prio INTEGER,feel INTEGER,flags TEXT)", []],
      ["CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,day TEXT NOT NULL,ts INTEGER NOT NULL,rmssd REAL,sdnn REAL,metric TEXT NOT NULL,val REAL NOT NULL,ln_rmssd REAL,rhr REAL,src TEXT NOT NULL,prio INTEGER DEFAULT 1,isolated INTEGER DEFAULT 0,UNIQUE(day,metric))", []],
      ["CREATE TABLE IF NOT EXISTS sleep_logs(id TEXT PRIMARY KEY,day TEXT UNIQUE NOT NULL,start_ts INTEGER,end_ts INTEGER,dur_min REAL,in_bed_min REAL,eff REAL,deep_min REAL,rem_min REAL,light_min REAL,awake_min REAL,latency_min REAL,waso_min REAL,score REAL,rhr REAL,hrv REAL,src TEXT,prio INTEGER DEFAULT 1,ts INTEGER)", []],
      ["CREATE TABLE IF NOT EXISTS wearable_sync_state(src TEXT PRIMARY KEY,connected_at INTEGER,backfill_days INTEGER DEFAULT 0,backfilled_at INTEGER,last_sync_ts INTEGER,last_cursor TEXT,status TEXT)", []]
    ], "cardio:init");

    const migrations = [
      ["cardio_readiness", ["rhr REAL", "hrv_src TEXT", "hrv_prio INTEGER", "feel INTEGER", "flags TEXT"]],
      ["hrv_logs", ["rmssd REAL", "sdnn REAL", "metric TEXT", "val REAL", "ln_rmssd REAL", "rhr REAL", "src TEXT", "prio INTEGER DEFAULT 1", "isolated INTEGER DEFAULT 0"]],
      ["sleep_logs", ["start_ts INTEGER", "end_ts INTEGER", "dur_min REAL", "in_bed_min REAL", "eff REAL", "deep_min REAL", "rem_min REAL", "light_min REAL", "awake_min REAL", "latency_min REAL", "waso_min REAL", "score REAL", "rhr REAL", "hrv REAL", "src TEXT", "prio INTEGER DEFAULT 1", "ts INTEGER"]]
    ];
    for (const [tbl, cols] of migrations) {
      for (const col of cols) {
        try { await db.run(`ALTER TABLE ${tbl} ADD COLUMN ${col}`, [], "cardio:init"); } catch {}
      }
    }
    try { await db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_hrv_logs_day_metric ON hrv_logs(day,metric)", [], "cardio:init"); } catch {}
    try { await db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_sleep_logs_day ON sleep_logs(day)", [], "cardio:init"); } catch {}

    await loadSyncMeta();
    await hydrateSleepState();
  };

  const ready = init();

  const bridges = {
    healthkit: (req) => native.healthKit.sync({ ...req, rw: true, hrv: true, sdnn: true, rmssd: true, isolateSdnn: true, rhr: true, sleep: true, workouts: true, steps: true }),
    healthconnect: (req) => native.healthConnect.sync({ ...req, rw: true, hrv: true, rmssd: true, rhr: true, sleep: true, sleepSessions: true, exerciseSessions: true, workouts: true, steps: true }),
    wearos: (req) => native.wearOS.sync({ ...req, healthServices: true, dataLayer: true, intervalHaptics: true, hrv: true, rmssd: true, rhr: true, sleep: true, workouts: true, steps: true }),
    garmin: (req) => native.garmin.sync({ ...req, trainingApi: true, connectIQ: true, wellnessApi: true, hrv: true, rmssd: true, rhr: true, sleep: true, workouts: true, steps: true }),
    oura: (req) => native.oauth.sync({ ...req, provider: "oura", scopes: ["daily", "heartrate", "workout", "sleep", "session"], hrv: true, rmssd: true, rhr: true, sleep: true, workouts: true, steps: true }),
    google_health: (req) => native.oauth.sync({ ...req, provider: "google_health", hrv: true, rmssd: true, rhr: true, sleep: true, workouts: true, steps: true }),
    pedometer: (req) => native.pedometer.getSteps({ day: req.toDay, days: req.days, since: req.since, until: req.until, backfill: req.backfill })
  };

  const upsertStepSql =
    "INSERT INTO cardio_steps(day,steps,src,prio,ts) VALUES(?,?,?,?,?) " +
    "ON CONFLICT(day) DO UPDATE SET steps=excluded.steps,src=excluded.src,prio=excluded.prio,ts=excluded.ts " +
    "WHERE excluded.prio>=COALESCE(cardio_steps.prio,0)";

  const upsertHrvSql =
    "INSERT INTO hrv_logs(id,day,ts,rmssd,sdnn,metric,val,ln_rmssd,rhr,src,prio,isolated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) " +
    "ON CONFLICT(day,metric) DO UPDATE SET " +
    "ts=excluded.ts,rmssd=excluded.rmssd,sdnn=excluded.sdnn,val=excluded.val,ln_rmssd=excluded.ln_rmssd," +
    "rhr=CASE WHEN excluded.rhr>0 THEN excluded.rhr ELSE hrv_logs.rhr END," +
    "src=excluded.src,prio=excluded.prio,isolated=excluded.isolated " +
    "WHERE excluded.prio>=COALESCE(hrv_logs.prio,0)";

  const upsertReadinessSql =
    "INSERT INTO cardio_readiness(day,rmssd,rhr,hrv_src,hrv_prio,ts) VALUES(?,?,?,?,?,?) " +
    "ON CONFLICT(day) DO UPDATE SET " +
    "rmssd=CASE WHEN excluded.rmssd>0 AND (COALESCE(cardio_readiness.rmssd,0)<=0 OR excluded.hrv_prio>=COALESCE(cardio_readiness.hrv_prio,0)) THEN excluded.rmssd ELSE cardio_readiness.rmssd END," +
    "rhr=CASE WHEN excluded.rhr>0 AND (COALESCE(cardio_readiness.rhr,0)<=0 OR excluded.hrv_prio>=COALESCE(cardio_readiness.hrv_prio,0)) THEN excluded.rhr ELSE cardio_readiness.rhr END," +
    "hrv_src=CASE WHEN excluded.rmssd>0 AND (COALESCE(cardio_readiness.rmssd,0)<=0 OR excluded.hrv_prio>=COALESCE(cardio_readiness.hrv_prio,0)) THEN excluded.hrv_src ELSE COALESCE(cardio_readiness.hrv_src,excluded.hrv_src) END," +
    "hrv_prio=CASE WHEN excluded.rmssd>0 THEN MAX(COALESCE(cardio_readiness.hrv_prio,0),excluded.hrv_prio) ELSE COALESCE(cardio_readiness.hrv_prio,0) END," +
    "ts=excluded.ts";

  const upsertSleepSql =
    "INSERT INTO sleep_logs(id,day,start_ts,end_ts,dur_min,in_bed_min,eff,deep_min,rem_min,light_min,awake_min,latency_min,waso_min,score,rhr,hrv,src,prio,ts) " +
    "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) " +
    "ON CONFLICT(day) DO UPDATE SET " +
    "start_ts=excluded.start_ts,end_ts=excluded.end_ts,dur_min=excluded.dur_min,in_bed_min=excluded.in_bed_min,eff=excluded.eff," +
    "deep_min=excluded.deep_min,rem_min=excluded.rem_min,light_min=excluded.light_min,awake_min=excluded.awake_min," +
    "latency_min=excluded.latency_min,waso_min=excluded.waso_min,score=excluded.score," +
    "rhr=CASE WHEN excluded.rhr>0 THEN excluded.rhr ELSE sleep_logs.rhr END," +
    "hrv=CASE WHEN excluded.hrv>0 THEN excluded.hrv ELSE sleep_logs.hrv END," +
    "src=excluded.src,prio=excluded.prio,ts=excluded.ts " +
    "WHERE excluded.prio>=COALESCE(sleep_logs.prio,0)";

  const upsertSyncStateSql =
    "INSERT INTO wearable_sync_state(src,connected_at,backfill_days,backfilled_at,last_sync_ts,last_cursor,status) VALUES(?,?,?,?,?,?,?) " +
    "ON CONFLICT(src) DO UPDATE SET " +
    "connected_at=COALESCE(wearable_sync_state.connected_at,excluded.connected_at)," +
    "backfill_days=CASE WHEN excluded.backfill_days>0 THEN excluded.backfill_days ELSE wearable_sync_state.backfill_days END," +
    "backfilled_at=COALESCE(excluded.backfilled_at,wearable_sync_state.backfilled_at)," +
    "last_sync_ts=excluded.last_sync_ts,last_cursor=excluded.last_cursor,status=excluded.status";

  const fetchPages = async (src, req) => {
    const pages = [];
    let cursor = req.cursor || null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const raw = await bridges[src]?.({ ...req, cursor, page: i });
      if (!raw || typeof raw !== "object") break;
      const page = raw.data && typeof raw.data === "object" && !Array.isArray(raw.data) ? { ...raw, ...raw.data } : raw;
      pages.push(page);
      const next = page.nextCursor ?? page.next_cursor ?? page.cursorNext ?? null;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return { pages, lastCursor: cursor };
  };

  const sync = async (src, opts = {}) => {
    if (disposed || !bridges[src] || inFlight.has(src)) return null;
    inFlight.add(src);
    busyMap.val = { ...busyMap.val, [src]: true };
    try {
      await ready;
      if (disposed) return null;

      const ts = now(), today = dayKey(ts);
      const prev = (await db.query("SELECT * FROM wearable_sync_state WHERE src=?", [src]))?.[0] || null;
      const isInitial = !prev?.backfilled_at || !!opts.forceBackfill;
      const reqDays = isInitial
        ? clamp(+(opts.backfillDays ?? backfillWindow.val) || 60, BACKFILL_MIN, BACKFILL_MAX)
        : clamp(Math.ceil((ts - (prev?.last_sync_ts || ts - 2 * DAY_MS)) / DAY_MS) + 2, 2, 14);
      const sinceTs = ts - reqDays * DAY_MS;
      const req = {
        backfill: isInitial,
        days: reqDays,
        since: sinceTs,
        until: ts,
        fromDay: dayKey(sinceTs),
        toDay: today,
        cursor: isInitial ? null : (prev?.last_cursor || null)
      };

      const { pages, lastCursor } = await fetchPages(src, req);
      if (disposed) return null;

      const stepByDay = new Map();
      const workoutRaw = [];
      const bioRaw = [];
      const sleepByDay = new Map();

      const addStep = (day, val, recTs) => {
        const n = Math.max(0, Math.round(+val || 0));
        if (!Number.isFinite(n) || n > 250000) return;
        const d = validDay(day, recTs || ts);
        const cur = stepByDay.get(d);
        if (!cur || n >= cur.steps) stepByDay.set(d, { day: d, steps: n, ts: recTs || ts });
      };

      const addSleep = (raw) => {
        const s = normSleep(raw, src, ts);
        if (!s) return;
        const cur = sleepByDay.get(s.day);
        if (!cur || s.dur_min > cur.dur_min || (s.dur_min === cur.dur_min && s.in_bed_min > cur.in_bed_min)) {
          sleepByDay.set(s.day, s);
        }
        if (s._bio.rmssd || s._bio.sdnn || s._bio.rhr) {
          bioRaw.push({ day: s.day, ts: s.ts, rmssd: s._bio.rmssd || undefined, sdnn: s._bio.sdnn || undefined, rhr: s._bio.rhr || undefined });
        }
      };

      for (const res of pages) {
        // 1. Steps (scalar, array, or nested inside daily summaries)
        if (Array.isArray(res.steps)) {
          for (const st of res.steps) if (st && st.steps != null) addStep(st.day ?? st.date, st.steps, st.ts);
        } else if (res.steps != null && typeof res.steps !== "object") {
          addStep(res.day ?? today, res.steps, res.ts ?? ts);
        }
        for (const list of [res.dailySteps, res.stepsHistory]) {
          if (Array.isArray(list)) {
            for (const st of list) if (st && (st.steps != null || st.count != null)) addStep(st.day ?? st.date, st.steps ?? st.count, st.ts);
          }
        }

        // 2. Workouts / sessions
        for (const list of [res.sessions, res.workouts, res.activities, res.exercises]) {
          if (Array.isArray(list)) workoutRaw.push(...list);
        }

        // 3. Biometrics (overnight HRV RMSSD/SDNN & RHR)
        for (const list of [res.hrvLogs, res.readiness, res.nights, Array.isArray(res.hrv) ? res.hrv : null]) {
          if (Array.isArray(list)) bioRaw.push(...list);
        }
        if (res.rmssd != null || res.sdnn != null || (res.hrv != null && !Array.isArray(res.hrv)) || res.rhr != null || res.restingHr != null) {
          bioRaw.push({ day: res.day ?? today, rmssd: res.rmssd, sdnn: res.sdnn, hrv: Array.isArray(res.hrv) ? undefined : res.hrv, metric: res.hrvMetric ?? res.metric, rhr: res.rhr ?? res.restingHr, ts: res.ts ?? ts });
        }

        // 4. Sleep sessions
        for (const list of [res.sleepSessions, res.sleepLogs, res.sleeps, Array.isArray(res.sleep) ? res.sleep : null]) {
          if (Array.isArray(list)) for (const sl of list) addSleep(sl);
        }
        if (res.sleep && !Array.isArray(res.sleep) && typeof res.sleep === "object") addSleep(res.sleep);

        // 5. Unified daily summary arrays (may bundle steps, HRV, RHR, sleep)
        for (const list of [res.daily, res.days, res.biometrics]) {
          if (!Array.isArray(list)) continue;
          for (const d of list) {
            if (!d || typeof d !== "object") continue;
            const dk = validDay(d.day ?? d.date, d.ts || ts);
            if (d.steps != null) addStep(dk, d.steps, d.ts);
            if (d.rmssd != null || d.sdnn != null || d.hrv != null || d.rhr != null || d.restingHr != null) bioRaw.push({ ...d, day: dk });
            if (d.sleep && typeof d.sleep === "object") addSleep({ day: dk, ...d.sleep });
            else if (d.sleep_min != null || d.sleepMin != null || d.dur_min != null) addSleep({ day: dk, dur_min: d.sleep_min ?? d.sleepMin ?? d.dur_min, in_bed_min: d.in_bed_min ?? d.inBedMin, eff: d.sleep_eff ?? d.eff ?? d.efficiency, ts: d.ts });
          }
        }
      }

      const parts = [];
      const touchedDays = new Set();
      const workoutsByDay = new Map();

      // Persist steps
      const stepPrio = STEP_PRIO[src] || 1;
      const stepStmts = [];
      for (const st of stepByDay.values()) {
        stepStmts.push([upsertStepSql, [st.day, st.steps, src, stepPrio, st.ts]]);
        touchedDays.add(st.day);
      }
      if (stepStmts.length) {
        await db.batch(stepStmts, "cardio:steps");
        parts.push(`${stepStmts.length}d steps`);
      }

      // Persist deduplicated workouts & prepare training:load emissions
      const emittedWorkouts = [];
      let added = 0, merged = 0, skipped = 0;
      if (workoutRaw.length) {
        const seenIds = new Set();
        const incoming = [];
        for (const raw of workoutRaw) {
          if (!raw || typeof raw !== "object") continue;
          const w = normWorkout(raw, ts);
          if (raw.id && seenIds.has(raw.id)) continue;
          if (raw.id) seenIds.add(raw.id);
          incoming.push(w);
        }
        if (incoming.length) {
          const tss = incoming.map(s => s.ts);
          const minTs = Math.min(...tss) - 6 * 36e5, maxTs = Math.max(...tss) + 6 * 36e5;
          const existing = (await db.query("SELECT * FROM cardio_sessions WHERE ts BETWEEN ? AND ?", [minTs, maxTs])) || [];
          const sessStmts = [];

          for (const w of incoming) {
            const cand = {
              id: w.id, ts: w.ts, mod: w.mod, dur: w.dur, dist: w.dist, elev: w.elev,
              avg_hr: w.avg_hr, max_hr: w.max_hr, watts: w.watts, cad: w.cad, rpe: w.rpe, trimp: w.trimp,
              zones: JSON.stringify(w.zMin.length ? w.zMin : [0, 0, 0, 0, 0]),
              splits: w.splits, track: JSON.stringify(w.pts), src
            };
            const dup = existing.find(ex => isDupSession(ex, cand));
            if (dup) {
              const upd = buildMergeStmt(dup, w, src);
              if (upd) {
                sessStmts.push(upd);
                merged++;
                emittedWorkouts.push({ ...dup, _merged: true });
                const dk = dayKey(dup.ts);
                touchedDays.add(dk);
                if (!workoutsByDay.has(dk)) workoutsByDay.set(dk, []);
                workoutsByDay.get(dk).push(dup);
              } else {
                skipped++;
              }
              continue;
            }
            existing.push(cand);
            sessStmts.push([
              "INSERT OR IGNORE INTO cardio_sessions(id,ts,mod,dur,dist,elev,avg_hr,max_hr,watts,cad,rpe,trimp,zones,splits,track,src) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
              [cand.id, cand.ts, cand.mod, cand.dur, cand.dist, cand.elev, cand.avg_hr, cand.max_hr, cand.watts, cand.cad, cand.rpe, cand.trimp, cand.zones, cand.splits, cand.track, src]
            ]);
            added++;
            emittedWorkouts.push({ ...cand, _merged: false });
            const dk = dayKey(cand.ts);
            touchedDays.add(dk);
            if (!workoutsByDay.has(dk)) workoutsByDay.set(dk, []);
            workoutsByDay.get(dk).push(cand);
          }

          if (sessStmts.length) await db.batch(sessStmts, "cardio:log");
          if (added) parts.push(`${added} new workouts`);
          if (merged) parts.push(`${merged} merged`);
          if (skipped && !added && !merged) parts.push(`${skipped} dup skipped`);
        }
      }

      // Persist overnight HRV (RMSSD & isolated HealthKit SDNN -> hrv_logs) and overnight RHR/RMSSD -> cardio_readiness
      const hrvPrio = HRV_PRIO[src] || 1;
      const hrvByDayMetric = new Map();
      const readyByDay = new Map();

      for (const n of bioRaw) {
        if (!n || typeof n !== "object") continue;
        const { rmssd, sdnn, rhr } = extractHrv(n, src);
        if (!rmssd && !sdnn && !rhr) continue;
        const recTs = +(n.ts ?? n.end_ts ?? n.endTs) || ts;
        const d = validDay(n.day ?? n.date, recTs);
        touchedDays.add(d);

        if (rmssd > 0) {
          hrvByDayMetric.set(`${d}:rmssd`, {
            day: d, ts: recTs, rmssd, sdnn: null, metric: "rmssd", val: rmssd,
            ln_rmssd: +Math.log(rmssd).toFixed(4), rhr, isolated: 0
          });
        }
        if (sdnn > 0) {
          hrvByDayMetric.set(`${d}:sdnn`, {
            day: d, ts: recTs, rmssd: null, sdnn, metric: "sdnn", val: sdnn,
            ln_rmssd: null, rhr, isolated: 1
          });
        }
        if (rmssd > 0 || rhr > 0) {
          const cur = readyByDay.get(d) || { day: d, rmssd: 0, rhr: 0, ts: recTs };
          if (rmssd > 0) cur.rmssd = rmssd;
          if (rhr > 0) cur.rhr = rhr;
          cur.ts = Math.max(cur.ts, recTs);
          readyByDay.set(d, cur);
        }
      }

      const hrvStmts = [];
      let rmssdCount = 0, sdnnCount = 0;
      for (const h of hrvByDayMetric.values()) {
        if (h.metric === "rmssd") rmssdCount++;
        else sdnnCount++;
        hrvStmts.push([upsertHrvSql, [uid(), h.day, h.ts, h.rmssd, h.sdnn, h.metric, h.val, h.ln_rmssd, h.rhr || null, src, hrvPrio, h.isolated]]);
      }
      if (hrvStmts.length) {
        await db.batch(hrvStmts, "hrv:log");
        if (rmssdCount) parts.push(`${rmssdCount}d RMSSD`);
        if (sdnnCount) parts.push(`${sdnnCount}d SDNN (isolated)`);
      }

      const rStmts = [];
      let rhrCount = 0;
      for (const r of readyByDay.values()) {
        if (r.rhr > 0) rhrCount++;
        rStmts.push([upsertReadinessSql, [r.day, r.rmssd, r.rhr, src, hrvPrio, r.ts]]);
      }
      if (rStmts.length) {
        await db.batch(rStmts, "cardio:readiness");
        if (rhrCount) parts.push(`${rhrCount}d RHR`);
      }

      // Persist sleep sessions & efficiency into sleep_logs and sync state.wearableSleep
      const sleepStmts = [];
      for (const sl of sleepByDay.values()) {
        touchedDays.add(sl.day);
        sleepStmts.push([
          upsertSleepSql,
          [sl.id, sl.day, sl.start_ts, sl.end_ts, sl.dur_min, sl.in_bed_min, sl.eff, sl.deep_min, sl.rem_min, sl.light_min, sl.awake_min, sl.latency_min, sl.waso_min, sl.score, sl.rhr || null, sl.hrv || null, sl.src, sl.prio, sl.ts]
        ]);
      }
      if (sleepStmts.length) {
        await db.batch(sleepStmts, "sleep:log");
        parts.push(`${sleepStmts.length}d sleep`);
      }

      // Persist provider connection & Day-1 backfill watermark
      await db.run(
        upsertSyncStateSql,
        [src, prev?.connected_at || ts, isInitial ? reqDays : (prev?.backfill_days || 0), isInitial ? ts : (prev?.backfilled_at || null), ts, lastCursor || null, "ok"],
        "wearable:state"
      );
      await loadSyncMeta();

      const sleepState = await hydrateSleepState(src, ts);

      // Emit normalized training:load for every newly added or merged workout (oldest -> newest)
      emittedWorkouts.sort((a, b) => (+a.ts || 0) - (+b.ts || 0));
      for (const w of emittedWorkouts) {
        const srpe = w.dur > 0 && w.rpe > 0 ? +(w.dur * w.rpe).toFixed(1) : 0;
        const trimp = +w.trimp || estTrimp(w.dur, w.avg_hr, w.rpe);
        emit?.("training:load", {
          id: w.id,
          day: dayKey(w.ts),
          ts: w.ts,
          src,
          mod: w.mod,
          dur: +w.dur || 0,
          dist: +w.dist || 0,
          elev: +w.elev || 0,
          avg_hr: +w.avg_hr || 0,
          max_hr: +w.max_hr || 0,
          watts: +w.watts || 0,
          cad: +w.cad || 0,
          rpe: +w.rpe || 0,
          srpe,
          trimp,
          load: trimp || srpe || (+w.dur || 0),
          zones: jArr(w.zones),
          merged: !!w._merged,
          backfill: isInitial
        });
      }

      // Emit normalized biometrics:daily for every newly synced day (chronological oldest -> newest)
      const sortedDays = Array.from(touchedDays).sort((a, b) => a.localeCompare(b));
      if (sortedDays.length) {
        const minDay = sortedDays[0], maxDay = sortedDays[sortedDays.length - 1];
        const [stepRows, hrvRows, readyRows, sleepRows] = await Promise.all([
          db.query("SELECT day,steps,src,ts FROM cardio_steps WHERE day BETWEEN ? AND ?", [minDay, maxDay]),
          db.query("SELECT day,metric,val,rmssd,sdnn,ln_rmssd,rhr,src,isolated,ts FROM hrv_logs WHERE day BETWEEN ? AND ?", [minDay, maxDay]),
          db.query("SELECT day,rmssd,rhr,hrv_src,ts FROM cardio_readiness WHERE day BETWEEN ? AND ?", [minDay, maxDay]),
          db.query("SELECT day,start_ts,end_ts,dur_min,in_bed_min,eff,deep_min,rem_min,light_min,awake_min,latency_min,waso_min,score,rhr,hrv,src,ts FROM sleep_logs WHERE day BETWEEN ? AND ?", [minDay, maxDay])
        ]);

        const stMap = new Map((stepRows || []).map(r => [r.day, r]));
        const rdMap = new Map((readyRows || []).map(r => [r.day, r]));
        const slMap = new Map((sleepRows || []).map(r => [r.day, r]));
        const hrvMap = new Map();
        for (const h of (hrvRows || [])) {
          const cur = hrvMap.get(h.day) || {};
          if (h.metric === "rmssd") cur.rmssd = h;
          else if (h.metric === "sdnn") cur.sdnn = h;
          hrvMap.set(h.day, cur);
        }

        for (const d of sortedDays) {
          const st = stMap.get(d);
          const rd = rdMap.get(d);
          const sl = slMap.get(d);
          const hv = hrvMap.get(d) || {};
          const dayRmssd = hv.rmssd?.val ?? (rd?.rmssd > 0 ? rd.rmssd : null);
          const daySdnn = hv.sdnn?.val ?? null;
          const dayRhr = rd?.rhr > 0 ? rd.rhr : (hv.rmssd?.rhr || hv.sdnn?.rhr || sl?.rhr || null);
          const dayWs = workoutsByDay.get(d) || [];
          const dayDur = +dayWs.reduce((acc, x) => acc + (+x.dur || 0), 0).toFixed(1);
          const dayTrimp = +dayWs.reduce((acc, x) => acc + (+x.trimp || 0), 0).toFixed(1);
          const daySrpe = +dayWs.reduce((acc, x) => acc + ((+x.dur || 0) * (+x.rpe || 0)), 0).toFixed(1);

          emit?.("biometrics:daily", {
            day: d,
            ts,
            src,
            backfill: isInitial,
            steps: st ? st.steps : null,
            rmssd: dayRmssd,
            sdnn: daySdnn,
            rhr: dayRhr,
            hrv: {
              rmssd: dayRmssd,
              lnRmssd: dayRmssd > 0 ? +Math.log(dayRmssd).toFixed(4) : null,
              sdnn: daySdnn,
              sdnnIsolated: daySdnn != null,
              metric: dayRmssd != null ? "rmssd" : (daySdnn != null ? "sdnn" : null),
              src: hv.rmssd?.src || hv.sdnn?.src || rd?.hrv_src || src
            },
            sleep: sl ? {
              start_ts: sl.start_ts,
              end_ts: sl.end_ts,
              dur_min: sl.dur_min,
              in_bed_min: sl.in_bed_min,
              eff: sl.eff,
              deep_min: sl.deep_min,
              rem_min: sl.rem_min,
              light_min: sl.light_min,
              awake_min: sl.awake_min,
              latency_min: sl.latency_min,
              waso_min: sl.waso_min,
              score: sl.score,
              src: sl.src
            } : null,
            training: {
              sessions: dayWs.length,
              dur_min: dayDur,
              trimp: dayTrimp,
              srpe: daySrpe
            }
          });
        }
      }

      const summary = {
        src,
        ts,
        backfill: isInitial,
        backfillDays: isInitial ? reqDays : 0,
        daysSynced: sortedDays.length,
        range: sortedDays.length ? { fromDay: sortedDays[0], toDay: sortedDays[sortedDays.length - 1] } : null,
        counts: {
          steps: stepStmts.length,
          workouts: added + merged,
          workoutsNew: added,
          workoutsMerged: merged,
          rmssd: rmssdCount,
          sdnn: sdnnCount,
          rhr: rhrCount,
          sleep: sleepStmts.length
        },
        sleep: sleepState?.latest || null
      };

      emit?.("wearable:sync", summary);

      const tag = isInitial ? ` (${reqDays}d backfill${parts.length ? `: ${parts.join(", ")}` : ""})` : (parts.length ? ` (${parts.join(", ")})` : "");
      const msg = `Synced ${src}${tag}`;
      lastSummary.val = msg;
      toast(msg, "Sync");
      return summary;
    } catch {
      toast(src === "pedometer" && !isCap ? "Pure web: use manual steps or cloud sync" : `${src} bridge requires native Capacitor / OAuth`, "Sync");
      return null;
    } finally {
      inFlight.delete(src);
      busyMap.val = { ...busyMap.val, [src]: false };
    }
  };

  if (typeof on === "function") {
    const off = on("wearable:sync:request", (p) => {
      if (disposed || !p) return;
      const target = typeof p === "string" ? p : p.src;
      if (target && bridges[target]) sync(target, typeof p === "object" ? p : {});
    });
    if (typeof off === "function") unsubs.push(off);
  }

  const view = () => article(
    { style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem" },
    div(
      { style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
      b("Wearable & Cloud Sync"),
      div(
        { style: "display:flex;align-items:center;gap:.3rem;font-size:.78rem;opacity:.85" },
        span("Day-1 Backfill:"),
        select(
          {
            value: () => String(backfillWindow.val),
            onchange: (e) => { backfillWindow.val = clamp(+e.target.value || 60, BACKFILL_MIN, BACKFILL_MAX); },
            style: "font-size:.78rem;padding:.1rem .25rem"
          },
          option({ value: "30" }, "30d"),
          option({ value: "45" }, "45d"),
          option({ value: "60" }, "60d")
        )
      )
    ),
    div(
      { style: "display:flex;gap:.3rem;flex-wrap:wrap" },
      ...Object.keys(bridges).map(s => button(
        {
          type: "button",
          disabled: () => !!busyMap.val[s],
          onclick: () => sync(s),
          title: () => syncMeta.val[s]?.backfilled_at ? `Backfilled (${syncMeta.val[s].backfill_days}d). Click for incremental sync.` : `Initial connect: runs ${backfillWindow.val}d historical backfill.`
        },
        () => {
          if (busyMap.val[s]) return `${s}…`;
          const m = syncMeta.val[s];
          return m?.backfilled_at ? `${s} ✓` : `${s} (${backfillWindow.val}d)`;
        }
      ))
    ),
    () => lastSummary.val ? div({ style: "font-size:.78rem;opacity:.75" }, lastSummary.val) : span()
  );

  return {
    id: "cardio-sync",
    view,
    dispose() {
      disposed = true;
      inFlight.clear();
      while (unsubs.length) {
        try { unsubs.pop()?.(); } catch {}
      }
    }
  };
};
