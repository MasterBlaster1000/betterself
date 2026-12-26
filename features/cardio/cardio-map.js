/**
- @fileoverview On-demand recorded-track viewer and editor sheet over OpenStreetMap tiles with an offline grid fallback.
- Mounts inside a modal sheet when triggered via cardio:track ("Inspect / Edit Track" on a session or route) without adding a top-level dock entry.
- Supports pan/zoom, auto-fit framing, start/end track trimming, GPS speed-spike outlier filtering, idempotent persistence to cardio_routes and cardio_sessions, and re-emitting cardio:log so cardio-pbs.js immediately recalculates verified PRs.
- Runs as an independently deletable, zero-import cartridge that cleans up sheet DOM, pointer/keyboard listeners, tile caches, and event subscriptions in dispose().
 */
export default ({ van, tags, toast, db, emit, on }) => {
  const { article, div, span, input, label, button, canvas, b, small } = tags, unsubs = [], domOff = [];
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
  const parsePts = (raw) => {
    if (Array.isArray(raw)) return raw;
    if (typeof raw === "string") { try { const p = JSON.parse(raw); return Array.isArray(p) ? p : []; } catch { return []; } }
    return [];
  };

  const st = van.state({
    lat: 50.1109, lon: 8.6821, z: 13, sid: null, rid: null, name: "Recorded Track",
    origPts: [], workPts: [], trimStart: 0, trimEnd: 0, dist: 0, removedSpikes: 0
  });
  const tiles = new Map();
  let sheetEl = null, cvs = null, drag = null, startRng = null, endRng = null;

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

  const syncRanges = () => {
    if (!startRng || !endRng) return;
    const s = st.val, n = s.workPts.length, disabled = n <= 2;
    startRng.min = "0";
    startRng.max = String(Math.max(0, n - 2));
    startRng.value = String(s.trimStart);
    startRng.disabled = disabled;
    endRng.min = String(n > 1 ? 1 : 0);
    endRng.max = String(Math.max(0, n - 1));
    endRng.value = String(s.trimEnd);
    endRng.disabled = disabled;
  };

  const draw = () => {
    if (!cvs || !sheetEl) return;
    const ctx = cvs.getContext("2d"), W = cvs.width, H = cvs.height, s = st.val;
    const { lat, lon, z, workPts, trimStart, trimEnd } = s, [cx, cy] = ll2xy(lat, lon, z);
    ctx.fillStyle = "#161b22"; ctx.fillRect(0, 0, W, H);
    const x0 = Math.floor((cx - W / 2) / 256), x1 = Math.floor((cx + W / 2) / 256), y0 = Math.floor((cy - H / 2) / 256), y1 = Math.floor((cy + H / 2) / 256), maxT = 2 ** z;
    for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty >= maxT) continue;
      const wx = ((tx % maxT) + maxT) % maxT, k = `${z}/${wx}/${ty}`, dx = tx * 256 - (cx - W / 2), dy = ty * 256 - (cy - H / 2);
      ctx.strokeStyle = "rgba(128,128,128,.2)"; ctx.strokeRect(dx, dy, 256, 256);
      let img = tiles.get(k);
      if (!img) {
        img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => { if (cvs && sheetEl) draw(); };
        img.src = `https://tile.openstreetmap.org/${k}.png`;
        tiles.set(k, img);
      }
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
    if (maxIdx < 1) return;
    const trimStart = Math.max(0, Math.min(nextStart, maxIdx - 1));
    const trimEnd = Math.max(trimStart + 1, Math.min(nextEnd, maxIdx));
    const kept = s.workPts.slice(trimStart, trimEnd + 1);
    st.val = { ...s, trimStart, trimEnd, dist: totalDist(kept) };
    syncRanges();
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
    syncRanges();
    draw();
    toast(`Removed ${dropped} GPS spike${dropped > 1 ? "s" : ""}`, "Track Editor");
  };

  const resetEdits = () => {
    const s = st.val;
    if (!s.origPts.length) return;
    st.val = { ...s, workPts: s.origPts.slice(), trimStart: 0, trimEnd: s.origPts.length - 1, dist: totalDist(s.origPts), removedSpikes: 0, ...fitView(s.origPts) };
    syncRanges();
    draw();
  };

  const saveTrack = async () => {
    const s = st.val, pts = activeSlice(s);
    if (pts.length < 2) return toast("Select a recorded track with 2+ points first", "Track Editor");
    const dist = +totalDist(pts).toFixed(1), elev = +elevGain(pts).toFixed(1);
    const ptsJson = JSON.stringify(pts), now = Date.now(), rid = s.sid || s.rid || crypto.randomUUID();
    let sess = null;
    if (s.sid) {
      await db.run("UPDATE cardio_sessions SET track=?,dist=?,elev=? WHERE id=?", [ptsJson, dist, elev, s.sid], "cardio:log");
      try {
        const rows = typeof db.all === "function" ? await db.all("SELECT * FROM cardio_sessions WHERE id=?", [s.sid]) : null;
        if (rows?.length) sess = rows[0];
      } catch {}
    }
    await db.run(
      "INSERT INTO cardio_routes(id,name,dist,elev,pts,scope,ts) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,dist=excluded.dist,elev=excluded.elev,pts=excluded.pts,scope=excluded.scope,ts=excluded.ts",
      [rid, s.name || "Recorded Track", dist, elev, ptsJson, "recorded", now],
      "cardio:route"
    );
    st.val = { ...s, rid, origPts: pts.slice(), workPts: pts.slice(), trimStart: 0, trimEnd: pts.length - 1, dist, removedSpikes: 0 };
    syncRanges();
    draw();
    emit("cardio:track", { sid: s.sid, id: rid, name: s.name, pts, dist, elev, from: "cardio-map" });
    if (s.sid) {
      emit("cardio:log", {
        ...(sess || {}),
        id: s.sid,
        sid: s.sid,
        name: s.name || sess?.name || "Recorded Track",
        dist,
        elev,
        track: ptsJson,
        pts,
        ts: sess?.ts || now,
        updated: true,
        from: "cardio-map"
      });
    }
    toast(`Saved edited track (${(dist / 1e3).toFixed(2)} km)`, "Track Editor");
  };

  const closeSheet = () => {
    domOff.splice(0).forEach(f => f());
    if (sheetEl) { sheetEl.remove(); sheetEl = null; }
    cvs = null; drag = null; startRng = null; endRng = null;
  };

  const loadTrack = (t) => {
    const pts = parsePts(t?.pts ?? t?.track).slice();
    if (!pts.length) return false;
    st.val = {
      ...st.val,
      sid: t.sid || null,
      rid: t.rid || t.routeId || (!t.sid ? t.id || null : null),
      name: t.name || "Recorded Track",
      origPts: pts,
      workPts: pts.slice(),
      trimStart: 0,
      trimEnd: pts.length - 1,
      dist: totalDist(pts),
      removedSpikes: 0,
      ...fitView(pts)
    };
    return true;
  };

  const openSheet = (t) => {
    if (t && !loadTrack(t)) return;
    if (sheetEl) {
      syncRanges();
      draw();
      return;
    }
    domOff.splice(0).forEach(f => f());
    const add = (el, ev, fn) => { el.addEventListener(ev, fn); domOff.push(() => el.removeEventListener(ev, fn)); };

    cvs = canvas({ width: 520, height: 300, style: "width:100%;height:300px;border:1px solid var(--bd);border-radius:6px;cursor:grab;touch-action:none" });
    add(cvs, "pointerdown", e => { drag = { x: e.clientX, y: e.clientY }; cvs.style.cursor = "grabbing"; });
    add(cvs, "pointermove", e => {
      if (!drag || !cvs) return;
      const sx = cvs.width / (cvs.clientWidth || cvs.width), sy = cvs.height / (cvs.clientHeight || cvs.height);
      const dx = (e.clientX - drag.x) * sx, dy = (e.clientY - drag.y) * sy;
      const [cx, cy] = ll2xy(st.val.lat, st.val.lon, st.val.z), [lat, lon] = xy2ll(cx - dx, cy - dy, st.val.z);
      drag.x = e.clientX; drag.y = e.clientY; st.val = { ...st.val, lat, lon }; draw();
    });
    const endDrag = () => { drag = null; if (cvs) cvs.style.cursor = "grab"; };
    add(cvs, "pointerup", endDrag);
    add(cvs, "pointercancel", endDrag);
    add(cvs, "pointerleave", endDrag);
    add(window, "keydown", e => { if (e.key === "Escape") closeSheet(); });

    startRng = input({ type: "range", min: 0, max: Math.max(0, st.val.workPts.length - 2), value: st.val.trimStart, oninput: e => applyTrim(+e.target.value, st.val.trimEnd) });
    endRng = input({ type: "range", min: 1, max: Math.max(0, st.val.workPts.length - 1), value: st.val.trimEnd, oninput: e => applyTrim(st.val.trimStart, +e.target.value) });

    const panel = article({ style: "width:min(680px,100%);max-height:92vh;overflow:auto;border:1px solid var(--bd);background:var(--bg);color:var(--fg,inherit);padding:.75rem;border-radius:14px 14px 8px 8px;display:grid;gap:.5rem;box-shadow:0 12px 36px rgba(0,0,0,.4)" },
      div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem" },
        b("Inspect / Edit Track"),
        button({ type: "button", "aria-label": "Close track editor", onclick: closeSheet }, "✕")),
      div({ style: "display:flex;gap:.35rem;flex-wrap:wrap;align-items:center" },
        input({ value: () => st.val.name, oninput: e => { st.val = { ...st.val, name: e.target.value }; }, placeholder: "Track name", style: "flex:1 1 160px" }),
        button({ type: "button", onclick: () => { st.val = { ...st.val, z: Math.min(18, st.val.z + 1) }; draw(); } }, "+"),
        button({ type: "button", onclick: () => { st.val = { ...st.val, z: Math.max(3, st.val.z - 1) }; draw(); } }, "−"),
        button({ type: "button", onclick: () => { const pts = activeSlice(); if (pts.length) { st.val = { ...st.val, ...fitView(pts) }; draw(); } } }, "Fit"),
        button({ type: "button", onclick: cleanSpikes }, "Clean Spikes"),
        button({ type: "button", onclick: resetEdits }, "Reset"),
        button({ type: "button", style: "background:var(--ac);color:#fff", onclick: saveTrack }, "Save Track")),
      cvs,
      small({ style: () => st.val.workPts.length < 2 ? "" : "display:none" }, "Open a recorded workout or route to inspect, trim, or clean GPS spikes (drag to pan)."),
      div({ style: () => st.val.workPts.length < 2 ? "display:none" : "display:grid;gap:.3rem" },
        div({ style: "display:grid;grid-template-columns:1fr 1fr;gap:.5rem" },
          label({ style: "font-size:.8rem;display:grid;gap:.15rem" },
            span(() => `Trim Start (pt ${st.val.trimStart + 1})`),
            startRng),
          label({ style: "font-size:.8rem;display:grid;gap:.15rem" },
            span(() => `Trim End (pt ${st.val.trimEnd + 1}/${st.val.workPts.length})`),
            endRng)),
        small(() => {
          const s = st.val, keptCount = s.workPts.length ? s.trimEnd - s.trimStart + 1 : 0;
          return `${keptCount}/${s.origPts.length} pts kept · ${(s.dist / 1e3).toFixed(2)} km${s.removedSpikes ? ` · ${s.removedSpikes} spikes removed` : ""} · Drag to pan (offline grid fallback)`;
        })));

    sheetEl = div({
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Inspect / Edit Track",
      style: "position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;justify-content:center;padding:.75rem",
      onclick: e => { if (e.target === e.currentTarget) closeSheet(); }
    }, panel);

    van.add(document.body, sheetEl);
    syncRanges();
    queueMicrotask(draw);
  };

  unsubs.push(on("cardio:track", t => {
    if (!t || t.from === "cardio-map") return;
    if (!loadTrack(t)) return;
    if (t.open !== false) openSheet();
    else if (sheetEl) { syncRanges(); draw(); }
  }));
  init();
  return {
    id: "cardio-map",
    dock: false,
    open: openSheet,
    close: closeSheet,
    dispose() {
      unsubs.splice(0).forEach(u => u?.());
      closeSheet();
      tiles.forEach(img => { img.onload = null; });
      tiles.clear();
    }
  };
};
