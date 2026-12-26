/**
 * @fileoverview Records temporary and kept webcam form-review videos into the Origin Private File System (OPFS) with an explicit quota/size indicator, a 150 MB hard cap (plus origin headroom reservation so SQLite snapshot mirroring in OPFS is never starved), in-app playback, download, and purge controls. Supports quick form-review triggers from kine-player.js and opt-in quick triggers from strength-log.js via event bus, shared state facade, and embeddable button helper. Listens to kine:session to auto-purge unkept temporary clips when a workout ends, and stops active recorders, purges temporary files, revokes all blob URLs, and unsubscribes listeners in dispose().
 */
export default (ctx) => {
  const { van, tags, state, emit, on, toast, navigate } = ctx;
  const { section, article, div, strong, button, video, a, small, label, input, span } = tags;
  const MAX_BYTES = 150 * 1024 * 1024;
  const SQLITE_HEADROOM = 32 * 1024 * 1024;
  const TEMP_FILE = "kineRev.webm";
  const CLIPS_DIR = "kine-review-clips";
  const META_FILE = "clips-meta.json";
  const OPTIN_KEY = "kine:review:optInStrength";

  const cl = [];
  const card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const subCard = "border:1px solid var(--bd);border-radius:8px;padding:.5rem .65rem;margin-top:.5rem";
  const badge = "font-size:.75rem;padding:.1rem .45rem;border-radius:999px;border:1px solid var(--bd);opacity:.9";

  const readOptIn = () => {
    try { return localStorage.getItem(OPTIN_KEY) === "1"; } catch { return false; }
  };
  const fmtBytes = (b = 0) => {
    const n = Math.max(0, Number(b) || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };
  const safeName = (s) => String(s || "kine-review").replace(/[^a-z0-9-_]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "kine-review";

  const st = van.state({
    rec: 0,
    url: "",
    kept: 0,
    opfsSaved: 0,
    activeFile: "",
    activeLabel: "",
    source: "manual",
    usedBytes: 0,
    keptBytes: 0,
    tempBytes: 0,
    originUsage: 0,
    originQuota: 0,
    opfsOk: 1,
    clips: [],
    optInStrength: readOptIn(),
  });
  const live = van.state({ bytes: 0, secs: 0 });

  let camS = null;
  let recM = null;
  let chunks = [];
  let lastBlob = null;
  let recTimer = null;
  let starting = false;
  let disposed = false;
  const urls = new Set();

  const makeUrl = (b) => {
    const u = URL.createObjectURL(b);
    urls.add(u);
    return u;
  };
  const revokeUrl = (u) => {
    if (u && urls.has(u)) {
      try { URL.revokeObjectURL(u); } catch {}
      urls.delete(u);
    }
  };
  const emitState = () => {
    try {
      emit?.("kine:review:state", {
        rec: !!st.val.rec,
        source: st.val.source,
        label: st.val.activeLabel,
        usedBytes: st.val.usedBytes,
        keptBytes: st.val.keptBytes,
        tempBytes: st.val.tempBytes,
        maxBytes: MAX_BYTES,
        originUsage: st.val.originUsage,
        originQuota: st.val.originQuota,
        clipCount: st.val.clips.length,
        optInStrength: st.val.optInStrength,
        optInPlayer: true,
      });
    } catch {}
  };

  const getRoot = async () => {
    try { return (await navigator.storage?.getDirectory?.()) || null; } catch { return null; }
  };
  const getClipsDir = async (create = false) => {
    const root = await getRoot();
    if (!root?.getDirectoryHandle) return null;
    try { return await root.getDirectoryHandle(CLIPS_DIR, { create }); } catch { return null; }
  };
  const writeFile = async (dir, name, data) => {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    try {
      await w.write(data);
      await w.close();
      return true;
    } catch (err) {
      try { await w.abort(); } catch {}
      throw err;
    }
  };
  const readMeta = async (dir) => {
    try {
      const fh = await dir.getFileHandle(META_FILE);
      const txt = await (await fh.getFile()).text();
      const parsed = JSON.parse(txt);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  };
  const writeMeta = async (dir, meta) => {
    try { await writeFile(dir, META_FILE, JSON.stringify(meta)); } catch {}
  };

  const refreshQuota = async () => {
    if (disposed) return st.val;
    const root = await getRoot();
    let keptBytes = 0;
    let tempBytes = 0;
    let originUsage = 0;
    let originQuota = 0;
    const clips = [];
    const opfsOk = root ? 1 : 0;

    if (root) {
      try {
        const tfh = await root.getFileHandle(TEMP_FILE);
        tempBytes = (await tfh.getFile()).size || 0;
      } catch {}

      try {
        const cdir = await root.getDirectoryHandle(CLIPS_DIR);
        const meta = await readMeta(cdir);
        const present = new Set();
        for await (const [name, handle] of cdir.entries()) {
          if (handle.kind !== "file") continue;
          const file = await handle.getFile();
          const sz = file.size || 0;
          if (name === META_FILE) {
            keptBytes += sz;
            continue;
          }
          if (!name.endsWith(".webm")) continue;
          present.add(name);
          keptBytes += sz;
          const m = meta[name] || {};
          clips.push({
            id: m.id || name,
            file: name,
            bytes: sz,
            source: m.source || "manual",
            label: m.label || "Form Review",
            createdAt: m.createdAt || file.lastModified || Date.now(),
          });
        }
        clips.sort((x, y) => y.createdAt - x.createdAt);
        const stale = Object.keys(meta).filter((k) => !present.has(k));
        if (stale.length) {
          stale.forEach((k) => delete meta[k]);
          await writeMeta(cdir, meta);
        }
      } catch {}
    }

    try {
      const est = await navigator.storage?.estimate?.();
      originUsage = Number(est?.usage) || 0;
      originQuota = Number(est?.quota) || 0;
    } catch {}

    if (disposed) return st.val;
    st.val = {
      ...st.val,
      opfsOk,
      keptBytes,
      tempBytes,
      usedBytes: keptBytes + tempBytes,
      originUsage,
      originQuota,
      clips,
    };
    emitState();
    return st.val;
  };

  const checkCap = (incomingBytes = 0, ignoreTemp = false) => {
    const base = ignoreTemp ? st.val.keptBytes : st.val.usedBytes;
    if (base + incomingBytes > MAX_BYTES) {
      return {
        ok: false,
        reason: "cap",
        msg: `150 MB OPFS clip cap reached (${fmtBytes(base)} used). Purge kept clips to protect SQLite snapshots.`,
      };
    }
    if (st.val.originQuota > 0) {
      const freeAfter = st.val.originQuota - st.val.originUsage - incomingBytes;
      if (freeAfter < SQLITE_HEADROOM) {
        return {
          ok: false,
          reason: "origin",
          msg: `Low OPFS space — reserving ${fmtBytes(SQLITE_HEADROOM)} headroom for SQLite snapshot mirroring.`,
        };
      }
    }
    return { ok: true };
  };

  const purge = async (force = false) => {
    try {
      if (force || !st.val.kept) {
        const d = await getRoot();
        await d?.removeEntry?.(TEMP_FILE).catch(() => {});
        if (!st.val.activeFile) lastBlob = null;
      }
    } catch {}
    if (st.val.url && (!st.val.activeFile || force)) {
      revokeUrl(st.val.url);
      if (!disposed) {
        st.val = { ...st.val, url: "", kept: 0, opfsSaved: 0, activeFile: "" };
      }
    }
    if (!disposed) await refreshQuota();
  };

  const stop = () => {
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
    if (recM && recM.state !== "inactive") {
      try { recM.stop(); } catch {}
    }
    camS?.getTracks().forEach((t) => { try { t.stop(); } catch {} });
    camS = null;
    live.val = { bytes: 0, secs: 0 };
    if (!disposed) {
      st.val = { ...st.val, rec: 0 };
      emitState();
    }
  };

  const saveKeptBlob = async (bl, source, clipLabel) => {
    await refreshQuota();
    const cap = checkCap(bl.size, true);
    if (!cap.ok) {
      toast(cap.msg, "OPFS Cap", { variant: "danger" });
      return null;
    }
    const cdir = await getClipsDir(true);
    if (!cdir) {
      toast("OPFS unavailable in this browser context", "OPFS Review", { variant: "danger" });
      return null;
    }
    const id = crypto.randomUUID();
    const fileName = `clip-${Date.now()}-${id.slice(0, 8)}.webm`;
    try {
      await writeFile(cdir, fileName, bl);
      const meta = await readMeta(cdir);
      meta[fileName] = { id, source: source || "manual", label: clipLabel || "Form Review", bytes: bl.size, createdAt: Date.now() };
      await writeMeta(cdir, meta);
      const root = await getRoot();
      await root?.removeEntry?.(TEMP_FILE).catch(() => {});
      await refreshQuota();
      return fileName;
    } catch {
      toast("Failed saving clip to OPFS (quota or write error)", "OPFS Review", { variant: "danger" });
      return null;
    }
  };

  const keepCurrent = async () => {
    if (st.val.activeFile) return;
    let bl = lastBlob;
    if (!bl) {
      try {
        const root = await getRoot();
        const fh = await root?.getFileHandle?.(TEMP_FILE);
        if (fh) bl = await fh.getFile();
      } catch {}
    }
    if (!bl) return toast("No temporary clip available to keep", "OPFS Review", { variant: "warning" });
    const fileName = await saveKeptBlob(bl, st.val.source, st.val.activeLabel || "Form Review");
    if (fileName && !disposed) {
      st.val = { ...st.val, kept: 1, opfsSaved: 1, activeFile: fileName };
      toast(`Saved clip to OPFS (${fmtBytes(bl.size)})`, "OPFS Review");
    }
  };

  const playClip = async (clip) => {
    try {
      const cdir = await getClipsDir(false);
      if (!cdir) return;
      const fh = await cdir.getFileHandle(clip.file);
      const file = await fh.getFile();
      const nextUrl = makeUrl(file);
      if (st.val.url) revokeUrl(st.val.url);
      lastBlob = file;
      st.val = {
        ...st.val,
        url: nextUrl,
        kept: 1,
        opfsSaved: 1,
        activeFile: clip.file,
        activeLabel: clip.label,
        source: clip.source,
      };
    } catch {
      toast("Unable to load kept clip from OPFS", "OPFS Review", { variant: "danger" });
      await refreshQuota();
    }
  };

  const downloadClip = async (clip) => {
    try {
      const cdir = await getClipsDir(false);
      if (!cdir) return;
      const fh = await cdir.getFileHandle(clip.file);
      const file = await fh.getFile();
      const u = makeUrl(file);
      const link = document.createElement("a");
      link.href = u;
      link.download = `${safeName(clip.label)}.webm`;
      link.click();
      setTimeout(() => revokeUrl(u), 1500);
    } catch {
      toast("Unable to download clip", "OPFS Review", { variant: "danger" });
    }
  };

  const deleteClip = async (fileName) => {
    try {
      const cdir = await getClipsDir(false);
      if (!cdir) return;
      await cdir.removeEntry(fileName).catch(() => {});
      const meta = await readMeta(cdir);
      if (meta[fileName]) {
        delete meta[fileName];
        await writeMeta(cdir, meta);
      }
      if (st.val.activeFile === fileName) {
        if (st.val.url) revokeUrl(st.val.url);
        lastBlob = null;
        st.val = { ...st.val, url: "", kept: 0, opfsSaved: 0, activeFile: "" };
      }
      await refreshQuota();
    } catch {
      toast("Failed to delete kept clip", "OPFS Review", { variant: "danger" });
    }
  };

  const purgeAllKept = async () => {
    try {
      const root = await getRoot();
      await root?.removeEntry?.(CLIPS_DIR, { recursive: true }).catch(() => {});
      if (st.val.activeFile) {
        if (st.val.url) revokeUrl(st.val.url);
        lastBlob = null;
        st.val = { ...st.val, url: "", kept: 0, opfsSaved: 0, activeFile: "" };
      }
      await refreshQuota();
      toast("Purged all kept OPFS review clips", "OPFS Review");
    } catch {
      toast("Failed purging kept clips", "OPFS Review", { variant: "danger" });
    }
  };

  const setStrengthOptIn = (enabled) => {
    const next = !!enabled;
    try { localStorage.setItem(OPTIN_KEY, next ? "1" : "0"); } catch {}
    if (!disposed) {
      st.val = { ...st.val, optInStrength: next };
      emitState();
    }
  };

  const startRecording = async (opts = {}) => {
    if (starting || st.val.rec || disposed) return false;
    if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
      toast("MediaRecorder or camera unsupported", "OPFS Review", { variant: "danger" });
      return false;
    }
    starting = true;
    try {
      await refreshQuota();
      const preCap = checkCap(1, true);
      if (!preCap.ok) {
        toast(preCap.msg, "OPFS Cap", { variant: "danger" });
        return false;
      }
      await purge(true);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: 320, height: 240 },
        audio: false,
      });
      if (disposed) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      camS = stream;
      chunks = [];
      let liveBytes = 0;
      let capStopped = false;
      const startedAt = Date.now();
      const recSource = opts.source || "manual";
      const recLabel = opts.label || (recSource === "strength-log" ? "Strength Set" : recSource === "kine-player" ? "Kine Player Review" : "Form Review");
      const autoKeep = !!opts.autoKeep;

      recM = new MediaRecorder(camS);
      recM.ondataavailable = (e) => {
        if (!e.data || !e.data.size) return;
        chunks.push(e.data);
        liveBytes += e.data.size;
        live.val = { bytes: liveBytes, secs: Math.floor((Date.now() - startedAt) / 1000) };
        const cap = checkCap(liveBytes, true);
        if (!cap.ok && !capStopped) {
          capStopped = true;
          toast(cap.msg, "OPFS Cap", { variant: "danger" });
          stop();
        }
      };
      recM.onstop = async () => {
        if (recTimer) { clearInterval(recTimer); recTimer = null; }
        live.val = { bytes: 0, secs: 0 };
        if (disposed || !chunks.length) return;
        const bl = new Blob(chunks, { type: recM?.mimeType || "video/webm" });
        chunks = [];
        lastBlob = bl;
        await refreshQuota();
        const cap = checkCap(bl.size, true);
        const nextUrl = makeUrl(bl);
        if (st.val.url) revokeUrl(st.val.url);

        if (!cap.ok) {
          toast(`${cap.msg} Clip kept in memory only — download now or purge older clips.`, "OPFS Cap", { variant: "danger" });
          st.val = { ...st.val, rec: 0, url: nextUrl, kept: 0, opfsSaved: 0, activeFile: "", activeLabel: recLabel, source: recSource };
          emitState();
          return;
        }

        if (autoKeep) {
          const savedName = await saveKeptBlob(bl, recSource, recLabel);
          st.val = {
            ...st.val,
            rec: 0,
            url: nextUrl,
            kept: savedName ? 1 : 0,
            opfsSaved: savedName ? 1 : 0,
            activeFile: savedName || "",
            activeLabel: recLabel,
            source: recSource,
          };
          emitState();
          return;
        }

        let opfsSaved = 0;
        try {
          const d = await getRoot();
          if (d) {
            await writeFile(d, TEMP_FILE, bl);
            opfsSaved = 1;
          }
        } catch {}
        st.val = { ...st.val, rec: 0, url: nextUrl, kept: 0, opfsSaved, activeFile: "", activeLabel: recLabel, source: recSource };
        await refreshQuota();
      };

      recM.start(1000);
      recTimer = setInterval(() => {
        if (!st.val.rec) return;
        live.val = { bytes: liveBytes, secs: Math.floor((Date.now() - startedAt) / 1000) };
      }, 1000);
      st.val = { ...st.val, rec: 1, kept: 0, opfsSaved: 0, activeFile: "", activeLabel: recLabel, source: recSource };
      emitState();
      return true;
    } catch {
      toast("Camera unavailable", "OPFS Review", { variant: "danger" });
      stop();
      return false;
    } finally {
      starting = false;
    }
  };

  const buildLabel = (opts = {}, source = "manual") => {
    if (opts.label) return String(opts.label);
    const parts = [
      opts.exercise,
      opts.set != null && opts.set !== "" ? `Set ${opts.set}` : "",
      opts.weight != null && opts.weight !== "" ? String(opts.weight) : "",
    ].filter(Boolean);
    if (parts.length) return parts.join(" · ");
    return source === "strength-log" ? "Strength Set" : source === "kine-player" ? "Kine Player Review" : "Form Review";
  };

  const triggerQuickReview = async (opts = {}) => {
    const source = opts?.source || "manual";
    if (st.val.rec) {
      stop();
      return { ok: true, action: "stopped", source: st.val.source };
    }
    if (source === "strength-log" && !st.val.optInStrength) {
      if (opts?.optIn === true) {
        setStrengthOptIn(true);
      } else {
        toast("Strength Log quick form-review is opt-in. Enable it in OPFS Form Video Review.", "OPFS Review", { variant: "warning" });
        return { ok: false, reason: "opt-in-required", source };
      }
    }
    const ok = await startRecording({
      source,
      label: buildLabel(opts, source),
      autoKeep: !!opts?.autoKeep,
    });
    if (ok && opts?.open && typeof navigate === "function") {
      try { navigate("kine-cv-review"); } catch {}
    }
    return { ok, action: ok ? "started" : "blocked", source };
  };

  const toggle = () => triggerQuickReview({ source: "manual" });

  const renderQuickTrigger = (source = "kine-player", meta = {}) =>
    button(
      {
        disabled: () => !st.val.rec && (st.val.keptBytes >= MAX_BYTES),
        title: () =>
          st.val.keptBytes >= MAX_BYTES
            ? "150 MB OPFS clip cap reached — purge kept clips first"
            : source === "strength-log" && !st.val.optInStrength
              ? "Opt in to enable quick form-review recording from Strength Log"
              : "Toggle quick OPFS form-review recording",
        onclick: () => {
          if (source === "strength-log" && !st.val.optInStrength) {
            setStrengthOptIn(true);
            toast("Strength Log quick form-review opted in", "OPFS Review");
            if (meta?.startOnOptIn) triggerQuickReview({ ...meta, source });
            return;
          }
          triggerQuickReview({ ...meta, source });
        },
      },
      () => {
        if (st.val.rec) return `Stop Review (${fmtBytes(live.val.bytes)} · ${live.val.secs}s)`;
        if (source === "strength-log" && !st.val.optInStrength) return "Enable Form Review (Opt-in)";
        return source === "strength-log" ? "Quick Form Review (Set)" : "Quick Form Review";
      }
    );

  cl.push(on("kine:session", () => { stop(); purge(false); }));
  cl.push(on("kine:review:toggle", (p) => { triggerQuickReview(p || {}); }));
  cl.push(on("kine:review:start", (p) => { if (!st.val.rec) triggerQuickReview(p || {}); }));
  cl.push(on("kine:review:stop", () => { if (st.val.rec) stop(); }));
  cl.push(on("kine:review:optin", (p) => { if (typeof p?.strength === "boolean") setStrengthOptIn(p.strength); }));
  cl.push(on("strength:review:trigger", (p) => { triggerQuickReview({ ...(p || {}), source: "strength-log" }); }));
  cl.push(on("kine:player:review", (p) => { triggerQuickReview({ ...(p || {}), source: "kine-player" }); }));

  const api = {
    id: "kine-cv-review",
    maxBytes: MAX_BYTES,
    getQuota: () => ({
      usedBytes: st.val.usedBytes,
      keptBytes: st.val.keptBytes,
      tempBytes: st.val.tempBytes,
      maxBytes: MAX_BYTES,
      originUsage: st.val.originUsage,
      originQuota: st.val.originQuota,
      clipCount: st.val.clips.length,
    }),
    isStrengthOptIn: () => st.val.optInStrength,
    setStrengthOptIn,
    triggerQuickReview,
    renderQuickTrigger,
    refreshQuota,
  };
  if (state && typeof state === "object") state.kineReview = api;

  refreshQuota();

  const view = () =>
    section(
      article(
        { style: card },
        div(
          { style: row },
          strong("OPFS Form Video Review"),
          () => (st.val.rec ? span({ style: `${badge};border-color:#ef4444;color:#ef4444` }, `REC · ${st.val.source} · ${live.val.secs}s · ${fmtBytes(live.val.bytes)}`) : span({ style: badge }, `Cap ${fmtBytes(MAX_BYTES)}`)),
          button(
            {
              onclick: toggle,
              disabled: () => !st.val.rec && st.val.keptBytes >= MAX_BYTES,
            },
            () => (st.val.rec ? "Stop Recording" : "Record Review")
          ),
          () => (st.val.url && !st.val.activeFile ? button({ onclick: keepCurrent }, "Keep in OPFS") : ""),
          button({ onclick: () => purge(true) }, "Purge Temp")
        ),
        div(
          { style: subCard },
          () => {
            const liveAdd = st.val.rec ? live.val.bytes : 0;
            const totalUsed = (st.val.rec ? st.val.keptBytes : st.val.usedBytes) + liveAdd;
            const pct = Math.min(100, (totalUsed / MAX_BYTES) * 100);
            const barColor = pct >= 90 ? "#ef4444" : pct >= 75 ? "#f59e0b" : "#22c55e";
            const originFree = st.val.originQuota ? Math.max(0, st.val.originQuota - st.val.originUsage) : null;
            const lowOrigin = originFree !== null && originFree < SQLITE_HEADROOM;
            return div(
              div(
                { style: "display:flex;justify-content:space-between;gap:.5rem;font-size:.82rem;margin-bottom:.25rem" },
                span(strong("OPFS Review Quota: "), `${fmtBytes(totalUsed)} / ${fmtBytes(MAX_BYTES)} (${pct.toFixed(0)}%)`),
                span(st.val.originQuota ? `Origin OPFS: ${fmtBytes(st.val.originUsage)} / ${fmtBytes(st.val.originQuota)}` : st.val.opfsOk ? "Origin estimate unavailable" : "OPFS unavailable")
              ),
              div(
                { style: "height:8px;width:100%;background:var(--bd);border-radius:999px;overflow:hidden;margin-bottom:.35rem" },
                div({ style: `height:100%;width:${pct.toFixed(1)}%;background:${barColor};transition:width .2s ease` })
              ),
              small(
                { style: "display:block;opacity:.85" },
                `Kept: ${st.val.clips.length} clip${st.val.clips.length === 1 ? "" : "s"} (${fmtBytes(st.val.keptBytes)}) · Temp: ${fmtBytes(st.val.tempBytes)} · ${fmtBytes(SQLITE_HEADROOM)} origin headroom reserved for SQLite snapshot mirroring.`
              ),
              pct >= 100 || lowOrigin
                ? small({ style: "display:block;color:#ef4444;margin-top:.2rem" }, "Hard cap reached — purge kept clips before recording so SQLite snapshots in OPFS are never starved.")
                : ""
            );
          }
        ),
        div(
          { style: `${subCard};${row}` },
          label(
            { style: "display:flex;align-items:center;gap:.4rem;font-size:.85rem;cursor:pointer" },
            input({
              type: "checkbox",
              checked: () => st.val.optInStrength,
              onchange: (e) => setStrengthOptIn(e.target.checked),
            }),
            span("Allow quick form-review trigger from strength-log.js (opt-in)")
          ),
          button(
            {
              onclick: () => triggerQuickReview({ source: "kine-player", label: "Kine Player Quick Review" }),
              disabled: () => !st.val.rec && st.val.keptBytes >= MAX_BYTES,
            },
            () => (st.val.rec && st.val.source === "kine-player" ? "Stop kine-player Review" : "Trigger from kine-player.js")
          ),
          button(
            {
              onclick: () => triggerQuickReview({ source: "strength-log", label: "Strength Log Quick Review" }),
              disabled: () => !st.val.rec && (!st.val.optInStrength || st.val.keptBytes >= MAX_BYTES),
              title: () => (st.val.optInStrength ? "Start quick form-review for strength-log.js" : "Enable opt-in checkbox first"),
            },
            () => (st.val.rec && st.val.source === "strength-log" ? "Stop strength-log Review" : "Trigger from strength-log.js")
          )
        ),
        () =>
          st.val.url
            ? div(
                { style: `${row};margin-top:.55rem` },
                video({ src: st.val.url, controls: true, style: "max-width:260px;border-radius:6px" }),
                div(
                  { style: "display:flex;flex-direction:column;gap:.35rem" },
                  small(`${st.val.activeLabel || "Form Review"} · [${st.val.source}] · ${st.val.activeFile ? "Kept in OPFS" : st.val.opfsSaved ? "Temp in OPFS" : "Memory only (over cap)"}`),
                  div(
                    { style: row },
                    !st.val.activeFile ? button({ onclick: keepCurrent }, "Keep in OPFS") : "",
                    a(
                      {
                        href: st.val.url,
                        download: `${safeName(st.val.activeLabel || "kine-review")}.webm`,
                        onclick: () => { if (!st.val.activeFile && st.val.opfsSaved) st.val = { ...st.val, kept: 1 }; },
                      },
                      "Download Review"
                    )
                  )
                )
              )
            : small({ style: "display:block;margin-top:.5rem;opacity:.85" }, "Temporary WebM stored in OPFS and auto-purged on session end unless kept or downloaded."),
        () =>
          st.val.clips.length
            ? div(
                { style: subCard },
                div(
                  { style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;margin-bottom:.35rem" },
                  strong(`Kept OPFS Clips (${st.val.clips.length})`),
                  button({ onclick: purgeAllKept }, "Purge All Kept")
                ),
                ...st.val.clips.map((c) =>
                  div(
                    { style: `${row};justify-content:space-between;padding:.3rem 0;border-top:1px solid var(--bd)` },
                    span({ style: "font-size:.82rem" }, strong(c.label), ` · [${c.source}] · ${fmtBytes(c.bytes)}`),
                    div(
                      { style: row },
                      button({ onclick: () => playClip(c) }, "Play"),
                      button({ onclick: () => downloadClip(c) }, "Download"),
                      button({ onclick: () => deleteClip(c.file) }, "Delete")
                    )
                  )
                )
              )
            : ""
      )
    );

  const dispose = () => {
    disposed = true;
    stop();
    purge(false);
    urls.forEach((u) => { try { URL.revokeObjectURL(u); } catch {} });
    urls.clear();
    if (state && typeof state === "object" && state.kineReview === api) delete state.kineReview;
    cl.splice(0).forEach((f) => { try { f(); } catch {} });
  };

  return { ...api, view, dispose };
};
