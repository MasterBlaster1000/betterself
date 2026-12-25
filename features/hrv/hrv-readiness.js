/**
 * @fileoverview Models isolated metric-and-method baselines to calculate 7-day rolling averages, coefficients of variation, 60-day SWC bands, 14-day calibration status, and fatigue nudges.
 * Reacts to `db:changed` and `hrv:pair` events, syncs readiness summaries to `state.hrvReadiness`, emits `hrv:nudge` with toast alerts, and exposes both a main tab and dashboard widget.
 * Functions as a zero-import sibling cartridge that initializes `hrv_logs` independently and cleans up all event listeners in `dispose()`.
 */
export default ({ van: { state: $ }, tags: t, toast, db, state, emit, on }) => {
  const rows = $([]), pair = $('hrv_rmssd_ms|ble'), D = 864e5, unsubs = [];
  let dead = false, lastNudge = '';
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
  const std = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
  const model = (all, k) => {
    const isR = k.startsWith('hrv_rmssd_ms'), valid = all.filter(r => `${r.metric}|${r.method}` === k && r.val > 0 && (r.sqi == null || r.sqi >= 85) && (r.dur == null || r.dur >= 60)).sort((a, b) => a.ts - b.ts);
    const map = new Map(); valid.forEach(r => map.set(r.day, r));
    const daily = [...map.values()], vf = r => isR ? r.ln : r.val, latest = daily.at(-1) || null, lt = latest?.ts || Date.now();
    const w7 = daily.filter(r => lt - r.ts <= 7 * D).map(vf), w60 = daily.filter(r => lt - r.ts <= 60 * D).map(vf);
    const m7 = mean(w7), cv7 = m7 ? 100 * std(w7) / m7 : 0, m60 = mean(w60), sd60 = std(w60), swcLo = m60 - .5 * sd60, swcHi = m60 + .5 * sd60;
    const m7At = i => mean(daily.slice(0, i + 1).filter(r => daily[i].ts - r.ts <= 7 * D).map(vf)), cal = daily.length < 14;
    return { isR, daily, latest, m7, cv7, swcLo, swcHi, cal, nudge: !cal && daily.length >= 2 && (latest.ts - daily.at(-2).ts) <= 2 * D && m7At(daily.length - 1) < swcLo && m7At(daily.length - 2) < swcLo && (latest.rpe || 0) >= 7 };
  };
  const sync = () => {
    const m = model(rows.val, pair.val);
    if (state?.hrvReadiness) state.hrvReadiness.val = { pair: pair.val, score: m.latest?.score ?? null, m7: +m.m7.toFixed(2), cal: m.cal, days: m.daily.length };
    if (m.nudge && lastNudge !== m.latest?.day) {
      lastNudge = m.latest.day;
      emit('hrv:nudge', { pair: pair.val, m7: m.m7, swcLo: m.swcLo, rpe: m.latest.rpe });
      toast('7-day recovery trend is below your 60-day SWC band with elevated fatigue — consider active recovery, earlier bedtime, or reduced training volume.', 'Lifestyle Nudge');
    }
  };
  const load = async () => {
    if (dead) return;
    const r = await db.query('SELECT * FROM hrv_logs ORDER BY ts DESC LIMIT 400');
    if (dead) return;
    rows.val = Array.isArray(r) ? r : r?.rows || []; sync();
  };
  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd)' }, () => {
    const ps = [...new Set(['hrv_rmssd_ms|ble', ...rows.val.map(r => `${r.metric}|${r.method}`)])], m = model(rows.val, pair.val);
    return t.div(
      t.label('Isolated Baseline: ', t.select({ onchange: e => { pair.val = e.target.value; sync(); emit('hrv:pair', pair.val); } }, ...ps.map(x => t.option({ value: x, selected: x === pair.val }, x.replace('|', ' · '))))),
      m.cal ? t.p(t.mark(`Calibrating Personal Baseline (${m.daily.length}/14 days)`)) : t.div({ style: 'display:flex;flex-wrap:wrap;gap:12px;margin:8px 0' },
        t.strong(m.isR ? `Readiness ${m.latest?.score ?? '—'}/100` : `SDNN ${m.latest?.val ?? '—'} ms`),
        t.span(`${m.isR ? 'ln(RMSSD)' : 'SDNN'} 7d: ${m.m7.toFixed(2)} (CV ${m.cv7.toFixed(1)}%)`),
        t.span(`60d SWC: ${m.swcLo.toFixed(2)}–${m.swcHi.toFixed(2)}`),
        m.m7 < m.swcLo ? t.mark('Below SWC') : m.m7 > m.swcHi ? t.mark('Above SWC') : t.mark('Within SWC')),
      m.nudge ? t.p({ style: 'padding:8px;border:1px solid var(--ac)' }, t.strong('Lifestyle Nudge: '), '7-day trend below 60-day SWC for ≥2 days with elevated fatigue — consider active recovery, earlier bedtime, or reduced training volume.') : '');
  });
  const widgetView = () => t.div({ style: 'padding:8px;border:1px solid var(--bd)' }, () => {
    const m = model(rows.val, pair.val);
    return m.cal ? t.small(`HRV: Calibrating Personal Baseline (${m.daily.length}/14 days)`) : t.div(t.strong(`HRV ${m.isR ? `${m.latest?.score ?? '—'}/100` : `${m.latest?.val ?? '—'}ms`}`), ' ', t.small(`7d ${m.m7.toFixed(2)} · CV ${m.cv7.toFixed(1)}%`));
  });
  unsubs.push(on('db:changed', load), on('hrv:pair', p => { if (p && pair.val !== p) { pair.val = p; sync(); } }));
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv').then(load);
  return { id: 'hrv-readiness', dispose: () => { dead = true; unsubs.splice(0).forEach(u => u?.()); }, widget: { label: 'HRV Readiness', view: widgetView } };
};
