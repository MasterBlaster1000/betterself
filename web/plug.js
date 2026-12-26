/**
 * @fileoverview Recursive module discovery engine, manifest/tier pack manager
 * (`core`, `opt-in:pro-lab`, `opt-in:studio`, `opt-in:social`), lazy sheet loader
 * (e.g. `cardio-map.js`, `strength-plates.js`), and runtime hot-plugging lifecycle
 * for `./kernel/` and `./features/` cartridges.
 */

const CARTRIDGE_ID = "plug";
const PACKS_LS_KEY = "zcp:enabled_packs";
const LEARNED_LS_KEY = "zcp:learned_manifest";
const SELF_URL = (() => { try { return new URL(import.meta.url).href; } catch { return ""; } })();
const ACTIVE_RUNTIMES = new WeakMap();

const BASE_TIERS = {
  "core": {
    id: "core",
    slug: "core",
    label: "Core",
    description: "Essential kernel and core workout cartridges",
    defaultEnabled: true,
    locked: true
  },
  "opt-in:pro-lab": {
    id: "opt-in:pro-lab",
    slug: "pro-lab",
    label: "Pro Lab",
    description: "Advanced biometrics, telemetry, and performance lab tools",
    defaultEnabled: false,
    locked: false
  },
  "opt-in:studio": {
    id: "opt-in:studio",
    slug: "studio",
    label: "Studio",
    description: "Program builder, custom routines, and studio tools",
    defaultEnabled: false,
    locked: false
  },
  "opt-in:social": {
    id: "opt-in:social",
    slug: "social",
    label: "Social",
    description: "Mesh crew, challenges, leaderboards, and social sharing",
    defaultEnabled: false,
    locked: false
  }
};

const BUILTIN_MODULES = {
  "cardio-map": {
    tier: "core",
    lazy: true,
    sheet: true,
    triggers: ["cardio-map", "cardio-map:open", "cardio:map", "map:open", "route:map", "gps:map"]
  },
  "strength-plates": {
    tier: "core",
    lazy: true,
    sheet: true,
    triggers: ["strength-plates", "strength-plates:open", "strength:plates", "plates:open", "plate-calc:open", "barbell:plates"]
  }
};

const GENERIC_SHEET_EVENTS = ["sheet:open", "sheet:show", "sheet:toggle", "ui:sheet", "navigate:sheet"];
const PWA_IGNORE_KEYS = new Set([
  "name", "short_name", "icons", "start_url", "display", "theme_color",
  "background_color", "orientation", "scope", "description", "lang", "dir", "screenshots", "shortcuts"
]);

const uid = () => (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
  ? crypto.randomUUID()
  : `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

const valOf = (s) => (s && typeof s === "object" && "val" in s ? s.val : s);

const normSlug = (raw) => {
  if (!raw) return "";
  const clean = String(raw).split(/[?#]/)[0].replace(/\/+$/, "");
  const base = decodeURIComponent(clean.split("/").pop() || "");
  return base.replace(/\.m?js$/i, "").trim().toLowerCase();
};

const normTier = (raw) => {
  if (!raw) return "core";
  const s = String(raw).trim().toLowerCase();
  if (!s || s === "core" || s === "kernel") return "core";
  if (s === "pro-lab" || s === "pro_lab" || s === "prolab" || s === "opt-in:pro-lab") return "opt-in:pro-lab";
  if (s === "studio" || s === "opt-in:studio") return "opt-in:studio";
  if (s === "social" || s === "opt-in:social") return "opt-in:social";
  return s.startsWith("opt-in:") ? s : `opt-in:${s}`;
};

const ensureTierDef = (tiersMap, rawTier, patch = null) => {
  const id = normTier(rawTier);
  if (!tiersMap.has(id)) {
    const base = BASE_TIERS[id];
    const slug = id.replace(/^opt-in:/, "");
    const label = slug.split(/[-_]+/).map((w) => (w ? w[0].toUpperCase() + w.slice(1) : "")).join(" ");
    tiersMap.set(id, base ? { ...base } : {
      id,
      slug,
      label: label || id,
      description: "",
      defaultEnabled: false,
      locked: id === "core"
    });
  }
  if (patch && typeof patch === "object") {
    const cur = tiersMap.get(id);
    tiersMap.set(id, { ...cur, ...patch, id, locked: id === "core" ? true : Boolean(patch.locked ?? cur.locked) });
  }
  return id;
};

const toDir = (d, base = location.href) => {
  const u = new URL(d, base);
  if (!u.pathname.endsWith("/")) u.pathname += "/";
  u.search = u.hash = "";
  return u;
};

const ghCfg = (app) => {
  if (app?.github?.owner && app?.github?.repo) return app.github;
  const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
  if (!m) return null;
  const segs = location.pathname.replace(/\/[^/]*\.[^/]*$/, "/").split("/").filter(Boolean);
  return { owner: m[1], repo: segs[0] || location.hostname, branch: app?.github?.branch || "HEAD", rootPath: segs.slice(1).join("/") };
};

const ghTree = async ({ owner, repo, branch }) => {
  const key = `gh_tree:${owner}/${repo}`;
  const cached = (() => { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; } })();
  for (const br of new Set([branch, "HEAD", "main", "gh-pages", "master"].filter(Boolean))) {
    const headers = { Accept: "application/vnd.github+json", ...(cached?.br === br && cached.etag ? { "If-None-Match": cached.etag } : {}) };
    try {
      const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(br)}?recursive=1`, { headers });
      if (r.status === 304 && cached?.tree) return cached.tree;
      if (r.ok) {
        const tree = ((await r.json()).tree || []).filter((n) => n.type === "blob" && /\.m?js$/i.test(n.path)).map((n) => n.path);
        try { localStorage.setItem(key, JSON.stringify({ br, etag: r.headers.get("etag"), tree })); } catch {}
        return tree;
      }
      if (r.status === 403 || r.status === 429) break;
    } catch (e) { console.warn("GitHub tree fetch failed:", br, e); break; }
  }
  return cached?.tree || null;
};

