/**
 * @fileoverview Isomorphic Web/Capacitor microkernel via swapped HAL.
 * Responsibility: #app boot, RBAC/entitle/paywall, liveMask, Profile/Sched/JITAI/Notify, Guest I/O, RPC, cartridge ABI.
 * Side effects: DOM/URL scrub, SQLite/OPFS/storage, WebRTC, pocketPlug.
 * Context: Zero-build ES2026 Layer-1 kernel.
 * Dependencies: @hal/{web,cap}, @std/{crypto,sql-spine,sched-jitai,ui-dsl,img-hsv}, @pack/ppp-personas.json.
 */
const G = globalThis, M = new Map(), B = new Map(), V = new Map(), K = 'pk_db';
const on = (e, f) => ((B.get(e) ?? B.set(e, new Set()).get(e)).add(f), () => B.get(e)?.delete(f));
const emit = (e, d) => B.get(e)?.forEach(f => f(d));
const std = k => M.get(k) ?? M.set(k, import(`@std/${k}.js`)).get(k);
const pack = k => M.get('p' + k) ?? M.set('p' + k, fetch(`./packs/${k}.json`).then(r => r.json())).get('p' + k);

const mkDb = s => {
  const T = t => (s[t] ||= []), sv = t => { try { G.localStorage?.setItem(K, JSON.stringify(s)); } catch {} emit('db:changed', t); };
  const eq = q => r => Object.entries(q).every(([k, v]) => r[k] === v);
  const kv = async (k, v) => {
    const a = T('kv_cfg'), r = a.find(x => x.k === k);
    if (v === undefined) return r?.v ?? null;
    r ? (r.v = v) : a.push({ k, v }); sv('kv_cfg'); return v;
  };
  return {
    kv, kvMany: ks => Promise.all(ks.map(k => kv(k))).then(vs => Object.fromEntries(ks.map((k, i) => [k, vs[i]]))),
    all: T, dump: () => s,
    one: (t, q) => T(t).find(eq(q)) || null,
    page: (t, q = {}, o = 0, l = 25) => T(t).filter(eq(q)).slice(o, o + l),
    put: (t, r) => (r = { id: r.id || `${t[0]}${Date.now()}${Math.random().toString(36).slice(2, 5)}`, ...r }, T(t).push(r), sv(t), r.id),
    patch: (t, i, p) => { const r = T(t).find(x => x.id === i); r && (Object.assign(r, p), sv(t)); },
    del: (t, i) => (s[t] = T(t).filter(x => x.id !== i), sv(t)),
    load: d => (Object.assign(s, d), sv('sessions,daily_bio,catalog,schedule,kv_cfg')),
    batch: () => 1, exec: () => 1, read: () => new TextEncoder().encode(JSON.stringify(s))
  };
};

