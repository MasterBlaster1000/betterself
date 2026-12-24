/**
 * @fileoverview Connects Web Bluetooth or native Capacitor BLE heart-rate straps (service 0x180d, characteristic 0x2a37) and parses live BPM and R-R interval frames.
 * Broadcasts decoded telemetry via ble:hr events and renders a graceful fallback notice on unsupported browsers such as iOS Safari/WebKit.
 * Operates as a self-contained, zero-import cartridge that detaches GATT listeners, stops notifications, and disconnects on dispose().
 * @requires ctx.van
 */
export default ({ van, tags, toast, native, emit, on }) => {
  const { article, div, button, small, b } = tags, unsubs = [];
  const isCap = !!globalThis.Capacitor?.isNativePlatform?.(), hasBle = !!(navigator?.bluetooth || isCap);
  const hr = van.state({ bpm: 0, rr: [], name: "" });
  let dev = null, ch = null, cb = null;
  const disconnect = () => {
    if (ch && cb) ch.removeEventListener("characteristicvaluechanged", cb);
    ch?.stopNotifications?.().catch(() => {});
    dev?.gatt?.disconnect?.();
    dev = ch = cb = null;
  };
  const pair = async () => {
    try {
      if (isCap) {
        await native.ble.connect({ service: "180d", characteristic: "2a37" });
        hr.val = { ...hr.val, name: "Native BLE" };
        return toast("Native BLE HR strap linked", "BLE");
      }
      disconnect();
      dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [0x180d] }] });
      ch = await (await (await dev.gatt.connect()).getPrimaryService(0x180d)).getCharacteristic(0x2a37);
      cb = (e) => {
        const dv = e.target.value, f = dv.getUint8(0), u16 = f & 1;
        const bpm = u16 ? dv.getUint16(1, true) : dv.getUint8(1), rr = [];
        for (let i = (u16 ? 3 : 2) + (f & 8 ? 2 : 0); (f & 16) && i + 1 < dv.byteLength; i += 2) rr.push(Math.round(dv.getUint16(i, true) * 1e3 / 1024));
        hr.val = { bpm, rr: rr.length ? rr : hr.val.rr, name: dev?.name || "HR Strap" };
        emit("ble:hr", { hr: bpm, rr });
      };
      await ch.startNotifications();
      ch.addEventListener("characteristicvaluechanged", cb);
      toast(`Connected ${dev.name || "HR Strap"}`, "BLE");
    } catch (e) { toast(e?.message || "BLE pairing cancelled", "BLE", { variant: "warning" }); }
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.4rem" },
    div({ style: "display:flex;gap:.5rem;align-items:center;flex-wrap:wrap" },
      b("BLE HR Strap"),
      hasBle ? button({ type: "button", onclick: pair }, "Pair BLE HR Strap") : small("Live BLE HR is unsupported in this browser (e.g., iOS Safari/WebKit). Use the native iOS/Android app or cloud wearable sync.")),
    small(() => `HR: ${hr.val.bpm || "--"} bpm | R-R: ${hr.val.rr.slice(-3).join(",") || "--"} ms${hr.val.name ? ` (${hr.val.name})` : ""}`));
  unsubs.push(on("ble:hr", (d) => { if (d?.hr && d.hr !== hr.val.bpm) hr.val = { ...hr.val, bpm: d.hr, rr: d.rr?.length ? d.rr : hr.val.rr }; }));
  return { id: "cardio-ble", dispose() { unsubs.splice(0).forEach(u => u?.()); disconnect(); } };
};
