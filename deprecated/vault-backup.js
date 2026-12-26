/**
 * @fileoverview Zero-import Zero-Cloud Pocket Backup, Media Bundler, Native SQLite Snapshot & Clinician Summary cartridge.
 * Dynamically discovers all SQLite domain tables via sqlite_master, supports optional OPFS media bundling (ZIP + manifest),
 * downloads native snap.sqlite binary snapshots via companion.js, restores tables in dependency order with idempotent
 * SQLite writes (INSERT OR IGNORE / ON CONFLICT + crypto.randomUUID()), emits per-table db:changed tags plus a single
 * backup:restored event, and exports read-only 30-90 day clinician/coach HTML/PDF summaries.
 */
export default ({ van, tags, db, native, assets, state, emit, on, toast }) => {
  const { article, div, button, input, select, option, label, b, small, span } = tags;

  const TABLE_TAGS = {
    cardio_profile: "cardio:prof",
    cardio_sessions: "cardio:log",
    cardio_steps: "cardio:steps",
    cardio_routes: "cardio:route",
    cardio_pbs: "cardio:pb",
    cardio_multi_pbs: "cardio:multi-pb",
    cardio_intervals: "cardio:intervals",
    cardio_readiness: "cardio:readiness",
    kineCfg: "kine:cfg",
    kine_cfg: "kine:cfg",
    sleep_prefs: "sleep:prefs",
    hrv_logs: "hrv:log",
    recovery_logs: "recovery:log",
    daily_load_ledger: "load:ledger",
    training_load_events: "load:events"
  };

  const PRIORITY_TABLES = ["cardio_profile", "kineCfg", "kine_cfg", "sleep_prefs"];
  const FALLBACK_TABLES = [
    "cardio_profile", "kineCfg", "sleep_prefs",
    "cardio_sessions", "cardio_steps", "cardio_routes", "cardio_pbs",
    "cardio_multi_pbs", "cardio_intervals", "cardio_readiness",
    "hrv_logs", "recovery_logs", "daily_load_ledger", "training_load_events"
  ];
  const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
  const MEDIA_COL_RE = /photo|img|image|pic|voice|audio|sound|media|asset|blob|attach|clip|file|hash/i;
  const SQLITE_MAGIC = [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00];

  const status = van.state("Ready to export, snapshot, or restore local SQLite data.");
  const mode = van.state("merge");
  const bundleMedia = van.state(true);
  const reportDays = van.state(30);
  const tableSummary = van.state("");

  const blobUrls = new Set();
  const timers = new Set();
  const controllers = new Set();
  const offs = [];
  let disposed = false;

  const later = (fn, ms) => {
    if (disposed) return;
    const id = setTimeout(() => { timers.delete(id); if (!disposed) fn(); }, ms);
    timers.add(id);
    return id;
  };

  const qid = (name) => `"${String(name).replace(/"/g, '""')}"`;

  const tagFor = (t) => {
    if (TABLE_TAGS[t]) return TABLE_TAGS[t];
    if (/^kine/i.test(t)) return `kine:${t.replace(/^kine_?/i, "").toLowerCase() || "data"}`;
    const idx = t.indexOf("_");
    return idx > 0 ? `${t.slice(0, idx)}:${t.slice(idx + 1)}` : `db:${t}`;
  };

  const orderTables = (names) => {
    const uniq = [...new Set(names.filter(n => SAFE_IDENT.test(n)))];
    const prio = (t) => {
      const i = PRIORITY_TABLES.indexOf(t);
      if (i >= 0) return i;
      if (/(?:_profile|_prefs|_cfg|Cfg)$/i.test(t)) return 50;
      return 100;
    };
    return uniq.sort((a, b) => (prio(a) - prio(b)) || a.localeCompare(b));
  };

  const discoverTables = async () => {
    let rows = [];
    try {
      rows = (await db.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY name"
      )) || [];
    } catch {
      try {
        rows = (await db.query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) || [];
      } catch {}
    }
    const found = rows.map(r => r?.name).filter(n => n && SAFE_IDENT.test(n) && !n.startsWith("_"));
    return orderTables(found.length ? found : FALLBACK_TABLES);
  };

  const refreshMeta = async () => {
    if (disposed) return;
    try {
      const tbls = await discoverTables();
      if (!disposed) tableSummary.val = `${tbls.length} SQLite tables discovered`;
    } catch {}
  };

  const archiveAndDownload = async (blob, name, { saveAsset = true } = {}) => {
    let h = "";
    if (saveAsset && assets?.put) {
      try { h = String((await assets.put(blob)) || ""); } catch {}
    }
    const url = URL.createObjectURL(blob);
    blobUrls.add(url);
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    a.click();
    later(() => { URL.revokeObjectURL(url); blobUrls.delete(url); }, 2000);
    return h;
  };

  const dl = async (txt, name, mime) => archiveAndDownload(new Blob([txt], { type: mime }), name);

  // --- Zero-import CRC32 & ZIP (STORE writer + STORE/DEFLATE reader) ---
  const CRC_TAB = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TAB[i] = c >>> 0;
  }
  const crc32 = (u8) => {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = CRC_TAB[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const encUtf8 = (s) => new TextEncoder().encode(String(s));
  const decUtf8 = (u8) => new TextDecoder().decode(u8);

  const buildZip = (entries) => {
    const locals = [];
    const centrals = [];
    let offset = 0;

    for (const e of entries) {
      const nameBytes = encUtf8(e.name);
      const data = e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data);
      const crc = crc32(data);
      const sz = data.byteLength;

      const lh = new ArrayBuffer(30 + nameBytes.length);
      const lv = new DataView(lh);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, sz, true);
      lv.setUint32(22, sz, true);
      lv.setUint16(26, nameBytes.length, true);
      new Uint8Array(lh, 30).set(nameBytes);

      const ch = new ArrayBuffer(46 + nameBytes.length);
      const cv = new DataView(ch);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, sz, true);
      cv.setUint32(24, sz, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      new Uint8Array(ch, 46).set(nameBytes);

      locals.push(new Uint8Array(lh), data);
      centrals.push(new Uint8Array(ch));
      offset += 30 + nameBytes.length + sz;
    }

    const cdSize = centrals.reduce((s, b) => s + b.byteLength, 0);
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);

    return new Blob([...locals, ...centrals, new Uint8Array(eocd)], { type: "application/zip" });
  };

  const inflateRaw = async (u8) => {
    if (typeof DecompressionStream !== "function") throw new Error("Deflate unsupported");
    const ds = new DecompressionStream("deflate-raw");
    const w = ds.writable.getWriter();
    w.write(u8); w.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  };

  const parseZip = async (buf) => {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    let eocdPos = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocdPos = i; break; }
    }
    if (eocdPos < 0) throw new Error("Invalid ZIP archive");
    const count = dv.getUint16(eocdPos + 10, true);
    let pos = dv.getUint32(eocdPos + 16, true);
    const out = new Map();

    for (let i = 0; i < count; i++) {
      if (dv.getUint32(pos, true) !== 0x02014b50) break;
      const method = dv.getUint16(pos + 10, true);
      const compSize = dv.getUint32(pos + 20, true);
      const nameLen = dv.getUint16(pos + 28, true);
      const extraLen = dv.getUint16(pos + 30, true);
      const cmtLen = dv.getUint16(pos + 32, true);
      const localOff = dv.getUint32(pos + 42, true);
      const name = decUtf8(u8.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + cmtLen;

      if (dv.getUint32(localOff, true) !== 0x04034b50) continue;
      const lNameLen = dv.getUint16(localOff + 26, true);
      const lExtraLen = dv.getUint16(localOff + 28, true);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const raw = u8.subarray(start, start + compSize);
      if (method === 0) out.set(name, raw);
      else if (method === 8) out.set(name, await inflateRaw(raw));
    }
    return out;
  };

  // --- OPFS / assets media helpers ---
  const sniffMime = (u8, fallback = "application/octet-stream") => {
    if (u8.length >= 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return "image/jpeg";
    if (u8.length >= 4 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return "image/png";
    if (u8.length >= 12 && decUtf8(u8.subarray(0, 4)) === "RIFF" && decUtf8(u8.subarray(8, 12)) === "WEBP") return "image/webp";
    if (u8.length >= 12 && decUtf8(u8.subarray(0, 4)) === "RIFF" && decUtf8(u8.subarray(8, 12)) === "WAVE") return "audio/wav";
    if (u8.length >= 4 && decUtf8(u8.subarray(0, 4)) === "OggS") return "audio/ogg";
    if (u8.length >= 4 && u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) return "audio/webm";
    if (u8.length >= 3 && (decUtf8(u8.subarray(0, 3)) === "ID3" || (u8[0] === 0xff && (u8[1] & 0xe0) === 0xe0))) return "audio/mpeg";
    if (u8.length >= 8 && decUtf8(u8.subarray(4, 8)) === "ftyp") return "audio/mp4";
    return fallback;
  };

  const extForMime = (mime) => ({
    "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
    "audio/webm": "webm", "audio/ogg": "ogg", "audio/wav": "wav", "audio/mpeg": "mp3",
    "audio/mp4": "m4a", "audio/aac": "aac", "video/webm": "webm"
  }[String(mime || "").split(";")[0].trim().toLowerCase()] || "bin");

  const normalizeAssetResult = async (res) => {
    if (!res) return null;
    if (res instanceof Blob) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      return { bytes, mime: res.type || sniffMime(bytes) };
    }
    if (res instanceof ArrayBuffer) {
      const bytes = new Uint8Array(res);
      return { bytes, mime: sniffMime(bytes) };
    }
    if (ArrayBuffer.isView(res)) {
      const bytes = new Uint8Array(res.buffer, res.byteOffset, res.byteLength);
      return { bytes, mime: sniffMime(bytes) };
    }
    if (res.blob instanceof Blob) {
      const bytes = new Uint8Array(await res.blob.arrayBuffer());
      return { bytes, mime: res.mime || res.type || res.blob.type || sniffMime(bytes) };
    }
    if (res.data) {
      const inner = await normalizeAssetResult(res.data);
      if (inner) return { bytes: inner.bytes, mime: res.mime || res.type || inner.mime };
    }
    return null;
  };

  const readOpfsFile = async (name) => {
    try {
      const root = await navigator.storage?.getDirectory?.();
      if (!root) return null;
      const clean = String(name).replace(/^(?:opfs|asset|blob):\/?\/?/, "");
      const dirs = [root];
      for (const sub of ["assets", "media", "blobs"]) {
        try { dirs.push(await root.getDirectoryHandle(sub)); } catch {}
      }
      for (const d of dirs) {
        try {
          const fh = await d.getFileHandle(clean);
          const f = await fh.getFile();
          const bytes = new Uint8Array(await f.arrayBuffer());
          return { bytes, mime: f.type || sniffMime(bytes) };
        } catch {}
      }
    } catch {}
    return null;
  };

  const fetchMediaBlob = async (key) => {
    const clean = String(key).replace(/^(?:opfs|asset|blob):\/?\/?/, "").trim();
    if (!clean) return null;
    if (assets?.get) {
      for (const candidate of clean === key ? [key] : [key, clean]) {
        try {
          const got = await normalizeAssetResult(await assets.get(candidate));
          if (got?.bytes?.byteLength) return got;
        } catch {}
      }
    }
    return readOpfsFile(clean);
  };

  const collectMediaRefs = async (tablesDump) => {
    const refs = new Map();
    const addRef = (raw, meta) => {
      if (typeof raw !== "string") return;
      const s = raw.trim();
      if (!s || s.length < 8 || s.length > 256 || /\s/.test(s) || /^https?:\/\//i.test(s) || /^data:/i.test(s)) return;
      const key = s.replace(/^(?:opfs|asset|blob):\/?\/?/, "");
      if (!refs.has(key)) refs.set(key, { key, raw: s, refs: [] });
      if (meta) refs.get(key).refs.push(meta);
    };

    const walkVal = (val, meta, isMediaCol) => {
      if (val == null) return;
      if (typeof val === "string") {
        const t = val.trim();
        if ((t.startsWith("[") || t.startsWith("{")) && t.length < 20000) {
          try { walkVal(JSON.parse(t), meta, isMediaCol); return; } catch {}
        }
        if (isMediaCol || /^(?:opfs|asset|blob):/i.test(t) || /^[a-f0-9]{40,64}$/i.test(t)) addRef(t, meta);
      } else if (Array.isArray(val)) {
        for (const item of val) walkVal(item, meta, isMediaCol);
      } else if (typeof val === "object") {
        for (const [k, v] of Object.entries(val)) walkVal(v, meta, isMediaCol || MEDIA_COL_RE.test(k));
      }
    };

    for (const [table, rows] of Object.entries(tablesDump)) {
      if (!Array.isArray(rows)) continue;
      for (const r of rows) {
        if (!r || typeof r !== "object") continue;
        const rowId = r.id ?? r.ts ?? null;
        for (const [col, val] of Object.entries(r)) {
          const isMediaCol = MEDIA_COL_RE.test(col) && !/^(?:id|uuid|row_hash|checksum)$/i.test(col);
          if (isMediaCol || (typeof val === "string" && /^(?:opfs|asset|blob):/i.test(val))) {
            walkVal(val, { table, col, rowId }, isMediaCol);
          }
        }
      }
    }

    if (typeof assets?.list === "function") {
      try {
        const listed = (await assets.list()) || [];
        for (const item of listed) {
          if (typeof item === "string") addRef(item, { source: "assets.list" });
          else if (item && typeof item === "object") {
            const k = item.hash || item.id || item.key || item.name;
            const m = String(item.mime || item.type || "");
            if (k && (!m || /^(?:image|audio|video)\//i.test(m))) {
              addRef(String(k), { source: "assets.list", mime: m, name: item.name });
            }
          }
        }
      } catch {}
    }

    return [...refs.values()];
  };

  // --- Profile / config default heuristic ---
  const isDefaultProf = (r) => {
    if (!r) return true;
    const prov = String(r.provenance ?? r.src ?? r.source ?? "").toLowerCase();
    if (/tanaka|default|boot|est/.test(prov)) return true;
    if (r.calibrated === 0 || r.calibrated === false) return true;
    return !r.ts && !r.updated_at;
  };

  // --- Export JSON or OPFS Media ZIP Bundle ---
  const expBackup = async () => {
    status.val = "Discovering SQLite tables...";
    const tables = await discoverTables();
    const dump = {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      tableOrder: tables,
      tables: {},
      mediaManifest: []
    };

    let rowCount = 0;
    for (const t of tables) {
      try {
        const rows = (await db.query(`SELECT * FROM ${qid(t)}`)) || [];
        dump.tables[t] = rows;
        rowCount += rows.length;
      } catch {}
    }

    const candidates = await collectMediaRefs(dump.tables);

    if (!bundleMedia.val) {
      dump.mediaManifest = candidates.map(c => ({ key: c.key, refs: c.refs, bundled: false }));
      const h = await dl(JSON.stringify(dump, null, 2), `pocket-backup-${Date.now()}.json`, "application/json");
      status.val = `JSON archive saved (${Object.keys(dump.tables).length} tables, ${rowCount} rows${h ? `, ${h.slice(0, 8)}` : ""}).`;
      toast("Exported full JSON backup", "Backup");
      return;
    }

    status.val = `Bundling OPFS media (${candidates.length} refs)...`;
    const zipEntries = [];
    const manifest = [];

    for (const c of candidates) {
      const resolved = await fetchMediaBlob(c.key);
      if (!resolved) continue;
      const mime = resolved.mime || "application/octet-stream";
      if (!/^(?:image|audio|video)\//i.test(mime) && !c.refs.some(x => x.table)) continue;
      const kind = mime.startsWith("image/") ? "photo" : mime.startsWith("audio/") ? "voice" : "media";
      const safeKey = c.key.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
      const path = `media/${safeKey}.${extForMime(mime)}`;
      zipEntries.push({ name: path, data: resolved.bytes });
      manifest.push({
        key: c.key,
        path,
        mime,
        kind,
        size: resolved.bytes.byteLength,
        refs: c.refs,
        bundled: true
      });
    }

    dump.mediaManifest = manifest;
    const backupJsonBytes = encUtf8(JSON.stringify(dump, null, 2));
    const manifestBytes = encUtf8(JSON.stringify({
      exportedAt: dump.exportedAt,
      count: manifest.length,
      items: manifest
    }, null, 2));

    const zipBlob = buildZip([
      { name: "backup.json", data: backupJsonBytes },
      { name: "media-manifest.json", data: manifestBytes },
      ...zipEntries
    ]);
    const h = await archiveAndDownload(zipBlob, `pocket-backup-${Date.now()}.zip`, { saveAsset: zipBlob.size < 25 * 1024 * 1024 });
    status.val = `ZIP bundle saved (${Object.keys(dump.tables).length} tables, ${rowCount} rows, ${manifest.length} media files${h ? `, ${h.slice(0, 8)}` : ""}).`;
    toast(`Exported backup + ${manifest.length} media`, "Backup");
  };

  // --- Export Cardio Sessions CSV ---
  const expCsv = async () => {
    let rows = [];
    try {
      rows = (await db.query("SELECT id,ts,mod,dur,dist,elev,avg_hr,max_hr,watts,cad,rpe,trimp,src FROM cardio_sessions ORDER BY ts DESC")) || [];
    } catch {}
    if (!rows.length) return toast("No sessions to export", "Backup");
    const cols = Object.keys(rows[0]);
    const csv = [cols.join(","), ...rows.map(r => cols.map(c => JSON.stringify(r[c] ?? "")).join(","))].join("\n");
    const h = await dl(csv, `cardio-sessions-${Date.now()}.csv`, "text/csv");
    status.val = `CSV exported (${rows.length} rows${h ? `, ${h.slice(0, 8)}` : ""}).`;
    toast("Exported CSV", "Backup");
  };

  // --- Native snap.sqlite binary export via companion.js ---
  const isSqliteBytes = (u8) => {
    if (!u8 || u8.byteLength < 16) return false;
    for (let i = 0; i < 16; i++) if (u8[i] !== SQLITE_MAGIC[i]) return false;
    return true;
  };

  const toBytes = async (val) => {
    if (!val) return null;
    if (val instanceof Blob) return new Uint8Array(await val.arrayBuffer());
    if (val instanceof ArrayBuffer) return new Uint8Array(val);
    if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
    if (typeof val === "string") {
      try {
        const b64 = val.replace(/^data:[^;]+;base64,/, "");
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      } catch { return null; }
    }
    if (val.bytes || val.data || val.blob) return toBytes(val.bytes || val.data || val.blob);
    return null;
  };

  const expSnapSqlite = async () => {
    status.val = "Requesting native snap.sqlite binary via companion.js...";
    let bytes = null;
    let source = "";

    const tryNative = async () => {
      const fns = [
        () => native?.snapSqlite?.(),
        () => native?.exportSqlite?.(),
        () => native?.downloadSnap?.(),
        () => native?.companion?.snapSqlite?.(),
        () => native?.companion?.exportSqlite?.(),
        () => native?.call?.("snap.sqlite"),
        () => native?.invoke?.("snap.sqlite"),
        () => native?.request?.("GET", "/snap.sqlite")
      ];
      for (const fn of fns) {
        try {
          const res = await fn();
          const u8 = await toBytes(res);
          if (isSqliteBytes(u8)) return u8;
        } catch {}
      }
      return null;
    };

    bytes = await tryNative();
    if (bytes) source = "native companion bridge";

    if (!bytes && typeof fetch === "function") {
      const bases = [...new Set([
        native?.companionUrl,
        native?.baseUrl,
        native?.url,
        state?.companionUrl,
        globalThis.__COMPANION_URL__,
        (typeof location !== "undefined" && /^https?:/.test(location.origin) ? location.origin : null)
      ].filter(Boolean).map(u => String(u).replace(/\/+$/, "")))];

      const paths = ["/snap.sqlite", "/api/snap.sqlite", "/companion/snap.sqlite"];
      outer: for (const base of bases) {
        for (const p of paths) {
          const ac = new AbortController();
          controllers.add(ac);
          const tid = later(() => ac.abort(), 5000);
          try {
            const res = await fetch(`${base}${p}`, { cache: "no-store", signal: ac.signal });
            if (res.ok) {
              const u8 = new Uint8Array(await res.arrayBuffer());
              if (isSqliteBytes(u8)) { bytes = u8; source = `companion.js (${p})`; break outer; }
            }
          } catch {} finally {
            clearTimeout(tid); timers.delete(tid); controllers.delete(ac);
          }
        }
      }
    }

    if (!bytes) {
      for (const fn of [() => db?.export?.(), () => db?.serialize?.()]) {
        try {
          const u8 = await toBytes(await fn());
          if (isSqliteBytes(u8)) { bytes = u8; source = "local SQLite engine"; break; }
        } catch {}
      }
    }

    if (!bytes) {
      const opfsSnap = await readOpfsFile("snap.sqlite");
      if (opfsSnap && isSqliteBytes(opfsSnap.bytes)) { bytes = opfsSnap.bytes; source = "OPFS snap.sqlite"; }
    }

    if (!bytes) {
      status.val = "Native snap.sqlite unavailable — connect companion.js or use JSON/ZIP backup.";
      toast("companion.js snap.sqlite unavailable", "Snapshot", { variant: "warning" });
      return;
    }

    const blob = new Blob([bytes], { type: "application/x-sqlite3" });
    const stamp = new Date().toISOString().slice(0, 10);
    await archiveAndDownload(blob, `snap-${stamp}.sqlite`, { saveAsset: false });
    const kb = (bytes.byteLength / 1024).toFixed(1);
    status.val = `Downloaded snap.sqlite (${kb} KB via ${source}).`;
    toast(`Exported snap.sqlite (${kb} KB)`, "Snapshot");
  };

  // --- Ordered Dependency Restore (JSON or ZIP) with Idempotent SQLite Writes ---
  const restore = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const buf = await f.arrayBuffer();
      const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
      const isZip = f.name.toLowerCase().endsWith(".zip") ||
        (head.length === 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04);

      let data = null;
      let mediaRestored = 0;

      if (isZip) {
        status.val = "Unpacking ZIP archive...";
        const files = await parseZip(buf);
        const backupBytes = files.get("backup.json") ||
          [...files.entries()].find(([k]) => k.endsWith(".json") && !k.endsWith("media-manifest.json"))?.[1];
        if (!backupBytes) throw new Error("Missing backup.json in ZIP");
        data = JSON.parse(decUtf8(backupBytes));

        let manifestItems = [];
        if (files.has("media-manifest.json")) {
          try { manifestItems = JSON.parse(decUtf8(files.get("media-manifest.json")))?.items || []; } catch {}
        }
        if (!manifestItems.length && Array.isArray(data?.mediaManifest)) manifestItems = data.mediaManifest;

        const handledPaths = new Set();
        for (const item of manifestItems) {
          if (!item?.path || !files.has(item.path)) continue;
          handledPaths.add(item.path);
          const mBytes = files.get(item.path);
          const mime = item.mime || sniffMime(mBytes);
          if (assets?.put) {
            try {
              await assets.put(new Blob([mBytes], { type: mime }), { id: item.key, hash: item.key, type: mime });
              mediaRestored++;
            } catch {}
          }
        }
        for (const [path, mBytes] of files.entries()) {
          if (!path.startsWith("media/") || handledPaths.has(path)) continue;
          if (assets?.put) {
            try {
              await assets.put(new Blob([mBytes], { type: sniffMime(mBytes) }));
              mediaRestored++;
            } catch {}
          }
        }
      } else {
        data = JSON.parse(decUtf8(new Uint8Array(buf)));
      }

      if (!data?.tables || typeof data.tables !== "object") throw new Error("Missing tables object");

      const m = mode.val;
      const ordered = orderTables(Object.keys(data.tables));
      let applied = 0;
      let skipped = 0;
      const restoredTables = [];
      const restoredTags = [];

      for (const t of ordered) {
        const rows = data.tables[t];
        if (!Array.isArray(rows) || !rows.length) continue;

        let info = [];
        try { info = (await db.query(`PRAGMA table_info(${qid(t)})`)) || []; } catch {}
        if (!info.length) continue;

        const validCols = new Set(info.map(c => c.name));
        const pkCols = info.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name);
        const keyOf = (r) => pkCols.length ? pkCols.map(k => String(r[k] ?? "")).join("\0") : null;
        const isConfigTable = PRIORITY_TABLES.includes(t);

        const existing = new Map();
        if (m !== "replace" && pkCols.length) {
          try {
            for (const ex of (await db.query(`SELECT * FROM ${qid(t)}`)) || []) existing.set(keyOf(ex), ex);
          } catch {}
        }

        const stmts = [];
        for (const rawRow of rows) {
          if (!rawRow || typeof rawRow !== "object") continue;
          const r = { ...rawRow };
          if (pkCols.length === 1 && pkCols[0] === "id" && (r.id == null || r.id === "")) {
            r.id = crypto.randomUUID();
          }

          const ks = Object.keys(r).filter(k => validCols.has(k));
          if (!ks.length) continue;

          const k = keyOf(r);
          const prev = k != null ? existing.get(k) : null;
          let upsert = m === "replace";

          if (m === "fill") {
            if (isConfigTable && prev && isDefaultProf(prev) && !isDefaultProf(r)) {
              upsert = true;
            } else if (prev) {
              skipped++;
              continue;
            } else {
              upsert = false;
            }
          } else if (m === "merge") {
            if (prev) {
              const incTs = +(r.ts ?? r.updated_at ?? 0);
              const prevTs = +(prev.ts ?? prev.updated_at ?? 0);
              const incPrio = +(r.prio ?? r.hrv_prio ?? 0);
              const prevPrio = +(prev.prio ?? prev.hrv_prio ?? 0);
              const shouldReplace = isConfigTable
                ? (isDefaultProf(prev) || incTs >= prevTs)
                : (incPrio > prevPrio || (incTs > 0 && incTs > prevTs));
              if (!shouldReplace) { skipped++; continue; }
              upsert = true;
            } else {
              upsert = false;
            }
          }

          const colsSql = ks.map(qid).join(",");
          const valsSql = ks.map(() => "?").join(",");
          const hasAllPks = pkCols.length > 0 && pkCols.every(pk => ks.includes(pk));
          const nonPkCols = ks.filter(c => !pkCols.includes(c));

          let sql;
          if (upsert && hasAllPks && nonPkCols.length > 0) {
            const pkSql = pkCols.map(qid).join(",");
            const updSql = nonPkCols.map(c => `${qid(c)}=excluded.${qid(c)}`).join(",");
            sql = `INSERT INTO ${qid(t)}(${colsSql}) VALUES(${valsSql}) ON CONFLICT(${pkSql}) DO UPDATE SET ${updSql}`;
          } else {
            sql = `INSERT OR IGNORE INTO ${qid(t)}(${colsSql}) VALUES(${valsSql})`;
          }
          stmts.push([sql, ks.map(c => r[c])]);
        }

        if (stmts.length) {
          const tag = tagFor(t);
          try {
            if (typeof db.batch === "function") {
              await db.batch(stmts, tag);
            } else {
              for (const [sql, params] of stmts) await db.run(sql, params);
              emit?.("db:changed", tag);
            }
            applied += stmts.length;
            restoredTables.push(t);
            restoredTags.push(tag);
          } catch {}
        }
      }

      emit?.("backup:restored", {
        tables: restoredTables,
        tags: restoredTags,
        applied,
        skipped,
        mediaRestored,
        mode: m,
        restoredAt: new Date().toISOString()
      });

      status.val = `Restored ${applied} rows across ${restoredTables.length} tables` +
        `${mediaRestored ? `, ${mediaRestored} media files` : ""}` +
        `${skipped ? ` (${skipped} kept local)` : ""}.`;
      toast(`Restored ${applied} rows (${restoredTables.length} tables)`, "Restore");
      refreshMeta();
    } catch {
      toast("Invalid backup JSON/ZIP", "Restore", { variant: "warning" });
    }
    e.target.value = "";
  };

  // --- Clinician / Coach Read-Only HTML / PDF Summary (30-90 days) ---
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  }[c]));

  const normTs = (r) => {
    const raw = r?.ts ?? r?.date ?? r?.day ?? r?.start_ts ?? r?.logged_at ?? r?.created_at ?? r?.updated_at;
    if (raw == null || raw === "") return 0;
    if (typeof raw === "number") return raw > 1e12 ? raw : raw > 1e9 ? raw * 1000 : 0;
    if (/^\d{10,13}$/.test(String(raw))) {
      const n = Number(raw);
      return n > 1e12 ? n : n * 1000;
    }
    const p = Date.parse(String(raw));
    return Number.isFinite(p) ? p : 0;
  };

  const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
  const avg = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  const fmt = (n, d = 1) => (n == null || !Number.isFinite(n)) ? "—" : n.toFixed(d);

  const svgBarChart = (points, { color = "#2563eb", unit = "", height = 110 } = {}) => {
    if (!points.length) return `<div class="empty">No data recorded in this period.</div>`;
    const w = 640, pad = 20, maxV = Math.max(1, ...points.map(p => p.v));
    const bw = Math.max(3, Math.floor((w - pad * 2) / points.length) - 2);
    const step = (w - pad * 2) / points.length;
    const bars = points.map((p, i) => {
      const h = Math.max(2, Math.round((p.v / maxV) * (height - 28)));
      const x = (pad + i * step).toFixed(1);
      const y = (height - 18 - h).toFixed(1);
      return `<rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="2" fill="${color}" opacity="0.88"><title>${esc(p.d)}: ${fmt(p.v, 1)} ${esc(unit)}</title></rect>`;
    }).join("");
    return `<svg viewBox="0 0 ${w} ${height}" width="100%" height="${height}" role="img" aria-label="Bar chart">` +
      `<line x1="${pad}" y1="${height - 18}" x2="${w - pad}" y2="${height - 18}" stroke="#cbd5e1" stroke-width="1"/>` +
      bars +
      `<text x="${pad}" y="12" font-size="10" fill="#64748b">Max: ${fmt(maxV, 1)} ${esc(unit)}</text>` +
      `<text x="${pad}" y="${height - 4}" font-size="10" fill="#64748b">${esc(points[0].d)}</text>` +
      `<text x="${w - pad}" y="${height - 4}" font-size="10" fill="#64748b" text-anchor="end">${esc(points[points.length - 1].d)}</text>` +
      `</svg>`;
  };

  const svgLineChart = (points, { color = "#0f766e", avgColor = "#f59e0b", unit = "", height = 115 } = {}) => {
    if (!points.length) return `<div class="empty">No data recorded in this period.</div>`;
    const w = 640, pad = 22;
    const vals = points.map(p => p.v);
    const minV = Math.min(...vals), maxV = Math.max(...vals);
    const span = Math.max(1, maxV - minV);
    const xy = (v, i) => {
      const x = points.length === 1 ? w / 2 : pad + (i / (points.length - 1)) * (w - pad * 2);
      const y = height - 20 - ((v - minV) / span) * (height - 36);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    };
    const poly = points.map((p, i) => xy(p.v, i)).join(" ");
    const ma7 = points.map((_, i) => {
      const slice = points.slice(Math.max(0, i - 6), i + 1).map(x => x.v);
      return xy(avg(slice), i);
    }).join(" ");
    const dots = points.map((p, i) => {
      const [cx, cy] = xy(p.v, i).split(",");
      return `<circle cx="${cx}" cy="${cy}" r="2.5" fill="${color}"><title>${esc(p.d)}: ${fmt(p.v, 1)} ${esc(unit)}</title></circle>`;
    }).join("");
    return `<svg viewBox="0 0 ${w} ${height}" width="100%" height="${height}" role="img" aria-label="Trend line chart">` +
      `<line x1="${pad}" y1="${height - 20}" x2="${w - pad}" y2="${height - 20}" stroke="#cbd5e1" stroke-width="1"/>` +
      `<polyline fill="none" stroke="${color}" stroke-width="1.8" points="${poly}"/>` +
      `<polyline fill="none" stroke="${avgColor}" stroke-width="2" stroke-dasharray="4 3" points="${ma7}"/>` +
      dots +
      `<text x="${pad}" y="12" font-size="10" fill="#64748b">Range: ${fmt(minV, 1)}–${fmt(maxV, 1)} ${esc(unit)} (dashed = 7d avg)</text>` +
      `<text x="${pad}" y="${height - 4}" font-size="10" fill="#64748b">${esc(points[0].d)}</text>` +
      `<text x="${w - pad}" y="${height - 4}" font-size="10" fill="#64748b" text-anchor="end">${esc(points[points.length - 1].d)}</text>` +
      `</svg>`;
  };

  const buildClinicianHtml = async (days) => {
    const now = Date.now();
    const cutoff = now - days * 86400000;
    const tables = await discoverTables();

    const readRows = async (name) => {
      if (!tables.includes(name)) return [];
      try { return (await db.query(`SELECT * FROM ${qid(name)}`)) || []; } catch { return []; }
    };

    const profileRows = await readRows("cardio_profile");
    const prof = profileRows[0] || {};

    // 1. Sleep diary aggregation across sleep_* tables (excluding sleep_prefs)
    const sleepTables = tables.filter(t => /^sleep_/i.test(t) && t !== "sleep_prefs");
    const sleepByDay = new Map();
    for (const st of sleepTables) {
      for (const r of await readRows(st)) {
        const ts = normTs(r);
        if (!ts || ts < cutoff) continue;
        const d = dayKey(ts);
        let hrs = Number(r.hours ?? r.duration_h ?? r.sleep_h ?? NaN);
        if (!Number.isFinite(hrs)) {
          const mins = Number(r.duration_min ?? r.total_min ?? r.asleep_min ?? r.dur_min ?? NaN);
          if (Number.isFinite(mins)) hrs = mins / 60;
          else {
            const rawDur = Number(r.dur ?? r.duration ?? NaN);
            if (Number.isFinite(rawDur)) hrs = rawDur > 720 ? rawDur / 3600 : rawDur > 24 ? rawDur / 60 : rawDur;
          }
        }
        const eff = Number(r.efficiency ?? r.eff ?? NaN);
        const qual = Number(r.quality ?? r.score ?? r.rating ?? NaN);
        const note = r.notes ?? r.note ?? r.comment ?? "";
        const prev = sleepByDay.get(d);
        if (!prev || (Number.isFinite(hrs) && !Number.isFinite(prev.hrs))) {
          sleepByDay.set(d, {
            d,
            hrs: Number.isFinite(hrs) ? hrs : null,
            eff: Number.isFinite(eff) ? eff : null,
            qual: Number.isFinite(qual) ? qual : null,
            note: String(note || "").slice(0, 120)
          });
        }
      }
    }
    const sleepList = [...sleepByDay.values()].sort((a, b) => a.d.localeCompare(b.d));

    // 2. HRV & Recovery trend across hrv_logs, recovery_logs, cardio_readiness
    const hrvByDay = new Map();
    for (const ht of ["hrv_logs", "recovery_logs", "cardio_readiness"]) {
      for (const r of await readRows(ht)) {
        const ts = normTs(r);
        if (!ts || ts < cutoff) continue;
        const d = dayKey(ts);
        const hrv = Number(r.rmssd ?? r.hrv ?? r.hrv_ms ?? r.sdnn ?? r.val ?? NaN);
        const rhr = Number(r.rhr ?? r.resting_hr ?? r.hr ?? NaN);
        const rec = Number(r.readiness ?? r.recovery ?? r.score ?? NaN);
        const cur = hrvByDay.get(d) || { d, hrv: null, rhr: null, rec: null };
        if (cur.hrv == null && Number.isFinite(hrv) && hrv > 0) cur.hrv = hrv;
        if (cur.rhr == null && Number.isFinite(rhr) && rhr > 0) cur.rhr = rhr;
        if (cur.rec == null && Number.isFinite(rec)) cur.rec = rec;
        hrvByDay.set(d, cur);
      }
    }
    const hrvList = [...hrvByDay.values()].sort((a, b) => a.d.localeCompare(b.d));

    // 3. Training Load across daily_load_ledger, training_load_events, cardio_sessions, str_*
    const loadByDay = new Map();
    const ensureDay = (d) => {
      if (!loadByDay.has(d)) loadByDay.set(d, { d, load: 0, durMin: 0, sessions: 0, mods: new Set() });
      return loadByDay.get(d);
    };

    const ledgerRows = (await readRows("daily_load_ledger")).filter(r => normTs(r) >= cutoff);
    for (const r of ledgerRows) {
      const d = dayKey(normTs(r));
      const e = ensureDay(d);
      const val = Number(r.load ?? r.total_load ?? r.trimp ?? r.tss ?? r.au ?? r.daily_load ?? 0);
      if (Number.isFinite(val)) e.load = Math.max(e.load, val);
    }

    const loadEventRows = (await readRows("training_load_events")).filter(r => normTs(r) >= cutoff);
    for (const r of loadEventRows) {
      const d = dayKey(normTs(r));
      const e = ensureDay(d);
      const val = Number(r.load ?? r.trimp ?? r.tss ?? r.au ?? r.srpe_load ?? 0);
      if (Number.isFinite(val) && !ledgerRows.length) e.load += val;
      e.sessions += 1;
      if (r.mod || r.modality || r.type || r.domain) e.mods.add(String(r.mod || r.modality || r.type || r.domain));
    }

    const cardioRows = (await readRows("cardio_sessions")).filter(r => normTs(r) >= cutoff);
    for (const r of cardioRows) {
      const d = dayKey(normTs(r));
      const e = ensureDay(d);
      const dur = Number(r.dur ?? r.duration ?? 0);
      const mins = dur > 600 ? dur / 60 : dur;
      if (Number.isFinite(mins)) e.durMin += mins;
      const trimp = Number(r.trimp ?? r.load ?? (Number.isFinite(mins) && r.rpe ? mins * Number(r.rpe) : 0));
      if (!ledgerRows.length && !loadEventRows.length && Number.isFinite(trimp)) e.load += trimp;
      if (!loadEventRows.length) e.sessions += 1;
      e.mods.add(String(r.mod || "cardio"));
    }

    const strTables = tables.filter(t => /^str_(?:sessions|workouts|logs)/i.test(t));
    for (const st of strTables) {
      for (const r of await readRows(st)) {
        const ts = normTs(r);
        if (!ts || ts < cutoff) continue;
        const e = ensureDay(dayKey(ts));
        const dur = Number(r.dur ?? r.duration ?? r.dur_min ?? 0);
        if (Number.isFinite(dur) && dur > 0) e.durMin += dur > 600 ? dur / 60 : dur;
        const sLoad = Number(r.load ?? r.srpe_load ?? (r.rpe && dur ? (dur > 600 ? dur / 60 : dur) * Number(r.rpe) : 0));
        if (!ledgerRows.length && !loadEventRows.length && Number.isFinite(sLoad)) e.load += sLoad;
        if (!loadEventRows.length) e.sessions += 1;
        e.mods.add("strength");
      }
    }
    const loadList = [...loadByDay.values()].sort((a, b) => a.d.localeCompare(b.d));

    // KPI summaries
    const sleepHrs = sleepList.map(x => x.hrs).filter(x => x != null);
    const sleepEffs = sleepList.map(x => x.eff).filter(x => x != null);
    const sleepQuals = sleepList.map(x => x.qual).filter(x => x != null);

    const hrvVals = hrvList.map(x => x.hrv).filter(x => x != null);
    const rhrVals = hrvList.map(x => x.rhr).filter(x => x != null);
    const hrv7 = hrvList.slice(-7).map(x => x.hrv).filter(x => x != null);
    const hrvAvg = avg(hrvVals);
    const hrv7Avg = avg(hrv7);
    const hrvDelta = (hrvAvg != null && hrv7Avg != null) ? (hrv7Avg - hrvAvg) : null;

    const totalLoad = loadList.reduce((s, x) => s + x.load, 0);
    const totalSessions = loadList.reduce((s, x) => s + x.sessions, 0);
    const totalMins = loadList.reduce((s, x) => s + x.durMin, 0);
    const acute7 = loadList.filter(x => Date.parse(x.d) >= now - 7 * 86400000).reduce((s, x) => s + x.load, 0) / 7;
    const chronic28 = loadList.filter(x => Date.parse(x.d) >= now - 28 * 86400000).reduce((s, x) => s + x.load, 0) / 28;
    const acwr = chronic28 > 0 ? acute7 / chronic28 : null;

    const startStr = dayKey(cutoff);
    const endStr = dayKey(now);

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Clinician &amp; Coach Summary (${days}d: ${startStr} to ${endStr})</title>
<style>
  @page { margin: 14mm; size: auto; }
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; color: #0f172a; background: #f8fafc; margin: 0; padding: 20px; line-height: 1.45; }
  .sheet { max-width: 860px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 24px 28px; }
  header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 18px; gap: 12px; flex-wrap: wrap; }
  h1 { margin: 0; font-size: 1.35rem; }
  h2 { font-size: 1.05rem; margin: 20px 0 8px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; color: #1e293b; }
  .meta { font-size: .82rem; color: #475569; }
  .badge { display: inline-block; background: #e2e8f0; color: #334155; font-size: .72rem; font-weight: 600; padding: 2px 8px; border-radius: 999px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 12px 0; }
  .kpi { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; background: #f8fafc; }
  .kpi small { display: block; color: #64748b; font-size: .75rem; }
  .kpi strong { font-size: 1.15rem; color: #0f172a; }
  .card { break-inside: avoid; page-break-inside: avoid; margin-bottom: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: .82rem; margin-top: 8px; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #e2e8f0; }
  th { background: #f1f5f9; color: #334155; font-weight: 600; }
  .empty { color: #64748b; font-size: .85rem; padding: 10px 0; font-style: italic; }
  .toolbar { display: flex; justify-content: flex-end; gap: 8px; margin-bottom: 12px; }
  .btn { background: #0f172a; color: #fff; border: 0; padding: 7px 14px; border-radius: 6px; cursor: pointer; font-size: .85rem; }
  footer { margin-top: 22px; padding-top: 10px; border-top: 1px solid #e2e8f0; font-size: .75rem; color: #64748b; }
  @media print {
    body { background: #fff; padding: 0; }
    .sheet { border: 0; padding: 0; max-width: none; }
    .no-print { display: none !important; }
  }
</style>
</head>
<body>
<div class="sheet">
  <div class="toolbar no-print">
    <button class="btn" onclick="window.print()">Print / Save as PDF</button>
  </div>
  <header>
    <div>
      <h1>Clinician &amp; Coach Health Summary</h1>
      <div class="meta">Reporting Window: <strong>${esc(startStr)}</strong> to <strong>${esc(endStr)}</strong> (${days} days)</div>
      ${prof.max_hr || prof.rest_hr ? `<div class="meta">Calibrated Profile: Max HR ${esc(prof.max_hr ?? "—")} bpm &middot; Resting HR ${esc(prof.rest_hr ?? prof.rhr ?? "—")} bpm</div>` : ""}
    </div>
    <div style="text-align:right">
      <span class="badge">READ-ONLY LOCAL EXPORT</span>
      <div class="meta" style="margin-top:4px">Generated ${esc(new Date().toLocaleString())}</div>
    </div>
  </header>

  <section class="card">
    <h2>1. Sleep Diary (${sleepList.length} nights logged)</h2>
    <div class="kpis">
      <div class="kpi"><small>Mean Duration</small><strong>${fmt(avg(sleepHrs), 2)} h</strong></div>
      <div class="kpi"><small>Min / Max Duration</small><strong>${sleepHrs.length ? `${fmt(Math.min(...sleepHrs), 1)}–${fmt(Math.max(...sleepHrs), 1)} h` : "—"}</strong></div>
      <div class="kpi"><small>Mean Efficiency</small><strong>${sleepEffs.length ? `${fmt(avg(sleepEffs), 0)}%` : "—"}</strong></div>
      <div class="kpi"><small>Mean Quality / Score</small><strong>${fmt(avg(sleepQuals), 1)}</strong></div>
    </div>
    ${svgBarChart(sleepList.filter(x => x.hrs != null).map(x => ({ d: x.d, v: x.hrs })), { color: "#4f46e5", unit: "h" })}
    ${sleepList.length ? `<table><thead><tr><th>Date</th><th>Duration (h)</th><th>Efficiency</th><th>Quality</th><th>Notes</th></tr></thead><tbody>` +
      sleepList.slice(-21).reverse().map(x => `<tr><td>${esc(x.d)}</td><td>${fmt(x.hrs, 2)}</td><td>${x.eff != null ? `${fmt(x.eff, 0)}%` : "—"}</td><td>${fmt(x.qual, 1)}</td><td>${esc(x.note)}</td></tr>`).join("") +
      `</tbody></table>` : ""}
  </section>

  <section class="card">
    <h2>2. HRV &amp; Autonomic Recovery Trend (${hrvList.length} readings)</h2>
    <div class="kpis">
      <div class="kpi"><small>Window Mean HRV</small><strong>${fmt(hrvAvg, 1)} ms</strong></div>
      <div class="kpi"><small>7-Day Mean HRV</small><strong>${fmt(hrv7Avg, 1)} ms</strong></div>
      <div class="kpi"><small>7d vs Baseline</small><strong>${hrvDelta == null ? "—" : `${hrvDelta >= 0 ? "+" : ""}${fmt(hrvDelta, 1)} ms`}</strong></div>
      <div class="kpi"><small>Mean Resting HR</small><strong>${rhrVals.length ? `${fmt(avg(rhrVals), 0)} bpm` : "—"}</strong></div>
    </div>
    ${svgLineChart(hrvList.filter(x => x.hrv != null).map(x => ({ d: x.d, v: x.hrv })), { color: "#0f766e", unit: "ms" })}
    ${hrvList.length ? `<table><thead><tr><th>Date</th><th>HRV (ms)</th><th>Resting HR (bpm)</th><th>Recovery / Readiness</th></tr></thead><tbody>` +
      hrvList.slice(-21).reverse().map(x => `<tr><td>${esc(x.d)}</td><td>${fmt(x.hrv, 1)}</td><td>${fmt(x.rhr, 0)}</td><td>${fmt(x.rec, 1)}</td></tr>`).join("") +
      `</tbody></table>` : ""}
  </section>

  <section class="card">
    <h2>3. Training Load &amp; Workload Ratio (${loadList.length} active days)</h2>
    <div class="kpis">
      <div class="kpi"><small>Total Load (TRIMP/AU)</small><strong>${fmt(totalLoad, 0)}</strong></div>
      <div class="kpi"><small>Sessions / Duration</small><strong>${totalSessions} &middot; ${fmt(totalMins / 60, 1)} h</strong></div>
      <div class="kpi"><small>Acute (7d) / Chronic (28d)</small><strong>${fmt(acute7, 1)} / ${fmt(chronic28, 1)}</strong></div>
      <div class="kpi"><small>ACWR (7d:28d)</small><strong>${fmt(acwr, 2)}</strong></div>
    </div>
    ${svgBarChart(loadList.map(x => ({ d: x.d, v: x.load })), { color: "#ea580c", unit: "AU" })}
    ${loadList.length ? `<table><thead><tr><th>Date</th><th>Daily Load</th><th>Sessions</th><th>Duration (min)</th><th>Modalities</th></tr></thead><tbody>` +
      loadList.slice(-21).reverse().map(x => `<tr><td>${esc(x.d)}</td><td>${fmt(x.load, 1)}</td><td>${x.sessions}</td><td>${fmt(x.durMin, 0)}</td><td>${esc([...x.mods].join(", "))}</td></tr>`).join("") +
      `</tbody></table>` : ""}
  </section>

  <footer>
    Generated locally by Zero-Cloud Pocket (no cloud transmission). Read-only summary intended for clinician or coach review; tables show up to the most recent 21 logged entries per domain while charts and KPIs reflect the full ${days}-day window.
  </footer>
</div>
</body>
</html>`;
  };

  const expSummaryHtml = async () => {
    const days = Number(reportDays.val) || 30;
    status.val = `Generating ${days}-day clinician/coach summary...`;
    const html = await buildClinicianHtml(days);
    const stamp = new Date().toISOString().slice(0, 10);
    const h = await dl(html, `clinician-summary-${days}d-${stamp}.html`, "text/html");
    status.val = `Clinician summary HTML exported (${days}d${h ? `, ${h.slice(0, 8)}` : ""}).`;
    toast(`Exported ${days}d HTML summary`, "Summary");
  };

  const expSummaryPdf = async () => {
    const days = Number(reportDays.val) || 30;
    status.val = `Preparing ${days}-day print/PDF summary...`;
    const html = await buildClinicianHtml(days);
    const w = window.open("", "_blank", "noopener,noreferrer");
    if (w) {
      w.document.open();
      w.document.write(html);
      w.document.close();
      later(() => { try { w.focus(); w.print(); } catch {} }, 250);
      status.val = `Opened ${days}-day clinician summary print dialog (Save as PDF).`;
      toast("Print dialog opened for PDF export", "Summary");
    } else {
      const stamp = new Date().toISOString().slice(0, 10);
      await dl(html, `clinician-summary-${days}d-${stamp}.html`, "text/html");
      status.val = `Popup blocked — downloaded print-ready HTML (${days}d); open and press Print > Save as PDF.`;
      toast("Downloaded print-ready HTML", "Summary");
    }
  };

  let refreshTid = null;
  if (typeof on === "function") {
    const off = on("db:changed", () => {
      if (refreshTid) { clearTimeout(refreshTid); timers.delete(refreshTid); }
      refreshTid = later(refreshMeta, 300);
    });
    if (typeof off === "function") offs.push(off);
  }
  refreshMeta();

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.5rem" },
    div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
      b("Backup, Snapshot & Clinician Export"),
      small({ style: "opacity:.75" }, tableSummary)),
    div({ style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center" },
      button({ type: "button", style: "background:var(--ac);color:#fff", onclick: expBackup },
        () => bundleMedia.val ? "Export All + Media (.zip)" : "Export All Tables (.json)"),
      button({ type: "button", onclick: expSnapSqlite }, "Download snap.sqlite"),
      button({ type: "button", onclick: expCsv }, "Cardio Sessions (CSV)"),
      label({ style: "display:inline-flex;align-items:center;gap:.25rem;font-size:.82rem;cursor:pointer" },
        input({
          type: "checkbox",
          checked: () => bundleMedia.val,
          onchange: e => { bundleMedia.val = !!e.target.checked; }
        }),
        span("Bundle OPFS media (photos & voice)"))),
    div({ style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center" },
      select({ value: () => mode.val, onchange: e => { mode.val = e.target.value; } },
        option({ value: "merge", selected: () => mode.val === "merge" }, "Restore: Smart Merge"),
        option({ value: "replace", selected: () => mode.val === "replace" }, "Restore: Overwrite Conflicts"),
        option({ value: "fill", selected: () => mode.val === "fill" }, "Restore: Fill Missing Only")),
      input({ type: "file", accept: ".json,.zip,application/json,application/zip", onchange: restore })),
    div({ style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center;border-top:1px solid var(--bd);padding-top:.45rem" },
      small({ style: "font-weight:600" }, "Clinician / Coach Summary:"),
      select({ value: () => String(reportDays.val), onchange: e => { reportDays.val = Number(e.target.value) || 30; } },
        option({ value: "30", selected: () => reportDays.val === 30 }, "Last 30 days"),
        option({ value: "60", selected: () => reportDays.val === 60 }, "Last 60 days"),
        option({ value: "90", selected: () => reportDays.val === 90 }, "Last 90 days")),
      button({ type: "button", onclick: expSummaryHtml }, "Export HTML"),
      button({ type: "button", onclick: expSummaryPdf }, "Print / Save PDF")),
    small(status));

  const dispose = () => {
    disposed = true;
    for (const off of offs) { try { off(); } catch {} }
    offs.length = 0;
    for (const id of timers) clearTimeout(id);
    timers.clear();
    for (const ac of controllers) { try { ac.abort(); } catch {} }
    controllers.clear();
    for (const url of blobUrls) { try { URL.revokeObjectURL(url); } catch {} }
    blobUrls.clear();
  };

  return { id: "cardio-backup", view, dispose };
};
