/**
- @fileoverview Captures foreground GPS tracks via Capacitor native geolocation or the browser Geolocation API, computing cumulative Haversine distance and elevation gain/loss.
- Streams point deltas through cardio:gps, sends full tracks via cardio:track, and reacts to cardio:live-state, cardio:pause, and cardio:interval events without introducing pause-gap distance spikes.
- Functions as an air-gapped, zero-import cartridge that clears active geolocation watches and listeners in dispose().
 */
export default ({ van, tags, toast, native, emit, on }) => {
  const { article, div, button, small, b } = tags, unsubs = [];
  const now = () => Date.now(), sq = (x) => x * x, isCap = !!globalThis.Capacitor?.isNativePlatform?.();
  const hav = (a, b) => { const r = Math.PI / 180; return 12742e3 * Math.asin(Math.sqrt(sq(Math.sin((b[0] - a[0]) * r / 2)) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * sq(Math.sin((b[1] - a[1]) * r / 2)))); };
  const gps = van.state({ on: false, paused: false, interval: "", dist: 0, gain: 0, loss: 0, pts: [] });
  let geoId = null, resumeBreak = false;

  const setPaused = (paused) => {
    const g = gps.val;
    if (g.paused === paused) return;
    if (!paused) resumeBreak = true;
    gps.val = { ...g, paused };
  };

  const stop = () => {
    if (geoId != null) (isCap && native?.geolocation?.clearWatch ? native.geolocation.clearWatch({ id: geoId }) : navigator.geolocation?.clearWatch(geoId));
    geoId = null; resumeBreak = false;
    gps.val = { ...gps.val, on: false, paused: false, interval: "" };
  };

  const toggle = async () => {
    if (gps.val.on) return stop();
    const onPos = ({ coords: c } = {}) => {
      if (!c) return;
      const g = gps.val;
      if (!g.on || g.paused) return;
      const pt = [c.latitude, c.longitude, c.altitude || 0, now(), 0, 0], prev = g.pts.at(-1);
      const bridge = prev && !resumeBreak;
      resumeBreak = false;
      const d = bridge ? hav(prev, pt) : 0, de = bridge ? pt[2] - prev[2] : 0;
      const gain = Math.max(0, de), loss = Math.max(0, -de);
      gps.val = { ...g, on: true, dist: +(g.dist + d).toFixed(1), gain: +(g.gain + gain).toFixed(1), loss: +(g.loss + loss).toFixed(1), pts: [...g.pts, pt] };
      emit("cardio:gps", { d, gain, loss, pt, interval: g.interval });
    };
    if (isCap && native?.geolocation?.watchPosition) { geoId = await native.geolocation.watchPosition({ enableHighAccuracy: true }, onPos); gps.val = { ...gps.val, on: true, paused: false }; }
    else if (navigator.geolocation) { geoId = navigator.geolocation.watchPosition(onPos, e => toast(e.message, "GPS"), { enableHighAccuracy: true }); gps.val = { ...gps.val, on: true, paused: false }; }
    else toast("Geolocation unavailable", "GPS");
  };

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.4rem" },
    div({ style: "display:flex;gap:.4rem;align-items:center;flex-wrap:wrap" },
      b("GPS Tracker"),
      button({ type: "button", onclick: toggle }, () => gps.val.on ? (gps.val.paused ? "Stop GPS (Paused)" : "Stop GPS") : "Foreground GPS"),
      button({ type: "button", onclick: () => gps.val.pts.length && emit("cardio:track", { name: "live", pts: gps.val.pts }) }, "Send to Map"),
      small("Foreground GPS increases battery drain.")),
    small(() => `Dist: ${(gps.val.dist / 1e3).toFixed(2)} km | Elev +${gps.val.gain}/-${gps.val.loss}m | ${gps.val.pts.length} pts${gps.val.paused ? " · Paused" : ""}${gps.val.interval ? ` · ${gps.val.interval}` : ""}`));

  unsubs.push(
    on("cardio:live-state", (d) => {
      if (d?.on) { resumeBreak = false; gps.val = { ...gps.val, paused: false, interval: "", dist: 0, gain: 0, loss: 0, pts: [] }; }
      else if (d?.on === false) stop();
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
