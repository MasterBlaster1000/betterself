export default ({ van, tags: T, ui, db, state, emit, on, toast, navigate }) => {
  const { div, section, article, header, button, input, select, option, textarea, span, small, strong, details, summary, ul, li, mark } = T;
  const S = van.tags('http://www.w3.org/2000/svg');
  const M = ['Quads', 'Hams', 'Glutes', 'Calves', 'Chest', 'Back', 'Delts', 'Biceps', 'Triceps', 'Core', 'Traps', 'Forearms'];
  const LOW = new Set(M.slice(0, 4)), LA = 0.25, LC = 2 / 29, D = 864e5, K = 'recovery_local_v1';
  const COL = { Ready: '#22c55e', 'Moderate Load': '#f59e0b', 'Rest / Active Recovery Suggested': '#ef4444' };
  const PROTO = {
    strength: ['Active Recovery: 15m Zone 1 walk/spin', 'PNF & Static Stretch: 2x30s primary movers', 'Foam Roll: 60s slow passes on sore groups', 'Sleep/Hydration: 8-9h sleep · 35mL/kg + 500mL', 'Thermal: 15m warm bath or 3x(2m hot/1m cold) contrast'],
    cardio: ['Active Recovery: 10m easy cadence flush + mobility', 'Dynamic & Static Stretch: hips, calves, hamstrings', 'Foam Roll: quads, IT band, thoracic 45s each', 'Sleep/Hydration: 8h+ sleep · 125% sweat + electrolytes', 'Thermal: 10m cool plunge (12-15C) or 15m sauna']
  };
  const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
  const J = (s, d) => { if (s && typeof s === 'object') return s; if (s == null) return d; try { return JSON.parse(s) ?? d; } catch { return d; } };
  const kcal = (du, md, hr, mt) => hr > 40 ? Math.max(0, Math.round(du * (0.6309 * hr - 39.2) / 4.184)) : Math.round(du * (mt || (md === 'cardio' ? 8 : 5.5)) * 1.25);
  const zones = (r, md, z) => {
    if (z?.length === 5) return z;
    const raw = [Math.max(2, 35 - r * 3), Math.max(5, 40 - Math.abs(r - 4) * 5), Math.max(5, 35 - Math.abs(r - 6) * 4), Math.max(2, Math.round(r * (md === 'cardio' ? 2.5 : 1.5))), r >= 8 ? Math.round((r - 7) * 8) : 2];
    const sum = raw.reduce((x, y) => x + y, 0) || 1;
    return raw.map((v) => Math.round(v * 100 / sum));
  };
  const rows = van.state([]), selId = van.state(null), busy = van.state(false);
  const ready = db.run('CREATE TABLE IF NOT EXISTS recovery_logs(id TEXT PRIMARY KEY,day TEXT,ts INT,mod TEXT,dur REAL,rpe REAL,fat INT,sor TEXT,sets TEXT,meta TEXT,notes TEXT)').catch(() => {});
  const parseRow = (r) => ({ ...r, sor: J(r.sor, {}), sets: J(r.sets, {}), meta: J(r.meta, {}) });
  const model = () => {
    const rs = rows.val, now = Date.now(), byD = {}, series = [];
    rs.forEach((r) => { byD[r.day] = (byD[r.day] || 0) + r.dur * r.rpe; });
    let a = 0, c = 0, calDays = 0;
    if (rs.length) {
      for (let t = Date.parse(rs[0].day), t1 = Date.parse(dayOf(now)); t <= t1; t += D, calDays++) {
        const d = dayOf(t), L = byD[d] || 0;
        a = calDays ? L * LA + a * (1 - LA) : L;
        c = calDays ? L * LC + c * (1 - LC) : L;
        series.push({ d, L, a, c });
      }
    }
    const last = rs.at(-1), ratio = c > 0 ? a / c : 0, hrv = state.hrv?.val;
    const hrvLow = !!(hrv && (hrv.rmssd7d ?? hrv.rmssd_7d) < (hrv.swcLower ?? hrv.swc_lower));
    const suppressed = calDays < 21 || c < 150, spike = !suppressed && ratio > 1.35 && ((last?.fat || 0) >= 4 || hrvLow);
    const muscles = M.map((m) => {
      const r = [...rs].reverse().find((x) => (x.sets[m] || 0) > 0 || (x.sor[m] || 0) > 0);
      if (!r) return { m, pct: 100, st: 'Ready', needH: 36, hrs: 72, why: `${m}: no recent stress logged` };
      const hrs = Math.max(0, (now - r.ts) / 36e5), hs = +r.sets[m] || 0, so = +r.sor[m] || 0, rir = r.meta.rir ?? 2;
      const needH = Math.min(72, Math.max(36, 36 + hs * 1.5 + Math.max(0, 4 - rir) * 3 + so * 4));
      const pct = Math.min(100, Math.round(hrs / needH * 100));
      const st = pct >= 85 ? 'Ready' : pct >= 55 ? 'Moderate Load' : 'Rest / Active Recovery Suggested';
      const alt = LOW.has(m) ? 'upper body or active recovery' : 'lower body or active recovery';
      return { m, pct, st, needH: Math.round(needH), hrs: Math.round(hrs), why: `${m} logged ${hs} hard sets ${Math.round(hrs)}h ago + soreness ${so}/5 — ${pct < 55 ? 'consider ' + alt : pct < 85 ? 'moderate load (RPE <=7)' : 'cleared'} (${Math.round(needH)}h decay)` };
    });
    const cal = Array.from({ length: 7 }, (_, k) => {
      const worst = muscles.reduce((w, x) => Math.min(w, Math.min(100, Math.round((x.hrs + k * 24) / x.needH * 100))), 100);
      const st = worst >= 85 ? 'Ready' : worst >= 55 ? 'Moderate Load' : 'Rest / Active Recovery Suggested';
      return { d: dayOf(now + k * D).slice(5), st, worst, tip: muscles.filter((x) => (x.hrs + k * 24) / x.needH < 0.85).slice(0, 2).map((x) => x.m).join(', ') || 'All groups cleared' };
    });
    return { a, c, ratio, calDays, suppressed, spike, hrvLow, series: series.slice(-28), muscles, cal, last };
  };
  const load = async () => {
    await ready;
    const q = await db.query('SELECT * FROM recovery_logs ORDER BY ts ASC').catch(() => []);
    const src = q && q.length ? q : J(localStorage.getItem(K), []);
    rows.val = src.map(parseRow);
    if (!selId.val && rows.val.length) selId.val = rows.val.at(-1).id;
    state.readiness.val = model();
  };
  const chart = (s) => {
    if (!s.length) return small('Log sessions to build 28d EWMA trend.');
    const mx = Math.max(200, ...s.flatMap((x) => [x.L, x.a, x.c])), W = 320, H = 92;
    const X = (i) => (i / Math.max(1, s.length - 1)) * (W - 8) + 4, Y = (v) => H - 6 - (v / mx) * (H - 12);
    const pts = (k) => s.map((x, i) => `${X(i).toFixed(1)},${Y(x[k]).toFixed(1)}`).join(' ');
    return S.svg({ viewBox: `0 0 ${W} ${H}`, style: 'width:100%;height:92px;border:1px solid var(--bd);background:var(--bg);border-radius:6px' },
      S.line({ x1: 0, x2: W, y1: Y(150), y2: Y(150), stroke: '#94a3b8', 'stroke-dasharray': '3 3' }),
      ...s.map((x, i) => S.rect({ x: X(i) - 2, y: Y(x.L), width: 4, height: Math.max(1, H - 6 - Y(x.L)), fill: 'var(--bd)' })),
      S.polyline({ fill: 'none', stroke: '#3b82f6', 'stroke-width': 1.8, points: pts('c') }),
      S.polyline({ fill: 'none', stroke: 'var(--ac)', 'stroke-width': 2, points: pts('a') })
    );
  };
  const report = (cur, rs) => {
    if (!cur) return small('No session logged yet.');
    const prev = [...rs].reverse().find((x) => x.mod === cur.mod && x.ts < cur.ts);
    const curK = kcal(cur.dur, cur.mod, cur.meta.hr, cur.meta.met), prevK = prev ? kcal(prev.dur, prev.mod, prev.meta.hr, prev.meta.met) : 0;
    const dlt = (a, b) => prev ? ` (${a - b >= 0 ? '+' : ''}${Math.round((a - b) * 10) / 10} vs prior)` : '';
    return div({ style: 'display:grid;gap:.45rem' },
      div({ style: 'display:flex;gap:.7rem;flex-wrap:wrap;font-size:.85rem' },
        span('Load: ', strong(`${Math.round(cur.dur * cur.rpe)} AU`), dlt(cur.dur * cur.rpe, prev ? prev.dur * prev.rpe : 0)),
        span(cur.mod === 'cardio' ? 'Distance: ' : 'Tonnage: ', strong(cur.meta.vol || 0), dlt(cur.meta.vol || 0, prev?.meta.vol || 0)),
        span('Estimated kcal: ', strong(curK), dlt(curK, prevK)),
        span('RPE: ', strong(cur.rpe), dlt(cur.rpe, prev?.rpe || 0)),
        cur.meta.prs ? mark(`PR: ${cur.meta.prs}`) : span()
      ),
      div({ style: 'display:flex;height:15px;border-radius:4px;overflow:hidden;border:1px solid var(--bd)', title: 'HR Zone Split Z1-Z5' },
        ...(cur.meta.z || zones(cur.rpe, cur.mod)).map((p, i) => div({ style: `width:${p}%;background:${['#94a3b8', '#38bdf8', '#22c55e', '#f59e0b', '#ef4444'][i]};font-size:.65rem;color:#000;text-align:center` }, p >= 12 ? `Z${i + 1} ${p}%` : ''))
      ),
      div({ style: 'display:grid;grid-template-columns:repeat(6,1fr);gap:.25rem' },
        ...M.map((g) => {
          const hs = cur.sets[g] || 0, so = cur.sor[g] || 0;
          return div({ style: `padding:.25rem;border:1px solid var(--bd);border-radius:4px;font-size:.7rem;background:color-mix(in srgb,var(--ac) ${Math.min(85, hs * 5 + so * 10)}%,var(--bg))`, title: `${g}: ${hs} sets, soreness ${so}/5` }, `${g} ${hs}s`);
        })
      ),
      cur.notes ? small(`Notes: ${cur.notes}`) : span()
    );
  };
  const openLog = (seed = {}) => {
    const mod = van.state(seed.mod || 'strength'), dur = van.state(seed.dur || seed.duration || 45), rpe = van.state(seed.rpe ?? 7), borg = van.state(false), tapMode = van.state('sor');
    const fat = van.state(seed.fat || 2), vol = van.state(seed.vol || seed.tonnage || seed.distance || 0), prs = van.state(seed.prs || ''), hr = van.state(seed.hr || seed.avgHr || 0), rir = van.state(seed.rir ?? 2), notes = van.state(seed.notes || ''), sor = van.state({ ...(seed.sor || {}) }), sets = van.state({ ...(seed.sets || {}) });
    const save = async () => {
      if (busy.val) return;
      busy.val = true;
      try {
        const r = { id: seed.id || crypto.randomUUID(), day: dayOf(Date.now()), ts: Date.now(), mod: mod.val, dur: Math.max(1, +dur.val || 1), rpe: +rpe.val, fat: +fat.val, sor: sor.val, sets: sets.val, meta: { vol: +vol.val || 0, prs: prs.val.trim(), hr: +hr.val || 0, met: seed.met || 0, rir: +rir.val, z: zones(+rpe.val, mod.val, seed.z) }, notes: notes.val };
        const next = [...rows.val.filter((x) => x.id !== r.id), r].sort((a, b) => a.ts - b.ts);
        rows.val = next; localStorage.setItem(K, JSON.stringify(next)); selId.val = r.id; state.readiness.val = model();
        await ready;
        await db.run('INSERT INTO recovery_logs VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET dur=excluded.dur,rpe=excluded.rpe,fat=excluded.fat,sor=excluded.sor,sets=excluded.sets,meta=excluded.meta,notes=excluded.notes', [r.id, r.day, r.ts, r.mod, r.dur, r.rpe, r.fat, JSON.stringify(r.sor), JSON.stringify(r.sets), JSON.stringify(r.meta), r.notes], 'recovery');
        emit('recovery:logged', r); toast(`Logged ${Math.round(r.dur * r.rpe)} AU`, 'Recovery');
        if (state.activeView?.val !== 'recovery') ui.openSheet({ title: `Session Report (${r.mod})`, view: () => div({ style: 'display:grid;gap:.6rem' }, report(r, rows.val), chart(model().series)), actions: [{ label: 'Open Recovery', run: () => { ui.closeSheet(); navigate('recovery'); } }] });
      } finally { busy.val = false; }
    };
    const body = div({ style: 'display:grid;gap:.55rem' },
      div({ style: 'display:flex;gap:.4rem;flex-wrap:wrap' },
        select({ onchange: (e) => { mod.val = e.target.value; } }, option({ value: 'strength', selected: mod.rawVal === 'strength' }, 'Strength'), option({ value: 'cardio', selected: mod.rawVal === 'cardio' }, 'Cardio')),
        input({ type: 'number', min: 1, max: 600, value: dur, placeholder: 'Mins', title: 'Duration (mins)', style: 'width:5rem', oninput: (e) => { dur.val = +e.target.value; } }),
        input({ type: 'number', min: 0, value: vol, placeholder: 'Vol/Dist', title: 'Tonnage or Distance', style: 'width:5.5rem', oninput: (e) => { vol.val = +e.target.value; } }),
        input({ type: 'number', min: 0, max: 220, value: hr, placeholder: 'Avg HR', title: 'Avg HR (bpm)', style: 'width:5rem', oninput: (e) => { hr.val = +e.target.value; } }),
        input({ type: 'number', min: 0, max: 5, value: rir, placeholder: 'RIR', title: 'Avg RIR (0-5)', style: 'width:4rem', oninput: (e) => { rir.val = +e.target.value; } })
      ),
      div({ style: 'display:flex;align-items:center;gap:.45rem;flex-wrap:wrap' },
        strong(() => borg.val ? `Borg ${Math.round(6 + rpe.val * 1.4)} (CR-10 ${rpe.val})` : `Session-RPE ${rpe.val}/10`),
        button({ type: 'button', onclick: () => { borg.val = !borg.val; } }, () => borg.val ? 'CR-10' : 'Borg 6-20'),
        () => { const b = borg.val; return input({ type: 'range', min: b ? 6 : 0, max: b ? 20 : 10, step: b ? 1 : 0.5, value: b ? Math.round(6 + rpe.rawVal * 1.4) : rpe.rawVal, oninput: (e) => { rpe.val = b ? +((+e.target.value - 6) / 1.4).toFixed(1) : +e.target.value; } }); }
      ),
      div({ style: 'display:flex;align-items:center;gap:.45rem' },
        strong(() => `Fatigue ${fat.val}/5 (Readiness ${6 - fat.val}/5)`),
        input({ type: 'range', min: 1, max: 5, value: fat, oninput: (e) => { fat.val = +e.target.value; } })
      ),
      div({ style: 'display:flex;justify-content:space-between;align-items:center' },
        small('12-Muscle Map (tap):'),
        button({ type: 'button', onclick: () => { tapMode.val = tapMode.val === 'sor' ? 'sets' : 'sor'; } }, () => tapMode.val === 'sor' ? 'Tap: Soreness 0-5' : 'Tap: Hard Sets +2')
      ),
      () => div({ style: 'display:grid;grid-template-columns:repeat(4,1fr);gap:.25rem' },
        ...M.map((m) => {
          const s = sor.val[m] || 0, hs = sets.val[m] || 0;
          return button({ type: 'button', style: `padding:.28rem;border:1px solid var(--bd);background:color-mix(in srgb,var(--ac) ${s * 14}%,var(--bg));font-size:.72rem`, onclick: () => { if (tapMode.val === 'sor') sor.val = { ...sor.val, [m]: (s + 1) % 6 }; else sets.val = { ...sets.val, [m]: (hs + 2) % 20 }; } }, `${m} S:${s} · ${hs}s`);
        })
      ),
      input({ value: prs, placeholder: 'New PRs (1RM / rep / distance)', oninput: (e) => { prs.val = e.target.value; } }),
      textarea({ rows: 2, value: notes, placeholder: 'Session notes...', oninput: (e) => { notes.val = e.target.value; } })
    );
    ui.openModal({ title: 'Post-Workout Recovery Log', view: () => body, actions: [{ label: 'Save & Report', variant: 'primary', run: save }] });
  };
  const view = () => {
    const m = model(), rs = rows.val, cur = rs.find((x) => x.id === selId.val) || m.last;
    return section({ style: 'display:grid;gap:.8rem' },
      header({ style: 'display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap' },
        div(strong('Recovery & Readiness '), small(`Cal ${m.calDays}/21d · Acute ${Math.round(m.a)} · Chronic ${Math.round(m.c)} AU · ACWR ${m.suppressed ? 'Suppressed' : m.ratio.toFixed(2)}`)),
        button({ onclick: () => openLog() }, '+ Log Session')
      ),
      m.spike
        ? article({ style: 'padding:.6rem;border:1px solid #ef4444;background:color-mix(in srgb,#ef4444 12%,var(--bg));border-radius:6px' }, strong('Load Spike Warning (Non-Medical): '), span(`ACWR ${m.ratio.toFixed(2)} > 1.35 (Chronic ${Math.round(m.c)} AU >= 150, ${m.calDays}d) + ${m.hrvLow ? 'RMSSD7d < SWClower' : `Fatigue ${m.last?.fat}/5`}.`))
        : small(m.suppressed ? `Alerts suppressed (${m.calDays < 21 ? `calibration ${m.calDays}/21d` : `chronic ${Math.round(m.c)} < 150 AU floor`}).` : `Systemic load balanced (ACWR ${m.ratio.toFixed(2)}).`),
      article({ style: 'padding:.7rem;border:1px solid var(--bd);background:var(--bg);border-radius:8px;display:grid;gap:.5rem' },
        div({ style: 'display:flex;justify-content:space-between;align-items:center' },
          strong('28d Systemic EWMA (7d Acute · 28d Chronic · 150 AU Floor)'),
          rs.length ? select({ onchange: (e) => { selId.val = e.target.value; } }, ...rs.slice(-10).reverse().map((r) => option({ value: r.id, selected: r.id === cur?.id }, `${r.day} ${r.mod} ${Math.round(r.dur * r.rpe)}AU`))) : span()
        ),
        chart(m.series),
        report(cur, rs)
      ),
      article({ style: 'padding:.7rem;border:1px solid var(--bd);background:var(--bg);border-radius:8px;display:grid;gap:.5rem' },
        strong('7-Day Recovery Calendar & Muscle Decay Engine'),
        div({ style: 'display:grid;grid-template-columns:repeat(7,1fr);gap:.3rem' },
          ...m.cal.map((c) => div({ title: `${c.st} · ${c.tip}`, style: `padding:.35rem;border-radius:6px;text-align:center;border:1px solid ${COL[c.st]};background:color-mix(in srgb,${COL[c.st]} 16%,var(--bg));font-size:.75rem` }, strong(c.d), div(c.st.split(' ')[0]), small(`${c.worst}%`)))
        ),
        details(
          summary('Muscle Recovery Rationales & Decay Model (36-72h)'),
          small('DecayH = clamp(36 + hardSets*1.5 + max(0,4-RIR)*3 + soreness*4, 36, 72)'),
          ul({ style: 'margin:.3rem 0;padding-left:1.1rem;font-size:.8rem' }, ...m.muscles.map((x) => li({ style: `color:${COL[x.st]}` }, `${x.st} (${x.pct}%): ${x.why}`)))
        ),
        details({ open: true },
          summary(`Recovery Protocols (${cur?.mod || 'strength'})`),
          ul({ style: 'margin:.3rem 0;padding-left:1.1rem;font-size:.8rem' }, ...(PROTO[cur?.mod] || PROTO.strength).map((t) => li(t)))
        )
      )
    );
  };
  const offs = [
    on('db:changed', load),
    on('workout:complete', (e) => openLog(e?.detail || e)),
    on('strength:complete', (e) => openLog({ ...(e?.detail || e), mod: 'strength' })),
    on('cardio:complete', (e) => openLog({ ...(e?.detail || e), mod: 'cardio' }))
  ];
  load();
  return {
    id: 'recovery',
    dispose: () => offs.forEach((f) => f && f()),
    tab: { id: 'recovery', label: 'Recovery', icon: '⚡', order: 40, layout: 'wide', view: () => div(() => view()) },
    widget: { label: 'Readiness', view: () => div(() => { const m = model(); return div({ style: 'display:flex;justify-content:space-between;align-items:center' }, div(strong(m.spike ? 'Load Spike Warning' : m.cal[0].st), small(` · ACWR ${m.suppressed ? 'Cal' : m.ratio.toFixed(2)}`)), button({ onclick: () => openLog() }, 'Log')); }) },
    action: { label: 'Log Recovery', icon: '⚡', run: () => openLog() },
    command: { label: 'Post-Workout Recovery Log', group: 'Fitness', keywords: ['rpe', 'borg', 'soreness', 'ewma', 'readiness'], run: () => openLog() }
  };
};
