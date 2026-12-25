/**
 * @fileoverview Effort and annotation editor that tracks supersets, paired RPE/RIR values, tempo, notes, and custom metadata per set.
 * It owns the str_meta SQLite table and updates str_log sort order during drag-and-drop exercise reordering while reading state.strWid and state.strExp.
 * Built for independent deletion, it safely tolerates missing str_log tables and syncs strictly through db:changed and str:session listeners disposed on teardown.
 */
export default ({ van, tags, db, state, on }) => {
  const { div, section, input, select, option, strong, small } = tags;
  const S = van.state, wid = state?.strWid || S(''), exp = state?.strExp || S('inter');
  exp.val ||= 'inter';
  const sets = S([]), meta = S({});
  let drag = null;
  const load = async () => {
    meta.val = Object.fromEntries(((await db.query('SELECT * FROM str_meta')) || []).map(m => [m.id, m]));
    try { sets.val = (await db.query('SELECT id,wid,ex,ord FROM str_log ORDER BY ord,ts')) || []; } catch { sets.val = []; }
  };
  const saveM = async (id, ex, p) => {
    const m = { id, ex, sup: '', rpe: 8, rir: 2, tempo: '3-1-1-0', note: '', kv: '', ...(meta.val[id] || {}), ...p };
    if (p.rpe != null && p.rpe !== '') { m.rpe = Math.min(10, Math.max(6, +p.rpe | 0)); m.rir = 10 - m.rpe; }
    if (p.rir != null && p.rir !== '') { m.rir = Math.min(4, Math.max(0, +p.rir | 0)); m.rpe = 10 - m.rir; }
    await db.run('INSERT OR REPLACE INTO str_meta VALUES(?,?,?,?,?,?,?,?)', [m.id, m.ex, m.sup, m.rpe, m.rir, m.tempo, m.note, m.kv], 'str:meta');
    await load();
  };
  const reorder = async (a, b) => {
    if (!a || !b || a === b) return;
    const cur = sets.val.filter(s => !wid.val || s.wid === wid.val), oa = cur.find(s => s.ex === a)?.ord, ob = cur.find(s => s.ex === b)?.ord;
    if (oa == null || ob == null) return;
    try { for (const s of cur) if (s.ex === a || s.ex === b) await db.run('UPDATE str_log SET ord=? WHERE id=?', [s.ex === a ? ob : oa, s.id], 'str:ord'); } catch {}
    await load();
  };
  const off = [on('db:changed', load), on('str:session', ({ detail: d }) => { d?.wid && (wid.val = d.wid); load(); })];
  db.run('CREATE TABLE IF NOT EXISTS str_meta(id TEXT PRIMARY KEY,ex TEXT,sup TEXT,rpe INT,rir INT,tempo TEXT,note TEXT,kv TEXT)', [], 'str:meta').then(load).catch(() => {});
  const inp = (v, ph, fn) => input({ value: v ?? '', placeholder: ph, onchange: e => fn(e.target.value) });
  const view = () => section(
    select({ value: exp.val, onchange: e => exp.val = e.target.value }, ...['novice', 'inter', 'adv'].map(x => option({ value: x, selected: x === exp.val }, x))),
    () => div(...sets.val.filter(s => !wid.val || s.wid === wid.val).map(s => {
      const m = meta.val[s.id] || {};
      return div({ draggable: true, ondragstart: () => drag = s.ex, ondragover: e => e.preventDefault(), ondrop: () => reorder(drag, s.ex) },
        strong(s.ex), inp(m.sup, 'Sup', v => saveM(s.id, s.ex, { sup: v })),
        ...(exp.val !== 'novice' ? [inp(m.rpe, 'RPE', v => saveM(s.id, s.ex, { rpe: v })), inp(m.rir, 'RIR', v => saveM(s.id, s.ex, { rir: v }))] : []),
        inp(m.tempo || '3-1-1-0', 'Tempo', v => saveM(s.id, s.ex, { tempo: v })), inp(m.note, 'Note', v => saveM(s.id, s.ex, { note: v })), inp(m.kv, 'k:v', v => saveM(s.id, s.ex, { kv: v }))
      );
    }), sets.val.length ? '' : small('Log sets to edit RPE, tempo & order'))
  );
  return { id: 'strength-rpe', dispose: () => off.forEach(f => f?.()) };
};
