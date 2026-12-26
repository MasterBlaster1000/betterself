/**
 * @fileoverview Computes 28-day gated AR(1)-prewhitened correlations with Benjamini-Hochberg FDR correction between daily sRPE load and next-day biometrics.
 * Automatically triggers historical backfill calculation when 28+ days of wearable data are synced via cardio-sync.js so users do not wait 28 calendar days.
 * Translates statistically significant findings into structured plain-language takeaways on null-safe state.loadInsights and emits analytics:load_insights payloads.
 * Operating as a headless, air-gapped analytics cartridge, it recalculates on db:changed, analytics:sync, and cardio-sync events, clearing all listeners on dispose.
 */
export default ({ db, state, emit, on }) => {
  const { min, max, abs, sqrt, exp, round, floor } = Math, N = 28;
  const M = [
    ["sleep_min", "Next-Night Sleep", "m", "next-night sleep"],
    ["sleep_qual", "Sleep Quality", "pt", "sleep quality"],
    ["rmssd_raw", "Next-AM RMSSD", "ms", "next-day HRV"]
  ];
  const KEYS = ["srpe_load", "sleep_min", "sleep_qual", "rmssd_raw"];
  const avg = a => a.reduce((s, v) => s + v, 0) / a.length;
  const ctr = a => { const m = avg(a); return a.map(v => v - m); };
  const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0), cl = (v, m) => max(-m, min(m, v));
  const num = v => (v != null && v !== "" && Number.isFinite(+v) ? +v : null);
  const uuid = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const isoDay = v => {
    if (v == null) return null;
    if (typeof v === "string") {
      const m = v.match(/^(\d{4}-\d{2}-\d{2})/);
      if (m) return m[1];
    }
    const t = typeof v === "number" ? (v < 1e12 ? v * 1e3 : v) : Date.parse(v);
    return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
  };
  const nextDay = d => new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10);
  const whiten = a => {
    const c = ctr(a), c0 = c.slice(0, -1), c1 = c.slice(1), d = dot(c0, c0);
    const p = d > 1e-9 ? cl(dot(c1, c0) / d, 0.95) : 0;
    return [p, ctr(c1.map((v, i) => v - p * c0[i]))];
  };
  const roundStep = v => (v >= 200 ? round(v / 50) * 50 : v >= 50 ? round(v / 25) * 25 : v >= 10 ? round(v / 5) * 5 : round(v));
  const pickThreshold = x => {
    const pos = x.filter(v => v > 0).sort((a, b) => a - b);
    const s = pos.length >= 4 ? pos : [...x].sort((a, b) => a - b);
    let thr = roundStep(s[min(s.length - 1, floor(s.length * 0.75))]);
    if (!x.some(v => v >= thr) || !x.some(v => v < thr)) thr = roundStep(s[floor(s.length / 2)]);
    if (!x.some(v => v >= thr) || !x.some(v => v < thr)) thr = s[floor(s.length / 2)];
    return thr;
  };
  const normalizeRec = r => {
    if (!r || typeof r !== "object") return null;
    const day = isoDay(r.day ?? r.date ?? r.recorded_at ?? r.started_at ?? r.ts ?? r.timestamp);
    if (!day) return null;
    const dur = num(r.duration_min ?? r.duration_minutes ?? r.minutes);
    const rpe = num(r.rpe ?? r.session_rpe);
    const srpe_load = num(r.srpe_load ?? r.srpe ?? r.cardio_load ?? r.trimp ?? r.load ?? r.tss ?? (dur != null && rpe != null ? dur * rpe : null));
    const sleepHrs = num(r.sleep_hours ?? r.sleep_hrs);
    const sleep_min = num(r.sleep_min ?? r.sleep_minutes ?? r.sleep_duration_min ?? (sleepHrs != null ? sleepHrs * 60 : null));
    const sleep_qual = num(r.sleep_qual ?? r.sleep_quality ?? r.sleep_score);
    const rmssd_raw = num(r.rmssd_raw ?? r.rmssd ?? r.hrv_rmssd ?? r.hrv);
    if (srpe_load == null && sleep_min == null && sleep_qual == null && rmssd_raw == null) return null;
    return { day, srpe_load, sleep_min, sleep_qual, rmssd_raw };
  };
  const aggregateDays = rows => {
    const m = new Map();
    for (const raw of rows) {
      const r = normalizeRec(raw);
      if (!r) continue;
      let a = m.get(r.day);
      if (!a) m.set(r.day, a = { day: r.day, srpe_load: null, sm: [], sq: [], hr: [] });
      if (r.srpe_load != null) a.srpe_load = (a.srpe_load ?? 0) + r.srpe_load;
      if (r.sleep_min != null) a.sm.push(r.sleep_min);
      if (r.sleep_qual != null) a.sq.push(r.sleep_qual);
      if (r.rmssd_raw != null) a.hr.push(r.rmssd_raw);
    }
    return [...m.values()].map(a => ({
      day: a.day,
      srpe_load: a.srpe_load,
      sleep_min: a.sm.length ? avg(a.sm) : null,
      sleep_qual: a.sq.length ? avg(a.sq) : null,
      rmssd_raw: a.hr.length ? avg(a.hr) : null
    }));
  };
  const query = async (sql, p = []) => (typeof db?.query === "function" ? db.query(sql, p) : []);
  const write = async (sql, p = []) => (
    typeof db?.run === "function" ? db.run(sql, p) :
    typeof db?.exec === "function" ? db.exec(sql, p) :
    query(sql, p)
  );
  const extractPayload = evt => {
    if (!evt) return [];
    if (Array.isArray(evt)) return evt;
    const src = evt.records ?? evt.rows ?? evt.days ?? evt.history ?? evt.entries ?? evt.sessions ?? evt.data;
    return Array.isArray(src) ? src : [];
  };
  const isCardioSyncEvt = (evt, forced) => Boolean(
    forced || evt?.backfill || evt?.historical ||
    /cardio|wearable/i.test(String(evt?.source ?? evt?.origin ?? evt?.cartridge ?? evt?.table ?? ""))
  );
  const filterMissing = (rows, by) => rows.filter(r => {
    const cur = by.get(r.day);
    return !cur || KEYS.some(k => cur[k] == null && r[k] != null);
  });

  let disposed = false, running = false, writing = false, pending = null, prevCount = null;

  const upsertLedger = async rows => {
    if (!rows.length || !db) return 0;
    writing = true;
    let changed = 0;
    try {
      let info = [];
      try { info = await query(`PRAGMA table_info(daily_load_ledger)`); } catch {}
      if (!info.length) {
        await write(`CREATE TABLE IF NOT EXISTS daily_load_ledger (id TEXT PRIMARY KEY, day TEXT UNIQUE NOT NULL, srpe_load REAL, sleep_min REAL, sleep_qual REAL, rmssd_raw REAL)`);
        try { info = await query(`PRAGMA table_info(daily_load_ledger)`); } catch {}
      }
      const cols = new Set(info.map(c => c.name));
      const fields = KEYS.filter(k => !cols.size || cols.has(k));
      const hasId = !cols.size || cols.has("id");
      try { await write(`CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_load_ledger_day ON daily_load_ledger(day)`); } catch {}
      const insCols = [...(hasId ? ["id"] : []), "day", ...fields];
      const ph = insCols.map(() => "?").join(", ");
      const upd = fields.map(k => `${k} = COALESCE(daily_load_ledger.${k}, excluded.${k})`).join(", ");
      const sql = `INSERT INTO daily_load_ledger (${insCols.join(", ")}) VALUES (${ph}) ON CONFLICT(day) DO UPDATE SET ${upd}`;
      const fbIns = `INSERT OR IGNORE INTO daily_load_ledger (${insCols.join(", ")}) VALUES (${ph})`;
      const fbUpd = `UPDATE daily_load_ledger SET ${fields.map(k => `${k} = COALESCE(${k}, ?)`).join(", ")} WHERE day = ?`;
      for (const r of rows) {
        if (disposed) break;
        const vals = [...(hasId ? [uuid()] : []), r.day, ...fields.map(k => r[k])];
        try {
          await write(sql, vals);
          changed++;
        } catch {
          try {
            await write(fbIns, vals);
            await write(fbUpd, [...fields.map(k => r[k]), r.day]);
            changed++;
          } catch {}
        }
      }
    } finally {
      writing = false;
    }
    return changed;
  };

  const backfillFromTables = async by => {
    let tables = [];
    try { tables = await query(`SELECT name FROM sqlite_master WHERE type = 'table'`); } catch { return 0; }
    const candidates = tables
      .map(t => t?.name)
      .filter(n => n && n !== "daily_load_ledger" && !n.startsWith("sqlite_") && /^[A-Za-z0-9_]+$/.test(n) && /cardio|wearable|biometric|health|hrv|sleep/i.test(n));
    const collected = [];
    for (const tbl of candidates) {
      if (disposed) return 0;
      try {
        const rows = await query(`SELECT * FROM "${tbl}"`);
        if (rows?.length) collected.push(...rows);
      } catch {}
    }
    const agg = aggregateDays(collected);
    if (!agg.length) return 0;
    const mergedDays = new Set([...by.keys(), ...agg.map(r => r.day)]).size;
    if (mergedDays < N && by.size < N) return 0;
    return upsertLedger(filterMissing(agg, by));
  };

  const formatTakeaway = (item, stats, backfilled) => {
    const { k, u, n, gated, sig, q, plain } = item;
    if (gated) {
      const rem = N - n;
      return {
        takeaway: `Needs ${rem} more paired ${rem === 1 ? "day" : "days"} (${n}/${N}) to assess how session sRPE affects ${plain}`,
        summary: { metric: plain, status: "gated", remainingDays: rem, pairedDays: n, minDays: N, backfilled }
      };
    }
    const { thr, slope, absDelta, pctDelta, hasBaseY } = stats;
    const roundedPct = Number.isFinite(pctDelta) ? +pctDelta.toFixed(1) : 0;
    const roundedAbs = Number.isFinite(absDelta) ? +absDelta.toFixed(2) : 0;
    if (!sig) {
      return {
        takeaway: `No consistent link found between session sRPE and ${plain} across ${n} paired days`,
        summary: {
          metric: plain, status: "not_significant", direction: "neutral",
          threshold: thr, pctDelta: roundedPct, absDelta: roundedAbs, unit: u,
          pairedDays: n, confidence: "low", backfilled
        }
      };
    }
    const neg = slope < 0;
    const verb = neg ? "reduce" : (k === "sleep_qual" ? "improve" : "increase");
    const mag = abs(pctDelta);
    const effectTxt = hasBaseY
      ? (mag >= 1 ? `~${round(mag)}%` : mag >= 0.1 ? `~${mag.toFixed(1)}%` : "<1%")
      : `~${abs(absDelta).toFixed(1)} ${u}`;
    return {
      takeaway: `Sessions with sRPE over ${thr} tended to ${verb} your ${plain} by ${effectTxt}`,
      summary: {
        metric: plain, status: "significant", direction: neg ? "reduce" : "increase",
        threshold: thr, pctDelta: roundedPct, absDelta: roundedAbs, unit: u,
        pairedDays: n, confidence: q < 0.01 ? "high" : "moderate", backfilled
      }
    };
  };

  const run = async (evt = null, forcedCardio = false) => {
    if (disposed) return;
    if (running) { pending = { evt, forcedCardio: forcedCardio || pending?.forcedCardio }; return; }
    running = true;
    try {
      const cardioEvt = isCardioSyncEvt(evt, forcedCardio);
      let list = [];
      try { list = await query(`SELECT * FROM daily_load_ledger ORDER BY day ASC`); } catch {}
      if (disposed) return;

      let by = new Map(list.map(r => [r.day, r]));
      let backfilledCount = 0;

      const payloadRows = filterMissing(aggregateDays(extractPayload(evt)), by);
      if (payloadRows.length) {
        backfilledCount += await upsertLedger(payloadRows);
        if (disposed) return;
        if (backfilledCount > 0) {
          try { list = await query(`SELECT * FROM daily_load_ledger ORDER BY day ASC`); } catch {}
          by = new Map(list.map(r => [r.day, r]));
        }
      }

      if (cardioEvt || list.length < N) {
        const added = await backfillFromTables(by);
        if (disposed) return;
        if (added > 0) {
          backfilledCount += added;
          try { list = await query(`SELECT * FROM daily_load_ledger ORDER BY day ASC`); } catch {}
          by = new Map(list.map(r => [r.day, r]));
        }
      }

      const spanDays = list.length >= 2 ? round((Date.parse(list[list.length - 1].day) - Date.parse(list[0].day)) / 864e5) + 1 : list.length;
      const statsMap = new Map();

      const res = M.map(([k, lbl, u, plain]) => {
        const x = [], y = [];
        for (const r of list) {
          const load = num(r.srpe_load ?? r.cardio_load ?? r.trimp);
          const v = num(by.get(nextDay(r.day))?.[k]);
          if (load != null && v != null) x.push(load), y.push(v);
        }
        const n = x.length;
        if (n < N) return { k, lbl, u, n, gated: true, sig: false, plain };
        const [px, dx] = whiten(x), [py, dy] = whiten(y);
        const sxy = dot(dx, dy), sxx = dot(dx, dx), syy = dot(dy, dy);
        const r = min(sxx, syy) > 1e-9 ? cl(sxy / sqrt(sxx * syy), 0.9999) : 0;
        const df = dx.length - 2, t = abs(r) * sqrt(df / (1 - r * r));
        const z = t * (1 - 0.25 / df) / sqrt(2 + t * t / df), c = 1 / (1 + 0.47047 * z);
        const p = min(1, c * (0.3480242 + c * (-0.0958798 + 0.7478556 * c)) * exp(-z * z));
        const slope = sxx > 1e-9 ? sxy / sxx : 0;
        const thr = pickThreshold(x);
        const hiIdx = [], loIdx = [];
        for (let i = 0; i < n; i++) (x[i] >= thr ? hiIdx : loIdx).push(i);
        const meanHiX = hiIdx.length ? avg(hiIdx.map(i => x[i])) : avg(x);
        const meanLoX = loIdx.length ? avg(loIdx.map(i => x[i])) : avg(x);
        const baseY = loIdx.length ? avg(loIdx.map(i => y[i])) : avg(y);
        const sdX = sqrt(dot(ctr(x), ctr(x)) / n);
        const deltaX = abs(meanHiX - meanLoX) > 1e-9 ? meanHiX - meanLoX : (sdX > 1e-9 ? sdX : 100);
        const absDelta = slope * deltaX;
        const hasBaseY = abs(baseY) > 1e-6;
        const pctDelta = hasBaseY ? (absDelta / baseY) * 100 : 0;
        statsMap.set(k, { thr, slope, absDelta, pctDelta, hasBaseY });
        return { k, lbl, u, n, gated: false, r, b: 100 * slope, phi: [px, py], p, plain };
      });

      const ok = res.filter(x => !x.gated).sort((a, b) => a.p - b.p);
      for (let i = ok.length, q = 1; i--;) ok[i].q = q = min(q, ok[i].p * ok.length / (i + 1)), ok[i].sig = q < 0.05;

      const unlocked = ok.length > 0;
      const bulkJump = prevCount != null && list.length - prevCount >= N;
      const backfilled = unlocked && (backfilledCount > 0 || bulkJump || (cardioEvt && (list.length >= N || spanDays >= N)));
      prevCount = list.length;

      const insights = res.map(item => {
        const { takeaway, summary } = formatTakeaway(item, statsMap.get(item.k), backfilled);
        const { plain, ...rest } = item;
        return { ...rest, takeaway, summary };
      });

      if (disposed) return;
      if (state?.loadInsights) state.loadInsights.val = insights;
      emit("analytics:load_insights", {
        minN: N,
        pipeline: "AR1-prewhitened+BH-FDR",
        backfilled,
        historicalDays: list.length,
        insights,
        takeaways: insights.filter(x => x.sig).map(x => x.takeaway)
      });
    } finally {
      running = false;
      if (pending && !disposed) {
        const next = pending;
        pending = null;
        run(next.evt, next.forcedCardio);
      }
    }
  };

  const onDb = evt => { if (!writing) run(evt, false); };
  const onCardio = evt => run(evt, true);
  const unsubs = [
    on("db:changed", onDb),
    on("analytics:sync", evt => run(evt, false)),
    on("cardio:synced", onCardio),
    on("cardio:sync", onCardio),
    on("cardio:backfill", onCardio),
    on("wearable:synced", onCardio),
    on("wearable:sync", onCardio)
  ];
  run();
  return {
    id: "load-analytics",
    dispose: () => {
      disposed = true;
      pending = null;
      unsubs.forEach(u => u?.());
      unsubs.length = 0;
    }
  };
};
