/**
* @fileoverview Ingests Tier 2 wearable HRV summaries (Garmin, Oura, Apple HealthKit) via the unified Health Sync hub to eliminate duplicate native bridge calls, retaining native fallback only for non-hub sources such as Fitbit.
* Preserves strict metric isolation by keeping HealthKit SDNN (`hrv_sdnn_ms`) separated from RMSSD (`hrv_rmssd_ms`) baselines, natural logs, and readiness scores.
* Performs idempotent SQLite upserts into `hrv_logs` using `state.hrvMeta` defaults, emits `biometrics:daily` on every upserted night and `hrv:pair` per metric/method batch, and tears down all listeners and pending writes inside `dispose()`.
 */
export default ({ tags: t, toast, db, native, state, emit, on, registry }) => {
  let dead = false;
  const offs = [];
  const HUB_SOURCES = new Set(['garmin', 'oura', 'healthkit']);

  const ready = Promise.resolve(
    db.run(
      'CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)',
      [],
      'hrv'
    )
  ).catch(() => null);

  const normSrc = s => {
    const k = String(s || '').toLowerCase().trim();
    if (!k) return '';
    if (k === 'hk' || k.includes('healthkit') || k.includes('apple')) return 'healthkit';
    if (k.includes('garmin')) return 'garmin';
    if (k.includes('oura')) return 'oura';
    if (k.includes('fitbit')) return 'fitbit';
    return k;
  };

  const toList = p => {
    if (!p || p.request || p.action === 'request') return [];
    if (Array.isArray(p)) return p;
    const nested = p.hrv || p.records || p.items || p.data || p.nights;
    if (Array.isArray(nested)) return nested;
    if (nested && typeof nested === 'object') return [nested];
    return typeof p === 'object' ? [p] : [];
  };

  const extractEntries = (payload, fallbackSrc = '') => {
    const out = [];
    for (const it of toList(payload)) {
      if (!it || typeof it !== 'object') continue;
      const src = normSrc(it.source || it.provider || payload?.source || payload?.provider || fallbackSrc);
      if (!src) continue;
      const isHK = src === 'healthkit';
      const expMetric = String(it.metric || '').toLowerCase();
      const hasSDNNField = it.hrv_sdnn_ms != null || it.sdnn != null;

      if (isHK || expMetric.includes('sdnn') || hasSDNNField) {
        const rawSDNN = it.hrv_sdnn_ms ?? it.sdnn ?? (isHK || expMetric.includes('sdnn') ? (it.value ?? it.hrv) : null);
        const val = +rawSDNN;
        if (Number.isFinite(val) && val > 0) {
          out.push({
            it,
            src,
            metric: 'hrv_sdnn_ms',
            method: isHK ? 'healthkit_sdnn' : `wearable_${src}_sdnn`,
            val
          });
        }
      }

      if (!isHK && !expMetric.includes('sdnn')) {
        const rawRMSSD = it.hrv_rmssd_ms ?? it.rmssd ?? (!hasSDNNField ? (it.value ?? it.hrv) : null);
        const val = +rawRMSSD;
        if (Number.isFinite(val) && val > 0) {
          out.push({
            it,
            src,
            metric: 'hrv_rmssd_ms',
            method: `wearable_${src}`,
            val
          });
        }
      }
    }
    return out;
  };

  const ingest = async (payload, fallbackSrc = '') => {
    if (dead) return 0;
    const entries = extractEntries(payload, fallbackSrc);
    if (!entries.length) return 0;
    await ready;
    if (dead) return 0;

    const m = state?.hrvMeta?.val || {};
    const pairs = new Set();
    let upserted = 0;

    for (const { it, src, metric, method, val } of entries) {
      if (dead) return upserted;
      const isSDNN = metric === 'hrv_sdnn_ms';
      const hasTime = Boolean(it.day || it.ts != null);
      const ts = it.ts != null
        ? +it.ts
        : (it.day ? Date.parse(`${String(it.day).slice(0, 10)}T00:00:00Z`) || Date.now() : Date.now());
      const day = typeof it.day === 'string' && /^\d{4}-\d{2}-\d{2}/.test(it.day)
        ? it.day.slice(0, 10)
        : new Date(ts).toJSON().slice(0, 10);
      const rawId = it.id != null ? String(it.id) : '';
      const id = rawId
        ? (rawId.includes(metric) ? rawId : `${metric}:${rawId}`)
        : (hasTime ? `${method}:${metric}:${day}` : crypto.randomUUID());

      const ln = !isSDNN && val > 0 ? +Math.log(val).toFixed(3) : null;
      const sc = ln !== null ? Math.max(0, Math.min(100, Math.round((ln - 1.5) / 4.5 * 100))) : null;
      const posture = it.posture || m.posture || 'supine';
      const dur = Math.round(it.dur || 300);
      const rpe = it.rpe || m.rpe || 5;

      await db.run(
        'INSERT INTO hrv_logs(id,ts,day,tier,method,metric,posture,dur,val,ln,score,rpe)VALUES(?,?,?,2,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET ts=excluded.ts,day=excluded.day,posture=excluded.posture,dur=excluded.dur,val=excluded.val,ln=excluded.ln,score=excluded.score,rpe=excluded.rpe WHERE hrv_logs.metric=excluded.metric',
        [id, ts, day, method, metric, posture, dur, val, ln, sc, rpe],
        'hrv'
      );
      if (dead) return upserted;

      upserted++;
      pairs.add(`${metric}|${method}`);
      emit('biometrics:daily', {
        id,
        day,
        ts,
        tier: 2,
        source: src,
        method,
        metric,
        value: val,
        hrv_rmssd_ms: isSDNN ? null : val,
        hrv_sdnn_ms: isSDNN ? val : null,
        ln,
        score: sc,
        posture,
        dur,
        rpe
      });
    }

    for (const pair of pairs) {
      if (dead) return upserted;
      emit('hrv:pair', pair);
    }
    return upserted;
  };

  const getHub = () =>
    registry?.get?.('health-sync') ||
    registry?.['health-sync'] ||
    registry?.get?.('healthSync') ||
    registry?.healthSync ||
    null;

  const sync = async src => {
    if (dead) return;
    const target = normSrc(src);
    const isHK = target === 'healthkit';
    const metric = isHK ? 'hrv_sdnn_ms' : 'hrv_rmssd_ms';
    const hub = getHub();

    if (!target || HUB_SOURCES.has(target) || hub?.sources?.includes?.(target)) {
      const req = {
        source: target || 'all',
        sources: target ? [target] : [...HUB_SOURCES],
        metric: target ? metric : 'hrv',
        domain: 'hrv',
        requester: 'hrv-wearables',
        request: true
      };
      const hubFn = hub?.sync || hub?.pull;
      if (typeof hubFn === 'function') {
        const r = await Promise.resolve(hubFn(req)).catch(() => null);
        if (dead) return;
        const n = await ingest(r, target);
        if (!n && !dead && r != null) {
          toast(`No ${target || 'wearable'} HRV records returned from Health Sync hub.`, 'Tier 2 Sync');
        }
        return;
      }
      emit('health:sync:request', req);
      if (!dead) toast(`Routed ${target || 'wearable'} HRV sync via Health Sync hub.`, 'Tier 2 Sync');
      return;
    }

    const r = await native?.health?.syncHRV?.({ source: target, metric }).catch(() => null);
    if (dead) return;
    const n = await ingest(r, target);
    if (!n && !dead) toast(`No ${target} (${metric}) records returned; use CSV/Manual import.`, 'Tier 2 Sync');
  };

  for (const ev of ['health:synced', 'health:hrv', 'health:data', 'health:sync']) {
    const off = on?.(ev, payload => {
      if (!dead) ingest(payload);
    });
    if (typeof off === 'function') offs.push(off);
  }

  const view = () => t.article(
    { style: 'padding:10px;border:1px solid var(--bd);display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
    t.strong('T2 Wearables: '),
    t.button({ onclick: () => sync('') }, 'Health Sync Hub'),
    ...['garmin', 'fitbit', 'oura', 'healthkit'].map(s =>
      t.button(
        {
          onclick: () => sync(s),
          title: HUB_SOURCES.has(s) ? 'Routed via Health Sync hub' : 'Direct/Hub wearable sync'
        },
        s === 'healthkit' ? 'HealthKit SDNN' : s
      )
    )
  );

  return {
    id: 'hrv-wearables',
    view,
    dispose: () => {
      dead = true;
      while (offs.length) {
        try {
          offs.pop()();
        } catch {}
      }
    }
  };
};
