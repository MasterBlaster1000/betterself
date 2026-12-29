/**
 * @fileoverview Pure EXIF/GPS-stripping WebP encoder and deterministic 32x32 HSV food matcher.
 * Main responsibility: Transcode images via createImageBitmap/OffscreenCanvas to WebP without
 * metadata, extract 12-bin normalized HSV hue histograms, and rank canonical foods by pantry/recency.
 * Side effects: None (pure stateless; closes allocated ImageBitmap before returning).
 * Architectural context: Layer-2 std module consumed by core/kernel.js, cart/soma.js, cart/vault.js, opt/edge.js.
 * Dependencies: None (OffscreenCanvas & createImageBitmap via injected env or globalThis).
 */
export const hsvProfile = (bmp, env = globalThis) => {
  const c = new env.OffscreenCanvas(32, 32), ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0, 32, 32);
  const d = ctx.getImageData(0, 0, 32, 32).data, bins = new Float32Array(12);
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), del = max - min;
    if (max < 0.12 || del < 0.08) continue;
    let h = max === r ? ((g - b) / del) % 6 : max === g ? (b - r) / del + 2 : (r - g) / del + 4;
    if (h < 0) h += 6;
    bins[Math.min(11, (h * 2) | 0)] += del * max;
  }
  const norm = Math.hypot(...bins) || 1;
  for (let i = 0; i < 12; i++) bins[i] /= norm;
  return bins;
};

export const stripToWebp = async (blob, opt = {}, env = globalThis) => {
  const maxDim = opt.maxDim ?? 1024, q = opt.q ?? 0.82;
  const bmp = await env.createImageBitmap(blob);
  try {
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const c = new env.OffscreenCanvas(w, h);
    c.getContext('2d').drawImage(bmp, 0, 0, w, h);
    const out = await c.convertToBlob({ type: 'image/webp', quality: q });
    return { blob: out, w, h, hue: opt.withHue ? hsvProfile(bmp, env) : null };
  } finally {
    bmp.close?.();
  }
};

export const rankFoods = (hue, foods = [], pantry = {}, recent = {}, topK = 5) =>
  foods.map((f) => {
    const fv = f.hsv || [];
    let dot = 0;
    for (let i = 0; i < 12; i++) dot += (hue[i] || 0) * (fv[i] || 0);
    const boost = (pantry[f.id] > 0 ? 0.18 : 0) + Math.min(0.15, (recent[f.id] || 0) * 0.03);
    return { id: f.id, name: f.name, score: +(dot + boost).toFixed(4) };
  }).sort((a, b) => b.score - a.score).slice(0, topK);
