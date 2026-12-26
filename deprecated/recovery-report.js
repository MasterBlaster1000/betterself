/**
 * @fileoverview Renders cohesive post-workout breakdowns across cardio, strength, guided, and recovery sessions with prior-session deltas, estimated/recorded kcal, PR detection, volume load, and a five-zone HR distribution bar.
 * Queries `training_load_events` joined with `cardio_sessions`, `str_log`, and `kineLogs` (with safe fallback to `recovery_logs` and standalone tables when siblings are absent), persists a mute preference for auto-opening sheets, and cleans up all listeners via `dispose()`.
 */
export default ({ van, tags: T, ui, db, state, on, navigate }) => {
  const { div, section, select, option, span, small, strong, mark, label, input } = T;
  const ZC = ['#94a3b8', '#38bdf8', '#22c55e', '#f59e0b', '#ef4444'];
  const DDL_REC = 'CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day,ts,mod,dur,rpe,fat,sor,sets,meta,notes)';
  const DDL_PREF = 'CREATE TABLE IF NOT EXISTS recovery_report_prefs(id TEXT,key TEXT PRIMARY KEY,val TEXT,updated_at INTEGER)';
  const uid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const J = (s, d) => { try { return typeof s === 'string' ? JSON.parse(s) || d : s || d; } catch { return d; } };
  const N = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  const rnd1 = (v) => Math.round(N(v) * 10) / 10;
  const coal = (xs, fb = 'NULL') => {
    const u = [...new Set(xs.filter(Boolean))];
    return !u.length ? fb : u.length === 1 ? u[0] : `COALESCE(${u.join(',')})`;
  };
  const pick = (cols, names) => names.find((n) => cols.has(n)) || null;
  const qCol = (al, cols, names) => { const c = pick(cols, names); return c ? `${al}."${c}"` : 'NULL'; };
  const durExpr = (al, cols) => {
    const c = pick(cols, ['dur', 'dur_min', 'duration_min', 'minutes', 'duration', 'duration_sec', 'elapsed_s', 'sec']);
    if (!c) return 'NULL';
    const ref = `${al}."${c}"`;
    return /(sec|_s)$/i.test(c) ? `(CAST(${ref} AS REAL) / 60.0)` : `CAST(${ref} AS REAL)`;
  };
  const distExpr = (al, cols) => {
    const c = pick(cols, ['volume_load', 'distance_km', 'km', 'dist', 'distance', 'distance_m', 'meters', 'volume', 'vol']);
    if (!c) return 'NULL';
    const ref = `${al}."${c}"`;
    return /(_m|meters)$/i.test(c) ? `(CAST(${ref} AS REAL) / 1000.0)` : `CAST(${ref} AS REAL)`;
  };
  const normMod = (raw, hint = '') => {
    const s = `${raw || ''} ${hint || ''}`.toLowerCase();
    if (/cardio|run|cycl|bike|ride|swim|row|walk|hike|hiit|erg|endur/.test(s)) return 'cardio';
    if (/str|lift|weight|gym|resist|hypertroph|power/.test(s)) return 'strength';
    if (/kine|guid|mobil|rehab|flow|yoga|pilates|stretch|drill/.test(s)) return 'guided';
    return (raw || hint || 'session').toString().trim().toLowerCase();
  };
  const toTs = (v, d) => {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
    if (typeof v === 'string' && v.trim()) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
      const p = Date.parse(v);
      if (Number.isFinite(p)) return p;
    }
    const p = d ? Date.parse(d) : NaN;
    return Number.isFinite(p) ? p : 0;
  };
  const toDay = (d, ts) => (d ? String(d).slice(0, 10) : (ts ? new Date(ts).toISOString().slice(0, 10) : '—'));
  const kcal = (du, md, hr, mt, rec) => {
    if (N(rec) > 0) return Math.round(N(rec));
    if (N(du) <= 0) return 0;
    const h = N(hr);
    if (h > 40) return Math.max(0, Math.round(du * (0.6309 * h - 39.2) / 4.184));
    const met = N(mt) || (md === 'cardio' ? 8 : md === 'strength' ? 6 : md === 'guided' ? 4.5 : 5.5);
    return Math.round(du * met * 1.25);
  };
  const parseZones = (raw) => {
    let v = typeof raw === 'string' ? J(raw, null) : raw;
    if (!v && typeof raw === 'string' && raw.includes(',')) v = raw.split(',').map((x) => N(x, 0));
    if (v && !Array.isArray(v) && typeof v === 'object') {
      v = [1, 2, 3, 4, 5].map((i) => N(v[`z${i}`] ?? v[`Z${i}`] ?? v[i] ?? v[i - 1], 0));
    }
    if (!Array.isArray(v) || v.length !== 5) return null;
    const nums = v.map((x) => Math.max(0, N(x, 0)));
    const sum = nums.reduce((a, b) => a + b, 0);
    return sum > 0 ? nums.map((x) => Math.round((x * 100) / sum)) : null;
  };
  const zones = (r, md, z, hr) => {
    const parsed = parseZones(z);
    if (parsed) return { pcts: parsed, est: false };
    const eff = N(r) || (N(hr) > 40 ? Math.min(10, Math.max(1, (N(hr) - 90) / 11)) : 5);
    const raw = [
      Math.max(2, 35 - eff * 3),
      Math.max(5, 40 - Math.abs(eff - 4) * 5),
      Math.max(5, 35 - Math.abs(eff - 6) * 4),
      Math.max(2, Math.round(eff * (md === 'cardio' ? 2.5 : md === 'guided' ? 1.2 : 1.5))),
      eff >= 8 ? Math.round((eff - 7) * 8) : 2
    ];
    const sum = raw.reduce((x, y) => x + y, 0) || 1;
    return { pcts: raw.map((v) => Math.round((v * 100) / sum)), est: true };
  };
  const fmtPr = (raw) => {
    if (raw == null) return '';
    if (typeof raw === 'number') return raw > 0 ? `${raw} PR${raw === 1 ? '' : 's'}` : '';
    if (Array.isArray(raw)) {
      return raw.map((x) => (typeof x === 'object' ? x?.label || x?.name || x?.exercise || '' : String(x))).filter(Boolean).join(', ');
    }
    const s = String(raw).trim();
    if (!s || s === '0' || s.toLowerCase() === 'false') return '';
    const parts = s.split(',').map((x) => x.trim()).filter(Boolean);
    if (parts.length && parts.every((p) => p === '1' || p.toLowerCase() === 'true')) {
      return `${parts.length} PR${parts.length === 1 ? '' : 's'}`;
    }
    return [...new Set(parts)].join(', ');
  };

  const rows = van.state([]);
  const selId = van.state(null);
  const muteAuto = van.state(false);
  const knownIds = new Set();
  let ready = false;
  let disposed = false;
  let lastOpenedKey = null;
  let loadSeq = 0;

  const isMuted = () => Boolean(
    muteAuto.val ||
    state.muteAutoSheets?.val ||
    state.prefs?.val?.muteAutoSheets ||
    state.prefs?.val?.muteWorkoutSheet ||
    state.settings?.val?.muteAutoSheets ||
    state.settings?.val?.muteReportSheet
  );

  const loadPrefs = async () => {
    await db.run(DDL_PREF).catch(() => {});
    const res = await db.query("SELECT val FROM recovery_report_prefs WHERE key='mute_auto_sheet' LIMIT 1").catch(() => []) || [];
    if (res.length) muteAuto.val = res[0].val === '1' || res[0].val === 'true';
  };

  const setMute = async (flag) => {
    const v = Boolean(flag);
    muteAuto.val = v;
    await db.run(DDL_PREF).catch(() => {});
    await db.run(
      "INSERT INTO recovery_report_prefs(id,key,val,updated_at) VALUES(?, 'mute_auto_sheet', ?, ?) ON CONFLICT(key) DO UPDATE SET val=excluded.val, updated_at=excluded.updated_at",
      [uid(), v ? '1' : '0', Date.now()]
    ).catch(() => {});
  };

  const buildAggSubquery = (tbl, cols, kind) => {
    const idCol = pick(cols, ['id']);
    const sessCol = pick(cols, ['session_id', 'workout_id', 'log_id']);
    const keyExpr = coal([sessCol && `"${sessCol}"`, idCol && `"${idCol}"`], null);
    if (!keyExpr) return null;
    const vCol = pick(cols, ['volume_load', 'tonnage', 'volume', 'vol', 'work', 'score']);
    const wCol = pick(cols, ['weight', 'wt', 'load', 'kg', 'lbs']);
    const rCol = pick(cols, ['reps', 'rep_count']);
    const sCol = pick(cols, ['sets', 'set_count']);
    const calcParts = [];
    if (wCol && rCol) {
      calcParts.push(`(COALESCE(CAST("${wCol}" AS REAL),0)*COALESCE(CAST("${rCol}" AS REAL),0)${sCol ? `*COALESCE(NULLIF(CAST("${sCol}" AS REAL),0),1)` : ''})`);
    } else if (rCol) {
      calcParts.push(`(COALESCE(CAST("${rCol}" AS REAL),0)${sCol ? `*COALESCE(NULLIF(CAST("${sCol}" AS REAL),0),1)` : ''})`);
    }
    const rowVol = coal([vCol && `NULLIF(CAST("${vCol}" AS REAL),0)`, calcParts[0], '0']);
    const prCol = pick(cols, ['prs', 'pr_label', 'pr', 'is_pr', 'milestone']);
    const prExpr = prCol
      ? `GROUP_CONCAT(CASE WHEN "${prCol}" IS NOT NULL AND TRIM(CAST("${prCol}" AS TEXT)) NOT IN ('','0','false','FALSE') THEN CAST("${prCol}" AS TEXT) END, ', ')`
      : 'NULL';
    const dCol = pick(cols, ['dur', 'dur_min', 'duration_min', 'minutes', 'duration', 'duration_sec', 'elapsed_s', 'sec']);
    const durAgg = dCol
      ? (/(sec|_s)$/i.test(dCol) ? `MAX(CAST("${dCol}" AS REAL) / 60.0)` : `MAX(CAST("${dCol}" AS REAL))`)
      : 'NULL';
    const rpeCol = pick(cols, ['rpe', 'effort', 'intensity']);
    const hrCol = pick(cols, ['avg_hr', 'hr_avg', 'hr', 'mean_hr']);
    const dayCol = pick(cols, ['day', 'date']);
    const tsCol = pick(cols, ['ts', 'completed_at', 'ended_at', 'created_at', 'timestamp']);
    const kcalCol = pick(cols, ['kcal', 'calories', 'cal']);
    const zCol = pick(cols, ['hr_zones', 'zones', 'zone_pcts', 'z', 'zones_json']);
    const metaCol = pick(cols, ['meta', 'data', 'payload', 'summary']);
    const noteCol = pick(cols, ['notes', 'note']);
    const titleCol = pick(cols, ['title', 'routine', 'program', 'session', 'name', 'exercise', 'ex']);
    const modCol = pick(cols, ['mod', 'modality', 'type', 'kind']);
    return {
      sql: `(SELECT ${keyExpr} AS _k,
        ${dayCol ? `MAX("${dayCol}")` : 'NULL'} AS day,
        ${tsCol ? `MAX("${tsCol}")` : 'NULL'} AS ts,
        ${modCol ? `MAX("${modCol}")` : `'${kind}'`} AS mod,
        ${titleCol ? `MAX("${titleCol}")` : 'NULL'} AS title,
        ${durAgg} AS dur,
        ${rpeCol ? `AVG(NULLIF(CAST("${rpeCol}" AS REAL),0))` : 'NULL'} AS rpe,
        SUM(${rowVol}) AS vol,
        ${kcalCol ? `MAX(CAST("${kcalCol}" AS REAL))` : 'NULL'} AS kcal,
        ${hrCol ? `AVG(NULLIF(CAST("${hrCol}" AS REAL),0))` : 'NULL'} AS hr,
        ${zCol ? `MAX("${zCol}")` : 'NULL'} AS zones,
        ${prExpr} AS prs,
        ${metaCol ? `MAX("${metaCol}")` : 'NULL'} AS meta,
        ${noteCol ? `MAX("${noteCol}")` : 'NULL'} AS notes,
        COUNT(*) AS cnt
      FROM "${tbl}" GROUP BY ${keyExpr})`
    };
  };

  const normalizeRow = (raw) => {
    const meta = { ...J(raw.src_meta, {}), ...J(raw.meta, {}) };
    const mod = normMod(raw.mod || meta.mod, raw.hint);
    const ts = toTs(raw.ts, raw.day);
    const day = toDay(raw.day, ts);
    const dur = Math.max(0, rnd1(raw.dur ?? meta.dur ?? 0));
    const hr = N(raw.hr ?? meta.hr ?? meta.avg_hr, 0);
    const rawRpe = N(raw.rpe ?? meta.rpe, 0);
    const rpe = rawRpe > 0 ? rnd1(rawRpe) : (hr > 40 ? Math.min(10, Math.max(1, Math.round((hr - 90) / 10))) : 0);
    const explicitLoad = N(raw.load ?? meta.load ?? meta.au, 0);
    const load = explicitLoad > 0 ? Math.round(explicitLoad) : Math.round(dur * (rpe || (dur > 0 ? 5 : 0)));
    const vol = rnd1(raw.vol ?? meta.volume_load ?? meta.tonnage ?? meta.vol ?? meta.dist ?? 0);
    const volUnit = raw.volUnit || meta.vol_unit || (mod === 'cardio' ? (vol > 0 ? 'km' : '') : mod === 'strength' ? 'kg' : mod === 'guided' ? (vol > 0 ? 'reps' : '') : '');
    const ck = kcal(dur, mod, hr, meta.met, raw.kcal ?? meta.kcal ?? meta.calories);
    const zInfo = zones(rpe, mod, raw.zones ?? meta.z ?? meta.zones ?? meta.hr_zones, hr);
    const prs = fmtPr(raw.prs || meta.prs || meta.pr);
    const id = String(raw.id || `${mod}-${ts}-${load}`);
    const refId = String(raw.refId || id);
    return {
      id,
      refId,
      day,
      ts,
      mod,
      title: raw.title || meta.title || meta.routine || '',
      dur,
      rpe,
      load,
      vol,
      volUnit,
      kcal: ck,
      hr: hr > 40 ? Math.round(hr) : 0,
      zones: zInfo.pcts,
      zonesEst: zInfo.est,
      prs,
      notes: raw.notes || meta.notes || '',
      meta
    };
  };

  const load = async () => {
    const seq = ++loadSeq;
    await db.run(DDL_REC).catch(() => {});
    await loadPrefs();
    const tblList = await db.query("SELECT name FROM sqlite_master WHERE type='table'").catch(() => []) || [];
    const tbls = new Set(tblList.map((t) => t.name));
    const colsOf = async (t) => {
      if (!tbls.has(t)) return new Set();
      const info = await db.query(`PRAGMA table_info("${t}")`).catch(() => []) || [];
      return new Set(info.map((c) => c.name));
    };
    const [cTle, cCs, cSl, cKl] = await Promise.all([
      colsOf('training_load_events'),
      colsOf('cardio_sessions'),
      colsOf('str_log'),
      colsOf('kineLogs')
    ]);

    const items = [];
    const seenRefs = new Set();
    const slSub = cSl.size ? buildAggSubquery('str_log', cSl, 'strength') : null;
    const klSub = cKl.size ? buildAggSubquery('kineLogs', cKl, 'guided') : null;
    const csIdCol = pick(cCs, ['id', 'session_id']);

    // Primary unified query: training_load_events LEFT JOIN cardio_sessions, str_log, kineLogs
    if (cTle.size) {
      const tleId = pick(cTle, ['id', 'event_id']) || 'rowid';
      const fkCols = ['source_id', 'session_id', 'ref_id', 'log_id', 'entity_id'].filter((c) => cTle.has(c));
      const tleJoinKey = coal([...fkCols.map((c) => `tle."${c}"`), `tle."${tleId}"`], `tle."${tleId}"`);
      const srcCols = ['source_table', 'source', 'kind', 'type', 'modality', 'mod'].filter((c) => cTle.has(c));
      const srcExpr = srcCols.length
        ? `LOWER(${srcCols.map((c) => `COALESCE(CAST(tle."${c}" AS TEXT),'')`).join(` || ' ' || `)})`
        : "''";
      const uuidGuard = `LENGTH(CAST(${tleJoinKey} AS TEXT)) > 12`;

      const joins = [];
      const sels = [
        `tle."${tleId}" AS tle_id`,
        `${tleJoinKey} AS ref_id`,
        `${qCol('tle', cTle, ['day', 'date'])} AS tle_day`,
        `${qCol('tle', cTle, ['ts', 'completed_at', 'ended_at', 'created_at', 'timestamp'])} AS tle_ts`,
        `${qCol('tle', cTle, ['mod', 'modality', 'type', 'kind'])} AS tle_mod`,
        `${qCol('tle', cTle, ['source_table', 'source', 'kind'])} AS tle_src`,
        `${qCol('tle', cTle, ['title', 'name', 'label'])} AS tle_title`,
        `${durExpr('tle', cTle)} AS tle_dur`,
        `${qCol('tle', cTle, ['rpe', 'srpe', 'effort', 'intensity'])} AS tle_rpe`,
        `${qCol('tle', cTle, ['load', 'au', 'srpe_load', 'training_load', 'trimp'])} AS tle_load`,
        `${qCol('tle', cTle, ['kcal', 'calories', 'cal'])} AS tle_kcal`,
        `${qCol('tle', cTle, ['avg_hr', 'hr_avg', 'hr', 'mean_hr'])} AS tle_hr`,
        `${qCol('tle', cTle, ['hr_zones', 'zones', 'zone_pcts', 'z'])} AS tle_zones`,
        `${qCol('tle', cTle, ['volume_load', 'tonnage', 'volume', 'vol', 'dist', 'distance'])} AS tle_vol`,
        `${qCol('tle', cTle, ['prs', 'pr_label', 'pr', 'pr_count'])} AS tle_prs`,
        `${qCol('tle', cTle, ['meta', 'data', 'payload'])} AS tle_meta`,
        `${qCol('tle', cTle, ['notes', 'note'])} AS tle_notes`
      ];

      if (cCs.size && csIdCol) {
        joins.push(`LEFT JOIN "cardio_sessions" cs ON CAST(cs."${csIdCol}" AS TEXT) = CAST(${tleJoinKey} AS TEXT) AND (${uuidGuard} OR ${srcExpr} = '' OR ${srcExpr} LIKE '%cardio%' OR ${srcExpr} LIKE '%run%' OR ${srcExpr} LIKE '%cycl%' OR ${srcExpr} LIKE '%bike%' OR ${srcExpr} LIKE '%swim%' OR ${srcExpr} LIKE '%row%' OR ${srcExpr} LIKE '%walk%' OR ${srcExpr} LIKE '%hike%' OR ${srcExpr} LIKE '%hiit%')`);
        sels.push(
          `cs."${csIdCol}" AS cs_id`,
          `${qCol('cs', cCs, ['day', 'date'])} AS cs_day`,
          `${qCol('cs', cCs, ['ts', 'ended_at', 'started_at', 'created_at'])} AS cs_ts`,
          `${qCol('cs', cCs, ['sport', 'type', 'activity', 'mod', 'modality'])} AS cs_mod`,
          `${qCol('cs', cCs, ['title', 'name', 'sport', 'type'])} AS cs_title`,
          `${durExpr('cs', cCs)} AS cs_dur`,
          `${distExpr('cs', cCs)} AS cs_vol`,
          `${qCol('cs', cCs, ['rpe', 'effort'])} AS cs_rpe`,
          `${qCol('cs', cCs, ['kcal', 'calories', 'cal'])} AS cs_kcal`,
          `${qCol('cs', cCs, ['avg_hr', 'hr_avg', 'hr', 'mean_hr'])} AS cs_hr`,
          `${qCol('cs', cCs, ['hr_zones', 'zones', 'zone_pcts', 'z', 'zones_json'])} AS cs_zones`,
          `${qCol('cs', cCs, ['prs', 'pr_label', 'pr', 'is_pr'])} AS cs_prs`,
          `${qCol('cs', cCs, ['meta', 'data', 'summary'])} AS cs_meta`,
          `${qCol('cs', cCs, ['notes', 'note'])} AS cs_notes`
        );
      }
      if (slSub) {
        joins.push(`LEFT JOIN ${slSub.sql} sl ON CAST(sl._k AS TEXT) = CAST(${tleJoinKey} AS TEXT) AND (${uuidGuard} OR ${srcExpr} = '' OR ${srcExpr} LIKE '%str%' OR ${srcExpr} LIKE '%lift%' OR ${srcExpr} LIKE '%weight%' OR ${srcExpr} LIKE '%gym%' OR ${srcExpr} LIKE '%resist%')`);
        sels.push(
          'sl._k AS sl_id', 'sl.day AS sl_day', 'sl.ts AS sl_ts', 'sl.title AS sl_title',
          'sl.dur AS sl_dur', 'sl.rpe AS sl_rpe', 'sl.vol AS sl_vol', 'sl.kcal AS sl_kcal',
          'sl.hr AS sl_hr', 'sl.zones AS sl_zones', 'sl.prs AS sl_prs', 'sl.meta AS sl_meta', 'sl.notes AS sl_notes'
        );
      }
      if (klSub) {
        joins.push(`LEFT JOIN ${klSub.sql} kl ON CAST(kl._k AS TEXT) = CAST(${tleJoinKey} AS TEXT) AND (${uuidGuard} OR ${srcExpr} = '' OR ${srcExpr} LIKE '%kine%' OR ${srcExpr} LIKE '%guid%' OR ${srcExpr} LIKE '%mobil%' OR ${srcExpr} LIKE '%rehab%' OR ${srcExpr} LIKE '%flow%' OR ${srcExpr} LIKE '%yoga%' OR ${srcExpr} LIKE '%pilates%')`);
        sels.push(
          'kl._k AS kl_id', 'kl.day AS kl_day', 'kl.ts AS kl_ts', 'kl.mod AS kl_mod', 'kl.title AS kl_title',
          'kl.dur AS kl_dur', 'kl.rpe AS kl_rpe', 'kl.vol AS kl_vol', 'kl.kcal AS kl_kcal',
          'kl.hr AS kl_hr', 'kl.zones AS kl_zones', 'kl.prs AS kl_prs', 'kl.meta AS kl_meta', 'kl.notes AS kl_notes'
        );
      }

      const joined = await db.query(`SELECT ${sels.join(', ')} FROM "training_load_events" tle ${joins.join(' ')}`).catch(() => []) || [];
      for (const r of joined) {
        const hint = r.cs_id != null ? 'cardio' : r.sl_id != null ? 'strength' : r.kl_id != null ? 'guided' : (r.tle_src || '');
        const item = normalizeRow({
          id: r.tle_id ?? r.ref_id,
          refId: r.ref_id ?? r.tle_id,
          day: r.tle_day || r.cs_day || r.sl_day || r.kl_day,
          ts: r.tle_ts || r.cs_ts || r.sl_ts || r.kl_ts,
          mod: r.tle_mod || r.cs_mod || r.kl_mod || hint,
          hint,
          title: r.tle_title || r.cs_title || r.sl_title || r.kl_title,
          dur: r.tle_dur ?? r.cs_dur ?? r.sl_dur ?? r.kl_dur,
          rpe: r.tle_rpe ?? r.cs_rpe ?? r.sl_rpe ?? r.kl_rpe,
          load: r.tle_load,
          vol: r.tle_vol ?? r.sl_vol ?? r.cs_vol ?? r.kl_vol,
          kcal: r.tle_kcal ?? r.cs_kcal ?? r.sl_kcal ?? r.kl_kcal,
          hr: r.tle_hr ?? r.cs_hr ?? r.sl_hr ?? r.kl_hr,
          zones: r.tle_zones || r.cs_zones || r.sl_zones || r.kl_zones,
          prs: [r.tle_prs, r.cs_prs, r.sl_prs, r.kl_prs].map(fmtPr).filter(Boolean).join(', '),
          meta: r.tle_meta,
          src_meta: r.cs_meta || r.sl_meta || r.kl_meta,
          notes: r.tle_notes || r.cs_notes || r.sl_notes || r.kl_notes
        });
        seenRefs.add(item.id);
        seenRefs.add(item.refId);
        items.push(item);
      }
    }

    // Fallback inclusion for any unlinked sessions in cardio_sessions, str_log, kineLogs, and recovery_logs
    if (cCs.size && csIdCol) {
      const csRows = await db.query(`SELECT cs."${csIdCol}" AS id, ${qCol('cs', cCs, ['day', 'date'])} AS day, ${qCol('cs', cCs, ['ts', 'ended_at', 'started_at', 'created_at'])} AS ts, ${qCol('cs', cCs, ['sport', 'type', 'activity', 'mod', 'modality'])} AS mod, ${qCol('cs', cCs, ['title', 'name', 'sport', 'type'])} AS title, ${durExpr('cs', cCs)} AS dur, ${distExpr('cs', cCs)} AS vol, ${qCol('cs', cCs, ['rpe', 'effort'])} AS rpe, ${qCol('cs', cCs, ['kcal', 'calories', 'cal'])} AS kcal, ${qCol('cs', cCs, ['avg_hr', 'hr_avg', 'hr', 'mean_hr'])} AS hr, ${qCol('cs', cCs, ['hr_zones', 'zones', 'zone_pcts', 'z', 'zones_json'])} AS zones, ${qCol('cs', cCs, ['prs', 'pr_label', 'pr', 'is_pr'])} AS prs, ${qCol('cs', cCs, ['meta', 'data', 'summary'])} AS meta, ${qCol('cs', cCs, ['notes', 'note'])} AS notes FROM "cardio_sessions" cs`).catch(() => []) || [];
      for (const r of csRows) {
        if (seenRefs.has(String(r.id))) continue;
        const item = normalizeRow({ ...r, hint: 'cardio' });
        seenRefs.add(item.id);
        items.push(item);
      }
    }
    if (slSub) {
      const slRows = await db.query(`SELECT * FROM ${slSub.sql}`).catch(() => []) || [];
      for (const r of slRows) {
        if (seenRefs.has(String(r._k))) continue;
        const item = normalizeRow({ ...r, id: r._k, refId: r._k, hint: 'strength' });
        seenRefs.add(item.id);
        items.push(item);
      }
    }
    if (klSub) {
      const klRows = await db.query(`SELECT * FROM ${klSub.sql}`).catch(() => []) || [];
      for (const r of klRows) {
        if (seenRefs.has(String(r._k))) continue;
        const item = normalizeRow({ ...r, id: r._k, refId: r._k, hint: 'guided' });
        seenRefs.add(item.id);
        items.push(item);
      }
    }
    const recRows = await db.query('SELECT id,day,ts,mod,dur,rpe,meta,notes FROM recovery_logs ORDER BY ts ASC').catch(() => []) || [];
    for (const r of recRows) {
      if (seenRefs.has(String(r.id))) continue;
      const item = normalizeRow(r);
      seenRefs.add(item.id);
      items.push(item);
    }

    if (disposed || seq !== loadSeq) return [];
    items.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
    const newlyAdded = ready ? items.filter((r) => !knownIds.has(r.id) && !knownIds.has(r.refId)) : [];
    for (const r of items) { knownIds.add(r.id); knownIds.add(r.refId); }
    ready = true;
    rows.val = items;
    if ((!selId.val || !items.some((x) => x.id === selId.val)) && items.length) selId.val = items.at(-1).id;
    return newlyAdded;
  };

  const report = (cur, rs) => {
    if (!cur) return small('No session logged yet.');
    const idx = rs.findIndex((x) => x.id === cur.id);
    const priorSame = (idx > 0 ? rs.slice(0, idx) : rs.filter((x) => x.ts < cur.ts)).filter((x) => x.mod === cur.mod);
    const prev = priorSame.at(-1) || null;
    const dlt = (a, b) => (prev ? ` (${a >= b ? '+' : ''}${Math.round((a - b) * 10) / 10})` : '');
    const autoPrs = [];
    if (priorSame.length) {
      const maxVol = Math.max(...priorSame.map((x) => x.vol || 0));
      const maxLoad = Math.max(...priorSame.map((x) => x.load || 0));
      if (cur.vol > 0 && cur.vol > maxVol) autoPrs.push('Vol Load');
      if (cur.load > 0 && cur.load > maxLoad) autoPrs.push('Load');
    }
    const prText = cur.prs || autoPrs.join(', ');
    const volText = `${cur.vol}${cur.volUnit ? ` ${cur.volUnit}` : ''}`;

    return div({ style: 'display:grid;gap:6px' },
      div({ style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:.8rem;opacity:.85' },
        strong(cur.mod.toUpperCase()),
        cur.title ? span(`· ${cur.title}`) : '',
        span(`· ${cur.day}`),
        cur.dur ? span(`· ${cur.dur} min`) : '',
        cur.hr ? span(`· Avg HR ${cur.hr} bpm`) : ''
      ),
      div({ style: 'display:flex;gap:10px;flex-wrap:wrap;font-size:.85rem' },
        span('Load: ', strong(`${cur.load} AU`), dlt(cur.load, prev ? prev.load : 0)),
        span('Vol Load: ', strong(volText), dlt(cur.vol, prev ? prev.vol : 0)),
        span('kcal: ', strong(cur.kcal), dlt(cur.kcal, prev ? prev.kcal : 0)),
        span('RPE: ', strong(cur.rpe || '—'), cur.rpe && prev?.rpe ? dlt(cur.rpe, prev.rpe) : ''),
        prText ? mark(`PR: ${prText}`) : ''
      ),
      div({ style: 'display:grid;gap:3px' },
        div({ style: 'display:flex;height:16px;border-radius:4px;overflow:hidden;border:1px solid var(--bd)' },
          ...cur.zones.map((p, i) => div({
            style: `width:${p}%;background:${ZC[i]};font-size:.65rem;color:#000;text-align:center;line-height:16px;white-space:nowrap`
          }, p >= 12 ? `Z${i + 1} ${p}%` : ''))
        ),
        small({ style: 'opacity:.75;font-size:.72rem' }, `5-Zone HR${cur.zonesEst ? ' (estimated)' : ''}: ${cur.zones.map((p, i) => `Z${i + 1} ${p}%`).join(' · ')}`)
      ),
      cur.notes ? small(`Notes: ${cur.notes}`) : ''
    );
  };

  const maybeOpenSheet = (r) => {
    if (disposed || !r) return;
    const key = `${r.id}|${r.refId}`;
    if (lastOpenedKey === key) return;
    if (isMuted() || state.activeView?.val === 'recovery-report') return;
    lastOpenedKey = key;
    ui.openSheet({
      title: `Breakdown (${r.mod}${r.title ? `: ${r.title}` : ''})`,
      view: () => report(r, rows.val),
      actions: [
        { label: 'Open Report', run: () => { ui.closeSheet(); navigate('recovery-report'); } },
        { label: 'Mute Auto-Open', run: async () => { await setMute(true); ui.closeSheet(); } }
      ]
    });
  };

  const view = () => {
    const rs = rows.val;
    const muted = muteAuto.val;
    const cur = rs.find((x) => x.id === selId.val) || rs.at(-1);
    return section({ style: 'display:grid;gap:8px' },
      div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
        strong('Session Report'),
        div({ style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' },
          label({ style: 'display:inline-flex;align-items:center;gap:4px;font-size:.78rem;cursor:pointer' },
            input({ type: 'checkbox', checked: muted, onchange: (e) => setMute(e.target.checked) }),
            'Mute auto-sheet'
          ),
          rs.length ? select({ onchange: (e) => { selId.val = e.target.value; } },
            ...rs.slice(-15).reverse().map((r) => option(
              { value: r.id, selected: r.id === cur?.id },
              `${r.day} ${r.mod}${r.title ? ` (${r.title})` : ''} ${r.load}AU`
            ))
          ) : ''
        )
      ),
      report(cur, rs)
    );
  };

  const onLog = async (e) => {
    await load();
    if (disposed) return;
    const evId = e?.detail?.id ?? e?.id ?? e?.detail?.session_id ?? e?.session_id ?? e?.detail?.event_id ?? e?.event_id;
    const sid = evId != null ? String(evId) : null;
    const r = (sid && rows.val.find((x) => x.id === sid || x.refId === sid)) || rows.val.at(-1);
    if (r) {
      selId.val = r.id;
      maybeOpenSheet(r);
    }
  };

  const onDbChanged = async () => {
    const added = await load();
    if (disposed || !added?.length) return;
    const latest = added.at(-1);
    selId.val = latest.id;
    maybeOpenSheet(latest);
  };

  const triggerEvents = [
    'recovery:logged',
    'training_load:logged',
    'training:completed',
    'workout:completed',
    'cardio:completed',
    'cardio:logged',
    'strength:completed',
    'strength:logged',
    'str:logged',
    'str:completed',
    'kine:completed',
    'kine:logged',
    'guided:completed',
    'guided:logged'
  ];

  const offs = [
    on('db:changed', onDbChanged),
    on('prefs:changed', loadPrefs),
    on('settings:changed', loadPrefs),
    ...triggerEvents.map((ev) => on(ev, onLog))
  ];

  load();
  return {
    id: 'recovery-report',
    view,
    dispose: () => {
      disposed = true;
      offs.forEach((f) => f && f());
    }
  };
};
