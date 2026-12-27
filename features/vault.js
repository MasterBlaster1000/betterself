/**
 * @fileoverview Vault & Identity configuration drawer, W3C WebAuthn Level 3 Passkeys (PRF HKDF key derivation & Signal API), OAuth 2.0 PKCE/Native SSO (Google, Sign in with Apple), Guest Preview Privacy Cloak & 45-Day Correlated Biophysical Seeder, Smart Notifications, Adaptive JITAI Reminders, Flexible Scheduling & Quiet Hours preferences, OPFS storage telemetry, Passkey/PIN/biometric EXIF-stripped photo gallery, zero-cloud Store-ZIP backup/restore, and clinician summary exporter.
 * - Manages offline-verifiable WebAuthn L3 Passkeys (`kv_cfg('auth_creds')`) with local ECDSA P-256 assertion checks, `prf` HKDF-SHA256 derivation of in-memory AES-GCM-256 vault keys and optional deterministic Trystero room secrets, Conditional UI autofill, and Signal API credential hygiene, paired with Google & Sign in with Apple OAuth 2.0 PKCE / native `companion.js` SSO (`kv_cfg('auth_session'/'auth_tokens_enc')`, `state.auth`, `auth:changed`).
 * - Integrates Guest Preview Mode (`ctx.guest`, `ctx.prefs`, `guest:changed`) for unpaired cold-start onboarding (`guest.autoOfferUnpaired`) and 1-tap owner Vault Privacy Cloaking: zeroes unlocked PIN/PRF secrets and photo object URLs on transition, cloaks the Photo Vault with interactive placeholder silhouette comparison cards, and seeds 45 days of statistically coupled AR(1) HRV/sleep, 320s research/75s ectopic R-R traces, 5.25 km loop GPS tracks, multi-sport sessions, progressive strength sets, steps, body composition, and 12-muscle soreness data.
 * - Surfaces Trystero room pairing (plus 1-tap PRF room-key derivation), manual outbox flushing with dead-letter quarantine badge (`state.deadLetters`), `colorScheme` theme switching, live OPFS quota bars comparing `snap.sqlite` mirror usage against media assets, opt-in pack toggles (`window.pocketPlug.togglePack`), and 4 one-tap athlete persona presets updating packs and `ctx.prefs` (`home_widgets`).
 * - Embeds collapsible `"Smart Reminders (JITAI)"`, `"Notifications"`, and `"Quiet Hours & Scheduling"` panels configuring JITAI caps/cooldowns/resets, 5-channel delivery toggles, DND override, `"Send Test Alert"` via `ctx.notify`, Quiet Hours & Sleep Window auto-sync, gap buffers, conflict shifting, critical bypasses, and missed-workout rippling via `ctx.sched`.
 * - Secures progress photos (`vault_items` `kind='photo'`) behind Passkey PRF unlock, native companion biometric Keychain unlock, or fallback SHA-256 PIN (`kv_cfg('pin_hash')`) with destructive PIN-reset purge, client-side WebP EXIF/GPS stripping, CSS `clip-path` comparison slider, and opt-in backup manifest toggle.
 * - Discovers all user tables dynamically via `sqlite_master` (FK-safe order) to bundle JSON dumps (excluding `auth_tokens_enc`) and OPFS media into a zero-dependency Method-0 STORE `.zip` archive with bitwise CRC32, downloads raw `snap.sqlite` binaries via companion RPC, restores `.zip`/`.json` backups idempotently, and exports 30–90d read-only clinician summaries as standalone `.html` or hidden `@media print` `<iframe>` PDF printouts.
 * - Side effects: Reads/writes `kv_cfg`, `vault_items`, all discovered tables, `sessionStorage.pk_oauth`, `ctx.prefs`, and OPFS `assets`; requests optional Notification permission; zeroes unlocked PIN buffers, in-memory `CryptoKey`/PRF secrets, revokes photo object URLs, and locks the gallery inside `dispose()` and on `guest:changed`.
 */
