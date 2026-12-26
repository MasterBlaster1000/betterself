/**
 * @fileoverview Runs the live cardio recording session with a 1-second timer, model-aware HR zone accumulation, Edwards TRIMP calculation, 1-tap post-workout CR-10 RPE capture, Screen Wake Lock management, and a quick-start app action.
 * Consumes ble:hr, wearos:hr, cardio:gps, cardio:prof, cardio:pause, and cardio:interval events; emits cardio:live-state lifecycle signals, native:live-activity lock-screen updates, and canonical training:load events on save; persists finished workouts (including interval splits) idempotently to SQLite cardio_sessions.
 * Operates as an independently deletable, zero-import cartridge that clears intervals, event listeners, Live Activity state, and Wake Lock handles on dispose().
 */
export default ({ van, tags, toast, navigate, db, state, emit, on }) => {
  const { article, header, div, select, option, button, p, small, b } = tags, unsubs = [];
  const uid = () => crypto.randomUUID(), now = () => Date.now();
  const fm = (s) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
  const MODS = ["running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  const ZLABELS = ["", "Z1 Recovery", "Z2 Aerobic", "Z3 Tempo", "Z4 Threshold", "Z5 Max"];
  const RPE_HINT = { 1: "Very Easy", 2: "Easy", 3: "Light", 4: "Comfortable", 5: "Moderate", 6: "Steady", 7: "Hard", 8: "Very Hard", 9: "Near Max", 10: "Maximal" };
  const METS = { running: 9.8, cycling: 7.5, rowing: 7.0, swimming: 8.0, elliptical: 5.0, HIIT: 8.5, walking: 3.8 };
  const MUSCLES = {
    running: ["quadriceps", "hamstrings", "glutes", "calves", "core"],
    cycling: ["quadriceps", "glutes", "hamstrings", "calves"],
    rowing: ["back", "quadriceps", "glutes", "hamstrings", "core", "biceps"],
    swimming: ["lats", "shoulders", "core", "triceps", "glutes", "quadriceps"],
    elliptical: ["quadriceps", "glutes", "hamstrings", "calves", "core"],
    HIIT: ["quadriceps", "glutes", "core", "shoulders", "hamstrings"],
    walking: ["calves", "quadriceps", "glutes", "hamstrings"]
  };
  const blank = (mod = "running") => ({
    id: "", on: false, paused: false, mod, startedAt: 0, sec: 0, dist: 0, gain: 0, loss: 0,
    hr: 0, maxHr: 0, peakHr: 0, hrBuf: [], hrSum: 0, hrN: 0, rr: [], pts: [],
    zSec: [0, 0, 0, 0, 0], interval: "", splits: [], lastSplitSec: 0, lastSplitDist: 0
  });
  const live = van.state(blank()), pending = van.state(null);
  let timer = null, lastHrTs = 0, wakeLock = null, disposed = false;
  let prof = { rhr: 0, mhr: 184, lthr: 0, method: "pct_max" };

  const activeProf = () => state?.cardioProf?.val || prof;
  const hrZone = (hr) => {
    if (!hr || hr < 30) return 0;
    const { rhr = 0, mhr = 184, lthr = 0, method = "pct_max" } = activeProf();
    const useHrr = method === "hrr" && rhr > 0 && mhr > rhr;
    const useLthr = method === "lthr" && lthr > 0;
    const [r, th] = useHrr
      ? [(hr - rhr) / (mhr - rhr), [.5, .6, .7, .8, .9]]
      : useLthr
        ? [hr / lthr, [.81, .89, .93, .99, 1.06]]
        : [hr / (mhr || 184), [.5, .6, .7, .8, .9]];
    return th.filter(t => r >= t).length;
  };
  const trimp = (zMin) => +(zMin.reduce((a, m, i) => a + m * (i + 1), 0)).toFixed(1);
  const estimateKcal = (mod, durMin, avgHr, rpe) => {
    if (durMin <= 0) return 0;
    const pr = activeProf();
    const kg = Number(pr.weightKg || pr.weight) || 70;
    const age = Number(pr.age) || 35;
    const sex = String(pr.sex || pr.gender || "").toLowerCase();
    if (avgHr >= 40) {
      const male = ((0.6309 * avgHr + 0.1988 * kg + 0.2017 * age - 55.0969) * durMin) / 4.184;
      const female = ((0.4472 * avgHr - 0.1263 * kg + 0.074 * age - 20.4022) * durMin) / 4.184;
      const est = sex.startsWith("f") ? female : (sex.startsWith("m") ? male : (male + female) / 2);
      return Math.max(0, Math.round(est));
    }
    const met = METS[mod] || 6.0;
    return Math.max(0, Math.round(met * kg * (durMin / 60) * (0.75 + (rpe || 5) * 0.05)));
  };

  const releaseWakeLock = () => {
    const wl = wakeLock;
    wakeLock = null;
    if (wl) wl.release?.().catch(() => {});
  };
  const acquireWakeLock = async () => {
    if (disposed || wakeLock || typeof navigator === "undefined" || !navigator.wakeLock?.request) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    try {
      const sentinel = await navigator.wakeLock.request("screen");
      if (disposed || !live.val.on || live.val.paused) {
        sentinel.release?.().catch(() => {});
        return;
      }
      wakeLock = sentinel;
      sentinel.addEventListener?.("release", () => { if (wakeLock === sentinel) wakeLock = null; }, { once: true });
    } catch {}
  };

  const emitLiveActivity = (action, L = live.val) => {
    const z = hrZone(L.hr);
    emit("native:live-activity", {
      id: "cardio-live",
      kind: "cardio",
      action,
      active: action !== "end",
      title: L.mod,
      subtitle: L.interval || (L.paused ? "Paused" : (ZLABELS[z] || "Live")),
      elapsed: L.sec,
      elapsedText: fm(L.sec),
      hr: L.hr,
      zone: z,
      zoneLabel: ZLABELS[z] || "Z-",
      distance: L.dist,
      distanceKm: +(L.dist / 1e3).toFixed(2),
      paused: !!L.paused,
      startedAt: L.startedAt
    });
  };

  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", [], "cardio:init");

  const setPaused = (paused) => {
    const L = live.val;
    if (!L.on || L.paused === paused) return;
    lastHrTs = 0;
    live.val = { ...L, paused };
    if (paused) releaseWakeLock();
    else acquireWakeLock();
    emitLiveActivity("update", live.val);
  };

  const onHr = (hr, rr = []) => {
    if (hr < 30 || hr > 235) return;
    const L = live.val;
    if (!L.on || L.paused) {
      lastHrTs = 0;
      live.val = { ...L, hr, rr: rr.length ? rr : L.rr };
      return;
    }
    const t = now(), dt = lastHrTs ? Math.min(10, (t - lastHrTs) / 1e3) : 1; lastHrTs = t;
    const z = hrZone(hr), zSec = [...L.zSec];
    if (z > 0) zSec[z - 1] += dt;
    const hrBuf = [...L.hrBuf.slice(-4), hr];
    const med = hrBuf.length >= 5 ? [...hrBuf].sort((a, b) => a - b)[2] : 0;
    live.val = {
      ...L,
      hr,
      hrBuf,
      maxHr: Math.max(L.maxHr, hr),
      peakHr: Math.max(L.peakHr, med),
      hrSum: L.hrSum + hr,
      hrN: L.hrN + 1,
      rr: rr.length ? rr : L.rr,
      zSec
    };
  };

  const onInterval = (d) => {
    if (!d) return;
    const L = live.val;
    const type = String(d.type || d.event || "").toLowerCase();
    if (type === "pause" || d.paused === true) return setPaused(true);
    if (type === "resume" || d.paused === false) return setPaused(false);
    if (!L.on) return;

    const phase = d.label || d.name || d.phase || "";
    if (type === "stop" || type === "cancel") {
      live.val = { ...L, interval: "" };
      emitLiveActivity("update", live.val);
      return;
    }

    const isBoundary = type === "split" || type === "phase" || type === "transition" || type === "step" || type === "complete" || !!d.split || !!phase;
    if (!isBoundary) return;

    const splitSec = Math.max(0, L.sec - L.lastSplitSec);
    const splitDist = Math.max(0, L.dist - L.lastSplitDist);
    const nextSplits = [...L.splits];
    if (splitSec > 0 || type === "split" || type === "complete") {
      const tag = L.interval || phase || `Int ${nextSplits.length + 1}`;
      const distPart = splitDist > 0 ? `/${(splitDist / 1e3).toFixed(2)}km` : "";
      const hrPart = L.hr ? `/${L.hr}bpm` : "";
      nextSplits.push(`${tag}:${fm(splitSec || L.sec)}${distPart}${hrPart}`);
    }
    live.val = {
      ...L,
      interval: type === "complete" ? "" : (phase || L.interval),
      splits: nextSplits,
      lastSplitSec: L.sec,
      lastSplitDist: L.dist
    };
    emitLiveActivity("update", live.val);
  };

  const commitSave = async (rpe = 5) => {
    const S = pending.val;
    if (!S) return;
    pending.val = null;
    const id = S.id || uid();
    const ts = S.startedAt || now();
    const dur = +(S.sec / 60).toFixed(2);
    const rpeVal = +rpe || 5;
    const zMin = S.zSec.map(s => +(s / 60).toFixed(2)), tr = trimp(zMin);
    const avgHr = S.hrN ? Math.round(S.hrSum / S.hrN) : S.hr;
    const cleanMax = S.peakHr || S.maxHr;
    const kcal = estimateKcal(S.mod, dur, avgHr, rpeVal);
    const muscles = MUSCLES[S.mod] || ["quadriceps", "glutes", "core"];
    await db.run(
      "INSERT OR IGNORE INTO cardio_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [id, ts, S.mod, dur, S.dist, S.gain, avgHr, cleanMax, 0, 0, rpeVal, tr, JSON.stringify(zMin), S.splits.join(" | "), JSON.stringify(S.pts), S.pts.length ? "gps_live" : (S.hrN ? "ble_live" : "timer_live")],
      "cardio:log"
    );
    emit("training:load", {
      id,
      ts,
      source: "cardio-live",
      modality: S.mod,
      duration: dur,
      rpe: rpeVal,
      sRPE: +(dur * rpeVal).toFixed(1),
      trimp: tr,
      avgHr,
      maxHr: cleanMax,
      zones: zMin,
      kcal,
      muscles
    });
    toast(`Saved ${S.mod} · ${dur} min · RPE ${rpeVal}${tr ? ` (${tr} TRIMP)` : ""}`, "Cardio");
  };

  const toggleRec = async () => {
    const L = live.val;
    if (!L.on) {
      if (pending.val) await commitSave(5);
      lastHrTs = 0;
      live.val = { ...blank(L.mod), id: uid(), on: true, startedAt: now(), hr: L.hr, rr: L.rr };
      emit("cardio:live-state", { on: true });
      emitLiveActivity("start", live.val);
      acquireWakeLock();
      timer = setInterval(() => {
        if (!live.val.paused) {
          live.val = { ...live.val, sec: live.val.sec + 1 };
          emitLiveActivity("update", live.val);
        }
      }, 1e3);
      return;
    }
    clearInterval(timer); timer = null;
    releaseWakeLock();
    emit("cardio:live-state", { on: false });
    emitLiveActivity("end", L);
    if (L.sec > 0) pending.val = { ...L };
    live.val = blank(L.mod);
  };

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.75rem;border-radius:8px;display:grid;gap:.5rem" },
    header({ style: "display:flex;gap:.4rem;align-items:center;flex-wrap:wrap" },
      select({ value: () => live.val.mod, onchange: e => { live.val = { ...live.val, mod: e.target.value }; if (live.val.on) emitLiveActivity("update", live.val); } }, ...MODS.map(m => option({ value: m, selected: () => live.val.mod === m }, m))),
      button({ type: "button", style: "background:var(--ac);color:#fff", onclick: toggleRec }, () => live.val.on ? `Stop (${fm(live.val.sec)}${live.val.paused ? " · Paused" : ""})` : "Start Live"),
      () => live.val.interval ? small(b(`· ${live.val.interval}`)) : ""
    ),
    p({ style: "margin:0" }, () => {
      const z = hrZone(live.val.hr);
      return `HR: ${live.val.hr || "--"} bpm (${ZLABELS[z] || "Z-"}) | R-R: ${live.val.rr.slice(-3).join(",") || "--"} ms | Dist: ${(live.val.dist / 1e3).toFixed(2)} km | Elev +${live.val.gain}/-${live.val.loss}m | TRIMP: ${trimp(live.val.zSec.map(s => s / 60))}`;
    }),
    () => {
      const S = pending.val;
      if (!S) return "";
      return div({ style: "border:1px solid var(--ac);padding:.55rem;border-radius:6px;display:grid;gap:.4rem" },
        small(b(`How hard was that ${S.mod} (${fm(S.sec)})?`), " Tap effort (1–10) to save:"),
        div({ style: "display:flex;gap:.25rem;flex-wrap:wrap" },
          ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n =>
            button({ type: "button", title: RPE_HINT[n], style: `min-width:2rem;padding:.25rem .4rem;border:1px solid var(--bd);${n >= 7 ? "font-weight:700" : ""}`, onclick: () => commitSave(n) }, String(n)))),
        div({ style: "display:flex;gap:.4rem;align-items:center" },
          small("1–4 Easy · 5–6 Moderate · 7–10 Hard/Max"),
          button({ type: "button", onclick: () => commitSave(5) }, "Skip (5)"),
          button({ type: "button", onclick: () => { pending.val = null; } }, "Discard")));
    });

  const onVisChange = () => {
    if (typeof document !== "undefined" && document.visibilityState === "visible" && live.val.on && !live.val.paused) {
      acquireWakeLock();
    }
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisChange);
    unsubs.push(() => document.removeEventListener("visibilitychange", onVisChange));
  }

  unsubs.push(
    on("ble:hr", d => d?.hr && onHr(d.hr, d.rr)),
    on("wearos:hr", d => d?.hr && onHr(d.hr, d.rr)),
    on("cardio:prof", pr => { if (pr) prof = { ...prof, ...pr }; }),
    on("cardio:pause", d => setPaused(typeof d === "boolean" ? d : !!(d?.paused ?? d?.on))),
    on("cardio:interval", onInterval),
    on("cardio:gps", g => {
      const L = live.val;
      if (L.on && !L.paused && g?.pt) {
        live.val = {
          ...L,
          dist: +(L.dist + (g.d || 0)).toFixed(1),
          gain: +(L.gain + (g.gain || 0)).toFixed(1),
          loss: +(L.loss + (g.loss || 0)).toFixed(1),
          pts: [...L.pts, [g.pt[0], g.pt[1], g.pt[2], g.pt[3], L.hr, 0]]
        };
      }
    })
  );
  init();
  return {
    id: "cardio-live",
    view,
    dispose() {
      disposed = true;
      unsubs.splice(0).forEach(u => u?.());
      clearInterval(timer); timer = null;
      releaseWakeLock();
      if (live.val.on) {
        emit("cardio:live-state", { on: false });
        emitLiveActivity("end", live.val);
      }
    },
    action: { label: "Start Cardio", icon: "🏃", run: () => { navigate("cardio-live"); if (!live.val.on) toggleRec(); } }
  };
};
