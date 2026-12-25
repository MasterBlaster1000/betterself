/**
 * @fileoverview Displays the 15 most recent HRV capture logs and provides an interactive beat-override sheet for manually toggling artifact flags on raw R-R traces.
 * Subscribes to `db:changed` and `hrv:inspect` events, recalculates SQI and RMSSD live during inspection, and persists manual overrides to `hrv_logs` while clearing stale advanced metrics.
 * Operates as an independently deletable UI cartridge that ensures `hrv_logs` exists and removes all event subscriptions on `dispose()`.
 */
export default ({ van: { state: $ }, tags: t, toast, ui, db, on }) => {
  const rows = $([]), unsubs = []; let dead = false;
  const analyze = (rr, ov = []) => {
    const fl = rr.map((x, i) => {
      if (ov[i] !== undefined) return +!!ov[i];
      const w = rr.slice(Math.max(0, i - 2), i + 3).sort((a, b) => a - b), m = w[w.length >> 1] || 0;
      return +(x >= 300 && x <= 2000 && m > 0 && Math.abs(x - m) / m <= .2);
    });
    const cl = rr.filter((_, i) => fl[i]), df = []; for (let i = 1; i < rr.length; i++) if (fl[i] && fl[i - 1]) df.push(rr[i] - rr[i - 1]);
    const sqi = rr.length ? +(100 * cl.length / rr.length).toFixed(1) : 0, rmssd = df.length ? Math.sqrt(df.reduce((s, d) => s + d * d, 0) / df.length) : 0, ln = rmssd > 0 ? +Math.log(rmssd).toFixed(3) : 0;
    return { fl, cl, sqi, rmssd: +rmssd.toFixed(1), ln, score: rmssd > 0 ? Math.max(0, Math.min(100, Math.round((ln - 1.5) / 4.5 * 100))) : null };
  };
  const load = async () => {
    if (dead) return;
    const r = await db.query('SELECT * FROM hrv_logs ORDER BY ts DESC LIMIT 15');
    if (!dead) rows.val = Array.isArray(r) ? r : r?.rows || [];
  };
  const inspect = rec => {
    const rr = JSON.parse(rec?.raw || '[]'); if (!rr.length) return toast('No raw R-R trace stored.');
    const fl = $((rec.flags ? JSON.parse(rec.flags) : analyze(rr).fl).map(Boolean));
    ui.openSheet({
      title: `Raw Trace (${rec.day} · ${rec.method})`,
      view: t.div(
        () => { const a = analyze(rr, fl.val); return t.p(t.strong(`SQI ${a.sqi}%`), ` · ${a.cl.length}/${rr.length} clean · `, a.sqi >= 85 && rec.dur >= 60 ? `RMSSD ${a.rmssd}ms · ln ${a.ln} · Score ${a.score}` : t.mark('Below gate')); },
        t.small('Tap beats to override artifact flags (accent=excluded):'),
        () => t.div({ style: 'display:flex;flex-wrap:wrap;gap:4px;max-height:210px;overflow:auto;padding:6px;border:1px solid var(--bd);margin:8px 0' },
          ...rr.map((x, i) => t.button({ style: `padding:2px 5px;font-size:11px;background:${fl.val[i] ? 'var(--bg)' : 'var(--ac)'};border:1px solid var(--bd)`, onclick: () => fl.val = fl.val.map((v, j) => j === i ? !v : v) }, `${Math.round(x)}`))),
        t.div({ style: 'display:flex;gap:8px;justify-content:flex-end' },
          t.button({ onclick: () => ui.closeSheet() }, 'Close'),
          t.button({ style: 'background:var(--ac)', onclick: async () => {
            const a = analyze(rr, fl.val), bad = a.sqi < 85 || rec.dur < 60;
            await db.run('UPDATE hrv_logs SET sqi=?,flags=?,val=?,ln=?,score=?,adv=NULL WHERE id=?',
              [a.sqi, JSON.stringify(a.fl), bad ? null : a.rmssd, bad ? null : a.ln, bad ? null : a.score, rec.id], 'hrv');
            ui.closeSheet();
          } }, 'Apply Overrides')))
    });
  };
  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd)' }, t.strong('Captures'),
    () => t.table(t.thead(t.tr(t.th('Day'), t.th('Source'), t.th('Dur'), t.th('SQI'), t.th('Value'), t.th('Score'), t.th('Trace'))),
      t.tbody(...rows.val.map(r => t.tr(t.td(r.day), t.td(`${r.method} (${r.metric === 'hrv_sdnn_ms' ? 'SDNN' : 'RMSSD'})`), t.td(`${r.dur}s`), t.td(r.sqi != null ? `${r.sqi}%` : '—'), t.td(r.val ? `${r.val}ms` : t.mark('Rejected')), t.td(r.score ?? '—'), t.td(r.raw ? t.button({ onclick: () => inspect(r) }, 'Inspect') : '—'))))));
  unsubs.push(on('db:changed', load), on('hrv:inspect', inspect));
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv').then(load);
  return { id: 'hrv-trace', dispose: () => { dead = true; unsubs.splice(0).forEach(u => u?.()); } };
};
