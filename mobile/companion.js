/**
 * @fileoverview Zero-cloud Capacitor mobile companion bridge uniting encrypted local FastSQL SQLite and native device plugins over Trystero WebRTC.
 *
 * - Operates as the physical mobile runtime boundary (`pocket-companion`), opening an encrypted local SQLite database (`pocket.db`) via `FastSQL`, bootstrapping the 6-table spine, and hosting a password-protected Trystero peer room with a strict allowlist RPC dispatcher (`db`, `haptics`, `geo`, `health`, `notify`, `auth`, `scan`/`barcode`/`qr`).
 * - Executes parameterized SQL queries, `BEGIN IMMEDIATE` transactional batches, FK-safe table restores, and 64 KB chunked raw `snap.sqlite` binary exports for web OPFS mirroring and vault backups.
 * - Bridges native hardware capabilities: haptics, foreground/background geolocation watchers (`BackgroundGeolocation` with standard `Geolocation` fallback) streaming `geo` frames, single-pass 30–60d HealthKit/Health Connect/WearOS/Pedometer backfill preserving strict `rmssd` vs HealthKit `sdnn` isolation, biometric Keychain/Keystore secret unlock, and unified barcode/QR scanning.
 * - Implements native Multi-Channel Smart Notification Delivery (`notify.deliver`, `notify.schedule`, `notify.cancel`, `notify.liveActivity`) across 4 semantic OS channels (`workout-live`, `coach-urgent`, `daily-nudge`, `cohort-chat`) with iOS interruption levels, wearable mirroring, native DND checks, wildcard prefix cancellation (`jitai_*`), interactive action types (`REST`: `NEXT`/`+30s`; `JITAI`: `act`/`snooze`/`dismiss`; `DEFAULT`: `DONE`/`SNOOZE`/`OPEN`), and normalized `native:action` tap-backs (including `jitai:<action>:<ruleId>`).
 * - Side effects: Registers OS notification channels and action types, holds native geolocation watchers, notification listeners, and encrypted SQLite/Trystero handles; detaches all watchers, plugin listeners, and room peers inside `dispose()`.
 */
