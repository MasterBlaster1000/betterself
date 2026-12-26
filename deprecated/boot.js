/**
 * @fileoverview Is the microkernel entry point that parses the declarative JSON manifest from `#app`, gates opt-in cartridge packs via `localStorage`, and composes the core, mesh, UI, and plugin subsystems.
 * It constructs the frozen `ctx` dependency container—exposing canonical `ctx.events` and reactive `ctx.capabilities` registries—and awaits sequential discovery and initialization of enabled module directories.
 * As boot-time side effects, it updates `document.title`, initiates the P2P mesh connection via `createMesh`, registers runtime hot-plug hooks on `window`, and mounts the active shell cartridge to `document.body`.
 */
import van from "van";
import { createCore } from "./core.js";
import { createMesh } from "./mesh.js";
import { createUI, mountShell } from "./ui.js";
import { bootPlugins } from "./plug.js";

const DEFAULT_OPT_IN_PACKS = Object.freeze(["pro-lab", "studio", "social"]);
const PACKS_STORAGE_KEYS = Object.freeze([
  "zcp:packs",
  "zcp:enabledPacks",
  "zcp:enabled-packs",
  "zcp:cartridge-packs",
  "pocket:packs",
  "pocket:enabledPacks",
  "enabledPacks",
  "enabled_packs",
  "enabled-packs",
  "cartridgePacks",
  "cartridge_packs",
  "packs",
]);
const DISCOVERY_FIELDS = Object.freeze([
  "dirs",
  "directories",
  "moduleDirs",
  "pluginDirs",
  "cartridgeDirs",
  "packDirs",
  "modules",
  "plugins",
  "packs",
  "cartridges",
  "paths",
  "sources",
]);
const BASE_CAPABILITY_KEYS = Object.freeze([
  "hasCompanion",
  "hasHealthSync",
  "hasTranscriber",
  "hasProLab",
  "hasStudio",
  "hasSocial",
]);

const toPackId = (value) =>
  String(value ?? "")
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const toCapSlug = (value) =>
  String(value ?? "")
    .trim()
    .replace(/^has(?=[A-Z_-])/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const toHasKey = (value) => {
  const slug = toCapSlug(value);
  if (!slug) return "";
  return (
    "has" +
    slug
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join("")
  );
};

const isTruthyFlag = (val) =>
  val === true ||
  val === 1 ||
  val === "true" ||
  val === "1" ||
  (typeof val === "object" && val !== null && isTruthyFlag(val.enabled));

const isFalsyFlag = (val) =>
  val === false ||
  val === 0 ||
  val === "false" ||
  val === "0" ||
  (typeof val === "object" && val !== null && isFalsyFlag(val.enabled));

const applyStoredPacksValue = (raw, enabled) => {
  let parsed = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      for (const token of trimmed.split(/[,;\s]+/)) {
        const id = toPackId(token);
        if (id && id !== "false" && id !== "0" && id !== "none" && id !== "null") {
          enabled.add(id);
        }
      }
      return;
    }
  }

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (typeof item === "string") {
        const id = toPackId(item);
        if (id) enabled.add(id);
      } else if (item && typeof item === "object") {
        const id = toPackId(item.id ?? item.pack ?? item.name ?? item.slug);
        if (id && !isFalsyFlag(item)) enabled.add(id);
      }
    }
    return;
  }

  if (parsed && typeof parsed === "object") {
    const nested = parsed.enabledPacks ?? parsed.packs ?? parsed.enabled;
    if (nested !== undefined) {
      applyStoredPacksValue(nested, enabled);
      return;
    }
    for (const [key, val] of Object.entries(parsed)) {
      const id = toPackId(key);
      if (!id) continue;
      if (isTruthyFlag(val)) enabled.add(id);
      else if (isFalsyFlag(val)) enabled.delete(id);
    }
  } else if (typeof parsed === "string") {
    applyStoredPacksValue(parsed, enabled);
  }
};

