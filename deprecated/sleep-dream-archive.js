/**
 * @fileoverview Standalone dream archive browser that lists saved dream entries and opens detail sheets with collapsible text chunks, transcripts, and audio playback.
 * Reads `sleep_dreams` and `sleep_dream_chunks` from SQLite, resolves stored audio via `assets.get`, and revokes all generated object URLs on `dispose()`.
 * Applies incoming transcripts via `sleep:transcript`, reloads on external `db:changed` events, and detaches all listeners on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, ui, assets, on, navigate } = ctx, id = 'sleep-dream-archive';
  const { div, article, details, summary, small, audio, b, p } = T;
  const dreams = van.state([]), urls = [];
  const load = async () => { dreams.val = (await db.query('SELECT * FROM sleep_dreams ORDER BY ts DESC LIMIT 30')) || []; };
  const init = (async () => {
    await db.run('CREATE TABLE IF NOT EXISTS sleep_dreams(id TEXT PRIMARY KEY,log_id TEXT,tags TEXT,prompt TEXT,audio_hash TEXT,transcript TEXT,len INT,ts INT)', [], id);
    await db.run('CREATE TABLE IF NOT EXISTS sleep_dream_chunks(id TEXT PRIMARY KEY,dream_id TEXT,idx INT,body TEXT,UNIQUE(dream_id,idx))', [], id);
    await load();
  })();
  const open = async d => {
    const rows = (await db.query('SELECT body FROM sleep_dream_chunks WHERE dream_id=? ORDER BY idx', [d.id])) || [];
    let u = ''; if (d.audio_hash) { const f = await assets.get(d.audio_hash); if (f) { u = URL.createObjectURL(f); urls.push(u); } }
    ui.openSheet({ title: `Dream (${d.len} chars)`, view: () => div(small(`${d.prompt} · ${d.tags || 'untagged'}`), u ? audio({ controls: true, src: u, style: 'width:100%' }) : '', d.transcript ? p(b('Transcript: '), d.transcript) : '', ...rows.map((c, i) => details({ open: !i }, summary(`Chunk ${i + 1}/${rows.length}`), p(c.body)))) });
  };
  const un = [
    on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load()),
    on('sleep:transcript', async e => { const d = e?.detail ?? e; if (d?.dreamId && d?.text) { await init; await db.run('UPDATE sleep_dreams SET transcript=? WHERE id=?', [d.text, d.dreamId], id); load(); } })
  ];
  const dispose = () => { un.forEach(u => u?.()); urls.forEach(u => URL.revokeObjectURL(u)); };
  const box = 'border:1px solid var(--bd);border-radius:8px;padding:8px;margin:6px 0;cursor:pointer';
  const view = () => div(() => div(...(dreams.val.length ? dreams.val.map(d => article({ style: box, onclick: () => open(d) }, b(d.tags || 'Dream'), small(` · ${d.len}c ${d.audio_hash ? '🎙' : ''} · ${new Date(d.ts).toLocaleDateString()}`))) : [small('No dreams yet.')])));
  return { id, dispose, command: { label: 'Dream Archive', group: 'Lifestyle', keywords: ['dream', 'archive'], run: () => navigate(id) } };
};
