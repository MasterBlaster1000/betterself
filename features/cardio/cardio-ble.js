/**
* @fileoverview Connects Web Bluetooth or native Capacitor BLE heart-rate straps (service 0x180d, characteristic 0x2a37; optional Battery Service 0x180f / 0x2a19) and parses live BPM, R-R intervals (rrMs[]), sensor contact status, and battery level.
* Arbitrates shared GATT ownership via state.bleHrOwner with ble:connect-req / ble:disconnect-req events so cardio and HRV cartridges never contend for hardware locks, and performs exponential-backoff GATT reconnection on mid-workout strap drops.
* Operates as a self-contained, zero-import cartridge that detaches GATT listeners, stops notifications, clears timers and state.bleHrOwner, and disconnects on dispose().
 */
export default ({ van, tags, toast, native, state, emit, on }) => {
  const { article, div, button, small, b } = tags, unsubs = [], st = state || {};
  const isCap = !!globalThis.Capacitor?.isNativePlatform?.(), hasBle = !!(navigator?.bluetooth || isCap);
  const MAX_RETRIES = 6, BASE_BACKOFF_MS = 1000, MAX_BACKOFF_MS = 30000;
  const hr = van.state({ bpm: 0, rr: [], contact: null, battery: null, name: "", owner: st.bleHrOwner || null, status: "disconnected", attempt: 0 });

  let dev = null, ch = null, cb = null, batCh = null, batCb = null, batLevel = null;
  let nativeConnected = false, connecting = false, manualDisconnect = false, disposed = false;
  let reconnectTimer = null, retryAttempt = 0, reconnecting = false, reconnectInFlight = false;

  const isConnected = () => !!(dev?.gatt?.connected || nativeConnected);

  const publishStatus = (extra = {}) => emit("ble:status", {
    connected: isConnected(),
    reconnecting,
    owner: st.bleHrOwner || null,
    device: dev?.name || hr.val.name || "",
    battery: batLevel,
    ...extra
  });

  const clearReconnect = () => {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    retryAttempt = 0;
    reconnecting = false;
  };

  const detachChars = () => {
    if (ch && cb) ch.removeEventListener("characteristicvaluechanged", cb);
    ch?.stopNotifications?.().catch(() => {});
    if (batCh && batCb) batCh.removeEventListener("characteristicvaluechanged", batCb);
    batCh?.stopNotifications?.().catch(() => {});
    ch = cb = batCh = batCb = null;
  };

  const onDisc = () => {
    detachChars();
    if (disposed || manualDisconnect || !dev || connecting || reconnectInFlight) return;
    scheduleReconnect();
  };

  const teardownDevice = () => {
    detachChars();
    if (dev) {
      dev.removeEventListener?.("gattserverdisconnected", onDisc);
      try { dev.gatt?.disconnect?.(); } catch {}
    }
    if (nativeConnected) {
      nativeConnected = false;
      try { native?.ble?.disconnect?.(); } catch {}
    }
    dev = null;
  };

  const attachGatt = async (device) => {
    detachChars();
    batLevel = null;
    const server = device.gatt.connected ? device.gatt : await device.gatt.connect();
    if (disposed || manualDisconnect) throw new Error("BLE disconnected");
    const hrSvc = await server.getPrimaryService(0x180d);
    ch = await hrSvc.getCharacteristic(0x2a37);
    cb = (e) => {
      const dv = e.target.value;
      if (!dv || dv.byteLength < 2) return;
      const f = dv.getUint8(0), u16 = !!(f & 1);
      if (u16 && dv.byteLength < 3) return;
      const bpm = u16 ? dv.getUint16(1, true) : dv.getUint8(1);
      const contactSupported = !!(f & 4);
      const contactBit = (f >> 1) & 1;
      const contact = contactSupported ? !!contactBit : null;
      const rrMs = [];
      for (let i = (u16 ? 3 : 2) + (f & 8 ? 2 : 0); (f & 16) && i + 1 < dv.byteLength; i += 2) {
        rrMs.push(Math.round((dv.getUint16(i, true) * 1e3) / 1024));
      }
      const name = device?.name || hr.val.name || "HR Strap";
      hr.val = { ...hr.val, bpm, rr: rrMs.length ? rrMs : hr.val.rr, contact, battery: batLevel, name, owner: st.bleHrOwner || null, status: "connected", attempt: 0 };
      emit("ble:hr", {
        hr: bpm,
        bpm,
        rr: rrMs,
        rrMs,
        contact,
        contactBit,
        contactSupported,
        battery: batLevel,
        owner: st.bleHrOwner || null,
        device: name,
        ts: Date.now()
      });
    };
    await ch.startNotifications();
    ch.addEventListener("characteristicvaluechanged", cb);

    try {
      const batSvc = await server.getPrimaryService(0x180f);
      batCh = await batSvc.getCharacteristic(0x2a19);
      const batDv = await batCh.readValue();
      if (batDv?.byteLength) {
        batLevel = batDv.getUint8(0);
        hr.val = { ...hr.val, battery: batLevel };
      }
      if (batCh.properties?.notify) {
        batCb = (e) => {
          const dv = e.target.value;
          if (!dv?.byteLength) return;
          batLevel = dv.getUint8(0);
          hr.val = { ...hr.val, battery: batLevel };
        };
        await batCh.startNotifications();
        batCh.addEventListener("characteristicvaluechanged", batCb);
      }
    } catch {
      batCh = batCb = null;
    }
  };

  const scheduleReconnect = () => {
    if (disposed || manualDisconnect || !dev || reconnectTimer) return;
    if (retryAttempt >= MAX_RETRIES) {
      reconnecting = false;
      teardownDevice();
      batLevel = null;
      st.bleHrOwner = null;
      hr.val = { ...hr.val, bpm: 0, contact: null, battery: null, owner: null, status: "disconnected", attempt: 0 };
      publishStatus({ reason: "retries-exhausted" });
      toast("BLE HR strap lost after reconnect retries", "BLE", { variant: "warning" });
      return;
    }
    const delay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * (2 ** retryAttempt));
    reconnecting = true;
    const attempt = retryAttempt + 1;
    hr.val = { ...hr.val, status: "reconnecting", attempt };
    publishStatus({ attempt, retryInMs: delay });
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      if (disposed || manualDisconnect || !dev) return;
      reconnectInFlight = true;
      try {
        await attachGatt(dev);
        if (disposed || manualDisconnect) { teardownDevice(); return; }
        retryAttempt = 0;
        reconnecting = false;
        hr.val = { ...hr.val, name: dev.name || hr.val.name || "HR Strap", battery: batLevel, status: "connected", attempt: 0 };
        publishStatus({ reconnected: true });
        toast(`Reconnected ${dev.name || "HR Strap"}`, "BLE");
      } catch {
        detachChars();
        retryAttempt += 1;
        if (!disposed && !manualDisconnect && dev) scheduleReconnect();
      } finally {
        reconnectInFlight = false;
      }
    }, delay);
  };

  const connectFor = async (owner = "cardio-ble", { force = false, silent = false } = {}) => {
    if (disposed) return false;
    if (st.bleHrOwner && st.bleHrOwner !== owner && !force) {
      publishStatus({ busy: true, rejectedOwner: owner, reason: "owned" });
      if (!silent) toast(`BLE HR strap busy (owned by ${st.bleHrOwner})`, "BLE", { variant: "warning" });
      return false;
    }
    if (isConnected()) {
      st.bleHrOwner = owner;
      hr.val = { ...hr.val, owner, status: "connected" };
      publishStatus({ reused: true });
      return true;
    }
    if (connecting) {
      if (st.bleHrOwner === owner) return true;
      publishStatus({ busy: true, rejectedOwner: owner, reason: "connecting" });
      return false;
    }

    const prevOwner = st.bleHrOwner || null;
    st.bleHrOwner = owner;
    connecting = true;
    manualDisconnect = false;
    clearReconnect();
    hr.val = { ...hr.val, owner, status: "connecting", attempt: 0 };

    try {
      if (isCap) {
        await native.ble.connect({ service: "180d", characteristic: "2a37", optionalServices: ["180f"] });
        nativeConnected = true;
        batLevel = null;
        try {
          const b = await native.ble.read?.({ service: "180f", characteristic: "2a19" });
          if (typeof b === "number") batLevel = b;
          else if (b?.getUint8) batLevel = b.getUint8(0);
          else if (typeof b?.level === "number") batLevel = b.level;
        } catch {}
        hr.val = { ...hr.val, name: "Native BLE", battery: batLevel, owner, status: "connected", attempt: 0 };
        publishStatus();
        if (!silent) toast("Native BLE HR strap linked", "BLE");
        return true;
      }
      if (!navigator?.bluetooth) throw new Error("Web Bluetooth unsupported");
      teardownDevice();
      dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [0x180d] }], optionalServices: [0x180f] });
      if (disposed || manualDisconnect) { teardownDevice(); return false; }
      dev.addEventListener("gattserverdisconnected", onDisc);
      await attachGatt(dev);
      if (disposed || manualDisconnect) { teardownDevice(); return false; }
      hr.val = { ...hr.val, name: dev.name || "HR Strap", battery: batLevel, owner, status: "connected", attempt: 0 };
      publishStatus();
      if (!silent) toast(`Connected ${dev.name || "HR Strap"}`, "BLE");
      return true;
    } catch (e) {
      teardownDevice();
      batLevel = null;
      if (st.bleHrOwner === owner) st.bleHrOwner = prevOwner && isConnected() ? prevOwner : null;
      hr.val = { ...hr.val, owner: st.bleHrOwner || null, battery: null, status: "disconnected", attempt: 0 };
      publishStatus({ error: e?.message || "BLE pairing cancelled" });
      if (!silent) toast(e?.message || "BLE pairing cancelled", "BLE", { variant: "warning" });
      return false;
    } finally {
      connecting = false;
    }
  };

  const disconnectFor = (owner = null, { force = false, silent = false } = {}) => {
    if (st.bleHrOwner && owner && st.bleHrOwner !== owner && !force) {
      publishStatus({ busy: true, rejectedOwner: owner, reason: "not-owner" });
      return false;
    }
    manualDisconnect = true;
    clearReconnect();
    teardownDevice();
    batLevel = null;
    st.bleHrOwner = null;
    hr.val = { bpm: 0, rr: [], contact: null, battery: null, name: "", owner: null, status: "disconnected", attempt: 0 };
    if (!disposed) {
      publishStatus();
      if (!silent) toast("BLE HR strap disconnected", "BLE");
    }
    return true;
  };

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.4rem" },
    div({ style: "display:flex;gap:.5rem;align-items:center;flex-wrap:wrap" },
      b("BLE HR Strap"),
      hasBle
        ? button({ type: "button", onclick: () => connectFor("cardio-ble") }, () => hr.val.status === "connecting" ? "Pairing..." : "Pair BLE HR Strap")
        : small("Live BLE HR is unsupported in this browser (e.g., iOS Safari/WebKit). Use the native iOS/Android app or cloud wearable sync."),
      () => (hr.val.status === "connected" || hr.val.status === "reconnecting")
        ? button({ type: "button", onclick: () => disconnectFor(st.bleHrOwner || "cardio-ble", { force: true }) }, "Disconnect")
        : ""),
    small(() => {
      const s = hr.val;
      const parts = [
        `HR: ${s.bpm || "--"} bpm`,
        `R-R: ${s.rr.slice(-3).join(",") || "--"} ms`
      ];
      if (s.contact !== null) parts.push(`Contact: ${s.contact ? "On" : "Off"}`);
      if (typeof s.battery === "number") parts.push(`Bat: ${s.battery}%`);
      if (s.status === "reconnecting") parts.push(`Reconnecting (${s.attempt}/${MAX_RETRIES})...`);
      else if (s.owner) parts.push(`Owner: ${s.owner}`);
      return `${parts.join(" | ")}${s.name ? ` (${s.name})` : ""}`;
    }));

  unsubs.push(on("ble:hr", (d) => {
    if (!d) return;
    const nextBpm = d.bpm ?? d.hr;
    const nextRr = d.rrMs?.length ? d.rrMs : (d.rr?.length ? d.rr : null);
    const nextBat = typeof d.battery === "number" ? d.battery : hr.val.battery;
    const nextContact = d.contact !== undefined ? d.contact : hr.val.contact;
    if (nextBpm && (nextBpm !== hr.val.bpm || nextBat !== hr.val.battery || nextContact !== hr.val.contact || (nextRr && nextRr !== hr.val.rr))) {
      hr.val = { ...hr.val, bpm: nextBpm, rr: nextRr || hr.val.rr, contact: nextContact, battery: nextBat, name: d.device || hr.val.name };
    }
  }));
  unsubs.push(on("ble:connect-req", (req = {}) => { connectFor(req?.owner || "cardio-ble", { force: !!req?.force, silent: !!req?.silent }); }));
  unsubs.push(on("ble:disconnect-req", (req = {}) => { disconnectFor(req?.owner || null, { force: !!req?.force, silent: !!req?.silent }); }));

  return {
    id: "cardio-ble",
    view,
    dispose() {
      disposed = true;
      manualDisconnect = true;
      unsubs.splice(0).forEach(u => u?.());
      clearReconnect();
      teardownDevice();
      batLevel = null;
      st.bleHrOwner = null;
    }
  };
};
