/**
 * @fileoverview Replaces ACWR with an evidence-based 3-signal readiness engine combining passive overnight lnRMSSD/RHR trends, week-over-week volume progression with a 110% 30-day single-session spike check, and a 1-tap subjective check-in.
 * Persists daily check-ins, weekly goals, and optional manual BLE HRV spot checks in SQLite cardio_readiness, consumes cardio:load monotony flags, and broadcasts plain-language readiness snapshots via cardio:readiness.
 * Operates as an air-gapped, zero-import cartridge with a glanceable 3-line dashboard widget and full listener cleanup in dispose().
 */
export default ({ van, tags, toast, db, state, emit, on }) => {
  const { article, div, label, input, button, details, summary, b, small, span } = tags, unsubs = [];
  const DAY = 864e5;
  const dayKey = (ts = Date.now()) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const parseFlags = (s) => { try { const a = JSON.parse(s || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
  const FEELS = [[3, "Fresh"], [2, "Normal"], [1, "Tired"]];
  const FLAGS = [["sleep", "Poor Sleep"], ["alcohol", "Alcohol"], ["travel", "Travel"], ["illness", "Illness"]];
  const COLORS = { green: "#16a34a", amber: "#d97706", red: "#dc2626" };

  const st = van.state({
    status: "green", headline: "Ready", reason: "Log a workout or sync overnight HRV to personalize cues.",
    wkMin: 0, prevWkMin: 0, wowPct: null, goal: 150, spikePct: 0, spikeMod: "",
    rmssd: 0, rhr: 0, rhrDelta: null, hrvTrend: "No HRV synced", nights: 0,
    feel: 0, flags: [], bleRmssd: 0, bleSamples: 0, monotonyFlag: false
  });
  let rrBuf = [], loadSnap = state?.cardioLoad?.val || null;

  const calcRmssd = (arr) => {
    if (arr.length < 3) return 0;
    let sum = 0;
    for (let i = 1; i < arr.length; i++) sum += (arr[i] - arr[i - 1]) ** 2;
    return +Math.sqrt(sum / (arr.length - 1)).toFixed(1);
  };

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

    // Signal 1: 7d lnRMSSD vs 30-60d personal SWC (±0.5 SD) + RHR elevation corroboration
    const todayRow = rRows.find(r => r.day === today) || {};
    const hrvRows = rRows.filter(r => (r.rmssd || 0) > 5);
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
      ? "No HRV synced"
      : nights < 7
        ? `Building baseline (${nights}/7 nights)`
        : !hasBase
          ? `Calibrating SWC (${nights}/14 nights)`
          : mean7 == null
            ? "Sync 3+ nights this week"
            : mean7 < swcLow
              ? "Below baseline"
              : mean7 > swcHigh
                ? "Above baseline"
                : "Within baseline";

    const rhrRows = rRows.filter(r => r.rhr > 30 && r.rhr < 110 && r.day >= cut30);
    const curRhr = todayRow.rhr > 30 ? Math.round(todayRow.rhr) : (rhrRows[0]?.day === yest ? Math.round(rhrRows[0].rhr) : 0);
    const baseRhr = rhrRows.length >= 5 ? median(rhrRows.map(r => r.rhr)) : 0;
    const rhrDelta = curRhr && baseRhr ? Math.round(curRhr - baseRhr) : null;
    const rhrElevated = rhrDelta != null && (rhrDelta >= 3 || (baseRhr > 0 && rhrDelta / baseRhr >= 0.05));
    const twoSignalRed = hrvBelowSwc && (rhrElevated || consecLow >= 2);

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

    // Signal 3: Subjective check-in + Cardio Load monotony flag
    const feel = todayRow.feel || 0;
    const flags = parseFlags(todayRow.flags);
    const monotonyFlag = !!(loadSnap?.monotonyFlag ?? state?.cardioLoad?.val?.monotonyFlag);
    const curRmssd = todayRow.rmssd > 5 ? +todayRow.rmssd.toFixed(1) : (hrvRows[0]?.day === yest ? +hrvRows[0].rmssd.toFixed(1) : 0);

    // Plain-Language Cue Engine
    let status = "green", headline = "Ready", reason = "";
    if (flags.includes("illness")) {
      status = "red"; headline = "Recover";
      reason = "Rest and recover — you logged illness today.";
    } else if (twoSignalRed) {
      status = "red"; headline = "Recover";
      reason = rhrElevated
        ? `Take a rest day or light walk — overnight HRV is below your baseline and RHR is +${rhrDelta} bpm above normal.`
        : "Take a rest day or light walk — overnight HRV has been suppressed for 2+ mornings.";
    } else if (monotonyFlag && feel === 1) {
      status = "red"; headline = "Recover";
      reason = "Schedule a recovery day — repetitive high-load days paired with fatigue signal overload.";
    } else if (spikePct >= 10) {
      status = "amber"; headline = "Go Easy";
      reason = `Swap hard intervals for easy movement — your latest ${spikeMod} was +${spikePct}% longer than your 30-day max.`;
    } else if (hrvBelowSwc) {
      status = "amber"; headline = "Go Easy";
      reason = "Keep intensity moderate today — 7-day HRV dipped below baseline while RHR stays normal.";
    } else if (monotonyFlag) {
      status = "amber"; headline = "Go Easy";
      reason = "Vary your rhythm with an easy session — high training monotony detected this week.";
    } else if (feel === 1 || flags.length > 0) {
      status = "amber"; headline = "Go Easy";
      const why = [feel === 1 ? "feeling tired" : "", ...flags.map(f => FLAGS.find(x => x[0] === f)?.[1]?.toLowerCase() || f)].filter(Boolean).join(", ");
      reason = `Keep effort light today — logged ${why}.`;
    } else {
      const volText = wowPct != null ? `weekly volume is ${wowPct >= 0 ? "+" : ""}${wowPct}% vs. last week` : `${wkMin} min logged this week`;
      const autoText = hasBase ? "overnight recovery looks steady" : (nights ? `building HRV baseline (${nights}/14 nights)` : "no fatigue flags active");
      reason = `Ready for planned training — ${volText} and ${autoText}.`;
    }

    const next = {
      status, headline, reason, wkMin, prevWkMin, wowPct, goal, spikePct, spikeMod,
      rmssd: curRmssd, rhr: curRhr, rhrDelta, hrvTrend, nights,
      feel, flags, bleRmssd: st.val.bleRmssd, bleSamples: rrBuf.length, monotonyFlag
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

  const saveBleSpotCheck = async () => {
    const rm = rrBuf.length >= 3 ? calcRmssd(rrBuf) : st.val.bleRmssd;
    if (!(rm > 5)) { toast?.("Connect a BLE HR strap for 30–60s first", "Readiness"); return; }
    await db.run(
      "INSERT INTO cardio_readiness(day,rmssd,hrv_src,hrv_prio,ts) VALUES(?,?,?,?,?) " +
      "ON CONFLICT(day) DO UPDATE SET " +
      "rmssd=CASE WHEN COALESCE(cardio_readiness.hrv_prio,0)<=1 THEN excluded.rmssd ELSE cardio_readiness.rmssd END," +
      "hrv_src=CASE WHEN COALESCE(cardio_readiness.hrv_prio,0)<=1 THEN excluded.hrv_src ELSE cardio_readiness.hrv_src END," +
      "hrv_prio=MAX(COALESCE(cardio_readiness.hrv_prio,0),1),ts=excluded.ts",
      [dayKey(), rm, "ble_manual", 1, Date.now()],
      "cardio:readiness"
    );
    toast?.(`Saved spot-check HRV ${rm} ms`, "Readiness");
    refresh();
  };

  const onHr = (d) => {
    if (!d?.rr?.length) return;
    rrBuf = [...rrBuf, ...d.rr.filter(x => x > 250 && x < 2000)].slice(-60);
    st.val = { ...st.val, bleRmssd: calcRmssd(rrBuf), bleSamples: rrBuf.length };
  };

  const wowLabel = (s) => s.wowPct == null ? "First week" : `${s.wowPct >= 0 ? "+" : ""}${s.wowPct}% vs last wk`;
  const box = "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem";

  const view = () => article({ style: box },
    () => {
      const s = st.val, col = COLORS[s.status] || "var(--ac)";
      return div({ style: `border-left:4px solid ${col};padding-left:.55rem;display:grid;gap:.2rem` },
        div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
          b({ style: `color:${col}` }, `Readiness: ${s.headline}`),
          small(s.hrvTrend)),
        small(s.reason));
    },
    () => {
      const s = st.val, pct = Math.min(100, Math.round((s.wkMin / Math.max(1, s.goal)) * 100));
      return div({ style: "display:grid;gap:.25rem" },
        div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
          small(b(`Weekly Volume: ${s.wkMin} / ${s.goal} min (${pct}%)`)),
          small(`${wowLabel(s)}${s.spikePct >= 10 ? ` · +${s.spikePct}% session spike` : ""}`)),
        div({ style: "height:7px;border-radius:99px;background:var(--bd);overflow:hidden" },
          div({ style: `height:100%;width:${pct}%;background:var(--ac)` })),
        small(`Overnight: HRV ${s.rmssd ? `${s.rmssd} ms` : "--"} · RHR ${s.rhr ? `${s.rhr} bpm${s.rhrDelta != null ? ` (${s.rhrDelta >= 0 ? "+" : ""}${s.rhrDelta})` : ""}` : "--"}`));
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
        input({ type: "number", min: 10, value: () => st.val.goal, style: "width:4.5rem", onchange: e => saveGoal(e.target.value) }))),
    details(
      summary({ style: "cursor:pointer;font-size:.85rem;opacity:.85" }, "Manual 60s HR/HRV Spot Check (BLE Fallback)"),
      div({ style: "display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;padding-top:.4rem" },
        small(() => `Live BLE RMSSD: ${st.val.bleRmssd || "--"} ms (${st.val.bleSamples}/60 R-R)`),
        button({ type: "button", onclick: saveBleSpotCheck }, "Save Spot Check"))));

  // Step 3: Glanceable 3-line Dashboard Widget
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
      if (!s.feel) {
        return div({ style: "display:flex;gap:.3rem;align-items:center;flex-wrap:wrap" },
          small("Check in:"),
          ...FEELS.map(([v, txt]) => button({ type: "button", style: "padding:.15rem .45rem;font-size:.8rem", onclick: () => saveFeel(v) }, txt)));
      }
      return small(`Overnight: HRV ${s.rmssd ? `${s.rmssd} ms` : "--"} · RHR ${s.rhr ? `${s.rhr} bpm` : "--"} · Feel: ${FEELS.find(f => f[0] === s.feel)?.[1] || "--"}`);
    });

  unsubs.push(
    on("ble:hr", onHr),
    on("wearos:hr", onHr),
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
