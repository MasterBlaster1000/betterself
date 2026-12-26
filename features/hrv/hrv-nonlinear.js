/**
 * @fileoverview Optional research cartridge (excluded from default bundle: requires ≥300s captures at ≥95% SQI with minimal consumer actionability).
 * Calculates 5-minute time-domain and nonlinear biometrics—SDNN, pNN50, Poincaré SD1/SD2, and detrended fluctuation analysis (DFA α1)—alongside a Poincaré scatter SVG.
 * Loads qualifying `hrv_logs` captures (>=300s duration and >=95% SQI) in response to `db:changed` and follows active baseline switches via `hrv:pair`.
 * Methodological disclaimer: DFA α1 and Poincaré metrics require stationary ECG-grade chest-strap recordings and are informational research metrics, not diagnostic tools.
 * Operates as a zero-import, air-gapped analytics cartridge that ensures `hrv_logs` schema readiness and unregisters all listeners on `dispose()`.
 */
export default Object.assign(({ van, tags: t, db, on }) => {
  const $ = van.state, S = van.tags('http://www.w3.org/2000/svg'), rows = $([]), pair = $('hrv_rmssd_ms|ble'), unsubs = [];
  const DISCLAIMER = 'Methodological Disclaimer: DFA α1 and Poincaré (SD1/SD2) metrics require stationary ECG-grade chest-strap recordings (≥300s, ≥95% SQI) and are informational research metrics only—not diagnostic tools.';
  const BUNDLE_NOTE = 'Optional research module (excluded from default bundle: requires ≥300s captures at ≥95% SQI with minimal consumer actionability).';
  let dead = false;
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
  const load = async () => {
    if (dead) return;
    const r = await db.query('SELECT * FROM hrv_logs WHERE dur>=300 AND sqi>=95 AND raw IS NOT NULL ORDER BY ts DESC LIMIT 30');
    if (!dead) rows.val = Array.isArray(r) ? r : r?.rows || [];
  };
  const calc = rec => {
    let rr, fl;
    try {
      rr = JSON.parse(rec.raw || '[]');
      fl = JSON.parse(rec.flags || '[]');
    } catch { return null; }
    const cl = fl.length ? rr.filter((_, i) => fl[i]) : rr;
    if (cl.length < 16) return null;
    const df = []; for (let i = 1; i < rr.length; i++) if (!fl.length || (fl[i] && fl[i - 1])) df.push(rr[i] - rr[i - 1]);
    const mc = mean(cl), sdnn = Math.sqrt(mean(cl.map(x => (x - mc) ** 2))), rmssd = df.length ? Math.sqrt(mean(df.map(d => d * d))) : 0;
    const pnn50 = df.length ? 100 * df.filter(d => Math.abs(d) > 50).length / df.length : 0;
    const sd1 = rmssd / Math.SQRT2, sd2 = Math.sqrt(Math.max(0, 2 * sdnn * sdnn - .5 * rmssd * rmssd));
    let acc = 0; const Y = cl.map(x => acc += x - mc), pts = [];
    for (const n of [4, 6, 8, 10, 12, 16]) {
      const B = Math.floor(Y.length / n); if (B < 2) continue;
      let sse = 0, xm = (n - 1) / 2, vx = (n * n - 1) / 12;
      for (let b = 0; b < B; b++) {
        let ym = 0, cov = 0; for (let k = 0; k < n; k++) ym += Y[b * n + k] / n;
        for (let k = 0; k < n; k++) cov += (k - xm) * (Y[b * n + k] - ym) / n;
        const sl = cov / vx; for (let k = 0; k < n; k++) sse += (Y[b * n + k] - (ym + sl * (k - xm))) ** 2;
      }
      if (sse > 0) pts.push([Math.log(n), Math.log(Math.sqrt(sse / (B * n)))]);
    }
    const lx = mean(pts.map(q => q[0])), ly = mean(pts.map(q => q[1]));
    const dfa1 = pts.length > 1 ? pts.reduce((s, q) => s + (q[0] - lx) * (q[1] - ly), 0) / (pts.reduce((s, q) => s + (q[0] - lx) ** 2, 0) || 1) : 0;
    return { cl, sdnn: +sdnn.toFixed(1), pnn50: +pnn50.toFixed(1), sd1: +sd1.toFixed(1), sd2: +sd2.toFixed(1), dfa1: +dfa1.toFixed(2) };
  };
  const disclaimerBox = () => t.aside(
    { role: 'note', style: 'margin-top:8px;padding:6px 8px;border:1px dashed var(--bd);font-size:11px;line-height:1.35;opacity:.9' },
    t.div(t.strong('Research Notice: '), DISCLAIMER),
    t.div({ style: 'margin-top:4px;opacity:.8' }, BUNDLE_NOTE)
  );
  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd)' }, () => {
    const rec = rows.val.find(r => `${r.metric}|${r.method}` === pair.val) || rows.val[0], a = rec && calc(rec);
    if (!a) return t.div(
      t.small('Nonlinear HRV locked: requires ≥300s (5-min) stationary ECG-grade chest-strap R-R capture with SQI ≥95% and paced-breathing stability.'),
      disclaimerBox()
    );
    const mn = Math.min(...a.cl, 400), mx = Math.max(...a.cl, 1200), P = v => 6 + (v - mn) * 78 / (mx - mn || 1);
    return t.div(
      t.small(`5-min (${rec.dur}s, SQI ${rec.sqi}%) · Stationary ECG-grade chest-strap recording & paced-breathing stability required for DFA α1 and Poincaré interpretation.`),
      t.p(`SDNN ${a.sdnn}ms · pNN50 ${a.pnn50}% · SD1 ${a.sd1} · SD2 ${a.sd2} · DFA α1 ${a.dfa1}`),
      S.svg({ viewBox: '0 0 90 90', style: 'width:110px;height:110px;border:1px solid var(--bd);background:var(--bg)' },
        S.line({ x1: 6, y1: 84, x2: 84, y2: 6, stroke: 'var(--bd)', 'stroke-dasharray': '2 2' }),
        ...a.cl.slice(1).map((x, i) => S.circle({ cx: P(a.cl[i]), cy: 90 - P(x), r: 1.4, fill: 'var(--ac)', opacity: '.7' }))),
      disclaimerBox()
    );
  });
  unsubs.push(on('db:changed', load), on('hrv:pair', p => { if (p) pair.val = p; }));
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv').then(load);
  return {
    id: 'hrv-nonlinear',
    defaultBundle: false,
    optional: true,
    bundle: 'optional',
    bundleExclusionReason: BUNDLE_NOTE,
    disclaimer: DISCLAIMER,
    view,
    dispose: () => { dead = true; unsubs.splice(0).forEach(u => u?.()); }
  };
}, {
  id: 'hrv-nonlinear',
  defaultBundle: false,
  optional: true,
  bundle: 'optional',
  bundleExclusionReason: 'Requires ≥300s captures at ≥95% SQI with minimal consumer actionability.',
  disclaimer: 'Methodological Disclaimer: DFA α1 and Poincaré (SD1/SD2) metrics require stationary ECG-grade chest-strap recordings (≥300s, ≥95% SQI) and are informational research metrics only—not diagnostic tools.'
});
