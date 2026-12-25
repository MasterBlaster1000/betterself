/**
 * @fileoverview Custom exercise manager that creates user-defined movements and toggles per-exercise weight units.
 * It initializes and writes custom records to SQLite str_ex and optionally broadcasts community submissions over mesh.publish using state.phoneId.
 * Running independently of the main catalog sibling, it stays synchronized solely via db:changed listeners and null-safe state.strUnit fallbacks.
 */
export default ({ van, tags, db, mesh, state, on, toast }) => {
  const { div, section, input, button, strong, small } = tags;
  const S = van.state, uid = () => crypto.randomUUID(), list = S([]);
  const cx = { name: '', pri: 'Chest', sec: '', pat: 'Horizontal Push', eq: 'Barbell', cat: 'Custom' };
  const load = async () => { list.val = (await db.query('SELECT * FROM str_ex WHERE custom=1')) || []; };
  const save = async (pub = false) => {
    if (!cx.name.trim()) return;
    const id = uid();
    await db.run('INSERT OR REPLACE INTO str_ex VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', [id, cx.name.trim(), cx.cat || cx.pat, cx.pri, cx.sec, cx.pat, cx.eq, 'inter', '', 0, 1, ''], 'str:ex');
    if (pub) mesh?.publish?.({ id: uid(), scope: 'strength:catalog', kind: 'ex.submit', author: state?.phoneId?.val || '', ref: id, payload: JSON.stringify({ ...cx, id }), ts: Date.now() });
    toast?.(pub ? 'Submitted to community' : 'Saved custom exercise');
    await load();
  };
  const flipU = async (e) => { await db.run('UPDATE str_ex SET unit=? WHERE id=?', [e.unit === 'lb' ? 'kg' : 'lb', e.id], 'str:ex'); await load(); };
  const off = [on('db:changed', load)];
  db.run('CREATE TABLE IF NOT EXISTS str_ex(id TEXT PRIMARY KEY,name TEXT,cat TEXT,pri TEXT,sec TEXT,pat TEXT,eq TEXT,diff TEXT,unit TEXT,fav INT,custom INT,meta TEXT)', [], 'str:ex').then(load).catch(() => {});
  const fld = (k, ph) => input({ placeholder: ph, value: cx[k], oninput: e => cx[k] = e.target.value });
  const view = () => section(
    div(fld('name', 'Name'), fld('pri', 'Primary'), fld('sec', 'Secondary'), fld('pat', 'Pattern'), fld('eq', 'Equipment'), fld('cat', 'Group')),
    div(button({ onclick: () => save(false) }, 'Save Private'), button({ onclick: () => save(true) }, 'Submit Community')),
    () => div(...list.val.map(e => div(strong(e.name), small(` ${e.pri} · ${e.eq} `), button({ onclick: () => flipU(e) }, e.unit || state?.strUnit?.val || 'kg'))))
  );
  return { id: 'strength-custom-ex', dispose: () => off.forEach(f => f?.()) };
};
