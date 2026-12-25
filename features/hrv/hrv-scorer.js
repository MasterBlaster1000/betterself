/**
 * @fileoverview Performs headless signal quality analysis on unscored raw R-R traces using a 5-beat median artifact filter to compute SQI, RMSSD, ln(RMSSD), and readiness scores.
 * Reacts to `db:changed` events by updating `hrv_logs`, enforces the 85% SQI and 60-second duration quality gates with warning toasts, and emits `hrv:inspect` for rejected traces.
 * Serves as a zero-import, air-gapped background cartridge that initializes `hrv_logs` and unsubscribes all event listeners during `dispose()`.
 */
export default ({ toast, db, emit, on }) => {
  let dead = false, busy = false; const unsubs = [];
  const analyze = rr => {
    const fl = rr.map((x, i) => {
      const w = rr.slice(Math.max(0, i - 2), i + 3).sort((a, b) => a - b), m = w[w.length >> 1] || 0;
      return +(x >= 300 && x <= 2000 && m > 0 && Math.abs(x - m) / m <= .2);
    });
    const df = []; for (let i = 1; i < rr.length; i++) if (fl[i] && fl[i - 1]) df.push(rr[i] - rr[i - 1]);
    const sqi = rr.length ? +(100 * fl.reduce((a, b) => a + b, 0) / rr.length).toFixed(1) : 0;
    const rmssd = df.length ? Math.sqrt(df.reduce((s, d) => s + d * d, 0) / df.length) : 0;
    const ln = rmssd > 0 ? +Math.log(rmssd).toFixed(3) : 0;
    return { fl, sqi, rmssd: +rmssd.toFixed(1), ln, score: rmssd > 0 ? Math.max(0, Math.min(100, Math.round((ln - 1.5) / 4.5 * 100))) : null };
  };
  const sweep = async () => {
    if (dead || busy) return; busy = true;
    try {
      const r = await db.query('SELECT * FROM hrv_logs WHERE raw IS NOT NULL AND sqi IS NULL ORDER BY ts DESC LIMIT 20');
      const list = Array.isArray(r) ? r : r?.rows || [];
      for (const rec of list) {
        if (dead) return;
        const rr = JSON.parse(rec.raw || '[]'); if (!rr.length) continue;
        const a = analyze(rr), bad = a.sqi < 85 || (rec.dur || 0) < 60;
        if (bad) toast(a.sqi < 85 ? `SQI ${a.sqi}% (<85%) — automated scoring discarded; re-measure or inspect trace.` : `Capture ${Math.round(rec.dur)}s (<60s) — re-measure ≥60s.`, 'Quality Gate', { variant: 'warning' });
        const flags = JSON.stringify(a.fl);
        await db.run('UPDATE hrv_logs SET sqi=?,flags=?,val=?,ln=?,score=?,adv=NULL WHERE id=?',
          [a.sqi, flags, bad ? null : a.rmssd, bad ? null : a.ln, bad ? null : a.score, rec.id], 'hrv');
        if (a.sqi < 85) emit('hrv:inspect', { ...rec, sqi: a.sqi, flags });
      }
    } finally { busy = false; }
  };
  unsubs.push(on('db:changed', sweep));
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv').then(sweep);
  return { id: 'hrv-scorer', dispose: () => { dead = true; unsubs.splice(0).forEach(u => u?.()); } };
};
