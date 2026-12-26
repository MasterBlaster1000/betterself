/**
 * @fileoverview Searchable 1,000-exercise library and quick routine builder with favorite filtering and one-tap set insertion.
 * Reads state.athleteConstraints to flag contraindicated exercises, suggest safe swaps inline, and normalize muscle keys.
 */
export default ({ van, tags, db, state, emit, on, toast }) => {
  const { div, section, input, button, small, strong, span } = tags;
  const S = van.state;
  const exDb = S([]);
  const q = S('');
  const favOnly = S(false);
  const hideFlagged = S(false);
  let disposed = false;

  const MUSCLE_NORM = {
    chest: 'chest',
    pectorals: 'chest',
    shoulders: 'front_delts',
    'front delts': 'front_delts',
    'anterior delts': 'front_delts',
    triceps: 'triceps',
    back: 'upper_back',
    'upper back': 'upper_back',
    lats: 'lats',
    latissimus: 'lats',
    biceps: 'biceps',
    forearms: 'forearms',
    quads: 'quads',
    quadriceps: 'quads',
    glutes: 'glutes',
    hamstrings: 'hamstrings',
    abs: 'core',
    core: 'core',
    obliques: 'obliques',
    extension: 'triceps'
  };

  const JOINT_MUSCLE_MAP = {
    shoulder: ['chest', 'front_delts', 'triceps', 'lats', 'upper_back'],
    rotator: ['chest', 'front_delts', 'triceps', 'upper_back'],
    elbow: ['biceps', 'triceps', 'forearms', 'chest', 'lats'],
    wrist: ['forearms', 'biceps', 'triceps', 'chest'],
    knee: ['quads', 'glutes', 'hamstrings'],
    hip: ['glutes', 'hamstrings', 'quads', 'core'],
    back: ['upper_back', 'lats', 'hamstrings', 'glutes', 'core'],
    spine: ['upper_back', 'lats', 'hamstrings', 'glutes', 'core'],
    lumbar: ['hamstrings', 'glutes', 'core', 'obliques'],
    neck: ['front_delts', 'upper_back', 'core']
  };

  const normMuscle = (raw) => {
    if (!raw) return 'core';
    const k = String(raw).trim().toLowerCase().replace(/[_-]+/g, ' ');
    return MUSCLE_NORM[k] || k.replace(/\s+/g, '_');
  };

  const toList = (val) => {
    if (!val) return [];
    if (Array.isArray(val)) return val.map(v => String(v).trim().toLowerCase()).filter(Boolean);
    if (val instanceof Set) return [...val].map(v => String(v).trim().toLowerCase()).filter(Boolean);
    if (typeof val === 'string') return val.split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
    return [];
  };

  const readConstraints = () => {
    const c = state?.athleteConstraints || state?.kineProfile?.constraints || {};
    const equipAllow = new Set(toList(c.equipment ?? c.availableEquipment ?? c.equip));
    const equipBlock = new Set(toList(c.excludedEquipment ?? c.blockedEquipment));
    const injuredRaw = [
      ...toList(c.injuries),
      ...toList(c.injuredJoints),
      ...toList(c.injuredMuscles),
      ...toList(c.joints),
      ...toList(c.muscles)
    ];
    const blockedMuscles = new Set();
    const blockedJoints = new Set();
    for (const item of injuredRaw) {
      blockedMuscles.add(normMuscle(item));
      for (const [joint, muscles] of Object.entries(JOINT_MUSCLE_MAP)) {
        if (item.includes(joint)) {
          blockedJoints.add(joint);
          muscles.forEach(m => blockedMuscles.add(m));
        }
      }
    }
    return { equipAllow, equipBlock, blockedMuscles, blockedJoints };
  };

  const PATS = 'Horizontal Push|Chest|Triceps|Bench Press;Vertical Push|Shoulders|Triceps|OHP;Horizontal Pull|Back|Biceps|Row;Vertical Pull|Lats|Biceps|Pulldown;Squat|Quads|Glutes|Squat;Hinge|Hamstrings|Glutes|Deadlift;Lunge|Glutes|Quads|Split Squat;Core|Abs|Obliques|Crunch;Elbow Flex|Biceps|Forearms|Curl;Elbow Ext|Triceps|Shoulders|Extension'
    .split(';').map(r => r.split('|'));
  const EQS = 'Barbell,Dumbbell,Kettlebell,Cable,Machine,Smith,Band,Bodyweight,Trap Bar,EZ Bar'.split(',');
  const VARS = 'Standard,Incline,Decline,Pause,Tempo,Single-Arm,Wide-Grip,Close-Grip,Deficit,Isometric'.split(',');

  const normalizeRecord = (rec) => {
    const primary = normMuscle(rec.primary ?? rec.pri);
    const secondary = normMuscle(rec.secondary ?? rec.sec);
    let parsedMeta = {};
    if (rec.meta && typeof rec.meta === 'string') {
      try { parsedMeta = JSON.parse(rec.meta) || {}; } catch {}
    } else if (rec.meta && typeof rec.meta === 'object') {
      parsedMeta = rec.meta;
    }
    const recordId = rec.id || `ex_${crypto.randomUUID()}`;
    return {
      ...rec,
      id: recordId,
      primary,
      secondary,
      pri: primary,
      sec: secondary,
      fav: rec.fav ? 1 : 0,
      custom: rec.custom ? 1 : 0,
      meta: JSON.stringify({ ...parsedMeta, primary, secondary, muscles: [primary, secondary].filter(Boolean) })
    };
  };

  const CAT = PATS.flatMap(([pat, pri, sec, b], p) =>
    EQS.flatMap((eq, e) =>
      VARS.map((vr, v) => normalizeRecord({
        id: `c${p * 100 + e * 10 + v}`,
        name: `${vr === 'Standard' ? '' : vr + ' '}${eq} ${b}`,
        pat,
        pri,
        sec,
        eq,
        diff: ['novice', 'inter', 'adv'][(p + e + v) % 3],
        cat: pat,
        unit: '',
        fav: 0,
        custom: 0,
        meta: ''
      }))
    )
  );

  const exMap = () => {
    const m = new Map(CAT.map(e => [e.id, e]));
    exDb.val.forEach(e => {
      const base = m.get(e.id) || {};
      m.set(e.id, normalizeRecord({ ...base, ...e }));
    });
    return m;
  };

  const evaluateExercise = (ex, constraints, catalogValues) => {
    const eqLower = String(ex.eq || '').toLowerCase();
    const reasons = [];
    if (constraints.equipBlock.has(eqLower)) reasons.push(`eq:${ex.eq}`);
    if (constraints.equipAllow.size > 0 && !constraints.equipAllow.has(eqLower) && eqLower !== 'bodyweight') {
      reasons.push(`unavailable:${ex.eq}`);
    }
    if (constraints.blockedMuscles.has(ex.primary)) reasons.push(`primary:${ex.primary}`);
    if (constraints.blockedMuscles.has(ex.secondary)) reasons.push(`secondary:${ex.secondary}`);

    if (!reasons.length) return { flagged: false, reasons: [], swap: null };

    const swap = catalogValues.find((cand) => {
      if (cand.id === ex.id || cand.pat !== ex.pat) return false;
      const candEq = String(cand.eq || '').toLowerCase();
      if (constraints.equipBlock.has(candEq)) return false;
      if (constraints.equipAllow.size > 0 && !constraints.equipAllow.has(candEq) && candEq !== 'bodyweight') return false;
      if (constraints.blockedMuscles.has(cand.primary)) return false;
      return true;
    }) || null;

    return { flagged: true, reasons, swap };
  };

  const load = async () => {
    if (disposed) return;
    const rows = (await db.query('SELECT * FROM str_ex')) || [];
    if (!disposed) exDb.val = rows.map(normalizeRecord);
  };

  const upsertExerciseIdempotent = async (e, overrides = {}) => {
    const norm = normalizeRecord({ ...e, ...overrides, id: e.id || `ex_${crypto.randomUUID()}` });
    await db.run(
      `INSERT INTO str_ex(id,name,cat,pri,sec,pat,eq,diff,unit,fav,custom,meta)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         name=excluded.name,
         cat=excluded.cat,
         pri=excluded.pri,
         sec=excluded.sec,
         pat=excluded.pat,
         eq=excluded.eq,
         diff=excluded.diff,
         unit=excluded.unit,
         fav=excluded.fav,
         custom=excluded.custom,
         meta=excluded.meta`,
      [norm.id, norm.name, norm.cat || norm.pat, norm.primary, norm.secondary, norm.pat, norm.eq, norm.diff || 'inter', norm.unit || '', norm.fav, norm.custom, norm.meta],
      'str:ex'
    );
    await load();
  };

  const fav = async (e) => {
    await upsertExerciseIdempotent(e, { fav: e.fav ? 0 : 1 });
  };

  const buildTop = () => {
    const map = exMap();
    const all = [...map.values()];
    const constraints = readConstraints();
    const f = all.filter(e => e.fav).slice(0, 5);
    const seedIds = f.length ? f.map(e => e.id) : ['c0', 'c200', 'c400', 'c500', 'c100'];
    const ids = seedIds.map((id) => {
      const ex = map.get(id);
      if (!ex) return id;
      const ev = evaluateExercise(ex, constraints, all);
      return ev.flagged && ev.swap ? ev.swap.id : ex.id;
    });
    ids.forEach(ex => { for (let i = 0; i < 3; i++) emit('str:add', { ex }); });
    toast?.(`Built routine (${ids.length})`);
  };

  const off = [
    on('db:changed', load),
    on('str:filter', ({ detail: d }) => d?.muscle && (q.val = d.muscle))
  ];

  db.run(
    'CREATE TABLE IF NOT EXISTS str_ex(id TEXT PRIMARY KEY,name TEXT,cat TEXT,pri TEXT,sec TEXT,pat TEXT,eq TEXT,diff TEXT,unit TEXT,fav INT,custom INT,meta TEXT)',
    [],
    'str:ex'
  ).then(load).catch(() => {});

  const view = () => section(
    div(
      input({ placeholder: 'Search 1,000 exercises...', value: q, oninput: e => q.val = e.target.value }),
      button({ onclick: () => favOnly.val = !favOnly.val }, () => favOnly.val ? '★ Favs' : '☆ All'),
      button({ onclick: () => hideFlagged.val = !hideFlagged.val }, () => hideFlagged.val ? '⚠ Hidden' : '⚠ All'),
      button({ onclick: buildTop }, 'Build Top')
    ),
    () => {
      const t = q.val.trim().toLowerCase();
      const map = exMap();
      const all = [...map.values()];
      const constraints = readConstraints();
      const list = all.filter((e) => {
        if (favOnly.val && !e.fav) return false;
        const ev = evaluateExercise(e, constraints, all);
        if (hideFlagged.val && ev.flagged) return false;
        if (!t) return true;
        return `${e.name} ${e.primary} ${e.secondary} ${e.pat} ${e.eq}`.toLowerCase().includes(t);
      });

      return div(
        small(`${Math.min(30, list.length)}/${list.length}`),
        ...list.slice(0, 30).map((e) => {
          const ev = evaluateExercise(e, constraints, all);
          return div(
            strong(e.name),
            small(` ${e.primary}/${e.secondary} · ${e.eq} `),
            ev.flagged ? span(` [⚠ ${ev.reasons.join(', ')}] `) : null,
            ev.flagged && ev.swap
              ? button({
                  onclick: () => { emit('str:add', { ex: ev.swap.id }); toast?.(`Swap → +${ev.swap.name}`); }
                }, `Swap: ${ev.swap.name}`)
              : null,
            button({ onclick: () => fav(e) }, e.fav ? '★' : '☆'),
            button({ onclick: () => { emit('str:add', { ex: e.id }); toast?.(`+${e.name}`); } }, '+Add')
          );
        })
      );
    }
  );

  return {
    id: 'strength-catalog',
    dispose: () => {
      disposed = true;
      off.forEach(f => f?.());
      off.length = 0;
    },
    tab: { id: 'strength-catalog', label: 'Catalog', icon: '📚', order: 5, view }
  };
};
