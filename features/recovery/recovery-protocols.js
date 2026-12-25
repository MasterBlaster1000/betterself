/**
 * @fileoverview Displays actionable post-session recovery checklists tailored to strength or cardio modalities, covering active recovery, mobility, foam rolling, sleep/hydration, and thermal therapy.
 * Queries the latest logged modality from the SQLite `recovery_logs` table, updates automatically on `db:changed` and `recovery:logged`, and emits `recovery:log` to trigger session entry.
 * Functions as a standalone, zero-import vertical cartridge that degrades gracefully without sibling files and cleans up its event listeners via `dispose()`.
 */
export default ({ van, tags: T, db, emit, on }) => {
  const { div, section, button, strong, ul, li } = T;
  const DDL = 'CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day,ts,mod,dur,rpe,fat,sor,sets,meta,notes)';
  const PROTO = {
    strength: [
      'Active Recovery: 15m Zone 1 walk/spin',
      'PNF & Static Stretch: 2x30s primary movers',
      'Foam Roll: 60s slow passes on sore groups',
      'Sleep/Hydration: 8-9h sleep · 35mL/kg + 500mL',
      'Thermal: 15m warm bath or 3x(2m hot/1m cold) contrast'
    ],
    cardio: [
      'Active Recovery: 10m easy cadence flush + mobility',
      'Dynamic & Static Stretch: hips, calves, hamstrings',
      'Foam Roll: quads, IT band, thoracic 45s each',
      'Sleep/Hydration: 8h+ sleep · 125% sweat + electrolytes',
      'Thermal: 10m cool plunge (12-15C) or 15m sauna'
    ]
  };
  const mod = van.state('strength');
  const load = async () => {
    await db.run(DDL).catch(() => {});
    const q = await db.query('SELECT mod FROM recovery_logs ORDER BY ts DESC LIMIT 1').catch(() => []);
    if (q?.[0]?.mod && PROTO[q[0].mod]) mod.val = q[0].mod;
  };
  const view = () => section({ style: 'display:grid;gap:8px' },
    div({ style: 'display:flex;justify-content:space-between;align-items:center' },
      strong(() => `Recovery Protocols (${mod.val})`),
      div({ style: 'display:flex;gap:6px' },
        button({ onclick: () => { mod.val = mod.val === 'strength' ? 'cardio' : 'strength'; } }, 'Switch'),
        button({ onclick: () => emit('recovery:log') }, '+ Log')
      )
    ),
    () => ul({ style: 'margin:0;padding-left:18px;font-size:.85rem' }, ...(PROTO[mod.val] || PROTO.strength).map((t) => li(t)))
  );
  const offs = [on('db:changed', load), on('recovery:logged', load)];
  load();
  return {
    id: 'recovery-protocols',
    dispose: () => offs.forEach((f) => f && f())
  };
};
