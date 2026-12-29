/**
* @fileoverview Unified sensor and wearable data ingress cartridge combining BLE HR/R-R streaming,
* 5-beat median HRV scoring, background GPS, single-pass wearable backfill, Master Profile auto-hydration,
* smart BLE health alerts, Smart Alarm wake-to-HRV handoff, OAuth 2.0 SSO token reuse, Freemium Entitlement
* hooks, RBAC guards, and Energy/TDEE provenance policies.
 *
* - Owns a single-owner BLE GATT heart-rate connection (`0x180d`/`0x2a37`, optional battery `0x180f`/`0x2a19`)
*   across Capacitor BLE, companion RPC, and Web Bluetooth with exponential-backoff reconnection, eliminating
*   hardware lock contention by feeding both live workout `ble:hr` telemetry and the 60–120s Morning HRV Capture
*   sheet (`state.hrvMeta`) from one stream while asserting `state.hrvCaptureActive` for paywall immunity.
* - Routes urgent mid-workout HR strap disconnect alerts (`ble:drop`, `forceNative: true`, covering cardio,
*   Kine, strength `state.strWid`, and active HRV capture) and daily deduplicated low-battery nudges
*   (`<15%`, `dedupKey: 'ble-batt:'+day`) through `ctx.notify`.
* - Runs an inline 5-beat sliding-median artifact filter (`>20%` deviation threshold) on live BLE captures and
*   unscored raw R-R rows in `daily_bio` (including PPG/CSV imports), enforcing 60s duration and 80% SQI hard
*   gates, flagging 80–85% SQI as low confidence, and emitting `hrv:inspect` (free diagnostic preview) when SQI < 80%.
* - Captures pause-safe Haversine distance and jitter-filtered (`>=2m`) elevation via `companion.js` `geo.watch`
*   (`state.gpsApi`), degrading strictly to `navigator.geolocation` + Screen Wake Lock (`state.gpsWebFallback`)
*   on web and resetting the anchor point across pauses to prevent distance spikes.
*- Executes un-gated `free`-tier single-pass wearable syncing (60d Day-1 historical backfill to unlock
*   `physiology.js` HRV baselines and AR(1) "Aha-moment" insight previews, 7d incremental thereafter) across
*   `companion.js` health hubs and OAuth providers (Oura, Google, Fitbit) in one `db.batch()`, reusing decrypted
*   Google OAuth 2.0 SSO grants from `state.auth` / `auth:changed` and Passkey PRF-encrypted `kv_cfg('auth_tokens_enc')`.
* - Tags synced smart-scale body composition in `daily_bio(day,'body','weight')` with explicit `meta.bfSrc`
*   provenance (defaulting strictly to `'CONSUMER_BIA'`, promoting only validated `'DXA'`, `'BODPOD'`, or
*   `'MULTI_FREQ_BIA'` sources/models so consumer scales never unlock Katch-McArdle in `physiology.js`), and
*   stores wearable active calories strictly as passive session telemetry (`activeKcalMode: 'passive'`)—never
*   emitted or persisted as additive daily TDEE offsets.
* - Auto-hydrates ONLY currently `null` Master Profile fields (`bio.kg`, `bio.birthYear`, `bio.sex`, `hr.rhr`)
*   via `ctx.profile.patch(..., 'wearable')` after wearable sync / backfill (never overwriting explicit values).
* - Integrates Unified Entitlement & RBAC boundaries: gates Rear-Camera Optical PPG (`hrv:ppg`) behind
*   `ctx.entitle.gate('opt-in:pro-lab', { src: 'hrv_ppg' })` at the lazy-load intent boundary, and enforces
*   `WRITE_OWN` (`ctx.can(16)`) so delegated `clinician_ro` and `coach` sessions cannot pair hardware, decrypt
*   SSO tokens, or mutate `daily_bio` / `sessions` / `kv_cfg`.
* - Closes the Smart Alarm wake loop on `native:action` (`alarm:dismiss`) reading `state.profile` (no separate
*   `sleep_prefs` row; fallback `kv_cfg('profile')`) when `promptHrvOnWake` is enabled and `WRITE_OWN` is permitted,
*   opening the Morning HRV Capture sheet immediately upon waking.
 */
