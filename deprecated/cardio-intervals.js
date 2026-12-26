/**
 * @fileoverview Lets athletes build, pre-load from quick-start templates, save, schedule into a shared training calendar, and execute custom work/rest interval workouts with live heart-rate zone coaching cues, kine:duck / audio:duck signaling for kine-audio.js, native haptics, and drift-resistant wall-clock timing.
 * Persists plans in SQLite cardio_intervals and scheduled sessions in shared training_schedule, consumes ble:hr and wearos:hr, emits kine:duck & audio:duck before audio cues, and emits structured cardio:interval lifecycle & split boundary events for sibling lap/live cartridges.
 * Runs as an air-gapped, zero-import cartridge that stops timers, releases audio ducking, suspends/closes its AudioContext, and removes listeners in dispose().
 */
export default ({ van, tags, toast, db, native, state, emit, on }) => {
  const { article, div, form, input, select, option, button, b, small } = tags, unsubs = [];
  const TEMPLATES = [
    { name: "4x4 Norwegian", reps: 4, wsec: 240, wz: 4, rsec: 180, rz: 2 },
    { name: "30/30s VO2", reps: 10, wsec: 30, wz: 5, rsec: 30, rz: 2 },
    { name: "Tempo Cruise", reps: 2, wsec: 900, wz: 3, rsec: 180, rz: 2 },
    { name: "Tabata 20/10", reps: 8, wsec: 20, wz: 5, rsec: 10, rz: 1 }
  ];
  const todayIso = () => new Date().toISOString().slice(0, 10);
  const safeParse = (s, fb = []) => { try { return JSON.parse(s || "[]"); } catch { return fb; } };
  const buildSteps = ({ reps = 4, wsec = 180, wz = 4, rsec = 90, rz = 2 }) => {
    const n = Math.max(1, +reps || 4), w = Math.max(5, +wsec || 120), r = Math.max(5, +rsec || 60);
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push(
        { label: `Work ${i + 1}`, sec: w, z: +wz || 4 },
        { label: `Rest ${i + 1}`, sec: r, z: +rz || 2 }
      );
    }
    return out;
  };

  const plans = van.state([]), scheduled = van.state([]);
  const draft = van.state({ name: "", reps: 4, wsec: 180, wz: 4, rsec: 90, rz: 2 });
  const schedDate = van.state(todayIso());
  const run = van.state({ on: false, idx: 0, rem: 0, steps: [], hr: 0, cue: "Idle" });
  let timer = null, actx = null, duckTimer = null, stepEndTs = 0, ducked = false, activeSchedId = null;

  const init = async () => {
    await db.run("CREATE TABLE IF NOT EXISTS cardio_intervals(id TEXT PRIMARY KEY,name TEXT,steps TEXT,ts INTEGER)", [], "cardio:init");
    await db.run("CREATE TABLE IF NOT EXISTS training_schedule(id TEXT PRIMARY KEY,date TEXT,title TEXT,type TEXT,plan_id TEXT,payload TEXT,status TEXT DEFAULT 'scheduled',ts INTEGER)", [], "training:init");
  };

  const load = async () => {
    plans.val = (await db.query("SELECT * FROM cardio_intervals ORDER BY ts DESC LIMIT 20")) || [];
    scheduled.val = (await db.query("SELECT * FROM training_schedule WHERE type = 'cardio_interval' ORDER BY date ASC, ts DESC LIMIT 12")) || [];
  };

  const emitDuck = (active, ms = 0) => {
    const payload = { active, duck: active, gain: active ? 0.25 : 1, ms, durationMs: ms, source: "cardio-intervals" };
    emit("kine:duck", payload);
    emit("audio:duck", payload);
  };

  const releaseAudio = () => {
    clearTimeout(duckTimer); duckTimer = null;
    if (ducked) {
      ducked = false;
      emitDuck(false, 0);
    }
    try { actx?.suspend?.().catch?.(() => {}); } catch {}
    try { native?.audio?.unduck?.(); } catch {}
    try { native?.audioSession?.setActive?.(false); } catch {}
  };

  const beep = async (hz = 880, dur = 0.14) => {
    const holdMs = Math.round((dur + 0.16) * 1e3);
    try { native?.haptics?.vibrate?.({ duration: 140 }); } catch {}
    ducked = true;
    emitDuck(true, holdMs);
    try {
      native?.audio?.duck?.();
      native?.audioSession?.setActive?.(true, { mixWithOthers: true, duckOthers: true });
    } catch {}
    try {
      actx ||= new (globalThis.AudioContext || globalThis.webkitAudioContext)();
      if (actx.state === "suspended") await actx.resume();
      const now = actx.currentTime + 0.025, o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = hz;
      g.gain.setValueAtTime(0.001, now);
      g.gain.exponentialRampToValueAtTime(0.25, now + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);
      o.connect(g); g.connect(actx.destination);
      o.start(now); o.stop(now + dur + 0.01);
      clearTimeout(duckTimer);
      duckTimer = setTimeout(releaseAudio, holdMs);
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
    const wasOn = run.val.on, prevIdx = run.val.idx, prevStep = run.val.steps[prevIdx], doneSched = activeSchedId;
    clearInterval(timer); timer = null; stepEndTs = 0; activeSchedId = null;
    run.val = { ...run.val, on: false, rem: 0, cue: completed ? "Complete" : "Stopped" };
    if (wasOn) {
      if (completed && doneSched) {
        db.run("UPDATE training_schedule SET status = 'completed' WHERE id = ?", [doneSched], "training:schedule").then(load).catch(() => {});
      }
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

  const start = (steps, schedId = null) => {
    if (!steps?.length) return;
    stop(false);
    activeSchedId = schedId;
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

  const applyTemplate = (t) => {
    draft.val = { name: t.name, reps: t.reps, wsec: t.wsec, wz: t.wz, rsec: t.rsec, rz: t.rz };
    toast(`Loaded ${t.name}`, "Intervals");
  };

  const savePlan = async (e) => {
    e.preventDefault();
    const d = draft.val, steps = buildSteps(d);
    const title = (d.name || "").trim() || `${Math.max(1, +d.reps || 4)}x Interval`;
    await db.run(
      "INSERT OR IGNORE INTO cardio_intervals(id,name,steps,ts) VALUES(?,?,?,?)",
      [crypto.randomUUID(), title, JSON.stringify(steps), Date.now()],
      "cardio:intervals"
    );
    draft.val = { name: "", reps: 4, wsec: 180, wz: 4, rsec: 90, rz: 2 };
    await load();
    toast("Interval plan saved", "Intervals");
  };

  const scheduleWorkout = async ({ title, planId = "", steps }) => {
    const d = schedDate.val || todayIso();
    const name = (title || "").trim() || `${Math.max(1, +draft.val.reps || 4)}x Interval`;
    const totalSec = steps.reduce((acc, s) => acc + (+s.sec || 0), 0);
    await db.run(
      "INSERT OR IGNORE INTO training_schedule(id,date,title,type,plan_id,payload,status,ts) VALUES(?,?,?,?,?,?,?,?)",
      [crypto.randomUUID(), d, name, "cardio_interval", planId, JSON.stringify({ steps, totalSec }), "scheduled", Date.now()],
      "training:schedule"
    );
    await load();
    toast(`Scheduled "${name}" for ${d}`, "Schedule");
  };

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.5rem" },
    b(() => run.val.on ? `${run.val.cue} — ${run.val.rem}s (HR ${run.val.hr || "--"})` : "Structured Interval Builder"),
    div({ style: "display:flex;gap:.35rem;flex-wrap:wrap;align-items:center" },
      small("Quick-start:"),
      ...TEMPLATES.map(t => button({ type: "button", onclick: () => applyTemplate(t) }, t.name))),
    form({ onsubmit: savePlan, style: "display:flex;gap:.35rem;flex-wrap:wrap;align-items:center" },
      input({
        name: "name",
        placeholder: "Name (4x3m Z4)",
        required: true,
        value: () => draft.val.name,
        oninput: e => { draft.val = { ...draft.val, name: e.target.value }; }
      }),
      input({
        name: "reps",
        type: "number",
        min: 1,
        style: "width:3.5rem",
        value: () => draft.val.reps,
        oninput: e => { draft.val = { ...draft.val, reps: +e.target.value }; }
      }),
      input({
        name: "wsec",
        type: "number",
        min: 5,
        placeholder: "Work s",
        style: "width:4.5rem",
        value: () => draft.val.wsec,
        oninput: e => { draft.val = { ...draft.val, wsec: +e.target.value }; }
      }),
      select({
        name: "wz",
        value: () => String(draft.val.wz),
        onchange: e => { draft.val = { ...draft.val, wz: +e.target.value }; }
      }, ...[1, 2, 3, 4, 5].map(z => option({ value: String(z), selected: () => draft.val.wz === z }, `Work Z${z}`))),
      input({
        name: "rsec",
        type: "number",
        min: 5,
        placeholder: "Rest s",
        style: "width:4.5rem",
        value: () => draft.val.rsec,
        oninput: e => { draft.val = { ...draft.val, rsec: +e.target.value }; }
      }),
      select({
        name: "rz",
        value: () => String(draft.val.rz),
        onchange: e => { draft.val = { ...draft.val, rz: +e.target.value }; }
      }, ...[1, 2, 3, 4, 5].map(z => option({ value: String(z), selected: () => draft.val.rz === z }, `Rest Z${z}`))),
      button({ type: "submit", style: "background:var(--ac);color:#fff" }, "Save Plan"),
      button({ type: "button", onclick: () => start(buildSteps(draft.val)) }, "▶ Start"),
      input({
        name: "schedDate",
        type: "date",
        value: () => schedDate.val,
        oninput: e => { schedDate.val = e.target.value; }
      }),
      button({
        type: "button",
        onclick: () => scheduleWorkout({ title: draft.val.name, steps: buildSteps(draft.val) })
      }, "📅 Schedule")),
    () => div({ style: "display:flex;gap:.35rem;flex-wrap:wrap;align-items:center" },
      ...plans.val.map(p => {
        const steps = safeParse(p.steps);
        return div({ style: "display:inline-flex;gap:.2rem" },
          button({ type: "button", onclick: () => start(steps) }, `▶ ${p.name}`),
          button({ type: "button", title: `Schedule for ${schedDate.val}`, onclick: () => scheduleWorkout({ title: p.name, planId: p.id, steps }) }, "📅"));
      }),
      run.val.on ? button({ type: "button", onclick: () => stop(false) }, "Stop") : small("")),
    () => scheduled.val.length ? div({ style: "display:flex;gap:.35rem;flex-wrap:wrap;align-items:center" },
      small("Scheduled:"),
      ...scheduled.val.map(s => {
        const payload = safeParse(s.payload, {});
        const steps = Array.isArray(payload) ? payload : (payload?.steps || []);
        const mark = s.status === "completed" ? "✓ " : "";
        return button({ type: "button", onclick: () => start(steps, s.id) }, `${mark}${s.date} · ${s.title}`);
      })) : small(""));

  const onHr = (d) => {
    const r = run.val;
    if (!d?.hr) return;
    const z = hrZone(d.hr), tgt = r.steps[r.idx]?.z;
    const cue = r.on && tgt ? (z < tgt ? `Push up to Z${tgt}` : z > tgt ? `Ease to Z${tgt}` : `On target Z${tgt}`) : r.cue;
    if (r.on && tgt && z !== tgt && r.rem > 0 && r.rem % 10 === 0) beep(z > tgt ? 440 : 660, 0.1);
    run.val = { ...r, hr: d.hr, cue };
  };

  unsubs.push(
    on("ble:hr", onHr),
    on("wearos:hr", onHr),
    on("db:changed", d => {
      if (d?.tag === "cardio:intervals" || d?.tag === "training:schedule" || d?.tag === "training_schedule") load();
    })
  );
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
