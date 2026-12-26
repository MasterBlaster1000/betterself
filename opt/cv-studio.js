/**
 * @fileoverview Lazy-loaded (`defaultBundle: false`, `opt-in:studio`) camera studio uniting an OffscreenCanvas pose Worker, joint-angle voice coach, and headroom-safe OPFS form-review recorder.
 *
 * - Requests webcam permissions strictly on explicit user tap or `cv:open`, sharing one `MediaStream` across live pose estimation and video recording; spawns an inline `OffscreenCanvas` Web Worker transferring zero-copy `ImageBitmap` frames and runs a 3-second luma (`16x16` mean `35..235`) and landmark margin (`0.05..0.95`) gate that degrades cleanly to timer-only workout playback on failure.
 * - Evaluates 3-point `atan2` joint angles (wired identically to a manual `40–180°` test slider) through an eccentric (`<95°`) / concentric (`>160°`) Schmitt trigger to count reps and tempo (`state.cvReps`, `kine:cv-rep`), delivering tone- and voiceURI-configured coaching cues (`kv_cfg('kine_cfg')`) via `ctx.audio.duck` + `ctx.audio.say` with a silent toggle.
 * - Streams `MediaRecorder` WebM form clips into OPFS `cv_clips/` (`tmp_<ts>.webm` promotable to `keep_<ts>.webm`), blocking recordings at the 150 MB cap or below 64 MB free origin headroom to protect `snap.sqlite` OPFS mirroring, with live quota bars, playback, download, and purge controls.
 * - Side effects: Acquires camera hardware, spawns a Web Worker, writes/deletes OPFS `cv_clips/` files, persists `voiceURI` to `kv_cfg`, and auto-purges unkept `tmp_*` clips whenever workouts end and inside `dispose()` alongside full track, recorder, speech, Worker, and URL teardown.
 */
export const meta = { defaultBundle: false, tier: 'opt-in:studio' };

