/**
 * @fileoverview Optional lazy-loaded vision cartridge (excluded from the default bundle).
 * Lazily requests webcam permissions and spawns the OffscreenCanvas pose-tracking Web Worker
 * ONLY when the user explicitly taps "Start Camera Coach". Performs a 3-second lighting and
 * framing check, tracks the active movement plane from kine:tick or state.kineActive, and emits
 * kine:pose telemetry. On camera permission denial, unsupported APIs, or sustained lighting/framing
 * failures, releases hardware resources and switches cleanly to timer-only playback without
 * blocking the workout. Full cleanup runs in dispose().
 */
export default (ctx) => {
  const { van, tags, toast, navigate, state, emit, on } = ctx;
  const { section, article, div, strong, button, canvas, video, progress, small, span } = tags;
  const cl = [];
  const card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const notice = "margin-top:.5rem;padding:.55rem .7rem;border-radius:8px;border:1px solid var(--bd);background:rgba(245,158,11,.1);font-size:.88rem";

  const st = van.state({
    on: 0,
    busy: 0,
    mode: "idle", // "idle" | "camera" | "timer"
    cal: 0,
    ok: 0,
    lt: 0,
    fps: 0,
    dt: 0,
    gl: "-",
    fallbackReason: "",
    timerSec: 0,
    tickEx: "",
    tickRem: null,
    msg: "Camera idle — tap \"Start Camera Coach\" to enable on-device pose tracking"
  });

  const wkSrc = `let g,c,gl,lt=0,cl=0,fl=0,em=33,fr='';const R=Math.round;onmessage=({data:m})=>{if(m.c){c=m.c;gl=navigator.gpu?'webgpu':new OffscreenCanvas(1,1).getContext('webgl2')?'webgl2':'2d';g=c.getContext('2d');return postMessage({t:'r',gl});}if(!m.f)return;const s=performance.now();let lm=self.pl?.detectForVideo(m.f,s)?.landmarks?.[0],cf=.8,ok=1,luma=128;if(!lm&&g){const W=c.width,H=c.height;g.drawImage(m.f,0,0,W,H);const d=g.getImageData(0,0,W,H).data;let sx=0,sy=0,n=0,y0=H,y1=0,x0=W,x1=0,ls=0,tot=0;for(let y=0;y<H;y+=4)for(let x=0;x<W;x+=4){const i=(y*W+x)*4,v=(d[i]+d[i+1]+d[i+2])/3;ls+=v;tot++;if(v>55){sx+=x;sy+=y;n++;if(y<y0)y0=y;if(y>y1)y1=y;if(x<x0)x0=x;if(x>x1)x1=x;}}luma=tot?ls/tot:0;const cx=n?sx/n:W/2,h=Math.max(24,y1-y0),w=Math.max(12,x1-x0);cf=Math.min(.95,n/(W*H/48));ok=m.pl==='sagittal'?h/w>1.25:h/w<2.7;lm=[[0,0],[-.22,.2],[.22,.2],[-.16,.5],[.16,.5],[-.18,.75],[.18,.75],[-.14,1],[.14,1]].map(([a,b])=>[cx+w*a,y0+h*b]);}m.f.close();const dt=performance.now()-s;em=em*.8+dt*.2;if(dt>45)lt=1;const ms=Math.min(67,Math.max(33,em*1.6)),fps=R(1000/ms);const badLight=luma<38||luma>242,badFrame=!badLight&&(cf<.65||!ok);if(cl<3000){if(!badLight&&!badFrame){cl+=ms;fl=Math.max(0,fl-ms);fr='';}else{cl=Math.max(0,cl-ms*.5);fl+=ms;fr=badLight?'lighting':'framing';if(fl>=4500)return postMessage({t:'f',reason:fr,luma:R(luma),cf:R(cf*100),ok,lt,dt:R(dt),fps,ms,gl});}return postMessage({t:'c',cal:Math.min(100,R(cl/30)),ok:!badFrame,lightOk:!badLight,reason:fr,lt,dt:R(dt),fps,ms,gl});}if(badLight||badFrame){fl+=ms;fr=badLight?'lighting':'framing';if(fl>=5000)return postMessage({t:'f',reason:fr,luma:R(luma),cf:R(cf*100),ok,lt,dt:R(dt),fps,ms,gl});}else{fl=0;fr='';}postMessage({t:'p',lm,lt,dt:R(dt),fps,ms,gl});};`;

  let plane = "sagittal", wk = null, camS = null, rafId = 0, calTimer = 0, timerId = 0;
  let lmLive = null, cEl = null, vEl = null, disposed = false, runGen = 0;

  const fmtSec = (sec) => {
    const s = Math.max(0, Math.floor(sec || 0));
    return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
  };

  cl.push(on("kine:tick", (d) => {
    if (d?.ex?.plane) plane = d.ex.plane;
    if (!d) return;
    const tickEx = d?.ex?.name || d?.ex?.title || st.val.tickEx;
    const tickRem = typeof d.rem === "number" ? d.rem : typeof d.left === "number" ? d.left : st.val.tickRem;
    if (tickEx !== st.val.tickEx || tickRem !== st.val.tickRem) {
      st.val = { ...st.val, tickEx, tickRem };
    }
  }));

  const stopTimer = () => {
    if (timerId) { clearInterval(timerId); timerId = 0; }
  };

  const stopCamera = () => {
    runGen++;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (calTimer) { clearTimeout(calTimer); calTimer = 0; }
    if (wk) { wk.onmessage = null; wk.onerror = null; wk.terminate(); wk = null; }
    if (camS) {
      camS.getTracks().forEach((t) => { t.onended = null; try { t.stop(); } catch {} });
      camS = null;
    }
    if (vEl) { try { vEl.pause(); vEl.srcObject = null; } catch {} }
    if (cEl) { try { cEl.getContext("2d")?.clearRect(0, 0, cEl.width, cEl.height); } catch {} }
    lmLive = null;
  };

  const stop = () => {
    stopCamera();
    stopTimer();
    st.val = {
      ...st.val,
      on: 0,
      busy: 0,
      mode: "idle",
      cal: 0,
      ok: 0,
      fallbackReason: "",
      msg: "Camera stopped — tap \"Start Camera Coach\" to resume tracking"
    };
  };

  const switchToTimerOnly = (reason, msg, silent = false) => {
    stopCamera();
    if (disposed) return;
    if (!timerId) {
      timerId = setInterval(() => {
        if (disposed || st.val.mode !== "timer") return;
        st.val = { ...st.val, timerSec: st.val.timerSec + 1 };
      }, 1000);
    }
    st.val = {
      ...st.val,
      on: 0,
      busy: 0,
      mode: "timer",
      cal: 0,
      ok: 0,
      fallbackReason: reason,
      msg
    };
    if (!silent) toast(msg, "Timer-Only Playback", { variant: "warning" });
  };

  const startCameraCoach = async () => {
    if (st.val.busy || disposed) return;
    if (st.val.mode === "camera") return stop();
    if (!navigator.mediaDevices?.getUserMedia || typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") {
      return switchToTimerOnly("unsupported", "Camera tracking unavailable on this device — continuing in timer-only playback");
    }

    stopTimer();
    const gen = ++runGen;
    st.val = { ...st.val, busy: 1, fallbackReason: "", msg: "Requesting camera permission..." };

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: 320, height: 240 },
        audio: false
      });
      if (disposed || gen !== runGen || !vEl) {
        stream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
        return;
      }

      camS = stream;
      camS.getVideoTracks().forEach((t) => {
        t.onended = () => {
          if (!disposed && gen === runGen && st.val.mode === "camera") {
            switchToTimerOnly("camera", "Camera disconnected — switched to timer-only playback");
          }
        };
      });

      vEl.srcObject = camS;
      await vEl.play();
      if (disposed || gen !== runGen) return stopCamera();

      const bUrl = URL.createObjectURL(new Blob([wkSrc], { type: "text/javascript" }));
      wk = new Worker(bUrl);
      URL.revokeObjectURL(bUrl);

      const oc = new OffscreenCanvas(160, 120);
      wk.postMessage({ c: oc }, [oc]);

      let nextMs = 33, last = 0;

      calTimer = setTimeout(() => {
        if (!disposed && gen === runGen && st.val.mode === "camera" && !st.val.ok) {
          switchToTimerOnly("framing", "Could not lock lighting/framing in time — switched to timer-only playback");
        }
      }, 10000);

      wk.onerror = () => {
        if (!disposed && gen === runGen) {
          switchToTimerOnly("worker", "Camera processor error — switched to timer-only playback");
        }
      };

      wk.onmessage = ({ data: m }) => {
        if (disposed || gen !== runGen) return;
        if (m.t === "r") {
          st.val = { ...st.val, gl: m.gl };
        } else if (m.t === "c") {
          nextMs = m.ms;
          const hint = !m.lightOk
            ? "Low or harsh lighting — improve light or auto-fallback to timer"
            : m.ok
              ? "3s framing check (conf >= 0.65)"
              : "Adjust camera framing/plane";
          st.val = { ...st.val, cal: m.cal, ok: 0, lt: m.lt, fps: m.fps, dt: m.dt, gl: m.gl, msg: hint };
        } else if (m.t === "f") {
          const msg = m.reason === "lighting"
            ? "Insufficient lighting for pose tracking — switched to timer-only playback"
            : "Framing check failed — switched to timer-only playback";
          switchToTimerOnly(m.reason || "framing", msg);
        } else if (m.t === "p") {
          if (calTimer) { clearTimeout(calTimer); calTimer = 0; }
          nextMs = m.ms;
          lmLive = m.lm;
          st.val = { ...st.val, ok: 1, cal: 100, lt: m.lt, fps: m.fps, dt: m.dt, gl: m.gl, msg: "Tracking active" };
          emit("kine:pose", m);
        }
      };

      st.val = { ...st.val, on: 1, busy: 0, mode: "camera", cal: 0, ok: 0, msg: "Running 3s lighting & framing check" };

      const pump = async (ts) => {
        if (disposed || gen !== runGen || st.val.mode !== "camera") return;
        if (cEl && vEl?.readyState >= 2) {
          const g = cEl.getContext("2d");
          g.drawImage(vEl, 0, 0, 320, 200);
          if (lmLive) {
            g.strokeStyle = "#22c55e";
            g.lineWidth = 3;
            [[0,1],[0,2],[1,3],[2,4],[3,5],[4,6],[5,7],[6,8],[1,2],[3,4]].forEach(([a, b]) => {
              g.beginPath();
              g.moveTo(lmLive[a][0] * 2, lmLive[a][1] * 1.66);
              g.lineTo(lmLive[b][0] * 2, lmLive[b][1] * 1.66);
              g.stroke();
            });
          }
          if (ts - last >= nextMs && wk) {
            last = ts;
            try {
              const bmp = await createImageBitmap(vEl);
              if (disposed || gen !== runGen || !wk || st.val.mode !== "camera") {
                bmp.close();
                return;
              }
              wk.postMessage({ f: bmp, pl: state?.kineActive?.val?.plane || plane }, [bmp]);
            } catch {}
          }
        }
        rafId = requestAnimationFrame(pump);
      };

      rafId = requestAnimationFrame(pump);
    } catch {
      switchToTimerOnly("permission", "Camera permission declined or unavailable — continuing in timer-only playback");
    }
  };

  const view = () => {
    cEl = canvas({
      width: 320,
      height: 200,
      style: () => "width:100%;max-width:460px;border-radius:8px;border:1px solid var(--bd);background:#0b0f17;margin-top:.5rem;display:" + (st.val.mode === "camera" ? "block" : "none")
    });
    vEl = video({ muted: true, playsinline: true, style: "display:none" });

    return section(
      article(
        { style: card },
        div(
          { style: row },
          strong("Camera Coach (On-Device Pose)"),
          button(
            { onclick: startCameraCoach, disabled: () => !!st.val.busy },
            () => (st.val.busy ? "Starting..." : st.val.mode === "camera" ? "Stop Camera Coach" : "Start Camera Coach")
          ),
          () => (st.val.mode !== "timer"
            ? button(
                { onclick: () => switchToTimerOnly("manual", "Timer-only playback active — workout continues without camera", true) },
                "Timer-Only Playback"
              )
            : span())
        ),
        cEl,
        vEl,
        () => {
          const s = st.val;
          if (s.mode === "camera") {
            return div(
              { style: "margin-top:.5rem" },
              progress({ max: 100, value: s.cal, style: "width:100%" }),
              small(s.gl + " | " + s.fps + "fps (" + s.dt + "ms" + (s.lt ? " LITE" : "") + ") · " + s.msg)
            );
          }
          if (s.mode === "timer") {
            const activePlane = state?.kineActive?.val?.plane || plane;
            const clock = s.tickRem !== null ? fmtSec(s.tickRem) + " left" : fmtSec(s.timerSec) + " elapsed";
            return div(
              { style: notice },
              div(strong("Timer-Only Playback · " + clock), s.tickEx ? " — " + s.tickEx : " (" + activePlane + ")"),
              small(s.msg)
            );
          }
          return div({ style: "margin-top:.4rem" }, small(s.msg));
        }
      )
    );
  };

  const dispose = () => {
    disposed = true;
    stopCamera();
    stopTimer();
    cl.splice(0).forEach((f) => { try { f(); } catch {} });
  };

  return { id: "kine-cv-vision", defaultBundle: false, lazy: true, view, dispose };
};
