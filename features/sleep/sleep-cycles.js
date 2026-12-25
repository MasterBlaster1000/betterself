/**
 * @fileoverview Standalone 90-minute bedtime and wake-cycle calculator that computes 4-, 5-, and 6-cycle schedules adjusted for sleep onset latency.
 * Reads and persists the user's sleep duration target in the SQLite `sleep_prefs` table with zero cross-module imports.
 * Listens for external `db:changed` events to keep target settings synchronized across air-gapped siblings and unsubscribes on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, on, navigate } = ctx, id = 'sleep-cycles';
  const { div, input, select, option, label, span, b } = T;
  const mode = van.state('wake'), tm = van.state('07:00'), sol = van.state(15), tgt = van.state(480);
  let prefs = {};
  const toM = s => { const [h, m] = (s || '0:0').split(':').map(Number); return ((h * 60 + m) % 1440 + 1440) % 1440; };
  const fmt = m => { const x = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
  const load = async () => {
    const r = await db.query('SELECT v FROM sleep_prefs WHERE k=?', ['prefs']);
    if (r?.[0]) try { prefs = JSON.parse(r[0].v); tgt.val = prefs.target || 480; } catch {}
  };
  const init = (async () => { await db.run('CREATE TABLE IF NOT EXISTS sleep_prefs(k TEXT PRIMARY KEY,v TEXT)', [], id); await load(); })();
  const setTgt = async v => {
    await init; tgt.val = +v || 480; prefs = { ...prefs, target: tgt.val };
    await db.run('INSERT OR REPLACE INTO sleep_prefs VALUES(?,?)', ['prefs', JSON.stringify(prefs)], id);
  };
  const off = on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load());
  const view = () => div({ style: 'border:1px solid var(--bd);border-radius:8px;padding:8px' },
    b('Bedtime / Wake-Cycle Calculator (90m)'),
    div({ style: 'display:flex;gap:6px;flex-wrap:wrap;margin:6px 0' },
      select({ onchange: e => mode.val = e.target.value }, option({ value: 'wake' }, 'Wake at'), option({ value: 'bed' }, 'Bed at')),
      input({ type: 'time', value: tm.val, oninput: e => tm.val = e.target.value }),
      label('SOL(m)', input({ type: 'number', value: sol.val, style: 'width:52px', oninput: e => sol.val = +e.target.value || 0 })),
      label('Target(m)', input({ type: 'number', value: () => tgt.val, style: 'width:62px', onchange: e => setTgt(e.target.value) }))),
    () => div(...[4, 5, 6].map(c => span({ style: 'display:inline-block;border:1px solid var(--bd);border-radius:6px;padding:3px 8px;margin:2px' },
      `${c}×90m → `, b(fmt(mode.val === 'wake' ? toM(tm.val) - c * 90 - sol.val : toM(tm.val) + sol.val + c * 90))))));
  return { id, dispose: () => off?.(), command: { label: 'Sleep Cycles', group: 'Lifestyle', keywords: ['cycle', 'bedtime'], run: () => navigate(id) } };
};
