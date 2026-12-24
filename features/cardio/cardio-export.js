/**
 * @fileoverview Serializes selected or active GPS tracks into downloadable .GPX 1.1 or .TCX XML files and archives generated blobs through assets.put.
 * Synchronizes its route list from SQLite cardio_routes on cardio:route changes and tracks live selections via cardio:track events.
 * Functions as a standalone, zero-import cartridge with safe empty-table fallbacks and listener cleanup in dispose().
 */
export default ({ van, tags, toast, db, assets, on }) => {
  const { article, div, select, option, button, b, small } = tags, unsubs = [];
  const now = () => Date.now();
  const routes = van.state([]), cur = van.state(null);
  const toXml = (fmt, name, pts) => fmt === "tcx"
    ? `<?xml version="1.0"?><TrainingCenterDatabase><Activities><Activity Sport="Running"><Id>${new Date().toISOString()}</Id><Lap><Track>${pts.map(p => `<Trackpoint><Time>${new Date(p[3] || now()).toISOString()}</Time><Position><LatitudeDegrees>${p[0]}</LatitudeDegrees><LongitudeDegrees>${p[1]}</LongitudeDegrees></Position><AltitudeMeters>${p[2] || 0}</AltitudeMeters>${p[4] ? `<HeartRateBpm><Value>${p[4]}</Value></HeartRateBpm>` : ""}</Trackpoint>`).join("")}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`
    : `<?xml version="1.0"?><gpx version="1.1"><trk><name>${name}</name><trkseg>${pts.map(p => `<trkpt lat="${p[0]}" lon="${p[1]}"><ele>${p[2] || 0}</ele><time>${new Date(p[3] || now()).toISOString()}</time></trkpt>`).join("")}</trkseg></trk></gpx>`;
  const refresh = async () => {
    try { routes.val = (await db.query("SELECT id,name,pts FROM cardio_routes ORDER BY ts DESC LIMIT 40")) || []; }
    catch { routes.val = []; }
    if (!cur.val && routes.val[0]) try { cur.val = { name: routes.val[0].name, pts: JSON.parse(routes.val[0].pts || "[]") }; } catch {}
  };
  const exp = async (fmt) => {
    const t = cur.val; if (!t?.pts?.length) return toast("No GPS points to export", "Export");
    const blob = new Blob([toXml(fmt, t.name || "track", t.pts)], { type: "application/xml" }), h = await assets.put(blob);
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `${t.name || "track"}.${fmt}` });
    a.click(); URL.revokeObjectURL(a.href);
    toast(`Exported .${fmt.toUpperCase()} (${h.slice(0, 8)})`, "Route");
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem" },
    b("Export Route (.GPX / .TCX)"),
    div({ style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center" },
      () => select({ onchange: e => { const r = routes.val.find(x => x.id === e.target.value); if (r) try { cur.val = { name: r.name, pts: JSON.parse(r.pts || "[]") }; } catch {} } },
        option({ value: "" }, cur.val ? `Active: ${cur.val.name}` : "Select route"),
        ...routes.val.map(r => option({ value: r.id }, r.name))),
      button({ type: "button", onclick: () => exp("gpx") }, "Export .GPX"),
      button({ type: "button", onclick: () => exp("tcx") }, "Export .TCX")),
    small(() => cur.val ? `${cur.val.name} (${cur.val.pts?.length || 0} pts)` : "No track selected."));
  unsubs.push(
    on("db:changed", (d) => { if (d?.tag === "cardio:route") refresh(); }),
    on("cardio:track", (t) => { if (t?.pts?.length) cur.val = t; })
  );
  refresh();
  return { id: "cardio-export", dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
