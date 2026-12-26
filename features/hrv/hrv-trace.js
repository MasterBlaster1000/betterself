/**
 * @fileoverview Optional diagnostic HRV signal-inspector cartridge (excluded from the default bundle).
 * Surfaces only via an "Inspect Signal" button on rejected captures (and the `hrv:inspect` event) rather than occupying a persistent tab, opening an interactive beat-override sheet for manually toggling artifact flags on raw R-R traces.
 * Subscribes to `db:changed` and `hrv:inspect`, recalculates SQI and RMSSD live during inspection, persists idempotent manual overrides to `hrv_logs` while clearing stale advanced metrics, and removes all listeners and UI state on `dispose()`.
 */
export default ({ van: { state: $ }, tags: t, toast, ui, db, on }) => {
  const rows = $([]), unsubs = []; let dead = false, sheetOpen = false;
  const parseJSON = (s, fb) => { try { return JSON.parse(s); } catch { return fb; } };
  const parseRR = raw => { const a = Array.isArray(raw) ? raw : parseJSON(raw || '[]', []); return Array.isArray(a) ? a : []; };
  const isRejected = rec => !!rec && (!rec.val || rec.sqi == null || rec.sqi < 85 || rec.dur == null || rec.dur < 60);
  const canInspect = rec => isRejected(rec) && parseRR(rec.raw).length > 0;
  const analyze = (rr, ov = []) => {
    const fl = rr.map((x, i) => {
      if (ov[i] !== undefined) return +!!ov[i];
      const w = rr.slice(Math.max(0, i - 2), i + 3).sort((a, b) => a - b), m = w[w.length >> 1] || 0;
      return +(x >= 300 && x <= 2000 && m > 0 && Math.abs(x - m) / m <= .2);
    });
    const cl = rr.filter((_, i) => fl[i]), df = [];
    for (let i = 1; i < rr.length; i++) if (fl[i] && fl[i - 1]) df.push(rr[i] - rr[i - 1]);
    const sqi = rr.length ? +(100 * cl.length / rr.length).toFixed(1) : 0;
    const rmssd = df.length ? Math.sqrt(df.reduce((s, d) => s + d * d, 0) / df.length) : 0;
    const ln = rmssd > 0 ? +Math.log(rmssd).toFixed(3) : 0;
    return { fl, cl, sqi, rmssd: +rmssd.toFixed(1), ln, score: rmssd > 0 ? Math.max(0, Math.min(100, Math.round((ln - 1.5) / 4.5 * 100))) : null };
  };
  const load = async () => {
    if (dead) return;
    const r = await db.query("SELECT * FROM hrv_logs WHERE raw IS NOT NULL AND raw != '[]' AND (val IS NULL OR sqi IS NULL OR sqi < 85 OR dur IS NULL OR dur < 60) ORDER BY ts DESC LIMIT 15");
    if (!dead) rows.val = (Array.isArray(r) ? r : r?.rows || []).filter(canInspect);
  };
  const close = () => { sheetOpen = false; ui.closeSheet?.(); };
  const inspect = async input => {
    if (dead) return;
    let rec = typeof input === 'string' ? rows.val.find(r => r.id === input) : input;
    if (!rec || (!rec.raw && rec.id)) {
      const id = typeof input === 'string' ? input : rec?.id;
      if (id) {
        const r = await db.query('SELECT * FROM hrv_logs WHERE id=? LIMIT 1', [id]);
        rec = (Array.isArray(r) ? r : r?.rows || [])[0] || rec;
      }
    }
    if (dead || !rec) return;
    if (!isRejected(rec)) return toast('Signal inspection is only available for rejected captures.');
    const rr = parseRR(rec.raw);
    if (!rr.length) return toast('No raw R-R trace stored.');
    const stored = rec.flags ? parseJSON(rec.flags, null) : null;
    const fl = $((Array.isArray(stored) && stored.length === rr.length ? stored : analyze(rr).fl).map(Boolean));
    sheetOpen = true;
    ui.openSheet({
      title: `Inspect Signal (${rec.day} · ${rec.method})`,
      view: t.div(
        () => { const a = analyze(rr, fl.val); return t.p(t.strong(`SQI ${a.sqi}%`), ` · ${a.cl.length}/${rr.length} clean · `, a.sqi >= 85 && rec.dur >= 60 ? `RMSSD ${a.rmssd}ms · ln ${a.ln} · Score ${a.score}` : t.mark('Below gate')); },
        t.small('Tap beats to override artifact flags (accent=excluded):'),
        () => t.div({ style: 'display:flex;flex-wrap:wrap;gap:4px;max-height:210px;overflow:auto;padding:6px;border:1px solid var(--bd);margin:8px 0' },
          ...rr.map((x, i) => t.button({ style: `padding:2px 5px;font-size:11px;background:${fl.val[i] ? 'var(--bg)' : 'var(--ac)'};border:1px solid var(--bd)`, onclick: () => fl.val = fl.val.map((v, j) => j === i ? !v : v) }, `${Math.round(x)}`))),
        t.div({ style: 'display:flex;gap:8px;justify-content:flex-end' },
          t.button({ onclick: close }, 'Close'),
          t.button({ style: 'background:var(--ac)', onclick: async () => {
            const a = analyze(rr, fl.val), bad = a.sqi < 85 || rec.dur < 60;
            const id = rec.id || crypto.randomUUID();
            await db.run(
              'INSERT INTO hrv_logs(id,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL) ON CONFLICT(id) DO UPDATE SET sqi=excluded.sqi,flags=excluded.flags,val=excluded.val,ln=excluded.ln,score=excluded.score,adv=NULL',
              [id, rec.ts ?? Date.now(), rec.day ?? new Date().toISOString().slice(0, 10), rec.tier ?? null, rec.method ?? null, rec.metric ?? 'hrv_rmssd_ms', rec.posture ?? null, rec.dur ?? 0, a.sqi, typeof rec.raw === 'string' ? rec.raw : JSON.stringify(rr), JSON.stringify(a.fl), bad ? null : a.rmssd, bad ? null : a.ln, bad ? null : a.score, rec.rpe ?? null],
              'hrv'
            );
            close();
          } }, 'Apply Overrides')))
    });
  };
  const inspectButton = rec => canInspect(rec)
    ? t.button({ onclick: () => inspect(rec) }, 'Inspect Signal')
    : null;
  unsubs.push(on('db:changed', load), on('hrv:inspect', inspect));
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv').then(load);
  return {
    id: 'hrv-trace',
    optional: true,
    defaultBundle: false,
    tab: null,
    canInspect,
    inspect,
    inspectButton,
    dispose: () => { dead = true; if (sheetOpen) close(); rows.val = []; unsubs.splice(0).forEach(u => u?.()); }
  };
};
