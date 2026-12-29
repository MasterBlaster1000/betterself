/**
 * @fileoverview std/str-kine.js — HR zone/TRIMP math, procedural lift grammar, strength set/plate/ramp logic, Kine METs, and cosine stick-figure interpolation.
 * Responsibility: Compute cardio/strength/Kine metrics, adaptive refresh triggers, and 2D stick-figure kinematics.
 * Side effects: None (pure stateless transforms).
 * Architectural context: Pure std/ micro-module dynamically loaded by cart/kinetic.js.
 * Dependencies: None.
 */
export const hrZones = (maxHr, rhr = null, useHrr = false) => {
  if (!maxHr || maxHr < 90) return { mode: 'rpe', bounds: [2, 4, 6, 8, 9, 10], labels: ['Z1 Easy', 'Z2 Talk', 'Z3 Tempo', 'Z4 Hard', 'Z5 Max'] };
  const pct = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
  const fn = useHrr && rhr ? p => Math.round(rhr + (maxHr - rhr) * p) : p => Math.round(maxHr * p);
  return { mode: useHrr && rhr ? 'hrr' : 'max', bounds: pct.map(fn) };
};

export const accumZones = (samples, bounds) => {
  const zones = new Uint32Array(5);
  let totalSec = 0;
  for (const s of samples || []) {
    const hr = s.hr ?? s, dt = s.dt ?? 1;
    if (hr <= 0 || dt <= 0) continue;
    let z = 0;
    while (z < 4 && hr >= bounds[z + 1]) z++;
    zones[z] += dt;
    totalSec += dt;
  }
  let trimp = 0;
  for (let i = 0; i < 5; i++) trimp += (i + 1) * (zones[i] / 60);
  return { zones, trimp: +trimp.toFixed(1), mins: +(totalSec / 60).toFixed(1) };
};

export const cardioRefresh = (hrSamples, curMax, curLthr) => {
  const props = [];
  if (!hrSamples?.length) return props;
  let run = 0, peak10 = 0;
  for (const s of hrSamples) {
    const hr = s.hr ?? s;
    if (curMax && hr >= curMax + 3) { run += s.dt ?? 1; peak10 = Math.max(peak10, hr); }
    else run = 0;
    if (run >= 10) { props.push({ field: 'hr.max', val: Math.round(peak10), prio: 2 }); break; }
  }
  if (hrSamples.length >= 1200) {
    let win = 0, best = 0;
    for (let i = 0; i < hrSamples.length; i++) {
      win += hrSamples[i].hr ?? hrSamples[i];
      if (i >= 1200) win -= hrSamples[i - 1200].hr ?? hrSamples[i - 1200];
      if (i >= 1199 && win / 1200 > best) best = win / 1200;
    }
    const est = Math.round(best * 0.95);
    if (curLthr && Math.abs(est - curLthr) >= 3) props.push({ field: 'hr.lthr', val: est, prio: 2 });
  }
  return props;
};

export const expandLifts = ({ implements: imps = [], angles = [], roots = [] }) => {
  const out = [];
  for (const im of imps) for (const an of angles) for (const rt of roots) {
    if (rt.denyImp?.includes(im.id) || rt.denyAng?.includes(an.id)) continue;
    out.push({
      id: `${im.id}_${an.id}_${rt.id}`,
      name: `${im.name} ${an.name} ${rt.name}`.replace(/\s+/g, ' ').trim(),
      equip: im.equip,
      muscles: rt.muscles
    });
  }
  return out;
};

export const setMetrics = (weight, reps, rir = null) => {
  const endurance = reps > 12;
  const rpe = rir == null ? null : Math.max(1, Math.min(10, 10 - rir));
  const est1rm = endurance || reps <= 0 || weight <= 0 ? 0 : +(weight * (1 + reps / 30)).toFixed(1);
  return { endurance, rpe, est1rm, vol: +(weight * reps).toFixed(1) };
};

export const plateStack = (target, bar = 20, plates = [25, 20, 15, 10, 5, 2.5, 1.25]) => {
  let rem = Math.max(0, (target - bar) / 2);
  const perSide = [];
  for (const p of plates) while (rem + 1e-6 >= p) { perSide.push(p); rem -= p; }
  const actual = +(bar + perSide.reduce((a, b) => a + b, 0) * 2).toFixed(2);
  return { bar, perSide, actual, delta: +(target - actual).toFixed(2) };
};

export const warmupRamp = (workW, bar = 20, step = 2.5) =>
  [0.4, 0.6, 0.75, 0.88].map((pct, i) => ({
    set: i + 1, reps: [8, 5, 3, 1][i],
    weight: Math.max(bar, Math.round((workW * pct) / step) * step)
  }));

export const strRefresh = ({ injuredDays = 0, weeksOverload = 0, rmGainPct = 0, swapRate14d = 0, equipDays = 0 }) => {
  const out = [];
  if (injuredDays >= 21) out.push({ field: 'injuries', prio: 1, reason: '21d_stale' });
  if (weeksOverload >= 8 || rmGainPct >= 10) out.push({ field: 'tier', prio: 2, reason: 'overload_tier' });
  if (swapRate14d > 0.4 || equipDays >= 90) out.push({ field: 'equip', prio: 3, reason: 'swap_or_stale' });
  return out;
};

export const kineKcal = (met, kg, mins) => ({
  kcal: Math.round((met * 3.5 * (kg || 70) / 200) * Math.max(0, mins)),
  activeKcalMode: 'passive'
});

export const poseSegments = (kfA, kfB, t, bones, w = 240, h = 240) => {
  const u = (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, t)))) / 2;
  const pts = kfA.map(([ax, ay], i) => [ax + (kfB[i][0] - ax) * u, ay + (kfB[i][1] - ay) * u]);
  return bones.map(([a, b]) => [pts[a][0] * w, pts[a][1] * h, pts[b][0] * w, pts[b][1] * h]);
};
