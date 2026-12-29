/**
 * @fileoverview Lazy-loaded (`defaultBundle: false`, `opt-in:pro-lab`) HRV research cartridge for optical camera PPG, interactive beat-override inspection, and 5-minute nonlinear/spectral DSP.
 *
 * - Implements Tier 4 rear-camera torch optical PPG using a `1x1` `OffscreenCanvas` GPU downsampler over `requestVideoFrameCallback`, enforcing a pre-timer finger-coverage/SQI gate, 280ms refractory peak extraction, automatic disablement if sustained frame rate drops below 24 fps, and raw R-R persistence to `daily_bio` (`rmssd:ppg`) for downstream scoring by `features/ingress.js`.
 * - Mounts an on-demand `hrv:inspect` modal sheet plotting raw R-R intervals as SVG vertices; rejected captures open in read-only diagnostic preview on `free`, while editing/saving artifact overrides requires `opt-in:pro-lab` and `WRITE_OWN` (`ctx.can(16)`).
 * - Analyzes qualifying stationary captures (`durS >= 300` and `sqi >= 95`) for the active baseline, computing SDNN, pNN50, algebraic Poincaré SD1/SD2 with a scatter ellipse SVG, DFA alpha-1 (linearly detrended boxes `n = 4..16`), and 4 Hz Hann-windowed bounded-DFT LF (`0.04–0.15 Hz`) and HF (`0.15–0.40 Hz`) spectral power with PSD plotting and ECG/respiratory-confounding disclaimers.
 * - Entitlement & RBAC: Integrates `ctx.entitle` (`opt-in:pro-lab`, `{ src: 'hrv_lab' }`) and `ctx.can` bitmask (`READ_BIO=1`, `WRITE_OWN=16`); handles `hrv:ppg`, `hrv:inspect`, `biometrics:daily`, `db:changed`, and `backup:restored`; cleans up tracks, callbacks, and sheets in `dispose()`.
 */
export const meta = {
  defaultBundle: false,
  tier: 'opt-in:pro-lab',
  entitle: 'opt-in:pro-lab',
  triggers: ['hrv:inspect', 'hrv:ppg']
};

