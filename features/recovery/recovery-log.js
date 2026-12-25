/**
 * @fileoverview Captures post-workout recovery metrics—including modality, duration, CR-10/Borg RPE, fatigue, and notes—via a modal, global action, and command palette entry.
 * Persists entries to the SQLite `recovery_logs` table, listens for `recovery:log` and workout completion events, emits `recovery:logged`, and triggers load summary toasts.
 * Operates as an isolated, zero-import vertical cartridge that remains functional if sibling modules are deleted and cleans up all subscriptions via `dispose()`.
 */
export default ({ van, tags: T, ui, db, emit, on, toast }) => {
  const { div, button, input, strong } = T, J = (x) => JSON.stringify(x || {});
  const DDL = 'CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day,ts,mod,dur,rpe,fat,sor,sets,meta,notes)';
  let busy = 0;
  const open = (e = {}) => {
    const s = e?.detail || e || {}, mod = van.state(s.mod || 'strength'), rpe = van.state(s.rpe ?? 7), borg = van.state(false), fat = van.state(s.fat || 2);
    let dur = s.dur || s.duration || 45, notes = s.notes || '';
    const save = async () => {
      if (busy) return;
      busy = 1;
      try {
        const ts = Date.now(), d = Math.max(1, +dur || 1), rv = +rpe.val, id = s.id || crypto.randomUUID();
        const m = { vol: +s.vol || 0, prs: s.prs || '', hr: +s.hr || 0, met: s.met || 0, rir: s.rir ?? 2, z: s.z };
        await db.run(DDL).catch(() => {});
        await db.run('INSERT OR REPLACE INTO recovery_logs VALUES(?,?,?,?,?,?,?,?,?,?,?)', [id, new Date(ts).toISOString().slice(0, 10), ts, mod.val, d, rv, +fat.val, J(s.sor), J(s.sets), J(m), notes], 'recovery');
        emit('recovery:logged', { id, mod: mod.val });
        toast(`Logged ${Math.round(d * rv)} AU`, 'Recovery');
      } finally { busy = 0; }
    };
    const rng = (a, b, st, v) => input({ type: 'range', min: a, max: b, step: st, value: v, oninput: (x) => { v.val = +x.target.value; } });
    const body = div({ style: 'display:grid;gap:6px' },
      div(button({ onclick: () => { mod.val = mod.val[0] === 's' ? 'cardio' : 'strength'; } }, mod), input({ type: 'number', value: dur, placeholder: 'Mins', oninput: (x) => { dur = +x.target.value; } }), input({ value: notes, placeholder: 'Notes', oninput: (x) => { notes = x.target.value; } })),
      div(strong(() => borg.val ? `Borg ${Math.round(6 + rpe.val * 1.4)}` : `RPE ${rpe.val}/10`), button({ onclick: () => { borg.val = !borg.val; } }, () => borg.val ? 'CR-10' : 'Borg'), rng(0, 10, 0.5, rpe)),
      div(strong(() => `Fatigue ${fat.val}/5`), rng(1, 5, 1, fat))
    );
    ui.openModal({ title: 'Recovery Log', view: () => body, actions: [{ label: 'Save', variant: 'primary', run: save }] });
  };
  const offs = [['recovery:log'], ['workout:complete'], ['strength:complete', 'strength'], ['cardio:complete', 'cardio']].map(([k, m]) => on(k, (e) => open({ ...(e?.detail || e), ...(m && { mod: m }) })));
  return { id: 'recovery-log', dispose: () => offs.forEach((f) => f && f()), action: { label: 'Log Recovery', icon: '⚡', run: () => open() }, command: { label: 'Recovery Log', group: 'Fitness', run: () => open() } };
};
