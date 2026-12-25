/**
 * @fileoverview Persists athlete heart-rate zone thresholds, calibration provenance, and passive auto-calibration suggestions in SQLite cardio_profile.
 * Hydrates Tanaka defaults into null-safe state.cardioProf on startup, broadcasts updates via cardio:prof events, and runs passive HR/LTHR/RHR detection on workout logs and synced readiness records.
 * Functions as an independently deletable, zero-import cartridge with loop-safe syncing and full listener cleanup in dispose().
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
    const base = { age: 35, rhr: 0, mhr: tanaka(35), lthr: 0, method: "pct_max", source: "default", pbOptIn: false, pendingSuggestion: null, dismissed: {} };
    return { ...base, zones: calcZones(base) };
  };
  const norm = (p = {}) => {
    const age = Math.max(10, Math.min(100, +p.age || 35));
    const rhr = Math.max(0, +p.rhr || 0);
    const mhr = Math.max(100, +p.mhr || tanaka(age));
    const lthr = Math.max(0, +p.lthr || 0);
    const method = ["pct_max", "hrr", "lthr"].includes(p.method) ? p.method : (rhr > 0 && mhr > rhr ? "hrr" : lthr > 0 ? "lthr" : "pct_max");
    const source = ["default", "age_tanaka", "auto_calibrated", "manual"].includes(p.source) ? p.source : "default";
    const base = { age, rhr, mhr, lthr, method, source, pbOptIn: !!p.pbOptIn, pendingSuggestion: p.pendingSuggestion || null, dismissed: p.dismissed && typeof p.dismissed === "object" ? p.dismissed : {} };
    return { ...base, zones: calcZones(base) };
  };
  const parseJson = (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch { return fb; } };
  const prof = van.state(DEF()), savedAt = van.state(0);
  let syncing = false, loaded = false;

  const init = async () => {
    await db.run("CREATE TABLE IF NOT EXISTS cardio_profile(id TEXT PRIMARY KEY,rhr INTEGER,mhr INTEGER,lthr INTEGER,pb_opt_in INTEGER,ts INTEGER,age INTEGER,method TEXT,source TEXT,pending_json TEXT,dismissed_json TEXT)", [], "cardio:init");
    for (const col of ["age INTEGER", "method TEXT", "source TEXT", "pending_json TEXT", "dismissed_json TEXT"]) {
      try { await db.run(`ALTER TABLE cardio_profile ADD COLUMN ${col}`, [], "cardio:init"); } catch {}
    }
  };
  const broadcast = (p) => {
    syncing = true;
    prof.val = p;
    try { if (state?.cardioProf) state.cardioProf.val = p; } catch {}
    emit("cardio:prof", p);
    syncing = false;
  };
  const save = async (p, quiet = false) => {
    const n = norm(p), ts = Date.now();
    await db.run(
      "INSERT INTO cardio_profile(id,rhr,mhr,lthr,pb_opt_in,ts,age,method,source,pending_json,dismissed_json) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET rhr=excluded.rhr,mhr=excluded.mhr,lthr=excluded.lthr,pb_opt_in=excluded.pb_opt_in,ts=excluded.ts,age=excluded.age,method=excluded.method,source=excluded.source,pending_json=excluded.pending_json,dismissed_json=excluded.dismissed_json",
      ["default", n.rhr, n.mhr, n.lthr, n.pbOptIn ? 1 : 0, ts, n.age, n.method, n.source, n.pendingSuggestion ? JSON.stringify(n.pendingSuggestion) : null, JSON.stringify(n.dismissed)],
      "cardio:prof"
    );
    savedAt.val = ts;
    broadcast(n);
    if (!quiet) toast("Zone profile saved to SQLite", "Profile");
  };
  const load = async () => {
    const r = (await db.query("SELECT * FROM cardio_profile WHERE id='default'"))?.[0];
    if (r) {
      const legacyDefault = !r.source && r.rhr === 58 && r.mhr === 190 && !r.lthr;
      savedAt.val = r.ts || 0;
      broadcast(norm({
        age: r.age || 35,
        rhr: legacyDefault ? 0 : (r.rhr || 0),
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
  const detectCalibration = async () => {
    if (!loaded) return;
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
    if (!nextSug) {
      try {
        const rr = (await db.query("SELECT rhr FROM cardio_readiness WHERE rhr > 30 AND rhr < 110 ORDER BY day DESC, ts DESC LIMIT 1"))?.[0];
        const syncRhr = rr ? Math.round(rr.rhr) : 0;
        if (syncRhr && (cur.rhr <= 0 || Math.abs(syncRhr - cur.rhr) >= 4) && !dis[`rhr:${syncRhr}`]) {
          nextSug = { field: "rhr", value: syncRhr, label: `Synced Resting HR (${syncRhr} bpm) — upgrade to Karvonen HRR`, detectedAt: Date.now() };
        }
      } catch {}
    }
    const prev = cur.pendingSuggestion;
    if (nextSug && (!prev || prev.field !== nextSug.field || prev.value !== nextSug.value)) {
      await save({ ...cur, pendingSuggestion: nextSug }, true);
    }
  };

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.35rem" },
    div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap" },
      b("Profile Storage"),
      button({ type: "button", onclick: () => save(DEF()) }, "Reset to Tanaka Default")),
    small(() => `Source: ${prof.val.source} · Method: ${prof.val.method.toUpperCase()} · MaxHR ${prof.val.mhr} bpm${prof.val.rhr ? ` · RHR ${prof.val.rhr}` : ""}${prof.val.lthr ? ` · LTHR ${prof.val.lthr}` : ""}`),
    small(() => savedAt.val ? `Synced to SQLite at ${new Date(savedAt.val).toLocaleTimeString()}` : "Using default Tanaka profile"));

  unsubs.push(
    on("cardio:prof", p => { if (!syncing && loaded && p) save(p, true); }),
    on("db:changed", d => {
      if (d?.tag === "cardio:prof" && !syncing) load();
      if (d?.tag === "cardio:log" || d?.tag === "cardio:readiness") detectCalibration();
    })
  );
  init().then(load).then(detectCalibration);
  return { id: "cardio-profile-db", view, dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
