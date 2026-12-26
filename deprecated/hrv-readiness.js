/**
 * @fileoverview Models isolated metric-and-method baselines to calculate 7-day rolling lnRMSSD/SDNN averages, coefficients of variation, 60-day SWC bands, 14-day calibration status, and fatigue nudges.
 * Supports 30-to-60-day backfilled wearable history from `wearable-sync.js` to clear the 14-day calibration gate immediately on Day 1 when historical data exists.
 * Publishes computed readiness metrics to `state.hrvReadiness`, `hrv:baseline-updated`, and `biometrics:daily` for `daily-readiness.js` without registering a duplicate Home dashboard widget.
 * Functions as a zero-import sibling cartridge that initializes `hrv_logs` idempotently and cleans up all event listeners in `dispose()`.
 */
export default ({ van: { state: $ }, tags: t, toast, db, state, emit, on }) => {
  const rows = $([]), pair = $('hrv_rmssd_ms|ble'), D = 864e5, unsubs = [];
  let dead = false, pinned = false, lastNudge = '', lastPub = '';

  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
  const std = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
  const isWearable = r => r?.tier === 'backfill' || r?.tier === 'wearable' || /wearable|backfill|sync|health|watch|oura|garmin|whoop|fitbit|polar|coros|suunto|samsung|ring/i.test(`${r?.method || ''} ${r?.flags || ''}`);
  const normMetric = (m, r) => {
    const s = String(m || '').toLowerCase();
    if (s === 'rmssd' || s.startsWith('hrv_rmssd')) return 'hrv_rmssd_ms';
    if (s === 'sdnn' || s.startsWith('hrv_sdnn')) return 'hrv_sdnn_ms';
    if (s) return s;
    return (r?.sdnn != null || r?.hrvSdnn != null || r?.hrv_sdnn_ms != null) && r?.rmssd == null && r?.hrvRmssd == null && r?.hrv_rmssd_ms == null ? 'hrv_sdnn_ms' : 'hrv_rmssd_ms';
  };
  const normRow = r => {
    const val = Number(r?.val);
    if (!Number.isFinite(val) || val <= 0) return null;
    const metric = normMetric(r.metric, r);
    const method = String(r.method || 'ble').toLowerCase();
    const rawTs = Number(r.ts);
    const day = r.day ? String(r.day).slice(0, 10) : Number.isFinite(rawTs) && rawTs > 0 ? new Date(rawTs).toISOString().slice(0, 10) : null;
    if (!day) return null;
    const ts = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : Date.parse(`${day}T07:00:00Z`);
    const ln = Number.isFinite(Number(r.ln)) && Number(r.ln) > 0 ? Number(r.ln) : metric.startsWith('hrv_rmssd_ms') ? Math.log(val) : null;
    return { ...r, val, metric, method, day, ts, ln };
  };

  const model = (all, k) => {
    const isR = k.startsWith('hrv_rmssd_ms');
    const valid = all.map(normRow).filter(r => {
      if (!r || `${r.metric}|${r.method}` !== k) return false;
      if (isWearable(r)) return r.sqi == null || Number(r.sqi) === 0 || Number(r.sqi) >= 85;
      return (r.sqi == null || Number(r.sqi) >= 85) && (r.dur == null || Number(r.dur) >= 60);
    }).sort((a, b) => (a.ts - b.ts) || ((a.tier === 'backfill' ? 0 : 1) - (b.tier === 'backfill' ? 0 : 1)));
    const map = new Map();
    valid.forEach(r => map.set(r.day, r));
    const daily = [...map.values()], vf = r => isR ? r.ln : r.val, latest = daily.at(-1) || null, lt = latest?.ts || Date.now();
    const w7Rows = daily.filter(r => lt - r.ts <= 7 * D), w60Rows = daily.filter(r => lt - r.ts <= 60 * D);
    const w7 = w7Rows.map(vf), w60 = w60Rows.map(vf);
    const m7 = mean(w7), cv7 = m7 ? 100 * std(w7) / m7 : 0, m60 = mean(w60), sd60 = std(w60), swcLo = m60 - .5 * sd60, swcHi = m60 + .5 * sd60;
    const m7At = i => mean(daily.slice(0, i + 1).filter(r => daily[i].ts - r.ts <= 7 * D).map(vf));
    const cal = w60Rows.length < 14;
    const backfilled = w60Rows.some(r => r.tier === 'backfill' || /backfill/i.test(String(r.flags || '')) || isWearable(r));
    const latestVal = latest ? vf(latest) : null;
    const score = latest?.score != null ? Number(latest.score) : (!cal && latestVal != null ? Math.round(Math.max(0, Math.min(100, 75 + 15 * (sd60 > 0 ? (latestVal - m60) / sd60 : 0)))) : null);
    const nudge = !cal && daily.length >= 2 && (latest.ts - daily.at(-2).ts) <= 2 * D && m7At(daily.length - 1) < swcLo && m7At(daily.length - 2) < swcLo && (Number(latest.rpe) || 0) >= 7;
    return { isR, daily, w7Count: w7Rows.length, w60Count: w60Rows.length, latest, latestVal, score, m7, cv7, m60, sd60, swcLo, swcHi, cal, backfilled, nudge };
  };

  const pickBestPair = all => {
    const keys = [...new Set(all.map(normRow).filter(Boolean).map(r => `${r.metric}|${r.method}`))];
    if (!keys.length) return pair.val;
    const cur = model(all, pair.val);
    if (!cur.cal) return pair.val;
    let best = pair.val, bm = cur;
    for (const k of keys) {
      const m = model(all, k);
      const better = (!m.cal && bm.cal)
        || (m.cal === bm.cal && m.isR !== bm.isR && m.isR)
        || (m.cal === bm.cal && m.isR === bm.isR && (m.w60Count > bm.w60Count || (m.w60Count === bm.w60Count && (m.latest?.ts || 0) > (bm.latest?.ts || 0))));
      if (better) { best = k; bm = m; }
    }
    return best;
  };

  const sync = () => {
    if (dead) return;
    if (!pinned) {
      const best = pickBestPair(rows.val);
      if (best && best !== pair.val) pair.val = best;
    }
    const m = model(rows.val, pair.val);
    const [metric, method] = pair.val.split('|');
    const swcStatus = m.cal ? 'calibrating' : m.m7 < m.swcLo ? 'below' : m.m7 > m.swcHi ? 'above' : 'within';
    const payload = {
      pair: pair.val,
      metric,
      method,
      day: m.latest?.day ?? null,
      ts: m.latest?.ts ?? null,
      score: m.score,
      val: m.latest ? +m.latest.val.toFixed(2) : null,
      ln: m.isR && m.latest ? +m.latest.ln.toFixed(4) : null,
      m7: +m.m7.toFixed(2),
      lnRmssd7d: m.isR && m.w7Count ? +m.m7.toFixed(3) : null,
      cv7: +m.cv7.toFixed(2),
      cv: +m.cv7.toFixed(2),
      m60: +m.m60.toFixed(2),
      sd60: +m.sd60.toFixed(2),
      swcLo: +m.swcLo.toFixed(2),
      swcHi: +m.swcHi.toFixed(2),
      swc: { mean: +m.m60.toFixed(2), sd: +m.sd60.toFixed(2), lo: +m.swcLo.toFixed(2), hi: +m.swcHi.toFixed(2), status: swcStatus },
      cal: m.cal,
      calibrated: !m.cal,
      calibration: { ready: !m.cal, days: m.w60Count, required: 14, backfilled: m.backfilled },
      days: m.w60Count,
      backfilled: m.backfilled,
      nudge: m.nudge,
      rpe: m.latest?.rpe ?? null
    };
    if (state) {
      if (state.hrvReadiness && typeof state.hrvReadiness === 'object' && 'val' in state.hrvReadiness) state.hrvReadiness.val = payload;
      else state.hrvReadiness = $(payload);
    }
    const sig = JSON.stringify(payload);
    if (sig !== lastPub) {
      lastPub = sig;
      emit('hrv:baseline-updated', payload);
      emit('biometrics:daily', { source: 'hrv-readiness', kind: 'hrv', day: payload.day, ts: payload.ts, hrv: payload, ...payload });
    }
    if (m.nudge && lastNudge !== m.latest?.day) {
      lastNudge = m.latest.day;
      emit('hrv:nudge', { pair: pair.val, m7: m.m7, swcLo: m.swcLo, rpe: m.latest.rpe });
      toast('7-day recovery trend is below your 60-day SWC band with elevated fatigue — consider active recovery, earlier bedtime, or reduced training volume.', 'Lifestyle Nudge');
    }
  };

  const ready = db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv')
    .then(() => db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_hrv_backfill ON hrv_logs(day, metric, method) WHERE tier = 'backfill'", [], 'hrv').catch(() => {}));

  const load = async () => {
    await ready;
    if (dead) return;
    const r = await db.query('SELECT * FROM hrv_logs ORDER BY ts DESC LIMIT 600');
    if (dead) return;
    rows.val = Array.isArray(r) ? r : r?.rows || [];
    sync();
  };

  const extractRecords = p => {
    if (!p || p.source === 'hrv-readiness' || p._origin === 'hrv-readiness') return [];
    if (Array.isArray(p)) return p;
    for (const k of ['history', 'records', 'rows', 'days', 'entries', 'samples', 'hrv']) {
      if (Array.isArray(p[k])) return p[k];
    }
    if (typeof p === 'object') return [p];
    return [];
  };

  const ingestBackfill = async (payload, forcedBackfill = true) => {
    if (dead || !payload || payload.source === 'hrv-readiness' || payload._origin === 'hrv-readiness') return;
    const list = extractRecords(payload);
    if (!list.length) return;
    await ready;
    if (dead) return;
    const existingIds = new Set(rows.val.map(r => r.id));
    const existingBackfill = new Set(rows.val.filter(r => r.tier === 'backfill').map(r => `${r.day}|${normMetric(r.metric, r)}|${String(r.method || '').toLowerCase()}`));
    const defMethod = String(payload.method || payload.source || payload.provider || payload.device || 'wearable').toLowerCase();
    let inserted = 0;
    for (const rec of list) {
      if (!rec || typeof rec !== 'object') continue;
      const rawVal = rec.val ?? rec.rmssd ?? rec.hrvRmssd ?? rec.hrv_rmssd_ms ?? rec.hrvMs ?? (typeof rec.hrv === 'number' ? rec.hrv : rec.hrv?.rmssd ?? rec.hrv?.val) ?? rec.sdnn ?? rec.hrvSdnn ?? rec.hrv_sdnn_ms;
      const val = Number(rawVal);
      if (!Number.isFinite(val) || val <= 0) continue;
      const metric = normMetric(rec.metric || payload.metric, rec);
      const method = String(rec.method || rec.source || rec.provider || rec.device || defMethod || 'wearable').toLowerCase();
      const rawTs = Number(rec.ts ?? rec.timestamp);
      const day = rec.day || rec.date ? String(rec.day || rec.date).slice(0, 10) : Number.isFinite(rawTs) && rawTs > 0 ? new Date(rawTs).toISOString().slice(0, 10) : null;
      if (!day) continue;
      const ts = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : Date.parse(`${day}T07:00:00Z`);
      const tier = rec.tier || (forcedBackfill || list.length > 1 || payload.backfill ? 'backfill' : 'wearable');
      const bk = `${day}|${metric}|${method}`;
      const id = rec.id || crypto.randomUUID();
      if (existingIds.has(id) || (tier === 'backfill' && existingBackfill.has(bk))) continue;
      const ln = Number.isFinite(Number(rec.ln)) && Number(rec.ln) > 0 ? Number(rec.ln) : metric.startsWith('hrv_rmssd_ms') ? +Math.log(val).toFixed(4) : null;
      const flags = rec.flags || (tier === 'backfill' ? 'wearable_backfill' : 'wearable_sync');
      await db.run(
        'INSERT OR IGNORE INTO hrv_logs(id,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [id, ts, day, tier, method, metric, rec.posture ?? null, rec.dur ?? rec.duration ?? null, rec.sqi ?? null, rec.raw ?? null, flags, val, ln, rec.score ?? null, rec.rpe ?? null, rec.adv ?? null],
        'hrv'
      );
      if (dead) return;
      existingIds.add(id);
      if (tier === 'backfill') existingBackfill.add(bk);
      inserted++;
    }
    if (inserted > 0) await load();
  };

  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd)' }, () => {
    const ps = [...new Set(['hrv_rmssd_ms|ble', pair.val, ...rows.val.map(normRow).filter(Boolean).map(r => `${r.metric}|${r.method}`)])], m = model(rows.val, pair.val);
    return t.div(
      t.label('Isolated Baseline: ', t.select({ onchange: e => { pinned = true; pair.val = e.target.value; sync(); emit('hrv:pair', pair.val); } }, ...ps.map(x => t.option({ value: x, selected: x === pair.val }, x.replace('|', ' · '))))),
      m.cal ? t.p(t.mark(`Calibrating Personal Baseline (${m.w60Count}/14 days)`)) : t.div({ style: 'display:flex;flex-wrap:wrap;gap:12px;margin:8px 0' },
        t.strong(m.isR ? `Readiness ${m.score ?? '—'}/100` : `SDNN ${m.latest?.val ?? '—'} ms`),
        t.span(`${m.isR ? 'ln(RMSSD)' : 'SDNN'} 7d: ${m.m7.toFixed(2)} (CV ${m.cv7.toFixed(1)}%)`),
        t.span(`60d SWC: ${m.swcLo.toFixed(2)}–${m.swcHi.toFixed(2)}`),
        m.m7 < m.swcLo ? t.mark('Below SWC') : m.m7 > m.swcHi ? t.mark('Above SWC') : t.mark('Within SWC'),
        m.backfilled ? t.small(`(${m.w60Count}d wearable history)`) : ''),
      m.nudge ? t.p({ style: 'padding:8px;border:1px solid var(--ac)' }, t.strong('Lifestyle Nudge: '), '7-day trend below 60-day SWC for ≥2 days with elevated fatigue — consider active recovery, earlier bedtime, or reduced training volume.') : '');
  });

  unsubs.push(
    on('db:changed', load),
    on('hrv:pair', p => { if (p && pair.val !== p) { pinned = true; pair.val = p; sync(); } }),
    on('wearable:backfill', p => ingestBackfill(p, true)),
    on('wearable:synced', p => ingestBackfill(p, true)),
    on('wearable:history', p => ingestBackfill(p, true)),
    on('biometrics:backfill', p => ingestBackfill(p, true)),
    on('biometrics:daily', p => ingestBackfill(p, false)),
    on('hrv:backfill', p => ingestBackfill(p, true))
  );

  ready.then(async () => {
    if (dead) return;
    await load();
    const pre = state?.wearableBackfill?.val ?? state?.wearableHistory?.val ?? state?.wearableBackfill ?? state?.wearableHistory;
    if (pre && !dead) await ingestBackfill(pre, true);
  });

  return { id: 'hrv-readiness', view, dispose: () => { dead = true; unsubs.splice(0).forEach(u => u?.()); } };
};
