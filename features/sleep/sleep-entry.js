/**
 * @fileoverview Standalone sleep logger and editor cartridge that calculates net sleep duration from bedtime, wake time, onset latency, and awakenings, automatically tagging entries under 240 minutes as naps.
 * Persists and updates records directly in the SQLite `sleep_logs` table while remaining completely air-gapped from sibling cartridges.
 * Listens for `sleep:edit` events to populate the form, emits `sleep:saved` payloads for downstream modules, and unregisters its listener on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, toast, on, emit, navigate } = ctx, id = 'sleep-entry';
  const { div, button, input, label, small, b } = T;
  const ed = van.state(null), ks = ['bed', 'wake', 'sol', 'awk_n', 'awk_m', 'qual', 'mood'];
  const f = { bed: '23:00', wake: '07:00', sol: 15, awk_n: 0, awk_m: 0, qual: 4, mood: 4, is_nap: null };
  const tm = s => { const [h, m] = (s || '0:0').split(':'); return ((+h * 60 + +m) % 1440 + 1440) % 1440; };
  const init = db.run('CREATE TABLE IF NOT EXISTS sleep_logs(id TEXT PRIMARY KEY,bed TEXT,wake TEXT,sol INT,awk_n INT,awk_m INT,qual INT,mood INT,dur INT,is_nap INT,w_dur INT,w_eff REAL,ts INT)', [], id);
  const save = async () => {
    await init;
    const lid = ed.val || crypto.randomUUID(), p = (await db.query('SELECT * FROM sleep_logs WHERE id=?', [lid]))?.[0] || null;
    const dur = Math.max(0, ((tm(f.wake) - tm(f.bed) + 1440) % 1440) - (+f.sol || 0) - (+f.awk_m || 0));
    const nap = f.is_nap ?? (dur < 240 ? 1 : 0), cl = v => Math.max(1, Math.min(5, +v || 3));
    const r = { bed: f.bed, wake: f.wake, sol: +f.sol || 0, awk_n: +f.awk_n || 0, awk_m: +f.awk_m || 0, qual: cl(f.qual), mood: cl(f.mood), dur, is_nap: nap ? 1 : 0 };
    await db.run('INSERT OR REPLACE INTO sleep_logs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', [lid, ...Object.values(r), p?.w_dur ?? null, p?.w_eff ?? null, p?.ts || Date.now()], id);
    ed.val = null; f.is_nap = null; emit('sleep:saved', { id: lid, prev: p, next: r });
    toast(`${nap ? 'NAP' : 'Primary'} logged (${dur}m).`, 'Sleep');
  };
  const off = on('sleep:edit', e => { const r = e?.detail ?? e; if (r?.id) { Object.assign(f, r); ed.val = r.id; navigate(id); } });
  const view = () => div({ style: 'border:1px solid var(--bd);padding:8px;border-radius:8px' }, b(() => ed.val ? 'Edit Sleep' : 'Log Sleep'), () => {
    ed.val;
    return div({ style: 'display:flex;gap:6px;flex-wrap:wrap;margin:6px 0' }, ...ks.map((k, i) => label(k, input({ type: i < 2 ? 'time' : 'number', value: f[k], style: i < 2 ? '' : 'width:52px', oninput: e => f[k] = e.target.value }))), button({ onclick: save }, 'Save'), ed.val ? button({ onclick: () => ed.val = null }, 'Cancel') : '');
  }, small('Auto-tags <240m as NAP.'));
  return { id, dispose: () => off?.(), command: { label: 'Log Sleep', group: 'Lifestyle', keywords: ['sleep', 'nap'], run: () => navigate(id) } };
};
