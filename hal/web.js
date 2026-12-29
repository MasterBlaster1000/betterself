/**
 * @fileoverview Browser Platform HAL (`mode:'web'`) for `core/kernel.js` (mirrors `hal/cap.js`).
 * Responsibility: Implement 10 drivers (`sql,billing,ble,geo,health,notify,bioAuth,scan,haptics,wake`) via Web APIs + Trystero-RPC fallback.
 * Side effects: BLE GATT, Geolocation, WakeLock, Notifications, WebAuthn, vibrate, prompt, RPC.
 * Architectural context: Stateless `hal/*` layer; zero domain state or cartridge imports.
 * Dependencies: Browser Web APIs + optional `{ rpc, opfs }` bridge.
 */
export function createWebHAL({ rpc, opfs } = {}) {
  let wl = null, dev = null, wid = null;
  const nav = navigator, G = globalThis, cr = nav.credentials;
  const { Notification: N, BarcodeDetector: BD } = G;
  const r = (n, f, fb) => (...a) => (rpc ? rpc(n, f, a) : fb?.(...a));
  const db = (f) => r('db', f, (...a) => opfs?.[f]?.(...a));
  const ch = async (g, s, c) => (await g.getPrimaryService(s)).getCharacteristic(c);
  const wake = {
    lock: async () => (wl ??= await nav.wakeLock?.request('screen').catch(() => null)),
    release: async () => { await wl?.release?.(); wl = null; }
  };
  const stopGeo = () => wid != null && (nav.geolocation.clearWatch(wid), wid = null, wake.release());
  const ble = {
    async connect(onHr, onDrop) {
      if (rpc) return rpc('ble', 'connect');
      dev = await nav.bluetooth.requestDevice({ filters: [{ services: [0x180d] }], optionalServices: [0x180f] });
      dev.ongattserverdisconnected = onDrop;
      const g = await dev.gatt.connect(), hr = await (await ch(g, 0x180d, 0x2a37)).startNotifications();
      hr.oncharacteristicvaluechanged = (e) => onHr?.(e.target.value);
      let batt = null;
      try { batt = (await (await ch(g, 0x180f, 0x2a19)).readValue()).getUint8(0); } catch {}
      return { id: dev.id, batt };
    },
    disconnect: () => { const d = dev; dev = null; return rpc ? rpc('ble', 'disconnect') : d?.gatt?.disconnect(); }
  };
  const geo = {
    watch: (onPos, onErr) => rpc
      ? (rpc('geo', 'watch'), { webFallback: false, stop: r('geo', 'stop') })
      : (stopGeo(), wake.lock(), wid = nav.geolocation.watchPosition((p) => onPos?.(p.coords, p.timestamp), onErr, { enableHighAccuracy: true }), { webFallback: true, stop: stopGeo })
  };
  return {
    mode: 'web', wake, ble, geo,
    sql: { exec: db('exec'), batch: db('batch'), snap: () => opfs?.read?.('snap.sqlite') ?? rpc?.('db', 'snap') },
    billing: { catalog: r('billing', 'catalog'), purchase: r('billing', 'purchase', (_, u) => (u && G.open?.(u, '_blank', 'noopener'), { external: true })), restore: r('billing', 'restore') },
    health: { sync: r('health', 'sync') },
    notify: { req: () => N?.requestPermission?.(), send: r('notify', 'send', (m) => N?.permission === 'granted' ? new N(m.title, { ...m, tag: m.dedupKey }) : null), alarm: r('notify', 'alarm') },
    bioAuth: { get: (o) => cr?.get(o), create: (o) => cr?.create(o), sso: r('auth', 'sso') },
    scan: { barcode: r('scan', 'barcodeScan', async (s) => (BD && s && (await new BD().detect(s))[0]?.rawValue) || G.prompt?.('Barcode:') || null) },
    haptics: { tap: r('haptics', 'tap', (ms = 20) => nav.vibrate?.(ms)) },
    async dispose() { stopGeo(); if (dev) ble.disconnect(); await wake.release(); }
  };
}
