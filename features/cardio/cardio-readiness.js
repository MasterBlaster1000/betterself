/**
 * @fileoverview Evidence-based 3-signal readiness engine combining passive overnight lnRMSSD/RHR trends, week-over-week volume progression with a 110% 30-day single-session spike check, and a 1-tap subjective + life-context check-in (illness, injury, travel, taper, and race-day mute).
 * Persists daily check-ins and weekly goals in SQLite cardio_readiness, consumes cardio:load monotony flags, and broadcasts non-alarmist readiness snapshots via cardio:readiness.
 * Operates as an air-gapped, zero-import cartridge with a glanceable 3-line dashboard widget and full listener cleanup in dispose().
 */
export default ({ van, tags, toast, db, state, emit, on }) => {
  const { article, div, label, input, button, b, small, span } = tags, unsubs = [];
  const DAY = 864e5;
  const dayKey = (ts = Date.now()) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const parseFlags = (s) => { try { const a = JSON.parse(s || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
  const FEELS = [[3, "Fresh"], [2, "Normal"], [1, "Tired"]];
  const FLAGS = [
    ["sleep", "Poor Sleep"],
    ["alcohol", "Alcohol"],
    ["travel", "Travel"],
    ["illness", "Illness"],
    ["injury", "Injury"],
    ["taper", "Taper / Protect"],
    ["race", "Race Day (Mute)"]
  ];
  const COLORS = { green: "#16a34a", amber: "#d97706", red: "#dc2626" };

  const st = van.state({
    status: "green", headline: "Ready", reason: "Log a workout or sync overnight HRV to personalize cues.",
    muted: false, wkMin: 0, prevWkMin: 0, wowPct: null, goal: 150, spikePct: 0, spikeMod: "",
    rmssd: 0, rhr: 0, rhrDelta: null, hrvTrend: "No HRV synced", nights: 0,
    feel: 0, flags: [], monotonyFlag: false
  });
  let loadSnap = state?.cardioLoad?.val || null;

  const init = async () => {
    await db.run("CREATE TABLE IF NOT EXISTS cardio_readiness(day TEXT PRIMARY KEY,rmssd REAL,goal_min INTEGER,acwr REAL,ts INTEGER,rhr REAL,hrv_src TEXT,hrv_prio INTEGER,feel INTEGER,flags TEXT)", [], "cardio:init");
    for (const col of ["rhr REAL", "hrv_src TEXT", "hrv_prio INTEGER", "feel INTEGER", "flags TEXT"]) {
      try { await db.run(`ALTER TABLE cardio_readiness ADD COLUMN ${col}`, [], "cardio:init"); } catch {}
    }
  };

  const refresh = async () => {
    const now = Date.now(), today = dayKey(now), yest = dayKey(now - DAY), cut60 = dayKey(now - 60 * DAY), cut30 = dayKey(now - 30 * DAY), cut7 = dayKey(now - 6 * DAY);
    let sess = [], rRows = [], goal = st.val.goal || 150;
    try { sess = (await db.query("SELECT id,ts,mod,dur,dist,rpe FROM cardio_sessions WHERE ts>=? ORDER BY ts DESC", [now - 45 * DAY])) || []; } catch {}
    try { rRows = (await db.query("SELECT * FROM cardio_readiness WHERE day>=? ORDER BY day DESC", [cut60])) || []; } catch {}
    try {
      const gRow = (await db.query("SELECT goal_min FROM cardio_readiness WHERE goal_min>0 ORDER BY day DESC LIMIT 1"))?.[0];
      if (gRow?.goal_min) goal = gRow.goal_min;
    } catch {}

    // Signal 1: Passive overnight 7d lnRMSSD vs 30-60d personal SWC (±0.5 SD) + RHR corroboration
    const todayRow = rRows.find(r => r.day === today) || {};
    const hrvRows = rRows.filter(r => (r.rmssd || 0) > 5 && r.hrv_src !== "ble_manual");
    const nights = hrvRows.length;
    const recent7 = hrvRows.filter(r => r.day >= cut7);
    const mean7 = recent7.length >= 3 ? recent7.reduce((a, r) => a + Math.log(r.rmssd), 0) / recent7.length : null;
    const lnVals = hrvRows.map(r => Math.log(r.rmssd));
    const hasBase = nights >= 14;
    const baseMean = lnVals.length ? lnVals.reduce((a, v) => a + v, 0) / lnVals.length : 0;
    const baseSd = lnVals.length >= 2 ? Math.sqrt(lnVals.reduce((a, v) => a + (v - baseMean) ** 2, 0) / (lnVals.length - 1)) : 0;
    const swcLow = baseMean - 0.5 * baseSd, swcHigh = baseMean + 0.5 * baseSd;
    const hrvBelowSwc = hasBase && mean7 != null && mean7 < swcLow;
    let consecLow = 0;
    if (hasBase) {
      for (const r of hrvRows.slice(0, 2)) {
        if (Math.log(r.rmssd) < swcLow) consecLow++; else break;
      }
    }
    const hrvTrend = !nights
      ? "No overnight HRV"
      : nights < 7
        ? `Building baseline (${nights}/7 nights)`
        : !hasBase
          ? `Calibrating range (${nights}/14 nights)`
          : mean7 == null
            ? "Sync 3+ nights this week"
            : mean7 < swcLow
              ? "Below typical range"
              : mean7 > swcHigh
                ? "Above typical range"
                : "Within typical range";

    const rhrRows = rRows.filter(r => r.rhr > 30 && r.rhr < 110 && r.day >= cut30);
    const curRhr = todayRow.rhr > 30 ? Math.round(todayRow.rhr) : (rhrRows[0]?.day === yest ? Math.round(rhrRows[0].rhr) : 0);
    const baseRhr = rhrRows.length >= 5 ? median(rhrRows.map(r => r.rhr)) : 0;
    const rhrDelta = curRhr && baseRhr ? Math.round(curRhr - baseRhr) : null;
    const rhrElevated = rhrDelta != null && (rhrDelta >= 3 || (baseRhr > 0 && rhrDelta / baseRhr >= 0.05));
    const twoSignalLow = hrvBelowSwc && (rhrElevated || consecLow >= 2);

    // Signal 2: Week-over-Week Volume Progression & 110% 30-day Single-Session Spike Check
    const wkMin = Math.round(sess.filter(s => s.ts >= now - 7 * DAY).reduce((a, s) => a + (s.dur || 0), 0));
    const prevWkMin = Math.round(sess.filter(s => s.ts < now - 7 * DAY && s.ts >= now - 14 * DAY).reduce((a, s) => a + (s.dur || 0), 0));
    const wowPct = prevWkMin > 0 ? Math.round(((wkMin - prevWkMin) / prevWkMin) * 100) : null;

    let spikePct = 0, spikeMod = "";
    const latest = sess[0];
    if (latest && now - latest.ts <= 48 * 36e5) {
      const prior = sess.filter(s => s.id !== latest.id && s.ts < latest.ts && s.ts >= latest.ts - 30 * DAY);
      const useDist = (latest.dist || 0) > 0;
      const sameMod = prior.filter(s => s.mod === latest.mod && (useDist ? s.dist > 0 : s.dur > 0));
      const pool = sameMod.length >= 2 ? sameMod : prior.filter(s => (useDist ? s.dist > 0 : s.dur > 0));
      if (pool.length >= 2) {
        const curVal = useDist ? latest.dist : latest.dur;
        const maxPrior = Math.max(...pool.map(s => (useDist ? s.dist : s.dur)));
        if (maxPrior > 0 && curVal > maxPrior * 1.1) {
          spikePct = Math.round(((curVal - maxPrior) / maxPrior) * 100);
          spikeMod = latest.mod;
        }
      }
    }

    // Signal 3: Subjective check-in + life-context modes + Cardio Load monotony flag
    const feel = todayRow.feel || 0;
    const flags = parseFlags(todayRow.flags);
    const has = (k) => flags.includes(k);
    const muted = has("race");
    const protectMode = has("illness") || has("injury") || has("taper");
    const monotonyFlag = !!(loadSnap?.monotonyFlag ?? state?.cardioLoad?.val?.monotonyFlag);
    const curRmssd = todayRow.rmssd > 5 && todayRow.hrv_src !== "ble_manual"
      ? +todayRow.rmssd.toFixed(1)
      : (hrvRows[0]?.day === yest ? +hrvRows[0].rmssd.toFixed(1) : 0);

    // Non-alarmist guidance engine
    let status = "green", headline = "Ready", reason = "";
    if (muted) {
      status = "green"; headline = "Race Day";
      reason = "Readiness cues are muted today — trust your pacing, warmup, and feel.";
    } else if (has("illness") || has("injury")) {
      status = "red"; headline = "Protect & Recover";
      const why = [has("illness") ? "illness" : "", has("injury") ? "injury" : ""].filter(Boolean).join(" & ");
      reason = `Recovery mode active (${why}) — load-drop and spike alerts are paused while you recover.`;
    } else if (has("taper")) {
      status = "green"; headline = "Taper / Maintain";
      reason = "Taper mode active — lighter volume is expected; focus on staying fresh and relaxed.";
    } else if (twoSignalLow) {
      status = "red"; headline = "Consider Recovery";
      reason = rhrElevated
        ? `Overnight HRV is below your usual range and RHR is +${rhrDelta} bpm — signals suggest an easier effort or rest if legs feel heavy.`
        : "Overnight HRV dipped below your usual range for 2+ mornings — consider dialing back intensity if you feel flat.";
    } else if (monotonyFlag && feel === 1) {
      status = "red"; headline = "Consider Recovery";
      reason = "Several similar load days paired with feeling tired — an easier session or rest day may help you bounce back.";
    } else if (!protectMode && spikePct >= 10) {
      status = "amber"; headline = "Ease Into It";
      reason = `Your latest ${spikeMod} was +${spikePct}% longer than your 30-day max — signals suggest an easier effort today if legs feel heavy.`;
    } else if (hrvBelowSwc) {
      status = "amber"; headline = "Go Easy";
      reason = "7-day HRV dipped below your usual range while RHR stayed steady — consider moderating effort if warmup feels sluggish.";
    } else if (monotonyFlag) {
      status = "amber"; headline = "Vary Effort";
      reason = "Recent days have had similar training strain — mixing in an easier rhythm can help keep fatigue low.";
    } else if (has("travel")) {
      status = "amber"; headline = "Maintain";
      reason = "Travel mode active — flexible, low-stress movement is plenty today; volume shifts are expected.";
    } else if (feel === 1 || flags.length > 0) {
      status = "amber"; headline = "Go Easy";
      const why = [feel === 1 ? "feeling tired" : "", ...flags.map(f => FLAGS.find(x => x[0] === f)?.[1]?.toLowerCase() || f)].filter(Boolean).join(", ");
      reason = `Logged ${why} — listen to your body and keep effort light if needed.`;
    } else {
      const volText = wowPct != null ? `weekly volume is ${wowPct >= 0 ? "+" : ""}${wowPct}% vs. last week` : `${wkMin} min logged this week`;
      const autoText = hasBase ? "overnight trends look steady" : (nights ? `building HRV baseline (${nights}/14 nights)` : "no fatigue flags active");
      reason = `Signals look steady for planned training — ${volText} and ${autoText}.`;
    }

    const next = {
      status, headline, reason, muted, wkMin, prevWkMin, wowPct, goal, spikePct, spikeMod,
      rmssd: curRmssd, rhr: curRhr, rhrDelta, hrvTrend, nights,
      feel, flags, monotonyFlag
    };
    st.val = next;
    emit("cardio:readiness", next);
  };

  const saveGoal = async (g) => {
    const goal = Math.max(10, Math.round(+g || 150));
    await db.run(
      "INSERT INTO cardio_readiness(day,goal_min,ts) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET goal_min=excluded.goal_min,ts=excluded.ts",
      [dayKey(), goal, Date.now()],
      "cardio:readiness"
    );
    toast?.(`Weekly goal set to ${goal} min`, "Readiness");
    refresh();
  };

  const saveFeel = async (feel) => {
    const nextFeel = st.val.feel === feel ? 0 : feel;
    await db.run(
      "INSERT INTO cardio_readiness(day,feel,ts) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET feel=excluded.feel,ts=excluded.ts",
      [dayKey(), nextFeel, Date.now()],
      "cardio:readiness"
    );
    refresh();
  };

  const toggleFlag = async (key) => {
    const cur = st.val.flags || [];
    const next = cur.includes(key) ? cur.filter(x => x !== key) : [...cur, key];
    await db.run(
      "INSERT INTO cardio_readiness(day,flags,ts) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET flags=excluded.flags,ts=excluded.ts",
      [dayKey(), JSON.stringify(next), Date.now()],
      "cardio:readiness"
    );
    refresh();
  };

  const wowLabel = (s) => s.wowPct == null ? "First week" : `${s.wowPct >= 0 ? "+" : ""}${s.wowPct}% vs last wk`;
  const box = "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem";

  const view = () => article({ style: box },
    () => {
      const s = st.val, col = COLORS[s.status] || "var(--ac)";
      return div({ style: `border-left:4px solid ${col};padding-left:.55rem;display:grid;gap:.2rem` },
        div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
          b({ style: `color:${col}` }, `Readiness: ${s.headline}`),
          small(s.muted ? "Prompts muted" : s.hrvTrend)),
        small(s.reason));
    },
    () => {
      const s = st.val, pct = Math.min(100, Math.round((s.wkMin / Math.max(1, s.goal)) * 100));
      const showSpike = !s.muted && !(s.flags || []).some(f => ["illness", "injury", "taper"].includes(f)) && s.spikePct >= 10;
      return div({ style: "display:grid;gap:.25rem" },
        div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
          small(b(`Weekly Volume: ${s.wkMin} / ${s.goal} min (${pct}%)`)),
          small(`${wowLabel(s)}${showSpike ? ` · +${s.spikePct}% session jump` : ""}`)),
        div({ style: "height:7px;border-radius:99px;background:var(--bd);overflow:hidden" },
          div({ style: `height:100%;width:${pct}%;background:var(--ac)` })),
        s.muted
          ? small("Overnight metrics hidden while Race Day mute is enabled.")
          : small(`Overnight: HRV ${s.rmssd ? `${s.rmssd} ms` : "--"} · RHR ${s.rhr ? `${s.rhr} bpm${s.rhrDelta != null ? ` (${s.rhrDelta >= 0 ? "+" : ""}${s.rhrDelta})` : ""}` : "--"}`));
    },
    div({ style: "display:grid;gap:.35rem" },
      div({ style: "display:flex;gap:.35rem;align-items:center;flex-wrap:wrap" },
        small(b("Today's Feel:")),
        ...FEELS.map(([v, txt]) => button({
          type: "button",
          style: () => st.val.feel === v ? "background:var(--ac);color:#fff" : "",
          onclick: () => saveFeel(v)
        }, txt))),
      div({ style: "display:flex;gap:.3rem;align-items:center;flex-wrap:wrap" },
        small("Context:"),
        ...FLAGS.map(([k, txt]) => button({
          type: "button",
          style: () => (st.val.flags || []).includes(k) ? "border-color:#d97706;color:#d97706;font-weight:600" : "opacity:.85",
          onclick: () => toggleFlag(k)
        }, txt)))),
    div({ style: "display:flex;gap:.5rem;align-items:center;flex-wrap:wrap" },
      label({ style: "font-size:.85rem" }, "Weekly Goal (min) ",
        input({ type: "number", min: 10, value: () => st.val.goal, style: "width:4.5rem", onchange: e => saveGoal(e.target.value) }))));

  const widgetView = () => article({ style: box },
    () => {
      const s = st.val, col = COLORS[s.status] || "var(--ac)";
      return div({ style: "display:flex;justify-content:space-between;align-items:baseline;gap:.4rem" },
        span(b({ style: `color:${col}` }, s.headline), small(` — ${s.reason}`)));
    },
    () => {
      const s = st.val;
      return small(`Weekly: ${s.wkMin}/${s.goal} min · ${wowLabel(s)}`);
    },
    () => {
      const s = st.val;
      if (s.muted) {
        return div({ style: "display:flex;gap:.35rem;align-items:center;flex-wrap:wrap" },
          small("Race Day mute active"),
          button({ type: "button", style: "padding:.15rem .45rem;font-size:.8rem", onclick: () => toggleFlag("race") }, "Unmute"));
      }
      if (!s.feel) {
        return div({ style: "display:flex;gap:.3rem;align-items:center;flex-wrap:wrap" },
          small("Check in:"),
          ...FEELS.map(([v, txt]) => button({ type: "button", style: "padding:.15rem .45rem;font-size:.8rem", onclick: () => saveFeel(v) }, txt)));
      }
      return small(`Overnight: HRV ${s.rmssd ? `${s.rmssd} ms` : "--"} · RHR ${s.rhr ? `${s.rhr} bpm` : "--"} · Feel: ${FEELS.find(f => f[0] === s.feel)?.[1] || "--"}`);
    });

  unsubs.push(
    on("cardio:load", d => { loadSnap = d; refresh(); }),
    on("db:changed", d => { if (d?.tag === "cardio:log" || d?.tag === "cardio:readiness") refresh(); })
  );
  init().then(refresh);

  return {
    id: "cardio-readiness",
    view,
    widget: { label: "Readiness", view: widgetView },
    dispose() { unsubs.splice(0).forEach(u => u?.()); }
  };
};
