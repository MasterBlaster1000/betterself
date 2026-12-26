/**
 * @fileoverview Core workout set logger managing active sessions, unit toggles, set completion
 * with automatic ENDURANCE_SET clamping above 12 reps, and an explicit Finish Workout flow.
 * Owns str_log and str_sessions SQLite tables, mutates shared state.strUnit and state.strWid,
 * computes session duration, rest-day spacing, volume load, and hard sets per muscle group
 * (joining str_log with str_meta RPE/RIR and str_ex muscle mappings), and emits str:set,
 * training:load, and recovery:logged while cleaning up all listeners/timers in dispose().
 */
export default ({ van, tags, db, state, emit, on, toast }) => {
  const { div, section, input, select, option, button, strong, span } = tags;
  const S = van.state;
  const uid = () => crypto.randomUUID();
  const T = 'WORKING,WARMUP,DROP_SET,MYO_REP,AMRAP,FAILED,ENDURANCE_SET'.split(',');
  const CR10 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const LB_TO_KG = 0.45359237;
  const rnd = (n, d = 2) => Math.round((+n + Number.EPSILON) * 10 ** d) / 10 ** d;
  const safeJson = (v) => {
    if (!v || typeof v !== 'string') return typeof v === 'object' ? v : null;
    try { return JSON.parse(v); } catch { return null; }
  };
  const fmtDur = (ms) => {
    const s = Math.max(0, Math.floor((+ms || 0) / 1000));
    const m = Math.floor(s / 60), h = Math.floor(m / 60);
    return h > 0 ? `${h}h ${m % 60}m ${s % 60}s` : `${m}m ${s % 60}s`;
  };

  const bootTs = Date.now();
  const u = state?.strUnit || S('kg');
  const wid = state?.strWid || S(uid());
  u.val ||= 'kg';
  wid.val ||= uid();
  if (state) {
    state.strUnit ||= u;
    state.strWid ||= wid;
  }

  const logs = S([]);
  const sessions = S({});
  const srpe = S(null);
  const busy = S(false);
  const now = S(bootTs);
  let disposed = false;

  const timer = setInterval(() => { if (!disposed) now.val = Date.now(); }, 1000);
  timer?.unref?.();

  const q = async (sql, params = []) => {
    try { return (await db.query(sql, params)) || []; } catch { return []; }
  };

  const ensureSessionRaw = async (targetWid, hintTs = Date.now()) => {
    if (!targetWid || disposed) return;
    const rows = await q('SELECT MIN(ts) AS min_ts FROM str_log WHERE wid=?', [targetWid]);
    const minTs = +rows[0]?.min_ts || 0;
    const startTs = minTs > 0 ? Math.min(minTs, +hintTs || Date.now()) : (+hintTs || Date.now());
    await db.run(
      `INSERT INTO str_sessions(wid,started_at,unit,status)
       VALUES(?,?,?,'active')
       ON CONFLICT(wid) DO UPDATE SET
         started_at=MIN(str_sessions.started_at,excluded.started_at)`,
      [targetWid, startTs, u.val || 'kg'],
      'str:session:init'
    );
  };

  const ready = (async () => {
    await db.run(
      'CREATE TABLE IF NOT EXISTS str_log(id TEXT PRIMARY KEY,wid TEXT,ex TEXT,ord INT,kind TEXT,w REAL,r INT,unit TEXT,done INT,ts INT)',
      [],
      'str:init'
    );
    await db.run(
      `CREATE TABLE IF NOT EXISTS str_sessions(
         wid TEXT PRIMARY KEY,
         started_at INT NOT NULL,
         ended_at INT,
         duration_ms INT,
         srpe REAL,
         volume_load REAL DEFAULT 0,
         volume_load_kg REAL DEFAULT 0,
         hard_sets REAL DEFAULT 0,
         muscle_sets TEXT DEFAULT '{}',
         unit TEXT DEFAULT 'kg',
         status TEXT DEFAULT 'active'
       )`,
      [],
      'str:init'
    );
    await ensureSessionRaw(wid.val, bootTs);
  })().catch(() => {});

  const load = async () => {
    await ready;
    if (disposed) return;
    const [logRows, sessRows] = await Promise.all([
      q('SELECT * FROM str_log ORDER BY ord,ts'),
      q('SELECT * FROM str_sessions')
    ]);
    if (disposed) return;
    logs.val = logRows;
    const map = {};
    for (const r of sessRows) map[r.wid] = r;
    sessions.val = map;
  };

  const ensureSession = async (targetWid, hintTs = Date.now()) => {
    await ready;
    await ensureSessionRaw(targetWid, hintTs);
  };

  const startSession = async (nextWid = uid(), ts = Date.now()) => {
    if (disposed) return;
    wid.val = nextWid;
    srpe.val = null;
    await ensureSession(nextWid, ts);
    await load();
  };

  const save = async (s) => {
    await ready;
    if (disposed) return;
    const id = s.id || uid();
    const curWid = s.wid || wid.val;
    const ts = +s.ts || Date.now();
    const w = +s.w || 0;
    const r = Math.max(0, Math.round(+s.r || 0));
    const k = s.done && s.kind === 'WORKING' && r > 12 ? 'ENDURANCE_SET' : (s.kind || 'WORKING');
    const unit = s.unit || u.val;
    const done = s.done ? 1 : 0;

    await ensureSessionRaw(curWid, ts);
    await db.run(
      `INSERT INTO str_log(id,wid,ex,ord,kind,w,r,unit,done,ts)
       VALUES(?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         wid=excluded.wid,
         ex=excluded.ex,
         ord=excluded.ord,
         kind=excluded.kind,
         w=excluded.w,
         r=excluded.r,
         unit=excluded.unit,
         done=excluded.done,
         ts=excluded.ts`,
      [id, curWid, s.ex, s.ord ?? 0, k, w, r, unit, done, ts],
      'str:set'
    );
    await load();
    if (!disposed) emit('str:set', { ex: s.ex, done: !!s.done, w });
  };

  const add = (ex, o = {}) => save({
    ex,
    ord: logs.val.length,
    kind: 'WORKING',
    w: u.val === 'lb' ? 45 : 20,
    r: 8,
    ...o
  });

  const parseMeta = (rows) => {
    const map = new Map();
    for (const row of rows) {
      const sid = row.set_id ?? row.sid ?? row.log_id ?? row.id;
      if (!sid) continue;
      const cur = map.get(sid) || {};
      const blob = safeJson(row.meta ?? row.data);
      if (blob && typeof blob === 'object') Object.assign(cur, blob);
      const k = (row.k ?? row.key ?? row.field ?? '').toString().toLowerCase();
      if (k === 'rpe' || k === 'rir') cur[k] = row.v ?? row.val ?? row.value;
      if (row.rpe != null && row.rpe !== '') cur.rpe = row.rpe;
      if (row.set_rpe != null && row.set_rpe !== '') cur.rpe = row.set_rpe;
      if (row.rir != null && row.rir !== '') cur.rir = row.rir;
      if (row.reps_in_reserve != null && row.reps_in_reserve !== '') cur.rir = row.reps_in_reserve;
      map.set(sid, cur);
      if (row.id && row.id !== sid && (row.rpe != null || row.rir != null)) {
        map.set(row.id, { ...(map.get(row.id) || {}), ...cur });
      }
    }
    return map;
  };

  const addMuscleToken = (target, token, defaultWeight) => {
    const t = String(token ?? '').trim();
    if (!t) return;
    const [name, wStr] = t.split(':');
    const m = name.trim();
    const w = wStr !== undefined && +wStr > 0 ? +wStr : defaultWeight;
    if (m && w > 0) target[m] = Math.max(target[m] || 0, w);
  };

  const addMuscleList = (target, raw, defaultWeight) => {
    if (!raw) return;
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string') {
          addMuscleToken(target, item, defaultWeight);
        } else if (item && typeof item === 'object') {
          const m = (item.muscle ?? item.name ?? item.id ?? item.mg ?? '').toString().trim();
          const isSec = item.role === 'secondary' || item.role === 'synergist' || item.primary === false || item.is_primary === 0;
          const w = +(item.weight ?? item.coeff ?? item.factor ?? (isSec ? 0.5 : defaultWeight));
          if (m && w > 0) target[m] = Math.max(target[m] || 0, w);
        }
      }
      return;
    }
    if (typeof raw === 'object') {
      for (const [m, w] of Object.entries(raw)) {
        const k = m.trim();
        if (k && +w > 0) target[k] = Math.max(target[k] || 0, +w);
      }
      return;
    }
    const str = String(raw).trim();
    if (!str) return;
    if (str[0] === '{' || str[0] === '[') {
      const parsed = safeJson(str);
      if (parsed) {
        addMuscleList(target, parsed, defaultWeight);
        return;
      }
    }
    for (const part of str.split(',')) addMuscleToken(target, part, defaultWeight);
  };

  const parseExMuscles = (rows) => {
    const map = new Map();
    for (const row of rows) {
      const exId = (row.id ?? row.ex ?? row.ex_id ?? row.code ?? '').toString().trim();
      if (!exId) continue;
      const entry = map.get(exId) || {};
      const rowWeight = row.weight ?? row.coeff ?? row.factor ?? row.share;
      const isSecRole = row.role === 'secondary' || row.role === 'synergist' || row.is_primary === 0 || row.primary === 0;
      const primW = rowWeight != null && rowWeight !== '' ? +rowWeight : (isSecRole ? 0.5 : 1);
      addMuscleList(entry, row.muscles ?? row.muscle_map ?? row.muscle_weights ?? row.mapping ?? row.targets, primW);
      addMuscleList(entry, row.primary_muscle ?? row.primary_muscles ?? row.prim ?? row.muscle ?? row.mg ?? row.muscle_group ?? row.target, primW);
      addMuscleList(entry, row.secondary_muscles ?? row.secondary_muscle ?? row.secondary ?? row.sec ?? row.synergists ?? row.synergist ?? row.aux, 0.5);
      map.set(exId, entry);
    }
    return map;
  };

  const finish = async (overrideSrpe) => {
    await ready;
    if (disposed || busy.val) return null;
    const curWid = wid.val;
    const existing = (await q('SELECT * FROM str_sessions WHERE wid=?', [curWid]))[0];
    if (existing?.status === 'completed') return existing;

    busy.val = true;
    try {
      const [setRows, metaRows, exRows] = await Promise.all([
        q('SELECT * FROM str_log WHERE wid=? ORDER BY ord,ts', [curWid]),
        q('SELECT * FROM str_meta'),
        q('SELECT * FROM str_ex')
      ]);

      const minSetTs = setRows.reduce((m, x) => (+x.ts > 0 && +x.ts < m ? +x.ts : m), Infinity);
      const baseStart = +existing?.started_at || (Number.isFinite(minSetTs) ? minSetTs : Date.now());
      const startedAt = Number.isFinite(minSetTs) ? Math.min(baseStart, minSetTs) : baseStart;
      const endedAt = Math.max(startedAt, Date.now());
      const durationMs = endedAt - startedAt;
      const durationSec = Math.round(durationMs / 1000);
      const durationMin = rnd(durationMs / 60000, 2);

      const metaMap = parseMeta(metaRows);
      const exMap = parseExMuscles(exRows);
      const curUnit = u.val || 'kg';

      const doneSets = setRows.filter(s => +s.done === 1);
      const workSets = doneSets.filter(s => s.kind !== 'WARMUP');

      let volActive = 0;
      let volKg = 0;
      let totalHardSets = 0;
      const hardSetsByMuscle = {};

      for (const s of workSets) {
        const sw = Math.max(0, +s.w || 0);
        const sr = Math.max(0, +s.r || 0);
        const su = s.unit || curUnit;
        const wKg = su === 'lb' ? sw * LB_TO_KG : sw;
        const wAct = su === curUnit ? sw : (curUnit === 'lb' ? wKg / LB_TO_KG : wKg);
        volActive += wAct * sr;
        volKg += wKg * sr;

        const m = metaMap.get(s.id);
        const hasRpe = m?.rpe !== undefined && m?.rpe !== null && m?.rpe !== '';
        const hasRir = m?.rir !== undefined && m?.rir !== null && m?.rir !== '';
        const effRpe = hasRpe ? +m.rpe : (hasRir ? 10 - (+m.rir) : null);
        const isHard = s.kind === 'FAILED' || (effRpe === null ? true : effRpe >= 7);

        if (isHard) {
          totalHardSets += 1;
          const mWeights = exMap.get(s.ex);
          if (mWeights && Object.keys(mWeights).length) {
            for (const [muscle, coeff] of Object.entries(mWeights)) {
              hardSetsByMuscle[muscle] = rnd((hardSetsByMuscle[muscle] || 0) + coeff, 2);
            }
          } else {
            hardSetsByMuscle.unmapped = rnd((hardSetsByMuscle.unmapped || 0) + 1, 2);
          }
        }
      }

      const volumeLoad = rnd(volActive, 2);
      const volumeLoadKg = rnd(volKg, 2);

      const priorRows = await q(
        "SELECT wid,started_at,ended_at,muscle_sets FROM str_sessions WHERE wid!=? AND status='completed' AND ended_at IS NOT NULL AND ended_at<=? ORDER BY ended_at DESC",
        [curWid, endedAt]
      );
      const prev = priorRows[0] || null;
      const prevEndedAt = prev ? +prev.ended_at : null;
      const restMs = prevEndedAt !== null ? Math.max(0, startedAt - prevEndedAt) : null;
      const restHours = restMs !== null ? rnd(restMs / 3600000, 4) : null;
      const restDays = restMs !== null ? rnd(restMs / 86400000, 4) : null;

      const muscleRestDays = {};
      for (const muscle of Object.keys(hardSetsByMuscle)) {
        const hit = priorRows.find(p => (+(safeJson(p.muscle_sets)?.[muscle]) || 0) > 0);
        muscleRestDays[muscle] = hit ? rnd(Math.max(0, startedAt - (+hit.ended_at)) / 86400000, 4) : null;
      }

      const rawSrpe = overrideSrpe !== undefined ? overrideSrpe : srpe.val;
      const srpeVal = rawSrpe !== null && rawSrpe !== undefined && rawSrpe !== ''
        ? Math.min(10, Math.max(0, +rawSrpe))
        : null;
      const srpeLoad = srpeVal !== null ? rnd(srpeVal * durationMin, 2) : null;

      await db.run(
        `INSERT INTO str_sessions(wid,started_at,ended_at,duration_ms,srpe,volume_load,volume_load_kg,hard_sets,muscle_sets,unit,status)
         VALUES(?,?,?,?,?,?,?,?,?,?,'completed')
         ON CONFLICT(wid) DO UPDATE SET
           started_at=MIN(str_sessions.started_at,excluded.started_at),
           ended_at=excluded.ended_at,
           duration_ms=excluded.duration_ms,
           srpe=excluded.srpe,
           volume_load=excluded.volume_load,
           volume_load_kg=excluded.volume_load_kg,
           hard_sets=excluded.hard_sets,
           muscle_sets=excluded.muscle_sets,
           unit=excluded.unit,
           status='completed'`,
        [
          curWid,
          startedAt,
          endedAt,
          durationMs,
          srpeVal,
          volumeLoad,
          volumeLoadKg,
          totalHardSets,
          JSON.stringify(hardSetsByMuscle),
          curUnit
        ],
        'str:finish'
      );

      await load();
      if (disposed) return null;

      const loadPayload = {
        id: uid(),
        wid: curWid,
        source: 'strength-log',
        modality: 'strength',
        ts: endedAt,
        startedAt,
        endedAt,
        durationMs,
        durationSec,
        durationMin,
        unit: curUnit,
        totalSets: doneSets.length,
        workingSets: workSets.length,
        hardSets: totalHardSets,
        hardSetsByMuscle,
        muscleSets: hardSetsByMuscle,
        volumeLoad,
        volumeLoadKg,
        srpe: srpeVal,
        srpeLoad,
        restMs,
        restHours,
        restDays
      };

      const recoveryPayload = {
        id: uid(),
        wid: curWid,
        source: 'strength-log',
        kind: 'post_workout',
        ts: endedAt,
        startedAt,
        endedAt,
        prevEndedAt,
        durationMs,
        durationMin,
        restMs,
        restHours,
        restDays,
        muscleRestDays,
        srpe: srpeVal,
        srpeLoad,
        hardSets: totalHardSets,
        hardSetsByMuscle,
        muscleSets: hardSetsByMuscle,
        musclesTrained: Object.keys(hardSetsByMuscle),
        volumeLoad,
        volumeLoadKg
      };

      emit('training:load', loadPayload);
      emit('recovery:logged', recoveryPayload);
      toast?.(`Finished: ${totalHardSets} hard sets · ${volumeLoad} ${curUnit}`);
      return loadPayload;
    } finally {
      if (!disposed) busy.val = false;
    }
  };

  const detail = (e) => (e && typeof e === 'object' && 'detail' in e ? e.detail : e);
  const off = [
    on('db:changed', load),
    on('str:add', (e) => {
      const d = detail(e);
      if (d?.ex) add(d.ex, d);
    }),
    on('str:session', (e) => {
      const d = detail(e);
      if (d?.wid) {
        startSession(d.wid, +d.startedAt || +d.startTs || +d.ts || Date.now());
      } else {
        load();
      }
    })
  ];

  ready.then(load).catch(() => {});

  const num = (s, k) => input({
    type: 'number',
    value: s[k],
    onchange: e => save({ ...s, [k]: +e.target.value })
  });

  const view = () => section(
    div(
      button({ onclick: () => { u.val = u.val === 'kg' ? 'lb' : 'kg'; } }, u),
      button({ onclick: () => startSession() }, 'New'),
      button({ onclick: () => add('c0') }, '+Set'),
      span(() => {
        const cs = sessions.val[wid.val];
        return cs?.status === 'completed'
          ? ` Done (${fmtDur(cs.duration_ms || 0)})`
          : ` ${fmtDur(now.val - (cs?.started_at || bootTs))}`;
      })
    ),
    () => div(
      ...logs.val.filter(x => x.wid === wid.val).map(s => div(
        strong(s.ex),
        select(
          { value: s.kind, onchange: e => save({ ...s, kind: e.target.value }) },
          ...T.map(k => option({ value: k, selected: k === s.kind }, k))
        ),
        num(s, 'w'),
        num(s, 'r'),
        button({ onclick: () => save({ ...s, done: s.done ? 0 : 1 }) }, s.done ? '✓' : 'Log'),
        button({ onclick: () => add(s.ex) }, '+')
      ))
    ),
    () => {
      const cs = sessions.val[wid.val];
      if (cs?.status === 'completed') {
        const ms = safeJson(cs.muscle_sets) || {};
        const muscleSummary = Object.entries(ms).map(([m, c]) => `${m}: ${c}`).join(', ') || '0';
        return div(
          strong('Workout Completed '),
          span(
            `${fmtDur(cs.duration_ms || 0)} · ${cs.volume_load ?? 0} ${cs.unit || u.val} · ` +
            `Hard sets: ${cs.hard_sets ?? 0} (${muscleSummary})` +
            (cs.srpe != null ? ` · sRPE ${cs.srpe}/10` : '')
          ),
          button({ onclick: () => startSession() }, 'New Workout')
        );
      }
      const chosen = srpe.val;
      return div(
        div(
          span('CR-10 sRPE (optional): '),
          ...CR10.map(n => button(
            {
              type: 'button',
              'aria-pressed': String(chosen === n),
              onclick: () => { srpe.val = srpe.val === n ? null : n; }
            },
            chosen === n ? `[${n}]` : String(n)
          ))
        ),
        button(
          {
            type: 'button',
            disabled: busy.val,
            onclick: () => finish()
          },
          busy.val ? 'Finishing...' : (chosen !== null ? `Finish Workout (sRPE ${chosen})` : 'Finish Workout')
        )
      );
    }
  );

  return {
    id: 'strength-log',
    view,
    dispose: () => {
      disposed = true;
      clearInterval(timer);
      off.splice(0).forEach(f => f?.());
    }
  };
};
