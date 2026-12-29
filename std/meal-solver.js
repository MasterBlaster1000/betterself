/**
 * @fileoverview std/meal-solver.js — Transitive recipe compiler, Two-Stage Hybrid Constraint Meal Solver (Beam Search + coordinate descent), One-Tap Swap, visual portion anchors, and Mode-3 NRF9.3/GI-GL scorer.
 * Responsibility: Compile canonical recipes and solve multi-day constrained meal plans deterministically in <300ms.
 * Side effects: None (pure stateless transforms).
 * Architectural context: Pure std/ micro-module dynamically loaded by cart/soma.js.
 * Dependencies: None.
 */
export const ANCHORS = { palm: 120, fist: 150, cupped: 80, thumb: 20 };

export const compileRecipes = (foods, core = [], proc = []) => {
  const fMap = new Map(foods.map(f => [f.id, f]));
  const build = r => {
    let kcal = 0, p = 0, c = 0, f = 0, cost = 0, aMask = 0, dMask = r.dMask ?? 0;
    for (const [id, g] of r.ing) {
      const it = fMap.get(id); if (!it) continue;
      const m = g / 100;
      kcal += it.kcal * m; p += it.p * m; c += it.c * m; f += it.f * m;
      cost += (it.cost || 0) * m; aMask |= (it.aMask || 0);
    }
    return { id: r.id, name: r.name, slot: r.slot, eMask: r.eMask || 0, dMask, aMask, batch: !!r.batch, kcal: Math.round(kcal), p: +p.toFixed(1), c: +c.toFixed(1), f: +f.toFixed(1), cost: +cost.toFixed(2), ing: r.ing };
  };
  const expanded = [];
  for (const t of proc) for (const b of t.bases) for (const pr of t.prots) for (const v of t.vegs)
    expanded.push({ id: `${t.id}_${b[0]}_${pr[0]}_${v[0]}`, name: `${pr[2]} & ${v[2]} ${t.name}`, slot: t.slot, eMask: t.eMask, dMask: t.dMask, batch: t.batch, ing: [[b[0], b[1]], [pr[0], pr[1]], [v[0], v[1]]] });
  return [...core, ...expanded].map(build);
};

const fitDay = (meals, tgt, budget = Infinity) => {
  const mul = meals.map(m => m.locked ? (m.mul || 1) : 1);
  const loss = ms => {
    let k = 0, p = 0, c = 0, f = 0, cost = 0;
    for (let i = 0; i < meals.length; i++) { const x = meals[i], s = ms[i]; k += x.kcal * s; p += x.p * s; c += x.c * s; f += x.f * s; cost += x.cost * s; }
    return Math.abs(k - tgt.kcal) + Math.abs(p - tgt.pG) * 6 + Math.abs(c - tgt.cG) * 2 + Math.abs(f - tgt.fG) * 4 + Math.max(0, cost - budget) * 400;
  };
  for (let step of [0.25, 0.1, 0.05])
    for (let i = 0; i < meals.length; i++) {
      if (meals[i].locked) continue;
      let best = loss(mul);
      for (const dir of [-1, 1]) {
        const cand = Math.max(0.5, Math.min(2.5, +(mul[i] + dir * step).toFixed(2)));
        const prev = mul[i]; mul[i] = cand;
        const l = loss(mul);
        if (l < best) best = l; else mul[i] = prev;
      }
    }
  return { meals: meals.map((m, i) => ({ ...m, mul: mul[i] })), score: loss(mul) };
};

export const solvePlan = (recipes, opts = {}) => {
  const { days = 7, target, aExcl = 0, dReq = 0, eAvail = 0xffff, locks = {}, dining = {}, bankDelta = 0, dayBudget = Infinity, beam = 6 } = opts;
  const pool = recipes.filter(r => !(r.aMask & aExcl) && (r.dMask & dReq) === dReq && (r.eMask & eAvail) === r.eMask);
  const bySlot = [0, 1, 2].map(s => pool.filter(r => r.slot === s));
  const unlockedDays = Array.from({ length: days }, (_, d) => d).filter(d => !locks[`d${d}`]);
  const bankPerDay = unlockedDays.length ? Math.round(bankDelta / unlockedDays.length) : 0;
  const plan = [];
  let leftover = null;
  for (let d = 0; d < days; d++) {
    const dTgt = { ...target, kcal: Math.max(1200, target.kcal + (locks[`d${d}`] ? 0 : bankPerDay) - (dining[d]?.kcal || 0)) };
    let frontier = [{ meals: [], score: 0 }];
    for (let s = 0; s < 3; s++) {
      const lk = locks[`${d}:${s}`];
      const cands = lk ? [{ ...lk, locked: true }] : (s === 1 && leftover ? [{ ...leftover, leftover: true }] : (bySlot[s].length ? bySlot[s] : pool).slice(0, 12));
      const next = [];
      for (const node of frontier) for (const c of cands) {
        const ms = [...node.meals, c];
        next.push(s === 2 ? fitDay(ms, dTgt, dayBudget) : { meals: ms, score: node.score + Math.abs(c.kcal - dTgt.kcal / 3) });
      }
      next.sort((a, b) => a.score - b.score);
      frontier = next.slice(0, beam);
    }
    const pick = frontier[0] || { meals: [], score: 0 };
    leftover = pick.meals[2]?.batch ? pick.meals[2] : null;
    plan.push({ day: d, meals: pick.meals, diningOut: dining[d] || null, locked: !!locks[`d${d}`] });
  }
  return plan;
};

export const swapSlot = (plan, d, s, recipes, opts) => {
  const cur = plan[d]?.meals[s];
  if (!cur || cur.locked) return plan;
  const alt = recipes.find(r => r.id !== cur.id && r.slot === s && !(r.aMask & (opts.aExcl || 0)) && (r.dMask & (opts.dReq || 0)) === (opts.dReq || 0) && (r.eMask & (opts.eAvail ?? 0xffff)) === r.eMask);
  if (!alt) return plan;
  const next = plan.slice(), meals = plan[d].meals.slice();
  meals[s] = alt;
  next[d] = { ...plan[d], meals: fitDay(meals, opts.target, opts.dayBudget).meals };
  return next;
};

export const scoreNutrition = (intake18, pack18, sex = 'm', giOn = false, giItems = []) => {
  const ref = new Float32Array(sex === 'f' ? pack18.fRef : pack18.mRef), ul = new Float32Array(pack18.ul);
  let enc = 0, lim = 0;
  const ulFlags = [];
  for (let i = 0; i < 18; i++) {
    const v = intake18[i] || 0, ratio = ref[i] ? Math.min(1, v / ref[i]) : 0;
    if (i < 9) enc += ratio * 100; else if (i < 12) lim += ref[i] ? Math.max(0, (v / ref[i]) - 1) * 100 : 0;
    if (ul[i] > 0 && v > ul[i]) ulFlags.push(pack18.names[i]);
  }
  const nrf = Math.max(0, Math.min(100, Math.round((enc / 9) - (lim / 3))));
  const gl = giOn ? +giItems.reduce((s, x) => s + ((x.gi || 50) * (x.availCarbG || 0)) / 100, 0).toFixed(1) : null;
  return { nrf, ulFlags, gl, giTag: gl == null ? null : gl <= 10 ? 'Low GL' : gl <= 19 ? 'Med GL' : 'High GL' };
};
