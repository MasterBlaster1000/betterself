/**
 * @fileoverview Effort and annotation editor that tracks supersets, paired RPE/RIR values, tempo, notes, and custom metadata per set.
 * It owns the str_meta SQLite table and updates str_log sort order during drag-and-drop exercise reordering while reading state.strWid and state.strExp.
 * Built for independent deletion, it safely tolerates missing str_log tables and syncs through db:changed, str:meta-updated, and str:session listeners disposed on teardown.
 */
export default ({ van, tags, db, state, emit, on }) => {
  const { div, section, input, select, option, strong, small } = tags;
  const S = van.state, wid = state?.strWid || S(''), exp = state?.strExp || S('inter');
  exp.val ||= 'inter';
  wid.val ??= '';
  const sets = S([]), meta = S({});
  let drag = null, busy = 0, dead = false;

  const clampEffort = (v, fb) => {
    const n = Number(v);
    return v === '' || v == null || !Number.isFinite(n) ? fb : Math.min(10, Math.max(0, Math.round(n * 2) / 2));
  };

  const isHardSet = (rpe, rir) => Number(rir) <= 4 && Number(rpe) >= 6;

  const load = async () => {
    if (dead) return;
    try {
      meta.val = Object.fromEntries(((await db.query('SELECT * FROM str_meta')) || []).map(m => [m.id, m]));
    } catch {
      meta.val = {};
    }
    try {
      sets.val = (await db.query('SELECT id,wid,ex,ord FROM str_log ORDER BY ord,ts')) || [];
    } catch {
      sets.val = [];
    }
  };

  const saveM = async (id, ex, p = {}) => {
    if (dead) return;
    const sid = id || crypto.randomUUID(), prev = meta.val[sid] || {};
    const baseRpe = clampEffort(prev.rpe, 8), baseRir = clampEffort(prev.rir, 10 - baseRpe);
    let rpe = baseRpe, rir = baseRir;
    if (p.rpe != null && p.rpe !== '') { rpe = clampEffort(p.rpe, baseRpe); rir = 10 - rpe; }
    if (p.rir != null && p.rir !== '') { rir = clampEffort(p.rir, baseRir); rpe = 10 - rir; }
    const m = {
      id: sid,
      ex: ex ?? prev.ex ?? '',
      sup: p.sup !== undefined ? p.sup : (prev.sup ?? ''),
      rpe,
      rir,
      tempo: p.tempo !== undefined ? p.tempo : (prev.tempo || '3-1-1-0'),
      note: p.note !== undefined ? p.note : (prev.note ?? ''),
      kv: p.kv !== undefined ? p.kv : (prev.kv ?? '')
    };
    busy++;
    try {
      await db.run(
        'INSERT INTO str_meta(id,ex,sup,rpe,rir,tempo,note,kv) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET ex=excluded.ex,sup=excluded.sup,rpe=excluded.rpe,rir=excluded.rir,tempo=excluded.tempo,note=excluded.note,kv=excluded.kv',
        [m.id, m.ex, m.sup, m.rpe, m.rir, m.tempo, m.note, m.kv],
        'str:meta'
      );
      await load();
      if (!dead) {
        const hard = isHardSet(m.rpe, m.rir);
        const setWid = sets.val.find(s => s.id === m.id)?.wid || wid.val || '';
        emit?.('db:changed', { table: 'str_meta', tag: 'str:meta', source: 'strength-rpe', id: m.id, wid: setWid });
        emit?.('str:meta-updated', { ...m, setId: m.id, wid: setWid, hard, isHard: hard, meta: meta.val });
      }
    } finally {
      busy--;
    }
  };

  const reorder = async (a, b) => {
    if (dead || !a || !b || a === b) return;
    const cur = sets.val.filter(s => !wid.val || s.wid === wid.val);
    const oa = cur.find(s => s.ex === a)?.ord, ob = cur.find(s => s.ex === b)?.ord;
    if (oa == null || ob == null) return;
    busy++;
    try {
      for (const s of cur) {
        if (s.ex === a || s.ex === b) {
          await db.run('UPDATE str_log SET ord=? WHERE id=?', [s.ex === a ? ob : oa, s.id], 'str:ord');
        }
      }
      await load();
      if (!dead) emit?.('db:changed', { table: 'str_log', tag: 'str:ord', source: 'strength-rpe', wid: wid.val });
    } catch {} finally {
      busy--;
    }
  };

  const off = [
    on('db:changed', e => { if (!busy && e?.detail?.source !== 'strength-rpe') load(); }),
    on('str:session', ({ detail: d } = {}) => { if (d?.wid) wid.val = d.wid; load(); })
  ];

  db.run(
    'CREATE TABLE IF NOT EXISTS str_meta(id TEXT PRIMARY KEY,ex TEXT,sup TEXT,rpe INT,rir INT,tempo TEXT,note TEXT,kv TEXT)',
    [],
    'str:meta'
  ).then(load).catch(() => {});

  const inp = (v, ph, fn) => input({ value: v ?? '', placeholder: ph, onchange: e => fn(e.target.value) });

  const view = () => section(
    select(
      { value: exp.val, onchange: e => { exp.val = e.target.value; } },
      ...['novice', 'inter', 'adv'].map(x => option({ value: x, selected: x === exp.val }, x))
    ),
    () => {
      const curWid = wid.val, curExp = exp.val, curMeta = meta.val;
      const cur = sets.val.filter(s => !curWid || s.wid === curWid);
      return div(
        ...cur.map(s => {
          const m = curMeta[s.id] || {};
          return div(
            { draggable: true, ondragstart: () => { drag = s.ex; }, ondragover: e => e.preventDefault(), ondrop: () => reorder(drag, s.ex) },
            strong(s.ex),
            inp(m.sup, 'Sup', v => saveM(s.id, s.ex, { sup: v })),
            ...(curExp !== 'novice' ? [
              inp(m.rpe, 'RPE', v => saveM(s.id, s.ex, { rpe: v })),
              inp(m.rir, 'RIR', v => saveM(s.id, s.ex, { rir: v }))
            ] : []),
            inp(m.tempo || '3-1-1-0', 'Tempo', v => saveM(s.id, s.ex, { tempo: v })),
            inp(m.note, 'Note', v => saveM(s.id, s.ex, { note: v })),
            inp(m.kv, 'k:v', v => saveM(s.id, s.ex, { kv: v }))
          );
        }),
        cur.length ? '' : small('Log sets to edit RPE, tempo & order')
      );
    }
  );

  return {
    id: 'strength-rpe',
    view,
    dispose: () => {
      dead = true;
      while (off.length) off.pop()?.();
    }
  };
};
