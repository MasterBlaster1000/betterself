/**
 * @fileoverview Standalone pre-sleep factor tracker that logs preset or custom lifestyle triggers with timing offsets and intensity levels alongside correlated sleep quality averages.
 * Owns the SQLite `sleep_factors` table and performs fault-tolerant read queries against `sleep_logs` without importing sibling code.
 * Stays synchronized with external writes via `db:changed` listeners and cleans up its subscription on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, on, navigate } = ctx, id = 'sleep-factors';
  const { div, button, input, select, option, span, b } = T;
  const presets = ['Caffeine', 'Alcohol', 'Heavy Meal', 'Late Exercise', 'Screen Exposure', 'Room Temp', 'Meds/Supplements', 'Custom'];
  const f = { name: 'Caffeine', custom: '', off_h: -4.5, lvl: 'Med' };
  const factors = van.state([]), logs = van.state([]);
  const load = async () => {
    factors.val = (await db.query('SELECT * FROM sleep_factors ORDER BY ts DESC LIMIT 100')) || [];
    try { logs.val = (await db.query('SELECT id,qual FROM sleep_logs ORDER BY ts DESC LIMIT 60')) || []; } catch { logs.val = []; }
  };
  const init = (async () => {
    await db.run('CREATE TABLE IF NOT EXISTS sleep_factors(id TEXT PRIMARY KEY,log_id TEXT,name TEXT,off_h REAL,lvl TEXT,ts INT)', [], id);
    await load();
  })();
  const add = async () => {
    await init; const name = (f.name === 'Custom' ? f.custom : f.name).trim(); if (!name) return;
    await db.run('INSERT OR IGNORE INTO sleep_factors VALUES(?,?,?,?,?,?)', [crypto.randomUUID(), logs.val[0]?.id || '', name, +f.off_h || 0, f.lvl, Date.now()], id);
    f.custom = ''; load();
  };
  const off = on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load());
  const view = () => div({ style: 'border:1px solid var(--bd);border-radius:8px;padding:8px' },
    b('Pre-Sleep Factors & Correlations'),
    div({ style: 'display:flex;gap:6px;flex-wrap:wrap;margin:6px 0' },
      select({ onchange: e => f.name = e.target.value }, ...presets.map(x => option({ value: x }, x))),
      input({ placeholder: 'Custom', style: 'width:90px', oninput: e => f.custom = e.target.value }),
      input({ type: 'number', step: 0.5, value: -4.5, style: 'width:60px', oninput: e => f.off_h = e.target.value }),
      select({ onchange: e => f.lvl = e.target.value }, ...['Low', 'Med', 'High'].map(x => option({ value: x, selected: x === 'Med' }, x))),
      button({ onclick: add }, '+Factor')),
    () => {
      const by = {};
      factors.val.forEach(x => { const q = logs.val.find(l => l.id === x.log_id)?.qual; (by[x.name] ||= { q: [], last: x }).q.push(q); });
      return div(...Object.entries(by).slice(0, 8).map(([k, o]) => {
        const v = o.q.filter(Boolean);
        return span({ style: 'display:inline-block;border:1px solid var(--bd);border-radius:12px;padding:2px 8px;margin:2px;font-size:12px' },
          `${k} (${o.last.off_h}h ${o.last.lvl})${v.length ? ` · Q ${(v.reduce((a, c) => a + c, 0) / v.length).toFixed(1)}` : ''}`);
      }));
    });
  return { id, dispose: () => off?.(), command: { label: 'Sleep Factors', group: 'Lifestyle', keywords: ['caffeine', 'factors'], run: () => navigate(id) } };
};
