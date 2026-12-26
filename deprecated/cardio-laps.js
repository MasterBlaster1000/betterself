/**
 * @fileoverview Headless/overlay companion to cardio-live.js providing pause/resume controls, manual lap splitting, interval metadata tracking, and crash recovery.
 * Persists interval metadata, splits, and active GPS track buffer pointers in SQLite cardio_checkpoints so crash recovery cleanly restores both splits and partial route points.
 * Reacts to cardio:live-state and cardio:gps, emits cardio:pause and cardio:lap, attaches splits/tracks to cardio_sessions, and cleans up timers, listeners, and overlay DOM in dispose().
 */
export default ({ van, tags, toast, db, state, emit, on }) => {
  const { article, div, span, button, ul, li, b, small } = tags, unsubs = [], MAX_PTS = 4000;
  const fm = (s) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
  const parse = (s, fb) => { try { const v = JSON.parse(s); return v ?? fb; } catch { return fb; } };
  const makeMeta = (d = {}) => ({
    sessionId: d.sessionId || d.id || crypto.randomUUID(),
    mod: d.mod || d.modality || "running",
    phase: d.phase || d.interval?.phase || "work",
    intervalIdx: Number.isFinite(d.intervalIdx) ? d.intervalIdx : (Number.isFinite(d.interval?.idx) ? d.interval.idx : 0),
    intervalCount: Number(d.intervalCount ?? d.interval?.total) || 0,
    targetSec: Number(d.targetSec ?? d.interval?.targetSec) || 0,
    targetDist: Number(d.targetDist ?? d.interval?.targetDist) || 0,
    lapStartSec: Number(d.lapStartSec) || 0,
    lapStartDist: Number(d.lapStartDist) || 0,
    lapStartPtr: Number.isFinite(d.lapStartPtr) ? d.lapStartPtr : -1,
    lapStartBufIdx: Number(d.lapStartBufIdx) || 0,
    elev: Number(d.elev) || 0,
    avgHr: Number(d.avgHr) || 0,
    maxHr: Number(d.maxHr) || 0,
    hrSamples: Number(d.hrSamples) || 0,
    startedAt: Number(d.startedAt) || Date.now()
  });
  const makePtr = (k = "cardio:track:active") => ({
    bufKey: k,
    head: 0,
    tail: -1,
    count: 0,
    total: 0,
    lastTs: 0,
    lastLat: null,
    lastLon: null,
    lastDist: 0,
    lapOffsets: [0]
  });

  const st = van.state({ active: false, paused: false, sec: 0, dist: 0, laps: [], pts: 0, phase: "work", collapsed: false, orphan: null });
  let timer = null, disposed = false, host = null, gpsTicks = 0;
  let meta = makeMeta(), trackBuf = [], trackPtr = makePtr();

  const readStateBuf = (k) => {
    if (!state || !k) return null;
    const v = typeof state.get === "function" ? state.get(k) : state[k];
    return Array.isArray(v) ? v : (Array.isArray(v?.val) ? v.val : null);
  };
  const writeState = (k, val) => {
    if (!state || !k) return;
    try {
      if (typeof state.set === "function") state.set(k, val);
      else if (state[k] && typeof state[k] === "object" && "val" in state[k]) state[k].val = val;
      else state[k] = val;
    } catch {}
  };
  const normPt = (p, dist, lap) => {
    const lat = Number(p?.lat), lon = Number(p?.lon ?? p?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const ele = Number(p?.ele ?? p?.alt);
    return {
      lat: +lat.toFixed(6),
      lon: +lon.toFixed(6),
      ele: Number.isFinite(ele) ? +ele.toFixed(1) : 0,
      ts: Number(p?.ts) || Date.now(),
      dist: Number.isFinite(Number(p?.dist)) ? +Number(p.dist).toFixed(1) : dist,
      lap: Number(p?.lap) || lap
    };
  };
  const pushPoint = (pt, idx) => {
    if (!pt) return;
    if (trackBuf.length && pt.ele > trackBuf[trackBuf.length - 1].ele) {
      meta.elev = +(meta.elev + (pt.ele - trackBuf[trackBuf.length - 1].ele)).toFixed(1);
    }
    trackBuf.push(pt);
    if (trackBuf.length > MAX_PTS) {
      const drop = trackBuf.length - MAX_PTS;
      trackBuf.splice(0, drop);
      trackPtr.head += drop;
      meta.lapStartBufIdx = Math.max(0, meta.lapStartBufIdx - drop);
    }
    trackPtr.tail = Number.isFinite(idx) ? idx : trackPtr.tail + 1;
    trackPtr.total = Math.max(trackPtr.total + 1, trackPtr.tail + 1);
    trackPtr.count = trackBuf.length;
    trackPtr.lastTs = pt.ts;
    trackPtr.lastLat = pt.lat;
    trackPtr.lastLon = pt.lon;
    trackPtr.lastDist = pt.dist;
  };
  const syncExternalBuffer = () => {
    const ext = readStateBuf(trackPtr.bufKey);
    if (!ext || ext.length <= trackPtr.tail + 1) return;
    for (let i = trackPtr.tail + 1; i < ext.length; i++) {
      pushPoint(normPt(ext[i], st.val.dist, st.val.laps.length + 1), i);
    }
  };

  const init = async () => {
    await db.batch([
      ["CREATE TABLE IF NOT EXISTS cardio_checkpoints(id TEXT PRIMARY KEY,paused INTEGER,sec INTEGER,dist REAL,laps TEXT,interval_meta TEXT,track_buf TEXT,track_ptr TEXT,ts INTEGER)", []],
      ["CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", []]
    ], "cardio:init");
    const cols = new Set(((await db.query("PRAGMA table_info(cardio_checkpoints)")) || []).map(c => c.name));
    for (const [col, def] of [
      ["interval_meta", "TEXT DEFAULT '{}'"],
      ["track_buf", "TEXT DEFAULT '[]'"],
      ["track_ptr", "TEXT DEFAULT '{}'"]
    ]) {
      if (!cols.has(col)) {
        try { await db.run(`ALTER TABLE cardio_checkpoints ADD COLUMN ${col} ${def}`, [], "cardio:init"); } catch {}
      }
    }
  };

  const checkpoint = () => {
    if (disposed) return Promise.resolve();
    syncExternalBuffer();
    const s = st.val;
    writeState("cardio:track:ptr", { ...trackPtr });
    return db.run(
      "INSERT INTO cardio_checkpoints(id,paused,sec,dist,laps,interval_meta,track_buf,track_ptr,ts) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET paused=excluded.paused,sec=excluded.sec,dist=excluded.dist,laps=excluded.laps,interval_meta=excluded.interval_meta,track_buf=excluded.track_buf,track_ptr=excluded.track_ptr,ts=excluded.ts",
      ["active", s.paused ? 1 : 0, s.sec, s.dist, JSON.stringify(s.laps), JSON.stringify(meta), JSON.stringify(trackBuf), JSON.stringify(trackPtr), Date.now()],
      "cardio:lap"
    ).catch(() => {});
  };

  const startClock = () => {
    clearInterval(timer);
    timer = setInterval(() => {
      if (!st.val.paused && st.val.active) {
        const nextSec = st.val.sec + 1;
        st.val = { ...st.val, sec: nextSec };
        if (nextSec % 5 === 0) checkpoint();
      }
    }, 1e3);
  };

  const togglePause = () => {
    const p = !st.val.paused;
    st.val = { ...st.val, paused: p };
    emit("cardio:pause", { paused: p });
    checkpoint();
  };

  const addLap = () => {
    syncExternalBuffer();
    const s = st.val;
    const prevSec = meta.lapStartSec, prevDist = meta.lapStartDist, prevPtr = meta.lapStartPtr;
    const dt = Math.max(1, s.sec - prevSec), dd = +(s.dist - prevDist).toFixed(1);
    const ptCount = Math.max(0, trackBuf.length - meta.lapStartBufIdx);
    const lap = {
      n: s.laps.length + 1,
      dt,
      dd,
      phase: meta.phase,
      intervalIdx: meta.intervalIdx,
      startSec: prevSec,
      endSec: s.sec,
      startDist: prevDist,
      endDist: s.dist,
      startPtr: prevPtr,
      endPtr: trackPtr.tail,
      points: ptCount,
      ts: Date.now(),
      label: `L${s.laps.length + 1} ${fm(dt)} (${(dd / 1e3).toFixed(2)}km)`
    };
    meta.lapStartSec = s.sec;
    meta.lapStartDist = s.dist;
    meta.lapStartPtr = trackPtr.tail;
    meta.lapStartBufIdx = trackBuf.length;
    meta.intervalIdx += 1;
    trackPtr.lapOffsets = [...(trackPtr.lapOffsets || [0]), trackPtr.tail + 1];
    st.val = { ...s, laps: [...s.laps, lap], pts: trackBuf.length };
    emit("cardio:lap", lap);
    checkpoint();
  };

  const applySplits = async () => {
    syncExternalBuffer();
    const txt = st.val.laps.map(l => l.label).join(" | ");
    const row = (await db.query("SELECT id,track FROM cardio_sessions ORDER BY ts DESC LIMIT 1"))?.[0];
    if ((!txt && !trackBuf.length) || !row) return toast("No laps or session to attach", "Laps");
    const hasTrack = row.track && row.track !== "[]";
    const nextTrack = !hasTrack && trackBuf.length ? JSON.stringify(trackBuf) : (row.track || "[]");
    await db.run("UPDATE cardio_sessions SET splits=?,track=? WHERE id=?", [txt || "", nextTrack, row.id], "cardio:log");
    toast("Attached laps to latest session", "Laps");
  };

  const resumeOrphan = async () => {
    const o = st.val.orphan;
    if (!o) return;
    meta = makeMeta(o.intervalMeta);
    trackBuf = Array.isArray(o.trackBuf) ? [...o.trackBuf] : [];
    trackPtr = { ...makePtr(o.trackPtr?.bufKey), ...(o.trackPtr || {}), count: trackBuf.length };
    writeState(trackPtr.bufKey, [...trackBuf]);
    writeState("cardio:track:ptr", { ...trackPtr });
    st.val = {
      ...st.val,
      active: true,
      paused: true,
      sec: o.sec,
      dist: o.dist,
      laps: o.laps,
      pts: trackBuf.length,
      phase: meta.phase,
      collapsed: false,
      orphan: null
    };
    emit("cardio:pause", { paused: true });
    startClock();
    await checkpoint();
    toast(`Resumed (${o.laps.length} splits, ${trackBuf.length} pts)`, "Recovery");
  };

  const recover = async () => {
    const o = st.val.orphan;
    if (!o) return;
    const im = o.intervalMeta || {};
    const labels = o.laps.map(l => l.label);
    const remSec = Math.max(0, o.sec - (Number(im.lapStartSec) || 0));
    const remDist = Math.max(0, +(o.dist - (Number(im.lapStartDist) || 0)).toFixed(1));
    if (labels.length > 0 && remSec >= 2) {
      labels.push(`L${labels.length + 1}* ${fm(remSec)} (${(remDist / 1e3).toFixed(2)}km)`);
    }
    const sid = im.sessionId || crypto.randomUUID();
    const pts = Array.isArray(o.trackBuf) ? o.trackBuf : [];
    await db.run(
      "INSERT OR IGNORE INTO cardio_sessions(id,ts,mod,dur,dist,elev,avg_hr,max_hr,watts,cad,rpe,trimp,zones,splits,track,src) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [sid, o.ts, im.mod || "running", +(o.sec / 60).toFixed(2), o.dist, +(im.elev || 0).toFixed(1), Math.round(im.avgHr || 0), Math.round(im.maxHr || 0), 0, 0, 5, 0, "[0,0,0,0,0]", labels.join(" | "), JSON.stringify(pts), "crash_recovery"],
      "cardio:log"
    );
    await db.run("DELETE FROM cardio_checkpoints WHERE id='active'", [], "cardio:lap");
    st.val = { ...st.val, orphan: null };
    toast(`Recovered workout (${labels.length} splits, ${pts.length} pts)`, "Recovery");
  };

  const discardOrphan = async () => {
    await db.run("DELETE FROM cardio_checkpoints WHERE id='active'", [], "cardio:lap");
    st.val = { ...st.val, orphan: null };
  };

  const overlay = () => article(
    {
      style: () => (st.val.active || st.val.orphan)
        ? "position:fixed;right:.75rem;bottom:.75rem;z-index:999;max-width:min(360px,calc(100vw - 1.5rem));border:1px solid var(--bd);background:var(--bg);padding:.6rem;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.22);display:grid;gap:.45rem"
        : "display:none"
    },
    div({ style: "display:flex;align-items:center;justify-content:space-between;gap:.5rem" },
      b(() => st.val.active
        ? `Laps · ${fm(st.val.sec)} · ${(st.val.dist / 1e3).toFixed(2)}km`
        : (st.val.orphan ? `Interrupted Workout (${fm(st.val.orphan.sec)})` : "Laps")),
      button(
        { type: "button", style: "padding:.15rem .45rem", onclick: () => { st.val = { ...st.val, collapsed: !st.val.collapsed }; } },
        () => st.val.collapsed ? "+" : "−"
      )
    ),
    div({ style: () => st.val.collapsed ? "display:none" : "display:grid;gap:.4rem" },
      () => st.val.active
        ? small(`Phase: ${st.val.phase} · Splits: ${st.val.laps.length} · Route pts: ${st.val.pts}`)
        : small(st.val.orphan ? `${st.val.orphan.laps.length} splits · ${st.val.orphan.trackBuf.length} route pts buffered` : ""),
      div({ style: "display:flex;gap:.35rem;flex-wrap:wrap" },
        () => st.val.active ? button({ type: "button", style: "background:var(--ac);color:#fff", onclick: togglePause }, st.val.paused ? "Resume" : "Pause") : span(),
        () => st.val.active ? button({ type: "button", onclick: addLap }, "Mark Lap") : span(),
        () => st.val.laps.length ? button({ type: "button", onclick: applySplits }, "Attach Splits") : span(),
        () => st.val.orphan ? button({ type: "button", style: "background:var(--ac);color:#fff", onclick: resumeOrphan }, "Resume") : span(),
        () => st.val.orphan ? button({ type: "button", onclick: recover }, "Save Recovery") : span(),
        () => st.val.orphan ? button({ type: "button", onclick: discardOrphan }, "Discard") : span()
      ),
      () => st.val.laps.length ? ul({ style: "margin:0;padding-left:1.1rem;max-height:120px;overflow:auto" }, ...st.val.laps.map(l => li(l.label))) : span()
    )
  );

  unsubs.push(
    on("cardio:live-state", async d => {
      if (d?.on) {
        const isNew = !st.val.active || d.reset || (d.sessionId && d.sessionId !== meta.sessionId);
        if (isNew) {
          meta = makeMeta(d);
          trackBuf = [];
          trackPtr = makePtr(d.bufKey || d.trackKey || "cardio:track:active");
          gpsTicks = 0;
          st.val = { ...st.val, active: true, paused: !!d.paused, sec: Number(d.sec) || 0, dist: Number(d.dist) || 0, laps: [], pts: 0, phase: meta.phase, collapsed: false };
          startClock();
        } else {
          if (d.phase || d.interval?.phase) meta.phase = d.phase || d.interval.phase;
          if (Number.isFinite(d.intervalIdx ?? d.interval?.idx)) meta.intervalIdx = d.intervalIdx ?? d.interval.idx;
          if (Number.isFinite(d.targetSec ?? d.interval?.targetSec)) meta.targetSec = d.targetSec ?? d.interval.targetSec;
          if (Number.isFinite(d.targetDist ?? d.interval?.targetDist)) meta.targetDist = d.targetDist ?? d.interval.targetDist;
          if (d.mod || d.modality) meta.mod = d.mod || d.modality;
          if (d.bufKey || d.trackKey) trackPtr.bufKey = d.bufKey || d.trackKey;
          st.val = { ...st.val, paused: typeof d.paused === "boolean" ? d.paused : st.val.paused, phase: meta.phase };
        }
        await checkpoint();
      } else if (d?.on === false) {
        clearInterval(timer);
        timer = null;
        trackBuf = [];
        trackPtr = makePtr();
        st.val = { ...st.val, active: false, paused: false, pts: 0 };
        await db.run("DELETE FROM cardio_checkpoints WHERE id='active'", [], "cardio:lap");
      }
    }),
    on("cardio:gps", g => {
      if (!st.val.active || st.val.paused || !g) return;
      const nextDist = Number.isFinite(g.d)
        ? +(st.val.dist + g.d).toFixed(1)
        : (Number.isFinite(g.dist) ? +g.dist.toFixed(1) : st.val.dist);
      if (g.bufKey || g.trackKey) trackPtr.bufKey = g.bufKey || g.trackKey;
      if (Number.isFinite(g.de) && g.de > 0) meta.elev = +(meta.elev + g.de).toFixed(1);
      if (Number.isFinite(g.hr) && g.hr > 0) {
        meta.maxHr = Math.max(meta.maxHr, g.hr);
        meta.avgHr = +((meta.avgHr * meta.hrSamples + g.hr) / (meta.hrSamples + 1)).toFixed(1);
        meta.hrSamples += 1;
      }
      const lapNum = st.val.laps.length + 1;
      if (Array.isArray(g.points)) {
        g.points.forEach((p, i) => pushPoint(normPt(p, nextDist, lapNum), Number.isFinite(p?.idx) ? p.idx : (Number.isFinite(g.ptr) ? g.ptr + i : undefined)));
      } else {
        const pt = normPt(g, nextDist, lapNum);
        if (pt) pushPoint(pt, Number.isFinite(g.idx ?? g.ptr) ? (g.idx ?? g.ptr) : undefined);
        else if (Number.isFinite(g.idx ?? g.ptr)) {
          trackPtr.tail = Math.max(trackPtr.tail, g.idx ?? g.ptr);
          trackPtr.total = Math.max(trackPtr.total, trackPtr.tail + 1);
          trackPtr.lastTs = g.ts || Date.now();
          trackPtr.lastDist = nextDist;
        }
      }
      syncExternalBuffer();
      st.val = { ...st.val, dist: nextDist, pts: trackBuf.length };
      gpsTicks += 1;
      if (gpsTicks % 5 === 0) checkpoint();
    })
  );

  if (typeof document !== "undefined" && document.body) {
    host = div({ "data-cartridge": "cardio-laps-overlay" });
    van.add(host, overlay());
    document.body.appendChild(host);
  }

  init().then(async () => {
    if (disposed) return;
    const r = (await db.query("SELECT * FROM cardio_checkpoints WHERE id='active'"))?.[0];
    if (!r || disposed) return;
    const laps = parse(r.laps || "[]", []);
    const intervalMeta = makeMeta(parse(r.interval_meta || "{}", {}));
    const savedBuf = parse(r.track_buf || "[]", []);
    const savedPtr = { ...makePtr(), ...parse(r.track_ptr || "{}", {}) };
    if (r.sec > 0 || laps.length > 0 || savedBuf.length > 0) {
      st.val = {
        ...st.val,
        orphan: {
          sec: Number(r.sec) || 0,
          dist: Number(r.dist) || 0,
          ts: Number(r.ts) || Date.now(),
          paused: !!r.paused,
          laps,
          intervalMeta,
          trackBuf: savedBuf,
          trackPtr: savedPtr
        }
      };
    }
  }).catch(() => {});

  return {
    id: "cardio-laps",
    overlay,
    dispose() {
      disposed = true;
      unsubs.splice(0).forEach(u => u?.());
      clearInterval(timer);
      timer = null;
      host?.remove();
      host = null;
    }
  };
};
