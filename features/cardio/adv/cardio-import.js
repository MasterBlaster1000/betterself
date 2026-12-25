/**
- @fileoverview Parses uploaded .GPX and .TCX XML files into timestamped trackpoints while detecting sport modality and computing Haversine distance, elevation gain, duration, HR/watts/cadence averages, and Edwards TRIMP.
- Persists parsed tracks to SQLite cardio_routes and logs modality-accurate workouts with real track timestamps to cardio_sessions before emitting cardio:track for sibling viewers.
- Operates as a self-contained, zero-import cartridge with no runtime dependencies on sibling modules.
 */
export default ({ tags, toast, db, state, emit }) => {
  const { article, div, input, select, option, b, small } = tags;
  const MODS = ["running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  const uid = () => crypto.randomUUID(), now = () => Date.now(), sq = (x) => x * x;
  const hav = (a, b) => { const r = Math.PI / 180; return 12742e3 * Math.asin(Math.sqrt(sq(Math.sin((b[0] - a[0]) * r / 2)) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * sq(Math.sin((b[1] - a[1]) * r / 2)))); };
  let chosenMod = "auto";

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
    const pts = [], watts = [];
    let hasTime = false;
    const reG = /<trkpt([^>]*)>([\s\S]*?)<\/trkpt>/gi, reT = /<Trackpoint>([\s\S]*?)<\/Trackpoint>/gi;
    let m;
    while ((m = reG.exec(txt))) {
      const la = /lat="([^"]+)"/i.exec(m[1])?.[1], lo = /lon="([^"]+)"/i.exec(m[1])?.[1];
      if (!la || !lo) continue;
      const parsedT = Date.parse(/<time>([^<]+)/i.exec(m[2])?.[1] || "");
      if (Number.isFinite(parsedT)) hasTime = true;
      const w = +(/<[^:]*:?(?:power|watts)>([^<]+)/i.exec(m[2])?.[1] || 0);
      if (w > 0) watts.push(w);
      pts.push([+la, +lo, +(/<ele>([^<]+)/i.exec(m[2])?.[1] || 0), Number.isFinite(parsedT) ? parsedT : now(), +(/<[^:]*:?hr>([^<]+)/i.exec(m[2])?.[1] || 0), +(/<[^:]*:?cad>([^<]+)/i.exec(m[2])?.[1] || 0)]);
    }
    if (!pts.length) while ((m = reT.exec(txt))) {
      const la = /<LatitudeDegrees>([^<]+)/i.exec(m[1])?.[1], lo = /<LongitudeDegrees>([^<]+)/i.exec(m[1])?.[1];
      if (!la || !lo) continue;
      const parsedT = Date.parse(/<Time>([^<]+)/i.exec(m[1])?.[1] || "");
      if (Number.isFinite(parsedT)) hasTime = true;
      const w = +(/<[^:]*:?Watts>([^<]+)/i.exec(m[1])?.[1] || 0);
      if (w > 0) watts.push(w);
      pts.push([+la, +lo, +(/<AltitudeMeters>([^<]+)/i.exec(m[1])?.[1] || 0), Number.isFinite(parsedT) ? parsedT : now(), +(/<HeartRateBpm>[\s\S]*?<Value>([^<]+)/i.exec(m[1])?.[1] || 0), +(/<Cadence>([^<]+)/i.exec(m[1])?.[1] || 0)]);
    }
    return { pts, watts, hasTime };
  };

  const init = () => db.batch([
    ["CREATE TABLE IF NOT EXISTS cardio_routes(id TEXT PRIMARY KEY,name TEXT,dist REAL,elev REAL,pts TEXT,scope TEXT,ts INTEGER)", []],
    ["CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", []]
  ], "cardio:init");

  const onFile = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      const txt = await f.text();
      const { pts, watts, hasTime } = parseXml(txt);
      if (!pts.length) return toast("No trackpoints found", "Import");
      const mod = chosenMod === "auto" ? detectMod(txt, f.name) : chosenMod;
      let dist = 0, elev = 0, hrSum = 0, hrN = 0, maxHr = 0, cadSum = 0, cadN = 0;
      const zSec = [0, 0, 0, 0, 0];

      for (let i = 0; i < pts.length; i++) {
        const [, , el, t, hr, cad] = pts[i];
        if (i > 0) {
          dist += hav(pts[i - 1], pts[i]);
          elev += Math.max(0, el - pts[i - 1][2]);
        }
        if (hr >= 30 && hr <= 235) {
          hrSum += hr; hrN++; if (hr > maxHr) maxHr = hr;
          const z = hrZone(hr);
          if (z > 0 && i > 0 && hasTime) {
            const dt = Math.max(0, Math.min(30, (t - pts[i - 1][3]) / 1e3));
            zSec[z - 1] += dt;
          }
        }
        if (cad > 0) { cadSum += cad; cadN++; }
      }

      const startTs = hasTime ? pts[0][3] : now();
      const dur = Math.max(1, hasTime ? ((pts.at(-1)[3] - pts[0][3]) / 6e4) : 30);
      const zMin = zSec.map(s => +(s / 60).toFixed(2));
      const tr = +(zMin.reduce((a, m, i) => a + m * (i + 1), 0)).toFixed(1);
      const avgHr = hrN ? Math.round(hrSum / hrN) : 0;
      const avgCad = cadN ? Math.round(cadSum / cadN) : 0;
      const avgWatts = watts.length ? Math.round(watts.reduce((a, b) => a + b, 0) / watts.length) : 0;

      await db.run("INSERT OR IGNORE INTO cardio_routes VALUES(?,?,?,?,?,?,?)", [uid(), f.name, +dist.toFixed(1), +elev.toFixed(1), JSON.stringify(pts), "personal", startTs], "cardio:route");
      await db.run(
        "INSERT INTO cardio_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [uid(), startTs, mod, +dur.toFixed(2), +dist.toFixed(1), +elev.toFixed(1), avgHr, maxHr, avgWatts, avgCad, 6, tr, JSON.stringify(zMin), "", JSON.stringify(pts), "file_import"],
        "cardio:log"
      );
      emit("cardio:track", { name: f.name, pts });
      toast(`Imported ${f.name} as ${mod} (${pts.length} pts)`, "Import");
    } finally {
      e.target.value = "";
    }
  };

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.4rem" },
    b("Import .GPX / .TCX"),
    div({ style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center" },
      select({ onchange: e => { chosenMod = e.target.value; } },
        option({ value: "auto", selected: true }, "Sport: Auto-detect"),
        ...MODS.map(m => option({ value: m }, m))),
      input({ type: "file", accept: ".gpx,.tcx", onchange: onFile })),
    small("Detects sport, timestamp, and telemetry; saves route and workout session."));

  init();
  return { id: "cardio-import", view, dispose() {} };
};
