/**
 * @fileoverview Standalone sleep hygiene module offering an interactive bedroom environment checklist alongside collapsible, educational CBT-I-inspired guides.
 * Persists checklist toggles directly in the SQLite `sleep_prefs` table without coupling to or importing from sibling cartridges.
 * Listens to `db:changed` notifications to reflect external preference updates and removes its event subscription on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, on, navigate } = ctx, id = 'sleep-hygiene';
  const { div, article, input, label, details, summary, small, b, p } = T;
  const box = 'border:1px solid var(--bd);border-radius:8px;padding:8px;margin:6px 0';
  const chk = van.state({});
  let prefs = {};
  const load = async () => {
    const r = await db.query('SELECT v FROM sleep_prefs WHERE k=?', ['prefs']);
    if (r?.[0]) try { prefs = JSON.parse(r[0].v); chk.val = prefs.chk || {}; } catch {}
  };
  const init = (async () => { await db.run('CREATE TABLE IF NOT EXISTS sleep_prefs(k TEXT PRIMARY KEY,v TEXT)', [], id); await load(); })();
  const toggle = async (it, v) => {
    await init; chk.val = { ...chk.val, [it]: v }; prefs = { ...prefs, chk: chk.val };
    await db.run('INSERT OR REPLACE INTO sleep_prefs VALUES(?,?)', ['prefs', JSON.stringify(prefs)], id);
  };
  const off = on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load());
  const env = ['Dark / blackout curtains', 'Cool bedroom (16–19°C)', 'Quiet / low noise', 'Screens dimmed 45m pre-bed', 'Consistent morning light'];
  const cbti = [
    ['Stimulus Control (Educational)', 'Associate bed with sleep: if alert after ~20m, leave bed into dim light until drowsy.'],
    ['Sleep Window Efficiency (Educational)', 'Align time-in-bed closely with actual sleep duration to support sleep drive.'],
    ['Circadian Anchoring (Educational)', 'Anchor wake time within ±30m and get morning daylight soon after waking.']
  ];
  const view = () => div(
    article({ style: box }, b('Bedroom Environment Checklist'), () => div(...env.map(it => label({ style: 'display:block;margin:4px 0' }, input({ type: 'checkbox', checked: !!chk.val[it], onchange: e => toggle(it, e.target.checked) }), ' ', it)))),
    article({ style: box }, b('CBT-I-Inspired Hygiene Guides'), p(small('Educational lifestyle content only — NOT psychotherapy, clinical care, or medical diagnosis.')), ...cbti.map(([h, t]) => details({ style: 'margin:4px 0' }, summary(h), p(t)))));
  return { id, dispose: () => off?.(), command: { label: 'Sleep Hygiene', group: 'Lifestyle', keywords: ['hygiene', 'cbti'], run: () => navigate(id) } };
};
