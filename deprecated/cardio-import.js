/**
* @fileoverview Parses uploaded .FIT binary and .GPX/.TCX XML files into timestamped trackpoints while detecting sport modality and computing Haversine distance, elevation gain, duration, HR/watts/cadence averages, and Edwards TRIMP.
* Deduplicates workouts against existing cardio_sessions (start within 60s and duration within 5%), persists parsed tracks to SQLite cardio_routes and modality-accurate workouts to cardio_sessions, and emits cardio:track plus canonical training:load for sibling modules.
* Operates as a self-contained, zero-import cartridge with no runtime dependencies on sibling modules.
 */
export default ({ tags, toast, db, state, emit }) => {
  const { article, div, input, select, option, b, small } = tags;
  const MODS = ["running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  const FIT_EPOCH_MS = 631065600000;
  const SEMI_TO_DEG = 180 / 2147483648;
  const uid = () => crypto.randomUUID(), now = () => Date.now(), sq = (x) => x * x;
  const hav = (a, b) => { const r = Math.PI / 180; return 12742e3 * Math.asin(Math.sqrt(sq(Math.sin((b[0] - a[0]) * r / 2)) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * sq(Math.sin((b[1] - a[1]) * r / 2)))); };
  let chosenMod = "auto", disposed = false;

  const mapMod = (raw = "") => {
    const s = String(raw).toLowerCase().trim();
    if (!s) return "";
    if (/cycl|bik|ride|spin|mtb|gravel|velodrome|^2$/.test(s)) return "cycling";
    if (/row|erg|scull|kayak|paddle/.test(s)) return "rowing";
    if (/swim|pool|open.?water/.test(s)) return "swimming";
    if (/ellip|cross.?train/.test(s)) return "elliptical";
    if (/hiit|interval|tabata|circuit|bootcamp/.test(s)) return "HIIT";
    if (/walk|hik|trek|stroll/.test(s)) return "walking";
    if (/run|jog|trail|marathon|track|treadmill|^1$|^9$/.test(s)) return "running";
    return "";
  };

  const mapFitSport = (sport, sub, name = "") => {
    if (sport === 1) return "running";
    if (sport === 2) return "cycling";
    if (sport === 5) return "swimming";
    if (sport === 11 || sport === 17) return "walking";
    if (sport === 15) return "rowing";
    if (sport === 62) return "HIIT";
    if (sport === 4) {
      if (sub === 1) return "running";
      if (sub === 6) return "cycling";
      if (sub === 14) return "rowing";
      if (sub === 15) return "elliptical";
      return "HIIT";
    }
    if (sport === 10) return "HIIT";
    return mapMod(name);
  };

  const detectMod = (txt, fileName = "") => {
    const tcxSport = /<Activity[^>]*\bSport="([^"]+)"/i.exec(txt)?.[1];
    const gpxType = /<trk>[\s\S]*?<type>([^<]+)<\/type>/i.exec(txt)?.[1] || /<type>([^<]+)<\/type>/i.exec(txt)?.[1];
    const trkName = /<name>([^<]+)<\/name>/i.exec(txt)?.[1];
    return mapMod(tcxSport) || mapMod(gpxType) || mapMod(trkName) || mapMod(fileName) || "running";
  };

  const hrZone = (hr) => {
    if (!hr || hr < 30) return 0;
    const { rhr = 0, mhr = 184, lthr = 0, method = "pct_max" } = state?.cardioProf?.val || {};
    const useHrr = method === "hrr" && rhr > 0 && mhr > rhr;
    const useLthr = method === "lthr" && lthr > 0;
    const [r, th] = useHrr
      ? [(hr - rhr) / (mhr - rhr), [.5, .6, .7, .8, .9]]
      : useLthr
        ? [hr / lthr, [.81, .89, .93, .99, 1.06]]
        : [hr / (mhr || 184), [.5, .6, .7, .8, .9]];
    return th.filter(t => r >= t).length;
  };

  const parseXml = (txt) => {
    const pts = [], recs = [], watts = [];
    let hasTime = false, recDistMax = 0;
    const reG = /<trkpt([^>]*)>([\s\S]*?)<\/trkpt>/gi, reT = /<Trackpoint>([\s\S]*?)<\/Trackpoint>/gi;
    let m;
    while ((m = reG.exec(txt))) {
      const la = /lat="([^"]+)"/i.exec(m[1])?.[1], lo = /lon="([^"]+)"/i.exec(m[1])?.[1];
      if (!la || !lo) continue;
      const parsedT = Date.parse(/<time>([^<]+)/i.exec(m[2])?.[1] || "");
      if (Number.isFinite(parsedT)) hasTime = true;
      const w = +(/<[^:]*:?(?:power|watts)>([^<]+)/i.exec(m[2])?.[1] || 0);
      if (w > 0) watts.push(w);
      const row = [+la, +lo, +(/<ele>([^<]+)/i.exec(m[2])?.[1] || 0), Number.isFinite(parsedT) ? parsedT : now(), +(/<[^:]*:?hr>([^<]+)/i.exec(m[2])?.[1] || 0), +(/<[^:]*:?cad>([^<]+)/i.exec(m[2])?.[1] || 0)];
      pts.push(row);
      recs.push(row);
    }
    if (!pts.length) while ((m = reT.exec(txt))) {
      const la = /<LatitudeDegrees>([^<]+)/i.exec(m[1])?.[1], lo = /<LongitudeDegrees>([^<]+)/i.exec(m[1])?.[1];
      const parsedT = Date.parse(/<Time>([^<]+)/i.exec(m[1])?.[1] || "");
      const hr = +(/<HeartRateBpm>[\s\S]*?<Value>([^<]+)/i.exec(m[1])?.[1] || 0);
      const cad = +(/<Cadence>([^<]+)/i.exec(m[1])?.[1] || 0);
      const w = +(/<[^:]*:?Watts>([^<]+)/i.exec(m[1])?.[1] || 0);
      const d = +(/<DistanceMeters>([^<]+)/i.exec(m[1])?.[1] || 0);
      if (d > recDistMax) recDistMax = d;
      if (!la && !lo && !Number.isFinite(parsedT) && !hr && !w) continue;
      if (Number.isFinite(parsedT)) hasTime = true;
      if (w > 0) watts.push(w);
      const row = [la ? +la : null, lo ? +lo : null, +(/<AltitudeMeters>([^<]+)/i.exec(m[1])?.[1] || 0), Number.isFinite(parsedT) ? parsedT : now(), hr, cad];
      if (la && lo) pts.push(row);
      recs.push(row);
    }
    return { pts, recs, watts, hasTime, recDistMax, sess: {}, detectedMod: "" };
  };

  const parseFit = (buf) => {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    const readVal = (off, sz, bt, le) => {
      const t = bt & 31;
      if (t === 0 || t === 2) { if (sz !== 1) return null; const v = u8[off]; return v === 0xFF ? null : v; }
      if (t === 1) { if (sz !== 1) return null; const v = dv.getInt8(off); return v === 0x7F ? null : v; }
      if (t === 3) { if (sz !== 2) return null; const v = dv.getInt16(off, le); return v === 0x7FFF ? null : v; }
      if (t === 4) { if (sz !== 2) return null; const v = dv.getUint16(off, le); return v === 0xFFFF ? null : v; }
      if (t === 5) { if (sz !== 4) return null; const v = dv.getInt32(off, le); return v === 0x7FFFFFFF ? null : v; }
      if (t === 6) { if (sz !== 4) return null; const v = dv.getUint32(off, le); return v === 0xFFFFFFFF ? null : v; }
      if (t === 8) { if (sz !== 4) return null; const v = dv.getFloat32(off, le); return Number.isFinite(v) ? v : null; }
      if (t === 9) { if (sz !== 8) return null; const v = dv.getFloat64(off, le); return Number.isFinite(v) ? v : null; }
      if (t === 10) { if (sz !== 1) return null; const v = u8[off]; return v === 0 ? null : v; }
      if (t === 11) { if (sz !== 2) return null; const v = dv.getUint16(off, le); return v === 0 ? null : v; }
      if (t === 12) { if (sz !== 4) return null; const v = dv.getUint32(off, le); return v === 0 ? null : v; }
      if (t === 7) {
        let s = "";
        for (let i = 0; i < sz && u8[off + i] !== 0; i++) s += String.fromCharCode(u8[off + i]);
        return s.trim() || null;
      }
      return null;
    };

    const pts = [], recs = [], watts = [], sess = {};
    let segPos = 0, validFit = false, hasTime = false, recDistMax = 0;
    let fitSport = null, fitSubSport = null, fitSportName = "";

    while (segPos + 12 <= u8.length) {
      const hSize = u8[segPos];
      if (hSize < 12 || segPos + hSize > u8.length) break;
      if (u8[segPos + 8] !== 0x2E || u8[segPos + 9] !== 0x46 || u8[segPos + 10] !== 0x49 || u8[segPos + 11] !== 0x54) break;
      validFit = true;
      const dataSize = dv.getUint32(segPos + 4, true);
      const end = Math.min(u8.length, segPos + hSize + dataSize);
      let pos = segPos + hSize, lastTs = 0;
      const defs = new Array(16);

      while (pos < end) {
        const hdr = u8[pos++];
        const isComp = (hdr & 0x80) !== 0;
        if (!isComp && (hdr & 0x40) !== 0) {
          if (pos + 5 > end) break;
          const lmt = hdr & 0x0F, hasDev = (hdr & 0x20) !== 0;
          pos++;
          const le = u8[pos++] === 0;
          const gmn = dv.getUint16(pos, le); pos += 2;
          const nf = u8[pos++];
          if (pos + nf * 3 > end) break;
          const fields = [];
          for (let i = 0; i < nf; i++) { fields.push([u8[pos], u8[pos + 1], u8[pos + 2]]); pos += 3; }
          let devBytes = 0;
          if (hasDev) {
            if (pos >= end) break;
            const nd = u8[pos++];
            if (pos + nd * 3 > end) break;
            for (let i = 0; i < nd; i++) { devBytes += u8[pos + 1]; pos += 3; }
          }
          defs[lmt] = { gmn, le, fields, devBytes };
        } else {
          const lmt = isComp ? ((hdr >> 5) & 0x03) : (hdr & 0x0F);
          const def = defs[lmt];
          if (!def) break;
          let tsSec = null;
          if (isComp) {
            const off5 = hdr & 0x1F;
            const base = (lastTs & ~0x1F) >>> 0;
            lastTs = off5 >= (lastTs & 0x1F) ? base + off5 : base + 0x20 + off5;
            tsSec = lastTs;
          }
          const gmn = def.gmn;
          const want = gmn === 20 || gmn === 18 || gmn === 12;
          const rec = want ? {} : null;
          for (let i = 0; i < def.fields.length; i++) {
            const [fNum, sz, bt] = def.fields[i];
            if (pos + sz > end) { pos = end; break; }
            if (want || fNum === 253) {
              const val = readVal(pos, sz, bt, def.le);
              if (val !== null) {
                if (fNum === 253) { lastTs = val; tsSec = val; }
                if (rec) rec[fNum] = val;
              }
            }
            pos += sz;
          }
          pos += def.devBytes;
          if (pos > end) break;

          if (gmn === 20 && rec) {
            const tMs = tsSec != null && tsSec > 0 ? FIT_EPOCH_MS + tsSec * 1000 : null;
            if (tMs != null) hasTime = true;
            const lat = rec[0] != null ? rec[0] * SEMI_TO_DEG : null;
            const lon = rec[1] != null ? rec[1] * SEMI_TO_DEG : null;
            const altRaw = rec[78] != null ? rec[78] : rec[2];
            const ele = altRaw != null ? +(altRaw / 5 - 500).toFixed(2) : 0;
            const hr = rec[3] || 0, cad = rec[4] || 0, pwr = rec[7] || 0;
            const d = rec[5] != null ? rec[5] / 100 : null;
            if (d != null && d > recDistMax) recDistMax = d;
            if (pwr > 0) watts.push(pwr);
            const validGeo = lat != null && lon != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
            const row = [validGeo ? +lat.toFixed(6) : null, validGeo ? +lon.toFixed(6) : null, ele, tMs ?? now(), hr, cad];
            if (validGeo) pts.push(row);
            if (validGeo || tMs != null || hr > 0 || pwr > 0 || d != null) recs.push(row);
          } else if (gmn === 18 && rec) {
            if (rec[5] != null) fitSport = rec[5];
            if (rec[6] != null) fitSubSport = rec[6];
            if (rec[2] != null && !sess.startTs) sess.startTs = FIT_EPOCH_MS + rec[2] * 1000;
            if (rec[7] != null) sess.elapsedSec = (sess.elapsedSec || 0) + rec[7] / 1000;
            if (rec[8] != null) sess.timerSec = (sess.timerSec || 0) + rec[8] / 1000;
            if (rec[9] != null) sess.dist = (sess.dist || 0) + rec[9] / 100;
            if (rec[22] != null) sess.elev = (sess.elev || 0) + rec[22];
            if (rec[16] != null) sess.avgHr = rec[16];
            if (rec[17] != null) sess.maxHr = Math.max(sess.maxHr || 0, rec[17]);
            if (rec[18] != null) sess.avgCad = rec[18];
            if (rec[20] != null) sess.avgWatts = rec[20];
          } else if (gmn === 12 && rec) {
            if (fitSport == null && rec[0] != null) fitSport = rec[0];
            if (fitSubSport == null && rec[1] != null) fitSubSport = rec[1];
            if (!fitSportName && typeof rec[3] === "string") fitSportName = rec[3];
          }
        }
      }
      segPos = end + 2;
    }
    return { validFit, pts, recs, watts, hasTime, recDistMax, sess, detectedMod: mapFitSport(fitSport, fitSubSport, fitSportName) };
  };

  const query = async (sql, params = []) => {
    if (typeof db.all === "function") return (await db.all(sql, params)) || [];
    if (typeof db.query === "function") return (await db.query(sql, params)) || [];
    return [];
  };

  const init = () => db.batch([
    ["CREATE TABLE IF NOT EXISTS cardio_routes(id TEXT PRIMARY KEY,name TEXT,dist REAL,elev REAL,pts TEXT,scope TEXT,ts INTEGER)", []],
    ["CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", []]
  ], "cardio:init");
  const initReady = init();

  const onFile = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      await initReady;
      const buf = await f.arrayBuffer();
      const u8 = new Uint8Array(buf);
      const ext = (f.name.split(".").pop() || "").toLowerCase();
      const isCompressed = (u8.length >= 2 && ((u8[0] === 0x1F && u8[1] === 0x8B) || (u8[0] === 0x50 && u8[1] === 0x4B))) || ext === "gz" || ext === "zip";
      if (isCompressed) return toast("Compressed archive (.gz/.zip) — unzip to .FIT, .GPX, or .TCX first", "Import");

      const isFitMagic = u8.length >= 12 && u8[8] === 0x2E && u8[9] === 0x46 && u8[10] === 0x49 && u8[11] === 0x54;
      let parsed, xmlTxt = "";
      if (ext === "fit" || isFitMagic) {
        parsed = parseFit(buf);
        if (!parsed.validFit) return toast("Unrecognized .FIT binary — export uncompressed .FIT, .GPX, or .TCX from Garmin, Wahoo, or Coros", "Import");
      } else {
        xmlTxt = new TextDecoder().decode(u8);
        if (!/<\s*(?:\?xml|gpx|TrainingCenterDatabase|trkpt|Trackpoint)/i.test(xmlTxt) && ext !== "gpx" && ext !== "tcx") {
          return toast(`Unsupported format (.${ext || "unknown"}) — upload .FIT, .GPX, or .TCX`, "Import");
        }
        parsed = parseXml(xmlTxt);
      }

      const { pts, recs, watts, hasTime, recDistMax, sess, detectedMod } = parsed;
      const samples = pts.length ? pts : recs;
      if (!samples.length && !sess.elapsedSec && !sess.timerSec) {
        return toast("No trackpoints or session telemetry found", "Import");
      }

      const mod = chosenMod === "auto"
        ? (detectedMod || (xmlTxt ? detectMod(xmlTxt, f.name) : (mapMod(f.name) || "running")))
        : chosenMod;

      let gpsDist = 0, recElev = 0, hrSum = 0, hrN = 0, maxHr = 0, cadSum = 0, cadN = 0;
      const zSec = [0, 0, 0, 0, 0];

      for (let i = 0; i < samples.length; i++) {
        const [la, lo, el, t, hr, cad] = samples[i];
        if (i > 0) {
          if (la != null && lo != null && samples[i - 1][0] != null && samples[i - 1][1] != null) {
            gpsDist += hav(samples[i - 1], samples[i]);
          }
          recElev += Math.max(0, el - samples[i - 1][2]);
        }
        if (hr >= 30 && hr <= 235) {
          hrSum += hr; hrN++; if (hr > maxHr) maxHr = hr;
          const z = hrZone(hr);
          if (z > 0 && i > 0 && hasTime) {
            const dt = Math.max(0, Math.min(30, (t - samples[i - 1][3]) / 1e3));
            zSec[z - 1] += dt;
          }
        }
        if (cad > 0) { cadSum += cad; cadN++; }
      }

      const distM = +(gpsDist > 0 ? gpsDist : (recDistMax || sess.dist || 0)).toFixed(1);
      const elevM = +(recElev > 0 ? recElev : (sess.elev || 0)).toFixed(1);
      const startTs = hasTime && samples.length ? samples[0][3] : (sess.startTs || now());
      const rawDur = hasTime && samples.length >= 2
        ? (samples.at(-1)[3] - samples[0][3]) / 6e4
        : ((sess.elapsedSec || sess.timerSec) ? (sess.elapsedSec || sess.timerSec) / 60 : 30);
      const durMin = +Math.max(1, rawDur).toFixed(2);
      const zMin = zSec.map(s => +(s / 60).toFixed(2));
      const tr = +(zMin.reduce((a, m, i) => a + m * (i + 1), 0)).toFixed(1);
      const avgHr = hrN ? Math.round(hrSum / hrN) : (sess.avgHr || 0);
      const peakHr = maxHr || sess.maxHr || 0;
      const avgCad = cadN ? Math.round(cadSum / cadN) : (sess.avgCad || 0);
      const avgWatts = watts.length ? Math.round(watts.reduce((a, b) => a + b, 0) / watts.length) : (sess.avgWatts || 0);
      const rpe = 6;
      const srpe = +(durMin * rpe).toFixed(1);
      const load = tr > 0 ? tr : srpe;

      const nearSessions = await query(
        "SELECT id,ts,dur FROM cardio_sessions WHERE ts BETWEEN ? AND ?",
        [startTs - 60000, startTs + 60000]
      );
      const dupSession = nearSessions.find(r => {
        const rDur = Number(r?.dur ?? r?.[2]) || 0;
        const maxD = Math.max(rDur, durMin);
        return maxD > 0 && Math.abs(rDur - durMin) <= maxD * 0.05;
      });

      let savedRoute = false;
      if (pts.length) {
        const nearRoutes = await query(
          "SELECT id,dist FROM cardio_routes WHERE ts BETWEEN ? AND ?",
          [startTs - 60000, startTs + 60000]
        );
        const dupRoute = nearRoutes.find(r => {
          const rDist = Number(r?.dist ?? r?.[1]) || 0;
          const maxDist = Math.max(rDist, distM, 1);
          return Math.abs(rDist - distM) <= maxDist * 0.05;
        });
        if (!dupRoute) {
          await db.run(
            "INSERT OR IGNORE INTO cardio_routes VALUES(?,?,?,?,?,?,?)",
            [uid(), f.name, distM, elevM, JSON.stringify(pts), "personal", startTs],
            "cardio:route"
          );
          savedRoute = true;
        }
        if (!disposed) emit("cardio:track", { name: f.name, pts });
      }

      if (dupSession) {
        if (!disposed) toast(`Duplicate session skipped for ${f.name}${savedRoute ? " (route saved)" : ""}`, "Import");
        return;
      }

      const sid = uid();
      await db.run(
        "INSERT OR IGNORE INTO cardio_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [sid, startTs, mod, durMin, distM, elevM, avgHr, peakHr, avgWatts, avgCad, rpe, tr, JSON.stringify(zMin), "", JSON.stringify(pts), "file_import"],
        "cardio:log"
      );
      if (disposed) return;

      emit("training:load", {
        id: sid,
        ts: startTs,
        domain: "cardio",
        mod,
        modality: mod,
        sport: mod,
        dur: durMin,
        duration: durMin,
        dist: distM,
        elev: elevM,
        avgHr,
        maxHr: peakHr,
        watts: avgWatts,
        cad: avgCad,
        rpe,
        trimp: tr,
        srpe,
        load,
        zones: zMin,
        src: "file_import",
        source: "cardio-import",
        name: f.name
      });
      toast(`Imported ${f.name} as ${mod} (${samples.length} pts)`, "Import");
    } finally {
      e.target.value = "";
    }
  };

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.4rem" },
    b("Import .FIT / .GPX / .TCX"),
    div({ style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center" },
      select({ onchange: e => { chosenMod = e.target.value; } },
        option({ value: "auto", selected: true }, "Sport: Auto-detect"),
        ...MODS.map(m => option({ value: m }, m))),
      input({ type: "file", accept: ".fit,.gpx,.tcx", onchange: onFile })),
    small("Parses Garmin/Wahoo/Coros .FIT, .GPX, and .TCX; deduplicates sessions and emits training load."));

  return { id: "cardio-import", view, dispose() { disposed = true; } };
};
