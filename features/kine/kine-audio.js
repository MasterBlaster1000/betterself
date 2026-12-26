/**
* @fileoverview Provides local audio file playback routed through an ambient Web Audio gain bus alongside embedded public YouTube playlists. Configures native/browser ambient audio sessions, creates object URLs for uploaded tracks, and temporarily ducks playback volume on kine:duck and audio:duck events. Functions as a zero-import media cartridge decoupled from the player, closing the AudioContext, revoking blob URLs, and removing listeners in dispose().
 */
export default (ctx) => {
  const { van, tags, navigate, native, on } = ctx;
  const { section, article, div, strong, input, audio, iframe, small } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const ytUrl = van.state(""), ytId = (u = "") => { try { return new URL(u).searchParams.get("list") || ""; } catch { return ""; } };
  let actx, mGain, audEl, duckUntil = 0;
  const initAud = () => {
    try {
      if (navigator.audioSession) navigator.audioSession.type = "ambient";
      native?.audio?.configure?.({ mixWithOthers: true, duckOthers: true });
      if (!actx) { actx = new (window.AudioContext || window.webkitAudioContext)(); mGain = actx.createGain(); mGain.connect(actx.destination); }
      if (actx.state === "suspended") actx.resume();
      if (audEl && !audEl.wired) { actx.createMediaElementSource(audEl).connect(mGain); audEl.wired = 1; }
    } catch {}
  };
  const duck = (ms = 1400, level = 0.22) => {
    if (!actx || !mGain) return;
    const dur = Number(ms) > 0 ? Number(ms) : 1400;
    const lvl = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0.22;
    const t = actx.currentTime;
    duckUntil = Math.max(duckUntil, t + dur / 1000);
    try {
      mGain.gain.cancelScheduledValues(t);
      mGain.gain.setValueAtTime(mGain.gain.value, t);
    } catch {}
    mGain.gain.setTargetAtTime(lvl, t, 0.05);
    mGain.gain.setTargetAtTime(1, duckUntil, 0.15);
  };
  const onDuck = (d) => duck(typeof d === "number" ? d : (d?.ms ?? d?.duration ?? 1400), d?.gain ?? d?.level ?? 0.22);
  cl.push(on("kine:duck", onDuck), on("audio:duck", onDuck));
  const view = () => {
    audEl = audio({ controls: true, style: "height:32px" });
    return section(article({ style: card },
      div({ style: row }, strong("Soundtrack & YouTube"),
        input({ type: "file", accept: "audio/*", multiple: true, onchange: (e) => { const f = e.target.files?.[0]; if (!f) return; const u = URL.createObjectURL(f); cl.push(() => URL.revokeObjectURL(u)); audEl.src = u; initAud(); } }),
        audEl, input({ type: "url", placeholder: "Public YouTube Playlist (?list=...)", oninput: (e) => (ytUrl.val = e.target.value) })),
      () => div(ytId(ytUrl.val) ? iframe({ src: "https://www.youtube.com/embed/videoseries?list=" + ytId(ytUrl.val), allow: "autoplay; encrypted-media", allowfullscreen: true, style: "width:100%;height:170px;border:1px solid var(--bd);border-radius:8px;margin-top:.5rem" }) : small("Attach local audio (ducked ambient bus) or a public YouTube playlist."))));
  };
  const dispose = () => { duckUntil = 0; try { actx?.close(); } catch {} cl.splice(0).forEach((f) => { try { f(); } catch {} }); };
  return { id: "kine-audio", dispose };
};
