/**
* @fileoverview Renders a live 2D canvas stick-figure movement animation and triggers remote display casting via Chromecast, AirPlay, native cast plugins, or PresentationRequest. Runs a requestAnimationFrame draw loop that automatically pauses whenever the view is backgrounded, hidden (document.hidden or offscreen/detached), or no active session is running (!state.kineActive), displays casting status toasts, and subscribes to kine:tick and kine:cast-req events. Operates as a stateless, independently deletable visual sibling reading null-safe state.kineActive and canceling animation frames, observers, and listeners on dispose().
 */
export default (ctx) => {
  const { van, tags, toast, navigate, native, state, on } = ctx;
  const { section, article, div, canvas, video, button, select, option, strong, small } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const info = van.state({ name: "BW Squat", pat: "squat", plane: "sagittal", joint: "knee", sec: 40, phase: "Work", reps: 0, kcal: 0, cast: "" });
  let cEl, vEl, rafId = 0, io, inView = true, bg = false, disposed = false, lastT = 0;
  const isActive = () => {
    const s = state?.kineActive;
    return Boolean(s && typeof s === "object" && "val" in s ? s.val : s);
  };
  const canRun = () => !disposed && !bg && !document.hidden && inView && Boolean(cEl?.isConnected) && isActive();
  const stopLoop = () => { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } };
  const renderFrame = (t = lastT) => {
    if (!cEl) return;
    lastT = t;
    const g = cEl.getContext("2d");
    if (!g) return;
    const cur = info.val, k = (Math.sin(t / 450) + 1) / 2;
    g.fillStyle = "#0b0f17"; g.fillRect(0, 0, 320, 200);
    g.strokeStyle = "#38bdf8"; g.lineWidth = 4; g.lineCap = "round";
    const dip = cur.pat === "squat" ? k * 34 : cur.pat === "hinge" ? k * 24 : cur.pat === "push" ? k * 20 : k * 14, hx = 160, hy = 45 + dip;
    g.beginPath(); g.arc(hx, hy - 14, 10, 0, 6.28); g.moveTo(hx, hy); g.lineTo(hx, hy + 52);
    g.moveTo(hx, hy + 14); g.lineTo(hx - 28, hy + 32 - k * 22); g.moveTo(hx, hy + 14); g.lineTo(hx + 28, hy + 32 - k * 22);
    g.moveTo(hx, hy + 52); g.lineTo(hx - 22, hy + 96 - dip * 0.6); g.lineTo(hx - 22, 180);
    g.moveTo(hx, hy + 52); g.lineTo(hx + 22, hy + 96 - dip * 0.6); g.lineTo(hx + 22, 180); g.stroke();
    g.fillStyle = "#e2e8f0"; g.font = "12px system-ui"; g.fillText(cur.name + " · " + cur.plane + " · " + cur.joint, 10, 18);
  };
  const draw = (t) => {
    rafId = 0;
    if (!canRun()) return;
    renderFrame(t);
    rafId = requestAnimationFrame(draw);
  };
  const syncLoop = () => {
    if (canRun()) { if (!rafId) rafId = requestAnimationFrame(draw); }
    else stopLoop();
  };
  const onVis = () => { if (!document.hidden) bg = false; syncLoop(); };
  const onHide = () => { bg = true; stopLoop(); };
  const onShow = () => { bg = false; syncLoop(); };
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("pagehide", onHide);
  window.addEventListener("pageshow", onShow);
  cl.push(
    () => document.removeEventListener("visibilitychange", onVis),
    () => window.removeEventListener("pagehide", onHide),
    () => window.removeEventListener("pageshow", onShow),
    () => { io?.disconnect(); io = null; }
  );
  if (typeof van?.derive === "function") {
    van.derive(() => { if (disposed) return; isActive(); syncLoop(); });
  }
  const castNow = async () => {
    const d = info.val, pl = { ex: d.name, sec: d.sec, phase: d.phase, reps: d.reps, kcal: d.kcal };
    try {
      if (window.cast?.framework?.CastContext) { const s = await window.cast.framework.CastContext.getInstance().requestSession(); s?.sendMessage?.("urn:x-cast:kine", pl); info.val = { ...d, cast: "Chromecast" }; }
      else if (native?.cast?.send) { await native.cast.send(pl); info.val = { ...d, cast: "Cast Plugin" }; }
      else if (vEl?.webkitShowPlaybackTargetPicker) { vEl.webkitShowPlaybackTargetPicker(); info.val = { ...d, cast: "AirPlay" }; }
      else if (window.PresentationRequest) { const html = "<body style='margin:0;background:#000;color:#fff;display:grid;place-items:center;font:700 10vw system-ui'>" + d.name + " " + d.sec + "s</body>"; await new PresentationRequest(["data:text/html," + encodeURIComponent(html)]).start(); info.val = { ...d, cast: "Screen Cast" }; }
      else toast("Cast SDK / AirPlay ready on supported devices", "Cast");
    } catch { toast("Cast canceled", "Cast"); }
  };
  cl.push(on("kine:tick", (d) => {
    const ex = d?.ex || state?.kineActive?.val;
    if (ex) info.val = { ...info.val, ...ex, sec: d.sec ?? info.val.sec, phase: d.phase || info.val.phase, reps: d.reps ?? info.val.reps, kcal: d.kcal ?? info.val.kcal };
    if (!rafId) renderFrame();
    syncLoop();
  }));
  cl.push(on("kine:cast-req", (d) => {
    if (d?.ex) { info.val = { ...info.val, ...d.ex, sec: d.sec ?? info.val.sec }; if (!rafId) renderFrame(); }
    castNow();
  }));
  const view = () => {
    stopLoop();
    io?.disconnect(); io = null;
    inView = true;
    cEl = canvas({ width: 320, height: 200, style: "width:100%;max-width:460px;border-radius:8px;border:1px solid var(--bd);background:#0b0f17" });
    vEl = video({ muted: true, playsinline: true, style: "display:none" });
    renderFrame(lastT);
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver((entries) => {
        inView = Boolean(entries[entries.length - 1]?.isIntersecting);
        syncLoop();
      });
      io.observe(cEl);
    }
    queueMicrotask(syncLoop);
    return section(article({ style: card }, div({ style: row }, strong(() => info.val.name), small(() => (info.val.cast ? "Cast: " + info.val.cast : "")), select({ value: () => info.val.pat, onchange: (e) => { info.val = { ...info.val, pat: e.target.value, name: e.target.value.toUpperCase() }; if (!rafId) renderFrame(); } }, ...["squat", "hinge", "push", "pull", "core"].map((k) => option({ value: k }, k))), button({ onclick: castNow }, "Cast / AirPlay")), cEl, vEl));
  };
  const dispose = () => {
    disposed = true;
    stopLoop();
    cl.splice(0).forEach((f) => { try { f(); } catch {} });
    cEl = null; vEl = null;
  };
  return { id: "kine-demo", dispose };
};
