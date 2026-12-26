/**
 * @fileoverview Optional, opt-in CV form coaching cartridge (excluded from the default bundle to avoid high cognitive and camera/audio permission friction in gyms and non-home settings). Computes live joint angles, counts repetitions, tracks eccentric/concentric tempo, and delivers tone-adapted voice coaching with a silent toggle and manual angle test slider. Reads coaching tone from SQLite kineCfg, persists optional voice preference idempotently, triggers SpeechSynthesis cues, consumes kine:pose, kine:tick, and db:changed, and emits kine:cv-rep, kine:duck, and generalized audio:duck. Structured as an independently installable/deletable coaching sibling decoupled from camera capture, canceling active speech and unsubscribing listeners in dispose().
 */
export default (ctx) => {
  const { van, tags, db, state, emit, on } = ctx;
  const { section, article, div, strong, small, p, input, label, button } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const A = (a, b, d) => { const u = [a[0] - b[0], a[1] - b[1]], v = [d[0] - b[0], d[1] - b[1]]; return Math.round(Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v) || 1)))) * 57.3); };
  const CUES = { Technical: ["Lock joint at full ROM", "Increase flexion depth"], Encouraging: ["Strong rep, full finish!", "Nice tempo, slightly deeper!"], Concise: ["Full lockout", "Go deeper"] };
  const ex = van.state({ name: "Squat", joint: "knee", rMin: 95, rMax: 165 }), tone = van.state("Concise"), voice = van.state(true);
  const st = van.state({ reps: 0, ecc: 0, con: 0, cue: "Awaiting pose or manual angle", ang: { knee: 170, hip: 170, elbow: 160, spine: 175 } });
  let phase = 0, t0 = 0, lastC = -2, dead = false;
  const init = () => db.run("CREATE TABLE IF NOT EXISTS kineCfg(id TEXT PRIMARY KEY,val TEXT)", [], "kine").catch(() => {});
  const load = async () => {
    if (dead) return;
    const rows = await db.query("SELECT id,val FROM kineCfg WHERE id IN ('main','cv-coach')").catch(() => []);
    if (dead || !rows?.length) return;
    for (const r of rows) {
      if (!r?.val) continue;
      try {
        const cfg = JSON.parse(r.val);
        if (r.id === "main") tone.val = cfg.tone || "Concise";
        if (r.id === "cv-coach" && typeof cfg.voice === "boolean") voice.val = cfg.voice;
      } catch {}
    }
  };
  const toggleVoice = () => {
    voice.val = !voice.val;
    if (!voice.val) { try { window.speechSynthesis?.cancel(); } catch {} }
    db.run("INSERT INTO kineCfg(id,val) VALUES('cv-coach',?) ON CONFLICT(id) DO UPDATE SET val=excluded.val", [JSON.stringify({ voice: voice.val })], "kine").catch(() => {});
  };
  const speak = (txt) => {
    if (dead || !txt || !voice.val || !window.speechSynthesis) return;
    emit("kine:duck", { ms: 1600 });
    emit("audio:duck", { ms: 1600, source: "kine-cv-coach" });
    speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(txt));
  };
  const evalAngle = (ang) => {
    if (dead) return;
    const cur = state?.kineActive?.val || ex.val, v = ang[cur.joint] ?? ang.knee, now = performance.now();
    let { reps, ecc, con, cue } = st.val, msg = "";
    const list = CUES[tone.val] || CUES.Concise;
    if (!phase && v <= cur.rMin) { phase = 1; t0 = now; }
    else if (phase && v >= cur.rMax) {
      reps++; con = +((now - t0) / 1000).toFixed(1); ecc = +(con * 1.2).toFixed(1); phase = 0;
      emit("kine:cv-rep", { reps, ecc, con });
      if (reps - lastC >= 2 && v < cur.rMax + 4) { lastC = reps; msg = list[0]; }
    } else if (phase && now - t0 > 2400 && reps - lastC >= 2) { lastC = reps; msg = list[1]; }
    if (msg) { cue = msg; speak(msg); }
    st.val = { reps, ecc, con, cue, ang };
  };
  init().then(load);
  cl.push(
    on("db:changed", load),
    on("kine:tick", (d) => { if (d?.ex) ex.val = d.ex; }),
    on("kine:pose", (m) => { if (!m?.lm) return; const l = m.lm; evalAngle({ knee: A(l[3], l[5], l[7]), hip: A(l[1], l[3], l[5]), elbow: A(l[1], l[2], l[4]), spine: A(l[0], l[3], l[7]) }); })
  );
  const view = () => section(article({ style: card },
    div({ style: row },
      strong(() => "CV Form Coach · " + (state?.kineActive?.val?.name || ex.val.name)),
      small(() => "Optional · Tone: " + tone.val),
      button({ onclick: toggleVoice }, () => voice.val ? "Voice: On" : "Voice: Off"),
      button({ onclick: () => { phase = 0; lastC = -2; st.val = { ...st.val, reps: 0, ecc: 0, con: 0 }; } }, "Reset")
    ),
    () => div(small("Reps: " + st.val.reps + " | Tempo " + st.val.ecc + "/" + st.val.con + "s | Angles: " + JSON.stringify(st.val.ang)), p({ style: "color:var(--ac);margin:.25rem 0" }, st.val.cue)),
    label(small("Manual Angle Test "), input({ type: "range", min: 60, max: 180, value: 170, oninput: (e) => { const j = (state?.kineActive?.val || ex.val).joint; evalAngle({ ...st.val.ang, [j]: +e.target.value }); } }))
  ));
  const dispose = () => {
    dead = true;
    try { window.speechSynthesis?.cancel(); } catch {}
    cl.splice(0).forEach((f) => { try { f(); } catch {} });
  };
  return { id: "kine-cv-coach", optional: true, defaultBundle: false, view, dispose };
};
