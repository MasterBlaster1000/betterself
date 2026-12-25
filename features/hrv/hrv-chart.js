/**
 * @fileoverview Renders a 60-day isolated baseline SVG trend chart visualizing daily HRV points, the 7-day rolling mean, and the shaded 60-day smallest worthwhile change band.
 * Queries `hrv_logs` on `db:changed` and stays synchronized with sibling modules by listening to and emitting `hrv:pair` baseline selection events.
 * Operates as a standalone, air-gapped visualization cartridge that ensures table creation and unsubscribes all listeners upon `dispose()`.
 */
export default ({ van, tags: t, db, emit, on }) => {
  const $ = van.state, S = van.tags('http://www.w3.org/2000/svg'), rows = $([]), pair = $('hrv_rmssd_ms|ble'), D = 864e5, unsubs = [];
  let dead = false;
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
  const std = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
  const load = async () => {
    if (dead) return;
    const r = await db.query('SELECT * FROM hrv_logs ORDER BY ts DESC LIMIT 400');
    if (!dead) rows.val = Array.isArray(r) ? r : r?.rows || [];
  };
  const plot = (all, k) => {
    const isR = k.startsWith('hrv_rmssd_ms'), valid = all.filter(r => `${r.metric}|${r.method}` === k && r.val > 0 && (r.sqi == null || r.sqi >= 85) && (r.dur == null || r.dur >= 60)).sort((a, b) => a.ts - b.ts);
    const map = new Map(); valid.forEach(r => map.set(r.day, r));
    const daily = [...map.values()], pts = daily.slice(-60), vf = r => isR ? r.ln : r.val;
    if (pts.length < 2) return t.small('Need ≥2 valid days in this isolated baseline to plot.');
    const lt = daily.at(-1).ts, w60 = daily.filter(r => lt - r.ts <= 60 * D).map(vf), m60 = mean(w60), sd60 = std(w60);
    const cal = daily.length < 14, swcLo = m60 - .5 * sd60, swcHi = m60 + .5 * sd60;
    const m7At = i => mean(daily.slice(0, i + 1).filter(r => daily[i].ts - r.ts <= 7 * D).map(vf));
    const vs = pts.map(vf), mn = Math.min(...vs, cal ? vs[0] : swcLo) * .96, mx = Math.max(...vs, cal ? vs[0] : swcHi) * 1.04, rng = mx - mn || 1;
    const X = i => 8 + i * 284 / (pts.length - 1), Y = v => 82 - (v - mn) * 74 / rng;
    return S.svg({ viewBox: '0 0 300 90', style: 'width:100%;height:96px;background:var(--bg);border:1px solid var(--bd);border-radius:6px' },
      !cal ? S.rect({ x: 8, y: Y(swcHi), width: 284, height: Math.max(2, Y(swcLo) - Y(swcHi)), fill: 'var(--ac)', opacity: '.18' }) : null,
      S.polyline({ fill: 'none', stroke: 'var(--bd)', 'stroke-width': 1.2, points: pts.map((r, i) => `${X(i)},${Y(vf(r))}`).join(' ') }),
      S.polyline({ fill: 'none', stroke: 'var(--ac)', 'stroke-width': 2.2, points: pts.map((_, i) => `${X(i)},${Y(m7At(daily.length - pts.length + i))}`).join(' ') }),
      ...pts.map((r, i) => S.circle({ cx: X(i), cy: Y(vf(r)), r: 2.2, fill: 'var(--ac)' })));
  };
  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd);display:grid;gap:8px' }, () => {
    const ps = [...new Set(['hrv_rmssd_ms|ble', ...rows.val.map(r => `${r.metric}|${r.method}`)])];
    return t.div(t.label('Trend Baseline: ', t.select({ onchange: e => { pair.val = e.target.value; emit('hrv:pair', pair.val); } }, ...ps.map(x => t.option({ value: x, selected: x === pair.val }, x.replace('|', ' · '))))), t.div({ style: 'margin-top:8px' }, plot(rows.val, pair.val)));
  });
  unsubs.push(on('db:changed', load), on('hrv:pair', p => { if (p && pair.val !== p) pair.val = p; }));
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv').then(load);
  return { id: 'hrv-chart', dispose: () => { dead = true; unsubs.splice(0).forEach(u => u?.()); } };
};
