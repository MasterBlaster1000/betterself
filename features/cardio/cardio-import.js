/**
 * @fileoverview Parses uploaded .GPX and .TCX XML files into timestamped trackpoints while computing Haversine distance, elevation gain, and duration.
 * Persists parsed tracks to SQLite cardio_routes and logs corresponding running workouts to cardio_sessions before emitting cardio:track for sibling viewers.
 * Operates as a self-contained, zero-import cartridge with no runtime dependencies on sibling modules.
 */
export default ({ tags, toast, db, emit }) => {
  const { article, div, input, b, small } = tags;
  const uid = () => crypto.randomUUID(), now = () => Date.now(), sq = (x) => x * x;
  const hav = (a, b) => { const r = Math.PI / 180; return 12742e3 * Math.asin(Math.sqrt(sq(Math.sin((b[0] - a[0]) * r / 2)) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * sq(Math.sin((b[1] - a[1]) * r / 2)))); };
  const parseXml = (txt) => {
    const pts = [], reG = /<trkpt([^>]*)>([\s\S]*?)<\/trkpt>/gi, reT = /<Trackpoint>([\s\S]*?)<\/Trackpoint>/gi;
    let m;
    while ((m = reG.exec(txt))) {
      const la = /lat="([^"]+)"/i.exec(m[1])?.[1], lo = /lon="([^"]+)"/i.exec(m[1])?.[1];
      if (la && lo) pts.push([+la, +lo, +(/<ele>([^<]+)/i.exec(m[2])?.[1] || 0), Date.parse(/<time>([^<]+)/i.exec(m[2])?.[1] || "") || now(), +(/<[^:]*:?hr>([^<]+)/i.exec(m[2])?.[1] || 0), +(/<[^:]*:?cad>([^<]+)/i.exec(m[2])?.[1] || 0)]);
    }
    if (!pts.length) while ((m = reT.exec(txt))) {
      const la = /<LatitudeDegrees>([^<]+)/i.exec(m[1])?.[1], lo = /<LongitudeDegrees>([^<]+)/i.exec(m[1])?.[1];
      if (la && lo) pts.push([+la, +lo, +(/<AltitudeMeters>([^<]+)/i.exec(m[1])?.[1] || 0), Date.parse(/<Time>([^<]+)/i.exec(m[1])?.[1] || "") || now(), +(/<HeartRateBpm>[\s\S]*?<Value>([^<]+)/i.exec(m[1])?.[1] || 0), +(/<Cadence>([^<]+)/i.exec(m[1])?.[1] || 0)]);
    }
    return pts;
  };
  const init = () => db.batch([
    ["CREATE TABLE IF NOT EXISTS cardio_routes(id TEXT PRIMARY KEY,name TEXT,dist REAL,elev REAL,pts TEXT,scope TEXT,ts INTEGER)", []],
    ["CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", []]
  ], "cardio:init");
  const onFile = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    const pts = parseXml(await f.text()); if (!pts.length) return toast("No trackpoints found", "Import");
    let dist = 0, elev = 0;
    for (let i = 1; i < pts.length; i++) { dist += hav(pts[i - 1], pts[i]); elev += Math.max(0, pts[i][2] - pts[i - 1][2]); }
    const dur = Math.max(1, ((pts.at(-1)[3] - pts[0][3]) / 6e4) || 30);
    await db.run("INSERT OR IGNORE INTO cardio_routes VALUES(?,?,?,?,?,?,?)", [uid(), f.name, +dist.toFixed(1), +elev.toFixed(1), JSON.stringify(pts), "personal", now()], "cardio:route");
    await db.run("INSERT INTO cardio_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [uid(), now(), "running", +dur.toFixed(2), +dist.toFixed(1), +elev.toFixed(1), 0, 0, 0, 0, 6, 0, "[0,0,0,0,0]", "", JSON.stringify(pts), "file_import"], "cardio:log");
    emit("cardio:track", { name: f.name, pts });
    toast(`Imported ${f.name} (${pts.length} pts)`, "Import");
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.4rem" },
    b("Import .GPX / .TCX"), div(input({ type: "file", accept: ".gpx,.tcx", onchange: onFile })), small("Saves route and logs a running session."));
  init();
  return { id: "cardio-import", dispose() {} };
};
