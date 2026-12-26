/**
 * @fileoverview Captures GPS tracks via a native Capacitor background-location plugin routed through companion.js (Android foreground service notification, iOS background location updates), retaining the browser Geolocation API strictly as a degraded web fallback with Screen Wake Lock and a "Keep screen awake" banner.
 * Computes cumulative Haversine distance and elevation gain/loss, streams point deltas with accuracyM metadata through cardio:gps, sends full tracks via cardio:track, and reacts to cardio:live-state, cardio:pause, and cardio:interval without pause-gap distance spikes.
 * Functions as an air-gapped, zero-import cartridge that clears active native/web geolocation watchers, wake locks, visibility listeners, and event listeners in dispose().
 */
export default ({ van, tags, toast, native, emit, on }) => {
  const { article, div, button, small, b } = tags, unsubs = [];
  const now = () => Date.now(), sq = (x) => x * x;
  const isCap = !!globalThis.Capacitor?.isNativePlatform?.();
  const num = (v) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
  const hav = (a, b) => {
    const r = Math.PI / 180;
    return 12742e3 * Math.asin(Math.sqrt(sq(Math.sin((b[0] - a[0]) * r / 2)) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * sq(Math.sin((b[1] - a[1]) * r / 2))));
  };

  const gps = van.state({
    on: false,
    paused: false,
    interval: "",
    mode: "idle",
    wakeLock: "off",
    accuracyM: null,
    dist: 0,
    gain: 0,
    loss: 0,
    pts: []
  });

  let stopWatch = null, wakeSentinel = null, onWakeRelease = null, onVisChange = null;
  let resumeBreak = false, sessionSeq = 0;

  const BG_OPTIONS = {
    backgroundTitle: "Cardio GPS Active",
    backgroundMessage: "Tracking route in background. Tap to return.",
    notificationTitle: "Cardio GPS Active",
    notificationText: "Tracking route in background.",
    channelName: "Cardio GPS Tracking",
    foregroundService: true,
    allowBackgroundLocationUpdates: true,
    showsBackgroundLocationIndicator: true,
    pausesLocationUpdatesAutomatically: false,
    requestPermissions: true,
    enableHighAccuracy: true,
    desiredAccuracy: "high",
    stale: false,
    distanceFilter: 0
  };

  const resolveBgPlugin = () => {
    const comp = native?.companion || globalThis.companion;
    const plug =
      comp?.backgroundGeolocation ||
      comp?.backgroundLocation ||
      native?.backgroundGeolocation ||
      native?.backgroundLocation ||
      globalThis.Capacitor?.Plugins?.BackgroundGeolocation;

    if (plug?.addWatcher) {
      return {
        async start(opts, onPos, onErr) {
          const id = await plug.addWatcher(opts, (loc, err) => (err ? onErr(err) : loc && onPos(loc)));
          return () => plug.removeWatcher?.({ id });
        }
      };
    }
    if (comp?.startBackgroundLocation || native?.startBackgroundLocation) {
      const host = comp?.startBackgroundLocation ? comp : native;
      return {
        async start(opts, onPos, onErr) {
          const id = await host.startBackgroundLocation(opts, onPos, onErr);
          return () => host.stopBackgroundLocation?.(id != null ? { id } : undefined);
        }
      };
    }
    if (plug?.watchPosition) {
      return {
        async start(opts, onPos, onErr) {
          const id = await plug.watchPosition(opts, (loc, err) => (err ? onErr(err) : loc && onPos(loc)));
          return () => plug.clearWatch?.({ id });
        }
      };
    }
    if (plug?.start) {
      return {
        async start(opts, onPos, onErr) {
          const id = await plug.start(opts, onPos, onErr);
          return () => plug.stop?.(id != null ? { id } : undefined);
        }
      };
    }
    return null;
  };

  const releaseWakeLock = () => {
    const sentinel = wakeSentinel;
    const handler = onWakeRelease;
    wakeSentinel = null;
    onWakeRelease = null;
    if (sentinel) {
      if (handler) sentinel.removeEventListener?.("release", handler);
      Promise.resolve(sentinel.release?.()).catch(() => {});
    }
  };

  const detachVisListener = () => {
    if (onVisChange && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisChange);
    }
    onVisChange = null;
  };

  const requestWakeLock = async (seq) => {
    if (!navigator.wakeLock?.request) {
      if (seq === sessionSeq) gps.val = { ...gps.val, wakeLock: "unsupported" };
      return;
    }
    try {
      releaseWakeLock();
      const sentinel = await navigator.wakeLock.request("screen");
      if (seq !== sessionSeq) {
        Promise.resolve(sentinel.release?.()).catch(() => {});
        return;
      }
      onWakeRelease = () => {
        if (wakeSentinel === sentinel) {
          wakeSentinel = null;
          onWakeRelease = null;
          if (gps.val.mode === "web-fallback") gps.val = { ...gps.val, wakeLock: "released" };
        }
      };
      sentinel.addEventListener?.("release", onWakeRelease);
      wakeSentinel = sentinel;
      gps.val = { ...gps.val, wakeLock: "active" };
    } catch {
      if (seq === sessionSeq) gps.val = { ...gps.val, wakeLock: "failed" };
    }
  };

  const setPaused = (paused) => {
    const g = gps.val;
    if (g.paused === paused) return;
    if (!paused) resumeBreak = true;
    gps.val = { ...g, paused };
  };

  const stop = () => {
    sessionSeq += 1;
    const cleanup = stopWatch;
    stopWatch = null;
    if (cleanup) Promise.resolve().then(() => cleanup()).catch(() => {});
    detachVisListener();
    releaseWakeLock();
    resumeBreak = false;
    gps.val = { ...gps.val, on: false, paused: false, interval: "", mode: "idle", wakeLock: "off", accuracyM: null };
  };

  const onPos = (pos = {}) => {
    const c = pos?.coords || pos;
    if (!c) return;
    const lat = num(c.latitude), lon = num(c.longitude);
    if (lat == null || lon == null) return;
    const g = gps.val;
    if (!g.on || g.paused) return;

    const alt = num(c.altitude) ?? 0;
    const rawAcc = num(c.accuracy ?? c.horizontalAccuracy ?? c.accuracyM);
    const accuracyM = rawAcc != null && rawAcc >= 0 ? +rawAcc.toFixed(1) : null;
    const ts = num(c.time) ?? num(pos?.timestamp) ?? now();

    const pt = [lat, lon, alt, ts, 0, 0], prev = g.pts.at(-1);
    const bridge = prev && !resumeBreak;
    resumeBreak = false;
    const d = bridge ? hav(prev, pt) : 0, de = bridge ? pt[2] - prev[2] : 0;
    const gain = Math.max(0, de), loss = Math.max(0, -de);

    gps.val = {
      ...g,
      on: true,
      accuracyM,
      dist: +(g.dist + d).toFixed(1),
      gain: +(g.gain + gain).toFixed(1),
      loss: +(g.loss + loss).toFixed(1),
      pts: [...g.pts, pt]
    };
    emit("cardio:gps", { d, gain, loss, pt, accuracyM, interval: g.interval });
  };

  const onGeoErr = (e) => {
    if (e?.code === "NOT_AUTHORIZED") {
      toast("Background location permission denied. Enable Always Allow in Settings.", "GPS");
      return;
    }
    toast(e?.message || String(e || "Location error"), "GPS");
  };

  const toggle = async () => {
    if (gps.val.on) return stop();
    const seq = ++sessionSeq;
    const bgPlugin = resolveBgPlugin();

    if (bgPlugin) {
      gps.val = { ...gps.val, on: true, paused: false, mode: "native-bg", wakeLock: "off", accuracyM: null };
      try {
        const cleanup = await bgPlugin.start(BG_OPTIONS, onPos, onGeoErr);
        if (seq !== sessionSeq) {
          if (cleanup) Promise.resolve().then(() => cleanup()).catch(() => {});
          return;
        }
        stopWatch = cleanup;
        return;
      } catch (e) {
        if (seq !== sessionSeq) return;
        gps.val = { ...gps.val, on: false, mode: "idle" };
        onGeoErr(e);
        return;
      }
    }

    if (isCap) {
      toast("Native background GPS plugin unavailable via companion.js; using degraded web fallback.", "GPS");
    }

    if (navigator.geolocation) {
      gps.val = { ...gps.val, on: true, paused: false, mode: "web-fallback", wakeLock: "off", accuracyM: null };
      const watchId = navigator.geolocation.watchPosition(onPos, onGeoErr, { enableHighAccuracy: true, maximumAge: 0 });
      stopWatch = () => navigator.geolocation.clearWatch(watchId);

      if (typeof document !== "undefined") {
        onVisChange = () => {
          if (document.visibilityState === "visible" && seq === sessionSeq && gps.val.on && gps.val.mode === "web-fallback") {
            requestWakeLock(seq);
          }
        };
        document.addEventListener("visibilitychange", onVisChange);
      }
      await requestWakeLock(seq);
      return;
    }

    toast("Geolocation unavailable", "GPS");
  };

  const view = () => article(
    { style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.4rem" },
    div(
      { style: "display:flex;gap:.4rem;align-items:center;flex-wrap:wrap" },
      b("GPS Tracker"),
      button({ type: "button", onclick: toggle }, () =>
        gps.val.on
          ? (gps.val.paused ? "Stop GPS (Paused)" : "Stop GPS")
          : (resolveBgPlugin() ? "Background GPS" : "Web GPS (Fallback)")
      ),
      button({ type: "button", onclick: () => gps.val.pts.length && emit("cardio:track", { name: "live", pts: gps.val.pts }) }, "Send to Map"),
      small(() =>
        gps.val.mode === "native-bg"
          ? "Native background GPS active (screen lock safe)."
          : (resolveBgPlugin() ? "Uses native background location service." : "Web fallback only — keep screen awake while tracking.")
      )
    ),
    div(
      {
        role: "status",
        style: () =>
          gps.val.mode === "web-fallback"
            ? "border:1px solid #d97706;background:rgba(217,119,6,.12);padding:.45rem .6rem;border-radius:6px;display:grid;gap:.2rem"
            : "display:none"
      },
      b("Keep screen awake — Degraded Web GPS Fallback"),
      small(() =>
        gps.val.wakeLock === "active"
          ? "Screen Wake Lock active. Locking the screen or switching apps will suspend browser GPS."
          : "Screen Wake Lock unavailable. Keep this page visible and disable auto-lock to prevent GPS suspension."
      )
    ),
    small(() => {
      const g = gps.val;
      const acc = g.accuracyM != null ? ` | ±${g.accuracyM}m` : "";
      const modeTag = g.mode === "native-bg" ? " · Native BG" : (g.mode === "web-fallback" ? " · Web Fallback" : "");
      return `Dist: ${(g.dist / 1e3).toFixed(2)} km | Elev +${g.gain}/-${g.loss}m${acc} | ${g.pts.length} pts${modeTag}${g.paused ? " · Paused" : ""}${g.interval ? ` · ${g.interval}` : ""}`;
    })
  );

  unsubs.push(
    on("cardio:live-state", (d) => {
      if (d?.on) {
        resumeBreak = false;
        gps.val = { ...gps.val, paused: false, interval: "", accuracyM: null, dist: 0, gain: 0, loss: 0, pts: [] };
      } else if (d?.on === false) {
        stop();
      }
    }),
    on("cardio:pause", (d) => setPaused(typeof d === "boolean" ? d : !!(d?.paused ?? d?.on))),
    on("cardio:interval", (d) => {
      if (!d) return;
      const type = String(d.type || d.event || "").toLowerCase();
      if (type === "pause" || d.paused === true) return setPaused(true);
      if (type === "resume" || d.paused === false) return setPaused(false);
      if (type === "stop" || type === "complete" || type === "cancel") {
        gps.val = { ...gps.val, interval: "" };
        return;
      }
      const phase = d.label || d.name || d.phase || "";
      if (phase) gps.val = { ...gps.val, interval: phase };
    })
  );

  return { id: "cardio-gps", view, dispose() { unsubs.splice(0).forEach(u => u?.()); stop(); } };
};
