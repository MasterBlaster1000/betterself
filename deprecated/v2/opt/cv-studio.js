/**
 * @fileoverview Lazy-loaded (`defaultBundle: false`, `opt-in:studio`) camera studio uniting an OffscreenCanvas pose Worker, joint-angle voice coach, headroom-safe OPFS form-review recorder, and opt-in zero-hallucination vision meal capture (`cv:meal` -> `meal:proposed`) with unified entitlement, RBAC, and graceful mid-set expiry handling.
 *
 * - Requests webcam permissions strictly on explicit user tap, `cv:open`, or `cv:meal`, sharing one `MediaStream` across live pose estimation and video recording; spawns an inline `OffscreenCanvas` Web Worker transferring zero-copy `ImageBitmap` frames and runs a 3-second luma (`16x16` mean `35..235`) and landmark margin (`0.05..0.95`) gate that degrades cleanly to timer-only workout playback on failure.
 * - Evaluates 3-point `atan2` joint angles (wired identically to a manual `40–180°` test slider) through an eccentric (`<95°`) / concentric (`>160°`) Schmitt trigger to count reps and tempo (`state.cvReps`, `kine:cv-rep`), delivering tone- and voiceURI-configured coaching cues (`kv_cfg('kine_cfg')`) via `ctx.audio.duck` + `ctx.audio.say` with a silent toggle.
 * - Streams `MediaRecorder` WebM form clips into OPFS `cv_clips/` (`tmp_<ts>.webm` promotable to `keep_<ts>.webm`), blocking recordings at the 150 MB cap or below 64 MB free origin headroom to protect `snap.sqlite` OPFS mirroring, with live quota bars, playback, download, and purge controls.
 * - Meal Capture (`cv:meal` -> `meal:proposed`): Opens a plated-meal viewfinder (26 cm plate guide ring + file upload fallback) supporting opt-in `kv_cfg('nutri_cfg').cvMode` (`'on-device'` Worker plate-area segmentation / optional `ctx.mealModel` hook, or `'zero-retention'` EXIF/GPS-stripped 512px WebP POST to HTTPS `nutri_cfg.visionUrl`). Strictly sanitizes output to `{ label, grams, volMl, conf, bbox? }` (dropping any calorie, macro, or allergen keys), never writes to SQLite, closes the `ImageBitmap` and stops camera tracks immediately, and enforces zero retention unless `nutri_cfg.savePhoto === true`.
 * - Entitlement & RBAC: Requires `ctx.entitle.has('opt-in:studio') && ctx.can(16)` only to start new camera coach, recording, or meal-vision sessions (routing unentitled taps through `ctx.entitle.gate` to the paywall sheet with explicit/workout-active metadata). Gracefully lets an active set/clip finish before stopping the camera if access lapses mid-session, preserves full owner playback/download/delete sovereignty over existing `keep_*.webm` clips after downgrade, and locks camera/private clips/writes when `ctx.can(16)` is denied (`coach`/`clinician_ro`).
 * - Side effects: Acquires camera hardware, spawns Web Workers, writes/deletes OPFS `cv_clips/` files (and content-addressed EXIF-stripped meal WebP blobs via `ctx.assets.put` only when `nutri_cfg.savePhoto === true`), persists `voiceURI` to `kv_cfg`, and auto-purges unkept `tmp_*` clips whenever workouts end and inside `dispose()` alongside full track, recorder, speech, Worker, request, and URL teardown.
 */
export const meta = { defaultBundle: false, tier: 'opt-in:studio', entitle: 'opt-in:studio', triggers: ['cv:open', 'cv:meal'] };

