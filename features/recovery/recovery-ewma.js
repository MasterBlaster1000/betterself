export default ({ van, tags: T, db, state, emit, on }) => {
  const { div, button, small, strong } = T, S = van.tags('http://www.w3.org/2000/svg');
  const rows = van.state([]), day = (t) => new Date(t).toISOString().slice(0, 10);
  const ready = db.run('CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day TEXT,ts INT,mod TEXT,dur REAL,rpe REAL,fat INT,sor TEXT,sets TEXT,meta TEXT,notes TEXT)').catch(() => {});
  const calc = () => {
    const rs = rows.val, byD = {}, ser = [];
    rs.forEach((r) => { byD[r.day] = (byD[r.day] || 0) + r.dur * r.rpe; });
    let a = 0, c = 0, days = 0;
    if (rs.length && rs[0].day) for (let t = Date.parse(rs[0].day), e = Date.parse(day(Date.now())); t <= e; t += 864e5, days++) {
      const L = byD[day(t)] || 0;
      a = days ? L * 0.25 + a * 0.75 : L; c = days ? L * (2 / 29) + c * (27 / 29) : L;
      ser.push({ L, a, c });
    }
    const last = rs.at(-1), ratio = c > 0 ? a / c : 0, h = state?.hrv?.val;
    const hrvLow = !!(h && (h.rmssd7d ?? h.rmssd_7d) < (h.swcLower ?? h.swc_lower));
    const sup = days < 21 || c < 150, spike = !sup && ratio > 1.35 && ((last?.fat || 0) >= 4 || hrvLow);
    return { a, c, ratio, days, sup, spike, hrvLow, last, ser: ser.slice(-28) };
  };
  const load = async () => {
    await ready;
    rows.val = await db.query('SELECT * FROM recovery_logs ORDER BY ts ASC').catch(() => []);
    if (state?.readiness) state.readiness.val = calc();
  };
  const chart = (s) => {
    if (!s.length) return small('Log sessions for 28d EWMA.');
    const mx = Math.max(200, ...s.flatMap((x) => [x.L, x.a, x.c]));
    const X = (i) => (i / Math.max(1, s.length - 1)) * 312 + 4, Y = (v) => 84 - (v / mx) * 78;
    const pts = (k) => s.map((x, i) => `${X(i).toFixed(1)},${Y(x[k]).toFixed(1)}`).join(' ');
    return S.svg({ viewBox: '0 0 320 90', style: 'width:100%;height:90px;border:1px solid var(--bd)' },
      S.line({ x1: 0, x2: 320, y1: Y(150), y2: Y(150), stroke: '#94a3b8', 'stroke-dasharray': '3 3' }),
      ...s.map((x, i) => S.rect({ x: X(i) - 2, y: Y(x.L), width: 4, height: Math.max(1, 84 - Y(x.L)), fill: 'var(--bd)' })),
      S.polyline({ fill: 'none', stroke: '#3b82f6', 'stroke-width': 2, points: pts('c') }),
      S.polyline({ fill: 'none', stroke: 'var(--ac)', 'stroke-width': 2, points: pts('a') })
    );
  };
  const bar = 'display:flex;justify-content:space-between;align-items:center';
  const view = () => {
    const m =
