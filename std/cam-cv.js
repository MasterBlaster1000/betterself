/**
 * @fileoverview std/cam-cv.js — Pure camera pose/meal CV math, Worker source, OPFS quota guard, and cohort helpers.
 * Responsibility: 3-point atan2 Schmitt rep trigger, inline OffscreenCanvas Worker source, strict meal sanitizer, quota guard, QR payload packer, and 60s chat coalescer.
 * Side effects: None (pure functions and static Worker source string).
 * Architectural context: Pure std/ module loaded on demand by opt/edge.js.
 * Dependencies: None (zero external/std imports).
 */
export const jointAngle = (a, b, c) => {
  const ang = Math.abs((Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(a[1] - b[1], a[0] - b[0])) * 180 / Math.PI);
  return ang > 180 ? 360 - ang : ang;
};

export const stepRep = (ang, fsm = { phase: 0, reps: 0, t0: 0, tempoMs: 0 }, now = 0) => {
  if (fsm.phase === 0 && ang < 95) return { ...fsm, phase: 1, t0: now };
  if (fsm.phase === 1 && ang > 160) return { phase: 0, reps: fsm.reps + 1, t0: 0, tempoMs: fsm.t0 ? now - fsm.t0 : 0 };
  return fsm;
};

export const CV_WORKER_SRC = `
let oc, g;
self.onmessage = ({ data }) => {
  const { bmp, mode, lm } = data;
  if (!oc) { oc = new OffscreenCanvas(16, 16); g = oc.getContext('2d', { willReadFrequently: true }); }
  g.drawImage(bmp, 0, 0, 16, 16); bmp.close();
  const px = g.getImageData(0, 0, 16, 16).data;
  let lum = 0, plate = 0;
  for (let i = 0; i < px.length; i += 4) {
    const y = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    lum += y;
    const idx = i >> 2, dx = (idx % 16) - 7.5, dy = ((idx >> 4) - 7.5);
    if (dx * dx + dy * dy <= 36 && Math.abs(px[i] - px[i + 2]) + Math.abs(px[i + 1] - px[i + 2]) > 24) plate++;
  }
  const luma = lum / 256, lumaOk = luma >= 35 && luma <= 235;
  const marginOk = !lm || lm.every(([x, y]) => x >= 0.05 && x <= 0.95 && y >= 0.05 && y <= 0.95);
  self.postMessage(mode === 'meal' ? { lumaOk, platePct: +(plate / 113).toFixed(3) } : { ok: lumaOk && marginOk, luma: +luma.toFixed(1), marginOk });
};`;

export const sanitizeMealProposals = (list = []) => (Array.isArray(list) ? list : []).flatMap(x => {
  if (!x || typeof x.label !== 'string' || !x.label.trim()) return [];
  const out = {
    label: x.label.trim().slice(0, 80),
    grams: Math.max(0, Math.min(3000, +(x.grams || 0))),
    volMl: Math.max(0, Math.min(3000, +(x.volMl || 0))),
    conf: Math.max(0, Math.min(1, +(x.conf || 0)))
  };
  if (Array.isArray(x.bbox) && x.bbox.length === 4) out.bbox = x.bbox.map(v => +(+v).toFixed(3));
  return [out];
});

export const checkClipQuota = ({ usedBytes = 0, freeBytes = 0, capBytes = 150e6, floorBytes = 64e6 } = {}) => ({
  ok: usedBytes < capBytes && freeBytes >= floorBytes,
  usedPct: Math.min(100, Math.round((usedBytes / capBytes) * 100)),
  reason: usedBytes >= capBytes ? 'CAP_150MB' : freeBytes < floorBytes ? 'LOW_HEADROOM_64MB' : null
});

export const packCohortPayload = p => {
  const out = { cid: p.cid, key: p.key, role: p.role, exp: p.exp, iat: p.iat, apub: p.apub, sig: p.sig };
  if (p.role === 'admin' && p.aprv) out.aprv = p.aprv;
  return out;
};

export const coalesceBurst = (msgs = [], winMs = 6e4) => {
  if (!msgs.length) return null;
  const last = msgs[msgs.length - 1], cut = (last.ts || 0) - winMs;
  const grp = msgs.filter(m => (m.ts || 0) >= cut);
  return { count: grp.length, senders: [...new Set(grp.map(m => m.from || 'Peer'))], latest: last.ts || 0, preview: String(last.text || '').slice(0, 90) };
};