export default function init(ctx) {
  const { van, state, db, audio, ui, events, signal, url, defer } = ctx;
  const { tags: h, state: vState, derive } = van;

  const CAP_B = 150e6, HEADROOM_B = 64e6;
  const jParse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
  const fmtMB = b => `${(b / 1048576).toFixed(1)} MB`;

  const WORKER_SRC = `
    const c16=new OffscreenCanvas(16,16),g16=c16.getContext('2d',{willReadFrequently:true});
    const c32=new OffscreenCanvas(32,32),g32=c32.getContext('2d',{willReadFrequently:true});
    let prev=null;
    self.onmessage=({data:{bmp,plane}})=>{
      try{
        g16.drawImage(bmp,0,0,16,16);
        const d16=g16.getImageData(0,0,16,16).data;
        let lSum=0; for(let i=0;i<d16.length;i+=4) lSum+=0.299*d16[i]+0.587*d16[i+1]+0.114*d16[i+2];
        const luma=lSum/256;
        g32.drawImage(bmp,0,0,32,32);
        const d32=g32.getImageData(0,0,32,32).data, cur=new Uint8Array(1024);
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

  let stream = null, vidEl = null, worker = null, workerUrl = '', rafId = 0, busy = false;
  let gateT0 = 0, gateOkMs = 0, gateLast = 0, rec = null, recChunks = [];
  let phase = 'up', phaseTs = 0, lastEcc = 0, activeSheet = null, kineCfg = {};
  const clipUrls = new Set();

  const calcAngle = (a, b, c) => {
    const rad = Math.abs(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(a.y - b.y, a.x - b.x));
    const deg = rad * 180 / Math.PI;
    return Math.round(deg > 180 ? 360 - deg : deg);
  };

  const speakCue = cue => {
    if (silent.val || !cue) return;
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

  const scanClips = async () => {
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
    try {
      const dir = await clipsDir();
      for await (const [name] of dir.entries()) if (name.startsWith('tmp_')) await dir.removeEntry(name).catch(() => {});
      await scanClips();
    } catch {}
  };

  const keepClip = async name => {
    const dir = await clipsDir(), src = await (await dir.getFileHandle(name)).getFile();
    const dstName = name.replace(/^tmp_/, 'keep_');
    const w = await (await dir.getFileHandle(dstName, { create: true })).createWritable();
    await w.write(src); await w.close();
    await dir.removeEntry(name).catch(() => {});
    await scanClips();
    ui.toast('Clip kept');
  };

  const playClip = async name => {
    const f = await (await (await clipsDir()).getFileHandle(name)).getFile();
    const u = URL.createObjectURL(f); clipUrls.add(u); previewSrc.val = u;
  };

  const dlClip = async name => {
    const f = await (await (await clipsDir()).getFileHandle(name)).getFile();
    h.a({ href: url(f), download: name }).click();
  };

  const delClip = async name => {
    await (await clipsDir()).removeEntry(name).catch(() => {});
    await scanClips();
  };

  // --- LAZY CAMERA, 3s PRE-FLIGHT GATE & RECORDER ---
  const stopRec = () => { if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch {} } recOn.val = false; };

  const stopCamera = (msg) => {
    stopRec();
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    worker?.terminate?.(); worker = null;
    if (workerUrl) { URL.revokeObjectURL(workerUrl); workerUrl = ''; }
    stream?.getTracks?.().forEach(t => t.stop()); stream = null;
    if (vidEl) { vidEl.srcObject = null; vidEl = null; }
    camOn.val = false; busy = false; gateStage.val = 'idle';
    if (msg) ui.toast(msg);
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

  const startCoach = async () => {
    if (gateStage.val === 'preflight' || gateStage.val === 'active') return;
    if (!globalThis.OffscreenCanvas || !globalThis.Worker) return ui.toast('Pose Worker unsupported — timer-only mode active');
    try { await ensureStream(); } catch { return stopCamera('Camera unavailable — continuing timer-only playback'); }

    workerUrl = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
    worker = new Worker(workerUrl);
    gateT0 = performance.now(); gateLast = gateT0; gateOkMs = 0; gateStage.val = 'preflight';
    phase = 'up'; phaseTs = 0;

    worker.onmessage = ({ data: { luma, pts, bounds } }) => {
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
  };

  const toggleRecord = async () => {
    if (recOn.val) return stopRec();
    const { cvBytes, free } = await scanClips();
    if (cvBytes >= CAP_B || free < HEADROOM_B) return ui.toast('OPFS limit (150 MB cap or 64 MB SQLite headroom reached)');
    if (!globalThis.MediaRecorder) return ui.toast('MediaRecorder unsupported');
    try { await ensureStream(); } catch { return ui.toast('Camera permission denied'); }
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : 'video/webm';
    recChunks = [];
    rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1200000 });
    rec.ondataavailable = e => { if (e.data?.size) recChunks.push(e.data); };
    rec.onstop = async () => {
      recOn.val = false;
      const blob = new Blob(recChunks, { type: mime }); recChunks = [];
      if (!blob.size) return;
      const { cvBytes: cb, free: fr } = await scanClips();
      if (cb + blob.size > CAP_B || fr - blob.size < HEADROOM_B) return ui.toast('Clip discarded: exceeds OPFS headroom');
      const w = await (await (await clipsDir()).getFileHandle(`tmp_${Date.now()}.webm`, { create: true })).createWritable();
      await w.write(blob); await w.close();
      await scanClips();
      ui.toast('Temporary form clip saved');
    };
    rec.start(1000); recOn.val = true;
  };

  const loadVoiceCfg = async () => {
    const [r] = await db.query(`SELECT v FROM kv_cfg WHERE k='kine_cfg'`).catch(() => []);
    kineCfg = jParse(r?.v, {});
    if (kineCfg.tone) tone.val = kineCfg.tone;
    if (kineCfg.voiceURI) voiceUri.val = kineCfg.voiceURI;
  };
  const saveVoiceUri = async uri => {
    voiceUri.val = uri;
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('kine_cfg',?)`, [JSON.stringify({ ...kineCfg, voiceURI: uri })], ['kv_cfg']);
  };

  const renderStudio = () => {
    scanClips();
    const voices = globalThis.speechSynthesis?.getVoices?.() || [];
    return h.div({ style: 'display:grid;gap:10px' },
      h.div({ style: 'display:flex;justify-content:space-between;align-items:center' },
        h.h3({ style: 'margin:0' }, () => `CV Studio${ctxTitle.val ? ` · ${ctxTitle.val}` : ''}`),
        h.button({ 'data-on': silent, onclick: () => { silent.val = !silent.val; if (silent.val) speechSynthesis?.cancel?.(); } }, () => silent.val ? '🔇 Silent' : '🔊 Voice')
      ),
      h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
        h.button({ 'data-on': () => gateStage.val === 'active', onclick: () => camOn.val && gateStage.val !== 'idle' ? stopCamera() : startCoach() },
          () => gateStage.val === 'preflight' ? 'Checking Light/Frame (3s)...' : gateStage.val === 'active' ? 'Stop Camera Coach' : 'Start Camera Coach'),
        h.button({ 'data-on': recOn, onclick: toggleRecord }, () => recOn.val ? '⏹ Stop Clip' : '● Record Form Clip'),
        voices.length ? h.select({ style: 'max-width:160px', onchange: e => saveVoiceUri(e.target.value) },
          h.option({ value: '' }, 'Default voice'),
          ...voices.slice(0, 20).map(v => h.option({ value: v.voiceURI, selected: voiceUri.val === v.voiceURI }, v.name))
        ) : null
      ),
      () => camOn.val && vidEl ? vidEl : h.span(),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        () => h.div({ style: 'display:flex;justify-content:space-between' }, h.b(`Reps: ${repsVal.val} · ${angleVal.val}°`), h.small(`Tempo: ${tempoStr.val} · ${tone.val}`)),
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
    );
  };

  const openStudio = (d = {}) => {
    ctxTitle.val = d?.name || state.kineActive?.name || '';
    activeSheet?.close();
    activeSheet = ui.sheet(renderStudio(), { onClose: () => { activeSheet = null; } });
  };

  let wasKine = !!state.kineActive, wasStr = !!state.strWid;
  derive(() => {
    if (signal?.aborted) return;
    const k = !!state.kineActive, s = !!state.strWid;
    if ((wasKine && !k) || (wasStr && !s)) purgeTmp();
    wasKine = k; wasStr = s;
  });

  events.on('cv:open', openStudio);
  events.on('kine:session', purgeTmp);
  events.on('db:changed', tags => { if (tags.includes('*') || tags.includes('kv_cfg')) loadVoiceCfg(); });

  const dispose = () => {
    stopCamera();
    try { globalThis.speechSynthesis?.cancel?.(); } catch {}
    revokeClipUrls();
    activeSheet?.close();
    purgeTmp();
  };
  defer(dispose);
  loadVoiceCfg();

  return {
    facets: [
      { kind: 'action', id: 'cv-studio', title: 'Camera Coach', tier: 'opt-in:studio', run: () => openStudio() }
    ],
    dispose
  };
}
