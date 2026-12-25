/**
 * @fileoverview Lets athletes build, save, and execute structured work/rest interval templates with live heart-rate zone coaching cues.
 * Persists plans in SQLite cardio_intervals, consumes ble:hr and wearos:hr, emits cardio:interval ticks, and triggers Web Audio tones and native haptics.
 * Runs as an air-gapped, zero-import cartridge that stops timers, closes its AudioContext, and removes listeners in dispose().
 */
export default ({ van, tags, toast, db, native, state, emit, on }) => {
  const { article, div, form, input, select, option, button, b, small } = tags, unsubs = [];
  const plans = van.state([]), run = van.state({ on: false, idx: 0, rem: 0, steps: [], hr: 0, cue: "Idle" });
  let timer = null, actx = null;
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_intervals(id TEXT PRIMARY KEY,name TEXT,steps TEXT,ts INTEGER)", [], "cardio:init");
  const load = async () => { plans.val = (await db.query("SELECT * FROM cardio_intervals ORDER BY ts DESC LIMIT 20")) || []; };
  const beep = (hz = 880) => {
    try { native?.haptics?.vibrate?.({ duration: 150 }); } catch {}
    try { actx ||= new (globalThis.AudioContext || globalThis.webkitAudioContext)(); const o = actx.createOscillator(); o.frequency.value = hz; o.connect(actx.destination); o.start(); o.stop(actx.currentTime + .12); } catch {}
  };
  const hrZone = (hr) => {
    const { rhr = 58, mhr = 190, lthr = 0 } = state?.cardioProf?.val || {};
    const [r, th] = rhr > 0 && mhr > rhr ? [(hr - rhr) / (mhr - rhr), [.5, .6, .7, .8, .9]] : lthr > 0 ? [hr / lthr, [.81, .89, .93, .99, 1.06]] : [hr / (mhr || 190), [.5, .6, .7, .8, .9]];
    return th.filter(t => r >= t).length;
  };
  const stop = () => { clearInterval(timer); timer = null; run.val = { ...run.val, on: false, cue: "Stopped" }; };
  const start = (steps) => {
    if (!steps?.length) return;
    stop(); run.val = { ...run.val, on: true, idx: 0, rem: steps[0].sec, steps, cue: `Go: ${steps[0].label} (Z${steps[0].z})` }; beep(880);
    timer = setInterval(() => {
      const r = run.val;
      if (r.rem > 1) { run.val = { ...r, rem: r.rem - 1 }; return emit("cardio:interval", { idx: r.idx, rem: r.rem - 1, targetZ: r.steps[r.idx].z }); }
      const nx = r.idx + 1;
      if (nx >= r.steps.length) { stop(); beep(1320); return toast("Interval workout complete", "Intervals"); }
      run.val = { ...r, idx: nx, rem: r.steps[nx].sec, cue: `Next: ${r.steps[nx].label} (Z${r.steps[nx].z})` }; beep(1040);
    }, 1e3);
  };
  const savePlan = async (e) => {
    e.preventDefault(); const f = new FormData(e.target), reps = Math.max(1, +f.get("reps") || 4), steps = [];
    for (let i = 0; i < reps; i++) steps.push({ label: `Work ${i + 1}`, sec: +f.get("wsec") || 120, z: +f.get("wz") || 4 }, { label: `Rest ${i + 1}`, sec: +f.get("rsec") || 60, z: +f.get("rz") || 2 });
    await db.run("INSERT OR IGNORE INTO cardio_intervals VALUES(?,?,?,?)", [crypto.randomUUID(), f.get("name") || `${reps}x Interval`, JSON.stringify(steps), Date.now()], "cardio:intervals");
    e.target.reset(); await load(); toast("Interval plan saved", "Intervals");
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.5rem" },
    b(() => run.val.on ? `${run.val.cue} — ${run.val.rem}s (HR ${run.val.hr || "--"})` : "Structured Interval Builder"),
    form({ onsubmit: savePlan, style: "display:flex;gap:.35rem;flex-wrap:wrap" },
      input({ name: "name", placeholder: "Name (4x3m Z4)", required: true }),
      input({ name: "reps", type: "number", value: 4, style: "width:3.5rem" }),
      input({ name: "wsec", type: "number", value: 180, placeholder: "Work s", style: "width:4.5rem" }),
      select({ name: "wz" }, ...[1, 2, 3, 4, 5].map(z => option({ value: z, selected: z === 4 }, `Work Z${z}`))),
      input({ name: "rsec", type: "number", value: 90, placeholder: "Rest s", style: "width:4.5rem" }),
      select({ name: "rz" }, ...[1, 2, 3, 4, 5].map(z => option({ value: z, selected: z === 2 }, `Rest Z${z}`))),
      button({ type: "submit", style: "background:var(--ac);color:#fff" }, "Save Plan")),
    () => div({ style: "display:flex;gap:.35rem;flex-wrap:wrap" }, ...plans.val.map(p => button({ type: "button", onclick: () => start(JSON.parse(p.steps || "[]")) }, `▶ ${p.name}`)), run.val.on ? button({ type: "button", onclick: stop }, "Stop") : small("")));
  const onHr = (d) => {
    const r = run.val; if (!d?.hr) return;
    const z = hrZone(d.hr), tgt = r.steps[r.idx]?.z, cue = r.on && tgt ? (z < tgt ? `Push up to Z${tgt}` : z > tgt ? `Ease to Z${tgt}` : `On target Z${tgt}`) : r.cue;
    if (r.on && tgt && z !== tgt && r.rem % 10 === 0) beep(z > tgt ? 440 : 660);
    run.val = { ...r, hr: d.hr, cue };
  };
  unsubs.push(on("ble:hr", onHr), on("wearos:hr", onHr), on("db:changed", d => { if (d?.tag === "cardio:intervals") load(); }));
  init().then(load);
  return { id: "cardio-intervals", dispose() { unsubs.splice(0).forEach(u => u?.()); stop(); actx?.close?.().catch(() => {}); actx = null; } };
};
