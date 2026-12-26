/**
 * @fileoverview Models 36-to-72-hour per-muscle recovery decay from hard sets, RIR, soreness, and high-impact cardio to render a 7-day readiness calendar, decay rationales, and a compact Muscle Readiness row for the unified Readiness widget.
 * Reads manual sessions from SQLite `recovery_logs` and auto-ingested `training:load` sessions from `recovery_decay_loads`, consumes null-safe unified `state.dailyReadiness`, publishes per-muscle readiness percentages to `state.muscleReadiness`, emits `recovery:log`, and refreshes on `db:changed`, `recovery:logged`, and `training:load`.
 * Operates as an independently deletable, zero-import vertical cartridge with strict sibling isolation and complete listener/row teardown in `dispose()`.
 */
export default ({ van, tags: T, db, state, emit, on, navigate, ui, registry }) => {
  const { div, section, button, strong, small, details, summary, ul, li } = T;
  const M = 'Quads,Hams,Glutes,Calves,Chest,Back,Delts,Biceps,Triceps,Core,Traps,Forearms'.split(',');
  const LOW = new Set(M.slice(0, 4)), D = 864e5;
  const COL = { Ready: '#22c55e', 'Moderate Load': '#f59e0b', 'Rest / Active Recovery Suggested': '#ef4444' };
  const stOf = (p) => p >= 85 ? 'Ready' : p >= 55 ? 'Moderate Load' : 'Rest / Active Recovery Suggested';
  const DDL = 'CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day,ts,mod,dur,rpe,fat,sor,sets,meta,notes)';
  const DDL_LOAD = 'CREATE TABLE IF NOT EXISTS recovery_decay_loads(id TEXT PRIMARY KEY,day TEXT,ts INTEGER,mod TEXT,sets TEXT,sor TEXT,meta TEXT)';
  const J = (s, d) => { try { return typeof s === 'string' ? JSON.parse(s) || d : s || d; } catch { return d; } };
  const ALIAS = {
    quad: 'Quads', quads: 'Quads', quadriceps: 'Quads', thigh: 'Quads', thighs: 'Quads',
    ham: 'Hams', hams: 'Hams', hamstring: 'Hams', hamstrings: 'Hams',
    glute: 'Glutes', glutes: 'Glutes', gluteus: 'Glutes', hip: 'Glutes', hips: 'Glutes',
    calf: 'Calves', calves: 'Calves', soleus: 'Calves', gastrocnemius: 'Calves',
    chest: 'Chest', pec: 'Chest', pecs: 'Chest', pectorals: 'Chest',
    back: 'Back', lat: 'Back', lats: 'Back', rhomboids: 'Back', erectors: 'Back', 'upper back': 'Back', 'lower back': 'Back',
    delt: 'Delts', delts: 'Delts', deltoid: 'Delts', deltoids: 'Delts', shoulder: 'Delts', shoulders: 'Delts',
    bicep: 'Biceps', biceps: 'Biceps', brachialis: 'Biceps',
    tricep: 'Triceps', triceps: 'Triceps',
    core: 'Core', abs: 'Core', abdominals: 'Core', obliques: 'Core', trunk: 'Core',
    trap: 'Traps', traps: 'Traps', trapezius: 'Traps',
    forearm: 'Forearms', forearms: 'Forearms', grip: 'Forearms'
  };
  const GROUPS = {
    legs: ['Quads', 'Hams', 'Glutes', 'Calves'],
    lower: ['Quads', 'Hams', 'Glutes', 'Calves'],
    'lower body': ['Quads', 'Hams', 'Glutes', 'Calves'],
    push: ['Chest', 'Delts', 'Triceps'],
    pull: ['Back', 'Biceps', 'Forearms', 'Traps'],
    arms: ['Biceps', 'Triceps', 'Forearms'],
    'upper body': ['Chest', 'Back', 'Delts', 'Biceps', 'Triceps'],
    'full body': ['Quads', 'Hams', 'Glutes', 'Chest', 'Back', 'Delts', 'Core']
  };
  const HI_CARDIO = [
    { rx: /sprint|track|interval/i, w: { Quads: 1.1, Hams: 1.3, Glutes: 1.1, Calves: 1.2, Core: 0.5 } },
    { rx: /plyo|jump|box|hop/i, w: { Quads: 1.2, Hams: 0.9, Glutes: 1.0, Calves: 1.4, Core: 0.6 } },
    { rx: /hiit|metcon|crossfit|circuit|bootcamp/i, w: { Quads: 1.0, Hams: 0.9, Glutes: 1.0, Calves: 0.9, Core: 0.8, Delts: 0.5 } },
    { rx: /run|jog|trail|marathon|tempo|fartlek/i, w: { Quads: 1.0, Hams: 1.0, Glutes: 0.9, Calves: 1.2, Core: 0.5 } },
    { rx: /soccer|football|basketball|tennis|rugby|volleyball|squash|badminton|pickleball/i, w: { Quads: 1.0, Hams: 1.0, Glutes: 0.9, Calves: 1.1, Core: 0.6 } },
    { rx: /ruck|stair|hill/i, w: { Quads: 1.1, Hams: 0.8, Glutes: 1.1, Calves: 1.0, Core: 0.6, Traps: 0.7 } }
  ];
  const resolveM = (k) => {
    if (!k) return [];
    const s = String(k).trim().toLowerCase();
    if (GROUPS[s]) return GROUPS[s];
    if (ALIAS[s]) return [ALIAS[s]];
    const hit = M.find((m) => s.includes(m.toLowerCase()));
    return hit ? [hit] : [];
  };
  const isMap = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const parseLoad = (p) => {
    if (!p || typeof p !== 'object') return null;
    const ts = Number(p.ts || p.timestamp) || Date.now();
    const day = p.day || p.date || new Date(ts).toISOString().slice(0, 10);
    const mod = String(p.mod || p.modality || p.activity || p.type || p.source || '').trim();
    const rpe = p.rpe != null && !Number.isNaN(+p.rpe) ? +p.rpe : null;
    const dur = Math.max(0, Number(p.dur ?? p.duration ?? p.durationMin ?? p.minutes) || 0);
    const sets = {};
    const add = (k, v) => {
      const n = +v;
      if (!(n > 0)) return;
      for (const m of resolveM(k)) sets[m] = (sets[m] || 0) + n;
    };
    const setRirs = [];
    if (isMap(p.hardSets) && Object.keys(p.hardSets).length) {
      for (const [k, v] of Object.entries(p.hardSets)) add(k, v);
    } else if (Array.isArray(p.sets)) {
      for (const s of p.sets) {
        if (!s || s.warmup || s.hard === false) continue;
        const sr = s.rir != null ? +s.rir : (s.rpe != null ? Math.max(0, 10 - +s.rpe) : null);
        if (sr != null && sr > 4 && s.hard !== true) continue;
        if (sr != null && !Number.isNaN(sr)) setRirs.push(sr);
        const targets = Array.isArray(s.muscles) ? s.muscles : [s.muscle || s.group || s.target];
        const cnt = +(s.hardSets ?? s.sets ?? 1) || 1;
        for (const t of targets) add(t, cnt);
      }
    } else if (isMap(p.sets) && Object.keys(p.sets).length) {
      for (const [k, v] of Object.entries(p.sets)) add(k, v);
    } else if (isMap(p.musclesWorked)) {
      for (const [k, v] of Object.entries(p.musclesWorked)) {
        if (typeof v === 'number' || (typeof v === 'string' && !Number.isNaN(+v))) add(k, v);
        else if (isMap(v)) add(k, v.hardSets ?? v.sets ?? 1);
      }
    }
    if (!Object.values(sets).some((v) => v > 0)) {
      const rawList = Array.isArray(p.musclesWorked)
        ? p.musclesWorked
        : typeof p.musclesWorked === 'string'
          ? p.musclesWorked.split(/[,;/]+/)
          : [];
      const items = rawList.map((it) => typeof it === 'string'
        ? { m: it, n: null }
        : isMap(it) ? { m: it.muscle || it.name || it.id, n: (it.hardSets ?? it.sets) != null ? +(it.hardSets ?? it.sets) : null } : null
      ).filter(Boolean);
      const totalHard = typeof p.hardSets === 'number' ? p.hardSets : (typeof p.sets === 'number' ? p.sets : 0);
      const uncounted = items.filter((x) => !(x.n > 0));
      const per = uncounted.length ? Math.max(1, totalHard > 0 ? totalHard / uncounted.length : 3) : 0;
      for (const it of items) add(it.m, it.n > 0 ? it.n : per);
    }
    const isHiFlag = Boolean(p.highImpact || String(p.impact || '').toLowerCase() === 'high');
    const hiMatch = HI_CARDIO.find((x) => x.rx.test(mod));
    if (!Object.values(sets).some((v) => v > 0) && (hiMatch || isHiFlag)) {
      const weights = hiMatch ? hiMatch.w : { Quads: 1.0, Hams: 1.0, Glutes: 0.9, Calves: 1.1, Core: 0.6 };
      const effDur = dur > 0 ? dur : 30;
      const effRpe = rpe != null ? Math.max(5, Math.min(10, rpe)) : 7.5;
      const base = Math.min(8, Math.max(2, (effDur / 15) * (effRpe / 7)));
      for (const [m, w] of Object.entries(weights)) sets[m] = Math.max(1, Math.round(base * w));
    }
    const sor = {};
    const rawSor = p.sor || p.soreness;
    if (isMap(rawSor)) {
      for (const [k, v] of Object.entries(rawSor)) {
        const n = +v;
        if (n > 0) for (const m of resolveM(k)) sor[m] = Math.max(sor[m] || 0, Math.min(5, n));
      }
    }
    if (!Object.values(sets).some((v) => v > 0) && !Object.values(sor).some((v) => v > 0)) return null;
    const rir = p.rir != null && !Number.isNaN(+p.rir)
      ? +p.rir
      : setRirs.length
        ? Math.min(...setRirs)
        : rpe != null
          ? Math.max(0, Math.min(5, 10 - rpe))
          : 2;
    const id = String(p.id || p.sessionId || p.loadId || crypto.randomUUID());
    return { id, day, ts, mod: mod || 'training', sets, sor, meta: { rir, rpe, dur, src: p.source || 'training:load' } };
  };
  const rows = van.state([]);
  if (!state.muscleReadiness) state.muscleReadiness = van.state({});
  const readDaily = () => {
    const r = state.dailyReadiness?.val;
    if (r == null) return null;
    if (typeof r === 'number') return { score: Math.round(r), status: stOf(r), spike: false, ratio: null, sup: false };
    const score = r.score ?? r.pct ?? r.readiness ?? null;
    const ratio = r.ratio ?? r.acwr ?? null;
    const spike = Boolean(r.spike || r.loadSpike || (typeof ratio === 'number' && ratio > 1.5));
    const status = r.status || r.label || (spike ? 'Load Spike' : score != null ? stOf(score) : null);
    return { score, ratio, spike, sup: Boolean(r.sup || r.calibrating), status };
  };
  const calc = (now = Date.now()) => {
    const rs = rows.val;
    const muscles = M.map((m) => {
      const hits = rs.filter((x) => (x.sets[m] || 0) > 0 || (x.sor[m] || 0) > 0);
      if (!hits.length) return { m, pct: 100, st: 'Ready', needH: 36, hrs: 72, why: `${m}: cleared` };
      const last = hits[hits.length - 1];
      const win = hits.filter((x) => last.ts - x.ts <= D);
      const hs = Math.min(24, win.reduce((a, x) => a + (+x.sets[m] || 0), 0));
      const so = win.reduce((a, x) => Math.max(a, +x.sor[m] || 0), 0);
      const rirs = win.map((x) => x.meta.rir).filter((v) => v != null && !Number.isNaN(+v)).map(Number);
      const rir = rirs.length ? Math.min(...rirs) : 2;
      const setHit = [...win].reverse().find((x) => (x.sets[m] || 0) > 0);
      const refTs = setHit ? setHit.ts : last.ts;
      const hrs = Math.max(0, (now - refTs) / 36e5);
      const needH = Math.min(72, Math.max(36, 36 + hs * 1.5 + Math.max(0, 4 - rir) * 3 + so * 4));
      const pct = Math.min(100, Math.round((hrs / needH) * 100));
      const st = stOf(pct);
      const alt = LOW.has(m) ? 'upper/active' : 'lower/active';
      const src = setHit?.mod || last.mod || '';
      const tag = src ? ` [${src}]` : '';
      return {
        m, pct, st, needH: Math.round(needH), hrs: Math.round(hrs),
        why: `${m}${tag}: ${Math.round(hs)}s ${Math.round(hrs)}h ago, sor ${so}/5 — ${pct < 55 ? alt : pct < 85 ? 'RPE <=7' : 'cleared'} (${Math.round(needH)}h)`
      };
    });
    const cal = Array.from({ length: 7 }, (_, k) => {
      const worst = muscles.reduce((w, x) => Math.min(w, Math.min(100, Math.round(((x.hrs + k * 24) / x.needH) * 100))), 100);
      const tip = muscles.filter((x) => (x.hrs + k * 24) / x.needH < 0.85).slice(0, 2).map((x) => x.m).join(', ') || 'Cleared';
      return { d: new Date(now + k * D).toISOString().slice(5, 10), st: stOf(worst), worst, tip };
    });
    return { muscles, cal };
  };
  const publish = () => {
    const { muscles } = calc();
    const next = {};
    for (const x of muscles) next[x.m] = x.pct;
    const prev = state.muscleReadiness.val || {};
    if (M.some((m) => prev[m] !== next[m])) state.muscleReadiness.val = next;
  };
  const load = async () => {
    await db.run(DDL).catch(() => {});
    await db.run(DDL_LOAD).catch(() => {});
    const [q1, q2] = await Promise.all([
      db.query('SELECT ts,mod,sor,sets,meta FROM recovery_logs ORDER BY ts ASC').catch(() => []),
      db.query('SELECT ts,mod,sor,sets,meta FROM recovery_decay_loads ORDER BY ts ASC').catch(() => [])
    ]);
    rows.val = [...(q1 || []), ...(q2 || [])]
      .map((r) => ({ ts: +r.ts || 0, mod: r.mod || '', sor: J(r.sor, {}), sets: J(r.sets, {}), meta: J(r.meta, {}) }))
      .filter((r) => r.ts > 0)
      .sort((a, b) => a.ts - b.ts);
    publish();
  };
  const onTrainingLoad = async (payload) => {
    const rec = parseLoad(payload);
    if (!rec) return;
    await db.run(DDL_LOAD).catch(() => {});
    await db.run(
      'INSERT INTO recovery_decay_loads(id,day,ts,mod,sets,sor,meta) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET day=excluded.day,ts=excluded.ts,mod=excluded.mod,sets=excluded.sets,sor=excluded.sor,meta=excluded.meta',
      [rec.id, rec.day, rec.ts, rec.mod, JSON.stringify(rec.sets), JSON.stringify(rec.sor), JSON.stringify(rec.meta)]
    ).catch(() => {});
    await load();
  };
  const view = () => section({ style: 'display:grid;gap:8px' }, () => {
    const { muscles, cal } = calc();
    const dr = readDaily();
    return div({ style: 'display:grid;gap:8px' },
      div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
        strong('7-Day Recovery Calendar & Decay (36–72h)'),
        div({ style: 'display:flex;align-items:center;gap:6px' },
          dr ? small({ style: `color:${dr.spike ? COL['Rest / Active Recovery Suggested'] : 'inherit'}` },
            `${dr.spike ? 'Load Spike' : (dr.status || 'Readiness')}${dr.score != null ? ` ${Math.round(dr.score)}%` : ''}${dr.ratio != null ? ` · ACWR ${dr.sup ? 'Cal' : Number(dr.ratio).toFixed(2)}` : ''}`
          ) : '',
          button({ onclick: () => emit('recovery:log') }, 'Log')
        )
      ),
      div({ style: 'display:grid;grid-template-columns:repeat(7,1fr);gap:4px' },
        ...cal.map((c) => div({ title: `${c.st} · ${c.tip}`, style: `padding:4px;border-radius:6px;text-align:center;border:1px solid ${COL[c.st]};font-size:.75rem` }, strong(c.d), div(c.st.split(' ')[0]), small(`${c.worst}%`)))
      ),
      details(
        summary('Muscle Decay Rationales'),
        small('DecayH = clamp(36 + sets*1.5 + max(0,4-RIR)*3 + sor*4, 36, 72)'),
        ul({ style: 'margin:4px 0;padding-left:18px;font-size:.8rem' }, ...muscles.map((x) => li({ style: `color:${COL[x.st]}` }, `${x.st} (${x.pct}%): ${x.why}`)))
      )
    );
  });
  const muscleRow = () => div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-top:1px solid rgba(128,128,128,.2);font-size:.8rem' }, () => {
    const { muscles, cal } = calc();
    const dr = readDaily();
    const c = cal[0];
    const tired = muscles.filter((x) => x.pct < 85).sort((a, b) => a.pct - b.pct);
    const summaryTxt = tired.length
      ? tired.slice(0, 3).map((x) => `${x.m} ${x.pct}%`).join(' · ') + (tired.length > 3 ? ` +${tired.length - 3}` : '')
      : 'All cleared';
    const statusCol = dr?.spike ? COL['Rest / Active Recovery Suggested'] : COL[c.st];
    return div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%' },
      div({ style: 'display:flex;flex-direction:column;gap:2px;min-width:0' },
        strong({ style: 'font-size:.78rem' }, 'Muscle Readiness'),
        small({ style: 'opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis' }, summaryTxt)
      ),
      div({ style: 'display:flex;align-items:center;gap:6px;flex-shrink:0' },
        small({ style: `color:${statusCol};font-weight:600` }, dr?.spike ? `Spike · ${c.worst}%` : `${c.worst}%`),
        navigate ? button({ style: 'font-size:.72rem;padding:2px 6px', onclick: () => navigate('recovery-decay') }, '7d') : '',
        button({ style: 'font-size:.72rem;padding:2px 6px', onclick: () => emit('recovery:log') }, 'Log')
      )
    );
  });
  const rowSpec = { id: 'recovery-decay', label: 'Muscle Readiness', order: 20, view: muscleRow };
  if (!state.readinessRows) state.readinessRows = van.state([]);
  state.readinessRows.val = [...(state.readinessRows.val || []).filter((x) => x.id !== 'recovery-decay'), rowSpec];
  const offs = [
    on('db:changed', load),
    on('recovery:logged', load),
    on('training:load', onTrainingLoad),
    on('readiness:rows:request', () => emit('readiness:row', rowSpec))
  ];
  const unsubSlot = ui?.contributeWidget?.('readiness', rowSpec)
    || ui?.registerWidgetRow?.('readiness', rowSpec)
    || registry?.contribute?.('readiness:widget', rowSpec);
  if (typeof unsubSlot === 'function') offs.push(unsubSlot);
  emit('readiness:row', rowSpec);
  const timer = setInterval(publish, 9e5);
  load();
  return {
    id: 'recovery-decay',
    view,
    readinessRow: rowSpec,
    dispose: () => {
      clearInterval(timer);
      offs.forEach((f) => { try { f && f(); } catch {} });
      if (state.readinessRows) state.readinessRows.val = (state.readinessRows.val || []).filter((x) => x.id !== 'recovery-decay');
      emit('readiness:row:remove', { id: 'recovery-decay' });
    }
  };
};
