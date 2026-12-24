/**
 * @fileoverview Displays saved and active GPS tracks as paired SVG route map and elevation profile plots with one-click share link generation.
 * Manages SQLite cardio_routes storage, reacts to cardio:track and cardio:route updates, and persists incoming share:join community routes.
 * Runs as an air-gapped, zero-import cartridge that unsubscribes all runtime event listeners in dispose().
 */
export default ({ van, tags, toast, db, share, emit, on }) => {
  const { section, div, button, small, b } = tags, unsubs = [];
  const S = van.tags("http://www.w3.org/2000/svg"), uid = () => crypto.randomUUID(), now = () => Date.now();
  const routes = van.state([]), sel = van.state(null);
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_routes(id TEXT PRIMARY KEY,name TEXT,dist REAL,elev REAL,pts TEXT,scope TEXT,ts INTEGER)", [], "cardio:init");
  const refresh = async () => { routes.val = (await db.query("SELECT * FROM cardio_routes ORDER BY ts DESC LIMIT 40")) || []; };
  const pick = (r) => {
    try { const t = { name: r.name, pts: JSON.parse(r.pts || "[]") }; sel.val = t; emit("cardio:track", t); } catch {}
  };
  const trackView = () => {
    const t = sel.val, pts = t?.pts;
    if (!pts?.length) return small("Select a saved route or send a GPS track to map.");
    const [minLa, maxLa, minLo, maxLo, minE, maxE] = pts.reduce((a, p) => [Math.min(a[0], p[0]), Math.max(a[1], p[0]), Math.min(a[2], p[1]), Math.max(a[3], p[1]), Math.min(a[4], p[2] || 0), Math.max(a[5], p[2] || 0)], [90, -90, 180, -180, 1e9, -1e9]);
    const mapPts = pts.map(p => `${10 + ((p[1] - minLo) / ((maxLo - minLo) || 1e-4)) * 160},${90 - ((p[0] - minLa) / ((maxLa - minLa) || 1e-4)) * 80}`).join(" ");
    const elePts = pts.map((p, i) => `${10 + (i / Math.max(1, pts.length - 1)) * 160},${90 - (((p[2] || 0) - minE) / ((maxE - minE) || 1)) * 75}`).join(" ");
    return div({ style: "display:grid;grid-template-columns:1fr 1fr;gap:.5rem;border:1px solid var(--bd);background:var(--bg);padding:.5rem;border-radius:6px" },
      S.svg({ viewBox: "0 0 180 100", style: "width:100%;height:100px" }, S.polyline({ fill: "none", stroke: "var(--ac)", "stroke-width": 2, points: mapPts }), S.text({ x: 4, y: 10, fill: "currentColor", "font-size": 8 }, `Route (${pts.length} pts)`)),
      S.svg({ viewBox: "0 0 180 100", style: "width:100%;height:100px" }, S.polyline({ fill: "none", stroke: "#2ecc71", "stroke-width": 2, points: elePts }), S.text({ x: 4, y: 10, fill: "currentColor", "font-size": 8 }, `Elev ${Math.round(minE)}–${Math.round(maxE)}m`)),
      div({ style: "grid-column:1/-1" }, button({ type: "button", onclick: async () => toast(`Share link ready (${(await share.packLink({ kind: "cardio:route", name: t.name, pts: pts.slice(0, 60) })).slice(0, 24)}…)`, "Share") }, "Share Route")));
  };
  const view = () => section({ style: "display:grid;gap:.45rem" }, b("GPS Routes"),
    () => div({ style: "display:flex;gap:.3rem;flex-wrap:wrap" }, ...routes.val.map(r => button({ type: "button", onclick: () => pick(r) }, `${r.name} (${r.scope})`))),
    trackView);
  unsubs.push(
    on("db:changed", (d) => { if (d?.tag === "cardio:route") refresh(); }),
    on("cardio:track", (t) => { if (t?.pts?.length) sel.val = t; }),
    on("share:join", async (d) => { if (d?.kind === "cardio:route" && d.pts) { await db.run("INSERT OR IGNORE INTO cardio_routes VALUES(?,?,?,?,?,?,?)", [uid(), d.name || "Shared", 0, 0, JSON.stringify(d.pts), "community", now()], "cardio:route"); sel.val = d; await refresh(); } })
  );
  init().then(refresh);
  return { id: "cardio-routes", dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
