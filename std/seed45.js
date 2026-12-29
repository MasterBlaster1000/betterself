/**
 * @fileoverview std/seed45.js — Deterministic 45-day correlated biophysical dataset generator.
 * Responsibility: Synthesize AR(1) HRV/sleep, R-R traces, 5.25km GPS loops, strength sets, body comp, nutrition/vision logs, pantry, schedule, and canonical kv_cfg.
 * Side effects: None (pure seeded generator returning table row arrays).
 * Architectural context: Pure std/ module loaded on demand by cart/vault.js for Guest Preview and onboarding demos.
 * Dependencies: None (consumes optional packs/seed-params.json object).
 */
const mkRng = s => () => ((s = (s + 0x6d2b79f5) | 0), Math.imul(s ^ (s >>> 15), 1 | s) >>> 0) / 4294967296;
const g = r => Math.sqrt(-2 * Math.log(r() || 1e-6)) * Math.cos(6.2832 * r());
const loopGps = (lat = 50.11, lon = 8.68, pts = 60) => Array.from({ length: pts + 1 }, (_, i) => {
  const a = (i / pts) * 6.2832;
  return [+(lat + 0.0075 * Math.sin(a)).toFixed(5), +(lon + 0.0117 * Math.cos(a)).toFixed(5), +(110 + 14 * Math.sin(a * 2)).toFixed(1)];
});

export const seed45 = (p = {}, endMs = 1767225600000) => {
  const days = p.days || 45, DAY = 864e5, r = mkRng(p.seed || 451337);
  const daily_bio = [], sessions = [], catalog = [], schedule = [];
  const muscles = ['quads', 'hams', 'glutes', 'calves', 'chest', 'back', 'delts', 'biceps', 'triceps', 'core', 'forearms', 'traps'];
  let hrv = p.hrvBase || 58, kg = p.kgBase || 74.2;

  for (let i = 0; i < days; i++) {
    const day = new Date(endMs - (days - 1 - i) * DAY).toISOString().slice(0, 10);
    hrv = Math.max(28, +(0.62 * hrv + 0.38 * (p.hrvBase || 58) + g(r) * 5.5).toFixed(1));
    const slp = Math.round(435 + (hrv - 58) * 1.1 + g(r) * 22);
    kg = +(kg - 0.012 + g(r) * 0.14).toFixed(2);
    daily_bio.push(
      { day, kind: 'hrv', key: 'rmssd:ble', val: hrv, meta: { sqi: 96, durS: 90 } },
      { day, kind: 'sleep', key: 'total', val: slp, meta: { bedMin: 1380, wakeMin: 405 } },
      { day, kind: 'steps', key: 'daily', val: Math.round(8800 + g(r) * 2100), meta: {} },
      { day, kind: 'body', key: 'weight', val: kg, meta: { bfPct: 16.4, bfSrc: 'CONSUMER_BIA' } },
      { day, kind: 'intake', key: 'food', val: Math.round(2320 + g(r) * 160), meta: { p: 155, c: 255, f: 74, fluidMl: 2550 } },
      { day, kind: 'nutrition', key: 'adherence', val: i % 6 ? 92 : 76, meta: { planDay: i + 1 } },
      { day, kind: 'soreness', key: '12m', val: 0, meta: Object.fromEntries(muscles.map((m, k) => [m, (i + k) % 4])) }
    );
    if (i % 3 === 0) sessions.push({ id: `s_c_${i}`, day, kind: 'cardio', durMin: 30, srpe: 6, meta: { distM: 5250, trimp: 68, gps: loopGps() } });
    if (i % 2 === 1) sessions.push({ id: `s_s_${i}`, day, kind: 'strength', durMin: 45, srpe: 7, meta: { sets: [{ ex: 'bb_back_squat', kg: 80 + Math.floor(i / 4) * 2.5, reps: 5, rir: 2 }] } });
  }
  const lastDay = new Date(endMs).toISOString().slice(0, 10);
  daily_bio.push(
    { day: lastDay, kind: 'hrv_rr', key: 'research_320s', val: 320, meta: { rr: Array.from({ length: 320 }, () => Math.round(980 + g(r) * 32)), sqi: 98 } },
    { day: lastDay, kind: 'hrv_rr', key: 'ectopic_75s', val: 75, meta: { rr: Array.from({ length: 75 }, (_, k) => k === 30 ? 480 : Math.round(960 + g(r) * 28)), sqi: 84 } },
    { day: lastDay, kind: 'meal', key: 'lunch_vision', val: 640, meta: { source: 'vision_confirmed', fdcId: '171077', label: 'Grilled Chicken Bowl', p: 52, c: 64, f: 18 } }
  );
  catalog.push({ id: 'pan_1', kind: 'pantry', name: 'Greek Yogurt', meta: { grams: 450, expDay: new Date(endMs + 2 * DAY).toISOString().slice(0, 10) } });
  schedule.push(
    { id: 'sch_bc', day: lastDay, kind: 'meal', start_m: 1080, dur_m: 45, prio: 2, meta: { mode: 'batch_cook', locked: true } },
    { id: 'sch_lo', day: new Date(endMs + DAY).toISOString().slice(0, 10), kind: 'meal', start_m: 750, dur_m: 20, prio: 2, meta: { mode: 'leftover', locked: true } }
  );
  const kv_cfg = [
    { k: 'profile', v: { v: 1, persona: 'hybrid', units: 'metric', bio: { birthYear: 1991, sex: 'm', kg: 74, hCm: 179 }, hr: { max: 186, rhr: 52 }, goals: { steps: 9000, sleepMin: 450, wakeTargetMin: 405 }, privacy: { cohortShare: false, photoBackup: false } } },
    { k: 'nutri_cfg', v: { mode: 2, cvMode: 'on-device', zeroRetention: true, savePhoto: false, giOn: false, allergens: 0 } }
  ];
  return { kv_cfg, catalog, schedule, sessions, daily_bio };
};
