/**
* @fileoverview Performs headless signal quality analysis on unscored raw R-R traces using a 5-beat median artifact filter to compute SQI, RMSSD, ln(RMSSD), and readiness scores.
* Reacts to `db:changed` events by updating `hrv_logs`, enforces the 80% hard SQI and 60-second duration quality gates, flags 80–85% SQI captures as "Low confidence" without hard rejection, emits `hrv:inspect` only for SQI < 80%, and emits `biometrics:daily` for passing captures.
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
        let rr; try { rr = JSON.parse(rec.raw || '[]'); } catch { continue; }
        if (!Array.isArray(rr) || !rr.length) continue;
        const a = analyze(rr), lowSqi = a.sqi < 80, shortDur = (rec.dur || 0) < 60, bad = lowSqi || shortDur;
        const lowConf = !bad && a.sqi < 85, adv = lowConf ? 'Low confidence' : null;
        if (bad) toast(lowSqi ? `SQI ${a.sqi}% (<80%) — automated scoring discarded; re-measure or inspect trace.` : `Capture ${Math.round(rec.dur || 0)}s (<60s) — re-measure ≥60s.`, 'Quality Gate', { variant: 'warning' });
        else if (lowConf) toast(`SQI ${a.sqi}% (80–85%) — scored with Low confidence.`, 'Quality Gate', { variant: 'warning' });
        const flags = JSON.stringify(a.fl);
        await db.run('UPDATE hrv_logs SET sqi=?,flags=?,val=?,ln=?,score=?,adv=? WHERE id=?',
          [a.sqi, flags, bad ? null : a.rmssd, bad ? null : a.ln, bad ? null : a.score, adv, rec.id], 'hrv');
        if (dead) return;
        if (lowSqi) emit('hrv:inspect', { ...rec, sqi: a.sqi, flags });
        if (!bad) emit('biometrics:daily', {
          id: rec.id,
          ts: rec.ts,
          day: rec.day || (rec.ts ? new Date(rec.ts).toISOString().slice(0, 10) : null),
          tier: rec.tier,
          method: rec.method,
          metric: rec.metric,
          posture: rec.posture,
          dur: rec.dur,
          rpe: rec.rpe,
          sqi: a.sqi,
          rmssd: a.rmssd,
          val: a.rmssd,
          ln: a.ln,
          lnRmssd: a.ln,
          score: a.score,
          adv,
          confidence: lowConf ? 'Low confidence' : 'high',
          lowConfidence: lowConf,
        });
      }
    } finally { busy = false; }
  };
  unsubs.push(on('db:changed', sweep));
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv').then(sweep);
  return { id: 'hrv-scorer', dispose: () => { dead = true; unsubs.splice(0).forEach(u => u?.()); } };
};
