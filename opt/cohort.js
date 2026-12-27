/**
 * @fileoverview Lazy-loaded (`defaultBundle: false`, `opt-in:social`, `entitle: 'cohort:access'`) P2P social cartridge providing cursor-paginated Cohort Chat, signed zero-server QR invites, Cohort RBAC (`cohort:admin` / `cohort:member` / `cohort:guest` with ECDSA P-256 revocation tombstones and signed goal updates), Viral Join vs Paid Host entitlement gating (`role:mint` -> localized `paywall:open`), cooperative proof-verified leaderboard, Passkey/SSO identity binding, and 60s burst-coalesced `cohort-chat` smart notification delivery.
 *
 * - Remains hidden from the default solo-athlete dock unless an active cohort (`state.cohortId`) is joined or `opt-in:social` is enabled in `ctx.capabilities`.
 * - Enforces Viral Join Asymmetry: joining an existing cohort via a signed QR/link invite (`cohort:join` or `#role=`) grants `cohort:member` or `cohort:guest` access on the `free` tier, whereas `"Create Cohort"` and `"Invite as Coach/Admin"` gate behind `ctx.entitle.gate('role:mint', { src: 'cohort_host' }, ...)`.
 * - Enforces Cohort RBAC and kernel `ctx.can(mask)` boundaries: `MESH_POST` (`8`) is denied for `cohort:guest` and revoked peers across UI, chat, and `challenge:proof` signing/ingestion; cohort goal edits, `admin` invite minting, and ECDSA-signed peer revocations are restricted strictly to `cohort:admin`.
 * - Resolves verified `state.auth.user` (`sub` and display name) on `auth:changed` to pre-label cohort chat messages and bind `challenge:proof` HMAC-SHA256 digests to a stable identity when signed in, degrading seamlessly to anonymous local actor IDs when signed out.
 * - Implements keyset-paginated Cohort Chat (`vault_items` `kind='chat'`, 50 messages per page via `"Load older messages"`), real-time Trystero `mesh.publish('chat')` sync, and a `localStorage`-backed unread dock badge cleared automatically when viewing chat.
 * - Exposes the `"Share Cohort QR"` modal packing signed `{ cid, key, role, exp, iat, apub, sig }` payloads via `ctx.share.packLink` (`aprv` included strictly for `role: 'admin'`), sanitizing the QR SVG through `DOMParser('image/svg+xml')` and `ctx.ui.slotSvg`, showing a truncated URL preview, and copying the full link to the clipboard.
 * - Renders a cooperative team-goal (shared distance and active minutes) and personal consistency-league leaderboard with raw PR rank sorting gated behind an explicit toggle; signs `challenge:proof` drafts via HMAC-SHA256 (`crypto.subtle`) and verifies/witnesses incoming non-revoked peer proofs idempotently in `vault_items` (`kind='proof'`).
 * - Routes incoming peer chat messages (coalesced over a 60s burst window) and cooperative team-goal completions through `ctx.notify.send` into the grouped `cohort-chat` channel (`cat: 'social'`), and navigates to `cohort-chat` / `cohort-board` on `notify:action`.
 * - Side effects: Writes chat, proof, goal, and role/revocation records to `vault_items`, broadcasts over `ctx.mesh`, reads/writes `localStorage` cursor/actor/cohort keys, schedules a 60s chat coalescing timer, and clears pending notification timers, cached private keys, and any open invite modal in `dispose()`.
 */
export const meta = { defaultBundle: false, tier: 'opt-in:social', entitle: 'cohort:access' };

