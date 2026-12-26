/**
 * @fileoverview Zero-Cloud Pocket Companion Cartridge (`pocket-companion`).
 * Zero-dependency peer-to-peer bridge uniting an encrypted local SQLite database (`FastSQL`)
 * and native Capacitor plugins over a password-protected Trystero room.
 *
 * Exposes allowlisted RPC handlers for:
 *  - SQLite queries, mutations, batches, restores, and on-demand `snap.sqlite` blob exports (`vault-backup.js`)
 *  - Device haptics (`impact`, `vibrate`)
 *  - Foreground & background geolocation watch/stop (`BackgroundGeolocation` + fallbacks)
 *  - Unified HealthKit / Health Connect read & 30-60 day historical backfill
 *    (workouts, steps, HRV RMSSD/SDNN, RHR, sleep stages/efficiency, weight, menstrual flow)
 *  - Local notification scheduling & cancellation (`notify:schedule`, `notify:cancel`)
 *  - Native biometric authentication & Keychain/Keystore unlock (`kine-photos.js` PIN unlock)
 *  - Unified barcode scanning (`barcodeScan` / `barcode.scan` / `qr.scan` for nutrition & QR flows)
 */

const CARTRIDGE_ID = "pocket-companion";
const APP_ID = "zero-cloud-pocket";
const MIRROR_DEBOUNCE_MS = 30000;
const HEALTH_METRICS_ALL = [
  "workouts",
  "steps",
  "hrv",
  "rhr",
  "sleep",
  "weight",
  "menstrualFlow"
];

function getPlatform() {
  const cap = globalThis.Capacitor;
  if (typeof cap?.getPlatform === "function") return cap.getPlatform();
  const ua = globalThis.navigator?.userAgent || "";
  if (/android/i.test(ua)) return "android";
  if (/iPad|iPhone|iPod/i.test(ua)) return "ios";
  return "web";
}

function resolvePlugin(ctx, customPlugins, ...names) {
  const sources = [
    customPlugins,
    ctx?.native?.plugins,
    ctx?.native,
    globalThis.Capacitor?.Plugins,
    globalThis
  ];
  for (const name of names) {
    for (const src of sources) {
      if (src && src[name] != null) return src[name];
    }
  }
  return null;
}

function toUint8Array(input) {
  if (!input) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (typeof input === "string") return base64ToBytes(input);
  if (Array.isArray(input)) return new Uint8Array(input);
  return new Uint8Array(0);
}

function bytesToBase64(bytes) {
  const u8 = toUint8Array(bytes);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    binary += String.fromCharCode(...u8.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const clean = String(b64).replace(/^data:[^;]+;base64,/, "").trim();
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(bytes) {
  const u8 = toUint8Array(bytes);
  if (!globalThis.crypto?.subtle) return null;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", u8);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function toNotifIntId(rawId) {
  if (Number.isInteger(rawId) && rawId > 0 && rawId <= 2147483647) return rawId;
  const parsed = Number(rawId);
  if (Number.isInteger(parsed) && parsed > 0 && parsed <= 2147483647) return parsed;
  const str = String(rawId ?? globalThis.crypto.randomUUID());
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash & 0x7fffffff) || 1;
}

function createNativeFileHelpers(ctx, customPlugins) {
  const Filesystem = resolvePlugin(ctx, customPlugins, "Filesystem");

  const readDefault = async (path) => {
    if (typeof ctx?.native?.readNativeBytes === "function") {
      return toUint8Array(await ctx.native.readNativeBytes(path));
    }
    if (typeof ctx?.assets?.readBytes === "function") {
      return toUint8Array(await ctx.assets.readBytes(path));
    }
    if (Filesystem?.readFile) {
      for (const directory of ["DATABASE", "DATA", "DOCUMENTS"]) {
        try {
          const res = await Filesystem.readFile({ path, directory });
          if (res?.data instanceof Blob) {
            return new Uint8Array(await res.data.arrayBuffer());
          }
          if (res?.data != null) return toUint8Array(res.data);
        } catch (_) {
          /* try next directory */
        }
      }
    }
    throw new Error(`Native byte reader unavailable for ${path}`);
  };

  const writeDefault = async (path, bytes) => {
    const u8 = toUint8Array(bytes);
    if (typeof ctx?.native?.writeNativeBytes === "function") {
      return await ctx.native.writeNativeBytes(path, u8);
    }
    if (typeof ctx?.assets?.writeBytes === "function") {
      return await ctx.assets.writeBytes(path, u8);
    }
    if (Filesystem?.writeFile) {
      const data = bytesToBase64(u8);
      for (const directory of ["DATABASE", "DATA"]) {
        try {
          return await Filesystem.writeFile({ path, data, directory, recursive: true });
        } catch (_) {
          /* try next directory */
        }
      }
    }
    throw new Error(`Native byte writer unavailable for ${path}`);
  };

  const deleteDefault = async (path) => {
    if (typeof ctx?.native?.deleteNativeFile === "function") {
      try {
        await ctx.native.deleteNativeFile(path);
        return true;
      } catch (_) {
        return false;
      }
    }
    if (Filesystem?.deleteFile) {
      let deleted = false;
      for (const directory of ["DATABASE", "DATA", "DOCUMENTS"]) {
        try {
          await Filesystem.deleteFile({ path, directory });
          deleted = true;
        } catch (_) {
          /* ignore missing file */
        }
      }
      return deleted;
    }
    return false;
  };

  return { readDefault, writeDefault, deleteDefault };
}

function wrapRoomAction(room, name, opts) {
  if (!room || typeof room.makeAction !== "function") {
    return {
      send: () => {},
      onReceive: () => {},
      onRequest: () => {}
    };
  }
  const raw = room.makeAction(name, opts);
  if (raw && !Array.isArray(raw) && typeof raw.send === "function") {
    return raw;
  }
  if (Array.isArray(raw)) {
    const [sendFn, getFn] = raw;
    if (opts?.kind === "request") {
      const pending = new Map();
      let requestHandler = null;
      getFn(async (packet, peerId) => {
        if (!packet || typeof packet !== "object") return;
        if (packet.__kind === "res") {
          const entry = pending.get(packet.__id);
          if (!entry) return;
          pending.delete(packet.__id);
          if (packet.__err) entry.reject(new Error(packet.__err));
          else entry.resolve(packet.__res);
          return;
        }
        const reqId = packet.__id || globalThis.crypto.randomUUID();
        const payload = packet.__req !== undefined ? packet.__req : packet;
        if (!requestHandler) return;
        try {
          const result = await requestHandler(payload, peerId);
          await sendFn({ __kind: "res", __id: reqId, __res: result }, peerId);
        } catch (err) {
          await sendFn(
            { __kind: "res", __id: reqId, __err: err?.message || String(err) },
            peerId
          );
        }
      });
      return {
        send: (payload, peerId) =>
          new Promise((resolve, reject) => {
            const id = globalThis.crypto.randomUUID();
            pending.set(id, { resolve, reject });
            Promise.resolve(sendFn({ __kind: "req", __id: id, __req: payload }, peerId)).catch(
              (err) => {
                pending.delete(id);
                reject(err);
              }
            );
          }),
        onRequest: (fn) => {
          requestHandler = fn;
        }
      };
    }
    return {
      send: (data, peerId, meta) => sendFn(data, peerId, meta),
      onReceive: (fn) => getFn(fn)
    };
  }
  return { send: () => {}, onReceive: () => {}, onRequest: () => {} };
}

/* ---------------- HealthKit / Health Connect Normalization ---------------- */

const HEALTH_SPEC = {
  workouts: {
    unified: "workouts",
    hk: "workoutType",
    hc: "ExerciseSession",
    scopes: ["workouts", "workoutType", "ExerciseSession"]
  },
  steps: {
    unified: "steps",
    hk: "stepCount",
    hc: "Steps",
    scopes: ["steps", "stepCount", "Steps"]
  },
  hrv: {
    unified: "heartRateVariability",
    hk: "heartRateVariabilitySDNN",
    hc: "HeartRateVariabilityRmssd",
    scopes: [
      "heartRateVariability",
      "heartRateVariabilitySDNN",
      "HeartRateVariabilityRmssd"
    ]
  },
  rhr: {
    unified: "restingHeartRate",
    hk: "restingHeartRate",
    hc: "RestingHeartRate",
    scopes: ["restingHeartRate", "RestingHeartRate"]
  },
  sleep: {
    unified: "sleep",
    hk: "sleepAnalysis",
    hc: "SleepSession",
    scopes: ["sleep", "sleepAnalysis", "SleepSession"]
  },
  weight: {
    unified: "weight",
    hk: "weight",
    hc: "Weight",
    scopes: ["weight", "bodyMass", "Weight"]
  },
  menstrualFlow: {
    unified: "menstrualFlow",
    hk: "menstrualFlow",
    hc: "MenstruationFlow",
    scopes: ["menstrualFlow", "MenstruationFlow", "MenstruationPeriod"]
  }
};

const METRIC_ALIASES = {
  workout: "workouts",
  workouts: "workouts",
  exercise: "workouts",
  step: "steps",
  steps: "steps",
  stepcount: "steps",
  step_count: "steps",
  hrv: "hrv",
  heartratevariability: "hrv",
  hrvrmssd: "hrv",
  hrvsdnn: "hrv",
  rhr: "rhr",
  restingheartrate: "rhr",
  resting_heart_rate: "rhr",
  sleep: "sleep",
  sleepanalysis: "sleep",
  sleepstages: "sleep",
  sleep_stages: "sleep",
  weight: "weight",
  bodymass: "weight",
  body_weight: "weight",
  menstrualflow: "menstrualFlow",
  menstrual_flow: "menstrualFlow",
  menstruation: "menstrualFlow",
  cycleflow: "menstrualFlow"
};

function canonicalMetric(name) {
  if (!name) return null;
  const key = String(name).trim().toLowerCase();
  return METRIC_ALIASES[key] || null;
}

function resolveHealthRange(args = {}) {
  const now = Date.now();
  const endMs = args.endDate ? new Date(args.endDate).getTime() : now;
  const rawDays = Number(args.days ?? 30);
  const clampedDays = Math.min(90, Math.max(1, Number.isFinite(rawDays) ? rawDays : 30));
  const startMs = args.startDate
    ? new Date(args.startDate).getTime()
    : endMs - clampedDays * 86400000;
  const totalDays = Math.max(1, Math.ceil((endMs - startMs) / 86400000));
  const chunkDays = Math.min(
    totalDays,
    Math.max(1, Number(args.chunkDays ?? 15))
  );
  const chunks = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const next = Math.min(endMs, cursor + chunkDays * 86400000);
    chunks.push({
      startMs: cursor,
      endMs: next,
      startDate: new Date(cursor).toISOString(),
      endDate: new Date(next).toISOString()
    });
    cursor = next;
  }
  return {
    startMs,
    endMs,
    startDate: new Date(startMs).toISOString(),
    endDate: new Date(endMs).toISOString(),
    days: totalDays,
    chunks
  };
}