const ghPick = (tree, dir, root, base) => {
  const rel = new URL(dir, `https://x/${root}`).pathname.slice(1).replace(/\/?$/, "/");
  const match = (pfx, strip) => tree
    .filter((p) => p.startsWith(pfx) && !p.slice(pfx.length).split("/").some((s) => s.startsWith(".")))
    .sort()
    .map((p) => new URL(p.slice(strip.length).split("/").map(encodeURIComponent).join("/"), base).href);
  const urls = match(rel, root);
  return urls.length || root ? urls : match(`docs/${rel}`, "docs/");
};

const parse = (data, dir, html, metaByUrl) => {
  const files = new Set(), subdirs = new Set();
  const push = (raw, isDir, meta) => {
    if (!raw || /^(#|\?|mailto:|javascript:)/i.test(raw)) return;
    let u;
    try { u = new URL(raw, dir); } catch { return; }
    if (u.origin !== dir.origin || !u.pathname.startsWith(dir.pathname) || u.search || u.hash) return;
    const rel = u.pathname.slice(dir.pathname.length);
    if (!rel || rel.split("/").some((s) => s.startsWith("."))) return;
    if (/\.m?js$/i.test(u.pathname)) {
      files.add(u.href);
      if (meta && metaByUrl) metaByUrl.set(u.href, { ...(metaByUrl.get(u.href) || {}), ...meta });
    } else if (isDir) {
      subdirs.add(toDir(u.href).href);
    }
  };
  if (html) {
    const doc = new DOMParser().parseFromString(data, "text/html");
    if (doc.querySelector('script[type="module"]')) return { files: [], subdirs: [], fallback: true };
    for (const a of doc.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href")?.trim() || "", txt = a.textContent?.trim() || "";
      push(href, href.endsWith("/") || txt.endsWith("/") || /\b(folder|dir|directory)\b/i.test(a.className), null);
    }
  } else {
    const list = Array.isArray(data)
      ? data
      : (data?.entries || [...(data?.files || []), ...(data?.modules || []), ...(data?.dirs || []).map((name) => ({ name, type: "directory" }))]);
    for (const it of list) {
      const raw = typeof it === "string" ? it : (it?.href || it?.path || it?.url || it?.name || "");
      const isDir = typeof it === "object" && it
        ? /^(dir|directory)$/i.test(it.type || "") || it.is_dir === true || raw.endsWith("/")
        : raw.endsWith("/");
      const meta = typeof it === "object" && it && (it.tier || it.pack || it.lazy != null || it.sheet != null || it.triggers || it.events || it.id)
        ? {
          id: it.id,
          tier: it.tier || it.pack,
          lazy: it.lazy,
          sheet: it.sheet,
          triggers: it.triggers || it.events
        }
        : null;
      push(raw, isDir, meta);
    }
  }
  return { files: [...files].sort(), subdirs: [...subdirs].sort(), fallback: false };
};

const scan = async (dir, seen, metaByUrl) => {
  const u = dir instanceof URL ? dir : new URL(dir);
  if (seen.has(u.href)) return [];
  seen.add(u.href);
  let res, ent = { files: [], subdirs: [], fallback: false };
  try {
    res = await fetch(u.href, { headers: { Accept: "application/json, text/html;q=0.9" } });
    const ct = res.ok ? (res.headers.get("content-type") || "") : "";
    if (ct.includes("json")) ent = parse(await res.json(), u, false, metaByUrl);
    else if (ct.includes("html")) ent = parse(await res.text(), u, true, metaByUrl);
  } catch (e) { console.warn("Dir scan failed:", u.href, e); }
  if (!res?.ok || ent.fallback || (!ent.files.length && !ent.subdirs.length)) {
    try {
      const j = await fetch(new URL("index.json", u));
      if (j.ok) ent = parse(await j.json(), u, false, metaByUrl);
    } catch {}
  }
  return [...ent.files, ...(await Promise.all(ent.subdirs.map((d) => scan(d, seen, metaByUrl)))).flat()];
};

const discover = async (dirs, app, metaByUrl) => {
  const safeDirs = Array.isArray(dirs) && dirs.length ? dirs : ["./kernel", "./features"];
  const base = new URL("./", location.href), gh = ghCfg(app), tree = gh && await ghTree(gh);
  if (tree) {
    const root = gh.rootPath ? `${gh.rootPath.replace(/\/+$/, "")}/` : "";
    const groups = safeDirs.map((d) => ghPick(tree, d, root, base));
    if (groups.some((g) => g.length)) return groups;
  }
  const seen = new Set();
  return Promise.all(safeDirs.map((d) => scan(toDir(d, base), seen, metaByUrl)));
};

const dbWrite = async (db, sql, params = []) => {
  if (!db) return false;
  try {
    if (typeof db.run === "function") await db.run(sql, params);
    else if (typeof db.exec === "function") await db.exec(sql, params);
    else if (typeof db.execute === "function") await db.execute(sql, params);
    else return false;
    return true;
  } catch (e) {
    console.warn("plug SQLite write failed:", e);
    return false;
  }
};

const dbReadRows = async (db, sql, params = []) => {
  if (!db) return [];
  try {
    if (typeof db.all === "function") {
      const r = await db.all(sql, params);
      return Array.isArray(r) ? r : [];
    }
    if (typeof db.query === "function") {
      const r = await db.query(sql, params);
      return Array.isArray(r) ? r : (Array.isArray(r?.rows) ? r.rows : []);
    }
    if (typeof db.exec === "function") {
      const r = await db.exec(sql, params);
      if (Array.isArray(r) && r[0]?.columns && Array.isArray(r[0]?.values)) {
        const cols = r[0].columns;
        return r[0].values.map((v) => Object.fromEntries(cols.map((c, i) => [c, v[i]])));
      }
      return Array.isArray(r) ? r : [];
    }
  } catch {}
  return [];
};

const readLsJson = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};

const writeLsJson = (key, val) => {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
};

const ingestManifestSource = (src, manifestByKey, tiersMap) => {
  if (!src || typeof src !== "object") return;
  const setEntry = (key, patch) => {
    const k = normSlug(key);
    if (!k) return;
    const prev = manifestByKey.get(k) || {};
    const mergedTriggers = [...new Set([...(prev.triggers || []), ...(patch.triggers || [])])];
    if (patch.tier) ensureTierDef(tiersMap, patch.tier);
    manifestByKey.set(k, {
      ...prev,
      ...patch,
      ...(patch.tier ? { tier: normTier(patch.tier) } : {}),
      ...(mergedTriggers.length ? { triggers: mergedTriggers } : {})
    });
  };

  if (src.tiers && typeof src.tiers === "object" && !Array.isArray(src.tiers)) {
    for (const [tKey, tVal] of Object.entries(src.tiers)) {
      if (Array.isArray(tVal)) {
        const tier = ensureTierDef(tiersMap, tKey);
        tVal.forEach((m) => (typeof m === "string" ? setEntry(m, { tier }) : setEntry(m?.id || m?.path || m?.name, { ...m, tier })));
      } else if (tVal && typeof tVal === "object") {
        const tier = ensureTierDef(tiersMap, tKey, {
          label: tVal.label || tVal.name,
          description: tVal.description,
          defaultEnabled: tVal.defaultEnabled
        });
        if (Array.isArray(tVal.modules)) {
          tVal.modules.forEach((m) => (typeof m === "string" ? setEntry(m, { tier }) : setEntry(m?.id || m?.path || m?.name, { ...m, tier })));
        }
      }
    }
  }

  if (src.packs && typeof src.packs === "object" && !Array.isArray(src.packs)) {
    ingestManifestSource({ tiers: src.packs }, manifestByKey, tiersMap);
  }

  if (src.modules && typeof src.modules === "object") {
    if (Array.isArray(src.modules)) {
      for (const m of src.modules) {
        if (m && typeof m === "object") {
          setEntry(m.id || m.slug || m.path || m.name || m.url, {
            tier: m.tier || m.pack,
            lazy: m.lazy,
            sheet: m.sheet,
            triggers: m.triggers || m.events
          });
        }
      }
    } else {
      for (const [mKey, mVal] of Object.entries(src.modules)) {
        if (typeof mVal === "string") setEntry(mKey, { tier: mVal });
        else if (mVal && typeof mVal === "object") {
          setEntry(mKey, {
            tier: mVal.tier || mVal.pack,
            lazy: mVal.lazy,
            sheet: mVal.sheet,
            triggers: mVal.triggers || mVal.events
          });
        }
      }
    }
  }

  const lazySrc = src.lazySheets || src.sheets || src.lazy;
  if (Array.isArray(lazySrc)) {
    for (const item of lazySrc) {
      if (typeof item === "string") setEntry(item, { lazy: true, sheet: true });
      else if (item && typeof item === "object") {
        setEntry(item.id || item.slug || item.path || item.name, {
          tier: item.tier || item.pack,
          lazy: true,
          sheet: true,
          triggers: item.triggers || item.events
        });
      }
    }
  } else if (lazySrc && typeof lazySrc === "object") {
    for (const [sKey, sVal] of Object.entries(lazySrc)) {
      if (Array.isArray(sVal)) setEntry(sKey, { lazy: true, sheet: true, triggers: sVal });
      else if (typeof sVal === "boolean") setEntry(sKey, { lazy: sVal, sheet: sVal });
      else if (sVal && typeof sVal === "object") {
        setEntry(sKey, {
          tier: sVal.tier || sVal.pack,
          lazy: sVal.lazy ?? true,
          sheet: sVal.sheet ?? true,
          triggers: sVal.triggers || sVal.events
        });
      }
    }
  }

  for (const [k, v] of Object.entries(src)) {
    if (PWA_IGNORE_KEYS.has(k) || k === "tiers" || k === "packs" || k === "modules" || k === "lazySheets" || k === "sheets" || k === "lazy") continue;
    if ((k === "core" || k.startsWith("opt-in:") || k === "pro-lab" || k === "studio" || k === "social") && Array.isArray(v)) {
      const tier = ensureTierDef(tiersMap, k);
      v.forEach((m) => (typeof m === "string" ? setEntry(m, { tier }) : setEntry(m?.id || m?.path || m?.name, { ...m, tier })));
    } else if (/\.m?js$/i.test(k) && v && typeof v === "object") {
      setEntry(k, { tier: v.tier || v.pack, lazy: v.lazy, sheet: v.sheet, triggers: v.triggers || v.events });
    }
  }
};

const inferTierFromPath = (pathname, slug) => {
  const segs = pathname.split("/").filter(Boolean).slice(0, -1);
  for (const seg of segs) {
    if (/^(opt-in[-:])?pro[-_]?lab$/i.test(seg)) return "opt-in:pro-lab";
    if (/^(opt-in[-:])?studio$/i.test(seg)) return "opt-in:studio";
    if (/^(opt-in[-:])?social$/i.test(seg)) return "opt-in:social";
    if (/^(kernel|core)$/i.test(seg)) return "core";
  }
  if (/^(pro[-_]?lab[-_]|.*[-_]pro[-_]?lab$|lab[-_]|.*[-_]lab$)/i.test(slug)) return "opt-in:pro-lab";
  if (/^(studio[-_]|.*[-_]studio$)/i.test(slug)) return "opt-in:studio";
  if (/^(social[-_]|.*[-_]social$)/i.test(slug)) return "opt-in:social";
  return "core";
};

const inferLazyFromPath = (pathname, slug) => (
  /\/(sheets|lazy)\//i.test(pathname) || /([-_]sheet$|^sheet[-_]|[-_]lazy$|^lazy[-_])/i.test(slug)
);

const buildDefaultTriggers = (slug, extra = []) => {
  const base = slug.replace(/[-_]sheet$/, "");
  const list = [
    slug,
    `${slug}:open`,
    `${slug}:show`,
    `${slug}:toggle`,
    `open:${slug}`,
    `sheet:${slug}`,
    ...(base && base !== slug ? [base, `${base}:open`, `sheet:${base}`] : []),
    ...(Array.isArray(extra) ? extra : [])
  ];
  return [...new Set(list.filter(Boolean).map((s) => String(s).trim()))];
};

const setsEqual = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

const extractTiersFromStateVal = (raw) => {
  if (!raw) return null;
  if (Array.isArray(raw) || raw instanceof Set) {
    return new Set(["core", ...[...raw].filter(Boolean).map(normTier)]);
  }
  if (typeof raw === "object") {
    const out = new Set(["core"]);
    for (const [k, v] of Object.entries(raw)) {
      const enabled = typeof v === "object" && v !== null ? Boolean(v.enabled ?? v.active) : Boolean(v);
      if (enabled) out.add(normTier(k));
    }
    return out;
  }
  return null;
};

const createPlugRuntime = async (app = {}, ctx = {}, { attachOnly = false } = {}) => {
  const prevRuntime = ACTIVE_RUNTIMES.get(ctx);
  if (prevRuntime) prevRuntime.dispose();

  const { van, state, emit, on, registry } = ctx;
  let disposed = false;

  const tiersMap = new Map();
  for (const k of Object.keys(BASE_TIERS)) ensureTierDef(tiersMap, k);

  const manifestByKey = new Map();
  for (const [slug, cfg] of Object.entries(BUILTIN_MODULES)) {
    manifestByKey.set(slug, { ...cfg, triggers: [...(cfg.triggers || [])] });
  }

  const learnedManifest = readLsJson(LEARNED_LS_KEY, {});
  if (learnedManifest && typeof learnedManifest === "object") {
    ingestManifestSource({ modules: learnedManifest }, manifestByKey, tiersMap);
  }
  ingestManifestSource(app, manifestByKey, tiersMap);
  if (app?.manifest) ingestManifestSource(app.manifest, manifestByKey, tiersMap);
  if (app?.manifestUrl) {
    try {
      const mr = await fetch(new URL(app.manifestUrl, location.href));
      if (mr.ok) ingestManifestSource(await mr.json(), manifestByKey, tiersMap);
    } catch (e) { console.warn("Manifest fetch failed:", app.manifestUrl, e); }
  }

  const resolveFallbackEnabledSet = () => {
    const out = new Set(["core"]);
    for (const [id, def] of tiersMap.entries()) {
      if (def.defaultEnabled) out.add(id);
    }
    const lsRaw = readLsJson(PACKS_LS_KEY, null) ?? readLsJson("vault:packs", null) ?? readLsJson("enabled_packs", null);
    const fromLs = extractTiersFromStateVal(lsRaw);
    if (fromLs) {
      out.clear();
      fromLs.forEach((t) => out.add(ensureTierDef(tiersMap, t)));
    }
    const fromApp = extractTiersFromStateVal(app?.enabledPacks);
    if (fromApp) fromApp.forEach((t) => out.add(ensureTierDef(tiersMap, t)));
    const fromState = extractTiersFromStateVal(valOf(state?.enabledPacks)) || extractTiersFromStateVal(valOf(state?.packs));
    if (fromState) {
      out.clear();
      fromState.forEach((t) => out.add(ensureTierDef(tiersMap, t)));
    }
    out.add("core");
    return out;
  };

  let enabledTiers = resolveFallbackEnabledSet();
  let dbInitialized = false;

  const syncWithDatabase = async (preferDb = true) => {
    const db = ctx.db;
    if (!db) return false;
    const ok1 = await dbWrite(
      db,
      `CREATE TABLE IF NOT EXISTS plug_packs (
        id TEXT PRIMARY KEY,
        tier TEXT NOT NULL UNIQUE,
        enabled INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`
    );
    await dbWrite(
      db,
      `CREATE TABLE IF NOT EXISTS plug_manifest (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        url TEXT NOT NULL,
        tier TEXT NOT NULL DEFAULT 'core',
        lazy INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`
    );
    if (!ok1) return false;
    dbInitialized = true;

    const rows = await dbReadRows(db, "SELECT tier, enabled FROM plug_packs");
    const seenInDb = new Set();
    if (rows.length && preferDb) {
      const dbSet = new Set(["core"]);
      for (const r of rows) {
        if (!r?.tier) continue;
        const t = ensureTierDef(tiersMap, r.tier);
        seenInDb.add(t);
        if (Number(r.enabled) === 1 || r.enabled === true || t === "core") dbSet.add(t);
      }
      enabledTiers = dbSet;
    }

    const now = Date.now();
    for (const [tierId] of tiersMap.entries()) {
      if (!seenInDb.has(tierId)) {
        await dbWrite(
          db,
          "INSERT OR IGNORE INTO plug_packs (id, tier, enabled, updated_at) VALUES (?, ?, ?, ?)",
          [uid(), tierId, enabledTiers.has(tierId) ? 1 : 0, now]
        );
      }
    }
    writeLsJson(PACKS_LS_KEY, [...enabledTiers]);
    return true;
  };

  const persistTierChange = async (tierId, isEnabled) => {
    writeLsJson(PACKS_LS_KEY, [...enabledTiers]);
    if (!ctx.db) return;
    if (!dbInitialized) await syncWithDatabase(false);
    await dbWrite(
      ctx.db,
      `INSERT INTO plug_packs (id, tier, enabled, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(tier) DO UPDATE SET
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
      [uid(), tierId, isEnabled ? 1 : 0, Date.now()]
    );
  };

  const persistDescriptorInDb = async (desc) => {
    if (!ctx.db) return;
    if (!dbInitialized) await syncWithDatabase(false);
    await dbWrite(
      ctx.db,
      `INSERT INTO plug_manifest (id, slug, url, tier, lazy, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         url = excluded.url,
         tier = excluded.tier,
         lazy = excluded.lazy,
         updated_at = excluded.updated_at`,
      [uid(), desc.slug, desc.url, desc.tier, desc.lazy ? 1 : 0, Date.now()]
    );
  };

  await syncWithDatabase(true);

  const descriptorsByUrl = new Map();
  const descriptorsBySlug = new Map();
  const cartridgeOffs = new WeakMap();
  const runtimeOffs = [];
  const subscribedSheetTriggers = new Set();

  const listen = (evt, fn) => {
    if (typeof on !== "function" || !evt) return;
    const unsub = on(evt, fn);
    runtimeOffs.push(() => {
      try {
        if (typeof unsub === "function") unsub();
        else ctx.off?.(evt, fn);
      } catch {}
    });
  };

  const indexSlug = (slug, desc) => {
    const k = normSlug(slug);
    if (!k) return;
    descriptorsBySlug.set(k, desc);
    const short = k.replace(/[-_]sheet$/, "");
    if (short && !descriptorsBySlug.has(short)) descriptorsBySlug.set(short, desc);
  };

  const armLazyTriggers = (desc) => {
    if (!desc.lazy) return;
    for (const trig of desc.triggers) {
      if (subscribedSheetTriggers.has(trig)) continue;
      subscribedSheetTriggers.add(trig);
      listen(trig, (payload) => {
        if (disposed) return;
        for (const d of descriptorsByUrl.values()) {
          if (d.lazy && !d.loaded && d.triggers.includes(trig)) {
            triggerLazySheet(d.slug, trig, payload);
          }
        }
      });
    }
  };

  const classifyAndRegisterUrl = (url, groupIdx, metaByUrl) => {
    if (descriptorsByUrl.has(url)) return descriptorsByUrl.get(url);
    const uObj = new URL(url, location.href);
    const fileName = decodeURIComponent(uObj.pathname.split("/").pop() || "");
    const slug = normSlug(fileName);
    const inlineMeta = metaByUrl?.get(url) || {};
    const manMeta = manifestByKey.get(slug) || manifestByKey.get(fileName.toLowerCase()) || {};
    const merged = { ...manMeta, ...inlineMeta };

    const rawTier = merged.tier || inferTierFromPath(uObj.pathname, slug);
    const tier = ensureTierDef(tiersMap, rawTier);
    const lazy = merged.lazy != null || merged.sheet != null
      ? Boolean(merged.lazy ?? merged.sheet)
      : inferLazyFromPath(uObj.pathname, slug);
    const sheet = Boolean(merged.sheet ?? lazy);
    const triggers = lazy ? buildDefaultTriggers(slug, [...(manMeta.triggers || []), ...(inlineMeta.triggers || [])]) : [];

    const desc = {
      url,
      fileName,
      slug,
      groupIdx,
      tier,
      lazy,
      sheet,
      triggers,
      instance: null,
      loaded: false,
      inFlight: null,
      pendingTrigger: null,
      subscribedEvents: null
    };
    descriptorsByUrl.set(url, desc);
    indexSlug(slug, desc);
    if (merged.id) indexSlug(merged.id, desc);
    armLazyTriggers(desc);
    return desc;
  };

  const getPacksObject = () => {
    const obj = {};
    for (const [id] of tiersMap.entries()) obj[id] = enabledTiers.has(id);
    return obj;
  };

  const getManifestSnapshot = () => {
    const out = [];
    for (const [id, def] of tiersMap.entries()) {
      const mods = [...descriptorsByUrl.values()].filter((d) => d.tier === id);
      out.push({
        id,
        slug: def.slug,
        label: def.label,
        description: def.description || "",
        enabled: enabledTiers.has(id),
        locked: Boolean(def.locked || id === "core"),
        totalCount: mods.length,
        loadedCount: mods.filter((d) => d.loaded).length,
        lazyCount: mods.filter((d) => d.lazy).length,
        modules: mods.map((d) => ({ id: d.instance?.id || d.slug, slug: d.slug, url: d.url, lazy: d.lazy, loaded: d.loaded }))
      });
    }
    return out;
  };

  const getLazySheetsSnapshot = () => (
    [...descriptorsByUrl.values()]
      .filter((d) => d.lazy)
      .map((d) => ({ id: d.instance?.id || d.slug, slug: d.slug, tier: d.tier, loaded: d.loaded, triggers: [...d.triggers] }))
  );

  const setReactiveKey = (key, nextVal) => {
    if (!state || typeof state !== "object") return;
    const cur = state[key];
    if (cur && typeof cur === "object" && "val" in cur) {
      if (JSON.stringify(cur.val) !== JSON.stringify(nextVal)) cur.val = nextVal;
    } else if (van?.state) {
      state[key] = van.state(nextVal);
    } else {
      state[key] = nextVal;
    }
  };

  const pushReactiveState = () => {
    if (disposed) return;
    setReactiveKey("packs", getPacksObject());
    setReactiveKey("enabledPacks", [...enabledTiers]);
    setReactiveKey("packManifest", getManifestSnapshot());
    setReactiveKey("lazySheets", getLazySheetsSnapshot());
  };

  pushReactiveState();

  const disposeInstance = (inst) => {
    if (!inst) return;
    try { inst.dispose?.(); } catch (e) { console.warn("Cartridge dispose error:", inst.id, e); }
    const offs = cartridgeOffs.get(inst);
    if (offs) {
      while (offs.length) {
        const fn = offs.pop();
        try { fn?.(); } catch {}
      }
      cartridgeOffs.delete(inst);
    }
  };

  const getRegistryList = () => (Array.isArray(registry?.val) ? registry.val : []);

  const setRegistryList = (next) => {
    if (registry && "val" in registry) registry.val = next;
  };

  const mountInstances = (instances) => {
    const valid = instances.filter(Boolean);
    if (!valid.length) return;
    let cur = [...getRegistryList()];
    for (const inst of valid) {
      const prev = cur.find((f) => f && f.id === inst.id && f !== inst);
      if (prev) disposeInstance(prev);
      cur = [...cur.filter((f) => !f || f.id !== inst.id), inst];
    }
    setRegistryList(cur);
  };

  const rememberLearnedMeta = (desc, patch) => {
    const cur = readLsJson(LEARNED_LS_KEY, {});
    cur[desc.slug] = { ...(cur[desc.slug] || {}), ...patch };
    writeLsJson(LEARNED_LS_KEY, cur);
    persistDescriptorInDb(desc);
  };

  const invokeFactory = async (url, fallbackTier = "core") => {
    const ns = await import(url);
    if (typeof ns.default !== "function") return null;
    const subscribedEvents = new Set();
    const instOffs = [];
    const trackedCtx = new Proxy(ctx, {
      get(target, prop) {
        if (prop === "on" && typeof target.on === "function") {
          return (evt, handler) => {
            if (evt) subscribedEvents.add(String(evt));
            const off = target.on(evt, handler);
            const cleanup = () => {
              if (typeof off === "function") off();
              else target.off?.(evt, handler);
            };
            instOffs.push(cleanup);
            return cleanup;
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      }
    });
    const inst = await ns.default(trackedCtx);
    if (!inst || typeof inst !== "object") {
      while (instOffs.length) { try { instOffs.pop()?.(); } catch {} }
      return null;
    }
    inst.__tier = normTier(inst.tier || inst.pack || fallbackTier);
    inst.__url = url;
    cartridgeOffs.set(inst, instOffs);
    return { inst, subscribedEvents };
  };

  const loadDescriptor = async (desc) => {
    if (disposed || !enabledTiers.has(desc.tier)) return null;
    if (desc.loaded && desc.instance) return desc.instance;
    if (desc.inFlight) return desc.inFlight;

    desc.inFlight = (async () => {
      try {
        const res = await invokeFactory(desc.url, desc.tier);
        if (!res) return null;
        const { inst, subscribedEvents } = res;
        const reportedTier = inst.tier || inst.pack ? ensureTierDef(tiersMap, inst.tier || inst.pack) : desc.tier;
        if (reportedTier !== desc.tier) {
          desc.tier = reportedTier;
          rememberLearnedMeta(desc, { tier: reportedTier });
        }
        if (disposed || !enabledTiers.has(desc.tier)) {
          disposeInstance(inst);
          return null;
        }
        desc.instance = inst;
        desc.loaded = true;
        desc.subscribedEvents = subscribedEvents;
        if (inst.id) indexSlug(inst.id, desc);
        if (Array.isArray(inst.triggers) && desc.lazy) {
          desc.triggers = buildDefaultTriggers(desc.slug, [...desc.triggers, ...inst.triggers]);
          armLazyTriggers(desc);
        }
        persistDescriptorInDb(desc);
        return inst;
      } catch (e) {
        console.error("Module failed:", desc.url, e);
        return null;
      } finally {
        desc.inFlight = null;
      }
    })();

    return desc.inFlight;
  };

  const emitPacksChanged = (detail = {}) => {
    if (disposed) return;
    pushReactiveState();
    const snapshot = {
      enabled: [...enabledTiers],
      packs: getPacksObject(),
      manifest: getManifestSnapshot(),
      ...detail
    };
    emit?.("packs:changed", snapshot);
    emit?.("plug:packs-updated", snapshot);
  };

  const enablePack = async (rawTier) => {
    if (disposed) return [];
    const tier = ensureTierDef(tiersMap, rawTier);
    const wasEnabled = enabledTiers.has(tier);
    enabledTiers.add(tier);
    await persistTierChange(tier, true);
    pushReactiveState();

    const targets = [...descriptorsByUrl.values()]
      .filter((d) => d.tier === tier && !d.lazy && !d.loaded)
      .sort((a, b) => a.groupIdx - b.groupIdx);

    const byGroup = new Map();
    for (const d of targets) {
      if (!byGroup.has(d.groupIdx)) byGroup.set(d.groupIdx, []);
      byGroup.get(d.groupIdx).push(d);
    }

    const newlyLoaded = [];
    for (const group of byGroup.values()) {
      if (disposed || !enabledTiers.has(tier)) break;
      const settled = await Promise.allSettled(group.map(loadDescriptor));
      const groupLoaded = [];
      settled.forEach((r) => {
        if (r.status === "fulfilled" && r.value) {
          groupLoaded.push(r.value);
          newlyLoaded.push(r.value);
        }
      });
      mountInstances(groupLoaded);
    }

    if (!wasEnabled || newlyLoaded.length) emitPacksChanged({ tier, active: true });
    return newlyLoaded;
  };

  const disablePack = async (rawTier) => {
    if (disposed) return false;
    const tier = ensureTierDef(tiersMap, rawTier);
    if (tier === "core" || tiersMap.get(tier)?.locked) return false;

    const wasEnabled = enabledTiers.has(tier);
    enabledTiers.delete(tier);
    await persistTierChange(tier, false);

    const removedIds = new Set();
    const removedRefs = new Set();

    for (const desc of descriptorsByUrl.values()) {
      if (desc.tier !== tier) continue;
      desc.pendingTrigger = null;
      if (desc.instance) {
        removedRefs.add(desc.instance);
        if (desc.instance.id) removedIds.add(desc.instance.id);
        disposeInstance(desc.instance);
        desc.instance = null;
      }
      desc.loaded = false;
    }

    for (const item of getRegistryList()) {
      if (!item) continue;
      const itemTier = normTier(item.__tier || item.tier || item.pack || "core");
      if (itemTier === tier) {
        if (!removedRefs.has(item)) disposeInstance(item);
        removedRefs.add(item);
        if (item.id) removedIds.add(item.id);
      }
    }

    if (removedRefs.size || removedIds.size) {
      setRegistryList(getRegistryList().filter((f) => f && !removedRefs.has(f) && !removedIds.has(f.id)));
    }

    if (wasEnabled || removedRefs.size) emitPacksChanged({ tier, active: false });
    return true;
  };

  const togglePack = async (rawTier, forceEnabled) => {
    const tier = ensureTierDef(tiersMap, rawTier);
    const target = typeof forceEnabled === "boolean" ? forceEnabled : !enabledTiers.has(tier);
    if (target) await enablePack(tier);
    else await disablePack(tier);
    return enabledTiers.has(tier);
  };

  const applyTierSet = async (desiredSet) => {
    if (disposed || !desiredSet) return;
    const normalized = new Set(["core"]);
    for (const t of desiredSet) normalized.add(ensureTierDef(tiersMap, t));
    if (setsEqual(normalized, enabledTiers)) return;

    const toDisable = [...enabledTiers].filter((t) => t !== "core" && !normalized.has(t));
    const toEnable = [...normalized].filter((t) => !enabledTiers.has(t));

    for (const t of toDisable) await disablePack(t);
    for (const t of toEnable) await enablePack(t);
  };

  async function triggerLazySheet(slugOrId, eventName = null, payload = undefined) {
    if (disposed) return null;
    const key = normSlug(slugOrId);
    const desc = descriptorsBySlug.get(key);
    if (!desc || !desc.lazy) return null;

    if (!enabledTiers.has(desc.tier)) {
      emit?.("plug:pack-required", { tier: desc.tier, sheet: desc.slug, event: eventName });
      return null;
    }

    if (desc.loaded && desc.instance) return desc.instance;

    if (eventName || payload !== undefined) {
      desc.pendingTrigger = { eventName, payload };
    }

    const inst = await loadDescriptor(desc);
    if (!inst || disposed) return null;

    mountInstances([inst]);
    pushReactiveState();

    const pending = desc.pendingTrigger;
    desc.pendingTrigger = null;
    if (pending) {
      const subs = desc.subscribedEvents || new Set();
      if (pending.eventName) {
        if (subs.has(pending.eventName)) emit?.(pending.eventName, pending.payload);
        else if (typeof inst.open === "function") inst.open(pending.payload);
        else if (typeof inst.show === "function") inst.show(pending.payload);
        else if (subs.has(`${inst.id}:open`)) emit?.(`${inst.id}:open`, pending.payload);
        else if (subs.has(inst.id)) emit?.(inst.id, pending.payload);
        else emit?.(pending.eventName, pending.payload);
      } else if (pending.payload !== undefined && typeof inst.open === "function") {
        inst.open(pending.payload);
      }
    }
    return inst;
  }

  for (const evt of GENERIC_SHEET_EVENTS) {
    listen(evt, (payload) => {
      if (disposed) return;
      const rawTarget = typeof payload === "string"
        ? payload
        : (payload?.id || payload?.sheet || payload?.slug || payload?.target || payload?.module || "");
      if (!rawTarget) return;
      const desc = descriptorsBySlug.get(normSlug(rawTarget));
      if (desc && desc.lazy && !desc.loaded) {
        triggerLazySheet(desc.slug, evt, payload);
      }
    });
  }

  const handlePackCommand = async (mode, payload) => {
    if (disposed) return;
    if (mode === "reload") {
      await syncWithDatabase(true);
      pushReactiveState();
      const desired = new Set(enabledTiers);
      for (const desc of descriptorsByUrl.values()) {
        if (desc.loaded && !desired.has(desc.tier)) await disablePack(desc.tier);
      }
      for (const t of desired) await enablePack(t);
      return;
    }
    if (mode === "enable") {
      const t = typeof payload === "string" ? payload : (payload?.tier || payload?.pack || payload?.id);
      if (t) await enablePack(t);
      return;
    }
    if (mode === "disable") {
      const t = typeof payload === "string" ? payload : (payload?.tier || payload?.pack || payload?.id);
      if (t) await disablePack(t);
      return;
    }
    if (mode === "toggle") {
      const t = typeof payload === "string" ? payload : (payload?.tier || payload?.pack || payload?.id);
      const force = payload && typeof payload === "object"
        ? (typeof payload.enabled === "boolean" ? payload.enabled : typeof payload.active === "boolean" ? payload.active : undefined)
        : undefined;
      if (t) await togglePack(t, force);
      return;
    }
    if (!payload) {
      await handlePackCommand("reload");
      return;
    }
    if (typeof payload === "string") {
      await togglePack(payload);
      return;
    }
    if (Array.isArray(payload) || payload instanceof Set) {
      await applyTierSet(extractTiersFromStateVal(payload));
      return;
    }
    if (typeof payload === "object") {
      const arr = payload.enabledPacks || (Array.isArray(payload.tiers) ? payload.tiers : null) || (Array.isArray(payload.packs) ? payload.packs : null);
      if (arr) {
        await applyTierSet(extractTiersFromStateVal(arr));
        return;
      }
      const single = payload.tier || payload.pack || payload.id;
      if (typeof single === "string") {
        const force = typeof payload.enabled === "boolean"
          ? payload.enabled
          : (typeof payload.active === "boolean" ? payload.active : undefined);
        await togglePack(single, force);
        return;
      }
      const mapObj = (payload.packs && typeof payload.packs === "object" ? payload.packs : null)
        || (payload.tiers && typeof payload.tiers === "object" ? payload.tiers : null)
        || payload;
      await applyTierSet(extractTiersFromStateVal(mapObj));
    }
  };

  for (const evt of ["pack:enable", "tier:enable", "vault:pack-enable"]) listen(evt, (p) => handlePackCommand("enable", p));
  for (const evt of ["pack:disable", "tier:disable", "vault:pack-disable"]) listen(evt, (p) => handlePackCommand("disable", p));
  for (const evt of ["pack:toggle", "packs:toggle", "tier:toggle", "vault:pack-toggle"]) listen(evt, (p) => handlePackCommand("toggle", p));
  for (const evt of ["pack:set", "packs:set", "packs:update", "tier:set", "tiers:update", "vault:pack", "vault:packs", "vault:tier", "vault:tiers", "plug:pack", "plug:tier"]) {
    listen(evt, (p) => handlePackCommand("set", p));
  }
  for (const evt of ["packs:reload", "vault:sync"]) listen(evt, () => handlePackCommand("reload"));

  if (van?.derive && state && typeof state === "object") {
    if (state.packs && "val" in state.packs) {
      van.derive(() => {
        const v = state.packs.val;
        if (disposed || !v || typeof v !== "object") return;
        const desired = extractTiersFromStateVal(v);
        if (desired && !setsEqual(desired, enabledTiers)) applyTierSet(desired);
      });
    }
    if (state.enabledPacks && "val" in state.enabledPacks) {
      van.derive(() => {
        const v = state.enabledPacks.val;
        if (disposed || !v) return;
        const desired = extractTiersFromStateVal(v);
        if (desired && !setsEqual(desired, enabledTiers)) applyTierSet(desired);
      });
    }
    for (const sKey of ["activeSheet", "sheet", "route"]) {
      if (state[sKey] && "val" in state[sKey]) {
        van.derive(() => {
          const raw = state[sKey].val;
          if (disposed || !raw) return;
          const slug = normSlug(typeof raw === "string" ? raw.replace(/^[#/]+/, "") : (raw?.id || raw?.sheet || ""));
          const desc = slug && descriptorsBySlug.get(slug);
          if (desc && desc.lazy && !desc.loaded && enabledTiers.has(desc.tier)) {
            triggerLazySheet(desc.slug, null, raw);
          }
        });
      }
    }
  }

  const metaByUrl = new Map();
  const groups = await discover(app?.moduleDirs, app, metaByUrl);
  const seenUrls = new Set();
  const groupDescriptors = groups.map((group, groupIdx) => (
    group
      .filter((u) => u !== SELF_URL && !seenUrls.has(u) && seenUrls.add(u))
      .map((u) => classifyAndRegisterUrl(u, groupIdx, metaByUrl))
  ));

  if (attachOnly && getRegistryList().length) {
    const existingById = new Map(getRegistryList().filter(Boolean).map((f) => [normSlug(f.id), f]));
    for (const desc of descriptorsByUrl.values()) {
      const match = existingById.get(desc.slug);
      if (match) {
        desc.instance = match;
        desc.loaded = true;
        match.__tier = desc.tier;
        match.__url = desc.url;
        if (!enabledTiers.has(desc.tier)) {
          await disablePack(desc.tier);
        }
      }
    }
    for (const group of groupDescriptors) {
      const missingEager = group.filter((d) => !d.lazy && !d.loaded && enabledTiers.has(d.tier));
      if (missingEager.length) {
        const settled = await Promise.allSettled(missingEager.map(loadDescriptor));
        mountInstances(settled.map((r) => (r.status === "fulfilled" ? r.value : null)));
      }
    }
    pushReactiveState();
  } else {
    const allBooted = [];
    for (let g = 0; g < groupDescriptors.length; g++) {
      if (disposed) break;
      const group = groupDescriptors[g];
      const toBoot = group.filter((d) => !d.lazy && enabledTiers.has(d.tier));
      const settled = await Promise.allSettled(toBoot.map(loadDescriptor));
      settled.forEach((r) => {
        if (r.status === "fulfilled" && r.value) allBooted.push(r.value);
      });
      setRegistryList([...allBooted]);

      if (g === 0 && ctx.db && !dbInitialized) {
        await syncWithDatabase(true);
      }
    }
    if (!allBooted.length && !descriptorsByUrl.size) {
      console.warn("No modules discovered in:", app?.moduleDirs);
    }
    pushReactiveState();
  }

  const prevGlobals = {
    plugCode: window.plugCode,
    unplug: window.unplug,
    plugPack: window.plugPack,
    unplugPack: window.unplugPack,
    togglePack: window.togglePack,
    loadSheet: window.loadSheet
  };
  const prevCtxPacks = ctx.packs;

  const plugCode = async (js, opts = {}) => {
    const u = URL.createObjectURL(new Blob([js], { type: "text/javascript" }));
    try {
      const res = await invokeFactory(u, opts?.tier || "core");
      if (!res?.inst) return null;
      const m = res.inst;
      if (opts?.tier) m.__tier = ensureTierDef(tiersMap, opts.tier);
      const prev = getRegistryList().find((f) => f && f.id === m.id);
      if (prev) disposeInstance(prev);
      setRegistryList([...getRegistryList().filter((f) => !f || f.id !== m.id), m]);
      const desc = descriptorsBySlug.get(normSlug(m.id));
      if (desc) {
        desc.instance = m;
        desc.loaded = true;
        desc.subscribedEvents = res.subscribedEvents;
      }
      pushReactiveState();
      return m;
    } finally {
      URL.revokeObjectURL(u);
    }
  };

  const unplug = (id) => {
    const target = getRegistryList().find((f) => f && f.id === id);
    if (target) disposeInstance(target);
    setRegistryList(getRegistryList().filter((f) => f && f.id !== id));
    for (const desc of descriptorsByUrl.values()) {
      if (desc.instance === target || desc.slug === normSlug(id)) {
        desc.instance = null;
        desc.loaded = false;
      }
    }
    pushReactiveState();
  };

  const packsApi = {
    list: () => getManifestSnapshot(),
    sheets: () => getLazySheetsSnapshot(),
    isEnabled: (tier) => enabledTiers.has(normTier(tier)),
    enable: (tier) => enablePack(tier),
    disable: (tier) => disablePack(tier),
    toggle: (tier, force) => togglePack(tier, force),
    setEnabled: (tiers) => applyTierSet(extractTiersFromStateVal(tiers)),
    loadSheet: (id, payload) => triggerLazySheet(id, null, payload),
    register: (manifestObj) => {
      ingestManifestSource(manifestObj, manifestByKey, tiersMap);
      for (const desc of descriptorsByUrl.values()) {
        const man = manifestByKey.get(desc.slug);
        if (man) {
          if (man.tier) desc.tier = ensureTierDef(tiersMap, man.tier);
          if (man.lazy != null) desc.lazy = Boolean(man.lazy);
          if (man.sheet != null) desc.sheet = Boolean(man.sheet);
          if (desc.lazy) {
            desc.triggers = buildDefaultTriggers(desc.slug, [...desc.triggers, ...(man.triggers || [])]);
            armLazyTriggers(desc);
          }
        }
      }
      pushReactiveState();
    }
  };

  ctx.packs = packsApi;
  Object.assign(window, {
    plugCode,
    unplug,
    plugPack: (tier, enabled = true) => (enabled ? enablePack(tier) : disablePack(tier)),
    unplugPack: (tier) => disablePack(tier),
    togglePack: (tier, force) => togglePack(tier, force),
    loadSheet: (id, payload) => triggerLazySheet(id, null, payload)
  });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    while (runtimeOffs.length) {
      const fn = runtimeOffs.pop();
      try { fn?.(); } catch {}
    }
    subscribedSheetTriggers.clear();
    if (ctx.packs === packsApi) {
      if (prevCtxPacks !== undefined) ctx.packs = prevCtxPacks;
      else delete ctx.packs;
    }
    const ownMap = {
      plugCode,
      unplug
    };
    for (const k of ["plugCode", "unplug", "plugPack", "unplugPack", "togglePack", "loadSheet"]) {
      if (!ownMap[k] || window[k] === ownMap[k]) {
        if (prevGlobals[k] !== undefined) window[k] = prevGlobals[k];
        else delete window[k];
      }
    }
    if (ACTIVE_RUNTIMES.get(ctx) === runtime) ACTIVE_RUNTIMES.delete(ctx);
  };

  const runtime = {
    id: CARTRIDGE_ID,
    hidden: true,
    packs: packsApi,
    loadSheet: (id, payload) => triggerLazySheet(id, null, payload),
    dispose
  };

  ACTIVE_RUNTIMES.set(ctx, runtime);
  return runtime;
};

export const bootPlugins = async (app, ctx) => {
  if (typeof window !== "undefined" && app) window.__ZCP_APP__ = app;
  if (ctx && app && !ctx.app) ctx.app = app;
  return createPlugRuntime(app, ctx, { attachOnly: false });
};

export default async (ctx) => {
  const app = ctx?.app || (typeof window !== "undefined" && window.__ZCP_APP__) || { moduleDirs: ["./kernel", "./features"] };
  return createPlugRuntime(app, ctx, { attachOnly: true });
};
