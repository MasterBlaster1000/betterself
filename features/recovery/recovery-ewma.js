/**
 * @fileoverview Calculates 7-day acute and 28-day chronic EWMA training loads, renders a 28-day SVG trend chart, and flags HRV- or fatigue-confirmed load spikes past a 21-day, 150 AU calibration floor.
 * Queries `recovery_logs` from SQLite, reads null-safe `state.hrv`, writes computed metrics to `state.readiness`, emits `recovery:log`, and syncs on `db:changed` and `recovery:logged`.
 * Runs as an air-gapped, zero-import vertical cartridge designed to survive sibling removal while releasing all event listeners via `dispose()`.
 */
export default ({ van, tags: T, db, state, emit, on }) => {
  const { div, section, article, button, small, strong } = T;
  const S = van.tags('http://www.w3.org/2000/svg'), D = 864e5, day = (t) => new Date(t).toISOString().slice(0, 10);
  const DDL = 'CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day,ts,mod,dur,rpe,fat,sor,sets,meta,notes)';
  const rows = van.state([]);
  const calc = () => {
    const rs = rows.val, byD = {}, series = [];
    rs.forEach((r) => { byD[r.day] = (byD[r.day] || 0) + r.dur * r.rpe; });
    let a = 0, c = 0, cd = 0;
    if (rs.length) {
      for (let t = Date.parse(rs[0].day), t1 = Date.parse(day(Date.now())); t <= t1; t += D, cd++) {
        const d = day(t), L = byD[d] || 0;
        a = cd ? L * 0.25 + a * 0.75 : L;
        c = cd ? L * (2 / 29) + c * (27 / 29) : L;
        series.push({ d, L, a, c });
      }
    }
    const last = rs.at(-1), ratio = c > 0 ? a / c : 0, h = state.hrv?.val;
    const hrvLow = !!(h && (h.rmssd7d ?? h.rmssd_7d) < (h.swcLower ?? h.swc_lower));
    const sup = cd < 21 || c < 150, spike = !sup && ratio > 1.35 && ((last?.fat || 0) >= 4 || hrvLow);
    return { a, c, ratio, cd, sup, spike, hrvLow, last, series: series.slice(-28) };
  };
  const load = async () => {
    await db.run(DDL).catch(() => {});
    rows.val = await db.query('SELECT day,ts,dur,rpe,fat FROM recovery_logs ORDER BY ts ASC').catch(() => []) || [];
    if (state.readiness) state.readiness.val = calc();
  };
  const chart = (s) => {
    if (!s.length) return small('Log sessions for 28d EWMA trend.');
    const mx = Math.max(200, ...s.flatMap((x) => [x.L, x.a, x.c]));
    const X = (i) => (i / Math.max(1, s.length - 1)) * 312 + 4, Y = (v) => 86 - (v / mx) * 80;
    const pts = (k) => s.map((x, i) => `${X(i).toFixed(1)},${Y(x[k]).toFixed(1)}`).join(' ');
    return S.svg({ viewBox: '0 0 320 92', style: 'width:100%;height:92px;border:1px solid var(--bd);border-radius:6px' },
      S.line({ x1: 0, x2: 320, y1: Y(150), y2: Y(150), stroke: '#94a3b8', 'stroke-dasharray': '3 3' }),
      ...s.map((x, i) => S.rect({ x: X(i) - 2, y: Y(x.L), width: 4, height: Math.max(1, 86 - Y(x.L)), fill: 'var(--bd)' })),
      S.polyline({ fill: 'none', stroke: '#3b82f6', 'stroke-width': 1.8, points: pts('c') }),
      S.polyline({ fill: 'none', stroke: 'var(--ac)', 'stroke-width': 2, points: pts('a') })
    );
  };
  const view = () => {
    const m = calc();
    return section({ style: 'display:grid;gap:8px' },
      div({ style: 'display:flex;justify-content:space-between;flex-wrap:wrap' }, div(strong('28d EWMA '), small(`Cal ${m.cd}/21d · A:${Math.round(m.a)} · C:${Math.round(m.c)} · ACWR ${m.sup ? 'Cal' : m.ratio.toFixed(2)}`)), button({ onclick: () => emit('recovery:log') }, '+ Log')),
      m.spike ? article({ style: 'padding:6px;border:1px solid #ef4444;border-radius:6px' }, strong('Load Spike (Non-Medical): '), `ACWR ${m.ratio.toFixed(2)} > 1.35 + ${m.hrvLow ? 'Low HRV' : `Fatigue ${m.last?.fat}/5`}`) : small(m.sup ? `Suppressed (${m.cd}/21d, C:${Math.round(m.c)} AU)` : `Balanced (ACWR ${m.ratio.toFixed(2)})`),
      chart(m.series)
    );
  };
  const offs = [on('db:changed', load), on('recovery:logged', load)];
  load();
  return { id: 'recovery-ewma', dispose: () => offs.forEach((f) => f && f()) };
};
