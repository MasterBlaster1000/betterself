/**
 * @fileoverview Adds pause/resume controls, manual lap splitting, and interrupted-session crash recovery alongside live cardio workouts.
 * Checkpoints progress to SQLite cardio_checkpoints, reacts to cardio:live-state and cardio:gps, emits cardio:pause and cardio:lap, and attaches splits to cardio_sessions.
 * Runs as a standalone, zero-import cartridge that clears its 1-second interval timer and event listeners in dispose().
 */
export default ({ van, tags, toast, db, emit, on }) => {
  const { article, div, button, ul, li, b, small } = tags, unsubs = [];
  const fm = (s) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
  const st = van.state({ active: false, paused: false, sec: 0, dist: 0, laps: [], orphan: null });
  let timer = null, lapStartSec = 0, lapStartDist = 0;
  const init = () => db.batch([
    ["CREATE TABLE IF NOT EXISTS cardio_checkpoints(id TEXT PRIMARY KEY,paused INTEGER,sec INTEGER,dist REAL,laps TEXT,ts INTEGER)", []],
    ["CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", []]
  ], "cardio:init");
  const checkpoint = () => db.run("INSERT INTO cardio_checkpoints VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET paused=excluded.paused,sec=excluded.sec,dist=excluded.dist,laps=excluded.laps,ts=excluded.ts", ["active", st.val.paused ? 1 : 0, st.val.sec, st.val.dist, JSON.stringify(st.val.laps), Date.now()], "cardio:lap");
  const startClock = () => {
    clearInterval(timer);
    timer = setInterval(() => { if (!st.val.paused && st.val.active) { st.val = { ...st.val, sec: st.val.sec + 1 }; if (st.val.sec % 5 === 0) checkpoint(); } }, 1e3);
  };
  const togglePause = () => { const p = !st.val.paused; st.val = { ...st.val, paused: p }; emit("cardio:pause", { paused: p }); checkpoint(); };
  const addLap = () => {
    const s = st.val, dt = Math.max(1, s.sec - lapStartSec), dd = +(s.dist - lapStartDist).toFixed(1);
    lapStartSec = s.sec; lapStartDist = s.dist;
    const lap = { n: s.laps.length + 1, dt, dd, label: `L${s.laps.length + 1} ${fm(dt)} (${(dd / 1e3).toFixed(2)}km)` };
    st.val = { ...s, laps: [...s.laps, lap] }; emit("cardio:lap", lap); checkpoint();
  };
  const applySplits = async () => {
    const txt = st.val.laps.map(l => l.label).join(" | "), row = (await db.query("SELECT id FROM cardio_sessions ORDER BY ts DESC LIMIT 1"))?.[0];
    if (!txt || !row) return toast("No laps or session to attach", "Laps");
    await db.run("UPDATE cardio_sessions SET splits=? WHERE id=?", [txt, row.id], "cardio:log");
    toast("Attached laps to latest session", "Laps");
  };
  const recover = async () => {
    const o = st.val.orphan; if (!o) return;
    await db.run("INSERT OR IGNORE INTO cardio_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [crypto.randomUUID(), o.ts, "running", +(o.sec / 60).toFixed(2), o.dist, 0, 0, 0, 0, 0, 5, 0, "[0,0,0,0,0]", o.laps.map(l => l.label).join(" | "), "[]", "crash_recovery"], "cardio:log");
    await db.run("DELETE FROM cardio_checkpoints WHERE id='active'", [], "cardio:lap");
    st.val = { ...st.val, orphan: null }; toast("Recovered interrupted workout", "Recovery");
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem" },
    b(() => `Laps & Recovery — ${fm(st.val.sec)} · ${(st.val.dist / 1e3).toFixed(2)} km`),
    div({ style: "display:flex;gap:.35rem;flex-wrap:wrap" },
      button({ type: "button", style: "background:var(--ac);color:#fff", onclick: () => { st.val = { ...st.val, active: !st.val.active, paused: false }; st.val.active ? startClock() : clearInterval(timer); } }, () => st.val.active ? "Stop Lap Clock" : "Start Lap Clock"),
      button({ type: "button", onclick: togglePause }, () => st.val.paused ? "Resume" : "Pause"),
      button({ type: "button", onclick: addLap }, "Mark Lap"),
      button({ type: "button", onclick: applySplits }, "Attach to Last Session"),
      () => st.val.orphan ? button({ type: "button", onclick: recover }, `Recover (${fm(st.val.orphan.sec)})`) : small("")),
    () => ul(...st.val.laps.map(l => li(l.label))));
  unsubs.push(
    on("cardio:live-state", async d => {
      if (d?.on) { lapStartSec = lapStartDist = 0; st.val = { ...st.val, active: true, paused: false, sec: 0, dist: 0, laps: [] }; startClock(); }
      else if (d?.on === false) { clearInterval(timer); st.val = { ...st.val, active: false, paused: false }; await db.run("DELETE FROM cardio_checkpoints WHERE id='active'", [], "cardio:lap"); }
    }),
    on("cardio:gps", g => { if (st.val.active && !st.val.paused && g?.d) st.val = { ...st.val, dist: +(st.val.dist + g.d).toFixed(1) }; })
  );
  init().then(async () => {
    const r = (await db.query("SELECT * FROM cardio_checkpoints WHERE id='active'"))?.[0];
    if (r && r.sec > 0) try { st.val = { ...st.val, orphan: { sec: r.sec, dist: r.dist, ts: r.ts, laps: JSON.parse(r.laps || "[]") } }; } catch {}
  });
  return { id: "cardio-laps", dispose() { unsubs.splice(0).forEach(u => u?.()); clearInterval(timer); timer = null; } };
};
