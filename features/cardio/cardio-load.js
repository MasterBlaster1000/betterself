/**
 * @fileoverview Computes and renders a 3-tier progressive training load view:
 * - Tier 1: Cross-modality weekly load totals (consuming daily_load_ledger when present, falling back to cardio_sessions so cardio, strength, and kine are unified) plus WHO weekly active minutes.
 * - Tier 2: 7d/28d EWMA pacing, consistency, and volume-progression awareness (life-context aware, without injury-risk alarm framing).
 * - Tier 3: 60-day rolling z-score SVG gated strictly behind the Pro Lab opt-in setting.
 * Publishes backward-compatible harmonized load metrics via null-safe state.cardioLoad and cardio:load events for the unified Readiness/Load Home card (no redundant Home widget registration).
 * Operates as an independently deletable, zero-import cartridge that disposes all listeners cleanly.
 */
export default ({ van, tags, db, state, emit, on }) => {
  const { section, div, select, option, label, input, small, b, span } = tags, unsubs = [];
  const S = van.tags("http://www.w3.org/2000/svg");
  const CARDIO_MODS = ["running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  const MODS = ["all", "cardio", "strength", "kine", ...CARDIO_MODS];
  const MOD_LABELS = { all: "All Modalities", cardio: "Cardio", strength: "Strength", kine: "Kine", HIIT: "HIIT", other: "Other" };
  const COLORS = {
    cardio: "#2563eb", strength: "#ea580c", kine: "#0d9488",
    running: "#2563eb", cycling: "#16a34a", rowing: "#0891b2",
    swimming: "#0284c7", elliptical: "#9333ea", HIIT: "#dc2626",
    walking: "#ca8a04", other: "#64748b"
  };
  const DAY = 864e5, MVPA_TARGET = 150;
  const sess = van.state([]), ledger = van.state([]), filt = van.state("all");
  const proView = van.state(false), dbProLab = van.state(null), ctxFlags = van.state([]);

  const fmtMod = (m) => MOD_LABELS[m] || (m ? m[0].toUpperCase() + m.slice(1) : "Other");
  const dayKey = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const isoDay = (ts = Date.now()) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const parseDayTs = (v) => {
    if (v == null || v === "") return null;
    if (typeof v === "number" && Number.isFinite(v)) return dayKey(v < 1e11 ? v * 1000 : v);
    const s = String(v).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
      const [y, m, d] = s.slice(0, 10).split("-").map(Number);
      return new Date(y, m - 1, d).getTime();
    }
    const num = Number(s);
    if (Number.isFinite(num) && num > 0) return dayKey(num < 1e11 ? num * 1000 : num);
    const parsed = Date.parse(s);
    return Number.isFinite(parsed) ? dayKey(parsed) : null;
  };
  const normMod = (raw) => {
    const s = String(raw || "").trim().toLowerCase();
    if (!s) return "other";
    if (s === "hiit") return "HIIT";
    if (s.startsWith("str") || s === "lifting" || s === "weights" || s === "resistance") return "strength";
    if (s.startsWith("kin") || s === "rehab" || s === "physio" || s === "mobility" || s === "pt") return "kine";
    if (s === "cardio" || CARDIO_MODS.map(x => x.toLowerCase()).includes(s)) return s === "hiit" ? "HIIT" : s;
    return s;
  };
  const isCardioMod = (m) => m === "cardio" || CARDIO_MODS.includes(m);
  const groupOf = (m) => (m === "strength" || m === "kine") ? m : isCardioMod(m) ? "cardio" : "other";
  const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const zScore = (a, v) => {
    if (a.length < 2) return 0;
    const mu = a.reduce((x, y) => x + y, 0) / a.length;
    const sd = Math.sqrt(a.reduce((x, y) => x + (y - mu) ** 2, 0) / (a.length - 1));
    return sd ? +((v - mu) / sd).toFixed(2) : 0;
  };
  const isCalibrated = () => {
    const src = state?.cardioProf?.val?.source;
    return src === "auto_calibrated" || src === "manual";
  };
  const externalProLab = () => {
    const candidates = [
      state?.proLab?.val,
      state?.pro_lab?.val,
      state?.settings?.val?.proLab,
      state?.settings?.val?.pro_lab,
      state?.settings?.val?.["pro-lab"],
      state?.prefs?.val?.proLab,
      state?.prefs?.val?.pro_lab,
      state?.prefs?.val?.["pro-lab"],
      dbProLab.val
    ];
    for (const c of candidates) {
      if (typeof c === "boolean") return c;
    }
    return null;
  };
  const isProLabEnabled = () => {
    const ext = externalProLab();
    return ext !== null ? ext : proView.val;
  };
  const scaleFactor = (rows) => {
    const ratios = rows
      .filter(r => (r.trimp || 0) > 0 && (r.rpe || 0) > 0 && (r.dur || 0) > 0)
      .map(r => r.trimp / (r.rpe * r.dur));
    return ratios.length >= 3 ? Math.max(0.15, Math.min(1.5, median(ratios))) : 0.5;
  };
  const extractLedgerEntries = (rows) => {
    const out = [];
    for (const r of rows || []) {
      const ts = parseDayTs(r.day ?? r.date ?? r.day_iso ?? r.day_key ?? r.ts ?? r.day_ts);
      if (ts == null) continue;
      const modRaw = r.modality ?? r.mod ?? r.domain ?? r.source ?? r.kind ?? r.category ?? r.type;
      if (modRaw != null && String(modRaw).trim() !== "") {
        const mod = normMod(modRaw);
        const load = +(r.load ?? r.load_au ?? r.au ?? r.total_load ?? r.srpe ?? r.trimp ?? r.value ?? r.score ?? 0) || 0;
        if (load > 0) out.push({ ts, mod, load: +load.toFixed(1) });
        continue;
      }
      const wide = [
        ["cardio", r.cardio_load ?? r.cardio_au ?? r.cardio],
        ["strength", r.strength_load ?? r.strength_au ?? r.strength],
        ["kine", r.kine_load ?? r.kine_au ?? r.kine ?? r.rehab_load ?? r.rehab]
      ];
      let sumWide = 0;
      for (const [m, rawV] of wide) {
        const v = +(rawV ?? 0) || 0;
        if (v > 0) { out.push({ ts, mod: m, load: +v.toFixed(1) }); sumWide += v; }
      }
      const tot = +(r.total_load ?? r.total_au ?? r.load ?? r.total ?? 0) || 0;
      if (tot > sumWide + 0.01) {
        out.push({ ts, mod: sumWide === 0 ? "cardio" : "other", load: +(tot - sumWide).toFixed(1) });
      }
    }
    return out.sort((a, b) => a.ts - b.ts);
  };

  const analyze = (allCardioRows, allLedgerRows, mod) => {
    const cardioFiltered = (mod === "all" || mod === "cardio" || mod === "strength" || mod === "kine"
      ? allCardioRows
      : allCardioRows.filter(r => r.mod === mod)
    ).slice().sort((a, b) => a.ts - b.ts);
    const calibrated = isCalibrated(), k = scaleFactor(allCardioRows), today = dayKey(Date.now());
    const n = cardioFiltered.length, cold = n < 21;

    const pts = cardioFiltered.map(s => {
      const srpe = +((s.rpe || 0) * (s.dur || 0)).toFixed(1), tr = +(s.trimp || 0).toFixed(1);
      const load = +((calibrated && tr > 0) ? tr : (srpe > 0 ? srpe * k : tr)).toFixed(1);
      const w = cold ? [] : cardioFiltered.filter(x => x.ts <= s.ts && x.ts >= s.ts - 5184e6);
      return {
        ts: s.ts, mod: s.mod, dur: s.dur || 0, rpe: s.rpe || 0, srpe, tr, load,
        zR: cold ? null : zScore(w.map(x => (x.rpe || 0) * (x.dur || 0)), srpe),
        zT: cold ? null : zScore(w.map(x => x.trimp || 0), tr)
      };
    });

    // Cross-modality load entries: consume daily_load_ledger when present, falling back to cardio_sessions
    const ledgerEntries = extractLedgerEntries(allLedgerRows);
    const ledgerHasCardio = ledgerEntries.some(e => isCardioMod(e.mod));
    let loadEntries = [];
    let source = "cardio_sessions";

    if (mod === "strength" || mod === "kine") {
      loadEntries = ledgerEntries.filter(e => e.mod === mod);
      source = ledgerEntries.length ? "daily_load_ledger" : "cardio_sessions";
    } else if (mod === "all") {
      if (ledgerEntries.length) {
        if (ledgerHasCardio) {
          loadEntries = ledgerEntries;
          source = "daily_load_ledger";
        } else {
          loadEntries = [
            ...pts.map(p => ({ ts: dayKey(p.ts), mod: p.mod || "cardio", load: p.load })),
            ...ledgerEntries
          ].sort((a, b) => a.ts - b.ts);
          source = "daily_load_ledger+cardio_sessions";
        }
      } else {
        loadEntries = pts.map(p => ({ ts: dayKey(p.ts), mod: p.mod || "cardio", load: p.load }));
        source = "cardio_sessions";
      }
    } else if (mod === "cardio") {
      if (ledgerHasCardio) {
        loadEntries = ledgerEntries.filter(e => isCardioMod(e.mod));
        source = "daily_load_ledger";
      } else {
        loadEntries = pts.map(p => ({ ts: dayKey(p.ts), mod: p.mod || "cardio", load: p.load }));
        source = "cardio_sessions";
      }
    } else {
      const modLedger = ledgerEntries.filter(e => e.mod === mod);
      if (modLedger.length) {
        loadEntries = modLedger;
        source = "daily_load_ledger";
      } else {
        loadEntries = pts.map(p => ({ ts: dayKey(p.ts), mod: p.mod || mod, load: p.load }));
        source = "cardio_sessions";
      }
    }

    // Tier 1: WHO Weekly MVPA minutes (cardio) + 7-day cross-modality stacked load
    const weekStart = today - 6 * DAY;
    let modMin = 0, vigMin = 0;
    for (let i = 0; i < cardioFiltered.length; i++) {
      const r = cardioFiltered[i];
      if (r.ts < weekStart) continue;
      let usedZones = false;
      if (calibrated && r.zones) {
        try {
          const z = JSON.parse(r.zones);
          if (Array.isArray(z) && z.length === 5 && z.reduce((a, b) => a + (+b || 0), 0) > 0) {
            modMin += (+z[1] || 0) + (+z[2] || 0);
            vigMin += (+z[3] || 0) + (+z[4] || 0);
            usedZones = true;
          }
        } catch {}
      }
      if (!usedZones) {
        if ((r.rpe || 0) >= 7) vigMin += (r.dur || 0);
        else if ((r.rpe || 0) >= 5) modMin += (r.dur || 0);
      }
    }
    const weeklyMvpaMins = Math.round(modMin + 2 * vigMin);

    const days7 = Array.from({ length: 7 }, (_, i) => ({ day: weekStart + i * DAY, total: 0, byMod: {} }));
    const weeklyByMod = {}, weeklyByGroup = { cardio: 0, strength: 0, kine: 0, other: 0 };
    for (const e of loadEntries) {
      const idx = Math.round((dayKey(e.ts) - weekStart) / DAY);
      if (idx >= 0 && idx < 7) {
        days7[idx].total = +(days7[idx].total + e.load).toFixed(1);
        days7[idx].byMod[e.mod] = +((days7[idx].byMod[e.mod] || 0) + e.load).toFixed(1);
        weeklyByMod[e.mod] = +((weeklyByMod[e.mod] || 0) + e.load).toFixed(1);
        const g = groupOf(e.mod);
        weeklyByGroup[g] = +(weeklyByGroup[g] + e.load).toFixed(1);
      }
    }
    const weeklyTotalLoad = Math.round(days7.reduce((a, d) => a + d.total, 0));

    // Tier 2: 28-day daily buckets -> 7d/28d EWMA pacing & day-to-day consistency awareness
    const uniqueDays = [...new Set(loadEntries.map(e => dayKey(e.ts)))].sort((a, b) => a - b);
    const entryCount = Math.max(uniqueDays.length, mod === "strength" || mod === "kine" ? loadEntries.length : n);
    const spanDays = uniqueDays.length >= 2 ? (uniqueDays[uniqueDays.length - 1] - uniqueDays[0]) / DAY : 0;
    const hasTrend = entryCount >= 6 && spanDays >= 14;
    const start28 = today - 27 * DAY;
    const d28 = Array(28).fill(0);
    for (const e of loadEntries) {
      const idx = Math.round((dayKey(e.ts) - start28) / DAY);
      if (idx >= 0 && idx < 28) d28[idx] += e.load;
    }
    const seed = d28.slice(0, 7).reduce((a, b) => a + b, 0) / 7;
    let e7 = seed, e28 = seed;
    for (let i = 0; i < 28; i++) {
      e7 = 0.25 * d28[i] + 0.75 * e7;
      e28 = (2 / 29) * d28[i] + (27 / 29) * e28;
    }
    const ewma7 = +e7.toFixed(1), ewma28 = +e28.toFixed(1);
    const deltaPct = ewma28 > 0 ? Math.round(((ewma7 - ewma28) / ewma28) * 100) : 0;

    const d7 = d28.slice(-7);
    const mean7 = d7.reduce((a, b) => a + b, 0) / 7;
    const sd7 = Math.sqrt(d7.reduce((a, v) => a + (v - mean7) ** 2, 0) / 6);
    const monotony = mean7 <= 0 ? 0 : sd7 > 0 ? +(mean7 / sd7).toFixed(2) : 9.9;
    let steadyStreak = 0, maxStreak = 0;
    const highFloor = Math.max(25, ewma28 * 1.1);
    for (const v of d7) { steadyStreak = v >= highFloor ? steadyStreak + 1 : 0; maxStreak = Math.max(maxStreak, steadyStreak); }
    const monotonyFlag = hasTrend && ((monotony > 2.0 && mean7 >= 15) || maxStreak >= 4);

    const proEnabled = isProLabEnabled();
    const tier = proEnabled ? "pro" : hasTrend ? "trend" : "baseline";
    const statusLabel = !hasTrend
      ? "Building Baseline"
      : monotonyFlag
        ? "Uniform Effort — Mix Intensities"
        : deltaPct > 20
          ? `Stepping Up Volume (+${deltaPct}%)`
          : deltaPct < -15
            ? `Lighter Week / Taper (${deltaPct}%)`
            : `Consistent Pacing (${deltaPct >= 0 ? "+" : ""}${deltaPct}%)`;

    const pacingNote = !hasTrend
      ? `Baseline mode (${entryCount} entries) — 7d/28d pacing and volume-progression awareness unlock after 14 days and 6 entries.`
      : monotonyFlag
        ? "Recent days have carried a similar daily effort — alternating lighter and fuller sessions supports sustainable pacing and freshness."
        : deltaPct > 20
          ? "7-day volume is trending above your 4-week norm — a neutral pacing cue to check energy, sleep, and session feel as volume progresses."
          : deltaPct < -15
            ? "7-day volume is lighter than your 4-week norm — common during recovery weeks, travel, or planned tapers."
            : "Weekly volume progression is pacing steadily alongside your 4-week norm.";

    const lastPt = pts[pts.length - 1];
    return {
      tier, mod, source, cold, n, entryCount,
      weeklyTotalLoad, weeklyByMod, weeklyByGroup,
      weeklyMvpaMins, mvpaTargetMins: MVPA_TARGET,
      modMin: Math.round(modMin), vigMin: Math.round(vigMin),
      hasTrend, statusLabel, pacingNote, deltaPct, monotony, monotonyFlag, ewma7, ewma28,
      proLabEnabled: proEnabled,
      zScore60d: lastPt ? lastPt.zT ?? lastPt.zR : null,
      days7, pts, series: pts
    };
  };

  const publish = () => {
    const h = analyze(sess.val, ledger.val, filt.val);
    try { if (state?.cardioLoad) state.cardioLoad.val = h; } catch {}
    emit("cardio:load", h);
    return h;
  };

  const refresh = async () => {
    try { sess.val = (await db.query("SELECT ts,mod,dur,rpe,trimp,zones FROM cardio_sessions ORDER BY ts DESC LIMIT 500")) || []; }
    catch {
      try { sess.val = (await db.query("SELECT ts,mod,dur,rpe,trimp FROM cardio_sessions ORDER BY ts DESC LIMIT 500")) || []; }
      catch { sess.val = []; }
    }
    try {
      const cols = (await db.query("PRAGMA table_info(daily_load_ledger)")) || [];
      if (cols.length) {
        const names = cols.map(c => c.name);
        const ordCol = ["day", "date", "day_iso", "day_key", "ts", "day_ts"].find(c => names.includes(c));
        const sql = ordCol
          ? `SELECT * FROM daily_load_ledger ORDER BY ${ordCol} DESC LIMIT 500`
          : "SELECT * FROM daily_load_ledger LIMIT 500";
        ledger.val = (await db.query(sql)) || [];
      } else {
        ledger.val = [];
      }
    } catch { ledger.val = []; }
    try {
      const rRow = (await db.query("SELECT flags FROM cardio_readiness WHERE day=?", [isoDay()]))?.[0];
      const f = JSON.parse(rRow?.flags || "[]");
      if (Array.isArray(f) && JSON.stringify(f) !== JSON.stringify(ctxFlags.val)) ctxFlags.val = f;
    } catch {}
    let foundPro = null;
    for (const tbl of ["settings", "app_settings", "user_settings", "kv"]) {
      try {
        const cols = (await db.query(`PRAGMA table_info(${tbl})`)) || [];
        if (!cols.length) continue;
        const names = cols.map(c => c.name);
        const kCol = ["key", "k", "name", "id"].find(c => names.includes(c));
        const vCol = ["value", "val", "v", "data"].find(c => names.includes(c));
        if (!kCol || !vCol) continue;
        const r = (await db.query(`SELECT ${vCol} AS v FROM ${tbl} WHERE ${kCol} IN ('pro_lab','proLab','pro-lab') LIMIT 1`))?.[0];
        if (r && r.v !== undefined && r.v !== null) {
          const raw = String(r.v).trim().toLowerCase();
          if (["1", "true", "on", "yes"].includes(raw)) foundPro = true;
          else if (["0", "false", "off", "no"].includes(raw)) foundPro = false;
          break;
        }
      } catch {}
    }
    if (dbProLab.val !== foundPro) dbProLab.val = foundPro;
    publish();
  };

  const stackedSvg = (days7) => {
    const W = 360, H = 86, pad = 18, maxD = Math.max(30, ...days7.map(d => d.total));
    const bw = (W - pad * 2) / 7 - 8;
    const dNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return S.svg({ viewBox: `0 0 ${W} ${H}`, style: "width:100%;height:86px;display:block" },
      ...days7.flatMap((d, i) => {
        const x = pad + i * ((W - pad * 2) / 7) + 4;
        let y = H - 16;
        const segs = Object.entries(d.byMod).map(([m, v]) => {
          const h = Math.max(2, (v / maxD) * (H - 26));
          y -= h;
          return S.rect({ x, y, width: bw, height: h, rx: 2, fill: COLORS[m] || "var(--ac)" });
        });
        return [
          ...segs,
          S.text({ x: x + bw / 2, y: H - 4, "text-anchor": "middle", fill: "currentColor", opacity: 0.7, "font-size": 9 }, dNames[new Date(d.day).getDay()])
        ];
      }));
  };

  const proSvg = ({ cold, n, pts }) => {
    const W = 360, H = 110, pad = 22, last = pts.slice(-30);
    if (!last.length) return small("Log cardio sessions to view Pro Lab 60d rolling z-scores.");
    const sx = (i) => pad + (i / Math.max(1, last.length - 1)) * (W - pad * 2);
    const maxL = Math.max(10, ...last.map(p => p.srpe)), maxT = Math.max(10, ...last.map(p => p.tr));
    const yL = (p) => cold ? H - 18 - (p.srpe / maxL) * (H - 34) : H / 2 - Math.max(-2.5, Math.min(2.5, p.zR || 0)) * 16;
    const yT = (p) => cold ? H - 18 - (p.tr / maxT) * (H - 34) : H / 2 - Math.max(-2.5, Math.min(2.5, p.zT || 0)) * 16;
    return div({ style: "border:1px solid var(--bd);background:var(--bg);padding:.5rem;border-radius:6px;display:grid;gap:.3rem" },
      small(cold ? `Pro Lab (${n}/21 cardio sessions to unlock 60d z-scores): Dual-axis sRPE vs. Edward's TRIMP` : `Pro Lab — 60d rolling z-scores (${n} cardio sessions): z_sRPE vs. z_TRIMP`),
      S.svg({ viewBox: `0 0 ${W} ${H}`, style: "width:100%;height:110px;display:block" },
        S.line({ x1: pad, y1: cold ? H - 18 : H / 2, x2: W - pad, y2: cold ? H - 18 : H / 2, stroke: "var(--bd)", "stroke-dasharray": "3 3" }),
        S.polyline({ fill: "none", stroke: "var(--ac)", "stroke-width": 2, points: last.map((p, i) => `${sx(i)},${yL(p)}`).join(" ") }),
        S.polyline({ fill: "none", stroke: "#e67e22", "stroke-width": 2, points: last.map((p, i) => `${sx(i)},${yT(p)}`).join(" ") }),
        ...last.flatMap((p, i) => [S.circle({ cx: sx(i), cy: yL(p), r: 2.5, fill: "var(--ac)" }), S.circle({ cx: sx(i), cy: yT(p), r: 2.5, fill: "#e67e22" })]),
        S.text({ x: 2, y: 12, fill: "var(--ac)", "font-size": 9 }, cold ? `sRPE ${Math.round(maxL)}` : "+2σ"),
        S.text({ x: W - 52, y: 12, fill: "#e67e22", "font-size": 9 }, cold ? `TRIMP ${Math.round(maxT)}` : "zTRIMP")));
  };

  const content = () => {
    const h = analyze(sess.val, ledger.val, filt.val);
    const pct = Math.min(100, Math.round((h.weeklyMvpaMins / h.mvpaTargetMins) * 100));
    const rem = Math.max(0, h.mvpaTargetMins - h.weeklyMvpaMins);
    const usedMods = Object.keys(h.weeklyByMod);
    const flags = ctxFlags.val || [];
    const protectTags = flags.filter(f => ["illness", "injury", "taper", "travel"].includes(f));
    const isProtected = protectTags.length > 0;
    const extPro = externalProLab();
    const proOn = extPro !== null ? extPro : proView.val;
    const groupParts = [
      h.weeklyByGroup.cardio > 0 ? `Cardio ${Math.round(h.weeklyByGroup.cardio)}` : null,
      h.weeklyByGroup.strength > 0 ? `Strength ${Math.round(h.weeklyByGroup.strength)}` : null,
      h.weeklyByGroup.kine > 0 ? `Kine ${Math.round(h.weeklyByGroup.kine)}` : null,
      h.weeklyByGroup.other > 0 ? `Other ${Math.round(h.weeklyByGroup.other)}` : null
    ].filter(Boolean);

    return div({ style: "display:grid;gap:.5rem" },
      // Tier 1: Cross-Modality Weekly Load & WHO Active Minutes
      div({ style: "border:1px solid var(--bd);background:var(--bg);padding:.55rem;border-radius:6px;display:grid;gap:.35rem" },
        div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
          b(`Weekly Load: ${h.weeklyTotalLoad} AU`),
          small(groupParts.length ? groupParts.join(" · ") : "No sessions logged in the last 7 days")),
        stackedSvg(h.days7),
        usedMods.length
          ? div({ style: "display:flex;gap:.5rem;flex-wrap:wrap" },
              ...usedMods.map(m => small(
                span({ style: `display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:4px;background:${COLORS[m] || "var(--ac)"}` }),
                `${fmtMod(m)} (${Math.round(h.weeklyByMod[m])})`)))
          : small("Log cardio, strength, or kine sessions to populate your 7-day load breakdown."),
        div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap;margin-top:.15rem" },
          small(b(`WHO Weekly Active: ${h.weeklyMvpaMins} / ${h.mvpaTargetMins} min`)),
          small(`${h.modMin}m mod · ${h.vigMin}m vig (2x)`)),
        div({ style: "height:8px;border-radius:99px;background:var(--bd);overflow:hidden" },
          div({ style: `height:100%;width:${pct}%;background:var(--ac);transition:width .25s` })),
        small(isProtected
          ? `Context mode (${protectTags.join(", ")}) active — weekly baseline targets are flexible.`
          : rem > 0
            ? `${rem} moderate min (or ${Math.ceil(rem / 2)} vigorous min) remaining toward the 150-min WHO weekly baseline.`
            : "Weekly WHO 150-min baseline reached.")),

      // Tier 2: 7d vs 28d EWMA Pacing, Consistency & Volume-Progression Awareness
      h.hasTrend
        ? div({ style: "border:1px solid var(--bd);background:var(--bg);padding:.55rem;border-radius:6px;display:grid;gap:.2rem" },
            div({ style: "display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.4rem" },
              b(isProtected ? `Context Mode (${protectTags.join(", ")})` : h.statusLabel),
              small(`7d EWMA ${h.ewma7} · 28d EWMA ${h.ewma28} · Consistency ${h.monotony}`)),
            small(isProtected
              ? "Volume-progression and pacing cues are paused while your life-context mode is active."
              : h.pacingNote))
        : small(h.pacingNote),

      // Tier 3: 60-Day Rolling Z-Score SVG gated behind Pro Lab opt-in setting
      proOn ? proSvg(h) : "",
      extPro === null
        ? label({ style: "font-size:.78rem;opacity:.75;display:flex;align-items:center;gap:.3rem;cursor:pointer;justify-self:end" },
            input({ type: "checkbox", checked: () => proView.val, onchange: e => { proView.val = e.target.checked; publish(); } }),
            "Pro Lab opt-in: 60d Rolling Z-Scores")
        : (!proOn ? small({ style: "opacity:.7;justify-self:end" }, "60d rolling z-scores unlock when Pro Lab opt-in is enabled in Settings.") : ""));
  };

  const view = () => section({ style: "display:grid;gap:.45rem" },
    div({ style: "display:flex;gap:.45rem;align-items:center;flex-wrap:wrap" },
      b("Training Load:"),
      select({ value: () => filt.val, onchange: e => { filt.val = e.target.value; refresh(); } },
        ...MODS.map(m => option({ value: m, selected: () => filt.val === m }, fmtMod(m))))),
    content);

  unsubs.push(
    on("db:changed", (d) => {
      const tag = String(d?.tag || "");
      if (!tag || tag === "cardio:log" || /ledger|load|strength|kine|setting|pro/i.test(tag)) refresh();
    }),
    on("cardio:prof", () => refresh()),
    on("cardio:readiness", (d) => {
      const next = Array.isArray(d?.flags) ? d.flags : [];
      if (JSON.stringify(next) !== JSON.stringify(ctxFlags.val)) ctxFlags.val = next;
    })
  );
  refresh();
  return { id: "cardio-load", view, dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
