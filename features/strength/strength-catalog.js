/**
 * @fileoverview Searchable 1,000-exercise library and quick routine builder with favorite filtering and one-tap set insertion.
 * It initializes and persists favorite overrides to the str_ex SQLite table while displaying toast notifications on routine generation.
 * Designed as a standalone sibling cartridge, it pushes exercises via str:add and reacts to db:changed and str:filter events with full listener cleanup.
 */
export default ({ van, tags, db, emit, on, toast }) => {
  const { div, section, input, button, small, strong } = tags;
  const S = van.state, exDb = S([]), q = S(''), favOnly = S(false);
  const PATS = 'Horizontal Push|Chest|Triceps|Bench Press;Vertical Push|Shoulders|Triceps|OHP;Horizontal Pull|Back|Biceps|Row;Vertical Pull|Lats|Biceps|Pulldown;Squat|Quads|Glutes|Squat;Hinge|Hamstrings|Glutes|Deadlift;Lunge|Glutes|Quads|Split Squat;Core|Abs|Obliques|Crunch;Elbow Flex|Biceps|Forearms|Curl;Elbow Ext|Triceps|Shoulders|Extension'.split(';').map(r => r.split('|'));
  const EQS = 'Barbell,Dumbbell,Kettlebell,Cable,Machine,Smith,Band,Bodyweight,Trap Bar,EZ Bar'.split(',');
  const VARS = 'Standard,Incline,Decline,Pause,Tempo,Single-Arm,Wide-Grip,Close-Grip,Deficit,Isometric'.split(',');
  const CAT = PATS.flatMap(([pat, pri, sec, b], p) => EQS.flatMap((eq, e) => VARS.map((vr, v) => ({ id: `c${p * 100 + e * 10 + v}`, name: `${vr === 'Standard' ? '' : vr + ' '}${eq} ${b}`, pat, pri, sec, eq, diff: ['novice', 'inter', 'adv'][(p + e + v) % 3], cat: pat, fav: 0, custom: 0 }))));
  const exMap = () => { const m = new Map(CAT.map(e => [e.id, e])); exDb.val.forEach(e => m.set(e.id, { ...(m.get(e.id) || {}), ...e })); return m; };
  const load = async () => { exDb.val = (await db.query('SELECT * FROM str_ex')) || []; };
  const fav = async (e) => {
    await db.run('INSERT OR REPLACE INTO str_ex VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', [e.id, e.name, e.cat || e.pat, e.pri, e.sec || '', e.pat, e.eq, e.diff || 'inter', e.unit || '', e.fav ? 0 : 1, e.custom ? 1 : 0, e.meta || ''], 'str:ex');
    await load();
  };
  const buildTop = () => { const f = [...exMap().values()].filter(e => e.fav).slice(0, 5), ids = f.length ? f.map(e => e.id) : ['c0', 'c200', 'c400', 'c500', 'c100']; ids.forEach(ex => { for (let i = 0; i < 3; i++) emit('str:add', { ex }); }); toast?.(`Built routine (${ids.length})`); };
  const off = [on('db:changed', load), on('str:filter', ({ detail: d }) => d?.muscle && (q.val = d.muscle))];
  db.run('CREATE TABLE IF NOT EXISTS str_ex(id TEXT PRIMARY KEY,name TEXT,cat TEXT,pri TEXT,sec TEXT,pat TEXT,eq TEXT,diff TEXT,unit TEXT,fav INT,custom INT,meta TEXT)', [], 'str:ex').then(load).catch(() => {});
  const view = () => section(
    div(input({ placeholder: 'Search 1,000 exercises...', value: q, oninput: e => q.val = e.target.value }), button({ onclick: () => favOnly.val = !favOnly.val }, () => favOnly.val ? '★ Favs' : '☆ All'), button({ onclick: buildTop }, 'Build Top')),
    () => {
      const t = q.val.trim().toLowerCase(), list = [...exMap().values()].filter(e => (!favOnly.val || e.fav) && (!t || `${e.name} ${e.pri} ${e.sec} ${e.pat} ${e.eq}`.toLowerCase().includes(t)));
      return div(small(`${Math.min(30, list.length)}/${list.length}`), ...list.slice(0, 30).map(e => div(strong(e.name), small(` ${e.pri} · ${e.eq} `), button({ onclick: () => fav(e) }, e.fav ? '★' : '☆'), button({ onclick: () => { emit('str:add', { ex: e.id }); toast?.(`+${e.name}`); } }, '+Add'))));
    }
  );
  return { id: 'strength-catalog', dispose: () => off.forEach(f => f?.()), tab: { id: 'strength-catalog', label: 'Catalog', icon: '📚', order: 5, view } };
};
