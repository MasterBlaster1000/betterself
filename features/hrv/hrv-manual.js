/**
 * @fileoverview Provides Tier 3 manual HRV logging, CSV file import for both raw R-R traces and summary values, and shared posture and RPE context controls.
 * Writes imported or entered measurements to `hrv_logs`, updates reactive `state.hrvMeta` for sibling capture modules, and emits `hrv:pair` to synchronize downstream views.
 * Operates as a standalone, zero-import cartridge that provisions `hrv_logs` independently and guards asynchronous writes with `dispose()`.
 */
export default ({ van: { state: $ }, tags: t, toast, db, state, emit }) => {
  const pos = $('supine'), rpe = $(5), man = $({ src: 'manual', metric: 'hrv_rmssd_ms', val: '', dur: 60 });
  let dead = false;
  const syncMeta = () => { if (state?.hrvMeta) state.hrvMeta.val = { posture: pos.val, rpe: +rpe.val || 5 }; };
  const save = async ({ method, metric, dur, val = null, rr = null }) => {
    if (dead) return;
    const ts = Date.now(), ln = !rr && metric === 'hrv_rmssd_ms' && val > 0 ? +Math.log(val).toFixed(3) : null;
    const sc = ln ? Math.max(0, Math.min(100, Math.round((ln - 1.5) / 4.5 * 100))) : null;
    await db.run('INSERT INTO hrv_logs(id,ts,day,tier,method,metric,posture,dur,raw,val,ln,score,rpe)VALUES(?,?,?,3,?,?,?,?,?,?,?,?,?)',
      [crypto.randomUUID(), ts, new Date(ts).toJSON().slice(0, 10), method, metric, pos.val, Math.round(dur || 60), rr ? JSON.stringify(rr) : null, rr ? null : val, ln, sc, +rpe.val || 5], 'hrv');
    emit('hrv:pair', `${metric}|${method}`);
  };
  const onCsv = async e => {
    const f = e.target.files?.[0]; if (!f) return;
    const ns = (await f.text()).split(/[\r\n,;]+/).map(x => +x.trim()).filter(n => Number.isFinite(n) && n > 0);
    if (ns.length >= 10 && ns.some(n => n > 250)) await save({ method: 'csv_rr', metric: 'hrv_rmssd_ms', dur: ns.reduce((s, x) => s + x, 0) / 1e3, rr: ns });
    else if (ns.length) await save({ method: 'csv_summary', metric: man.val.metric, dur: +man.val.dur || 60, val: ns[0] });
    else toast('No valid HRV/R-R values in CSV.', 'CSV Import', { variant: 'warning' });
    e.target.value = '';
  };
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv');
  syncMeta();
  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd);display:grid;gap:8px' },
    t.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' }, t.strong('Context: '),
      t.select({ value: () => pos.val, onchange: e => { pos.val = e.target.value; syncMeta(); } }, t.option({ value: 'supine' }, 'Supine'), t.option({ value: 'seated' }, 'Seated')),
      t.label('RPE ', t.input({ type: 'number', min: 1, max: 10, value: () => rpe.val, style: 'width:50px', oninput: e => { rpe.val = +e.target.value; syncMeta(); } })),
      t.label({ style: 'border:1px solid var(--bd);padding:4px 8px;cursor:pointer' }, 'T3: CSV ', t.input({ type: 'file', accept: '.csv,.txt', style: 'display:none', onchange: onCsv }))),
    t.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
      t.select({ value: () => man.val.src, onchange: e => man.val = { ...man.val, src: e.target.value, metric: e.target.value === 'healthkit_sdnn' ? 'hrv_sdnn_ms' : 'hrv_rmssd_ms' } },
        t.option({ value: 'manual' }, 'Manual'), t.option({ value: 'wearable_garmin' }, 'Garmin'), t.option({ value: 'wearable_fitbit' }, 'Fitbit'), t.option({ value: 'wearable_oura' }, 'Oura'), t.option({ value: 'healthkit_sdnn' }, 'Apple HealthKit')),
      t.select({ value: () => man.val.metric, onchange: e => man.val = { ...man.val, metric: e.target.value } }, t.option('hrv_rmssd_ms'), t.option('hrv_sdnn_ms')),
      t.input({ type: 'number', placeholder: 'ms', style: 'width:68px', value: () => man.val.val, oninput: e => man.val = { ...man.val, val: e.target.value } }),
      t.input({ type: 'number', placeholder: 'sec', style: 'width:60px', value: () => man.val.dur, oninput: e => man.val = { ...man.val, dur: e.target.value } }),
      t.button({ onclick: () => +man.val.val > 0 && save({ method: man.val.src, metric: man.val.metric, dur: +man.val.dur || 60, val: +man.val.val }) }, 'Log T3')));
  return { id: 'hrv-manual', dispose: () => { dead = true; } };
};
