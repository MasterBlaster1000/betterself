/**
 * @fileoverview Lazy-loaded (`defaultBundle: false`, `opt-in:social`) P2P social cartridge providing cursor-paginated Cohort Chat, zero-server QR invites, cooperative proof-verified leaderboard, Passkey/SSO identity binding, and 60s burst-coalesced `cohort-chat` smart notification delivery.
 *
 * - Remains hidden from the default solo-athlete dock unless an active cohort (`state.cohortId`) is joined or `opt-in:social` is enabled in Vault capabilities.
 * - Resolves verified `state.auth.user` (`sub` and display name) on `auth:changed` to pre-label cohort chat messages and cryptographically bind `challenge:proof` HMAC-SHA256 digests to a stable identity when signed in, degrading seamlessly to anonymous local actor IDs when signed out.
 * - Implements keyset-paginated Cohort Chat (`vault_items` `kind='chat'`, 50 messages per page via `"Load older messages"`), real-time Trystero `mesh.publish('chat')` sync, and a `localStorage`-backed unread dock badge cleared automatically when viewing chat.
 * - Exposes the `"Share Cohort QR"` modal packing `{ cohortId, key }` via `ctx.share.packLink`, sanitizing the QR SVG through `DOMParser('image/svg+xml')` and `ctx.ui.slotSvg`, showing a truncated URL preview, and copying the full link to the clipboard.
 * - Renders a cooperative team-goal (shared distance and active minutes) and personal consistency-league leaderboard with raw PR rank sorting gated behind an explicit toggle; subscribes to opt-in `challenge:proof` drafts, signs digests via HMAC-SHA256 (`crypto.subtle`), publishes to `mesh`, and verifies/witnesses incoming peer proofs idempotently in `vault_items` (`kind='proof'`).
 * - Routes incoming peer chat messages (coalesced over a 60s burst window) and cooperative team-goal completions through `ctx.notify.send` into the grouped `cohort-chat` channel (`cat: 'social'`), and navigates to `cohort-chat` / `cohort-board` on `notify:action`.
 * - Side effects: Writes chat and proof records to `vault_items`, broadcasts over `ctx.mesh`, reads/writes `localStorage` cursor/actor keys, schedules a 60s chat coalescing timer, and clears pending notification timers and any open invite modal in `dispose()`.
 */
export const meta = { defaultBundle: false, tier: 'opt-in:social' };