export default function init(ctx) {
  const { van, state, db, ui, events, defer, capabilities, entitle } = ctx;
  const { tags: h, state: vState } = van;

  const PERM_READ_BIO = 1, PERM_WRITE_OWN = 16;
  const isoDay = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);
  const jParse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
  const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;

  const can = mask => ctx.can ? !!ctx.can(mask) : (state.activeRole ?? 'owner') === 'owner';
  const hasPro = () => entitle?.has ? !!entitle.has('opt-in:pro-lab') : !!capabilities?.has?.('opt-in:pro-lab');
  const gatePro = (src, fn) => entitle?.gate
    ? entitle.gate('opt-in:pro-lab', { src }, fn)
    : hasPro() ? fn() : events.emit('paywall:open', { cap: 'opt-in:pro-lab', src });

  const proOk = vState(hasPro());
  const canBio = vState(can(PERM_READ_BIO));
  const canOwn = vState(can(PERM_WRITE_OWN));

  const syncAuth = () => {
    const prevP = proOk.val, prevB = canBio.val;
    proOk.val = hasPro();
    canBio.val = can(PERM_READ_BIO);
    canOwn.val = can(PERM_WRITE_OWN);
    if ((proOk.val && !prevP) || (canBio.val && !prevB)) loadQualifying();
  };

  const calcStats = (rr, artSet) => {
    const n = rr.length, clean = [];
    let durMs = 0, sqDiff = 0, diffN = 0, nn50 = 0, prevClean = -2;
    for (let i = 0; i < n; i++) {
      durMs += rr[i];
      if (artSet.has(i)) continue;
      clean.push(rr[i]);
      if (prevClean === i - 1) {
        const d = Math.abs(rr[i] - rr[i - 1]);
        sqDiff += d * d; diffN++;
        if (d > 50) nn50++;
      }
      prevClean = i;
    }
    const sqi = n ? +(100 * clean.length / n).toFixed(1) : 0;
    const durS = +(durMs / 1e3).toFixed(1);
    const rmssd = diffN ? +Math.sqrt(sqDiff / diffN).toFixed(2) : 0;
    const ln = rmssd > 0 ? +Math.log(rmssd).toFixed(4) : null;
    const mRr = mean(clean), rhr = mRr > 0 ? +(6e4 / mRr).toFixed(1) : null;
    const sdnn = clean.length > 1 ? +Math.sqrt(clean.reduce((s, v) => s + (v - mRr) ** 2, 0) / (clean.length - 1)).toFixed(2) : 0;
    const pnn50 = diffN ? +(100 * nn50 / diffN).toFixed(1) : 0;
    const rejected = durS < 60 || sqi < 80;
    return { clean, sqi, durS, rmssd, ln, rhr, sdnn, pnn50, rejected, lowConf: !rejected && sqi < 85 };
  };

  // --- 1. GPU-DOWNSAMPLED REAR-CAMERA PPG ---
  const ppgOn = vState(false), ppgDisabled = vState(false), ppgDur = vState(60);
  const ppgStage = vState('idle'), ppgSec = vState(0), ppgFps = vState(0), ppgSqi = vState(0);
  let camStream = null, camVid = null, vfcId = 0, vfcUseRaf = false, activeSheet = null;

  const stopPpg = () => {
    if (vfcId) {
      if (vfcUseRaf) cancelAnimationFrame(vfcId);
      else camVid?.cancelVideoFrameCallback?.(vfcId);
      vfcId = 0;
    }
    camStream?.getTracks?.().forEach(t => t.stop());
    if (camVid) { camVid.srcObject = null; camVid = null; }
    camStream = null; ppgOn.val = false;
    if (ppgStage.val !== 'done' && ppgStage.val !== 'disabled') ppgStage.val = 'idle';
  };

  const startPpg = async () => {
    syncAuth();
    if (ppgDisabled.val || ppgOn.val) return;
    if (!can(PERM_WRITE_OWN)) return ui.toast('Read-only role: optical PPG disabled');
    if (!hasPro()) return gatePro('hrv_lab', startPpg);
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.OffscreenCanvas) return ui.toast('Camera PPG unsupported on this browser');
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', frameRate: { ideal: 30 } }, audio: false });
      const track = camStream.getVideoTracks()[0];
      if (track.getCapabilities?.()?.torch) await track.applyConstraints({ advanced: [{ torch: true }] }).catch(() => {});
      camVid = h.video({ muted: true, playsInline: true, autoplay: true });
      camVid.srcObject = camStream;
      await camVid.play();
    } catch {
      stopPpg(); return ui.toast('Rear camera permission denied or unavailable');
    }

    const cv = new OffscreenCanvas(1, 1), g = cv.getContext('2d', { willReadFrequently: true });
    const tsWin = [], sigWin = [], rr = [];
    let alignT0 = 0, recT0 = 0, lastPeak = 0, prev2 = 0, prev1 = 0, prevTs = 0, lowFpsTicks = 0;
    ppgOn.val = true; ppgStage.val = 'align'; ppgSec.val = 0; ppgSqi.val = 0;

    const finishPpg = async () => {
      stopPpg();
      if (!can(PERM_WRITE_OWN)) return ui.toast('Read-only role: PPG capture discarded');
      ppgStage.val = 'done';
      const metaObj = { posture: 'seated', ctx: [], ...(state.hrvMeta || {}), rr, src: 'ppg', ts: Date.now() };
      try {
        await db.exec(
          `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'hrv','rmssd:ppg',NULL,?,4)`,
          [isoDay(), JSON.stringify(metaObj)], ['daily_bio']
        );
        ui.toast(`PPG captured (${rr.length} beats) — scoring`);
      } catch (e) {
        ui.toast(e?.message || 'Unable to save PPG capture');
      }
    };

    const onFrame = (now, fMeta) => {
      if (!ppgOn.val || !camVid) return;
      const t = Number.isFinite(fMeta?.captureTime) ? fMeta.captureTime : now;
      g.drawImage(camVid, 0, 0, 1, 1);
      const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;

      tsWin.push(t);
      if (tsWin.length > 35) tsWin.shift();
      if (tsWin.length >= 25) {
        const fps = (tsWin.length - 1) * 1e3 / Math.max(1, tsWin[tsWin.length - 1] - tsWin[0]);
        ppgFps.val = Math.round(fps);
        if (fps < 24) {
          if (++lowFpsTicks >= 20) {
            ppgDisabled.val = true; ppgStage.val = 'disabled'; stopPpg();
            return ui.toast('Optical PPG disabled: camera frame rate dropped below 24 fps');
          }
        } else lowFpsTicks = 0;
      }

      sigWin.push(r);
      if (sigWin.length > 45) sigWin.shift();
      const mSig = mean(sigWin), ac = r - mSig;
      const rng = sigWin.length ? Math.max(...sigWin) - Math.min(...sigWin) : 0;
      const covered = r > 120 && r > gr * 1.3 && r > b * 1.3;
      const sigOk = covered && rng >= 1.5 && rng <= 60;
      ppgSqi.val = !covered ? 0 : sigOk ? Math.min(100, Math.round(70 + Math.min(30, rng * 3))) : 35;

      if (ppgStage.val === 'align') {
        if (sigOk) {
          if (!alignT0) alignT0 = t;
          if (t - alignT0 >= 2500) { ppgStage.val = 'record'; recT0 = t; lastPeak = 0; }
        } else alignT0 = 0;
      } else if (ppgStage.val === 'record') {
        const el = Math.floor((t - recT0) / 1e3);
        ppgSec.val = el;
        if (sigOk && prevTs > 0 && prev1 > prev2 && prev1 >= ac && prev1 > rng * 0.15 && prevTs - lastPeak >= 280) {
          if (lastPeak) {
            const dt = prevTs - lastPeak;
            if (dt >= 300 && dt <= 2000) rr.push(+dt.toFixed(1));
          }
          lastPeak = prevTs;
        }
        if (el >= ppgDur.val) return finishPpg();
      }
      prev2 = prev1; prev1 = ac; prevTs = t;
      schedule();
    };

    const schedule = () => {
      if (!ppgOn.val || !camVid) return;
      if (camVid.requestVideoFrameCallback) { vfcUseRaf = false; vfcId = camVid.requestVideoFrameCallback(onFrame); }
      else { vfcUseRaf = true; vfcId = requestAnimationFrame(t => onFrame(t)); }
    };
    schedule();
  };

  const renderPpgSheet = () => h.div({ style: 'display:grid;gap:10px' },
    h.h3({ style: 'margin:0' }, 'Optical Camera PPG (Tier 4)'),
    h.small('Place fingertip gently over rear lens & flash. Auto-disables below 24 fps.'),
    () => !canOwn.val
      ? h.small({ style: 'color:#f59e0b' }, `Read-only role (${state.activeRole || 'viewer'}): optical capture unavailable.`)
      : h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.select({ disabled: ppgOn.val, onchange: e => { ppgDur.val = +e.target.value; } },
            ...[60, 90, 120].map(s => h.option({ value: s, selected: ppgDur.val === s }, `${s}s`))
          ),
          ppgDisabled.val
            ? h.small({ style: 'color:#ef4444' }, 'Disabled (<24 fps detected)')
            : ppgOn.val
              ? h.button({ onclick: stopPpg }, 'Stop')
              : h.button({ 'data-on': 'true', onclick: () => gatePro('hrv_lab', startPpg) },
                  proOk.val ? 'Start Optical Capture' : 'Unlock Pro Lab to Capture PPG'
                )
        ),
    () => ppgOn.val ? h.div({ class: 'pk-card' },
      h.b(ppgStage.val === 'align' ? 'Hold steady — aligning finger & pulse...' : `Recording ${ppgSec.val}s / ${ppgDur.val}s`),
      h.div(h.small(`${ppgFps.val} fps · Signal SQI ${ppgSqi.val}%`))
    ) : h.span()
  );

  const openPpgSheet = () => {
    syncAuth();
    if (!can(PERM_WRITE_OWN)) return ui.toast('Read-only role: optical PPG disabled');
    gatePro('hrv_lab', () => {
      activeSheet?.close();
      const ref = ui.sheet(renderPpgSheet(), {
        onClose: () => { stopPpg(); if (activeSheet === ref) activeSheet = null; }
      });
      activeSheet = ref;
    });
  };

  // --- 2. INTERACTIVE BEAT-OVERRIDE INSPECTOR (hrv:inspect SHEET) ---
  const openInspector = async ({ day, key } = {}) => {
    syncAuth();
    if (!can(PERM_READ_BIO)) return ui.toast('Access restricted: current role cannot read biometrics');
    if (!day || !key) return;
    const [row] = await db.query(`SELECT day,key,meta,prio FROM daily_bio WHERE day=? AND kind='hrv' AND key=?`, [day, key]).catch(() => []);
    if (!row) return ui.toast('No raw HRV trace found');
    const m = jParse(row.meta, {}), rr = m.rr || [];
    if (!rr.length) return ui.toast('Capture has no raw R-R intervals');

    const art = vState(new Set(m.artifacts || []));
    const canEdit = () => proOk.val && canOwn.val;

    const svgHost = h.div({
      onclick: e => {
        const idx = e.target?.closest?.('[data-idx]')?.getAttribute('data-idx');
        if (idx == null) return;
        syncAuth();
        if (!canOwn.val) return ui.toast('Read-only role: cannot edit beats');
        if (!proOk.val) return gatePro('hrv_lab', () => { syncAuth(); });
        const next = new Set(art.val), k = +idx;
        next.has(k) ? next.delete(k) : next.add(k);
        art.val = next;
      }
    });

    const saveOverride = () => {
      syncAuth();
      if (!can(PERM_WRITE_OWN)) return ui.toast('Read-only role: cannot save beat overrides');
      gatePro('hrv_lab', async () => {
        const s = calcStats(rr, art.val);
        const nextMeta = {
          ...m, rr,
          artifacts: [...art.val].sort((a, b) => a - b),
          sqi: s.sqi, durS: s.durS, rmssd: s.rmssd, ln: s.ln, rhr: s.rhr,
          rejected: s.rejected, lowConf: s.lowConf, manualOverride: true
        };
        delete nextMeta.nonlinear; delete nextMeta.spectral;
        try {
          await db.exec(
            `INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'hrv',?,?,?,?)`,
            [day, key, s.rejected ? null : s.ln, JSON.stringify(nextMeta), row.prio ?? 2], ['daily_bio']
          );
          if (s.sqi >= 80 && s.durS >= 60) events.emit('biometrics:daily', { day, kind: 'hrv', key, ...s });
          activeSheet?.close();
          ui.toast(`Overrides saved (SQI ${s.sqi}%, RMSSD ${s.rmssd}ms)`);
        } catch (e) {
          ui.toast(e?.message || 'Unable to save overrides');
        }
      });
    };

    activeSheet?.close();
    const ref = ui.sheet(h.div({ style: 'display:grid;gap:10px' },
      h.h3({ style: 'margin:0' }, `Inspect Signal · ${day} (${key})`),
      () => h.small(!canOwn.val
        ? `Read-only role (${state.activeRole || 'viewer'}): artifact inspection only (red = excluded).`
        : !proOk.val
          ? 'Read-only preview — unlock Pro Lab to toggle and save beat overrides (red = excluded).'
          : 'Tap beat vertices to toggle artifact flags (red = excluded).'
      ),
      () => {
        const s = calcStats(rr, art.val);
        const editable = canEdit();
        const mn = Math.min(...rr) - 40, mx = Math.max(...rr) + 40;
        const xOf = i => (4 + i / Math.max(1, rr.length - 1) * 92).toFixed(1);
        const yOf = v => (46 - (v - mn) / (mx - mn || 1) * 40).toFixed(1);
        const poly = rr.map((v, i) => `${xOf(i)},${yOf(v)}`).join(' ');
        const dots = rr.map((v, i) => `<circle data-idx="${i}" cx="${xOf(i)}" cy="${yOf(v)}" r="2.2" fill="${art.val.has(i) ? '#ef4444' : '#2563eb'}" style="cursor:${editable ? 'pointer' : 'default'}"/>`).join('');
        ui.slotSvg(svgHost, `<svg viewBox="0 0 100 50" style="width:100%;height:150px;border:1px solid #8883;border-radius:8px"><polyline fill="none" stroke="#94a3b8" stroke-width="0.9" vector-effect="non-scaling-stroke" points="${poly}"/>${dots}</svg>`);
        const reasons = [];
        if (s.durS < 60) reasons.push(`duration ${s.durS}s < 60s`);
        if (s.sqi < 80) reasons.push(`SQI ${s.sqi}% < 80%`);
        return h.div({ style: 'display:grid;gap:6px' },
          h.div({ class: 'pk-card' },
            h.b(`SQI ${s.sqi}% · RMSSD ${s.rmssd}ms · RHR ${s.rhr ?? '—'}`),
            s.rejected
              ? h.small({ style: 'color:#ef4444' }, ` (Rejected: ${reasons.join(', ')})`)
              : s.lowConf
                ? h.small({ style: 'color:#f59e0b' }, ' (Low confidence: 80–85% SQI)')
                : h.small({ style: 'color:#10b981' }, ' (Passing)')
          ),
          svgHost
        );
      },
      h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
        () => h.button({
          'data-on': canOwn.val ? 'true' : undefined,
          disabled: !canOwn.val,
          onclick: saveOverride
        }, !canOwn.val ? 'Read-Only Role' : proOk.val ? 'Save Beat Overrides' : 'Unlock Pro Lab to Save'),
        () => h.button({
          disabled: !canEdit(),
          onclick: () => { if (canEdit()) art.val = new Set(); }
        }, 'Clear All Flags')
      )
    ), { onClose: () => { if (activeSheet === ref) activeSheet = null; } });
    activeSheet = ref;
  };

  // --- 3. 5-MINUTE NONLINEAR & BOUNDED-DFT SPECTRAL LAB ---
  const qualRows = vState([]), selIdx = vState(0);

  const dfaAlpha1 = clean => {
    const N = clean.length;
    if (N < 64) return null;
    const m = mean(clean), Y = new Float64Array(N);
    let acc = 0;
    for (let i = 0; i < N; i++) { acc += clean[i] - m; Y[i] = acc; }
    const lx = [], ly = [];
    for (let n = 4; n <= 16; n++) {
      const M = Math.floor(N / n); if (M < 2) continue;
      const mx = (n - 1) / 2, sxx = n * (n * n - 1) / 12;
      let ss = 0;
      for (let b = 0; b < M; b++) {
        const o = b * n;
        let my = 0, sxy = 0;
        for (let i = 0; i < n; i++) my += Y[o + i];
        my /= n;
        for (let i = 0; i < n; i++) sxy += (i - mx) * (Y[o + i] - my);
        const sl = sxy / sxx;
        for (let i = 0; i < n; i++) { const r = Y[o + i] - (my + sl * (i - mx)); ss += r * r; }
      }
      const fn = Math.sqrt(ss / (M * n));
      if (fn > 0) { lx.push(Math.log(n)); ly.push(Math.log(fn)); }
    }
    const mlX = mean(lx), mlY = mean(ly);
    let num = 0, den = 0;
    for (let i = 0; i < lx.length; i++) { num += (lx[i] - mlX) * (ly[i] - mlY); den += (lx[i] - mlX) ** 2; }
    return den > 0 ? +(num / den).toFixed(3) : null;
  };

  const boundedPsd = clean => {
    const fs = 4, t = new Float64Array(clean.length);
    for (let i = 1; i < clean.length; i++) t[i] = t[i - 1] + clean[i - 1] / 1e3;
    const tot = t[t.length - 1], K = Math.floor(tot * fs);
    if (K < 120) return { lf: 0, hf: 0, bins: [] };
    const x = new Float64Array(K);
    for (let i = 0, j = 0; i < K; i++) {
      const ti = i / fs;
      while (j + 1 < t.length - 1 && t[j + 1] < ti) j++;
      const dt = t[j + 1] - t[j], u = dt > 0 ? (ti - t[j]) / dt : 0;
      x[i] = clean[j] + u * (clean[j + 1] - clean[j]);
    }
    const mx = mean(x); let wNorm = 0;
    for (let i = 0; i < K; i++) { const w = 0.5 * (1 - Math.cos(2 * Math.PI * i / (K - 1))); x[i] = (x[i] - mx) * w; wNorm += w * w; }
    const df = fs / K, k0 = Math.max(1, Math.floor(0.04 / df)), k1 = Math.min((K >> 1) - 1, Math.ceil(0.40 / df));
    const bins = []; let lf = 0, hf = 0;
    for (let k = k0; k <= k1; k++) {
      let re = 0, im = 0, ang = -2 * Math.PI * k / K;
      for (let i = 0; i < K; i++) { const a = ang * i; re += x[i] * Math.cos(a); im += x[i] * Math.sin(a); }
      const f = k * df, psd = 2 * (re * re + im * im) / (fs * wNorm);
      bins.push([f, psd]);
      if (f >= 0.04 && f < 0.15) lf += psd * df;
      else if (f >= 0.15 && f <= 0.40) hf += psd * df;
    }
    return { lf: Math.round(lf), hf: Math.round(hf), bins };
  };

  const analyzeRow = row => {
    const m = row.meta, st = calcStats(m.rr || [], new Set(m.artifacts || []));
    const sd1 = +(st.rmssd / Math.SQRT2).toFixed(2);
    const sd2 = +Math.sqrt(Math.max(0, 2 * st.sdnn ** 2 - sd1 ** 2)).toFixed(2);
    return { ...st, sd1, sd2, alpha1: dfaAlpha1(st.clean), spec: boundedPsd(st.clean) };
  };

  const loadQualifying = async () => {
    if (!can(PERM_READ_BIO)) { qualRows.val = []; return; }
    const rows = await db.query(
      `SELECT day,key,meta FROM daily_bio WHERE kind='hrv' AND COALESCE(json_extract(meta,'$.durS'),0)>=300 AND COALESCE(json_extract(meta,'$.sqi'),0)>=95 ORDER BY day DESC LIMIT 90`
    ).catch(() => []);
    const activeK = state.hrvReadiness?.key;
    const parsed = rows.map(r => ({ ...r, meta: jParse(r.meta, {}) }))
      .filter(r => r.meta.rr?.length >= 180 && (r.meta.durS || 0) >= 300 && (r.meta.sqi || 0) >= 95);
    const matched = activeK ? parsed.filter(r => r.key === activeK) : parsed;
    qualRows.val = matched.length ? matched : parsed;
    if (selIdx.val >= qualRows.val.length) selIdx.val = 0;
  };

  const renderLab = () => {
    const poincHost = h.div(), psdHost = h.div();
    return h.div({ style: 'display:grid;gap:12px' },
      () => {
        if (!canBio.val) {
          return h.div({ class: 'pk-card' },
            h.b('HRV Lab Restricted'),
            h.div(h.small(`Current role (${state.activeRole || 'viewer'}) does not have biometric read access.`))
          );
        }
        if (!proOk.val) {
          const nReady = qualRows.val.length;
          return h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
            h.b('Pro Lab · 5-Min Nonlinear & Spectral HRV'),
            h.small('Unlock Rear-Camera Optical PPG, editable beat-override saving, Poincaré SD1/SD2 geometry, DFA α1, and 4 Hz bounded-DFT LF/HF spectral power.'),
            nReady ? h.small({ style: 'color:#10b981' }, `${nReady} qualifying 5-min capture${nReady === 1 ? '' : 's'} (>=300s, >=95% SQI) ready to analyze.`) : h.span(),
            canOwn.val
              ? h.button({ 'data-on': 'true', onclick: () => gatePro('hrv_lab', () => { syncAuth(); loadQualifying(); }) }, 'Unlock Pro Lab')
              : h.small('Requires owner Pro Lab entitlement.')
          );
        }
        const row = qualRows.val[selIdx.val];
        const header = h.div({ class: 'pk-card', style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
          h.b({ style: 'margin-right:auto' }, '5-Min Nonlinear & Spectral Lab'),
          canOwn.val ? h.button({ onclick: openPpgSheet }, 'Optical PPG') : h.small('Read-only'),
          qualRows.val.length ? h.select({ onchange: e => { selIdx.val = +e.target.value; } },
            ...qualRows.val.map((r, i) =>
              h.option({ value: i, selected: selIdx.val === i }, `${r.day} · ${r.key} (${Math.round(r.meta.durS)}s, ${r.meta.sqi}%)`)
            )
          ) : h.span()
        );
        if (!row) {
          return h.div({ style: 'display:grid;gap:12px' },
            header,
            h.div({ class: 'pk-card' }, 'No qualifying captures yet. Requires stationary >=300s raw R-R recording with >=95% SQI.')
          );
        }
        const a = analyzeRow(row), cl = a.clean, mRr = mean(cl);
        const mn = Math.min(...cl) - 30, mx = Math.max(...cl) + 30, span = mx - mn || 1;
        const pX = v => +(6 + (v - mn) / span * 88).toFixed(1), pY = v => +(94 - (v - mn) / span * 88).toFixed(1);
        const cx = pX(mRr), cy = pY(mRr), rx = Math.max(1, a.sd2 / span * 88).toFixed(1), ry = Math.max(1, a.sd1 / span * 88).toFixed(1);
        const pts = cl.slice(0, -1).map((v, i) => `<circle cx="${pX(v)}" cy="${pY(cl[i + 1])}" r="0.9" fill="#2563eb99"/>`).join('');
        ui.slotSvg(poincHost, `<svg viewBox="0 0 100 100" style="width:100%;max-width:240px;height:200px;border:1px solid #8883;border-radius:8px;display:block;margin:0 auto"><line x1="6" y1="94" x2="94" y2="6" stroke="#8884" stroke-dasharray="2"/>${pts}<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" transform="rotate(-45 ${cx} ${cy})" fill="none" stroke="#10b981" stroke-width="1.3"/></svg>`);

        const bins = a.spec.bins, maxP = Math.max(1, ...bins.map(b => b[1]));
        const psdPts = bins.map(([f, p]) => `${(4 + (f - 0.04) / 0.36 * 92).toFixed(1)},${(44 - p / maxP * 38).toFixed(1)}`).join(' ');
        const x15 = (4 + (0.15 - 0.04) / 0.36 * 92).toFixed(1);
        ui.slotSvg(psdHost, `<svg viewBox="0 0 100 48" style="width:100%;height:126px;border:1px solid #8883;border-radius:8px"><rect x="4" y="4" width="${(+x15 - 4).toFixed(1)}" height="40" fill="#f59e0b1a"/><rect x="${x15}" y="4" width="${(96 - +x15).toFixed(1)}" height="40" fill="#2563eb1a"/><polyline fill="none" stroke="#2563eb" stroke-width="1.4" vector-effect="non-scaling-stroke" points="${psdPts}"/><text x="6" y="12" font-size="4.5" fill="currentColor">LF 0.04-0.15 Hz</text><text x="${+x15 + 2}" y="12" font-size="4.5" fill="currentColor">HF 0.15-0.40 Hz</text></svg>`);

        return h.div({ style: 'display:grid;gap:12px' },
          header,
          h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
            h.b('Time-Domain & Nonlinear Metrics'),
            h.div({ style: 'display:grid;grid-template-columns:repeat(3,1fr);gap:6px;font-size:13px' },
              h.div(h.small('SDNN'), h.div(h.b(`${a.sdnn} ms`))),
              h.div(h.small('pNN50'), h.div(h.b(`${a.pnn50}%`))),
              h.div(h.small('DFA α1'), h.div(h.b(a.alpha1 ?? '—'))),
              h.div(h.small('Poincaré SD1'), h.div(h.b(`${a.sd1} ms`))),
              h.div(h.small('Poincaré SD2'), h.div(h.b(`${a.sd2} ms`))),
              h.div(h.small('SD2 / SD1'), h.div(h.b(a.sd1 ? (a.sd2 / a.sd1).toFixed(2) : '—')))
            ),
            poincHost,
            h.small('Research disclaimer: DFA α1 and Poincaré geometry require stationary ECG-grade chest-strap R-R recordings and are informational research metrics, not diagnostic tools.')
          ),
          h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
            h.b(`Bounded-DFT Spectral Power (4 Hz Hann) · LF ${a.spec.lf} ms² · HF ${a.spec.hf} ms²`),
            psdHost,
            h.small('Respiratory-confounding warning: Slow breathing (<9 breaths/min) shifts vagal power into the LF band (0.04–0.15 Hz); interpret LF/HF descriptors alongside breathing rate.')
          )
        );
      }
    );
  };

  events.on('hrv:inspect', openInspector);
  events.on('hrv:ppg', openPpgSheet);
  events.on('biometrics:daily', loadQualifying);
  events.on('hrv:baseline-updated', loadQualifying);
  events.on('backup:restored', () => { syncAuth(); loadQualifying(); });
  events.on('db:changed', tags => {
    if (tags.includes('*') || tags.includes('vault_items')) syncAuth();
    if (tags.includes('*') || tags.includes('daily_bio')) loadQualifying();
  });

  const dispose = () => { stopPpg(); activeSheet?.close(); activeSheet = null; };
  defer(dispose);
  syncAuth();
  loadQualifying();

  return {
    facets: [
      { kind: 'tab', id: 'hrv-lab', pillar: 'Recovery', title: 'HRV Lab', tier: 'opt-in:pro-lab', entitle: 'opt-in:pro-lab', render: renderLab },
      { kind: 'action', id: 'hrv-ppg-act', title: 'Optical PPG', tier: 'opt-in:pro-lab', entitle: 'opt-in:pro-lab', render: renderPpgSheet }
    ],
    dispose
  };
}
