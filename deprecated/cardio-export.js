/**
 * @fileoverview Serializes selected, active, or batch GPS tracks and cardio sessions into downloadable .GPX 1.1 or .TCX XML files and archives generated blobs through assets.put.
 * Synchronizes routes from SQLite cardio_routes and sessions/laps from cardio_sessions on cardio:route / cardio:session changes, and tracks live selections via cardio:track events.
 * Registers opt-in pro-lab tier metadata (tier: 'opt-in:pro-lab'), supports date-filtered batch exports, emits TCX <Lap> splits, and writes GPX gpxtpx:TrackPointExtension tags for HR, cadence, and power.
 */
export default ({ van, tags, toast, db, assets, on, registry }) => {
  const { article, div, select, option, button, b, small, input, label } = tags;
  const unsubs = [];
  const tier = "opt-in:pro-lab";
  const now = () => Date.now();

  const routes = van.state([]);
  const sessions = van.state([]);
  const cur = van.state(null);
  const batchScope = van.state("all-routes");
  const fromDate = van.state("");
  const toDate = van.state("");

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
  const num = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))) ? Number(v) : null;
  const toMs = (v) => {
    if (v == null || v === "") return null;
    if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
    const n = Number(v);
    if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
    const d = Date.parse(v);
    return Number.isFinite(d) ? d : null;
  };
  const iso = (ms) => new Date(toMs(ms) ?? now()).toISOString();
  const parseJson = (v, fallback = []) => {
    if (Array.isArray(v)) return v;
    if (v && typeof v === "object") return v;
    if (typeof v !== "string" || !v) return fallback;
    try { return JSON.parse(v); } catch { return fallback; }
  };
  const avgOf = (arr) => {
    const vals = arr.filter(v => v != null && Number.isFinite(v));
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  const maxOf = (arr) => {
    const vals = arr.filter(v => v != null && Number.isFinite(v));
    return vals.length ? Math.max(...vals) : null;
  };
  const calcDist = (pts) => {
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dLat = (b.lat - a.lat) * Math.PI / 180;
      const dLon = (b.lon - a.lon) * Math.PI / 180;
      const la1 = a.lat * Math.PI / 180, la2 = b.lat * Math.PI / 180;
      const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
      total += 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
    }
    return total;
  };

  const extractMetrics = (obj) => ({
    hr: num(obj?.hr ?? obj?.avg_hr ?? obj?.avgHr ?? obj?.heart_rate ?? obj?.heartRate),
    cad: num(obj?.cad ?? obj?.cadence ?? obj?.avg_cadence ?? obj?.avgCadence),
    pwr: num(obj?.pwr ?? obj?.power ?? obj?.avg_power ?? obj?.avgPower ?? obj?.watts)
  });

  const normPt = (p, fb = {}) => {
    if (Array.isArray(p)) {
      return {
        lat: num(p[0]) ?? 0,
        lon: num(p[1]) ?? 0,
        ele: num(p[2]) ?? 0,
        ts: toMs(p[3]) ?? now(),
        hr: num(p[4]) ?? fb.hr ?? null,
        cad: num(p[5]) ?? fb.cad ?? null,
        pwr: num(p[6]) ?? fb.pwr ?? null
      };
    }
    return {
      lat: num(p?.lat ?? p?.latitude) ?? 0,
      lon: num(p?.lon ?? p?.lng ?? p?.longitude) ?? 0,
      ele: num(p?.ele ?? p?.alt ?? p?.altitude) ?? 0,
      ts: toMs(p?.ts ?? p?.time ?? p?.timestamp) ?? now(),
      hr: num(p?.hr ?? p?.heartRate ?? p?.heart_rate) ?? fb.hr ?? null,
      cad: num(p?.cad ?? p?.cadence) ?? fb.cad ?? null,
      pwr: num(p?.pwr ?? p?.power ?? p?.watts) ?? fb.pwr ?? null
    };
  };

  const normItem = (raw, kind = "route") => {
    const metrics = extractMetrics(raw);
    const rawPts = parseJson(raw?.pts ?? raw?.track ?? raw?.trackpoints ?? raw?.gps_pts, []);
    const rawLaps = parseJson(raw?.laps ?? raw?.splits, []);
    const pts = (Array.isArray(rawPts) ? rawPts : []).map(p => normPt(p, metrics));
    const ts = toMs(raw?.ts ?? raw?.started_at ?? raw?.start_time ?? raw?.date ?? raw?.created_at) ?? pts[0]?.ts ?? now();
    return {
      id: raw?.id ?? "",
      kind,
      routeId: raw?.route_id ?? raw?.routeId ?? null,
      name: raw?.name || raw?.title || (kind === "session" ? `session-${iso(ts).slice(0, 10)}` : "track"),
      sport: raw?.sport || raw?.activity_type || "Running",
      ts,
      metrics,
      pts,
      laps: Array.isArray(rawLaps) ? rawLaps : []
    };
  };

  const attachSessionData = (item) => {
    if (!item) return item;
    if (item.laps?.length) return item;
    const match = sessions.val.find(s =>
      (item.id && (s.routeId === item.id || s.id === item.id)) ||
      (item.name && s.name === item.name)
    );
    if (!match) return item;
    const metrics = {
      hr: item.metrics?.hr ?? match.metrics?.hr ?? null,
      cad: item.metrics?.cad ?? match.metrics?.cad ?? null,
      pwr: item.metrics?.pwr ?? match.metrics?.pwr ?? null
    };
    const pts = (item.pts || []).map(p => ({
      ...p,
      hr: p.hr ?? metrics.hr,
      cad: p.cad ?? metrics.cad,
      pwr: p.pwr ?? metrics.pwr
    }));
    return { ...item, sport: item.sport || match.sport, metrics, pts, laps: match.laps || [] };
  };

  const renderTcxTrackpoint = (p) => {
    const extParts = [
      p.pwr != null ? `<ns3:Watts>${Math.round(p.pwr)}</ns3:Watts>` : "",
      p.cad != null ? `<ns3:RunCadence>${Math.round(p.cad)}</ns3:RunCadence>` : ""
    ].join("");
    return `<Trackpoint><Time>${iso(p.ts)}</Time><Position><LatitudeDegrees>${p.lat}</LatitudeDegrees><LongitudeDegrees>${p.lon}</LongitudeDegrees></Position><AltitudeMeters>${p.ele}</AltitudeMeters>${p.hr != null ? `<HeartRateBpm><Value>${Math.round(p.hr)}</Value></HeartRateBpm>` : ""}${p.cad != null ? `<Cadence>${Math.round(p.cad)}</Cadence>` : ""}${extParts ? `<Extensions><ns3:TPX>${extParts}</ns3:TPX></Extensions>` : ""}</Trackpoint>`;
  };

  const buildTcxLaps = (item) => {
    const pts = item.pts || [];
    const laps = item.laps || [];
    const renderLap = (lapPts, meta = {}) => {
      const startMs = toMs(meta.startTime ?? meta.start_time ?? meta.start_ts ?? meta.ts) ?? lapPts[0]?.ts ?? item.ts;
      const dur = num(meta.totalTimeSeconds ?? meta.duration_s ?? meta.duration ?? meta.elapsed_s)
        ?? (lapPts.length > 1 ? Math.max(0, (lapPts[lapPts.length - 1].ts - lapPts[0].ts) / 1000) : 0);
      const dist = num(meta.distanceMeters ?? meta.distance_m ?? meta.distance) ?? calcDist(lapPts);
      const avgHr = num(meta.avgHr ?? meta.avg_hr ?? meta.hr) ?? avgOf(lapPts.map(p => p.hr)) ?? item.metrics?.hr;
      const maxHr = num(meta.maxHr ?? meta.max_hr) ?? maxOf(lapPts.map(p => p.hr));
      const cad = num(meta.cadence ?? meta.avg_cadence ?? meta.cad) ?? avgOf(lapPts.map(p => p.cad)) ?? item.metrics?.cad;
      const avgPwr = num(meta.avgPower ?? meta.avg_power ?? meta.power ?? meta.watts) ?? avgOf(lapPts.map(p => p.pwr)) ?? item.metrics?.pwr;
      const cal = num(meta.calories ?? meta.kcal);
      const intensity = esc(meta.intensity || "Active");
      const trigger = esc(meta.triggerMethod || meta.trigger || "Manual");
      const lapExt = avgPwr != null ? `<Extensions><ns3:LX><ns3:AvgWatts>${Math.round(avgPwr)}</ns3:AvgWatts></ns3:LX></Extensions>` : "";
      return `<Lap StartTime="${iso(startMs)}"><TotalTimeSeconds>${dur.toFixed(1)}</TotalTimeSeconds><DistanceMeters>${dist.toFixed(1)}</DistanceMeters>${cal != null ? `<Calories>${Math.round(cal)}</Calories>` : ""}${avgHr != null ? `<AverageHeartRateBpm><Value>${Math.round(avgHr)}</Value></AverageHeartRateBpm>` : ""}${maxHr != null ? `<MaximumHeartRateBpm><Value>${Math.round(maxHr)}</Value></MaximumHeartRateBpm>` : ""}<Intensity>${intensity}</Intensity>${cad != null ? `<Cadence>${Math.round(cad)}</Cadence>` : ""}<TriggerMethod>${trigger}</TriggerMethod><Track>${lapPts.map(renderTcxTrackpoint).join("")}</Track>${lapExt}</Lap>`;
    };

    if (!laps.length) return renderLap(pts);

    return laps.map((L, idx) => {
      const lapMetrics = {
        hr: num(L?.hr ?? L?.avg_hr ?? L?.avgHr) ?? item.metrics?.hr ?? null,
        cad: num(L?.cad ?? L?.cadence ?? L?.avg_cadence) ?? item.metrics?.cad ?? null,
        pwr: num(L?.pwr ?? L?.power ?? L?.avg_power ?? L?.watts) ?? item.metrics?.pwr ?? null
      };
      let lapPts = [];
      const rawLapPts = parseJson(L?.pts ?? L?.track ?? L?.trackpoints, []);
      if (Array.isArray(rawLapPts) && rawLapPts.length) {
        lapPts = rawLapPts.map(p => normPt(p, lapMetrics));
      } else if (num(L?.startIdx) !== null) {
        const sIdx = Math.max(0, Math.floor(num(L.startIdx)));
        const eIdx = num(L?.endIdx) !== null ? Math.floor(num(L.endIdx)) : pts.length;
        lapPts = pts.slice(sIdx, eIdx);
      } else {
        const lStart = toMs(L?.startTime ?? L?.start_time ?? L?.start_ts ?? L?.ts);
        const lDur = num(L?.totalTimeSeconds ?? L?.duration_s ?? L?.duration ?? L?.elapsed_s);
        const lEnd = toMs(L?.endTime ?? L?.end_time ?? L?.end_ts) ?? (lStart != null && lDur != null ? lStart + lDur * 1000 : null);
        if (lStart != null && lEnd != null) {
          lapPts = pts.filter(p => p.ts >= lStart && p.ts <= lEnd);
        } else if (pts.length) {
          const chunk = Math.max(1, Math.ceil(pts.length / laps.length));
          lapPts = pts.slice(idx * chunk, (idx + 1) * chunk);
        }
      }
      return renderLap(lapPts, L || {});
    }).join("");
  };

  const toXml = (fmt, items) => {
    const list = (Array.isArray(items) ? items : [items]).filter(Boolean).map(attachSessionData);
    if (fmt === "tcx") {
      const activities = list.map(it => {
        const startIso = iso(it.pts?.[0]?.ts ?? it.ts);
        return `<Activity Sport="${esc(it.sport || "Running")}"><Id>${startIso}</Id>${buildTcxLaps(it)}<Notes>${esc(it.name || "track")}</Notes></Activity>`;
      }).join("");
      return `<?xml version="1.0" encoding="UTF-8"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2"><Activities>${activities}</Activities></TrainingCenterDatabase>`;
    }
    const tracks = list.map(it => {
      const trkpts = (it.pts || []).map(p => {
        const tpx = [
          p.hr != null ? `<gpxtpx:hr>${Math.round(p.hr)}</gpxtpx:hr>` : "",
          p.cad != null ? `<gpxtpx:cad>${Math.round(p.cad)}</gpxtpx:cad>` : "",
          p.pwr != null ? `<gpxtpx:power>${Math.round(p.pwr)}</gpxtpx:power>` : ""
        ].join("");
        const ext = tpx ? `<extensions><gpxtpx:TrackPointExtension>${tpx}</gpxtpx:TrackPointExtension></extensions>` : "";
        return `<trkpt lat="${p.lat}" lon="${p.lon}"><ele>${p.ele}</ele><time>${iso(p.ts)}</time>${ext}</trkpt>`;
      }).join("");
      return `<trk><name>${esc(it.name || "track")}</name><trkseg>${trkpts}</trkseg></trk>`;
    }).join("");
    return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="cardio-export" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">${tracks}</gpx>`;
  };

  const querySafe = async (queries) => {
    for (const q of queries) {
      try {
        const res = await db.query(q);
        if (Array.isArray(res)) return res;
      } catch {}
    }
    return [];
  };

  const refresh = async () => {
    const [rRows, sRows] = await Promise.all([
      querySafe([
        "SELECT id,name,pts,ts FROM cardio_routes ORDER BY ts DESC LIMIT 200",
        "SELECT id,name,pts FROM cardio_routes ORDER BY ts DESC LIMIT 200",
        "SELECT * FROM cardio_routes LIMIT 200"
      ]),
      querySafe([
        "SELECT * FROM cardio_sessions ORDER BY ts DESC LIMIT 200",
        "SELECT * FROM cardio_sessions ORDER BY started_at DESC LIMIT 200",
        "SELECT * FROM cardio_sessions LIMIT 200"
      ])
    ]);
    routes.val = rRows.map(r => normItem(r, "route"));
    sessions.val = sRows.map(s => normItem(s, "session"));
    if (!cur.val) {
      cur.val = sessions.val[0] || routes.val[0] || null;
    }
  };

  const filteredSessions = () => {
    const fMs = fromDate.val ? new Date(`${fromDate.val}T00:00:00`).getTime() : null;
    const tMs = toDate.val ? new Date(`${toDate.val}T23:59:59.999`).getTime() : null;
    return sessions.val.filter(s => {
      const ts = s.ts ?? 0;
      if (fMs != null && Number.isFinite(fMs) && ts < fMs) return false;
      if (tMs != null && Number.isFinite(tMs) && ts > tMs) return false;
      return true;
    });
  };

  const downloadXml = async (fmt, filename, items, labelText) => {
    const valid = items.filter(it => it?.pts?.length || it?.laps?.length);
    if (!valid.length) return toast("No GPS points or laps to export", "Export");
    const blob = new Blob([toXml(fmt, valid)], { type: "application/xml" });
    const h = await assets.put(blob);
    const hash = typeof h === "string" ? h : (h?.hash || h?.id || "saved");
    const safeName = String(filename || "track").replace(/[^a-z0-9._-]+/gi, "_");
    const a = Object.assign(document.createElement("a"), {
      href: URL.createObjectURL(blob),
      download: `${safeName}.${fmt}`
    });
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`Exported ${labelText} as .${fmt.toUpperCase()} (${String(hash).slice(0, 8)})`, "Route");
  };

  const exp = async (fmt) => {
    const t = cur.val;
    if (!t?.pts?.length && !t?.laps?.length) return toast("No GPS points to export", "Export");
    await downloadXml(fmt, t.name || "track", [t], t.name || "track");
  };

  const expBatch = async (fmt) => {
    if (batchScope.val === "sessions") {
      const list = filteredSessions();
      const range = [fromDate.val || "start", toDate.val || "now"].join("_to_");
      await downloadXml(fmt, `cardio-sessions_${range}`, list, `${list.length} session(s)`);
    } else {
      const list = routes.val;
      await downloadXml(fmt, `cardio-routes_all_${list.length}`, list, `${list.length} route(s)`);
    }
  };

  const view = () => article(
    { style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.5rem" },
    b("Export Route / Session (.GPX / .TCX)"),
    div(
      { style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center" },
      () => select(
        {
          onchange: e => {
            const val = e.target.value;
            if (!val) return;
            const [kind, id] = val.split(":");
            const found = (kind === "s" ? sessions.val : routes.val).find(x => String(x.id) === id);
            if (found) cur.val = found;
          }
        },
        option({ value: "" }, cur.val ? `Active: ${cur.val.name}` : "Select route or session"),
        ...routes.val.map(r => option({ value: `r:${r.id}` }, `Route: ${r.name}`)),
        ...sessions.val.map(s => option({ value: `s:${s.id}` }, `Session: ${s.name}${s.laps.length ? ` (${s.laps.length} laps)` : ""}`))
      ),
      button({ type: "button", onclick: () => exp("gpx") }, "Export .GPX"),
      button({ type: "button", onclick: () => exp("tcx") }, "Export .TCX")
    ),
    div(
      { style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center;border-top:1px solid var(--bd);padding-top:.45rem" },
      select(
        { value: batchScope, onchange: e => { batchScope.val = e.target.value; } },
        option({ value: "all-routes" }, "Batch: All Routes"),
        option({ value: "sessions" }, "Batch: Filtered Sessions")
      ),
      label(
        { style: "display:inline-flex;gap:.25rem;align-items:center;font-size:.85em" },
        "From",
        input({ type: "date", value: fromDate, oninput: e => { fromDate.val = e.target.value; } })
      ),
      label(
        { style: "display:inline-flex;gap:.25rem;align-items:center;font-size:.85em" },
        "To",
        input({ type: "date", value: toDate, oninput: e => { toDate.val = e.target.value; } })
      ),
      button({ type: "button", onclick: () => expBatch("gpx") }, "Batch .GPX"),
      button({ type: "button", onclick: () => expBatch("tcx") }, "Batch .TCX")
    ),
    small(() => {
      const t = cur.val ? attachSessionData(cur.val) : null;
      const selInfo = t ? `${t.name} (${t.pts?.length || 0} pts${t.laps?.length ? `, ${t.laps.length} laps` : ""})` : "No track selected.";
      const batchInfo = batchScope.val === "sessions"
        ? `Batch: ${filteredSessions().length}/${sessions.val.length} sessions`
        : `Batch: ${routes.val.length} routes`;
      return `${selInfo} · ${batchInfo}`;
    })
  );

  unsubs.push(
    on("db:changed", (d) => { if (d?.tag === "cardio:route" || d?.tag === "cardio:session") refresh(); }),
    on("cardio:track", (t) => { if (t?.pts?.length || t?.laps?.length) cur.val = normItem(t, t?.laps?.length ? "session" : "route"); })
  );

  if (typeof registry?.setMeta === "function") registry.setMeta("cardio-export", { tier });
  refresh();

  return {
    id: "cardio-export",
    tier,
    meta: { tier },
    view,
    dispose() { unsubs.splice(0).forEach(u => u?.()); }
  };
};
