/**
 * @fileoverview Progressive overload and deload advisor that computes next-session load and rep recommendations by experience level, movement pattern, systemic readiness, and local muscle recovery.
 * It performs read-only, null-safe queries across str_log, str_meta, and str_ex while reading state.dailyReadiness and state.muscleReadiness and toggling state.strDeload without owning any database table.
 * Operating as a decoupled sibling tab, it refreshes on db:changed and str:set and applies recommendations solely by emitting str:add events.
 */
export default ({ van, tags, db, state, emit, on }) => {
  const { div, section, button, small, strong } = tags;
  const S = van.state, R = (v, n) => n > 0 ? Math.max(0, Math.round(v / n) * n) : v;
  const u = state?.strUnit || S('kg'), exp = state?.strExp || S('inter'), dl = state?.strDeload || S(false), wid = state?.strWid || S('');
  const dr0 = S(null), mr0 = S(null), logs = S([]), meta = S({}), exs = S({});

  const V = (x) => (x && typeof x === 'object' && 'val' in x ? x.val : x);
  const N = (x) => {
    if (typeof x === 'number') return Number.isFinite(x) ? x : null;
    if (typeof x === 'string' && x.trim() !== '') { const n = Number(x); return Number.isFinite(n) ? n : null; }
    return null;
  };
  const P = (x, sc = 100) => {
    const n = N(x);
    if (n == null || n < 0) return null;
    if (sc === 5 || sc === 10) return Math.round((n / sc) * 100);
    return n > 0 && n <= 1 && sc !== 100 ? Math.round(n * 100) : n > 0 && n < 1 ? Math.round(n * 100) : n;
  };

  const GROUPS = [
    ['quad', /quad|vastus|rectus\s*fem/i, /squat|lunge|split|step[\s_-]*up|leg\s*(press|ext)/i],
    ['ham', /ham|biceps\s*fem|semitend/i, /hinge|deadlift|rdl|leg\s*curl|good\s*morn/i],
    ['glute', /glute|hip(?!\s*flex)/i, /hip\s*thrust|glute|bridge|squat|hinge|lunge|deadlift/i],
    ['lowback', /low(er)?[\s_-]*back|erector|lumbar|spinal/i, /hinge|deadlift|rdl|good\s*morn|squat|bent.*row/i],
    ['chest', /chest|pec/i, /bench|chest|pec|fly|push[\s_-]*up|dip|(horiz.*)?push/i],
    ['shoulder', /shoulder|delt/i, /ohp|overhead|mil.*press|shoulder|delt|lat.*raise|(vert.*)?push/i],
    ['back', /^(?!.*low).*(back|lat|trap|rhomb|rear\s*delt)/i, /row|pull[\s_-]*(up|down)|chin|lat|back|(horiz|vert).*pull/i],
    ['tricep', /tricep/i, /tricep|skull|pushdown|close[\s_-]*grip|dip/i],
    ['bicep', /bicep|brachial/i, /bicep|curl|chin/i],
    ['forearm', /forearm|grip|wrist/i, /forearm|wrist|carry|farmer/i],
    ['calf', /calf|calves|gastroc|soleus/i, /calf|calves/i],
    ['core', /core|ab|oblique|trunk/i, /core|ab|plank|crunch|carry|pallof/i]
  ];

  const REGIONS = [
    [/^(legs?|lower([\s_-]*body)?)$/i, /squat|hinge|lunge|quad|ham|glute|calf|calves|deadlift|rdl|leg/i],
    [/^upper([\s_-]*body)?$/i, /push|pull|press|row|chest|pec|back|lat|shoulder|delt|bicep|tricep|arm|bench|ohp|curl/i],
    [/^push$/i, /push|press|bench|ohp|chest|pec|shoulder|delt|tricep|dip|fly/i],
    [/^pull$/i, /pull|row|chin|lat|back|trap|bicep|curl|hinge|deadlift/i],
    [/^arms?$/i, /bicep|tricep|forearm|curl|pushdown|skull|arm/i],
    [/^posterior([\s_-]*chain)?$/i, /hinge|deadlift|rdl|ham|glute|back|lat|trap|row|erector/i],
    [/^squat$/i, /squat|quad|lunge/i],
    [/^hinge$/i, /hinge|deadlift|rdl|ham|glute/i],
    [/^(low(er)?[\s_-]*back|erectors?|lumbar)$/i, /hinge|deadlift|rdl|squat|good\s*morn/i]
  ];

  const stem = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '').replace(/(es|s)$/, '');

  const readDaily = () => {
    const d = V(state?.dailyReadiness ?? dr0);
    if (d == null || d === false || d === '') return { lv: 0, tag: '' };
    if (typeof d === 'number') {
      const sc = d === 1 ? 100 : P(d);
      return sc == null ? { lv: 0, tag: '' } : sc < 45 ? { lv: 2, tag: `Readiness ${sc}%` } : sc < 65 ? { lv: 1, tag: `Readiness ${sc}%` } : { lv: 0, tag: '' };
    }
    if (typeof d === 'string') {
      if (/deload|rest|poor|low|severe|red|exhaust|fatigu/i.test(d)) return { lv: 2, tag: d.trim() };
      if (/mod|caution|yellow|amber|hold|maintain|fair|subopt/i.test(d)) return { lv: 1, tag: d.trim() };
      return { lv: 0, tag: '' };
    }
    if (typeof d !== 'object') return { lv: 0, tag: '' };

    const vals = Object.values(d);
    if (vals.length && vals.every(v => v === 0 || v == null || v === '')) return { lv: 0, tag: '' };

    let scLv = 0, hrvLv = 0, slpLv = 0, fatLv = 0;
    const why = [];
    const scale = N(d.scale ?? d.max) || 0;

    if (d.deload === true || d.needsDeload === true) { scLv = 2; why.push('Systemic deload'); }
    const st = String(d.status ?? d.level ?? d.zone ?? d.state ?? d.recommendation ?? '');
    if (/deload|rest|poor|low|severe|red|critical|high[\s_-]?fatigue/i.test(st)) scLv = Math.max(scLv, 2);
    else if (/mod|caution|yellow|amber|hold|maintain|fair|strained/i.test(st)) scLv = Math.max(scLv, 1);

    const rawSc = N(d.score ?? d.readiness ?? d.overall ?? d.readinessScore ?? d.recovery ?? d.recoveryScore ?? d.value ?? d.index);
    const sc = rawSc === 1 && scale !== 5 && scale !== 10 && scale !== 100 ? 100 : P(rawSc, scale || undefined);
    if (sc != null) {
      if (sc < 45) scLv = Math.max(scLv, 2);
      else if (sc < 65) scLv = Math.max(scLv, 1);
    }

    const ho = d.hrv && typeof d.hrv === 'object' ? d.hrv : null;
    const hv = N(ho ? (ho.value ?? ho.rmssd ?? ho.ms ?? ho.current ?? ho.hrv) : d.hrv);
    const hb = N(ho ? (ho.baseline ?? ho.avg ?? ho.mean ?? ho.norm) : (d.hrvBaseline ?? d.baselineHrv ?? d.hrvAvg ?? d.hrv7d ?? d.hrvMean));
    const hsc = P(ho ? ho.score : d.hrvScore);
    const hrat = N(ho ? ho.ratio : d.hrvRatio) ?? (hv != null && hb != null && hb > 0 ? hv / hb : null);
    const rawDel = N(ho ? (ho.delta ?? ho.change ?? ho.pctChange) : (d.hrvDelta ?? d.hrvChange));
    const hdel = rawDel != null && rawDel > -1 && rawDel < 0 ? rawDel * 100 : rawDel;
    const hz = N(ho ? (ho.z ?? ho.zScore) : (d.hrvZ ?? d.hrvZScore));
    const hst = String((ho ? ho.status : null) ?? d.hrvStatus ?? (typeof d.hrv === 'string' ? d.hrv : ''));

    if (/very[\s_-]?low|poor|severe|red|crash|suppress|unbalanced/i.test(hst)) hrvLv = 2;
    else if (/low|caution|yellow|drop|below|strained/i.test(hst)) hrvLv = Math.max(hrvLv, 1);
    if (hsc != null) hrvLv = Math.max(hrvLv, hsc < 42 ? 2 : hsc < 62 ? 1 : 0);
    if (hrat != null) hrvLv = Math.max(hrvLv, hrat < 0.78 ? 2 : hrat < 0.89 ? 1 : 0);
    if (hdel != null) hrvLv = Math.max(hrvLv, hdel <= -20 ? 2 : hdel <= -10 ? 1 : 0);
    if (hz != null) hrvLv = Math.max(hrvLv, hz <= -1.5 ? 2 : hz <= -0.8 ? 1 : 0);
    if (hv != null && hb == null && hsc == null && hrat == null && hv > 0) {
      hrvLv = Math.max(hrvLv, hv < 30 ? 2 : hv < 42 ? 1 : 0);
    }
    if (hrvLv > 0) why.push('Low HRV');

    const so = d.sleep && typeof d.sleep === 'object' ? d.sleep : null;
    const sRaw = N(so ? (so.hours ?? so.hrs ?? so.duration ?? so.value) : d.sleep);
    let sHrs = N(d.sleepHours ?? d.sleepHrs ?? d.hoursSlept ?? (so ? (so.hours ?? so.hrs) : null));
    const sMin = N(d.sleepMinutes ?? d.sleepMin ?? (so ? so.minutes : null));
    let sSc = P(d.sleepScore ?? (so ? so.score : null));
    const sQual = N(d.sleepQuality ?? (so && typeof so.quality === 'number' ? so.quality : null));
    const sDebt = N(d.sleepDebt ?? (so ? so.debt : null));
    const sSt = String((so ? (so.status ?? (typeof so.quality === 'string' ? so.quality : '')) : '') || d.sleepStatus || (typeof d.sleepQuality === 'string' ? d.sleepQuality : '') || (typeof d.sleep === 'string' ? d.sleep : ''));

    if (sHrs == null && sRaw != null) {
      if (sRaw > 100) sHrs = sRaw / 60;
      else if (sRaw > 16) sSc = sSc ?? sRaw;
      else if (sRaw >= 0) sHrs = sRaw;
    }
    if (sHrs == null && sMin != null) sHrs = sMin / 60;

    if (/very[\s_-]?poor|severe|terrible|insomnia|deprived|red/i.test(sSt)) slpLv = 2;
    else if (/poor|low|short|bad|fair|caution|yellow|fragment/i.test(sSt)) slpLv = Math.max(slpLv, 1);
    if (sHrs != null && (sHrs > 0 || hv != null || sc != null || sSt)) slpLv = Math.max(slpLv, sHrs < 5.5 ? 2 : sHrs < 6.5 ? 1 : 0);
    if (sSc != null) slpLv = Math.max(slpLv, sSc < 45 ? 2 : sSc < 63 ? 1 : 0);
    if (sQual != null) {
      slpLv = Math.max(slpLv, sQual <= 5 ? (sQual < 2 ? 2 : sQual < 3 ? 1 : 0) : sQual <= 10 ? (sQual <= 3.5 ? 2 : sQual <= 5.5 ? 1 : 0) : (sQual < 45 ? 2 : sQual < 63 ? 1 : 0));
    }
    if (sDebt != null) slpLv = Math.max(slpLv, sDebt >= 3 ? 2 : sDebt >= 1.5 ? 1 : 0);
    if (slpLv > 0) why.push('Poor sleep');

    const fat = N(d.fatigue ?? d.systemicFatigue ?? d.cnsFatigue ?? d.strain);
    if (fat != null) {
      fatLv = fat > 10 ? (fat >= 75 ? 2 : fat >= 58 ? 1 : 0) : fat > 1 ? (fat >= 8 ? 2 : fat >= 6.5 ? 1 : 0) : (fat >= 0.75 ? 2 : fat >= 0.58 ? 1 : 0);
    } else if (typeof d.fatigue === 'string') {
      fatLv = /high|severe|extreme/i.test(d.fatigue) ? 2 : /mod|elevated/i.test(d.fatigue) ? 1 : 0;
    }
    if (fatLv > 0) why.push('High fatigue');

    const lv = hrvLv >= 1 && slpLv >= 1 ? 2 : Math.max(scLv, hrvLv, slpLv, fatLv);
    if (lv > 0 && !why.length) why.push(sc != null ? `Readiness ${Math.round(sc)}%` : 'Low readiness');
    return { lv, tag: [...new Set(why)].slice(0, 2).join(' + ') };
  };

  const evalMuscleEntry = (val, scMode) => {
    if (val == null || val === '') return 0;
    if (typeof val === 'boolean') return val ? 0 : 2;
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) return 0;
      const sc = scMode === 1 ? val * 100 : scMode === 5 ? val * 20 : scMode === 10 ? val * 10 : val === 1 ? 100 : P(val);
      return sc == null ? 0 : sc < 45 ? 2 : sc < 65 ? 1 : 0;
    }
    if (typeof val === 'string') {
      return /severe|very[\s_-]*sore|exhaust|unrecover|deload|rest|red|poor|injur|pain/i.test(val) ? 2
        : /sore|doms|fatigu|tight|stiff|mod|caution|yellow|amber|hold|maintain|recovering|unresolved|low/i.test(val) ? 1 : 0;
    }
    if (typeof val !== 'object') return 0;

    let lv = 0;
    const scale = N(val.scale ?? val.max) || scMode || 0;
    const rRaw = N(val.readiness ?? val.score ?? val.recovery ?? val.pct ?? val.value ?? val.freshness);
    const sc = scale === 1 && rRaw != null ? rRaw * 100 : rRaw === 1 && scale !== 5 && scale !== 10 && scale !== 100 ? 100 : P(rRaw, scale || undefined);
    if (sc != null) lv = Math.max(lv, sc < 45 ? 2 : sc < 65 ? 1 : 0);

    const sr = N(val.soreness ?? val.doms ?? val.pain ?? val.stiffness);
    if (sr != null) {
      lv = Math.max(lv, sr > 10 ? (sr >= 65 ? 2 : sr >= 40 ? 1 : 0) : sr > 5 ? (sr >= 7 ? 2 : sr >= 4.5 ? 1 : 0) : (sr >= 4 ? 2 : sr >= 2.5 ? 1 : 0));
    }

    const ft = N(val.fatigue ?? val.strain);
    if (ft != null) {
      lv = Math.max(lv, ft > 10 ? (ft >= 75 ? 2 : ft >= 55 ? 1 : 0) : ft > 1 ? (ft >= 8 ? 2 : ft >= 6 ? 1 : 0) : (ft >= 0.75 ? 2 : ft >= 0.55 ? 1 : 0));
    }

    if (val.deload === true || val.severe === true) lv = 2;
    if (val.sore === true || val.doms === true || val.fatigued === true || val.unresolved === true || val.ready === false || val.recovered === false) lv = Math.max(lv, 1);

    const st = String(val.status ?? val.state ?? val.level ?? (typeof val.soreness === 'string' ? val.soreness : '') ?? '');
    if (/severe|very[\s_-]*sore|exhaust|unrecover|deload|rest|red|poor|injur|pain/i.test(st)) lv = 2;
    else if (/sore|doms|fatigu|tight|stiff|mod|caution|yellow|amber|hold|maintain|recovering|unresolved|low/i.test(st)) lv = Math.max(lv, 1);
    return lv;
  };

  const readMuscle = (id, ex) => {
    const raw = V(state?.muscleReadiness ?? mr0);
    if (!raw || typeof raw !== 'object') return { lv: 0, tag: '' };

    const entries = Array.isArray(raw)
      ? raw.filter(x => x && typeof x === 'object').map(x => [String(x.muscle ?? x.group ?? x.id ?? x.name ?? ''), x])
      : Object.entries(raw.muscles && typeof raw.muscles === 'object' ? { ...raw, ...raw.muscles } : raw).filter(([k]) => k !== 'muscles');
    if (!entries.length) return { lv: 0, tag: '' };

    const nums = entries.map(([, v]) => (typeof v === 'number' && Number.isFinite(v) ? v : null)).filter(v => v != null);
    const scMode = nums.some(n => n > 0 && n < 1) && nums.every(n => n >= 0 && n <= 1) ? 1
      : nums.length >= 2 && nums.every(n => n >= 0 && n <= 5 && Number.isInteger(n)) && nums.some(n => n >= 4) ? 5
      : nums.length >= 2 && nums.every(n => n >= 0 && n <= 10 && Number.isInteger(n)) && nums.some(n => n >= 6) ? 10 : 0;

    const pri = String(ex.pri || '').trim(), pat = String(ex.pat || '').trim(), nm = String(ex.name || '').trim();
    const all = `${nm} ${pat} ${pri}`;
    const priGroups = pri ? GROUPS.filter(([, mRx]) => mRx.test(pri)) : [];
    const priTokens = pri ? pri.split(/[^a-zA-Z0-9]+/).map(stem).filter(t => t.length >= 3) : [];

    let bestLv = 0, bestKey = '';
    for (const [k, v] of entries) {
      if (!k) continue;
      let hit = k.toLowerCase() === String(id).toLowerCase() || REGIONS.some(([kRx, eRx]) => kRx.test(k) && eRx.test(all));
      if (!hit) {
        if (priGroups.length) {
          hit = priGroups.some(([, mRx]) => mRx.test(k));
        } else if (priTokens.length) {
          const ks = stem(k);
          hit = ks.length >= 3 && priTokens.some(t => ks.includes(t) || t.includes(ks));
        }
        if (!hit && !priGroups.length) {
          hit = GROUPS.some(([, mRx, mvRx]) => mRx.test(k) && (mRx.test(all) || mvRx.test(all)));
        }
      }
      if (!hit) continue;
      const lv = evalMuscleEntry(v, scMode);
      if (lv > bestLv) { bestLv = lv; bestKey = k; }
    }
    const clean = bestKey.replace(/[_-]+/g, ' ').trim();
    return bestLv > 0 ? { lv: bestLv, tag: `Sore ${clean || ex.pri || 'muscle'}` } : { lv: 0, tag: '' };
  };

  const load = async () => {
    try { logs.val = (await db.query("SELECT * FROM str_log WHERE done=1 AND kind='WORKING' ORDER BY ts")) || []; } catch { logs.val = []; }
    try { meta.val = Object.fromEntries((await db.query('SELECT id,rpe FROM str_meta')).map(m => [m.id, m.rpe])); } catch {}
    try { exs.val = Object.fromEntries((await db.query('SELECT id,name,pat,pri FROM str_ex')).map(e => [e.id, e])); } catch {}
  };

  const calc = (id, sys = readDaily()) => {
    const un = u.val || 'kg', inc = un === 'lb' ? 2.5 : 1.25, b = un === 'lb' ? 45 : 20, ex = exs.val[id] || { name: id, pat: '', pri: '' };
    const loc = readMuscle(id, ex), rTag = [sys.tag, loc.tag].filter(Boolean).join(' · ');
    const h = logs.val.filter(s => s.ex === id && s.wid !== wid.val), pv = h.length ? h.filter(s => s.wid === h[h.length - 1].wid) : [];

    if (!pv.length) {
      if (dl.val) return { w: R(b * .7, inc), r: 8, why: rTag ? `Deload -30% · ${rTag}` : 'Deload -30%', mode: 'deload' };
      if (sys.lv >= 2 || loc.lv >= 2 || (sys.lv >= 1 && loc.lv >= 1)) return { w: R(b * .7, inc), r: 8, why: `Deload -30% · ${rTag}`, mode: 'deload' };
      if (sys.lv === 1 || loc.lv === 1) return { w: R(b, inc), r: 8, why: `Hold baseline · ${rTag}`, mode: 'hold' };
      return { w: R(b, inc), r: 8, why: 'Baseline', mode: 'base' };
    }

    const l = pv[0], n = pv.length, top = pv.every(s => s.r >= 10), pct = /Squat|Hinge|Lunge|Quad|Ham|Glute/i.test(ex.pat + ex.pri) ? .05 : .025;
    const st = Math.max(inc, R(l.w * pct, inc)), rpe = Math.round(pv.reduce((a, s) => a + (meta.val[s.id] || 8), 0) / n);
    const rem = h.filter(s => s.wid !== l.wid), pv0 = rem.length ? rem.filter(s => s.wid === rem[rem.length - 1].wid) : [];
    const rpe0 = pv0.length ? Math.round(pv0.reduce((a, s) => a + (meta.val[s.id] || 8), 0) / pv0.length) : 0;
    const stall = pv0.length > 0 && (l.w < pv0[0].w || (l.w === pv0[0].w && l.r <= pv0[0].r && rpe >= 8));
    const grind = rpe >= 9 || (rpe >= 8 && rpe0 >= 9);

    if (dl.val) return { w: R(l.w * .7, inc), r: 8, why: rTag ? `Deload -30% · ${rTag}` : 'Deload -30%', mode: 'deload' };
    if (sys.lv >= 2 || loc.lv >= 2 || (sys.lv >= 1 && loc.lv >= 1) || ((sys.lv >= 1 || loc.lv >= 1) && (grind || stall))) {
      const hNote = (sys.lv < 2 && loc.lv < 2 && !(sys.lv >= 1 && loc.lv >= 1)) ? (stall ? 'stalled' : `@RPE${rpe}`) : '';
      return { w: R(l.w * .7, inc), r: 8, why: `Deload -30% · ${[rTag, hNote].filter(Boolean).join(' ')}`, mode: 'deload' };
    }
    if (sys.lv === 1 || loc.lv === 1) return { w: l.w, r: l.r, why: `Hold load · ${rTag}`, mode: 'hold' };

    if (exp.val === 'novice' || l.r > 12 || rpe < 7) return top ? { w: +(l.w + st).toFixed(2), r: 8, why: `+${st}${un}`, mode: 'prog' } : { w: l.w, r: Math.min(10, l.r + 1), why: '+1 rep', mode: 'prog' };
    if (top && rpe <= 8) return { w: +(l.w + st).toFixed(2), r: 8, why: `+${st}${un} @RPE${rpe}`, mode: 'prog' };
    return rpe <= 8 ? { w: l.w, r: l.r + (rpe === 7 ? 2 : 1), why: `+${rpe === 7 ? 2 : 1} rep`, mode: 'prog' } : { w: l.w, r: l.r, why: `Hold @RPE${rpe}`, mode: 'hold' };
  };

  const off = [on('db:changed', load), on('str:set', load)];
  load();

  const view = () => section(
    button({ onclick: () => dl.val = !dl.val }, () => dl.val ? 'Deload ON' : 'Deload OFF'),
    () => {
      const sys = readDaily();
      const ids = [...new Set([...logs.val.map(s => s.ex), 'c0', 'c200', 'c400'])].slice(0, 12);
      const rows = ids.map(id => [id, calc(id, sys)]);
      const dlTags = [...new Set(rows.filter(([, g]) => g.mode === 'deload').map(([, g]) => g.why.replace(/^Deload -30%\s*·?\s*/, '')).filter(Boolean))];
      const hdTags = [...new Set(rows.filter(([, g]) => g.mode === 'hold' && /Hold (load|baseline)/.test(g.why)).map(([, g]) => g.why.replace(/^Hold (load|baseline)\s*·?\s*/, '')).filter(Boolean))];
      const prompt = !dl.val && (sys.lv >= 2 || dlTags.length)
        ? div(
            small(`Deload prompt: ${(sys.tag || dlTags.slice(0, 2).join(', '))} `),
            sys.lv >= 2 ? button({ onclick: () => dl.val = true }, 'Enable Deload') : null
          )
        : !dl.val && (sys.lv === 1 || hdTags.length)
          ? div(small(`Load-maintenance prompt: ${sys.tag || hdTags.slice(0, 2).join(', ')}`))
          : null;

      return div(
        prompt,
        ...rows.map(([id, g]) => div(
          strong(exs.val[id]?.name || id),
          small(` ${g.w}${u.val || 'kg'}x${g.r} · ${g.why} `),
          button({ onclick: () => emit('str:add', { ex: id, w: g.w, r: g.r }) }, '+Apply')
        ))
      );
    }
  );

  return { id: 'strength-overload', view, dispose: () => off.forEach(f => f?.()) };
};
