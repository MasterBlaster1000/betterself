/**
 * @fileoverview Optional Tier 4 optical PPG cartridge (excluded from default bundle due to >50% empirical sample loss under strict SQI gates and lower retention vs. wearables/BLE straps).
 * Probes rear camera torch and 30fps capabilities, runs a live pre-timer finger-pressure and signal-quality (SQI) alignment gate before starting R-R extraction via an offscreen canvas, and disables itself if sustained frame rates drop below 24fps.
 * Writes raw optical R-R traces with `state.hrvMeta` context into `hrv_logs`, emits `hrv:pair`, and cleans up all camera tracks and animation frames in `dispose()`.
 * defaultBundle false
 * optional true
 */
export default ({ van: { state: $ }, tags: t, db, state, emit }) => {
  const cap = $(navigator.mediaDevices?.getUserMedia ? 'probe' : 'off'), live = $(null);
  const PRES = { none: 'No Contact', fps: 'Low FPS', hard: 'Too Hard', light: 'Unsteady', settling: 'Settling', good: 'Optimal' };
  let stop, ctl, dead;
  const kill = s => s?.getTracks().forEach(x => x.stop());

  const runPpg = async (go = false) => {
    try {
      if (go) stop?.(false);
      const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', frameRate: 30 } });
      if (dead) return kill(st);
      const tr = st.getVideoTracks()[0], g = tr?.getCapabilities?.() || {};
      if (g.torch !== true || (g.frameRate?.max || 0) < 30) { kill(st); return cap.val = 'off'; }
      cap.val = 'ready';
      if (!go) return kill(st);
      await tr.applyConstraints({ advanced: [{ torch: true }] }).catch(() => {});
      if (dead) return kill(st);
      const v = Object.assign(t.video(), { srcObject: st, muted: true, playsInline: true });
      await v.play();
      if (dead) { kill(st); v.srcObject = null; return; }

      const cx = t.canvas({ width: 32, height: 32 }).getContext('2d', { willReadFrequently: true });
      const rr = [], win = [], preBeats = [];
      let raf = 0, done = false, phase = 'align', t0 = 0, alignT0 = performance.now(), alignFrames = 0;
      let pR = 0, pR2 = 0, smPrev = 0, pD = 0, lp = 0, lastIbi = 0, lT = alignT0, lastUi = 0;
      let lockMs = 0, bad = 0, tot = 0, sec = 0;

      const fin = async (sv = true) => {
        if (done) return;
        done = true;
        cancelAnimationFrame(raf);
        kill(st);
        v.srcObject = null;
        live.val = stop = ctl = null;
        if (!sv || phase !== 'rec' || !rr.length || dead) return;
        const ts = Date.now(), m = state?.hrvMeta?.val || {};
        const sqi = tot ? Math.max(0, Math.round(100 * (1 - bad / tot))) : 0;
        await db.run(
          "INSERT OR IGNORE INTO hrv_logs(id,ts,day,tier,method,metric,posture,dur,sqi,raw,rpe)VALUES(?,?,?,4,'ppg_beta','hrv_rmssd_ms',?,?,?,?,?)",
          [crypto.randomUUID(), ts, new Date(ts).toJSON().slice(0, 10), m.posture || 'supine', sec, sqi, JSON.stringify(rr), m.rpe || 5],
          'hrv'
        );
        emit('hrv:pair', 'hrv_rmssd_ms|ppg_beta');
      };

      const startRec = (now = performance.now()) => {
        if (done || phase === 'rec') return;
        phase = 'rec';
        rr.length = 0;
        t0 = now;
        tot = 0;
        bad = 0;
        sec = 0;
        lp = 0;
        pD = 0;
        lastUi = 0;
      };

      const realign = (now = performance.now()) => {
        if (done) return;
        phase = 'align';
        rr.length = 0;
        win.length = 0;
        preBeats.length = 0;
        lockMs = 0;
        tot = 0;
        bad = 0;
        sec = 0;
        lp = 0;
        lastIbi = 0;
        pD = 0;
        alignT0 = now;
        alignFrames = 0;
        lastUi = 0;
      };

      stop = fin;
      ctl = { start: () => startRec(performance.now()), realign: () => realign(performance.now()) };

      const tick = now => {
        if (dead || done) return fin(false);
        const dt = Math.max(1, now - lT);
        lT = now;
        cx.drawImage(v, 0, 0, 32, 32);
        const d = cx.getImageData(0, 0, 32, 32).data;
        let r = 0, gr = 0, b = 0, sat = 0;
        for (let i = 0; i < d.length; i += 4) {
          const rv = d[i];
          r += rv; gr += d[i + 1]; b += d[i + 2];
          if (rv >= 252) sat++;
        }
        r /= 1024; gr /= 1024; b /= 1024; sat /= 1024;

        const uncovered = r < 90 || r < gr * 1.15 || r < b * 1.25;
        const spike = pR > 0 && Math.abs(r - pR) > 18;
        const slow = win.length > 15 && dt > 55;
        const clipped = sat > 0.75;

        win.push({ r, spike: spike ? 1 : 0, bad: (uncovered || spike || slow || clipped) ? 1 : 0, dt: Math.min(dt, 200) });
        if (win.length > 60) win.shift();

        let wBad = 0, wSpike = 0, wDt = 0, lo = 255, hi = 0;
        for (let i = 0; i < win.length; i++) {
          const w = win[i];
          wBad += w.bad; wSpike += w.spike; wDt += w.dt;
          if (!w.spike) { if (w.r < lo) lo = w.r; if (w.r > hi) hi = w.r; }
        }
        const ac = hi >= lo ? hi - lo : 0;
        const fps = win.length >= 15 && wDt > 0 ? Math.round(1000 * win.length / wDt) : 0;
        const winSqi = Math.max(0, Math.round(100 * (1 - wBad / win.length)));
        const spikeRate = wSpike / win.length;
        const blanched = clipped || (win.length >= 45 && !uncovered && spikeRate < 0.1 && ac < 0.22);

        const sm = pR2 ? (r + pR + pR2) / 3 : r;
        const df = smPrev ? sm - smPrev : 0;
        if (lp && now - lp > 1800) { lastIbi = 0; preBeats.length = 0; }
        if (!uncovered && !spike && !slow && !clipped) {
          if (pD > 0 && df <= 0 && now - lp >= 300) {
            if (lp) {
              const ibi = +(now - lp).toFixed(1);
              if (ibi >= 300 && ibi <= 1500) {
                const steady = !lastIbi || Math.abs(ibi - lastIbi) <= Math.max(250, lastIbi * 0.35);
                if (phase === 'rec') rr.push(ibi);
                if (steady) {
                  preBeats.push(ibi);
                  if (preBeats.length > 6) preBeats.shift();
                }
                lastIbi = ibi;
              }
            }
            lp = now;
          }
          pD = df;
        }
        pR2 = pR; pR = r; smPrev = sm;

        const bpm = preBeats.length >= 2 ? Math.round(60000 / (preBeats.reduce((a, x) => a + x, 0) / preBeats.length)) : 0;
        let pres = 'good', hint = 'Optimal pressure — steady pulse locked';
        if (uncovered) { pres = 'none'; hint = 'Cover rear lens and flash gently with fingertip'; }
        else if (fps && fps < 24) { pres = 'fps'; hint = 'Frame rate below 24fps — hold steady or close background apps'; }
        else if (blanched) { pres = 'hard'; hint = 'Press lighter — too much pressure flattens pulse'; }
        else if (spikeRate > 0.15 || ac > 25) { pres = 'light'; hint = 'Hold still — uneven finger contact or motion detected'; }
        else if (winSqi < 80 || preBeats.length < 3) { pres = 'settling'; hint = 'Good contact — hold still while locking pulse...'; }

        if (phase === 'align') {
          alignFrames++;
          const aEl = (now - alignT0) / 1e3;
          if (alignFrames > 90 && alignFrames / aEl < 24) { cap.val = 'off'; return fin(false); }
          if (pres === 'good' && winSqi >= 80 && (!fps || fps >= 24)) lockMs = Math.min(3000, lockMs + dt);
          else lockMs = Math.max(0, lockMs - dt * 2);
          if (lockMs >= 3000) startRec(now);
        } else {
          tot++;
          const el = (now - t0) / 1e3;
          if (uncovered || spike || slow || blanched) bad++;
          sec = el | 0;
          if (tot > 90 && tot / el < 24) { cap.val = 'off'; return fin(false); }
          if (el >= 300) { fin(true); return; }
        }

        if (!lastUi || now - lastUi >= 100) {
          lastUi = now;
          const recSqi = tot ? Math.max(0, Math.round(100 * (1 - bad / tot))) : winSqi;
          live.val = {
            phase, sec, n: rr.length, sqi: phase === 'rec' ? recSqi : winSqi,
            winSqi, pres, hint, bpm, fps, lock: Math.round(lockMs),
            canStart: pres === 'good' && winSqi >= 80 && lockMs >= 1500
          };
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    } catch { cap.val = 'off'; }
  };

  db.run('CREATE TABLE IF NOT EXISTS hrv_logs(id TEXT PRIMARY KEY,ts,day,tier,method,metric,posture,dur,sqi,raw,flags,val,ln,score,rpe,adv)', [], 'hrv');
  navigator.permissions?.query?.({ name: 'camera' }).then(q => !dead && q.state === 'granted' && runPpg(false)).catch(() => {});

  const view = () => t.article({ style: 'padding:10px;border:1px solid var(--bd)' }, () => {
    const c = cap.val, l = live.val;
    return t.div(
      c === 'off'
        ? t.small('PPG unavailable (requires rear torch + 30fps).')
        : !l
          ? t.button({ onclick: () => runPpg(c === 'ready') }, c === 'ready' ? 'T4: Start PPG Check' : 'T4: Enable PPG Beta')
          : '',
      !l
        ? t.p(t.small('Optional opt-in module (excluded from default bundle due to >50% rejection under strict SQI gates). Prefer a BLE chest strap or wearable when available.'))
        : '',
      l && l.phase === 'align'
        ? t.div(
            t.div(t.strong('Pre-Timer Signal Check'), ` · Pressure: ${PRES[l.pres]} · SQI ${l.sqi}%${l.bpm ? ` · ${l.bpm} bpm` : ''}${l.fps ? ` · ${l.fps}fps` : ''}`),
            t.p(t.small(l.hint)),
            t.div('SQI ', t.progress({ value: l.sqi, max: 100 }), ` Lock ${(l.lock / 1e3).toFixed(1)}s/3.0s `, t.progress({ value: l.lock, max: 3000 })),
            t.div({ style: 'margin-top:6px' },
              t.button({ disabled: !l.canStart, onclick: () => ctl?.start() }, l.canStart ? 'Start Timer Now' : 'Hold for Signal Lock...'), ' ',
              t.button({ onclick: () => stop?.(false) }, 'Cancel')
            )
          )
        : '',
      l && l.phase === 'rec'
        ? t.div(
            t.div(`${l.sec}s/300s · ${l.n}b · SQI ${l.sqi}%${l.bpm ? ` · ${l.bpm} bpm` : ''} · ${PRES[l.pres]} `, t.progress({ value: l.sec, max: 300 })),
            l.pres !== 'good' || l.sqi < 80
              ? t.p(t.small(l.pres !== 'good' ? l.hint : 'SQI below 80% gate — adjust finger pressure or re-align to avoid rejection.'))
              : '',
            t.div({ style: 'margin-top:6px' },
              l.sec >= 60 ? t.button({ onclick: () => stop?.(true) }, l.sqi < 80 ? 'Finish (Low SQI)' : 'Finish') : '',
              l.sec >= 60 ? ' ' : '',
              t.button({ onclick: () => ctl?.realign() }, 'Re-align'), ' ',
              t.button({ onclick: () => stop?.(false) }, 'Cancel')
            )
          )
        : ''
    );
  });

  return {
    id: 'hrv-ppg',
    bundle: 'optional',
    defaultBundle: false,
    optional: true,
    view,
    dispose: () => { dead = true; stop?.(false); }
  };
};
