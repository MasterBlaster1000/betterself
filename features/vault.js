/**
 * @fileoverview Defines the `vault` cartridge, registering the "Vault & Display" configuration drawer and system commands.
 * Surfaces mesh pairing controls, outbox flush triggers, live OPFS storage quota breakdowns (comparing SQLite mirror usage against media assets),
 * a one-tap backup trigger for `vault-backup.js`, a "Modules & Packs" manager for opt-in packs (`pro-lab`, `studio`, `social`) and onboarding personas
 * (`Runner`, `Strength Lifter`, `Holistic Health`, `Power User`), and theme switching with full listener/timer cleanup on `dispose()`.
 */
export default ({ van, tags, db, state, emit, on, toast, navigate, registry }) => {
  const { div, label, input, button, small, hr } = tags;
  const strong = tags.strong || ((...args) => div({ style: "font-weight:600" }, ...args));
  const span = tags.span || div;
  const makeState = (init) => (van?.state ? van.state(init) : { val: init });

  const STORAGE_KEYS = {
    filters: "module_filters",
    packs: "enabled_packs",
    modules: "enabled_modules",
    persona: "onboarding_persona"
  };

  const OPT_IN_PACKS = [
    { id: "pro-lab", label: "Pro Lab", hint: "Telemetry, biomarkers & lab tools" },
    { id: "studio", label: "Studio", hint: "Form media, routines & creator suite" },
    { id: "social", label: "Social", hint: "Clubs, challenges & shared feeds" }
  ];
  const PACK_IDS = new Set(OPT_IN_PACKS.map((p) => p.id));
  const PROTECTED_IDS = new Set(["vault", "vault-backup"]);

  const PERSONAS = [
    {
      id: "runner",
      label: "Runner",
      packs: ["social"],
      modules: ["runs", "cardio", "routes", "pacing", "hydration", "recovery", "vitals"],
      match: /(run|cardio|pace|route|gps|endurance|stride|hydrat|recover|vital|timer)/i
    },
    {
      id: "strength-lifter",
      label: "Strength Lifter",
      packs: ["studio"],
      modules: ["strength", "workouts", "lifts", "timers", "nutrition", "macros", "body-comp"],
      match: /(strength|workout|lift|gym|barbell|set|rep|timer|nutrit|macro|protein|body)/i
    },
    {
      id: "holistic-health",
      label: "Holistic Health",
      packs: [],
      modules: ["habits", "sleep", "mindfulness", "journal", "nutrition", "hydration", "vitals", "recovery"],
      match: /(habit|sleep|mind|breath|meditat|journal|mood|nutrit|hydrat|vital|recover|wellness)/i
    },
    {
      id: "power-user",
      label: "Power User",
      packs: ["pro-lab", "studio", "social"],
      modules: ["*"],
      match: /.*/
    }
  ];
  const PERSONA_MAP = Object.fromEntries(PERSONAS.map((p) => [p.id, p]));

  let disposed = false;
  const unsubs = [];
  const timers = new Set();
  const moduleCache = new Map();

  const safeParse = (raw, fallback) => {
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  };

  const readRegistryEntries = () => {
    if (!registry) return [];
    if (registry instanceof Map || typeof registry.entries === "function") {
      return [...registry.entries()];
    }
    if (typeof registry.list === "function") {
      return (registry.list() || []).map((m) => [m?.id || String(m), m]);
    }
    if (Array.isArray(registry)) {
      return registry.map((m) => [m?.id || String(m), m]);
    }
    if (typeof registry === "object") {
      const source = registry.cartridges || registry.modules || registry;
      if (source instanceof Map) return [...source.entries()];
      return Object.entries(source).filter(([, v]) => v && typeof v !== "function");
    }
    return [];
  };

  const getRegistered = (id) => {
    if (!registry) return null;
    if (typeof registry.get === "function") return registry.get(id) || null;
    for (const [regId, mod] of readRegistryEntries()) {
      if (regId === id) return mod;
    }
    return null;
  };

  const isRegistered = (id) => Boolean(getRegistered(id));

  const snapshotRegistryModules = () => {
    const discovered = [];
    for (const [id, mod] of readRegistryEntries()) {
      if (!id || PROTECTED_IDS.has(id) || PACK_IDS.has(id) || mod?.system || mod?.required) continue;
      if (mod?.pack && PACK_IDS.has(mod.pack)) continue;
      moduleCache.set(id, mod);
      discovered.push({
        id,
        label: mod?.tab?.label || mod?.drawer?.label || mod?.label || id
      });
    }
    for (const [id, mod] of moduleCache.entries()) {
      if (!discovered.some((d) => d.id === id)) {
        discovered.push({
          id,
          label: mod?.tab?.label || mod?.drawer?.label || mod?.label || id
        });
      }
    }
    return discovered;
  };

  const loadInitialFilters = () => {
    const saved = safeParse(localStorage.getItem(STORAGE_KEYS.filters), null);
    const savedPacks = safeParse(localStorage.getItem(STORAGE_KEYS.packs), null);
    const savedModules = safeParse(localStorage.getItem(STORAGE_KEYS.modules), null);
    const savedPersona = localStorage.getItem(STORAGE_KEYS.persona);

    const regPluggedPacks = OPT_IN_PACKS.filter((p) => isRegistered(p.id)).map((p) => p.id);
    const rawPacks = Array.isArray(saved?.packs)
      ? saved.packs
      : Array.isArray(savedPacks)
        ? savedPacks
        : regPluggedPacks;

    const packs = [...new Set(rawPacks.filter((id) => PACK_IDS.has(id)))];
    const persona = saved?.persona || savedPersona || "custom";
    const defaultModules = PERSONA_MAP[persona]?.modules || ["*"];
    const rawModules = Array.isArray(saved?.modules)
      ? saved.modules
      : Array.isArray(savedModules)
        ? savedModules.filter((id) => !PACK_IDS.has(id))
        : defaultModules;

    return {
      persona: PERSONA_MAP[persona] ? persona : "custom",
      packs,
      modules: [...new Set(rawModules)]
    };
  };

  const initial = loadInitialFilters();
  const activePersona = makeState(initial.persona);
  const enabledPacks = makeState(initial.packs);
  const enabledModules = makeState(initial.modules);
  const discoveredModules = makeState(snapshotRegistryModules());
  const mirrorRev = makeState(localStorage.getItem("mirror_rev") || "none");
  const backupBusy = makeState(false);
  const storageStats = makeState({
    scanning: false,
    supported: typeof navigator !== "undefined" && Boolean(navigator.storage),
    sqliteBytes: 0,
    sqliteFiles: 0,
    mediaBytes: 0,
    mediaFiles: 0,
    otherBytes: 0,
    usageBytes: 0,
    quotaBytes: 0,
    error: ""
  });

  const persistModuleFilters = (personaId, packs, modules) => {
    const disabledPacks = OPT_IN_PACKS.map((p) => p.id).filter((id) => !packs.includes(id));
    const discoveredIds = discoveredModules.val.map((m) => m.id);
    const allowAll = modules.includes("*");
    const disabledModules = allowAll ? [] : discoveredIds.filter((id) => !modules.includes(id));
    const payload = {
      persona: personaId,
      packs,
      modules,
      disabled: [...disabledPacks, ...disabledModules],
      updatedAt: Date.now()
    };
    localStorage.setItem(STORAGE_KEYS.filters, JSON.stringify(payload));
    localStorage.setItem(STORAGE_KEYS.packs, JSON.stringify(packs));
    localStorage.setItem(STORAGE_KEYS.modules, JSON.stringify([...new Set([...modules, ...packs])]));
    localStorage.setItem(STORAGE_KEYS.persona, personaId);
    emit?.("modules:changed", payload);
  };

  const invokePlug = async (id, extraFallbacks = []) => {
    if (typeof window === "undefined" || typeof window.plug !== "function") return null;
    const candidates = [id, ...extraFallbacks];
    if (!id.endsWith(".js")) {
      candidates.push(`./${id}.js`, `${id}.js`, `./packs/${id}.js`);
    }
    if (moduleCache.has(id)) candidates.push(moduleCache.get(id));
    let lastErr;
    for (const candidate of candidates) {
      try {
        return await window.plug(candidate);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr;
  };

  const invokeUnplug = async (id) => {
    if (!id || PROTECTED_IDS.has(id) && id === "vault") return;
    if (typeof window !== "undefined" && typeof window.unplug === "function") {
      await window.unplug(id);
    }
    for (const [regId, mod] of readRegistryEntries()) {
      if (regId !== "vault" && regId !== id && mod?.pack === id && typeof window?.unplug === "function") {
        await window.unplug(regId);
      }
    }
  };

  const togglePack = async (packId, nextEnabled) => {
    const current = new Set(enabledPacks.val);
    if (nextEnabled) current.add(packId);
    else current.delete(packId);
    const nextPacks = OPT_IN_PACKS.map((p) => p.id).filter((id) => current.has(id));

    enabledPacks.val = nextPacks;
    const currentPersona = PERSONA_MAP[activePersona.val];
    const stillMatchesPersona =
      currentPersona &&
      currentPersona.packs.length === nextPacks.length &&
      currentPersona.packs.every((id) => current.has(id));
    const nextPersona = stillMatchesPersona ? currentPersona.id : "custom";
    activePersona.val = nextPersona;
    persistModuleFilters(nextPersona, nextPacks, enabledModules.val);

    const packLabel = OPT_IN_PACKS.find((p) => p.id === packId)?.label || packId;
    try {
      if (nextEnabled) {
        await invokePlug(packId);
        if (!disposed) {
          discoveredModules.val = snapshotRegistryModules();
          toast?.(`Enabled ${packLabel}`, "Vault");
        }
      } else {
        await invokeUnplug(packId);
        if (!disposed) toast?.(`Disabled ${packLabel}`, "Vault");
      }
    } catch (err) {
      if (!disposed) toast?.(`${packLabel} filter saved (${err?.message || "offline"})`, "Vault");
    }
  };

  const toggleDiscoveredModule = async (modId, nextEnabled) => {
    const knownIds = discoveredModules.val.map((m) => m.id);
    const base = enabledModules.val.includes("*")
      ? new Set([...knownIds, ...enabledModules.val.filter((m) => m !== "*")])
      : new Set(enabledModules.val);

    if (nextEnabled) base.add(modId);
    else base.delete(modId);

    const nextModules = [...base];
    enabledModules.val = nextModules;
    activePersona.val = "custom";
    persistModuleFilters("custom", enabledPacks.val, nextModules);

    try {
      if (nextEnabled) await invokePlug(modId);
      else await invokeUnplug(modId);
      if (!disposed) toast?.(`${nextEnabled ? "Plugged" : "Unplugged"} ${modId}`, "Vault");
    } catch (err) {
      if (!disposed) toast?.(`Module filter saved (${err?.message || modId})`, "Vault");
    }
  };

  const applyPersona = async (persona) => {
    const known = snapshotRegistryModules();
    discoveredModules.val = known;

    const nextPacks = [...persona.packs];
    const matchedKnown = known
      .filter((m) => persona.modules.includes("*") || persona.modules.includes(m.id) || persona.match.test(m.id) || persona.match.test(m.label))
      .map((m) => m.id);
    const nextModules = persona.modules.includes("*")
      ? ["*"]
      : [...new Set([...persona.modules, ...matchedKnown])];

    activePersona.val = persona.id;
    enabledPacks.val = nextPacks;
    enabledModules.val = nextModules;
    persistModuleFilters(persona.id, nextPacks, nextModules);

    const warnings = [];
    for (const pack of OPT_IN_PACKS) {
      const shouldEnable = nextPacks.includes(pack.id);
      try {
        if (shouldEnable) {
          if (!isRegistered(pack.id)) await invokePlug(pack.id);
        } else {
          await invokeUnplug(pack.id);
        }
      } catch {
        warnings.push(pack.id);
      }
    }

    for (const mod of known) {
      const shouldEnable = nextModules.includes("*") || nextModules.includes(mod.id);
      try {
        if (shouldEnable) {
          if (!isRegistered(mod.id)) await invokePlug(mod.id);
        } else {
          await invokeUnplug(mod.id);
        }
      } catch {
        warnings.push(mod.id);
      }
    }

    if (!disposed) {
      discoveredModules.val = snapshotRegistryModules();
      const suffix = warnings.length ? ` (${warnings.join(", ")} queued)` : "";
      toast?.(`Persona applied: ${persona.label}${suffix}`, "Vault");
    }
  };

  const SQLITE_PATH_RE = /(^|\/)(\.?opfs-sahpool|sqlite|db|mirror)(\/|$)|\.(sqlite3?|db3?|wal|shm|journal)$|(-wal|-shm|-journal)$|mirror/i;
  const MEDIA_PATH_RE = /(^|\/)(assets?|media|blobs?|photos?|images?|videos?|audio|studio|captures?|recordings?)(\/|$)|\.(png|jpe?g|webp|avif|gif|svg|heic|bmp|ico|mp4|webm|mov|m4v|mkv|mp3|m4a|wav|ogg|aac|flac|opus)$/i;

  const fmtBytes = (bytes) => {
    const n = Number(bytes) || 0;
    if (n <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    const idx = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
    const val = n / (1024 ** idx);
    return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(val >= 10 ? 1 : 2)} ${units[idx]}`;
  };

  const probeSqliteBytesFallback = async () => {
    if (!db) return 0;
    const sql = "SELECT page_count * page_size AS size FROM pragma_page_count(), pragma_page_size()";
    try {
      if (typeof db.get === "function") {
        const row = await db.get(sql);
        return Number(row?.size ?? row?.[0] ?? 0);
      }
      if (typeof db.query === "function") {
        const rows = await db.query(sql);
        const first = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
        return Number(first?.size ?? first?.[0] ?? 0);
      }
    } catch {
      return 0;
    }
    return 0;
  };

  let scanInFlight = null;
  let lastScanAt = 0;

  const refreshOpfsQuota = async () => {
    if (disposed) return;
    if (scanInFlight) return scanInFlight;

    scanInFlight = (async () => {
      if (typeof navigator === "undefined" || !navigator.storage) {
        if (!disposed) {
          storageStats.val = { ...storageStats.val, scanning: false, supported: false };
        }
        return;
      }

      storageStats.val = { ...storageStats.val, scanning: true, error: "" };
      let sqliteBytes = 0;
      let sqliteFiles = 0;
      let mediaBytes = 0;
      let mediaFiles = 0;
      let otherBytes = 0;
      let usageBytes = 0;
      let quotaBytes = 0;

      try {
        if (typeof navigator.storage.estimate === "function") {
          const est = await navigator.storage.estimate();
          usageBytes = Number(est?.usage || 0);
          quotaBytes = Number(est?.quota || 0);
        }

        if (typeof navigator.storage.getDirectory === "function") {
          const root = await navigator.storage.getDirectory();
          const walk = async (dirHandle, prefix, depth) => {
            if (!dirHandle || depth > 10 || disposed) return;
            const iter = typeof dirHandle.entries === "function" ? dirHandle.entries() : dirHandle;
            if (!iter || typeof iter[Symbol.asyncIterator] !== "function") return;
            for await (const item of iter) {
              if (disposed) return;
              const [name, handle] = Array.isArray(item) ? item : [item?.name, item];
              if (!handle || !name) continue;
              const relPath = prefix ? `${prefix}/${name}` : name;
              if (handle.kind === "directory") {
                try {
                  await walk(handle, relPath, depth + 1);
                } catch {
                  // Ignore inaccessible directory handles
                }
              } else if (handle.kind === "file") {
                let size = 0;
                try {
                  const file = await handle.getFile();
                  size = Number(file?.size || 0);
                } catch {
                  size = 0;
                }
                if (SQLITE_PATH_RE.test(relPath)) {
                  sqliteBytes += size;
                  sqliteFiles += 1;
                } else if (MEDIA_PATH_RE.test(relPath)) {
                  mediaBytes += size;
                  mediaFiles += 1;
                } else {
                  otherBytes += size;
                }
              }
            }
          };
          await walk(root, "", 0);
        }

        if (sqliteBytes === 0) {
          const fallbackSize = await probeSqliteBytesFallback();
          if (fallbackSize > 0) {
            sqliteBytes = fallbackSize;
            sqliteFiles = Math.max(sqliteFiles, 1);
          }
        }

        const trackedTotal = sqliteBytes + mediaBytes + otherBytes;
        const effectiveUsage = Math.max(usageBytes, trackedTotal);
        lastScanAt = Date.now();

        if (!disposed) {
          mirrorRev.val = localStorage.getItem("mirror_rev") || "none";
          storageStats.val = {
            scanning: false,
            supported: true,
            sqliteBytes,
            sqliteFiles,
            mediaBytes,
            mediaFiles,
            otherBytes,
            usageBytes: effectiveUsage,
            quotaBytes,
            error: ""
          };
        }
      } catch (err) {
        if (!disposed) {
          storageStats.val = {
            ...storageStats.val,
            scanning: false,
            error: err?.message || "Unable to inspect OPFS"
          };
        }
      } finally {
        scanInFlight = null;
      }
    })();

    return scanInFlight;
  };

  const scheduleRefresh = (delayMs = 250) => {
    if (disposed) return;
    const tid = setTimeout(() => {
      timers.delete(tid);
      refreshOpfsQuota();
    }, delayMs);
    timers.add(tid);
  };

  const triggerVaultBackup = async () => {
    if (backupBusy.val || disposed) return;
    backupBusy.val = true;
    try {
      const prior = getRegistered("vault-backup");
      const plugged = await invokePlug("vault-backup.js", ["./vault-backup.js", "vault-backup"]);
      if (disposed) return;
      const mod = plugged || getRegistered("vault-backup") || prior;

      if (typeof mod === "function") {
        await mod();
      } else if (typeof mod?.backup === "function") {
        await mod.backup();
      } else if (typeof mod?.export === "function") {
        await mod.export();
      } else if (typeof mod?.run === "function") {
        await mod.run();
      } else if (!mod?.view && !mod?.tab && !mod?.drawer && typeof mod?.command?.[0]?.run === "function") {
        await mod.command[0].run();
      } else if ((mod?.view || mod?.tab || mod?.route) && typeof navigate === "function") {
        navigate(mod.id || "vault-backup");
      } else {
        emit?.("vault:backup");
      }

      if (!disposed) {
        toast?.("Vault backup triggered", "Vault");
        scheduleRefresh(400);
      }
    } catch (err) {
      if (!disposed) {
        toast?.(`Backup error: ${err?.message || "vault-backup.js failed"}`, "Vault");
      }
    } finally {
      if (!disposed) backupBusy.val = false;
    }
  };

  const toggleTheme = () => {
    const next = getComputedStyle(document.documentElement).colorScheme.includes("dark") ? "light" : "dark";
    document.documentElement.style.colorScheme = next;
    localStorage.setItem("ui_theme", next);
  };

  if (typeof on === "function") {
    for (const evt of ["outbox:flush", "mirror:sync", "assets:changed"]) {
      const off = on(evt, () => scheduleRefresh(300));
      if (typeof off === "function") unsubs.push(off);
    }
  }

  const onStorageChange = (e) => {
    if (disposed) return;
    if (!e.key || e.key === "mirror_rev") {
      mirrorRev.val = localStorage.getItem("mirror_rev") || "none";
    }
    if (!e.key || Object.values(STORAGE_KEYS).includes(e.key)) {
      const synced = loadInitialFilters();
      activePersona.val = synced.persona;
      enabledPacks.val = synced.packs;
      enabledModules.val = synced.modules;
    }
  };

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", onStorageChange);
  }

  refreshOpfsQuota();

  return {
    id: "vault",
    drawer: {
      label: "Vault & Display",
      icon: "⚙",
      view: () => {
        if (Date.now() - lastScanAt > 5000) scheduleRefresh(20);
        discoveredModules.val = snapshotRegistryModules();

        return div({ style: "display:grid;gap:.75rem" },
          small(() => state.phoneId.val ? `Connected: ${state.phoneId.val.slice(0, 10)}…` : `Offline · Outbox queued: ${state.outboxCount.val}`),
          small(() => `OPFS Mirror Rev: ${mirrorRev.val && mirrorRev.val !== "none" ? mirrorRev.val : (localStorage.getItem("mirror_rev") || "none")}`),
          label("Room ID", input({ value: state.roomId.val, oninput: (e) => { state.roomId.val = e.target.value; } })),
          label("Secret", input({ type: "password", value: state.secret.val, oninput: (e) => { state.secret.val = e.target.value; } })),
          button({
            onclick: () => {
              localStorage.setItem("pair_room", state.roomId.val);
              localStorage.setItem("pair_secret", state.secret.val);
              emit("mesh:reconnect");
              toast("Reconnecting…", "Vault");
            }
          }, "Save & Reconnect"),
          button({ onclick: () => emit("outbox:flush") }, "Flush Offline Outbox"),

          hr(),

          div({ style: "display:grid;gap:.5rem" },
            div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem" },
              strong("OPFS Storage & Backup"),
              button({
                style: "padding:.15rem .45rem;font-size:.75rem",
                disabled: () => storageStats.val.scanning,
                onclick: () => refreshOpfsQuota()
              }, () => (storageStats.val.scanning ? "Scanning…" : "↻ Refresh"))
            ),
            small(() => {
              const s = storageStats.val;
              if (!s.supported) return "OPFS quota API unavailable in this browser.";
              if (s.error) return `OPFS status: ${s.error}`;
              const pct = s.quotaBytes > 0 ? ((s.usageBytes / s.quotaBytes) * 100).toFixed(2) : "0.00";
              return `Quota Used: ${fmtBytes(s.usageBytes)} / ${s.quotaBytes > 0 ? fmtBytes(s.quotaBytes) : "—"} (${pct}%)`;
            }),
            div({
              style: "display:flex;height:8px;border-radius:4px;overflow:hidden;background:rgba(128,128,128,.22)"
            },
              div({
                title: "SQLite Mirror",
                style: () => {
                  const s = storageStats.val;
                  const denom = Math.max(s.sqliteBytes + s.mediaBytes + s.otherBytes, 1);
                  const pct = s.sqliteBytes > 0 ? Math.max((s.sqliteBytes / denom) * 100, 3) : 0;
                  return `width:${pct}%;background:#3b82f6;transition:width .2s ease`;
                }
              }),
              div({
                title: "Media Assets",
                style: () => {
                  const s = storageStats.val;
                  const denom = Math.max(s.sqliteBytes + s.mediaBytes + s.otherBytes, 1);
                  const pct = s.mediaBytes > 0 ? Math.max((s.mediaBytes / denom) * 100, 3) : 0;
                  return `width:${pct}%;background:#10b981;transition:width .2s ease`;
                }
              })
            ),
            div({ style: "display:grid;grid-template-columns:1fr 1fr;gap:.5rem;font-size:.8rem" },
              div({ style: "padding:.4rem .5rem;border:1px solid rgba(128,128,128,.3);border-radius:6px" },
                div({ style: "display:flex;align-items:center;gap:.35rem;font-weight:600" },
                  span({ style: "display:inline-block;width:8px;height:8px;border-radius:50%;background:#3b82f6" }),
                  span("SQLite Mirror")
                ),
                small(() => {
                  const s = storageStats.val;
                  const compared = s.sqliteBytes + s.mediaBytes;
                  const share = compared > 0 ? Math.round((s.sqliteBytes / compared) * 100) : 0;
                  return `${fmtBytes(s.sqliteBytes)} (${share}%) · ${s.sqliteFiles} file${s.sqliteFiles === 1 ? "" : "s"}`;
                })
              ),
              div({ style: "padding:.4rem .5rem;border:1px solid rgba(128,128,128,.3);border-radius:6px" },
                div({ style: "display:flex;align-items:center;gap:.35rem;font-weight:600" },
                  span({ style: "display:inline-block;width:8px;height:8px;border-radius:50%;background:#10b981" }),
                  span("Media Assets")
                ),
                small(() => {
                  const s = storageStats.val;
                  const compared = s.sqliteBytes + s.mediaBytes;
                  const share = compared > 0 ? Math.round((s.mediaBytes / compared) * 100) : 0;
                  return `${fmtBytes(s.mediaBytes)} (${share}%) · ${s.mediaFiles} file${s.mediaFiles === 1 ? "" : "s"}`;
                })
              )
            ),
            small(() => {
              const { sqliteBytes, mediaBytes, otherBytes } = storageStats.val;
              if (sqliteBytes === 0 && mediaBytes === 0) {
                return otherBytes > 0
                  ? `Other OPFS files: ${fmtBytes(otherBytes)} (no mirror or media files yet)`
                  : "Comparison: 0 B SQLite mirror vs 0 B media assets";
              }
              if (mediaBytes > sqliteBytes) {
                const ratio = sqliteBytes > 0 ? `${(mediaBytes / sqliteBytes).toFixed(1)}×` : `${fmtBytes(mediaBytes)} above`;
                return `Media assets use ${ratio} SQLite mirror storage`;
              }
              if (sqliteBytes > mediaBytes) {
                const ratio = mediaBytes > 0 ? `${(sqliteBytes / mediaBytes).toFixed(1)}×` : `${fmtBytes(sqliteBytes)} above`;
                return `SQLite mirror uses ${ratio} media asset storage`;
              }
              return "SQLite mirror and media assets use equal OPFS space";
            }),
            button({
              disabled: () => backupBusy.val,
              onclick: triggerVaultBackup
            }, () => (backupBusy.val ? "Running Vault Backup…" : "Backup Vault (vault-backup.js)"))
          ),

          hr(),

          div({ style: "display:grid;gap:.55rem" },
            div({ style: "display:flex;justify-content:space-between;align-items:baseline;gap:.5rem" },
              strong("Modules & Packs"),
              small(() => `Persona: ${PERSONA_MAP[activePersona.val]?.label || "Custom"}`)
            ),
            small("Onboarding Persona"),
            div({ style: "display:grid;grid-template-columns:1fr 1fr;gap:.4rem" },
              ...PERSONAS.map((persona) =>
                button({
                  "aria-pressed": () => String(activePersona.val === persona.id),
                  style: () =>
                    activePersona.val === persona.id
                      ? "font-weight:600;border:2px solid currentColor;padding:.35rem .45rem"
                      : "opacity:.85;border:1px solid rgba(128,128,128,.35);padding:.35rem .45rem",
                  onclick: () => applyPersona(persona)
                }, persona.label)
              )
            ),
            small("Opt-in Packs"),
            div({ style: "display:grid;gap:.35rem" },
              ...OPT_IN_PACKS.map((pack) =>
                label({
                  style: "display:flex;align-items:center;justify-content:space-between;gap:.5rem;padding:.35rem .5rem;border:1px solid rgba(128,128,128,.28);border-radius:6px;cursor:pointer"
                },
                  div({ style: "display:grid" },
                    span({ style: "font-weight:500" }, `${pack.label} (${pack.id})`),
                    small({ style: "opacity:.75" }, pack.hint)
                  ),
                  input({
                    type: "checkbox",
                    checked: () => enabledPacks.val.includes(pack.id),
                    onchange: (e) => togglePack(pack.id, e.target.checked)
                  })
                )
              )
            ),
            () => {
              const mods = discoveredModules.val;
              if (!mods.length) return span({ style: "display:none" });
              return div({ style: "display:grid;gap:.35rem" },
                small("Registered Modules"),
                ...mods.map((mod) =>
                  label({
                    style: "display:flex;align-items:center;justify-content:space-between;gap:.5rem;padding:.25rem .5rem;border:1px solid rgba(128,128,128,.2);border-radius:6px;cursor:pointer"
                  },
                    span(mod.label),
                    input({
                      type: "checkbox",
                      checked: () => enabledModules.val.includes("*") || enabledModules.val.includes(mod.id),
                      onchange: (e) => toggleDiscoveredModule(mod.id, e.target.checked)
                    })
                  )
                )
              );
            },
            small(() => {
              const packsText = enabledPacks.val.length ? enabledPacks.val.join(", ") : "none";
              const modsText = enabledModules.val.includes("*") ? "all core modules" : (enabledModules.val.join(", ") || "core only");
              return `Active filters · Packs: ${packsText} · Modules: ${modsText}`;
            })
          ),

          hr(),

          button({ onclick: toggleTheme }, "Toggle Light / Dark")
        );
      }
    },
    command: [
      { label: "Toggle Light / Dark Theme", group: "System", run: toggleTheme },
      { label: "Backup Vault (vault-backup.js)", group: "System", run: triggerVaultBackup }
    ],
    dispose() {
      disposed = true;
      while (unsubs.length) {
        const off = unsubs.pop();
        try {
          off();
        } catch {
          // Ignore listener teardown errors
        }
      }
      for (const tid of timers) {
        clearTimeout(tid);
      }
      timers.clear();
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("storage", onStorageChange);
      }
      moduleCache.clear();
    }
  };
};
