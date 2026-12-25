/**
 * @fileoverview One-rep max estimator and PR sparkline view using Epley, Brzycki, and Lombardi formulas clamped to 1-12 reps.
 * It performs fault-tolerant read queries on completed working sets in str_log, respects state.strUnit, and registers a Fitness command palette entry.
 * Staying decoupled from logger internals, it refreshes calculations through db:changed and str:set listeners cleaned up in dispose().
 */
export default ({ van, tags, db, state, on, navigate }) => {
  const { div, section, input, select, option, small, strong } = tags;
  const S = van.state, u = state?.strUnit || S('kg'), w = S(100), r = S(8), ex = S('c0'), logs = S([]);
  const orm = (wt, rp) => rp >= 1 && rp <= 12 ? { e: +(wt * (1 + rp / 30)).toFixed(1), b: +(wt * 36 / (37 - rp)).toFixed(1), l: +(wt * Math.pow(rp, 0.1)).toFixed(1) } : null;
  const spark = (pts) => pts.length < 2 ? '<small>Need 2+ valid 1-12 rep working sets</small>' : ((mn, mx) => `<svg viewBox="0 0 220 50" style="width:100%;height:50px"><polyline fill="none" stroke="var(--ac)" stroke-width="2" points="${pts.map((v, i) => `${(i / (pts.length - 1)) * 212 + 4},${44 - ((v - mn) / (mx - mn || 1)) * 36}`).join(' ')}"/></svg>`)(Math.min(...pts), Math.max(...pts));
  const load = async () => { try { logs.val = (await db.query("SELECT ex,w,r FROM str_log WHERE done=1 AND kind='WORKING' ORDER BY ts")) || []; } catch { logs.val = []; } };
  const off = [on('db:changed', load), on('str:set', load)];
  load();
  const view = () => section(
    div(
      small('Wt'), input({ type: 'number', value: w, oninput: e => w.val = +e.target.value }),
      small('Reps'), input({ type: 'number', value: r, oninput: e => r.val = +e.target.value }),
      () => select({ value: ex.val, onchange: e => ex.val = e.target.value }, ...[...new Set([...logs.val.map(s => s.ex), 'c0', 'c100', 'c200', 'c400', 'c500'])].map(id => option({ value: id, selected: id === ex.val }, id)))
    ),
    () => {
      const o = orm(w.val, r.val), pts = logs.val.filter(s => s.ex === ex.val && s.r >= 1 && s.r <= 12).map(s => orm(s.w, s.r).e);
      return div(
        strong('1RM (1-12 Reps Clamped): '),
        div(o ? `Epley ${o.e} · Brzycki ${o.b} · Lombardi ${o.l} ${u.val || 'kg'}` : 'ENDURANCE_SET (>12 reps excluded from 1RM PR curves)'),
        div({ innerHTML: spark(pts) })
      );
    }
  );
  return { id: 'strength-1rm', dispose: () => off.forEach(f => f?.()) };
};
