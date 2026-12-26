/**
 * @fileoverview Logs body weight, body fat percentage, and girth measurements while computing 7-day rolling medians and estimated lean body mass (LBM). Initializes and writes idempotently to SQLite kineBody, emits kine:body and biometrics:daily on writes, consumes synced smart-scale weights from unified Health Sync (cardio-sync.js), and provides an optional body-measurement trend sparkline with gentle, non-alarmist 7-day median framing. Ships as a self-contained zero-import cartridge with full view, dashboard widget, and listener cleanup in dispose().
 */
export default (ctx) => {
  const { van, tags, toast, navigate, db, emit, on } = ctx;
  const { section, article, h3, div, input, button, table, tr, th, td, small, strong, p, span, select, option } = tags;
  const cl = [];
  const card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const pill = "display:inline-block;padding:.15rem .5rem;border:1px solid var(--bd);border-radius:999px;font-size:.8rem;opacity:.9";
  const KEYS = ["wt", "bf", "waist", "hip", "chest", "arms", "thighs"];
  const META = {
    wt: ["Weight", "kg"], bf: ["Body Fat", "%"], lean: ["Lean Mass", "kg"],
    waist: ["Waist", "cm"], hip: ["Hip", "cm"], chest: ["Chest", "cm"],
    arms: ["Arms", "cm"], thighs: ["Thighs", "cm"],
  };
  const WEEK = 604800000;
  const rows = van.state([]);
  const showTrend = van.state(false);
  const trendKey = van.state("wt");
  const lastSync = van.state(null);

  const med = (a) => {
    const s = a.filter((x) => Number.isFinite(x) && x > 0).sort((x, y) => x - y);
    if (!s.length) return 0;
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };

  const toTs = (v) => {
    if (typeof v === "number" && Number.isFinite(v)) return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
    if (typeof v === "string" && v) { const t = Date.parse(v); if (Number.isFinite(t)) return t; }
    return Date.now();
  };

  const init = () => db.run(
    "CREATE TABLE IF NOT EXISTS kineBody(id TEXT PRIMARY KEY,ts INTEGER,wt REAL,bf REAL,waist REAL,hip REAL,chest REAL,arms REAL,thighs REAL)",
    [],
    "kine"
  ).catch(() => {});

  const load = async () => {
    rows.val = (await db.query("SELECT * FROM kineBody ORDER BY ts DESC LIMIT 90").catch(() => [])) || [];
  };

  const calcStats = (w, fallbackBf = 0) => {
    if (!w.length) return {};
    const m = (k) => +med(w.map((r) => +r[k])).toFixed(1);
    const wt = m("wt"), bf = m("bf") || fallbackBf;
    return {
      wt, bf, lean: wt ? +(wt * (1 - bf / 100)).toFixed(1) : 0,
      waist: m("waist"), hip: m("hip"), chest: m("chest"), arms: m("arms"), thighs: m("thighs"),
      n: w.length,
    };
  };

  const latestKnownBf = (b = rows.val) => +(b.find((r) => +r.bf > 0)?.bf || 0);

  const med7 = () => {
    const b = rows.val;
    if (!b.length) return {};
    return calcStats(b.filter((r) => r.ts >= b[0].ts - WEEK), latestKnownBf(b));
  };

  const prevMed7 = () => {
    const b = rows.val;
    if (!b.length) return {};
    return calcStats(b.filter((r) => r.ts < b[0].ts - WEEK && r.ts >= b[0].ts - 2 * WEEK), latestKnownBf(b));
  };

  const emitDaily = (wtVal, ts, source = "manual") => {
    const m = med7();
    const weight = wtVal || m.wt || 0;
    emit("kine:body", { wt: weight });
    emit("biometrics:daily", {
      ts,
      date: new Date(ts).toISOString().slice(0, 10),
      weight,
      median7d: m.wt || weight,
      lbm: m.lean || 0,
      bf: m.bf || 0,
      n: m.n || 0,
      source,
    });
  };

  const logBody = async (f) => {
    const vals = KEYS.map((k) => +f[k] || 0);
    if (!vals.some((v) => v > 0)) return toast("Enter at least one measurement");
    const ts = Date.now();
    await db.run(
      "INSERT OR IGNORE INTO kineBody(id,ts,wt,bf,waist,hip,chest,arms,thighs) VALUES(?,?,?,?,?,?,?,?,?)",
      [crypto.randomUUID(), ts, ...vals],
      "kine"
    );
    await load();
    emitDaily(vals[0], ts, "manual");
    toast("Saved anthropometrics");
  };

  const extractScaleSamples = (payload) => {
    if (!payload || typeof payload !== "object") return [];
    const out = [];
    const baseTs = payload.ts ?? payload.timestamp ?? payload.syncedAt ?? payload.date;
    const pushOne = (o) => {
      if (!o || typeof o !== "object") return;
      if (o.type && !/weight|scale|mass|body/i.test(String(o.type))) return;
      const rawLb = o.weightLb ?? o.weightLbs ?? o.wtLb;
      let wt = +(rawLb != null
        ? +rawLb * 0.45359237
        : (o.weightKg ?? o.weight_kg ?? o.weight ?? o.wt ?? (o.type && /weight|mass/i.test(String(o.type)) ? o.value : NaN)));
      if (!Number.isFinite(wt) || wt <= 0) return;
      if (rawLb == null && /^lb/i.test(String(o.unit || o.weightUnit || ""))) wt *= 0.45359237;
      if (wt < 20 || wt > 400) return;
      const bfRaw = +(o.bf ?? o.bodyFat ?? o.body_fat ?? o.bodyFatPct ?? o.fatPct ?? 0);
      const bf = Number.isFinite(bfRaw) && bfRaw > 0 && bfRaw < 80 ? +bfRaw.toFixed(1) : 0;
      const ts = toTs(o.ts ?? o.timestamp ?? o.time ?? o.date ?? o.syncedAt ?? baseTs);
      const extId = o.id ?? o.sampleId ?? o.externalId ?? o.uuid;
      const id = extId ? `sync:${extId}` : `sync:${Math.floor(ts / 60000)}:${wt.toFixed(1)}`;
      out.push({ id, ts, wt: +wt.toFixed(1), bf });
    };
    if (Array.isArray(payload)) payload.forEach(pushOne);
    else {
      pushOne(payload);
      ["scale", "smartScale", "biometrics", "body", "metrics", "weights", "samples", "records", "entries"].forEach((k) => {
        const v = payload[k];
        if (Array.isArray(v)) v.forEach(pushOne);
        else if (v && typeof v === "object") pushOne(v);
      });
    }
    const seen = new Set();
    return out.filter((s) => !seen.has(s.id) && seen.add(s.id));
  };

  const initReady = init().then(load);

  const onHealthSync = async (payload) => {
    const samples = extractScaleSamples(payload);
    if (!samples.length) return;
    await initReady;
    let added = 0, newest = null;
    for (const s of samples) {
      if (rows.val.some((r) => r.id === s.id)) continue;
      const exists = await db.query("SELECT id FROM kineBody WHERE id=?", [s.id]).catch(() => []);
      if (exists && exists.length) continue;
      await db.run(
        "INSERT OR IGNORE INTO kineBody(id,ts,wt,bf,waist,hip,chest,arms,thighs) VALUES(?,?,?,?,?,?,?,?,?)",
        [s.id, s.ts, s.wt, s.bf, 0, 0, 0, 0, 0],
        "kine"
      );
      added++;
      if (!newest || s.ts >= newest.ts) newest = s;
    }
    if (!added || !newest) return;
    await load();
    lastSync.val = { ts: newest.ts, wt: newest.wt };
    emitDaily(newest.wt, newest.ts, "health-sync");
    toast(`Synced smart-scale weight (${newest.wt} kg)`);
  };

  const sub = (ev, fn) => { const u = on(ev, fn); if (typeof u === "function") cl.push(u); };
  sub("db:changed", load);
  ["health:sync", "cardio:sync", "health:scale", "health:weight"].forEach((ev) => sub(ev, onHealthSync));

  const trendFraming = (k = "wt") => {
    const cur = med7()[k], prev = prevMed7()[k], [label, unit] = META[k] || [k, ""];
    if (!cur) return { badge: "No baseline", note: "Log or sync a reading to begin your 7-day median." };
    if (!prev) return { badge: "Baseline", note: "Building your 7-day median — day-to-day scale shifts (±1–2 kg) are normal water and meal variations." };
    const d = +(cur - prev).toFixed(1);
    if (Math.abs(d) < 0.3) return { badge: "Steady", note: `${label} 7-day median is steady (${cur} ${unit}). Daily fluctuations around the median are normal.` };
    const sign = d > 0 ? "+" : "";
    return { badge: `${sign}${d} ${unit} / 7d`, note: `${label} 7-day median shifted gently (${sign}${d} ${unit} vs. prior week) — trust the multi-week curve over single weigh-ins.` };
  };

  const svgEl = (tag, attrs = {}, children = []) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
    children.forEach((c) => el.appendChild(c));
    return el;
  };

  const sparkline = (k) => {
    const b = rows.val, fb = latestKnownBf(b), [label, unit] = META[k] || [k, ""];
    const pts = [...b].reverse().map((r) => {
      const v = k === "lean"
        ? (+r.wt > 0 ? +(+r.wt * (1 - ((+r.bf > 0 ? +r.bf : fb) / 100))).toFixed(1) : 0)
        : (+r[k] || 0);
      return { ts: r.ts, v };
    }).filter((x) => x.v > 0);
    if (pts.length < 2) return small(`Add at least 2 ${label.toLowerCase()} entries to view the optional trend.`);

    const roll = pts.map((p, i) => {
      const w = pts.slice(0, i + 1).filter((q) => q.ts >= p.ts - WEEK).map((q) => q.v);
      return +med(w).toFixed(1);
    });
    const all = [...pts.map((p) => p.v), ...roll];
    const minV = Math.min(...all), maxV = Math.max(...all), mid = (minV + maxV) / 2;
    const span = Math.max(maxV - minV, 2), lo = mid - span * 0.6, hi = mid + span * 0.6;
    const W = 280, H = 72, px = 8, py = 8;
    const t0 = pts[0].ts, t1 = pts[pts.length - 1].ts, tSpan = Math.max(t1 - t0, 1);
    const xAt = (i) => px + (t1 > t0 ? (pts[i].ts - t0) / tSpan : i / (pts.length - 1)) * (W - 2 * px);
    const yAt = (v) => py + (1 - (v - lo) / (hi - lo)) * (H - 2 * py);
    const medLine = roll.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(" ");
    const curY = yAt(roll[roll.length - 1]).toFixed(1);

    const svg = svgEl("svg", {
      viewBox: `0 0 ${W} ${H}`,
      role: "img",
      "aria-label": `${label} 7-day rolling median sparkline`,
      style: "width:100%;max-width:340px;height:72px;display:block;overflow:visible;margin:.35rem 0",
    }, [
      svgEl("line", { x1: px, y1: curY, x2: W - px, y2: curY, stroke: "currentColor", "stroke-opacity": ".16", "stroke-dasharray": "3 3" }),
      ...pts.map((p, i) => svgEl("circle", { cx: xAt(i).toFixed(1), cy: yAt(p.v).toFixed(1), r: "2", fill: "currentColor", "fill-opacity": ".28" })),
      svgEl("polyline", { fill: "none", stroke: "var(--ac,currentColor)", "stroke-width": "2.2", "stroke-linecap": "round", "stroke-linejoin": "round", points: medLine }),
      svgEl("circle", { cx: xAt(roll.length - 1).toFixed(1), cy: curY, r: "3.2", fill: "var(--ac,currentColor)" }),
    ]);

    return div(
      svg,
      small({ style: "opacity:.75;display:block" }, `Solid line: 7-day median · Dots: daily readings · Range: ${minV.toFixed(1)}–${maxV.toFixed(1)} ${unit}`)
    );
  };

  const view = () => {
    const f = Object.fromEntries(KEYS.map((k) => [k, ""]));
    return section(article({ style: card },
      div({ style: `${row};justify-content:space-between` },
        h3({ style: "margin:0" }, "Anthropometrics (7-Day Rolling Medians)"),
        button({ onclick: () => (showTrend.val = !showTrend.val) }, () => (showTrend.val ? "Hide trend" : "Show trend"))
      ),
      () => {
        const m = med7(), trf = trendFraming("wt"), latest = rows.val[0];
        if (!m.n) return p(small("No entries yet. Log measurements below or sync a smart scale via Health Sync."));
        return div({ style: "margin:.5rem 0" },
          div({ style: row },
            strong({ style: "font-size:1.15rem" }, `7-Day Median: ${m.wt} kg`),
            span({ style: pill }, `LBM: ${m.lean} kg`),
            span({ style: pill }, trf.badge)
          ),
          small({ style: "display:block;opacity:.8;margin-top:.25rem" }, trf.note),
          latest && +latest.wt > 0
            ? small({ style: "display:block;opacity:.65;margin-top:.15rem" },
                `Latest single reading: ${latest.wt} kg${lastSync.val ? " · Health Sync active" : ""} (daily scale readings naturally fluctuate)`)
            : span()
        );
      },
      () => showTrend.val
        ? div({ style: "border-top:1px solid var(--bd);padding-top:.5rem;margin:.5rem 0" },
            div({ style: row },
              small("Trend metric:"),
              select({ onchange: (e) => (trendKey.val = e.target.value) },
                ...Object.entries(META).map(([k, [lbl]]) => option({ value: k, selected: trendKey.val === k }, lbl))
              ),
              small({ style: "opacity:.8" }, () => trendFraming(trendKey.val).badge)
            ),
            () => sparkline(trendKey.val)
          )
        : div(),
      div({ style: `${row};margin:.5rem 0` },
        ...KEYS.map((k) => input({ type: "number", step: "0.1", placeholder: k, style: "width:5.5rem", oninput: (e) => (f[k] = e.target.value) })),
        button({ onclick: () => logBody(f) }, "Log")
      ),
      () => {
        const m = med7();
        return div(m.n
          ? table(
              tr(th("Wt"), th("BF%"), th("Lean"), th("Waist"), th("Hip"), th("Chest"), th("Arms"), th("Thighs")),
              tr(td(m.wt), td(m.bf), td(m.lean), td(m.waist), td(m.hip), td(m.chest), td(m.arms), td(m.thighs))
            )
          : small("No entries yet."));
      }
    ));
  };

  const widgetView = () => div({ style: card },
    strong("Body Medians (7d)"),
    p(() => {
      const m = med7();
      if (!m.n) return "No entries";
      const trf = trendFraming("wt");
      return `7d Median: ${m.wt} kg · LBM: ${m.lean} kg (${trf.badge})`;
    }),
    small({ style: "opacity:.75;display:block" }, () => (med7().n ? "7-day median smooths normal daily scale noise." : ""))
  );

  const dispose = () => cl.splice(0).forEach((f) => { try { f(); } catch {} });
  return { id: "kine-body", view, dispose, widget: { label: "Body", view: widgetView } };
};
