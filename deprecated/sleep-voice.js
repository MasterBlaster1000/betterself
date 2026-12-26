/**
 * @fileoverview Standalone dream voice-note recorder capturing compressed audio at ≤64 kbps with optional local Web Speech API transcription and a cloud opt-in toggle.
 * Stores audio blobs via `assets.put`, persists the cloud preference in SQLite `sleep_prefs`, and emits `sleep:audio-ready` for sibling dream editors.
 * Syncs preferences via `db:changed` and stops active media tracks, recorders, speech recognition, and listeners on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, toast, assets, on, emit } = ctx, id = 'sleep-voice';
  const { div, button, input, label, small, b } = T;
  const rec = van.state(0), cloud = van.state(0), tr = van.state('');
  let mr, sr, prefs = {};
  const load = async () => {
    const r = await db.query('SELECT v FROM sleep_prefs WHERE k=?', ['prefs']);
    if (r?.[0]) try { prefs = JSON.parse(r[0].v); cloud.val = prefs.cloud || 0; } catch {}
  };
  const init = (async () => { await db.run('CREATE TABLE IF NOT EXISTS sleep_prefs(k TEXT PRIMARY KEY,v TEXT)', [], id); await load(); })();
  const setCloud = async v => {
    await init; cloud.val = v ? 1 : 0; prefs = { ...prefs, cloud: cloud.val };
    await db.run('INSERT OR REPLACE INTO sleep_prefs VALUES(?,?)', ['prefs', JSON.stringify(prefs)], id);
  };
  const toggle = async () => {
    if (rec.val) { try { mr?.stop(); sr?.stop(); } catch {} rec.val = 0; return; }
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: true }), pts = [];
      const mime = typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/mp4';
      mr = new MediaRecorder(st, { mimeType: mime, audioBitsPerSecond: 64000 });
      mr.ondataavailable = e => e.data.size && pts.push(e.data);
      mr.onstop = async () => {
        st.getTracks().forEach(t => t.stop());
        const audioHash = await assets.put(new Blob(pts, { type: mime }));
        emit('sleep:audio-ready', { audioHash, transcript: tr.val });
        toast('Voice note saved (≤64 kbps).', 'Dream Audio');
      };
      mr.start(); rec.val = 1;
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SR && !cloud.val) { sr = new SR(); sr.continuous = true; sr.onresult = e => { tr.val = [...e.results].map(r => r[0].transcript).join(' '); }; sr.start(); }
    } catch { toast('Microphone unavailable.', 'Dream Audio', { variant: 'warning' }); }
  };
  const off = on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load());
  const dispose = () => { off?.(); try { mr?.stop(); mr?.stream?.getTracks().forEach(t => t.stop()); sr?.stop(); } catch {} };
  const view = () => div({ style: 'border:1px solid var(--bd);border-radius:8px;padding:8px' },
    b('Dream Voice Notes (≤64 kbps)'),
    div({ style: 'display:flex;gap:6px;flex-wrap:wrap;margin:6px 0' },
      button({ onclick: toggle }, () => rec.val ? '⏹ Stop' : '🎙 Record'),
      label(input({ type: 'checkbox', checked: () => !!cloud.val, onchange: e => setCloud(e.target.checked) }), ' Opt-in cloud transcribe')),
    () => tr.val ? small(`Transcript: ${tr.val}`) : '');
  return { id, dispose };
};
