/**
 * @fileoverview Provides an interactive 12-muscle soreness and hard-sets tap grid with standalone daily rest-day check-ins and automatic pre-population of hard-set counts and session metrics (volume, avg HR, RIR, PRs) from `str_log` and `training_load_events`.
 * Persists daily per-muscle check-ins to `muscle_soreness` (with nullable `session_id` for rest days), syncs with `recovery_logs` when a session exists, emits `recovery:soreness-updated` for `recovery-decay.js` and `recovery:log` on demand, and refreshes on `db:changed` and `recovery:logged`.
 * Operates as an independently deletable, zero-import vertical cartridge that coordinates strictly through SQLite and events with full listener cleanup in `dispose()`.
 */
export default ({ van, tags: T, db, emit, on }) => {
  const { div, section, button, input, strong, small } = T;
  const M = 'Quads,Hams,Glutes,Calves,Chest,Back,Delts,Biceps,Triceps,Core,Traps,Forearms'.split(',');
  const DDL_LOGS = 'CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day,ts,mod,dur,rpe,fat,sor,sets,meta,notes)';
  const DDL_SOR = 'CREATE TABLE IF NOT EXISTS muscle_soreness(id TEXT PRIMARY KEY,day TEXT NOT NULL,muscle TEXT NOT NULL,soreness INTEGER DEFAULT 0,hard_sets INTEGER DEFAULT 0,manual_sets INTEGER DEFAULT 0,session_id TEXT,ts INTEGER,UNIQUE(day,muscle))';
  const DDL_IDX = 'CREATE UNIQUE INDEX IF NOT EXISTS idx_muscle_soreness_day_muscle ON muscle_soreness(day,muscle)';
  const J = (s, d) => { try { return typeof s === 'string' ? JSON.parse(s) || d : s || d; } catch { return d; } };
  const num = (v) => (v !== '' && v != null && Number.isFinite(+v) ? +v : null);
  const localDay = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const rowDay = (r) => {
    const s = r?.day || r?.date || r?.session_day || r?.workout_day;
    if (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const t = r?.ts ?? r?.created_at ?? r?.occurred_at ?? r?.at ?? r?.time;
    if (typeof t === 'string' && /^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
    const n = num(t);
    return n && n > 0 ? localDay(new Date(n < 1e12 ? n * 1000 : n)) : '';
  };

  const MUSCLE_RULES = [
    ['Quads', /\bquad|quadricep/i],
    ['Hams', /\bham|hamstring/i],
    ['Glutes', /\bglut/i],
    ['Calves', /\bcal[fv]|soleus|gastroc/i],
    ['Chest', /\bchest|\bpec/i],
    ['Back', /\bback|\blat\b|\blats\b|rhomboid|erector/i],
    ['Delts', /\bdelt|shoulder/i],
    ['Biceps', /\bbicep/i],
    ['Triceps', /\btricep/i],
    ['Core', /\bcore|\babs?\b|abdom|oblique/i],
    ['Traps', /\btrap/i],
    ['Forearms', /\bforearm|\bwrist|brachiorad/i]
  ];
  const EX_RULES = [
    ['Hams', /leg\s*curl|\brdl\b|romanian|good\s*morning|nordic|stiff[- ]?leg/i],
    ['Quads', /leg\s*ext|squat|lunge|leg\s*press|step[- ]?up|hack/i],
    ['Glutes', /hip\s*thrust|bridge|kickback|abduct/i],
    ['Calves', /heel\s*raise|calf|donkey\s*raise/i],
    ['Chest', /bench|\bflye?s?\b|push[- ]?up|\bdip|incline\s*press/i],
    ['Back', /deadlift|\brow\b|\brows\b|pull[- ]?up|pulldown|chin[- ]?up|pullover/i],
    ['Delts', /overhead|\bohp\b|military|lateral\s*raise|front\s*raise|rear\s*delt|arnold|upright/i],
    ['Triceps', /skull|pushdown|close[- ]?grip|french\s*press|tricep\s*ext/i],
    ['Forearms', /reverse\s*curl|wrist|farmer|grip|pinch/i],
    ['Biceps', /curl|preacher|hammer/i],
    ['Core', /plank|crunch|sit[- ]?up|leg\s*raise|ab\s*wheel|pallof|woodchop|russian\s*twist|dead\s*bug/i],
    ['Traps', /shrug|face\s*pull/i]
  ];

  const parseMuscles = (raw, allowEx = false) => {
    if (!raw) return [];
    const items = Array.isArray(raw) ? raw : String(raw).split(/[,/|;]+/);
    const out = new Set();
    for (const part of items) {
      const s = String(part || '').trim();
      if (!s) continue;
      let matched = false;
      for (const [m, rx] of MUSCLE_RULES) {
        if (rx.test(s)) { out.add(m); matched = true; }
      }
      if (!matched && allowEx) {
        for (const [m, rx] of EX_RULES) {
          if (rx.test(s)) { out.add(m); break; }
        }
      }
    }
    return [...out];
  };

  const addSetMap = (dst, obj, mode) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    let found = false;
    for (const [k, v] of Object.entries(obj)) {
      const n = num(v);
      if (!n || n <= 0) continue;
      for (const m of parseMuscles(k, true)) {
        dst[m] = mode === 'max' ? Math.max(dst[m] || 0, n) : (dst[m] || 0) + n;
        found = true;
      }
    }
    return found;
  };

  const isWarmup = (x) => !!(x?.warmup || x?.is_warmup || /warm/i.test(String(x?.type ?? x?.tag ?? x?.set_type ?? '')));
  const readRir = (x, meta = {}) => {
    const r = num(x?.rir ?? x?.avg_rir ?? meta?.rir ?? meta?.avg_rir);
    if (r != null) return r;
    const rpe = num(x?.rpe ?? meta?.rpe);
    return rpe != null ? +(10 - rpe).toFixed(1) : null;
  };
  const addPr = (prs, val, fallback) => {
    if (!val) return;
    if (typeof val === 'string') val.split(',').map((s) => s.trim()).filter(Boolean).forEach((s) => prs.add(s));
    else if (val === true) prs.add(fallback || 'PR');
    else if (typeof val === 'number' && val > 0) prs.add(`${val} PR`);
  };

  const collectAuto = async (day) => {
    const [strAll, tleAll] = await Promise.all([
      db.query('SELECT * FROM str_log ORDER BY rowid DESC LIMIT 300').catch(() => []),
      db.query('SELECT * FROM training_load_events ORDER BY rowid DESC LIMIT 300').catch(() => [])
    ]);
    const strRows = (strAll || []).filter((r) => rowDay(r) === day);
    const tleRows = (tleAll || []).filter((r) => rowDay(r) === day);
    const sets = {}, hrs = [], rirs = [], prs = new Set();
    let vol = 0, volFound = false;

    for (const r of strRows) {
      const meta = J(r.meta ?? r.payload ?? r.data, {});
      const exName = r.exercise ?? r.ex ?? r.name ?? r.lift ?? meta.exercise ?? meta.name ?? '';
      const ms = parseMuscles(r.muscle ?? r.muscle_group ?? r.mg ?? r.muscles ?? r.body_part ?? r.target ?? meta.muscle ?? meta.muscle_group ?? meta.muscles, false);
      const muscles = ms.length ? ms : parseMuscles(exName, true);
      const parsedSets = J(r.sets ?? meta.sets, null);

      if (Array.isArray(parsedSets)) {
        for (const st of parsedSets) {
          if (isWarmup(st)) continue;
          const rir = readRir(st, meta);
          if (rir == null || rir <= 4) muscles.forEach((m) => { sets[m] = (sets[m] || 0) + 1; });
          if (rir != null) rirs.push(rir);
          const w = num(st.weight ?? st.wt ?? st.load ?? st.kg ?? st.lbs) || 0;
          const rp = num(st.reps ?? st.rep) || 0;
          if (w > 0 && rp > 0) { vol += w * rp; volFound = true; }
          const h = num(st.avg_hr ?? st.avgHr ?? st.hr);
          if (h && h > 0) hrs.push(h);
          addPr(prs, st.pr ?? st.is_pr ?? st.isPr, exName);
        }
      } else if (parsedSets && typeof parsedSets === 'object') {
        addSetMap(sets, parsedSets, 'add');
      } else if (!isWarmup(r)) {
        const cnt = num(r.hard_sets ?? r.hardSets ?? r.sets ?? meta.hard_sets ?? meta.sets) || 1;
        const rir = readRir(r, meta);
        if (rir == null || rir <= 4) muscles.forEach((m) => { sets[m] = (sets[m] || 0) + cnt; });
        if (rir != null) rirs.push(rir);
        const dv = num(r.vol ?? r.volume ?? meta.vol ?? meta.volume);
        if (dv && dv > 0) { vol += dv; volFound = true; }
        else {
          const w = num(r.weight ?? r.wt ?? r.load ?? r.kg ?? r.lbs) || 0;
          const rp = num(r.reps ?? r.rep) || 0;
          if (w > 0 && rp > 0) { vol += w * rp * cnt; volFound = true; }
        }
        const h = num(r.avg_hr ?? r.avgHr ?? r.hr ?? meta.avg_hr ?? meta.avgHr ?? meta.hr);
        if (h && h > 0) hrs.push(h);
        addPr(prs, r.prs ?? r.pr ?? r.is_pr ?? r.isPr ?? meta.prs ?? meta.pr, exName);
      }
    }

    const hasStr = strRows.length > 0;
    for (const r of tleRows) {
      const meta = J(r.meta ?? r.payload ?? r.data, {});
      const isStrEv = /str|lift|weight|resist/i.test(String(r.source ?? r.kind ?? r.mod ?? r.modality ?? r.type ?? meta.source ?? meta.mod ?? ''));
      const mode = hasStr && isStrEv ? 'max' : 'add';
      const rawSets = J(r.hard_sets ?? r.hardSets ?? r.muscle_sets ?? r.muscleSets ?? r.sets ?? meta.hard_sets ?? meta.muscle_sets ?? meta.sets, null);
      if (!addSetMap(sets, rawSets, mode)) {
        const cnt = num(r.hard_sets ?? r.hardSets ?? r.sets ?? meta.hard_sets ?? meta.sets);
        if (cnt && cnt > 0) {
          const rawM = r.muscle ?? r.muscle_group ?? r.mg ?? r.muscles ?? meta.muscle ?? meta.muscles ?? r.exercise ?? r.name;
          for (const m of parseMuscles(rawM, true)) {
            sets[m] = mode === 'max' ? Math.max(sets[m] || 0, cnt) : (sets[m] || 0) + cnt;
          }
        }
      }
      const dv = num(r.vol ?? r.volume ?? r.dist ?? r.distance ?? meta.vol ?? meta.volume ?? meta.dist ?? meta.distance);
      if (dv && dv > 0 && !(hasStr && isStrEv && volFound)) { vol += dv; volFound = true; }
      const h = num(r.avg_hr ?? r.avgHr ?? r.hr ?? meta.avg_hr ?? meta.avgHr ?? meta.hr);
      if (h && h > 0) hrs.push(h);
      const rir = readRir(r, meta);
      if (rir != null) rirs.push(rir);
      addPr(prs, r.prs ?? r.pr ?? r.is_pr ?? meta.prs ?? meta.pr, r.exercise || r.name || r.mod || 'PR');
    }

    const meta = {
      vol: volFound ? Math.round(vol) : '',
      hr: hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : '',
      rir: rirs.length ? +(rirs.reduce((a, b) => a + b, 0) / rirs.length).toFixed(1) : '',
      prs: prs.size ? [...prs].join(', ') : ''
    };
    const hasAuto = Object.values(sets).some((v) => v > 0) || volFound || hrs.length > 0 || rirs.length > 0 || prs.size > 0;
    return { sets, meta, hasAuto };
  };

  let initPromise = null;
  const ensureTables = () => (initPromise ||= (async () => {
    await db.run(DDL_LOGS).catch(() => {});
    await db.run(DDL_SOR).catch(() => {});
    await db.run('ALTER TABLE muscle_soreness ADD COLUMN manual_sets INTEGER DEFAULT 0').catch(() => {});
    await db.run(DDL_IDX).catch(() => {});
  })());

  const activeDay = van.state(localDay());
  const cur = van.state(null);
  const latest = van.state(null);
  const tap = van.state('sor');
  let seq = 0, dead = false;

  const load = async () => {
    const tok = ++seq;
    await ensureTables();
    const d = activeDay.val || localDay();
    const [latestRows, dayLogRows, sorRows, auto] = await Promise.all([
      db.query('SELECT * FROM recovery_logs ORDER BY ts DESC LIMIT 1').catch(() => []),
      db.query('SELECT * FROM recovery_logs WHERE day=? ORDER BY ts DESC LIMIT 1', [d]).catch(() => []),
      db.query('SELECT * FROM muscle_soreness WHERE day=?', [d]).catch(() => []),
      collectAuto(d)
    ]);
    if (dead || tok !== seq) return;

    const latestRow = latestRows?.[0] || null;
    latest.val = latestRow ? { id: latestRow.id, day: latestRow.day, mod: latestRow.mod } : null;

    const sessRow = dayLogRows?.[0] || (latestRow && latestRow.day === d ? latestRow : null);
    const sessSor = sessRow ? J(sessRow.sor, {}) : {};
    const sessSets = sessRow ? J(sessRow.sets, {}) : {};
    const sessMeta = sessRow ? J(sessRow.meta, {}) : {};

    const sor = {}, sets = {}, manualSets = {};
    const byMuscle = Object.fromEntries((sorRows || []).map((r) => [r.muscle, r]));
    for (const m of M) {
      const row = byMuscle[m];
      sor[m] = row ? (num(row.soreness) ?? 0) : (num(sessSor[m]) ?? 0);
      const isMan = !!(row && row.manual_sets);
      manualSets[m] = isMan ? 1 : 0;
      sets[m] = isMan
        ? (num(row.hard_sets) ?? 0)
        : (auto.sets[m] ?? (row ? num(row.hard_sets) : null) ?? num(sessSets[m]) ?? 0);
    }

    const meta = {};
    for (const k of ['vol', 'hr', 'rir', 'prs']) {
      meta[k] = sessMeta[k] !== undefined && sessMeta[k] !== '' && sessMeta[k] !== null
        ? sessMeta[k]
        : (auto.meta[k] ?? '');
    }

    cur.val = {
      id: sessRow?.id || null,
      day: d,
      mod: sessRow?.mod || (auto.hasAuto ? 'Auto' : 'Rest Day'),
      sor,
      sets,
      manualSets,
      meta,
      hasAuto: auto.hasAuto
    };
  };

  const persistMuscle = async (r, m, ts) => {
    await ensureTables();
    await db.run(
      'INSERT INTO muscle_soreness(id,day,muscle,soreness,hard_sets,manual_sets,session_id,ts) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(day,muscle) DO UPDATE SET soreness=excluded.soreness,hard_sets=excluded.hard_sets,manual_sets=excluded.manual_sets,session_id=COALESCE(excluded.session_id,muscle_soreness.session_id),ts=excluded.ts',
      [crypto.randomUUID(), r.day, m, r.sor[m] || 0, r.sets[m] || 0, r.manualSets[m] ? 1 : 0, r.id || null, ts],
      'recovery'
    ).catch(() => {});
  };

  const persistSession = async (r) => {
    if (!r.id) return;
    await db.run(
      'UPDATE recovery_logs SET sor=?,sets=?,meta=? WHERE id=?',
      [JSON.stringify(r.sor), JSON.stringify(r.sets), JSON.stringify(r.meta), r.id],
      'recovery'
    ).catch(() => {});
  };

  const hit = async (m) => {
    const r = cur.val;
    if (!r) return;
    ++seq;
    const k = tap.val;
    const ts = Date.now();
    const next = {
      ...r,
      sor: k === 'sor' ? { ...r.sor, [m]: ((r.sor[m] || 0) + 1) % 6 } : r.sor,
      sets: k === 'sets' ? { ...r.sets, [m]: ((r.sets[m] || 0) + 2) % 20 } : r.sets,
      manualSets: k === 'sets' ? { ...r.manualSets, [m]: 1 } : r.manualSets
    };
    cur.val = next;
    await persistMuscle(next, m, ts);
    await persistSession(next);
    emit('recovery:soreness-updated', {
      day: next.day,
      ts,
      muscle: m,
      soreness: next.sor[m] || 0,
      hard_sets: next.sets[m] || 0,
      hardSets: next.sets[m] || 0,
      session_id: next.id || null,
      sessionId: next.id || null,
      sor: next.sor,
      sets: next.sets,
      isRestDay: !next.id
    });
  };

  const setM = (k, n) => async (e) => {
    const r = cur.val;
    if (!r) return;
    ++seq;
    const val = e.target.value === '' ? '' : (n ? +e.target.value : e.target.value);
    const next = { ...r, meta: { ...r.meta, [k]: val } };
    cur.val = next;
    await persistSession(next);
  };

  const switchDay = (d) => {
    activeDay.val = d;
    load();
  };

  const view = () => {
    const r = cur.val;
    if (!r) return section(strong('12-Muscle Map '), small('Loading...'));
    const td = localDay();
    const lt = latest.val;
    const showSwitch = lt && lt.day && lt.day !== td;
    return section({ style: 'display:grid;gap:8px' },
      div({ style: 'display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;align-items:center' },
        div(
          strong('12-Muscle Map '),
          small(`${r.day} · ${r.mod}${r.hasAuto && r.id ? ' · Auto' : ''}`)
        ),
        div({ style: 'display:flex;gap:4px;flex-wrap:wrap' },
          ...(showSwitch ? [button({ onclick: () => switchDay(r.day === td ? lt.day : td) }, r.day === td ? `Last (${lt.day})` : 'Today')] : []),
          ...(!r.id ? [button({ onclick: () => emit('recovery:log') }, '+ Log')] : []),
          button({ onclick: () => { tap.val = tap.val === 'sor' ? 'sets' : 'sor'; } }, () => tap.val === 'sor' ? 'Tap: Soreness 0-5' : 'Tap: Sets +2')
        )
      ),
      div({ style: 'display:grid;grid-template-columns:repeat(4,1fr);gap:4px' },
        ...M.map((m) => {
          const sv = r.sor[m] || 0, hs = r.sets[m] || 0;
          return button({
            style: `padding:4px;border:1px solid var(--bd);background:color-mix(in srgb,var(--ac) ${sv * 14}%,var(--bg));font-size:.75rem`,
            onclick: () => hit(m)
          }, `${m} S:${sv}·${hs}s`);
        })
      ),
      div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
        ...[['vol', 'Vol/Dist', 1], ['hr', 'Avg HR', 1], ['rir', 'RIR', 1], ['prs', 'PRs']].map(([k, p, n]) =>
          input({ type: n ? 'number' : 'text', value: r.meta[k] ?? '', placeholder: p, style: n ? 'width:4.5rem' : 'flex:1', onchange: setM(k, n) })
        )
      )
    );
  };

  const offs = [on('db:changed', load), on('recovery:logged', load)];
  load();
  return { id: 'recovery-soreness', view, dispose: () => { dead = true; offs.forEach((f) => f && f()); } };
};
