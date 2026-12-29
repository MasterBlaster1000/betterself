/**
 * @fileoverview Capacitor Native HAL (`mode:'host'`) for `core/kernel.js` (mirrors `hal/web.js`).
 * Responsibility: Implement 10 drivers (`sql,billing,ble,geo,health,notify,bioAuth,scan,haptics,wake`) via Capacitor plugins.
 * Side effects: Encrypted `pocket.db` I/O, native BLE, BG-GPS, StoreKit/Play, HealthKit/Connect, alarms/LiveActivity, Keychain/SSO, scan, haptics, wake.
 * Architectural context: Stateless `hal/*` layer; zero domain state or cartridge imports.
 * Dependencies: `Capacitor.Plugins` (or injected plugin map).
 */
export function createCapHAL(P = globalThis.Capacitor?.Plugins ?? {}) {
  let gid = null, bId = null, bg = false;
  const { FastSQL: DB, Billing: BL, BleClient: B, BackgroundGeolocation: BG, Geolocation: G, Health: H, LocalNotifications: N, LiveActivity: LA, BiometricAuth: A, SocialLogin: S, BarcodeScanner: C, Haptics: HP, KeepAwake: W } = P;
  const db = 'pocket.db', cr = globalThis.navigator?.credentials;
  const u = (x) => `0000${x}-0000-1000-8000-00805f9b34fb`;
  const sc = (formats) => () => C?.scan?.({ formats }).then((r) => r?.barcodes?.[0]?.rawValue ?? null);
  const clr = (id) => id != null && (bg ? BG?.removeWatcher({ id }) : G?.clearWatch({ id }));
  const stopGeo = () => (clr(gid), gid = null);
  const wake = { lock: () => W?.keepAwake?.(), release: () => W?.allowSleep?.() };
  const ble = {
    async connect(onHr, onDrop, id) {
      await B?.initialize?.();
      bId = id ?? (await B.requestDevice({ services: [u('180d')], optionalServices: [u('180f')] })).deviceId;
      await B.connect(bId, () => (bId = null, onDrop?.()));
      await B.startNotifications(bId, u('180d'), u('2a37'), (v) => onHr?.(v));
      let batt = null;
      try { batt = (await B.read(bId, u('180f'), u('2a19'))).getUint8(0); } catch {}
      return { id: bId, batt };
    },
    disconnect: async () => { const id = bId; bId = null; if (id) await B?.disconnect?.(id).catch(() => {}); }
  };
  const geo = {
    watch(onPos, onErr) {
      stopGeo(); bg = !!BG?.addWatcher;
      let off = false;
      const cb = (l, e) => (e ? onErr?.(e) : onPos?.(l.coords ?? l, l.timestamp ?? l.time));
      Promise.resolve(bg ? BG.addWatcher({ distanceFilter: 2 }, cb) : G?.watchPosition({ enableHighAccuracy: true }, cb))
        .then((id) => (off ? clr(id) : gid = id), onErr);
      return { webFallback: false, stop: () => (off = true, stopGeo()) };
    }
  };
  return {
    mode: 'host', wake, ble, geo,
    sql: { open: (key) => DB?.open?.({ db, key }), exec: (sql, args = []) => DB?.exec?.({ sql, args }), batch: (ops) => DB?.batch?.({ ops }), snap: () => DB?.exportBinary?.({ db }) },
    billing: { catalog: (productIds) => BL?.getCatalog?.({ productIds }), purchase: (productId, o) => BL?.purchase?.({ productId, ...o }), restore: () => BL?.restore?.() },
    health: { sync: (days = 7) => H?.sync?.({ days, isolateMetric: true }) },
    notify: { req: () => N?.requestPermissions?.(), send: (m) => m?.liveActivity ? LA?.update?.(m) : N?.schedule?.({ notifications: [{ id: m.id ?? (Date.now() % 2e9), ...m, group: m.cat, actionTypeId: m.actions && m.cat }] }), alarm: (a) => (N?.scheduleExact ?? N?.schedule)?.({ notifications: [a], ...a }) },
    bioAuth: { get: (o) => A?.getPasskey?.(o) ?? cr?.get(o), create: (o) => A?.createPasskey?.(o) ?? cr?.create(o), unlock: (reason = 'Vault') => A?.unlockKeychain?.({ reason }), sso: (provider, o) => S?.login?.({ provider, ...o }) },
    scan: { barcode: sc(['EAN_13', 'UPC_A', 'QR_CODE']), qr: sc(['QR_CODE']) },
    haptics: { tap: (ms = 20) => HP?.impact?.({ style: ms > 30 ? 'HEAVY' : 'LIGHT' }) },
    async dispose() { stopGeo(); await ble.disconnect(); await wake.release(); }
  };
}
