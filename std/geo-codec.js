/**
 * @fileoverview Pure Haversine track accumulator, PB window finder, and zero-dep FIT/GPX/TCX codec.
 * Main responsibility: Compute pause-safe GPS distance and jitter-filtered elevation, extract
 * sliding-window running/multi-sport PBs, and encode/decode GPX 1.1 (gpxtpx), TCX, and FIT tracks.
 * Side effects: None (pure stateless).
 * Architectural context: Layer-2 std module consumed by cart/kinetic.js and cart/soma.js.
 * Dependencies: None.
 */
const RAD = Math.PI / 180, SEMI = 180 / 2147483648;
const esc = (s) => String(s ?? '').replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);

export const haversineM = (a, b) => {
  const dLat = (b.lat - a.lat) * RAD, dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 12742000 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

export const accumTrack = (pts = [], elevMin = 2) => {
  let distM = 0, elevM = 0, prev = null, refAlt = null;
  for (const p of pts) {
    if (p.pause) { prev = null; continue; }
    if (prev) distM += haversineM(prev, p);
    if (p.alt != null) {
      if (refAlt == null) refAlt = p.alt;
      else if (Math.abs(p.alt - refAlt) >= elevMin) { if (p.alt > refAlt) elevM += p.alt - refAlt; refAlt = p.alt; }
    }
    prev = p;
  }
  return { distM: Math.round(distM), elevM: Math.round(elevM) };
};

export const bestEfforts = (pts = [], dists = [1000, 5000, 10000, 21097]) => {
  const cum = [0], out = {};
  for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + (pts[i].pause ? 0 : haversineM(pts[i - 1], pts[i]));
  for (const d of dists) {
    let best = Infinity, l = 0;
    for (let r = 1; r < pts.length; r++) {
      while (l < r && cum[r] - cum[l + 1] >= d) l++;
      if (cum[r] - cum[l] >= d) best = Math.min(best, (pts[r].ts - pts[l].ts) / 1000);
    }
    if (best < Infinity) out[d] = Math.round(best);
  }
  return out;
};

export const encodeGpx = (s) => {
  const pts = (s.pts || []).map((p) =>
    `<trkpt lat="${p.lat}" lon="${p.lon}">${p.alt != null ? `<ele>${p.alt}</ele>` : ''}<time>${new Date(p.ts).toISOString()}</time>` +
    `<extensions><gpxtpx:TrackPointExtension>${p.hr ? `<gpxtpx:hr>${p.hr}</gpxtpx:hr>` : ''}${p.cad ? `<gpxtpx:cad>${p.cad}</gpxtpx:cad>` : ''}${p.pwr ? `<gpxtpx:power>${p.pwr}</gpxtpx:power>` : ''}</gpxtpx:TrackPointExtension></extensions></trkpt>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Pocket" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><name>${esc(s.name)}</name><trkseg>${pts}</trkseg></trk></gpx>`;
};

export const encodeTcx = (s) => {
  const laps = (s.laps?.length ? s.laps : [{ start: s.ts, durS: s.dur_s, distM: s.distM, pts: s.pts || [] }]).map((l) =>
    `<Lap StartTime="${new Date(l.start).toISOString()}"><TotalTimeSeconds>${l.durS || 0}</TotalTimeSeconds><DistanceMeters>${l.distM || 0}</DistanceMeters><Track>` +
    (l.pts || []).map((p) => `<Trackpoint><Time>${new Date(p.ts).toISOString()}</Time>${p.lat != null ? `<Position><LatitudeDegrees>${p.lat}</LatitudeDegrees><LongitudeDegrees>${p.lon}</LongitudeDegrees></Position>` : ''}${p.alt != null ? `<AltitudeMeters>${p.alt}</AltitudeMeters>` : ''}${p.hr ? `<HeartRateBpm><Value>${p.hr}</Value></HeartRateBpm>` : ''}</Trackpoint>`).join('') +
    `</Track></Lap>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="${esc(s.sport || 'Running')}"><Id>${new Date(s.ts).toISOString()}</Id>${laps}</Activity></Activities></TrainingCenterDatabase>`;
};

export const decodeTrack = (data, ext = 'gpx') => {
  if (ext === 'fit') {
    const dv = new DataView(data instanceof ArrayBuffer ? data : data.buffer), pts = [], defs = {};
    let o = dv.getUint8(0), end = o + dv.getUint32(4, true);
    while (o < end) {
      const h = dv.getUint8(o++), lm = h & 15;
      if (h & 64) {
        const le = !dv.getUint8(o + 1), g = dv.getUint16(o + 2, le), nf = dv.getUint8(o + 4);
        o += 5; const fs = [];
        for (let i = 0; i < nf; i++, o += 3) fs.push([dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2)]);
        defs[lm] = { le, g, fs };
      } else if (defs[lm]) {
        const { le, g, fs } = defs[lm], rec = {};
        for (const [id, sz] of fs) {
          const v = sz === 4 ? dv.getInt32(o, le) : sz === 2 ? dv.getUint16(o, le) : dv.getUint8(o);
          if (g === 20) { if (id === 0) rec.lat = v * SEMI; else if (id === 1) rec.lon = v * SEMI; else if (id === 2) rec.alt = v / 5 - 500; else if (id === 3) rec.hr = v; else if (id === 253) rec.ts = (v + 631065600) * 1000; }
          o += sz;
        }
        if (g === 20 && rec.lat != null) pts.push(rec);
      } else break;
    }
    return pts;
  }
  const str = String(data), pts = [], tag = ext === 'tcx' ? /<Trackpoint>([\s\S]*?)<\/Trackpoint>/gi : /<trkpt\s+lat="([^"]+)"\s+lon="([^"]+)"[^>]*>([\s\S]*?)<\/trkpt>/gi;
  for (const m of str.matchAll(tag)) {
    const b = ext === 'tcx' ? m[1] : m[3], num = (r) => { const x = b.match(r); return x ? +x[1] : undefined; };
    const t = b.match(/<time>([^<]+)<\/time>/i);
    pts.push({
      lat: ext === 'tcx' ? num(/<LatitudeDegrees>([^<]+)/i) : +m[1],
      lon: ext === 'tcx' ? num(/<LongitudeDegrees>([^<]+)/i) : +m[2],
      alt: num(/<(?:ele|AltitudeMeters)>([^<]+)/i),
      hr: num(/<(?:gpxtpx:hr|Value)>([^<]+)/i),
      cad: num(/<gpxtpx:cad>([^<]+)/i), pwr: num(/<gpxtpx:power>([^<]+)/i),
      ts: t ? Date.parse(t[1]) : 0
    });
  }
  return pts;
};
