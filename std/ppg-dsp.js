/**
 * @fileoverview std/ppg-dsp.js — Pure Tier-4 optical PPG peak extraction, SVG inspector, and 5-min HRV DSP.
 * Responsibility: <24fps & finger-coverage PPG R-R extraction (280ms refractory), SVG beat plot, SDNN/pNN50, Poincaré SD1/SD2, DFA alpha-1 (n=4..16), and 4Hz Hann DFT LF/HF PSD.
 * Side effects: None (pure numeric & SVG geometry transforms).
 * Architectural context: Pure std/ module loaded on demand by opt/edge.js.
 * Dependencies: None (zero external/std imports).
 */
export const extractPpgRr = (frames = [], minFps = 24) => {
  if (frames.length < 30) return { ok: false, reason: 'SHORT', rr: [], fps: 0, sqi: 0 };
  const durS = (frames[frames.length - 1].t - frames[0].t) / 1000, fps = durS > 0 ? frames.length / durS : 0;
  if (fps < minFps) return { ok: false, reason: 'LOW_FPS', rr: [], fps: +fps.toFixed(1), sqi: 0 };
  let covered = 0, lastPeak = -1e9;
  const rr = [];
  for (let i = 1; i < frames.length - 1; i++) {
    const c = frames[i];
    if (c.r > 90 && c.r < 250) covered++;
    if (c.r > frames[i - 1].r && c.r >= frames[i + 1].r && c.t - lastPeak >= 280) {
      if (lastPeak > 0) { const dt = c.t - lastPeak; if (dt >= 300 && dt <= 2000) rr.push(Math.round(dt)); }
      lastPeak = c.t;
    }
  }
  const sqi = Math.round((covered / frames.length) * 100);
  return { ok: sqi >= 80 && rr.length >= 20, reason: sqi < 80 ? 'LOW_SQI' : null, rr, fps: +fps.toFixed(1), sqi };
};

export const buildRrSvg = (rr = [], bad = new Set(), w = 320, h = 120) => {
  if (!rr.length) return { pts: '', marks: [], min: 0, max: 0 };
  const min = Math.min(...rr), max = Math.max(...rr), span = (max - min) || 1;
  const xy = rr.map((v, i) => [+(i / Math.max(1, rr.length - 1) * w).toFixed(1), +(h - ((v - min) / span) * (h - 12) - 6).toFixed(1)]);
  return { pts: xy.map(p => p.join(',')).join(' '), marks: xy.flatMap((p, i) => bad.has(i) ? [{ i, x: p[0], y: p[1], v: rr[i] }] : []), min, max };
};

const dfa1 = rr => {
  const mean = rr.reduce((a, b) => a + b, 0) / rr.length, y = [];
  for (let i = 0, s = 0; i < rr.length; i++) y.push((s += rr[i] - mean));
  const lx = [], ly = [];
  for (let n = 4; n <= 16; n++) {
    const b = Math.floor(y.length / n); if (b < 2) break;
    let sse = 0, xm = (n - 1) / 2, xv = n * (n * n - 1) / 12;
    for (let k = 0; k < b; k++) {
      let ym = 0, xy = 0;
      for (let j = 0; j < n; j++) ym += y[k * n + j];
      ym /= n;
      for (let j = 0; j < n; j++) xy += (j - xm) * (y[k * n + j] - ym);
      const sl = xy / xv, ic = ym - sl * xm;
      for (let j = 0; j < n; j++) { const d = y[k * n + j] - (sl * j + ic); sse += d * d; }
    }
    lx.push(Math.log(n)); ly.push(0.5 * Math.log(sse / (b * n) || 1e-9));
  }
  const mx = lx.reduce((a, b) => a + b, 0) / lx.length, my = ly.reduce((a, b) => a + b, 0) / ly.length;
  let num = 0, den = 0;
  for (let i = 0; i < lx.length; i++) { num += (lx[i] - mx) * (ly[i] - my); den += (lx[i] - mx) ** 2; }
  return den ? +(num / den).toFixed(3) : 0;
};

const psdLfHf = rr => {
  const t = [0]; for (let i = 0; i < rr.length; i++) t.push(t[i] + rr[i] / 1000);
  const N = Math.floor(t[t.length - 1] * 4), x = new Float64Array(N);
  for (let i = 0, j = 0; i < N; i++) {
    const ts = i * 0.25; while (j < rr.length - 1 && t[j + 1] < ts) j++;
    const a = (ts - t[j]) / ((t[j + 1] - t[j]) || 1);
    x[i] = rr[j] + a * ((rr[j + 1] ?? rr[j]) - rr[j]);
  }
  const mu = x.reduce((a, b) => a + b, 0) / N, df = 4 / N, psd = [];
  for (let i = 0; i < N; i++) x[i] = (x[i] - mu) * 0.5 * (1 - Math.cos(6.2831853 * i / (N - 1)));
  let lf = 0, hf = 0;
  for (let k = Math.max(1, Math.floor(0.04 / df)); k <= Math.ceil(0.4 / df); k++) {
    const hz = k * df; let re = 0, im = 0;
    for (let n = 0; n < N; n++) { const ph = 6.2831853 * k * n / N; re += x[n] * Math.cos(ph); im -= x[n] * Math.sin(ph); }
    const p = (re * re + im * im) / (N * 4);
    psd.push([+hz.toFixed(3), +p.toFixed(2)]);
    if (hz >= 0.04 && hz < 0.15) lf += p * df; else if (hz >= 0.15 && hz <= 0.4) hf += p * df;
  }
  return { lf: +lf.toFixed(1), hf: +hf.toFixed(1), ratio: hf > 0 ? +(lf / hf).toFixed(2) : 0, psd };
};

export const analyzeHrvDsp = (rr = [], { durS = 0, sqi = 0 } = {}) => {
  if (durS < 300 || sqi < 95 || rr.length < 64) return { qualified: false, reason: 'REQUIRES_300S_95SQI' };
  const mu = rr.reduce((a, b) => a + b, 0) / rr.length;
  const sdnn = Math.sqrt(rr.reduce((a, v) => a + (v - mu) ** 2, 0) / (rr.length - 1));
  let sDiff = 0, nn50 = 0;
  const poincare = [];
  for (let i = 0; i < rr.length - 1; i++) { const d = rr[i + 1] - rr[i]; sDiff += d * d; if (Math.abs(d) > 50) nn50++; poincare.push([rr[i], rr[i + 1]]); }
  const sd1 = Math.sqrt(sDiff / (rr.length - 1)) / Math.SQRT2, sd2 = Math.sqrt(Math.max(0, 2 * sdnn * sdnn - sd1 * sd1));
  return {
    qualified: true, sdnn: +sdnn.toFixed(1), pnn50: +((nn50 / (rr.length - 1)) * 100).toFixed(1),
    sd1: +sd1.toFixed(1), sd2: +sd2.toFixed(1), poincare, alpha1: dfa1(rr), ...psdLfHf(rr),
    disclaimer: 'Not diagnostic ECG; spectral LF/HF and DFA alpha-1 are confounded by respiratory rate.'
  };
};