export default function init(ctx) {
  const { van, state, capabilities, db, mesh, share, ui, notify, events, signal, defer, entitle, can } = ctx;
  const { tags: h, state: vState, derive } = van;

  const PERM_PLAN = 4, PERM_POST = 8, PERM_OWN = 16;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const jParse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const b64uEnc = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const b64uDec = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), c => c.charCodeAt(0));
  const canon = obj => JSON.stringify(obj, Object.keys(obj).sort());

  const actorId = () => (localStorage.pk_actor ||= `ath_${crypto.randomUUID().slice(0, 8)}`);
  const hasCap = c => (entitle?.has ? entitle.has(c) : capabilities.has(c));
  const gateCap = (cap, info, fn) => (entitle?.gate ? entitle.gate(cap, info, fn) : (hasCap(cap) ? fn() : events.emit('paywall:open', { cap, ...info })));
  const canKernel = mask => (typeof can === 'function' ? !!can(mask) : true);
  const isHidden = () => !state.cohortId && !hasCap('opt-in:social');
  const seenKey = () => `seen_${state.cohortId || 'none'}`;
  const apubKey = cid => `pk_cohort_apub_${cid}`;
  const aprvKey = cid => `pk_cohort_aprv_${cid}`;

  const authTick = vState(0);
  const authUser = () => (authTick.val, state.auth?.user || null);
  const authSub = () => authUser()?.sub || null;
  const myName = () => {
    const u = authUser();
    return u?.name || u?.email?.split('@')[0] || state.athleteName || actorId();
  };
  const isSelfEntry = e => {
    const sub = authSub(), aid = actorId();
    return (sub && e?.sub === sub) || (e?.actorId && e.actorId === aid) || (e?.actor || e?.author) === myName();
  };

  const normRole = r => {
    const s = String(r || '').toLowerCase();
    if (s === 'admin' || s === 'cohort:admin' || s === 'coach') return 'admin';
    if (s === 'guest' || s === 'cohort:guest') return 'guest';
    if (s === 'revoked') return 'revoked';
    return 'member';
  };
  const roleLabel = r => (r === 'admin' ? 'Admin' : r === 'guest' ? 'Guest' : r === 'revoked' ? 'Revoked' : 'Member');

  const cohortTick = vState(0);
  const msgs = vState([]), hasOlder = vState(false), unread = vState(0);
  const proofs = vState([]), showRaw = vState(false), teamDistGoal = vState(100), teamMinGoal = vState(600);
  const cohortRole = vState('member'), revokedSet = vState(new Set());
  let cursorTs = Number.MAX_SAFE_INTEGER, inviteModal = null, pendingChat = [], chatFlushTimer = null;
  const aprvCache = new Map();

  const isRevoked = (...ids) => ids.some(id => id && revokedSet.val.has(id));
  const isMeRevoked = () => isRevoked(actorId(), authSub(), myName());
  const isAdmin = () => cohortRole.val === 'admin' && canKernel(PERM_PLAN) && !isMeRevoked();
  const canPost = () => !!state.cohortId && canKernel(PERM_POST) && (cohortRole.val === 'admin' || cohortRole.val === 'member') && !isMeRevoked();
  const canMint = () => hasCap('role:mint') && canKernel(PERM_OWN);
  const postBlockReason = () => {
    if (!state.cohortId) return 'Join or create a cohort first';
    if (isMeRevoked()) return 'Access revoked by cohort admin';
    if (cohortRole.val === 'guest') return 'Read-only guest access';
    if (!canKernel(PERM_POST)) return 'Posting disabled in delegated view';
    return '';
  };

  // --- CRYPTO: HMAC-SHA256 & ECDSA P-256 ADMIN KEYS ---
  const hmacHex = async (payload, secret) => {
    const key = await crypto.subtle.importKey('raw', enc.encode(secret || 'pocket-cohort'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', key, enc.encode(canon(payload))));
  };

  const genAdminKeys = async cid => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const apub = b64uEnc(await crypto.subtle.exportKey('spki', pair.publicKey));
    const aprv = b64uEnc(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
    localStorage[apubKey(cid)] = apub;
    localStorage[aprvKey(cid)] = aprv;
    aprvCache.set(cid, aprv);
    return { apub, aprv };
  };

  const getAprv = cid => aprvCache.get(cid) || localStorage[aprvKey(cid)] || '';
  const getApub = cid => localStorage[apubKey(cid)] || '';

  const ensureAdminKeys = async cid => {
    const apub = getApub(cid), aprv = getAprv(cid);
    if (apub && aprv) return { apub, aprv };
    return genAdminKeys(cid);
  };

  const ecSign = async (payload, pkcs8B64) => {
    const key = await crypto.subtle.importKey('pkcs8', b64uDec(pkcs8B64), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    return b64uEnc(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(canon(payload))));
  };

  const ecVerify = async (payload, sigB64, spkiB64) => {
    if (!sigB64 || !spkiB64) return false;
    try {
      const key = await crypto.subtle.importKey('spki', b64uDec(spkiB64), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64uDec(sigB64), enc.encode(canon(payload)));
    } catch {
      return false;
    }
  };

  // --- COHORT RBAC, CREATION, JOIN & REVOCATION ---
  const loadRoles = async () => {
    const cid = state.cohortId;
    if (!cid) { revokedSet.val = new Set(); cohortRole.val = 'guest'; state.cohortRole = null; return; }
    const rows = await db.query(
      `SELECT id,ts,hash,meta FROM vault_items WHERE kind='role' ORDER BY ts DESC LIMIT 200`
    ).catch(() => []);

    let pinnedPub = getApub(cid);
    const parsed = rows.map(r => ({ id: r.id, ts: r.ts, hash: r.hash, ...jParse(r.meta, {}) }));

    // Discover pinned admin public key from valid stored invite/role rows if missing from localStorage
    if (!pinnedPub) {
      const withPub = parsed.find(m => m.cid === cid && m.apub && !m.revoked && m.type !== 'goals');
      if (withPub) { pinnedPub = withPub.apub; localStorage[apubKey(cid)] = pinnedPub; }
    }

    const now = Date.now(), rev = new Set(), rank = { guest: 1, member: 2, admin: 3 };
    let bestRole = '', bestGoalTs = -1;

    for (const m of parsed) {
      if (m.cid !== cid) continue;
      if (m.revoked) {
        if (m.exp && m.exp <= now) continue;
        const { sig, ...core } = m;
        const ok = pinnedPub ? await ecVerify(core, sig || m.hash, pinnedPub) : false;
        if (ok) { if (m.target) rev.add(m.target); if (m.targetSub) rev.add(m.targetSub); if (m.targetId) rev.add(m.targetId); }
        continue;
      }
      if (m.type === 'goals') {
        if (m.ts <= bestGoalTs) continue;
        const { sig, ...core } = m;
        const ok = pinnedPub ? await ecVerify(core, sig || m.hash, pinnedPub) : false;
        if (ok) {
          bestGoalTs = m.ts;
          if (+m.distGoal > 0) teamDistGoal.val = +m.distGoal;
          if (+m.minGoal > 0) teamMinGoal.val = +m.minGoal;
        }
        continue;
      }
      if (m.exp && m.exp <= now) continue;
      if (m.target && m.target !== actorId() && m.target !== authSub()) continue;
      const role = normRole(m.role);
      const { sig, aprv, ...core } = m;
      const ok = m.apub && sig
        ? await ecVerify({ ...core, ...(aprv ? { aprv } : {}) }, sig, pinnedPub || m.apub)
        : (sig && m.key ? sig === await hmacHex(core, m.key) : (!sig && role !== 'admin'));
      if (ok && (!bestRole || rank[role] > rank[bestRole])) bestRole = role;
    }

    revokedSet.val = rev;
    let resolved = bestRole || 'member';
    if (localStorage.pk_cohort_admin === cid && getAprv(cid)) resolved = 'admin';
    if (hasCap('role:mint') && localStorage.pk_cohort_admin === cid) resolved = 'admin';
    if (rev.has(actorId()) || (authSub() && rev.has(authSub())) || rev.has(myName())) resolved = 'revoked';

    cohortRole.val = resolved;
    state.cohortRole = resolved;
  };

  const createCohort = async () => {
    const cid = `coh_${crypto.randomUUID().slice(0, 8)}`;
    const key = crypto.randomUUID().replace(/-/g, '');
    const { apub, aprv } = await genAdminKeys(cid);
    const ts = Date.now(), exp = ts + 365 * 864e5;
    const core = { id: `role_${cid}_owner`, cid, key, role: 'admin', iat: ts, exp, apub, aprv };
    const sig = await ecSign(core, aprv);

    localStorage.pk_cohort = cid;
    localStorage.pk_ckey = key;
    localStorage.pk_cohort_admin = cid;
    state.cohortId = cid;
    state.cohortKey = key;
    state.cohortRole = 'admin';
    cohortRole.val = 'admin';
    cohortTick.val++;

    await db.exec(
      `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'role',?,?,?)`,
      [core.id, ts, sig, JSON.stringify({ ...core, sig })], ['vault_items']
    );
    ui.toast(`Cohort created (${cid})`);
    return { cid, key, apub, aprv };
  };

  const requestCreateCohort = onCreated => gateCap(
    'role:mint',
    { src: 'cohort_host', title: 'Host & Manage Cohorts' },
    async () => {
      if (!canKernel(PERM_OWN)) { ui.toast('Owner access required to create cohort'); return; }
      const info = await createCohort();
      onCreated?.(info);
    }
  );

  const verifyInvite = async raw => {
    if (!raw || typeof raw !== 'object') return null;
    const cid = raw.cid || raw.cohortId;
    const key = raw.key;
    if (!cid || !key) return null;
    const role = normRole(raw.role);
    const exp = raw.exp ? +raw.exp : 0;
    if (exp && exp <= Date.now()) return { err: 'Invite expired' };

    const existingPub = getApub(cid);
    if (existingPub && state.cohortId === cid && raw.apub && raw.apub !== existingPub) {
      return { err: 'Invite key mismatch for cohort' };
    }

    if (raw.apub && raw.sig) {
      const core = {
        cid, key, role, exp, iat: +raw.iat || 0, apub: raw.apub,
        ...(raw.jti ? { jti: raw.jti } : {}),
        ...(raw.aprv ? { aprv: raw.aprv } : {})
      };
      const ok = await ecVerify(core, raw.sig, raw.apub);
      if (!ok) return { err: 'Invalid invite signature' };
      if (role === 'admin' && !raw.aprv) return { err: 'Incomplete admin invite' };
      return { ...core, sig: raw.sig };
    }

    if (raw.sig) {
      const { sig, ...core } = raw;
      if (sig !== await hmacHex(core, key)) return { err: 'Invalid invite HMAC' };
      return { cid, key, role, exp, iat: +raw.iat || 0, sig };
    }

    // Legacy unsigned `{ cohortId, key }` invite allowed strictly as free `member`
    if (role === 'admin') return { err: 'Unsigned admin invite rejected' };
    return { cid, key, role: 'member', exp: 0, iat: Date.now() };
  };

  const joinFromInvite = async input => {
    if (!input) return false;
    try {
      if (typeof input === 'string' && input.trim().startsWith('pck1.')) {
        const tok = input.trim(), ts = Date.now();
        await db.exec(
          `INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'role',?,?,?)`,
          [`role_pck_${tok.slice(-12)}`, ts, '', JSON.stringify({ token: tok, ts })], ['vault_items']
        );
        ui.toast('Role token imported');
        return true;
      }

      let obj = input;
      if (typeof input === 'string') {
        const s = input.trim();
        obj = s.startsWith('{') ? jParse(s, null) : await share.unpackLink?.(s);
      }
      const inv = await verifyInvite(obj);
      if (!inv || inv.err) { ui.toast(inv?.err || 'Invalid cohort invite'); return false; }

      const ts = Date.now(), id = `role_${inv.cid}_${inv.jti || inv.iat || ts}`;
      if (inv.apub) localStorage[apubKey(inv.cid)] = inv.apub;
      if (inv.role === 'admin' && inv.aprv) {
        localStorage[aprvKey(inv.cid)] = inv.aprv;
        aprvCache.set(inv.cid, inv.aprv);
        localStorage.pk_cohort_admin = inv.cid;
      }
      localStorage.pk_cohort = inv.cid;
      localStorage.pk_ckey = inv.key;
      state.cohortId = inv.cid;
      state.cohortKey = inv.key;
      cohortRole.val = inv.role;
      state.cohortRole = inv.role;
      cohortTick.val++;

      await db.exec(
        `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'role',?,?,?)`,
        [id, ts, inv.sig || '', JSON.stringify({ id, ...inv })], ['vault_items']
      );
      ui.toast(`Joined cohort as ${roleLabel(inv.role)}`);
      state.activeView = 'cohort-chat';
      return true;
    } catch {
      ui.toast('Could not parse cohort invite');
      return false;
    }
  };

  const mintInvite = async (targetRole, days = 7) => {
    const cid = state.cohortId, key = state.cohortKey;
    if (!cid || !key) return null;
    const role = normRole(targetRole);
    const { apub, aprv } = await ensureAdminKeys(cid);
    const iat = Date.now(), exp = iat + Math.max(1, +days || 7) * 864e5;
    const core = {
      cid, key, role, exp, iat, apub, jti: crypto.randomUUID().slice(0, 8),
      ...(role === 'admin' ? { aprv } : {})
    };
    const sig = await ecSign(core, aprv);
    return { ...core, sig };
  };

  const saveGoals = async (distKm, mins) => {
    if (!isAdmin()) { ui.toast('Cohort admin required'); return; }
    const d = Math.max(1, Math.round(+distKm || 100)), m = Math.max(10, Math.round(+mins || 600));
    const cid = state.cohortId, { apub, aprv } = await ensureAdminKeys(cid), ts = Date.now();
    const core = { id: `goals_${cid}`, type: 'goals', cid, distGoal: d, minGoal: m, issuer: myName(), issuerSub: authSub() || '', apub, ts };
    const sig = await ecSign(core, aprv);
    const signed = { ...core, sig };
    teamDistGoal.val = d; teamMinGoal.val = m;
    await db.exec(
      `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'role',?,?,?)`,
      [core.id, ts, sig, JSON.stringify(signed)], ['vault_items']
    );
    mesh.publish('goals', signed);
    ui.toast('Team goals updated');
  };

  const revokePeer = async entry => {
    if (!isAdmin() || !entry || isSelfEntry(entry)) return;
    const target = entry.actor || entry.author || '';
    const targetSub = entry.sub || '';
    const targetId = entry.actorId || '';
    if (!target && !targetSub && !targetId) return;
    const cid = state.cohortId, { apub, aprv } = await ensureAdminKeys(cid), ts = Date.now();
    const core = {
      id: `rev_${cid}_${(targetSub || targetId || target).replace(/[^a-z0-9_-]/gi, '').slice(0, 24)}`,
      cid, revoked: true, target, targetSub, targetId,
      issuer: myName(), issuerSub: authSub() || '', apub, ts, exp: ts + 365 * 864e5
    };
    const sig = await ecSign(core, aprv);
    const tombstone = { ...core, sig };
    await db.exec(
      `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'role',?,?,?)`,
      [core.id, ts, sig, JSON.stringify(tombstone)], ['vault_items']
    );
    mesh.publish('role', tombstone);
    ui.toast(`Revoked ${target || targetSub}`);
  };

  const ingestRole = async p => {
    if (!p?.id || !p.cid || p.cid !== state.cohortId) return;
    const pinnedPub = getApub(p.cid);
    if (p.revoked) {
      if (!pinnedPub) return;
      const { sig, ...core } = p;
      if (!await ecVerify(core, sig, pinnedPub)) return;
      await db.exec(
        `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'role',?,?,?)`,
        [p.id, p.ts || Date.now(), sig, JSON.stringify(p)], ['vault_items']
      );
      return;
    }
    if (p.target && p.target !== actorId() && p.target !== authSub()) return;
    const inv = await verifyInvite(p);
    if (!inv || inv.err) return;
    await db.exec(
      `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'role',?,?,?)`,
      [p.id, p.ts || Date.now(), inv.sig || '', JSON.stringify({ id: p.id, ...inv })], ['vault_items']
    );
  };

  const ingestGoals = async g => {
    if (!g?.id || g.type !== 'goals' || g.cid !== state.cohortId) return;
    const pinnedPub = getApub(g.cid);
    if (!pinnedPub) return;
    const { sig, ...core } = g;
    if (!await ecVerify(core, sig, pinnedPub)) return;
    await db.exec(
      `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'role',?,?,?)`,
      [g.id, g.ts || Date.now(), sig, JSON.stringify(g)], ['vault_items']
    );
  };

  // --- SMART COHORT NOTIFICATIONS (60s BURST-COALESCED) ---
  const clearPendingChat = () => {
    clearTimeout(chatFlushTimer);
    chatFlushTimer = null;
    pendingChat = [];
  };

  const flushChatNotif = () => {
    chatFlushTimer = null;
    if (!pendingChat.length) return;
    const batch = pendingChat.splice(0);
    if (state.activeView === 'cohort-chat' && !document.hidden) return;
    const last = batch[batch.length - 1];
    notify?.send({
      id: `cohort:chat:${last.ts}`,
      group: 'cohort-chat',
      cat: 'social',
      prio: 'normal',
      title: batch.length === 1 ? (last.author || 'Cohort') : `${batch.length} New Cohort Messages`,
      body: batch.length === 1 ? last.text : `${last.author || 'Peer'}: ${last.text}`,
      actions: ['OPEN'],
      data: { view: 'cohort-chat' }
    });
  };

  const queueChatNotif = msg => {
    if (!msg || msg.cid !== state.cohortId) return;
    if (msg.role === 'guest' || isSelfEntry(msg) || isRevoked(msg.author, msg.sub, msg.actorId)) return;
    if (state.activeView === 'cohort-chat' && !document.hidden) return;
    if (pendingChat.some(m => m.id === msg.id)) return;
    pendingChat.push(msg);
    if (!chatFlushTimer) chatFlushTimer = setTimeout(flushChatNotif, 60e3);
  };

  const checkCohortGoals = list => {
    if (!state.cohortId || !list.length) return;
    const active = list.filter(p => !isRevoked(p.actor, p.sub, p.actorId));
    if (!active.length) return;
    const totDist = active.reduce((a, p) => a + (+p.distKm || 0), 0);
    const totMin = active.reduce((a, p) => a + (+p.mins || 0), 0);
    if (totDist >= teamDistGoal.val) {
      const k = `cohort:goal:dist:${state.cohortId}:${teamDistGoal.val}`;
      notify?.send({
        id: k, dedupKey: k, group: 'cohort-chat', cat: 'social', prio: 'normal',
        title: 'Cohort Distance Goal Reached',
        body: `Team hit ${totDist.toFixed(1)} / ${teamDistGoal.val} km!`,
        actions: ['OPEN'], data: { view: 'cohort-board' }
      });
    }
    if (totMin >= teamMinGoal.val) {
      const k = `cohort:goal:min:${state.cohortId}:${teamMinGoal.val}`;
      notify?.send({
        id: k, dedupKey: k, group: 'cohort-chat', cat: 'social', prio: 'normal',
        title: 'Cohort Active Minutes Goal Reached',
        body: `Team hit ${Math.round(totMin)} / ${teamMinGoal.val} min!`,
        actions: ['OPEN'], data: { view: 'cohort-board' }
      });
    }
  };

  // --- 1. CURSOR-PAGINATED COHORT CHAT ---
  const markSeen = () => {
    if (!state.cohortId) return;
    localStorage[seenKey()] = String(Date.now());
    unread.val = 0;
    clearPendingChat();
  };

  const refreshUnread = async () => {
    if (!state.cohortId || state.activeView === 'cohort-chat') { unread.val = 0; return; }
    const lastSeen = +(localStorage[seenKey()] || 0);
    const [r] = await db.query(
      `SELECT COUNT(*) c FROM vault_items WHERE kind='chat' AND json_extract(meta,'$.cid')=? AND ts>?`,
      [state.cohortId, lastSeen]
    ).catch(() => []);
    unread.val = r?.c || 0;
  };

  const loadChat = async (older = false) => {
    if (!state.cohortId) { msgs.val = []; hasOlder.val = false; return; }
    const before = older ? cursorTs : Number.MAX_SAFE_INTEGER;
    const rows = await db.query(
      `SELECT id,ts,meta FROM vault_items WHERE kind='chat' AND json_extract(meta,'$.cid')=? AND ts<? ORDER BY ts DESC LIMIT 50`,
      [state.cohortId, before]
    ).catch(() => []);
    const parsed = rows.map(r => ({ id: r.id, ts: r.ts, ...jParse(r.meta, {}) }));
    hasOlder.val = parsed.length === 50;
    if (older) {
      const seen = new Set(msgs.val.map(m => m.id));
      msgs.val = [...msgs.val, ...parsed.filter(m => !seen.has(m.id))];
    } else {
      msgs.val = parsed;
    }
    cursorTs = msgs.val.length ? msgs.val[msgs.val.length - 1].ts : Number.MAX_SAFE_INTEGER;
    if (state.activeView === 'cohort-chat') markSeen(); else refreshUnread();
  };

  const sendChat = async text => {
    const body = text.trim();
    if (!body) return;
    if (!canPost()) { ui.toast(postBlockReason()); return; }
    const ts = Date.now(), id = `msg_${ts}_${crypto.randomUUID().slice(0, 6)}`;
    const sub = authSub();
    const payload = { id, cid: state.cohortId, author: myName(), actorId: actorId(), role: cohortRole.val, ...(sub ? { sub } : {}), text: body, ts };
    await db.exec(
      `INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'chat',?,'',?)`,
      [id, ts, JSON.stringify(payload)], ['vault_items']
    );
    mesh.publish('chat', payload);
    markSeen();
  };

  const ingestChat = async p => {
    if (!p?.id || !p.cid || !p.text) return;
    if (state.cohortId && p.cid !== state.cohortId) return;
    if (p.role === 'guest' || isRevoked(p.author, p.sub, p.actorId)) return;
    await db.exec(
      `INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'chat',?,'',?)`,
      [p.id, p.ts || Date.now(), JSON.stringify(p)], ['vault_items']
    );
    queueChatNotif(p);
  };

  // --- 2. SIGNED ZERO-SERVER QR INVITE MODAL ---
  const openInviteQr = async (initialRole = 'member') => {
    if (!state.cohortId) { requestCreateCohort(() => openInviteQr(initialRole)); return; }
    if (!isAdmin()) {
      inviteModal?.close();
      inviteModal = ui.modal(h.div({ style: 'display:grid;gap:10px;text-align:center' },
        h.h3({ style: 'margin:0' }, 'Invite Permissions'),
        h.small('Only cohort admins can mint signed invite links for this cohort.'),
        h.div({ style: 'display:flex;gap:6px;justify-content:center' },
          h.button({ 'data-on': 'true', onclick: () => { inviteModal?.close(); requestCreateCohort(() => openInviteQr('member')); } }, 'Create Your Own Cohort'),
          h.button({ onclick: () => inviteModal?.close() }, 'Close')
        )
      ), { onClose: () => { inviteModal = null; } });
      return;
    }

    const selRole = vState(normRole(initialRole) === 'admin' && !canMint() ? 'member' : normRole(initialRole));
    const selDays = vState(7), linkVal = vState(''), truncVal = vState('');
    const qrHost = h.div({ style: 'width:200px;height:200px;margin:0 auto' });

    const regen = async () => {
      const signed = await mintInvite(selRole.val, selDays.val);
      if (!signed || signal?.aborted) return;
      const link = await share.packLink(signed);
      linkVal.val = link;
      truncVal.val = link.length > 44 ? `${link.slice(0, 24)}…${link.slice(-14)}` : link;
      const svgRaw = share.qrSvg(link);
      const parsedSvg = new DOMParser().parseFromString(svgRaw, 'image/svg+xml').querySelector('svg');
      ui.slotSvg(qrHost, parsedSvg ? parsedSvg.outerHTML : svgRaw);
    };

    const pickRole = r => {
      if (r === 'admin') {
        gateCap('role:mint', { src: 'cohort_host', title: 'Invite Coach / Admin' }, () => { selRole.val = 'admin'; regen(); });
        return;
      }
      selRole.val = r;
      regen();
    };

    inviteModal?.close();
    inviteModal = ui.modal(h.div({ style: 'display:grid;gap:10px;text-align:center' },
      h.h3({ style: 'margin:0' }, 'Share Cohort QR'),
      h.div({ style: 'display:flex;gap:6px;justify-content:center;flex-wrap:wrap' },
        h.button({ 'data-on': () => selRole.val === 'member', onclick: () => pickRole('member') }, 'Member (Free)'),
        h.button({ 'data-on': () => selRole.val === 'guest', onclick: () => pickRole('guest') }, 'Guest (RO)'),
        h.button({ 'data-on': () => selRole.val === 'admin', onclick: () => pickRole('admin') }, 'Coach / Admin')
      ),
      h.div({ style: 'display:flex;gap:6px;justify-content:center;align-items:center;font-size:12px' },
        h.small('Expires:'),
        ...[1, 7, 30].map(d => h.button({
          style: 'padding:2px 8px;font-size:12px',
          'data-on': () => selDays.val === d,
          onclick: () => { selDays.val = d; regen(); }
        }, `${d}d`))
      ),
      qrHost,
      h.code({ style: 'font-size:12px;word-break:break-all' }, () => truncVal.val || 'Generating signed invite...'),
      h.div({ style: 'display:flex;gap:6px;justify-content:center' },
        h.button({
          'data-on': 'true',
          onclick: async () => {
            if (!linkVal.val) return;
            await navigator.clipboard?.writeText(linkVal.val).catch(() => {});
            ui.toast(`Copied ${roleLabel(selRole.val)} invite link`);
            inviteModal?.close();
          }
        }, 'Copy Invite Link'),
        h.button({ onclick: () => inviteModal?.close() }, 'Close')
      )
    ), { onClose: () => { inviteModal = null; } });

    if (selRole.val === 'admin' && !canMint()) selRole.val = 'member';
    await regen();
  };

  // --- 3. COOPERATIVE LEADERBOARD & AUTO-PROOF SIGNING ---
  const loadProofs = async () => {
    if (!state.cohortId) { proofs.val = []; return; }
    const rows = await db.query(
      `SELECT id,ts,hash,meta FROM vault_items WHERE kind='proof' AND json_extract(meta,'$.cid')=? ORDER BY ts DESC LIMIT 200`,
      [state.cohortId]
    ).catch(() => []);
    proofs.val = rows.map(r => ({ id: r.id, ts: r.ts, sig: r.hash, ...jParse(r.meta, {}) }));
    checkCohortGoals(proofs.val);
  };

  const signAndPublishProof = async draft => {
    if (!state.cohortId || !state.cohortShare || !draft || !canPost()) return;
    const cid = state.cohortId, key = state.cohortKey || localStorage.pk_ckey;
    if (!key) return;
    const ts = draft.ts || Date.now(), sub = authSub();
    const core = {
      id: draft.id || `prf_${ts}_${crypto.randomUUID().slice(0, 6)}`,
      cid, actor: myName(), actorId: actorId(),
      ...(sub ? { sub } : {}),
      sport: draft.sport || 'general', metric: draft.metric || 'pr', val: draft.val ?? 0,
      distKm: +(draft.distKm ?? (draft.distM ? draft.distM / 1e3 : 0)).toFixed(2),
      mins: +(draft.mins ?? (draft.dur_s ? draft.dur_s / 60 : 0)).toFixed(1),
      day: draft.day || new Date(ts).toISOString().slice(0, 10), ts
    };
    const sig = await hmacHex(core, key);
    const signed = { ...core, sig, witnesses: [core.actor] };
    await db.exec(
      `INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'proof',?,?,?)`,
      [signed.id, ts, sig, JSON.stringify(signed)], ['vault_items']
    );
    mesh.publish('proof', signed);
  };

  const ingestProof = async p => {
    if (!p?.id || !p.sig || p.cid !== state.cohortId) return;
    if (p.role === 'guest' || isRevoked(p.actor, p.sub, p.actorId)) return;
    const { sig, witnesses, ...core } = p;
    const expected = await hmacHex(core, state.cohortKey || state.cohortId);
    if (sig !== expected) return;
    const [existing] = await db.query(`SELECT meta FROM vault_items WHERE id=? AND kind='proof'`, [p.id]).catch(() => []);
    const prevW = existing ? (jParse(existing.meta, {}).witnesses || []) : [];
    const me = myName();
    const wSet = [...new Set([...prevW, ...(witnesses || []), ...(canPost() ? [me] : [])])];
    await db.exec(
      `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'proof',?,?,?)`,
      [p.id, p.ts || Date.now(), sig, JSON.stringify({ ...core, sig, witnesses: wSet })], ['vault_items']
    );
    if (canPost() && !witnesses?.includes(me)) mesh.publish('witness', { id: p.id, cid: p.cid, witness: me, actorId: actorId(), ...(authSub() ? { sub: authSub() } : {}) });
  };

  const ingestWitness = async w => {
    if (!w?.id || !w.witness || w.cid !== state.cohortId) return;
    if (w.role === 'guest' || isRevoked(w.witness, w.sub, w.actorId)) return;
    const [row] = await db.query(`SELECT ts,hash,meta FROM vault_items WHERE id=? AND kind='proof'`, [w.id]).catch(() => []);
    if (!row) return;
    const m = jParse(row.meta, {}), wSet = [...new Set([...(m.witnesses || []), w.witness])];
    await db.exec(`UPDATE vault_items SET meta=? WHERE id=?`, [JSON.stringify({ ...m, witnesses: wSet }), w.id], ['vault_items']);
  };

  // --- VIEWS ---
  const renderOnboardingCard = () => {
    const invInp = h.input({ placeholder: 'Paste cohort invite link or pck1 token...', style: 'flex:1' });
    return h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
      h.b('Join or Host a Cohort'),
      h.small('Joining an existing cohort with an invite link is free. Creating and hosting cohorts requires a Coach plan.'),
      h.form({
        style: 'display:flex;gap:6px',
        onsubmit: async e => { e.preventDefault(); const v = invInp.value; if (await joinFromInvite(v)) invInp.value = ''; }
      }, invInp, h.button({ type: 'submit' }, 'Join (Free)')),
      h.button({ 'data-on': 'true', onclick: () => requestCreateCohort() }, 'Create Cohort')
    );
  };

  const renderChat = () => {
    const inp = h.input({ placeholder: 'Message cohort...', style: 'flex:1' });
    return h.div({ style: 'display:grid;gap:10px' },
      () => (cohortTick.val, !state.cohortId ? renderOnboardingCard() : h.div({ style: 'display:grid;gap:10px' },
        h.div({ class: 'pk-card', style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.b({ style: 'margin-right:auto' }, `Cohort Chat (${state.cohortId})`),
          h.small({ style: 'opacity:.8;border:1px solid #8884;border-radius:999px;padding:1px 8px' }, () => roleLabel(cohortRole.val)),
          () => authSub() ? h.small({ style: 'opacity:.75' }, `${myName()} ✓`) : h.span(),
          () => isAdmin() ? h.button({ onclick: () => openInviteQr('member') }, 'Share QR') : h.button({ onclick: () => requestCreateCohort() }, 'New Cohort')
        ),
        () => canPost()
          ? h.form({
              style: 'display:flex;gap:6px',
              onsubmit: async e => { e.preventDefault(); await sendChat(inp.value); inp.value = ''; }
            }, inp, h.button({ type: 'submit', 'data-on': 'true' }, 'Send'))
          : h.small({ class: 'pk-card', style: 'opacity:.8' }, postBlockReason()),
        () => {
          const visible = msgs.val.filter(m => m.role !== 'guest' && !isRevoked(m.author, m.sub, m.actorId));
          return h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
            !visible.length ? h.small('No messages yet.') : null,
            ...visible.map(m => h.div({ style: 'border-top:1px solid #8883;padding-top:6px' },
              h.div({ style: 'display:flex;justify-content:space-between;font-size:12px' },
                h.b(m.author || 'Peer', m.sub ? ' ✓' : '', m.role === 'admin' ? ' · Admin' : ''),
                h.small(new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
              ),
              h.div(m.text)
            )),
            hasOlder.val ? h.button({ onclick: () => loadChat(true) }, 'Load older messages') : null
          );
        }
      ))
    );
  };

  const renderGoalEditor = () => {
    const dInp = h.input({ type: 'number', min: 1, value: () => teamDistGoal.val, style: 'width:84px' });
    const mInp = h.input({ type: 'number', min: 10, value: () => teamMinGoal.val, style: 'width:84px' });
    return h.form({
      class: 'pk-card',
      style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px',
      onsubmit: e => { e.preventDefault(); saveGoals(dInp.value, mInp.value); }
    },
      h.b('Targets:'),
      h.label('km ', dInp),
      h.label('min ', mInp),
      h.button({ type: 'submit' }, 'Save Goals'),
      h.button({ type: 'button', onclick: () => openInviteQr('admin') }, 'Invite Coach/Admin')
    );
  };

  const renderLeaderboard = () => h.div({ style: 'display:grid;gap:12px' },
    () => (cohortTick.val, !state.cohortId ? renderOnboardingCard() : h.div({ style: 'display:grid;gap:10px' },
      h.div({ class: 'pk-card', style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
        h.b({ style: 'margin-right:auto' }, 'Cooperative Cohort Goals'),
        h.small({ style: 'opacity:.8;border:1px solid #8884;border-radius:999px;padding:1px 8px' }, () => roleLabel(cohortRole.val)),
        h.label(h.input({
          type: 'checkbox',
          checked: () => !!state.cohortShare,
          disabled: () => !canPost(),
          onchange: e => { state.cohortShare = e.target.checked; }
        }), ' Auto-share PR proofs'),
        h.button({ 'data-on': showRaw, onclick: () => { showRaw.val = !showRaw.val; } }, () => showRaw.val ? 'Hide Raw Ranks' : 'Show Raw Ranks')
      ),
      () => isAdmin() ? renderGoalEditor() : h.span(),
      () => {
        const list = proofs.val.filter(p => !isRevoked(p.actor, p.sub, p.actorId));
        const totDist = list.reduce((a, p) => a + (+p.distKm || 0), 0);
        const totMin = list.reduce((a, p) => a + (+p.mins || 0), 0);
        const dPct = Math.min(100, Math.round(totDist / teamDistGoal.val * 100));
        const mPct = Math.min(100, Math.round(totMin / teamMinGoal.val * 100));
        const byActor = new Map(), myDaySet = new Set();
        for (const p of list) {
          const k = p.sub || p.actorId || p.actor;
          if (!byActor.has(k)) byActor.set(k, { actor: p.actor, sub: p.sub || null, actorId: p.actorId || null, days: new Set(), count: 0, best: 0, metric: p.metric });
          const st = byActor.get(k);
          st.days.add(p.day); st.count++;
          if ((+p.val || 0) > st.best) { st.best = +p.val; st.metric = p.metric; }
          if (isSelfEntry(p)) myDaySet.add(p.day);
        }
        const consistency = [...byActor.values()]
          .map(s => ({ actor: s.actor, sub: s.sub, actorId: s.actorId, days: s.days.size, count: s.count, best: s.best, metric: s.metric }))
          .sort((a, b) => b.days - a.days);
        const myDays = myDaySet.size, adm = isAdmin();
        return h.div({ style: 'display:grid;gap:10px' },
          h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
            h.small(`Shared Distance: ${totDist.toFixed(1)} / ${teamDistGoal.val} km (${dPct}%)`),
            h.div({ style: 'height:8px;background:#8883;border-radius:4px;overflow:hidden' }, h.div({ style: `width:${dPct}%;height:100%;background:#10b981` })),
            h.small(`Shared Active Minutes: ${Math.round(totMin)} / ${teamMinGoal.val} min (${mPct}%)`),
            h.div({ style: 'height:8px;background:#8883;border-radius:4px;overflow:hidden' }, h.div({ style: `width:${mPct}%;height:100%;background:#2563eb` }))
          ),
          h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
            h.b(`Consistency League · Your active days: ${myDays}`),
            !consistency.length ? h.small('Verified PR & activity proofs will appear here.') : null,
            ...consistency.map(c => h.div({ style: 'display:flex;gap:8px;justify-content:space-between;align-items:center;font-size:13px' },
              h.span(`${c.actor}${c.sub ? ' ✓' : ''}${isSelfEntry(c) ? ' (You)' : ''}`),
              h.span({ style: 'display:flex;gap:6px;align-items:center' },
                h.b(`${c.days} consistent day(s) · ${c.count} proofs`),
                adm && !isSelfEntry(c) ? h.button({ style: 'padding:2px 6px;font-size:11px', onclick: () => revokePeer(c) }, 'Revoke') : null
              )
            ))
          ),
          showRaw.val ? h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
            h.b('Raw Verified PR Ranks (Opt-In)'),
            ...[...list].sort((a, b) => (b.val || 0) - (a.val || 0)).slice(0, 20).map((p, i) => h.div({ style: 'display:flex;justify-content:space-between;font-size:12px' },
              h.span(`#${i + 1} ${p.actor}${p.sub ? ' ✓' : ''} · ${p.sport} ${p.metric}`),
              h.b(`${p.val} (${p.witnesses?.length || 1}✓)`)
            ))
          ) : h.span()
        );
      }
    ))
  );

  // --- EVENTS, LIFECYCLE & DISPOSE ---
  derive(() => {
    if (signal?.aborted) return;
    if (state.activeView === 'cohort-chat') markSeen();
  });
  derive(() => {
    if (signal?.aborted) return;
    cohortTick.val;
    if (state.cohortId) { loadRoles(); loadChat(false); loadProofs(); }
  });

  if (state.pendingCohortInvite) {
    const inv = state.pendingCohortInvite;
    state.pendingCohortInvite = null;
    joinFromInvite(inv);
  } else if (location.hash.startsWith('#role=')) {
    const raw = decodeURIComponent(location.hash.slice(6));
    if (!raw.startsWith('pck1.')) {
      history.replaceState(null, '', location.pathname + location.search);
      joinFromInvite(raw);
    }
  }

  events.on('auth:changed', () => { authTick.val++; loadRoles(); });
  events.on('cohort:join', joinFromInvite);
  events.on('notify:action', act => {
    const view = act?.data?.view;
    if (view === 'cohort-chat' || view === 'cohort-board') state.activeView = view;
  });
  events.on('challenge:proof', signAndPublishProof);
  events.on('mesh:chat', ingestChat);
  events.on('mesh:proof', ingestProof);
  events.on('mesh:witness', ingestWitness);
  events.on('mesh:role', ingestRole);
  events.on('mesh:goals', ingestGoals);
  events.on('mesh:event', e => {
    if (!e || e.local) return;
    if (e.topic === 'proof') ingestProof(e.payload);
    else if (e.topic === 'witness') ingestWitness(e.payload);
    else if (e.topic === 'chat') ingestChat(e.payload);
    else if (e.topic === 'role') ingestRole(e.payload);
    else if (e.topic === 'goals') ingestGoals(e.payload);
  });
  events.on('db:changed', tags => {
    if (tags.includes('*') || tags.includes('vault_items')) { loadRoles(); loadChat(false); loadProofs(); }
  });

  const dispose = () => { clearPendingChat(); inviteModal?.close(); inviteModal = null; aprvCache.clear(); };
  defer(dispose);

  return {
    facets: [
      { kind: 'tab', id: 'cohort-chat', pillar: 'Body/More', title: 'Cohort Chat', badge: () => unread.val, hiddenWhenEmpty: isHidden, render: renderChat },
      { kind: 'tab', id: 'cohort-board', pillar: 'Body/More', title: 'Leaderboard', hiddenWhenEmpty: isHidden, render: renderLeaderboard },
      { kind: 'action', id: 'cohort-qr', title: 'Share Cohort QR', hiddenWhenEmpty: isHidden, run: () => openInviteQr('member') },
      { kind: 'action', id: 'cohort-create', title: 'Create Cohort', hiddenWhenEmpty: () => !canMint() && !isHidden(), run: () => requestCreateCohort() }
    ],
    dispose
  };
}
