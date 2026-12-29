/**
 * @fileoverview std/cal-ics.js — Unified cross-domain calendar layout projections, drag/block-shift scheduling, auto-reconcile, readiness auto-adapt, and RFC 5545 .ics export.
 * Responsibility: Project multi-domain calendar views, transform schedules safely around locked meals, and serialize valid .ics files.
 * Side effects: None (pure stateless transforms).
 * Architectural context: Pure std/ micro-module dynamically loaded by cart/soma.js.
 * Dependencies: None.
 */
const toIso = t => new Date(t).toISOString().slice(0, 10);
const parseIso = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
export const addDays = (iso, n) => toIso(parseIso(iso) + n * 86400000);

export const projectCalendar = (view, anchorIso, { schedule = [], sessions = [], bio = [] } = {}) => {
  const t = parseIso(anchorIso), dow = (new Date(t).getUTCDay() + 6) % 7;
  let start = anchorIso, count = 7;
  if (view === 'month') {
    const m0 = Date.UTC(+anchorIso.slice(0, 4), +anchorIso.slice(5, 7) - 1, 1);
    start = toIso(m0 - ((new Date(m0).getUTCDay() + 6) % 7) * 86400000);
    count = 42;
  } else if (view === 'week' || view === 'strip7') {
    start = toIso(t - dow * 86400000);
    count = 7;
  } else if (view === 'agenda') {
    count = 14;
  }
  const byDay = new Map();
  const cell = d => { if (!byDay.has(d)) byDay.set(d, { day: d, planned: [], done: [], bio: {} }); return byDay.get(d); };
  for (let i = 0; i < count; i++) cell(addDays(start, i));
  for (const r of schedule) if (byDay.has(r.day)) cell(r.day).planned.push(r);
  for (const s of sessions) if (byDay.has(s.day)) cell(s.day).done.push(s);
  for (const b of bio) if (byDay.has(b.day)) cell(b.day).bio[b.kind] = b;
  const cells = [...byDay.values()];
  return view === 'agenda' ? cells.filter(c => c.planned.length || c.done.length) : cells;
};

export const shiftSchedule = (items, targetIds, deltaDays = 0, deltaMin = 0) => {
  const set = new Set(Array.isArray(targetIds) ? targetIds : [targetIds]);
  return (items || []).map(r => {
    if (!set.has(r.id) || (r.kind === 'meal' && r.locked)) return r;
    const start_m = r.start_m == null ? null : Math.max(0, Math.min(1439, r.start_m + deltaMin));
    return { ...r, day: addDays(r.day, deltaDays), start_m };
  });
};

export const reconcileDay = (schedRows, sessRows) => {
  const used = new Set(), matched = [], missed = [];
  for (const r of schedRows || []) {
    if (r.kind === 'meal') continue;
    const hit = (sessRows || []).find(s => !used.has(s.id) && (s.sched_id === r.id || (s.day === r.day && s.kind === r.kind)));
    if (hit) { used.add(hit.id); matched.push({ sched_id: r.id, sessionId: hit.id, status: 'done' }); }
    else if (r.status !== 'done') missed.push(r);
  }
  return { matched, missed };
};

export const autoAdaptPlan = (schedRows, readinessTier) =>
  (schedRows || []).map(r => {
    if (readinessTier !== 'low' || r.kind === 'meal' || r.locked || r.status === 'done') return r;
    const spec = r.spec || {};
    if (r.kind === 'cardio' && spec.intensity === 'high')
      return { ...r, title: 'Z1 Recovery / Mobility', spec: { ...spec, loadMul: 0.65, adapted: 'low_readiness' } };
    return { ...r, spec: { ...spec, loadMul: +(Math.min(spec.loadMul || 1, 0.75)).toFixed(2), adapted: 'low_readiness' } };
  });

const esc = s => String(s || '').replace(/[\\;,\n]/g, m => (m === '\n' ? '\\n' : '\\' + m));
const dtUtc = (day, min = 480) => {
  const h = String(Math.floor(min / 60) % 24).padStart(2, '0'), m = String(min % 60).padStart(2, '0');
  return `${day.replace(/-/g, '')}T${h}${m}00`;
};

export const toIcs = (events, prodId = '-//Pocket//UnifiedCalendar//EN') => {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${prodId}`, 'CALSCALE:GREGORIAN'];
  for (const e of events || []) {
    const sm = e.start_m ?? 480, em = sm + (e.dur_m || 45);
    lines.push(
      'BEGIN:VEVENT', `UID:${esc(e.id)}@pocket.local`, `DTSTAMP:${stamp}`,
      `DTSTART:${dtUtc(e.day, sm)}`, `DTEND:${dtUtc(e.day, em)}`,
      `SUMMARY:${esc(e.title || e.kind)}`, `CATEGORIES:${esc(e.kind || 'workout')}`,
      ...(e.notes ? [`DESCRIPTION:${esc(e.notes)}`] : []),
      'END:VEVENT'
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
};
