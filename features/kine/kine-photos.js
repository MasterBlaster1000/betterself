/**
 * @fileoverview Manages a PIN-protected progress photo gallery with client-side WebP conversion (stripping EXIF/GPS metadata) and a split-screen comparison slider. Saves compressed assets via assets.put, persists SHA-256 PIN hashes and photo records in SQLite kineCfg and kinePhotos, creates object URLs, and listens to db:changed. Functions as a standalone privacy cartridge decoupled from body-metric siblings, revoking all blob URLs and cleaning up listeners via dispose().
 */
export default (ctx) => {
  const { van, tags, toast, navigate, db, assets, on } = ctx;
  const { section, article, div, strong, select, option, input, button, img, small } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("kine:" + s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const photos = van.state([]), urls = van.state({}), pinHash = van.state(""), open = van.state(0);
  const cmpA = van.state(""), cmpB = van.state(""), split = van.state(50);
  const init = () => db.batch(["CREATE TABLE IF NOT EXISTS kineCfg(id TEXT PRIMARY KEY,val TEXT)", "CREATE TABLE IF NOT EXISTS kinePhotos(id TEXT PRIMARY KEY,ts INTEGER,pose TEXT,hash TEXT)"], "kine").catch(() => {});
  const loadUrl = async (h) => {
    if (!h || urls.val[h] || !assets?.get) return;
    const f = await assets.get(h); if (!f) return;
    const u = URL.createObjectURL(f); cl.push(() => URL.revokeObjectURL(u)); urls.val = { ...urls.val, [h]: u };
  };
  const load = async () => {
    const [p, ph] = await Promise.all(["SELECT val FROM kineCfg WHERE id='pin'", "SELECT * FROM kinePhotos ORDER BY ts DESC LIMIT 40"].map((q) => db.query(q).catch(() => [])));
    if (p?.[0]?.val) pinHash.val = p[0].val;
    photos.val = ph || [];
    if (ph?.length && !cmpA.val) { cmpA.val = ph[ph.length - 1].hash; cmpB.val = ph[0].hash; }
  };
  const addPhoto = async (file, pose) => {
    if (!file || !assets?.put) return;
    const bm = await createImageBitmap(file), c = document.createElement("canvas");
    c.width = Math.min(900, bm.width); c.height = Math.round(bm.height * (c.width / bm.width));
    c.getContext("2d").drawImage(bm, 0, 0, c.width, c.height); bm.close();
    const bl = await new Promise((r) => c.toBlob(r, "image/webp", 0.82)), hash = await assets.put(bl);
    await db.run("INSERT OR IGNORE INTO kinePhotos VALUES(?,?,?,?)", [crypto.randomUUID(), Date.now(), pose, hash], "kine");
    await loadUrl(hash); toast("WebP saved (EXIF/GPS stripped)", "Photo");
  };
  const togglePin = async (pin) => {
    if (open.val) { open.val = 0; return; }
    const h = await sha(pin || "0000");
    if (!pinHash.val) { pinHash.val = h; await db.run("INSERT INTO kineCfg(id,val) VALUES('pin',?) ON CONFLICT(id) DO UPDATE SET val=excluded.val", [h], "kine"); open.val = 1; toast("PIN set"); }
    else if (h === pinHash.val) { open.val = 1; loadUrl(cmpA.val); loadUrl(cmpB.val); }
    else toast("Wrong PIN", "Locked", { variant: "danger" });
  };
  init().then(load); cl.push(on("db:changed", load));
  const view = () => {
    const pose = van.state("front"), pin = van.state("");
    const opts = (ph) => ph.map((x) => option({ value: x.hash }, new Date(x.ts).toLocaleDateString() + " (" + x.pose + ")"));
    return section(article({ style: card },
      div({ style: row }, strong("Private Progress Photos (WebP + EXIF Strip)"), select({ onchange: (e) => (pose.val = e.target.value) }, ...["front", "side", "back"].map((p) => option({ value: p }, p))), input({ type: "file", accept: "image/*", capture: "environment", onchange: (e) => addPhoto(e.target.files[0], pose.val) }), input({ type: "password", placeholder: "Gallery PIN", style: "width:7rem", oninput: (e) => (pin.val = e.target.value) }), button({ onclick: () => togglePin(pin.val) }, () => (open.val ? "Lock" : "Unlock"))),
      () => (!open.val ? small("Gallery PIN-locked.") : div(div({ style: row }, select({ value: cmpA.val, onchange: (e) => { cmpA.val = e.target.value; loadUrl(e.target.value); } }, ...opts(photos.val)), select({ value: cmpB.val, onchange: (e) => { cmpB.val = e.target.value; loadUrl(e.target.value); } }, ...opts(photos.val)), input({ type: "range", min: 0, max: 100, value: split.val, oninput: (e) => (split.val = +e.target.value) })), urls.val[cmpA.val] && urls.val[cmpB.val] ? div({ style: "position:relative;max-width:340px;aspect-ratio:3/4;overflow:hidden;border-radius:8px;border:1px solid var(--bd)" }, img({ src: urls.val[cmpB.val], style: "position:absolute;inset:0;width:100%;height:100%;object-fit:cover" }), img({ src: urls.val[cmpA.val], style: () => "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 " + (100 - split.val) + "% 0 0)" })) : small("Add/select 2 photos to compare.")))));
  };
  const dispose = () => cl.splice(0).forEach((f) => { try { f(); } catch {} });
  return { id: "kine-photos", dispose };
};
