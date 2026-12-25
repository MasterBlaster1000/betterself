/**
 * @fileoverview Mesocycle template and deload scheduler that saves current workouts and launches multi-week training blocks.
 * It owns the str_tpl SQLite table, snapshots exercises from str_log, mutates state.strWid and state.strDeload, and triggers route navigation.
 * Maintaining strict sibling isolation, it orchestrates new sessions purely via str:session and str:add emissions while refreshing on db:changed.
 */
export default ({ van, tags, db, state, emit, on, toast, navigate }) => {
  const { div, section, article, input, button, small, strong } = tags;
  const S = van.state, uid = () => crypto.randomUUID();
  const tpls = S([]), name = S(''), wks = S(4), del = S(4);
  const load = async () => { tpls.val = (await db.query('SELECT * FROM str_tpl ORDER BY ts DESC')) || []; };
  const saveTpl = async () => {
    let cur = [];
    try { const rows = (await db.query('SELECT wid,ex FROM str_log ORDER BY ord,ts')) || [], w = state?.strWid?.val || rows[rows.length - 1]?.wid; cur = rows.filter(r => r.wid === w); } catch {}
    if (!cur.length) return toast?.('Log exercises first');
    const data = JSON.stringify([...new Map(cur.map(s => [s.ex, { ex: s.ex, sets: cur.filter(x => x.ex === s.ex).length }])).values()]);
    await db.run('INSERT OR REPLACE INTO str_tpl VALUES(?,?,?,?,?,?)', [uid(), name.val || 'Mesocycle A', +wks.val || 4, +del.val || 4, data, Date.now()], 'str:tpl');
    await load(); toast?.('Saved mesocycle');
  };
  const apply = (t, wk) => {
    const wid = uid(), isDel = wk === +t.deload;
    if (state?.strWid) state.strWid.val = wid;
    if (state?.strDeload) state.strDeload.val = isDel;
    emit('str:session', { wid, deload: isDel });
    for (const g of JSON.parse(t.data || '[]')) for (let i = 0; i < (g.sets || 3); i++) emit('str:add', { ex: g.ex, wid });
    toast?.(`${t.name} W${wk}/${t.weeks}${isDel ? ' (Deload)' : ''}`);
    navigate?.('strength-log');
  };
  const off = [on('db:changed', load)];
  db.run('CREATE TABLE IF NOT EXISTS str_tpl(id TEXT PRIMARY KEY,name TEXT,weeks INT,deload INT,data TEXT,ts INT)', [], 'str:tpl').then(load).catch(() => {});
  const view = () => section(
    div(input({ placeholder: 'Mesocycle Name', oninput: e => name.val = e.target.value }), input({ type: 'number', value: 4, min: 1, max: 16, oninput: e => wks.val = +e.target.value }), small('wks · Deload'), input({ type: 'number', value: 4, min: 1, max: 16, oninput: e => del.val = +e.target.value }), button({ onclick: saveTpl }, 'Save Current')),
    () => div(...tpls.val.map(t => article(strong(t.name), small(` ${t.weeks}w · D${t.deload} `), ...Array.from({ length: t.weeks }, (_, i) => button({ onclick: () => apply(t, i + 1) }, `W${i + 1}${i + 1 === t.deload ? 'D' : ''}`)))))
  );
  return { id: 'strength-programs', dispose: () => off.forEach(f => f?.()) };
};
