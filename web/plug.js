/**
 * @fileoverview Implements the recursive module discovery engine and runtime hot-plugging lifecycle for `./kernel/` and `./features/` cartridges.
 * It resolves module URLs via the GitHub Git Trees API with `localStorage` ETag caching on GitHub Pages—falling back to recursive HTTP directory, HTML, and `index.json` scanning—before dynamically importing and invoking each cartridge's default export.
 * Beyond updating the reactive `registry` state as module groups settle, it attaches `window.plugCode` and `window.unplug` globals to support live blob-URL cartridge injection, disposal, and removal.
 */
const toDir = (d, base = location.href) => {
  const u = new URL(d, base);
  if (!u.pathname.endsWith("/")) u.pathname += "/";
  u.search = u.hash = ""; return u;
};

const ghCfg = (app) => {
  if (app.github?.owner && app.github?.repo) return app.github;
  const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
  if (!m) return null;
  const segs = location.pathname.replace(/\/[^/]*\.[^/]*$/, "/").split("/").filter(Boolean);
  return { owner: m[1], repo: segs[0] || location.hostname, branch: app.github?.branch || "HEAD", rootPath: segs.slice(1).join("/") };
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

const parse = (data, dir, html) => {
  const files = new Set(), subdirs = new Set();
  const push = (raw, isDir) => {
    if (!raw || /^(#|\?|mailto:|javascript:)/i.test(raw)) return;
    let u; try { u = new URL(raw, dir); } catch { return; }
    if (u.origin !== dir.origin || !u.pathname.startsWith(dir.pathname) || u.search || u.hash) return;
    const rel = u.pathname.slice(dir.pathname.length);
    if (!rel || rel.split("/").some((s) => s.startsWith("."))) return;
    /\.m?js$/i.test(u.pathname) ? files.add(u.href) : isDir && subdirs.add(toDir(u.href).href);
  };
  if (html) {
    const doc = new DOMParser().parseFromString(data, "text/html");
    if (doc.querySelector('script[type="module"]')) return { files: [], subdirs: [], fallback: true };
    for (const a of doc.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href")?.trim() || "", txt = a.textContent?.trim() || "";
      push(href, href.endsWith("/") || txt.endsWith("/") || /\b(folder|dir|directory)\b/i.test(a.className));
    }
  } else {
    const list = Array.isArray(data) ? data : (data?.entries || [...(data?.files || []), ...(data?.modules || []), ...(data?.dirs || []).map((name) => ({ name, type: "directory" }))]);
    for (const it of list) {
      const raw = typeof it === "string" ? it : (it?.href || it?.path || it?.name || "");
      const isDir = typeof it === "object" ? /^(dir|directory)$/i.test(it.type || "") || it.is_dir === true || raw.endsWith("/") : raw.endsWith("/");
      push(raw, isDir);
    }
  }
  return { files: [...files].sort(), subdirs: [...subdirs].sort(), fallback: false };
};

const scan = async (dir, seen) => {
  const u = dir instanceof URL ? dir : new URL(dir);
  if (seen.has(u.href)) return [];
  seen.add(u.href);
  let res, ent = { files: [], subdirs: [], fallback: false };
  try {
    res = await fetch(u.href, { headers: { Accept: "application/json, text/html;q=0.9" } });
    const ct = res.ok ? (res.headers.get("content-type") || "") : "";
    if (ct.includes("json")) ent = parse(await res.json(), u, false);
    else if (ct.includes("html")) ent = parse(await res.text(), u, true);
  } catch (e) { console.warn("Dir scan failed:", u.href, e); }
  if (!res?.ok || ent.fallback || (!ent.files.length && !ent.subdirs.length)) {
    try { const j = await fetch(new URL("index.json", u)); if (j.ok) ent = parse(await j.json(), u, false); } catch {}
  }
  return [...ent.files, ...(await Promise.all(ent.subdirs.map((d) => scan(d, seen)))).flat()];
};

const discover = async (dirs, app) => {
  const base = new URL("./", location.href), gh = ghCfg(app), tree = gh && await ghTree(gh);
  if (tree) {
    const root = gh.rootPath ? `${gh.rootPath.replace(/\/+$/, "")}/` : "";
    const groups = dirs.map((d) => ghPick(tree, d, root, base));
    if (groups.some((g) => g.length)) return groups;
  }
  const seen = new Set();
  return Promise.all(dirs.map((d) => scan(toDir(d, base), seen)));
};

export const bootPlugins = async (app, ctx) => {
  const { registry } = ctx;
  const load = async (u) => { const m = await import(u); return typeof m.default === "function" ? m.default(ctx) : null; };
  const seen = new Set(), loaded = [];
  for (const group of await discover(app.moduleDirs, app)) {
    const urls = group.filter((u) => !seen.has(u) && seen.add(u));
    (await Promise.allSettled(urls.map(load))).forEach((r, i) =>
      r.status === "fulfilled" ? r.value && loaded.push(r.value) : console.error("Module failed:", urls[i], r.reason));
    registry.val = [...loaded];
  }
  if (!loaded.length) console.warn("No modules discovered in:", app.moduleDirs);

  Object.assign(window, {
    plugCode: async (js) => {
      const u = URL.createObjectURL(new Blob([js], { type: "text/javascript" }));
      try {
        const m = await load(u); if (!m) return;
        registry.val.find((f) => f.id === m.id)?.dispose?.();
        registry.val = [...registry.val.filter((f) => f.id !== m.id), m];
      } finally { URL.revokeObjectURL(u); }
    },
    unplug: (id) => {
      registry.val.find((f) => f.id === id)?.dispose?.();
      registry.val = registry.val.filter((f) => f.id !== id);
    }
  });
};
