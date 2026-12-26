/**
 * @fileoverview Drives interval work/rest timers, tempo audio beeps, speech cues, fullscreen controls, exercise skipping/swapping, and post-workout RPE/soreness logging. Writes completed sessions to SQLite kineLogs, acquires Screen Wake Lock, auto-pauses on document blur/visibility loss, and coordinates via kine:tick, kine:duck, audio:duck, kine:cast-req, kine:session, training:load, kine:start, and kine:cv-rep events. Serves as an isolated playback cartridge updating optional state.kineActive and releasing timers, wake locks, audio contexts, speech synthesis, and DOM/event listeners in dispose().
 */
export default (ctx) => {
  const { van, tags, toast, navigate, ui, db, state, emit, on } = ctx;
  const { section, article, div, strong, span, button, label, input } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const FB = [{ id: "bsq", name: "BW Squat", pat: "squat", plane: "sagittal", joint: "knee", rMin: 100, rMax: 165, work: 40, rest: 25 }, { id: "pu", name: "Push-Up", pat: "push", plane: "sagittal", joint: "elbow", rMin: 90, rMax: 165, work: 40, rest: 25 }];
  const plan = van.state(FB), cfg = van.state({ prog: "Full Body", fmt: "Straight Sets", min: 25, bpm: 60 }), kcal = van.state(150);
  const play = van.state({ on: 0, pause: 0, idx: 0, sec: 40, phase: "Work", reps: 0, rpe: 7, sore: 3 });
  let actx, wake, tickT, rootEl;
  const init = () => db.batch(["CREATE TABLE IF NOT EXISTS kineCfg(id TEXT PRIMARY KEY,val TEXT)", "CREATE TABLE IF NOT EXISTS kineLogs(id TEXT PRIMARY KEY,ts INTEGER,prog TEXT,fmt TEXT,min INTEGER,kcal INTEGER,rpe REAL,sore REAL,reps INTEGER)"], "kine").catch(() => {});
  const pub = () => { const cur = plan.val[play.val.idx] || FB[0]; try { if (state?.kineActive) state.kineActive.val = cur; } catch {} emit("kine:tick", { ex: cur, ...play.val, kcal: kcal.val }); };
  const load = async () => {
    const [m, p] = await Promise.all(["SELECT val FROM kineCfg WHERE id='main'", "SELECT val FROM kineCfg WHERE id='plan'"].map((q) => db.query(q).catch(() => [])));
    if (m?.[0]?.val) cfg.val = { ...cfg.val, ...JSON.parse(m[0].val) };
    if (p?.[0]?.val) { const d = JSON.parse(p[0].val); if (d.items?.length) plan.val = d.items; if (d.kcal) kcal.val = d.kcal; }
    pub();
  };
  const cue = (txt, hz) => {
    try { if (hz) { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === "suspended") actx.resume(); const o = actx.createOscillator(), g = actx.createGain(); o.frequency.value = hz; g.gain.value = 0.08; o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + 0.09); } } catch {}
    if (txt && window.speechSynthesis) { emit("kine:duck", { ms: 1600 }); emit("audio:duck", { ms: 1600, source: "kine-player" }); speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(txt)); }
  };
  const pause = () => { clearInterval(tickT); tickT = null; wake?.release?.().catch(() => {}); wake = null; play.val = { ...play.val, pause: 1 }; pub(); };
  const start = async () => {
    try { wake = await navigator.wakeLock?.request?.("screen"); } catch {}
    const cur = plan.val[play.val.idx] || FB[0];
    play.val = { ...play.val, on: 1, pause: 0, sec: play.val.pause ? play.val.sec : cur.work };
    cue("Start " + cur.name, 880); pub(); clearInterval(tickT);
    let beat = 0;
    tickT = setInterval(() => {
      if (play.val.pause) return;
      beat++;
      if (beat % Math.max(1, Math.round(60 / Math.max(30, cfg.val.bpm || 60))) === 0) cue("", beat % 2 ? 880 : 440);
      const s = play.val.sec - 1;
      if (s > 0) { play.val = { ...play.val, sec: s }; pub(); return; }
      const p = play.val, ph = p.phase === "Work" ? "Rest" : "Work", ni = ph === "Work" ? (p.idx + 1) % plan.val.length : p.idx, ex = plan.val[ni];
      play.val = { ...p, phase: ph, idx: ni, sec: ph === "Work" ? ex.work : ex.rest };
      cue(ph === "Work" ? "Next: " + ex.name : "Rest", ph === "Work" ? 880 : 440); pub();
    }, 1000);
  };
  const skipMod = async (mod) => {
    if (!(await ui.confirm({ title: mod ? "Modify Exercise?" : "Skip Exercise?", message: mod ? "Swap to alternate movement?" : "Skip to next exercise?", confirmLabel: mod ? "Swap" : "Skip" }))) return;
    const ni = (play.val.idx + 1) % plan.val.length;
    play.val = { ...play.val, idx: ni, phase: "Work", sec: plan.val[ni].work }; pub();
  };
  const finish = async () => {
    pause(); const p = play.val, id = crypto.randomUUID(), ts = Date.now();
    const min = Math.max(0, +cfg.val.min || 0), rpe = Math.max(0, +p.rpe || 0), sore = Math.max(0, +p.sore || 0);
    const vigorousMin = rpe >= 7 ? min : 0, moderateMin = rpe >= 4 && rpe < 7 ? min : 0;
    await db.run("INSERT OR IGNORE INTO kineLogs VALUES(?,?,?,?,?,?,?,?,?)", [id, ts, cfg.val.prog, cfg.val.fmt, cfg.val.min, kcal.val, p.rpe, p.sore, p.reps], "kine");
    emit("kine:session", { author: state?.phoneId?.val || "local", kcal: kcal.val, rpe: p.rpe, reps: p.reps });
    emit("training:load", {
      id, ts, source: "kine-player", kind: "guided", prog: cfg.val.prog, fmt: cfg.val.fmt,
      min, durationMin: min, kcal: kcal.val, rpe, sore, reps: p.reps,
      load: Math.round(min * rpe),
      intensity: rpe >= 7 ? "vigorous" : rpe >= 4 ? "moderate" : "light",
      moderateMin, vigorousMin, intensityMin: vigorousMin * 2 + moderateMin,
      patterns: [...new Set(plan.val.map((e) => e.pat).filter(Boolean))],
      joints: [...new Set(plan.val.map((e) => e.joint).filter(Boolean))]
    });
    play.val = { ...p, on: 0, pause: 0, idx: 0 }; toast("Estimated kcal: " + kcal.val, "Session Saved");
  };
  const onInt = () => { if (play.val.on && !play.val.pause && document.hidden) { pause(); toast("Auto-paused", "Player"); } };
  document.addEventListener("visibilitychange", onInt); window.addEventListener("blur", onInt);
  cl.push(() => { document.removeEventListener("visibilitychange", onInt); window.removeEventListener("blur", onInt); });
  cl.push(on("db:changed", load), on("kine:start", (d) => { if (d?.items?.length) plan.val = d.items; if (d?.kcal) kcal.val = d.kcal; start(); }), on("kine:cv-rep", (d) => { if (d?.reps >= 0) play.val = { ...play.val, reps: d.reps }; }));
  init().then(load);
  const view = () => (rootEl = section(article({ style: card },
    div({ style: row }, strong(() => ((plan.val[play.val.idx] || FB[0]).name) + " · " + play.val.phase), span({ style: "font-size:1.5rem;font-weight:700;color:var(--ac);margin-left:auto" }, () => play.val.sec + "s")),
    div({ style: row },
      button({ onclick: () => (play.val.on && !play.val.pause ? pause() : start()) }, () => (play.val.on && !play.val.pause ? "Pause" : "Run")),
      button({ onclick: () => skipMod(0) }, "Skip"), button({ onclick: () => skipMod(1) }, "Modify"),
      button({ onclick: () => (document.fullscreenElement ? document.exitFullscreen() : rootEl?.requestFullscreen?.()) }, "Fullscreen"),
      button({ onclick: () => emit("kine:cast-req", { ex: plan.val[play.val.idx] || FB[0], ...play.val, kcal: kcal.val }) }, "Cast"),
      button({ onclick: finish }, "Finish")),
    div({ style: row },
      label("RPE ", input({ type: "number", min: 1, max: 10, value: () => play.val.rpe, oninput: (e) => (play.val = { ...play.val, rpe: +e.target.value }) })),
      label("Sore ", input({ type: "number", min: 1, max: 10, value: () => play.val.sore, oninput: (e) => (play.val = { ...play.val, sore: +e.target.value }) })),
      span(() => "Reps: " + play.val.reps)))));
  const dispose = () => { pause(); try { window.speechSynthesis?.cancel(); actx?.close(); } catch {} cl.splice(0).forEach((f) => { try { f(); } catch {} }); };
  return { id: "kine-player", dispose };
};
