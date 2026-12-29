/**
 * @fileoverview Isomorphic Web/Capacitor microkernel via swapped HAL.
 * Responsibility: #app boot, RBAC/entitle/paywall, liveMask, Profile/Sched/JITAI/Notify, Guest I/O, RPC, cartridge ABI.
 * Side effects: DOM/URL scrub, SQLite/OPFS/storage, WebRTC, pocketPlug.
 * Context: Zero-build ES2026 Layer-1 kernel.
 * Dependencies: @hal/{web,cap}, @std/{crypto,sql-spine,sched-jitai,ui-dsl,img-hsv}, @pack/ppp-personas.json.
 */
const G = globalThis, M = new Map(), B = new Map(), C = new Map();
const on = (e, f) => ((B.get(e) ?? B.set(e, new Set()).get(e)).add(f), () => B.get(e)?.delete(f));
const emit = (e, d) => B.get(e)?.forEach(f => f(d));
const std = k => M.get(k) ?? M.set(k, import(`@std/${k}.js`)).get(k);
const pack = k => M.get('p' + k) ?? M.set('p' + k, fetch(`./packs/${k}.json`).then(r => r.json())).get('p' + k);

export async function boot(doc = G.document) {
  const cfg = JSON.parse(doc?.getElementById('app')?.textContent || '{}');
  const [sql, cry, sch, ui, img] = await Promise.all('sql-spine crypto sched-jitai ui-dsl img-hsv'.split(' ').map(std));
  const { nav, state } = sql.parseBoot(G.location?.href), prefs = sql.prefs(G.localStorage);
  if (doc) {
    if (cfg.title) doc.title = cfg.title;
    if (prefs.ui_theme) doc.documentElement.style.colorScheme = prefs.ui_theme;
    G.history?.replaceState?.(null, '', location.pathname);
  }
  const hal = await (await import(`@hal/${cfg.mode === 'host' || G.Capacitor?.isNativePlatform?.() ? 'cap' : 'web'}.js`)).createHAL(cfg, state);
  await Promise.all([hal.sweepGuestOpfs?.(), hal.sql.batch(sql.ddl())]);

  const can = m => (state.activeRole.mask & m) === m;
  const io = { hal, pack, cfg, ui, can, on, emit, get: k => state[k], set: p => Object.assign(state, p) };
  for (const b of [sql.bindSpine, cry.bindAuthz, sch.bindCore]) Object.assign(io, b(io));
  const ctx = { ...hal, ...io, state, prefs, std, img };

  const mount = async (k, p = `@cart/${k}.js`) => C.get(k) ?? C.set(k, await (await import(p)).init(ctx)).get(k);
  const togglePack = (c, v) => v ? ctx.gate([0, c, 'pack'], () => mount(c, cfg.opt?.[c]))() : (C.get(c)?.dispose?.(), C.delete(c));
  await Promise.all([ctx.rbac.hydrate(nav.grant, nav.role), ctx.profile.hydrate()]);
  G.pocketPlug = { togglePack, mount, ctx };
  for (const k of cfg.core || ['kinetic', 'soma', 'vault']) await mount(k);
  nav.launch && emit('nav:change', nav);
  return ctx;
}
