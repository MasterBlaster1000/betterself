/**
 * @fileoverview Lets athletes build, save, and execute custom work/rest interval templates with live heart-rate zone coaching cues, audio-ducking-friendly Web Audio tones, native haptics, and drift-resistant wall-clock timing.
 * Persists plans in SQLite cardio_intervals, consumes ble:hr and wearos:hr, and emits structured cardio:interval lifecycle & split boundary events for sibling lap/live cartridges.
 * Runs as an air-gapped, zero-import cartridge that stops timers, suspends/closes its AudioContext, and removes listeners in dispose().
 */
export default ({ van, tags, toast, db, native, state, emit, on }) => {
  const { article, div, form, input, select, option, button, b, small } = tags, unsubs = [];
  const plans = van.state([]), run = van.state({ on: false, idx: 0, rem: 0, steps: [], hr: 0, cue: "Idle" });
  let timer = null, actx = null, duckTimer = null, stepEndTs = 0;

  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_intervals(id TEXT PRIMARY KEY,name TEXT,steps TEXT,ts INTEGER)", [], "cardio:init");
  const load = async () => { plans.val = (await db.query("SELECT * FROM cardio_intervals ORDER BY ts DESC LIMIT 20")) || []; };

  const releaseAudio = () => {
    clearTimeout(duckTimer); duckTimer = null;
    try { actx?.suspend?.().catch?.(() => {}); } catch {}
    try { native?.audio?.unduck?.(); } catch {}
    try { native?.audioSession?.setActive?.(false); } catch {}
  };

  const beep = async (hz = 880, dur = 0.14) => {
    try { native?.haptics?.vibrate?.({ duration: 140 }); } catch {}
    try {
      native?.audio?.duck?.();
      native?.audioSession?.setActive?.(true, { mixWithOthers: true, duckOthers: true });
    } catch {}
    try {
      actx ||= new (globalThis.AudioContext || globalThis.webkitAudioContext)();
      if (actx.state === "suspended") await actx.resume();
      const now = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = hz;
      g.gain.setValueAtTime(0.001, now);
      g.gain.exponentialRampToValueAtTime(0.25, now + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);
      o.connect(g); g.connect(actx.destination);
      o.start(now); o.stop(now + dur + 0.01);
      clearTimeout(duckTimer);
      duckTimer = setTimeout(releaseAudio, Math.round((dur + 0.12) * 1e3));
    } catch {
      releaseAudio();
    }
  };

  const hrZone = (hr) => {
    const { rhr = 58, mhr = 190, lthr = 0 } = state?.cardioProf?.val || {};
    const [r, th] = rhr > 0 && mhr > rhr ? [(hr - rhr) / (mhr - rhr), [.5, .6, .7, .8, .9]] : lthr > 0 ? [hr / lthr, [.81, .89, .93, .99, 1.06]] : [hr / (mhr || 190), [.5, .6, .7, .8, .9]];
    return th.filter(t => r >= t).length;
  };

  const stop = (completed = false) => {
    const wasOn = run.val.on, prevIdx = run.val.idx, prevStep = run.val.steps[prevIdx];
    clearInterval(timer); timer = null; stepEndTs = 0;
    run.val = { ...run.val, on: false, rem: 0, cue: completed ? "Complete" : "Stopped" };
    if (wasOn) {
      emit("cardio:interval", {
        phase: completed ? "complete" : "stop",
        idx: prevIdx,
        label: prevStep?.label || "",
        rem: 0,
        targetZ: prevStep?.z || 0,
        split: completed
      });
    }
  };

  const start = (steps) => {
    if (!steps?.length) return;
    stop(false);
    const first = steps[0];
    stepEndTs = Date.now() + first.sec * 1e3;
    run.val = { ...run.val, on: true, idx: 0, rem: first.sec, steps, cue: `Go: ${first.label} (Z${first.z})` };
    emit("cardio:interval", { phase: "start", idx: 0, label: first.label, sec: first.sec, rem: first.sec, targetZ: first.z, split: true });
    beep(880);
    timer = setInterval(() => {
      const r = run.val;
      if (!r.on) return;
      const rem = Math.max(0, Math.ceil((stepEndTs - Date.now()) / 1e3));
      if (rem > 0) {
        if (rem !== r.rem) {
          run.val = { ...r, rem };
          const cur = r.steps[r.idx];
          emit("cardio:interval", { phase: "tick", idx: r.idx, label: cur.label, rem, targetZ: cur.z, split: false });
        }
        return;
      }
      const nx = r.idx + 1;
      if (nx >= r.steps.length) {
        stop(true);
        beep(1320, 0.22);
        return toast("Interval workout complete", "Intervals");
      }
      const nextStep = r.steps[nx];
      stepEndTs = Date.now() + nextStep.sec * 1e3;
      run.val = { ...r, idx: nx, rem: nextStep.sec, cue: `Next: ${nextStep.label} (Z${nextStep.z})` };
      emit("cardio:interval", { phase: "transition", idx: nx, label: nextStep.label, sec: nextStep.sec, rem: nextStep.sec, targetZ: nextStep.z, split: true });
      beep(1040);
    }, 250);
  };

  const savePlan = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target), reps = Math.max(1, +f.get("reps") || 4), steps = [];
    for (let i = 0; i < reps; i++) {
      steps.push(
        { label: `Work ${i + 1}`, sec: Math.max(5, +f.get("wsec") || 120), z: +f.get("wz") || 4 },
        { label: `Rest ${i + 1}`, sec: Math.max(5, +f.get("rsec") || 60), z: +f.get("rz") || 2 }
      );
    }
    await db.run("INSERT OR IGNORE INTO cardio_intervals VALUES(?,?,?,?)", [crypto.randomUUID(), f.get("name") || `${reps}x Interval`, JSON.stringify(steps), Date.now()], "cardio:intervals");
    e.target.reset();
    await load();
    toast("Interval plan saved", "Intervals");
  };

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.5rem" },
    b(() => run.val.on ? `${run.val.cue} — ${run.val.rem}s (HR ${run.val.hr || "--"})` : "Structured Interval Builder"),
    form({ onsubmit: savePlan, style: "display:flex;gap:.35rem;flex-wrap:wrap" },
      input({ name: "name", placeholder: "Name (4x3m Z4)", required: true }),
      input({ name: "reps", type: "number", value: 4, min: 1, style: "width:3.5rem" }),
      input({ name: "wsec", type: "number", value: 180, min: 5, placeholder: "Work s", style: "width:4.5rem" }),
      select({ name: "wz" }, ...[1, 2, 3, 4, 5].map(z => option({ value: z, selected: z === 4 }, `Work Z${z}`))),
      input({ name: "rsec", type: "number", value: 90, min: 5, placeholder: "Rest s", style: "width:4.5rem" }),
      select({ name: "rz" }, ...[1, 2, 3, 4, 5].map(z => option({ value: z, selected: z === 2 }, `Rest Z${z}`))),
      button({ type: "submit", style: "background:var(--ac);color:#fff" }, "Save Plan")),
    () => div({ style: "display:flex;gap:.35rem;flex-wrap:wrap" },
      ...plans.val.map(p => button({ type: "button", onclick: () => start(JSON.parse(p.steps || "[]")) }, `▶ ${p.name}`)),
      run.val.on ? button({ type: "button", onclick: () => stop(false) }, "Stop") : small("")));

  const onHr = (d) => {
    const r = run.val;
    if (!d?.hr) return;
    const z = hrZone(d.hr), tgt = r.steps[r.idx]?.z;
    const cue = r.on && tgt ? (z < tgt ? `Push up to Z${tgt}` : z > tgt ? `Ease to Z${tgt}` : `On target Z${tgt}`) : r.cue;
    if (r.on && tgt && z !== tgt && r.rem > 0 && r.rem % 10 === 0) beep(z > tgt ? 440 : 660, 0.1);
    run.val = { ...r, hr: d.hr, cue };
  };

  unsubs.push(on("ble:hr", onHr), on("wearos:hr", onHr), on("db:changed", d => { if (d?.tag === "cardio:intervals") load(); }));
  init().then(load);
  return {
    id: "cardio-intervals",
    view,
    dispose() {
      unsubs.splice(0).forEach(u => u?.());
      stop(false);
      releaseAudio();
      actx?.close?.().catch?.(() => {});
      actx = null;
    }
  };
};
