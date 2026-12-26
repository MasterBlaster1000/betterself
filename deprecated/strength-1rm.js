/**
* @fileoverview One-rep max estimator, relative strength / DOTS / Wilks scorer, and PR sparkline view using Epley, Brzycki, and Lombardi formulas clamped to 1-12 reps.
* It reads completed working sets from str_log and 7-day median bodyweight from kineBody (with manual override fallback), respects state.strUnit, and registers a Fitness command palette entry.
* On verified new 1RM PRs with opt-in cohort sharing enabled, it records idempotent SQLite proof rows and emits challenge:proof drafts, cleaning up all listeners in dispose().
 */
export default ({ van, tags, db, state, emit, on, toast, navigate, registry }) => {
  const { div, section, input, select, option, label, button, small, strong } = tags;
  const S = van.state;
  const u = state?.strUnit || S('kg');
  const cohort = state?.cohortShare || state?.cohortSharing || S(false);
  const w = S(100), r = S(8), ex = S('c0'), logs = S([]);
  const sex = S('M'), bwAutoKg = S(null), bwOverride = S(''), lastDraft = S(null);
  let sexTouched = false, seeded = false, loading = false, dirty = false, disposed = false;
  const bestByEx = new Map(), seenKeys = new Set();

  const isLb = (unit) => /^(lb|lbs)$/i.test(unit || '');
  const toKg = (val, unit) => {
    const n = +val;
    if (!Number.isFinite(n) || n <= 0) return null;
    return isLb(unit) ? n * 0.45359237 : n;
  };
  const fromKg = (kg, unit) => (kg == null ? null : isLb(unit) ? kg / 0.45359237 : kg);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const median = (arr) => {
    if (!arr.length) return null;
    const s = [...arr].sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const parseTs = (t) => {
    if (t == null) return Date.now();
    if (typeof t === 'number') return t < 1e12 ? t * 1000 : t;
    const n = Number(t);
    if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
    const p = Date.parse(t);
    return Number.isFinite(p) ? p : 0;
  };

  const orm = (wt, rp) => wt > 0 && rp >= 1 && rp <= 12
    ? { e: +(wt * (1 + rp / 30)).toFixed(1), b: +(wt * 36 / (37 - rp)).toFixed(1), l: +(wt * Math.pow(rp, 0.1)).toFixed(1) }
    : null;

  const calcScores = (ormKg, bwKg, sx = 'M') => {
    if (!ormKg || !bwKg || ormKg <= 0 || bwKg <= 0) return null;
    const f = sx === 'F';
    const rel = +(ormKg / bwKg).toFixed(2);
    const dx = clamp(bwKg, 40, f ? 150 : 210);
    const [da, db_, dc, dd, de] = f
      ? [-1.0706e-6, 5.158568e-4, -0.1126655495, 13.6175032, -57.96288]
      : [-1.093e-6, 7.391293e-4, -0.1918759221, 24.0900756, -307.75076];
    const dDen = da * dx ** 4 + db_ * dx ** 3 + dc * dx ** 2 + dd * dx + de;
    const dots = dDen > 0 ? +(ormKg * (500 / dDen)).toFixed(1) : null;
    const wx = clamp(bwKg, 40, 200);
    const [wa, wb, wc, wd, we, wf] = f
      ? [594.31747775582, -27.23842536447, 0.82112226871, -0.00930733913, 4.731582e-5, -9.054e-8]
      : [-216.0475144, 16.2606339, -0.002388645, -0.00113732, 7.01863e-6, -1.291e-8];
    const wDen = wa + wb * wx + wc * wx ** 2 + wd * wx ** 3 + we * wx ** 4 + wf * wx ** 5;
    const wilks = wDen > 0 ? +(ormKg * (500 / wDen)).toFixed(1) : null;
    return { rel, dots, wilks };
  };

  const spark = (pts) => pts.length < 2
    ? '<small>Need 2+ valid 1-12 rep working sets</small>'
    : ((mn, mx) => `<svg viewBox="0 0 220 50" style="width:100%;height:50px"><polyline fill="none" stroke="var(--ac)" stroke-width="2" points="${pts.map((v, i) => `${(i / (pts.length - 1)) * 212 + 4},${44 - ((v - mn) / (mx - mn || 1)) * 36}`).join(' ')}"/></svg>`)(Math.min(...pts), Math.max(...pts));

  const runSql = async (sql, params = []) => {
    if (db?.run) return db.run(sql, params);
    if (db?.exec) return params.length ? db.exec(sql, params) : db.exec(sql);
    if (db?.query) return db.query(sql, params);
  };

  const extractBw7d = (rows, fallbackUnit = 'kg') => {
    const cutoff = Date.now() - 7 * 864e5;
    const vals = [];
    for (const row of rows || []) {
      if (row == null) continue;
      if (typeof row === 'number') {
        const k = toKg(row, fallbackUnit);
        if (k) vals.push(k);
        continue;
      }
      const kind = String(row.metric ?? row.kind ?? row.type ?? '').toLowerCase();
      if (kind && !/(bw|body|weight|mass)/.test(kind)) continue;
      const ts = parseTs(row.ts ?? row.date ?? row.created_at ?? row.recorded_at);
      if (ts < cutoff) continue;
      const raw = row.kg ?? row.bw_kg ?? row.weight_kg ?? row.bw ?? row.weight ?? row.mass ?? row.val ?? row.value;
      const unit = (row.kg != null || row.bw_kg != null || row.weight_kg != null) ? 'kg' : (row.unit || fallbackUnit);
      const k = toKg(raw, unit);
      if (k) vals.push(k);
    }
    const med = median(vals);
    return med ? +med.toFixed(2) : null;
  };

  const loadBodyweight = async () => {
    for (const tbl of ['kineBody', 'kine_body']) {
      for (const q of [`SELECT * FROM ${tbl} ORDER BY ts DESC LIMIT 128`, `SELECT * FROM ${tbl} LIMIT 128`]) {
        try {
          const rows = await db?.query?.(q);
          if (Array.isArray(rows) && rows.length) {
            const med = extractBw7d(rows);
            if (med) return med;
            break;
          }
        } catch {}
      }
    }
    const kbSrc = state?.kineBody && 'val' in state.kineBody
      ? state.kineBody.val
      : (state?.kineBody ?? registry?.get?.('kineBody'));
    if (kbSrc == null) return null;
    if (typeof kbSrc === 'number') {
      const k = toKg(kbSrc, 'kg');
      return k ? +k.toFixed(2) : null;
    }
    if (Array.isArray(kbSrc)) return extractBw7d(kbSrc);
    if (typeof kbSrc === 'object') {
      if (kbSrc.sex && !sexTouched) sex.val = /^f/i.test(kbSrc.sex) ? 'F' : 'M';
      const direct = kbSrc.median7dKg ?? kbSrc.median7d ?? kbSrc.bw7d ?? kbSrc.median;
      if (direct != null) {
        const k = toKg(direct, kbSrc.median7dKg != null ? 'kg' : (kbSrc.unit || 'kg'));
        if (k) return +k.toFixed(2);
      }
      const list = kbSrc.entries || kbSrc.logs || kbSrc.history || kbSrc.rows;
      if (Array.isArray(list)) {
        const med = extractBw7d(list, kbSrc.unit || 'kg');
        if (med) return med;
      }
      const single = kbSrc.kg ?? kbSrc.bw ?? kbSrc.weight;
      if (single != null) {
        const k = toKg(single, kbSrc.kg != null ? 'kg' : (kbSrc.unit || 'kg'));
        if (k) return +k.toFixed(2);
      }
    }
    return null;
  };

  const resolveBw = () => {
    const unit = u.val || 'kg';
    const manualKg = bwOverride.val !== '' ? toKg(bwOverride.val, unit) : null;
    if (manualKg) return { kg: +manualKg.toFixed(2), source: 'manual' };
    if (bwAutoKg.val) return { kg: bwAutoKg.val, source: 'kineBody:7d-median' };
    return { kg: null, source: 'none' };
  };

  const initProofLedger = async () => {
    try {
      await runSql(
        'CREATE TABLE IF NOT EXISTS str_pr_proofs (id TEXT PRIMARY KEY, ex TEXT NOT NULL, orm_e REAL NOT NULL, set_key TEXT NOT NULL UNIQUE, draft_json TEXT NOT NULL, ts INTEGER NOT NULL)'
      );
      const prev = (await db?.query?.('SELECT ex, orm_e, set_key FROM str_pr_proofs')) || [];
      for (const p of prev) {
        if (p.set_key) seenKeys.add(p.set_key);
        if (p.ex && +p.orm_e > (bestByEx.get(p.ex) || 0)) bestByEx.set(p.ex, +p.orm_e);
      }
    } catch {}
  };

  const checkVerifiedPrs = async (rows) => {
    const curBest = new Map();
    for (const row of rows) {
      const o = orm(+row.w, +row.r);
      if (!o || !row.ex) continue;
      const prev = curBest.get(row.ex);
      if (!prev || o.e > prev.o.e) curBest.set(row.ex, { row, o });
    }
    if (!seeded) {
      for (const [exId, entry] of curBest) {
        if (entry.o.e > (bestByEx.get(exId) || 0)) bestByEx.set(exId, entry.o.e);
      }
      seeded = true;
      return;
    }
    const unit = u.val || 'kg';
    const bw = resolveBw();
    for (const [exId, entry] of curBest) {
      const prevBest = bestByEx.get(exId) || 0;
      if (entry.o.e <= prevBest) continue;
      const setKey = `${exId}:${entry.row.id ?? entry.row.ts ?? ''}:${entry.row.w}x${entry.row.r}:${entry.o.e}`;
      bestByEx.set(exId, entry.o.e);
      if (!cohort.val || seenKeys.has(setKey)) continue;
      seenKeys.add(setKey);
      const ormKg = toKg(entry.o.e, unit);
      const scores = calcScores(ormKg, bw.kg, sex.val);
      const draft = {
        id: crypto.randomUUID(),
        draft: true,
        kind: '1rm-pr',
        source: 'strength-1rm',
        ex: exId,
        w: +entry.row.w,
        r: +entry.row.r,
        unit,
        orm: entry.o,
        prev1rm: prevBest,
        delta: +(entry.o.e - prevBest).toFixed(1),
        bwKg: bw.kg,
        bwSource: bw.source,
        sex: sex.val,
        scores,
        verified: { setId: entry.row.id ?? null, ts: parseTs(entry.row.ts), table: 'str_log' },
        createdAt: Date.now()
      };
      try {
        await runSql(
          'INSERT OR IGNORE INTO str_pr_proofs (id, ex, orm_e, set_key, draft_json, ts) VALUES (?, ?, ?, ?, ?, ?)',
          [draft.id, draft.ex, draft.orm.e, setKey, JSON.stringify(draft), draft.createdAt]
        );
      } catch {}
      if (disposed) return;
      emit?.('challenge:proof', draft);
      lastDraft.val = draft;
      toast?.(`Cohort PR proof draft: ${exId} ${draft.orm.e} ${unit}`);
    }
  };

  const load = async () => {
    if (disposed) return;
    if (loading) { dirty = true; return; }
    loading = true;
    try {
      if (!seeded) await initProofLedger();
      let rows = [];
      try {
        rows = (await db?.query?.("SELECT id,ex,w,r,ts FROM str_log WHERE done=1 AND kind='WORKING' ORDER BY ts")) || [];
      } catch {
        try {
          rows = (await db?.query?.("SELECT ex,w,r FROM str_log WHERE done=1 AND kind='WORKING' ORDER BY ts")) || [];
        } catch { rows = []; }
      }
      const medBw = await loadBodyweight();
      if (disposed) return;
      logs.val = rows;
      bwAutoKg.val = medBw;
      await checkVerifiedPrs(rows);
    } finally {
      loading = false;
      if (dirty && !disposed) { dirty = false; load(); }
    }
  };

  const off = [
    on('db:changed', load),
    on('str:set', load),
    on('kineBody:changed', load),
    on('kine:body', load)
  ];
  const regCmd = registry?.registerCommand?.({
    id: 'strength-1rm',
    group: 'Fitness',
    label: '1RM, DOTS & Wilks',
    run: () => navigate?.('strength-1rm')
  });
  if (typeof regCmd === 'function') off.push(regCmd);
  load();

  const view = () => section(
    div(
      small('Wt'), input({ type: 'number', value: w, oninput: e => w.val = +e.target.value }),
      small('Reps'), input({ type: 'number', value: r, oninput: e => r.val = +e.target.value }),
      () => select(
        { value: ex.val, onchange: e => ex.val = e.target.value },
        ...[...new Set([...logs.val.map(s => s.ex), 'c0', 'c100', 'c200', 'c400', 'c500'])].map(id => option({ value: id, selected: id === ex.val }, id))
      )
    ),
    div(
      small('Sex'),
      select(
        { value: sex, onchange: e => { sexTouched = true; sex.val = e.target.value; } },
        option({ value: 'M', selected: () => sex.val === 'M' }, 'M'),
        option({ value: 'F', selected: () => sex.val === 'F' }, 'F')
      ),
      small(() => `BW (${u.val || 'kg'})`),
      input({
        type: 'number',
        step: '0.1',
        value: bwOverride,
        placeholder: () => bwAutoKg.val ? `${fromKg(bwAutoKg.val, u.val || 'kg').toFixed(1)} (7d med)` : 'manual BW',
        oninput: e => bwOverride.val = e.target.value
      }),
      () => bwOverride.val !== '' ? button({ type: 'button', onclick: () => bwOverride.val = '' }, 'Auto') : small('')
    ),
    div(
      label(
        input({ type: 'checkbox', checked: () => !!cohort.val, onchange: e => cohort.val = e.target.checked }),
        small(' Cohort sharing: emit challenge:proof drafts on verified new 1RM PRs')
      )
    ),
    () => {
      const unit = u.val || 'kg';
      const o = orm(w.val, r.val);
      const pts = logs.val.filter(s => s.ex === ex.val && s.r >= 1 && s.r <= 12 && s.w > 0).map(s => orm(s.w, s.r).e);
      const bw = resolveBw();
      const sc = o ? calcScores(toKg(o.e, unit), bw.kg, sex.val) : null;
      const bwDisp = bw.kg ? `${fromKg(bw.kg, unit).toFixed(1)} ${unit} (${bw.source})` : 'no kineBody 7d median — enter manual BW';
      const d = lastDraft.val;
      return div(
        strong('1RM (1-12 Reps Clamped): '),
        div(o ? `Epley ${o.e} · Brzycki ${o.b} · Lombardi ${o.l} ${unit}` : 'ENDURANCE_SET (>12 reps excluded from 1RM PR curves)'),
        div(sc
          ? `Relative ${sc.rel}x · DOTS ${sc.dots ?? '—'} · Wilks ${sc.wilks ?? '—'} · BW ${bwDisp}`
          : `Relative / DOTS / Wilks: ${o ? bwDisp : 'enter valid 1-12 rep set'}`),
        div({ innerHTML: spark(pts) }),
        d ? small(`Last challenge:proof draft — ${d.ex}: ${d.orm.e} ${d.unit} (+${d.delta})${d.scores ? ` · DOTS ${d.scores.dots} · Wilks ${d.scores.wilks}` : ''}`) : ''
      );
    }
  );

  return {
    id: 'strength-1rm',
    view,
    dispose: () => {
      disposed = true;
      off.forEach(f => f?.());
    }
  };
};
