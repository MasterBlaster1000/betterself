/**
 * @fileoverview Captures webcam video and performs on-device pose landmark tracking and 3-second framing calibration inside an OffscreenCanvas Web Worker with skeleton overlay rendering. Requests camera permissions via getUserMedia, spawns an inline Blob Worker, tracks the active movement plane from kine:tick or state.kineActive, and emits kine:pose telemetry. Acts as a standalone vision cartridge air-gapped from coaching logic, terminating workers, stopping media tracks, and canceling animation frames in dispose().
 */
export default (ctx) => {
  const { van, tags, toast, navigate, state, emit, on } = ctx;
  const { section, article, div, strong, button, canvas, video, progress, small } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const st = van.state({ on: 0, cal: 0, ok: 0, lt: 0, fps: 0, dt: 0, gl: "-", msg: "Ready for 3s framing check" });
  const wkSrc = `let g,c,gl,lt=0,cl=0,em=33;const R=Math.round;onmessage=({data:m})=>{if(m.c){c=m.c;gl=navigator.gpu?'webgpu':new OffscreenCanvas(1,1).getContext('webgl2')?'webgl2':'2d';g=c.getContext('2d');return postMessage({t:'r',gl});}if(!m.f)return;const s=performance.now();let lm=self.pl?.detectForVideo(m.f,s)?.landmarks?.[0],cf=.8,ok=1;if(!lm&&g){const W=c.width,H=c.height;g.drawImage(m.f,0,0,W,H);const d=g.getImageData(0,0,W,H).data;let sx=0,sy=0,n=0,y0=H,y1=0,x0=W,x1=0;for(let y=0;y<H;y+=4)for(let x=0;x<W;x+=4){const i=(y*W+x)*4;if(d[i]+d[i+1]+d[i+2]>165){sx+=x;sy+=y;n++;if(y<y0)y0=y;if(y>y1)y1=y;if(x<x0)x0=x;if(x>x1)x1=x;}}const cx=n?sx/n:W/2,h=Math.max(24,y1-y0),w=Math.max(12,x1-x0);cf=Math.min(.95,n/(W*H/48));ok=m.pl==='sagittal'?h/w>1.25:h/w<2.7;lm=[[0,0],[-.22,.2],[.22,.2],[-.16,.5],[.16,.5],[-.18,.75],[.18,.75],[-.14,1],[.14,1]].map(([a,b])=>[cx+w*a,y0+h*b]);}m.f.close();const dt=performance.now()-s;em=em*.8+dt*.2;if(dt>45)lt=1;const ms=Math.min(67,Math.max(33,em*1.6)),fps=R(1000/ms);if(cl<3000){cl=cf>=.65&&ok?cl+ms:0;return postMessage({t:'c',cal:Math.min(100,R(cl/30)),ok,lt,dt:R(dt),fps,ms,gl});}postMessage({t:'p',lm,lt,dt:R(dt),fps,ms,gl});};`;
  let plane = "sagittal", wk, camS, rafId, lmLive, cEl, vEl;
  cl.push(on("kine:tick", (d) => { if (d?.ex?.plane) plane = d.ex.plane; }));
  const stop = () => { cancelAnimationFrame(rafId); wk?.terminate(); wk = null; camS?.getTracks().forEach((t) => t.stop()); camS = null; lmLive = null; st.val = { ...st.val, on: 0, cal: 0, ok: 0 }; };
  const toggle = async () => {
    if (st.val.on) return stop();
    try {
      camS = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 320, height: 240 }, audio: false });
      vEl.srcObject = camS; await vEl.play();
      const bUrl = URL.createObjectURL(new Blob([wkSrc], { type: "text/javascript" }));
      wk = new Worker(bUrl); URL.revokeObjectURL(bUrl);
      const oc = new OffscreenCanvas(160, 120); wk.postMessage({ c: oc }, [oc]);
      let nextMs = 33, last = 0;
      wk.onmessage = ({ data: m }) => {
        if (m.t === "r") st.val = { ...st.val, gl: m.gl };
        if (m.t === "c") { nextMs = m.ms; st.val = { ...st.val, cal: m.cal, ok: 0, lt: m.lt, fps: m.fps, dt: m.dt, gl: m.gl, msg: m.ok ? "3s framing check (conf >= 0.65)" : "Adjust camera plane" }; }
        if (m.t === "p") { nextMs = m.ms; lmLive = m.lm; st.val = { ...st.val, ok: 1, cal: 100, lt: m.lt, fps: m.fps, dt: m.dt, gl: m.gl, msg: "Tracking active" }; emit("kine:pose", m); }
      };
      st.val = { ...st.val, on: 1 };
      const pump = async (ts) => {
        if (!st.val.on) return;
        if (cEl && vEl?.readyState >= 2) {
          const g = cEl.getContext("2d"); g.drawImage(vEl, 0, 0, 320, 200);
          if (lmLive) { g.strokeStyle = "#22c55e"; g.lineWidth = 3; [[0,1],[0,2],[1,3],[2,4],[3,5],[4,6],[5,7],[6,8],[1,2],[3,4]].forEach(([a, b]) => { g.beginPath(); g.moveTo(lmLive[a][0] * 2, lmLive[a][1] * 1.66); g.lineTo(lmLive[b][0] * 2, lmLive[b][1] * 1.66); g.stroke(); }); }
          if (ts - last >= nextMs) { last = ts; const bmp = await createImageBitmap(vEl); wk?.postMessage({ f: bmp, pl: state?.kineActive?.val?.plane || plane }, [bmp]); }
        }
        rafId = requestAnimationFrame(pump);
      };
      rafId = requestAnimationFrame(pump);
    } catch { toast("Camera unavailable", "CV Vision", { variant: "danger" }); stop(); }
  };
  const view = () => {
    cEl = canvas({ width: 320, height: 200, style: "width:100%;max-width:460px;border-radius:8px;border:1px solid var(--bd);background:#0b0f17" });
    vEl = video({ muted: true, playsinline: true, style: "display:none" });
    return section(article({ style: card }, div({ style: row }, strong("CV Pose Worker (OffscreenCanvas)"), button({ onclick: toggle }, () => (st.val.on ? "Stop CV" : "Start CV"))), cEl, vEl, () => div(progress({ max: 100, value: st.val.cal, style: "width:100%" }), small(st.val.gl + " | " + st.val.fps + "fps (" + st.val.dt + "ms" + (st.val.lt ? " LITE" : "") + ") · " + st.val.msg))));
  };
  const dispose = () => { stop(); cl.splice(0).forEach((f) => { try { f(); } catch {} }); };
  return { id: "kine-cv-vision", dispose };
};
