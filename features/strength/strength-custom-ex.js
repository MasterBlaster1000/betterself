/**
 * @fileoverview Custom exercise manager that creates user-defined movements and toggles per-exercise weight units.
 * It initializes and writes custom records to SQLite str_ex and optionally broadcasts community submissions over mesh.publish using state.phoneId.
 * Running independently of the main catalog sibling, it stays synchronized solely via db:changed listeners and null-safe state.strUnit fallbacks.
 */
export default ({ van, tags, db, mesh, state, on, toast }) => {
  const { div, section, input, select, option, label, button, strong, small } = tags;
  const S = van.state;
  const uid = () => crypto.randomUUID();
  const list = S([]);
  const errMsg = S('');
  const cohortOptIn = S(false);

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

  const cx = {
    name: '',
    pri: '',
    sec: '',
    pat: 'Horizontal Push',
    eq: 'Barbell',
    cat: 'Custom',
  };

  let disposed = false;

  const load = async () => {
    if (disposed) return;
    const rows = await db.query('SELECT * FROM str_ex WHERE custom=1');
    if (!disposed) list.val = rows || [];
  };

  const canBroadcastCohort = () => {
    const flag = state?.cohortOptIn?.val ?? state?.communityOptIn?.val ?? cohortOptIn.val;
    return Boolean(flag);
  };

  const save = async (pub = false) => {
    if (disposed) return;
    const name = cx.name.trim();
    const pri = cx.pri.trim();

    if (!name) {
      errMsg.val = 'Exercise name is required.';
      toast?.('Enter an exercise name');
      return;
    }
    if (!pri || !MUSCLE_GROUPS.includes(pri)) {
      errMsg.val = 'Select a primary muscle group before saving.';
      toast?.('Primary muscle group required');
      return;
    }
    if (pub && !canBroadcastCohort()) {
      errMsg.val = 'Enable cohort/community opt-in before broadcasting.';
      toast?.('Cohort opt-in required for community submit');
      return;
    }

    errMsg.val = '';
    const id = uid();
    const unit = state?.strUnit?.val || 'kg';
    const meta = JSON.stringify({
      primaryMuscle: pri,
      secondaryMuscle: cx.sec.trim(),
      recoverySource: 'custom-ex',
      overloadEligible: true,
    });

    await db.run(
      `INSERT INTO str_ex (id, name, cat, pri, sec, pat, eq, diff, unit, fav, custom, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      [id, name, cx.cat.trim() || cx.pat, pri, cx.sec.trim(), cx.pat, cx.eq, 'inter', unit, 0, 1, meta],
      'str:ex'
    );

    if (pub) {
      const author = state?.phoneId?.val || '';
      mesh?.publish?.({
        id: uid(),
        scope: 'strength:catalog',
        kind: 'ex.submit',
        author,
        ref: id,
        payload: JSON.stringify({ ...cx, id, pri, name, cohortOptIn: true }),
        ts: Date.now(),
      });
      toast?.('Submitted to community');
    } else {
      toast?.('Saved custom exercise');
    }

    await load();
  };

  const flipU = async (e) => {
    if (disposed) return;
    const nextUnit = e.unit === 'lb' ? 'kg' : 'lb';
    await db.run(
      `INSERT INTO str_ex (id, name, cat, pri, sec, pat, eq, diff, unit, fav, custom, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET unit = excluded.unit`,
      [e.id, e.name, e.cat, e.pri, e.sec, e.pat, e.eq, e.diff || 'inter', nextUnit, e.fav ?? 0, 1, e.meta || ''],
      'str:ex'
    );
    await load();
  };

  const off = [on('db:changed', load)];

  db.run(
    'CREATE TABLE IF NOT EXISTS str_ex(id TEXT PRIMARY KEY,name TEXT,cat TEXT,pri TEXT,sec TEXT,pat TEXT,eq TEXT,diff TEXT,unit TEXT,fav INT,custom INT,meta TEXT)',
    [],
    'str:ex'
  )
    .then(load)
    .catch(() => {});

  const fld = (k, ph) =>
    input({
      placeholder: ph,
      value: cx[k],
      oninput: (e) => {
        cx[k] = e.target.value;
      },
    });

  const priSelect = () =>
    select(
      {
        'aria-label': 'Primary muscle group',
        onchange: (e) => {
          cx.pri = e.target.value;
          if (errMsg.val) errMsg.val = '';
        },
      },
      option({ value: '', selected: cx.pri === '', disabled: true }, 'Select primary muscle (required)'),
      ...MUSCLE_GROUPS.map((m) => option({ value: m, selected: cx.pri === m }, m))
    );

  const cohortToggle = () =>
    label(
      input({
        type: 'checkbox',
        checked: () => Boolean(state?.cohortOptIn?.val ?? state?.communityOptIn?.val ?? cohortOptIn.val),
        onchange: (e) => {
          const checked = Boolean(e.target.checked);
          cohortOptIn.val = checked;
          if (state?.cohortOptIn && 'val' in state.cohortOptIn) state.cohortOptIn.val = checked;
          if (state?.communityOptIn && 'val' in state.communityOptIn) state.communityOptIn.val = checked;
          if (checked && errMsg.val) errMsg.val = '';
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
      () => (errMsg.val ? div(small(errMsg.val)) : null),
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
          ...list.val.map((e) =>
            div(
              strong(e.name),
              small(` ${e.pri} · ${e.eq} `),
              button({ onclick: () => flipU(e) }, e.unit || state?.strUnit?.val || 'kg')
            )
          )
        )
    );

  return {
    id: 'strength-custom-ex',
    view,
    dispose: () => {
      disposed = true;
      off.forEach((f) => f?.());
      off.length = 0;
      list.val = [];
      errMsg.val = '';
    },
  };
};
