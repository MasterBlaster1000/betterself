/**
 * @fileoverview Vault, Identity, Onboarding, Cloak, Backup & Reports.
 * Role: Day-0/30d drift, Passkeys/SSO, Paywall/RBAC UI, Guest/45d seed, consoles, photo vault, Store-ZIP, HTML/PDF.
 * Side effects: kv_cfg, vault_items, OPFS, prefs, pk_oauth; zeroes PIN/keys/RBAC & revokes URLs on guest:changed/dispose().
 * Context: Orchestrator #4 on core/kernel.js. Deps: lazy std/* & pack/*.
 */
export const policy = {
  facets: [['vault-tab', 0], ['act-cloak', 16], ['act-backup', 16]],
  actions: { photo: [32], coach: [16, 'role:mint', 'role_mint'], clin: [16], backup: [16], auth: [16] }
};
export function init(c) {
  let key, pin, sh;
  const { db, state: st, ui, assets: as, std: S, pack: P } = c, u = new Map();
  const lock = () => { pin?.fill(0); key = pin = sh = (sh?.close?.(), null); c.rbac.lock?.(); u.forEach(URL.revokeObjectURL); u.clear(); };
  const run = async r => (r?.lock && lock(), r?.sec && ({ key, pin } = r.sec), c.apply(r));
  const go = async (m, fn, ...a) => run(await (await S(m))[fn](...await Promise.all(a)));
  const view = async (id, x) => (sh?.close?.(), sh = ui.sheet(await ui.panel(id === 'day0-guest' ? 'day0' : id === 'vault-cloak' ? 'vault' : id, x?.act || {})));
  const api = {
    seed: () => go('seed45', 'build', P('seed-params')),
    url: async id => u.get(id) ?? u.set(id, URL.createObjectURL(await as.get(id))).get(id),
    persona: (id, d) => go('auth-l3', 'day0', id, P('ppp-personas'), d, st.profile),
    auth: (op, o) => go('auth-l3', 'exec', op, o, S('crypto'), db.kvMany(['auth_creds', 'pin_hash']), c.hal, sessionStorage),
    photo: async (op, f) => go('sql-spine', 'photoFx', op, op === 'add' ? as.put(await (await S('img-hsv')).stripWebP(f)) : op === 'purgeMeal' && db.col('meal_photo')),
    backup: async (op, f) => op === 'raw' ? ui.download('snap.sqlite', await c.opfs.snap())
      : go('zip-store', op, f, S('sql-spine'), op === 'zip' && db.safeDump(st.profile?.privacy?.photoBackup && c.can(32), as)),
    report: (d = 30, pdf) => go('report-html', 'reportFx', db.reportData(d), d, pdf)
  };
  const open = id => view(id, { c, api, unlocked: () => !!key });
  const off = [
    c.on('guest:changed', g => (lock(), g && api.seed())),
    c.on('paywall:open', p => view('paywall', { c, ...p })),
    c.on('db:changed', t => t?.includes('sessions') && st.profile?.persona && go('sql-spine', 'driftFx', db.recentKinds(30), st.profile.persona))
  ];
  ui.register('vault-tab', () => open(st.guestMode ? 'vault-cloak' : 'vault'));
  if (!st.profile?.persona) open(c.guest.autoOfferUnpaired && !c.mesh.paired ? 'day0-guest' : 'day0');
  return { policy, api, dispose() { lock(); off.forEach(f => f()); } };
}
