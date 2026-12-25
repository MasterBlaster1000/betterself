/**
 * @fileoverview Standalone Sleep Consistency Score (0–100) calculator and dashboard readiness widget combining circular bedtime/midpoint variability with duration and quality metrics.
 * Queries SQLite `sleep_logs` and `sleep_prefs` inside guarded blocks so it degrades gracefully if sibling tables are missing.
 * Subscribes to `db:changed` and `sleep:saved` to refresh scores and fire Social Jetlag (>45m) toast nudges, detaching all listeners on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, toast, on, navigate } = ctx, id = 'sleep-scs';
  const { div, small, meter } = T;
  const { max, min, abs, cos, sin, hypot, log, sqrt, round, PI } = Math, K = PI / 720;
  const logs = van.state([]), tgt = van.state(480);
  const tm = s => { const [h, m] = (s || '0:0').split(':'); return (+h * 60 + +m) % 1440; };
  const csd = a => { if (a.length < 2) return 0; const g = f => a.reduce((s, m) => s + f(m * K), 0) / a.length; return sqrt(max(0, -2 * log(max(1e-9, min(1, hypot(g(cos), g(sin))))))) / K; };
  const calc = () => {
    const pr = logs.val.filter(r => !r.is_nap), lt = pr[0]; if (!lt) return [0, 0, 0, 0, 0, 0, 0];
    const w7 = pr.filter(r => r.ts >= Date.now() - 6048e5), sb = csd(w7.map(r => tm(r.bed))), sm = csd(w7.map(r => (tm(r.bed) + r.dur / 2) % 1440)), cp = 0.6 * sb + 0.4 * sm;
    const sr = max(0, 1 - cp / 90) * 100, sd = max(0, 1 - abs(lt.dur - tgt.val) / 180) * 100, sq = (lt.qual - 1) * 25;
    return [round(0.4 * sr + 0.35 * sd + 0.25 * sq), sr, sd, sq, sb, sm, cp].map(n => +n.toFixed(1));
  };
  const load = async () => {
    try { logs.val = (await db.query('SELECT * FROM sleep_logs ORDER BY ts DESC LIMIT 60')) || []; } catch { logs.val = []; }
    try { tgt.val = JSON.parse((await db.query('SELECT v FROM sleep_prefs WHERE k=?', ['prefs']))?.[0]?.v || '{}').target || 480; } catch {}
  };
  load();
  const u = [
    on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load()),
    on('sleep:saved', async () => { await load(); const cp = calc()[6]; cp > 45 && toast(`Social Jetlag ${cp}m (>45m). Anchor wake.`, 'Sleep'); })
  ];
  const card = full => {
    const s = calc();
    return div({ style: 'border:1px solid var(--bd);padding:8px;border-radius:8px;cursor:pointer', onclick: () => navigate(id) },
      T.b(`SCS ${s[0]}/100`), meter({ min: 0, max: 100, value: s[0], style: 'width:100%' }),
      small(`Reg ${s[1]} · Dur ${s[2]} · Q ${s[3]} | σ ${s[6]}m`),
      full ? div(div(`σ_bed ${s[4]}m · σ_mid ${s[5]}m · Target ${tgt.val}m`), s[6] > 45 ? div({ style: 'color:var(--ac)' }, T.b('Social Jetlag >45m')) : '', small('Non-medical awareness only.')) : '');
  };
  return { id, dispose: () => u.forEach(x => x?.()), widget: { label: 'Sleep Readiness', view: () => div(() => card(0)) } };
};
