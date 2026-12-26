/**
 * @fileoverview Unified 5-signal daily readiness engine combining:
 * (1) passive overnight lnRMSSD/RHR trends from hrv_logs and biometrics:daily,
 * (2) Sleep Consistency Score and duration from sleep_logs,
 * (3) cross-modality weekly volume progression from daily_load_ledger (with cardio_sessions fallback),
 * (4) 1-tap subjective + life-context check-in (illness, injury, travel, taper, race-day mute), and
 * (5) optional menstrual cycle phase adjustment (state.cyclePhase) to prevent false fatigue alerts.
 * Publishes plain-language actionable guidance via state.dailyReadiness, readiness:updated, and cardio:readiness,
 * persists check-ins idempotently in SQLite cardio_readiness, and cleans up all listeners in dispose().
 */
export default ({ van, tags, toast, db, state, emit, on }) => {
  const { article, div, label, input, button, b, small, span } = tags;
  const unsubs = [];
  const DAY = 864e5;
  const dayKey = (ts = Date.now()) => {
    const n = Number(ts);
    const ms = Number.isFinite(n) ? (n > 0 && n < 1e12 ? n * 1000 : n) : Date.now();
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const normDay = (r) => {
    const raw = r?.day || r?.date;
    if (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
    const ts = r?.end_ts ?? r?.wake_ts ?? r?.ts ?? r?.recorded_at ?? r?.created_at;
    return ts ? dayKey(ts) : "";
  };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const sd = (a) => {
    if (a.length < 2) return 0;
    const m = mean(a);
    return Math.sqrt(a.reduce((acc, v) => acc + (v - m) ** 2, 0) / (a.length - 1));
  };
  const median = (a) => {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const parseFlags = (s) => {
    try { const a = JSON.parse(s || "[]"); return Array.isArray(a) ? a : []; }
    catch { return []; }
  };
  const toClockMin = (v) => {
    if (v == null || v === "") return null;
    if (typeof v === "number" && Number.isFinite(v)) {
      if (v >= 0 && v < 1440) return v;
      const ms = v < 1e12 ? v * 1000 : v;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? null : d.getHours() * 60 + d.getMinutes();
    }
    if (typeof v === "string") {
      const hm = v.match(/^(\d{1,2}):(\d{2})/);
      if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : d.getHours() * 60 + d.getMinutes();
    }
    return null;
  };
  const parseSleepMin = (r) => {
    const directMin = Number(r?.duration_min ?? r?.dur_min ?? r?.sleep_min ?? r?.total_min ?? r?.minutes ?? r?.dur ?? 0);
    if (directMin >= 30 && directMin <= 1080) return Math.round(directMin);
    const hrs = Number(r?.duration_hrs ?? r?.sleep_hours ?? r?.hours ?? r?.duration_h ?? 0);
    if (hrs > 0.5 && hrs <= 18) return Math.round(hrs * 60);
    const raw = Number(r?.duration ?? 0);
    if (raw > 0) {
      if (raw <= 18) return Math.round(raw * 60);
      if (raw <= 1080) return Math.round(raw);
      if (raw <= 86400) return Math.round(raw / 60);
      return Math.round(raw / 60000);
    }
    const sRaw = Number(r?.bed_ts ?? r?.start_ts ?? 0), eRaw = Number(r?.wake_ts ?? r?.end_ts ?? 0);
    if (sRaw > 0 && eRaw > sRaw) {
      const sMs = sRaw < 1e12 ? sRaw * 1000 : sRaw;
      const eMs = eRaw < 1e12 ? eRaw * 1000 : eRaw;
      const m = Math.round((eMs - sMs) / 60000);
      if (m >= 30 && m <= 1080) return m;
    }
    return 0;
  };
  const parseRmssd = (r) => {
    const direct = Number(r?.rmssd ?? r?.hrv ?? r?.overnight_rmssd ?? 0);
    if (direct > 5 && direct < 350) return direct;
    const lnVal = Number(r?.ln_rmssd ?? r?.lnRmssd ?? r?.lnRMSSD ?? 0);
    if (lnVal > 1.5 && lnVal < 6) return Math.exp(lnVal);
    return 0;
  };
  const parseRhr = (r) => {
    const v = Number(r?.rhr ?? r?.resting_hr ?? r?.restingHr ?? r?.overnight_rhr ?? 0);
    return v > 30 && v < 110 ? v : 0;
  };
  const queryRecent = async (table, limit = 120) => {
    try { return (await db.query(`SELECT * FROM ${table} ORDER BY rowid DESC LIMIT ${limit}`)) || []; }
    catch {
      try { return (await db.query(`SELECT * FROM ${table} LIMIT ${limit}`)) || []; }
      catch { return []; }
    }
  };
  const newId = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

  const FEELS = [[3, "Fresh"], [2, "Normal"], [1, "Tired"]];
  const FLAGS = [
    ["sleep", "Poor Sleep"],
    ["alcohol", "Alcohol"],
    ["travel", "Travel"],
    ["illness", "Illness"],
    ["injury", "Injury"],
    ["taper", "Taper / Protect"],
    ["race", "Race Day (Mute)"]
  ];
  const GUIDANCE = {
    push: "Push as planned",
    easy: "Keep intensity easy",
    recover: "Prioritize sleep/recovery"
  };
  const COLORS = { green: "#16a34a", amber: "#d97706", red: "#dc2626" };

  const initialSnap = {
    day: dayKey(),
    updatedAt: Date.now(),
    status: "green",
    guidance: GUIDANCE.push,
    headline: GUIDANCE.push,
    reason: "Log a workout or sync overnight recovery and sleep to personalize daily guidance.",
    pacingNote: "",
    muted: false,
    wkMin: 0,
    prevWkMin: 0,
    wkLoad: 0,
    prevWkLoad: 0,
    wowPct: null,
    goal: 150,
    modalities: [],
    volumeSource: "none",
    spikePct: 0,
    spikeMod: "",
    rmssd: 0,
    lnRmssd: null,
    rhr: 0,
    rhrDelta: null,
    hrvTrend: "No overnight HRV",
    nights: 0,
    sleepMin: 0,
    sleepHours: 0,
    sleepAvgMin: 0,
    sleepConsistency: null,
    sleepStatus: "No sleep synced",
    feel: 0,
    flags: [],
    monotonyFlag: false,
    cyclePhase: null,
    cycleLabel: null,
    cycleAdjusted: false,
    signals: {
      autonomic: { rmssd: 0, rhr: 0, trend: "No overnight HRV", nights: 0, belowBaseline: false, rhrElevated: false },
      sleep: { durationMin: 0, avgMin: 0, consistencyScore: null, status: "No sleep synced" },
      volume: { weekMin: 0, prevWeekMin: 0, weekLoad: 0, prevWeekLoad: 0, wowPct: null, modalities: [], monotonyFlag: false, pacingNote: "" },
      subjective: { feel: 0, flags: [], muted: false },
      cycle: { phase: null, label: null, adjusted: false }
    }
  };

  const st = van.state(initialSnap);
  if (state) {
    if (state.dailyReadiness && typeof state.dailyReadiness === "object" && "val" in state.dailyReadiness) {
      state.dailyReadiness.val = initialSnap;
    } else {
      state.dailyReadiness = van.state(initialSnap);
    }
  }

  let loadSnap = state?.cardioLoad?.val || null;
  let bioSnap = state?.biometricsDaily?.val || null;
  let cycleSnap = null;
  let seq = 0;
  let disposed = false;

  const readCyclePhase = () => {
    const fromState = state?.cyclePhase && typeof state.cyclePhase === "object" && "val" in state.cyclePhase
      ? state.cyclePhase.val
      : state?.cyclePhase;
    const raw = fromState ?? cycleSnap;
    if (!raw) return null;
    if (typeof raw === "string") {
      const p = raw.trim().toLowerCase();
      return p && p !== "none" && p !== "off" ? { phase: p, label: raw.trim() } : null;
    }
    if (typeof raw === "object") {
      const p = String(raw.phase || raw.stage || raw.name || "").trim().toLowerCase();
      if (!p || p === "none" || p === "off") return null;
      return { phase: p, label: String(raw.label || raw.phase || raw.stage || raw.name || p) };
    }
    return null;
  };

  const publish = (next) => {
    st.val = next;
    if (state) {
      if (state.dailyReadiness && typeof state.dailyReadiness === "object" && "val" in state.dailyReadiness) {
        state.dailyReadiness.val = next;
      } else {
        state.dailyReadiness = van.state(next);
      }
    }
    emit("cardio:readiness", next);
    emit("readiness:updated", next);
  };

  const init = async () => {
    await db.run(
      "CREATE TABLE IF NOT EXISTS cardio_readiness(day TEXT PRIMARY KEY,id TEXT,rmssd REAL,goal_min INTEGER,acwr REAL,ts INTEGER,rhr REAL,hrv_src TEXT,hrv_prio INTEGER,feel INTEGER,flags TEXT)",
      [],
      "cardio:init"
    );
    for (const col of ["id TEXT", "rhr REAL", "hrv_src TEXT", "hrv_prio INTEGER", "feel INTEGER", "flags TEXT"]) {
      try { await db.run(`ALTER TABLE cardio_readiness ADD COLUMN ${col}`, [], "cardio:init"); } catch {}
    }
  };

  const refresh = async () => {
    const runId = ++seq;
    const now = Date.now();
    const today = dayKey(now);
    const yest = dayKey(now - DAY);
    const cut60 = dayKey(now - 60 * DAY);
    const cut30 = dayKey(now - 30 * DAY);
    const cut14 = dayKey(now - 13 * DAY);
    const cut7 = dayKey(now - 6 * DAY);

    let rRows = [], hrvTableRows = [], sleepTableRows = [], ledgerRows = [], sess = [], goal = st.val.goal || 150;
    try { rRows = (await db.query("SELECT * FROM cardio_readiness WHERE day>=? ORDER BY day DESC", [cut60])) || []; } catch {}
    try {
      const gRow = (await db.query("SELECT goal_min FROM cardio_readiness WHERE goal_min>0 ORDER BY day DESC LIMIT 1"))?.[0];
      if (gRow?.goal_min) goal = gRow.goal_min;
    } catch {}
    hrvTableRows = await queryRecent("hrv_logs", 120);
    sleepTableRows = await queryRecent("sleep_logs", 60);
    ledgerRows = await queryRecent("daily_load_ledger", 150);
    try { sess = (await db.query("SELECT id,ts,mod,dur,dist,rpe FROM cardio_sessions WHERE ts>=? ORDER BY ts DESC", [now - 45 * DAY])) || []; } catch {}

    if (disposed || runId !== seq) return;

    const todayRow = rRows.find(r => r.day === today) || {};

    // Signal 5 (pre-read): Optional menstrual cycle phase adjustment (state.cyclePhase)
    const cycleInfo = readCyclePhase();
    const isLuteal = !!(cycleInfo && /(luteal|premenstrual|pms)/i.test(cycleInfo.phase));
    const isMenstrual = !!(cycleInfo && /(menstrua|period|bleed)/i.test(cycleInfo.phase));

    // Signal 1: Passive overnight lnRMSSD/RHR trend from hrv_logs + biometrics:daily (merged with cardio_readiness)
    const bioByDay = new Map();
    const mergeBio = (d, rmssd, rhr, src) => {
      if (!d || d < cut60 || d > today) return;
      const cur = bioByDay.get(d) || { day: d, rmssd: 0, rhr: 0, src: "" };
      if (rmssd > 5 && src !== "ble_manual") { cur.rmssd = rmssd; cur.src = src || cur.src; }
      if (rhr > 30 && rhr < 110) cur.rhr = rhr;
      bioByDay.set(d, cur);
    };
    for (const r of [...rRows].reverse()) {
      mergeBio(r.day, parseRmssd(r), parseRhr(r), r.hrv_src || "");
    }
    for (const r of [...hrvTableRows].reverse()) {
      mergeBio(normDay(r), parseRmssd(r), parseRhr(r), r.hrv_src || r.src || r.source || "");
    }
    const liveBio = bioSnap || state?.biometricsDaily?.val || null;
    if (liveBio && typeof liveBio === "object") {
      mergeBio(normDay(liveBio) || today, parseRmssd(liveBio), parseRhr(liveBio), liveBio.hrv_src || liveBio.src || liveBio.source || "biometrics:daily");
    }

    const bioList = [...bioByDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
    const hrvRows = bioList.filter(r => r.rmssd > 5 && r.src !== "ble_manual");
    const nights = hrvRows.length;
    const recent7 = hrvRows.filter(r => r.day >= cut7);
    const mean7 = recent7.length >= 3 ? mean(recent7.map(r => Math.log(r.rmssd))) : null;
    const lnVals = hrvRows.map(r => Math.log(r.rmssd));
    const hasBase = nights >= 14;
    const baseMean = mean(lnVals);
    const baseSd = sd(lnVals);
    const rawSwcLow = baseMean - 0.5 * baseSd;
    const swcHigh = baseMean + 0.5 * baseSd;
    const cycleSdPad = isLuteal ? 0.25 : isMenstrual ? 0.15 : 0;
    const effSwcLow = baseMean - (0.5 + cycleSdPad) * baseSd;

    const rawHrvBelow = hasBase && mean7 != null && mean7 < rawSwcLow;
    const effHrvBelow = hasBase && mean7 != null && mean7 < effSwcLow;
    let consecLow = 0;
    if (hasBase) {
      for (const r of hrvRows.slice(0, 2)) {
        if (Math.log(r.rmssd) < effSwcLow) consecLow++; else break;
      }
    }

    const rhrRows = bioList.filter(r => r.rhr > 30 && r.rhr < 110 && r.day >= cut30);
    const todayBio = bioByDay.get(today);
    const curRmssd = todayBio?.rmssd > 5 ? +todayBio.rmssd.toFixed(1) : (hrvRows[0]?.day === yest ? +hrvRows[0].rmssd.toFixed(1) : 0);
    const curRhr = todayBio?.rhr > 30 ? Math.round(todayBio.rhr) : (rhrRows[0]?.day === yest ? Math.round(rhrRows[0].rhr) : 0);
    const baseRhr = rhrRows.length >= 5 ? median(rhrRows.map(r => r.rhr)) : 0;
    const rhrDelta = curRhr && baseRhr ? Math.round(curRhr - baseRhr) : null;

    const rawRhrElevated = rhrDelta != null && (rhrDelta >= 3 || (baseRhr > 0 && rhrDelta / baseRhr >= 0.05));
    const rhrPadBpm = isLuteal ? 2.5 : isMenstrual ? 1.5 : 0;
    const rhrPadPct = isLuteal ? 0.08 : isMenstrual ? 0.065 : 0.05;
    const effRhrElevated = rhrDelta != null && (rhrDelta >= 3 + rhrPadBpm || (baseRhr > 0 && rhrDelta / baseRhr >= rhrPadPct));

    const cyclePreventedAlert = (isLuteal || isMenstrual) && ((rawHrvBelow && !effHrvBelow) || (rawRhrElevated && !effRhrElevated));
    const cycleAdjusted = isLuteal || isMenstrual;
    const twoSignalLow = effHrvBelow && (effRhrElevated || consecLow >= 2);

    const hrvTrend = !nights
      ? "No overnight HRV"
      : nights < 7
        ? "Building baseline"
        : !hasBase
          ? "Calibrating range"
          : mean7 == null
            ? "Sync more nights"
            : effHrvBelow
              ? "Below usual range"
              : mean7 > swcHigh
                ? "Above usual range"
                : cyclePreventedAlert
                  ? "Steady (cycle-adjusted)"
                  : "Within usual range";

    // Signal 2: Sleep Consistency Score and duration from sleep_logs
    const sleepByDay = new Map();
    for (const r of [...sleepTableRows].reverse()) {
      const d = normDay(r);
      if (!d || d < cut30 || d > today) continue;
      const dur = parseSleepMin(r);
      const rawScore = r?.consistency_score ?? r?.sleep_consistency ?? r?.consistency ?? r?.regularity_score ?? r?.scs;
      const numScore = rawScore != null && rawScore !== "" && Number.isFinite(Number(rawScore))
        ? (Number(rawScore) <= 1 ? Math.round(Number(rawScore) * 100) : Math.round(Math.max(0, Math.min(100, Number(rawScore)))))
        : null;
      const bedMin = toClockMin(r?.bed_ts ?? r?.start_ts ?? r?.bedtime ?? r?.sleep_start);
      const wakeMin = toClockMin(r?.wake_ts ?? r?.end_ts ?? r?.waketime ?? r?.sleep_end);
      sleepByDay.set(d, { day: d, dur, score: numScore, bedMin, wakeMin });
    }
    const sleepList = [...sleepByDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
    const latestSleep = sleepList[0] && (sleepList[0].day === today || sleepList[0].day === yest) ? sleepList[0] : null;
    const sleep7 = sleepList.filter(r => r.day >= cut7 && r.dur > 0);
    const sleep14 = sleepList.filter(r => r.day >= cut14);
    const sleepMin = latestSleep?.dur || 0;
    const sleepHours = sleepMin ? +(sleepMin / 60).toFixed(1) : 0;
    const sleepAvgMin = sleep7.length ? Math.round(mean(sleep7.map(r => r.dur))) : 0;

    let sleepConsistency = latestSleep?.score ?? sleepList.find(r => r.day >= cut7 && r.score != null)?.score ?? null;
    if (sleepConsistency == null && sleep14.length >= 3) {
      const beds = sleep14.map(r => r.bedMin).filter(v => v != null).map(v => (v < 720 ? v + 1440 : v));
      const wakes = sleep14.map(r => r.wakeMin).filter(v => v != null);
      const sds = [];
      if (beds.length >= 3) sds.push(sd(beds));
      if (wakes.length >= 3) sds.push(sd(wakes));
      if (sds.length) {
        sleepConsistency = Math.round(Math.max(0, Math.min(100, 100 - mean(sds) * 0.9)));
      } else {
        const durs = sleep14.map(r => r.dur).filter(v => v > 0);
        if (durs.length >= 3) sleepConsistency = Math.round(Math.max(0, Math.min(100, 100 - sd(durs) * 0.6)));
      }
    }

    const recent3Sleep = sleepList.slice(0, 3).filter(r => r.dur > 0);
    const avg3Sleep = recent3Sleep.length >= 2 ? mean(recent3Sleep.map(r => r.dur)) : 0;
    const sleepVeryPoor = (sleepMin > 0 && sleepMin < 330) || (sleepMin > 0 && sleepMin < 360 && sleepConsistency != null && sleepConsistency < 65);
    const sleepShort = (sleepMin > 0 && sleepMin < 360) || (avg3Sleep > 0 && avg3Sleep < 390);
    const sleepIrregular = sleepConsistency != null && sleepConsistency < 65;
    const sleepLow = sleepShort || sleepIrregular || (sleepMin > 0 && sleepMin < 410);
    const sleepStatus = !sleepMin && sleepConsistency == null
      ? "No sleep synced"
      : sleepVeryPoor
        ? "Short night"
        : sleepShort && sleepIrregular
          ? "Short & irregular"
          : sleepShort
            ? "Shorter than usual"
            : sleepIrregular
              ? "Irregular schedule"
              : "Consistent & rested";

    // Signal 3: Cross-modality weekly volume progression from daily_load_ledger (fallback: cardio_sessions)
    const recentLedger = ledgerRows
      .map(r => ({
        day: normDay(r),
        mod: String(r?.mod || r?.modality || r?.type || r?.sport || r?.category || "activity").toLowerCase(),
        min: Number(r?.dur_min ?? r?.duration_min ?? r?.minutes ?? r?.dur ?? r?.total_min ?? r?.volume_min ?? 0) || 0,
        load: Number(r?.load ?? r?.total_load ?? r?.daily_load ?? r?.srpe ?? r?.trimp ?? r?.strain ?? r?.au ?? 0) || 0,
        dist: Number(r?.dist ?? r?.distance ?? 0) || 0
      }))
      .filter(r => r.day && r.day >= cut60 && r.day <= today && (r.min > 0 || r.load > 0));

    let wkMin = 0, prevWkMin = 0, wkLoad = 0, prevWkLoad = 0, volumeSource = "none";
    const modMap = new Map();
    const dailyLoadMap = new Map();

    if (recentLedger.length) {
      volumeSource = "daily_load_ledger";
      for (const r of recentLedger) {
        if (r.day >= cut7) {
          wkMin += r.min;
          wkLoad += r.load;
          const m = modMap.get(r.mod) || { mod: r.mod, min: 0, load: 0 };
          m.min += r.min;
          m.load += r.load;
          modMap.set(r.mod, m);
          dailyLoadMap.set(r.day, (dailyLoadMap.get(r.day) || 0) + (r.load || r.min));
        } else if (r.day >= cut14 && r.day < cut7) {
          prevWkMin += r.min;
          prevWkLoad += r.load;
        }
      }
      wkMin = Math.round(wkMin);
      prevWkMin = Math.round(prevWkMin);
      wkLoad = Math.round(wkLoad);
      prevWkLoad = Math.round(prevWkLoad);
    } else if (sess.length) {
      volumeSource = "cardio_sessions";
      for (const s of sess) {
        const d = dayKey(s.ts);
        const dur = Number(s.dur || 0);
        const ld = dur * (Number(s.rpe || 5));
        if (s.ts >= now - 7 * DAY) {
          wkMin += dur;
          wkLoad += ld;
          const mod = String(s.mod || "cardio").toLowerCase();
          const m = modMap.get(mod) || { mod, min: 0, load: 0 };
          m.min += dur;
          m.load += ld;
          modMap.set(mod, m);
          dailyLoadMap.set(d, (dailyLoadMap.get(d) || 0) + ld);
        } else if (s.ts >= now - 14 * DAY) {
          prevWkMin += dur;
          prevWkLoad += ld;
        }
      }
      wkMin = Math.round(wkMin);
      prevWkMin = Math.round(prevWkMin);
      wkLoad = Math.round(wkLoad);
      prevWkLoad = Math.round(prevWkLoad);
    }

    const modalities = [...modMap.values()]
      .map(m => ({ mod: m.mod, min: Math.round(m.min), load: Math.round(m.load) }))
      .sort((a, b) => (b.min - a.min) || (b.load - a.load));

    const wowPct = prevWkMin > 0
      ? Math.round(((wkMin - prevWkMin) / prevWkMin) * 100)
      : (prevWkLoad > 0 ? Math.round(((wkLoad - prevWkLoad) / prevWkLoad) * 100) : null);

    // Informational pacing note (no standalone 110% single-session spike alarm)
    let spikePct = 0, spikeMod = "", pacingNote = "";
    const latest = sess[0];
    if (latest && now - latest.ts <= 48 * 36e5) {
      const prior = sess.filter(s => s.id !== latest.id && s.ts < latest.ts && s.ts >= latest.ts - 30 * DAY);
      const useDist = (latest.dist || 0) > 0;
      const sameMod = prior.filter(s => s.mod === latest.mod && (useDist ? s.dist > 0 : s.dur > 0));
      const pool = sameMod.length >= 2 ? sameMod : prior.filter(s => (useDist ? s.dist > 0 : s.dur > 0));
      if (pool.length >= 2) {
        const curVal = useDist ? latest.dist : latest.dur;
        const maxPrior = Math.max(...pool.map(s => (useDist ? s.dist : s.dur)));
        if (maxPrior > 0 && curVal > maxPrior * 1.1) {
          spikePct = Math.round(((curVal - maxPrior) / maxPrior) * 100);
          spikeMod = latest.mod || "";
        }
      }
    } else if (recentLedger.length) {
      const sortedDays = [...new Set(recentLedger.map(r => r.day))].sort((a, b) => (a < b ? 1 : -1));
      const latestDay = sortedDays[0];
      if (latestDay && (latestDay === today || latestDay === yest)) {
        const curDayRows = recentLedger.filter(r => r.day === latestDay);
        const curVal = curDayRows.reduce((a, r) => a + (r.min || r.load), 0);
        const priorTotals = sortedDays
          .filter(d => d < latestDay && d >= cut30)
          .map(d => recentLedger.filter(r => r.day === d).reduce((a, r) => a + (r.min || r.load), 0))
          .filter(v => v > 0);
        if (priorTotals.length >= 2) {
          const maxPrior = Math.max(...priorTotals);
          if (maxPrior > 0 && curVal > maxPrior * 1.1) {
            spikePct = Math.round(((curVal - maxPrior) / maxPrior) * 100);
            spikeMod = curDayRows[0]?.mod || "";
          }
        }
      }
    }

    // Signal 4: Subjective check-in + life-context modes + monotony
    const feel = todayRow.feel || 0;
    const flags = parseFlags(todayRow.flags);
    const has = (k) => flags.includes(k);
    const muted = has("race");
    const protectMode = has("illness") || has("injury") || has("taper");

    let ledgerMonotony = false;
    if (dailyLoadMap.size >= 5) {
      const vals = [...dailyLoadMap.values()];
      const sVal = sd(vals);
      if (sVal > 0 && mean(vals) / sVal > 2.0) ledgerMonotony = true;
    }
    const monotonyFlag = Boolean(loadSnap?.monotonyFlag ?? state?.cardioLoad?.val?.monotonyFlag ?? ledgerMonotony);

    if (!muted && !protectMode) {
      if (spikePct >= 10) {
        const labelMod = spikeMod ? `${spikeMod} ` : "";
        pacingNote = `Pacing note: Your latest ${labelMod}session was a step longer than your recent month's typical high — allow a little extra recovery before your next hard effort.`;
      } else if (wowPct != null && wowPct >= 25 && (prevWkMin >= 60 || prevWkLoad >= 200)) {
        pacingNote = "Pacing note: Cross-modality weekly volume stepped up from last week — balance harder work with lighter recovery sessions.";
      }
    }

    // Plain-language actionable daily guidance engine (no raw numeric alerts)
    let status = "green", guidance = GUIDANCE.push, reason = "";
    if (muted) {
      status = "green";
      guidance = GUIDANCE.push;
      reason = "Race Day mute is active — trust your warmup, pacing, and feel today.";
    } else if (has("illness") || has("injury")) {
      status = "red";
      guidance = GUIDANCE.recover;
      const why = [has("illness") ? "illness" : "", has("injury") ? "injury" : ""].filter(Boolean).join(" and ");
      reason = `Recovery mode is active for ${why} — rest up while normal training load cues stay paused.`;
    } else if (has("taper")) {
      status = "green";
      guidance = GUIDANCE.easy;
      reason = "Taper mode is active — keep sessions light and crisp to arrive fresh.";
    } else if (twoSignalLow) {
      status = "red";
      guidance = GUIDANCE.recover;
      reason = "Overnight recovery signals point to extra fatigue — prioritize sleep, hydration, and rest or gentle mobility today.";
    } else if (sleepVeryPoor && (feel === 1 || effHrvBelow || has("sleep"))) {
      status = "red";
      guidance = GUIDANCE.recover;
      reason = "Short sleep paired with fatigue signals — prioritize extra sleep and low-stress recovery today.";
    } else if (monotonyFlag && feel === 1) {
      status = "red";
      guidance = GUIDANCE.recover;
      reason = "Repeated training strain paired with feeling tired — take a recovery day or very gentle movement to rebound.";
    } else if (effHrvBelow) {
      status = "amber";
      guidance = GUIDANCE.easy;
      reason = "Overnight recovery trend dipped below your usual range — keep today's session easy and conversational.";
    } else if (sleepLow || has("sleep")) {
      status = "amber";
      guidance = GUIDANCE.easy;
      reason = "Sleep duration or consistency was lighter than usual — favor lower-intensity work and an earlier bedtime tonight.";
    } else if (monotonyFlag) {
      status = "amber";
      guidance = GUIDANCE.easy;
      reason = "Recent days carried similar training strain across sessions — mix in an easy rhythm to keep fatigue low.";
    } else if (has("travel")) {
      status = "amber";
      guidance = GUIDANCE.easy;
      reason = "Travel mode is active — flexible, low-stress movement is plenty today while routine shifts.";
    } else if (feel === 1 || flags.length > 0) {
      status = "amber";
      guidance = GUIDANCE.easy;
      const why = [
        feel === 1 ? "feeling tired" : "",
        ...flags.map(f => FLAGS.find(x => x[0] === f)?.[1]?.toLowerCase() || f)
      ].filter(Boolean).join(", ");
      reason = `You noted ${why} — keep intensity easy and focus on recovery.`;
    } else {
      status = "green";
      guidance = GUIDANCE.push;
      if (cyclePreventedAlert) {
        reason = `Overnight shifts fit your ${cycleInfo.label} phase baseline, so you're clear to train as planned.`;
      } else if (hasBase || sleepMin > 0 || wkMin > 0) {
        reason = "Overnight recovery, sleep rhythm, and cross-modality training load all look steady for today's plan.";
      } else {
        reason = "No fatigue flags active — follow your planned session and sync sleep or overnight HRV to refine cues.";
      }
    }

    const next = {
      day: today,
      updatedAt: now,
      status,
      guidance,
      headline: guidance,
      reason,
      pacingNote,
      muted,
      wkMin,
      prevWkMin,
      wkLoad,
      prevWkLoad,
      wowPct,
      goal,
      modalities,
      volumeSource,
      spikePct,
      spikeMod,
      rmssd: curRmssd,
      lnRmssd: curRmssd > 0 ? +Math.log(curRmssd).toFixed(2) : null,
      rhr: curRhr,
      rhrDelta,
      hrvTrend,
      nights,
      sleepMin,
      sleepHours,
      sleepAvgMin,
      sleepConsistency,
      sleepStatus,
      feel,
      flags,
      monotonyFlag,
      cyclePhase: cycleInfo?.phase || null,
      cycleLabel: cycleInfo?.label || null,
      cycleAdjusted,
      signals: {
        autonomic: { rmssd: curRmssd, rhr: curRhr, trend: hrvTrend, nights, belowBaseline: effHrvBelow, rhrElevated: effRhrElevated },
        sleep: { durationMin: sleepMin, avgMin: sleepAvgMin, consistencyScore: sleepConsistency, status: sleepStatus },
        volume: { weekMin: wkMin, prevWeekMin: prevWkMin, weekLoad: wkLoad, prevWeekLoad: prevWkLoad, wowPct, modalities, monotonyFlag, pacingNote },
        subjective: { feel, flags, muted },
        cycle: { phase: cycleInfo?.phase || null, label: cycleInfo?.label || null, adjusted: cycleAdjusted }
      }
    };

    publish(next);
  };

  const saveGoal = async (g) => {
    const goal = Math.max(10, Math.round(+g || 150));
    await db.run(
      "INSERT INTO cardio_readiness(day,id,goal_min,ts) VALUES(?,?,?,?) ON CONFLICT(day) DO UPDATE SET goal_min=excluded.goal_min,ts=excluded.ts",
      [dayKey(), newId(), goal, Date.now()],
      "cardio:readiness"
    );
    toast?.(`Weekly goal set to ${goal} min`, "Readiness");
    refresh();
  };

  const saveFeel = async (feel) => {
    const nextFeel = st.val.feel === feel ? 0 : feel;
    await db.run(
      "INSERT INTO cardio_readiness(day,id,feel,ts) VALUES(?,?,?,?) ON CONFLICT(day) DO UPDATE SET feel=excluded.feel,ts=excluded.ts",
      [dayKey(), newId(), nextFeel, Date.now()],
      "cardio:readiness"
    );
    refresh();
  };

  const toggleFlag = async (key) => {
    const cur = st.val.flags || [];
    const next = cur.includes(key) ? cur.filter(x => x !== key) : [...cur, key];
    await db.run(
      "INSERT INTO cardio_readiness(day,id,flags,ts) VALUES(?,?,?,?) ON CONFLICT(day) DO UPDATE SET flags=excluded.flags,ts=excluded.ts",
      [dayKey(), newId(), JSON.stringify(next), Date.now()],
      "cardio:readiness"
    );
    refresh();
  };

  const volumeTrendText = (s) => {
    if (s.wowPct == null) return "First tracked week";
    if (s.wowPct >= 15) return "Building vs last week";
    if (s.wowPct <= -15) return "Lighter vs last week";
    return "Steady vs last week";
  };
  const sleepSummaryText = (s) => {
    if (!s.sleepHours && s.sleepConsistency == null) return "No sleep synced";
    const parts = [s.sleepStatus];
    if (s.sleepHours) parts.push(`${s.sleepHours}h`);
    if (s.sleepConsistency != null) parts.push(`Consistency ${s.sleepConsistency}/100`);
    return parts.join(" · ");
  };

  const box = "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem";

  const view = () => article({ style: box },
    () => {
      const s = st.val, col = COLORS[s.status] || "var(--ac)";
      const badge = s.muted
        ? "Race Day · Muted"
        : s.cycleAdjusted
          ? `${s.hrvTrend} · ${s.cycleLabel} adjusted`
          : s.hrvTrend;
      return div({ style: `border-left:4px solid ${col};padding-left:.55rem;display:grid;gap:.2rem` },
        div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
          b({ style: `color:${col}` }, s.guidance),
          small(badge)),
        small(s.reason),
        s.pacingNote ? small({ style: "opacity:.82" }, s.pacingNote) : null);
    },
    () => {
      const s = st.val, pct = Math.min(100, Math.round((s.wkMin / Math.max(1, s.goal)) * 100));
      const mix = s.modalities?.length
        ? s.modalities.slice(0, 4).map(m => `${m.mod} ${m.min ? `${m.min}m` : `${m.load} au`}`).join(" · ")
        : "";
      return div({ style: "display:grid;gap:.25rem" },
        div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
          small(b(`Weekly Volume: ${s.wkMin} / ${s.goal} min`)),
          small(volumeTrendText(s))),
        div({ style: "height:7px;border-radius:99px;background:var(--bd);overflow:hidden" },
          div({ style: `height:100%;width:${pct}%;background:var(--ac)` })),
        mix ? small(`Cross-modality mix: ${mix}`) : null,
        s.muted
          ? small("Overnight and sleep cues hidden while Race Day mute is enabled.")
          : small(`Overnight: ${s.hrvTrend} · Sleep: ${sleepSummaryText(s)}`));
    },
    div({ style: "display:grid;gap:.35rem" },
      div({ style: "display:flex;gap:.35rem;align-items:center;flex-wrap:wrap" },
        small(b("Today's Feel:")),
        ...FEELS.map(([v, txt]) => button({
          type: "button",
          style: () => st.val.feel === v ? "background:var(--ac);color:#fff" : "",
          onclick: () => saveFeel(v)
        }, txt))),
      div({ style: "display:flex;gap:.3rem;align-items:center;flex-wrap:wrap" },
        small("Context:"),
        ...FLAGS.map(([k, txt]) => button({
          type: "button",
          style: () => (st.val.flags || []).includes(k) ? "border-color:#d97706;color:#d97706;font-weight:600" : "opacity:.85",
          onclick: () => toggleFlag(k)
        }, txt)))),
    div({ style: "display:flex;gap:.5rem;align-items:center;flex-wrap:wrap" },
      label({ style: "font-size:.85rem" }, "Weekly Goal (min) ",
        input({ type: "number", min: 10, value: () => st.val.goal, style: "width:4.5rem", onchange: e => saveGoal(e.target.value) }))));

  const widgetView = () => article({ style: box },
    () => {
      const s = st.val, col = COLORS[s.status] || "var(--ac)";
      return div({ style: "display:flex;justify-content:space-between;align-items:baseline;gap:.4rem" },
        span(b({ style: `color:${col}` }, s.guidance), small(` — ${s.reason}`)));
    },
    () => {
      const s = st.val;
      return small(`Weekly: ${s.wkMin}/${s.goal} min · Sleep: ${s.sleepStatus}${s.cycleAdjusted ? " · Cycle-adjusted" : ""}`);
    },
    () => {
      const s = st.val;
      if (s.muted) {
        return div({ style: "display:flex;gap:.35rem;align-items:center;flex-wrap:wrap" },
          small("Race Day mute active"),
          button({ type: "button", style: "padding:.15rem .45rem;font-size:.8rem", onclick: () => toggleFlag("race") }, "Unmute"));
      }
      if (!s.feel) {
        return div({ style: "display:flex;gap:.3rem;align-items:center;flex-wrap:wrap" },
          small("Check in:"),
          ...FEELS.map(([v, txt]) => button({ type: "button", style: "padding:.15rem .45rem;font-size:.8rem", onclick: () => saveFeel(v) }, txt)));
      }
      return small(`Overnight: ${s.hrvTrend} · Feel: ${FEELS.find(f => f[0] === s.feel)?.[1] || "--"}${s.pacingNote ? " · Pacing note active" : ""}`);
    });

  unsubs.push(
    on("cardio:load", d => { loadSnap = d; refresh(); }),
    on("biometrics:daily", d => { bioSnap = d; refresh(); }),
    on("sleep:updated", () => refresh()),
    on("load:updated", () => refresh()),
    on("cycle:phase", d => { cycleSnap = d; refresh(); }),
    on("cycle:updated", d => { cycleSnap = d; refresh(); }),
    on("db:changed", d => {
      const t = String(d?.tag || "");
      if (!t || /^(cardio:log|cardio:readiness|hrv|biometrics|sleep|load|daily_load|cycle|readiness)/i.test(t)) refresh();
    })
  );
  init().then(refresh);

  return {
    id: "cardio-readiness",
    view,
    widget: { label: "Readiness", view: widgetView },
    dispose() {
      disposed = true;
      unsubs.splice(0).forEach(u => u?.());
    }
  };
};