const readEnabledPacks = (manifest, optInSet) => {
  const enabled = new Set();
  const appNs = toPackId(manifest?.id ?? manifest?.slug ?? manifest?.storagePrefix ?? manifest?.name);
  const candidateKeys = [
    manifest?.packsStorageKey,
    manifest?.packsKey,
    manifest?.enabledPacksKey,
    ...(appNs
      ? [
          `${appNs}:packs`,
          `${appNs}:enabledPacks`,
          `${appNs}:enabled-packs`,
          `${appNs}:cartridge-packs`,
          `${appNs}.packs`,
        ]
      : []),
    ...PACKS_STORAGE_KEYS,
  ].filter((key, idx, arr) => typeof key === "string" && key.length > 0 && arr.indexOf(key) === idx);

  let resolvedKey = candidateKeys[0] || "zcp:packs";

  try {
    const storage = globalThis.localStorage;
    if (!storage) return { enabledPacks: enabled, storageKey: resolvedKey };

    for (const key of candidateKeys) {
      const raw = storage.getItem(key);
      if (raw !== null) {
        resolvedKey = key;
        applyStoredPacksValue(raw, enabled);
        break;
      }
    }

    for (const pack of optInSet) {
      const perPackKeys = [
        ...(appNs ? [`${appNs}:pack:${pack}`] : []),
        `zcp:pack:${pack}`,
        `pack:${pack}`,
        `packs:${pack}`,
      ];
      for (const pKey of perPackKeys) {
        const raw = storage.getItem(pKey);
        if (raw === null) continue;
        const norm = raw.trim().toLowerCase();
        if (norm === "true" || norm === "1") enabled.add(pack);
        else if (norm === "false" || norm === "0") enabled.delete(pack);
        break;
      }
    }
  } catch {
    // Ignore storage access errors in air-gapped or restricted sandboxes.
  }

  return { enabledPacks: enabled, storageKey: resolvedKey };
};

