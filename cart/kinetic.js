/**
 * @fileoverview Kinetic orchestrator (Cardio, Strength, Kine).
 * Responsibility: Polymorphic Session VM, intervals, 1038+ catalog, PBs, OSM/FIT/GPX/TCX I/O, paginated CRUD, deep-launch, JITAI, Fuel badge.
 * Side effects: Spine writes; liveMask/clock/audio/wake/cast/visibility; emits training:load, challenge:proof, cv:open; full cleanup on dispose().
 * Context: Logical cartridge 2/5; core/kernel.js enforces RBAC, entitlements, paywall immunity & refreshes declaratively.
 * Dependencies: ctx ABI; lazy @std/{geo-codec,osm-svg,str-kine}, @pack/{lift-grammar,kine-moves}; zero sibling imports.
 */
const M = { cardio: 1, strength: 2, kine: 4 };

export const meta = {
  id: 'kinetic',
  facets: [['home-recent', 'home', 3, 2], ['kinetic', 'nav', 0, 2], ['act-quick', 'quick', 0, 16]],
  actions: { own: [16], plan: [4], exp: [2, 'opt-in:pro-lab', 'batch_export'], cv: [16, 'opt-in:studio', 'cv_form'], pub: [12, 'role:mint', 'team_pub'] },
  refreshes: [['hr.max', 2, 'hr10s>=max+3'], ['hr.lthr', 2, 't20*.95>=3'], ['injuries', 1, 'd>=21'], ['tier', 2, 'orm8w'], ['equip', 3, 'swap>.4|d>=90']]
};

export function init(c) {
  const { db, state: S, bus, clock: K, notify: N, jitai: J, std, can } = c, ac = new AbortController();
  let r, sk, u, raf, cast, wake, off = [];
  const FX = { live: [N, 'live'], notify: [N, 'send'], bump: [K, 'bump'], pause: [K, 'pause'], jitai: [J, 'record'], emit: [bus, 'emit'] };
  const fx = l => l?.forEach(([k, ...a]) => k === 'say' ? c.audio.duck(() => c.audio.say(...a)) : FX[k]?.[0][FX[k][1]](...a));
  const fuel = (e = S.energyTarget) => can(1) && e ? `${e.carbDay ? 'High-Carb' : 'Base'}·${e.fluidMl}ml` : '';
  const flush = () => u && (clearTimeout(u[1]), db.del('sessions', u[0]), u = 0);
  const stop = () => r && (S.liveMask &= ~M[r.kind], K.stop(r.id), N.live(r.id, 0), cancelAnimationFrame(raf), cast?.close?.(), wake?.release?.(), r = cast = wake = 0);

  const launch = async o => {
    stop(); S.pendingLaunch = null; sk ||= await std('str-kine');
    const q = sk.prep(o, S, await db.one('daily_bio', { kind: 'rhr' }));
    q.ensure && await c.profile.ensure(q.ensure, q.opts);
    r = sk.session(o, S, o.tpl_id && await db.one('catalog', { id: o.tpl_id }), q.pack && await c.pack(q.pack));
    S.liveMask |= M[r.kind]; await c.hal.wake?.lock?.(); wake = c.hal.wake; await db.kv('ckpt_active', r);
    K.start(r.id, t => fx(sk.tick(r, t, fuel())));
    if (r.kind === 'kine') cast = sk.cast(r, c.audio.gainNode, id => (raf = id));
  };

  const finish = async srpe => {
    if (!r) return;
    const f = sk.finish(r, srpe, r.kind === 'cardio' && await std('geo-codec'), S, can(8)), sid = await db.put('sessions', f.rec);
    f.sched && await db.patch('schedule', f.sched, { status: 'done', session_id: sid });
    await db.kv('ckpt_active', null); fx(f.fx); stop();
  };

  for (const e of ['nav:change', 'ble:hr', 'kine:cv-rep', 'notify:action', 'native:action'])
    off.push(bus.on(e, d => e === 'nav:change' ? M[S.pendingLaunch?.kind] && launch(S.pendingLaunch) : fx(sk?.event(r, e, d))));
  const v = () => fx(sk?.event(r, 'vis', document.hidden)), s = { signal: ac.signal };
  document.addEventListener('visibilitychange', v, s); addEventListener('blur', v, s);
  db.kv('ckpt_active').then(x => M[x?.kind] && launch(x));

  return {
    api: {
      launch, finish, fuel, ripple: c.sched.rippleMissed,
      page: (o = 0, kind = 'cardio') => db.page('sessions', { kind }, o, 25),
      quick: x => db.put('sessions', { ...x, quick: 1 }),
      plan: p => c.sched.plan({ ...p, prio: p.kind === 'kine' ? 3 : p.prio }),
      del: id => (flush(), u = [id, setTimeout(flush, 8e3)], c.ui.toast('Deleted', { undo: () => u && (clearTimeout(u[1]), u = 0) })),
      io: (m, d) => std('geo-codec').then(g => g[m](d)),
      map: (e, p) => std('osm-svg').then(g => g.edit(e, p)),
      cv: () => bus.emit('cv:open', { midSet: !!(S.liveMask & 6) }),
      nudge: () => J.propose({ id: 'workout', low: S.dailyReadiness?.tier === 'low' && 'Z1/mobility' })
    },
    dispose: () => (flush(), stop(), ac.abort(), off.forEach(f => f()), off = [])
  };
}
