/**
 * @fileoverview Sleep Consistency Score (0–100) calculator and circadian reminder controller.
 * Queries SQLite `sleep_logs` and `sleep_prefs` inside guarded blocks so it degrades gracefully if sibling tables are missing.
 * Publishes `scs`, `socialJetlagMin`, and 7-day average sleep duration to `biometrics:daily` and `state.sleepScs`
 * for unified Home readiness display in `cardio-readiness.js` (no duplicate standalone Home widget).
 * Provides an optional consistent-wake and bedtime wind-down reminder toggle dispatching `notify:schedule` to `mobile/companion.js`.
 * Subscribes to `db:changed` and `sleep:saved` to refresh scores and fire Social Jetlag (>45m) toast nudges, detaching all listeners on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, state, emit, on, toast } = ctx, id = 'sleep-scs';
  const { div, small, meter, b, label, input, span } = T;
  const { max, min, abs, cos, sin, hypot, log, sqrt, round, floor, PI } = Math, K = PI / 720;

  const logs = van.state([]), tgt = van.state(480);
  const makeRem = () => ({
    enabled: false,
    wakeTime: '07:00',
    windTime: '22:15',
    wakeId: crypto.randomUUID(),
    windId: crypto.randomUUID()
  });
  const rem = van.state(makeRem());

  let disposed = false, remSynced = false;

  const execSql = (sql, params = []) => (db?.run ? db.run(sql, params) : db?.query?.(sql, params));
  const tm = s => { const [h, m] = (s || '0:0').split(':'); return ((+h || 0) * 60 + (+m || 0)) % 1440; };
  const fmtDur = m => (m > 0 ? `${floor(m / 60)}h ${round(m % 60)}m` : '—');
  const csd = a => {
    if (a.length < 2) return 0;
    const g = f => a.reduce((s, m) => s + f(m * K), 0) / a.length;
    return sqrt(max(0, -2 * log(max(1e-9, min(1, hypot(g(cos), g(sin))))))) / K;
  };

  const nextTriggerMs = (hhmm) => {
    const [h, m] = (hhmm || '07:00').split(':').map(n => +n || 0);
    const d = new Date();
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d.getTime();
  };

  const calc = () => {
    const pr = logs.val.filter(r => !r.is_nap), lt = pr[0];
    if (!lt) return { scs: 0, sr: 0, sd: 0, sq: 0, sb: 0, sm: 0, cp: 0, avg7d: 0, n7: 0 };
    const w7 = pr.filter(r => r.ts >= Date.now() - 6048e5);
    const sb = csd(w7.map(r => tm(r.bed)));
    const sm = csd(w7.map(r => (tm(r.bed) + (+r.dur || 0) / 2) % 1440));
    const cp = 0.6 * sb + 0.4 * sm;
    const avg7d = w7.length ? w7.reduce((a, r) => a + (+r.dur || 0), 0) / w7.length : 0;
    const sr = max(0, 1 - cp / 90) * 100;
    const sd = max(0, 1 - abs((+lt.dur || 0) - tgt.val) / 180) * 100;
    const sq = max(0, min(100, ((+lt.qual || 1) - 1) * 25));
    const scs = round(0.4 * sr + 0.35 * sd + 0.25 * sq);
    return {
      scs: +scs.toFixed(1),
      sr: +sr.toFixed(1),
      sd: +sd.toFixed(1),
      sq: +sq.toFixed(1),
      sb: +sb.toFixed(1),
      sm: +sm.toFixed(1),
      cp: +cp.toFixed(1),
      avg7d: +avg7d.toFixed(1),
      n7: w7.length
    };
  };

  const publish = (s = calc()) => {
    if (disposed) return s;
    const payload = {
      source: id,
      date: new Date().toISOString().slice(0, 10),
      scs: s.scs,
      socialJetlagMin: s.cp,
      avgSleepDurationMin: s.avg7d,
      avgSleepHours7d: +(s.avg7d / 60).toFixed(2),
      regScore: s.sr,
      durScore: s.sd,
      qualScore: s.sq,
      bedSdMin: s.sb,
      midSdMin: s.sm,
      targetMin: tgt.val,
      samples7d: s.n7,
      updatedAt: Date.now()
    };
    if (state) state.sleepScs = payload;
    emit?.('biometrics:daily', payload);
    return s;
  };

  const dispatchReminders = (cfg) => {
    if (disposed) return;
    const [wh, wm] = (cfg.wakeTime || '07:00').split(':').map(n => +n || 0);
    const [bh, bm] = (cfg.windTime || '22:15').split(':').map(n => +n || 0);
    const enabled = !!cfg.enabled;
    const base = {
      source: id,
      target: 'mobile/companion',
      action: enabled ? 'schedule' : 'cancel',
      enabled,
      cancel: !enabled,
      repeat: 'daily'
    };
    emit?.('notify:schedule', {
      ...base,
      id: cfg.wakeId,
      tag: `${id}:wake`,
      time: cfg.wakeTime,
      hour: wh,
      minute: wm,
      at: nextTriggerMs(cfg.wakeTime),
      title: 'Consistent Wake Anchor',
      body: 'Time to wake up and anchor your circadian rhythm.'
    });
    emit?.('notify:schedule', {
      ...base,
      id: cfg.windId,
      tag: `${id}:winddown`,
      time: cfg.windTime,
      hour: bh,
      minute: bm,
      at: nextTriggerMs(cfg.windTime),
      title: 'Bedtime Wind-Down',
      body: 'Dim screens and begin your wind-down routine for consistent sleep.'
    });
  };

  const saveRem = async (patch) => {
    const prev = rem.val;
    const next = {
      ...prev,
      ...patch,
      wakeId: prev.wakeId || crypto.randomUUID(),
      windId: prev.windId || crypto.randomUUID()
    };
    rem.val = next;
    try {
      await execSql('CREATE TABLE IF NOT EXISTS sleep_prefs (k TEXT PRIMARY KEY, v TEXT)');
      await execSql(
        'INSERT INTO sleep_prefs (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
        ['scs_reminders', JSON.stringify(next)]
      );
      emit?.('db:changed', { tag: id, table: 'sleep_prefs' });
    } catch {}
    if (next.enabled || prev.enabled !== next.enabled) {
      dispatchReminders(next);
      toast?.(
        next.enabled
          ? `Reminders scheduled: wake ${next.wakeTime}, wind-down ${next.windTime}.`
          : 'Consistent-wake & wind-down reminders disabled.',
        'Sleep'
      );
    }
  };

  const load = async () => {
    let nextLogs = [];
    try { nextLogs = (await db?.query?.('SELECT * FROM sleep_logs ORDER BY ts DESC LIMIT 60')) || []; } catch {}
    if (disposed) return;
    logs.val = nextLogs;
    try {
      const p = JSON.parse((await db?.query?.('SELECT v FROM sleep_prefs WHERE k=?', ['prefs']))?.[0]?.v || '{}');
      if (!disposed) tgt.val = p.target || 480;
    } catch {}
    try {
      const raw = (await db?.query?.('SELECT v FROM sleep_prefs WHERE k=?', ['scs_reminders']))?.[0]?.v;
      if (raw && !disposed) {
        const parsed = JSON.parse(raw);
        rem.val = {
          ...makeRem(),
          ...rem.val,
          ...parsed,
          wakeId: parsed.wakeId || rem.val.wakeId || crypto.randomUUID(),
          windId: parsed.windId || rem.val.windId || crypto.randomUUID()
        };
      }
    } catch {}
    if (disposed) return;
    const s = publish();
    if (!remSynced && rem.val.enabled) {
      remSynced = true;
      dispatchReminders(rem.val);
    }
    return s;
  };

  load();

  const u = [
    on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load()),
    on('sleep:saved', async () => {
      const s = await load();
      if (!disposed && s && s.cp > 45) toast?.(`Social Jetlag ${s.cp}m (>45m). Anchor wake.`, 'Sleep');
    })
  ];

  const view = () => div({ style: 'display:flex;flex-direction:column;gap:10px' },
    div(() => {
      const s = calc();
      return div({ style: 'border:1px solid var(--bd);padding:10px;border-radius:8px;display:flex;flex-direction:column;gap:4px' },
        b(`Sleep Consistency Score ${s.scs}/100`),
        meter({ min: 0, max: 100, value: s.scs, style: 'width:100%' }),
        small(`Reg ${s.sr} · Dur ${s.sd} · Q ${s.sq} | Social Jetlag ${s.cp}m`),
        div(`7-Day Avg: ${fmtDur(s.avg7d)} (${s.avg7d}m) · Target: ${fmtDur(tgt.val)}`),
        small(`σ_bed ${s.sb}m · σ_mid ${s.sm}m · ${s.n7} nights (7d)`),
        s.cp > 45 ? div({ style: 'color:var(--ac)' }, b('Social Jetlag >45m — anchor your wake time.')) : '',
        small('Non-medical awareness only.')
      );
    }),
    div({ style: 'border:1px solid var(--bd);padding:10px;border-radius:8px;display:flex;flex-direction:column;gap:8px' },
      label({ style: 'display:flex;align-items:center;gap:8px;cursor:pointer' },
        input({
          type: 'checkbox',
          checked: () => rem.val.enabled,
          onchange: e => saveRem({ enabled: !!e.target.checked })
        }),
        b('Consistent-Wake & Bedtime Wind-Down Reminders')
      ),
      div({ style: 'display:flex;gap:12px;flex-wrap:wrap;align-items:center' },
        label({ style: 'display:flex;align-items:center;gap:6px' },
          span('Wake anchor'),
          input({
            type: 'time',
            value: () => rem.val.wakeTime,
            onchange: e => saveRem({ wakeTime: e.target.value || '07:00' })
          })
        ),
        label({ style: 'display:flex;align-items:center;gap:6px' },
          span('Wind-down'),
          input({
            type: 'time',
            value: () => rem.val.windTime,
            onchange: e => saveRem({ windTime: e.target.value || '22:15' })
          })
        )
      ),
      small(() => rem.val.enabled
        ? `Dispatched daily via mobile/companion (${rem.val.wakeTime} wake · ${rem.val.windTime} wind-down).`
        : 'Optional: enable to schedule daily wake and bedtime wind-down notifications.')
    )
  );

  return {
    id,
    label: 'Sleep Consistency',
    view,
    dispose: () => {
      disposed = true;
      u.forEach(x => x?.());
      u.length = 0;
      if (state && state.sleepScs?.source === id) delete state.sleepScs;
    }
  };
};