const buildBootManifest = (rawManifest) => {
  const optInSet = new Set(DEFAULT_OPT_IN_PACKS);
  const extraOptIn = rawManifest?.optInPacks ?? rawManifest?.optionalPacks;
  if (Array.isArray(extraOptIn)) {
    for (const item of extraOptIn) {
      const id = toPackId(item);
      if (id) optInSet.add(id);
    }
  }

  const { enabledPacks, storageKey } = readEnabledPacks(rawManifest, optInSet);

  const isPackDisabled = (packCandidate, explicitOptIn = false) => {
    const id = toPackId(packCandidate);
    if (!id) return Boolean(explicitOptIn);
    return (optInSet.has(id) || explicitOptIn) && !enabledPacks.has(id);
  };

  const isPathDisabled = (pathStr) => {
    if (typeof pathStr !== "string" || !pathStr.trim()) return false;
    const clean = pathStr.split(/[?#]/)[0].trim();
    const segments = clean.split(/[\\/]+/).filter((seg) => seg && seg !== "." && seg !== "..");
    if (segments.length === 0) return false;

    const last = segments[segments.length - 1];
    const checkSegments = /\.m?js$/i.test(last)
      ? segments.length > 1
        ? segments.slice(0, -1)
        : [last.replace(/\.m?js$/i, "")]
      : segments.map((seg) => seg.replace(/\.json$/i, ""));

    return checkSegments.some((seg) => isPackDisabled(seg));
  };

  const shouldKeepEntry = (entry) => {
    if (typeof entry === "string") return !isPathDisabled(entry);
    if (!entry || typeof entry !== "object") return Boolean(entry);

    const explicitOptIn = Boolean(entry.optIn || entry.optional || entry.defaultEnabled === false);
    const ids = [entry.pack, entry.id, entry.name, entry.slug].filter(Boolean);
    if (ids.some((id) => isPackDisabled(id, explicitOptIn))) return false;
    if (explicitOptIn && ids.length === 0) return false;

    const pathCandidate = entry.dir ?? entry.path ?? entry.url ?? entry.src;
    if (typeof pathCandidate === "string" && isPathDisabled(pathCandidate)) return false;

    return true;
  };

  const filterDiscoveryValue = (value) => {
    if (Array.isArray(value)) {
      return Object.freeze(
        value.filter(shouldKeepEntry).map((entry) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
          const copy = { ...entry };
          for (const subField of ["modules", "plugins", "cartridges", "files", "dirs"]) {
            if (Array.isArray(copy[subField])) {
              copy[subField] = Object.freeze(copy[subField].filter(shouldKeepEntry));
            }
          }
          return Object.freeze(copy);
        })
      );
    }

    if (value && typeof value === "object") {
      const nextObj = {};
      for (const [key, entry] of Object.entries(value)) {
        const explicitOptIn = Boolean(
          entry && typeof entry === "object" && (entry.optIn || entry.optional)
        );
        if (isPackDisabled(key, explicitOptIn)) continue;
        if (typeof entry === "string" && isPathDisabled(entry)) continue;
        if (Array.isArray(entry)) {
          nextObj[key] = Object.freeze(entry.filter(shouldKeepEntry));
        } else {
          nextObj[key] = entry;
        }
      }
      return Object.freeze(nextObj);
    }

    return value;
  };

  const filtered = { ...rawManifest };
  for (const field of DISCOVERY_FIELDS) {
    if (field in filtered && filtered[field] != null) {
      filtered[field] = filterDiscoveryValue(filtered[field]);
    }
  }

  filtered.optInPacks = Object.freeze([...optInSet]);
  filtered.enabledPacks = Object.freeze([...enabledPacks]);

  return {
    app: Object.freeze(filtered),
    optInSet,
    enabledPacks,
    storageKey,
  };
};

const createEventsRegistry = (rawEvents, listenerCounts) => {
  const customTopics = new Map();
  const canonical = {
    APP_READY: "app:ready",
    PLUGIN_MOUNTED: "plugin:mounted",
    PLUGIN_DISPOSED: "plugin:disposed",
    PACKS_CHANGED: "packs:changed",
    CAPABILITIES_CHANGED: "capabilities:changed",
    CAPABILITY_REGISTER: "capability:register",
    CAPABILITY_UNREGISTER: "capability:unregister",
    NAVIGATE: "ui:navigate",
    TOAST: "ui:toast",
    MESH_STATUS: "mesh:status",
    MESH_PEER: "mesh:peer",
    MESH_MESSAGE: "mesh:message",
    SHARE_PAYLOAD: "share:payload",
    COMPANION_PROMPT: "companion:prompt",
    COMPANION_REPLY: "companion:reply",
    COMPANION_CONTEXT: "companion:context",
    HEALTH_SYNC_REQUEST: "health-sync:request",
    HEALTH_SYNC_UPDATE: "health-sync:update",
    TRANSCRIBER_START: "transcriber:start",
    TRANSCRIBER_STOP: "transcriber:stop",
    TRANSCRIBER_RESULT: "transcriber:result",
    ...(rawEvents && typeof rawEvents === "object" ? rawEvents : {}),
  };

  const canonicalValues = new Set(Object.values(canonical));

  const resolve = (keyOrTopic) => {
    if (typeof keyOrTopic !== "string") return "";
    if (Object.prototype.hasOwnProperty.call(canonical, keyOrTopic)) {
      return canonical[keyOrTopic];
    }
    if (customTopics.has(keyOrTopic)) return customTopics.get(keyOrTopic);
    return keyOrTopic;
  };

  Object.defineProperties(canonical, {
    resolve: { value: resolve },
    register: {
      value: (key, topic) => {
        const k = String(key ?? "").trim();
        const t = String(topic ?? k).trim();
        if (!k || !t) return () => {};
        customTopics.set(k, t);
        let active = true;
        return () => {
          if (active) {
            active = false;
            if (customTopics.get(k) === t) customTopics.delete(k);
          }
        };
      },
    },
    hasListeners: {
      value: (keyOrTopic) => (listenerCounts.get(resolve(keyOrTopic)) || 0) > 0,
    },
    has: {
      value: (keyOrTopic) => {
        if (typeof keyOrTopic !== "string" || !keyOrTopic) return false;
        if (Object.prototype.hasOwnProperty.call(canonical, keyOrTopic)) return true;
        if (customTopics.has(keyOrTopic)) return true;
        const topic = resolve(keyOrTopic);
        return (
          canonicalValues.has(topic) ||
          Array.from(customTopics.values()).includes(topic) ||
          (listenerCounts.get(topic) || 0) > 0
        );
      },
    },
    topics: {
      value: () =>
        Object.freeze(
          Array.from(
            new Set([
              ...canonicalValues,
              ...customTopics.values(),
              ...listenerCounts.keys(),
            ])
          ).sort()
        ),
    },
  });

  return Object.freeze(canonical);
};

const extractCapabilityTokens = (source, outSet) => {
  if (!source) return;
  if (typeof source === "string") {
    for (const part of source.split(/[/:]+/)) {
      const key = toHasKey(part);
      if (key) outSet.add(key);
    }
    const fullKey = toHasKey(source);
    if (fullKey) outSet.add(fullKey);
    return;
  }
  if (Array.isArray(source) || source instanceof Set) {
    for (const item of source) extractCapabilityTokens(item, outSet);
    return;
  }
  if (typeof source === "object") {
    for (const [key, val] of Object.entries(source)) {
      if (isTruthyFlag(val)) extractCapabilityTokens(key, outSet);
    }
  }
};

const createCapabilitiesRegistry = ({
  rawManifest,
  optInSet,
  enabledPacks,
  storageKey,
  registry,
  core,
  events,
}) => {
  const manualCounts = new Map();
  const manualVersion = van.state(0);
  const liveEnabledPacks = new Set(enabledPacks);

  const seedTokens = new Set();
  if (rawManifest?.capabilities) {
    extractCapabilityTokens(rawManifest.capabilities, seedTokens);
    for (const pack of optInSet) {
      if (!liveEnabledPacks.has(pack)) seedTokens.delete(toHasKey(pack));
    }
  }
  for (const key of seedTokens) {
    manualCounts.set(key, 1);
  }

  const allKnownKeys = new Set([...BASE_CAPABILITY_KEYS, ...seedTokens]);

  const buildSnapshot = (activeSet) => {
    const snap = {};
    for (const key of allKnownKeys) {
      snap[key] = activeSet.has(key);
    }
    for (const key of activeSet) {
      snap[key] = true;
    }
    return Object.freeze(snap);
  };

  const capState = van.state(buildSnapshot(seedTokens));
  let prevSignature = "";
  let initialized = false;

  van.derive(() => {
    manualVersion.val;
    const active = new Set();

    for (const [key, count] of manualCounts.entries()) {
      if (count > 0) active.add(key);
    }

    const items = registry.val;
    if (Array.isArray(items)) {
      for (const plugin of items) {
        if (!plugin || typeof plugin !== "object") continue;
        extractCapabilityTokens(plugin.id, active);
        extractCapabilityTokens(plugin.pack, active);
        extractCapabilityTokens(plugin.capabilities, active);
        extractCapabilityTokens(plugin.provides, active);
        extractCapabilityTokens(plugin.capability, active);
        extractCapabilityTokens(plugin.features, active);
        extractCapabilityTokens(plugin.meta?.capabilities, active);
        extractCapabilityTokens(plugin.meta?.provides, active);
      }
    }

    const signature = Array.from(active).sort().join("|");
    if (!initialized || signature !== prevSignature) {
      prevSignature = signature;
      const nextSnapshot = buildSnapshot(active);
      capState.val = nextSnapshot;
      if (initialized) {
        core.emit?.(events.CAPABILITIES_CHANGED, nextSnapshot);
      }
      initialized = true;
    }
  });

  const adjustManual = (input, delta) => {
    const tokens = new Set();
    extractCapabilityTokens(input, tokens);
    if (tokens.size === 0) return [];
    const changed = [];
    for (const key of tokens) {
      const next = Math.max(0, (manualCounts.get(key) || 0) + delta);
      if (next === 0) manualCounts.delete(key);
      else manualCounts.set(key, next);
      changed.push(key);
    }
    manualVersion.val += 1;
    return changed;
  };

  const register = (capability) => {
    const keys = adjustManual(capability, 1);
    let active = true;
    return () => {
      if (active && keys.length > 0) {
        active = false;
        adjustManual(keys, -1);
      }
    };
  };

  const unregister = (capability) => {
    adjustManual(capability, -1);
  };

  core.on?.(events.CAPABILITY_REGISTER, (payload) => {
    register(payload?.capability ?? payload?.capabilities ?? payload);
  });
  core.on?.(events.CAPABILITY_UNREGISTER, (payload) => {
    unregister(payload?.capability ?? payload?.capabilities ?? payload);
  });

  const hasCapability = (name) => {
    const key = toHasKey(name);
    if (!key) return false;
    return Boolean(capState.val[key]);
  };

  const target = {};
  for (const key of allKnownKeys) {
    Object.defineProperty(target, key, {
      get: () => Boolean(capState.val[key]),
      enumerable: true,
      configurable: false,
    });
  }

  Object.defineProperties(target, {
    has: { value: hasCapability },
    register: { value: register },
    unregister: { value: unregister },
    snapshot: { value: () => capState.val },
    list: {
      value: () =>
        Object.freeze(
          Object.entries(capState.val)
            .filter(([, enabled]) => enabled)
            .map(([key]) => key)
            .sort()
        ),
    },
    optInPacks: { value: Object.freeze([...optInSet]) },
    enabledPacks: {
      get: () => Object.freeze([...liveEnabledPacks]),
    },
    isPackEnabled: {
      value: (pack) => {
        const id = toPackId(pack);
        if (!id) return false;
        return !optInSet.has(id) || liveEnabledPacks.has(id);
      },
    },
    setPackEnabled: {
      value: (pack, enabled = true) => {
        const id = toPackId(pack);
        if (!id) return false;
        if (enabled) liveEnabledPacks.add(id);
        else liveEnabledPacks.delete(id);
        try {
          globalThis.localStorage?.setItem(
            storageKey,
            JSON.stringify([...liveEnabledPacks])
          );
        } catch {
          // Ignore storage write failures in read-only sandboxes.
        }
        const nextPacks = Object.freeze([...liveEnabledPacks]);
        core.emit?.(events.PACKS_CHANGED, nextPacks);
        return liveEnabledPacks.has(id);
      },
    },
  });

  Object.freeze(target);

  return new Proxy(target, {
    get(obj, prop) {
      if (typeof prop !== "string" || prop === "then" || Reflect.has(obj, prop)) {
        return Reflect.get(obj, prop, obj);
      }
      if (/^has[A-Z]/.test(prop)) {
        return Boolean(capState.val[prop]);
      }
      return undefined;
    },
    set() {
      return false;
    },
    defineProperty() {
      return false;
    },
    deleteProperty() {
      return false;
    },
    setPrototypeOf() {
      return false;
    },
  });
};

const rawManifest = JSON.parse(document.getElementById("app").textContent);
const { app, optInSet, enabledPacks, storageKey } = buildBootManifest(rawManifest);
document.title = app.name;

const listenerCounts = new Map();
const events = createEventsRegistry(rawManifest?.events, listenerCounts);

const core = createCore(app);
const net = createMesh(app, core);
const ui = createUI(core.emit);
const registry = van.state([]);

const trackedOn =
  typeof core.on === "function"
    ? (type, handler, ...rest) => {
        const topic = events.resolve(type);
        listenerCounts.set(topic, (listenerCounts.get(topic) || 0) + 1);
        const off = core.on(topic, handler, ...rest);
        let active = true;
        return (...args) => {
          if (active) {
            active = false;
            const next = (listenerCounts.get(topic) || 1) - 1;
            if (next <= 0) listenerCounts.delete(topic);
            else listenerCounts.set(topic, next);
          }
          return typeof off === "function" ? off(...args) : undefined;
        };
      }
    : undefined;

const capabilities = createCapabilitiesRegistry({
  rawManifest,
  optInSet,
  enabledPacks,
  storageKey,
  registry,
  core,
  events,
});

const ctx = Object.freeze({
  van,
  tags: van.tags,
  ...net,
  ...core,
  ...(trackedOn ? { on: trackedOn } : {}),
  ui,
  registry,
  events,
  capabilities,
});

await bootPlugins(app, ctx);
mountShell(registry);
core.emit?.(
  events.APP_READY,
  Object.freeze({
    capabilities: capabilities.snapshot(),
    enabledPacks: capabilities.enabledPacks,
  })
);
