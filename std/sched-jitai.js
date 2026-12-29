/**
 * @fileoverview Pure Quiet-Hours scheduler, lane-isolated conflict solver, and JITAI nudge evaluator.
 * Main responsibility: Sync Quiet Hours with sleep goals, resolve schedule overlaps with meal-lane
 * isolation and locked-slot protection, ripple missed workouts, and gate readiness-aware JITAI nudges.
 * Side effects: None (pure stateless).
 * Architectural context: Layer-2 std module consumed by core/kernel.js, cart/kinetic.js, cart/soma.js.
 * Dependencies: None.
 */
const MOD = 1440, wrap = (m) => ((m % MOD) + MOD) % MOD;

export const quietWindow = (prof = {}) => {
  const g = prof.goals || {}, wake = g.wakeTargetMin ?? 420, sleep = g.sleepMin ?? 480;
  const start = prof.quiet?.syncSleep === false ? (prof.quiet.start ?? 1350) : wrap(wake - sleep - (g.windMin ?? 30));
  const end = prof.quiet?.syncSleep === false ? (prof.quiet.end ?? wake) : wake;
  return { start, end };
};

export const inQuiet = (m, q) =>
  q.start < q.end ? (m >= q.start && m < q.end) : (m >= q.start || m < q.end);

const lane = (k) => (k === 'meal' || k === 'meal_plan' || k === 'batch_cook' ? 'meal' : 'act');

export const placeSlot = (slots, item, cfg = {}) => {
  const gap = cfg.gapM ?? 15, q = cfg.quiet || quietWindow(cfg.prof), myLane = lane(item.kind);
  const peers = slots.filter((s) => s.id !== item.id && s.day === item.day && lane(s.kind) === myLane);
  let t = item.start_m ?? 480;
  for (let i = 0; i < 96; i++, t = wrap(t + 15)) {
    const end = t + (item.dur_m || 30);
    if (!item.critical && (inQuiet(t, q) || inQuiet(wrap(end - 1), q))) continue;
    const hit = peers.find((p) => t < (p.start_m + p.dur_m + gap) && (end + gap) > p.start_m);
    if (!hit) return { ...item, start_m: t };
    if (hit.locked) continue;
    if ((item.prio ?? 2) < (hit.prio ?? 2)) return { ...item, start_m: t, displaced: hit.id };
  }
  return { ...item, start_m: item.start_m ?? 480, conflict: true };
};

export const rippleMissed = (slots, today, cfg = {}) => {
  const nextDay = (d) => new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10);
  const out = [...slots];
  for (let i = 0; i < out.length; i++) {
    const s = out[i];
    if (s.day < today && s.status !== 'done' && !s.locked && lane(s.kind) === 'act')
      out[i] = placeSlot(out, { ...s, day: nextDay(today) }, cfg);
  }
  return out;
};

export const evalJitai = (req, hist = [], cfg = {}, readiness = null) => {
  const now = req.nowMs ?? Date.now(), min = new Date(now).getHours() * 60 + new Date(now).getMinutes();
  const q = cfg.quiet || quietWindow(cfg.prof);
  if (!req.critical && inQuiet(min, q)) return { send: false, reason: 'quiet' };
  const dayStart = now - (now % 864e5);
  const todaySent = hist.filter((h) => h.ts >= dayStart);
  if (todaySent.length >= (cfg.dailyCap ?? 3)) return { send: false, reason: 'cap' };
  const lastSame = hist.filter((h) => h.id === req.id).reduce((a, b) => Math.max(a, b.ts), 0);
  if (now - lastSame < (cfg.cooldownMs ?? 144e5)) return { send: false, reason: 'cooldown' };
  const low = req.id === 'workout' && readiness?.tier === 'low' && req.intensity === 'high';
  return {
    send: true,
    title: low ? (req.lowTitle || 'Recovery Z1 / Mobility') : req.title,
    body: low ? (req.lowBody || 'Readiness is low — swap to light mobility or Z1.') : req.body
  };
};