export default function init(ctx) {
  const { van, state, capabilities, config, db, assets, mesh, prefs, guest, notify, sched, jitai, events, ui, url, defer } = ctx;
  const { tags: h, state: vState } = van;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const PACKS = ['opt-in:pro-lab', 'opt-in:studio', 'opt-in:social'];
  const DEF_NOTIF = { ch: { inapp: 1, web: 1, native: 1, mesh: 1 }, dailyCap: 3, quiet: [1320, 420], autoSleep: 1, dnd: 0, webhook: '' };
  const DEF_QUIET = { startM: 1320, endM: 420, syncSleep: true, bufferM: 15, autoShift: true, allow: ['wake_alarm', 'race'] };
  const DEF_JITAI = { capDay: 2, minGapMin: 180, quietStart: 1320, quietEnd: 420, paused: false, fired: { day: '', n: 0, ts: 0 } };
  const PERSONAS = {
    Runner: [[], ['readiness', 'cardio-recent', 'steps', 'cardio-load', 'sleep-scs']],
    'Strength Lifter': [[], ['readiness', 'strength-plan', 'muscle-readiness', 'steps', 'cardio-load']],
    'Holistic Health': [[], ['readiness', 'steps', 'sleep-scs', 'kine-plan', 'body-trend']],
    'Power User': [PACKS, ['readiness', 'cardio-load', 'cardio-recent', 'strength-plan', 'steps', 'sleep-scs']]
  };
  const SILHOUETTES = [
    ['guest_a', 'Day 1 Baseline', '#475569', 'M50 18a11 11 0 1 0 0 22 11 11 0 0 0 0-22zm-20 30c-4 0-7 3-7 7v32h8V62h3v78h13V96h6v44h13V62h3v25h8V55c0-4-3-7-7-7H30z'],
    ['guest_b', 'Day 45 Preview', '#10b981', 'M50 18a11 11 0 1 0 0 22 11 11 0 0 0 0-22zm-23 29c-4 0-7 3-7 7v33h8V61h5v79h13V95h8v45h13V61h5v26h8V54c0-4-3-7-7-7H27z']
  ].map(([id, label, fill, path]) => ({
    id, label,
    src: `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 160"><rect width="100" height="160" fill="#0f172a"/><path d="${path}" fill="${fill}" opacity="0.88"/><text x="50" y="153" font-family="system-ui,sans-serif" font-size="7" fill="#cbd5e1" text-anchor="middle">${label}</text></svg>`)}`
  }));

  const guestVal = () => {
    const g = state.guestMode;
    return typeof g === 'object' && g !== null && 'val' in g ? g.val : g;
  };
  const isGuest = () => !!guestVal();
  const defPersona = () => (PERSONAS[config?.guest?.defaultPersona] ? config.guest.defaultPersona : 'Holistic Health');
  const setPref = (k, v) => (prefs?.set ? prefs.set(k, v) : localStorage.setItem(k, JSON.stringify(v)));

  const authCfg = () => {
    const a = config?.auth || {};
    return {
      rpId: !a.rpId || a.rpId === 'auto' ? location.hostname : a.rpId,
      redirectUri: !a.redirectUri || a.redirectUri === 'auto' ? location.origin + location.pathname : a.redirectUri,
      googleClientId: a.googleClientId || '',
      appleClientId: a.appleClientId || '',
      brokerUrl: a.brokerUrl || ''
    };
  };

  const quota = vState({ sqliteBytes: 0, mediaBytes: 0, usage: 0, quota: 1 });
  const jitaiCfg = vState({ ...DEF_JITAI }), jitaiMem = vState({});
  const authCreds = vState([]), authCaps = vState({}), authSess = vState(null), hasPrfRoom = vState(false);
  const pinHash = vState(''), photoBak = vState(false), unlocked = vState(false);
  const photos = vState([]), cmpA = vState(''), cmpB = vState(''), split = vState(50), summaryDays = vState(30);
  const pickedPersona = vState(defPersona()), welcomeDismissed = vState(false);
  const photoUrls = new Map();
  let secretBuf = '', vaultKey = null, prfRoomSecret = '', encTokensRaw = '', condAbort = null;

  const rand = n => crypto.getRandomValues(new Uint8Array(n));
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf instanceof ArrayBuffer ? buf : buf.buffer ? buf.subarray?.(0) || buf : buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const ub64u = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), c => c.charCodeAt(0));
  const sha256Buf = buf => crypto.subtle.digest('SHA-256', typeof buf === 'string' ? enc.encode(buf) : buf);
  const sha256 = async txt => [...new Uint8Array(await sha256Buf(txt))].map(b => b.toString(16).padStart(2, '0')).join('');
  const fmtMB = b => `${(b / 1048576).toFixed(1)} MB`;
  const fmtMin = m => `${String(Math.floor((m ?? 0) / 60) % 24).padStart(2, '0')}:${String((m ?? 0) % 60).padStart(2, '0')}`;
  const parseMin = hhmm => { const [hr, mn] = String(hhmm || '00:00').split(':').map(Number); return ((hr || 0) * 60 + (mn || 0)) % 1440; };
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dlBlob = (blob, name) => { const a = h.a({ href: url(blob), download: name }); a.click(); };

  const seedGuest = async (targetDb = db, persona = pickedPersona.val || defPersona()) => {
    let s = 42;
    const rnd = () => ((s = (s + 0x6d2b79f5) | 0, Math.imul(s ^ (s >>> 15), 1 | s)) >>> 0) / 4294967296;
    const now = Date.now(), dayStr = d => new Date(now + d * 864e5).toISOString().slice(0, 10);
    const isRunner = persona === 'Runner', isLifter = persona === 'Strength Lifter';
    const stmts = [
      [`DELETE FROM sessions WHERE src='seed'`, []],
      [`DELETE FROM daily_bio WHERE meta LIKE '%"src":"seed"%'`, []],
      [`DELETE FROM catalog WHERE id LIKE 'seed_%'`, []],
      [`DELETE FROM schedule WHERE id LIKE 'seed_%'`, []]
    ];
    let lnPrev = 4.15, prevLoad = 220;

    for (let d = -44; d <= 0; d++) {
      const day = dayStr(d), ts = now + d * 864e5, dow = new Date(ts).getUTCDay();
      const rest = dow === 5 && d !== 0;
      const mode = rest ? 'rest'
        : d === -3 ? 'run'
        : d === -6 ? 'cycle'
        : d === -10 ? 'swim'
        : isRunner ? (d % 4 === 0 ? 'lift' : d % 5 === 0 ? 'kine' : 'run')
        : isLifter ? (d % 4 === 0 ? 'run' : d % 5 === 0 ? 'kine' : 'lift')
        : (d % 3 === 0 ? 'run' : d % 3 === 1 ? 'lift' : 'kine');

      const durMin = rest ? 0 : mode === 'run' ? (d === -3 ? 22 : isRunner ? 52 : 38) : mode === 'cycle' ? 65 : mode === 'swim' ? 34 : mode === 'lift' ? (isLifter ? 58 : 46) : 28;
      const rpe = rest ? 0 : +(d === -3 || dow === 6 ? 8.6 : 5.8 + rnd() * 2.1).toFixed(1);
      const load = Math.round(durMin * rpe);

      if (!rest) {
        const isLoop = mode === 'run' && d === -3;
        const track = isLoop ? Array.from({ length: 265 }, (_, i) => {
          const a = (i / 264) * Math.PI * 2;
          return [
            +(50.1109 + 0.00751 * Math.sin(a)).toFixed(6),
            +(8.6821 + 0.0117 * Math.cos(a)).toFixed(6),
            +(98 + 6 * Math.sin(a * 3)).toFixed(1),
            ts + i * 5000,
            Math.round(154 + 18 * (i / 264) + 3 * Math.sin(i * 0.2)),
            178,
            Math.round(282 + 12 * Math.sin(a * 2)),
            6
          ];
        }) : null;

        const wkIdx = (d + 44) >> 3;
        const metrics = mode === 'run'
          ? { distM: isLoop ? 5245 : Math.round(durMin * (isRunner ? 205 : 185)), eleGainM: isLoop ? 48 : 74, hrAvg: isLoop ? 168 : 152, hrMax: isLoop ? 183 : 174, cadAvg: 176, wattsAvg: isLoop ? 284 : 246, kcal: Math.round(durMin * 11.4), zones: [120, 660, 920, 480, 140], rpe }
          : mode === 'cycle'
          ? { distM: 34200, eleGainM: 310, hrAvg: 149, hrMax: 176, wattsAvg: 228, wattsMax: 540, cadAvg: 89, kcal: 690, zones: [300, 1400, 1300, 700, 200], rpe }
          : mode === 'swim'
          ? { distM: 1800, hrAvg: 144, hrMax: 166, kcal: 390, zones: [180, 780, 720, 300, 60], rpe }
          : mode === 'lift'
          ? { volLoad: Math.round(6400 + wkIdx * 380), kcal: Math.round(durMin * 6.8), hardSets: { quads: 4, chest: 4, lats: 3, glutes: 3, shoulders: 2 }, rpe }
          : { kcal: Math.round(durMin * 4.2), hardSets: { core: 3, glutes: 2 }, rpe };

        const details = mode === 'lift'
          ? {
            muscles: ['quads', 'chest', 'lats', 'glutes', 'shoulders'],
            sets: [
              { exId: 'bb_flat_press', w: 80 + wkIdx * 2.5, r: 6, unit: 'kg', rir: 1.5, done: 1 },
              { exId: 'bb_back_squat', w: 105 + wkIdx * 2.5, r: 5, unit: 'kg', rir: 1.5, done: 1 },
              { exId: 'db_row', w: 32 + wkIdx * 1, r: 8, unit: 'kg', rir: 2, done: 1 }
            ]
          }
          : isLoop ? { splits: [248, 251, 253, 250, 246] } : { muscles: mode === 'kine' ? ['core', 'glutes', 'hips'] : ['quads', 'calves'] };

        stmts.push([
          `INSERT OR REPLACE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          [`seed_${d}`, day, ts, durMin * 60, mode === 'lift' ? 'strength' : mode === 'kine' ? 'kine' : 'cardio', mode === 'kine' ? 'mobility' : mode, load, +(load * 0.68).toFixed(1), JSON.stringify(metrics), JSON.stringify(details), track ? JSON.stringify(track) : null, 'seed']
        ]);
      }

      const ln = +(4.16 + 0.45 * (lnPrev - 4.16) - 0.00048 * prevLoad + (rnd() - 0.5) * 0.065).toFixed(3);
      const rmssd = +Math.exp(ln).toFixed(1), rhr = Math.round(51 + (4.2 - ln) * 16);
      const rr320 = d === 0 ? Array.from({ length: 410 }, (_, i) => Math.round(785 + 34 * Math.sin(i * 1.23) + 26 * Math.sin(i * 0.49) + (rnd() - 0.5) * 8)) : null;
      stmts.push([
        `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
        [day, 'hrv', 'rmssd:ble', ln, JSON.stringify({ rmssd, ln, rhr, sqi: d === 0 ? 98 : 94, durS: d === 0 ? 322 : 90, posture: 'seated', rejected: false, rr: rr320, src: 'seed' }), 1]
      ]);
      if (d === -1) {
        const rrRej = Array.from({ length: 96 }, (_, i) => (i % 6 === 0 ? 1395 : Math.round(785 + (rnd() - 0.5) * 18)));
        stmts.push([
          `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
          [day, 'hrv', 'rmssd:ppg', +(ln - 0.12).toFixed(3), JSON.stringify({ rmssd: +(rmssd * 0.88).toFixed(1), ln: +(ln - 0.12).toFixed(3), rhr: rhr + 2, sqi: 74, durS: 75, posture: 'seated', rejected: true, rr: rrRej, src: 'seed' }), 4]
        ]);
      }
      stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`, [day, 'rhr', 'ble', rhr, '{"src":"seed"}', 1]]);

      const wkndShift = dow === 0 || dow === 6 ? 42 : 0, lateLoad = prevLoad > 310;
      const latMin = Math.round(11 + (lateLoad ? 21 : 0) + rnd() * 6), netMin = Math.round(458 - prevLoad * 0.065 + (rnd() - 0.5) * 22);
      stmts.push([
        `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
        [day, 'sleep', 'main', netMin, JSON.stringify({ bedMin: (1390 + wkndShift) % 1440, wakeMin: 430 + wkndShift, latMin, awakeMin: 14, nap: false, src: 'seed' }), 1]
      ]);
      if (lateLoad) {
        stmts.push([
          `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
          [day, 'factor', 'late_workout:-120', 1, JSON.stringify({ off_h: -2, key: 'late_workout', qty: 1, unit: 'session', src: 'seed' }), 2]
        ]);
      }
      if (dow === 6) {
        stmts.push([
          `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
          [day, 'factor', 'caffeine:-240', 2, JSON.stringify({ off_h: -4, key: 'caffeine', qty: 2, unit: 'cups', src: 'seed' }), 2]
        ]);
      }
      stmts.push([
        `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
        [day, 'steps', 'main', Math.round((isRunner ? 8900 : 7300) + rnd() * 5100), '{"src":"seed"}', 1]
      ]);
      if (d % 3 === 0 || d === 0) {
        const kg = +(76.9 - ((d + 44) / 44) * 0.7 + (rnd() - 0.5) * 0.35).toFixed(1), bf = +(14.6 - ((d + 44) / 44) * 0.4).toFixed(1);
        stmts.push([
          `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
          [day, 'body', 'weight', kg, JSON.stringify({ bf, lbm: +(kg * (1 - bf / 100)).toFixed(1), girths: { waist: 81 }, src: 'seed' }), 1]
        ]);
      }
      lnPrev = ln; prevLoad = load;
    }

    const today = dayStr(0);
    for (const [m, sev, sets] of [['quads', 2, 4], ['chest', 1, 4], ['lats', 1, 3], ['glutes', 2, 3], ['hamstrings', 1, 2], ['shoulders', 0, 2]]) {
      stmts.push([
        `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`,
        [today, 'soreness', m, sev, JSON.stringify({ sev, sets, src: 'seed' }), 1]
      ]);
    }
    stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,?)`, [today, 'readiness', 'main', 84, '{"subj":4,"ctx":[],"src":"seed"}', 1]]);
    stmts.push([`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,?,?,?,?,?,?)`, ['seed_iv_1', 'interval', '6x3m VO2 Cruise', 'quads,calves', 'none', '', '{"steps":"6x(180@4:Work,90@2:Rest)"}']]);
    stmts.push([`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,?,?,?,?,?,?)`, ['seed_tpl_1', 'tpl', 'Upper / Lower Prime', 'quads,chest,lats', 'barbell,dumbbell', '', '{"sets":[["bb_flat_press",4,6],["bb_back_squat",4,5],["db_row",3,8]]}']]);
    stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,?,?)`, ['seed_sch_1', dayStr(1), isLifter ? 'strength' : 'cardio', isLifter ? 'seed_tpl_1' : 'seed_iv_1', '{"src":"seed"}']]);
    stmts.push([`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)`, ['cardio_prof', '{"age":32,"rhr":51,"hrMax":186,"lthr":171,"model":"karvonen"}']]);
    stmts.push([`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES(?,?)`, ['kine_cfg', '{"calibrated":true,"split":"upper_lower","tone":"concise","durMin":35,"bwKg":76.2,"bpm":60,"equip":["barbell","dumbbell","pullup_bar"],"injuries":[]}']]);

    await targetDb.batch(stmts, ['sessions', 'daily_bio', 'catalog', 'schedule', 'kv_cfg']);
  };

  const enterGuest = async (persona = pickedPersona.val || defPersona()) => {
    if (!guest?.enter) return ui.toast('Guest virtualizer unavailable in kernel');
    pickedPersona.val = persona;
    await guest.enter(seedGuest, persona);
    const [, widgets] = PERSONAS[persona] || PERSONAS['Holistic Health'];
    setPref('home_widgets', { order: widgets, hidden: [] });
    ui.toast(`Guest Preview active (${persona})`);
  };

  const clearGuestSeed = async () => {
    if (!isGuest()) return;
    await db.batch([
      [`DELETE FROM sessions WHERE src='seed'`, []],
      [`DELETE FROM daily_bio WHERE meta LIKE '%"src":"seed"%'`, []],
      [`DELETE FROM catalog WHERE id LIKE 'seed_%'`, []],
      [`DELETE FROM schedule WHERE id LIKE 'seed_%'`, []]
    ], ['sessions', 'daily_bio', 'catalog', 'schedule']);
    ui.toast('Demo data cleared — blank slate ready');
  };

  const exitGuest = async (claim = false) => {
    if (!guest?.exit) return;
    await guest.exit(claim);
    ui.toast(claim ? 'Your logged entries were claimed into the pairing outbox' : 'Exited Guest Preview');
  };

  const derToRawP256 = der => {
    const u = new Uint8Array(der), rLen = u[3], rStart = 4, sOff = rStart + rLen + 2, sLen = u[sOff - 1];
    const pad = (src, out, off) => { const s = src.length > 32 ? src.subarray(src.length - 32) : src; out.set(s, off + (32 - s.length)); };
    const raw = new Uint8Array(64);
    pad(u.subarray(rStart, rStart + rLen), raw, 0);
    pad(u.subarray(sOff, sOff + sLen), raw, 32);
    return raw;
  };

  const aesEnc = async obj => {
    if (!vaultKey) return null;
    const iv = rand(12), ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, vaultKey, enc.encode(JSON.stringify(obj)));
    return JSON.stringify({ iv: b64u(iv), ct: b64u(ct) });
  };

  const aesDec = async raw => {
    if (!vaultKey || !raw) return null;
    const { iv, ct } = JSON.parse(raw);
    return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ub64u(iv) }, vaultKey, ub64u(ct))));
  };

  const derivePrf = async prfBytes => {
    if (!prfBytes || isGuest()) return;
    const raw = prfBytes instanceof Uint8Array || prfBytes instanceof ArrayBuffer ? prfBytes : ub64u(prfBytes);
    const base = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey', 'deriveBits']);
    const salt = enc.encode(`pocket-vault-v1:${authCfg().rpId}`);
    vaultKey = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('aes-gcm-vault') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const roomBits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('trystero-room') }, base, 256);
    prfRoomSecret = b64u(roomBits);
    hasPrfRoom.val = true;
  };

  const syncAuthState = async (tokens = null) => {
    if (isGuest()) {
      state.auth = { status: 'guest-preview', provider: null, user: { sub: 'guest', name: `${guestVal()} Preview`, email: '' }, unlocked: false, accessToken: null };
      return;
    }
    const s = authSess.val;
    let t = tokens;
    if (!t && vaultKey && encTokensRaw) t = await aesDec(encTokensRaw).catch(() => null);
    state.auth = {
      status: s ? 'signed-in' : 'guest',
      provider: s?.provider || (unlocked.val && vaultKey ? 'passkey' : null),
      user: s ? { sub: s.sub, name: s.name, email: s.email } : null,
      unlocked: !!(unlocked.val || vaultKey),
      accessToken: t?.accessToken || state.auth?.accessToken || null
    };
    events.emit('auth:changed', { status: state.auth.status, provider: state.auth.provider, unlocked: state.auth.unlocked });
  };

  const parseCreateOpts = j => PublicKeyCredential.parseCreationOptionsFromJSON ? PublicKeyCredential.parseCreationOptionsFromJSON(j) : {
    ...j, challenge: ub64u(j.challenge), user: { ...j.user, id: ub64u(j.user.id) },
    excludeCredentials: (j.excludeCredentials || []).map(c => ({ ...c, id: ub64u(c.id) })),
    extensions: j.extensions?.prf ? { prf: { eval: { first: ub64u(j.extensions.prf.eval.first) } } } : undefined
  };

  const parseGetOpts = j => PublicKeyCredential.parseRequestOptionsFromJSON ? PublicKeyCredential.parseRequestOptionsFromJSON(j) : {
    ...j, challenge: ub64u(j.challenge),
    allowCredentials: (j.allowCredentials || []).map(c => ({ ...c, id: ub64u(c.id) })),
    extensions: j.extensions?.prf ? { prf: { eval: { first: ub64u(j.extensions.prf.eval.first) } } } : undefined
  };

  const registerPasskey = async () => {
    if (isGuest()) return ui.toast('Exit Guest Preview to register passkeys');
    try {
      const { rpId } = authCfg(), salt = b64u(rand(32)), u = authSess.val;
      const jsonOpts = {
        rp: { id: rpId, name: config?.name || 'Zero-Cloud Pocket Hub' },
        user: { id: b64u(rand(16)), name: u?.email || 'athlete@local', displayName: u?.name || 'Pocket Athlete' },
        challenge: b64u(rand(32)),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: authCreds.val.map(c => ({ type: 'public-key', id: c.id })),
        extensions: { prf: { eval: { first: salt } } }
      };
      const native = state.phoneId ? await mesh.rpc('auth', 'passkey', ['create', jsonOpts]).catch(() => null) : null;
      let id, spki = '', prfOut;
      if (native?.id) {
        id = native.id;
        spki = native.response?.publicKey || '';
        prfOut = native.clientExtensionResults?.prf?.results?.first;
      } else {
        const cred = await navigator.credentials.create({ publicKey: parseCreateOpts(jsonOpts) });
        id = cred.id || b64u(cred.rawId);
        const pk = cred.response.getPublicKey?.();
        if (pk) spki = b64u(pk);
        prfOut = cred.getClientExtensionResults?.()?.prf?.results?.first;
      }
      const next = [...authCreds.val, { id, spki, salt, label: `Passkey ${authCreds.val.length + 1}`, createdAt: Date.now() }];
      authCreds.val = next;
      await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('auth_creds',?)`, [JSON.stringify(next)], ['kv_cfg']);
      if (prfOut) { await derivePrf(prfOut); unlocked.val = true; await loadPhotos(); }
      await syncAuthState();
      ui.toast(prfOut ? 'Passkey created & vault unlocked (PRF)' : 'Passkey created');
    } catch (e) { ui.toast(`Passkey setup failed: ${e?.message || 'cancelled'}`); }
  };

  const unlockPasskey = async (mediation = 'optional') => {
    if (isGuest()) return;
    const creds = authCreds.val;
    if (!creds.length && mediation !== 'conditional') return ui.toast('No passkeys registered yet');
    try {
      const { rpId } = authCfg(), chal = b64u(rand(32)), primarySalt = creds[0]?.salt || b64u(rand(32));
      const jsonOpts = {
        rpId, challenge: chal, userVerification: 'required',
        ...(mediation === 'conditional' ? {} : { allowCredentials: creds.map(c => ({ type: 'public-key', id: c.id })) }),
        extensions: { prf: { eval: { first: primarySalt } } }
      };
      const native = mediation !== 'conditional' && state.phoneId ? await mesh.rpc('auth', 'passkey', ['get', jsonOpts]).catch(() => null) : null;
      let id, authData, clientData, sig, prfOut;
      if (native?.id) {
        id = native.id;
        authData = ub64u(native.response.authenticatorData);
        clientData = ub64u(native.response.clientDataJSON);
        sig = ub64u(native.response.signature);
        prfOut = native.clientExtensionResults?.prf?.results?.first;
      } else {
        condAbort?.abort();
        condAbort = new AbortController();
        const cred = await navigator.credentials.get({ publicKey: parseGetOpts(jsonOpts), mediation, signal: condAbort.signal });
        if (!cred) return;
        id = cred.id || b64u(cred.rawId);
        authData = new Uint8Array(cred.response.authenticatorData);
        clientData = new Uint8Array(cred.response.clientDataJSON);
        sig = new Uint8Array(cred.response.signature);
        prfOut = cred.getClientExtensionResults?.()?.prf?.results?.first;
      }
      const rec = creds.find(c => c.id === id);
      if (rec?.spki) {
        const cdHash = new Uint8Array(await sha256Buf(clientData));
        const signed = new Uint8Array(authData.length + cdHash.length);
        signed.set(authData, 0); signed.set(cdHash, authData.length);
        const pub = await crypto.subtle.importKey('spki', ub64u(rec.spki), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
        const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, derToRawP256(sig), signed);
        if (!ok) throw new Error('Offline signature verification failed');
      }
      if (prfOut) await derivePrf(prfOut);
      unlocked.val = true;
      await Promise.all([loadPhotos(), syncAuthState()]);
      if (mediation !== 'conditional') ui.toast(prfOut ? 'Vault unlocked via Passkey PRF' : 'Unlocked via Passkey');
    } catch (e) {
      if (mediation !== 'conditional' && e?.name !== 'AbortError') ui.toast(`Passkey unlock failed: ${e?.message || 'cancelled'}`);
    }
  };

  const revokePasskey = async id => {
    if (isGuest()) return;
    const { rpId } = authCfg();
    const next = authCreds.val.filter(c => c.id !== id);
    authCreds.val = next;
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('auth_creds',?)`, [JSON.stringify(next)], ['kv_cfg']);
    await PublicKeyCredential?.signalUnknownCredential?.({ rpId, credentialId: id }).catch(() => {});
    if (authSess.val?.sub) {
      await PublicKeyCredential?.signalAllAcceptedCredentials?.({ rpId, userId: b64u(enc.encode(authSess.val.sub)), allAcceptedCredentialIds: next.map(c => c.id) }).catch(() => {});
    }
    ui.toast('Passkey removed');
  };

  const applySsoSession = async ({ provider, idToken, accessToken, refreshToken, user, expectedNonce }) => {
    let u = user || {};
    if (idToken) {
      const p = JSON.parse(dec.decode(ub64u(idToken.split('.')[1] || '')));
      if (expectedNonce && p.nonce && p.nonce !== expectedNonce) throw new Error('OAuth nonce mismatch');
      u = { sub: p.sub || u.sub, email: p.email || u.email || '', name: p.name || u.name || p.email?.split('@')[0] || provider, exp: p.exp || 0 };
    }
    const sess = { provider, sub: u.sub || crypto.randomUUID(), name: u.name || provider, email: u.email || '', exp: u.exp || 0 };
    authSess.val = sess;
    const stmts = [[`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('auth_session',?)`, [JSON.stringify(sess)]]];
    if (accessToken || refreshToken) {
      const wrapped = await aesEnc({ accessToken, refreshToken });
      if (wrapped) { encTokensRaw = wrapped; stmts.push([`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('auth_tokens_enc',?)`, [wrapped]]); }
    }
    await db.batch(stmts, ['kv_cfg']);
    await syncAuthState({ accessToken, refreshToken });
    ui.toast(`Signed in with ${provider === 'apple' ? 'Apple' : 'Google'}`);
  };

  const startSso = async provider => {
    if (isGuest()) return ui.toast('Exit Guest Preview to sign in');
    const cfg = authCfg();
    if (state.phoneId) {
      try {
        const res = await mesh.rpc('auth', 'sso', [provider, provider === 'google' ? ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/fitness.activity.read'] : ['email', 'name']]);
        if (res?.idToken || res?.user) return applySsoSession({ ...res, provider });
      } catch {}
    }
    const clientId = provider === 'google' ? cfg.googleClientId : cfg.appleClientId;
    if (!clientId) return ui.toast(`Configure ${provider}ClientId in #app auth`);
    const st = b64u(rand(16)), nonce = b64u(rand(16)), verifier = b64u(rand(48));
    const challenge = b64u(await sha256Buf(verifier));
    sessionStorage.pk_oauth = JSON.stringify({ provider, st, nonce, verifier, ts: Date.now() });
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: cfg.brokerUrl || cfg.redirectUri, state: st, nonce });
    if (provider === 'google') {
      q.set('response_type', 'code'); q.set('code_challenge', challenge); q.set('code_challenge_method', 'S256');
      q.set('scope', 'openid email profile');
      location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
    } else {
      q.set('response_type', 'code id_token');
      q.set('response_mode', cfg.brokerUrl ? 'form_post' : 'fragment');
      q.set('scope', cfg.brokerUrl ? 'name email' : 'openid');
      location.assign(`https://appleid.apple.com/auth/authorize?${q}`);
    }
  };

  const consumeAuthCallback = async () => {
    if (isGuest()) return;
    const cb = state.authCallback;
    if (!cb) return;
    state.authCallback = null;
    if (cb.error) return ui.toast(`SSO error: ${cb.error}`);
    let saved = null;
    try { saved = JSON.parse(sessionStorage.pk_oauth || 'null'); } catch {}
    sessionStorage.removeItem('pk_oauth');
    if (!saved || saved.st !== cb.state || Date.now() - saved.ts > 600000) return ui.toast('OAuth state expired or invalid');
    try {
      let idToken = cb.id_token, accessToken = cb.access_token, refreshToken = '';
      if (cb.code && !idToken) {
        const cfg = authCfg(), ep = cfg.brokerUrl || (saved.provider === 'google' ? 'https://oauth2.googleapis.com/token' : '');
        if (!ep) throw new Error('Broker URL required for code exchange');
        const body = new URLSearchParams({
          grant_type: 'authorization_code', code: cb.code, code_verifier: saved.verifier,
          client_id: saved.provider === 'google' ? cfg.googleClientId : cfg.appleClientId,
          redirect_uri: cfg.brokerUrl || cfg.redirectUri
        });
        const r = await fetch(ep, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
        if (!r.ok) throw new Error(`Token exchange ${r.status}`);
        const tok = await r.json();
        idToken = tok.id_token || idToken; accessToken = tok.access_token || accessToken; refreshToken = tok.refresh_token || '';
      }
      await applySsoSession({ provider: saved.provider, idToken, accessToken, refreshToken, expectedNonce: saved.nonce });
    } catch (e) { ui.toast(`SSO sign-in failed: ${e?.message || 'error'}`); }
  };

  const signOut = async () => {
    authSess.val = null; encTokensRaw = '';
    await db.batch([[`DELETE FROM kv_cfg WHERE k IN ('auth_session','auth_tokens_enc')`, []]], ['kv_cfg']);
    lockVault();
    state.auth = { status: 'guest', provider: null, user: null, unlocked: false, accessToken: null };
    events.emit('auth:changed', { status: 'guest', provider: null, unlocked: false });
    ui.toast('Signed out');
  };

  const crc32 = u8 => {
    let c = 0xffffffff;
    for (const b of u8) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
    return (c ^ 0xffffffff) >>> 0;
  };

  const zipStore = entries => {
    const locals = [], cds = [];
    let off = 0, cdLen = 0;
    for (const { name, data } of entries) {
      const nb = enc.encode(name), crc = crc32(data), sz = data.byteLength;
      const lh = new Uint8Array(30 + nb.length), ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true); ldv.setUint16(4, 20, true); ldv.setUint16(6, 0x0800, true);
      ldv.setUint32(14, crc, true); ldv.setUint32(18, sz, true); ldv.setUint32(22, sz, true); ldv.setUint16(26, nb.length, true);
      lh.set(nb, 30); locals.push(lh, data);
      const ch = new Uint8Array(46 + nb.length), cdv = new DataView(ch.buffer);
      cdv.setUint32(0, 0x02014b50, true); cdv.setUint16(4, 20, true); cdv.setUint16(6, 20, true); cdv.setUint16(8, 0x0800, true);
      cdv.setUint32(16, crc, true); cdv.setUint32(20, sz, true); cdv.setUint32(24, sz, true);
      cdv.setUint16(28, nb.length, true); cdv.setUint32(42, off, true);
      ch.set(nb, 46); cds.push(ch); off += lh.length + sz; cdLen += ch.length;
    }
    const eo = new Uint8Array(22), edv = new DataView(eo.buffer);
    edv.setUint32(0, 0x06054b50, true); edv.setUint16(8, entries.length, true); edv.setUint16(10, entries.length, true);
    edv.setUint32(12, cdLen, true); edv.setUint32(16, off, true);
    return new Blob([...locals, ...cds, eo], { type: 'application/zip' });
  };

  const unzipStore = u8 => {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), files = {};
    let e = u8.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('Invalid ZIP archive');
    let p = dv.getUint32(e + 16, true), n = dv.getUint16(e + 10, true);
    for (let i = 0; i < n; i++) {
      const m = dv.getUint16(p + 10, true), sz = dv.getUint32(p + 20, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      const lh = dv.getUint32(p + 42, true), name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
      const off = lh + 30 + dv.getUint16(lh + 26, true) + dv.getUint16(lh + 28, true);
      if (m === 0) files[name] = u8.subarray(off, off + sz);
      p += 46 + nl + el + cl;
    }
    return files;
  };

  const refreshQuota = async () => { quota.val = await assets.quota().catch(() => quota.val); };
  const clearPhotoUrls = () => { photoUrls.forEach(u => URL.revokeObjectURL(u)); photoUrls.clear(); };
  const lockVault = () => {
    condAbort?.abort(); condAbort = null;
    secretBuf = ''; vaultKey = null; prfRoomSecret = ''; encTokensRaw = ''; hasPrfRoom.val = false;
    unlocked.val = false; clearPhotoUrls(); photos.val = [];
    if (state.auth) state.auth = { ...state.auth, unlocked: false, accessToken: null };
  };

  const getNotifCfg = () => ({ ...DEF_NOTIF, ...(state.notifCfg || {}), ch: { ...DEF_NOTIF.ch, ...(state.notifCfg?.ch || {}) } });
  const getQuietCfg = () => ({ ...DEF_QUIET, ...(state.quietHours || {}), allow: [...(state.quietHours?.allow || DEF_QUIET.allow)] });

  const saveNotifCfg = async patch => {
    const cur = getNotifCfg(), next = { ...cur, ...patch, ch: { ...cur.ch, ...(patch.ch || {}) } };
    state.notifCfg = next;
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('notif_cfg',?)`, [JSON.stringify(next)], ['kv_cfg']);
  };

  const saveQuietCfg = async patch => {
    const cur = getQuietCfg(), next = { ...cur, ...patch, allow: patch.allow ? [...patch.allow] : cur.allow };
    const nNext = { ...getNotifCfg(), quiet: [next.startM, next.endM], autoSleep: next.syncSleep ? 1 : 0 };
    state.quietHours = next;
    state.notifCfg = nNext;
    await db.batch([
      [`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('quiet_hours',?)`, [JSON.stringify(next)]],
      [`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('notif_cfg',?)`, [JSON.stringify(nNext)]]
    ], ['kv_cfg']);
  };

  const saveJitaiCfg = async patch => {
    const next = { ...jitaiCfg.val, ...patch };
    jitaiCfg.val = next;
    if (jitai?.setCfg) await jitai.setCfg(patch);
    else await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('jitai_cfg',?)`, [JSON.stringify(next)], ['kv_cfg']);
  };

  const resetJitai = async () => {
    jitaiMem.val = {};
    if (jitai?.reset) await jitai.reset();
    else await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('jitai_state','{}')`, [], ['kv_cfg']);
    ui.toast('Learned reminder timings reset');
  };

  const toggleQuietAllow = (tag, checked) => {
    const set = new Set(getQuietCfg().allow);
    checked ? set.add(tag) : set.delete(tag);
    return saveQuietCfg({ allow: [...set] });
  };

  const toggleNotifCh = async (key, checked) => {
    if (key === 'web' && checked && globalThis.Notification?.permission === 'default') {
      const p = await Notification.requestPermission().catch(() => 'denied');
      if (p !== 'granted') return ui.toast('Browser notifications denied');
    }
    await saveNotifCfg({ ch: { [key]: checked ? 1 : 0 } });
  };

  const loadCfg = async () => {
    const rows = await db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('pin_hash','photo_backup','notif_cfg','quiet_hours','jitai_cfg','jitai_state','auth_creds','auth_session','auth_tokens_enc')`).catch(() => []);
    const map = Object.fromEntries(rows.map(r => [r.k, r.v]));
    pinHash.val = isGuest() ? '' : (map.pin_hash || '');
    photoBak.val = !isGuest() && map.photo_backup === '1';
    encTokensRaw = isGuest() ? '' : (map.auth_tokens_enc || '');
    try { authCreds.val = isGuest() ? [] : (map.auth_creds ? JSON.parse(map.auth_creds) : []); } catch { authCreds.val = []; }
    try { authSess.val = isGuest() ? null : (map.auth_session ? JSON.parse(map.auth_session) : null); } catch { authSess.val = null; }
    if (map.notif_cfg) {
      try { state.notifCfg = { ...DEF_NOTIF, ...JSON.parse(map.notif_cfg) }; } catch {}
    } else if (!state.notifCfg) state.notifCfg = { ...DEF_NOTIF };
    if (map.quiet_hours) {
      try { state.quietHours = { ...DEF_QUIET, ...JSON.parse(map.quiet_hours) }; } catch {}
    } else if (!state.quietHours) {
      const n = getNotifCfg();
      state.quietHours = { ...DEF_QUIET, startM: n.quiet[0], endM: n.quiet[1], syncSleep: !!n.autoSleep };
    }
    try { jitaiCfg.val = { ...DEF_JITAI, ...(jitai?.cfg || {}), ...(map.jitai_cfg ? JSON.parse(map.jitai_cfg) : {}) }; } catch {}
    try { jitaiMem.val = { ...(jitai?.state || {}), ...(map.jitai_state ? JSON.parse(map.jitai_state) : {}) }; } catch {}
    await syncAuthState();
  };

  const loadPhotos = async () => {
    if (!unlocked.val || isGuest()) return;
    const rows = await db.query(`SELECT id,ts,hash,meta FROM vault_items WHERE kind='photo' ORDER BY ts DESC`).catch(() => []);
    const list = [];
    for (const r of rows) {
      let src = photoUrls.get(r.hash);
      if (!src) {
        const f = await assets.get(r.hash).catch(() => null);
        if (f) { src = URL.createObjectURL(f); photoUrls.set(r.hash, src); }
      }
      list.push({ ...r, src, meta: JSON.parse(r.meta || '{}') });
    }
    photos.val = list;
    if (!cmpA.val && list[0]) cmpA.val = list[0].id;
    if (!cmpB.val && list[1]) cmpB.val = list[1].id;
  };

  const uploadPhoto = async file => {
    if (!file || isGuest()) return;
    const bmp = await createImageBitmap(file);
    const cv = new OffscreenCanvas(bmp.width, bmp.height);
    cv.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
    const webp = await cv.convertToBlob({ type: 'image/webp', quality: 0.82 });
    const hash = await assets.put(webp), day = new Date().toISOString().slice(0, 10);
    await db.exec(
      `INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`,
      [crypto.randomUUID(), 'photo', Date.now(), hash, JSON.stringify({ day })],
      ['vault_items']
    );
    await Promise.all([loadPhotos(), refreshQuota()]);
    ui.toast('Photo saved (EXIF stripped)');
  };

  const destructivePinReset = async () => {
    if (isGuest()) return;
    if (!confirm('Resetting a forgotten PIN permanently deletes all encrypted progress photos. Continue?')) return;
    const rows = await db.query(`SELECT hash FROM vault_items WHERE kind='photo'`).catch(() => []);
    for (const r of rows) if (r.hash) await assets.del(r.hash);
    await db.batch([[`DELETE FROM vault_items WHERE kind='photo'`, []], [`DELETE FROM kv_cfg WHERE k='pin_hash'`, []]], ['vault_items', 'kv_cfg']);
    pinHash.val = ''; lockVault(); await refreshQuota();
    ui.toast('PIN reset and photos purged');
  };

  const discoverTables = async () => {
    const rows = await db.query(`SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`);
    return rows.filter(r => /^[a-zA-Z_]\w*$/.test(r.name)).sort((a, b) => /\bREFERENCES\b/i.test(a.sql) - /\bREFERENCES\b/i.test(b.sql));
  };

  const exportBackup = async () => {
    const tables = await discoverTables(), dump = { v: 1, ts: Date.now(), tables: {}, manifest: { photosIncluded: photoBak.val } };
    for (const { name } of tables) {
      const rows = await db.query(`SELECT * FROM ${name}`);
      dump.tables[name] = name === 'kv_cfg' ? rows.filter(r => r.k !== 'auth_tokens_enc') : rows;
    }
    const entries = [{ name: 'db.json', data: enc.encode(JSON.stringify(dump)) }];
    const items = (dump.tables.vault_items || []).filter(r => r.hash && (r.kind !== 'photo' || photoBak.val));
    for (const r of items) {
      const blob = await assets.get(r.hash).catch(() => null);
      if (blob) entries.push({ name: `assets/${r.hash}`, data: new Uint8Array(await blob.arrayBuffer()) });
    }
    dlBlob(zipStore(entries), `pocket-backup-${new Date().toISOString().slice(0, 10)}.zip`);
    ui.toast(`Backup exported (${entries.length - 1} assets)`);
  };

  const exportSnap = async () => {
    if (isGuest()) return ui.toast('snap.sqlite requires a live paired companion');
    try {
      const raw = await mesh.rpc('db', 'exportSnap', []);
      const blob = raw instanceof Blob ? raw : new Blob(Array.isArray(raw) ? raw : [raw], { type: 'application/x-sqlite3' });
      dlBlob(blob, `snap-${new Date().toISOString().slice(0, 10)}.sqlite`);
    } catch { ui.toast('Companion offline for snap.sqlite'); }
  };

  const restoreBackup = async file => {
    if (!file) return;
    const u8 = new Uint8Array(await file.arrayBuffer());
    let dump, fileMap = {};
    if (u8[0] === 0x50 && u8[1] === 0x4b) {
      fileMap = unzipStore(u8);
      dump = JSON.parse(dec.decode(fileMap['db.json']));
      for (const [k, v] of Object.entries(fileMap)) if (k.startsWith('assets/')) await assets.put(new Blob([v]));
    } else dump = JSON.parse(dec.decode(u8));
    const schema = await discoverTables(), order = schema.map(s => s.name);
    const idTables = new Set(schema.filter(s => /\bid\s+TEXT\s+PRIMARY\s+KEY/i.test(s.sql)).map(s => s.name));
    const stmts = [], touched = [];
    for (const t of [...order, ...Object.keys(dump.tables || {}).filter(x => !order.includes(x))]) {
      const rows = dump.tables?.[t];
      if (!/^[a-zA-Z_]\w*$/.test(t) || !rows?.length) continue;
      touched.push(t);
      for (const r of rows) {
        if (t === 'kv_cfg' && r.k === 'auth_tokens_enc') continue;
        const row = { ...r };
        if (idTables.has(t) && !row.id) row.id = crypto.randomUUID();
        const cols = Object.keys(row).filter(c => /^[a-zA-Z_]\w*$/.test(c));
        stmts.push([`INSERT OR IGNORE INTO ${t}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, cols.map(c => row[c])]);
      }
    }
    if (stmts.length) await db.batch(stmts, touched);
    events.emit('backup:restored', { tables: touched, rows: stmts.length });
    await Promise.all([loadCfg(), refreshQuota()]);
    ui.toast(`Restored ${stmts.length} rows`);
  };

  const buildClinicianHtml = async days => {
    const cutTs = Date.now() - days * 864e5, cutDay = new Date(cutTs).toISOString().slice(0, 10);
    const [bio, sess] = await Promise.all([
      db.query(`SELECT day,kind,key,val,meta FROM daily_bio WHERE day>=? ORDER BY day ASC`, [cutDay]).catch(() => []),
      db.query(`SELECT day,sport,kind,dur_s,srpe,trimp,metrics FROM sessions WHERE ts>=? AND kind!='ckpt' ORDER BY ts DESC`, [cutTs]).catch(() => [])
    ]);
    const avg = arr => arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1) : '—';
    const hrvVals = bio.filter(b => b.kind === 'hrv' && b.val != null).map(b => Math.exp(b.val));
    const rhrVals = bio.filter(b => b.kind === 'rhr' && b.val != null).map(b => b.val);
    const slpVals = bio.filter(b => b.kind === 'sleep' && b.val != null).map(b => b.val / 60);
    const dayLoad = new Map();
    for (const s of sess) dayLoad.set(s.day, (dayLoad.get(s.day) || 0) + (s.srpe || s.trimp || (s.dur_s || 0) / 60));
    let ew7 = 0, ew28 = 0;
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10), v = dayLoad.get(d) || 0;
      ew7 += (2 / 8) * (v - ew7); ew28 += (2 / 29) * (v - ew28);
    }
    const wkLoad = [...dayLoad.entries()].filter(([d]) => d >= new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)).reduce((a, [, v]) => a + v, 0);
    const rowsHtml = sess.slice(0, 60).map(s => `<tr><td>${esc(s.day)}</td><td>${esc(s.sport || s.kind)}</td><td>${Math.round((s.dur_s || 0) / 60)}m</td><td>${(s.srpe || s.trimp || 0).toFixed(0)}</td></tr>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Clinician Summary (${days}d)</title><style>
body{font:13px/1.5 system-ui,sans-serif;max-width:760px;margin:24px auto;color:#111}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0}.box{border:1px solid #ccc;border-radius:8px;padding:10px}
table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border-bottom:1px solid #ddd;padding:6px;text-align:left}
@media print{body{margin:0;max-width:none}.box{break-inside:avoid}}
</style></head><body><h1>Athlete Health & Load Summary (${days} Days)</h1>
<p>Generated ${new Date().toISOString().slice(0, 10)} · Read-only local export${isGuest() ? ' (Guest Preview)' : ''}</p>
<div class="grid">
<div class="box"><b>HRV / RHR</b><br>${avg(hrvVals)} ms · ${avg(rhrVals)} bpm</div>
<div class="box"><b>Sleep / SCS</b><br>${avg(slpVals)} h · SCS ${state.sleepScs?.scs ?? '—'}</div>
<div class="box"><b>7d Load</b><br>${wkLoad.toFixed(0)} AU</div>
<div class="box"><b>EWMA 7d / 28d</b><br>${ew7.toFixed(1)} / ${ew28.toFixed(1)}</div>
</div><table><thead><tr><th>Date</th><th>Modality</th><th>Duration</th><th>Load</th></tr></thead><tbody>${rowsHtml || '<tr><td colspan="4">No sessions in range</td></tr>'}</tbody></table></body></html>`;
  };

  const exportClinician = async (asPdf = false) => {
    const html = await buildClinicianHtml(summaryDays.val);
    if (!asPdf) return dlBlob(new Blob([html], { type: 'text/html' }), `clinician-summary-${summaryDays.val}d.html`);
    const ifr = h.iframe({ style: 'position:fixed;width:0;height:0;border:0', srcdoc: html });
    ifr.onload = () => { ifr.contentWindow.focus(); ifr.contentWindow.print(); setTimeout(() => ifr.remove(), 2000); };
    document.body.append(ifr);
  };

  const applyPersona = async name => {
    const [packs, widgets] = PERSONAS[name];
    pickedPersona.val = name;
    for (const p of PACKS) await window.pocketPlug?.togglePack(p, isGuest() || packs.includes(p));
    setPref('home_widgets', { order: widgets, hidden: [] });
    if (isGuest()) await seedGuest(db, name);
    ui.toast(`Applied ${name} preset${isGuest() ? ' (re-seeded 45d demo)' : ''}`);
  };

  const openPairModal = () => {
    const rIn = h.input({ placeholder: 'Room ID', value: state.roomId || '' });
    const pIn = h.input({ type: 'password', placeholder: 'Room password', value: '' });
    let dlg;
    const node = h.div({ style: 'display:grid;gap:10px;min-width:260px' },
      h.h3({ style: 'margin:0' }, 'Pair Companion Phone'),
      rIn, pIn,
      h.div({ style: 'display:flex;gap:6px;justify-content:flex-end' },
        h.button({ type: 'button', onclick: () => dlg?.close?.() }, 'Cancel'),
        h.button({
          type: 'button',
          onclick: async () => {
            if (isGuest()) await exitGuest(false);
            state.roomId = localStorage.pk_room = rIn.value.trim();
            state.roomPass = localStorage.pk_pass = pIn.value;
            events.emit('mesh:reconnect');
            dlg?.close?.();
            ui.toast('Connecting to companion room');
          }
        }, 'Pair Now')
      )
    );
    dlg = ui.modal(node);
  };

  const renderWelcomeWidget = () => h.div(() => {
    if (config?.guest?.autoOfferUnpaired === false || state.phoneId || isGuest() || welcomeDismissed.val) return h.span({ style: 'display:none' });
    return h.div({ class: 'pk-card', style: 'display:grid;gap:8px;border:1px solid #2563eb66' },
      h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:8px' },
        h.b('Zero-Cloud Companion Unpaired'),
        h.button({ type: 'button', onclick: () => { welcomeDismissed.val = true; } }, 'Dismiss')
      ),
      h.small('Pair your encrypted companion phone or explore a live 45-day in-memory biometric & GPS sandbox with zero cloud traffic.'),
      h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
        h.select({ onchange: e => { pickedPersona.val = e.target.value; } },
          ...Object.keys(PERSONAS).map(k => h.option({ value: k, selected: pickedPersona.val === k }, k))
        ),
        h.button({ type: 'button', onclick: () => enterGuest(pickedPersona.val) }, 'Explore 45-Day Guest Preview'),
        h.button({ type: 'button', onclick: openPairModal }, 'Pair Companion Phone')
      )
    );
  });

  const renderGuestSection = () => h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
    h.b('Guest Preview & Privacy Cloak'),
    () => {
      if (isGuest()) {
        return h.div({ style: 'display:grid;gap:6px' },
          h.small(`Active (${guestVal()}) · Ephemeral :memory: SQLite · Live vault & photos cloaked`),
          h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
            h.select({ onchange: e => enterGuest(e.target.value) },
              ...Object.keys(PERSONAS).map(k => h.option({ value: k, selected: guestVal() === k }, k))
            ),
            h.button({ type: 'button', onclick: clearGuestSeed }, 'Blank Slate'),
            !state.phoneId ? h.button({ type: 'button', onclick: () => exitGuest(true) }, 'Claim & Pair') : null,
            h.button({ type: 'button', onclick: () => exitGuest(false) }, 'Exit Guest')
          )
        );
      }
      return h.div({ style: 'display:grid;gap:6px' },
        h.small(state.phoneId
          ? 'Temporarily cloak your live vault, credentials, and progress photos behind a 45-day sandbox before handing your device to a coach or friend.'
          : 'Launch a 45-day multi-sport, AR(1) HRV/sleep, GPS PB, and 12-muscle recovery sandbox in RAM.'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
          h.select({ onchange: e => { pickedPersona.val = e.target.value; } },
            ...Object.keys(PERSONAS).map(k => h.option({ value: k, selected: pickedPersona.val === k }, k))
          ),
          h.button({ type: 'button', onclick: () => enterGuest(pickedPersona.val) },
            state.phoneId ? 'Guest Preview (Cloak My Vault)' : 'Explore 45-Day Guest Preview')
        )
      );
    }
  );

  const renderAuthSection = () => h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
    h.b('Identity, Passkeys & SSO'),
    () => {
      if (isGuest()) return h.small('Owner passkeys, OAuth sessions, and PRF vault keys are cloaked during Guest Preview.');
      const s = authSess.val, creds = authCreds.val, caps = authCaps.val;
      return h.div({ style: 'display:grid;gap:6px' },
        h.small(s ? `Signed in (${s.provider}): ${s.name}${s.email ? ` · ${s.email}` : ''}` : `Local guest · ${creds.length} passkey${creds.length === 1 ? '' : 's'}${caps['extension:prf'] ? ' · PRF ready' : ''}`),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ type: 'button', onclick: registerPasskey }, '+ Add Passkey'),
          creds.length ? h.button({ type: 'button', onclick: () => unlockPasskey('optional') }, unlocked.val ? 'Re-Verify Passkey' : 'Unlock Passkey') : null,
          h.button({ type: 'button', onclick: () => startSso('google') }, 'Google SSO'),
          h.button({ type: 'button', onclick: () => startSso('apple') }, 'Apple SSO'),
          s || unlocked.val ? h.button({ type: 'button', onclick: signOut }, 'Sign Out') : null
        ),
        creds.length ? h.div({ style: 'display:grid;gap:4px' }, ...creds.map(c =>
          h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:6px' },
            h.small(`${c.label} (${new Date(c.createdAt).toISOString().slice(0, 10)})`),
            h.button({ type: 'button', onclick: () => revokePasskey(c.id) }, 'Revoke')
          )
        )) : null
      );
    }
  );

  const renderJitaiSection = () => h.details({ class: 'pk-card' },
    h.summary(h.b('Smart Reminders (JITAI)')),
    () => {
      const c = jitaiCfg.val, mem = jitaiMem.val, now = Date.now(), today = new Date().toISOString().slice(0, 10);
      const firedN = c.fired?.day === today ? (c.fired.n || 0) : 0;
      const notes = Object.entries(mem).flatMap(([id, r]) => {
        const parts = [];
        if (r?.shiftMin) parts.push(`${r.shiftMin > 0 ? '+' : ''}${r.shiftMin}m`);
        if ((r?.coolUntil || 0) > now) parts.push(`cool ${Math.ceil((r.coolUntil - now) / 36e5)}h`);
        if ((r?.sDis || 0) >= 4) parts.push('badge-only');
        return parts.length ? [`${id}: ${parts.join(', ')}`] : [];
      });
      return h.fieldset({ style: 'border:0;padding:0;margin:8px 0 0;display:grid;gap:8px' },
        h.div({ style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
          h.label(`Daily Cap: ${c.capDay} `, h.input({ type: 'range', min: 0, max: 4, value: c.capDay, oninput: e => saveJitaiCfg({ capDay: +e.target.value }) })),
          h.label('Quiet ', h.input({ type: 'time', value: fmtMin(c.quietStart), onchange: e => saveJitaiCfg({ quietStart: parseMin(e.target.value) }) })),
          h.label('to ', h.input({ type: 'time', value: fmtMin(c.quietEnd), onchange: e => saveJitaiCfg({ quietEnd: parseMin(e.target.value) }) }))
        ),
        h.small(notes.length ? `Learned: ${notes.join(' · ')}` : `No active shifts or cooldowns (${firedN}/${c.capDay} sent today)`),
        h.div({ style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
          h.label(h.input({ type: 'checkbox', checked: !!c.paused, onchange: e => saveJitaiCfg({ paused: e.target.checked }) }), ' Pause All'),
          h.button({ type: 'button', onclick: resetJitai }, 'Reset Learned Timings')
        )
      );
    }
  );

  const renderQuietSchedSection = () => h.details({ class: 'pk-card' },
    h.summary(h.b('Quiet Hours & Scheduling')),
    () => {
      const q = getQuietCfg();
      const active = q.syncSleep && state.sleepScs?.bedM != null ? [state.sleepScs.bedM, state.sleepScs.wakeM] : [q.startM, q.endM];
      return h.div({ style: 'display:grid;gap:8px;margin-top:8px' },
        h.label(h.input({ type: 'checkbox', checked: !!q.syncSleep, onchange: e => saveQuietCfg({ syncSleep: e.target.checked }) }), ' Auto-Sync with Sleep Window'),
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.label('Quiet ', h.input({ type: 'time', value: fmtMin(active[0]), disabled: !!q.syncSleep, onchange: e => saveQuietCfg({ startM: parseMin(e.target.value) }) })),
          h.label('to ', h.input({ type: 'time', value: fmtMin(active[1]), disabled: !!q.syncSleep, onchange: e => saveQuietCfg({ endM: parseMin(e.target.value) }) }))
        ),
        h.div({ style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
          h.label('Gap Buffer ', h.select({ onchange: e => saveQuietCfg({ bufferM: +e.target.value }) },
            ...[0, 15, 30].map(m => h.option({ value: m, selected: q.bufferM === m }, `${m}m`))
          )),
          h.label(h.input({ type: 'checkbox', checked: !!q.autoShift, onchange: e => saveQuietCfg({ autoShift: e.target.checked }) }), ' Auto-Shift Conflicts')
        ),
        h.div({ style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
          h.small('Allow Bypass:'),
          ...[['wake_alarm', 'Wake Alarm'], ['race', 'Race / Fixed']].map(([tag, lbl]) =>
            h.label(h.input({ type: 'checkbox', checked: q.allow.includes(tag), onchange: e => toggleQuietAllow(tag, e.target.checked) }), ` ${lbl}`)
          )
        ),
        sched?.rippleMissed ? h.button({
          type: 'button',
          onclick: async () => { const res = await sched.rippleMissed(new Date().toISOString().slice(0, 10)); ui.toast(`Rippled ${res?.moved ?? 0} missed workouts`); }
        }, 'Ripple Missed Workouts') : null
      );
    }
  );

  const renderNotifSection = () => h.details({ class: 'pk-card' },
    h.summary(h.b('Smart Notifications')),
    () => {
      const c = getNotifCfg();
      return h.div({ style: 'display:grid;gap:8px;margin-top:8px' },
        h.label(h.input({ type: 'checkbox', checked: !!c.dnd, onchange: e => saveNotifCfg({ dnd: e.target.checked ? 1 : 0 }) }), ' Do Not Disturb (urgent timers bypass)'),
        h.div({ style: 'display:flex;gap:8px;flex-wrap:wrap' },
          ...[['inapp', 'In-App'], ['web', 'Browser/PWA'], ['native', 'Phone/Watch'], ['mesh', 'P2P Relay']].map(([k, lbl]) =>
            h.label(h.input({ type: 'checkbox', checked: !!c.ch[k], onchange: e => toggleNotifCh(k, e.target.checked) }), ` ${lbl}`)
          )
        ),
        h.label(`Daily Nudge Cap: ${c.dailyCap} `, h.input({ type: 'range', min: 1, max: 6, value: c.dailyCap, oninput: e => saveNotifCfg({ dailyCap: +e.target.value }) })),
        h.input({ type: 'url', placeholder: 'Self-hosted webhook (e.g. https://ntfy.sh/topic)', value: c.webhook || '', onchange: e => saveNotifCfg({ webhook: e.target.value.trim() }) }),
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.button({
            type: 'button',
            onclick: () => notify ? notify.send({ id: `test:${Date.now()}`, cat: 'urgent', prio: 'urgent', title: 'Pocket Hub Test Alert', body: 'Smart multi-channel delivery active.' }) : ui.toast('Notify router unavailable')
          }, 'Send Test Alert'),
          h.small('Nudges auto-mute during illness, injury, travel, or race day.')
        )
      );
    }
  );

  const renderDrawer = () => {
    refreshQuota();
    const rIn = h.input({ placeholder: 'Room ID', value: isGuest() ? '' : (state.roomId || '') });
    const pIn = h.input({ type: 'password', placeholder: 'Room password', value: isGuest() ? '' : (state.roomPass || '') });
    const fIn = h.input({ type: 'file', accept: '.zip,.json', style: 'display:none', onchange: e => restoreBackup(e.target.files[0]) });
    return h.div({ style: 'display:grid;gap:12px' },
      h.h3({ style: 'margin:0' }, 'Vault & Identity'),
      renderGuestSection(),
      renderAuthSection(),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Peer Mesh & Outbox'),
        () => isGuest()
          ? h.small('Trystero P2P transport and live IndexedDB outbox are suspended while Guest Preview is active.')
          : h.div({ style: 'display:grid;gap:6px' },
            h.div({ style: 'display:flex;gap:6px' }, rIn, pIn),
            h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
              h.button({ onclick: () => { state.roomId = localStorage.pk_room = rIn.value.trim(); state.roomPass = localStorage.pk_pass = pIn.value; events.emit('mesh:reconnect'); ui.toast('Reconnecting mesh'); } }, 'Pair / Reconnect'),
              hasPrfRoom.val ? h.button({ onclick: () => { pIn.value = prfRoomSecret; state.roomPass = localStorage.pk_pass = prfRoomSecret; events.emit('mesh:reconnect'); ui.toast('Room key derived from Passkey PRF'); } }, 'Derive Key from PRF') : null,
              h.button({ onclick: () => mesh.flush(true) }, () => `Flush Outbox${state.deadLetters ? ` (${state.deadLetters} dead)` : ''}`)
            )
          )
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Theme & OPFS Storage'),
        h.div({ style: 'display:flex;gap:6px' }, ...['light dark', 'light', 'dark'].map(t => h.button({
          'data-on': () => (state.uiTheme || 'light dark') === t,
          onclick: () => { state.uiTheme = t; setPref('ui_theme', t); }
        }, t === 'light dark' ? 'System' : t))),
        () => {
          const q = quota.val, tot = Math.max(q.quota || 1, q.sqliteBytes + q.mediaBytes, 1);
          const sP = Math.min(100, (q.sqliteBytes / tot) * 100), mP = Math.min(100 - sP, (q.mediaBytes / tot) * 100);
          return h.div(
            h.small(`SQLite: ${fmtMB(q.sqliteBytes)} · Media: ${fmtMB(q.mediaBytes)} / ${fmtMB(q.quota)}`),
            h.div({ style: 'height:8px;background:#8883;border-radius:4px;overflow:hidden;display:flex;margin-top:4px' },
              h.div({ style: `width:${sP}%;background:#2563eb` }), h.div({ style: `width:${mP}%;background:#10b981` }))
          );
        }
      ),
      renderJitaiSection(),
      renderQuietSchedSection(),
      renderNotifSection(),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Modules, Packs & Personas'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, ...PACKS.map(p => h.button({
          'data-on': () => capabilities.has(p),
          onclick: () => window.pocketPlug?.togglePack(p)
        }, p.replace('opt-in:', '')))),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, ...Object.keys(PERSONAS).map(k => h.button({ onclick: () => applyPersona(k) }, k)))
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Zero-Cloud Backup & Clinician Report'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ onclick: exportBackup }, 'Export ZIP'),
          h.button({ onclick: exportSnap }, 'snap.sqlite'),
          h.button({ onclick: () => fIn.click() }, 'Restore'), fIn
        ),
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.select({ onchange: e => { summaryDays.val = +e.target.value; } }, ...[30, 60, 90].map(d => h.option({ value: d }, `${d}d`))),
          h.button({ onclick: () => exportClinician(false) }, 'Summary HTML'),
          h.button({ onclick: () => exportClinician(true) }, 'Print / PDF')
        )
      )
    );
  };

  const renderPhotos = () => h.div({ style: 'display:grid;gap:12px' }, () => {
    if (isGuest()) {
      const [silA, silB] = SILHOUETTES;
      return h.div({ style: 'display:grid;gap:10px' },
        h.div({ class: 'pk-card', style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
          h.div({ style: 'display:grid;gap:2px' },
            h.b('Progress Photos (Guest Preview Cloak)'),
            h.small('Owner PIN, Keychain biometrics, and real OPFS photos are cloaked. Drag the slider below to preview split-screen comparison.')
          ),
          h.button({ type: 'button', onclick: () => exitGuest(false) }, 'Exit Guest')
        ),
        h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
          h.div({ style: `position:relative;aspect-ratio:3/4;max-height:360px;overflow:hidden;border-radius:8px;--split:${split.val}%` },
            h.img({ src: silA.src, alt: silA.label, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover' }),
            h.img({ src: silB.src, alt: silB.label, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 0 0 var(--split))' })
          ),
          h.input({ type: 'range', min: 0, max: 100, value: split, oninput: e => { split.val = +e.target.value; } })
        ),
        h.div({ style: 'display:grid;grid-template-columns:repeat(2,minmax(100px,160px));gap:8px' }, ...SILHOUETTES.map(p =>
          h.div({ class: 'pk-card', style: 'padding:6px;display:grid;gap:4px' },
            h.img({ src: p.src, alt: p.label, style: 'width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:6px' }),
            h.small(p.label)
          )
        ))
      );
    }
    if (!unlocked.val) {
      const pIn = h.input({ type: 'password', inputmode: 'numeric', autocomplete: 'username webauthn', placeholder: pinHash.val ? 'Enter PIN' : 'Create Vault PIN' });
      const submit = async () => {
        secretBuf = pIn.value.trim(); pIn.value = '';
        if (secretBuf.length < 4) return ui.toast('PIN must be 4+ digits');
        const hsh = await sha256(secretBuf); secretBuf = '';
        if (!pinHash.val) {
          await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('pin_hash',?)`, [hsh], ['kv_cfg']);
          pinHash.val = hsh; unlocked.val = true; await Promise.all([loadPhotos(), syncAuthState()]);
        } else if (hsh === pinHash.val) {
          unlocked.val = true; await Promise.all([loadPhotos(), syncAuthState()]);
        } else ui.toast('Incorrect PIN');
      };
      const bioUnlock = async () => {
        try {
          if (await mesh.rpc('auth', 'unlock', ['photo_pin'])) { unlocked.val = true; await Promise.all([loadPhotos(), syncAuthState()]); }
        } catch { ui.toast('Biometric unlock unavailable'); }
      };
      return h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.b('Progress Photos Vault (Locked)'), pIn,
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ onclick: submit }, pinHash.val ? 'Unlock' : 'Set PIN'),
          authCreds.val.length ? h.button({ onclick: () => unlockPasskey('optional') }, 'Unlock with Passkey') : null,
          pinHash.val ? h.button({ onclick: bioUnlock }, 'Biometric Unlock') : null,
          pinHash.val ? h.button({ onclick: destructivePinReset }, 'Reset PIN (Purge)') : null
        )
      );
    }
    const upIn = h.input({ type: 'file', accept: 'image/*', style: 'display:none', onchange: e => uploadPhoto(e.target.files[0]) });
    const a = photos.val.find(p => p.id === cmpA.val), b = photos.val.find(p => p.id === cmpB.val);
    return h.div({ style: 'display:grid;gap:10px' },
      h.div({ class: 'pk-card', style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
        h.button({ onclick: () => upIn.click() }, '+ Add Photo'), upIn,
        h.label(h.input({
          type: 'checkbox', checked: photoBak.val,
          onchange: async e => { photoBak.val = e.target.checked; await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('photo_backup',?)`, [photoBak.val ? '1' : '0'], ['kv_cfg']); }
        }), ' Include in ZIP backup'),
        h.button({ style: 'margin-left:auto', onclick: lockVault }, 'Lock')
      ),
      a && b && a.src && b.src ? h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.div({ style: `position:relative;aspect-ratio:3/4;max-height:360px;overflow:hidden;border-radius:8px;--split:${split.val}%` },
          h.img({ src: a.src, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover' }),
          h.img({ src: b.src, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 0 0 var(--split))' })
        ),
        h.input({ type: 'range', min: 0, max: 100, value: split, oninput: e => { split.val = +e.target.value; } })
      ) : null,
      h.div({ style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(100px,1fr));gap:8px' }, ...photos.val.map(p =>
        h.div({ class: 'pk-card', style: 'padding:6px;display:grid;gap:4px' },
          p.src ? h.img({ src: p.src, style: 'width:100%;aspect-ratio:1;object-fit:cover;border-radius:6px' }) : null,
          h.small(p.meta.day || ''),
          h.div({ style: 'display:flex;gap:4px' },
            h.button({ 'data-on': () => cmpA.val === p.id, onclick: () => { cmpA.val = p.id; } }, 'A'),
            h.button({ 'data-on': () => cmpB.val === p.id, onclick: () => { cmpB.val = p.id; } }, 'B')
          )
        )
      ))
    );
  });

  events.on('guest:changed', async () => {
    lockVault();
    await Promise.all([loadCfg(), refreshQuota()]);
  });
  events.on('guest:seed', e => seedGuest(db, e?.detail?.persona || e?.persona || guestVal() || defPersona()));
  events.on('db:changed', tags => {
    if (tags.includes('*') || tags.includes('kv_cfg')) loadCfg();
    if (unlocked.val && !isGuest() && (tags.includes('*') || tags.includes('vault_items'))) loadPhotos();
  });
  events.on('vault:backup', exportBackup);
  guest?.registerSeeder?.(seedGuest);
  defer(lockVault);

  (async () => {
    authCaps.val = await globalThis.PublicKeyCredential?.getClientCapabilities?.().catch(() => ({})) || {};
    if (new URLSearchParams(location.search).get('guest') === '1' && !isGuest() && guest?.enter) {
      await enterGuest(defPersona());
    } else if (isGuest()) {
      const cnt = await db.query(`SELECT COUNT(*) AS n FROM sessions`).catch(() => [{ n: 0 }]);
      if (!(cnt[0]?.n > 0)) await seedGuest(db, guestVal() || defPersona());
    }
    await loadCfg();
    await consumeAuthCallback();
    refreshQuota();
    if (!isGuest() && authCaps.val.conditionalGet && authCreds.val.length && !unlocked.val) unlockPasskey('conditional');
  })();

  return {
    facets: [
      { kind: 'drawer', id: 'vault', title: 'Vault', badge: () => (isGuest() ? 0 : state.deadLetters || 0), render: renderDrawer },
      { kind: 'widget', id: 'guest-welcome', title: 'Welcome', prio: 0, hiddenWhenEmpty: true, render: renderWelcomeWidget },
      { kind: 'tab', id: 'vault-photos', pillar: 'Body/More', title: 'Photos', render: renderPhotos },
      { kind: 'action', id: 'vault-guest-cmd', title: 'Guest Preview (Cloak My Vault)', run: () => (isGuest() ? exitGuest(false) : enterGuest(pickedPersona.val)) },
      { kind: 'action', id: 'vault-backup-cmd', title: 'Backup', run: exportBackup }
    ],
    dispose: lockVault
  };
}
