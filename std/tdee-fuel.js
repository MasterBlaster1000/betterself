/**
 * @fileoverview std/tdee-fuel.js — Validity-gated BMR/TDEE, Day-21+ adaptive EMA energy loop, carb periodization, direct-beverage hydration, and zero-hallucination vision meal resolution.
 * Responsibility: Compute deterministic energy/macro/fluid targets and resolve CV meal proposals against canonical USDA/EFSA records.
 * Side effects: None (pure stateless transforms).
 * Architectural context: Pure std/ micro-module dynamically loaded by cart/soma.js.
 * Dependencies: None.
 */
const VALID_BF = new Set(['DXA', 'BODPOD', 'MULTI_FREQ_BIA']);
const med = a => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length & 1 ? s[m] : (s[m - 1] + s[m]) / 2; };

export const calcBmr = ({ kg = 70, hCm = 175, age = 32, sex = 'm', bfPct = null, bfSrc = 'CONSUMER_BIA' }) => {
  if (VALID_BF.has(bfSrc) && bfPct > 3 && bfPct < 65) {
    const lbm = kg * (1 - bfPct / 100);
    return { bmr: Math.round(370 + 21.6 * lbm), eq: 'katch' };
  }
  return { bmr: Math.round(10 * kg + 6.25 * hCm - 5 * age + (sex === 'f' ? -161 : 5)), eq: 'mifflin' };
};

export const energyTargets = (prof, cfg = {}, day = {}) => {
  const wKg = day.med7Kg || prof.kg || 70, hM = (prof.hCm || 175) / 100, bmi = wKg / (hM * hM);
  const refKg = bmi >= 30 ? +(25 * hM * hM).toFixed(1) : wKg;
  const { bmr, eq } = calcBmr({ ...prof, kg: wKg });
  const baseTdee = Math.round(bmr * (cfg.pal || 1.45) + (cfg.emaAdj || 0)); // Anti-double-count: ignores passive session kcal
  const offset = Math.max(-600, Math.min(450, cfg.goalOffset || 0));
  const floor = prof.sex === 'f' ? 1200 : 1500;
  const kcal = Math.max(floor, baseTdee + offset);
  const highCarb = !!(cfg.carbPeriodize && ((day.srpe || 0) >= 300 || (day.trainMin || 0) >= 20));
  const pG = Math.round(refKg * (cfg.protPerKg || 1.8));
  let cPct = cfg.carbPct || 0.45;
  if (highCarb) cPct = Math.min(0.62, cPct * 1.15);
  const cG = Math.round((kcal * cPct) / 4);
  const fG = Math.max(Math.round(refKg * 0.6), Math.round((kcal - pG * 4 - cG * 4) / 9));
  const fluidMl = Math.round(refKg * 30 + ((day.trainMin || 0) / 60) * 500);
  return {
    wKg, refKg, bmr, eq, tdee: baseTdee, kcal, pG, cG, fG,
    badge: highCarb ? 'High-Carb Day' : 'Base',
    fluidMl, fluidLabel: 'Direct Beverages'
  };
};

export const adaptiveTdee = (days, curTdee, prevAdj = 0) => {
  if ((days?.length || 0) < 21) return { eligible: false, reason: 'day21_gate' };
  const active = days.slice(7), win = active.slice(-14); // Days 1-7 stabilization exclusion
  const foodDays = win.filter(d => d.foodComplete && d.kcal > 0);
  const w1 = win.slice(0, 7).filter(d => d.kg > 0).map(d => d.kg);
  const w2 = win.slice(7).filter(d => d.kg > 0).map(d => d.kg);
  if (foodDays.length < 11 || w1.length + w2.length < 6 || w1.length < 3 || w2.length < 3)
    return { eligible: false, reason: 'sufficiency_gate' };
  const meanKcal = foodDays.reduce((s, d) => s + d.kcal, 0) / foodDays.length;
  const deltaKg = med(w2) - med(w1);
  const implied = meanKcal - (deltaKg * 7700) / 7;
  const rawDelta = Math.max(-150, Math.min(150, Math.round((implied - curTdee) * 0.35)));
  return { eligible: true, delta: rawDelta, nextAdj: prevAdj + rawDelta, nextTdee: curTdee + rawDelta, deltaKg: +deltaKg.toFixed(2) };
};

export const resolveVisionMeal = (rawProposals, foodDb, userAllergenMask = 0, mealMin = null, medBedMin = null) => {
  const index = new Map((foodDb || []).map(f => [f.name.toLowerCase(), f]));
  const items = [], unresolved = [];
  let kcal = 0, p = 0, c = 0, f = 0, aMask = 0;
  for (const raw of rawProposals || []) {
    const clean = { label: String(raw?.label || '').trim(), grams: Math.max(0, Number(raw?.grams) || 0), volMl: Number(raw?.volMl) || 0, conf: Number(raw?.conf) || 0, bbox: raw?.bbox || null };
    const hit = index.get(clean.label.toLowerCase()) || (foodDb || []).find(x => x.aliases?.includes(clean.label.toLowerCase()));
    if (!hit) { unresolved.push(clean); continue; }
    const m = clean.grams / 100;
    const row = { ...clean, foodId: hit.id, src: hit.src || 'USDA_FDC', kcal: Math.round(hit.kcal * m), p: +(hit.p * m).toFixed(1), c: +(hit.c * m).toFixed(1), f: +(hit.f * m).toFixed(1), aMask: hit.aMask || 0 };
    kcal += row.kcal; p += row.p; c += row.c; f += row.f; aMask |= row.aMask;
    items.push(row);
  }
  const nearBed = mealMin != null && medBedMin != null && (((medBedMin - mealMin) % 1440) + 1440) % 1440 <= 180;
  return {
    blocked: unresolved.length > 0 || !items.length,
    unresolved, items,
    totals: { kcal: Math.round(kcal), p: +p.toFixed(1), c: +c.toFixed(1), f: +f.toFixed(1) },
    allergenHit: (aMask & userAllergenMask) !== 0, allergenMask: aMask,
    bedtimeFactor: !!(nearBed || (nearBed && kcal >= 600))
  };
};
