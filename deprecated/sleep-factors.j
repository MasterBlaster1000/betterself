/**
 * @fileoverview Standalone pre-sleep factor tracker with structured presets (caffeine cutoff,
 * alcohol servings, late heavy meal, high-intensity evening training, screen exposure) and
 * clean negative timing offsets (`off_h`) plus `event_ts`/`day`/`key`/`qty`/`unit` metadata
 * so sibling cartridges (`hrv-chart.js`, `sleep-scs.js`) can annotate HRV/sleep dips.
 * Automatically cross-tags late workouts finished within 3 hours of bedtime from
 * `training_load_events` using idempotent SQLite upserts and cleans up on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, on, navigate } = ctx, id = 'sleep-factors';
  const { div, button, input, select, option, span, b, small } = T;

  const PRESETS = [
    { key: 'caffeine_cutoff', name: 'Caffeine Cutoff', short: 'Caffeine', off_h: -6, lvl: 'Med', qty: 150, unit: 'mg' },
    { key: 'alcohol_servings', name: 'Alcohol Servings', short: 'Alcohol', off_h: -2.5, lvl: 'Med', qty: 2, unit: 'drinks' },
    { key: 'late_heavy_meal', name: 'Late Heavy Meal', short: 'Heavy Meal', off_h: -1.5, lvl: 'High', qty: 1, unit: 'meal' },
    { key: 'hi_evening_training', name: 'High-Intensity Evening Training', short: 'HI Training', off_h: -2, lvl: 'High', qty: 45, unit: 'min' },
    { key: 'screen_exposure', name: 'Screen Exposure', short: 'Screens', off_h: -0.5, lvl: 'Med', qty: 45, unit: 'min' },
    { key: 'room_temp', name: 'Room Temp', short: 'Room Temp', off_h: 0, lvl: 'Med', qty: 21, unit: '°C' },
    { key: 'meds_supplements', name: 'Meds/Supplements', short: 'Meds/Supp', off_h: -1, lvl: 'Low', qty: 1, unit: 'dose' },
    { key: 'custom', name: 'Custom', short: 'Custom', off_h: -2, lvl: 'Med', qty: 1, unit: '' }
  ];
  const byKey = Object.fromEntries(PRESETS.map(p => [p.key, p]));

  const selKey = van.state('caffeine_cutoff');
  const customName = van.state('');
  const offH = van.state(-6);
  const lvl = van.state('Med');
  const qty = van.state(150);
  const unit = van.state('mg');
  const factors = van.state([]);
  const logs = van.state([]);

  let disposed = false;
  let loadPromise = null;

  const normOff = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    const r = Math.round(Math.abs(n) * 100) / 100;
    return r ? -r : 0;
  };

  const toMs = (v) => {
    if (v == null || v === '') return 0;
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
    const p = Date.parse(String(v));
    return Number.isFinite(p) ? p : 0;
  };

  const localDay = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const extractBedTs = (l) => {
    if (!l) return 0;
    const explicit = toMs(l.bed_ts ?? l.bedtime_ts ?? l.start_ts ?? l.sleep_start ?? l.bedtime ?? l.onset_ts);
    if (explicit) return explicit;
    const ts = toMs(l.ts ?? l.wake_ts ?? l.end_ts ?? l.created_at);
    if (!ts) return 0;
    const durH = Number(
      l.dur_h ?? l.duration_h ?? l.hours ??
      (l.dur_min != null ? Number(l.dur_min) / 60 : NaN) ??
      (l.duration_min != null ? Number(l.duration_min) / 60 : NaN)
    );
    if (Number.isFinite(durH) && durH > 0 && durH <= 18) return Math.round(ts - durH * 3600000);
    const hr = new Date(ts).getHours();
    return hr >= 4 && hr <= 15 ? Math.round(ts - 7.5 * 3600000) : ts;
  };

  const typicalBedHour = (sleepRows) => {
    const hrs = sleepRows.map(extractBedTs).filter(Boolean).map(ms => {
      const d = new Date(ms);
      const h = d.getHours() + d.getMinutes() / 60;
      return h < 12 ? h + 24 : h;
    });
    if (!hrs.length) return 22.5;
    hrs.sort((a, b) => a - b);
    return hrs[Math.floor(hrs.length / 2)];
  };

  const inferredBedTsFor = (endTs, bedHour) => {
    const d = new Date(endTs);
    const anchor = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
    if (d.getHours() < 6) anchor.setDate(anchor.getDate() - 1);
    return Math.round(anchor.getTime() + bedHour * 3600000);
  };

  const workoutEndTs = (ev) => {
    const durMin = Number(
      ev.dur_min ?? ev.duration_min ?? ev.minutes ??
      (ev.dur_s != null ? Number(ev.dur_s) / 60 : NaN) ??
      (ev.duration_s != null ? Number(ev.duration_s) / 60 : NaN) ??
      (ev.dur_h != null ? Number(ev.dur_h) * 60 : NaN)
    );
    const validDur = Number.isFinite(durMin) && durMin > 0 ? Math.round(durMin) : 0;
    const end = toMs(ev.end_ts ?? ev.finished_ts ?? ev.end_time ?? ev.completed_ts);
    if (end) return { endTs: end, durMin: validDur };
    const start = toMs(ev.start_ts ?? ev.start_time);
    if (start) return { endTs: Math.round(start + validDur * 60000), durMin: validDur };
    return { endTs: toMs(ev.ts ?? ev.created_at ?? ev.date), durMin: validDur };
  };

  const classifyWorkout = (ev) => {
    const rpe = Number(ev.rpe ?? ev.effort ?? 0) || 0;
    const load = Number(ev.load ?? ev.trimp ?? ev.tss ?? ev.strain ?? ev.srpe ?? 0) || 0;
    const zone = Number(ev.zone ?? ev.hr_zone ?? 0) || 0;
    const txt = String(ev.intensity ?? ev.lvl ?? ev.level ?? ev.type ?? ev.kind ?? ev.name ?? '').toLowerCase();
    const isHigh = rpe >= 7 || zone >= 4 || load >= 80 || /\b(high|hiit|interval|sprint|tempo|threshold|vo2|hard|max|vigorous|race)\b/.test(txt);
    const isLow = !isHigh && ((rpe > 0 && rpe <= 3) || (load > 0 && load < 30) || /\b(low|easy|walk|yoga|stretch|mobility|recovery)\b/.test(txt));
    const level = isHigh ? 'High' : isLow ? 'Low' : 'Med';
    return {
      lvl: level,
      key: isHigh ? 'hi_evening_training' : 'late_workout',
      name: isHigh ? 'High-Intensity Evening Training' : 'Late Workout',
      load
    };
  };

  const applyPreset = (key) => {
    const p = byKey[key] || PRESETS[0];
    selKey.val = p.key;
    offH.val = p.off_h;
    lvl.val = p.lvl;
    qty.val = p.qty;
    unit.val = p.unit;
  };

  const querySleepLogs = async () => {
    try {
      return (await db.query('SELECT * FROM sleep_logs ORDER BY ts DESC LIMIT 60')) || [];
    } catch {
      try { return (await db.query('SELECT * FROM sleep_logs LIMIT 60')) || []; } catch { return []; }
    }
  };

  const queryTrainingEvents = async () => {
    try {
      return (await db.query('SELECT * FROM training_load_events ORDER BY ts DESC LIMIT 100')) || [];
    } catch {
      try { return (await db.query('SELECT * FROM training_load_events LIMIT 100')) || []; } catch { return []; }
    }
  };

  const syncLateWorkouts = async (sleepRows, existingFactors) => {
    const events = await queryTrainingEvents();
    if (!events.length) return false;

    const sleepMeta = sleepRows
      .map(l => ({ row: l, bedTs: extractBedTs(l) }))
      .filter(x => x.bedTs > 0);
    const medBedHr = typicalBedHour(sleepRows);
    const existingBySrc = new Map(
      existingFactors
        .filter(x => x.source === 'training_load_events' && x.source_id)
        .map(x => [String(x.source_id), x])
    );

    let changed = false;
    for (const ev of events) {
      const { endTs, durMin } = workoutEndTs(ev);
      if (!endTs) continue;
      const srcId = String(ev.id ?? ev.event_id ?? `${endTs}_${ev.type || ev.name || 'workout'}`);

      let matched = null;
      let bestDiff = Infinity;
      for (const s of sleepMeta) {
        const diffH = (s.bedTs - endTs) / 3600000;
        if (diffH >= 0 && diffH <= 3 && diffH < bestDiff) {
          bestDiff = diffH;
          matched = { logId: s.row.id || '', bedTs: s.bedTs, day: String(s.row.day || s.row.date || '').slice(0, 10) || localDay(endTs) };
        }
      }

      if (!matched) {
        const estBed = inferredBedTsFor(endTs, medBedHr);
        const diffH = (estBed - endTs) / 3600000;
        const hasLogThatNight = sleepMeta.some(s => Math.abs(s.bedTs - estBed) <= 8 * 3600000);
        if (!hasLogThatNight && diffH >= 0 && diffH <= 3) {
          bestDiff = diffH;
          matched = { logId: '', bedTs: estBed, day: localDay(endTs) };
        }
      }

      if (!matched) continue;

      const cleanOff = normOff(bestDiff);
      const cls = classifyWorkout(ev);
      const qVal = durMin || cls.load || null;
      const qUnit = durMin ? 'min' : (cls.load ? 'load' : '');
      const prev = existingBySrc.get(srcId);

      if (
        prev &&
        prev.log_id === matched.logId &&
        Number(prev.off_h) === cleanOff &&
        prev.lvl === cls.lvl &&
        prev.key === cls.key &&
        prev.day === matched.day &&
        Number(prev.event_ts) === endTs
      ) continue;

      await db.run(
        `INSERT INTO sleep_factors(id,log_id,name,off_h,lvl,ts,key,qty,unit,source,source_id,event_ts,day)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(source,source_id) DO UPDATE SET
           log_id=excluded.log_id,
           name=excluded.name,
           off_h=excluded.off_h,
           lvl=excluded.lvl,
           key=excluded.key,
           qty=excluded.qty,
           unit=excluded.unit,
           event_ts=excluded.event_ts,
           day=excluded.day`,
        [
          crypto.randomUUID(),
          matched.logId,
          cls.name,
          cleanOff,
          cls.lvl,
          endTs,
          cls.key,
          qVal,
          qUnit,
          'training_load_events',
          srcId,
          endTs,
          matched.day
        ],
        id
      );
      changed = true;
    }
    return changed;
  };

  const load = async () => {
    if (disposed) return;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      try {
        const [fRows, sRows] = await Promise.all([
          db.query('SELECT * FROM sleep_factors ORDER BY ts DESC LIMIT 150'),
          querySleepLogs()
        ]);
        if (disposed) return;
        const curFactors = fRows || [];
        logs.val = sRows || [];
        factors.val = curFactors;

        const updated = await syncLateWorkouts(logs.val, curFactors);
        if (updated && !disposed) {
          factors.val = (await db.query('SELECT * FROM sleep_factors ORDER BY ts DESC LIMIT 150')) || [];
        }
      } finally {
        loadPromise = null;
      }
    })();
    return loadPromise;
  };

  const init = (async () => {
    await db.run(
      `CREATE TABLE IF NOT EXISTS sleep_factors(
        id TEXT PRIMARY KEY,
        log_id TEXT,
        name TEXT,
        off_h REAL,
        lvl TEXT,
        ts INT,
        key TEXT,
        qty REAL,
        unit TEXT,
        source TEXT,
        source_id TEXT,
        event_ts INT,
        day TEXT
      )`,
      [],
      id
    );
    const cols = [
      'key TEXT',
      'qty REAL',
      'unit TEXT',
      'source TEXT',
      'source_id TEXT',
      'event_ts INT',
      'day TEXT'
    ];
    for (const c of cols) {
      try { await db.run(`ALTER TABLE sleep_factors ADD COLUMN ${c}`, [], id); } catch {}
    }
    try { await db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_sleep_factors_src ON sleep_factors(source, source_id)', [], id); } catch {}
    try { await db.run('CREATE INDEX IF NOT EXISTS idx_sleep_factors_day ON sleep_factors(day, off_h)', [], id); } catch {}
    await load();
  })();

  const add = async () => {
    await init;
    const preset = byKey[selKey.val] || PRESETS[0];
    const name = (preset.key === 'custom' ? customName.val : preset.name).trim();
    if (!name) return;

    const now = Date.now();
    const cleanOff = normOff(offH.val);
    const numQty = Number(qty.val);
    const cleanQty = Number.isFinite(numQty) && numQty > 0 ? Math.round(numQty * 100) / 100 : null;
    const latest = logs.val[0];
    const latestBed = extractBedTs(latest);
    const linkLatest = latest && (!latestBed || Math.abs(now - latestBed) <= 18 * 3600000);
    const logId = linkLatest ? (latest.id || '') : (latest?.id || '');
    const bedAnchor = linkLatest && latestBed ? latestBed : inferredBedTsFor(now, typicalBedHour(logs.val));
    const eventTs = Math.round(bedAnchor + cleanOff * 3600000);
    const day = (linkLatest && String(latest?.day || latest?.date || '').slice(0, 10)) || localDay(now);

    await db.run(
      `INSERT OR IGNORE INTO sleep_factors(id,log_id,name,off_h,lvl,ts,key,qty,unit,source,source_id,event_ts,day)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        crypto.randomUUID(),
        logId,
        name,
        cleanOff,
        lvl.val,
        now,
        preset.key,
        cleanQty,
        (unit.val || '').trim(),
        'manual',
        null,
        eventTs,
        day
      ],
      id
    );
    customName.val = '';
    await load();
  };

  const off = on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load());

  const view = () => div({ style: 'border:1px solid var(--bd);border-radius:8px;padding:8px' },
    div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap' },
      b('Pre-Sleep Factors & Correlations'),
      () => {
        const autoCount = factors.val.filter(x => x.source === 'training_load_events').length;
        return autoCount
          ? small({ style: 'opacity:0.8;font-size:11px' }, `⚡ ${autoCount} late workout${autoCount === 1 ? '' : 's'} auto-tagged`)
          : small({ style: 'opacity:0.65;font-size:11px' }, 'Offsets stored as hrs before bed');
      }
    ),
    div({ style: 'display:flex;gap:4px;flex-wrap:wrap;margin:6px 0' },
      ...PRESETS.slice(0, 5).map(p =>
        button({
          onclick: () => applyPreset(p.key),
          style: () => `font-size:11px;padding:2px 7px;border-radius:12px;border:1px solid var(--bd);cursor:pointer;${selKey.val === p.key ? 'font-weight:700;opacity:1' : 'opacity:0.75'}`
        }, p.short)
      )
    ),
    div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:6px 0' },
      select({
        value: selKey,
        onchange: e => applyPreset(e.target.value)
      }, ...PRESETS.map(p => option({ value: p.key, selected: () => selKey.val === p.key }, p.name))),
      () => selKey.val === 'custom'
        ? input({ placeholder: 'Custom factor', value: customName, style: 'width:110px', oninput: e => customName.val = e.target.value })
        : span(),
      input({
        type: 'number',
        step: 0.5,
        max: 0,
        title: 'Hours before bedtime (negative offset)',
        value: offH,
        style: 'width:64px',
        oninput: e => offH.val = e.target.value
      }),
      small({ style: 'opacity:0.7;font-size:11px' }, 'h'),
      input({
        type: 'number',
        step: 0.5,
        min: 0,
        placeholder: 'Qty',
        value: qty,
        style: 'width:58px',
        oninput: e => qty.val = e.target.value
      }),
      () => unit.val ? small({ style: 'opacity:0.7;font-size:11px' }, unit.val) : span(),
      select({
        value: lvl,
        onchange: e => lvl.val = e.target.value
      }, ...['Low', 'Med', 'High'].map(x => option({ value: x, selected: () => lvl.val === x }, x))),
      button({ onclick: add }, '+Factor')
    ),
    () => {
      const by = {};
      factors.val.forEach(x => {
        const q = logs.val.find(l => l.id && l.id === x.log_id)?.qual;
        const entry = (by[x.name] ||= { q: [], last: x, auto: false });
        if (q != null) entry.q.push(Number(q));
        if (x.source === 'training_load_events') entry.auto = true;
      });
      return div(
        ...Object.entries(by).slice(0, 8).map(([k, o]) => {
          const v = o.q.filter(Number.isFinite);
          const qStr = o.last.qty ? ` ${o.last.qty}${o.last.unit ? o.last.unit : ''}` : '';
          return span(
            { style: 'display:inline-block;border:1px solid var(--bd);border-radius:12px;padding:2px 8px;margin:2px;font-size:12px' },
            `${o.auto ? '⚡ ' : ''}${k} (${o.last.off_h}h${qStr} ${o.last.lvl})${v.length ? ` · Q ${(v.reduce((a, c) => a + c, 0) / v.length).toFixed(1)}` : ''}`
          );
        })
      );
    }
  );

  return {
    id,
    view,
    dispose: () => { disposed = true; off?.(); },
    command: {
      label: 'Sleep Factors',
      group: 'Lifestyle',
      keywords: ['caffeine', 'alcohol', 'meal', 'training', 'screen', 'factors'],
      run: () => navigate(id)
    }
  };
};
