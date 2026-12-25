/**
- @fileoverview Consolidates workout history, telemetry inspection, and session CRUD into a unified SQL-filtered, paginated activity log paired with an independent recent-activity dashboard widget.
- Queries SQLite cardio_sessions with unbounded LIMIT/OFFSET pagination, Oat sheet in-place editing, 8-second deferred Undo deletion, cardio:log db:changed synchronization, and cardio:track emission for GPS map views.
- Operates as an air-gapped, zero-import cartridge that flushes pending deletions, clears search timers, closes active sheets, and unsubscribes all runtime listeners in dispose().
 */
export default ({ van, tags, toast, navigate, ui, db, emit, on }) => {
  const { section, article, div, input, select, option, button, label, hr, b, small, span } = tags, unsubs = [];
  const MODS = ["running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  const PAGE = 25;
  const rows = van.state([]), recent = van.state([]), total = van.state(0), loading = van.state(false);
  const q = van.state(""), mod = van.state("all"), days = van.state(0), del = van.state(null);
  let searchTm = null, reqSeq = 0;

  const dt = (ts) => ts ? new Date(ts).toISOString().slice(0, 10) : "--", km = (m) => `${((+m || 0) / 1e3).toFixed(2)} km`;
  const jArr = (s) => { try { const a = JSON.parse(s || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", [], "cardio:init");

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
    try { recent.val = (await db.query("SELECT * FROM cardio_sessions ORDER BY ts DESC LIMIT 6")) || []; } catch { recent.val = []; }
  };

  const queryList = async ({ append = false, keepCount = false } = {}) => {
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
      if (seq !== reqSeq) return;
      total.val = Number(cntRes?.[0]?.n ?? Object.values(cntRes?.[0] || {})[0] ?? 0);
      const list = pageRes || [];
      rows.val = append ? [...rows.val, ...list] : list;
    } catch {
      if (seq === reqSeq && !append) { rows.val = []; total.val = 0; }
    } finally {
      if (seq === reqSeq) loading.val = false;
    }
  };

  const refresh = () => Promise.all([queryList({ keepCount: true }), loadRecent()]);
  const resetQuery = () => queryList({ append: false, keepCount: false });
  const onSearch = (val) => {
    q.val = val;
    clearTimeout(searchTm);
    searchTm = setTimeout(resetQuery, 150);
  };

  const commitDel = (id) => db.run("DELETE FROM cardio_sessions WHERE id=?", [id], "cardio:log").then(refresh);
  const flushDel = () => { const p = del.val; if (!p) return; clearTimeout(p.tm); del.val = null; commitDel(p.r.id); };
  const stageDel = (r) => { flushDel(); ui.closeSheet(); del.val = { r, tm: setTimeout(() => { del.val = null; commitDel(r.id); }, 8e3) }; toast(`Deleted ${r.mod} (${km(r.dist)}) — tap Undo within 8s`, "Activity"); };
  const undoDel = () => { if (!del.val) return; clearTimeout(del.val.tm); del.val = null; toast("Session restored", "Activity"); };

  const inspect = (r) => {
    const edit = van.state(false), pts = jArr(r.track), zn = jArr(r.zones);
    let f = {};
    const openEdit = () => { f = { mod: r.mod, dur: r.dur || 0, dist: r.dist || 0, elev: r.elev || 0, avg_hr: r.avg_hr || 0, max_hr: r.max_hr || 0, watts: r.watts || 0, cad: r.cad || 0, rpe: r.rpe || 5 }; edit.val = true; };
    const fld = (lbl, k, step = "any") => label({ style: "display:grid;gap:.15rem;font-size:.85rem" }, lbl, input({ type: "number", step, value: f[k], oninput: e => { f[k] = +e.target.value || 0; } }));
    const save = async () => { await db.run("UPDATE cardio_sessions SET mod=?,dur=?,dist=?,elev=?,avg_hr=?,max_hr=?,watts=?,cad=?,rpe=? WHERE id=?", [f.mod, f.dur, f.dist, f.elev, f.avg_hr, f.max_hr, f.watts, f.cad, f.rpe, r.id], "cardio:log"); ui.closeSheet(); toast("Session updated", "Activity"); refresh(); };
    ui.openSheet({
      title: `${r.mod} · ${dt(r.ts)}`,
      view: div({ style: "display:grid;gap:.6rem" },
        () => edit.val
          ? div({ style: "display:grid;gap:.5rem" },
              div({ style: "display:grid;grid-template-columns:1fr 1fr;gap:.45rem" },
                label({ style: "display:grid;gap:.15rem;font-size:.85rem" }, "Modality", select({ onchange: e => { f.mod = e.target.value; } }, ...MODS.map(m => option({ value: m, selected: m === f.mod }, m)))),
                fld("Duration (min)", "dur"), fld("Distance (m)", "dist"), fld("Elevation (m)", "elev"),
                fld("Avg HR", "avg_hr", "1"), fld("Max HR", "max_hr", "1"), fld("Watts", "watts", "1"), fld("Cadence", "cad", "1"), fld("RPE (1–10)", "rpe", "1")),
              div({ style: "display:flex;gap:.4rem" }, button({ type: "button", style: "background:var(--ac);color:#fff", onclick: save }, "Save Changes"), button({ type: "button", onclick: () => { edit.val = false; } }, "Cancel")))
          : div({ style: "display:grid;gap:.45rem" },
              div({ style: "display:flex;gap:.4rem;flex-wrap:wrap" },
                pts.length ? button({ type: "button", style: "background:var(--ac);color:#fff", onclick: () => { emit("cardio:track", { id: r.id, name: `${r.mod} ${dt(r.ts)}`, dist: r.dist, elev: r.elev, pts }); ui.closeSheet(); toast("Track sent to map", "Activity"); } }, "Show on Map") : "",
                button({ type: "button", onclick: openEdit }, "Edit")),
              small(`Dur: ${r.dur || 0} min · Dist: ${km(r.dist)} · Elev: +${r.elev || 0} m · HR: ${r.avg_hr || "--"}/${r.max_hr || "--"}`),
              small(`Watts: ${r.watts || "--"} · Cad: ${r.cad || "--"} · RPE: ${r.rpe || "--"} · TRIMP: ${r.trimp || 0} · Src: ${r.src || "--"}`),
              small(`Zones: ${zn.length ? zn.map((v, i) => `Z${i + 1}:${v}m`).join(" · ") : "--"}${r.splits ? ` | Splits: ${r.splits}` : ""}`)),
        hr({ style: "border:0;border-top:1px solid var(--bd);margin:.2rem 0" }),
        div({ style: "display:flex;justify-content:flex-end" }, button({ type: "button", style: "color:#dc2626;border:1px solid #dc2626;background:transparent", onclick: () => stageDel(r) }, "Delete Session")))
    });
  };

  const rowBtn = (r) => button({ type: "button", style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;width:100%;text-align:left;padding:.45rem .6rem;border:1px solid var(--bd);background:var(--bg);border-radius:6px", onclick: () => inspect(r) },
    span(b(r.mod), small(` · ${dt(r.ts)}${jArr(r.track).length ? " · GPS" : ""}`)), small(`${r.dur || 0}m · ${km(r.dist)} · TRIMP ${r.trimp || 0}`));

  const view = () => section({ style: "display:grid;gap:.5rem" },
    div({ style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center" },
      input({ type: "search", placeholder: "Search activity…", value: () => q.val, oninput: e => onSearch(e.target.value), style: "flex:1;min-width:8rem" }),
      select({ onchange: e => { mod.val = e.target.value; resetQuery(); } }, option({ value: "all" }, "All sports"), ...MODS.map(m => option({ value: m }, m))),
      select({ onchange: e => { days.val = +e.target.value; resetQuery(); } }, option({ value: 0 }, "All time"), option({ value: 7 }, "7d"), option({ value: 30 }, "30d"), option({ value: 90 }, "90d"), option({ value: 365 }, "1y"))),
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
    dispose() { clearTimeout(searchTm); flushDel(); ui.closeSheet?.(); unsubs.splice(0).forEach(u => u?.()); }
  };
};
