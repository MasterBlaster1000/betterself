/**
 * @fileoverview Renders per-session performance breakdowns featuring prior-session deltas, estimated kilocalories, personal records, and a five-zone heart-rate distribution bar with a recent-session selector.
 * Queries `recovery_logs` from SQLite, reads `state.activeView`, and opens a post-log summary sheet with navigation whenever `recovery:logged` fires outside the report tab.
 * Functions as a standalone, zero-import vertical cartridge that stays error-free when siblings are absent and unregisters all listeners through `dispose()`.
 */
export default ({ van, tags: T, ui, db, state, on, navigate }) => {
  const { div, section, select, option, span, small, strong, mark } = T;
  const ZC = ['#94a3b8', '#38bdf8', '#22c55e', '#f59e0b', '#ef4444'];
  const DDL = 'CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day,ts,mod,dur,rpe,fat,sor,sets,meta,notes)';
  const J = (s, d) => { try { return typeof s === 'string' ? JSON.parse(s) || d : s || d; } catch { return d; } };
  const kcal = (du, md, hr, mt) => hr > 40 ? Math.max(0, Math.round(du * (0.6309 * hr - 39.2) / 4.184)) : Math.round(du * (mt || (md === 'cardio' ? 8 : 5.5)) * 1.25);
  const zones = (r, md, z) => {
    if (z?.length === 5) return z;
    const raw = [Math.max(2, 35 - r * 3), Math.max(5, 40 - Math.abs(r - 4) * 5), Math.max(5, 35 - Math.abs(r - 6) * 4), Math.max(2, Math.round(r * (md === 'cardio' ? 2.5 : 1.5))), r >= 8 ? Math.round((r - 7) * 8) : 2];
    const sum = raw.reduce((x, y) => x + y, 0) || 1;
    return raw.map((v) => Math.round(v * 100 / sum));
  };
  const rows = van.state([]), selId = van.state(null);
  const load = async () => {
    await db.run(DDL).catch(() => {});
    const q = await db.query('SELECT id,day,ts,mod,dur,rpe,meta,notes FROM recovery_logs ORDER BY ts ASC').catch(() => []) || [];
    rows.val = q.map((r) => ({ ...r, meta: J(r.meta, {}) }));
    if (!selId.val && rows.val.length) selId.val = rows.val.at(-1).id;
  };
  const report = (cur, rs) => {
    if (!cur) return small('No session logged yet.');
    const prev = [...rs].reverse().find((x) => x.mod === cur.mod && x.ts < cur.ts);
    const ck = kcal(cur.dur, cur.mod, cur.meta.hr, cur.meta.met), pk = prev ? kcal(prev.dur, prev.mod, prev.meta.hr, prev.meta.met) : 0;
    const dlt = (a, b) => prev ? ` (${a >= b ? '+' : ''}${Math.round((a - b) * 10) / 10})` : '';
    return div({ style: 'display:grid;gap:6px' },
      div({ style: 'display:flex;gap:10px;flex-wrap:wrap;font-size:.85rem' },
        span('Load: ', strong(`${Math.round(cur.dur * cur.rpe)} AU`), dlt(cur.dur * cur.rpe, prev ? prev.dur * prev.rpe : 0)),
        span(cur.mod === 'cardio' ? 'Dist: ' : 'Ton: ', strong(cur.meta.vol || 0), dlt(cur.meta.vol || 0, prev?.meta.vol || 0)),
        span('kcal: ', strong(ck), dlt(ck, pk)),
        span('RPE: ', strong(cur.rpe), dlt(cur.rpe, prev?.rpe || 0)),
        cur.meta.prs ? mark(`PR: ${cur.meta.prs}`) : ''
      ),
      div({ style: 'display:flex;height:15px;border-radius:4px;overflow:hidden;border:1px solid var(--bd)' },
        ...(cur.meta.z || zones(cur.rpe, cur.mod)).map((p, i) => div({ style: `width:${p}%;background:${ZC[i]};font-size:.65rem;color:#000;text-align:center` }, p >= 12 ? `Z${i + 1} ${p}%` : ''))
      ),
      cur.notes ? small(`Notes: ${cur.notes}`) : ''
    );
  };
  const view = () => {
    const rs = rows.val, cur = rs.find((x) => x.id === selId.val) || rs.at(-1);
    return section({ style: 'display:grid;gap:8px' },
      div({ style: 'display:flex;justify-content:space-between;align-items:center' },
        strong('Session Report'),
        rs.length ? select({ onchange: (e) => { selId.val = e.target.value; } }, ...rs.slice(-10).reverse().map((r) => option({ value: r.id, selected: r.id === cur?.id }, `${r.day} ${r.mod} ${Math.round(r.dur * r.rpe)}AU`))) : ''
      ),
      report(cur, rs)
    );
  };
  const onLog = async (e) => {
    await load();
    const id = e?.detail?.id || e?.id, r = rows.val.find((x) => x.id === id) || rows.val.at(-1);
    if (r) { selId.val = r.id; if (state.activeView?.val !== 'recovery-report') ui.openSheet({ title: `Report (${r.mod})`, view: () => report(r, rows.val), actions: [{ label: 'Open Report', run: () => { ui.closeSheet(); navigate('recovery-report'); } }] }); }
  };
  const offs = [on('db:changed', load), on('recovery:logged', onLog)];
  load();
  return { id: 'recovery-report', dispose: () => offs.forEach((f) => f && f()) };
};