export default function init(ctx) {
  const { van, state, capabilities, db, mesh, share, ui, notify, events, signal, defer } = ctx;
  const { tags: h, state: vState, derive } = van;

  const enc = new TextEncoder();
  const jParse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const actorId = () => (localStorage.pk_actor ||= `ath_${crypto.randomUUID().slice(0, 8)}`);
  const isHidden = () => !state.cohortId && !capabilities.has('opt-in:social');
  const seenKey = () => `seen_${state.cohortId || 'none'}`;

  const authTick = vState(0);
  const authUser = () => (authTick.val, state.auth?.user || null);
  const authSub = () => authUser()?.sub || null;
  const myName = () => {
    const u = authUser();
    return u?.name || u?.email?.split('@')[0] || state.athleteName || actorId();
  };
  const isSelfEntry = e => {
    const sub = authSub();
    return (sub && e?.sub === sub) || (e?.actor || e?.author) === myName();
  };

  const msgs = vState([]), hasOlder = vState(false), unread = vState(0);
  const proofs = vState([]), showRaw = vState(false), teamDistGoal = vState(100), teamMinGoal = vState(600);
  let cursorTs = Number.MAX_SAFE_INTEGER, inviteModal = null, pendingChat = [], chatFlushTimer = null;

  const ensureCohort = () => {
    if (!state.cohortId) {
      state.cohortId = localStorage.pk_cohort = `coh_${crypto.randomUUID().slice(0, 8)}`;
      state.cohortKey = localStorage.pk_ckey = crypto.randomUUID().replace(/-/g, '');
    } else if (!state.cohortKey) {
      state.cohortKey = localStorage.pk_ckey || (localStorage.pk_ckey = crypto.randomUUID().replace(/-/g, ''));
    }
    return { cohortId: state.cohortId, key: state.cohortKey };
  };

  const hmacHex = async (payload, secret) => {
    const key = await crypto.subtle.importKey('raw', enc.encode(secret || 'pocket-cohort'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const body = JSON.stringify(payload, Object.keys(payload).sort());
    return hex(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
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
    if (isSelfEntry(msg)) return;
    if (state.activeView === 'cohort-chat' && !document.hidden) return;
    if (pendingChat.some(m => m.id === msg.id)) return;
    pendingChat.push(msg);
    if (!chatFlushTimer) chatFlushTimer = setTimeout(flushChatNotif, 60e3);
  };

  const checkCohortGoals = list => {
    if (!state.cohortId || !list.length) return;
    const totDist = list.reduce((a, p) => a + (+p.distKm || 0), 0);
    const totMin = list.reduce((a, p) => a + (+p.mins || 0), 0);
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
    const { cohortId } = ensureCohort(), ts = Date.now(), id = `msg_${ts}_${crypto.randomUUID().slice(0, 6)}`;
    const sub = authSub();
    const payload = { id, cid: cohortId, author: myName(), ...(sub ? { sub } : {}), text: body, ts };
    await db.exec(
      `INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'chat',?,'',?)`,
      [id, ts, JSON.stringify(payload)], ['vault_items']
    );
    mesh.publish('chat', payload);
    markSeen();
  };

  const ingestChat = async p => {
    if (!p?.id || !p.cid || !p.text) return;
    await db.exec(
      `INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'chat',?,'',?)`,
      [p.id, p.ts || Date.now(), JSON.stringify(p)], ['vault_items']
    );
    queueChatNotif(p);
  };

  // --- 2. ZERO-SERVER QR INVITE MODAL ---
  const openInviteQr = async () => {
    const creds = ensureCohort();
    const link = await share.packLink(creds);
    const trunc = link.length > 44 ? `${link.slice(0, 24)}…${link.slice(-14)}` : link;
    const svgRaw = share.qrSvg(link);
    const parsedSvg = new DOMParser().parseFromString(svgRaw, 'image/svg+xml').querySelector('svg');
    const qrHost = h.div({ style: 'width:200px;height:200px;margin:0 auto' });
    ui.slotSvg(qrHost, parsedSvg ? parsedSvg.outerHTML : svgRaw);

    inviteModal?.close();
    inviteModal = ui.modal(h.div({ style: 'display:grid;gap:10px;text-align:center' },
      h.h3({ style: 'margin:0' }, 'Share Cohort QR'),
      qrHost,
      h.code({ style: 'font-size:12px;word-break:break-all' }, trunc),
      h.div({ style: 'display:flex;gap:6px;justify-content:center' },
        h.button({
          'data-on': 'true',
          onclick: async () => {
            await navigator.clipboard?.writeText(link).catch(() => {});
            ui.toast('Invite link copied');
            inviteModal?.close();
          }
        }, 'Copy Invite Link'),
        h.button({ onclick: () => inviteModal?.close() }, 'Close')
      )
    ), { onClose: () => { inviteModal = null; } });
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
    if (!state.cohortId || !state.cohortShare || !draft) return;
    const { cohortId, key } = ensureCohort(), ts = draft.ts || Date.now();
    const sub = authSub();
    const core = {
      id: draft.id || `prf_${ts}_${crypto.randomUUID().slice(0, 6)}`,
      cid: cohortId, actor: myName(),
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
    const { sig, witnesses, ...core } = p;
    const expected = await hmacHex(core, state.cohortKey || state.cohortId);
    if (sig !== expected) return;
    const me = myName();
    const wSet = [...new Set([...(witnesses || []), me])];
    await db.exec(
      `INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'proof',?,?,?)`,
      [p.id, p.ts || Date.now(), sig, JSON.stringify({ ...core, sig, witnesses: wSet })], ['vault_items']
    );
    if (!witnesses?.includes(me)) mesh.publish('witness', { id: p.id, cid: p.cid, witness: me });
  };

  const ingestWitness = async w => {
    if (!w?.id || !w.witness || w.cid !== state.cohortId) return;
    const [row] = await db.query(`SELECT ts,hash,meta FROM vault_items WHERE id=? AND kind='proof'`, [w.id]).catch(() => []);
    if (!row) return;
    const m = jParse(row.meta, {}), wSet = [...new Set([...(m.witnesses || []), w.witness])];
    await db.exec(`UPDATE vault_items SET meta=? WHERE id=?`, [JSON.stringify({ ...m, witnesses: wSet }), w.id], ['vault_items']);
  };

  // --- VIEWS ---
  const renderChat = () => {
    const inp = h.input({ placeholder: 'Message cohort...', style: 'flex:1' });
    return h.div({ style: 'display:grid;gap:10px' },
      h.div({ class: 'pk-card', style: 'display:flex;gap:6px;align-items:center' },
        h.b({ style: 'margin-right:auto' }, () => `Cohort Chat${state.cohortId ? ` (${state.cohortId})` : ''}`),
        () => authSub() ? h.small({ style: 'opacity:.75' }, `${myName()} ✓`) : h.span(),
        h.button({ onclick: openInviteQr }, 'Share QR')
      ),
      h.form({
        style: 'display:flex;gap:6px',
        onsubmit: async e => { e.preventDefault(); await sendChat(inp.value); inp.value = ''; }
      }, inp, h.button({ type: 'submit', 'data-on': 'true' }, 'Send')),
      () => h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        !msgs.val.length ? h.small('No messages yet.') : null,
        ...msgs.val.map(m => h.div({ style: 'border-top:1px solid #8883;padding-top:6px' },
          h.div({ style: 'display:flex;justify-content:space-between;font-size:12px' },
            h.b(m.author || 'Peer', m.sub ? ' ✓' : ''),
            h.small(new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
          ),
          h.div(m.text)
        )),
        hasOlder.val ? h.button({ onclick: () => loadChat(true) }, 'Load older messages') : null
      )
    );
  };

  const renderLeaderboard = () => h.div({ style: 'display:grid;gap:12px' },
    h.div({ class: 'pk-card', style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
      h.b({ style: 'margin-right:auto' }, 'Cooperative Cohort Goals'),
      h.label(h.input({ type: 'checkbox', checked: () => !!state.cohortShare, onchange: e => { state.cohortShare = e.target.checked; } }), ' Auto-share PR proofs'),
      h.button({ 'data-on': showRaw, onclick: () => { showRaw.val = !showRaw.val; } }, () => showRaw.val ? 'Hide Raw Ranks' : 'Show Raw Ranks')
    ),
    () => {
      const list = proofs.val;
      const totDist = list.reduce((a, p) => a + (+p.distKm || 0), 0);
      const totMin = list.reduce((a, p) => a + (+p.mins || 0), 0);
      const dPct = Math.min(100, Math.round(totDist / teamDistGoal.val * 100));
      const mPct = Math.min(100, Math.round(totMin / teamMinGoal.val * 100));
      const byActor = new Map();
      const myDaySet = new Set();
      for (const p of list) {
        const k = p.sub || p.actor;
        if (!byActor.has(k)) byActor.set(k, { actor: p.actor, sub: p.sub || null, days: new Set(), count: 0, best: 0, metric: p.metric });
        const st = byActor.get(k);
        st.days.add(p.day); st.count++;
        if ((+p.val || 0) > st.best) { st.best = +p.val; st.metric = p.metric; }
        if (isSelfEntry(p)) myDaySet.add(p.day);
      }
      const consistency = [...byActor.values()]
        .map(s => ({ actor: s.actor, sub: s.sub, days: s.days.size, count: s.count, best: s.best, metric: s.metric }))
        .sort((a, b) => b.days - a.days);
      const myDays = myDaySet.size;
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
          ...consistency.map(c => h.div({ style: 'display:flex;justify-content:space-between;font-size:13px' },
            h.span(`${c.actor}${c.sub ? ' ✓' : ''}${isSelfEntry(c) ? ' (You)' : ''}`),
            h.b(`${c.days} consistent day(s) · ${c.count} proofs`)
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
  );

  // --- EVENTS, LIFECYCLE & DISPOSE ---
  derive(() => {
    if (signal?.aborted) return;
    if (state.activeView === 'cohort-chat') markSeen();
  });
  derive(() => {
    if (signal?.aborted) return;
    if (state.cohortId) { loadChat(false); loadProofs(); }
  });

  events.on('auth:changed', () => { authTick.val++; });
  events.on('notify:action', act => {
    const view = act?.data?.view;
    if (view === 'cohort-chat' || view === 'cohort-board') state.activeView = view;
  });
  events.on('challenge:proof', signAndPublishProof);
  events.on('mesh:chat', ingestChat);
  events.on('mesh:proof', ingestProof);
  events.on('mesh:witness', ingestWitness);
  events.on('mesh:event', e => {
    if (!e || e.local) return;
    if (e.topic === 'proof') ingestProof(e.payload);
    else if (e.topic === 'witness') ingestWitness(e.payload);
  });
  events.on('db:changed', tags => {
    if (tags.includes('*') || tags.includes('vault_items')) { loadChat(false); loadProofs(); }
  });

  const dispose = () => { clearPendingChat(); inviteModal?.close(); inviteModal = null; };
  defer(dispose);

  return {
    facets: [
      { kind: 'tab', id: 'cohort-chat', pillar: 'Body/More', title: 'Cohort Chat', badge: () => unread.val, hiddenWhenEmpty: isHidden, render: renderChat },
      { kind: 'tab', id: 'cohort-board', pillar: 'Body/More', title: 'Leaderboard', hiddenWhenEmpty: isHidden, render: renderLeaderboard },
      { kind: 'action', id: 'cohort-qr', title: 'Share Cohort QR', hiddenWhenEmpty: isHidden, run: openInviteQr }
    ],
    dispose
  };
}
