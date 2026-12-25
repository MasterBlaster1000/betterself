/**
 * @fileoverview Pure recorded-track viewer and editor over OpenStreetMap tiles with an offline grid fallback.
 * Supports pan/zoom, auto-fit framing, start/end track trimming, GPS speed-spike outlier filtering, and saving cleaned tracks back to cardio_routes and source cardio_sessions via cardio:track synchronization.
 * Runs as an independently deletable, zero-import cartridge that cleans up pointer listeners, tile caches, and event subscriptions in dispose().
 */
export default ({ van, tags, toast, db, emit, on }) => {
  const { article, div, input, label, button, canvas, b, small } = tags, unsubs = [], domOff = [];
  const sq = (x) => x * x;
  const hav = (a, b) => {
    const r = Math.PI / 180;
    return 12742e3 * Math.asin(Math.sqrt(sq(Math.sin((b[0] - a[0]) * r / 2)) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * sq(Math.sin((b[1] - a[1]) * r / 2))));
  };
  const totalDist = (pts) => pts.reduce((a, p, i) => i ? a + hav(pts[i - 1], p) : 0, 0);
  const elevGain = (pts) => pts.reduce((a, p, i) => {
    if (!i) return 0;
    const d = (+p[2] || 0) - (+pts[i - 1][2] || 0);
    return d > 1 ? a + d : a;
  }, 0);

  const st = van.state({
    lat: 50.1109, lon: 8.6821, z: 13, sid: null, name: "Recorded Track",
    origPts: [], workPts: [], trimStart: 0, trimEnd: 0, dist: 0, removedSpikes: 0
  });
  const tiles = new Map();
  let cvs = null, drag = null;

  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_routes(id TEXT PRIMARY KEY,name TEXT,dist REAL,elev REAL,pts TEXT,scope TEXT,ts INTEGER)", [], "cardio:init");
  const ll2xy = (la, lo, z) => { const n = 2 ** z, r = la * Math.PI / 180; return [(lo + 180) / 360 * n * 256, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n * 256]; };
  const xy2ll = (x, y, z) => { const n = 2 ** z, lo = x / (256 * n) * 360 - 180, a = Math.PI - 2 * Math.PI * y / (256 * n); return [180 / Math.PI * Math.atan(.5 * (Math.exp(a) - Math.exp(-a))), lo]; };

  const activeSlice = (s = st.val) => s.workPts.length ? s.workPts.slice(s.trimStart, s.trimEnd + 1) : [];

  const fitView = (pts) => {
    if (!pts.length) return { lat: st.val.lat, lon: st.val.lon, z: st.val.z };
    let minLa = 90, maxLa = -90, minLo = 180, maxLo = -180;
    for (const p of pts) {
      if (p[0] < minLa) minLa = p[0]; if (p[0] > maxLa) maxLa = p[0];
      if (p[1] < minLo) minLo = p[1]; if (p[1] > maxLo) maxLo = p[1];
    }
    const lat = (minLa + maxLa) / 2, lon = (minLo + maxLo) / 2;
    const span = Math.max(maxLa - minLa, maxLo - minLo, 0.002);
    const z = Math.max(3, Math.min(17, Math.floor(Math.log2(360 / span)) - 1));
    return { lat, lon, z };
  };

  const draw = () => {
    if (!cvs) return;
    const ctx = cvs.getContext("2d"), W = cvs.width, H = cvs.height, s = st.val;
    const { lat, lon, z, workPts, trimStart, trimEnd } = s, [cx, cy] = ll2xy(lat, lon, z);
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

    const plotLine = (pts, color, width, dash = []) => {
      if (pts.length < 2) return;
      ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash); ctx.beginPath();
      pts.forEach((p, i) => {
        const [px, py] = ll2xy(p[0], p[1], z);
        i ? ctx.lineTo(px - cx + W / 2, py - cy + H / 2) : ctx.moveTo(px - cx + W / 2, py - cy + H / 2);
      });
      ctx.stroke(); ctx.restore();
    };
    const dot = (p, color) => {
      if (!p) return;
      const [px, py] = ll2xy(p[0], p[1], z);
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(px - cx + W / 2, py - cy + H / 2, 5, 0, Math.PI * 2); ctx.fill();
    };

    if (workPts.length) {
      if (trimStart > 0) plotLine(workPts.slice(0, trimStart + 1), "rgba(148,163,184,.6)", 2, [4, 4]);
      if (trimEnd < workPts.length - 1) plotLine(workPts.slice(trimEnd), "rgba(148,163,184,.6)", 2, [4, 4]);
      const kept = workPts.slice(trimStart, trimEnd + 1);
      plotLine(kept, "#3b82f6", 3);
      dot(kept[0], "#16a34a");
      dot(kept[kept.length - 1], "#dc2626");
    }
  };

  const applyTrim = (nextStart, nextEnd) => {
    const s = st.val, maxIdx = Math.max(0, s.workPts.length - 1);
    const trimStart = Math.max(0, Math.min(nextStart, maxIdx - 1));
    const trimEnd = Math.max(trimStart + 1, Math.min(nextEnd, maxIdx));
    const kept = s.workPts.slice(trimStart, trimEnd + 1);
    st.val = { ...s, trimStart, trimEnd, dist: totalDist(kept) };
    draw();
  };

  const cleanSpikes = () => {
    const s = st.val;
    if (s.workPts.length < 3) return;
    const kept = [s.workPts[0]];
    let dropped = 0;
    for (let i = 1; i < s.workPts.length; i++) {
      const prev = kept[kept.length - 1], cur = s.workPts[i];
      const d = hav(prev, cur);
      const dt = (cur[3] && prev[3]) ? (cur[3] - prev[3]) / 1e3 : 0;
      const badSpeed = dt > 0 && (d / dt) > 25;
      const badJump = dt <= 0 && d > 250;
      if (badSpeed || badJump) dropped++;
      else kept.push(cur);
    }
    if (!dropped) return toast("No GPS outliers detected", "Track Editor");
    st.val = { ...s, workPts: kept, trimStart: 0, trimEnd: kept.length - 1, dist: totalDist(kept), removedSpikes: s.removedSpikes + dropped };
    draw();
    toast(`Removed ${dropped} GPS spike${dropped > 1 ? "s" : ""}`, "Track Editor");
  };

  const resetEdits = () => {
    const s = st.val;
    if (!s.origPts.length) return;
    st.val = { ...s, workPts: s.origPts.slice(), trimStart: 0, trimEnd: s.origPts.length - 1, dist: totalDist(s.origPts), removedSpikes: 0, ...fitView(s.origPts) };
    draw();
  };

  const saveTrack = async () => {
    const s = st.val, pts = activeSlice(s);
    if (pts.length < 2) return toast("Select a recorded track with 2+ points first", "Track Editor");
    const dist = +totalDist(pts).toFixed(1), elev = +elevGain(pts).toFixed(1);
    if (s.sid) {
      await db.run("UPDATE cardio_sessions SET track=?,dist=?,elev=? WHERE id=?", [JSON.stringify(pts), dist, elev, s.sid], "cardio:log");
    }
    await db.run("INSERT OR REPLACE INTO cardio_routes VALUES(?,?,?,?,?,?,?)", [s.sid || crypto.randomUUID(), s.name || "Recorded Track", dist, elev, JSON.stringify(pts), "recorded", Date.now()], "cardio:route");
    st.val = { ...s, origPts: pts.slice(), workPts: pts.slice(), trimStart: 0, trimEnd: pts.length - 1, dist, removedSpikes: 0 };
    emit("cardio:track", { sid: s.sid, name: s.name, pts, from: "cardio-map" });
    toast(`Saved edited track (${(dist / 1e3).toFixed(2)} km)`, "Track Editor");
  };

  const view = () => {
    domOff.splice(0).forEach(f => f());
    cvs = canvas({ width: 520, height: 300, style: "width:100%;height:300px;border:1px solid var(--bd);border-radius:6px;cursor:grab;touch-action:none" });
    const add = (el, ev, fn) => { el.addEventListener(ev, fn); domOff.push(() => el.removeEventListener(ev, fn)); };
    add(cvs, "pointerdown", e => { drag = { x: e.clientX, y: e.clientY }; cvs.style.cursor = "grabbing"; });
    add(cvs, "pointermove", e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      const [cx, cy] = ll2xy(st.val.lat, st.val.lon, st.val.z), [lat, lon] = xy2ll(cx - dx, cy - dy, st.val.z);
      drag.x = e.clientX; drag.y = e.clientY; st.val = { ...st.val, lat, lon }; draw();
    });
    const endDrag = () => { drag = null; if (cvs) cvs.style.cursor = "grab"; };
    add(cvs, "pointerup", endDrag);
    add(cvs, "pointercancel", endDrag);
    add(cvs, "pointerleave", endDrag);
    queueMicrotask(draw);

    return article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem" },
      div({ style: "display:flex;gap:.35rem;flex-wrap:wrap;align-items:center" },
        b("Recorded Track Viewer / Editor"),
        input({ value: () => st.val.name, oninput: e => { st.val = { ...st.val, name: e.target.value }; }, placeholder: "Track name" }),
        button({ type: "button", onclick: () => { st.val = { ...st.val, z: Math.min(18, st.val.z + 1) }; draw(); } }, "+"),
        button({ type: "button", onclick: () => { st.val = { ...st.val, z: Math.max(3, st.val.z - 1) }; draw(); } }, "−"),
        button({ type: "button", onclick: () => { const pts = activeSlice(); if (pts.length) { st.val = { ...st.val, ...fitView(pts) }; draw(); } } }, "Fit"),
        button({ type: "button", onclick: cleanSpikes }, "Clean Spikes"),
        button({ type: "button", onclick: resetEdits }, "Reset"),
        button({ type: "button", style: "background:var(--ac);color:#fff", onclick: saveTrack }, "Save Track")),
      cvs,
      () => {
        const s = st.val, n = s.workPts.length;
        if (n < 2) return small("Open a recorded workout or route to inspect, trim, or clean GPS spikes (drag to pan).");
        const keptCount = s.trimEnd - s.trimStart + 1;
        return div({ style: "display:grid;gap:.3rem" },
          div({ style: "display:grid;grid-template-columns:1fr 1fr;gap:.5rem" },
            label({ style: "font-size:.8rem;display:grid;gap:.15rem" },
              `Trim Start (pt ${s.trimStart + 1})`,
              input({ type: "range", min: 0, max: n - 2, value: s.trimStart, oninput: e => applyTrim(+e.target.value, s.trimEnd) })),
            label({ style: "font-size:.8rem;display:grid;gap:.15rem" },
              `Trim End (pt ${s.trimEnd + 1}/${n})`,
              input({ type: "range", min: 1, max: n - 1, value: s.trimEnd, oninput: e => applyTrim(s.trimStart, +e.target.value) }))),
          small(`${keptCount}/${s.origPts.length} pts kept · ${(s.dist / 1e3).toFixed(2)} km${s.removedSpikes ? ` · ${s.removedSpikes} spikes removed` : ""} · Drag to pan (offline grid fallback)`));
      });
  };

  unsubs.push(on("cardio:track", t => {
    if (!t?.pts?.length || t.from === "cardio-map") return;
    const pts = t.pts.slice();
    st.val = {
      ...st.val,
      sid: t.sid || null,
      name: t.name || "Recorded Track",
      origPts: pts,
      workPts: pts.slice(),
      trimStart: 0,
      trimEnd: pts.length - 1,
      dist: totalDist(pts),
      removedSpikes: 0,
      ...fitView(pts)
    };
    draw();
  }));
  init();
  return {
    id: "cardio-map",
    view,
    dispose() { unsubs.splice(0).forEach(u => u?.()); domOff.splice(0).forEach(f => f()); tiles.clear(); cvs = null; }
  };
};
