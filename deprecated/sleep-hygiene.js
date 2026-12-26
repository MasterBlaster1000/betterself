/**
 * @fileoverview Standalone sleep hygiene module surfacing dynamic, high-impact CBT-I-inspired tips when elevated sleep onset latency (>30 min) or Social Jetlag (>45 min) is detected from `sleep-scs.js`, while keeping the interactive bedroom environment checklist accessible via a secondary button.
 * Persists checklist toggles idempotently in the SQLite `sleep_prefs` table without coupling to or importing from sibling cartridges.
 * Observes `ctx.state`, SCS events, and `db:changed` notifications, and cleans up all event subscriptions on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, on, state, navigate, registry } = ctx, id = 'sleep-hygiene';
  const { div, article, input, label, details, summary, small, b, p, button, span, ul, li } = T;
  const box = 'border:1px solid var(--bd);border-radius:8px;padding:8px;margin:6px 0';
  const alertBox = 'border:1px solid var(--warn, #d97706);border-left:4px solid var(--warn, #d97706);border-radius:8px;padding:10px;margin:6px 0;background:color-mix(in srgb, var(--warn, #d97706) 8%, transparent)';
  const pill = 'display:inline-block;font-size:12px;padding:2px 8px;border-radius:999px;border:1px solid var(--warn, #d97706);margin:0 6px 6px 0';
  const btnSec = 'background:transparent;color:inherit;border:1px solid var(--bd);border-radius:6px;padding:6px 10px;cursor:pointer;font-size:13px';

  const chk = van.state({});
  const metrics = van.state({ onset: null, sjl: null });
  const showChecklist = van.state(false);
  let prefs = {}, disposed = false;

  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : null));
  const unwrap = x => (x && typeof x === 'object' && 'val' in x ? x.val : x);
  const parseObj = x => {
    const u = unwrap(x);
    if (typeof u === 'string') { try { return JSON.parse(u); } catch { return null; } }
    return u && typeof u === 'object' ? u : null;
  };
  const pickMin = (obj, minKeys, hrKeys) => {
    for (const k of minKeys) { const v = num(unwrap(obj[k])); if (v !== null) return v; }
    for (const k of hrKeys) { const v = num(unwrap(obj[k])); if (v !== null) return v * 60; }
    return null;
  };
  const ONSET_MIN = ['onsetLatency', 'onset_latency', 'onsetMin', 'onset_min', 'sol', 'solMin', 'sol_min', 'latency', 'latencyMin', 'latency_min', 'avgOnset', 'avgOnsetLatency', 'avgLatency'];
  const ONSET_HR = ['onsetHours', 'onset_hours', 'latencyHours', 'latency_hours'];
  const SJL_MIN = ['socialJetlag', 'social_jetlag', 'sjl', 'sjlMin', 'sjl_min', 'socialJetlagMin', 'social_jetlag_min', 'jetlag', 'jetlagMin', 'jetlag_min'];
  const SJL_HR = ['socialJetlagHours', 'social_jetlag_hours', 'sjlHours', 'sjl_hours'];

  const extractMetrics = (raw, depth = 0) => {
    const o = parseObj(raw);
    if (!o || depth > 2) return { onset: null, sjl: null };
    let onset = pickMin(o, ONSET_MIN, ONSET_HR);
    let sjl = pickMin(o, SJL_MIN, SJL_HR);
    if (onset === null || sjl === null) {
      for (const k of ['metrics', 'scs', 'sleepScs', 'sleep_scs', 'summary', 'latest', 'data', 'detail', 'v', 'payload']) {
        if (o[k] == null) continue;
        const sub = extractMetrics(o[k], depth + 1);
        if (onset === null && sub.onset !== null) onset = sub.onset;
        if (sjl === null && sub.sjl !== null) sjl = sub.sjl;
      }
    }
    return { onset, sjl };
  };

  const toClockMin = v => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      if (v > 1e11) { const d = new Date(v); return d.getHours() * 60 + d.getMinutes(); }
      if (v >= 0 && v <= 1440) return v;
    }
    if (typeof v === 'string') {
      const m = v.match(/(\d{1,2}):(\d{2})/);
      if (m) return (+m[1]) * 60 + (+m[2]);
      const d = new Date(v);
      if (!Number.isNaN(d.getTime())) return d.getHours() * 60 + d.getMinutes();
    }
    return null;
  };

  const deriveFromLogs = rows => {
    if (!Array.isArray(rows) || !rows.length) return { onset: null, sjl: null };
    const onsets = [], workMids = [], freeMids = [];
    for (const r of rows) {
      const m = extractMetrics(r);
      if (m.onset !== null && onsets.length < 7) onsets.push(m.onset);
      const bed = toClockMin(r.bed ?? r.bedtime ?? r.bed_time ?? r.sleep_start ?? r.start_ts ?? r.start);
      const wake = toClockMin(r.wake ?? r.waketime ?? r.wake_time ?? r.sleep_end ?? r.end_ts ?? r.end);
      const dtRaw = r.date ?? r.day ?? r.sleep_date ?? r.end_ts ?? r.start_ts ?? r.created_at;
      if (bed !== null && wake !== null && dtRaw != null) {
        const dt = new Date(typeof dtRaw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dtRaw) ? `${dtRaw}T12:00:00` : dtRaw);
        if (!Number.isNaN(dt.getTime())) {
          const adjBed = bed > wake ? bed - 1440 : bed;
          const mid = (adjBed + wake) / 2;
          const dow = dt.getDay();
          const isFree = r.is_free ?? r.isFree ?? r.is_weekend ?? r.isWeekend ?? (dow === 0 || dow === 6);
          (isFree ? freeMids : workMids).push(mid);
        }
      }
    }
    const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
    return {
      onset: onsets.length ? Math.round(mean(onsets)) : null,
      sjl: freeMids.length && workMids.length ? Math.round(Math.abs(mean(freeMids) - mean(workMids))) : null
    };
  };

  const readLiveState = () => {
    const s = state || {};
    const reg = registry?.get?.('sleep-scs') ?? registry?.['sleep-scs'];
    const sources = [
      s.sleepScs, s.scs, s['sleep-scs'], s.sleepMetrics, s.sleep,
      reg?.state, reg?.metrics, typeof reg?.getMetrics === 'function' ? reg.getMetrics() : null
    ];
    let onset = null, sjl = null;
    for (const src of sources) {
      const m = extractMetrics(src);
      if (onset === null && m.onset !== null) onset = m.onset;
      if (sjl === null && m.sjl !== null) sjl = m.sjl;
    }
    return { onset, sjl };
  };

  const loadMetricsFromDb = async (prefRows) => {
    let onset = null, sjl = null;
    for (const row of prefRows || []) {
      const m = extractMetrics(row?.v);
      if (onset === null && m.onset !== null) onset = m.onset;
      if (sjl === null && m.sjl !== null) sjl = m.sjl;
    }
    if (onset === null || sjl === null) {
      try {
        const tbls = await db.query(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('sleep_scs','sleep_metrics','sleep_logs','sleep_entries','sleep_sessions')"
        );
        const names = new Set((tbls || []).map(t => t.name));
        for (const t of ['sleep_scs', 'sleep_metrics']) {
          if (!names.has(t) || (onset !== null && sjl !== null)) continue;
          const r = await db.query(`SELECT * FROM ${t} ORDER BY rowid DESC LIMIT 1`);
          if (r?.[0]) {
            const m = extractMetrics(r[0]);
            if (onset === null && m.onset !== null) onset = m.onset;
            if (sjl === null && m.sjl !== null) sjl = m.sjl;
          }
        }
        for (const t of ['sleep_logs', 'sleep_entries', 'sleep_sessions']) {
          if (!names.has(t) || (onset !== null && sjl !== null)) continue;
          const r = await db.query(`SELECT * FROM ${t} ORDER BY rowid DESC LIMIT 14`);
          const m = deriveFromLogs(r);
          if (onset === null && m.onset !== null) onset = m.onset;
          if (sjl === null && m.sjl !== null) sjl = m.sjl;
        }
      } catch {}
    }
    if (!disposed && (onset !== null || sjl !== null)) metrics.val = { onset, sjl };
  };

  const load = async () => {
    const rows = await db.query(
      "SELECT k, v FROM sleep_prefs WHERE k IN ('prefs','scs','sleep-scs','sleep_scs','metrics','sleep_metrics')"
    );
    if (disposed) return;
    const prefRow = rows?.find(r => r.k === 'prefs');
    if (prefRow) {
      try { prefs = JSON.parse(prefRow.v); chk.val = prefs.chk || {}; } catch {}
    }
    await loadMetricsFromDb(rows);
  };

  const init = (async () => {
    await db.run('CREATE TABLE IF NOT EXISTS sleep_prefs(k TEXT PRIMARY KEY,v TEXT)', [], id);
    await load();
  })();

  const toggle = async (it, v) => {
    await init;
    const next = { ...chk.val, [it]: v };
    chk.val = next;
    prefs = { ...prefs, chk: next };
    await db.run(
      'INSERT INTO sleep_prefs(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v',
      ['prefs', JSON.stringify(prefs)],
      id
    );
  };

  const offs = [];
  if (typeof on === 'function') {
    offs.push(on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load()));
    for (const ev of ['sleep:scs', 'sleep-scs:updated', 'sleep:metrics', 'scs:updated']) {
      offs.push(on(ev, e => {
        if (disposed) return;
        const m = extractMetrics(e?.detail ?? e);
        if (m.onset !== null || m.sjl !== null) {
          metrics.val = {
            onset: m.onset ?? metrics.val.onset,
            sjl: m.sjl ?? metrics.val.sjl
          };
        }
      }));
    }
  }

  const env = ['Dark / blackout curtains', 'Cool bedroom (16–19°C)', 'Quiet / low noise', 'Screens dimmed 45m pre-bed', 'Consistent morning light'];
  const cbti = [
    ['Stimulus Control (Educational)', 'Associate bed with sleep: if alert after ~20m, leave bed into dim light until drowsy.'],
    ['Sleep Window Efficiency (Educational)', 'Align time-in-bed closely with actual sleep duration to support sleep drive.'],
    ['Circadian Anchoring (Educational)', 'Anchor wake time within ±30m and get morning daylight soon after waking.']
  ];
  const onsetTips = [
    ['Apply the 20-Minute Rule', 'If still awake after ~20 minutes, leave bed for a quiet, dimly lit activity and return only when drowsy to break bed–wakefulness conditioning.'],
    ['Delay Bedtime Until Sleepy', 'Go to bed only when genuinely sleepy (heavy eyelids), not merely fatigued—avoid stretching time-in-bed to chase sleep.'],
    ['60-Minute Cognitive Wind-Down', 'Close work, dim screens, and offload tomorrow’s tasks onto paper at least an hour before bed so rumination stays out of bed.']
  ];
  const sjlTips = [
    ['Lock One Daily Wake Anchor', 'Keep weekend wake time within ±30–45 minutes of weekday wake time—a fixed rise time stabilizes circadian phase faster than early bedtimes.'],
    ['Immediate Morning Daylight', 'Get 15–30 minutes of bright outdoor light within 30 minutes of waking, especially on free days, to prevent phase delay.'],
    ['Swap Sleep-Ins for Brief Naps', 'If recovering sleep debt on weekends, use a single 20-minute early-afternoon nap rather than shifting wake time by over an hour.']
  ];

  const view = () => div(
    () => {
      const live = readLiveState(), m = metrics.val;
      const onset = live.onset ?? m.onset, sjl = live.sjl ?? m.sjl;
      const highOnset = onset !== null && onset > 30;
      const highSjl = sjl !== null && sjl > 45;
      if (!highOnset && !highSjl) {
        if (onset === null && sjl === null) return div({ style: 'display:none' });
        const parts = [];
        if (onset !== null) parts.push(`Onset Latency: ${Math.round(onset)}m`);
        if (sjl !== null) parts.push(`Social Jetlag: ${Math.round(sjl)}m`);
        return div({ style: `${box};font-size:13px` }, b('CBT-I Signal Check: '), span(parts.join(' · '), ' (within target thresholds)'));
      }
      const sections = [];
      if (highOnset) {
        sections.push(
          div({ style: 'margin-top:6px' },
            b('Elevated Onset Latency (>30m) — Stimulus Control & Sleep Drive'),
            ul({ style: 'margin:4px 0 6px 18px;padding:0' }, ...onsetTips.map(([h, t]) => li({ style: 'margin:4px 0' }, b(h, ': '), t)))
          )
        );
      }
      if (highSjl) {
        sections.push(
          div({ style: 'margin-top:6px' },
            b('Elevated Social Jetlag (>45m) — Circadian Anchoring'),
            ul({ style: 'margin:4px 0 6px 18px;padding:0' }, ...sjlTips.map(([h, t]) => li({ style: 'margin:4px 0' }, b(h, ': '), t)))
          )
        );
      }
      return article({ style: alertBox },
        div({ style: 'margin-bottom:4px' }, b('High-Impact CBT-I Tips')),
        div(
          highOnset ? span({ style: pill }, `Onset Latency: ${Math.round(onset)}m (>30m)`) : span({ style: 'display:none' }),
          highSjl ? span({ style: pill }, `Social Jetlag: ${Math.round(sjl)}m (>45m)`) : span({ style: 'display:none' })
        ),
        ...sections,
        p({ style: 'margin:4px 0 0' }, small('Triggered dynamically from Sleep SCS metrics. Educational lifestyle tips only — not medical advice.'))
      );
    },
    div({ style: 'display:flex;align-items:center;gap:8px;margin:8px 0' },
      button({
        type: 'button',
        style: btnSec,
        onclick: () => (showChecklist.val = !showChecklist.val)
      }, () => {
        const done = env.filter(it => !!chk.val[it]).length;
        return `${showChecklist.val ? 'Hide' : 'Open'} Bedroom Checklist (${done}/${env.length})`;
      })
    ),
    () => showChecklist.val
      ? article({ style: box },
          b('Bedroom Environment Checklist'),
          div(...env.map(it => label({ style: 'display:block;margin:4px 0' }, input({ type: 'checkbox', checked: !!chk.val[it], onchange: e => toggle(it, e.target.checked) }), ' ', it)))
        )
      : div({ style: 'display:none' }),
    article({ style: box },
      b('CBT-I-Inspired Hygiene Guides'),
      p(small('Educational lifestyle content only — NOT psychotherapy, clinical care, or medical diagnosis.')),
      ...cbti.map(([h, t]) => details({ style: 'margin:4px 0' }, summary(h), p(t)))
    )
  );

  return {
    id,
    view,
    dispose: () => {
      disposed = true;
      while (offs.length) { try { offs.pop()?.(); } catch {} }
    },
    command: { label: 'Sleep Hygiene', group: 'Lifestyle', keywords: ['hygiene', 'cbti'], run: () => navigate(id) }
  };
};
