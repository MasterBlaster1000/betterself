/**
 * @fileoverview Bio-ingress, physiology, fuel solver & calendar orchestrator (cartridge 3/5).
 * Responsibility: BLE/GPS/wearables, HRV/readiness/AR(1)/12-muscle, TDEE/Modes 1-3, vision meals, Calendar.
 * Side effects: SQL/OPFS/state/liveMask/UI/bus via apply(); frees HW/URLs on dispose().
 * Context: core/kernel.js (zero sibling imports; policy/routes in packs/ui-facets).
 * Dependencies: hal(ble,geo,health,scan), std/*, packs/*.
 */
export async function init(ctx) {
  const { db, hal, state: S, std, apply } = ctx;
  const cfg = (await ctx.pack('ui-facets')).soma || { bio: ['hrv-stats', 'tdee-fuel', 'cal-ics'] }; urls = new Set(), hw = {};
  let rr = [], tHrv;

  const refresh = async () => { try { const [H, F, C] = await Promise.all(cfg.bio.map(std)), q = await db.query?.('soma'); const b = H.compute?.(q, S.profile); b && await apply(F.plan?.(q, S.profile, b, C.reconcile?.(q, b.ready, ctx.sched), cfg)); } catch (e) { console.warn('[soma]', e.message); } };

  const api = ctx.bind(cfg, {
    ble: async () => (await hal.ble.connect(p => (S.liveMask & 8 && p?.rr && rr.push(...p.rr), api.onBle?.(p)), () => api.onDrop?.(S.liveMask)), hw.ble = () => hal.ble.disconnect()),
    hrv: async (d = 60) => (rr = [], S.liveMask |= 8, hw.ble || await api.ble(), tHrv = setTimeout(() => (S.liveMask &= ~8, api.scoreRR(rr, d)), d * 1e3)),
    gps: async cb => { const { step } = await std('geo-codec'); let a, d; const w = hal.geo.watch(p => (a = p.paused ? null : ((d = step?.(a, p)) && cb(d), p))); hw.gps = w?.stop; },
    sync: async () => api.syncBatch?.(await hal.health.sync?.((await db.kv('backfill')) ? 7 : 60)),
    photo: async b => { const { webp, hits } = await api.matchPhoto(b); urls.add(URL.createObjectURL(webp)); await ctx.assets.put(webp); return hits; },
    barcode: () => hal.scan.barcode().then(api.vision)
  });

  await api.seed();
  const off = ctx.register(cfg, api, {
    'db:changed': t => /bio|sess|sched|cat/.test(t) && refresh(),
    'auth:changed': () => S.auth?.user && api.sync(),
    'native:action': a => a.id === 'alarm:dismiss' && S.profile.goals?.promptHrvOnWake && api.hrv(),
    'meal:proposed': api.vision, 'nutrition:plan': refresh, 'backup:restored': refresh
  });

  await refresh();
  const free = () => (clearTimeout(tHrv), hw.ble?.(), hw.gps?.(), S.liveMask &= ~8, urls.forEach(URL.revokeObjectURL), urls.clear());
  return { defer: free, dispose: () => (free(), off()) };
}