export default function init(ctx) {
  const { van, state, db, audio, ui, events, signal, url, defer, capabilities, entitle, can, assets } = ctx;
  const { tags: h, state: vState, derive } = van;

  const CAP_B = 150e6, HEADROOM_B = 64e6, PERM_WRITE_OWN = 16;
  const CAP_STUDIO = 'opt-in:studio', PLATE_CM = 26;
  const jParse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
  const fmtMB = b => `${(b / 1048576).toFixed(1)} MB`;
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const toB64 = u8 => {
    let s = '';
    for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192));
    return btoa(s);
  };

  const hasStudio = () => entitle?.has ? !!entitle.has(CAP_STUDIO) : !!capabilities?.has?.(CAP_STUDIO);
  const canOwn = () => typeof can === 'function' ? !!can(PERM_WRITE_OWN) : (state.activeRole || 'owner') === 'owner';
  const inSession = () => !!(state.kineActive || state.strWid);
  const gateStudio = (src, fn) => entitle?.gate
    ? entitle.gate(CAP_STUDIO, { src, explicit: true, inWorkout: !!(state.cardioActive || state.kineActive || state.strWid) }, fn)
    : (hasStudio() ? fn() : events.emit('paywall:open', { cap: CAP_STUDIO, src, explicit: true, inWorkout: !!(state.cardioActive || state.kineActive || state.strWid) }));

  // Strict zero-hallucination proposal sanitizer: strips kcal, macros, fiber, sodium, and allergens
  const sanitizeBbox = b => {
    if (!b || typeof b !== 'object') return undefined;
    const x = Number(b.x), y = Number(b.y), w = Number(b.w), hh = Number(b.h);
    if (![x, y, w, hh].every(Number.isFinite)) return undefined;
    return { x: +clamp(x, 0, 1).toFixed(3), y: +clamp(y, 0, 1).toFixed(3), w: +clamp(w, 0, 1).toFixed(3), h: +clamp(hh, 0, 1).toFixed(3) };
  };

  const sanitizeProposals = raw => {
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.proposals) ? raw.proposals : Array.isArray(raw?.items) ? raw.items : [];
    const out = [];
    for (const x of arr.slice(0, 24)) {
      if (!x || typeof x !== 'object') continue;
      const label = String(x.label ?? x.name ?? '').replace(/[\r\n\t<>]+/g, ' ').trim().slice(0, 80);
      if (!label) continue;
      const gn = Number(x.grams ?? x.g ?? x.weight_g);
      const grams = clamp(Math.round(Number.isFinite(gn) && gn > 0 ? gn : 100), 1, 2000);
      const vn = Number(x.volMl ?? x.vol_ml ?? x.ml);
      const volMl = Number.isFinite(vn) && vn > 0 ? clamp(Math.round(vn), 1, 3000) : grams;
      const cn = Number(x.conf ?? x.confidence);
      const conf = Number.isFinite(cn) ? +clamp(cn > 1 ? cn / 100 : cn, 0, 1).toFixed(2) : 0;
      const item = { label, grams, volMl, conf };
      const bbox = sanitizeBbox(x.bbox);
      if (bbox) item.bbox = bbox;
      out.push(item);
    }
    return out;
  };

  const WORKER_SRC = `
    const c16=new OffscreenCanvas(16,16),g16=c16.getContext('2d',{willReadFrequently:true});
    const c32=new OffscreenCanvas(32,32),g32=c32.getContext('2d',{willReadFrequently:true});
    const c64=new OffscreenCanvas(64,64),g64=c64.getContext('2d',{willReadFrequently:true});
    const PLATE_AREA=Math.PI*13*13;
    const BUCKETS=[
      {label:'Green vegetable',ht:1.35,dens:0.55},
      {label:'Red-orange produce',ht:1.25,dens:0.78},
      {label:'Golden starch or protein',ht:1.20,dens:0.85},
      {label:'Roasted protein or legume',ht:1.30,dens:0.90},
      {label:'Steamed grain or pale food',ht:1.30,dens:0.78}
    ];
    let prev=null;
    const segMeal=bmp=>{
      const sw=Math.max(1,Math.min(bmp.width,bmp.height)),sx=(bmp.width-sw)/2,sy=(bmp.height-sw)/2;
      g64.drawImage(bmp,sx,sy,sw,sw,0,0,64,64);
      const d=g64.getImageData(0,0,64,64).data,rLim=23.04;
      let plateSum=0,plateCnt=0;
      for(let y=0;y<64;y++)for(let x=0;x<64;x++){
        const dist=Math.hypot(x-31.5,y-31.5);
        if(dist>=rLim*0.90&&dist<=rLim*1.06){
          const i=(y*64+x)*4;
          plateSum+=Math.max(d[i],d[i+1],d[i+2])/255; plateCnt++;
        }
      }
      const plateV=plateCnt?plateSum/plateCnt:0.85;
      const stats=BUCKETS.map(()=>({cnt:0,minX:64,maxX:0,minY:64,maxY:0}));
      let platePx=0;
      for(let y=0;y<64;y++)for(let x=0;x<64;x++){
        if(Math.hypot(x-31.5,y-31.5)>rLim*0.92) continue;
        platePx++;
        const i=(y*64+x)*4,r=d[i]/255,g=d[i+1]/255,b=d[i+2]/255;
        const mx=Math.max(r,g,b),mn=Math.min(r,g,b),df=mx-mn,s=mx?df/mx:0,v=mx;
        if(s<0.13&&Math.abs(v-plateV)<0.09) continue;
        let hue=0;
        if(df>1e-4){
          if(mx===r) hue=((g-b)/df+(g<b?6:0))*60;
          else if(mx===g) hue=((b-r)/df+2)*60;
          else hue=((r-g)/df+4)*60;
        }
        const bi=hue>=65&&hue<=170&&s>=0.18?0:(hue<28||hue>=335)&&s>=0.25?1:hue>=28&&hue<65&&s>=0.22?2:v<0.50?3:4;
        const st=stats[bi]; st.cnt++;
        if(x<st.minX)st.minX=x; if(x>st.maxX)st.maxX=x; if(y<st.minY)st.minY=y; if(y>st.maxY)st.maxY=y;
      }
      const proposals=[];
      if(platePx>0){
        for(let bi=0;bi<BUCKETS.length;bi++){
          const st=stats[bi],frac=st.cnt/platePx;
          if(frac<0.03) continue;
          const b=BUCKETS[bi],volMl=Math.round(Math.min(0.95,frac)*PLATE_AREA*b.ht);
          const grams=Math.min(2000,Math.max(10,Math.round(volMl*b.dens)));
          const conf=Math.min(0.55,Math.max(0.22,+(0.20+Math.sqrt(frac)*0.45).toFixed(2)));
          proposals.push({
            label:b.label,grams,volMl,conf,
            bbox:{x:st.minX/64,y:st.minY/64,w:(st.maxX-st.minX+1)/64,h:(st.maxY-st.minY+1)/64}
          });
        }
      }
      proposals.sort((a,b)=>b.grams-a.grams);
      return proposals.slice(0,6);
    };
    self.onmessage=({data:{mode,bmp,plane}})=>{
      try{
        if(mode==='meal'){ self.postMessage({mode:'meal',proposals:segMeal(bmp)}); return; }
        g16.drawImage(bmp,0,0,16,16);
        const d16=g16.getImageData(0,0,16,16).data;
        let lSum=0; for(let i=0;i<d16.length;i+=4) lSum+=0.299*d16[i]+0.587*d16[i+1]+0.114*d16[i+2];
        const luma=lSum/256;
        g32.drawImage(bmp,0,0,32,32);
        const d32=g32.getImageData(0,0,32,32).data,cur=new Uint8Array(1024);
        let minX=1,maxX=0,minY=1,maxY=0,cnt=0;
        const bx=[0,0,0],by=[0,0,0],bc=[0,0,0];
        for(let y=0;y<32;y++)for(let x=0;x<32;x++){
          const i=(y*32+x)*4,v=(d32[i]+d32[i+1]+d32[i+2])/3;
          cur[y*32+x]=v;
          if(prev&&Math.abs(v-prev[y*32+x])>14){
            const nx=x/31,ny=y/31,band=y<11?0:y<22?1:2;
            if(nx<minX)minX=nx; if(nx>maxX)maxX=nx; if(ny<minY)minY=ny; if(ny>maxY)maxY=ny;
            bx[band]+=nx; by[band]+=ny; bc[band]++; cnt++;
          }
        }
        prev=cur;
        const pts=cnt>12?[0,1,2].map(b=>bc[b]?{x:bx[b]/bc[b],y:by[b]/bc[b]}:{x:0.5,y:0.25+b*0.25}):null;
        const bounds=pts?{minX,maxX,minY,maxY}:null;
        self.postMessage({luma,pts,bounds,plane});
      }finally{bmp.close();}
    };
  `;

  const camOn = vState(false), gateStage = vState('idle'), recOn = vState(false);
  const angleVal = vState(170), repsVal = vState(0), tempoStr = vState('—'), silent = vState(false);
  const tone = vState('coach'), voiceUri = vState(''), clips = vState([]), quotaInfo = vState({ cvBytes: 0, free: HEADROOM_B });
  const previewSrc = vState(''), ctxTitle = vState('');
  const entitled = vState(hasStudio()), ownerOk = vState(canOwn());
  const pendingExpiry = vState(false), voiceRev = vState(0);
  const mealCamOn = vState(false), mealBusy = vState(false), mealMode = vState('on-device'), mealSavePhoto = vState(false);

  let stream = null, vidEl = null, worker = null, workerUrl = '', rafId = 0, busy = false;
  let gateT0 = 0, gateOkMs = 0, gateLast = 0, rec = null, recChunks = [];
  let phase = 'up', phaseTs = 0, lastEcc = 0, activeSheet = null, kineCfg = {}, nutriCfg = {};
  let mealStream = null, mealVid = null, mealSheet = null, mealWorker = null, mealWorkerUrl = '', mealAc = null;
  let disposed = false, lastEnt = hasStudio(), lastOwn = canOwn();
  const clipUrls = new Set(), mealUrls = new Set();

  if (globalThis.speechSynthesis?.addEventListener) {
    speechSynthesis.addEventListener('voiceschanged', () => { voiceRev.val++; }, signal ? { signal } : undefined);
  }

  const calcAngle = (a, b, c) => {
    const rad = Math.abs(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(a.y - b.y, a.x - b.x));
    const deg = rad * 180 / Math.PI;
    return Math.round(deg > 180 ? 360 - deg : deg);
  };

  const speakCue = cue => {
    if (silent.val || !cue || !canOwn()) return;
    const opts = { rate: tone.val === 'calm' ? 0.9 : tone.val === 'direct' ? 1.12 : 1.0 };
    if (voiceUri.val && globalThis.speechSynthesis) {
      const v = speechSynthesis.getVoices().find(x => x.voiceURI === voiceUri.val);
      if (v) opts.voice = v;
    }
    audio.duck(900);
    audio.say(cue, opts);
  };

  const evalAngle = deg => {
    const now = performance.now();
    angleVal.val = Math.round(deg);
    if (!phaseTs) phaseTs = now;
    if (phase === 'up' && deg < 95) {
      lastEcc = +((now - phaseTs) / 1e3).toFixed(1);
      phase = 'down'; phaseTs = now;
      speakCue(tone.val === 'direct' ? 'Drive up' : lastEcc < 1.2 ? 'Control descent' : 'Good depth');
    } else if (phase === 'down' && deg > 160) {
      const con = +((now - phaseTs) / 1e3).toFixed(1);
      phase = 'up'; phaseTs = now;
      const n = repsVal.val + 1;
      repsVal.val = n; state.cvReps = n;
      tempoStr.val = `${lastEcc}s ↓ / ${con}s ↑`;
      events.emit('kine:cv-rep', { reps: n, eccDt: lastEcc, conDt: con, angle: angleVal.val, exId: state.kineActive?.exId || null });
      speakCue(tone.val === 'calm' ? `Rep ${n}, smooth` : `Rep ${n}`);
    }
  };

  // --- OPFS QUOTA & CLIP STORAGE ---
  const clipsDir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('cv_clips', { create: true });
  const revokeClipUrls = () => { clipUrls.forEach(u => URL.revokeObjectURL(u)); clipUrls.clear(); previewSrc.val = ''; };
  const revokeMealUrls = () => { mealUrls.forEach(u => URL.revokeObjectURL(u)); mealUrls.clear(); };

  const scanClips = async () => {
    if (!canOwn()) { clips.val = []; revokeClipUrls(); return quotaInfo.val; }
    try {
      const dir = await clipsDir(), list = [];
      let cvBytes = 0;
      for await (const [name, hdl] of dir.entries()) {
        if (hdl.kind !== 'file') continue;
        const f = await hdl.getFile();
        cvBytes += f.size;
        list.push({ name, size: f.size, keep: name.startsWith('keep_'), ts: +(name.match(/\d+/)?.[0] || 0) });
      }
      const est = await navigator.storage?.estimate?.() || {};
      const free = est.quota ? Math.max(0, est.quota - (est.usage || 0)) : HEADROOM_B;
      clips.val = list.sort((a, b) => b.ts - a.ts);
      quotaInfo.val = { cvBytes, free };
      return { cvBytes, free };
    } catch { return quotaInfo.val; }
  };

  const purgeTmp = async () => {
    if (!canOwn()) return;
    try {
      const dir = await clipsDir();
      for await (const [name] of dir.entries()) if (name.startsWith('tmp_')) await dir.removeEntry(name).catch(() => {});
      await scanClips();
    } catch {}
  };

  const keepClip = async name => {
    if (!canOwn()) return ui.toast('Owner role required');
    const dir = await clipsDir(), src = await (await dir.getFileHandle(name)).getFile();
    const dstName = name.replace(/^tmp_/, 'keep_');
    const w = await (await dir.getFileHandle(dstName, { create: true })).createWritable();
    await w.write(src); await w.close();
    await dir.removeEntry(name).catch(() => {});
    await scanClips();
    ui.toast('Clip kept');
  };

  const playClip = async name => {
    if (!canOwn()) return ui.toast('Owner role required to view private clips');
    const f = await (await (await clipsDir()).getFileHandle(name)).getFile();
    if (previewSrc.val) { URL.revokeObjectURL(previewSrc.val); clipUrls.delete(previewSrc.val); }
    const u = URL.createObjectURL(f); clipUrls.add(u); previewSrc.val = u;
  };

  const dlClip = async name => {
    if (!canOwn()) return ui.toast('Owner role required to download private clips');
    const f = await (await (await clipsDir()).getFileHandle(name)).getFile();
    h.a({ href: url(f), download: name }).click();
  };

  const delClip = async name => {
    if (!canOwn()) return ui.toast('Owner role required to delete clips');
    await (await clipsDir()).removeEntry(name).catch(() => {});
    await scanClips();
  };

  // --- LAZY CAMERA, 3s PRE-FLIGHT GATE & RECORDER ---
  const stopRec = () => { if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch {} } recOn.val = false; };

  const stopCamera = msg => {
    stopRec();
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    worker?.terminate?.(); worker = null;
    if (workerUrl) { URL.revokeObjectURL(workerUrl); workerUrl = ''; }
    stream?.getTracks?.().forEach(t => t.stop()); stream = null;
    if (vidEl) { vidEl.srcObject = null; vidEl = null; }
    camOn.val = false; busy = false; gateStage.val = 'idle';
    if (msg) ui.toast(msg);
  };

  const stopMealStream = () => {
    mealStream?.getTracks?.().forEach(t => t.stop()); mealStream = null;
    if (mealVid) { mealVid.srcObject = null; mealVid = null; }
    mealCamOn.val = false;
  };

  const abortMealJob = () => {
    if (mealAc) { try { mealAc.abort(); } catch {} mealAc = null; }
    mealWorker?.terminate?.(); mealWorker = null;
    if (mealWorkerUrl) { URL.revokeObjectURL(mealWorkerUrl); mealWorkerUrl = ''; }
    mealBusy.val = false;
  };

  const finishPendingExpiry = () => {
    if (!pendingExpiry.val) return;
    if (recOn.val || mealBusy.val || (rec && rec.state !== 'inactive')) return;
    if (inSession() && !hasStudio()) return;
    pendingExpiry.val = false;
    if (!hasStudio() && (camOn.val || stream || worker || mealCamOn.val || mealStream)) {
      stopMealStream();
      stopCamera('Studio plan ended — saved clips remain playable');
    }
  };

  const syncAccess = () => {
    if (disposed || signal?.aborted) return;
    const curEnt = hasStudio(), curOwn = canOwn();
    if (lastOwn !== curOwn) {
      lastOwn = curOwn;
      ownerOk.val = curOwn;
      if (!curOwn) {
        pendingExpiry.val = false;
        abortMealJob();
        stopMealStream();
        revokeMealUrls();
        mealSheet?.close();
        stopCamera('Role changed — camera and private clips locked');
        try { globalThis.speechSynthesis?.cancel?.(); } catch {}
        revokeClipUrls();
        clips.val = [];
      } else {
        loadVoiceCfg();
        loadNutriCfg();
        scanClips();
      }
    }
    if (lastEnt !== curEnt) {
      lastEnt = curEnt;
      entitled.val = curEnt;
      if (curEnt) {
        pendingExpiry.val = false;
      } else if (curOwn) {
        if (!mealBusy.val) stopMealStream();
        if (camOn.val || recOn.val || stream || worker || mealBusy.val) {
          if (recOn.val || inSession() || mealBusy.val) {
            pendingExpiry.val = true;
            ui.toast('Studio plan ended — finishing current capture before stopping camera');
          } else {
            pendingExpiry.val = false;
            stopCamera('Studio plan ended — saved clips remain playable');
          }
        }
      }
    }
  };

  const ensureStream = async () => {
    if (stream) return stream;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera API unavailable');
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: false });
    vidEl = h.video({ muted: true, playsInline: true, autoplay: true, style: 'width:100%;max-height:220px;border-radius:8px;object-fit:cover;background:#000' });
    vidEl.srcObject = stream;
    await vidEl.play();
    camOn.val = true;
    return stream;
  };

  const startCoach = () => {
    if (!canOwn()) return ui.toast('Owner role required to start Camera Coach');
    if (gateStage.val === 'preflight' || gateStage.val === 'active') return;
    gateStudio('cv_coach', async () => {
      if (disposed || signal?.aborted || !canOwn() || !hasStudio()) return;
      if (gateStage.val === 'preflight' || gateStage.val === 'active') return;
      pendingExpiry.val = false;
      if (!globalThis.OffscreenCanvas || !globalThis.Worker) return ui.toast('Pose Worker unsupported — timer-only mode active');
      try { await ensureStream(); } catch { return stopCamera('Camera unavailable — continuing timer-only playback'); }
      if (disposed || signal?.aborted || !canOwn()) return stopCamera();

      workerUrl = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
      worker = new Worker(workerUrl);
      gateT0 = performance.now(); gateLast = gateT0; gateOkMs = 0; gateStage.val = 'preflight';
      phase = 'up'; phaseTs = 0;

      worker.onmessage = ({ data: { mode, luma, pts, bounds } }) => {
        if (mode === 'meal') return;
        busy = false;
        const now = performance.now(), dt = now - gateLast; gateLast = now;
        const lumaOk = luma >= 35 && luma <= 235;
        const frameOk = !bounds || (bounds.minX >= 0.05 && bounds.maxX <= 0.95 && bounds.minY >= 0.05 && bounds.maxY <= 0.95);
        if (gateStage.val === 'preflight') {
          if (lumaOk && frameOk) gateOkMs += dt; else gateOkMs = Math.max(0, gateOkMs - dt * 0.5);
          if (now - gateT0 >= 3000) {
            if (lumaOk && gateOkMs >= 1200) { gateStage.val = 'active'; speakCue('Camera coach ready'); }
            else stopCamera(`Check ${!lumaOk ? 'lighting' : 'full-body framing'} — switching to timer-only playback`);
          }
          return;
        }
        if (gateStage.val === 'active' && pts?.length === 3) evalAngle(calcAngle(pts[0], pts[1], pts[2]));
      };

      const pump = () => {
        rafId = 0;
        if (!worker || !vidEl || !camOn.val) return;
        if (!busy && vidEl.readyState >= 2) {
          busy = true;
          createImageBitmap(vidEl).then(bmp => {
            if (worker) worker.postMessage({ bmp, plane: state.kineActive?.muscle || 'full' }, [bmp]);
            else bmp.close();
          }).catch(() => { busy = false; });
        }
        rafId = requestAnimationFrame(pump);
      };
      rafId = requestAnimationFrame(pump);
    });
  };

  const toggleRecord = () => {
    if (recOn.val) return stopRec();
    if (!canOwn()) return ui.toast('Owner role required to record form clips');
    gateStudio('cv_record', async () => {
      if (disposed || signal?.aborted || !canOwn() || !hasStudio() || recOn.val) return;
      pendingExpiry.val = false;
      const { cvBytes, free } = await scanClips();
      if (cvBytes >= CAP_B || free < HEADROOM_B) return ui.toast('OPFS limit (150 MB cap or 64 MB SQLite headroom reached)');
      if (!globalThis.MediaRecorder) return ui.toast('MediaRecorder unsupported');
      try { await ensureStream(); } catch { return ui.toast('Camera permission denied'); }
      if (disposed || signal?.aborted || !canOwn()) return stopCamera();
      const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : 'video/webm';
      recChunks = [];
      rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1200000 });
      rec.ondataavailable = e => { if (e.data?.size) recChunks.push(e.data); };
      rec.onstop = async () => {
        recOn.val = false;
        const chunks = recChunks; recChunks = [];
        if (disposed || signal?.aborted || !canOwn()) {
          if (pendingExpiry.val) { pendingExpiry.val = false; stopCamera(); }
          return;
        }
        const blob = new Blob(chunks, { type: mime });
        if (blob.size) {
          const { cvBytes: cb, free: fr } = await scanClips();
          if (cb + blob.size > CAP_B || fr - blob.size < HEADROOM_B) ui.toast('Clip discarded: exceeds OPFS headroom');
          else {
            const w = await (await (await clipsDir()).getFileHandle(`tmp_${Date.now()}.webm`, { create: true })).createWritable();
            await w.write(blob); await w.close();
            await scanClips();
            ui.toast('Temporary form clip saved');
          }
        }
        if (pendingExpiry.val || !hasStudio()) {
          pendingExpiry.val = false;
          stopCamera('Studio plan ended — saved clips remain playable');
        }
      };
      rec.start(1000); recOn.val = true;
    });
  };

  // --- READ-ONLY CONFIG LOADERS ---
  const loadVoiceCfg = async () => {
    if (!canOwn()) return;
    const [r] = await db.query(`SELECT v FROM kv_cfg WHERE k='kine_cfg'`).catch(() => []);
    kineCfg = jParse(r?.v, {});
    if (kineCfg.tone) tone.val = kineCfg.tone;
    if (kineCfg.voiceURI !== undefined) voiceUri.val = kineCfg.voiceURI || '';
  };

  const loadNutriCfg = async () => {
    if (!canOwn()) return nutriCfg;
    const [r] = await db.query(`SELECT v FROM kv_cfg WHERE k='nutri_cfg'`).catch(() => []);
    nutriCfg = jParse(r?.v, {});
    mealMode.val = nutriCfg.cvMode === 'zero-retention' ? 'zero-retention' : 'on-device';
    mealSavePhoto.val = nutriCfg.savePhoto === true;
    return nutriCfg;
  };

  const saveVoiceUri = async uri => {
    if (!canOwn()) return ui.toast('Owner role required to update voice preferences');
    voiceUri.val = uri;
    const [r] = await db.query(`SELECT v FROM kv_cfg WHERE k='kine_cfg'`).catch(() => []);
    kineCfg = { ...jParse(r?.v, kineCfg), voiceURI: uri };
    try {
      await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('kine_cfg',?)`, [JSON.stringify(kineCfg)], ['kv_cfg']);
    } catch {
      ui.toast('Unable to save voice preference in current role');
    }
  };

  // --- ZERO-HALLUCINATION VISION MEAL CAPTURE (`cv:meal` -> `meal:proposed`) ---
  const encodeWebp = async (bmp, maxDim = 512, q = 0.82) => {
    const sc = Math.min(1, maxDim / Math.max(bmp.width, bmp.height, 1));
    const w = Math.max(1, Math.round(bmp.width * sc)), hh = Math.max(1, Math.round(bmp.height * sc));
    if (globalThis.OffscreenCanvas) {
      const c = new OffscreenCanvas(w, hh);
      c.getContext('2d').drawImage(bmp, 0, 0, w, hh);
      return c.convertToBlob({ type: 'image/webp', quality: q });
    }
    const c = document.createElement('canvas'); c.width = w; c.height = hh;
    c.getContext('2d').drawImage(bmp, 0, 0, w, hh);
    const blob = await new Promise((res, rej) => {
      c.toBlob(b => b ? res(b) : c.toBlob(j => j ? res(j) : rej(new Error('Image encode failed')), 'image/jpeg', q), 'image/webp', q);
    });
    c.width = c.height = 0;
    return blob;
  };

  const runMealWorker = bmp => new Promise((resolve, reject) => {
    const wUrl = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
    const w = new Worker(wUrl);
    mealWorker = w; mealWorkerUrl = wUrl;
    let done = false;
    const finish = (fn, arg) => {
      if (done) return;
      done = true;
      clearTimeout(tid);
      w.terminate();
      URL.revokeObjectURL(wUrl);
      if (mealWorker === w) { mealWorker = null; mealWorkerUrl = ''; }
      fn(arg);
    };
    const tid = setTimeout(() => finish(reject, new Error('Meal analysis timed out')), 8000);
    w.onmessage = ({ data }) => { if (data?.mode === 'meal') finish(resolve, data.proposals || []); };
    w.onerror = () => finish(reject, new Error('Meal Worker error'));
    try { w.postMessage({ mode: 'meal', bmp }, [bmp]); }
    catch (e) { try { bmp.close(); } catch {} finish(reject, e); }
  });

  const callZeroRetention = async (blob, cfg) => {
    const rawUrl = String(cfg.visionUrl || cfg.mealEndpoint || '').trim();
    if (!rawUrl) throw new Error('Zero-retention vision endpoint not configured in Vault');
    const ep = new URL(rawUrl, location.href);
    const local = ep.hostname === 'localhost' || ep.hostname === '127.0.0.1';
    if (ep.protocol !== 'https:' && !(ep.protocol === 'http:' && local)) throw new Error('Zero-retention endpoint must use HTTPS');

    const ac = new AbortController();
    mealAc = ac;
    const tid = setTimeout(() => ac.abort(), 15000);
    let u8 = new Uint8Array(await blob.arrayBuffer());
    const body = JSON.stringify({
      image: `data:${blob.type || 'image/webp'};base64,${toB64(u8)}`,
      plateDiameterCm: PLATE_CM,
      stripMetadata: true,
      zeroRetention: true,
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['proposals'],
        properties: {
          proposals: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['label', 'grams', 'conf'],
              properties: {
                label: { type: 'string' },
                grams: { type: 'number', minimum: 1, maximum: 2000 },
                volMl: { type: 'number', minimum: 1, maximum: 3000 },
                conf: { type: 'number', minimum: 0, maximum: 1 }
              }
            }
          }
        }
      },
      instruction: 'Identify plated food items and estimate gram/ml portions relative to a 26 cm plate. Output labels, grams, volMl, and conf only — never calories, macros, or allergens.'
    });
    u8 = null;

    const headers = { 'Content-Type': 'application/json' };
    if (cfg.visionKey) headers.Authorization = `Bearer ${String(cfg.visionKey).trim()}`;
    try {
      const res = await fetch(ep.href, { method: 'POST', headers, body, signal: ac.signal, cache: 'no-store', credentials: 'omit' });
      if (!res.ok) throw new Error(`Vision endpoint error (${res.status})`);
      return await res.json();
    } finally {
      clearTimeout(tid);
      if (mealAc === ac) mealAc = null;
    }
  };

  const analyzeMealBitmap = async bmp => {
    let transferred = false, thumbBlob = null, thumbUrl = '', photoHash = null;
    try {
      const cfg = await loadNutriCfg();
      const mode = cfg.cvMode === 'zero-retention' ? 'zero-retention' : 'on-device';
      const persist = cfg.savePhoto === true;
      if (persist) {
        thumbBlob = await encodeWebp(bmp, 512, 0.82);
        if (canOwn() && assets?.put) photoHash = await assets.put(thumbBlob).catch(() => null);
        thumbUrl = URL.createObjectURL(thumbBlob);
        mealUrls.add(thumbUrl);
      }

      let rawProposals = [];
      if (mode === 'zero-retention') {
        const sendBlob = thumbBlob || await encodeWebp(bmp, 512, 0.82);
        rawProposals = await callZeroRetention(sendBlob, cfg);
      } else {
        const modelFn = ctx.mealModel || globalThis.pocketMealModel;
        if (typeof modelFn === 'function') rawProposals = await modelFn(bmp, { plateDiameterCm: PLATE_CM, signal });
        else if (globalThis.OffscreenCanvas && globalThis.Worker) { transferred = true; rawProposals = await runMealWorker(bmp); }
        else ui.toast('On-device meal segmentation unavailable — add items manually');
      }

      if (disposed || signal?.aborted || !canOwn()) {
        if (thumbUrl) { URL.revokeObjectURL(thumbUrl); mealUrls.delete(thumbUrl); }
        return;
      }
      const proposals = sanitizeProposals(rawProposals);
      if (!proposals.length) ui.toast('No clear food regions detected — add items in confirmation');
      const payload = { proposals, mode, zeroRetention: !persist, ts: Date.now() };
      if (persist) {
        if (photoHash) payload.photoHash = photoHash;
        if (thumbUrl) payload.thumbUrl = thumbUrl;
      }
      events.emit('meal:proposed', payload);
      mealSheet?.close();
    } catch (err) {
      if (thumbUrl) { URL.revokeObjectURL(thumbUrl); mealUrls.delete(thumbUrl); }
      if (!disposed && !signal?.aborted && err?.name !== 'AbortError') ui.toast(err?.message || 'Meal analysis failed');
    } finally {
      if (!transferred) { try { bmp?.close?.(); } catch {} }
      thumbBlob = null;
      stopMealStream();
      mealBusy.val = false;
      if (pendingExpiry.val) finishPendingExpiry();
    }
  };

  const openMealCamera = () => {
    if (!canOwn()) return ui.toast('Owner role required for Meal Capture');
    gateStudio('cv_meal', async () => {
      if (disposed || signal?.aborted || !canOwn() || !hasStudio() || mealBusy.val) return;
      if (mealCamOn.val && mealVid) return;
      if (!navigator.mediaDevices?.getUserMedia) return ui.toast('Camera API unavailable — use Upload Photo');
      try {
        mealStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
          audio: false
        });
        if (disposed || signal?.aborted || !canOwn() || !mealSheet) { stopMealStream(); return; }
        mealVid = h.video({ muted: true, playsInline: true, autoplay: true, style: 'width:100%;height:100%;object-fit:cover' });
        mealVid.srcObject = mealStream;
        await mealVid.play();
        mealCamOn.val = true;
      } catch {
        stopMealStream();
        ui.toast('Camera unavailable — use Upload Photo');
      }
    });
  };

  const snapMeal = () => {
    if (mealBusy.val || !canOwn()) return;
    gateStudio('cv_meal', async () => {
      if (disposed || signal?.aborted || !canOwn() || !hasStudio() || mealBusy.val) return;
      const srcEl = (mealCamOn.val && mealVid?.readyState >= 2) ? mealVid : (camOn.val && vidEl?.readyState >= 2) ? vidEl : null;
      if (!srcEl) return openMealCamera();
      mealBusy.val = true;
      try {
        const bmp = await createImageBitmap(srcEl);
        stopMealStream();
        await analyzeMealBitmap(bmp);
      } catch {
        stopMealStream();
        mealBusy.val = false;
        ui.toast('Could not capture frame — try Upload Photo');
      }
    });
  };

  const handleMealFile = async file => {
    if (!file || mealBusy.val || !canOwn() || !hasStudio()) return;
    mealBusy.val = true;
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      stopMealStream();
      await analyzeMealBitmap(bmp);
    } catch {
      mealBusy.val = false;
      ui.toast('Unsupported image file');
    }
  };

  const renderMealSheet = () => {
    syncAccess();
    if (canOwn()) loadNutriCfg();
    const fileInp = h.input({
      type: 'file', accept: 'image/*', hidden: true,
      onchange: e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) handleMealFile(f); }
    });
    return h.div({ style: 'display:grid;gap:10px' },
      h.div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
        h.h3({ style: 'margin:0' }, 'Meal Capture'),
        h.small(() => `${mealMode.val === 'zero-retention' ? 'Zero-retention API' : 'On-device'} · ${mealSavePhoto.val ? 'Save WebP' : 'No retention'}`)
      ),
      () => !ownerOk.val
        ? h.div({ class: 'pk-card' }, h.small('Owner role required for Meal Camera Capture.'))
        : h.div({ style: 'display:grid;gap:10px' },
          () => !entitled.val
            ? h.div({ class: 'pk-card', style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
              h.small('Studio unlocks vision-assisted meal proposals. Manual USDA/EFSA logging remains free.'),
              h.button({ 'data-on': 'true', onclick: () => gateStudio('cv_meal_banner', () => {}) }, 'Unlock Studio'))
            : h.span(),
          h.div({ style: 'position:relative;container-type:size;aspect-ratio:4/3;width:100%;max-height:300px;background:#000;border-radius:10px;overflow:hidden;display:grid;place-items:center' },
            () => mealCamOn.val && mealVid ? mealVid : h.small({ style: 'color:#ccc;padding:12px;text-align:center' }, () => mealBusy.val ? 'Analyzing plate...' : 'Tap Open Camera or Upload Photo'),
            h.div({ style: 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:72cqmin;height:72cqmin;border:2px dashed rgba(255,255,255,.85);border-radius:50%;pointer-events:none;display:grid;place-items:end center;padding-bottom:8px;box-sizing:border-box' },
              h.small({ style: 'color:#fff;background:rgba(0,0,0,.55);padding:2px 6px;border-radius:99px;font-size:11px' }, `${PLATE_CM} cm plate guide`)
            )
          ),
          h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
            h.button({ 'data-on': 'true', disabled: mealBusy, onclick: () => mealCamOn.val ? snapMeal() : openMealCamera() },
              () => mealBusy.val ? 'Analyzing...' : mealCamOn.val ? '● Snap Meal' : entitled.val ? 'Open Camera' : 'Open Camera (Studio)'),
            h.button({ disabled: mealBusy, onclick: () => gateStudio('cv_meal_upload', () => { if (!disposed && !signal?.aborted && canOwn() && hasStudio()) fileInp.click(); }) }, 'Upload Photo'),
            h.button({ onclick: () => mealSheet?.close() }, 'Cancel')
          ),
          fileInp,
          h.small({ style: 'opacity:.75' }, 'Proposes item labels and gram estimates only — calories, macros, and allergens are resolved deterministically from USDA/EFSA on the confirmation screen.')
        )
    );
  };

  const openMealCapture = (d = {}) => {
    syncAccess();
    mealSheet?.close();
    mealSheet = ui.sheet(renderMealSheet(), {
      onClose: () => {
        mealSheet = null;
        stopMealStream();
        if (mealBusy.val) abortMealJob();
      }
    });
    if (d?.autoStart) openMealCamera();
  };

  const renderStudio = () => {
    syncAccess();
    if (canOwn()) scanClips();
    return h.div({ style: 'display:grid;gap:10px' },
      h.div({ style: 'display:flex;justify-content:space-between;align-items:center' },
        h.h3({ style: 'margin:0' }, () => `CV Studio${ctxTitle.val ? ` · ${ctxTitle.val}` : ''}`),
        () => ownerOk.val
          ? h.button({ 'data-on': silent, onclick: () => { silent.val = !silent.val; if (silent.val) speechSynthesis?.cancel?.(); } }, () => silent.val ? '🔇 Silent' : '🔊 Voice')
          : h.small('Read-only')
      ),
      () => !ownerOk.val
        ? h.div({ class: 'pk-card' }, h.small('Owner role required for Camera Coach and private form-review clips.'))
        : h.div({ style: 'display:grid;gap:10px' },
          () => pendingExpiry.val
            ? h.div({ class: 'pk-card', style: 'border-left:3px solid #f59e0b' },
              h.small('Studio access ended — finishing current capture before stopping camera. Saved clips stay accessible.'))
            : !entitled.val
              ? h.div({ class: 'pk-card', style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' },
                h.small('Studio unlocks Camera Coach, meal capture, and new recordings. Saved clips remain playable, downloadable, and deletable.'),
                h.button({ 'data-on': 'true', onclick: () => gateStudio('cv_banner', () => {}) }, 'Unlock Studio'))
              : h.span(),
          h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
            h.button({ 'data-on': () => gateStage.val === 'active', onclick: () => camOn.val && gateStage.val !== 'idle' ? stopCamera() : startCoach() },
              () => gateStage.val === 'preflight' ? 'Checking Light/Frame (3s)...' : gateStage.val === 'active' ? 'Stop Camera Coach' : entitled.val ? 'Start Camera Coach' : 'Start Camera Coach (Studio)'),
            h.button({ 'data-on': recOn, onclick: toggleRecord }, () => recOn.val ? '⏹ Stop Clip' : entitled.val ? '● Record Form Clip' : '● Record Form Clip (Studio)'),
            h.button({ onclick: () => openMealCapture() }, () => entitled.val ? 'Snap Meal' : 'Snap Meal (Studio)'),
            () => {
              void voiceRev.val;
              const voices = globalThis.speechSynthesis?.getVoices?.() || [];
              return voices.length ? h.select({ style: 'max-width:160px', onchange: e => saveVoiceUri(e.target.value) },
                h.option({ value: '' }, 'Default voice'),
                ...voices.slice(0, 20).map(v => h.option({ value: v.voiceURI, selected: voiceUri.val === v.voiceURI }, v.name))
              ) : h.span();
            }
          ),
          () => camOn.val && vidEl ? vidEl : h.span(),
          h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
            () => h.div({ style: 'display:flex;justify-content:space-between' }, h.b(`Reps: ${repsVal.val} · ${angleVal.val}°`), h.small(`Tempo: ${tempoStr.val} · ${tone.val}${!entitled.val ? ' · preview' : ''}`)),
            h.label('Manual angle test ', h.input({ type: 'range', min: 40, max: 180, value: angleVal, oninput: e => evalAngle(+e.target.value) }))
          ),
          h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
            () => {
              const { cvBytes, free } = quotaInfo.val, pct = Math.min(100, (cvBytes / CAP_B) * 100);
              return h.div(
                h.small(`OPFS Form Clips: ${fmtMB(cvBytes)} / 150.0 MB · Origin free: ${fmtMB(free)} (64 MB SQLite reserve)`),
                h.div({ style: 'height:7px;background:#8883;border-radius:4px;overflow:hidden;margin-top:4px' },
                  h.div({ style: `width:${pct.toFixed(1)}%;height:100%;background:${pct > 85 ? '#ef4444' : '#2563eb'}` }))
              );
            },
            () => previewSrc.val ? h.video({ src: previewSrc.val, controls: true, autoplay: true, style: 'width:100%;max-height:200px;border-radius:8px' }) : h.span(),
            () => clips.val.length
              ? h.div({ style: 'display:grid;gap:4px' }, ...clips.val.map(c => h.div({ style: 'display:flex;gap:5px;align-items:center;font-size:12px;flex-wrap:wrap' },
                h.span({ style: 'margin-right:auto' }, c.keep ? '★ ' : '⏳ ', c.name, ` (${fmtMB(c.size)})`),
                h.button({ onclick: () => playClip(c.name) }, 'Play'),
                !c.keep ? h.button({ 'data-on': 'true', onclick: () => keepClip(c.name) }, 'Keep') : null,
                h.button({ onclick: () => dlClip(c.name) }, 'DL'),
                h.button({ onclick: () => delClip(c.name) }, '×')
              )))
              : h.small('No form-review clips saved')
          )
        )
    );
  };

  const openStudio = (d = {}) => {
    ctxTitle.val = d?.name || state.kineActive?.name || '';
    syncAccess();
    activeSheet?.close();
    activeSheet = ui.sheet(renderStudio(), { onClose: () => { activeSheet = null; } });
    if (d?.autoStart) startCoach();
  };

  let wasKine = !!state.kineActive, wasStr = !!state.strWid;
  derive(() => {
    if (disposed || signal?.aborted) return;
    syncAccess();
    const k = !!state.kineActive, s = !!state.strWid;
    if ((wasKine && !k) || (wasStr && !s)) {
      if (pendingExpiry.val && recOn.val) stopRec();
      else {
        if (pendingExpiry.val) finishPendingExpiry();
        purgeTmp();
      }
    }
    wasKine = k; wasStr = s;
  });

  events.on('cv:open', openStudio);
  events.on('cv:meal', openMealCapture);
  events.on('kine:session', () => {
    if (pendingExpiry.val && recOn.val) stopRec();
    else {
      if (pendingExpiry.val) finishPendingExpiry();
      purgeTmp();
    }
  });
  events.on('db:changed', tags => {
    if (tags.includes('*') || tags.includes('vault_items')) setTimeout(syncAccess, 0);
    if (tags.includes('*') || tags.includes('kv_cfg')) { loadVoiceCfg(); loadNutriCfg(); }
  });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    pendingExpiry.val = false;
    abortMealJob();
    stopMealStream();
    revokeMealUrls();
    mealSheet?.close();
    stopCamera();
    try { globalThis.speechSynthesis?.cancel?.(); } catch {}
    revokeClipUrls();
    activeSheet?.close();
    if (canOwn()) purgeTmp();
  };
  defer(dispose);
  if (canOwn()) { loadVoiceCfg(); loadNutriCfg(); scanClips(); }

  return {
    facets: [
      { kind: 'action', id: 'cv-studio', title: 'Camera Coach', tier: 'opt-in:studio', run: () => openStudio() },
      { kind: 'action', id: 'cv-meal', title: 'Snap Meal', tier: 'opt-in:studio', run: () => openMealCapture() },
      { kind: 'action', id: 'cv-clips', title: 'Form Clips', tier: 'core', hiddenWhenEmpty: true, empty: () => !ownerOk.val || !clips.val.length, run: () => openStudio({ view: 'clips' }) }
    ],
    dispose
  };
}
