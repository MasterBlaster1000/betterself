/**
 * @fileoverview Models 36-to-72-hour per-muscle recovery decay from hard sets, RIR, and soreness to render a 7-day readiness calendar, decay rationales, and a dashboard Readiness widget.
 * Reads session history from the SQLite `recovery_logs` table, consumes null-safe `state.readiness` for spike status, emits `recovery:log`, and refreshes on `db:changed` and `recovery:logged`.
 * Operates as an independently deletable, zero-import vertical cartridge with strict sibling isolation and complete listener teardown in `dispose()`.
 */
export default ({ van, tags: T, db, state, emit, on }) => {
  const { div, section, button, strong, small, details, summary, ul, li } = T;
  const M = 'Quads,Hams,Glutes,Calves,Chest,Back,Delts,Biceps,Triceps,Core,Traps,Forearms'.split(',');
  const LOW = new Set(M.slice(0, 4)), D = 864e5;
  const COL = { Ready: '#22c55e', 'Moderate Load': '#f59e0b', 'Rest / Active Recovery Suggested': '#ef4444' };
  const stOf = (p) => p >= 85 ? 'Ready' : p >= 55 ? 'Moderate Load' : 'Rest / Active Recovery Suggested';
  const DDL = 'CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day,ts,mod,dur,rpe,fat,sor,sets,meta,notes)';
  const J = (s, d) => { try { return typeof s === 'string' ? JSON.parse(s) || d : s || d; } catch { return d; } };
  const rows = van.state([]);
  const load = async () => {
    await db.run(DDL).catch(() => {});
    const q = await db.query('SELECT ts,sor,sets,meta FROM recovery_logs ORDER BY ts ASC').catch(() => []) || [];
    rows.val = q.map((r) => ({ ts: r.ts, sor: J(r.sor, {}), sets: J(r.sets, {}), meta: J(r.meta, {}) }));
  };
  const calc = () => {
    const rs = rows.val, now = Date.now();
    const muscles = M.map((m) => {
      const r = [...rs].reverse().find((x) => (x.sets[m] || 0) > 0 || (x.sor[m] || 0) > 0);
      if (!r) return { m, pct: 100, st: 'Ready', needH: 36, hrs: 72, why: `${m}: cleared` };
      const hrs = Math.max(0, (now - r.ts) / 36e5), hs = +r.sets[m] || 0, so = +r.sor[m] || 0, rir = r.meta.rir ?? 2;
      const needH = Math.min(72, Math.max(36, 36 + hs * 1.5 + Math.max(0, 4 - rir) * 3 + so * 4));
      const pct = Math.min(100, Math.round(hrs / needH * 100)), st = stOf(pct);
      const alt = LOW.has(m) ? 'upper/active' : 'lower/active';
      return { m, pct, st, needH: Math.round(needH), hrs: Math.round(hrs), why: `${m}: ${hs}s ${Math.round(hrs)}h ago, sor ${so}/5 — ${pct < 55 ? alt : pct < 85 ? 'RPE <=7' : 'cleared'} (${Math.round(needH)}h)` };
    });
    const cal = Array.from({ length: 7 }, (_, k) => {
      const worst = muscles.reduce((w, x) => Math.min(w, Math.min(100, Math.round((x.hrs + k * 24) / x.needH * 100))), 100);
      return { d: new Date(now + k * D).toISOString().slice(5, 10), st: stOf(worst), worst, tip: muscles.filter((x) => (x.hrs + k * 24) / x.needH < 0.85).slice(0, 2).map((x) => x.m).join(', ') || 'Cleared' };
    });
    return { muscles, cal };
  };
  const view = () => {
    const { muscles, cal } = calc();
    return section({ style: 'display:grid;gap:8px' },
      strong('7-Day Recovery Calendar & Decay (36–72h)'),
      div({ style: 'display:grid;grid-template-columns:repeat(7,1fr);gap:4px' },
        ...cal.map((c) => div({ title: `${c.st} · ${c.tip}`, style: `padding:4px;border-radius:6px;text-align:center;border:1px solid ${COL[c.st]};font-size:.75rem` }, strong(c.d), div(c.st.split(' ')[0]), small(`${c.worst}%`)))
      ),
      details(
        summary('Muscle Decay Rationales'),
        small('DecayH = clamp(36 + sets*1.5 + max(0,4-RIR)*3 + sor*4, 36, 72)'),
        ul({ style: 'margin:4px 0;padding-left:18px;font-size:.8rem' }, ...muscles.map((x) => li({ style: `color:${COL[x.st]}` }, `${x.st} (${x.pct}%): ${x.why}`)))
      )
    );
  };
  const offs = [on('db:changed', load), on('recovery:logged', load)];
  load();
  return {
    id: 'recovery-decay',
    dispose: () => offs.forEach((f) => f && f()),
    widget: { label: 'Readiness', view: () => div(() => { const r = state.readiness?.val, c = calc().cal[0]; return div({ style: 'display:flex;justify-content:space-between;align-items:center' }, div(strong(r?.spike ? 'Load Spike' : c.st), r ? small(` · ACWR ${r.sup ? 'Cal' : r.ratio?.toFixed(2)}`) : ''), button({ onclick: () => emit('recovery:log') }, 'Log')); }) }
  };
};
