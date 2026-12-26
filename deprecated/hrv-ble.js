/**
 * @fileoverview Captures Tier 1 heart rate R-R intervals (60–120s RMSSD window) by consuming `ble:hr` frames from `cardio-ble.js` (via `ble:connect-req` / `ble:disconnect-req` with owner `'hrv'`) when present, falling back to native BLE or direct Web Bluetooth GATT only when `cardio-ble.js` is absent.
 * Scores RMSSD, lnRMSSD, RHR, and SQI, idempotently persists captures with `state.hrvMeta` metadata into `hrv_logs`, emits `hrv:pair` and `biometrics:daily`, and registers the morning capture command.
 * Operates as a zero-import, independently deletable sibling cartridge with full listener, timer, bus, and GATT cleanup in `dispose()`.
 */
export default ({ van: { state: $ }, tags: t, toast, db, native, state, emit, on, registry }) => {
  const MIN_SEC = 60, MAX_SEC = 120;
  const live = $(null);
  let stop, dead;

  const hasCardioBle = () => {
    if (!registry) return false;
    const match = x => x === 'cardio-ble' || x === 'cardio-ble.js' || x?.id === 'cardio-ble' || x?.id === 'cardio-ble.js';
    if (typeof registry.has === 'function') return registry.has('cardio-ble') || registry.has('cardio-ble.js');
    if (typeof registry.get === 'function') return !!(registry.get('cardio-ble') || registry.get('cardio-ble.js'));
    if (typeof registry.list === 'function') return !!registry.list()?.some?.(match);
    if (Array.isArray(registry)) return registry.some(match);
    return !!(registry['cardio-ble'] || registry['cardio-ble.js']);
  };

  const scoreRR = raw => {
    const ok = raw.map((v, i) => {
      if (!Number.isFinite(v) || v < 300 || v > 2000) return false;
      const w = raw.slice(Math.max(0, i - 2), Math.min(raw.length, i + 3))
        .filter(x => Number.isFinite(x) && x >= 300 && x <= 2000)
        .sort((a, b) => a - b);
      const med = w[w.length >> 1];
      return med ? Math.abs(v - med) <= med * 0.2 : false;
    });
    let nValid = 0, sumRR = 0, sumSq = 0, nDiff = 0;
    for (let i = 0; i < raw.length; i++) {
      if (!ok[i]) continue;
      nValid++; sumRR += raw[i];
      if (i > 0 && ok[i - 1]) { const d = raw[i] - raw[i - 1]; sumSq += d * d; nDiff++; }
    }
    const sqi = raw.length ? +(nValid / raw.length).toFixed(3) : 0;
    const val = nDiff >= 10 ? +Math.sqrt(sumSq / nDiff).toFixed(2) : null;
    const ln = val > 0 ? +Math.log(val).toFixed(4) : null;
    const rhr = nValid ? +(60000 / (sumRR / nValid)).toFixed(1) : null;
    const flags = [];
    if (nValid < 30) flags.push('low_beats');
    if (sqi < 0.85) flags.push('low_sqi');
    return { val, ln, sqi, rhr, flags };
  };

  const start = async () => {
    await stop?.(false);
    if (dead) return;
    const rr = [];
    let t0 = 0, iv, dev, ch, onV, offHr, usedBus = false, done = false;

    const fin = async (sv = true) => {
      if (done) return;
      done = true;
      clearInterval(iv);
      offHr?.(); offHr = null;
      if (usedBus) { usedBus = false; try { emit('ble:disconnect-req', { owner: 'hrv' }); } catch {} }
      ch?.removeEventListener?.('characteristicvaluechanged', onV);
      try { await ch?.stopNotifications?.(); dev?.gatt?.disconnect?.(); await native?.ble?.stopRR?.(); } catch {}
      live.val = stop = null;
      if (!sv || !rr.length || dead) return;
      const ts = Date.now(), day = new Date(ts).toJSON().slice(0, 10);
      const dur = t0 ? Math.max(1, Math.round((ts - t0) / 1e3)) : 0;
      const m = state?.hrvMeta?.val || {}, posture = m.posture || 'supine', rpe = m.rpe ?? 5;
      const s = scoreRR(rr);
      if (dur < MIN_SEC) s.flags.push('short_dur');
      const id = crypto.randomUUID();
      await db.run(
        "INSERT OR IGNORE INTO hrv_logs(id,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,rpe)VALUES(?,?,?,1,'ble','hrv_rmssd_ms',?,?,?,?,?,?,?,?)",
        [id, ts, day, posture, dur, s.sqi, JSON.stringify(rr), JSON.stringify(s.flags), s.val, s.ln, rpe],
        'hrv'
      );
      emit('hrv:pair', 'hrv_rmssd_ms|ble');
      if (s.val != null) {
        emit('biometrics:daily', {
          id, day, ts, source: 'hrv-ble', tier: 1, method: 'ble', metric: 'hrv_rmssd_ms',
          rmssd: s.val, hrv_rmssd_ms: s.val, lnRmssd: s.ln, rhr: s.rhr, hr: s.rhr,
          sqi: s.sqi, dur, posture, rpe, flags: s.flags
        });
      } else {
        toast('Capture saved, but too few valid R-R intervals to score RMSSD.', 'Tier 1 BLE', { variant: 'warning' });
      }
    };

    stop = fin;
    try {
      if (hasCardioBle() && typeof on === 'function') {
        usedBus = true;
        offHr = on('ble:hr', f => {
          if (dead || done) return;
          if (!t0) t0 = Date.now();
          if (Array.isArray(f?.rrMs)) {
            for (let i = 0; i < f.rrMs.length; i++) {
              const v = +f.rrMs[i];
              if (Number.isFinite(v) && v > 0) rr.push(+v.toFixed(1));
            }
          }
        });
        emit('ble:connect-req', { owner: 'hrv' });
      } else if (native?.ble?.startRR) {
        await native.ble.startRR(x => { if (!dead && !done) { if (!t0) t0 = Date.now(); rr.push(x); } });
        if (dead || done) { try { await native.ble.stopRR?.(); } catch {} return; }
        t0 = Date.now();
      } else if (navigator.bluetooth) {
        dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [0x180d] }] });
        if (dead || done) return;
        ch = await (await (await dev.gatt.connect()).getPrimaryService(0x180d)).getCharacteristic(0x2a37);
        if (dead || done) { try { dev.gatt.disconnect(); } catch {} return; }
        onV = e => {
          const d = e.target.value, f = d.getUint8(0);
          if (f & 16) for (let o = 2 + (f & 1) + (f & 8 ? 2 : 0); o + 1 < d.byteLength; o += 2) rr.push(+(d.getUint16(o, true) * 1e3 / 1024).toFixed(1));
        };
        ch.addEventListener('characteristicvaluechanged', onV);
        await ch.startNotifications();
        if (dead || done) { try { ch.removeEventListener('characteristicvaluechanged', onV); await ch.stopNotifications(); dev.gatt.disconnect(); } catch {} return; }
        t0 = Date.now();
      } else {
        stop = null;
        return toast('BLE strap requires cardio-ble, native BLE, or Web Bluetooth.', 'Tier 1 BLE', { variant: 'warning' });
      }

      const upd = () => {
        if (dead || done) return;
        const sec = t0 ? ((Date.now() - t0) / 1e3) | 0 : 0;
        live.val = { sec, n: rr.length, wait: !t0 };
        if (sec >= MAX_SEC) fin(true);
      };
      upd();
      iv = setInterval(upd, 1e3);
    } catch (e) {
      await fin(false);
      toast(e?.message || 'BLE canceled', 'Tier 1 BLE');
    }
  };

  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv');

  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd)' },
    t.button({ style: 'background:var(--ac)', onclick: start }, `T1: BLE Strap (${MIN_SEC}–${MAX_SEC}s)`),
    () => {
      const l = live.val;
      return l
        ? t.div({ style: 'margin-top:8px;padding:8px;border:1px solid var(--ac)' },
            t.strong(l.wait ? 'BLE · Connecting… ' : `BLE · ${l.sec}s/${MAX_SEC}s · ${l.n} beats `),
            t.progress({ value: l.sec, max: MAX_SEC }), ' ',
            t.button({ onclick: () => stop?.(l.sec >= MIN_SEC) }, l.sec >= MIN_SEC ? 'Finish & Score' : 'Cancel'))
        : t.span();
    });

  return {
    id: 'hrv-ble',
    view,
    dispose: () => { dead = true; stop?.(false); },
    command: { label: 'HRV Morning Capture', group: 'Biometrics', keywords: ['hrv', 'rmssd', 'ble'], run: start }
  };
};