export default async function init(cfg = {}) {
  const P = Capacitor.Plugins, N = P.LocalNotifications, B = P.BackgroundGeolocation;
  const c = { ...JSON.parse(localStorage.pk_pair || '{}'), ...cfg };
  const d = await FastSQL.open({ name: 'pocket.db', encrypted: true, key: c.dbKey || c.password || '' });
  for (const s of 'sessions(id @,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src)|daily_bio(day,kind,key,val,meta,prio DEFAULT 9,@(day,kind,key))|catalog(id @,kind,name,muscles,equip,swap_id,spec)|schedule(id @,day,kind,tpl_id,spec)|kv_cfg(k @,v)|vault_items(id @,kind,ts,hash,meta)'.split('|'))
    await d.exec('CREATE TABLE IF NOT EXISTS ' + s.replace(/@/g, 'PRIMARY KEY'));

  const r = joinRoom({ appId: 'pocket-v1', password: c.password || '' }, c.roomId || 'pocket');
  const [tx, rx] = r.makeAction('rpc'), [pub] = r.makeAction('pub'), gw = new Set(), jn = new Map();

  const CH = [
    { id: 'workout-live', name: 'Live Workout & Rest', importance: 2, sound: null, vibration: false, lv: 'passive' },
    { id: 'coach-urgent', name: 'Urgent Coaching & Timers', importance: 5, sound: 'default', vibration: true, lv: 'time-sensitive' },
    { id: 'daily-nudge', name: 'Daily Readiness & Sleep', importance: 3, sound: 'default', vibration: true, lv: 'active' },
    { id: 'cohort-chat', name: 'Cohort Messages & Goals', importance: 3, sound: 'default', vibration: true, lv: 'active' }
  ];
  const CAT = { live: 'workout-live', urgent: 'coach-urgent', nudge: 'daily-nudge', jitai: 'daily-nudge', social: 'cohort-chat' };
  const LV = Object.fromEntries(CH.map(x => [x.id, x.lv]));
  const hid = s => Number.isInteger(s) && s > 0 ? s : (Math.abs([...String(s || '0')].reduce((h, ch) => ((h << 5) - h + ch.charCodeAt(0)) | 0, 0)) % 2147483640 || 1);
  const isDnd = async () => Boolean((await P.DeviceSettings?.getInterruptionFilter?.().catch(() => null))?.dnd);
  const mkN = (n = {}, useAt = false) => {
    const rid = String(n.id ?? ''), id = hid(n.id), isJ = n.actionTypeId === 'JITAI' || rid.startsWith('jitai_') || n.cat === 'jitai';
    if (rid) jn.set(rid, id);
    const channelId = CAT[n.cat] || (n.prio === 'urgent' ? 'coach-urgent' : 'daily-nudge');
    const actionTypeId = isJ ? 'JITAI' : (n.actionTypeId || (n.actions?.includes('NEXT') ? 'REST' : (n.actions?.length ? 'DEFAULT' : undefined)));
    const at = useAt && n.at ? new Date(n.at) : null;
    return {
      id, title: n.title || 'Pocket', body: n.body || '', channelId, actionTypeId,
      interruptionLevel: LV[channelId],
      group: n.group || (channelId === 'cohort-chat' ? 'cohort-chat' : undefined),
      ongoing: channelId === 'workout-live', autoCancel: channelId !== 'workout-live',
      extra: { id: n.id, cat: n.cat, ...(n.ruleId ? { ruleId: n.ruleId } : {}), ...(n.data || n.extra || {}) },
      ...(at ? { schedule: { at, allowWhileIdle: n.prio === 'urgent' } } : {})
    };
  };

  if (N) {
    await N.requestPermissions?.().catch(() => {});
    await Promise.all(CH.map(({ lv, ...ch }) => N.createChannel?.(ch).catch(() => {})));
    await N.registerActionTypes?.({
      types: [
        { id: 'REST', actions: [{ id: 'NEXT', title: 'Next Set' }, { id: '+30s', title: '+30s' }] },
        { id: 'JITAI', actions: [{ id: 'act', title: 'Do Now', foreground: true }, { id: 'snooze', title: 'Snooze 45m' }, { id: 'dismiss', title: 'Dismiss', destructive: true }] },
        { id: 'DEFAULT', actions: [{ id: 'DONE', title: 'Done' }, { id: 'SNOOZE', title: 'Snooze' }, { id: 'OPEN', title: 'Open', foreground: true }] }
      ]
    }).catch(() => {});
  }

  const ls = [await N?.addListener('localNotificationActionPerformed', e => {
    const ex = e.notification?.extra || {}, id = String(ex.id || e.notification?.id || '');
    const isJ = e.notification?.actionTypeId === 'JITAI' || id.startsWith('jitai_') || ex.cat === 'jitai';
    const actionId = e.actionId === 'tap' ? (isJ ? 'act' : 'OPEN') : e.actionId;
    const ruleId = ex.ruleId || id.replace(/^jitai_/, '').split(':')[0];
    jn.delete(id);
    pub({
      topic: 'native:action',
      payload: { id, actionId, ...(isJ ? { action: `jitai:${actionId}:${ruleId}` } : {}), data: ex }
    });
  })];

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
      deliver: async n => (n?.prio !== 'urgent' && await isDnd()) ? { skipped: 'dnd' } : nf(mkN(n, false)),
      schedule: n => nf([].concat(n).map(x => mkN(x, true))),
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
      unlock: async (key, value) => { await P.NativeBiometric?.verifyIdentity({ reason: 'Unlock' }); const S = P.SecureStoragePlugin || P.Keychain; return value === undefined ? (await S?.get({ key }))?.value ?? true : (await S?.set({ key, value }), true); }
    },
    scan: { barcodeScan: sc, 'barcode.scan': sc, 'qr.scan': sc, scan: sc }, barcode: { scan: sc }, qr: { scan: sc }
  };

  rx(async (m, p) => {
    const [n, f, a = []] = Array.isArray(m) ? m : [m?.ns, m?.fn, m?.args], h = Object.hasOwn(A, n) && Object.hasOwn(A[n], f) && A[n][f];
    try { if (!h) throw 0; tx({ id: m?.id, res: await h(...a) }, p); } catch (e) { tx({ id: m?.id, err: e?.message || 'denied' }, p); }
  });

  return { dispose: async () => { for (const id of [...gw]) await A.geo.stop(id); for (const l of ls) await l?.remove?.(); jn.clear(); r.leave?.(); } };
}
