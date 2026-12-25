/**
 * @fileoverview Renders an interactive Web Mercator canvas basemap over OpenStreetMap tiles with an offline grid fallback for panning, zooming, and plotting route waypoints.
 * Calculates cumulative Haversine distance, persists planned tracks to SQLite cardio_routes, and syncs active tracks bidirectionally via cardio:track events.
 * Runs as an independently deletable, zero-import cartridge that cleans up pointer listeners, tile caches, and event subscriptions in dispose().
 */
export default ({ van, tags, toast, db, emit, on }) => {
  const { article, div, input, button, canvas, b, small } = tags, unsubs = [], domOff = [];
  const sq = (x) => x * x, hav = (a, b) => { const r = Math.PI / 180; return 12742e3 * Math.asin(Math.sqrt(sq(Math.sin((b[0] - a[0]) * r / 2)) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * sq(Math.sin((b[1] - a[1]) * r / 2)))); };
  const st = van.state({ lat: 50.1109, lon: 8.6821, z: 13, name: "Planned Route", pts: [], dist: 0 });
  const tiles = new Map(); let cvs = null, drag = null;
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_routes(id TEXT PRIMARY KEY,name TEXT,dist REAL,elev REAL,pts TEXT,scope TEXT,ts INTEGER)", [], "cardio:init");
  const ll2xy = (la, lo, z) => { const n = 2 ** z, r = la * Math.PI / 180; return [(lo + 180) / 360 * n * 256, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n * 256]; };
  const xy2ll = (x, y, z) => { const n = 2 ** z, lo = x / (256 * n) * 360 - 180, a = Math.PI - 2 * Math.PI * y / (256 * n); return [180 / Math.PI * Math.atan(.5 * (Math.exp(a) - Math.exp(-a))), lo]; };
  const draw = () => {
    if (!cvs) return;
    const ctx = cvs.getContext("2d"), W = cvs.width, H = cvs.height, { lat, lon, z, pts } = st.val, [cx, cy] = ll2xy(lat, lon, z);
    ctx.fillStyle = "#161b22"; ctx.fillRect(0, 0, W, H);
    const x0 = Math.floor((cx - W / 2) / 256), x1 = Math.floor((cx + W / 2) / 256), y0 = Math.floor((cy - H / 2) / 256), y1 = Math.floor((cy + H / 2) / 256), maxT = 2 ** z;
    for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty >= maxT) continue;
      const wx = ((tx % maxT) + maxT) % maxT, k = `${z}/${wx}/${ty}`, dx = tx * 256 - (cx - W / 2), dy = ty * 256 - (cy - H / 2);
      ctx.strokeStyle = "rgba(128,128,128,.2)"; ctx.strokeRect(dx, dy, 256, 256);
      let img = tiles.get(k);
      if (!img) { img = new Image(); img.crossOrigin = "anonymous"; img.onload = () => draw(); img.src = `https://tile.openstreetmap.org/${k}.png`; tiles.set(k, img); }
      if (img.complete && img.naturalWidth) ctx.drawImage(img, dx, dy);
    }
    if (pts.length) {
      ctx.strokeStyle = "#3b82f6"; ctx.lineWidth = 3; ctx.beginPath();
      pts.forEach((p, i) => { const [px, py] = ll2xy(p[0], p[1], z); i ? ctx.lineTo(px - cx + W / 2, py - cy + H / 2) : ctx.moveTo(px - cx + W / 2, py - cy + H / 2); });
      ctx.stroke();
    }
  };
  const totalDist = (pts) => pts.reduce((a, p, i) => i ? a + hav(pts[i - 1], p) : 0, 0);
  const saveRoute = async () => {
    const { name, pts, dist } = st.val; if (pts.length < 2) return toast("Click map to add 2+ points", "Map");
    await db.run("INSERT OR IGNORE INTO cardio_routes VALUES(?,?,?,?,?,?,?)", [crypto.randomUUID(), name || "Planned", +dist.toFixed(1), 0, JSON.stringify(pts), "planned", Date.now()], "cardio:route");
    emit("cardio:track", { name, pts }); toast(`Saved route (${(dist / 1e3).toFixed(2)} km)`, "Map");
  };
  const view = () => {
    domOff.splice(0).forEach(f => f());
    cvs = canvas({ width: 520, height: 300, style: "width:100%;height:300px;border:1px solid var(--bd);border-radius:6px;cursor:crosshair;touch-action:none" });
    const add = (el, ev, fn) => { el.addEventListener(ev, fn); domOff.push(() => el.removeEventListener(ev, fn)); };
    add(cvs, "pointerdown", e => { drag = { x: e.clientX, y: e.clientY, moved: false }; });
    add(cvs, "pointermove", e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      const [cx, cy] = ll2xy(st.val.lat, st.val.lon, st.val.z), [lat, lon] = xy2ll(cx - dx, cy - dy, st.val.z);
      drag.x = e.clientX; drag.y = e.clientY; st.val = { ...st.val, lat, lon }; draw();
    });
    add(cvs, "pointerup", e => {
      if (drag && !drag.moved) {
        const r = cvs.getBoundingClientRect(), sx = (e.clientX - r.left) * cvs.width / r.width, sy = (e.clientY - r.top) * cvs.height / r.height;
        const [cx, cy] = ll2xy(st.val.lat, st.val.lon, st.val.z), [la, lo] = xy2ll(cx + sx - cvs.width / 2, cy + sy - cvs.height / 2, st.val.z);
        const pts = [...st.val.pts, [la, lo, 0, Date.now(), 0, 0]]; st.val = { ...st.val, pts, dist: totalDist(pts) }; draw();
      }
      drag = null;
    });
    queueMicrotask(draw);
    return article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem" },
      div({ style: "display:flex;gap:.35rem;flex-wrap:wrap;align-items:center" }, b("Basemap Planner"),
        input({ value: () => st.val.name, oninput: e => { st.val = { ...st.val, name: e.target.value }; } }),
        button({ type: "button", onclick: () => { st.val = { ...st.val, z: Math.min(18, st.val.z + 1) }; draw(); } }, "+"),
        button({ type: "button", onclick: () => { st.val = { ...st.val, z: Math.max(3, st.val.z - 1) }; draw(); } }, "−"),
        button({ type: "button", onclick: () => { st.val = { ...st.val, pts: [], dist: 0 }; draw(); } }, "Clear"),
        button({ type: "button", style: "background:var(--ac);color:#fff", onclick: saveRoute }, "Save Route")),
      cvs, small(() => `${st.val.pts.length} waypoints · ${(st.val.dist / 1e3).toFixed(2)} km · Click to plot, drag to pan (grid fallback offline)`));
  };
  unsubs.push(on("cardio:track", t => { if (t?.pts?.length) { st.val = { ...st.val, name: t.name || "Track", lat: t.pts[0][0], lon: t.pts[0][1], pts: t.pts, dist: totalDist(t.pts) }; draw(); } }));
  init();
  return { id: "cardio-map", dispose() { unsubs.splice(0).forEach(u => u?.()); domOff.splice(0).forEach(f => f()); tiles.clear(); cvs = null; } };
};
