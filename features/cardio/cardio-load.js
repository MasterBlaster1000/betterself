/**
 * @fileoverview Computes and renders a 3-tier progressive cardio load view: Day-1 WHO weekly intensity minutes & stacked modality effort, Week-2 7d/28d EWMA trends & Foster Monotony guardrails aware of life-context modes (illness, injury, travel, taper), and a strictly opt-in Pro Analytics 60-day rolling z-score SVG.
 * Queries SQLite cardio_sessions on cardio:log updates and publishes backward-compatible harmonized load metrics via null-safe state.cardioLoad and cardio:load events.
 * Operates as an independently deletable, zero-import cartridge that disposes all listeners cleanly.
 */
export default ({ van, tags, db, state, emit, on }) => {
  const { section, div, select, option, label, input, small, b, span } = tags, unsubs = [];
  const S = van.tags("http://www.w3.org/2000/svg");
  const MODS = ["all", "running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  const COLORS = { running: "#2563eb", cycling: "#16a34a", rowing: "#0891b2", swimming: "#0284c7", elliptical: "#9333ea", HIIT: "#dc2626", walking: "#ca8a04" };
  const DAY = 864e5, MVPA_TARGET = 150;
  const sess = van.state([]), filt = van.state("all"), proView = van.state(false), ctxFlags = van.state([]);

  const dayKey = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const isoDay = (ts = Date.now()) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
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
  const scaleFactor = (rows) => {
    const ratios = rows
      .filter(r => (r.trimp || 0) > 0 && (r.rpe || 0) > 0 && (r.dur || 0) > 0)
      .map(r => r.trimp / (r.rpe * r.dur));
    return ratios.length >= 3 ? Math.max(0.15, Math.min(1.5, median(ratios))) : 0.5;
  };
  const analyze = (allRows, mod) => {
    const rows = (mod === "all" ? allRows : allRows.filter(r => r.mod === mod)).slice().sort((a, b) => a.ts - b.ts);
    const calibrated = isCalibrated(), k = scaleFactor(allRows), today = dayKey(Date.now());
    const n = rows.length, cold = n < 21;

    const pts = rows.map(s => {
      const srpe = +((s.rpe || 0) * (s.dur || 0)).toFixed(1), tr = +(s.trimp || 0).toFixed(1);
      const load = +((calibrated && tr > 0) ? tr : (srpe > 0 ? srpe * k : tr)).toFixed(1);
      const w = cold ? [] : rows.filter(x => x.ts <= s.ts && x.ts >= s.ts - 5184e6);
      return {
        ts: s.ts, mod: s.mod, dur: s.dur || 0, rpe: s.rpe || 0, srpe, tr, load,
        zR: cold ? null : zScore(w.map(x => (x.rpe || 0) * (x.dur || 0)), srpe),
        zT: cold ? null : zScore(w.map(x => x.trimp || 0), tr)
      };
    });

    // Tier 1: WHO Weekly MVPA minutes (last 7 days) + 7-day modality stacked buckets
    const weekStart = today - 6 * DAY;
    let modMin = 0, vigMin = 0;
    const days7 = Array.from({ length: 7 }, (_, i) => ({ day: weekStart + i * DAY, total: 0, byMod: {} }));
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i], p = pts[i];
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
      const idx = Math.floor((dayKey(r.ts) - weekStart) / DAY);
      if (idx >= 0 && idx < 7) {
        days7[idx].total += p.load;
        days7[idx].byMod[r.mod] = (days7[idx].byMod[r.mod] || 0) + p.load;
      }
    }
    const weeklyMvpaMins = Math.round(modMin + 2 * vigMin);

    // Tier 2: 28-day daily buckets -> 7d/28d EWMA & Foster Monotony
    const spanDays = n >= 2 ? (rows[n - 1].ts - rows[0].ts) / DAY : 0;
    const hasTrend = n >= 6 && spanDays >= 14;
    const start28 = today - 27 * DAY;
    const d28 = Array(28).fill(0);
    for (let i = 0; i < pts.length; i++) {
      const idx = Math.floor((dayKey(pts[i].ts) - start28) / DAY);
      if (idx >= 0 && idx < 28) d28[idx] += pts[i].load;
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
    let hardStreak = 0, maxStreak = 0;
    const hardFloor = Math.max(25, ewma28 * 1.1);
    for (const v of d7) { hardStreak = v >= hardFloor ? hardStreak + 1 : 0; maxStreak = Math.max(maxStreak, hardStreak); }
    const monotonyFlag = hasTrend && ((monotony > 2.0 && mean7 >= 15) || maxStreak >= 4);

    const tier = proView.val ? "pro" : hasTrend ? "trend" : "baseline";
    const statusLabel = !hasTrend
      ? "Building Baseline"
      : monotonyFlag
        ? "High Monotony — Vary Effort"
        : deltaPct > 20
          ? `Rapid Ramp (+${deltaPct}%)`
          : deltaPct < -15
            ? `Recovery / Taper (${deltaPct}%)`
            : `Steady Build (${deltaPct >= 0 ? "+" : ""}${deltaPct}%)`;

    const lastPt = pts[pts.length - 1];
    return {
      tier, mod, cold, n, weeklyMvpaMins, mvpaTargetMins: MVPA_TARGET,
      modMin: Math.round(modMin), vigMin: Math.round(vigMin),
      hasTrend, statusLabel, deltaPct, monotony, monotonyFlag, ewma7, ewma28,
      zScore60d: lastPt ? lastPt.zT ?? lastPt.zR : null,
      days7, pts, series: pts
    };
  };

  const refresh = async () => {
    try { sess.val = (await db.query("SELECT ts,mod,dur,rpe,trimp,zones FROM cardio_sessions ORDER BY ts DESC LIMIT 500")) || []; }
    catch {
      try { sess.val = (await db.query("SELECT ts,mod,dur,rpe,trimp FROM cardio_sessions ORDER BY ts DESC LIMIT 500")) || []; }
      catch { sess.val = []; }
    }
    try {
      const rRow = (await db.query("SELECT flags FROM cardio_readiness WHERE day=?", [isoDay()]))?.[0];
      const f = JSON.parse(rRow?.flags || "[]");
      if (Array.isArray(f) && JSON.stringify(f) !== JSON.stringify(ctxFlags.val)) ctxFlags.val = f;
    } catch {}
    const h = analyze(sess.val, filt.val);
    try { if (state?.cardioLoad) state.cardioLoad.val = h; } catch {}
    emit("cardio:load", h);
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
    if (!last.length) return small("Log workouts to view Pro Analytics.");
    const sx = (i) => pad + (i / Math.max(1, last.length - 1)) * (W - pad * 2);
    const maxL = Math.max(10, ...last.map(p => p.srpe)), maxT = Math.max(10, ...last.map(p => p.tr));
    const yL = (p) => cold ? H - 18 - (p.srpe / maxL) * (H - 34) : H / 2 - Math.max(-2.5, Math.min(2.5, p.zR)) * 16;
    const yT = (p) => cold ? H - 18 - (p.tr / maxT) * (H - 34) : H / 2 - Math.max(-2.5, Math.min(2.5, p.zT)) * 16;
    return div({ style: "border:1px solid var(--bd);background:var(--bg);padding:.5rem;border-radius:6px;display:grid;gap:.3rem" },
      small(cold ? `Pro View (${n}/21 sessions to unlock 60d z-scores): Dual-axis sRPE vs. Edward's TRIMP` : `Pro View — 60d rolling z-scores (${n} sessions): z_sRPE vs. z_TRIMP`),
      S.svg({ viewBox: `0 0 ${W} ${H}`, style: "width:100%;height:110px;display:block" },
        S.line({ x1: pad, y1: cold ? H - 18 : H / 2, x2: W - pad, y2: cold ? H - 18 : H / 2, stroke: "var(--bd)", "stroke-dasharray": "3 3" }),
        S.polyline({ fill: "none", stroke: "var(--ac)", "stroke-width": 2, points: last.map((p, i) => `${sx(i)},${yL(p)}`).join(" ") }),
        S.polyline({ fill: "none", stroke: "#e67e22", "stroke-width": 2, points: last.map((p, i) => `${sx(i)},${yT(p)}`).join(" ") }),
        ...last.flatMap((p, i) => [S.circle({ cx: sx(i), cy: yL(p), r: 2.5, fill: "var(--ac)" }), S.circle({ cx: sx(i), cy: yT(p), r: 2.5, fill: "#e67e22" })]),
        S.text({ x: 2, y: 12, fill: "var(--ac)", "font-size": 9 }, cold ? `sRPE ${Math.round(maxL)}` : "+2σ"),
        S.text({ x: W - 52, y: 12, fill: "#e67e22", "font-size": 9 }, cold ? `TRIMP ${Math.round(maxT)}` : "zTRIMP")));
  };

  const content = () => {
    const h = analyze(sess.val, filt.val);
    const pct = Math.min(100, Math.round((h.weeklyMvpaMins / h.mvpaTargetMins) * 100));
    const rem = Math.max(0, h.mvpaTargetMins - h.weeklyMvpaMins);
    const usedMods = [...new Set(h.days7.flatMap(d => Object.keys(d.byMod)))];
    const flags = ctxFlags.val || [];
    const protectTags = flags.filter(f => ["illness", "injury", "taper", "travel"].includes(f));
    const isProtected = protectTags.length > 0;

    return div({ style: "display:grid;gap:.5rem" },
      // Tier 1: WHO Weekly MVPA & 7-Day Stacked Modality Effort
      div({ style: "border:1px solid var(--bd);background:var(--bg);padding:.55rem;border-radius:6px;display:grid;gap:.35rem" },
        div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
          b(`Weekly Active Minutes: ${h.weeklyMvpaMins} / ${h.mvpaTargetMins}`),
          small(`${h.modMin}m mod · ${h.vigMin}m vig (2x)`)),
        div({ style: "height:8px;border-radius:99px;background:var(--bd);overflow:hidden" },
          div({ style: `height:100%;width:${pct}%;background:var(--ac);transition:width .25s` })),
        small(isProtected
          ? `Context mode (${protectTags.join(", ")}) active — weekly baseline targets are flexible.`
          : rem > 0
            ? `${rem} moderate min (or ${Math.ceil(rem / 2)} hard min) left to hit weekly WHO baseline.`
            : "Weekly WHO 150-min baseline reached."),
        stackedSvg(h.days7),
        usedMods.length
          ? div({ style: "display:flex;gap:.5rem;flex-wrap:wrap" }, ...usedMods.map(m => small(span({ style: `display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:4px;background:${COLORS[m] || "var(--ac)"}` }), m)))
          : small("Log any cardio session to populate your 7-day effort chart.")),

      // Tier 2: 7d vs 28d EWMA & Foster Monotony Guardrails (Life-Context Aware)
      h.hasTrend
        ? div({ style: `border:1px solid ${!isProtected && h.monotonyFlag ? "#d97706" : "var(--bd)"};background:var(--bg);padding:.55rem;border-radius:6px;display:grid;gap:.2rem` },
            div({ style: "display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.4rem" },
              b(isProtected ? `Protect / Maintain (${protectTags.join(", ")})` : h.statusLabel),
              small(`7d EWMA ${h.ewma7} vs 28d ${h.ewma28} · Monotony ${h.monotony}`)),
            small(isProtected
              ? "Load-drop and spike guardrails are paused while your life-context mode is active."
              : h.monotonyFlag
                ? "Recent days show similar strain — mixing in an easier or rest day can keep fatigue fresh."
                : h.deltaPct > 20
                  ? "Load increased more than 20% above your 4-week norm — keep an eye on sleep and perceived effort."
                  : "Training rhythm is balanced relative to your 4-week norm."))
        : small(`Baseline mode (${h.n} sessions) — 7d/28d trend guardrails unlock after 14 days and 6 sessions.`),

      // Tier 3: Strictly Opt-in Pro Analytics
      proView.val ? proSvg(h) : "",
      label({ style: "font-size:.78rem;opacity:.75;display:flex;align-items:center;gap:.3rem;cursor:pointer;justify-self:end" },
        input({ type: "checkbox", checked: () => proView.val, onchange: e => { proView.val = e.target.checked; } }),
        "Show Pro Analytics (60d Z-Scores)"));
  };

  const view = () => section({ style: "display:grid;gap:.45rem" },
    div({ style: "display:flex;gap:.45rem;align-items:center;flex-wrap:wrap" },
      b("Training Load:"),
      select({ value: () => filt.val, onchange: e => { filt.val = e.target.value; refresh(); } },
        ...MODS.map(m => option({ value: m, selected: () => filt.val === m }, m === "all" ? "All Cardio" : m)))),
    content);

  unsubs.push(
    on("db:changed", (d) => { if (d?.tag === "cardio:log") refresh(); }),
    on("cardio:prof", () => refresh()),
    on("cardio:readiness", (d) => {
      const next = Array.isArray(d?.flags) ? d.flags : [];
      if (JSON.stringify(next) !== JSON.stringify(ctxFlags.val)) ctxFlags.val = next;
    })
  );
  refresh();
  return { id: "cardio-load", view, dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
