/**
 * @fileoverview Displays saved and active GPS tracks as paired SVG route map and elevation profile plots with on-demand track editing, optional offline route export, one-click share link generation, and confirmed route deletion.
 * Manages SQLite cardio_routes storage, reacts to cardio:track and cardio:route updates, emits cardio:edit-track and optional cardio:export-route events, and persists incoming share:join community routes.
 * Runs as an air-gapped, zero-import cartridge that unsubscribes all runtime event listeners in dispose().
 */
export default ({ van, tags, toast, db, share, emit, on, registry }) => {
  const { section, div, button, small, b } = tags, unsubs = [];
  const S = van.tags("http://www.w3.org/2000/svg"), uid = () => crypto.randomUUID(), now = () => Date.now();
  const routes = van.state([]), sel = van.state(null), confirmDel = van.state(null), regTick = van.state(0);

  const hasMod = (id) => {
    void regTick.val;
    const reg = registry?.val ?? registry;
    if (!reg) return false;
    const keys = [id, `${id}.js`];
    const check = (v) => {
      if (!v) return false;
      if (typeof v.has === "function") return keys.some(k => v.has(k));
      if (typeof v.get === "function") return keys.some(k => Boolean(v.get(k)));
      if (typeof v.list === "function") return check(v.list());
      if (Array.isArray(v)) return v.some(m => keys.includes(typeof m === "string" ? m : m?.id || m?.name));
      if (typeof v === "object") return keys.some(k => Boolean(v[k]));
      return false;
    };
    return check(reg) || check(reg.cartridges?.val ?? reg.cartridges) || check(reg.modules?.val ?? reg.modules) || check(reg.items?.val ?? reg.items);
  };

  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_routes(id TEXT PRIMARY KEY,name TEXT,dist REAL,elev REAL,pts TEXT,scope TEXT,ts INTEGER)", [], "cardio:init");
  const refresh = async () => {
    routes.val = (await db.query("SELECT * FROM cardio_routes ORDER BY ts DESC LIMIT 40")) || [];
    if (sel.val?.id && !routes.val.some(r => r.id === sel.val.id)) {
      sel.val = null;
      confirmDel.val = null;
    }
  };
  const pick = (r) => {
    try {
      const t = { id: r.id, name: r.name, scope: r.scope, dist: r.dist, elev: r.elev, pts: JSON.parse(r.pts || "[]") };
      confirmDel.val = null;
      sel.val = t;
      emit("cardio:track", t);
    } catch {}
  };
  const delRoute = async (r) => {
    await db.run("DELETE FROM cardio_routes WHERE id=?", [r.id], "cardio:route");
    if (sel.val?.id === r.id) sel.val = null;
    confirmDel.val = null;
    await refresh();
    toast?.(`Deleted route "${r.name}"`, "Routes");
  };

  const trackView = () => {
    const t = sel.val, pts = t?.pts;
    if (!pts?.length) return small("Select a saved route or send a GPS track to map.");
    const savedRow = t.id ? routes.val.find(r => r.id === t.id) : null;
    const pending = confirmDel.val && savedRow && confirmDel.val.id === savedRow.id ? confirmDel.val : null;
    const canExport = hasMod("cardio-export");
    const trackPayload = () => ({ ...t, name: t.name || "Route", pts: pts.map(p => (Array.isArray(p) ? [...p] : p)) });
    const [minLa, maxLa, minLo, maxLo, minE, maxE] = pts.reduce(
      (a, p) => [Math.min(a[0], p[0]), Math.max(a[1], p[0]), Math.min(a[2], p[1]), Math.max(a[3], p[1]), Math.min(a[4], p[2] || 0), Math.max(a[5], p[2] || 0)],
      [90, -90, 180, -180, 1e9, -1e9]
    );
    const mapPts = pts.map(p => `${10 + ((p[1] - minLo) / ((maxLo - minLo) || 1e-4)) * 160},${90 - ((p[0] - minLa) / ((maxLa - minLa) || 1e-4)) * 80}`).join(" ");
    const elePts = pts.map((p, i) => `${10 + (i / Math.max(1, pts.length - 1)) * 160},${90 - (((p[2] || 0) - minE) / ((maxE - minE) || 1)) * 75}`).join(" ");

    return div({ style: "display:grid;grid-template-columns:1fr 1fr;gap:.5rem;border:1px solid var(--bd);background:var(--bg);padding:.5rem;border-radius:6px" },
      S.svg({ viewBox: "0 0 180 100", style: "width:100%;height:100px" },
        S.polyline({ fill: "none", stroke: "var(--ac)", "stroke-width": 2, points: mapPts }),
        S.text({ x: 4, y: 10, fill: "currentColor", "font-size": 8 }, `Route (${pts.length} pts)`)),
      S.svg({ viewBox: "0 0 180 100", style: "width:100%;height:100px" },
        S.polyline({ fill: "none", stroke: "#2ecc71", "stroke-width": 2, points: elePts }),
        S.text({ x: 4, y: 10, fill: "currentColor", "font-size": 8 }, `Elev ${Math.round(minE)}–${Math.round(maxE)}m`)),
      div({ style: "grid-column:1/-1;display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap" },
        div({ style: "display:flex;gap:.35rem;align-items:center;flex-wrap:wrap" },
          button({ type: "button", onclick: () => emit("cardio:edit-track", trackPayload()) }, "Edit / Trim Track"),
          button({ type: "button", onclick: async () => toast?.(`Share link ready (${(await share.packLink({ kind: "cardio:route", name: t.name, pts: pts.slice(0, 60) })).slice(0, 24)}…)`, "Share") }, "Share Route"),
          canExport
            ? button({ type: "button", onclick: () => emit("cardio:export-route", trackPayload()) }, "Export Route")
            : ""),
        savedRow && !pending
          ? button({ type: "button", style: "color:#dc2626;border:1px solid #dc2626;background:transparent", onclick: () => { confirmDel.val = savedRow; } }, "Delete Route")
          : ""),
      pending
        ? div({ style: "grid-column:1/-1;border:1px solid #dc2626;padding:.45rem .55rem;border-radius:6px;display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap" },
            small(b(`Delete route "${pending.name}"?`), " This cannot be undone."),
            div({ style: "display:flex;gap:.35rem" },
              button({ type: "button", style: "background:#dc2626;color:#fff;border:1px solid #dc2626", onclick: () => delRoute(pending) }, "Delete Route"),
              button({ type: "button", onclick: () => { confirmDel.val = null; } }, "Keep Route")))
        : "");
  };

  const view = () => section({ style: "display:grid;gap:.45rem" },
    b("GPS Routes"),
    () => div({ style: "display:flex;gap:.3rem;flex-wrap:wrap" },
      ...(routes.val.length
        ? routes.val.map(r => button({
            type: "button",
            style: sel.val?.id === r.id ? "border-color:var(--ac);font-weight:600" : "",
            onclick: () => pick(r)
          }, `${r.name} (${r.scope})`))
        : [small("No saved routes yet.")])),
    trackView);

  unsubs.push(
    on("db:changed", (d) => { if (d?.tag === "cardio:route") refresh(); }),
    on("cardio:track", (t) => { if (t?.pts?.length) { confirmDel.val = null; sel.val = t; } }),
    on("registry:changed", () => { regTick.val++; }),
    on("registry:updated", () => { regTick.val++; }),
    on("share:join", async (d) => {
      if (d?.kind === "cardio:route" && d.pts) {
        const id = uid(), name = d.name || "Shared";
        await db.run("INSERT OR IGNORE INTO cardio_routes VALUES(?,?,?,?,?,?,?)", [id, name, 0, 0, JSON.stringify(d.pts), "community", now()], "cardio:route");
        confirmDel.val = null;
        sel.val = { id, name, scope: "community", pts: d.pts };
        await refresh();
      }
    })
  );
  init().then(refresh);
  return { id: "cardio-routes", view, dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
