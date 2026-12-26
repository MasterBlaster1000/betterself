/**
 * @fileoverview Mesocycle template and deload scheduler that saves current workouts and launches multi-week training blocks.
 * It owns str_tpl, writes planned strength session dates idempotently to the shared training_plan table, snapshots exercises from str_log, mutates state.strWid and state.strDeload, and triggers route navigation.
 * Maintaining sibling isolation, it orchestrates multi-week schedules and live workouts via calendar:schedule-block, str:session, and str:add emissions while refreshing on db:changed.
 */
export default ({ van, tags, db, state, emit, on, toast, navigate }) => {
  const { div, section, article, input, button, small, strong, span } = tags;
  const S = van.state, uid = () => crypto.randomUUID();
  const todayIso = () => {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  };
  const DAY_ORDER = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
  const tpls = S([]), plans = S([]), name = S(''), wks = S(4), del = S(4), start = S(todayIso()), days = S([1, 3, 5]);
  const blockIds = new Map(), slotIds = new Map();
  let disposed = false, busy = 0;

  const parseEx = raw => {
    try {
      const parsed = JSON.parse(raw || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const syncIdCache = rows => {
    const counts = new Map();
    for (const r of rows) {
      const tid = r.tpl_id || r.template_id;
      const mod = r.type || r.kind || r.modality || '';
      if (!tid || (mod && mod !== 'strength') || r.status === 'cancelled') continue;
      if (r.block_id && !blockIds.has(tid)) blockIds.set(tid, r.block_id);
      const wk = +r.week || 1;
      const key = `${tid}:${wk}`;
      const slot = (counts.get(key) || 0) + 1;
      counts.set(key, slot);
      if (r.id) slotIds.set(`${tid}:${wk}:${slot}`, r.id);
    }
  };

  const load = async () => {
    if (disposed || busy) return;
    try {
      const rows = (await db.query('SELECT * FROM str_tpl ORDER BY ts DESC')) || [];
      if (!disposed) tpls.val = rows;
    } catch {
      if (!disposed) tpls.val = [];
    }
    try {
      const planned = (await db.query('SELECT * FROM training_plan ORDER BY date ASC, ts ASC')) || [];
      syncIdCache(planned);
      if (!disposed) plans.val = planned;
    } catch {
      if (!disposed) plans.val = [];
    }
  };

  const toggleDay = dow => {
    const cur = days.val;
    if (cur.includes(dow)) {
      if (cur.length > 1) days.val = cur.filter(d => d !== dow);
    } else {
      days.val = DAY_ORDER.map(([d]) => d).filter(d => d === dow || cur.includes(d));
    }
  };

  const saveTpl = async () => {
    let cur = [];
    try {
      const rows = (await db.query('SELECT wid,ex FROM str_log ORDER BY ord,ts')) || [];
      const w = state?.strWid?.val || rows[rows.length - 1]?.wid;
      cur = rows.filter(r => r.wid === w);
    } catch {}
    if (!cur.length) return toast?.('Log exercises first');
    const nm = (name.val || '').trim() || 'Mesocycle A';
    const prev = tpls.val.find(t => t.name === nm);
    const tid = prev?.id || uid();
    const totalWks = Math.max(1, Math.min(16, +wks.val || 4));
    const delWk = Math.max(1, Math.min(16, +del.val || 4));
    const data = JSON.stringify([...new Map(cur.map(s => [s.ex, { ex: s.ex, sets: cur.filter(x => x.ex === s.ex).length }])).values()]);
    await db.run(
      'INSERT INTO str_tpl(id,name,weeks,deload,data,ts) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,weeks=excluded.weeks,deload=excluded.deload,data=excluded.data,ts=excluded.ts',
      [tid, nm, totalWks, delWk, data, Date.now()],
      'str:tpl'
    );
    await load();
    toast?.('Saved mesocycle');
  };

  const buildBlock = (t, firstWid = null) => {
    const baseStr = /^\d{4}-\d{2}-\d{2}$/.test(start.val) ? start.val : todayIso();
    const [y, m, d] = baseStr.split('-').map(Number);
    const totalWks = Math.max(1, Math.min(16, +t.weeks || 4));
    const delWk = +t.deload || 0;
    const activeDays = days.val.length ? days.val : [1, 3, 5];
    const daySet = new Set(activeDays);
    const exercises = parseEx(t.data);
    const blockId = blockIds.get(t.id) || uid();
    blockIds.set(t.id, blockId);
    const now = Date.now(), sessions = [];

    for (let wk = 1; wk <= totalWks; wk++) {
      const isDel = wk === delWk;
      let slot = 0;
      for (let offDay = 0; offDay < 7; offDay++) {
        const dt = new Date(Date.UTC(y, m - 1, d + (wk - 1) * 7 + offDay));
        const dow = dt.getUTCDay();
        if (!daySet.has(dow)) continue;
        slot++;
        const slotKey = `${t.id}:${wk}:${slot}`;
        const sid = slotIds.get(slotKey) || uid();
        slotIds.set(slotKey, sid);
        const date = dt.toISOString().slice(0, 10);
        const wid = wk === 1 && slot === 1 && firstWid ? firstWid : null;
        const title = `${t.name} · W${wk}D${slot}${isDel ? ' (Deload)' : ''}`;
        sessions.push({
          id: sid,
          blockId,
          tplId: t.id,
          wid,
          date,
          dayOfWeek: dow,
          type: 'strength',
          category: 'strength',
          title,
          name: title,
          week: wk,
          session: slot,
          deload: isDel,
          exercises,
          data: JSON.stringify({ tplId: t.id, blockId, wid, week: wk, session: slot, deload: isDel, exercises }),
          status: wid ? 'active' : 'planned',
          ts: now
        });
      }
    }

    return {
      blockId,
      tplId: t.id,
      name: t.name,
      type: 'strength',
      category: 'strength',
      startDate: sessions[0]?.date || baseStr,
      endDate: sessions[sessions.length - 1]?.date || baseStr,
      weeks: totalWks,
      deloadWeek: delWk,
      days: [...activeDays],
      exercises,
      sessions,
      ts: now
    };
  };

  const getPlanWriter = async () => {
    await db.run(
      'CREATE TABLE IF NOT EXISTS training_plan(id TEXT PRIMARY KEY,date TEXT,type TEXT,title TEXT,block_id TEXT,tpl_id TEXT,week INT,deload INT,data TEXT,status TEXT,ts INT)',
      [],
      'training:plan'
    );
    let info = [], existing = [];
    try { info = (await db.query('PRAGMA table_info(training_plan)')) || []; } catch {}
    try { existing = (await db.query('SELECT * FROM training_plan')) || []; } catch {}

    const cols = info.length
      ? info.map(c => c.name)
      : ['id', 'date', 'type', 'title', 'block_id', 'tpl_id', 'week', 'deload', 'data', 'status', 'ts'];
    const hasId = cols.includes('id');
    const placeholders = cols.map(() => '?').join(',');
    const updates = cols.filter(c => c !== 'id').map(c => `${c}=excluded.${c}`).join(',');
    const sql = hasId && updates
      ? `INSERT INTO training_plan(${cols.join(',')}) VALUES(${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updates}`
      : `INSERT OR IGNORE INTO training_plan(${cols.join(',')}) VALUES(${placeholders})`;

    const valFor = (col, s) => {
      switch (col) {
        case 'id': return s.id;
        case 'date': case 'day': case 'dt': case 'scheduled_date': return s.date;
        case 'type': case 'kind': case 'modality': case 'category': case 'sport': return 'strength';
        case 'title': case 'name': case 'label': case 'workout': return s.title;
        case 'block_id': case 'plan_id': case 'meso_id': return s.blockId;
        case 'tpl_id': case 'template_id': return s.tplId;
        case 'wid': case 'session_id': return s.wid || '';
        case 'week': case 'wk': return s.week;
        case 'deload': case 'is_deload': return s.deload ? 1 : 0;
        case 'data': case 'meta': case 'payload': case 'exercises': case 'notes': case 'details': return s.data;
        case 'status': case 'state': return s.status;
        case 'done': case 'completed': return s.status === 'done' ? 1 : 0;
        case 'ts': case 'created_at': case 'updated_at': return s.ts;
        default: return null;
      }
    };

    return { cols, hasId, existing, upsert: s => db.run(sql, cols.map(c => valFor(c, s)), 'training:plan') };
  };

  const persistBlock = async block => {
    busy++;
    try {
      const { cols, hasId, existing, upsert } = await getPlanWriter();
      const activeIds = new Set();
      for (const s of block.sessions) {
        const dup = existing.find(r =>
          r.id === s.id ||
          ((r.date || r.day || r.dt) === s.date && (r.title || r.name || r.label) === s.title)
        );
        if (dup?.id) s.id = dup.id;
        activeIds.add(s.id);
        await upsert(s);
      }
      if (hasId && cols.includes('status')) {
        for (const r of existing) {
          if ((r.tpl_id === block.tplId || r.block_id === block.blockId) && r.status === 'planned' && r.id && !activeIds.has(r.id)) {
            await upsert({
              id: r.id,
              blockId: r.block_id || block.blockId,
              tplId: r.tpl_id || block.tplId,
              wid: r.wid || '',
              date: r.date || r.day || block.startDate,
              title: r.title || r.name || block.name,
              week: +r.week || 1,
              deload: !!r.deload,
              data: r.data || '{}',
              status: 'cancelled',
              ts: block.ts
            });
          }
        }
      }
    } catch {} finally {
      busy--;
    }
    await load();
  };

  const markWeekActive = async (t, wk, wid) => {
    const bid = blockIds.get(t.id);
    const target = plans.val.find(r => (r.tpl_id === t.id || (bid && r.block_id === bid)) && +r.week === wk && r.status === 'planned');
    if (!target?.id) return;
    busy++;
    try {
      const { upsert } = await getPlanWriter();
      let meta = {};
      try { meta = JSON.parse(target.data || '{}') || {}; } catch {}
      await upsert({
        id: target.id,
        blockId: target.block_id || bid || t.id,
        tplId: target.tpl_id || t.id,
        wid,
        date: target.date || target.day || todayIso(),
        title: target.title || target.name || `${t.name} · W${wk}`,
        week: wk,
        deload: !!target.deload,
        data: JSON.stringify({ ...meta, wid }),
        status: 'active',
        ts: Date.now()
      });
    } catch {} finally {
      busy--;
    }
    await load();
  };

  const scheduleBlock = (t, notify = true, firstWid = null) => {
    const block = buildBlock(t, firstWid);
    emit('calendar:schedule-block', block);
    const done = persistBlock(block);
    if (notify) toast?.(`Scheduled ${t.name} (${block.sessions.length} sessions · ${block.startDate} to ${block.endDate})`);
    return { block, done };
  };

  const apply = (t, wk, launchFullBlock = false) => {
    const wid = uid(), isDel = wk === +t.deload;
    const bid = blockIds.get(t.id);
    const hasPlan = plans.val.some(r => (r.tpl_id === t.id || (bid && r.block_id === bid)) && r.status !== 'cancelled');
    if (launchFullBlock || (wk === 1 && !hasPlan)) {
      scheduleBlock(t, false, wk === 1 ? wid : null);
    } else if (hasPlan) {
      markWeekActive(t, wk, wid);
    }
    if (state?.strWid) state.strWid.val = wid;
    if (state?.strDeload) state.strDeload.val = isDel;
    emit('str:session', { wid, deload: isDel });
    for (const g of parseEx(t.data)) {
      for (let i = 0; i < (g.sets || 3); i++) emit('str:add', { ex: g.ex, wid });
    }
    toast?.(`${t.name} W${wk}/${t.weeks}${isDel ? ' (Deload)' : ''}`);
    navigate?.('strength-log');
  };

  const off = [on('db:changed', load)];
  db.run('CREATE TABLE IF NOT EXISTS str_tpl(id TEXT PRIMARY KEY,name TEXT,weeks INT,deload INT,data TEXT,ts INT)', [], 'str:tpl')
    .then(load)
    .catch(() => {});

  const view = () => section(
    div(
      input({ placeholder: 'Mesocycle Name', oninput: e => name.val = e.target.value }),
      input({ type: 'number', value: 4, min: 1, max: 16, oninput: e => wks.val = +e.target.value }),
      small('wks · Deload'),
      input({ type: 'number', value: 4, min: 1, max: 16, oninput: e => del.val = +e.target.value }),
      button({ onclick: saveTpl }, 'Save Current')
    ),
    div(
      small('Start '),
      input({
        type: 'date',
        value: () => start.val,
        oninput: e => { if (e.target.value) start.val = e.target.value; }
      }),
      small(' · Strength Days '),
      ...DAY_ORDER.map(([dow, lbl]) => button({
        type: 'button',
        onclick: () => toggleDay(dow),
        style: () => `opacity:${days.val.includes(dow) ? 1 : 0.45};font-weight:${days.val.includes(dow) ? '700' : '400'}`
      }, () => `${days.val.includes(dow) ? '✓ ' : ''}${lbl}`))
    ),
    () => div(...tpls.val.map(t => {
      const bid = blockIds.get(t.id);
      const scheduled = plans.val.filter(r => (r.tpl_id === t.id || (bid && r.block_id === bid)) && r.status !== 'cancelled');
      const range = scheduled.length
        ? ` · ${scheduled.length} planned (${scheduled[0].date || ''} → ${scheduled[scheduled.length - 1].date || ''}) `
        : ' ';
      return article(
        strong(t.name),
        small(` ${t.weeks}w · D${t.deload}${range}`),
        button({ onclick: () => apply(t, 1, true) }, 'Launch Block'),
        button({ onclick: () => scheduleBlock(t, true) }, 'Schedule'),
        ...Array.from({ length: +t.weeks || 1 }, (_, i) => button(
          { onclick: () => apply(t, i + 1, false) },
          `W${i + 1}${i + 1 === +t.deload ? 'D' : ''}`
        ))
      );
    })),
    () => {
      const upcoming = plans.val.filter(r => r.status !== 'cancelled');
      if (!upcoming.length) return div();
      return div(
        small('Planned Training Schedule '),
        ...upcoming.slice(0, 14).map(r => {
          const mod = (r.type || r.kind || r.modality || 'session').toUpperCase();
          const dt = r.date || r.day || r.dt || '';
          const label = r.title || r.name || r.label || 'Session';
          return div(small(`${dt} · `), strong(`[${mod}] `), span(label), small(r.status === 'active' ? ' (active)' : ''));
        })
      );
    }
  );

  return {
    id: 'strength-programs',
    view,
    dispose: () => {
      disposed = true;
      while (off.length) off.pop()?.();
    }
  };
};
