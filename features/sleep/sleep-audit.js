/**
 * @fileoverview Standalone revision history and audit trail cartridge that captures field-level diffs whenever sleep logs are created or updated.
 * Owns the SQLite `sleep_log_audit` table, renders a chronological revision feed, and opens per-entry audit sheets on demand via `ui.openSheet`.
 * Operates independently through `sleep:saved`, `sleep:audit`, and `db:changed` listeners, releasing all subscriptions on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, ui, on, navigate } = ctx, id = 'sleep-audit';
  const { div, article, small, p } = T;
  const box = 'border:1px solid var(--bd);border-radius:8px;padding:8px;margin:6px 0';
  const rows = van.state([]);
  const load = async () => { rows.val = (await db.query('SELECT * FROM sleep_log_audit ORDER BY ts DESC LIMIT 40')) || []; };
  const init = (async () => {
    await db.run('CREATE TABLE IF NOT EXISTS sleep_log_audit(id TEXT PRIMARY KEY,log_id TEXT,diff TEXT,ts INT)', [], id);
    await load();
  })();
  const card = r => article({ style: box }, small(`${new Date(r.ts).toLocaleString()} · ${r.log_id.slice(0, 8)}`), p({ style: 'font:12px monospace;margin:4px 0 0' }, r.diff));
  const show = async lid => {
    await init;
    const list = (await db.query('SELECT * FROM sleep_log_audit WHERE log_id=? ORDER BY ts DESC', [lid])) || [];
    ui.openSheet({ title: 'Sleep Log Audit Trail', view: () => div(...(list.length ? list.map(card) : [p('No revisions.')])) });
  };
  const un = [
    on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load()),
    on('sleep:audit', e => { const lid = (e?.detail ?? e)?.logId; if (lid) show(lid); }),
    on('sleep:saved', async e => {
      const d = e?.detail ?? e; if (!d?.id || !d?.next) return;
      await init;
      const diff = d.prev ? Object.fromEntries(Object.entries(d.next).filter(([k, v]) => d.prev[k] !== v).map(([k, v]) => [k, [d.prev[k], v]])) : { created: d.next };
      await db.run('INSERT OR IGNORE INTO sleep_log_audit VALUES(?,?,?,?)', [crypto.randomUUID(), d.id, JSON.stringify(diff), Date.now()], id);
      load();
    })
  ];
  const view = () => div(() => div(...(rows.val.length ? rows.val.map(card) : [small('No audit entries yet.')])));
  return { id, dispose: () => un.forEach(u => u?.()), command: { label: 'Sleep Audit', group: 'Lifestyle', keywords: ['sleep', 'audit'], run: () => navigate(id) } };
};
