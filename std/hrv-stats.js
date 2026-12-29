/**
 * @fileoverview std/hrv-stats.js — 5-beat median R-R scoring, partitioned HRV baselines, 5-signal readiness, 3-tier load, AR(1)+BH-FDR insights, 12-muscle recovery, and drift checks.
 * Responsibility: Compute validated physiological indices and statistical insights from raw biometric series.
 * Side effects: None (pure stateless transforms).
 * Architectural context: Pure std/ micro-module dynamically loaded by cart/soma.js.
 * Dependencies: None.
 */
const med = a => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length & 1 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
const erfc = x => { const t = 1 / (1 + 0.5 * Math.abs(x)), r = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))); return x >= 0 ? r : 2 - r; };

export const scoreRR = rrMs => {
  const clean = [], n = rrMs?.length || 0;
  let durMs = 0;
  for (let i = 0; i < n; i++) {
    const v = rrMs[i];
    durMs += v > 0 ? v : 0;
    const win = [];
    for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) if (j !== i) win.push(rrMs[j]);
    const m = win.length ? med(win) : v;
    if (v >= 300 && v <= 2000 && Math.abs(v - m) <= m * 0.2) clean.push(v);
  }
  const durS = +(durMs / 1000).toFixed(1), sqi = n ? +(clean.length / n * 100).toFixed(1) : 0;
  let ss = 0;
  for (let i = 1; i < clean.length; i++) ss += (clean[i] - clean[i - 1]) ** 2;
  const rmssd = clean.length > 1 ? +Math.sqrt(ss / (clean.length - 1)).toFixed(1) : 0;
  const mu = mean(clean);
  const sdnn = clean.length > 1 ? +Math.sqrt(clean.reduce((s, v) => s + (v - mu) ** 2, 0) / (clean.length - 1)).toFixed(1) : 0;
  const ok = durS >= 60 && sqi >= 80;
  return { ok, inspect: sqi < 80, lowConf: ok && sqi < 85, durS, sqi, rmssd, sdnn, meanHr: mu ? Math.round(60000 / mu) : 0, clean };
};

export const hrvBaseline = (rows, metric = 'rmssd', method = 'ble') => {
  const key = `${metric}:${method}`;
  const vals = rows.filter(r => `${r.metric}:${r.method}` === key && r.val > 0).slice(-60).map(r => Math.log(r.val));
  if (vals.length < 3) return { key, ready: false, z: 0, base: 0, n: vals.length };
  const b = med(vals), sd = Math.sqrt(mean(vals.map(v => (v - b) ** 2))) || 0.15;
  const cur = vals[vals.length - 1];
  return { key, ready: vals.length >= 7, z: +((cur - b) / sd).toFixed(2), base: +Math.exp(b).toFixed(1), n: vals.length };
};

export const dailyReadiness = ({ hrvZ = 0, rhrDelta = 0, sleepRatio = 1, acwr = 1, soreness = 0 }) => {
  const sHrv = Math.max(0, Math.min(100, 75 + hrvZ * 18));
  const sRhr = Math.max(0, Math.min(100, 85 - Math.max(0, rhrDelta) * 8));
  const sSlp = Math.max(0, Math.min(100, sleepRatio * 100));
  const sLod = Math.max(0, Math.min(100, 100 - Math.max(0, acwr - 1.2) * 80));
  const sSor = Math.max(0, Math.min(100, 100 - soreness * 20));
  const score = Math.round(sHrv * 0.3 + sRhr * 0.2 + sSlp * 0.25 + sLod * 0.15 + sSor * 0.1);
  return { score, tier: score < 55 ? 'low' : score < 78 ? 'mod' : 'high' };
};

export const calcLoad = daily => {
  let acute = 0, chronic = 0;
  for (const v of daily || []) { acute += (v - acute) * (2 / 8); chronic += (v - chronic) * (2 / 29); }
  const w7 = (daily || []).slice(-7), mu = mean(w7), sd = Math.sqrt(mean(w7.map(v => (v - mu) ** 2))) || 1;
  return { acute: +acute.toFixed(1), chronic: +chronic.toFixed(1), acwr: +(chronic ? acute / chronic : 1).toFixed(2), monotony: +(mu / sd).toFixed(2) };
};

const prewhiten = a => {
  const mu = mean(a), d = a.map(v => v - mu);
  let num = 0, den = 0;
  for (let i = 1; i < d.length; i++) { num += d[i] * d[i - 1]; den += d[i - 1] ** 2; }
  const phi = Math.max(-0.95, Math.min(0.95, den ? num / den : 0));
  return d.slice(1).map((v, i) => v - phi * d[i]);
};

export const ar1Insights = (seriesMap, target, minN = 28) => {
  if ((target?.length || 0) < minN) return [];
  const y = prewhiten(target), my = mean(y), sy = Math.sqrt(mean(y.map(v => (v - my) ** 2))) || 1;
  const raw = [];
  for (const [k, arr] of Object.entries(seriesMap || {})) {
    if (arr.length !== target.length) continue;
    const x = prewhiten(arr), mx = mean(x), sx = Math.sqrt(mean(x.map(v => (v - mx) ** 2))) || 1;
    let r = mean(x.map((v, i) => (v - mx) * (y[i] - my))) / (sx * sy);
    r = Math.max(-0.999, Math.min(0.999, r));
    const z = 0.5 * Math.log((1 + r) / (1 - r)) * Math.sqrt(Math.max(1, x.length - 3));
    raw.push({ key: k, r: +r.toFixed(3), p: erfc(Math.abs(z) / Math.SQRT2) });
  }
  raw.sort((a, b) => a.p - b.p);
  for (let i = raw.length - 1, prev = 1; i >= 0; i--) {
    prev = Math.min(prev, raw[i].p * raw.length / (i + 1));
    raw[i].q = +prev.toFixed(4);
  }
  return raw.filter(x => x.q <= 0.1);
};

export const muscleRecovery = (loads, hours, soreness = {}) => {
  const out = {};
  for (const k of Object.keys(loads || {})) {
    const h = hours?.[k] ?? 48, fat = Math.min(1, (loads[k] || 0) * Math.exp(-h / 36) + (soreness[k] || 0) * 0.15);
    out[k] = Math.round((1 - fat) * 100);
  }
  return out;
};

export const physioDrift = ({ rhr14, curRhr, kg7, curKg, steps28, goalSteps, wake28, targetWake }) => {
  const out = [];
  if (curRhr && rhr14 && Math.abs(rhr14 - curRhr) >= 4) out.push({ field: 'hr.rhr', val: Math.round(rhr14) });
  if (curKg && kg7 && (Math.abs(kg7 - curKg) >= 2 || Math.abs(kg7 - curKg) / curKg >= 0.03)) out.push({ field: 'bio.kg', val: +kg7.toFixed(1) });
  if (goalSteps && steps28 && (steps28 > goalSteps * 1.25 || steps28 < goalSteps * 0.65)) out.push({ field: 'goals.steps', val: Math.round(steps28 / 500) * 500 });
  if (targetWake != null && wake28 != null) {
    const diff = Math.abs((((wake28 - targetWake + 720) % 1440) + 1440) % 1440 - 720);
    if (diff > 45) out.push({ field: 'goals.wakeTargetMin', val: Math.round(wake28) % 1440 });
  }
  return out;
};
