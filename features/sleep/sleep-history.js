/**
 * @fileoverview Standalone sleep history browser that displays recent sleep entries alongside optional wearable duration and efficiency metrics.
 * Reads and updates the SQLite `sleep_logs` table for nap toggling and wearable syncs while null-safely overlaying live data from `state.wearableSleep`.
 * Coordinates with siblings via `db:changed` and `wearable:sync` listeners, emits `sleep:saved`, `sleep:edit`, and `sleep:audit`, and cleans up all subscriptions on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, state, on, emit, navigate } = ctx, id = 'sleep-history';
  const { div, article, button, small, b } = T;
  const box = 'border:1px solid var(--bd);border-radius:8px;padding:8px;margin:6px 0';
  const row = 'display:flex;gap:6px;flex-wrap:wrap;align-items:center';
  const logs = van.state([]);
  const load = async () => { logs.val = (await db.query('SELECT * FROM sleep_logs ORDER BY ts DESC LIMIT 60')) || []; };
  const init = (async () => {
    await db.run('CREATE TABLE IF NOT EXISTS sleep_logs(id TEXT PRIMARY KEY,bed TEXT,wake TEXT,sol INT,awk_n INT,awk_m INT,qual INT,mood INT,dur INT,is_nap INT,w_dur INT,w_eff REAL,ts INT)', [], id);
    await load();
  })();
  const toggleNap = async r => {
    const n = r.is_nap ? 0 : 1;
    await db.run('UPDATE sleep_logs SET is_nap=? WHERE id=?', [n, r.id], id);
    await load(); emit('sleep:saved', { id: r.id, prev: r, next: { ...r, is_nap: n } });
  };
  const un = [
    on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load()),
    on('wearable:sync', async e => {
      const d = e?.detail ?? e, t = d?.logId || logs.val[0]?.id;
      if (d && t) { await init; await db.run('UPDATE sleep_logs SET w_dur=?,w_eff=? WHERE id=?', [d.dur ?? null, d.eff ?? null, t], id); load(); }
    })
  ];
  const view = () => div(() => div(...(logs.val.length ? logs.val.slice(0, 15).map(r => {
    const w = state?.wearableSleep?.val?.[r.id] || (r.w_dur != null ? { dur: r.w_dur, eff: r.w_eff } : null);
    return article({ style: box },
      div({ style: `${row};justify-content:space-between` }, b(`${r.bed}→${r.wake} (${r.dur}m)`),
        div({ style: row }, button({ onclick: () => toggleNap(r) }, r.is_nap ? 'NAP' : 'PRIMARY'), button({ onclick: () => emit('sleep:edit', r) }, 'Edit'), button({ onclick: () => emit('sleep:audit', { logId: r.id }) }, 'Audit'))),
      small(`SOL ${r.sol}m · Awk ${r.awk_n}×(${r.awk_m}m) · Q${r.qual}/5 · Mood ${r.mood}/5`),
      w ? div(small({ style: 'color:var(--ac)' }, `Wearable: ${w.dur}m · ${w.eff ?? '—'}% eff`)) : '');
  }) : [small('No sleep logs yet.')])));
  return { id, dispose: () => un.forEach(u => u?.()), command: { label: 'Sleep History', group: 'Lifestyle', keywords: ['sleep', 'history'], run: () => navigate(id) } };
};
