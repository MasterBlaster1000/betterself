/**
 * @fileoverview Probes rear camera torch and 30fps capabilities to perform experimental Tier 4 optical PPG peak detection and R-R interval extraction via an offscreen canvas.
 * Writes raw optical R-R traces with `state.hrvMeta` context into `hrv_logs`, emits `hrv:pair`, and disables itself if sustained frame rates drop below 24fps.
 * Runs as a standalone, air-gapped sibling cartridge that initializes `hrv_logs` and terminates camera tracks and animation frames in `dispose()`.
 */
export default ({ van: { state: $ }, tags: t, db, state, emit }) => {
  const cap = $(navigator.mediaDevices?.getUserMedia ? 'probe' : 'off'), live = $(null);
  let stop, dead; const kill = s => s.getTracks().forEach(x => x.stop());
  const runPpg = async (go = false) => {
    try {
      if (go) stop?.(false);
      const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', frameRate: 30 } });
      const tr = st.getVideoTracks()[0], g = tr?.getCapabilities?.() || {};
      if (g.torch !== true || (g.frameRate?.max || 0) < 30) { kill(st); return cap.val = 'off'; }
      cap.val = 'ready'; if (!go) return kill(st);
      await tr.applyConstraints({ advanced: [{ torch: true }] }).catch(() => {});
      const v = Object.assign(t.video(), { srcObject: st, muted: true, playsInline: true }); await v.play();
      const cx = t.canvas({ width: 32, height: 32 }).getContext('2d', { willReadFrequently: true }), rr = [], t0 = performance.now();
      let raf = 0, pR = 0, pD = 0, lp = 0, lT = t0, bad = 0, tot = 0, sec = 0;
      const fin = async (sv = true) => {
        cancelAnimationFrame(raf); kill(st); live.val = stop = null;
        if (!sv || !rr.length || dead) return;
        const ts = Date.now(), m = state?.hrvMeta?.val || {};
        await db.run("INSERT INTO hrv_logs(id,ts,day,tier,method,metric,posture,dur,raw,rpe)VALUES(?,?,?,4,'ppg_beta','hrv_rmssd_ms',?,?,?,?)",
          [crypto.randomUUID(), ts, new Date(ts).toJSON().slice(0, 10), m.posture || 'supine', sec, JSON.stringify(rr), m.rpe || 5], 'hrv');
        emit('hrv:pair', 'hrv_rmssd_ms|ppg_beta');
      };
      stop = fin;
      const tick = now => {
        if (dead) return fin(false);
        const dt = now - lT, el = (now - t0) / 1e3; lT = now; tot++; cx.drawImage(v, 0, 0, 32, 32);
        const d = cx.getImageData(0, 0, 32, 32).data; let r = 0; for (let i = 0; i < d.length; i += 4) r += d[i]; r /= 1024;
        if (r < 80 || (pR && Math.abs(r - pR) > 25) || (tot > 15 && dt > 55)) bad++;
        else { const df = r - pR; if (pD > 0 && df <= 0 && now - lp >= 300) { if (lp) rr.push(+(now - lp).toFixed(1)); lp = now; } pD = df; }
        pR = r; sec = el | 0; if (tot > 90 && tot / el < 24) { cap.val = 'off'; return fin(false); }
        live.val = { sec, n: rr.length, sqi: Math.max(0, Math.round(100 * (1 - bad / tot))) };
        raf = el >= 300 ? (fin(true), 0) : requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    } catch { cap.val = 'off'; }
  };
  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv');
  navigator.permissions?.query?.({ name: 'camera' }).then(q => q.state === 'granted' && runPpg(false)).catch(() => {});
  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd)' }, () => {
    const c = cap.val, l = live.val;
    return t.div(
      c === 'off' ? t.small('PPG unavailable (requires torch + 30fps).') : t.button({ onclick: () => runPpg(c === 'ready') }, c === 'ready' ? 'T4: Start PPG Beta' : 'T4: Enable PPG Beta'),
      c === 'ready' ? t.p(t.small('Experimental optical estimate; wider variance than chest straps.')) : '',
      l ? t.div(`${l.sec}s/300s · ${l.n}b · SQI ${l.sqi}% `, t.progress({ value: l.sec, max: 300 }), ' ', t.button({ onclick: () => stop?.(true) }, l.sec >= 60 ? 'Finish' : 'Cancel')) : '');
  });
  return { id: 'hrv-ppg', dispose: () => { dead = true; stop?.(false); } };
};
