/**
 * @fileoverview Computes live RMSSD HRV from R-R intervals, 7d/28d ACWR fatigue ratios, and weekly volume goal progress in a main view and summary widget.
 * Consumes ble:hr, wearos:hr, and db:changed events, persists daily records to SQLite cardio_readiness, and broadcasts snapshots via cardio:readiness.
 * Functions as a standalone, zero-import cartridge that cleanly detaches all event subscriptions in dispose().
 */
export default ({ van, tags, toast, db, emit, on }) => {
  const { article, div, label, input, button, b, small } = tags, unsubs = [];
  const day = () => new Date().toISOString().slice(0, 10);
  const st = van.state({ rmssd: 0, samples: 0, acwr: 0, wkMin: 0, goal: 150 });
  let rrBuf = [];
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_readiness(day TEXT PRIMARY KEY,rmssd REAL,goal_min INTEGER,acwr REAL,ts INTEGER)", [], "cardio:init");
  const calcRmssd = (arr) => {
    if (arr.length < 3) return 0;
    let sum = 0; for (let i = 1; i < arr.length; i++) sum += (arr[i] - arr[i - 1]) ** 2;
    return +Math.sqrt(sum / (arr.length - 1)).toFixed(1);
  };
  const refresh = async () => {
    const now = Date.now(); let sess = [], saved = null;
    try { sess = (await db.query("SELECT ts,dur,rpe FROM cardio_sessions WHERE ts>=?", [now - 28 * 864e5])) || []; } catch {}
    try { saved = (await db.query("SELECT * FROM cardio_readiness WHERE day=?", [day()]))?.[0]; } catch {}
    const acute = sess.filter(s => s.ts >= now - 7 * 864e5), aLoad = acute.reduce((a, s) => a + (s.dur || 0) * (s.rpe || 0), 0);
    const cLoad = sess.reduce((a, s) => a + (s.dur || 0) * (s.rpe || 0), 0) / 4;
    const acwr = cLoad > 0 ? +(aLoad / cLoad).toFixed(2) : 0, wkMin = Math.round(acute.reduce((a, s) => a + (s.dur || 0), 0));
    const next = { rmssd: saved?.rmssd ?? st.val.rmssd, samples: rrBuf.length, acwr, wkMin, goal: saved?.goal_min || st.val.goal || 150 };
    st.val = next; emit("cardio:readiness", next);
  };
  const save = async (goal = st.val.goal) => {
    const rm = rrBuf.length >= 3 ? calcRmssd(rrBuf) : st.val.rmssd;
    await db.run("INSERT INTO cardio_readiness VALUES(?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET rmssd=excluded.rmssd,goal_min=excluded.goal_min,acwr=excluded.acwr,ts=excluded.ts", [day(), rm, Math.max(10, +goal || 150), st.val.acwr, Date.now()], "cardio:readiness");
    st.val = { ...st.val, rmssd: rm, goal: Math.max(10, +goal || 150) }; toast(`Saved HRV ${rm}ms`, "Readiness");
  };
  const onHr = (d) => {
    if (!d?.rr?.length) return;
    rrBuf = [...rrBuf, ...d.rr.filter(x => x > 250 && x < 2000)].slice(-60);
    st.val = { ...st.val, rmssd: calcRmssd(rrBuf), samples: rrBuf.length };
  };
  const flag = () => st.val.acwr > 1.5 ? "⚠ High fatigue" : st.val.acwr >= 0.8 ? "✅ Optimal load" : "Low / building";
  const box = "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.4rem";
  const view = () => article({ style: box },
    b("HRV Readiness, ACWR & Weekly Goal"),
    small(() => `HRV RMSSD: ${st.val.rmssd || "--"} ms (${st.val.samples} R-R) · ACWR: ${st.val.acwr || "--"} (${flag()})`),
    small(() => `Weekly Volume: ${st.val.wkMin} / ${st.val.goal} min (${Math.min(100, Math.round(st.val.wkMin / Math.max(1, st.val.goal) * 100))}%)`),
    div({ style: "display:flex;gap:.45rem;flex-wrap:wrap;align-items:center" },
      label("Weekly Goal (min) ", input({ type: "number", value: () => st.val.goal, style: "width:4.5rem", onchange: e => save(+e.target.value) })),
      button({ type: "button", style: "background:var(--ac);color:#fff", onclick: () => save() }, "Save Daily HRV")));
  unsubs.push(on("ble:hr", onHr), on("wearos:hr", onHr), on("db:changed", d => { if (d?.tag === "cardio:log" || d?.tag === "cardio:readiness") refresh(); }));
  init().then(refresh);
  return {
    id: "cardio-readiness",
    dispose() { unsubs.splice(0).forEach(u => u?.()); },
    widget: { label: "Readiness", view: () => div({ style: box }, b(() => `HRV ${st.val.rmssd || "--"}ms · ACWR ${st.val.acwr || "--"}`), small(() => `${st.val.wkMin}/${st.val.goal} min wk`)) }
  };
};
