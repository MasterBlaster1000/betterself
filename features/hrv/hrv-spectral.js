/**
 * @fileoverview Optional (excluded from the default bundle) 5-minute frequency-domain HRV spectral band cartridge.
 * Computes raw descriptive spectral power bands (LF: 0.04–0.15 Hz, HF: 0.15–0.40 Hz) via 4 Hz linear resampling
 * and discrete Fourier transform, rendering the power spectral density curve as an SVG with a respiratory-confounding warning.
 * Queries qualifying `hrv_logs` captures meeting the 300-second duration and 95% SQI thresholds on `db:changed`
 * while tracking the active baseline via `hrv:pair`.
 * Runs as an independently installable/deletable, zero-import analytics cartridge that idempotently provisions
 * `hrv_logs` and removes all event subscriptions in `dispose()`.
 */
export default ({ van, tags: t, db, on }) => {
  const $ = van.state, S = van.tags('http://www.w3.org/2000/svg'), rows = $([]), pair = $('hrv_rmssd_ms|ble'), unsubs = [];
  let dead = false;
  const load = async () => {
    if (dead) return;
    const r = await db.query('SELECT * FROM hrv_logs WHERE dur>=300 AND sqi>=95 AND raw IS NOT NULL ORDER BY ts DESC LIMIT 30');
    if (!dead) rows.val = Array.isArray(r) ? r : r?.rows || [];
  };
  const calc = rec => {
    let rr, fl;
    try { rr = JSON.parse(rec.raw || '[]'); fl = JSON.parse(rec.flags || '[]'); } catch { return null; }
    const cl = Array.isArray(rr) ? (Array.isArray(fl) && fl.length ? rr.filter((_, i) => fl[i]) : rr) : [];
    if (cl.length < 16) return null;
    let tm = 0, j = 0, lf = 0, hf = 0;
    const ts = cl.map(x => (tm += x / 1e3) - x / 1e3), fs = 4, N = Math.max(8, Math.floor(tm * fs));
    const u = Array.from({ length: N }, (_, k) => {
      const tk = k / fs;
      while (j + 1 < ts.length && ts[j + 1] < tk) j++;
      const a = ts[j], b = ts[j + 1] || a + 1;
      return cl[j] + ((cl[j + 1] ?? cl[j]) - cl[j]) * Math.min(1, Math.max(0, (tk - a) / (b - a || 1)));
    });
    const mu = u.reduce((s, x) => s + x, 0) / N, uc = u.map(x => x - mu), psd = [];
    for (let f = .04; f <= .401; f += .01) {
      let re = 0, im = 0, w = 2 * Math.PI * f / fs;
      for (let k = 0; k < N; k++) { re += uc[k] * Math.cos(w * k); im -= uc[k] * Math.sin(w * k); }
      const pv = (re * re + im * im) / (N * fs);
      psd.push([+f.toFixed(2), pv]);
      f < .15 ? lf += pv * .01 : hf += pv * .01;
    }
    return { lf: +lf.toFixed(1), hf: +hf.toFixed(1), psd };
  };
  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd)' }, () => {
    const rec = rows.val.find(r => `${r.metric}|${r.method}` === pair.val) || rows.val[0], a = rec && calc(rec);
    if (!a) return t.small('Raw spectral HRV bands locked: requires ≥300s (5-min) raw R-R capture with SQI ≥95%.');
    const pm = Math.max(...a.psd.map(q => q[1]), 1);
    return t.div(
      t.small(`Raw Descriptive Spectral Power · ${rec.dur}s capture (SQI ${rec.sqi}%)`),
      t.p({ style: 'margin:4px 0' }, `LF (0.04–0.15 Hz): ${a.lf} ms² · HF (0.15–0.40 Hz): ${a.hf} ms²`),
      S.svg({ viewBox: '0 0 180 96', style: 'width:100%;height:102px;border:1px solid var(--bd);background:var(--bg)' },
        S.rect({ x: 0, y: 0, width: 55, height: 82, fill: 'var(--ac)', opacity: '.08' }),
        S.rect({ x: 55, y: 0, width: 125, height: 82, fill: 'var(--ac)', opacity: '.03' }),
        S.line({ x1: 55, y1: 0, x2: 55, y2: 82, stroke: 'var(--bd)', 'stroke-dasharray': '2,2' }),
        S.polyline({
          fill: 'none',
          stroke: 'var(--ac)',
          'stroke-width': 1.8,
          points: a.psd.map(([f, q]) => `${((f - .04) / .36) * 180},${78 - (q / pm) * 70}`).join(' ')
        }),
        S.text({ x: 4, y: 10, fill: 'currentColor', opacity: '.65', 'font-size': 7 }, 'LF 0.04–0.15 Hz'),
        S.text({ x: 59, y: 10, fill: 'currentColor', opacity: '.65', 'font-size': 7 }, 'HF 0.15–0.40 Hz'),
        S.text({ x: 2, y: 92, fill: 'currentColor', opacity: '.6', 'font-size': 6.5 }, '0.04 Hz'),
        S.text({ x: 46, y: 92, fill: 'currentColor', opacity: '.6', 'font-size': 6.5 }, '0.15 Hz'),
        S.text({ x: 154, y: 92, fill: 'currentColor', opacity: '.6', 'font-size': 6.5 }, '0.40 Hz')),
      t.small({ style: 'display:block;margin-top:6px;opacity:.85' },
        'Respiratory-confounding warning: Descriptive spectral power bands only. Without controlled respiratory pacing, breathing rate and tidal volume shift power between LF and HF bands; these raw bands do not indicate autonomic balance.'));
  });
  unsubs.push(on('db:changed', load), on('hrv:pair', p => { if (p) pair.val = p; }));
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv').then(load);
  return {
    id: 'hrv-spectral',
    defaultBundle: false,
    optional: true,
    view,
    dispose: () => { dead = true; unsubs.splice(0).forEach(u => u?.()); }
  };
};
