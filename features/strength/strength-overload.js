/**
 * @fileoverview Progressive overload and deload advisor that computes next-session load and rep recommendations by experience level and movement pattern.
 * It performs read-only, null-safe queries across str_log, str_meta, and str_ex while toggling state.strDeload without owning any database table.
 * Operating as a decoupled sibling tab, it refreshes on db:changed and str:set and applies recommendations solely by emitting str:add events.
 */
export default ({ van, tags, db, state, emit, on }) => {
  const { div, section, button, small, strong } = tags;
  const S = van.state, R = (v, n) => n > 0 ? Math.max(0, Math.round(v / n) * n) : v;
  const u = state?.strUnit || S('kg'), exp = state?.strExp || S('inter'), dl = state?.strDeload || S(false), wid = state?.strWid || S('');
  const logs = S([]), meta = S({}), exs = S({});
  const load = async () => {
    try { logs.val = (await db.query("SELECT * FROM str_log WHERE done=1 AND kind='WORKING' ORDER BY ts")) || []; } catch { logs.val = []; }
    try { meta.val = Object.fromEntries((await db.query('SELECT id,rpe FROM str_meta')).map(m => [m.id, m.rpe])); } catch {}
    try { exs.val = Object.fromEntries((await db.query('SELECT id,name,pat,pri FROM str_ex')).map(e => [e.id, e])); } catch {}
  };
  const calc = (id) => {
    const un = u.val || 'kg', inc = un === 'lb' ? 2.5 : 1.25, b = un === 'lb' ? 45 : 20, ex = exs.val[id] || { name: id, pat: '', pri: '' };
    const h = logs.val.filter(s => s.ex === id && s.wid !== wid.val), pv = h.length ? h.filter(s => s.wid === h[h.length - 1].wid) : [];
    if (!pv.length) return { w: R(b * (dl.val ? .7 : 1), inc), r: 8, why: dl.val ? 'Deload -30%' : 'Baseline' };
    const l = pv[0], n = pv.length, top = pv.every(s => s.r >= 10), pct = /Squat|Hinge|Lunge|Quad|Ham|Glute/i.test(ex.pat + ex.pri) ? .05 : .025;
    const st = Math.max(inc, R(l.w * pct, inc)), rpe = Math.round(pv.reduce((a, s) => a + (meta.val[s.id] || 8), 0) / n);
    if (dl.val) return { w: R(l.w * .7, inc), r: 8, why: 'Deload -30%' };
    if (exp.val === 'novice' || l.r > 12 || rpe < 7) return top ? { w: +(l.w + st).toFixed(2), r: 8, why: `+${st}${un}` } : { w: l.w, r: Math.min(10, l.r + 1), why: '+1 rep' };
    if (top && rpe <= 8) return { w: +(l.w + st).toFixed(2), r: 8, why: `+${st}${un} @RPE${rpe}` };
    return rpe <= 8 ? { w: l.w, r: l.r + (rpe === 7 ? 2 : 1), why: `+${rpe === 7 ? 2 : 1} rep` } : { w: l.w, r: l.r, why: `Hold @RPE${rpe}` };
  };
  const off = [on('db:changed', load), on('str:set', load)];
  load();
  const view = () => section(
    button({ onclick: () => dl.val = !dl.val }, () => dl.val ? 'Deload ON' : 'Deload OFF'),
    () => div(...[...new Set([...logs.val.map(s => s.ex), 'c0', 'c200', 'c400'])].slice(0, 12).map(id => {
      const g = calc(id);
      return div(strong(exs.val[id]?.name || id), small(` ${g.w}${u.val || 'kg'}x${g.r} · ${g.why} `), button({ onclick: () => emit('str:add', { ex: id, w: g.w, r: g.r }) }, '+Apply'));
    }))
  );
  return { id: 'strength-overload', dispose: () => off.forEach(f => f?.()) };
};
