export default ({ van, tags, db, ui, toast, state, emit, on }) => {
  const { article, section, header, form, input, select, option, button, small, strong, meter, table, thead, tbody, tr, th, td, div } = tags;
  const N = 28, seen = new Set(), rows = van.state([]), insights = van.state([]);
  const M = [["sleep_min", "Next-Night Sleep", "m"], ["sleep_qual", "Sleep Quality", "pt"], ["rmssd_raw", "Next-AM RMSSD", "ms"]];
  const nextDay = d => new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10), mu = a => a.reduce((s, v) => s + v, 0) / a.length;
  const parseSets = s => { try { const o = typeof s === "object" && s ? s : JSON.parse(s); return o && typeof o === "object" ? o : {}; } catch { return Object.fromEntries(String(s || "").split(",").map(p => p.split(":")).filter(([k, v]) => k?.trim() && +v).map(([k, v]) => [k.trim(), +v])); } };
  const whiten = a => {
    const m = mu(a), c = a.map(v => v - m), [num, den] = c.slice(1).reduce(([n, d], v, i) => [n + v * c[i], d + c[i] ** 2], [0, 0]);
    const phi = den > 1e-9 ? Math.max(-0.95, Math.min(0.95, num / den)) : 0;
    return { phi, e: c.slice(1).map((v, i) => v - phi * c[i]) };
  };
  const analyze = list => {
    const by = new Map(list.map(r => [r.day, r]));
    const res = M.map(([k, lbl, u]) => {
      const p = list.flatMap(r => { const nx = by.get(nextDay(r.day)); return r.srpe_load != null && nx?.[k] != null ? [[+r.srpe_load, +nx[k]]] : []; });
      if (p.length < N) return { k, lbl, u, n: p.length, gated: true };
      const wx = whiten(p.map(d => d[0])), wy = whiten(p.map(d => d[1])), mx = mu(wx.e), my = mu(wy.e);
      const [sxy, sxx, syy] = wx.e.reduce(([a, b, c], v, i) => { const dx = v - mx, dy = wy.e[i] - my; return [a + dx * dy, b + dx * dx, c + dy * dy]; }, [0, 0, 0]);
      const r = sxx > 1e-9 && syy > 1e-9 ? Math.max(-0.9999, Math.min(0.9999, sxy / Math.sqrt(sxx * syy))) : 0;
      const df = wx.e.length - 2, t = Math.abs(r) * Math.sqrt(df / (1 - r * r));
      const z = (t * (1 - 1 / (4 * df)) / Math.sqrt(1 + (t * t) / (2 * df))) / Math.SQRT2, c = 1 / (1 + 0.3275911 * z);
      const pv = Math.min(1, c * (0.254829592 + c * (-0.284496736 + c * (1.421413741 + c * (-1.453152027 + 1.061405429 * c)))) * Math.exp(-z * z));
      return { k, lbl, u, n: p.length, gated: false, r, b: sxx > 1e-9 ? (sxy / sxx) * 100 : 0, phi: [wx.phi, wy.phi], p: pv, q: 1, sig: false };
    });
    const ok = res.filter(x => !x.gated).sort((a, b) => a.p - b.p);
    for (let i = ok.length - 1, prev = 1; i >= 0; i--) ok[i].q = prev = Math.min(prev, (ok[i].p * ok.length) / (i + 1)), ok[i].sig = ok[i].q < 0.05;
    return res;
  };
  const ready = Promise.all([db.run(`CREATE TABLE IF NOT EXISTS training_load_events(id TEXT PRIMARY KEY,day TEXT NOT NULL,source TEXT NOT NULL,srpe_load REAL NOT NULL,edwards_trimp REAL NOT NULL,hard_sets_by_muscle TEXT NOT NULL,duration_min REAL NOT NULL,post_session_fatigue REAL NOT NULL,ts INTEGER NOT NULL)`), db.run(`CREATE TABLE IF NOT EXISTS daily_load_ledger(id TEXT PRIMARY KEY,day TEXT UNIQUE NOT NULL,srpe_load REAL,edwards_trimp REAL,hard_sets_by_muscle TEXT DEFAULT '{}',duration_min REAL,post_session_fatigue REAL,sleep_min REAL,sleep_qual REAL,rmssd_raw REAL,updated_at INTEGER NOT NULL)`)]);
  const refresh = async () => {
    await ready;
    const data = await db.query(`SELECT * FROM daily_load_ledger ORDER BY day ASC`), out = analyze(data);
    rows.val = data; insights.val = out; if (state.loadInsights) state.loadInsights.val = out;
    emit("analytics:load_insights", { minN: N, pipeline: "AR1-prewhitened+BH-FDR", insights: out });
  };
  const ingestLoad = async (ev, pub = false) => {
    await ready;
    const id = ev.id || crypto.randomUUID(), day = (ev.day || new Date().toISOString()).slice(0, 10), ts = ev.ts || Date.now();
    if (seen.has(id)) return; seen.add(id);
    const c = { id, day, source: ev.source || "Strength", srpe_load: +ev.srpe_load || 0, edwards_trimp: +ev.edwards_trimp || 0, hard_sets_by_muscle: parseSets(ev.hard_sets_by_muscle), duration_min: +ev.duration_min || 0, post_session_fatigue: +ev.post_session_fatigue || 0, ts };
    await db.run(`INSERT OR IGNORE INTO training_load_events VALUES(?,?,?,?,?,?,?,?,?)`, [id, day, c.source, c.srpe_load, c.edwards_trimp, JSON.stringify(c.hard_sets_by_muscle), c.duration_min, c.post_session_fatigue, ts], "load:ev");
    const evs = await db.query(`SELECT * FROM training_load_events WHERE day=?`, [day]), sets = {};
    let srpe = 0, trimp = 0, dur = 0, fat = 0;
    for (const e of evs) { srpe += e.srpe_load; trimp += e.edwards_trimp; dur += e.duration_min; fat += e.post_session_fatigue; for (const [m, v] of Object.entries(parseSets(e.hard_sets_by_muscle))) sets[m] = (sets[m] || 0) + v; }
    await db.run(`INSERT INTO daily_load_ledger(id,day,srpe_load,edwards_trimp,hard_sets_by_muscle,duration_min,post_session_fatigue,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET srpe_load=excluded.srpe_load,edwards_trimp=excluded.edwards_trimp,hard_sets_by_muscle=excluded.hard_sets_by_muscle,duration_min=excluded.duration_min,post_session_fatigue=excluded.post_session_fatigue,updated_at=excluded.updated_at`, [crypto.randomUUID(), day, srpe, trimp, JSON.stringify(sets), dur, evs.length ? +(fat / evs.length).toFixed(2) : null, ts], "load:day");
    if (pub) emit("training:load", c);
  };
  const ingestBio = async ev => {
    await ready;
    const day = (ev.day || new Date().toISOString()).slice(0, 10), num = v => v === "" || v == null ? null : +v;
    await db.run(`INSERT INTO daily_load_ledger(id,day,sleep_min,sleep_qual,rmssd_raw,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET sleep_min=COALESCE(excluded.sleep_min,sleep_min),sleep_qual=COALESCE(excluded.sleep_qual,sleep_qual),rmssd_raw=COALESCE(excluded.rmssd_raw,rmssd_raw),updated_at=excluded.updated_at`, [crypto.randomUUID(), day, num(ev.sleep_min), num(ev.sleep_qual), num(ev.rmssd_raw), Date.now()], "bio:day");
  };
  const unsubs = [...["strength:load", "cardio:load", "recovery:load", "training:load"].map(t => on(t, e => e && !seen.has(e.id) && ingestLoad({ source: t.split(":")[0], ...e }).then(refresh))), ...["sleep:daily", "hrv:daily", "biometrics:daily"].map(t => on(t, e => e && ingestBio(e).then(refresh))), on("db:changed", refresh)];
  const fld = (n, p, t = "number") => input({ name: n, type: t, ...(t === "number" ? { step: "any" } : {}), placeholder: p });
  const openLog = () => ui.openSheet({ title: "Emit TrainingLoadEvent / Bio", view: () => form({ style: "display:grid;gap:.5rem", onsubmit: async e => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); if (f.srpe_load || f.edwards_trimp || f.duration_min) await ingestLoad(f, true); if (f.sleep_min || f.sleep_qual || f.rmssd_raw) await ingestBio(f); await refresh(); ui.closeSheet(); toast("Ledger synced", "Load × Bio", { variant: "success" }); } }, div({ style: "display:grid;grid-template-columns:1fr 1fr;gap:.5rem" }, input({ name: "day", type: "date", value: new Date().toISOString().slice(0, 10) }), select({ name: "source" }, ...["Strength", "Cardio", "Recovery"].map(s => option({ value: s }, s)))), div({ style: "display:grid;grid-template-columns:1fr 1fr;gap:.5rem" }, fld("srpe_load", "sRPE (AU)"), fld("edwards_trimp", "Edwards TRIMP"), fld("duration_min", "Duration (m)"), fld("post_session_fatigue", "Fatigue 1-10")), fld("hard_sets_by_muscle", "Hard sets (quads:4,back:3)", "text"), div({ style: "display:grid;grid-template-columns:1fr 1fr 1fr;gap:.5rem" }, fld("sleep_min", "Sleep (m)"), fld("sleep_qual", "Quality"), fld("rmssd_raw", "Raw RMSSD")), button({ type: "submit", style: "background:var(--ac);color:var(--bg)" }, "Commit")) });
  const card = x => article({ style: `background:var(--bg);border:1px solid ${x.sig ? "var(--ac)" : "var(--bd)"};padding:.6rem .75rem;border-radius:.5rem` }, div({ style: "display:flex;justify-content:space-between;gap:.5rem" }, strong(x.lbl), small({ style: x.sig ? "color:var(--ac);font-weight:600" : "opacity:.7" }, x.gated ? `${x.n}/${N}d gated` : x.sig ? `FDR q=${x.q.toFixed(3)}` : `n.s. q=${x.q.toFixed(2)}`)), x.gated ? meter({ min: 0, max: N, value: x.n, style: "width:100%" }) : small(`+100 sRPE → ${x.b >= 0 ? "+" : ""}${x.b.toFixed(1)}${x.u} · r=${x.r.toFixed(2)} · n=${x.n} · φ=${x.phi.map(v => v.toFixed(2)).join("/")}`));
  return refresh(), { id: "load-ledger", dispose: () => { unsubs.forEach(u => u?.()); seen.clear(); }, tab: { id: "load-ledger", label: "Load Ledger", icon: "⚡", order: 35, layout: "standard", view: () => section({ style: "display:grid;gap:.75rem" }, header({ style: "display:flex;justify-content:space-between;align-items:center" }, div(strong("Load × Biometrics"), small({ style: "display:block;opacity:.7" }, "Daily sRPE → Next-Night Sleep & Raw AM RMSSD · AR(1)+FDR")), button({ onclick: openLog, style: "border:1px solid var(--bd)" }, "+ Log")), () => div({ style: "display:grid;gap:.5rem" }, ...insights.val.map(card)), () => table({ style: "width:100%;font-size:.85rem" }, thead(tr(...["Day", "sRPE", "TRIMP", "Fat", "Sleep", "RMSSD"].map(h => th(h)))), tbody(...rows.val.slice(-7).reverse().map(r => tr(td(r.day.slice(5)), td(r.srpe_load ?? "—"), td(r.edwards_trimp ?? "—"), td(r.post_session_fatigue ?? "—"), td(r.sleep_min ?? "—"), td(r.rmssd_raw ?? "—")))))) }, widget: { label: "Load × Bio", view: () => div(() => { const top = insights.val.find(x => x.sig) || insights.val[0]; return top ? card(top) : small("Awaiting paired days…"); }) }, action: { label: "Log Load", icon: "+", run: openLog }, command: { label: "Emit TrainingLoadEvent", group: "Fitness", keywords: ["srpe", "trimp", "rmssd", "sleep", "hrv", "fdr"], run: openLog } };
};
