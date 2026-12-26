/**
 * @fileoverview Custom exercise manager that creates user-defined movements and toggles per-exercise weight units.
 * Requires canonical primary muscle group selection so custom lifts feed recovery-decay.js and strength-overload.js accurately.
 * Writes idempotent custom records to SQLite str_ex and gates mesh.publish community broadcasts behind explicit cohort/community opt-in.
 */
export default ({ van, tags, db, mesh, state, on, toast }) => {
  const { div, section, input, select, option, label, button, strong, small } = tags;
  const S = van.state;
  const uid = () => crypto.randomUUID();

  const MUSCLE_GROUPS = [
    'Chest',
    'Back',
    'Shoulders',
    'Quads',
    'Hamstrings',
    'Glutes',
    'Biceps',
    'Triceps',
    'Calves',
    'Core',
  ];

  const MUSCLE_DEFAULT_PAT = {
    Chest: 'Horizontal Push',
    Back: 'Horizontal Pull',
    Shoulders: 'Vertical Push',
    Quads: 'Squat',
    Hamstrings: 'Hinge',
    Glutes: 'Hinge',
    Biceps: 'Isolation',
    Triceps: 'Isolation',
    Calves: 'Isolation',
    Core: 'Core',
  };

  const MUSCLE_LOOKUP = Object.fromEntries(MUSCLE_GROUPS.map((m) => [m.toLowerCase(), m]));

  const list = S([]);
  const errMsg = S('');
  const cohortOptIn = S(false);

  const form = {
    name: S(''),
    pri: S(''),
    sec: S(''),
    pat: S('Horizontal Push'),
    eq: S('Barbell'),
    cat: S('Custom'),
  };

  const inputRefs = {};
  let priSelectEl = null;
  let patDirty = false;
  let disposed = false;

  const isStateObj = (x) => Boolean(x) && typeof x === 'object' && 'val' in x;
  const readSlot = (slot) => (isStateObj(slot) ? slot.val : slot);
  const isExplicitOptIn = (v) => v === true || v === 1;

  const readStrUnit = () => {
    const u = readSlot(state?.strUnit);
    return u === 'lb' ? 'lb' : 'kg';
  };

  const readPhoneId = () => {
    const p = readSlot(state?.phoneId);
    return typeof p === 'string' ? p : '';
  };

  const canBroadcastCohort = () => {
    const local = isExplicitOptIn(cohortOptIn.val);
    const rawCohort = readSlot(state?.cohortOptIn);
    const rawCommunity = readSlot(state?.communityOptIn);
    const hasCohort = rawCohort !== undefined && rawCohort !== null;
    const hasCommunity = rawCommunity !== undefined && rawCommunity !== null;
    if (hasCohort || hasCommunity) {
      return isExplicitOptIn(rawCohort) || isExplicitOptIn(rawCommunity);
    }
    return local;
  };

  const setBroadcastCohort = (next) => {
    const checked = Boolean(next);
    if (state && typeof state === 'object') {
      if (isStateObj(state.cohortOptIn)) {
        state.cohortOptIn.val = checked;
      } else if ('cohortOptIn' in state && state.cohortOptIn !== undefined) {
        state.cohortOptIn = checked;
      }
      if (isStateObj(state.communityOptIn)) {
        state.communityOptIn.val = checked;
      } else if ('communityOptIn' in state && state.communityOptIn !== undefined) {
        state.communityOptIn = checked;
      }
    }
    cohortOptIn.val = checked;
    if (checked && errMsg.val) errMsg.val = '';
  };

  const normalizeSecondary = (rawSec, priVal) => {
    if (typeof rawSec !== 'string' || !rawSec.trim()) {
      return { text: '', canonical: [] };
    }
    const priLower = (priVal || '').toLowerCase();
    const seen = new Set();
    const tokens = [];
    const canonical = [];

    for (const part of rawSec.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (lower === priLower || seen.has(lower)) continue;
      seen.add(lower);
      const matched = MUSCLE_LOOKUP[lower];
      if (matched) {
        tokens.push(matched);
        canonical.push(matched);
      } else {
        tokens.push(trimmed);
      }
    }

    return {
      text: tokens.join(', '),
      canonical,
    };
  };

  const buildMeta = ({ priVal, secInfo, patVal, eqVal, prevMeta }) =>
    JSON.stringify({
      ...(prevMeta && typeof prevMeta === 'object' ? prevMeta : {}),
      primaryMuscle: priVal,
      secondaryMuscle: secInfo.text,
      secondaryMuscles: secInfo.canonical,
      movementPattern: patVal,
      equipment: eqVal,
      isCompound: !['Isolation', 'Core'].includes(patVal),
      recoveryWeight: 1,
      secondaryRecoveryWeight: secInfo.canonical.length ? 0.5 : 0,
      recoverySource: 'custom-ex',
      overloadEligible: true,
    });

  const resetForm = () => {
    form.name.val = '';
    form.pri.val = '';
    form.sec.val = '';
    form.pat.val = 'Horizontal Push';
    patDirty = false;
    if (inputRefs.name) inputRefs.name.value = '';
    if (inputRefs.sec) inputRefs.sec.value = '';
    if (inputRefs.pat) inputRefs.pat.value = 'Horizontal Push';
    if (priSelectEl) priSelectEl.value = '';
  };

  const load = async () => {
    if (disposed) return;
    try {
      const rows = await db.query('SELECT * FROM str_ex WHERE custom=1');
      if (!disposed) list.val = rows || [];
    } catch {
      if (!disposed) list.val = [];
    }
  };

  const save = async (pub = false) => {
    if (disposed) return;
    const nameVal = form.name.val.trim();
    const priVal = form.pri.val.trim();

    if (!nameVal) {
      errMsg.val = 'Exercise name is required.';
      toast?.('Enter an exercise name');
      inputRefs.name?.focus?.();
      return;
    }
    if (!priVal || !MUSCLE_GROUPS.includes(priVal)) {
      errMsg.val = 'Select a primary muscle group before saving.';
      toast?.('Primary muscle group required');
      priSelectEl?.focus?.();
      return;
    }
    if (pub && !canBroadcastCohort()) {
      errMsg.val = 'Enable cohort/community opt-in before broadcasting.';
      toast?.('Cohort opt-in required for community submit');
      return;
    }

    errMsg.val = '';
    const existing = list.val.find(
      (r) => typeof r?.name === 'string' && r.name.trim().toLowerCase() === nameVal.toLowerCase()
    );
    const id = existing?.id || uid();
    const patVal = form.pat.val.trim() || MUSCLE_DEFAULT_PAT[priVal] || 'Isolation';
    const eqVal = form.eq.val.trim() || 'Barbell';
    const catVal = form.cat.val.trim() || priVal;
    const secInfo = normalizeSecondary(form.sec.val, priVal);
    const unit = existing?.unit || readStrUnit();
    const fav = existing?.fav ?? 0;
    const meta = buildMeta({ priVal, secInfo, patVal, eqVal });

    await db.run(
      `INSERT INTO str_ex (id, name, cat, pri, sec, pat, eq, diff, unit, fav, custom, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         cat = excluded.cat,
         pri = excluded.pri,
         sec = excluded.sec,
         pat = excluded.pat,
         eq = excluded.eq,
         unit = excluded.unit,
         custom = 1,
         meta = excluded.meta`,
      [id, nameVal, catVal, priVal, secInfo.text, patVal, eqVal, 'inter', unit, fav, 1, meta],
      'str:ex'
    );

    if (disposed) return;

    if (pub) {
      if (canBroadcastCohort()) {
        mesh?.publish?.({
          id: uid(),
          scope: 'strength:catalog',
          kind: 'ex.submit',
          author: readPhoneId(),
          ref: id,
          payload: JSON.stringify({
            id,
            name: nameVal,
            cat: catVal,
            pri: priVal,
            sec: secInfo.text,
            pat: patVal,
            eq: eqVal,
            unit,
            cohortOptIn: true,
          }),
          ts: Date.now(),
        });
        toast?.('Submitted to community');
      } else {
        toast?.('Saved custom exercise (broadcast skipped: opt-in off)');
      }
    } else {
      toast?.('Saved custom exercise');
    }

    resetForm();
    await load();
  };

  const flipU = async (e) => {
    if (disposed) return;
    const curUnit = e.unit || readStrUnit();
    const nextUnit = curUnit === 'lb' ? 'kg' : 'lb';
    await db.run(
      `INSERT INTO str_ex (id, name, cat, pri, sec, pat, eq, diff, unit, fav, custom, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET unit = excluded.unit`,
      [e.id, e.name, e.cat, e.pri, e.sec, e.pat, e.eq, e.diff || 'inter', nextUnit, e.fav ?? 0, 1, e.meta || ''],
      'str:ex'
    );
    if (!disposed) await load();
  };

  const assignPri = async (e, nextPri) => {
    if (disposed || !MUSCLE_GROUPS.includes(nextPri)) return;
    const patVal = (typeof e.pat === 'string' && e.pat.trim()) || MUSCLE_DEFAULT_PAT[nextPri] || 'Isolation';
    const eqVal = (typeof e.eq === 'string' && e.eq.trim()) || 'Barbell';
    const catVal = (typeof e.cat === 'string' && e.cat.trim()) || 'Custom';
    const secInfo = normalizeSecondary(e.sec || '', nextPri);
    let prevMeta = null;
    if (typeof e.meta === 'string' && e.meta.trim()) {
      try {
        prevMeta = JSON.parse(e.meta);
      } catch {
        prevMeta = null;
      }
    }
    const meta = buildMeta({ priVal: nextPri, secInfo, patVal, eqVal, prevMeta });

    await db.run(
      `INSERT INTO str_ex (id, name, cat, pri, sec, pat, eq, diff, unit, fav, custom, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         cat = excluded.cat,
         pri = excluded.pri,
         sec = excluded.sec,
         pat = excluded.pat,
         eq = excluded.eq,
         meta = excluded.meta`,
      [
        e.id,
        e.name,
        catVal,
        nextPri,
        secInfo.text,
        patVal,
        eqVal,
        e.diff || 'inter',
        e.unit || readStrUnit(),
        e.fav ?? 0,
        1,
        meta,
      ],
      'str:ex'
    );

    if (!disposed) {
      toast?.(`Assigned ${nextPri} to ${e.name}`);
      await load();
    }
  };

  const off = [on('db:changed', load)];

  db.run(
    'CREATE TABLE IF NOT EXISTS str_ex(id TEXT PRIMARY KEY,name TEXT,cat TEXT,pri TEXT,sec TEXT,pat TEXT,eq TEXT,diff TEXT,unit TEXT,fav INT,custom INT,meta TEXT)',
    [],
    'str:ex'
  )
    .then(load)
    .catch(() => {});

  const fld = (key, ph) => {
    const el = input({
      placeholder: ph,
      'aria-label': ph,
      value: form[key].val,
      oninput: (e) => {
        const val = e.target.value;
        form[key].val = val;
        if (key === 'pat') patDirty = Boolean(val.trim());
        if (key === 'name' && errMsg.val) errMsg.val = '';
      },
    });
    inputRefs[key] = el;
    return el;
  };

  const priSelect = () => {
    const el = select(
      {
        'aria-label': 'Primary muscle group',
        required: true,
        onchange: (e) => {
          const val = e.target.value;
          form.pri.val = val;
          if (val && !patDirty && MUSCLE_DEFAULT_PAT[val]) {
            form.pat.val = MUSCLE_DEFAULT_PAT[val];
            if (inputRefs.pat) inputRefs.pat.value = MUSCLE_DEFAULT_PAT[val];
          }
          if (errMsg.val) errMsg.val = '';
        },
      },
      option(
        {
          value: '',
          disabled: true,
          selected: () => form.pri.val === '',
        },
        'Select primary muscle (required)'
      ),
      ...MUSCLE_GROUPS.map((m) =>
        option(
          {
            value: m,
            selected: () => form.pri.val === m,
          },
          m
        )
      )
    );
    priSelectEl = el;
    return el;
  };

  const cohortToggle = () =>
    label(
      input({
        type: 'checkbox',
        'aria-label': 'Opt in to cohort/community mesh broadcast',
        checked: () => canBroadcastCohort(),
        onchange: (e) => {
          setBroadcastCohort(Boolean(e.target.checked));
        },
      }),
      ' Opt in to cohort/community mesh broadcast'
    );

  const view = () =>
    section(
      div(
        fld('name', 'Name'),
        priSelect(),
        fld('sec', 'Secondary'),
        fld('pat', 'Pattern'),
        fld('eq', 'Equipment'),
        fld('cat', 'Group')
      ),
      div(cohortToggle()),
      () => (errMsg.val ? div({ role: 'alert' }, small(errMsg.val)) : ''),
      div(
        button({ onclick: () => save(false) }, 'Save Private'),
        button(
          {
            disabled: () => !canBroadcastCohort(),
            onclick: () => save(true),
          },
          'Submit Community'
        )
      ),
      () =>
        div(
          ...list.val.map((e) => {
            const hasValidPri = MUSCLE_GROUPS.includes(e.pri);
            return div(
              strong(e.name),
              hasValidPri
                ? small(` ${e.pri} · ${e.eq || 'Custom'} `)
                : select(
                    {
                      'aria-label': `Assign primary muscle for ${e.name}`,
                      onchange: (ev) => assignPri(e, ev.target.value),
                    },
                    option({ value: '', selected: true, disabled: true }, 'Assign primary muscle'),
                    ...MUSCLE_GROUPS.map((m) => option({ value: m }, m))
                  ),
              button({ onclick: () => flipU(e) }, e.unit || readStrUnit())
            );
          })
        )
    );

  return {
    id: 'strength-custom-ex',
    view,
    dispose: () => {
      disposed = true;
      off.forEach((f) => f?.());
      off.length = 0;
      priSelectEl = null;
      Object.keys(inputRefs).forEach((k) => {
        delete inputRefs[k];
      });
      list.val = [];
      errMsg.val = '';
      cohortOptIn.val = false;
      form.name.val = '';
      form.pri.val = '';
      form.sec.val = '';
      form.pat.val = 'Horizontal Push';
      form.eq.val = 'Barbell';
      form.cat.val = 'Custom';
      patDirty = false;
    },
  };
};
