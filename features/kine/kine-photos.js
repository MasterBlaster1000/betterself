/**
 * @fileoverview Manages a PIN- and biometric-protected progress photo gallery with client-side WebP conversion (stripping EXIF/GPS metadata), split-screen comparison slider, opt-in encrypted vault-backup.js export manifest registration, and safe biometric/destructive PIN-reset flows. Saves compressed assets via assets.put, persists SHA-256 PIN hashes, preferences, and photo records in SQLite kineCfg and kinePhotos, creates object URLs, listens to db:changed and vault backup events, and cleans up all URLs, registrations, secrets, and listeners via dispose().
 */
export default (ctx) => {
  const { van, tags, toast, navigate, db, native, assets, state, emit, on, registry } = ctx;
  const { section, article, div, strong, select, option, input, button, img, small, label } = tags;
  const cl = [], urlCl = [];
  const card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const warnBox = "background:rgba(217,83,79,.1);border:1px solid #d9534f;border-radius:8px;padding:.6rem;margin:.5rem 0";
  const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("kine:" + s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const b64 = (buf) => {
    let s = ""; const a = new Uint8Array(buf);
    for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const deriveKey = async (secret, salt) => {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 120000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  };
  const encryptJSON = async (obj, secret) => {
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await deriveKey(secret, salt), new TextEncoder().encode(JSON.stringify(obj)));
    return { alg: "AES-256-GCM", kdf: "PBKDF2-SHA256", iter: 120000, salt: b64(salt), iv: b64(iv), data: b64(ct) };
  };
  const decryptJSON = async (env, secret) => {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(env.iv) }, await deriveKey(secret, unb64(env.salt)), unb64(env.data));
    return JSON.parse(new TextDecoder().decode(pt));
  };

  let dead = false, activeSecret = "", regCleanup = null;
  const photos = van.state([]), urls = van.state({}), pinHash = van.state(""), open = van.state(0);
  const cmpA = van.state(""), cmpB = van.state(""), split = van.state(50);
  const bioAvail = van.state(false), bioEnabled = van.state(false);
  const backupOptIn = van.state(false), backupEncrypt = van.state(true), backupPass = van.state("");

  const revokeUrls = () => {
    urlCl.splice(0).forEach((f) => { try { f(); } catch {} });
    urls.val = {};
  };
  const init = () => db.batch([
    "CREATE TABLE IF NOT EXISTS kineCfg(id TEXT PRIMARY KEY,val TEXT)",
    "CREATE TABLE IF NOT EXISTS kinePhotos(id TEXT PRIMARY KEY,ts INTEGER,pose TEXT,hash TEXT)"
  ], "kine").catch(() => {});
  const setCfg = (id, val) => db.run("INSERT INTO kineCfg(id,val) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET val=excluded.val", [id, String(val)], "kine");

  const getBioBridge = () => {
    const cap = globalThis.Capacitor?.Plugins;
    return native?.biometric || native?.biometrics || native?.nativeBiometric || native?.BiometricAuth || cap?.NativeBiometric || cap?.BiometricAuth || cap?.Biometric || null;
  };
  const probeBio = async () => {
    const b = getBioBridge();
    if (!b) { bioAvail.val = false; return false; }
    try {
      const fn = b.isAvailable || b.checkBiometry || b.available;
      if (typeof fn !== "function") { bioAvail.val = !!(b.verifyIdentity || b.authenticate || b.verify); return bioAvail.val; }
      const r = await fn.call(b);
      const ok = r === true || r?.isAvailable === true || r?.available === true || (typeof r?.biometryType === "number" && r.biometryType > 0);
      if (!dead) bioAvail.val = ok;
      return ok;
    } catch { if (!dead) bioAvail.val = false; return false; }
  };
  const verifyBio = async (reason) => {
    const b = getBioBridge();
    if (!b) return false;
    try {
      const opts = { reason, title: "Private Progress Photos", subtitle: reason, useFallback: true, allowDeviceCredential: true };
      let r;
      if (typeof b.verifyIdentity === "function") r = await b.verifyIdentity(opts);
      else if (typeof b.authenticate === "function") r = await b.authenticate(opts);
      else if (typeof b.verify === "function") r = await b.verify(opts);
      else return false;
      if (r === false || r?.verified === false || r?.authenticated === false || r?.success === false) return false;
      return true;
    } catch { return false; }
  };

  const exportBackup = async (passphrase) => {
    if (!backupOptIn.val) return { id: "kine-photos", skipped: true, reason: "opt-out" };
    const records = photos.val.map(({ id, ts, pose, hash }) => ({ id, ts, pose, hash }));
    const blobs = [];
    if (assets?.get) {
      for (const hash of [...new Set(records.map((r) => r.hash).filter(Boolean))]) {
        const f = await assets.get(hash).catch(() => null);
        if (!f) continue;
        const buf = f.arrayBuffer ? await f.arrayBuffer() : f;
        blobs.push({ hash, mime: f.type || "image/webp", size: buf.byteLength, data: b64(buf) });
      }
    }
    if (backupEncrypt.val) {
      const secret = passphrase || backupPass.val || activeSecret;
      if (!secret) throw new Error("Unlock gallery or provide a backup passphrase to export encrypted photos.");
      return { id: "kine-photos", version: 1, encrypted: true, envelope: await encryptJSON({ records, blobs }, secret) };
    }
    return { id: "kine-photos", version: 1, encrypted: false, records, blobs };
  };

  const importBackup = async (payload, passphrase) => {
    if (!payload || payload.skipped) return 0;
    const data = payload.encrypted ? await decryptJSON(payload.envelope, passphrase || backupPass.val || activeSecret) : payload;
    const hashMap = new Map();
    if (assets?.put && Array.isArray(data?.blobs)) {
      for (const b of data.blobs) {
        if (!b?.data) continue;
        const stored = await assets.put(new Blob([unb64(b.data)], { type: b.mime || "image/webp" }));
        if (b.hash && stored) hashMap.set(b.hash, stored);
      }
    }
    let count = 0;
    for (const r of (data?.records || [])) {
      const h = hashMap.get(r.hash) || r.hash;
      if (!h) continue;
      await db.run("INSERT OR IGNORE INTO kinePhotos(id,ts,pose,hash) VALUES(?,?,?,?)", [r.id || crypto.randomUUID(), Number(r.ts) || Date.now(), r.pose || "front", h], "kine");
      count++;
    }
    if (count) { await load(); toast(`Restored ${count} progress photo(s)`, "Vault Restore"); }
    return count;
  };

  const getManifest = () => {
    const enabled = !!backupOptIn.val;
    const meta = enabled ? photos.val.map(({ id, ts, pose, hash }) => ({ id, ts, pose, hash })) : [];
    const hashes = enabled ? [...new Set(meta.map((p) => p.hash).filter(Boolean))] : [];
    return {
      id: "kine-photos",
      label: "Private Progress Photos",
      optIn: enabled,
      encrypted: !!backupEncrypt.val,
      encryption: backupEncrypt.val ? "AES-256-GCM/PBKDF2-SHA256" : "none",
      tables: enabled ? ["kinePhotos"] : [],
      metadata: meta,
      assetHashes: hashes,
      assets: hashes,
      updatedAt: Date.now(),
      exportData: exportBackup,
      importData: importBackup
    };
  };

  const syncManifest = () => {
    if (dead) return;
    const m = getManifest();
    try {
      if (state && typeof state === "object") {
        if (!state.vaultBackupManifests || typeof state.vaultBackupManifests !== "object") state.vaultBackupManifests = {};
        state.vaultBackupManifests["kine-photos"] = m;
      }
    } catch {}
    try {
      if (regCleanup) { try { regCleanup(); } catch {} regCleanup = null; }
      if (typeof registry?.register === "function") {
        const res = registry.register("vault-backup:manifest:kine-photos", m);
        if (typeof res === "function") regCleanup = res;
      } else if (typeof registry?.set === "function") {
        registry.set("vault-backup:manifest:kine-photos", m);
        regCleanup = () => registry.delete?.("vault-backup:manifest:kine-photos");
      }
    } catch {}
    try { emit?.("vault:backup:register", m); } catch {}
  };

  const loadUrl = async (h) => {
    if (!h || urls.val[h] || !assets?.get || dead) return;
    const f = await assets.get(h);
    if (!f || dead) return;
    const u = URL.createObjectURL(f);
    urlCl.push(() => URL.revokeObjectURL(u));
    urls.val = { ...urls.val, [h]: u };
  };

  const load = async () => {
    if (dead) return;
    const [cfg, ph] = await Promise.all([
      db.query("SELECT id,val FROM kineCfg").catch(() => []),
      db.query("SELECT * FROM kinePhotos ORDER BY ts DESC").catch(() => [])
    ]);
    if (dead) return;
    const map = Object.fromEntries((cfg || []).map((r) => [r.id, r.val]));
    pinHash.val = map.pin || "";
    bioEnabled.val = map.bio_enabled === "1";
    backupOptIn.val = map.backup_opt_in === "1";
    backupEncrypt.val = map.backup_encrypt !== "0";
    photos.val = ph || [];
    if (photos.val.length) {
      const valid = new Set(photos.val.map((x) => x.hash));
      if (!cmpA.val || !valid.has(cmpA.val)) cmpA.val = photos.val[photos.val.length - 1].hash;
      if (!cmpB.val || !valid.has(cmpB.val)) cmpB.val = photos.val[0].hash;
      if (open.val) { loadUrl(cmpA.val); loadUrl(cmpB.val); }
    } else { cmpA.val = ""; cmpB.val = ""; }
    syncManifest();
  };

  const addPhoto = async (file, pose) => {
    if (!file || !assets?.put) return;
    const bm = await createImageBitmap(file), c = document.createElement("canvas");
    c.width = Math.min(900, bm.width); c.height = Math.round(bm.height * (c.width / bm.width));
    c.getContext("2d").drawImage(bm, 0, 0, c.width, c.height); bm.close();
    const bl = await new Promise((r) => c.toBlob(r, "image/webp", 0.82)), hash = await assets.put(bl);
    await db.run("INSERT OR IGNORE INTO kinePhotos(id,ts,pose,hash) VALUES(?,?,?,?)", [crypto.randomUUID(), Date.now(), pose, hash], "kine");
    await load();
    if (open.val) await loadUrl(hash);
    toast("WebP saved (EXIF/GPS stripped)", "Photo");
  };

  const togglePin = async (pin) => {
    if (open.val) { open.val = 0; activeSecret = ""; revokeUrls(); return; }
    const raw = pin || "0000", h = await sha(raw);
    if (!pinHash.val) {
      pinHash.val = h; activeSecret = raw;
      await setCfg("pin", h);
      open.val = 1; loadUrl(cmpA.val); loadUrl(cmpB.val);
      toast("PIN set");
    } else if (h === pinHash.val) {
      activeSecret = raw; open.val = 1;
      loadUrl(cmpA.val); loadUrl(cmpB.val);
    } else {
      toast("Wrong PIN", "Locked", { variant: "danger" });
    }
  };

  const unlockBiometric = async () => {
    if (!bioAvail.val || !bioEnabled.val) return;
    if (await verifyBio("Unlock private progress photos")) {
      open.val = 1; loadUrl(cmpA.val); loadUrl(cmpB.val);
      toast("Unlocked via biometrics", "Gallery");
    } else {
      toast("Biometric verification canceled or failed", "Locked", { variant: "danger" });
    }
  };

  const setNewPin = async (nextPin) => {
    const clean = (nextPin || "").trim();
    if (clean.length < 4) { toast("Enter a PIN of at least 4 characters", "Invalid PIN", { variant: "danger" }); return false; }
    const h = await sha(clean);
    await setCfg("pin", h);
    pinHash.val = h; activeSecret = clean; open.val = 1;
    loadUrl(cmpA.val); loadUrl(cmpB.val);
    toast("PIN updated safely (photos preserved)", "PIN Reset");
    return true;
  };

  const toggleBio = async (want) => {
    if (want && !(await verifyBio("Enable biometric unlock and PIN recovery"))) {
      toast("Biometric check required to enable", "Biometrics", { variant: "danger" });
      return;
    }
    bioEnabled.val = !!want;
    await setCfg("bio_enabled", want ? "1" : "0");
    toast(want ? "Biometric unlock & recovery enabled" : "Biometric unlock disabled", "Security");
  };

  const toggleBackupOptIn = async (want) => {
    backupOptIn.val = !!want;
    await setCfg("backup_opt_in", want ? "1" : "0");
    syncManifest();
    toast(want ? "Photos registered with vault-backup.js manifest" : "Photos excluded from vault backup manifest", "Vault Backup");
  };

  const toggleBackupEncrypt = async (want) => {
    backupEncrypt.val = !!want;
    await setCfg("backup_encrypt", want ? "1" : "0");
    syncManifest();
    toast(want ? "Vault backup encryption enabled (AES-256-GCM)" : "Vault backup encryption disabled (opt-in plaintext)", "Vault Backup");
  };

  const destructiveReset = async (confirmText) => {
    if ((confirmText || "").trim().toUpperCase() !== "RESET") {
      toast('Type "RESET" to confirm destructive wipe', "Confirmation Required", { variant: "danger" });
      return false;
    }
    const delAsset = assets?.delete || assets?.remove || assets?.del;
    if (typeof delAsset === "function") {
      for (const p of photos.val) { if (p.hash) await Promise.resolve(delAsset.call(assets, p.hash)).catch(() => {}); }
    }
    await db.batch([
      "DELETE FROM kinePhotos",
      "DELETE FROM kineCfg WHERE id IN ('pin','bio_enabled','backup_opt_in')"
    ], "kine").catch(() => {});
    revokeUrls();
    activeSecret = ""; open.val = 0; pinHash.val = ""; photos.val = [];
    cmpA.val = ""; cmpB.val = ""; bioEnabled.val = false; backupOptIn.val = false; backupPass.val = "";
    syncManifest();
    toast("All progress photos wiped & PIN cleared. Set a new PIN to start fresh.", "Destructive Reset", { variant: "warning" });
    return true;
  };

  init().then(() => Promise.all([load(), probeBio()]));
  if (typeof on === "function") {
    cl.push(on("db:changed", load));
    cl.push(on("vault:backup:collect", (collector) => {
      const m = getManifest();
      if (typeof collector === "function") collector(m);
      else if (Array.isArray(collector)) collector.push(m);
      else if (typeof collector?.register === "function") collector.register(m);
      else if (typeof collector?.add === "function") collector.add(m);
      else if (Array.isArray(collector?.manifests)) collector.manifests.push(m);
      try { emit?.("vault:backup:manifest", m); } catch {}
    }));
    cl.push(on("vault:backup:restore", (evt) => {
      const p = evt?.id === "kine-photos" ? evt : (evt?.payloads?.["kine-photos"] || evt?.manifests?.["kine-photos"]);
      if (p) importBackup(p, evt?.passphrase).catch((e) => toast(e?.message || "Photo backup restore failed", "Vault Restore", { variant: "danger" }));
    }));
  }

  const view = () => {
    const pose = van.state("front"), pin = van.state("");
    const resetMode = van.state(false), bioResetOk = van.state(false), newPin = van.state(""), confirmTxt = van.state("");
    const opts = (ph) => ph.slice(0, 40).map((x) => option({ value: x.hash }, new Date(x.ts).toLocaleDateString() + " (" + x.pose + ")"));
    return section(article({ style: card },
      div({ style: row },
        strong("Private Progress Photos (WebP + EXIF Strip)"),
        select({ onchange: (e) => (pose.val = e.target.value) }, ...["front", "side", "back"].map((p) => option({ value: p }, p))),
        input({ type: "file", accept: "image/*", capture: "environment", onchange: (e) => { addPhoto(e.target.files[0], pose.val); e.target.value = ""; } }),
        input({ type: "password", autocomplete: "off", placeholder: "Gallery PIN", style: "width:7rem", value: () => pin.val, oninput: (e) => (pin.val = e.target.value) }),
        button({ onclick: async () => { const p = pin.val; pin.val = ""; await togglePin(p); if (open.val) { resetMode.val = false; bioResetOk.val = false; } } }, () => (open.val ? "Lock" : "Unlock")),
        () => (!open.val && pinHash.val && bioAvail.val && bioEnabled.val
          ? button({ onclick: unlockBiometric }, "Biometric Unlock")
          : ""),
        () => (pinHash.val
          ? button({ onclick: () => { resetMode.val = !resetMode.val; bioResetOk.val = false; confirmTxt.val = ""; newPin.val = ""; } }, () => (resetMode.val ? "Close Reset" : "Reset PIN"))
          : "")
      ),
      () => (!resetMode.val ? "" : div({ style: "margin-top:.5rem;padding-top:.5rem;border-top:1px solid var(--bd)" },
        () => (open.val || bioResetOk.val
          ? div({ style: row },
              strong(open.val ? "Change PIN (keeps all photos):" : "Biometric verified — set a new PIN (keeps all photos):"),
              input({ type: "password", autocomplete: "off", placeholder: "New PIN (4+ chars)", style: "width:9rem", value: () => newPin.val, oninput: (e) => (newPin.val = e.target.value) }),
              button({ onclick: async () => { if (await setNewPin(newPin.val)) { newPin.val = ""; resetMode.val = false; bioResetOk.val = false; } } }, "Save New PIN")
            )
          : div(
              () => (bioAvail.val && bioEnabled.val
                ? div({ style: row + ";margin-bottom:.5rem" },
                    button({ onclick: async () => {
                      if (await verifyBio("Verify identity to reset gallery PIN")) { bioResetOk.val = true; toast("Biometric verified. Enter a new PIN.", "Safe Reset"); }
                      else toast("Biometric check failed", "Reset", { variant: "danger" });
                    } }, "Safe Reset via Biometrics (Keeps Photos)")
                  )
                : small("Tip: Enable native biometric unlock while unlocked for non-destructive PIN recovery.")),
              div({ style: warnBox },
                div(strong("Warning: Destructive PIN Reset")),
                small("Without your PIN or native biometric verification, resetting the PIN will permanently delete all stored progress photo records and wipe local OPFS photo assets to protect privacy. This cannot be undone unless you have an exported Vault Backup."),
                div({ style: row + ";margin-top:.45rem" },
                  input({ type: "text", autocomplete: "off", placeholder: 'Type RESET to confirm', style: "width:10rem", value: () => confirmTxt.val, oninput: (e) => (confirmTxt.val = e.target.value) }),
                  button({ style: "background:#d9534f;color:#fff;border-color:#d9534f", onclick: async () => {
                    if (await destructiveReset(confirmTxt.val)) { confirmTxt.val = ""; resetMode.val = false; }
                  } }, "Wipe Photos & Reset PIN")
                )
              )
            ))
      )),
      () => (!open.val
        ? small("Gallery PIN-locked.")
        : div(
            div({ style: row + ";margin-top:.5rem" },
              select({ value: cmpA.val, onchange: (e) => { cmpA.val = e.target.value; loadUrl(e.target.value); } }, ...opts(photos.val)),
              select({ value: cmpB.val, onchange: (e) => { cmpB.val = e.target.value; loadUrl(e.target.value); } }, ...opts(photos.val)),
              input({ type: "range", min: 0, max: 100, value: split.val, oninput: (e) => (split.val = +e.target.value) })
            ),
            urls.val[cmpA.val] && urls.val[cmpB.val]
              ? div({ style: "position:relative;max-width:340px;aspect-ratio:3/4;overflow:hidden;border-radius:8px;border:1px solid var(--bd);margin:.5rem 0" },
                  img({ src: urls.val[cmpB.val], style: "position:absolute;inset:0;width:100%;height:100%;object-fit:cover" }),
                  img({ src: urls.val[cmpA.val], style: () => "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 " + (100 - split.val) + "% 0 0)" })
                )
              : small("Add/select 2 photos to compare."),
            div({ style: "margin-top:.6rem;padding-top:.5rem;border-top:1px solid var(--bd)" },
              div({ style: row },
                label({ style: row },
                  input({ type: "checkbox", checked: () => backupOptIn.val, onchange: (e) => toggleBackupOptIn(e.target.checked) }),
                  small(() => `Vault Backup opt-in (${backupOptIn.val ? photos.val.length + " photo hash(es) registered" : "excluded"})`)
                ),
                () => (!backupOptIn.val ? "" : label({ style: row },
                  input({ type: "checkbox", checked: () => backupEncrypt.val, onchange: (e) => toggleBackupEncrypt(e.target.checked) }),
                  small("Encrypt export (AES-256-GCM)")
                )),
                () => (!backupOptIn.val || !backupEncrypt.val ? "" : input({
                  type: "password", autocomplete: "off", placeholder: "Backup passphrase (defaults to PIN)", style: "width:13rem",
                  value: () => backupPass.val, oninput: (e) => (backupPass.val = e.target.value)
                })),
                () => (!bioAvail.val ? "" : label({ style: row },
                  input({ type: "checkbox", checked: () => bioEnabled.val, onchange: (e) => toggleBio(e.target.checked) }),
                  small("Biometric unlock & PIN recovery")
                ))
              )
            )
          ))
    ));
  };

  const dispose = () => {
    dead = true;
    activeSecret = "";
    backupPass.val = "";
    revokeUrls();
    try { if (state?.vaultBackupManifests) delete state.vaultBackupManifests["kine-photos"]; } catch {}
    if (regCleanup) { try { regCleanup(); } catch {} regCleanup = null; }
    try { emit?.("vault:backup:unregister", { id: "kine-photos" }); } catch {}
    cl.splice(0).forEach((f) => { try { f(); } catch {} });
  };

  return { id: "kine-photos", view, dispose };
};
