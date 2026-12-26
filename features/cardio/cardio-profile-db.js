/**
- @fileoverview Persists athlete heart-rate zone thresholds, calibration provenance, rolling resting HR baselines, and passive auto-calibration suggestions in SQLite cardio_profile and cardio_rhr_samples.
- Hydrates Tanaka defaults into null-safe state.cardioProf on startup, broadcasts updates via cardio:prof events, and runs passive HR/LTHR/RHR detection across workout logs, synced readiness records, and biometrics:daily events.
- Functions as an independently deletable, zero-import cartridge with loop-safe syncing and full listener cleanup in dispose().
 */
export default ({ van, tags, toast, db, state, emit, on }) => {
  const { article, div, button, b, small } = tags, unsubs = [];
  const tanaka = (age) => Math.round(208 - 0.7 * Math.max(10, Math.min(100, +age || 35)));
  const CUES = [
    ["Recovery", "Easy conversation"],
    ["Aerobic", "Full sentences"],
    ["Tempo", "Short phrases"],
    ["Threshold", "Few words only"],
    ["Max", "Unable to talk"]
  ];
  const calcZones = (p) => {
    const mhr = +p.mhr || tanaka(p.age), rhr = +p.rhr || 0, lthr = +p.lthr || 0;
    const mode = p.method === "lthr" && lthr > 0 ? "lthr" : p.method === "hrr" && rhr > 0 && mhr > rhr ? "hrr" : "pct_max";
    const mins = mode === "hrr"
      ? [.5, .6, .7, .8, .9].map(k => Math.round(rhr + k * (mhr - rhr)))
      : mode === "lthr"
        ? [.81, .89, .93, .99, 1.06].map(k => Math.round(k * lthr))
        : [.5, .6, .7, .8, .9].map(k => Math.round(k * mhr));
    return mins.map((min, i) => ({ z: i + 1, min, max: i < 4 ? mins[i + 1] - 1 : Math.max(min, mhr), label: CUES[i][0], cue: CUES[i][1] }));
  };
  const DEF = () => {
    const base = { age: 35, rhr: 0, rhrBaseline: 0, mhr: tanaka(35), lthr: 0, method: "pct_max", source: "default", pbOptIn: false, pendingSuggestion: null, dismissed: {} };
    return { ...base, zones: calcZones(base) };
  };
  const norm = (p = {}) => {
    const age = Math.max(10, Math.min(100, +p.age || 35));
    const rhr = Math.max(0, +p.rhr || 0);
    const rhrBaseline = Math.max(0, Math.round(+p.rhrBaseline || 0));
    const mhr = Math.max(100, +p.mhr || tanaka(age));
    const lthr = Math.max(0, +p.lthr || 0);
    const method = ["pct_max", "hrr", "lthr"].includes(p.method) ? p.method : (rhr > 0 && mhr > rhr ? "hrr" : lthr > 0 ? "lthr" : "pct_max");
    const source = ["default", "age_tanaka", "auto_calibrated", "manual"].includes(p.source) ? p.source : "default";
    const base = { age, rhr, rhrBaseline, mhr, lthr, method, source, pbOptIn: !!p.pbOptIn, pendingSuggestion: p.pendingSuggestion || null, dismissed: p.dismissed && typeof p.dismissed === "object" ? p.dismissed : {} };
    return { ...base, zones: calcZones(base) };
  };
  const parseJson = (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch { return fb; } };
  const isoDay = (ts) => {
    const d = new Date(ts);
    return (Number.isNaN(d.getTime()) ? new Date() : d).toISOString().slice(0, 10);
  };
  const extractDailyRhr = (payload) => {
    if (!payload) return [];
    const list = Array.isArray(payload) ? payload
      : Array.isArray(payload.days) ? payload.days
      : Array.isArray(payload.entries) ? payload.entries
      : Array.isArray(payload.records) ? payload.records
      : Array.isArray(payload.items) ? payload.items
      : [payload];
    const out = [];
    for (const x of list) {
      if (!x || typeof x !== "object") continue;
      const raw = x.rhr ?? x.restingHr ?? x.resting_hr ?? x.restingHR ?? x.restingHeartRate ?? x.heartRateResting ?? x.metrics?.rhr ?? x.metrics?.restingHr ?? x.metrics?.resting_hr;
      const rhr = Math.round(+raw || 0);
      if (rhr <= 30 || rhr >= 110) continue;
      const ts = +(x.ts ?? x.timestamp ?? x.updatedAt) || Date.now();
      const day = typeof x.day === "string" && /^\d{4}-\d{2}-\d{2}/.test(x.day) ? x.day.slice(0, 10)
        : typeof x.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(x.date) ? x.date.slice(0, 10)
        : isoDay(ts);
      out.push({ day, rhr, ts, source: typeof x.source === "string" && x.source ? x.source : "biometrics:daily" });
    }
    return out;
  };
  const prof = van.state(DEF()), savedAt = van.state(0);
  let syncing = false, loaded = false, disposed = false;

  const init = async () => {
    await db.run("CREATE TABLE IF NOT EXISTS cardio_profile(id TEXT PRIMARY KEY,rhr INTEGER,mhr INTEGER,lthr INTEGER,pb_opt_in INTEGER,ts INTEGER,age INTEGER,method TEXT,source TEXT,pending_json TEXT,dismissed_json TEXT,rhr_baseline INTEGER)", [], "cardio:init");
    for (const col of ["age INTEGER", "method TEXT", "source TEXT", "pending_json TEXT", "dismissed_json TEXT", "rhr_baseline INTEGER"]) {
      try { await db.run(`ALTER TABLE cardio_profile ADD COLUMN ${col}`, [], "cardio:init"); } catch {}
    }
    await db.run("CREATE TABLE IF NOT EXISTS cardio_rhr_samples(id TEXT PRIMARY KEY,day TEXT UNIQUE,rhr INTEGER,source TEXT,ts INTEGER)", [], "cardio:init");
  };
  const broadcast = (p) => {
    if (disposed) return;
    syncing = true;
    prof.val = p;
    try { if (state?.cardioProf) state.cardioProf.val = p; } catch {}
    emit("cardio:prof", p);
    syncing = false;
  };
  const save = async (p, quiet = false) => {
    if (disposed) return;
    const n = norm(p), ts = Date.now();
    await db.run(
      "INSERT INTO cardio_profile(id,rhr,mhr,lthr,pb_opt_in,ts,age,method,source,pending_json,dismissed_json,rhr_baseline) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET rhr=excluded.rhr,mhr=excluded.mhr,lthr=excluded.lthr,pb_opt_in=excluded.pb_opt_in,ts=excluded.ts,age=excluded.age,method=excluded.method,source=excluded.source,pending_json=excluded.pending_json,dismissed_json=excluded.dismissed_json,rhr_baseline=excluded.rhr_baseline",
      ["default", n.rhr, n.mhr, n.lthr, n.pbOptIn ? 1 : 0, ts, n.age, n.method, n.source, n.pendingSuggestion ? JSON.stringify(n.pendingSuggestion) : null, JSON.stringify(n.dismissed), n.rhrBaseline],
      "cardio:prof"
    );
    if (disposed) return;
    savedAt.val = ts;
    broadcast(n);
    if (!quiet) toast("Zone profile saved to SQLite", "Profile");
  };
  const load = async () => {
    if (disposed) return;
    const r = (await db.query("SELECT * FROM cardio_profile WHERE id='default'"))?.[0];
    if (disposed) return;
    if (r) {
      const legacyDefault = !r.source && r.rhr === 58 && r.mhr === 190 && !r.lthr;
      savedAt.val = r.ts || 0;
      broadcast(norm({
        age: r.age || 35,
        rhr: legacyDefault ? 0 : (r.rhr || 0),
        rhrBaseline: r.rhr_baseline || 0,
        mhr: legacyDefault ? tanaka(35) : (r.mhr || tanaka(r.age || 35)),
        lthr: r.lthr || 0,
        method: r.method || (legacyDefault ? "pct_max" : (r.rhr > 0 && r.mhr > r.rhr ? "hrr" : r.lthr > 0 ? "lthr" : "pct_max")),
        source: r.source || (legacyDefault ? "default" : "manual"),
        pbOptIn: !!r.pb_opt_in,
        pendingSuggestion: parseJson(r.pending_json, null),
        dismissed: parseJson(r.dismissed_json, {})
      }));
    } else {
      await save(DEF(), true);
    }
    loaded = true;
  };
  const computeRollingRhr = async () => {
    const byDay = new Map();
    const collect = (rows) => {
      for (const r of rows || []) {
        const v = Math.round(+r?.rhr || 0);
        if (v <= 30 || v >= 110) continue;
        const ts = +r.ts || 0;
        const day = typeof r.day === "string" && r.day ? r.day.slice(0, 10) : isoDay(ts || Date.now());
        const prev = byDay.get(day);
        if (!prev || ts >= prev.ts) byDay.set(day, { day, rhr: v, ts });
      }
    };
    try { collect(await db.query("SELECT day,rhr,ts FROM cardio_rhr_samples WHERE rhr > 30 AND rhr < 110 ORDER BY day DESC, ts DESC LIMIT 14")); } catch {}
    try { collect(await db.query("SELECT day,rhr,ts FROM cardio_readiness WHERE rhr > 30 AND rhr < 110 ORDER BY day DESC, ts DESC LIMIT 14")); } catch {}
    const win = [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day) || b.ts - a.ts).slice(0, 7);
    if (!win.length) return { baseline: 0, count: 0 };
    return { baseline: Math.round(win.reduce((s, x) => s + x.rhr, 0) / win.length), count: win.length };
  };
  const detectCalibration = async () => {
    if (!loaded || disposed) return;
    const cur = prof.val, dis = cur.dismissed || {};
    let nextSug = null;
    try {
      const rows = (await db.query("SELECT ts,dur,avg_hr,max_hr,rpe FROM cardio_sessions ORDER BY ts DESC LIMIT 10")) || [];
      const peaks = rows.filter(r => (r.dur || 0) >= 5 && r.max_hr >= 120 && r.max_hr <= 225).map(r => Math.round(r.max_hr));
      const peak = peaks.length ? Math.max(...peaks) : 0;
      if (peak >= cur.mhr + 3 && !dis[`mhr:${peak}`]) {
        nextSug = { field: "mhr", value: peak, label: `New Peak HR (${peak} bpm) observed in recent workout`, detectedAt: Date.now() };
      } else {
        const threshCandidates = rows
          .filter(r => (r.dur || 0) >= 20 && (r.dur || 0) <= 75 && r.avg_hr >= 110 && r.avg_hr < cur.mhr && ((r.rpe || 0) >= 8 || r.avg_hr >= cur.mhr * 0.85))
          .map(r => Math.round(r.dur < 30 ? r.avg_hr * 0.95 : r.avg_hr));
        const estLthr = threshCandidates.length ? Math.max(...threshCandidates) : 0;
        if (estLthr >= (cur.lthr || 0) + 3 && estLthr < cur.mhr && !dis[`lthr:${estLthr}`]) {
          nextSug = { field: "lthr", value: estLthr, label: `Sustained effort suggests LTHR of ${estLthr} bpm`, detectedAt: Date.now() };
        }
      }
    } catch {}
    const { baseline: rollingRhr, count: sampleCount } = await computeRollingRhr();
    if (!nextSug && rollingRhr && (cur.rhr <= 0 || Math.abs(rollingRhr - cur.rhr) >= 4) && !dis[`rhr:${rollingRhr}`]) {
      const suffix = sampleCount > 1 ? ` (${sampleCount}d avg)` : "";
      nextSug = {
        field: "rhr",
        value: rollingRhr,
        label: cur.rhr <= 0
          ? `Resting HR baseline (${rollingRhr} bpm${suffix}) — upgrade to Karvonen HRR`
          : `Rolling Resting HR shifted to ${rollingRhr} bpm${suffix}`,
        detectedAt: Date.now()
      };
    }
    const prev = cur.pendingSuggestion;
    const sugChanged = !!(nextSug && (!prev || prev.field !== nextSug.field || prev.value !== nextSug.value));
    const baseChanged = !!(rollingRhr && rollingRhr !== cur.rhrBaseline);
    if ((sugChanged || baseChanged) && !disposed) {
      await save({
        ...cur,
        rhrBaseline: rollingRhr || cur.rhrBaseline,
        pendingSuggestion: sugChanged ? nextSug : cur.pendingSuggestion
      }, true);
    }
  };
  const ingestBiometricsDaily = async (payload) => {
    const entries = extractDailyRhr(payload);
    if (!entries.length || disposed) return;
    await ready;
    if (disposed) return;
    try {
      for (const e of entries) {
        await db.run(
          "INSERT INTO cardio_rhr_samples(id,day,rhr,source,ts) VALUES(?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET rhr=excluded.rhr,source=excluded.source,ts=excluded.ts",
          [crypto.randomUUID(), e.day, e.rhr, e.source, e.ts],
          "cardio:rhr"
        );
      }
      await detectCalibration();
    } catch {}
  };

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.35rem" },
    div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap" },
      b("Profile Storage"),
      button({ type: "button", onclick: () => save(DEF()) }, "Reset to Tanaka Default")),
    small(() => `Source: ${prof.val.source} · Method: ${prof.val.method.toUpperCase()} · MaxHR ${prof.val.mhr} bpm${prof.val.rhr ? ` · RHR ${prof.val.rhr}` : ""}${prof.val.rhrBaseline ? ` · RHR Base ${prof.val.rhrBaseline}` : ""}${prof.val.lthr ? ` · LTHR ${prof.val.lthr}` : ""}`),
    small(() => savedAt.val ? `Synced to SQLite at ${new Date(savedAt.val).toLocaleTimeString()}` : "Using default Tanaka profile"));

  const ready = init().then(load).then(detectCalibration).catch(() => {});
  unsubs.push(
    on("cardio:prof", p => { if (!syncing && loaded && p) save({ rhrBaseline: prof.val.rhrBaseline, ...p }, true); }),
    on("biometrics:daily", d => { ingestBiometricsDaily(d); }),
    on("db:changed", d => {
      if (d?.tag === "cardio:prof" && !syncing) load();
      if (d?.tag === "cardio:log" || d?.tag === "cardio:readiness" || d?.tag === "biometrics:daily") detectCalibration();
    })
  );
  return { id: "cardio-profile-db", view, dispose() { disposed = true; unsubs.splice(0).forEach(u => u?.()); } };
};
