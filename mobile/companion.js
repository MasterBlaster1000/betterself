/**
 * @fileoverview Zero-cloud Capacitor mobile companion bridge uniting encrypted local FastSQL SQLite and native device plugins over Trystero WebRTC.
 *
 * - Operates as the physical mobile runtime boundary (`pocket-companion`), opening an encrypted local SQLite database (`pocket.db`) via `FastSQL`, bootstrapping/migrating the 6-table spine (including Flexible Scheduling columns `start_m`, `dur_m`, `prio` on `schedule`), and hosting a password-protected Trystero peer room with a strict allowlist RPC dispatcher (`db`, `haptics`, `geo`, `health`, `notify`, `auth`, `scan`/`barcode`/`qr`).
 * - Executes parameterized SQL queries, `BEGIN IMMEDIATE` transactional batches, FK-safe table restores, and 64 KB chunked raw `snap.sqlite` binary exports for web OPFS mirroring and vault backups.
 * - Bridges native hardware capabilities: haptics, foreground/background geolocation watchers (`BackgroundGeolocation` with standard `Geolocation` fallback) streaming `geo` frames, single-pass 30–60d HealthKit/Health Connect/WearOS/Pedometer backfill preserving strict `rmssd` vs HealthKit `sdnn` isolation, biometric Keychain/Keystore secret unlock, native WebAuthn Level 3 passkeys (`auth.passkey` with `prf` extension output) & native Google/Apple OAuth 2.0 SSO (`auth.sso`), and unified barcode/QR scanning.
 * - Implements native Multi-Channel Smart Notification Delivery (`notify.deliver`, `notify.schedule`, `notify.cancel`, `notify.liveActivity`, `notify.alarmSync`) across semantic OS channels (`workout-live`, `coach-urgent`, `alarm-soft`, `daily-nudge`, `silent-nudge`, `cohort-chat`) honoring Flexible Scheduling options (`{ at, atMin, silent, channel, bypassQuiet }`), iOS interruption levels (`UNNotificationRequest`), native DND checks, wildcard prefix cancellation (`jitai:*`, `jitai_*`, `pocket_alarm_*`), exact OS-level wake-window & hard-deadline alarm scheduling (`AlarmManager` exact / iOS time-sensitive `UNCalendarNotificationTrigger` with staged pre-window alerts), Adaptive JITAI interactive notification actions (`DONE`, `SNOOZE` +15m with native offline snooze rescheduling & `daily_bio` telemetry persistence when peers are disconnected, `DISMISS`), plus `REST`, `ALARM`, `ALARM_STRICT`, and `DEFAULT` action types relaying normalized `native:action` callbacks (`{ kind: 'jitai', id, act, snoozeMin, ts }` and `alarm:dismiss`/`alarm:snooze`).
 * - Side effects: Registers OS notification channels and action types, holds native geolocation watchers, notification listeners, and encrypted SQLite/Trystero handles; detaches all watchers, plugin listeners, and room peers inside `dispose()`.
 */
