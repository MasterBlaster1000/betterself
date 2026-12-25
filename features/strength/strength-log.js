/**
 * @fileoverview Core workout set logger that manages active sessions, unit toggles, and set completion with automatic ENDURANCE_SET clamping above 12 reps.
 * It owns and initializes the str_log SQLite table, mutating shared state.strUnit and state.strWid while persisting set updates as its primary side effects.
 * As an air-gapped sibling cartridge, it coordinates via str:set emissions and db:changed, str:add, and str:session listeners that are cleaned up in dispose().
 */
export default ({ van, tags, db, state, emit, on }) => {
  const { div, section, input, select, option, button, strong } = tags;
  const S = van.state, uid = () => crypto.randomUUID(), T = 'WORKING,WARMUP,DROP_SET,MYO_REP,AMRAP,FAILED,ENDURANCE_SET'.split(',');
  const u = state?.strUnit || S('kg'), wid = state?.strWid || S(uid()), logs = S([]);
  u.val ||= 'kg'; wid.val ||= uid();
  const load = async () => { logs.val = (await db.query('SELECT * FROM str_log ORDER BY ord,ts')) || []; };
  const save = async (s) => {
    const r = Math.max(0, Math.round(+s.r || 0)), k = s.done && s.kind === 'WORKING' && r > 12 ? 'ENDURANCE_SET' : (s.kind || 'WORKING');
    await db.run('INSERT OR REPLACE INTO str_log VALUES(?,?,?,?,?,?,?,?,?,?)', [s.id || uid(), s.wid || wid.val, s.ex, s.ord ?? 0, k, +s.w || 0, r, s.unit || u.val, s.done ? 1 : 0, s.ts || Date.now()], 'str:set');
    await load(); emit('str:set', { ex: s.ex, done: !!s.done, w: +s.w || 0 });
  };
  const add = (ex, o = {}) => save({ ex, ord: logs.val.length, kind: 'WORKING', w: u.val === 'lb' ? 45 : 20, r: 8, ...o });
  const off = [on('db:changed', load), on('str:add', ({ detail: d }) => d?.ex && add(d.ex, d)), on('str:session', ({ detail: d }) => { d?.wid && (wid.val = d.wid); load(); })];
  db.run('CREATE TABLE IF NOT EXISTS str_log(id TEXT PRIMARY KEY,wid TEXT,ex TEXT,ord INT,kind TEXT,w REAL,r INT,unit TEXT,done INT,ts INT)', [], 'str:init').then(load).catch(() => {});
  const num = (s, k) => input({ type: 'number', value: s[k], onchange: e => save({ ...s, [k]: +e.target.value }) });
  const view = () => section(
    div(button({ onclick: () => u.val = u.val === 'kg' ? 'lb' : 'kg' }, u), button({ onclick: () => wid.val = uid() }, 'New'), button({ onclick: () => add('c0') }, '+Set')),
    () => div(...logs.val.filter(x => x.wid === wid.val).map(s => div(
      strong(s.ex), select({ value: s.kind, onchange: e => save({ ...s, kind: e.target.value }) }, ...T.map(k => option({ value: k, selected: k === s.kind }, k))),
      num(s, 'w'), num(s, 'r'), button({ onclick: () => save({ ...s, done: s.done ? 0 : 1 }) }, s.done ? '✓' : 'Log'), button({ onclick: () => add(s.ex) }, '+')
    )))
  );
  return { id: 'strength-log', dispose: () => off.forEach(f => f?.()) };
};
