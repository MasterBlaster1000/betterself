/**
 * @fileoverview Computes 28-day gated AR(1)-prewhitened correlations with Benjamini-Hochberg FDR correction between daily sRPE load and next-day biometrics.
 * It queries daily_load_ledger, updates null-safe state.loadInsights when available, and emits analytics:load_insights payloads.
 * Operating as a headless, air-gapped analytics cartridge, it recalculates on db:changed or analytics:sync and clears all listeners on dispose.
 */
export default ({ db, state, emit, on }) => {
  const { min, max, abs, sqrt, exp } = Math, N = 28;
  const M = [["sleep_min", "Next-Night Sleep", "m"], ["sleep_qual", "Sleep Quality", "pt"], ["rmssd_raw", "Next-AM RMSSD", "ms"]];
  const ctr = a => { const m = a.reduce((s, v) => s + v, 0) / a.length; return a.map(v => v - m); };
  const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0), cl = (v, m) => max(-m, min(m, v));
  const whiten = a => {
    const c = ctr(a), c0 = c.slice(0, -1), c1 = c.slice(1), d = dot(c0, c0);
    const p = d > 1e-9 ? cl(dot(c1, c0) / d, 0.95) : 0;
    return [p, ctr(c1.map((v, i) => v - p * c0[i]))];
  };
  const run = async () => {
    let list = [];
    try { list = await db.query(`SELECT * FROM daily_load_ledger ORDER BY day ASC`); } catch {}
    const by = new Map(list.map(r => [r.day, r]));
    const res = M.map(([k, lbl, u]) => {
      const x = [], y = [];
      for (const r of list) {
        const v = by.get(new Date(Date.parse(r.day) + 864e5).toISOString().slice(0, 10))?.[k];
        if (r.srpe_load != null && v != null) x.push(+r.srpe_load), y.push(+v);
      }
      const n = x.length;
      if (n < N) return { k, lbl, u, n, gated: true };
      const [px, dx] = whiten(x), [py, dy] = whiten(y);
      const sxy = dot(dx, dy), sxx = dot(dx, dx), syy = dot(dy, dy);
      const r = min(sxx, syy) > 1e-9 ? cl(sxy / sqrt(sxx * syy), 0.9999) : 0;
      const df = dx.length - 2, t = abs(r) * sqrt(df / (1 - r * r));
      const z = t * (1 - 0.25 / df) / sqrt(2 + t * t / df), c = 1 / (1 + 0.47047 * z);
      const p = min(1, c * (0.3480242 + c * (-0.0958798 + 0.7478556 * c)) * exp(-z * z));
      return { k, lbl, u, n, gated: false, r, b: sxx > 1e-9 ? 100 * sxy / sxx : 0, phi: [px, py], p };
    });
    const ok = res.filter(x => !x.gated).sort((a, b) => a.p - b.p);
    for (let i = ok.length, q = 1; i--;) ok[i].q = q = min(q, ok[i].p * ok.length / (i + 1)), ok[i].sig = q < 0.05;
    if (state.loadInsights) state.loadInsights.val = res;
    emit("analytics:load_insights", { minN: N, pipeline: "AR1-prewhitened+BH-FDR", insights: res });
  };
  const unsubs = [on("db:changed", run), on("analytics:sync", run)];
  return run(), { id: "load-analytics", dispose: () => unsubs.forEach(u => u?.()) };
};