export default async function init(cfg = {}) {
  const P = Capacitor.Plugins, N = P.LocalNotifications, B = P.BackgroundGeolocation;
  const c = { ...JSON.parse(localStorage.pk_pair || '{}'), ...cfg };
  const d = await FastSQL.open({ name: 'pocket.db', encrypted: true, key: c.dbKey || c.password || '' });
  for (const s of 'sessions(id @,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src)|daily_bio(day,kind,key,val,meta,prio DEFAULT 9,@(day,kind,key))|catalog(id @,kind,name,muscles,equip,swap_id,spec)|schedule(id @,day,start_m INT,dur_m INT,prio INT DEFAULT 2,kind,tpl_id,spec)|kv_cfg(k @,v)|vault_items(id @,kind,ts,hash,meta)'.split('|'))
    await d.exec('CREATE TABLE IF NOT EXISTS ' + s.replace(/@/g, 'PRIMARY KEY'));
  for (const col of ['start_m INT', 'dur_m INT', 'prio INT DEFAULT 2'])
    await d.exec('ALTER TABLE schedule ADD COLUMN ' + col).catch(() => {});

  const r = joinRoom({ appId: 'pocket-v1', password: c.password || '' }, c.roomId || 'pocket');
  const [tx, rx] = r.makeAction('rpc'), [pub] = r.makeAction('pub'), gw = new Set(), jn = new Map();
  let ap = null;

  const CH = [
    { id: 'workout-live', name: 'Live Workout & Rest', importance: 2, sound: null, vibration: false, lv: 'passive' },
    { id: 'coach-urgent', name: 'Urgent Coaching & Alarms', importance: 5, sound: 'default', vibration: true, lv: 'time-sensitive' },
    { id: 'alarm-soft', name: 'Gentle Wake Window', importance: 3, sound: null, vibration: true, lv: 'time-sensitive' },
    { id: 'daily-nudge', name: 'Daily Readiness & Sleep', importance: 3, sound: 'default', vibration: true, lv: 'active' },
    { id: 'silent-nudge', name: 'Silent Scheduled Reminders', importance: 2, sound: null, vibration: false, lv: 'passive' },
    { id: 'cohort-chat', name: 'Cohort Messages & Goals', importance: 3, sound: 'default', vibration: true, lv: 'active' }
  ];
  const CAT = { live: 'workout-live', urgent: 'coach-urgent', alarm: 'coach-urgent', alarmSoft: 'alarm-soft', nudge: 'daily-nudge', silent: 'silent-nudge', jitai: 'daily-nudge', social: 'cohort-chat' };
  const LV = Object.fromEntries(CH.map(x => [x.id, x.lv]));
  const JITAI_ACT = { DONE: 'acted', act: 'acted', SNOOZE: 'snoozed', snooze: 'snoozed', DISMISS: 'dismissed', dismiss: 'dismissed' };
  const hid = s => Number.isInteger(s) && s > 0 ? s : (Math.abs([...String(s || '0')].reduce((h, ch) => ((h << 5) - h + ch.charCodeAt(0)) | 0, 0)) % 2147483640 || 1);
  const isDnd = async () => Boolean((await P.DeviceSettings?.getInterruptionFilter?.().catch(() => null))?.dnd);
  const minToAt = m => {
    const now = new Date(), t = new Date(now), mm = ((Number(m) % 1440) + 1440) % 1440;
    t.setHours(Math.floor(mm / 60), mm % 60, 0, 0);
    if (t <= now) t.setDate(t.getDate() + 1);
    return t;
  };
  const mkN = (n = {}, useAt = false) => {
    const rid = String(n.id ?? ''), id = hid(n.id);
    const isJ = n.actionTypeId === 'JITAI' || n.actionTypeId === 'JITAI_ACTIONS' || /^jitai[:_]/.test(rid) || n.cat === 'jitai' || (Array.isArray(n.actions) && n.actions.includes('DISMISS') && n.actions.includes('SNOOZE'));
    if (rid) jn.set(rid, id);
    const silent = Boolean(n.silent), bypass = Boolean(n.bypassQuiet), chReq = n.channel || n.channelId;
    const channelId = (chReq && (LV[chReq] ? chReq : CAT[chReq])) || (silent ? 'silent-nudge' : (CAT[n.cat] || (n.prio === 'urgent' || bypass ? 'coach-urgent' : 'daily-nudge')));
    const actionTypeId = isJ ? 'JITAI' : (n.actionTypeId || (n.actions?.includes('NEXT') ? 'REST' : (n.actions?.length ? 'DEFAULT' : undefined)));
    const at = useAt ? (n.at != null ? new Date(n.at) : (n.atMin != null ? minToAt(n.atMin) : null)) : null;
    const exact = bypass || n.prio === 'urgent' || n.cat === 'alarm' || n.cat === 'alarmSoft';
    const interruptionLevel = silent ? 'passive' : (bypass ? 'time-sensitive' : LV[channelId]);
    const ruleId = n.ruleId || (isJ ? rid.replace(/^jitai[:_]/, '').split(':')[0] : undefined);
    const snoozeMin = isJ ? (Number(n.snoozeMin) || 15) : undefined;
    return {
      id, title: n.title || 'Pocket', body: n.body || '', channelId, actionTypeId, interruptionLevel,
      ...(silent ? { sound: null } : {}),
      group: n.group || (channelId === 'cohort-chat' ? 'cohort-chat' : undefined),
      ongoing: channelId === 'workout-live', autoCancel: channelId !== 'workout-live',
      extra: {
        id: n.id, cat: n.cat || (isJ ? 'jitai' : undefined),
        ...(n.tag ? { tag: n.tag } : {}),
        ...(silent ? { silent: true } : {}),
        ...(bypass ? { bypassQuiet: true } : {}),
        ...(ruleId ? { ruleId } : {}),
        ...(snoozeMin ? { snoozeMin, firedTs: at && !Number.isNaN(at.getTime()) ? at.getTime() : Date.now() } : {}),
        ...(n.data || n.extra || {})
      },
      ...(at && !Number.isNaN(at.getTime()) ? { schedule: { at, allowWhileIdle: exact } } : {})
    };
  };
  const nextTs = (day, m) => {
    const now = new Date(), t = new Date(now);
    t.setHours(Math.floor(m / 60), m % 60, 0, 0);
    let diff = (day - now.getDay() + 7) % 7;
    if (!diff && t <= now) diff = 7;
    t.setDate(t.getDate() + diff);
    return t.getTime();
  };
  const mkAlarm = (p, dayIdx, baseTs) => {
    const win = p.sensorMode === 'strict' ? 0 : Math.max(0, Math.min(45, Number(p.windowMin || 0)));
    const snz = p.snooze || 'single5', act = snz === 'off' ? 'ALARM_STRICT' : 'ALARM', now = Date.now();
    const st = win > 0 ? [
      [win, 1, 'alarmSoft', 'staged_os', 'Wake Window', 'Gentle wake window open'],
      [Math.round(win / 2), 2, 'alarmSoft', 'staged_os', 'Wake Window', 'Approaching wake deadline']
    ] : [];
    st.push([0, 3, 'alarm', 'deadline', 'Wake Up', 'Wake deadline reached']);
    return st.map(([off, stage, cat, trigger, title, body]) => {
      const at = baseTs - off * 6e4;
      return at > now - 1e3 ? mkN({
        id: `pocket_alarm_d${dayIdx}_s${stage}`, cat, prio: stage === 3 ? 'urgent' : 'normal',
        bypassQuiet: true, title, body, actionTypeId: act, at,
        data: { dayIdx, stage, trigger, snooze: snz, snoozes: 0, deadlineTs: baseTs, rampS: Number(p.rampS ?? 45) }
      }, true) : null;
    }).filter(Boolean);
  };

  if (N) {
    await N.requestPermissions?.().catch(() => {});
    await Promise.all(CH.map(({ lv, ...ch }) => N.createChannel?.(ch).catch(() => {})));
    await N.registerActionTypes?.({
      types: [
        { id: 'REST', actions: [{ id: 'NEXT', title: 'Next Set' }, { id: '+30s', title: '+30s' }] },
        { id: 'JITAI', actions: [{ id: 'DONE', title: 'Done', foreground: true }, { id: 'SNOOZE', title: 'Snooze +15m' }, { id: 'DISMISS', title: 'Dismiss', destructive: true }] },
        { id: 'ALARM', actions: [{ id: 'dismiss', title: 'Dismiss', foreground: true }, { id: 'snooze', title: 'Snooze 5m' }] },
        { id: 'ALARM_STRICT', actions: [{ id: 'dismiss', title: 'Dismiss', foreground: true }] },
        { id: 'DEFAULT', actions: [{ id: 'DONE', title: 'Done' }, { id: 'SNOOZE', title: 'Snooze' }, { id: 'OPEN', title: 'Open', foreground: true }] }
      ]
    }).catch(() => {});
  }

  const nf = list => N?.schedule({ notifications: [].concat(list) });
  const bt = async l => { await d.exec('BEGIN IMMEDIATE'); try { for (const [s, p] of l) await d.exec(s, p); await d.exec('COMMIT'); } catch (e) { await d.exec('ROLLBACK'); throw e; } };
  const sc = async o => (await (P.BarcodeScanner || P.MLKitBarcodeScanner)?.scan(o))?.barcodes?.[0]?.rawValue ?? null;

  const A = {
    db: {
      query: (s, p) => d.query(s, p), exec: (s, p) => d.exec(s, p), batch: bt,
      restore: m => bt(Object.entries(m).flatMap(([t, a]) => /^\w+$/.test(t) ? a.map(x => { const k = Object.keys(x).filter(v => /^\w+$/.test(v)); return [`INSERT OR IGNORE INTO ${t}(${k}) VALUES(${k.map(() => '?')})`, k.map(v => x[v])]; }) : [])),
      exportSnap: async () => { const u = new Uint8Array(await d.export('snap.sqlite')), o = []; for (let i = 0; i < u.length; i += 65536) o.push(u.subarray(i, i + 65536)); return o; }
    },
    haptics: { impact: (style = 'MEDIUM') => P.Haptics?.impact({ style }), vibrate: (duration = 80) => P.Haptics?.vibrate({ duration }) },
    geo: {
      watch: async (o = {}) => {
        const f = (p, e) => { const g = !e && (p?.coords || p); g && pub({ topic: 'geo', payload: { lat: g.latitude, lon: g.longitude, ele: g.altitude || 0, acc: g.accuracy || 99, speed: g.speed || 0, ts: p.time || p.timestamp || Date.now() } }); };
        const id = B ? await B.addWatcher({ background: true, backgroundTitle: o.title || 'Workout', backgroundMessage: o.body || 'GPS active', requestPermissions: true }, f) : await P.Geolocation?.watchPosition({ enableHighAccuracy: true }, f);
        return gw.add(id), id;
      },
      stop: id => (gw.delete(id), B ? B.removeWatcher({ id }) : P.Geolocation?.clearWatch({ id }))
    },
    health: {
      sync: async ({ days = 45 } = {}) => {
        const since = Date.now() - days * 864e5, q = await (P.Health || P.HealthKit || P.HealthConnect)?.queryAll({ since }) || {}, w = await P.WearOS?.sync({ since }) || {}, o = {};
        for (const k of 'steps hrv rhr sleep workouts body cycle'.split(' ')) o[k] = [...(q[k] || []), ...(w[k] || [])];
        o.steps.push(...((await P.Pedometer?.query({ since }))?.steps || []));
        o.hrv = o.hrv.map(x => ({ ...x, metric: x.source === 'healthkit' || x.metric === 'sdnn' ? 'sdnn' : 'rmssd' }));
        return o;
      }
    },
    notify: {
      deliver: async n => (!(n?.prio === 'urgent' || n?.bypassQuiet) && await isDnd()) ? { skipped: 'dnd' } : nf(mkN(n, false)),
      schedule: n => nf([].concat(n).map(x => mkN(x, true))),
      alarmSync: async (p = null) => {
        ap = p?.enabled ? { ...p } : null;
        await A.notify.cancel('pocket_alarm_*');
        if (!ap) return { scheduled: 0 };
        const m = Math.max(0, Math.min(1439, Number(ap.deadlineMin ?? 420))), mask = Number(ap.daysMask ?? 62), list = [];
        if (mask) {
          for (let day = 0; day < 7; day++) if (mask & (1 << day)) list.push(...mkAlarm(ap, day, nextTs(day, m)));
        } else {
          const now = new Date(), t = new Date(now);
          t.setHours(Math.floor(m / 60), m % 60, 0, 0);
          if (t <= now) t.setDate(t.getDate() + 1);
          list.push(...mkAlarm(ap, t.getDay(), t.getTime()));
        }
        if (list.length) await nf(list);
        return { scheduled: list.length };
      },
      cancel: async i => {
        const list = [].concat(i ?? []), ids = new Set(), pf = list.filter(x => String(x).endsWith('*')).map(x => String(x).slice(0, -1));
        if (pf.length) {
          for (const p of (await N?.getPending?.().catch(() => null))?.notifications || []) {
            const rid = String(p.extra?.id || '');
            if (pf.some(s => rid.startsWith(s))) { ids.add(p.id); jn.delete(rid); }
          }
          for (const [k, v] of jn) if (pf.some(s => k.startsWith(s))) { ids.add(v); jn.delete(k); }
        }
        for (const x of list) if (!String(x).endsWith('*')) { ids.add(hid(x)); jn.delete(String(x)); }
        return ids.size ? N?.cancel({ notifications: [...ids].map(id => ({ id })) }) : undefined;
      },
      liveActivity: s => P.LiveActivity?.update?.(s) || nf(mkN({ id: 'live:active', cat: 'live', prio: 'low', title: s?.title || 'Active', body: s?.body || '', actions: s?.actions, data: s }, false))
    },
    auth: {
      unlock: async (key, value) => { await P.NativeBiometric?.verifyIdentity({ reason: 'Unlock' }); const S = P.SecureStoragePlugin || P.Keychain; return value === undefined ? (await S?.get({ key }))?.value ?? true : (await S?.set({ key, value }), true); },
      passkey: async (mode, jsonOpts = {}) => {
        if (mode !== 'create' && mode !== 'get') throw new Error('invalid mode');
        const K = P.Passkeys || P.Passkey || P.CredentialManager || P.WebAuthn;
        const fn = K && (mode === 'create' ? (K.create || K.createPasskey || K.register) : (K.get || K.getPasskey || K.authenticate));
        if (!fn) throw new Error('passkey unavailable');
        const res = await fn.call(K, jsonOpts);
        return res?.credential || res;
      },
      sso: async (provider, scopes = []) => {
        if (provider === 'apple') {
          if (!P.SignInWithApple?.authorize) throw new Error('apple sso unavailable');
          const res = await P.SignInWithApple.authorize({ scopes: Array.isArray(scopes) && scopes.length ? scopes.join(' ') : 'email name' });
          const u = res?.response || res || {}, name = [u.givenName, u.familyName].filter(Boolean).join(' ') || u.name || null;
          return { provider: 'apple', idToken: u.identityToken || u.idToken || null, accessToken: u.authorizationCode || u.accessToken || null, refreshToken: null, user: { sub: u.user || u.sub || null, email: u.email || null, name } };
        }
        if (provider === 'google') {
          const G = P.GoogleAuth || P.GoogleSignIn;
          if (!G?.signIn) throw new Error('google sso unavailable');
          const res = await G.signIn({ scopes: Array.isArray(scopes) ? scopes : [] }), a = res?.authentication || res || {};
          return { provider: 'google', idToken: a.idToken || res?.idToken || null, accessToken: a.accessToken || res?.accessToken || null, refreshToken: a.refreshToken || null, user: { sub: res?.id || res?.sub || null, email: res?.email || null, name: res?.name || res?.displayName || null } };
        }
        throw new Error('unsupported provider');
      }
    },
    scan: { barcodeScan: sc, 'barcode.scan': sc, 'qr.scan': sc, scan: sc }, barcode: { scan: sc }, qr: { scan: sc }
  };

  const ls = [await N?.addListener('localNotificationActionPerformed', async e => {
    const ex = e.notification?.extra || {}, id = String(ex.id || e.notification?.id || '');
    const isA = /^ALARM/.test(e.notification?.actionTypeId || '') || id.startsWith('pocket_alarm_') || ex.cat === 'alarm' || ex.cat === 'alarmSoft';
    jn.delete(id);
    if (isA) {
      const aId = e.actionId === 'tap' ? 'dismiss' : e.actionId, ts = Date.now(), trigger = ex.trigger || 'deadline';
      let snoozes = Number(ex.snoozes || 0);
      const canSnz = aId === 'snooze' && ex.snooze !== 'off' && !(ex.snooze === 'single5' && snoozes >= 1);
      await A.notify.cancel(['pocket_alarm_snooze', ...(ex.dayIdx != null ? [`pocket_alarm_d${ex.dayIdx}_*`] : [])]).catch(() => {});
      if (canSnz) {
        snoozes++;
        await nf(mkN({
          id: 'pocket_alarm_snooze', cat: 'alarm', prio: 'urgent', bypassQuiet: true, title: 'Wake Up (Snooze)', body: 'Wake deadline reached',
          actionTypeId: ex.snooze === 'single5' ? 'ALARM_STRICT' : 'ALARM', at: ts + 3e5,
          data: { ...ex, trigger, snoozes }
        }, true))?.catch?.(() => {});
        return pub({ topic: 'native:action', payload: { id, actionId: 'snooze', type: 'alarm:snooze', ts, trigger, snoozes, data: ex } });
      }
      if (ap?.enabled && ex.dayIdx != null && (Number(ap.daysMask ?? 62) & (1 << ex.dayIdx)) && ex.deadlineTs) {
        const next = mkAlarm(ap, ex.dayIdx, ex.deadlineTs + 6048e5);
        if (next.length) await nf(next)?.catch?.(() => {});
      }
      return pub({ topic: 'native:action', payload: { id, actionId: 'dismiss', type: 'alarm:dismiss', ts, trigger, snoozes, data: ex } });
    }
    const isJ = e.notification?.actionTypeId === 'JITAI' || /^jitai[:_]/.test(id) || ex.cat === 'jitai';
    if (isJ) {
      const ts = Date.now(), snoozeMin = Number(ex.snoozeMin) || 15;
      const actionId = e.actionId === 'tap' ? 'DONE' : e.actionId, act = JITAI_ACT[actionId] || 'acted';
      const ruleId = ex.ruleId || id.replace(/^jitai[:_]/, '').split(':')[0];
      if (act === 'snoozed') {
        await nf(mkN({
          id, cat: 'jitai', title: e.notification?.title || 'Pocket', body: e.notification?.body || '',
          actionTypeId: 'JITAI', at: ts + snoozeMin * 6e4, ruleId, snoozeMin, data: ex
        }, true))?.catch?.(() => {});
      }
      if (!Object.keys(r.getPeers?.() || {}).length) {
        const day = new Date(ts).toISOString().slice(0, 10), lat = ex.firedTs ? Math.max(0, Math.round((ts - ex.firedTs) / 1e3)) : -1;
        await d.exec('INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,9)',
          [day, 'jitai', `${ruleId}:${ts}`, lat, JSON.stringify({ act, snoozeMin, native: true, ts })]).catch(() => {});
      }
      return pub({
        topic: 'native:action',
        payload: { kind: 'jitai', id: ruleId, ruleId, notifId: id, act, actionId, action: `jitai:${act}:${ruleId}`, snoozeMin, ts, data: ex }
      });
    }
    const actionId = e.actionId === 'tap' ? 'OPEN' : e.actionId;
    pub({ topic: 'native:action', payload: { id, actionId, data: ex } });
  })];

  rx(async (m, p) => {
    const [n, f, a = []] = Array.isArray(m) ? m : [m?.ns, m?.fn, m?.args], h = Object.hasOwn(A, n) && Object.hasOwn(A[n], f) && A[n][f];
    try { if (!h) throw 0; tx({ id: m?.id, res: await h(...a) }, p); } catch (e) { tx({ id: m?.id, err: e?.message || 'denied' }, p); }
  });

  return { dispose: async () => { for (const id of [...gw]) await A.geo.stop(id); for (const l of ls) await l?.remove?.(); jn.clear(); ap = null; r.leave?.(); } };
}
