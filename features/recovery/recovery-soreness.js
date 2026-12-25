/**
 * @fileoverview Provides an interactive 12-muscle soreness and hard-sets tap grid alongside editors for volume, average heart rate, RIR, and personal records on the latest session.
 * Reads and updates the most recent row in the SQLite `recovery_logs` table, emits `recovery:log` when no session exists, and refreshes on `db:changed` and `recovery:logged`.
 * Operates as an independently deletable, zero-import vertical cartridge that coordinates strictly through SQLite and events with full listener cleanup in `dispose()`.
 */
export default ({ van, tags: T, db, emit, on }) => {
  const { div, section, button, input, strong, small } = T;
  const M = 'Quads,Hams,Glutes,Calves,Chest,Back,Delts,Biceps,Triceps,Core,Traps,Forearms'.split(',');
  const DDL = 'CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day,ts,mod,dur,rpe,fat,sor,sets,meta,notes)';
  const J = (s, d) => { try { return typeof s === 'string' ? JSON.parse(s) || d : s || d; } catch { return d; } };
  const cur = van.state(null), tap = van.state('sor');
  const load = async () => {
    await db.run(DDL).catch(() => {});
    const q = await db.query('SELECT * FROM recovery_logs ORDER BY ts DESC LIMIT 1').catch(() => []);
    cur.val = q?.[0] ? { ...q[0], sor: J(q[0].sor, {}), sets: J(q[0].sets, {}), meta: J(q[0].meta, {}) } : null;
  };
  const save = async (r) => {
    cur.val = r;
    await db.run('UPDATE recovery_logs SET sor=?,sets=?,meta=? WHERE id=?', [JSON.stringify(r.sor), JSON.stringify(r.sets), JSON.stringify(r.meta), r.id], 'recovery').catch(() => {});
  };
  const hit = (m) => {
    const r = cur.val;
    if (!r) return emit('recovery:log');
    const k = tap.val;
    save({ ...r, [k]: { ...r[k], [m]: k === 'sor' ? ((r.sor[m] || 0) + 1) % 6 : ((r.sets[m] || 0) + 2) % 20 } });
  };
  const setM = (k, n) => (e) => { if (cur.val) save({ ...cur.val, meta: { ...cur.val.meta, [k]: n ? +e.target.value : e.target.value } }); };
  const view = () => {
    const r = cur.val;
    if (!r) return section(strong('12-Muscle Map '), button({ onclick: () => emit('recovery:log') }, '+ Log'));
    return section({ style: 'display:grid;gap:8px' },
      div({ style: 'display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px' },
        div(strong('12-Muscle Map '), small(`${r.day} · ${r.mod}`)),
        button({ onclick: () => { tap.val = tap.val === 'sor' ? 'sets' : 'sor'; } }, () => tap.val === 'sor' ? 'Tap: Soreness 0-5' : 'Tap: Sets +2')
      ),
      div({ style: 'display:grid;grid-template-columns:repeat(4,1fr);gap:4px' },
        ...M.map((m) => {
          const sv = r.sor[m] || 0, hs = r.sets[m] || 0;
          return button({ style: `padding:4px;border:1px solid var(--bd);background:color-mix(in srgb,var(--ac) ${sv * 14}%,var(--bg));font-size:.75rem`, onclick: () => hit(m) }, `${m} S:${sv}·${hs}s`);
        })
      ),
      div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
        ...[['vol', 'Vol/Dist', 1], ['hr', 'Avg HR', 1], ['rir', 'RIR', 1], ['prs', 'PRs']].map(([k, p, n]) =>
          input({ type: n ? 'number' : 'text', value: r.meta[k] ?? '', placeholder: p, style: n ? 'width:4.5rem' : 'flex:1', onchange: setM(k, n) })
        )
      )
    );
  };
  const offs = [on('db:changed', load), on('recovery:logged', load)];
  load();
  return { id: 'recovery-soreness', dispose: () => offs.forEach((f) => f && f()) };
};
