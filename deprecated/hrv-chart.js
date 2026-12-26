/**
 * @fileoverview Renders a 60-day isolated baseline SVG trend chart visualizing daily HRV points, partial-to-full 7-day rolling trend lines from Day 3 onward ("Building baseline"), the smallest worthwhile change band, and life-context badges (illness, travel, alcohol, late caffeine, and cycle phase).
 * Queries `hrv_logs` and optional sibling context tables (`sleep_factors`, cycle logs) on `db:changed` and stays synchronized with sibling modules via `hrv:pair`.
 * Operates as a standalone, air-gapped visualization cartridge that ensures table creation and unsubscribes all listeners upon `dispose()`.
 */
export default ({ van, tags: t, db, state, emit, on }) => {
  const $ = van.state, S = van.tags('http://www.w3.org/2000/svg');
  const rows = $([]), ctxMap = $({}), pair = $('hrv_rmssd_ms|ble'), selDay = $(null);
  const D = 864e5, unsubs = [];
  let dead = false;

  const BADGE = {
    illness: { k: 'I', n: 'Illness', c: '#e5484d' },
    travel: { k: 'T', n: 'Travel', c: '#3b82f6' },
    alcohol: { k: 'A', n: 'Alcohol', c: '#a855f7' },
    caffeine: { k: 'C', n: 'Late caffeine', c: '#d97706' }
  };
  const BADGE_ORDER = ['illness', 'travel', 'alcohol', 'caffeine'];
  const CYCLE = {
    menstrual: { k: 'M', n: 'Menstrual', c: '#f43f5e' },
    follicular: { k: 'F', n: 'Follicular', c: '#10b981' },
    ovulation: { k: 'O', n: 'Ovulation', c: '#0ea5e9' },
    luteal: { k: 'L', n: 'Luteal', c: '#f59e0b' }
  };

  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
  const std = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
  const toArr = r => Array.isArray(r) ? r : r?.rows || [];
  const toDay = v => {
    if (v == null || v === '') return '';
    if (typeof v === 'string') {
      const m = v.match(/\d{4}-\d{2}-\d{2}/);
      if (m) return m[0];
    }
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n < 1e12 ? n * 1000 : n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const dayMs = s => {
    const p = String(s || '').split('-').map(Number);
    return p.length === 3 ? new Date(p[0], p[1] - 1, p[2]).getTime() : NaN;
  };
  const truthy = v => v === true || (typeof v === 'number' && v > 0) || (typeof v === 'string' && !/^(0|false|no|none|null|off|)$/i.test(v.trim()));
  const parsePhase = s => {
    const x = String(s || '').toLowerCase();
    if (/menstru|period|bleed/.test(x)) return 'menstrual';
    if (/follic/.test(x)) return 'follicular';
    if (/ovul/.test(x)) return 'ovulation';
    if (/luteal/.test(x)) return 'luteal';
    return null;
  };
  const scanText = (txt, tags) => {
    const s = String(txt || '').toLowerCase();
    if (!s) return;
    if (/\b(ill|illness|sick|fever|cold|flu|infect|migraine)\b/.test(s)) tags.add('illness');
    if (/\b(travel|flight|jet.?lag|trip|timezone)\b/.test(s)) tags.add('travel');
    if (/\b(alcohol|drink|drinks|wine|beer|liquor|booze)\b/.test(s)) tags.add('alcohol');
    if (/(late.?caff|caff.*late|\bcaffeine\b|\bcoffee\b|\bespresso\b)/.test(s)) tags.add('caffeine');
  };
  const parsePayload = (v, tags, setCycle) => {
    if (v == null || v === '') return;
    if (typeof v === 'string') {
      const s = v.trim();
      if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
        try { return parsePayload(JSON.parse(s), tags, setCycle); } catch {}
      }
      scanText(s, tags);
      const p = parsePhase(s);
      if (p) setCycle(p);
      return;
    }
    if (Array.isArray(v)) { v.forEach(x => parsePayload(x, tags, setCycle)); return; }
    if (typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) {
        const kl = k.toLowerCase();
        if (/phase|cycle/.test(kl)) { const p = parsePhase(val); if (p) setCycle(p); }
        if (!truthy(val)) continue;
        if (/ill|sick|fever|cold|flu/.test(kl)) tags.add('illness');
        else if (/travel|flight|jet.?lag|trip/.test(kl)) tags.add('travel');
        else if (/alcohol|drink|wine|beer/.test(kl)) tags.add('alcohol');
        else if (/late.?caff/.test(kl)) tags.add('caffeine');
        else if (/caff|coffee/.test(kl)) {
          if (/time|hour|at/.test(kl)) {
            const hr = parseInt(String(val), 10);
            if (Number.isFinite(hr) && hr >= 14) tags.add('caffeine');
          } else tags.add('caffeine');
        } else if (/flag|factor|tag|type|kind|name|label|note|symptom|context/.test(kl)) {
          parsePayload(val, tags, setCycle);
        }
      }
    }
  };
  const extractRowContext = (row, map, isSleep = false) => {
    const dk = toDay(row.day || row.date || row.log_date || row.ts || row.created_at || row.timestamp);
    if (!dk) return;
    if (isSleep && ('value' in row || 'active' in row || 'present' in row || 'enabled' in row)) {
      const fv = row.value ?? row.active ?? row.present ?? row.enabled;
      if (fv !== undefined && !truthy(fv)) return;
    }
    const entry = map[dk] || (map[dk] = { tags: new Set(), cycle: null });
    const setCycle = p => { if (p && !entry.cycle) entry.cycle = p; };
    for (const [k, val] of Object.entries(row)) {
      const kl = k.toLowerCase();
      if (kl === 'id' || kl === 'day' || kl === 'date' || kl === 'ts' || kl === 'raw' || kl === 'adv') continue;
      if (/phase|cycle_phase/.test(kl)) { const p = parsePhase(val); if (p) setCycle(p); continue; }
      if (/ill|sick|fever|cold|flu/.test(kl) && truthy(val)) entry.tags.add('illness');
      else if (/travel|flight|jet.?lag|trip/.test(kl) && truthy(val)) entry.tags.add('travel');
      else if (/alcohol|drink|wine|beer/.test(kl) && truthy(val)) entry.tags.add('alcohol');
      else if (/late.?caff/.test(kl) && truthy(val)) entry.tags.add('caffeine');
      else if (/caff|coffee/.test(kl) && truthy(val)) {
        if (/time|hour|at/.test(kl)) {
          const hr = parseInt(String(val), 10);
          if (Number.isFinite(hr) && hr >= 14) entry.tags.add('caffeine');
        } else entry.tags.add('caffeine');
      } else if (/flags|factors|factor|tags|tag|type|kind|category|notes|note|label|symptoms|context/.test(kl)) {
        parsePayload(val, entry.tags, setCycle);
      }
    }
  };
  const inferCyclePhases = (starts, hrvDays, map, defLen = 28, defPer = 5) => {
    const sorted = [...new Set(starts.filter(Boolean))].sort();
    const uniqStarts = [];
    for (const d of sorted) {
      const ms = dayMs(d);
      if (!Number.isFinite(ms)) continue;
      if (!uniqStarts.length || (ms - dayMs(uniqStarts.at(-1))) > 10 * D) uniqStarts.push(d);
    }
    if (!uniqStarts.length) return;
    const diffs = [];
    for (let i = 1; i < uniqStarts.length; i++) {
      const diff = Math.round((dayMs(uniqStarts[i]) - dayMs(uniqStarts[i - 1])) / D);
      if (diff >= 21 && diff <= 40) diffs.push(diff);
    }
    const cLen = diffs.length ? Math.round(mean(diffs)) : defLen;
    const pLen = Math.max(3, Math.min(7, defPer));
    for (const dk of hrvDays) {
      if (map[dk]?.cycle) continue;
      const ms = dayMs(dk);
      if (!Number.isFinite(ms)) continue;
      let stMs = null;
      for (let i = uniqStarts.length - 1; i >= 0; i--) {
        const sMs = dayMs(uniqStarts[i]);
        if (sMs <= ms) { stMs = sMs; break; }
      }
      if (stMs == null) continue;
      const offset = Math.floor((ms - stMs) / D);
      if (offset < 0 || offset > Math.max(cLen + 7, 45)) continue;
      const cd = offset % cLen;
      const ovStart = Math.max(pLen + 2, cLen - 15);
      const phase = cd < pLen ? 'menstrual' : cd < ovStart ? 'follicular' : cd < ovStart + 3 ? 'ovulation' : 'luteal';
      const entry = map[dk] || (map[dk] = { tags: new Set(), cycle: null });
      entry.cycle = phase;
    }
  };

  const load = async () => {
    if (dead) return;
    const r = await db.query('SELECT * FROM hrv_logs ORDER BY ts DESC LIMIT 400');
    if (dead) return;
    const hrvRows = toArr(r), map = {}, cycleStarts = [];
    hrvRows.forEach(row => extractRowContext(row, map, false));

    let tables = [];
    try {
      const tr = await db.query("SELECT name FROM sqlite_master WHERE type='table'");
      tables = toArr(tr).map(x => x.name).filter(Boolean);
    } catch {}
    if (dead) return;

    const sleepTbls = tables.filter(n => /^sleep_?factors?$/i.test(n));
    for (const tbl of sleepTbls) {
      try {
        const sr = await db.query(`SELECT * FROM "${tbl.replace(/"/g, '""')}" ORDER BY rowid DESC LIMIT 400`);
        toArr(sr).forEach(row => extractRowContext(row, map, true));
      } catch {}
    }

    const cycleTbls = tables.filter(n => /cycle|period|menstru/i.test(n) && n !== 'hrv_logs');
    for (const tbl of cycleTbls) {
      try {
        const cr = await db.query(`SELECT * FROM "${tbl.replace(/"/g, '""')}" ORDER BY rowid DESC LIMIT 400`);
        toArr(cr).forEach(row => {
          const dk = toDay(row.day || row.date || row.start_day || row.start_date || row.ts || row.start_ts || row.created_at);
          if (!dk) return;
          const p = parsePhase(row.phase || row.cycle_phase || row.stage || row.status);
          if (p) {
            const entry = map[dk] || (map[dk] = { tags: new Set(), cycle: null });
            entry.cycle = p;
            if (p === 'menstrual') cycleStarts.push(dk);
          } else if (row.start_day || row.start_date || row.start_ts || truthy(row.is_start) || truthy(row.period_start) || truthy(row.flow) || truthy(row.bleeding) || /period/i.test(tbl)) {
            cycleStarts.push(dk);
          }
        });
      } catch {}
    }

    try {
      const unwrap = v => (v && typeof v === 'object' && 'val' in v ? v.val : v);
      const sc = unwrap(state?.cycle) || unwrap(state?.menstrual);
      const sp = parsePhase(unwrap(state?.cycle_phase) || unwrap(state?.cyclePhase) || sc?.phase);
      const today = toDay(Date.now());
      if (sp && today && !map[today]?.cycle) {
        const entry = map[today] || (map[today] = { tags: new Set(), cycle: null });
        entry.cycle = sp;
      }
      const stStart = toDay(unwrap(state?.lastPeriodStart) || sc?.lastStart || sc?.start_day || sc?.startDate);
      if (stStart) cycleStarts.push(stStart);
      if (Array.isArray(sc?.starts)) sc.starts.forEach(s => { const d = toDay(s); if (d) cycleStarts.push(d); });
      if (Array.isArray(sc?.logs)) {
        sc.logs.forEach(row => {
          const dk = toDay(row?.day || row?.date || row?.ts);
          const p = parsePhase(row?.phase);
          if (dk && p) {
            const entry = map[dk] || (map[dk] = { tags: new Set(), cycle: null });
            if (!entry.cycle) entry.cycle = p;
          }
        });
      }
    } catch {}

    const hrvDays = [...new Set(hrvRows.map(x => toDay(x.day || x.ts)).filter(Boolean))];
    inferCyclePhases(cycleStarts, hrvDays, map);

    const normalized = {};
    for (const [dk, entry] of Object.entries(map)) {
      const tags = BADGE_ORDER.filter(k => entry.tags.has(k));
      if (tags.length || entry.cycle) normalized[dk] = { tags, cycle: entry.cycle };
    }
    if (!dead) {
      rows.val = hrvRows;
      ctxMap.val = normalized;
    }
  };

  const plot = (all, k, cmap, active) => {
    const isR = k.startsWith('hrv_rmssd_ms');
    const valid = all.filter(r => `${r.metric}|${r.method}` === k && r.val > 0 && (r.sqi == null || r.sqi >= 85) && (r.dur == null || r.dur >= 60)).sort((a, b) => a.ts - b.ts);
    const map = new Map();
    valid.forEach(r => map.set(toDay(r.day || r.ts), r));
    const daily = [...map.values()], pts = daily.slice(-60), vf = r => isR ? r.ln : r.val;
    if (pts.length < 2) return t.small({ style: 'opacity:.8' }, 'Need ≥2 valid days in this isolated baseline to plot (trend starts Day 3).');

    const n = daily.length, lt = daily.at(-1).ts;
    const hasPartial = n >= 3, isBuilding14 = n < 14, isBuilding60 = n < 60;
    const wBase = daily.filter(r => lt - r.ts <= 60 * D).map(vf);
    const mBase = mean(wBase), sdBase = std(wBase);
    const swcLo = mBase - .5 * sdBase, swcHi = mBase + .5 * sdBase;
    const m7At = i => mean(daily.slice(0, i + 1).filter(r => daily[i].ts - r.ts <= 7 * D).map(vf));
    const off = daily.length - pts.length;

    const vs = pts.map(vf);
    const mn = Math.min(...vs, hasPartial ? swcLo : vs[0]) * .96;
    const mx = Math.max(...vs, hasPartial ? swcHi : vs[0]) * 1.04;
    const rng = mx - mn || 1;

    const hasCycle = pts.some(r => cmap[toDay(r.day || r.ts)]?.cycle);
    const H = hasCycle ? 128 : 112;
    const x0 = 10, W = 300, step = W / (pts.length - 1);
    const X = i => x0 + i * step;
    const Y = v => 80 - (v - mn) * 62 / rng;

    const statusText = !hasPartial
      ? `Building baseline · Day ${n}/14 (trend starts Day 3)`
      : isBuilding14
        ? `Building baseline · Day ${n}/14`
        : isBuilding60
          ? `Building baseline · Day ${n}/60`
          : '60-day baseline';
    const svgLabel = !hasPartial
      ? 'Building baseline · trend Day 3+'
      : isBuilding14
        ? 'Building baseline · provisional trend'
        : isBuilding60
          ? 'Building 60d baseline · 7d trend'
          : '60d SWC · 7d trend';

    const cycleRuns = [];
    if (hasCycle) {
      pts.forEach((r, i) => {
        const ph = cmap[toDay(r.day || r.ts)]?.cycle;
        if (!ph) return;
        const prev = cycleRuns.at(-1);
        if (prev && prev.ph === ph && prev.e === i - 1) prev.e = i;
        else cycleRuns.push({ ph, s: i, e: i });
      });
    }

    const activeRow = active ? pts.find(r => toDay(r.day || r.ts) === active) : null;
    const activeCtx = active ? cmap[active] : null;
    const presentTags = BADGE_ORDER.filter(tk => pts.some(r => cmap[toDay(r.day || r.ts)]?.tags?.includes(tk)));
    const presentCycles = Object.keys(CYCLE).filter(ck => pts.some(r => cmap[toDay(r.day || r.ts)]?.cycle === ck));

    return t.div({ style: 'display:grid;gap:6px' },
      t.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px' },
        t.span({
          style: `padding:2px 7px;border-radius:999px;font-weight:600;border:1px solid ${isBuilding14 ? '#d97706' : 'var(--ac)'};background:${isBuilding14 ? 'rgba(217,119,6,.12)' : 'rgba(128,128,128,.08)'};color:${isBuilding14 ? '#d97706' : 'var(--ac)'}`
        }, statusText),
        t.span({ style: 'opacity:.7' }, `${toDay(pts[0].day || pts[0].ts).slice(5)} → ${toDay(pts.at(-1).day || pts.at(-1).ts).slice(5)}`)
      ),
      S.svg({ viewBox: `0 0 320 ${H}`, style: `width:100%;height:${hasCycle ? 136 : 120}px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;display:block` },
        S.text({ x: 310, y: 11, 'text-anchor': 'end', 'font-size': 7.5, fill: isBuilding14 ? '#d97706' : 'var(--ac)', opacity: '.85' }, svgLabel),
        ...(hasPartial ? [
          S.rect({ x: x0, y: Y(swcHi), width: W, height: Math.max(2, Y(swcLo) - Y(swcHi)), fill: 'var(--ac)', opacity: isBuilding14 ? '.10' : '.18' }),
          ...(isBuilding14 ? [
            S.line({ x1: x0, y1: Y(swcHi), x2: x0 + W, y2: Y(swcHi), stroke: 'var(--ac)', 'stroke-width': .7, 'stroke-dasharray': '3 2', opacity: '.45' }),
            S.line({ x1: x0, y1: Y(swcLo), x2: x0 + W, y2: Y(swcLo), stroke: 'var(--ac)', 'stroke-width': .7, 'stroke-dasharray': '3 2', opacity: '.45' })
          ] : [])
        ] : []),
        ...pts.flatMap((r, i) => {
          const dk = toDay(r.day || r.ts), evs = cmap[dk]?.tags || [];
          if (!evs.length) return [];
          return [S.line({ x1: X(i), y1: Y(vf(r)), x2: X(i), y2: 86, stroke: BADGE[evs[0]].c, 'stroke-width': .9, 'stroke-dasharray': '2 2', opacity: '.45' })];
        }),
        S.polyline({ fill: 'none', stroke: 'var(--bd)', 'stroke-width': 1.1, points: pts.map((r, i) => `${X(i)},${Y(vf(r))}`).join(' ') }),
        ...(hasPartial ? [
          S.polyline({
            fill: 'none',
            stroke: 'var(--ac)',
            'stroke-width': 2.2,
            ...(isBuilding14 ? { 'stroke-dasharray': '4 2' } : {}),
            points: pts.map((_, i) => `${X(i)},${Y(m7At(off + i))}`).join(' ')
          })
        ] : []),
        ...pts.flatMap((r, i) => {
          const dk = toDay(r.day || r.ts), evs = cmap[dk]?.tags || [], isSel = active === dk;
          const cx = X(i), cy = Y(vf(r)), col = evs.length ? BADGE[evs[0]].c : 'var(--ac)';
          return [
            ...(isSel ? [S.circle({ cx, cy, r: 4.6, fill: 'none', stroke: col, 'stroke-width': 1.2 })] : []),
            S.circle({ cx, cy, r: evs.length ? 2.7 : 2.1, fill: col })
          ];
        }),
        S.line({ x1: x0, y1: 86, x2: x0 + W, y2: 86, stroke: 'var(--bd)', 'stroke-width': .8 }),
        ...pts.flatMap((r, i) => {
          const dk = toDay(r.day || r.ts), evs = cmap[dk]?.tags || [];
          if (!evs.length) return [];
          const cx = X(i), shown = evs.length > 2 ? [evs[0], '+'] : evs;
          return shown.flatMap((tk, idx) => {
            const cy = shown.length === 1 ? 98 : (idx === 0 ? 94 : 103);
            const fill = tk === '+' ? '#64748b' : BADGE[tk].c;
            const ch = tk === '+' ? `+${evs.length - 1}` : BADGE[tk].k;
            return [
              S.circle({ cx, cy, r: 3.8, fill }),
              S.text({ x: cx, y: cy, 'text-anchor': 'middle', dy: '.35em', 'font-size': tk === '+' ? 4.8 : 5.4, 'font-weight': 700, fill: '#fff' }, ch)
            ];
          });
        }),
        ...cycleRuns.flatMap(({ ph, s, e }) => {
          const half = Math.min(step / 2, 10);
          const rx1 = Math.max(x0, X(s) - half), rx2 = Math.min(x0 + W, X(e) + half), rw = Math.max(3, rx2 - rx1 - .8);
          const meta = CYCLE[ph];
          return [
            S.rect({ x: rx1, y: 113, width: rw, height: 10, rx: 2, fill: meta.c, opacity: '.24', stroke: meta.c, 'stroke-width': .6 }),
            ...(rw >= 11 ? [S.text({ x: rx1 + rw / 2, y: 118, 'text-anchor': 'middle', dy: '.35em', 'font-size': 6, 'font-weight': 600, fill: meta.c }, rw >= 42 ? meta.n : meta.k)] : [])
          ];
        }),
        ...pts.map((r, i) => {
          const dk = toDay(r.day || r.ts), c = cmap[dk], evs = c?.tags || [], cyc = c?.cycle;
          const v = vf(r), dip = hasPartial && v < swcLo;
          const half = Math.min(step / 2, 12), hx = Math.max(x0, X(i) - half), hw = Math.min(x0 + W, X(i) + half) - hx;
          const tip = [
            dk,
            isR ? `lnRMSSD ${r.ln.toFixed(2)} (${Math.round(r.val)} ms)` : `${r.val.toFixed(1)}`,
            dip ? 'Below SWC' : '',
            evs.length ? evs.map(tk => BADGE[tk].n).join(', ') : '',
            cyc ? `${CYCLE[cyc].n} phase` : ''
          ].filter(Boolean).join(' · ');
          return S.rect({
            x: hx, y: 14, width: Math.max(4, hw), height: H - 14,
            fill: 'transparent',
            style: 'cursor:pointer',
            onclick: () => { selDay.val = active === dk ? null : dk; }
          }, S.title(tip));
        })
      ),
      activeRow ? t.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px;padding:5px 8px;border:1px solid var(--bd);border-radius:6px;font-size:11px;background:var(--bg)' },
        t.span(
          t.strong(active),
          ` · ${isR ? `lnRMSSD ${activeRow.ln.toFixed(2)} (${Math.round(activeRow.val)} ms)` : activeRow.val.toFixed(1)}`,
          hasPartial && vf(activeRow) < swcLo ? t.span({ style: 'color:#e5484d;font-weight:600' }, ' · Below SWC') : '',
          activeCtx?.tags?.length ? ` · ${activeCtx.tags.map(tk => BADGE[tk].n).join(', ')}` : '',
          activeCtx?.cycle ? ` · ${CYCLE[activeCtx.cycle].n} phase` : ''
        ),
        t.button({ type: 'button', onclick: () => { selDay.val = null; }, style: 'border:0;background:none;color:inherit;cursor:pointer;font-size:13px;line-height:1;padding:0 2px' }, '×')
      ) : null,
      t.div({ style: 'display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;font-size:10.5px;opacity:.85' },
        ...(presentTags.length ? presentTags : BADGE_ORDER).map(tk =>
          t.span({ style: 'display:inline-flex;align-items:center;gap:4px' },
            t.span({ style: `display:inline-grid;place-items:center;width:14px;height:14px;border-radius:50%;background:${BADGE[tk].c};color:#fff;font-size:9px;font-weight:700` }, BADGE[tk].k),
            BADGE[tk].n
          )
        ),
        ...presentCycles.map(ck =>
          t.span({ style: 'display:inline-flex;align-items:center;gap:4px' },
            t.span({ style: `display:inline-block;width:10px;height:8px;border-radius:2px;background:${CYCLE[ck].c};opacity:.55;border:1px solid ${CYCLE[ck].c}` }),
            CYCLE[ck].n
          )
        )
      )
    );
  };

  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd);display:grid;gap:8px' }, () => {
    const ps = [...new Set(['hrv_rmssd_ms|ble', ...rows.val.map(r => `${r.metric}|${r.method}`)])];
    return t.div(
      t.label('Trend Baseline: ',
        t.select({
          onchange: e => {
            pair.val = e.target.value;
            selDay.val = null;
            emit('hrv:pair', pair.val);
          }
        }, ...ps.map(x => t.option({ value: x, selected: x === pair.val }, x.replace('|', ' · '))))
      ),
      t.div({ style: 'margin-top:8px' }, plot(rows.val, pair.val, ctxMap.val, selDay.val))
    );
  });

  unsubs.push(
    on('db:changed', load),
    on('hrv:pair', p => { if (p && pair.val !== p) { pair.val = p; selDay.val = null; } })
  );
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv').then(load);

  return { id: 'hrv-chart', view, dispose: () => { dead = true; unsubs.splice(0).forEach(u => u?.()); } };
};