function isoStringOrNull(v) {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function normalizeWorkoutType(raw) {
  if (raw == null) return "unknown";
  const str = String(raw)
    .replace(/^HKWorkoutActivityType/i, "")
    .replace(/^EXERCISE_TYPE_/i, "")
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase();
  return str || "unknown";
}

function normalizeSleepStageLabel(raw) {
  if (raw == null) return "unspecified";
  if (typeof raw === "number") {
    // Android Health Connect SleepSessionRecord.STAGE_TYPE_*
    const hcMap = {
      0: "unspecified",
      1: "awake",
      2: "asleep",
      3: "awake",
      4: "light",
      5: "deep",
      6: "rem",
      7: "awake"
    };
    return hcMap[raw] || "unspecified";
  }
  const s = String(raw).toLowerCase();
  if (s.includes("inbed") || s.includes("in_bed")) return "inBed";
  if (s.includes("awake") || s.includes("out_of_bed")) return "awake";
  if (s.includes("deep")) return "deep";
  if (s.includes("rem")) return "rem";
  if (s.includes("core") || s.includes("light")) return s.includes("core") ? "core" : "light";
  if (s.includes("sleep") || s.includes("asleep")) return "asleep";
  return "unspecified";
}

function normalizeMenstrualFlowValue(raw) {
  if (typeof raw === "number") {
    const map = { 0: "unspecified", 1: "light", 2: "medium", 3: "heavy", 4: "heavy", 5: "none" };
    return map[raw] || "unspecified";
  }
  const s = String(raw || "").toLowerCase();
  if (s.includes("none")) return "none";
  if (s.includes("spot")) return "spotting";
  if (s.includes("light")) return "light";
  if (s.includes("medium") || s.includes("moderate")) return "medium";
  if (s.includes("heavy")) return "heavy";
  return "unspecified";
}

function buildSleepSessionsFromFlatSamples(rawSamples, sourcePlatform) {
  const intervals = rawSamples
    .map((s) => {
      const startAt = isoStringOrNull(s.startDate || s.startTime || s.start);
      const endAt = isoStringOrNull(s.endDate || s.endTime || s.end);
      if (!startAt || !endAt) return null;
      return {
        raw: s,
        startAt,
        endAt,
        startMs: new Date(startAt).getTime(),
        endMs: new Date(endAt).getTime(),
        stage: normalizeSleepStageLabel(s.sleepState ?? s.value ?? s.stage ?? s.categoryValue),
        sourceApp: s.sourceName || s.sourceBundleId || s.metadata?.dataOrigin || null
      };
    })
    .filter((x) => x && x.endMs > x.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  // If records already contain nested `.stages` (Health Connect SleepSessionRecord)
  const preGrouped = rawSamples.filter((s) => Array.isArray(s.stages) && s.stages.length > 0);
  if (preGrouped.length > 0) {
    return preGrouped
      .map((s) => {
        const startAt = isoStringOrNull(s.startDate || s.startTime || s.start);
        const endAt = isoStringOrNull(s.endDate || s.endTime || s.end);
        if (!startAt || !endAt) return null;
        const stages = {
          awakeMin: 0,
          lightMin: 0,
          coreMin: 0,
          deepMin: 0,
          remMin: 0,
          unspecifiedMin: 0
        };
        const segments = [];
        for (const st of s.stages) {
          const stStart = isoStringOrNull(st.startTime || st.startDate || st.start);
          const stEnd = isoStringOrNull(st.endTime || st.endDate || st.end);
          if (!stStart || !stEnd) continue;
          const durMin = Math.max(0, (new Date(stEnd).getTime() - new Date(stStart).getTime()) / 60000);
          const label = normalizeSleepStageLabel(st.stage ?? st.value);
          segments.push({ stage: label, startAt: stStart, endAt: stEnd, durationMin: Math.round(durMin * 10) / 10 });
          if (label === "awake") stages.awakeMin += durMin;
          else if (label === "light") stages.lightMin += durMin;
          else if (label === "core") stages.coreMin += durMin;
          else if (label === "deep") stages.deepMin += durMin;
          else if (label === "rem") stages.remMin += durMin;
          else if (label !== "inBed") stages.unspecifiedMin += durMin;
        }
        const sessionSpanMin = Math.max(0, (new Date(endAt).getTime() - new Date(startAt).getTime()) / 60000);
        const asleepMin =
          stages.lightMin + stages.coreMin + stages.deepMin + stages.remMin + stages.unspecifiedMin;
        const inBedMin = Math.max(sessionSpanMin, asleepMin + stages.awakeMin);
        const efficiencyPct =
          inBedMin > 0 ? Math.min(100, Math.round((asleepMin / inBedMin) * 1000) / 10) : null;
        const sampleKey = `sleep:${sourcePlatform}:${s.id || s.uuid || `${startAt}_${endAt}`}`;
        return {
          id: globalThis.crypto.randomUUID(),
          sampleKey,
          metric: "sleep",
          sourcePlatform,
          date: endAt.slice(0, 10),
          startAt,
          endAt,
          inBedMin: Math.round(inBedMin * 10) / 10,
          asleepMin: Math.round(asleepMin * 10) / 10,
          awakeMin: Math.round(stages.awakeMin * 10) / 10,
          stages: Object.fromEntries(
            Object.entries(stages).map(([k, v]) => [k, Math.round(v * 10) / 10])
          ),
          segments,
          efficiencyPct,
          sourceApp: s.sourceName || s.metadata?.dataOrigin?.packageName || null
        };
      })
      .filter(Boolean);
  }

  // Group flat HealthKit sleep stage intervals into sessions separated by > 3h gaps
  const GAP_MS = 3 * 3600000;
  const groups = [];
  for (const item of intervals) {
    const last = groups[groups.length - 1];
    if (!last || item.startMs - last.maxEndMs > GAP_MS) {
      groups.push({
        minStartMs: item.startMs,
        maxEndMs: item.endMs,
        items: [item]
      });
    } else {
      last.maxEndMs = Math.max(last.maxEndMs, item.endMs);
      last.items.push(item);
    }
  }

  return groups.map((g) => {
    const stages = {
      awakeMin: 0,
      lightMin: 0,
      coreMin: 0,
      deepMin: 0,
      remMin: 0,
      unspecifiedMin: 0
    };
    let explicitInBedMin = 0;
    const segments = [];
    for (const it of g.items) {
      const durMin = Math.max(0, (it.endMs - it.startMs) / 60000);
      segments.push({
        stage: it.stage,
        startAt: it.startAt,
        endAt: it.endAt,
        durationMin: Math.round(durMin * 10) / 10
      });
      if (it.stage === "inBed") explicitInBedMin += durMin;
      else if (it.stage === "awake") stages.awakeMin += durMin;
      else if (it.stage === "light") stages.lightMin += durMin;
      else if (it.stage === "core") stages.coreMin += durMin;
      else if (it.stage === "deep") stages.deepMin += durMin;
      else if (it.stage === "rem") stages.remMin += durMin;
      else stages.unspecifiedMin += durMin;
    }
    let asleepMin =
      stages.lightMin + stages.coreMin + stages.deepMin + stages.remMin + stages.unspecifiedMin;
    if (asleepMin === 0 && explicitInBedMin > 0) {
      asleepMin = Math.max(0, explicitInBedMin - stages.awakeMin);
      stages.unspecifiedMin = asleepMin;
    }
    const spanMin = Math.max(0, (g.maxEndMs - g.minStartMs) / 60000);
    const inBedMin = Math.max(explicitInBedMin, asleepMin + stages.awakeMin, spanMin);
    const efficiencyPct =
      inBedMin > 0 ? Math.min(100, Math.round((asleepMin / inBedMin) * 1000) / 10) : null;
    const startAt = new Date(g.minStartMs).toISOString();
    const endAt = new Date(g.maxEndMs).toISOString();
    const sampleKey = `sleep:${sourcePlatform}:${startAt}_${endAt}`;
    return {
      id: globalThis.crypto.randomUUID(),
      sampleKey,
      metric: "sleep",
      sourcePlatform,
      date: endAt.slice(0, 10),
      startAt,
      endAt,
      inBedMin: Math.round(inBedMin * 10) / 10,
      asleepMin: Math.round(asleepMin * 10) / 10,
      awakeMin: Math.round(stages.awakeMin * 10) / 10,
      stages: Object.fromEntries(
        Object.entries(stages).map(([k, v]) => [k, Math.round(v * 10) / 10])
      ),
      segments,
      efficiencyPct,
      sourceApp: g.items[0]?.sourceApp || null
    };
  });
}

function normalizeHealthRecords(metric, rawSamples, sourcePlatform) {
  if (!Array.isArray(rawSamples) || rawSamples.length === 0) return [];
  if (metric === "sleep") {
    return buildSleepSessionsFromFlatSamples(rawSamples, sourcePlatform);
  }

  const seen = new Set();
  const out = [];

  for (const s of rawSamples) {
    const startAt = isoStringOrNull(
      s.startDate || s.startTime || s.time || s.date || s.timestamp || s.start
    );
    const endAt =
      isoStringOrNull(s.endDate || s.endTime || s.time || s.date || s.timestamp || s.end) ||
      startAt;
    if (!startAt) continue;
    const nativeId = s.uuid || s.id || s.metadata?.id || null;
    const sourceApp =
      s.sourceName ||
      s.sourceBundleId ||
      s.metadata?.dataOrigin?.packageName ||
      s.source ||
      null;

    if (metric === "workouts") {
      const durSec =
        Number(s.duration) ||
        Math.max(0, (new Date(endAt).getTime() - new Date(startAt).getTime()) / 1000);
      const caloriesKcal = Number(
        s.calories ?? s.totalEnergyBurned ?? s.energy?.inKilocalories ?? 0
      );
      const distanceMeters = Number(
        s.distance ?? s.totalDistance ?? s.distance?.inMeters ?? 0
      );
      const workoutType = normalizeWorkoutType(
        s.workoutActivityType ?? s.exerciseType ?? s.workoutType ?? s.type
      );
      const sampleKey = `workouts:${sourcePlatform}:${nativeId || `${startAt}_${endAt}_${workoutType}`}`;
      if (seen.has(sampleKey)) continue;
      seen.add(sampleKey);
      out.push({
        id: globalThis.crypto.randomUUID(),
        sampleKey,
        metric: "workouts",
        sourcePlatform,
        workoutType,
        rawType: s.workoutActivityType ?? s.exerciseType ?? s.workoutType ?? null,
        startAt,
        endAt,
        durationSec: Math.round(durSec),
        caloriesKcal: Math.round(caloriesKcal * 10) / 10,
        distanceMeters: Math.round(distanceMeters * 10) / 10,
        avgHeartRateBpm: s.avgHeartRate ?? s.averageHeartRate ?? null,
        maxHeartRateBpm: s.maxHeartRate ?? null,
        sourceApp
      });
    } else if (metric === "steps") {
      const count = Number(s.count ?? s.value ?? s.quantity ?? s.steps ?? 0);
      const sampleKey = `steps:${sourcePlatform}:${nativeId || `${startAt}_${endAt}_${count}`}`;
      if (seen.has(sampleKey)) continue;
      seen.add(sampleKey);
      out.push({
        id: globalThis.crypto.randomUUID(),
        sampleKey,
        metric: "steps",
        sourcePlatform,
        date: startAt.slice(0, 10),
        startAt,
        endAt,
        count: Math.round(count),
        sourceApp
      });
    } else if (metric === "hrv") {
      let rawVal = Number(
        s.heartRateVariabilityMillis ?? s.rmssd ?? s.sdnn ?? s.value ?? s.quantity ?? 0
      );
      const unit = String(s.unit || "").toLowerCase();
      if (unit === "s" || unit === "sec" || (rawVal > 0 && rawVal < 1.5 && !unit.includes("ms"))) {
        rawVal *= 1000;
      }
      const ms = Math.round(rawVal * 100) / 100;
      const isRmssd =
        s.heartRateVariabilityMillis != null ||
        s.rmssd != null ||
        String(s.method || s.type || "").toLowerCase().includes("rmssd") ||
        (sourcePlatform === "android" && s.sdnn == null);
      const method = isRmssd ? "RMSSD" : "SDNN";
      const sampleKey = `hrv:${sourcePlatform}:${nativeId || `${startAt}_${method}_${ms}`}`;
      if (seen.has(sampleKey)) continue;
      seen.add(sampleKey);
      out.push({
        id: globalThis.crypto.randomUUID(),
        sampleKey,
        metric: "hrv",
        sourcePlatform,
        startAt,
        endAt,
        rmssdMs: isRmssd ? ms : s.rmssd != null ? Number(s.rmssd) : null,
        sdnnMs: !isRmssd ? ms : s.sdnn != null ? Number(s.sdnn) : null,
        valueMs: ms,
        method,
        sourceApp
      });
    } else if (metric === "rhr") {
      const bpm = Number(
        s.beatsPerMinute ?? s.bpm ?? s.value ?? s.quantity ?? 0
      );
      const sampleKey = `rhr:${sourcePlatform}:${nativeId || `${startAt}_${bpm}`}`;
      if (seen.has(sampleKey)) continue;
      seen.add(sampleKey);
      out.push({
        id: globalThis.crypto.randomUUID(),
        sampleKey,
        metric: "rhr",
        sourcePlatform,
        startAt,
        endAt,
        bpm: Math.round(bpm * 10) / 10,
        sourceApp
      });
    } else if (metric === "weight") {
      let kg = Number(
        s.weight?.inKilograms ??
          s.mass?.inKilograms ??
          s.weightKg ??
          s.value ??
          s.quantity ??
          0
      );
      const unit = String(s.unit || "kg").toLowerCase();
      if (unit === "lb" || unit === "lbs" || unit === "pound") kg *= 0.45359237;
      else if (unit === "g" || unit === "gram") kg /= 1000;
      kg = Math.round(kg * 100) / 100;
      const sampleKey = `weight:${sourcePlatform}:${nativeId || `${startAt}_${kg}`}`;
      if (seen.has(sampleKey)) continue;
      seen.add(sampleKey);
      out.push({
        id: globalThis.crypto.randomUUID(),
        sampleKey,
        metric: "weight",
        sourcePlatform,
        startAt,
        endAt,
        weightKg: kg,
        unit: "kg",
        bmi: s.bmi ?? null,
        bodyFatPct: s.bodyFatPct ?? s.bodyFat ?? null,
        sourceApp
      });
    } else if (metric === "menstrualFlow") {
      const flow = normalizeMenstrualFlowValue(s.flow ?? s.value ?? s.categoryValue);
      const cycleStart = Boolean(
        s.cycleStart ??
          s.isCycleStart ??
          s.metadata?.HKMenstrualCycleStart ??
          s.metadata?.menstrualCycleStart
      );
      const sampleKey = `menstrualFlow:${sourcePlatform}:${nativeId || `${startAt}_${flow}`}`;
      if (seen.has(sampleKey)) continue;
      seen.add(sampleKey);
      out.push({
        id: globalThis.crypto.randomUUID(),
        sampleKey,
        metric: "menstrualFlow",
        sourcePlatform,
        date: startAt.slice(0, 10),
        startAt,
        endAt,
        flow,
        cycleStart,
        sourceApp
      });
    }
  }
  return out;
}

function summarizeDailySteps(stepRecords) {
  const byDaySource = new Map();
  for (const r of stepRecords) {
    const day = r.date || r.startAt.slice(0, 10);
    const src = r.sourceApp || "default";
    const key = `${day}::${src}`;
    byDaySource.set(key, (byDaySource.get(key) || 0) + (r.count || 0));
  }
  const dailyMaxByDay = {};
  for (const [key, total] of byDaySource.entries()) {
    const [day] = key.split("::");
    dailyMaxByDay[day] = Math.max(dailyMaxByDay[day] || 0, total);
  }
  return dailyMaxByDay;
}

function createHealthService(ctx, customPlugins, persistSamplesFn) {
  const getAdapters = () => ({
    unified: resolvePlugin(ctx, customPlugins, "Health", "CapacitorHealth"),
    hk: resolvePlugin(ctx, customPlugins, "CapacitorHealthkit", "HealthKit"),
    hc: resolvePlugin(ctx, customPlugins, "HealthConnect", "CapacitorHealthConnect")
  });

  const detectBackend = () => {
    const { unified, hk, hc } = getAdapters();
    const platform = getPlatform();
    if (platform === "ios" && hk) return { kind: "hk", plugin: hk, platform: "ios" };
    if (platform === "android" && hc) return { kind: "hc", plugin: hc, platform: "android" };
    if (unified) return { kind: "unified", plugin: unified, platform };
    if (hk) return { kind: "hk", plugin: hk, platform: "ios" };
    if (hc) return { kind: "hc", plugin: hc, platform: "android" };
    return { kind: "none", plugin: null, platform };
  };

  const isAvailable = async () => {
    const backend = detectBackend();
    if (!backend.plugin) {
      return { available: false, platform: backend.platform, backend: "none" };
    }
    try {
      if (typeof backend.plugin.isAvailable === "function") {
        const res = await backend.plugin.isAvailable();
        const ok = res === true || Boolean(res?.available ?? res?.isAvailable ?? true);
        return { available: ok, platform: backend.platform, backend: backend.kind, raw: res };
      }
      if (typeof backend.plugin.checkAvailability === "function") {
        const res = await backend.plugin.checkAvailability();
        const ok =
          res?.availability === "Installed" ||
          res?.availability === "Available" ||
          Boolean(res?.available);
        return { available: ok, platform: backend.platform, backend: backend.kind, raw: res };
      }
      return { available: true, platform: backend.platform, backend: backend.kind };
    } catch (err) {
      return {
        available: false,
        platform: backend.platform,
        backend: backend.kind,
        error: err?.message || String(err)
      };
    }
  };

  const requestPermissions = async (args = {}) => {
    const backend = detectBackend();
    if (!backend.plugin) throw new Error("No HealthKit / Health Connect plugin available");
    const requested = (args.metrics || HEALTH_METRICS_ALL)
      .map(canonicalMetric)
      .filter(Boolean);
    const metrics = requested.length > 0 ? requested : HEALTH_METRICS_ALL;

    if (backend.kind === "unified") {
      const read = metrics.map((m) => HEALTH_SPEC[m].unified);
      if (typeof backend.plugin.requestAuthorization === "function") {
        return await backend.plugin.requestAuthorization({ read, write: [] });
      }
      if (typeof backend.plugin.requestPermissions === "function") {
        return await backend.plugin.requestPermissions({ read, write: [] });
      }
    } else if (backend.kind === "hk") {
      const read = metrics.map((m) => HEALTH_SPEC[m].hk);
      if (typeof backend.plugin.requestAuthorization === "function") {
        return await backend.plugin.requestAuthorization({ all: [], read, write: [] });
      }
    } else if (backend.kind === "hc") {
      const read = metrics.map((m) => HEALTH_SPEC[m].hc);
      if (typeof backend.plugin.requestHealthPermissions === "function") {
        return await backend.plugin.requestHealthPermissions({ read, write: [] });
      }
      if (typeof backend.plugin.requestPermissions === "function") {
        return await backend.plugin.requestPermissions({ read, write: [] });
      }
    }
    return { granted: true, metrics };
  };

  const readChunkRaw = async (backend, metric, chunk, limit = 2000) => {
    const spec = HEALTH_SPEC[metric];
    const p = backend.plugin;
    if (!p || !spec) return [];

    if (backend.kind === "unified") {
      if (metric === "workouts" && typeof p.queryWorkouts === "function") {
        const res = await p.queryWorkouts({
          startDate: chunk.startDate,
          endDate: chunk.endDate,
          includeHeartRate: true,
          includeRoute: false
        });
        return res?.workouts || res?.samples || res?.data || [];
      }
      if (metric === "steps" && typeof p.queryAggregated === "function") {
        try {
          const agg = await p.queryAggregated({
            dataType: spec.unified,
            startDate: chunk.startDate,
            endDate: chunk.endDate,
            bucket: "day"
          });
          const rows = agg?.samples || agg?.aggregatedData || agg?.data;
          if (Array.isArray(rows) && rows.length > 0) return rows;
        } catch (_) {
          /* fall back to readSamples */
        }
      }
      if (typeof p.readSamples === "function") {
        const res = await p.readSamples({
          dataType: spec.unified,
          startDate: chunk.startDate,
          endDate: chunk.endDate,
          limit,
          ascending: true
        });
        return res?.samples || res?.data || [];
      }
      if (typeof p.query === "function") {
        const res = await p.query({
          dataType: spec.unified,
          startDate: chunk.startDate,
          endDate: chunk.endDate,
          limit
        });
        return res?.samples || res?.records || res?.data || [];
      }
    }

    if (backend.kind === "hk") {
      if (typeof p.queryHKitSampleType === "function") {
        const res = await p.queryHKitSampleType({
          sampleName: spec.hk,
          startDate: chunk.startDate,
          endDate: chunk.endDate,
          limit
        });
        return res?.resultData || res?.samples || [];
      }
    }

    if (backend.kind === "hc") {
      if (typeof p.readRecords === "function") {
        const all = [];
        let pageToken;
        let pages = 0;
        do {
          const res = await p.readRecords({
            type: spec.hc,
            timeRangeFilter: {
              type: "between",
              startTime: chunk.startDate,
              endTime: chunk.endDate
            },
            pageSize: Math.min(1000, limit),
            ...(pageToken ? { pageToken } : {})
          });
          const batch = res?.records || res?.samples || [];
          all.push(...batch);
          pageToken = res?.pageToken || res?.nextPageToken || null;
          pages += 1;
        } while (pageToken && pages < 25);
        return all;
      }
    }

    return [];
  };

  const querySingleMetric = async (backend, metric, range, limit) => {
    const rawCombined = [];
    for (const chunk of range.chunks) {
      const part = await readChunkRaw(backend, metric, chunk, limit);
      if (Array.isArray(part) && part.length > 0) rawCombined.push(...part);
    }
    const normalized = normalizeHealthRecords(metric, rawCombined, backend.platform);
    // Final deduplication across chunk boundaries
    const byKey = new Map();
    for (const rec of normalized) byKey.set(rec.sampleKey, rec);
    return Array.from(byKey.values()).sort((a, b) =>
      String(a.startAt).localeCompare(String(b.startAt))
    );
  };

  const query = async (args = {}) => {
    const backend = detectBackend();
    if (!backend.plugin) {
      throw new Error("HealthKit / Health Connect plugin unavailable on this device");
    }
    if (args.ensurePermissions) {
      await requestPermissions(args);
    }
    const range = resolveHealthRange(args);
    const limit = Number(args.limit ?? 2500);
    const requestedList = args.metrics
      ? args.metrics.map(canonicalMetric).filter(Boolean)
      : args.metric
      ? [canonicalMetric(args.metric)].filter(Boolean)
      : null;

    if (!requestedList || requestedList.length === 0) {
      throw new Error("Specify valid health `metric` or `metrics`");
    }

    const data = {};
    const counts = {};
    const allSamples = [];

    for (const m of requestedList) {
      const rows = await querySingleMetric(backend, m, range, limit);
      data[m] = rows;
      counts[m] = rows.length;
      allSamples.push(...rows);
    }

    if (args.persist && typeof persistSamplesFn === "function" && allSamples.length > 0) {
      await persistSamplesFn(allSamples);
    }

    const single = !args.metrics && requestedList.length === 1 ? requestedList[0] : null;
    return {
      platform: backend.platform,
      backend: backend.kind,
      range: {
        startDate: range.startDate,
        endDate: range.endDate,
        days: range.days
      },
      ...(single
        ? {
            metric: single,
            records: data[single],
            ...(single === "steps" ? { dailyTotals: summarizeDailySteps(data.steps) } : {})
          }
        : {
            metrics: data,
            ...(data.steps ? { dailyStepTotals: summarizeDailySteps(data.steps) } : {})
          }),
      counts
    };
  };

  const backfill = async (args = {}) => {
    const days = Math.min(60, Math.max(30, Number(args.days ?? 60)));
    const metrics =
      Array.isArray(args.metrics) && args.metrics.length > 0
        ? args.metrics
        : HEALTH_METRICS_ALL;
    return await query({
      ...args,
      days: args.startDate && args.endDate ? undefined : days,
      metrics,
      chunkDays: Number(args.chunkDays ?? 15),
      ensurePermissions: args.ensurePermissions !== false
    });
  };

  return { isAvailable, requestPermissions, query, read: query, backfill };
}

/* ---------------- Biometric Unlock Service (kine-photos.js) ---------------- */

function normalizeBiometryType(code, platform) {
  if (typeof code === "string") {
    const s = code.toLowerCase();
    if (s.includes("face")) return platform === "ios" ? "faceId" : "face";
    if (s.includes("touch")) return "touchId";
    if (s.includes("finger")) return "fingerprint";
    if (s.includes("iris")) return "iris";
    if (s.includes("multi")) return "multiple";
    if (s.includes("none")) return "none";
    return s;
  }
  const map = {
    0: "none",
    1: "touchId",
    2: "faceId",
    3: "fingerprint",
    4: "face",
    5: "iris",
    6: "multiple"
  };
  return map[Number(code)] || "none";
}

function createBiometricService(ctx, customPlugins) {
  const getPlugins = () => ({
    nativeBio: resolvePlugin(ctx, customPlugins, "NativeBiometric"),
    bioAuth: resolvePlugin(ctx, customPlugins, "BiometricAuth", "BiometricAuthNative")
  });

  const isAvailable = async (args = {}) => {
    const platform = getPlatform();
    const { nativeBio, bioAuth } = getPlugins();

    if (nativeBio?.isAvailable) {
      const res = await nativeBio.isAvailable({
        useFallback: Boolean(args.useFallback ?? args.allowDeviceCredential ?? false)
      });
      const available = Boolean(res?.isAvailable);
      return {
        available,
        isAvailable: available,
        biometryType: normalizeBiometryType(res?.biometryType, platform),
        strong: available,
        errorCode: res?.errorCode ?? null
      };
    }

    if (bioAuth?.checkBiometry) {
      const res = await bioAuth.checkBiometry();
      const available = Boolean(res?.isAvailable);
      return {
        available,
        isAvailable: available,
        biometryType: normalizeBiometryType(res?.biometryType, platform),
        strong: Boolean(res?.strongBiometryIsAvailable ?? available),
        reason: res?.reason || null
      };
    }

    if (globalThis.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable) {
      const available =
        await globalThis.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
      return {
        available,
        isAvailable: available,
        biometryType: available ? "webauthn" : "none",
        strong: available
      };
    }

    return { available: false, isAvailable: false, biometryType: "none", strong: false };
  };

  const authenticate = async (args = {}) => {
    const platform = getPlatform();
    const { nativeBio, bioAuth } = getPlugins();
    const reason = args.reason || "Authenticate to unlock vault";
    const title = args.title || "Biometric Unlock";
    const subtitle = args.subtitle || "";
    const description = args.description || reason;
    const negativeButtonText = args.negativeButtonText || args.cancelTitle || "Use PIN";
    const useFallback = Boolean(args.useFallback ?? args.allowDeviceCredential ?? false);

    try {
      const status = await isAvailable({ useFallback });
      if (!status.available) {
        const unavailableErr = new Error("Biometric authentication is not available");
        unavailableErr.code = "BIOMETRIC_UNAVAILABLE";
        throw unavailableErr;
      }

      if (nativeBio?.verifyIdentity) {
        await nativeBio.verifyIdentity({
          reason,
          title,
          subtitle,
          description,
          negativeButtonText,
          useFallback,
          maxAttempts: Number(args.maxAttempts ?? 3)
        });
      } else if (bioAuth?.authenticate) {
        await bioAuth.authenticate({
          reason,
          cancelTitle: negativeButtonText,
          allowDeviceCredential: useFallback,
          iosFallbackTitle: negativeButtonText,
          androidTitle: title,
          androidSubtitle: subtitle
        });
      } else {
        const noPluginErr = new Error("Native biometric authenticator unavailable");
        noPluginErr.code = "BIOMETRIC_PLUGIN_MISSING";
        throw noPluginErr;
      }

      let credentials = null;
      if (args.credentialServer && nativeBio?.getCredentials) {
        credentials = await nativeBio.getCredentials({ server: String(args.credentialServer) });
      }

      return {
        verified: true,
        authenticated: true,
        biometryType: status.biometryType,
        platform,
        at: Date.now(),
        ...(credentials ? { credentials } : {})
      };
    } catch (err) {
      if (args.softFail === true) {
        return {
          verified: false,
          authenticated: false,
          code: err?.code || "BIOMETRIC_FAILED",
          error: err?.message || String(err),
          at: Date.now()
        };
      }
      const wrapped = new Error(err?.message || "Biometric verification failed or cancelled");
      wrapped.code = err?.code || "BIOMETRIC_FAILED";
      throw wrapped;
    }
  };

  const setSecret = async (args = {}) => {
    const { nativeBio } = getPlugins();
    if (!nativeBio?.setCredentials) {
      throw new Error("Keychain/Keystore credential storage unavailable");
    }
    if (args.requireAuth !== false) {
      await authenticate({ reason: args.reason || "Authorize saving vault PIN secret" });
    }
    const server = String(args.server || "zero-cloud-pocket.kine-photos");
    await nativeBio.setCredentials({
      server,
      username: String(args.username || "vault"),
      password: String(args.secret ?? args.password ?? "")
    });
    return { saved: true, server };
  };

  const getSecret = async (args = {}) => {
    const { nativeBio } = getPlugins();
    if (!nativeBio?.getCredentials) {
      throw new Error("Keychain/Keystore credential storage unavailable");
    }
    await authenticate({
      reason: args.reason || "Unlock Kine Photos",
      title: args.title || "Kine Photos Unlock",
      negativeButtonText: args.negativeButtonText || "Use PIN",
      useFallback: args.useFallback
    });
    const server = String(args.server || "zero-cloud-pocket.kine-photos");
    const cred = await nativeBio.getCredentials({ server });
    return {
      verified: true,
      server,
      username: cred?.username ?? "vault",
      secret: cred?.password ?? null
    };
  };

  const deleteSecret = async (args = {}) => {
    const { nativeBio } = getPlugins();
    if (!nativeBio?.deleteCredentials) {
      throw new Error("Keychain/Keystore credential storage unavailable");
    }
    const server = String(args.server || "zero-cloud-pocket.kine-photos");
    await nativeBio.deleteCredentials({ server });
    return { deleted: true, server };
  };

  return {
    isAvailable,
    check: isAvailable,
    authenticate,
    verify: authenticate,
    verifyIdentity: authenticate,
    setSecret,
    getSecret,
    deleteSecret
  };
}

/* ---------------- Unified Barcode Scanner Service (Nutrition & QR) ---------------- */

const NUTRITION_FORMATS = [
  "EAN_13",
  "EAN_8",
  "UPC_A",
  "UPC_E",
  "CODE_128",
  "QR_CODE",
  "DATA_MATRIX"
];

function normalizeDigitsUpcEan(rawValue) {
  if (!rawValue) return null;
  const trimmed = String(rawValue).trim();
  if (!/^\d{8,14}$/.test(trimmed)) return null;
  return trimmed;
}

function createBarcodeService(ctx, customPlugins) {
  let activeLegacyScanner = null;

  const getScannerPlugin = () =>
    resolvePlugin(
      ctx,
      customPlugins,
      "BarcodeScanner",
      "CapacitorBarcodeScanner",
      "MLKitBarcodeScanner"
    );

  const stop = async () => {
    const plugin = activeLegacyScanner || getScannerPlugin();
    activeLegacyScanner = null;
    try {
      if (typeof plugin?.showBackground === "function") await plugin.showBackground();
      if (typeof plugin?.stopScan === "function") await plugin.stopScan();
      if (globalThis.document?.body) {
        globalThis.document.body.classList.remove("barcode-scanner-active");
      }
    } catch (_) {
      /* ignore cleanup errors */
    }
    return { stopped: true };
  };

  const scan = async (args = {}) => {
    const plugin = getScannerPlugin();
    const formats =
      Array.isArray(args.formats) && args.formats.length > 0
        ? args.formats
        : args.mode === "nutrition" || args.nutrition === true
        ? NUTRITION_FORMATS
        : undefined;

    let items = [];
    let cancelled = false;

    if (plugin) {
      if (typeof plugin.checkPermissions === "function") {
        const perm = await plugin.checkPermissions();
        if (perm?.camera && perm.camera !== "granted" && perm.camera !== "limited") {
          if (typeof plugin.requestPermissions === "function") {
            const req = await plugin.requestPermissions();
            if (req?.camera !== "granted" && req?.camera !== "limited") {
              throw new Error("Camera permission denied for barcode scanning");
            }
          }
        }
      } else if (typeof plugin.checkPermission === "function") {
        const perm = await plugin.checkPermission({ force: true });
        if (!perm?.granted) throw new Error("Camera permission denied for barcode scanning");
      }

      if (typeof plugin.scan === "function") {
        try {
          const res = await plugin.scan({ ...(formats ? { formats } : {}), ...args });
          if (Array.isArray(res?.barcodes)) {
            items = res.barcodes.map((b) => ({
              rawValue: b.rawValue ?? b.displayValue ?? b.value ?? "",
              displayValue: b.displayValue ?? b.rawValue ?? "",
              format: b.format || "UNKNOWN",
              valueType: b.valueType || null
            }));
          } else if (res?.content || res?.text || res?.ScanResult) {
            const val = res.content ?? res.text ?? res.ScanResult;
            items = [
              {
                rawValue: String(val),
                displayValue: String(val),
                format: res.format || "UNKNOWN",
                valueType: null
              }
            ];
          } else if (res?.cancelled || (Array.isArray(res?.barcodes) && res.barcodes.length === 0)) {
            cancelled = true;
          }
        } catch (err) {
          const msg = String(err?.message || err).toLowerCase();
          if (msg.includes("cancel") || msg.includes("dismiss")) cancelled = true;
          else throw err;
        }
      } else if (typeof plugin.scanBarcode === "function") {
        try {
          const res = await plugin.scanBarcode({
            hint: args.hint ?? 17,
            scanInstructions: args.prompt || "Align barcode inside frame",
            cameraDirection: args.cameraDirection ?? 1
          });
          if (res?.ScanResult) {
            items = [
              {
                rawValue: String(res.ScanResult),
                displayValue: String(res.ScanResult),
                format: res.format || "UNKNOWN",
                valueType: null
              }
            ];
          } else {
            cancelled = true;
          }
        } catch (err) {
          const msg = String(err?.message || err).toLowerCase();
          if (msg.includes("cancel")) cancelled = true;
          else throw err;
        }
      } else if (typeof plugin.startScan === "function") {
        activeLegacyScanner = plugin;
        try {
          if (typeof plugin.hideBackground === "function") await plugin.hideBackground();
          if (globalThis.document?.body) {
            globalThis.document.body.classList.add("barcode-scanner-active");
          }
          const res = await plugin.startScan(
            formats ? { targetedFormats: formats } : undefined
          );
          if (res?.hasContent && res.content) {
            items = [
              {
                rawValue: String(res.content),
                displayValue: String(res.content),
                format: res.format || "UNKNOWN",
                valueType: null
              }
            ];
          } else {
            cancelled = true;
          }
        } finally {
          await stop();
        }
      }
    } else if (args.image && typeof globalThis.BarcodeDetector === "function") {
      const detector = new globalThis.BarcodeDetector(
        formats ? { formats: formats.map((f) => f.toLowerCase()) } : undefined
      );
      const detected = await detector.detect(args.image);
      items = detected.map((d) => ({
        rawValue: d.rawValue,
        displayValue: d.rawValue,
        format: String(d.format || "UNKNOWN").toUpperCase(),
        valueType: null
      }));
    } else {
      throw new Error("No native BarcodeScanner plugin or BarcodeDetector available");
    }

    const primary = items[0] || null;
    const rawValue = primary?.rawValue || null;
    const result = {
      cancelled: cancelled || !primary,
      code: rawValue,
      barcode: rawValue,
      text: primary?.displayValue || rawValue,
      rawValue,
      upcEan: normalizeDigitsUpcEan(rawValue),
      format: primary?.format || null,
      barcodes: items,
      scannedAt: Date.now()
    };

    if (!result.cancelled && result.code) {
      ctx?.emit?.("barcode:scanned", result);
    }
    return result;
  };

  return { scan, barcodeScan: scan, stop };
}

/* ---------------- Core Companion Factory ---------------- */

async function startPocketCompanion(options = {}, cartridgeCtx = null) {
  const {
    roomId,
    pairingSecret,
    sqlCipherKey,
    readNativeBytes,
    writeNativeBytes,
    deleteNativeFile,
    joinRoom: customJoinRoom,
    plugins: customPlugins
  } = options;

  const ctx = cartridgeCtx || options.ctx || null;
  const { readDefault, writeDefault, deleteDefault } = createNativeFileHelpers(
    ctx,
    customPlugins
  );
  const readBytes = readNativeBytes
    ? async (p) => toUint8Array(await readNativeBytes(p))
    : readDefault;
  const writeBytes = writeNativeBytes
    ? async (p, b) => writeNativeBytes(p, toUint8Array(b))
    : writeDefault;
  const deleteFile = deleteNativeFile || deleteDefault;

  // Connect SQLCipher database via FastSQL or fallback to ctx.db
  const FastSQL = resolvePlugin(ctx, customPlugins, "FastSQL", "CapacitorFastSql");
  let ownsDb = false;
  let db = null;
  if (FastSQL && typeof FastSQL.connect === "function" && sqlCipherKey) {
    db = await FastSQL.connect({
      database: "pocket",
      encrypted: true,
      encryptionKey: sqlCipherKey
    });
    ownsDb = true;
  } else if (options.db) {
    db = options.db;
  } else if (ctx?.db) {
    db = ctx.db;
  } else {
    throw new Error("FastSQL plugin (or `ctx.db`) and `sqlCipherKey` are required");
  }

  const runSql = async (sql, params = []) => {
    if (typeof db.run === "function") return await db.run(sql, params);
    if (typeof db.execute === "function") return await db.execute(sql, params);
    throw new Error("Database driver missing `run` method");
  };

  const querySql = async (sql, params = []) => {
    if (typeof db.query === "function") return await db.query(sql, params);
    if (typeof db.select === "function") return await db.select(sql, params);
    throw new Error("Database driver missing `query` method");
  };

  const batchSql = async (statements = []) => {
    if (typeof db.executeBatch === "function") return await db.executeBatch(statements);
    if (typeof db.batch === "function") return await db.batch(statements);
    const results = [];
    for (const st of statements) {
      if (Array.isArray(st)) results.push(await runSql(st[0], st[1] || []));
      else results.push(await runSql(st.sql || st.statement, st.params || st.values || []));
    }
    return results;
  };

  // Bootstrap idempotent local tables for geo breadcrumbs, health backfill cache, and snapshot metadata
  await batchSql([
    [
      `CREATE TABLE IF NOT EXISTS geo_breadcrumbs (
        id TEXT PRIMARY KEY,
        watcher_id TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        accuracy REAL,
        altitude REAL,
        speed REAL,
        bearing REAL,
        recorded_at INTEGER NOT NULL,
        UNIQUE(watcher_id, recorded_at, lat, lng)
      )`,
      []
    ],
    [
      `CREATE TABLE IF NOT EXISTS health_samples (
        id TEXT PRIMARY KEY,
        sample_key TEXT NOT NULL UNIQUE,
        metric TEXT NOT NULL,
        source_platform TEXT NOT NULL,
        start_at TEXT NOT NULL,
        end_at TEXT NOT NULL,
        value_num REAL,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      []
    ],
    [
      `CREATE TABLE IF NOT EXISTS companion_snapshots (
        id TEXT PRIMARY KEY,
        rev INTEGER NOT NULL UNIQUE,
        sha256 TEXT,
        size_bytes INTEGER NOT NULL,
        exported_at INTEGER NOT NULL
      )`,
      []
    ]
  ]).catch(() => {
    /* tolerate read-only or mock DB handles during startup */
  });

  // Connect Trystero P2P room if roomId & joinRoom are available
  const joinRoomFn =
    customJoinRoom ||
    ctx?.mesh?.joinRoom ||
    globalThis.Trystero?.joinRoom ||
    globalThis.trystero?.joinRoom ||
    globalThis.joinRoom ||
    null;

  let room = null;
  let ownsRoom = false;
  if (options.room) {
    room = options.room;
  } else if (roomId && typeof joinRoomFn === "function") {
    room = joinRoomFn({ appId: APP_ID, password: pairingSecret }, roomId);
    ownsRoom = true;
  } else if (ctx?.mesh?.room) {
    room = ctx.mesh.room;
  }

  const rpc = wrapRoomAction(room, "rpc", { kind: "request" });
  const emitDbChange = wrapRoomAction(room, "db:changed");
  const snapAction = wrapRoomAction(room, "db:snapshot");
  const emitGeoAction = wrapRoomAction(room, "geo:location");

  let disposed = false;
  let rev = Number(globalThis.localStorage?.getItem("db_rev") || 0);
  let mirrorTimer = null;
  let geoMirrorTimer = null;
  let snapQueue = Promise.resolve();
  let lastSnapMeta = {
    rev: -1,
    sha256: null,
    size: 0,
    exportedAt: 0,
    filename: "snap.sqlite",
    activeFile: null
  };

  const syncState = (key, value) => {
    const target = ctx?.state?.[key];
    if (target && typeof target === "object" && "val" in target) {
      target.val = value;
    }
  };
  syncState("dbRev", rev);

  const materializeSnapshot = ({ force = false, broadcast = false, peerId } = {}) => {
    const job = snapQueue.then(async () => {
      if (disposed) throw new Error("Pocket companion is disposed");
      const targetRev = rev;
      const needsVacuum =
        force || lastSnapMeta.rev !== targetRev || !lastSnapMeta.activeFile;

      let bytes = null;
      if (!needsVacuum && lastSnapMeta.activeFile) {
        try {
          bytes = await readBytes(lastSnapMeta.activeFile);
        } catch (_) {
          bytes = null;
        }
      }

      if (!bytes || bytes.byteLength === 0) {
        if (mirrorTimer) {
          clearTimeout(mirrorTimer);
          mirrorTimer = null;
        }
        let targetFile = "snap.sqlite";
        await deleteFile(targetFile);
        try {
          await runSql("VACUUM INTO ?", [targetFile]);
        } catch (vacErr) {
          const fallbackFile = `snap_${targetRev}_${Date.now()}.sqlite`;
          await runSql("VACUUM INTO ?", [fallbackFile]);
          if (lastSnapMeta.activeFile && lastSnapMeta.activeFile !== "snap.sqlite") {
            await deleteFile(lastSnapMeta.activeFile);
          }
          targetFile = fallbackFile;
        }
        bytes = await readBytes(targetFile);
        if (targetFile !== "snap.sqlite") {
          try {
            await writeBytes("snap.sqlite", bytes);
            await deleteFile(targetFile);
            targetFile = "snap.sqlite";
          } catch (_) {
            /* retain fallbackFile reference for subsequent reads */
          }
        }
        const digest = await sha256Hex(bytes);
        const exportedAt = Date.now();
        lastSnapMeta = {
          rev: targetRev,
          sha256: digest,
          size: bytes.byteLength,
          exportedAt,
          filename: "snap.sqlite",
          activeFile: targetFile
        };
        await runSql(
          `INSERT INTO companion_snapshots (id, rev, sha256, size_bytes, exported_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(rev) DO UPDATE SET
             sha256 = excluded.sha256,
             size_bytes = excluded.size_bytes,
             exported_at = excluded.exported_at`,
          [
            globalThis.crypto.randomUUID(),
            targetRev,
            digest,
            bytes.byteLength,
            exportedAt
          ]
        ).catch(() => {});
        syncState("lastSnapshotAt", exportedAt);
      }

      if (broadcast) {
        snapAction.send(bytes, peerId, {
          rev: lastSnapMeta.rev,
          sha256: lastSnapMeta.sha256,
          size: lastSnapMeta.size
        });
      }
      ctx?.emit?.("db:snapshot", {
        rev: lastSnapMeta.rev,
        sha256: lastSnapMeta.sha256,
        size: lastSnapMeta.size,
        exportedAt: lastSnapMeta.exportedAt
      });

      return {
        bytes,
        meta: {
          rev: lastSnapMeta.rev,
          sha256: lastSnapMeta.sha256,
          size: lastSnapMeta.size,
          exportedAt: lastSnapMeta.exportedAt,
          filename: "snap.sqlite",
          mimeType: "application/vnd.sqlite3"
        }
      };
    });
    snapQueue = job.catch(() => {});
    return job;
  };

  const scheduleMirror = (tag) => {
    rev += 1;
    globalThis.localStorage?.setItem("db_rev", String(rev));
    syncState("dbRev", rev);
    const payload = { tag, rev, at: Date.now() };
    emitDbChange.send(payload);
    ctx?.emit?.("db:changed", payload);
    clearTimeout(mirrorTimer);
    mirrorTimer = setTimeout(() => {
      materializeSnapshot({ force: true, broadcast: true }).catch((err) => {
        ctx?.emit?.("companion:error", { stage: "mirror", error: err?.message || String(err) });
      });
    }, MIRROR_DEBOUNCE_MS);
  };

  const exportSnapshotOnDemand = async (args = {}) => {
    const { bytes, meta } = await materializeSnapshot({
      force: Boolean(args.force),
      broadcast: Boolean(args.broadcast),
      peerId: args.peerId
    });
    const blob = new Blob([bytes], { type: meta.mimeType });
    if (args.format === "blob" || args.rawBlob === true) return blob;
    if (args.format === "bytes" || args.rawBytes === true) return bytes;
    if (args.format === "base64" || args.encoding === "base64") {
      return { ...meta, base64: bytesToBase64(bytes) };
    }
    return {
      ...meta,
      blob,
      bytes
    };
  };

  /* ---- Native Plugin Adapters ---- */

  const Haptics = resolvePlugin(ctx, customPlugins, "Haptics");
  const Geolocation = resolvePlugin(ctx, customPlugins, "Geolocation");
  const BackgroundGeolocation = resolvePlugin(
    ctx,
    customPlugins,
    "BackgroundGeolocation"
  );
  const LocalNotifications = resolvePlugin(ctx, customPlugins, "LocalNotifications");

  // (1) Background Geolocation Watch / Stop
  const activeGeoWatchers = new Map();

  const persistBreadcrumb = async (point, mirrorDb) => {
    try {
      await runSql(
        `INSERT OR IGNORE INTO geo_breadcrumbs
         (id, watcher_id, lat, lng, accuracy, altitude, speed, bearing, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          point.id || globalThis.crypto.randomUUID(),
          point.watchId,
          point.latitude,
          point.longitude,
          point.accuracy,
          point.altitude,
          point.speed,
          point.bearing,
          point.recordedAt
        ]
      );
      if (mirrorDb && !geoMirrorTimer) {
        geoMirrorTimer = setTimeout(() => {
          geoMirrorTimer = null;
          if (!disposed) scheduleMirror("geo");
        }, 15000);
      }
    } catch (_) {
      /* ignore transient lock errors */
    }
  };

  const watchBackgroundGeo = async (args = {}) => {
    const watchId = String(args.watchId || globalThis.crypto.randomUUID());
    if (activeGeoWatchers.has(watchId)) {
      const existing = activeGeoWatchers.get(watchId);
      return {
        watchId,
        provider: existing.provider,
        startedAt: existing.startedAt,
        alreadyWatching: true
      };
    }

    const maxBuffer = Math.max(10, Math.min(5000, Number(args.maxBuffer ?? 500)));
    const entry = {
      watchId,
      provider: "none",
      nativeId: null,
      startedAt: Date.now(),
      count: 0,
      lastPoint: null,
      buffer: []
    };

    const handleLocation = (loc, err) => {
      if (disposed) return;
      if (err) {
        const errPayload = {
          watchId,
          code: err.code || "BG_GEO_ERROR",
          message: err.message || String(err),
          at: Date.now()
        };
        emitGeoAction.send({ error: errPayload });
        ctx?.emit?.("geo:error", errPayload);
        return;
      }
      if (!loc) return;
      const lat = loc.latitude ?? loc.coords?.latitude;
      const lng = loc.longitude ?? loc.coords?.longitude;
      if (lat == null || lng == null) return;

      const point = {
        id: globalThis.crypto.randomUUID(),
        watchId,
        latitude: Number(lat),
        longitude: Number(lng),
        accuracy: loc.accuracy ?? loc.coords?.accuracy ?? null,
        altitude: loc.altitude ?? loc.coords?.altitude ?? null,
        altitudeAccuracy: loc.altitudeAccuracy ?? loc.coords?.altitudeAccuracy ?? null,
        speed: loc.speed ?? loc.coords?.speed ?? null,
        bearing: loc.bearing ?? loc.heading ?? loc.coords?.heading ?? null,
        simulated: Boolean(loc.simulated),
        recordedAt: Number(loc.time || loc.timestamp || Date.now())
      };

      entry.count += 1;
      entry.lastPoint = point;
      entry.buffer.push(point);
      if (entry.buffer.length > maxBuffer) {
        entry.buffer.splice(0, entry.buffer.length - maxBuffer);
      }

      emitGeoAction.send(point);
      ctx?.emit?.("geo:location", point);
      if (args.persist !== false) {
        persistBreadcrumb(point, Boolean(args.mirrorDb));
      }
    };

    if (BackgroundGeolocation && typeof BackgroundGeolocation.addWatcher === "function") {
      entry.provider = "capacitor-background-geolocation";
      entry.nativeId = await BackgroundGeolocation.addWatcher(
        {
          backgroundTitle: args.backgroundTitle || "Zero-Cloud Pocket",
          backgroundMessage:
            args.backgroundMessage || "Recording location locally on device",
          requestPermissions: args.requestPermissions !== false,
          stale: Boolean(args.stale),
          distanceFilter: Number(args.distanceFilter ?? 10)
        },
        handleLocation
      );
    } else if (Geolocation && typeof Geolocation.watchPosition === "function") {
      entry.provider = "capacitor-geolocation";
      entry.nativeId = await Geolocation.watchPosition(
        {
          enableHighAccuracy: args.enableHighAccuracy !== false,
          timeout: Number(args.timeout ?? 15000),
          maximumAge: Number(args.maximumAge ?? 0)
        },
        handleLocation
      );
    } else if (globalThis.navigator?.geolocation?.watchPosition) {
      entry.provider = "web-geolocation";
      entry.nativeId = globalThis.navigator.geolocation.watchPosition(
        (pos) => handleLocation(pos, null),
        (err) => handleLocation(null, err),
        {
          enableHighAccuracy: args.enableHighAccuracy !== false,
          timeout: Number(args.timeout ?? 15000),
          maximumAge: Number(args.maximumAge ?? 0)
        }
      );
    } else {
      throw new Error("BackgroundGeolocation and Geolocation providers are unavailable");
    }

    activeGeoWatchers.set(watchId, entry);
    syncState("bgGeoWatching", activeGeoWatchers.size > 0);
    return { watchId, provider: entry.provider, startedAt: entry.startedAt };
  };

  const stopSingleGeoEntry = async (entry) => {
    try {
      if (
        entry.provider === "capacitor-background-geolocation" &&
        BackgroundGeolocation?.removeWatcher
      ) {
        await BackgroundGeolocation.removeWatcher({ id: entry.nativeId });
      } else if (
        entry.provider === "capacitor-geolocation" &&
        Geolocation?.clearWatch
      ) {
        await Geolocation.clearWatch({ id: entry.nativeId });
      } else if (
        entry.provider === "web-geolocation" &&
        globalThis.navigator?.geolocation?.clearWatch
      ) {
        globalThis.navigator.geolocation.clearWatch(entry.nativeId);
      }
    } catch (_) {
      /* ignore already-stopped watcher */
    }
  };

  const stopBackgroundGeo = async (args = {}) => {
    const targetId = args.watchId ?? args.id ?? null;
    const stoppedIds = [];

    if (targetId && !args.all) {
      const entry = activeGeoWatchers.get(String(targetId));
      if (entry) {
        await stopSingleGeoEntry(entry);
        activeGeoWatchers.delete(String(targetId));
        stoppedIds.push(String(targetId));
      }
    } else {
      for (const [id, entry] of Array.from(activeGeoWatchers.entries())) {
        await stopSingleGeoEntry(entry);
        activeGeoWatchers.delete(id);
        stoppedIds.push(id);
      }
    }

    syncState("bgGeoWatching", activeGeoWatchers.size > 0);
    return { stoppedIds, activeCount: activeGeoWatchers.size };
  };

  const drainBackgroundGeo = (args = {}) => {
    const targetId = args.watchId ?? args.id ?? null;
    const clear = args.clear !== false;
    const points = [];
    for (const [id, entry] of activeGeoWatchers.entries()) {
      if (targetId && id !== String(targetId)) continue;
      points.push(...entry.buffer);
      if (clear) entry.buffer.length = 0;
    }
    return {
      points,
      activeWatchers: Array.from(activeGeoWatchers.values()).map((e) => ({
        watchId: e.watchId,
        provider: e.provider,
        startedAt: e.startedAt,
        count: e.count,
        lastPoint: e.lastPoint
      }))
    };
  };

  // (2) Unified HealthKit / Health Connect Service
  const persistHealthSamples = async (samples) => {
    const now = Date.now();
    const statements = samples.map((s) => {
      const primaryNum =
        s.count ??
        s.valueMs ??
        s.bpm ??
        s.asleepMin ??
        s.weightKg ??
        s.durationSec ??
        null;
      return [
        `INSERT INTO health_samples
         (id, sample_key, metric, source_platform, start_at, end_at, value_num, payload_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(sample_key) DO UPDATE SET
           value_num = excluded.value_num,
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at`,
        [
          s.id || globalThis.crypto.randomUUID(),
          s.sampleKey,
          s.metric,
          s.sourcePlatform,
          s.startAt,
          s.endAt || s.startAt,
          primaryNum != null ? Number(primaryNum) : null,
          JSON.stringify(s),
          now
        ]
      ];
    });
    if (statements.length > 0) {
      await batchSql(statements);
      scheduleMirror("health");
    }
  };

  const healthService = createHealthService(ctx, customPlugins, persistHealthSamples);

  // (3) Local Notification Scheduling & Cancellation (`notify:schedule`, `notify:cancel`)
  const fallbackNotifTimers = new Map();

  const scheduleNotifications = async (args = {}) => {
    const rawList = Array.isArray(args.notifications)
      ? args.notifications
      : [args];
    const normalized = rawList.map((item) => {
      const intId = toNotifIntId(item.id);
      const schedule =
        item.schedule ||
        (item.at
          ? { at: new Date(item.at), allowWhileIdle: item.allowWhileIdle !== false }
          : undefined);
      return {
        ...item,
        id: intId,
        title: String(item.title ?? "Zero-Cloud Pocket"),
        body: String(item.body ?? ""),
        ...(schedule ? { schedule } : {})
      };
    });

    if (LocalNotifications?.schedule) {
      if (typeof LocalNotifications.checkPermissions === "function") {
        const perm = await LocalNotifications.checkPermissions();
        if (perm?.display !== "granted" && typeof LocalNotifications.requestPermissions === "function") {
          const req = await LocalNotifications.requestPermissions();
          if (req?.display !== "granted") {
            throw new Error("Local notification permission denied");
          }
        }
      }
      const nativePayload = normalized.map(({ at: _at, allowWhileIdle: _idle, ...rest }) => rest);
      await LocalNotifications.schedule({ notifications: nativePayload });
    } else if (typeof globalThis.Notification === "function") {
      if (globalThis.Notification.permission === "default") {
        await globalThis.Notification.requestPermission();
      }
      for (const n of normalized) {
        if (fallbackNotifTimers.has(n.id)) {
          clearTimeout(fallbackNotifTimers.get(n.id));
        }
        const fireAt = n.schedule?.at ? new Date(n.schedule.at).getTime() : Date.now();
        const delay = Math.max(0, fireAt - Date.now());
        const timer = setTimeout(() => {
          fallbackNotifTimers.delete(n.id);
          if (!disposed && globalThis.Notification.permission === "granted") {
            new globalThis.Notification(n.title, { body: n.body, data: n.extra });
          }
        }, delay);
        fallbackNotifTimers.set(n.id, timer);
      }
    } else {
      throw new Error("LocalNotifications plugin unavailable");
    }

    return {
      ids: normalized.map((n) => n.id),
      notifications: normalized.map((n) => ({ id: n.id, title: n.title }))
    };
  };

  const cancelNotifications = async (args = {}) => {
    let ids = [];
    if (args.all === true) {
      ids.push(...Array.from(fallbackNotifTimers.keys()));
      if (LocalNotifications?.getPending) {
        const pending = await LocalNotifications.getPending();
        if (Array.isArray(pending?.notifications)) {
          for (const p of pending.notifications) ids.push(toNotifIntId(p.id));
        }
      }
    } else if (Array.isArray(args.notifications)) {
      ids = args.notifications.map((n) => toNotifIntId(n?.id ?? n));
    } else if (Array.isArray(args.ids)) {
      ids = args.ids.map(toNotifIntId);
    } else if (args.id != null) {
      ids = [toNotifIntId(args.id)];
    }

    const uniqueIds = Array.from(new Set(ids));
    for (const id of uniqueIds) {
      if (fallbackNotifTimers.has(id)) {
        clearTimeout(fallbackNotifTimers.get(id));
        fallbackNotifTimers.delete(id);
      }
    }

    if (LocalNotifications?.cancel && uniqueIds.length > 0) {
      await LocalNotifications.cancel({
        notifications: uniqueIds.map((id) => ({ id }))
      });
    }
    if (args.clearDelivered && LocalNotifications?.removeAllDeliveredNotifications) {
      await LocalNotifications.removeAllDeliveredNotifications();
    }

    return { cancelledIds: uniqueIds, count: uniqueIds.length };
  };

  // (4) Biometric Authentication Service (`kine-photos.js` PIN unlock)
  const biometricService = createBiometricService(ctx, customPlugins);

  // (5) Barcode Scanner Service (Nutrition Cartridge & QR)
  const barcodeService = createBarcodeService(ctx, customPlugins);

  /* ---- Allowlisted RPC Registry ---- */

  const ALLOWLIST = {
    db: {
      query: ({ sql, params = [] }) => querySql(sql, params),
      run: async ({ sql, params = [], tag = "*" }) => {
        const r = await runSql(sql, params);
        scheduleMirror(tag);
        return r;
      },
      batch: async ({ statements, tag = "*" }) => {
        const r = await batchSql(statements);
        scheduleMirror(tag);
        return r;
      },
      restore: async ({ bytes, blob, base64, rev: newRev }) => {
        let rawBytes = bytes;
        if (!rawBytes && blob instanceof Blob) {
          rawBytes = new Uint8Array(await blob.arrayBuffer());
        } else if (!rawBytes && base64) {
          rawBytes = base64ToBytes(base64);
        }
        const u8 = toUint8Array(rawBytes);
        if (u8.byteLength === 0) throw new Error("Restore payload contains 0 bytes");
        clearTimeout(mirrorTimer);
        mirrorTimer = null;
        if (typeof db.close === "function") await db.close();
        await writeBytes("pocket.sqlite", u8);
        if (typeof db.open === "function") await db.open();
        rev = Number.isFinite(Number(newRev)) ? Number(newRev) : rev + 1;
        globalThis.localStorage?.setItem("db_rev", String(rev));
        lastSnapMeta.rev = -1;
        syncState("dbRev", rev);
        ctx?.emit?.("db:changed", { tag: "restore", rev, at: Date.now() });
        return { restoredRev: rev };
      },
      snapshot: (a) => exportSnapshotOnDemand(a),
      getSnapshot: (a) => exportSnapshotOnDemand(a),
      exportSnapshot: (a) => exportSnapshotOnDemand(a)
    },
    vault: {
      snapshot: (a) => exportSnapshotOnDemand(a),
      getSnapshot: (a) => exportSnapshotOnDemand(a)
    },
    backup: {
      snapshot: (a) => exportSnapshotOnDemand(a),
      getSnapshot: (a) => exportSnapshotOnDemand(a)
    },
    haptics: {
      impact: async (a) => {
        if (Haptics?.impact) return await Haptics.impact(a);
        globalThis.navigator?.vibrate?.(15);
        return { fallback: true };
      },
      vibrate: async (a) => {
        if (Haptics?.vibrate) return await Haptics.vibrate(a);
        globalThis.navigator?.vibrate?.(Number(a?.duration ?? 40));
        return { fallback: true };
      }
    },
    geolocation: {
      getCurrentPosition: async (a) => {
        if (Geolocation?.getCurrentPosition) return await Geolocation.getCurrentPosition(a);
        if (globalThis.navigator?.geolocation?.getCurrentPosition) {
          return await new Promise((resolve, reject) =>
            globalThis.navigator.geolocation.getCurrentPosition(resolve, reject, a)
          );
        }
        throw new Error("Geolocation unavailable");
      },
      watch: (a) => watchBackgroundGeo(a),
      watchBackground: (a) => watchBackgroundGeo(a),
      stop: (a) => stopBackgroundGeo(a),
      stopWatch: (a) => stopBackgroundGeo(a),
      clearWatch: (a) => stopBackgroundGeo(a),
      drain: (a) => drainBackgroundGeo(a),
      status: () => drainBackgroundGeo({ clear: false }),
      openSettings: async () => {
        if (BackgroundGeolocation?.openSettings) return await BackgroundGeolocation.openSettings();
        return { supported: false };
      }
    },
    bgGeo: {
      watch: (a) => watchBackgroundGeo(a),
      addWatcher: (a) => watchBackgroundGeo(a),
      stop: (a) => stopBackgroundGeo(a),
      removeWatcher: (a) => stopBackgroundGeo(a),
      drain: (a) => drainBackgroundGeo(a),
      status: () => drainBackgroundGeo({ clear: false }),
      openSettings: async () => {
        if (BackgroundGeolocation?.openSettings) return await BackgroundGeolocation.openSettings();
        return { supported: false };
      }
    },
    backgroundGeolocation: {
      watch: (a) => watchBackgroundGeo(a),
      stop: (a) => stopBackgroundGeo(a),
      drain: (a) => drainBackgroundGeo(a),
      status: () => drainBackgroundGeo({ clear: false })
    },
    health: {
      isAvailable: () => healthService.isAvailable(),
      requestPermissions: (a) => healthService.requestPermissions(a),
      query: (a) => healthService.query(a),
      read: (a) => healthService.read(a),
      backfill: (a) => healthService.backfill(a)
    },
    notify: {
      schedule: (a) => scheduleNotifications(a),
      cancel: (a) => cancelNotifications(a),
      getPending: async () => {
        if (LocalNotifications?.getPending) return await LocalNotifications.getPending();
        return {
          notifications: Array.from(fallbackNotifTimers.keys()).map((id) => ({ id }))
        };
      }
    },
    biometric: {
      isAvailable: (a) => biometricService.isAvailable(a),
      check: (a) => biometricService.check(a),
      authenticate: (a) => biometricService.authenticate(a),
      verify: (a) => biometricService.verify(a),
      verifyIdentity: (a) => biometricService.verifyIdentity(a),
      setSecret: (a) => biometricService.setSecret(a),
      getSecret: (a) => biometricService.getSecret(a),
      deleteSecret: (a) => biometricService.deleteSecret(a)
    },
    biometrics: {
      isAvailable: (a) => biometricService.isAvailable(a),
      authenticate: (a) => biometricService.authenticate(a),
      verify: (a) => biometricService.verify(a),
      setSecret: (a) => biometricService.setSecret(a),
      getSecret: (a) => biometricService.getSecret(a),
      deleteSecret: (a) => biometricService.deleteSecret(a)
    },
    barcode: {
      scan: (a) => barcodeService.scan(a),
      barcodeScan: (a) => barcodeService.scan(a),
      stop: () => barcodeService.stop()
    },
    barcodeScan: {
      scan: (a) => barcodeService.scan(a),
      stop: () => barcodeService.stop()
    },
    qr: {
      scan: (a) => barcodeService.scan(a),
      stop: () => barcodeService.stop()
    }
  };

  const dispatchRpc = async (req = {}) => {
    let { plugin, method, args } = req;
    const combined = req.action || (!plugin && method ? method : null);
    if (!plugin && typeof combined === "string") {
      if (combined === "barcodeScan") {
        plugin = "barcode";
        method = "scan";
      } else {
        const sep = combined.includes(":") ? ":" : combined.includes(".") ? "." : null;
        if (sep) {
          const [p, m] = combined.split(sep);
          plugin = p;
          method = m;
        }
      }
    }
    if (plugin === "barcodeScan" && !method) {
      method = "scan";
    }
    const fn = ALLOWLIST[plugin]?.[method];
    if (!fn) throw new Error(`Blocked RPC: ${plugin}.${method}`);
    return await fn(args || {});
  };

  rpc.onRequest(dispatchRpc);

  syncState("companionConnected", Boolean(room));
  ctx?.emit?.("companion:status", { connected: Boolean(room), rev });

  const teardown = async () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(mirrorTimer);
    mirrorTimer = null;
    clearTimeout(geoMirrorTimer);
    geoMirrorTimer = null;
    for (const timer of fallbackNotifTimers.values()) clearTimeout(timer);
    fallbackNotifTimers.clear();
    await stopBackgroundGeo({ all: true });
    await barcodeService.stop();
    if (ownsRoom && room && typeof room.leave === "function") {
      try {
        room.leave();
      } catch (_) {}
    }
    if (ownsDb && db && typeof db.close === "function") {
      try {
        await db.close();
      } catch (_) {}
    }
    syncState("companionConnected", false);
    ctx?.emit?.("companion:status", { connected: false, rev });
  };

  teardown.rpc = (plugin, method, args) =>
    typeof plugin === "object"
      ? dispatchRpc(plugin)
      : dispatchRpc({ plugin, method, args });
  teardown.barcodeScan = (args) => barcodeService.scan(args);
  teardown.getSnapshotBlob = (args) =>
    exportSnapshotOnDemand({ ...args, format: args?.format || "blob" });
  teardown.exportSnapshot = (args) => exportSnapshotOnDemand(args);
  teardown.authenticateBiometric = (args) => biometricService.authenticate(args);
  teardown.backfillHealth = (args) => healthService.backfill(args);
  teardown.watchBackgroundGeo = (args) => watchBackgroundGeo(args);
  teardown.stopBackgroundGeo = (args) => stopBackgroundGeo(args);
  teardown.allowlist = ALLOWLIST;

  return teardown;
}

/* ---------------- Zero-Cloud Pocket Cartridge Lifecycle ---------------- */

let activeCtx = null;
let activeCompanionStop = null;
let standaloneBarcode = null;
let standaloneBiometric = null;
let standaloneHealth = null;
const unsubscribers = [];
const registeredKeys = [];
const patchedNativeKeys = [];

function setRegistryEntry(registry, key, value) {
  if (!registry) return;
  if (typeof registry.register === "function") {
    registry.register(key, value);
    registeredKeys.push(key);
  } else if (typeof registry.set === "function") {
    registry.set(key, value);
    registeredKeys.push(key);
  } else if (typeof registry === "object") {
    registry[key] = value;
    registeredKeys.push(key);
  }
}

function clearRegistryEntries(registry) {
  if (!registry) return;
  while (registeredKeys.length > 0) {
    const key = registeredKeys.pop();
    if (typeof registry.unregister === "function") registry.unregister(key);
    else if (typeof registry.delete === "function") registry.delete(key);
    else if (typeof registry === "object") delete registry[key];
  }
}

function ensureReactiveState(ctx, key, initial) {
  if (!ctx?.state) return null;
  if (ctx.state[key] != null) return ctx.state[key];
  if (typeof ctx.van?.state === "function") {
    ctx.state[key] = ctx.van.state(initial);
    return ctx.state[key];
  }
  ctx.state[key] = { val: initial };
  return ctx.state[key];
}

function ensureInitialized(ctx) {
  if (!ctx || activeCtx === ctx) return;
  activeCtx = ctx;

  ensureReactiveState(ctx, "companionConnected", false);
  ensureReactiveState(
    ctx,
    "dbRev",
    Number(globalThis.localStorage?.getItem("db_rev") || 0)
  );
  ensureReactiveState(ctx, "bgGeoWatching", false);
  ensureReactiveState(ctx, "lastSnapshotAt", 0);

  standaloneBarcode = createBarcodeService(ctx);
  standaloneBiometric = createBiometricService(ctx);
  standaloneHealth = createHealthService(ctx);

  const barcodeScan = (opts = {}) =>
    activeCompanionStop
      ? activeCompanionStop.barcodeScan(opts)
      : standaloneBarcode.scan(opts);

  const getSnapshot = async (opts = {}) => {
    if (!activeCompanionStop) {
      throw new Error("Pocket companion must be active to export snap.sqlite");
    }
    return await activeCompanionStop.exportSnapshot(opts);
  };

  const authenticateBiometric = (opts = {}) =>
    activeCompanionStop
      ? activeCompanionStop.authenticateBiometric(opts)
      : standaloneBiometric.authenticate(opts);

  const invokeRpc = async (pluginOrReq, method, args) => {
    if (activeCompanionStop) {
      return await activeCompanionStop.rpc(pluginOrReq, method, args);
    }
    const req =
      typeof pluginOrReq === "object"
        ? pluginOrReq
        : { plugin: pluginOrReq, method, args };
    if (req.plugin === "barcode" || req.plugin === "qr" || req.plugin === "barcodeScan") {
      return await barcodeScan(req.args || {});
    }
    if (req.plugin === "biometric" || req.plugin === "biometrics") {
      const fn = standaloneBiometric[req.method || "authenticate"];
      if (fn) return await fn(req.args || {});
    }
    if (req.plugin === "health") {
      const fn = standaloneHealth[req.method || "query"];
      if (fn) return await fn(req.args || {});
    }
    throw new Error("Pocket companion session is not started");
  };

  const bridgeApi = {
    startPocketCompanion: async (opts = {}) => {
      if (activeCompanionStop) await activeCompanionStop();
      activeCompanionStop = await startPocketCompanion({ ...opts, ctx }, ctx);
      return activeCompanionStop;
    },
    stopPocketCompanion: async () => {
      if (activeCompanionStop) {
        const stop = activeCompanionStop;
        activeCompanionStop = null;
        await stop();
      }
    },
    rpc: invokeRpc,
    barcodeScan,
    getSnapshot,
    getSnapshotBlob: (opts = {}) => getSnapshot({ ...opts, format: "blob" }),
    authenticateBiometric,
    biometric: standaloneBiometric,
    health: standaloneHealth
  };

  setRegistryEntry(ctx.registry, CARTRIDGE_ID, bridgeApi);
  setRegistryEntry(ctx.registry, "barcodeScan", barcodeScan);
  setRegistryEntry(ctx.registry, "biometricAuth", authenticateBiometric);
  setRegistryEntry(ctx.registry, "vaultSnapshot", getSnapshot);

  if (ctx.native && typeof ctx.native === "object") {
    const nativePatches = {
      barcodeScan,
      authenticateBiometric,
      getSnapshotBlob: (opts = {}) => getSnapshot({ ...opts, format: "blob" }),
      companionRpc: invokeRpc
    };
    for (const [k, fn] of Object.entries(nativePatches)) {
      if (!(k in ctx.native)) {
        ctx.native[k] = fn;
        patchedNativeKeys.push(k);
      }
    }
  }

  if (typeof ctx.on === "function") {
    const sub1 = ctx.on("companion:start", async (opts = {}) => {
      try {
        await bridgeApi.startPocketCompanion(opts);
        ctx.toast?.("Pocket Companion connected");
      } catch (err) {
        ctx.toast?.(`Companion failed: ${err?.message || err}`);
      }
    });
    const sub2 = ctx.on("companion:stop", async () => {
      await bridgeApi.stopPocketCompanion();
    });
    const sub3 = ctx.on("companion:rpc", async (payload = {}) => {
      try {
        const res = await invokeRpc(payload);
        payload.reply?.(null, res);
      } catch (err) {
        payload.reply?.(err, null);
      }
    });
    const sub4 = ctx.on("barcode:scan", async (payload = {}) => {
      try {
        const res = await barcodeScan(payload.args || payload);
        payload.reply?.(null, res);
      } catch (err) {
        payload.reply?.(err, null);
      }
    });
    const sub5 = ctx.on("vault:snapshot", async (payload = {}) => {
      try {
        const res = await getSnapshot(payload.args || payload);
        payload.reply?.(null, res);
      } catch (err) {
        payload.reply?.(err, null);
      }
    });
    const sub6 = ctx.on("biometric:authenticate", async (payload = {}) => {
      try {
        const res = await authenticateBiometric(payload.args || payload);
        payload.reply?.(null, res);
      } catch (err) {
        payload.reply?.(err, null);
      }
    });
    for (const s of [sub1, sub2, sub3, sub4, sub5, sub6]) {
      if (typeof s === "function") unsubscribers.push(s);
    }
  }
}

function renderCompanionView(ctx) {
  ensureInitialized(ctx);
  const van = ctx?.van;
  const t = ctx?.tags;
  if (!van || !t) return null;

  const { div, h3, p, span, input, button, label, pre } = t;
  const roomInput = van.state("");
  const secretInput = van.state("");
  const keyInput = van.state("");
  const logLine = van.state("Ready.");

  const connectedState = ensureReactiveState(ctx, "companionConnected", false);
  const revState = ensureReactiveState(ctx, "dbRev", 0);
  const geoState = ensureReactiveState(ctx, "bgGeoWatching", false);

  const api =
    ctx.registry?.get?.(CARTRIDGE_ID) || ctx.registry?.[CARTRIDGE_ID] || null;

  const handleConnect = async () => {
    try {
      logLine.val = "Starting companion...";
      await api?.startPocketCompanion({
        roomId: roomInput.val.trim() || undefined,
        pairingSecret: secretInput.val || undefined,
        sqlCipherKey: keyInput.val || undefined
      });
      logLine.val = "Companion active.";
      ctx.toast?.("Pocket Companion active");
    } catch (err) {
      logLine.val = `Error: ${err?.message || err}`;
      ctx.toast?.(logLine.val);
    }
  };

  const handleDisconnect = async () => {
    await api?.stopPocketCompanion();
    logLine.val = "Companion stopped.";
  };

  const handleSnapshot = async () => {
    try {
      const snap = await api?.getSnapshot({ force: true });
      logLine.val = `snap.sqlite ready (rev ${snap.rev}, ${snap.size} bytes, sha256 ${String(
        snap.sha256 || ""
      ).slice(0, 12)}…)`;
      ctx.toast?.("Snapshot exported");
    } catch (err) {
      logLine.val = `Snapshot error: ${err?.message || err}`;
    }
  };

  const handleScan = async () => {
    try {
      const res = await api?.barcodeScan({ mode: "nutrition" });
      logLine.val = res?.cancelled
        ? "Scan cancelled."
        : `Scanned [${res.format}]: ${res.code}`;
    } catch (err) {
      logLine.val = `Scan error: ${err?.message || err}`;
    }
  };

  const handleHealthBackfill = async () => {
    try {
      logLine.val = "Running 60-day health backfill...";
      const res = await api?.rpc("health", "backfill", { days: 60, persist: Boolean(activeCompanionStop) });
      logLine.val = `Health backfill (${res.platform}): ${JSON.stringify(res.counts)}`;
    } catch (err) {
      logLine.val = `Health error: ${err?.message || err}`;
    }
  };

  const handleToggleGeo = async () => {
    try {
      if (geoState.val) {
        await api?.rpc("bgGeo", "stop", { all: true });
        logLine.val = "Background geolocation stopped.";
      } else {
        const res = await api?.rpc("bgGeo", "watch", { distanceFilter: 15 });
        logLine.val = `Background geolocation watching (${res.provider}).`;
      }
    } catch (err) {
      logLine.val = `Geo error: ${err?.message || err}`;
    }
  };

  const handleBioTest = async () => {
    try {
      const res = await api?.authenticateBiometric({
        reason: "Verify Pocket Companion biometrics"
      });
      logLine.val = `Biometric verified (${res.biometryType}).`;
    } catch (err) {
      logLine.val = `Biometric rejected: ${err?.message || err}`;
    }
  };

  return div(
    { class: "pocket-companion-cartridge", style: "display:flex;flex-direction:column;gap:12px;padding:12px;" },
    h3({ style: "margin:0;" }, "Pocket Companion Bridge"),
    p(
      { style: "margin:0;font-size:0.9em;opacity:0.8;" },
      () =>
        `Status: ${connectedState.val ? "Active" : "Standby"} · DB Rev: ${
          revState.val
        } · BG Geo: ${geoState.val ? "Watching" : "Off"}`
    ),
    div(
      { style: "display:grid;gap:8px;" },
      label(
        { style: "display:flex;flex-direction:column;gap:4px;font-size:0.85em;" },
        span("Room ID"),
        input({
          type: "text",
          placeholder: "pocket-room-id",
          value: roomInput,
          oninput: (e) => {
            roomInput.val = e.target.value;
          }
        })
      ),
      label(
        { style: "display:flex;flex-direction:column;gap:4px;font-size:0.85em;" },
        span("Pairing Secret"),
        input({
          type: "password",
          placeholder: "Shared Trystero room secret",
          value: secretInput,
          oninput: (e) => {
            secretInput.val = e.target.value;
          }
        })
      ),
      label(
        { style: "display:flex;flex-direction:column;gap:4px;font-size:0.85em;" },
        span("SQLCipher Key"),
        input({
          type: "password",
          placeholder: "Local pocket.sqlite key",
          value: keyInput,
          oninput: (e) => {
            keyInput.val = e.target.value;
          }
        })
      )
    ),
    div(
      { style: "display:flex;flex-wrap:wrap;gap:8px;" },
      button({ onclick: handleConnect }, "Start Companion"),
      button({ onclick: handleDisconnect }, "Stop"),
      button({ onclick: handleSnapshot }, "Export snap.sqlite"),
      button({ onclick: handleScan }, "Scan Barcode"),
      button({ onclick: handleHealthBackfill }, "60d Health Backfill"),
      button({ onclick: handleToggleGeo }, () =>
        geoState.val ? "Stop BG Geo" : "Watch BG Geo"
      ),
      button({ onclick: handleBioTest }, "Verify Biometrics")
    ),
    pre(
      {
        style:
          "margin:0;padding:8px;border-radius:6px;background:rgba(127,127,127,0.12);font-size:0.8em;white-space:pre-wrap;"
      },
      () => logLine.val
    )
  );
}

async function disposeCartridge() {
  while (unsubscribers.length > 0) {
    const off = unsubscribers.pop();
    try {
      off();
    } catch (_) {}
  }
  if (standaloneBarcode) {
    await standaloneBarcode.stop();
    standaloneBarcode = null;
  }
  standaloneBiometric = null;
  standaloneHealth = null;
  if (activeCompanionStop) {
    const stop = activeCompanionStop;
    activeCompanionStop = null;
    await stop();
  }
  if (activeCtx) {
    clearRegistryEntries(activeCtx.registry);
    if (activeCtx.native && typeof activeCtx.native === "object") {
      while (patchedNativeKeys.length > 0) {
        delete activeCtx.native[patchedNativeKeys.pop()];
      }
    }
    activeCtx = null;
  }
}

export default {
  id: CARTRIDGE_ID,
  name: "Pocket Companion",
  icon: "📡",
  startPocketCompanion,
  init(ctx) {
    ensureInitialized(ctx);
  },
  render(ctx) {
    return renderCompanionView(ctx);
  },
  view(ctx) {
    return renderCompanionView(ctx);
  },
  mount(elOrCtx, maybeCtx) {
    const hasContainer = elOrCtx && typeof elOrCtx.appendChild === "function";
    const ctx = hasContainer ? maybeCtx : elOrCtx;
    const dom = renderCompanionView(ctx);
    if (hasContainer && dom) {
      if (ctx?.van?.add) ctx.van.add(elOrCtx, dom);
      else elOrCtx.appendChild(dom);
    }
    return dom;
  },
  dispose() {
    return disposeCartridge();
  }
};
