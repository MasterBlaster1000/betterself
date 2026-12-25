/**
 * @fileoverview Captures Tier 1 heart rate R-R intervals from BLE chest straps via native BLE APIs or the Web Bluetooth GATT Heart Rate service.
 * Persists raw beat arrays with posture and RPE metadata from `state.hrvMeta` into `hrv_logs`, emits `hrv:pair`, and registers the morning capture command.
 * Operates as a zero-import, independently deletable sibling cartridge that ensures `hrv_logs` exists and releases intervals, notifications, and GATT connections in `dispose()`.
 */
export default ({ van: { state: $ }, tags: t, toast, db, native, state, emit }) => {
  const live = $(null); let stop, dead;
  const start = async () => {
    stop?.(false); const rr = [], t0 = Date.now(); let iv, dev, ch, onV;
    const fin = async (sv = true) => {
      clearInterval(iv); ch?.removeEventListener?.('characteristicvaluechanged', onV);
      try { await ch?.stopNotifications?.(); dev?.gatt?.disconnect?.(); await native?.ble?.stopRR?.(); } catch {}
      live.val = stop = null;
      if (!sv || !rr.length || dead) return;
      const ts = Date.now(), m = state?.hrvMeta?.val || {};
      await db.run("INSERT INTO hrv_logs(id,ts,day,tier,method,metric,posture,dur,raw,rpe)VALUES(?,?,?,1,'ble','hrv_rmssd_ms',?,?,?,?)",
        [crypto.randomUUID(), ts, new Date(ts).toJSON().slice(0, 10), m.posture || 'supine', Math.round((ts - t0) / 1e3), JSON.stringify(rr), m.rpe || 5], 'hrv');
      emit('hrv:pair', 'hrv_rmssd_ms|ble');
    };
    stop = fin;
    try {
      if (native?.ble?.startRR) await native.ble.startRR(x => rr.push(x));
      else if (navigator.bluetooth) {
        dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [0x180d] }] });
        ch = await (await (await dev.gatt.connect()).getPrimaryService(0x180d)).getCharacteristic(0x2a37);
        onV = e => { const d = e.target.value, f = d.getUint8(0); if (f & 16) for (let o = 2 + (f & 1) + (f & 8 ? 2 : 0); o + 1 < d.byteLength; o += 2) rr.push(+(d.getUint16(o, true) * 1e3 / 1024).toFixed(1)); };
        ch.addEventListener('characteristicvaluechanged', onV); await ch.startNotifications();
      } else return toast('BLE strap requires native BLE or Web Bluetooth.', 'Tier 1 BLE', { variant: 'warning' });
      const upd = () => { const sec = (Date.now() - t0) / 1e3 | 0; live.val = { sec, n: rr.length }; if (sec >= 300) fin(true); };
      upd(); iv = setInterval(upd, 1e3);
    } catch (e) { fin(false); toast(e?.message || 'BLE canceled', 'Tier 1 BLE'); }
  };
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv');
  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd)' },
    t.button({ style: 'background:var(--ac)', onclick: start }, 'T1: BLE Strap (60–300s)'),
    () => { const l = live.val; return l ? t.div({ style: 'margin-top:8px;padding:8px;border:1px solid var(--ac)' }, t.strong(`BLE · ${l.sec}s/300s · ${l.n} beats `), t.progress({ value: l.sec, max: 300 }), ' ', t.button({ onclick: () => stop?.(true) }, l.sec >= 60 ? 'Finish & Score' : 'Cancel')) : t.span(); });
  return { id: 'hrv-ble', dispose: () => { dead = true; stop?.(false); }, command: { label: 'HRV Morning Capture', group: 'Biometrics', keywords: ['hrv', 'rmssd', 'ble'], run: start } };
};
