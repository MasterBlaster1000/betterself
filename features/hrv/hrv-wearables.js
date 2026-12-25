/**
 * @fileoverview Synchronizes Tier 2 HRV summaries from Garmin, Fitbit, Oura, and Apple HealthKit through the native health bridge while keeping HealthKit SDNN isolated from RMSSD baselines.
 * Computes natural log and readiness scores for RMSSD entries, upserts records into `hrv_logs` using `state.hrvMeta` defaults, and emits `hrv:pair` upon completion.
 * Functions as an independently deletable, zero-import cartridge that guarantees `hrv_logs` schema existence and halts pending writes safely via `dispose()`.
 */
export default ({ tags: t, toast, db, native, state, emit }) => {
  let dead = false;
  const sync = async src => {
    const isHK = src === 'healthkit', metric = isHK ? 'hrv_sdnn_ms' : 'hrv_rmssd_ms', method = isHK ? 'healthkit_sdnn' : `wearable_${src}`;
    const r = await native?.health?.syncHRV?.({ source: src, metric }).catch(() => null);
    const its = Array.isArray(r) ? r : r ? [r] : [];
    if (!its.length || dead) return !dead && toast(`No ${src} (${metric}) records returned; use CSV/Manual import.`, 'Tier 2 Sync');
    const m = state?.hrvMeta?.val || {};
    for (const it of its) {
      if (dead) return;
      const v = +it.value, ts = it.ts || Date.now(), ln = metric === 'hrv_rmssd_ms' && v > 0 ? +Math.log(v).toFixed(3) : null;
      const sc = ln ? Math.max(0, Math.min(100, Math.round((ln - 1.5) / 4.5 * 100))) : null;
      await db.run('INSERT INTO hrv_logs(id,ts,day,tier,method,metric,posture,dur,val,ln,score,rpe)VALUES(?,?,?,2,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET val=excluded.val,ln=excluded.ln,score=excluded.score,rpe=excluded.rpe',
        [it.id || crypto.randomUUID(), ts, new Date(ts).toJSON().slice(0, 10), method, metric, m.posture || 'supine', Math.round(it.dur || 300), v > 0 ? v : null, ln, sc, it.rpe || m.rpe || 5], 'hrv');
    }
    emit('hrv:pair', `${metric}|${method}`);
  };
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv');
  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd);display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
    t.strong('T2 Wearables: '), ...['garmin', 'fitbit', 'oura', 'healthkit'].map(s => t.button({ onclick: () => sync(s) }, s === 'healthkit' ? 'HealthKit SDNN' : s)));
  return { id: 'hrv-wearables', dispose: () => { dead = true; } };
};