export default function init(ctx) {
  const { van, state, db, mesh, events, ui, notify, clock, wake, defer, entitle, capabilities, profile } = ctx;
  const { tags: h, state: vState, derive } = van;

  const WRITE_OWN = 16; // RBAC bitmask: READ_BIO=1, READ_SESS=2, WRITE_PLAN=4, MESH_POST=8, WRITE_OWN=16, VAULT_SEC=32
  const VALID_BF_SRC = new Set(['DXA', 'BODPOD', 'MULTI_FREQ_BIA']);
  const OTHER_BF_SRC = new Set(['CONSUMER_BIA', 'NAVY', 'MANUAL']);

  const canWriteOwn = () => {
    const role = state.activeRole;
    return typeof ctx.can === 'function' ? !!ctx.can(WRITE_OWN) : (!role || role === 'owner');
  };
  const hasCap = cap => !!(entitle?.has ? entitle.has(cap) : capabilities?.has?.(cap));
  const gateCap = (cap, meta, fn) => {
    if (hasCap(cap)) return fn();
    if (entitle?.gate) return entitle.gate(cap, meta, fn);
    events.emit('paywall:open', { cap, ...meta });
  };

  const isoDay = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);
  const toMs = t => (t < 1e12 ? t * 1e3 : t);
  const b64uBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const asObj = x => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
  const getP = (o, path) => path.split('.').reduce((a, k) => a?.[k], o);
  const getProf = fallback => {
    const raw = state.profile;
    const p = raw && typeof raw === 'object' && 'val' in raw ? raw.val : raw;
    if (p && typeof p === 'object' && ('v' in p || 'bio' in p || 'hr' in p || 'goals' in p || 'train' in p || '_meta' in p)) return p;
    if (!fallback) return {};
    try { return typeof fallback === 'string' ? JSON.parse(fallback) : fallback; } catch { return {}; }
  };
  const median = arr => {
    if (!arr.length) return null;
    const s = [...arr].sort((a, b) => a - b), m = s.length >> 1;
    return s.length & 1 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const latestOf = (list, getVal) => {
    let best = null, bestKey = '';
    for (const x of list) {
      const v = getVal(x);
      if (!(v > 0)) continue;
      const k = `${x.day || isoDay(toMs(x.ts || Date.now()))}:${String(toMs(x.ts || 0)).padStart(14, '0')}`;
      if (k >= bestKey) { bestKey = k; best = v; }
    }
    return best;
  };
  const normBfSrc = b => {
    const explicit = String(b?.bfSrc ?? b?.bf_src ?? b?.bodyFatSrc ?? b?.bodyFatSource ?? b?.body_fat_source ?? '').trim().toUpperCase();
    if (VALID_BF_SRC.has(explicit) || OTHER_BF_SRC.has(explicit)) return explicit;
    const hint = `${explicit} ${b?.method ?? ''} ${b?.device ?? ''} ${b?.model ?? ''} ${b?.source ?? ''}`;
    if (/\b(dxa|dexa)\b/i.test(hint)) return 'DXA';
    if (/\bbod[\s_-]?pod\b/i.test(hint)) return 'BODPOD';
    if (/\b(multi[\s_-]?freq(?:uency)?[\s_-]?bia|inbody[\s_-]*(?:120|230|270|370|380|570|580|770|970|s10|bwa)|seca[\s_-]?mbca|tanita[\s_-]?mc)\b/i.test(hint)) return 'MULTI_FREQ_BIA';
    return 'CONSUMER_BIA';
  };
  const normSex = v => {
    const s = String(v ?? '').trim().toLowerCase();
    return /^f(emale)?$/.test(s) ? 'f' : /^m(ale)?$/.test(s) ? 'm' : /^(x|other|non.?binary)$/.test(s) ? 'x' : null;
  };
  const normBirthYear = p => {
    if (!p) return null;
    const maxYr = new Date().getUTCFullYear() - 10;
    const yr = +(p.birthYear ?? p.birth_year);
    if (Number.isInteger(yr) && yr >= 1920 && yr <= maxYr) return yr;
    const dob = p.dob ?? p.birthDate ?? p.dateOfBirth;
    if (dob) {
      const m = String(dob).match(/^(\d{4})\b/);
      if (m && +m[1] >= 1920 && +m[1] <= maxYr) return +m[1];
    }
    const age = +p.age;
    if (Number.isFinite(age) && age >= 10 && age <= 105) {
      const est = new Date().getUTCFullYear() - Math.round(age);
      if (est >= 1920 && est <= maxYr) return est;
    }
    return null;
  };

  const hydrateProfileFromSync = async ({ body = [], rhr = [], profile: pMeta = {} }, cfgProfileRaw) => {
    if (!canWriteOwn() || !profile?.patch) return;
    const cur = getProf(cfgProfileRaw);
    const fill = {};
    const kgRaw = latestOf(body, b => +(b.kg ?? b.val)) ?? +(pMeta.kg ?? pMeta.weightKg ?? pMeta.weight);
    if (getP(cur, 'bio.kg') == null && Number.isFinite(kgRaw) && kgRaw >= 20 && kgRaw <= 350) fill['bio.kg'] = +kgRaw.toFixed(1);
    const birthYear = normBirthYear(pMeta);
    if (getP(cur, 'bio.birthYear') == null && birthYear != null) fill['bio.birthYear'] = birthYear;
    const sex = normSex(pMeta.sex ?? pMeta.biologicalSex ?? pMeta.gender);
    if (getP(cur, 'bio.sex') == null && sex) fill['bio.sex'] = sex;
    const rhrCut = isoDay(Date.now() - 14 * 864e5);
    const rhrOk = v => Number.isFinite(v) && v >= 30 && v <= 120;
    const rhr14 = rhr.filter(r => (r.day || isoDay(toMs(r.ts || Date.now()))) >= rhrCut).map(r => +(r.val ?? r.bpm)).filter(rhrOk);
    const rhrMed = median(rhr14) ?? median(rhr.map(r => +(r.val ?? r.bpm)).filter(rhrOk));
    const rhrVal = rhrMed != null ? Math.round(rhrMed) : (rhrOk(+pMeta.rhr) ? Math.round(+pMeta.rhr) : null);
    if (getP(cur, 'hr.rhr') == null && rhrVal != null) fill['hr.rhr'] = rhrVal;
    if (Object.keys(fill).length && canWriteOwn()) await profile.patch(fill, 'wearable');
  };

  const pickAuthTokens = (a = state.auth) => {
    if (!canWriteOwn() || !a || a.status === 'guest') return {};
    const exp = a.tokenExp ?? a.exp;
    if (exp && toMs(exp) <= Date.now()) return {};
    const out = { ...(a.tokens || {}) };
    if (a.provider === 'google' && a.accessToken) out.google = a.accessToken;
    if (a.googleToken) out.google ||= a.googleToken;
    return out;
  };

  const decryptAuthTokens = async (raw, key) => {
    if (!canWriteOwn() || !raw || !key || !globalThis.crypto?.subtle) return null;
    try {
      const { iv, ct, data } = JSON.parse(raw);
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64uBytes(iv) }, key, b64uBytes(ct || data));
      return JSON.parse(new TextDecoder().decode(plain));
    } catch { return null; }
  };

  let ssoTokens = pickAuthTokens();
  const onAuthChanged = payload => {
    const a = payload && typeof payload === 'object' && ('status' in payload || 'provider' in payload || 'tokens' in payload)
      ? payload
      : state.auth;
    ssoTokens = pickAuthTokens(a);
  };

  let bleDev, hrChar, battVal = null, bleRetry = 0, bleTimer, capBleId, capStopBle, wakeDlg = null;
  const bleOn = vState(false), capOn = vState(false), capSec = vState(0), capDur = vState(60), capRes = vState(null);
  let capBuf = [], capT0 = 0, capClockOff, scoring = false, syncing = false;

  const notifyBleHealth = ({ workoutActive, battPct, dropped }) => {
    const day = isoDay();
    if (dropped && workoutActive) {
      notify?.send({
        id: 'ble:drop', cat: 'urgent', prio: 'urgent', forceNative: true,
        title: 'HR Strap Disconnected',
        body: 'Auto-reconnecting with exponential backoff…'
      });
    }
    if (Number.isFinite(battPct) && battPct < 15) {
      notify?.send({
        id: `ble-batt:${day}`, dedupKey: `ble-batt:${day}`, cat: 'nudge', prio: 'low',
        title: `HR Strap Battery Low (${battPct}%)`,
        body: 'Replace or charge strap before your next session.'
      });
    }
  };

  const parseHr = dv => {
    const f = dv.getUint8(0);
    let o = 1;
    const bpm = f & 1 ? (o += 2, dv.getUint16(1, true)) : dv.getUint8(o++);
    const contact = (f & 4) ? !!(f & 2) : null;
    if (f & 8) o += 2;
    const rrMs = [];
    if (f & 16) while (o + 1 < dv.byteLength) { rrMs.push(dv.getUint16(o, true) * 125 / 128); o += 2; }
    return { bpm, rrMs, contact };
  };

  const onHrFrame = raw => {
    const dv = raw?.value instanceof DataView ? raw.value : raw;
    if (!(dv instanceof DataView)) return;
    const f = parseHr(dv);
    const frame = { ...f, batt: battVal, ts: Date.now() };
    state.bleHr = frame;
    events.emit('ble:hr', frame);
    if (capOn.val && f.rrMs.length) capBuf.push(...f.rrMs);
  };

  const scoreRr = rr => {
    const n = rr.length;
    if (!n) return { sqi: 0, durS: 0, rmssd: 0, ln: null, rhr: null, artifacts: [], rejected: true, lowConf: false };
    const artifacts = [], clean = [];
    let durMs = 0, sumClean = 0, sqDiff = 0, diffN = 0, prevClean = -2;
    for (let i = 0; i < n; i++) {
      durMs += rr[i];
      const w = rr.slice(Math.max(0, i - 2), Math.min(n, i + 3)).sort((a, b) => a - b);
      const med = w[w.length >> 1];
      if (!med || Math.abs(rr[i] - med) / med > 0.2) artifacts.push(i);
      else {
        clean.push(rr[i]); sumClean += rr[i];
        if (prevClean === i - 1) { const d = rr[i] - rr[i - 1]; sqDiff += d * d; diffN++; }
        prevClean = i;
      }
    }
    const sqi = +(100 * clean.length / n).toFixed(1), durS = +(durMs / 1000).toFixed(1);
    const rmssd = diffN ? +Math.sqrt(sqDiff / diffN).toFixed(2) : 0;
    const ln = rmssd > 0 ? +Math.log(rmssd).toFixed(4) : null;
    const rhr = clean.length ? +(60000 / (sumClean / clean.length)).toFixed(1) : null;
    const rejected = durS < 60 || sqi < 80;
    return { sqi, durS, rmssd, ln, rhr, artifacts, rejected, lowConf: !rejected && sqi < 85 };
  };

  const persistHrv = async (day, key, rr, extraMeta = {}, prio = 1) => {
    if (!canWriteOwn()) return null;
    const s = scoreRr(rr);
    const meta = { ...extraMeta, rr, ...s, ts: extraMeta.ts || Date.now() };
    await db.exec(
      `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'hrv',?,?,?,?)`,
      [day, key, s.rejected ? null : s.ln, JSON.stringify(meta), prio],
      ['daily_bio']
    );
    if (s.sqi < 80) events.emit('hrv:inspect', { day, key, sqi: s.sqi });
    else if (!s.rejected) events.emit('biometrics:daily', { day, kind: 'hrv', key, ...s });
    return s;
  };

  const scorePending = async () => {
    if (scoring || !canWriteOwn()) return;
    scoring = true;
    try {
      const rows = await db.query(`SELECT day,key,meta,prio FROM daily_bio WHERE kind='hrv' AND json_extract(meta,'$.sqi') IS NULL`).catch(() => []);
      for (const r of rows) {
        if (!canWriteOwn()) break;
        const m = JSON.parse(r.meta || '{}');
        if (m.rr?.length) await persistHrv(r.day, r.key, m.rr, m, r.prio ?? 2);
      }
    } finally { scoring = false; }
  };

  const detachBle = async () => {
    clearTimeout(bleTimer); bleTimer = null;
    try { await hrChar?.stopNotifications?.(); } catch {}
    hrChar?.removeEventListener?.('characteristicvaluechanged', onCharEvt);
    bleDev?.removeEventListener?.('gattserverdisconnected', onGattDrop);
    try { bleDev?.gatt?.disconnect?.(); } catch {}
    try { await capStopBle?.(); } catch {}
    hrChar = capStopBle = capBleId = null; bleOn.val = false;
  };

  const onCharEvt = e => onHrFrame(e.target.value);
  const attachGatt = async dev => {
    const srv = await dev.gatt.connect();
    const hrSvc = await srv.getPrimaryService(0x180d);
    hrChar = await hrSvc.getCharacteristic(0x2a37);
    hrChar.addEventListener('characteristicvaluechanged', onCharEvt);
    await hrChar.startNotifications();
    try {
      const bChar = await (await srv.getPrimaryService(0x180f)).getCharacteristic(0x2a19);
      battVal = (await bChar.readValue()).getUint8(0);
      notifyBleHealth({ battPct: battVal });
    } catch { battVal = null; }
    bleRetry = 0; bleOn.val = true;
  };

  const onGattDrop = () => {
    bleOn.val = false;
    const workoutActive = !!(state.cardioActive || state.kineActive || state.strWid || capOn.val);
    if (workoutActive && bleRetry === 0) notifyBleHealth({ workoutActive: true, dropped: true });
    if (!workoutActive || !bleDev || !canWriteOwn()) return;
    const wait = Math.min(32000, 1000 * 2 ** bleRetry++);
    bleTimer = setTimeout(() => attachGatt(bleDev).catch(onGattDrop), wait);
  };

  const connectBle = async () => {
    if (!canWriteOwn()) { ui.toast?.('Read-only role: BLE pairing disabled'); return false; }
    if (bleOn.val) return true;
    const capBle = globalThis.Capacitor?.Plugins?.BluetoothLe;
    if (capBle) {
      await capBle.initialize();
      const d = await capBle.requestDevice({ services: ['0000180d-0000-1000-8000-00805f9b34fb'], optionalServices: ['0000180f-0000-1000-8000-00805f9b34fb'] });
      capBleId = d.deviceId;
      await capBle.connect({ deviceId: capBleId }, onGattDrop);
      try {
        const bRes = await capBle.read({ deviceId: capBleId, service: '0000180f-0000-1000-8000-00805f9b34fb', characteristic: '00002a19-0000-1000-8000-00805f9b34fb' });
        battVal = (bRes?.value ?? bRes).getUint8(0);
        notifyBleHealth({ battPct: battVal });
      } catch {}
      await capBle.startNotifications({ deviceId: capBleId, service: '0000180d-0000-1000-8000-00805f9b34fb', characteristic: '00002a37-0000-1000-8000-00805f9b34fb' }, onHrFrame);
      capStopBle = () => capBle.disconnect({ deviceId: capBleId });
      bleRetry = 0; bleOn.val = true; return true;
    }
    if (state.phoneId) {
      const ok = await mesh.rpc('ble', 'connect', [{ service: 0x180d, char: 0x2a37, batt: 0x180f }]).catch(() => false);
      if (ok) { bleRetry = 0; bleOn.val = true; capStopBle = () => mesh.rpc('ble', 'disconnect', []); return true; }
    }
    if (!navigator.bluetooth) { ui.toast?.('BLE unavailable'); return false; }
    bleDev = await navigator.bluetooth.requestDevice({ filters: [{ services: [0x180d] }], optionalServices: [0x180f] });
    bleDev.addEventListener('gattserverdisconnected', onGattDrop);
    await attachGatt(bleDev);
    return true;
  };

  const stopCapture = async (save = false) => {
    capClockOff?.(); capClockOff = null;
    if (!capOn.val) { state.hrvCaptureActive = false; return; }
    capOn.val = false;
    state.hrvCaptureActive = false;
    if (!save || !canWriteOwn()) return;
    const meta = { posture: 'seated', ctx: [], ...(state.hrvMeta || {}), src: 'ble' };
    const res = await persistHrv(isoDay(), 'rmssd:ble', capBuf, meta, 1);
    if (!res) return;
    capRes.val = res;
    ui.toast?.(res.rejected ? `HRV rejected (SQI ${res.sqi}%)` : `HRV saved: ${res.rmssd}ms${res.lowConf ? ' (Low conf)' : ''}`);
  };

  const startCapture = async () => {
    if (!canWriteOwn()) { ui.toast?.('Read-only role: HRV capture disabled'); return; }
    if (!(await connectBle())) return;
    capBuf = []; capRes.val = null; capT0 = Date.now(); capSec.val = 0; capOn.val = true;
    state.hrvCaptureActive = true;
    capClockOff = clock(now => {
      const el = Math.floor((now - capT0) / 1000);
      capSec.val = el;
      if (el >= capDur.val) stopCapture(true);
    });
  };

  // --- BACKGROUND GPS + WEB WAKE-LOCK FALLBACK ---
  let gpsNativeId = null, gpsWebId = null, gpsWake = null, prevPt = null, lastEle = null;
  let distM = 0, eleGainM = 0, eleLossM = 0, track = [];

  const haversine = (a, b) => {
    const R = 6371e3, dLat = (b[0] - a[0]) * Math.PI / 180, dLon = (b[1] - a[1]) * Math.PI / 180;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  };

  const onGpsPt = p => {
    if (!p || p.lat == null || p.lon == null || state.cardioPaused || !canWriteOwn()) return;
    const ele = p.ele ?? p.altitude ?? 0, acc = p.acc ?? p.accuracy ?? 99, ts = p.ts || Date.now();
    const hr = state.bleHr?.bpm ?? null;
    const pt = [p.lat, p.lon, ele, ts, hr, null, null, acc];
    if (prevPt) distM += haversine(prevPt, pt);
    if (lastEle != null && Math.abs(ele - lastEle) >= 2) {
      if (ele > lastEle) eleGainM += ele - lastEle; else eleLossM += lastEle - ele;
      lastEle = ele;
    } else if (lastEle == null) lastEle = ele;
    prevPt = pt; track.push(pt);
    events.emit('gps:delta', { pt, distM: +distM.toFixed(1), eleGainM: +eleGainM.toFixed(1), eleLossM: +eleLossM.toFixed(1), accuracyM: acc });
    events.emit('cardio:track', { track, distM, eleGainM, eleLossM, live: true });
  };

  const stopGps = async () => {
    if (gpsNativeId != null) { await mesh.rpc('geo', 'stop', [gpsNativeId]).catch(() => {}); gpsNativeId = null; }
    if (gpsWebId != null) { navigator.geolocation?.clearWatch(gpsWebId); gpsWebId = null; }
    await gpsWake?.release?.().catch(() => {}); gpsWake = null;
    state.gpsWebFallback = false; prevPt = null;
  };

  const startGps = async (opts = {}) => {
    if (!canWriteOwn()) { ui.toast?.('Read-only role: GPS tracking disabled'); return null; }
    await stopGps();
    if (opts.reset !== false) { distM = eleGainM = eleLossM = 0; track = []; prevPt = lastEle = null; }
    try {
      gpsNativeId = await mesh.rpc('geo', 'watch', [opts]);
      if (gpsNativeId != null) return 'native';
    } catch {}
    if (!navigator.geolocation) { ui.toast?.('Geolocation unavailable'); return null; }
    state.gpsWebFallback = true;
    gpsWake = await wake();
    gpsWebId = navigator.geolocation.watchPosition(
      pos => onGpsPt({ lat: pos.coords.latitude, lon: pos.coords.longitude, ele: pos.coords.altitude, acc: pos.coords.accuracy, ts: pos.timestamp }),
      () => {}, { enableHighAccuracy: true, maximumAge: 1000 }
    );
    return 'web';
  };

  state.gpsApi = {
    start: startGps,
    stop: stopGps,
    reset: () => { if (canWriteOwn()) { distM = eleGainM = eleLossM = 0; track = []; prevPt = lastEle = null; } },
    getTrack: () => [...track]
  };
  derive(() => { if (state.cardioPaused) prevPt = null; });

  // --- SINGLE-PASS WEARABLE HUB & 30-60d BACKFILL (FREE CORE TIER, RBAC-GUARDED) ---
  const fetchOAuth = async (tokens, days) => {
    const start = isoDay(Date.now() - days * 864e5), end = isoDay(), out = { steps: [], hrv: [], rhr: [], sleep: [], workouts: [], body: [], cycle: [] };
    const get = (u, tok) => fetch(u, { headers: { Authorization: `Bearer ${tok}` } }).then(r => r.ok ? r.json() : null).catch(() => null);
    if (tokens.oura) {
      const [slp, act] = await Promise.all([
        get(`https://api.ouraring.com/v2/usercollection/sleep?start_date=${start}&end_date=${end}`, tokens.oura),
        get(`https://api.ouraring.com/v2/usercollection/daily_activity?start_date=${start}&end_date=${end}`, tokens.oura)
      ]);
      for (const s of slp?.data || []) {
        if (s.average_hrv) out.hrv.push({ day: s.day, val: s.average_hrv, metric: 'rmssd', source: 'oura' });
        if (s.lowest_heart_rate) out.rhr.push({ day: s.day, val: s.lowest_heart_rate, source: 'oura' });
        if (s.total_sleep_duration) out.sleep.push({ day: s.day, netMin: Math.round(s.total_sleep_duration / 60), eff: s.efficiency, source: 'oura' });
      }
      for (const a of act?.data || []) if (a.steps) out.steps.push({ day: a.day, count: a.steps, prio: 3, source: 'oura' });
    }
    if (tokens.google) {
      const g = await get(`https://www.googleapis.com/fitness/v1/users/me/sessions?startTime=${start}T00:00:00Z`, tokens.google);
      for (const w of g?.session || []) out.workouts.push({ ts: +w.startTimeMillis, dur_s: Math.round((+w.endTimeMillis - +w.startTimeMillis) / 1000), sport: w.name || 'cardio', source: 'google' });
    }
    if (tokens.fitbit) {
      const fb = await get(`https://api.fitbit.com/1/user/-/hrv/date/${start}/${end}.json`, tokens.fitbit);
      for (const x of fb?.hrv || []) if (x.value?.dailyRmssd) out.hrv.push({ day: x.dateTime, val: x.value.dailyRmssd, metric: 'rmssd', source: 'fitbit' });
    }
    return out;
  };

  const syncWearables = async () => {
    if (!canWriteOwn()) { ui.toast?.('Read-only role: wearable sync disabled'); return; }
    if (syncing) return;
    syncing = true;
    try {
      const cfgRows = await db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('wearable_last_sync','oauth_tokens','auth_tokens_enc','profile')`).catch(() => []);
      const cfg = Object.fromEntries(cfgRows.map(r => [r.k, r.v]));
      const days = cfg.wearable_last_sync ? 7 : 60;
      const legacyTokens = JSON.parse(cfg.oauth_tokens || '{}');
      const authNow = state.auth;
      const encTokens = authNow?.status !== 'guest' ? await decryptAuthTokens(cfg.auth_tokens_enc, authNow?.prfKey) : null;
      const tokens = { ...legacyTokens, ...(encTokens || {}), ...ssoTokens, ...pickAuthTokens(authNow) };
      if (authNow?.status === 'guest' && !legacyTokens.google) delete tokens.google;

      const [hub, oa] = await Promise.all([
        mesh.rpc('health', 'sync', [{ days }]).catch(() => ({})),
        Object.keys(tokens).length ? fetchOAuth(tokens, days) : Promise.resolve({})
      ]);
      if (!canWriteOwn()) return;
      const pick = k => [...(hub?.[k] || []), ...(oa?.[k] || [])];
      const rhrList = pick('rhr'), bodyList = pick('body');
      const profMeta = { ...asObj(oa?.profile), ...asObj(hub?.bio), ...asObj(hub?.profile) };
      const stmts = [], cutTs = Date.now() - (days + 1) * 864e5;
      for (const s of pick('steps')) {
        const day = s.day || isoDay(toMs(s.ts || Date.now()));
        stmts.push([
          `INSERT INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'steps','main',?,?,?) ON CONFLICT(day,kind,key) DO UPDATE SET val=excluded.val,meta=excluded.meta,prio=excluded.prio WHERE excluded.prio<=daily_bio.prio`,
          [day, s.count ?? s.val ?? 0, JSON.stringify({ src: s.source || 'hub' }), s.prio ?? 2]
        ]);
      }
      for (const x of pick('hrv')) {
        const v = x.val ?? x.value; if (!(v > 0)) continue;
        const src = (x.source || 'hub').toLowerCase(), isHk = /healthkit|apple|hk/.test(src) || x.metric === 'sdnn';
        const key = isHk ? 'sdnn:hk' : `rmssd:${src}`, day = x.day || isoDay(toMs(x.ts || Date.now()));
        stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'hrv',?,?,?,2)`, [day, key, +Math.log(v).toFixed(4), JSON.stringify({ rawMs: v, metric: isHk ? 'sdnn' : 'rmssd', sqi: 100, src })]]);
      }
      for (const r of rhrList) {
        const v = r.val ?? r.bpm; if (!(v > 0)) continue;
        stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'rhr',?,?,?,2)`, [r.day || isoDay(toMs(r.ts || Date.now())), r.source || 'hub', v, JSON.stringify({ src: r.source || 'hub' })]]);
      }
      for (const b of bodyList) {
        const kg = +(b.kg ?? b.val); if (!(Number.isFinite(kg) && kg > 0)) continue;
        const rawBf = b.bf ?? b.bodyFatPct ?? b.body_fat_pct;
        const bfNum = rawBf != null && rawBf !== '' ? +rawBf : NaN;
        const bf = Number.isFinite(bfNum) && bfNum > 0 && bfNum < 80 ? +bfNum.toFixed(1) : null;
        const bfSrc = bf != null ? normBfSrc(b) : 'CONSUMER_BIA';
        const meta = {
          src: b.source || 'hub',
          ...(bf != null ? { bf, lbm: +(kg * (1 - bf / 100)).toFixed(2) } : {}),
          bfSrc,
          ...(b.girths && typeof b.girths === 'object' ? { girths: b.girths } : {})
        };
        stmts.push([
          `INSERT INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'body','weight',?,?,2) ON CONFLICT(day,kind,key) DO UPDATE SET val=excluded.val,meta=CASE WHEN json_extract(excluded.meta,'$.bf') IS NOT NULL AND (json_extract(daily_bio.meta,'$.bfSrc') IS NULL OR json_extract(daily_bio.meta,'$.bfSrc') NOT IN ('DXA','BODPOD','MULTI_FREQ_BIA') OR json_extract(excluded.meta,'$.bfSrc')='DXA' OR (json_extract(excluded.meta,'$.bfSrc') IN ('BODPOD','MULTI_FREQ_BIA') AND json_extract(daily_bio.meta,'$.bfSrc')!='DXA')) THEN excluded.meta WHEN json_extract(daily_bio.meta,'$.bf') IS NOT NULL THEN daily_bio.meta ELSE excluded.meta END,prio=MIN(daily_bio.prio,excluded.prio)`,
          [b.day || isoDay(toMs(b.ts || Date.now())), kg, JSON.stringify(meta)]
        ]);
      }
      let latestSleep = null;
      for (const s of pick('sleep')) {
        const day = s.day || isoDay(toMs(s.ts || Date.now())), src = s.source || 'hub', net = s.netMin ?? s.val ?? 0;
        const meta = { bedMin: s.bedMin, wakeMin: s.wakeMin, eff: s.eff, stages: s.stages, src };
        stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'sleep',?,?,?,2)`, [day, `wearable:${src}`, net, JSON.stringify(meta)]]);
        if (!latestSleep || day >= latestSleep.day) latestSleep = { day, netMin: net, ...meta };
      }
      if (latestSleep) state.wearableSleep = latestSleep;
      const cyc = pick('cycle'); if (cyc.length) state.cyclePhase = cyc[cyc.length - 1].phase || cyc[cyc.length - 1];

      const wList = pick('workouts');
      if (wList.length) {
        const existing = await db.query(`SELECT id,ts,dur_s,metrics,track FROM sessions WHERE kind='cardio' AND ts>=?`, [cutTs]).catch(() => []);
        for (const w of wList) {
          const ts = toMs(w.ts || Date.now()), dur = w.dur_s || w.duration || 0;
          const kcalNum = +(w.kcal ?? NaN), actNum = +(w.activeKcal ?? w.active_kcal ?? NaN);
          const hasKcal = Number.isFinite(kcalNum) && kcalNum > 0;
          const hasAct = Number.isFinite(actNum) && actNum > 0;
          const m = {
            distM: w.distM, eleGainM: w.eleGainM, hrAvg: w.hrAvg, hrMax: w.hrMax, wattsAvg: w.wattsAvg,
            ...(hasKcal ? { kcal: kcalNum } : {}),
            ...(hasAct ? { activeKcal: actNum } : {}),
            ...(hasKcal || hasAct ? { activeKcalMode: 'passive' } : {})
          };
          const dup = existing.find(e => Math.abs(e.ts - ts) <= 60000 && Math.abs(e.dur_s - dur) <= Math.max(1, e.dur_s) * 0.05);
          if (dup) {
            const curM = JSON.parse(dup.metrics || '{}'), merged = { ...curM };
            for (const [k, v] of Object.entries(m)) {
              if (k === 'activeKcalMode') continue;
              if (merged[k] == null && v != null) merged[k] = v;
            }
            if ((curM.kcal == null && hasKcal) || (curM.activeKcal == null && hasAct)) merged.activeKcalMode = 'passive';
            stmts.push([`UPDATE sessions SET metrics=?,track=COALESCE(track,?) WHERE id=?`, [JSON.stringify(merged), w.track ? JSON.stringify(w.track) : null, dup.id]]);
          } else {
            const id = w.id || `w_${w.source || 'hub'}_${ts}`;
            stmts.push([
              `INSERT OR IGNORE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES(?,?,?,?,'cardio',?,?,?,?,?,?,?)`,
              [id, w.day || isoDay(ts), ts, dur, w.sport || 'run', w.srpe ?? null, w.trimp ?? null, JSON.stringify(m), '{}', w.track ? JSON.stringify(w.track) : null, `wearable:${w.source || 'hub'}`]
            ]);
          }
        }
      }
      stmts.push([`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('wearable_last_sync',?)`, [String(Date.now())]]);
      if (stmts.length) await db.batch(stmts, ['daily_bio', 'sessions', 'kv_cfg']);
      await hydrateProfileFromSync({ body: bodyList, rhr: rhrList, profile: profMeta }, cfg.profile);
      events.emit('wearable:sync', { days, sleep: latestSleep, workouts: wList.length, source: 'ingress' });
      events.emit('biometrics:daily', { day: isoDay(), backfillDays: days });
      if (wList.length) events.emit('training:load', { source: 'wearable', count: wList.length });
      ui.toast?.(`Synced ${days}d wearable history`);
    } finally { syncing = false; }
  };

  const renderHrvSheet = () => {
    const meta = () => ({ posture: 'seated', ctx: [], ...(state.hrvMeta || {}) });
    const setMeta = patch => { if (canWriteOwn()) state.hrvMeta = { ...meta(), ...patch }; };
    const launchPpg = () => {
      if (!canWriteOwn()) { ui.toast?.('Read-only role: HRV capture disabled'); return; }
      gateCap('opt-in:pro-lab', { src: 'hrv_ppg' }, () => {
        wakeDlg?.close?.();
        wakeDlg = null;
        events.emit('hrv:ppg', { day: isoDay(), meta: meta() });
      });
    };
    return h.div({ style: 'display:grid;gap:10px' },
      h.h3({ style: 'margin:0' }, 'Morning HRV Capture'),
      () => !canWriteOwn()
        ? h.div({ class: 'pk-card' }, `Read-only session (${state.activeRole || 'delegated'}) — sensor pairing and capture disabled.`)
        : null,
      h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
        h.button({ disabled: () => !canWriteOwn(), onclick: connectBle }, () => bleOn.val ? `BLE Connected (${state.bleHr?.bpm ?? '--'} bpm)` : 'Connect HR Strap'),
        h.select({ disabled: () => !canWriteOwn(), onchange: e => { capDur.val = +e.target.value; } }, ...[60, 90, 120].map(s => h.option({ value: s, selected: capDur.val === s }, `${s}s`))),
        h.select({ disabled: () => !canWriteOwn(), onchange: e => setMeta({ posture: e.target.value }) }, ...['seated', 'supine', 'standing'].map(p => h.option({ value: p, selected: meta().posture === p }, p))),
        h.button({ disabled: () => !canWriteOwn() || capOn.val, onclick: launchPpg }, () => hasCap('opt-in:pro-lab') ? 'Camera PPG' : 'Camera PPG · Pro')
      ),
      () => capOn.val
        ? h.div({ class: 'pk-card' }, h.b(`${capSec.val}s / ${capDur.val}s`), h.small(` · ${capBuf.length} R-R beats · ${state.bleHr?.bpm ?? '--'} bpm`), ' ', h.button({ onclick: () => stopCapture(false) }, 'Cancel'))
        : h.button({ 'data-on': 'true', disabled: () => !canWriteOwn(), onclick: startCapture }, 'Start Capture'),
      () => capRes.val
        ? h.div({ class: 'pk-card', style: 'display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap' },
            h.span(`RMSSD ${capRes.val.rmssd}ms · RHR ${capRes.val.rhr ?? '--'} · SQI ${capRes.val.sqi}%${capRes.val.lowConf ? ' · Low confidence' : ''}`),
            capRes.val.sqi < 80
              ? h.button({ onclick: () => events.emit('hrv:inspect', { day: isoDay(), key: 'rmssd:ble', sqi: capRes.val.sqi }) }, 'Inspect Signal')
              : null
          )
        : null,
      () => state.gpsWebFallback ? h.div({ class: 'pk-card', style: 'border-color:#f59e0b' }, 'Web GPS Fallback active — Keep screen awake') : null
    );
  };

  const openHrvSheet = () => {
    if (!canWriteOwn()) return;
    wakeDlg?.close?.();
    wakeDlg = (ui.sheet || ui.modal)?.(renderHrvSheet()) ?? null;
  };

  const onNativeAction = async act => {
    if (act?.type !== 'alarm:dismiss' || capOn.val || !canWriteOwn()) return;
    let prof = getProf(null);
    if (!Object.keys(prof).length) {
      try {
        const row = (await db.query(`SELECT v FROM kv_cfg WHERE k='profile'`).catch(() => []))[0];
        if (row?.v) prof = JSON.parse(row.v);
      } catch {}
    }
    const promptOnWake = prof?.goals?.alarm?.promptHrvOnWake ?? prof?.goals?.promptHrvOnWake ?? prof?.alarm?.promptHrvOnWake;
    if (!promptOnWake || !canWriteOwn()) return;
    if (ui.sheet || ui.modal) openHrvSheet();
    else ui.toast?.('Good morning — Capture resting HRV now', openHrvSheet, 12000);
  };

  const onExternalWearableSync = d => {
    if (!d || d.source === 'ingress' || !canWriteOwn()) return;
    const pMeta = { ...asObj(d.bio), ...asObj(d.profile) };
    if (d.body?.length || d.rhr?.length || Object.keys(pMeta).length) {
      hydrateProfileFromSync({ body: d.body || [], rhr: d.rhr || [], profile: pMeta });
    }
  };

  const enforceRbacTeardown = () => {
    if (canWriteOwn()) return;
    ssoTokens = {};
    wakeDlg?.close?.(); wakeDlg = null;
    stopCapture(false);
    detachBle();
    stopGps();
  };

  events.on('auth:changed', onAuthChanged);
  events.on('role:changed', enforceRbacTeardown);
  events.on('mesh:geo', onGpsPt);
  events.on('mesh:ble', d => d && onHrFrame(new DataView(Uint8Array.from(d).buffer)));
  events.on('cardio:pause', p => { if (p) prevPt = null; });
  events.on('db:changed', tags => {
    if (tags.includes('*') || tags.includes('vault_items')) enforceRbacTeardown();
    if (tags.includes('*') || tags.includes('daily_bio')) scorePending();
  });
  events.on('wearable:sync-req', syncWearables);
  events.on('wearable:sync', onExternalWearableSync);
  events.on('native:action', onNativeAction);

  const dispose = () => {
    ssoTokens = {};
    state.hrvCaptureActive = false;
    wakeDlg?.close?.(); wakeDlg = null;
    stopCapture(false);
    detachBle();
    stopGps();
  };
  defer(dispose);
  scorePending();

  return {
    facets: [
      { kind: 'action', id: 'hrv-capture', title: 'HRV Capture', tier: 'core', perm: WRITE_OWN, hiddenWhenEmpty: () => !canWriteOwn(), render: renderHrvSheet },
      { kind: 'action', id: 'wearable-sync', title: 'Sync', tier: 'core', perm: WRITE_OWN, hiddenWhenEmpty: () => !canWriteOwn(), run: syncWearables }
    ],
    dispose
  };
}
