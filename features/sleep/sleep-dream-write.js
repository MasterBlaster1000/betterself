/**
 * @fileoverview Standalone virtualized dream journal editor that paginates long entries into 2,000-character chunks up to a 50,000-character limit.
 * Owns the SQLite `sleep_dreams` and `sleep_dream_chunks` tables while safely querying `sleep_logs` and `sleep_prefs` for log linkage and cloud transcription settings.
 * Attaches recorded voice memos via `sleep:audio-ready`, optionally emits `sleep:transcribe` on save, and removes its listener on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, toast, on, emit } = ctx, id = 'sleep-dream-write';
  const { div, button, input, select, option, textarea, small, b } = T;
  const pg = van.state(0), len = van.state(0), rev = van.state(0), aud = van.state(''), tr = van.state('');
  let ch = [''], dF = { tags: '', prompt: 'Tone on waking?' };
  const init = (async () => {
    await db.run('CREATE TABLE IF NOT EXISTS sleep_dreams(id TEXT PRIMARY KEY,log_id TEXT,tags TEXT,prompt TEXT,audio_hash TEXT,transcript TEXT,len INT,ts INT)', [], id);
    await db.run('CREATE TABLE IF NOT EXISTS sleep_dream_chunks(id TEXT PRIMARY KEY,dream_id TEXT,idx INT,body TEXT,UNIQUE(dream_id,idx))', [], id);
  })();
  const split = s => Array.from({ length: Math.max(1, Math.ceil(s.length / 2000)) }, (_, i) => s.slice(i * 2000, (i + 1) * 2000));
  const setCh = v => {
    ch[pg.val] = v; const full = ch.join('').slice(0, 50000); len.val = full.length;
    if (v.length > 2000) { ch = split(full); pg.val = Math.min(pg.val, ch.length - 1); rev.val++; }
  };
  const save = async () => {
    await init; const full = ch.join('').slice(0, 50000), did = crypto.randomUUID(), arr = split(full);
    let lid = '', cld = 0;
    try { lid = (await db.query('SELECT id FROM sleep_logs ORDER BY ts DESC LIMIT 1'))?.[0]?.id || ''; } catch {}
    try { cld = JSON.parse((await db.query('SELECT v FROM sleep_prefs WHERE k=?', ['prefs']))?.[0]?.v || '{}').cloud || 0; } catch {}
    await db.run('INSERT OR REPLACE INTO sleep_dreams VALUES(?,?,?,?,?,?,?,?)', [did, lid, dF.tags, dF.prompt, aud.val, tr.val, full.length, Date.now()], id);
    for (let i = 0; i < arr.length; i++) await db.run('INSERT OR REPLACE INTO sleep_dream_chunks VALUES(?,?,?,?)', [crypto.randomUUID(), did, i, arr[i]], id);
    if (cld && aud.val) emit('sleep:transcribe', { dreamId: did, audioHash: aud.val });
    ch = ['']; pg.val = len.val = 0; aud.val = tr.val = ''; rev.val++; toast('Dream saved.', 'Dreams');
  };
  const off = on('sleep:audio-ready', e => { const d = e?.detail ?? e; if (d?.audioHash) aud.val = d.audioHash; if (d?.transcript) tr.val = d.transcript; });
  const prompts = ['Tone on waking?', 'Recurring symbol?', 'People/places?', 'Freeform'];
  const view = () => div({ style: 'border:1px solid var(--bd);border-radius:8px;padding:8px' },
    b('Dream Journal (2k Chunks · Max 50k)'),
    div({ style: 'display:flex;gap:6px;flex-wrap:wrap;margin:6px 0' },
      select({ onchange: e => dF.prompt = e.target.value }, ...prompts.map(x => option({ value: x }, x))),
      input({ placeholder: 'Tags', oninput: e => dF.tags = e.target.value })),
    () => { rev.val; return textarea({ rows: 5, style: 'width:100%', value: ch[pg.val] || '', oninput: e => setCh(e.target.value) }); },
    () => {
      rev.val;
      return div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
        button({ onclick: () => pg.val > 0 && pg.val-- }, '◀'), small(`P${pg.val + 1}/${ch.length} · ${len.val}/50k`),
        button({ onclick: () => pg.val < ch.length - 1 && pg.val++ }, '▶'),
        button({ onclick: () => ch.length < 25 && (ch.push(''), pg.val = ch.length - 1, rev.val++) }, '+Page'),
        button({ onclick: save }, 'Save'), len.val > 5000 ? small('>5k paged') : '', aud.val ? small('🎙Attached') : '');
    }, () => tr.val ? small(`Transcript: ${tr.val}`) : '');
  return { id, dispose: () => off?.() };
};
