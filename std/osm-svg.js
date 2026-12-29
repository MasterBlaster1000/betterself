/**
 * @fileoverview std/osm-svg.js — Web Mercator OSM slippy-tile math, pure track editing, and paired route/elevation SVG path generation.
 * Responsibility: Project GPS coordinates to/from OSM tiles, compute edit transforms, and emit SVG geometry/metrics.
 * Side effects: None (pure stateless transforms).
 * Architectural context: Pure std/ micro-module dynamically loaded by cart/kinetic.js.
 * Dependencies: None.
 */
const R = 6371000, PI = Math.PI, RAD = PI / 180, clampLat = v => Math.max(-85.0511, Math.min(85.0511, v));

export const llToXY = (lat, lon, z) => {
  const n = 2 ** z, r = clampLat(lat) * RAD;
  return [(lon + 180) / 360 * n, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / PI) / 2 * n];
};

export const xyToLl = (x, y, z) => {
  const n = 2 ** z;
  return [Math.atan(Math.sinh(PI * (1 - 2 * y / n))) / RAD, x / n * 360 - 180];
};

export const haversineM = (a, b) => {
  const dLat = (b.lat - a.lat) * RAD, dLon = (b.lon - a.lon) * RAD;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
};

export const viewportTiles = (pts, w = 320, h = 240, pad = 20, tpl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png') => {
  if (!pts?.length) return { z: 13, tiles: [], proj: () => [w / 2, h / 2], unproj: () => [0, 0] };
  let minLa = 90, maxLa = -90, minLo = 180, maxLo = -180;
  for (const p of pts) {
    if (p.lat < minLa) minLa = p.lat; if (p.lat > maxLa) maxLa = p.lat;
    if (p.lon < minLo) minLo = p.lon; if (p.lon > maxLo) maxLo = p.lon;
  }
  let z = 17;
  for (; z > 1; z--) {
    const [x1, y1] = llToXY(maxLa, minLo, z), [x2, y2] = llToXY(minLa, maxLo, z);
    if ((x2 - x1) * 256 <= w - pad * 2 && (y2 - y1) * 256 <= h - pad * 2) break;
  }
  const [cx, cy] = llToXY((minLa + maxLa) / 2, (minLo + maxLo) / 2, z);
  const ox = cx * 256 - w / 2, oy = cy * 256 - h / 2, maxT = 2 ** z;
  const tiles = [];
  for (let tx = Math.floor(ox / 256); tx <= Math.floor((ox + w) / 256); tx++)
    for (let ty = Math.floor(oy / 256); ty <= Math.floor((oy + h) / 256); ty++)
      if (ty >= 0 && ty < maxT) {
        const wx = ((tx % maxT) + maxT) % maxT;
        tiles.push({ z, x: wx, y: ty, dx: tx * 256 - ox, dy: ty * 256 - oy, url: tpl.replace('{z}', z).replace('{x}', wx).replace('{y}', ty) });
      }
  return {
    z, tiles,
    proj: (la, lo) => { const [x, y] = llToXY(la, lo, z); return [x * 256 - ox, y * 256 - oy]; },
    unproj: (px, py) => xyToLl((px + ox) / 256, (py + oy) / 256, z)
  };
};

const dp = (pts, eps) => {
  if (pts.length <= 2) return pts;
  const a = pts[0], b = pts[pts.length - 1], dx = b.lon - a.lon, dy = b.lat - a.lat, den = Math.hypot(dx, dy) || 1;
  let maxD = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs(dy * pts[i].lon - dx * pts[i].lat + b.lon * a.lat - b.lat * a.lon) / den;
    if (d > maxD) { maxD = d; idx = i; }
  }
  return maxD > eps ? [...dp(pts.slice(0, idx + 1), eps).slice(0, -1), ...dp(pts.slice(idx), eps)] : [a, b];
};

export const editTrack = (pts, op) => {
  const out = pts.slice();
  if (op.type === 'move' && out[op.i]) out[op.i] = { ...out[op.i], lat: clampLat(op.lat), lon: op.lon };
  else if (op.type === 'ins') out.splice(op.i, 0, { lat: clampLat(op.lat), lon: op.lon, ele: op.ele ?? 0 });
  else if (op.type === 'del' && out.length > 2) out.splice(op.i, 1);
  else if (op.type === 'trim') return out.slice(Math.max(0, op.a), Math.min(out.length, op.b + 1));
  else if (op.type === 'dp') return dp(out, op.eps ?? 1e-4);
  return out;
};

export const routeSvg = (pts, w = 320, h = 140, pad = 8) => {
  if (!pts?.length) return { path: '', elevPath: '', elevArea: '', minE: 0, maxE: 0, gain: 0, distM: 0, viewBox: `0 0 ${w} ${h}` };
  const vp = viewportTiles(pts, w, h, pad);
  let distM = 0, gain = 0, minE = Infinity, maxE = -Infinity;
  const dists = [0], rp = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], e = p.ele ?? 0, [x, y] = vp.proj(p.lat, p.lon);
    rp.push(`${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`);
    if (e < minE) minE = e; if (e > maxE) maxE = e;
    if (i) {
      distM += haversineM(pts[i - 1], p);
      dists.push(distM);
      const de = e - (pts[i - 1].ele ?? 0);
      if (de >= 2) gain += de;
    }
  }
  const dSpan = distM || 1, eSpan = (maxE - minE) || 1;
  const ep = pts.map((p, i) => {
    const x = pad + (dists[i] / dSpan) * (w - pad * 2);
    const y = h - pad - (((p.ele ?? 0) - minE) / eSpan) * (h - pad * 2);
    return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join('');
  return {
    path: rp.join(''), elevPath: ep,
    elevArea: `${ep}L${(w - pad).toFixed(1)},${(h - pad).toFixed(1)}L${pad},${(h - pad).toFixed(1)}Z`,
    minE: Math.round(minE), maxE: Math.round(maxE), gain: Math.round(gain), distM: Math.round(distM), viewBox: `0 0 ${w} ${h}`
  };
};
