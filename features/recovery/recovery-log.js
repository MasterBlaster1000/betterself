export default ({ van, tags: T, ui, db, emit, on, toast }) => {
  const { div, button, input, strong } = T, S = JSON.stringify;
  let busy = 0;
  const ready = db.run('CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day TEXT,ts INT,mod TEXT,dur REAL,rpe REAL,fat INT,sor TEXT,sets TEXT,meta TEXT,notes TEXT)').catch(() => {});
  const open = (s = {}) => {
    const d = { dur: s.duration || 45, vol: s.tonnage || s.distance || 0, hr: s.avgHr || 0, rir: 2, prs: '', notes: '', ...s };
    const v = van.state, mod = v(s.mod || 'strength'), rpe = v(s.rpe ?? 7), borg = v(0), fat = v(s.fat || 2);
    const save = async () => {
      if (busy) return; busy = 1;
      try {
        const ts = Date.now(), dur = Math.max(1, +d.dur || 1), id = d.id || crypto.randomUUID(), day = new Date(ts).toISOString().slice(0, 10);
        const meta = S({ vol: +d.vol || 0, prs: (d.prs || '').trim(), hr: +d.hr || 0, met: d.met || 0, rir: +d.rir, z: d.z || null });
        await ready;
        await db.run('INSERT OR REPLACE INTO recovery_logs VALUES(?,?,?,?,?,?,?,?,?,?,?)', [id, day, ts, mod.val, dur, +rpe.val, +fat.val, S(d.sor || {}), S(d.sets || {}), meta, d.notes || ''], 'recovery');
        emit('recovery:logged', { id, mod: mod.val });
        toast(`Logged ${Math.round(dur * rpe.val)} AU`, 'Recovery');
      } finally { busy = 0; }
    };
    const fl = 'display:flex;gap:4px;flex-wrap:wrap', inp = (o, fn) => input({ ...o, oninput: (e) => fn(e.target.value) });
    const view = () => div({ style: 'display:grid;gap:6px' },
      div({ style: fl }, button({ onclick: () => (mod.val = mod.val === 'cardio' ? 'strength' : 'cardio') }, mod), ...'dur,vol,hr,rir'.split(',').map((k) => inp({ type: 'number', value: d[k], placeholder: k, style: 'width:4.5em' }, (x) => (d[k] = +x)))),
      div({ style: fl }, button({ onclick: () => (borg.val = !borg.val) }, () => borg.val ? `Borg ${Math.round(6 + rpe.val * 1.4)}` : `RPE ${rpe.val}/10`), inp({ type: 'range', min: 0, max: 10, step: 0.5, value: rpe }, (x) => (rpe.val = +x))),
      div({ style: fl }, strong(() => `Fatigue ${fat.val}/5`), inp({ type: 'range', min: 1, max: 5, value: fat }, (x) => (fat.val = +x))),
      ...'prs,notes'.split(',').map((k) => inp({ value: d[k], placeholder: k }, (x) => (d[k] = x)))
    );
    ui.openModal({ title: 'Recovery Log', view, actions: [{ label: 'Save', variant: 'primary', run: save }] });
  };
  const run = () => open();
  const offs = [['workout:complete'], ['strength:complete', 'strength'], ['cardio:complete', 'cardio'], ['recovery:open']].map(([ev, mod]) => on(ev, (e) => open({ ...(e?.detail || e), ...(mod && { mod }) })));
  return { id: 'recovery-log', dispose: () => offs.forEach((f) => f?.()), action: { label: 'Log Recovery', icon: '⚡', run }, command: { label: 'Log Recovery', group: 'Fitness', run } };
};
