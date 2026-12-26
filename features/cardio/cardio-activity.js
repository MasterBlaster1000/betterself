/**
- @fileoverview Consolidates workout history, telemetry inspection, and session CRUD into a unified SQL-filtered, paginated activity log paired with an independent recent-activity dashboard widget.
- Queries SQLite cardio_sessions with unbounded LIMIT/OFFSET pagination, modality and date-range filter chips, inline source indicators (wearable-synced, imported, live-recorded), Oat sheet in-place editing, 8-second deferred Undo deletion, cardio:log db:changed synchronization, cardio:track emission for GPS map views, and training:load-updated / training:load-deleted event emissions.
- Operates as an air-gapped, zero-import cartridge that flushes pending deletions, clears search timers, closes active sheets, and unsubscribes all runtime listeners in dispose().
 */
export default ({ van, tags, toast, navigate, ui, db, emit, on }) => {
  const { section, article, div, input, select, option, button, label, hr, b, small, span } = tags, unsubs = [];
  const MODS = ["running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  const RANGES = [{ v: 0, l: "All time" }, { v: 7, l: "7d" }, { v: 30, l: "30d" }, { v: 90, l: "90d" }, { v: 365, l: "1y" }];
  const PAGE = 25;
  const rows = van.state([]), recent = van.state([]), total = van.state(0), loading = van.state(false);
  const q = van.state(""), mod = van.state("all"), days = van.state(0), del = van.state(null);
  let searchTm = null, reqSeq = 0, disposed = false;

  const dt = (ts) => ts ? new Date(ts).toISOString().slice(0, 10) : "--", km = (m) => `${((+m || 0) / 1e3).toFixed(2)} km`;
  const jArr = (s) => { try { const a = JSON.parse(s || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", [], "cardio:init");

  const srcMeta = (src) => {
    const raw = String(src || "").trim(), s = raw.toLowerCase();
    if (/(import|gpx|tcx|csv|json|file|upload)/.test(s)) {
      return { key: "imported", label: "Imported", title: raw ? `Imported (${raw})` : "Imported", bg: "rgba(180,83,9,.12)", fg: "#b45309", bd: "rgba(180,83,9,.35)" };
    }
    if (/(wearable|watch|ble|bluetooth|health|garmin|polar|suunto|coros|whoop|oura|wahoo|fitbit|strava|sync|sensor|ant\+)/.test(s)) {
      return { key: "wearable", label: "Wearable", title: raw ? `Wearable-synced (${raw})` : "Wearable-synced", bg: "rgba(37,99,235,.12)", fg: "#2563eb", bd: "rgba(37,99,235,.35)" };
    }
    if (/(\.fit\b|\bfit\b)/.test(s)) {
      return { key: "imported", label: "Imported", title: raw ? `Imported (${raw})` : "Imported", bg: "rgba(180,83,9,.12)", fg: "#b45309", bd: "rgba(180,83,9,.35)" };
    }
    return { key: "live", label: "Live", title: raw ? `Live-recorded (${raw})` : "Live-recorded", bg: "rgba(22,163,74,.12)", fg: "#15803d", bd: "rgba(22,163,74,.35)" };
  };

  const srcBadge = (src) => {
    const m = srcMeta(src);
    return span({
      title: m.title,
      style: `display:inline-flex;align-items:center;padding:.05rem .4rem;border-radius:999px;font-size:.7rem;font-weight:600;line-height:1.3;border:1px solid ${m.bd};background:${m.bg};color:${m.fg};white-space:nowrap`
    }, m.label);
  };

  const chipStyle = (active) => `padding:.2rem .55rem;border-radius:999px;font-size:.78rem;line-height:1.25;border:1px solid ${active ? "var(--ac)" : "var(--bd)"};background:${active ? "var(--ac)" : "var(--bg)"};color:${active ? "#fff" : "inherit"};cursor:pointer;white-space:nowrap`;
  const chip = (text, isActive, onClick) => button({
    type: "button",
    "aria-pressed": () => isActive() ? "true" : "false",
    style: () => chipStyle(isActive()),
    onclick: onClick
  }, text);

  const buildWhere = () => {
    const conds = [], params = [];
    if (mod.val !== "all") { conds.push("mod=?"); params.push(mod.val); }
    if (days.val > 0) { conds.push("ts>=?"); params.push(Date.now() - days.val * 864e5); }
    const s = q.val.trim().toLowerCase();
    if (s) {
      conds.push("LOWER(COALESCE(mod,'') || ' ' || COALESCE(strftime('%Y-%m-%d', ts/1000, 'unixepoch'),'') || ' ' || COALESCE(src,'') || ' ' || COALESCE(splits,'')) LIKE ?");
      params.push(`%${s}%`);
    }
    return { sql: conds.length ? ` WHERE ${conds.join(" AND ")}` : "", params };
  };

  const loadRecent = async () => {
    if (disposed) return;
    try {
      const list = (await db.query("SELECT * FROM cardio_sessions ORDER BY ts DESC LIMIT 6")) || [];
      if (!disposed) recent.val = list;
    } catch {
      if (!disposed) recent.val = [];
    }
  };

  const queryList = async ({ append = false, keepCount = false } = {}) => {
    if (disposed) return;
    const seq = ++reqSeq;
    loading.val = true;
    try {
      const { sql, params } = buildWhere();
      const lim = append ? PAGE : (keepCount ? Math.max(PAGE, rows.val.length) : PAGE);
      const off = append ? rows.val.length : 0;
      const [cntRes, pageRes] = await Promise.all([
        db.query(`SELECT COUNT(*) AS n FROM cardio_sessions${sql}`, params),
        db.query(`SELECT * FROM cardio_sessions${sql} ORDER BY ts DESC LIMIT ? OFFSET ?`, [...params, lim, off])
      ]);
      if (disposed || seq !== reqSeq) return;
      total.val = Number(cntRes?.[0]?.n ?? Object.values(cntRes?.[0] || {})[0] ?? 0);
      const list = pageRes || [];
      rows.val = append ? [...rows.val, ...list] : list;
    } catch {
      if (!disposed && seq === reqSeq && !append) { rows.val = []; total.val = 0; }
    } finally {
      if (!disposed && seq === reqSeq) loading.val = false;
    }
  };

  const refresh = () => disposed ? Promise.resolve() : Promise.all([queryList({ keepCount: true }), loadRecent()]);
  const resetQuery = () => queryList({ append: false, keepCount: false });
  const clearFilters = () => {
    clearTimeout(searchTm);
    q.val = "";
    mod.val = "all";
    days.val = 0;
    resetQuery();
  };
  const onSearch = (val) => {
    q.val = val;
    clearTimeout(searchTm);
    searchTm = setTimeout(resetQuery, 150);
  };

  const commitDel = (r) => {
    const id = typeof r === "string" ? r : r.id;
    return db.run("DELETE FROM cardio_sessions WHERE id=?", [id], "cardio:log").then(() => {
      emit("training:load-deleted", { id, sessionId: id, mod: r?.mod, ts: r?.ts });
      if (!disposed) return refresh();
    });
  };
  const flushDel = () => { const p = del.val; if (!p) return; clearTimeout(p.tm); del.val = null; commitDel(p.r); };
  const stageDel = (r) => {
    flushDel();
    ui.closeSheet();
    del.val = { r, tm: setTimeout(() => { del.val = null; commitDel(r); }, 8e3) };
    toast(`Deleted ${r.mod} (${km(r.dist)}) — tap Undo within 8s`, "Activity");
  };
  const undoDel = () => { if (!del.val) return; clearTimeout(del.val.tm); del.val = null; toast("Session restored", "Activity"); };

  const inspect = (r) => {
    const edit = van.state(false), pts = jArr(r.track), zn = jArr(r.zones);
    const modOpts = MODS.includes(r.mod) ? MODS : [r.mod, ...MODS].filter(Boolean);
    let f = {};
    const openEdit = () => { f = { mod: r.mod, dur: r.dur || 0, dist: r.dist || 0, elev: r.elev || 0, avg_hr: r.avg_hr || 0, max_hr: r.max_hr || 0, watts: r.watts || 0, cad: r.cad || 0, rpe: r.rpe || 5 }; edit.val = true; };
    const fld = (lbl, k, step = "any") => label({ style: "display:grid;gap:.15rem;font-size:.85rem" }, lbl, input({ type: "number", step, value: f[k], oninput: e => { f[k] = +e.target.value || 0; } }));
    const save = async () => {
      await db.run("UPDATE cardio_sessions SET mod=?,dur=?,dist=?,elev=?,avg_hr=?,max_hr=?,watts=?,cad=?,rpe=? WHERE id=?", [f.mod, f.dur, f.dist, f.elev, f.avg_hr, f.max_hr, f.watts, f.cad, f.rpe, r.id], "cardio:log");
      emit("training:load-updated", {
        id: r.id,
        sessionId: r.id,
        mod: f.mod,
        dur: f.dur,
        dist: f.dist,
        elev: f.elev,
        avg_hr: f.avg_hr,
        max_hr: f.max_hr,
        watts: f.watts,
        cad: f.cad,
        rpe: f.rpe,
        ts: r.ts
      });
      ui.closeSheet();
      toast("Session updated", "Activity");
      refresh();
    };
    ui.openSheet({
      title: `${r.mod} · ${dt(r.ts)}`,
      view: div({ style: "display:grid;gap:.6rem" },
        () => edit.val
          ? div({ style: "display:grid;gap:.5rem" },
              div({ style: "display:grid;grid-template-columns:1fr 1fr;gap:.45rem" },
                label({ style: "display:grid;gap:.15rem;font-size:.85rem" }, "Modality", select({ onchange: e => { f.mod = e.target.value; } }, ...modOpts.map(m => option({ value: m, selected: m === f.mod }, m)))),
                fld("Duration (min)", "dur"), fld("Distance (m)", "dist"), fld("Elevation (m)", "elev"),
                fld("Avg HR", "avg_hr", "1"), fld("Max HR", "max_hr", "1"), fld("Watts", "watts", "1"), fld("Cadence", "cad", "1"), fld("RPE (1–10)", "rpe", "1")),
              div({ style: "display:flex;gap:.4rem" }, button({ type: "button", style: "background:var(--ac);color:#fff", onclick: save }, "Save Changes"), button({ type: "button", onclick: () => { edit.val = false; } }, "Cancel")))
          : div({ style: "display:grid;gap:.45rem" },
              div({ style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center" },
                pts.length ? button({ type: "button", style: "background:var(--ac);color:#fff", onclick: () => { emit("cardio:track", { id: r.id, name: `${r.mod} ${dt(r.ts)}`, dist: r.dist, elev: r.elev, pts }); ui.closeSheet(); toast("Track sent to map", "Activity"); } }, "Show on Map") : "",
                button({ type: "button", onclick: openEdit }, "Edit"),
                srcBadge(r.src)),
              small(`Dur: ${r.dur || 0} min · Dist: ${km(r.dist)} · Elev: +${r.elev || 0} m · HR: ${r.avg_hr || "--"}/${r.max_hr || "--"}`),
              small(`Watts: ${r.watts || "--"} · Cad: ${r.cad || "--"} · RPE: ${r.rpe || "--"} · TRIMP: ${r.trimp || 0} · Src: ${r.src || "--"}`),
              small(`Zones: ${zn.length ? zn.map((v, i) => `Z${i + 1}:${v}m`).join(" · ") : "--"}${r.splits ? ` | Splits: ${r.splits}` : ""}`)),
        hr({ style: "border:0;border-top:1px solid var(--bd);margin:.2rem 0" }),
        div({ style: "display:flex;justify-content:flex-end" }, button({ type: "button", style: "color:#dc2626;border:1px solid #dc2626;background:transparent", onclick: () => stageDel(r) }, "Delete Session")))
    });
  };

  const rowBtn = (r) => button({ type: "button", style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;width:100%;text-align:left;padding:.45rem .6rem;border:1px solid var(--bd);background:var(--bg);border-radius:6px", onclick: () => inspect(r) },
    span({ style: "display:inline-flex;align-items:center;flex-wrap:wrap;gap:.25rem" },
      b(r.mod),
      small(`· ${dt(r.ts)}${jArr(r.track).length ? " · GPS" : ""}`),
      srcBadge(r.src)),
    small({ style: "white-space:nowrap" }, `${r.dur || 0}m · ${km(r.dist)} · TRIMP ${r.trimp || 0}`));

  const view = () => section({ style: "display:grid;gap:.5rem" },
    div({ style: "display:grid;gap:.4rem" },
      div({ style: "display:flex;gap:.4rem;align-items:center" },
        input({ type: "search", placeholder: "Search activity…", value: () => q.val, oninput: e => onSearch(e.target.value), style: "flex:1;min-width:8rem" }),
        () => (q.val || mod.val !== "all" || days.val > 0) ? button({ type: "button", style: "font-size:.78rem;padding:.25rem .55rem", onclick: clearFilters }, "Reset") : ""),
      div({ style: "display:flex;gap:.3rem;flex-wrap:wrap;align-items:center" },
        small({ style: "opacity:.7;margin-right:.1rem" }, "Sport:"),
        chip("All", () => mod.val === "all", () => { mod.val = "all"; resetQuery(); }),
        ...MODS.map(m => chip(m, () => mod.val === m, () => { mod.val = mod.val === m ? "all" : m; resetQuery(); }))),
      div({ style: "display:flex;gap:.3rem;flex-wrap:wrap;align-items:center" },
        small({ style: "opacity:.7;margin-right:.1rem" }, "Range:"),
        ...RANGES.map(rg => chip(rg.l, () => days.val === rg.v, () => { days.val = (rg.v !== 0 && days.val === rg.v) ? 0 : rg.v; resetQuery(); })))),
    () => del.val ? div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;padding:.45rem .6rem;border:1px solid var(--ac);border-radius:6px" }, small(`Deleted ${del.val.r.mod} (${dt(del.val.r.ts)})`), button({ type: "button", style: "background:var(--ac);color:#fff", onclick: undoDel }, "Undo")) : "",
    () => {
      const hid = del.val?.r.id;
      const list = rows.val.filter(r => r.id !== hid);
      const effTotal = Math.max(list.length, total.val - (hid && rows.val.some(r => r.id === hid) ? 1 : 0));
      const remaining = Math.max(0, effTotal - list.length);
      return list.length
        ? div({ style: "display:grid;gap:.35rem" },
            ...list.map(rowBtn),
            remaining > 0 ? button({ type: "button", disabled: () => loading.val, onclick: () => queryList({ append: true }) }, () => loading.val ? "Loading…" : `Load More (${remaining} of ${effTotal} left)`) : "")
        : small(loading.val ? "Loading…" : "No matching cardio sessions.");
    });

  const widgetView = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.6rem;border-radius:8px;display:grid;gap:.35rem" },
    div({ style: "display:flex;justify-content:space-between;align-items:center" }, b("Recent Activity"), button({ type: "button", onclick: () => navigate("cardio-activity") }, "View All")),
    () => { const top = recent.val.filter(r => r.id !== del.val?.r.id).slice(0, 5); return top.length ? div({ style: "display:grid;gap:.3rem" }, ...top.map(rowBtn)) : small("No recent workouts yet."); });

  unsubs.push(on("db:changed", d => { if (d?.tag === "cardio:log") refresh(); }));
  init().then(refresh);
  return {
    id: "cardio-activity",
    nav: { id: "cardio-activity", label: "Activity", icon: "📋", view },
    widget: { label: "Recent Activity", view: widgetView },
    dispose() { disposed = true; clearTimeout(searchTm); flushDel(); ui.closeSheet?.(); unsubs.splice(0).forEach(u => u?.()); }
  };
};