export async function boot(doc = G.document) {
  const cfg = JSON.parse(doc?.getElementById('app')?.textContent || '{}');
  const [sql, , sch, U, img] = await Promise.all(['sql-spine', 'crypto', 'sched-jitai', 'ui-dsl', 'img-hsv'].map(std));
  let s = {}; try { s = JSON.parse(G.localStorage?.getItem(K) || '{}'); } catch {}
  const db = mkDb(s), as = new Map();
  const st = { title: cfg.title || 'Pocket', activeRole: { role: 'owner', mask: 63 }, liveMask: 0, profile: (await db.kv('profile')) || {}, caps: new Set(), pendingLaunch: null, guestMode: false };
  const mg = sql.migrateKvCfg(Object.fromEntries(db.all('kv_cfg').map(r => [r.k, r.v])));
  if (mg.set.nutri_cfg && !(await db.kv('nutri_cfg'))) await db.kv('nutri_cfg', mg.set.nutri_cfg);
  const cap = cfg.mode === 'host' || G.Capacitor?.isNativePlatform?.();
  const H = await import(`@hal/${cap ? 'cap' : 'web'}.js`);
  const hal = cap ? H.createCapHAL() : H.createWebHAL({ opfs: db });
  await hal.sql.batch?.(sql.SPINE_DDL);
  if (doc) { doc.title = st.title; G.history?.replaceState?.(null, '', G.location.pathname); }

  const sh = doc?.getElementById('shell'), { el } = U;
  const hd = sh && el(doc, 'header'), mn = sh && el(doc, 'main'), nv = sh && el(doc, 'nav');
  let dlg; sh?.replaceChildren(hd, mn, nv);
  const home = () => {
    if (!sh) return; mn.dataset.v = 'home';
    hd.replaceChildren(el(doc, 'b', null, st.title), el(doc, 'span', { class: 'tag' }, st.activeRole.role));
    mn.replaceChildren(el(doc, 'div', { class: 'card' }, el(doc, 'h3', null, 'Home'),
      `Persona: ${st.profile.persona || 'unset'} · Sessions: ${db.all('sessions').length} · Bio: ${db.all('daily_bio').length}`));
    pack('ui-facets').then(f => mn.dataset.v === 'home' && mn.append(...(f.facets?.rows || []).filter(r => r[1] === 'home').map(r => el(doc, 'div', { class: 'card' }, r[0]))));
  };
  const reg = (id, f) => { V.set(id, f); nv?.append(el(doc, 'button', { class: 'btn', onClick: () => { mn.dataset.v = id; f(mn); } }, id)); };
  const sheet = n => (dlg?.remove(), dlg = el(doc, 'dialog', { open: true }, el(doc, 'button', { class: 'x', onClick: () => dlg.remove() }, '×'), n), sh?.append(dlg), { close: () => dlg?.remove() });
  const toast = (m, o = {}) => { const t = el(doc, 'div', { class: 'toast' }, m, o.undo && el(doc, 'button', { class: 'btn', onClick: () => (o.undo(), t.remove()) }, 'Undo')); sh?.append(t); setTimeout(() => t.remove(), o.ms || 4e3); };
  const panel = async (id, act = {}) => {
    const rows = (await pack('ui-facets')).panels?.[id] || [];
    const sp = rows.map(([k, l, t, o]) => t === 'c' ? { type: 'toggle', label: l, key: k, act: 's' }
      : t === 'b' ? { type: 'btn', label: l, act: k }
      : { type: 'field', label: l, key: k, in: t === 'n' ? 'number' : t === 'u' ? 'url' : 'text', ph: o || '', act: 's' });
    const dt = Object.fromEntries(rows.map(([k]) => [k, k.split('.').reduce((o, x) => o?.[x], st.profile)]));
    return el(doc, 'div', { class: 'card' }, el(doc, 'h3', null, id), U.renderSpec(doc, sp, dt, {
      s: (v, k) => { const a = k.split('.'), o = a.length > 1 ? (st.profile[a[0]] ||= {}) : st.profile; o[a.at(-1)] = rows.find(r => r[0] === k)?.[2] === 'n' ? Number(v) : v; db.kv('profile', st.profile); if (mn?.dataset.v === 'home') home(); },
      ...act
    }));
  };
  const download = (n, d) => el(doc, 'a', { download: n, href: URL.createObjectURL(new Blob([d])) }).click();
  const ui = { ...U, register: reg, sheet, toast, panel, download }, can = m => (st.activeRole.mask & m) === m;
  const ctx = {
    hal, mode: hal.mode, db, state: st, on, emit, bus: { on, emit }, can, std, pack, img, ui, cfg,
    assets: { put: async b => { const k = 'a' + as.size; as.set(k, b); return k; }, get: async k => as.get(k) },
    opfs: { snap: () => db.read() }, guest: { autoOfferUnpaired: !!cfg.guest?.autoOfferUnpaired }, mesh: { paired: false },
    rbac: { lock: () => {} }, entitle: { has: c => !c || st.caps.has(c), gate: (c, o, f) => (!c || st.caps.has(c)) ? f?.() : emit('paywall:open', { cap: c, ...o }) },
    profile: { ensure: async () => {}, propose: () => {} },
    sched: { plan: p => sch.placeSlot(db.all('schedule'), p, { prof: st.profile }), rippleMissed: () => sch.rippleMissed(db.all('schedule'), new Date().toISOString().slice(0, 10), { prof: st.profile }) },
    jitai: { propose: r => sch.evalJitai(r, [], { prof: st.profile }, st.dailyReadiness), record: () => {} },
    notify: { ...hal.notify, live: () => {} }, audio: { duck: f => f?.(), say: () => {} },
    clock: { start: (i, f) => M.set('t' + i, setInterval(() => f(Date.now()), 1e3)), stop: i => clearInterval(M.get('t' + i)), bump: () => {}, pause: () => {} },
    apply: async r => r?.toast && toast(r.toast), bind: (_, a) => ({ seed: async () => {}, ...a }),
    register: (_, __, ev = {}) => { const u = Object.entries(ev).map(([e, f]) => on(e, f)); return () => u.forEach(f => f()); }
  };
  reg('home', home); G.pocketPlug = { ctx, mount: async p => (await import(p)).init(ctx) };
  for (const p of cfg.cartridges || cfg.core || []) {
    const sp = p.startsWith('@') ? p : `@cart/${p}.js`;
    try { await (await import(sp)).init(ctx); } catch (e) { console.error('[boot]', sp, e); }
  }
  home(); return ctx;
}
