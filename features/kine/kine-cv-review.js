/**
 * @fileoverview Records temporary webcam form-review videos into the Origin Private File System (OPFS) with in-app playback, download, and manual purge controls. Requests camera access via getUserMedia, manages kineRev.webm in OPFS alongside blob URLs, and listens to kine:session to auto-purge unkept clips when a workout ends. Operates as an isolated video-review sibling independent of CV tracking, stopping active recorders, purging temporary files, and revoking URLs in dispose().
 */
export default (ctx) => {
  const { van, tags, toast, navigate, on } = ctx;
  const { section, article, div, strong, button, video, a, small } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const st = van.state({ rec: 0, url: "", kept: 0 });
  let camS, recM, chunks = [];
  const purge = async () => {
    try { if (!st.val.kept) { const d = await navigator.storage?.getDirectory?.(); await d?.removeEntry?.("kineRev.webm").catch(() => {}); } } catch {}
    if (st.val.url) { URL.revokeObjectURL(st.val.url); st.val = { ...st.val, url: "" }; }
  };
  const stop = () => {
    if (recM && recM.state !== "inactive") recM.stop();
    camS?.getTracks().forEach((t) => t.stop()); camS = null;
    st.val = { ...st.val, rec: 0 };
  };
  const toggle = async () => {
    if (st.val.rec) return stop();
    if (!window.MediaRecorder) return toast("MediaRecorder unsupported", "Review", { variant: "danger" });
    try {
      await purge();
      camS = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 320, height: 240 }, audio: false });
      chunks = []; recM = new MediaRecorder(camS);
      recM.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recM.onstop = async () => {
        const bl = new Blob(chunks, { type: "video/webm" });
        try { const d = await navigator.storage?.getDirectory?.(), fh = await d?.getFileHandle?.("kineRev.webm", { create: true }), w = await fh?.createWritable?.(); if (w) { await w.write(bl); await w.close(); } } catch {}
        st.val = { ...st.val, url: URL.createObjectURL(bl), kept: 0 };
      };
      recM.start(); st.val = { ...st.val, rec: 1, kept: 0 };
    } catch { toast("Camera unavailable", "OPFS Review", { variant: "danger" }); stop(); }
  };
  cl.push(on("kine:session", () => { stop(); purge(); }));
  const view = () => section(article({ style: card },
    div({ style: row }, strong("OPFS Form Video Review"), button({ onclick: toggle }, () => (st.val.rec ? "Stop Recording" : "Record Review")), button({ onclick: purge }, "Purge")),
    () => (st.val.url ? div({ style: row }, video({ src: st.val.url, controls: true, style: "max-width:260px;border-radius:6px" }), a({ href: st.val.url, download: "kine-review.webm", onclick: () => (st.val = { ...st.val, kept: 1 }) }, "Download Review")) : small("Temporary WebM stored in OPFS and auto-purged on session end unless downloaded."))));
  const dispose = () => { stop(); purge(); cl.splice(0).forEach((f) => { try { f(); } catch {} }); };
  return { id: "kine-cv-review", dispose };
};
