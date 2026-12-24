/**
 * @fileoverview Runs the live cardio recording session with a 1-second timer, HR zone accumulation, Edward's TRIMP calculation, and a quick-start app action.
 * Consumes ble:hr, wearos:hr, cardio:gps, and cardio:prof events, emits cardio:live-state lifecycle signals, and persists finished workouts to SQLite cardio_sessions.
 * Operates as an independently deletable, zero-import cartridge that clears intervals and event listeners on dispose().
 */
export default ({ van, tags, toast, navigate, db, state, emit, on }) => {
  const { article, header, select, option, button, p } = tags, unsubs = [];
  const uid = () => crypto.randomUUID(), now = () => Date.now();
  const fm = (s) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
  const MODS = ["running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  const blank = (mod = "running") => ({ on: false, mod, sec: 0, dist: 0, gain: 0, loss: 0, hr: 0, maxHr: 0, hrSum: 0, hrN: 0, rr: [], pts: [], zSec: [0, 0, 0, 0, 0] });
  const live = van.state(blank());
  let timer = null, lastHrTs = 0, prof = { rhr: 58, mhr: 190, lthr: 0 };
  const hrZone = (hr) => {
    const { rhr, mhr, lthr } = state?.cardioProf?.val || prof;
    const [r, th] = rhr > 0 && mhr > rhr ? [(hr - rhr) / (mhr - rhr), [.5, .6, .7, .8, .9]] : lthr > 0 ? [hr / lthr, [.81, .89, .93, .99, 1.06]] : [hr / (mhr || 190), [.5, .6, .7, .8, .9]];
    return th.filter(t => r >= t).length;
  };
  const trimp = (zMin) => +(zMin.reduce((a, m, i) => a + m * (i + 1), 0)).toFixed(1);
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_sessions(id TEXT PRIMARY KEY,ts INTEGER,mod TEXT,dur REAL,dist REAL,elev REAL,avg_hr REAL,max_hr REAL,watts REAL,cad REAL,rpe REAL,trimp REAL,zones TEXT,splits TEXT,track TEXT,src TEXT)", [], "cardio:init");
  const onHr = (hr, rr = []) => {
    const t = now(), dt = lastHrTs ? Math.min(10, (t - lastHrTs) / 1e3) : 1; lastHrTs = t;
    const L = live.val, z = hrZone(hr), zSec = [...L.zSec]; if (L.on && z > 0) zSec[z - 1] += dt;
    live.val = { ...L, hr, maxHr: Math.max(L.maxHr, hr), hrSum: L.hrSum + hr, hrN: L.hrN + 1, rr: rr.length ? rr : L.rr, zSec };
  };
  const toggleRec = async () => {
    const L = live.val;
    if (!L.on) {
      live.val = { ...blank(L.mod), on: true, hr: L.hr, rr: L.rr };
      emit("cardio:live-state", { on: true });
      timer = setInterval(() => { live.val = { ...live.val, sec: live.val.sec + 1 }; }, 1e3);
      return;
    }
    clearInterval(timer); timer = null; emit("cardio:live-state", { on: false });
    if (L.sec > 0) {
      const zMin = L.zSec.map(s => +(s / 60).toFixed(2)), tr = trimp(zMin);
      await db.run("INSERT INTO cardio_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [uid(), now(), L.mod, +(L.sec / 60).toFixed(2), L.dist, L.gain, L.hrN ? Math.round(L.hrSum / L.hrN) : L.hr, L.maxHr, 0, 0, 5, tr, JSON.stringify(zMin), "", JSON.stringify(L.pts), L.pts.length ? "gps_live" : "ble_live"], "cardio:log");
      toast(`Saved ${L.mod} (${tr} TRIMP)`, "Cardio");
    }
    live.val = blank(L.mod);
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.75rem;border-radius:8px" },
    header({ style: "display:flex;gap:.4rem;align-items:center;flex-wrap:wrap" },
      select({ onchange: e => { live.val = { ...live.val, mod: e.target.value }; } }, ...MODS.map(m => option({ value: m }, m))),
      button({ type: "button", style: "background:var(--ac);color:#fff", onclick: toggleRec }, () => live.val.on ? `Stop (${fm(live.val.sec)})` : "Start Live")),
    p(() => `HR: ${live.val.hr || "--"} bpm (Z${hrZone(live.val.hr) || "-"}) | R-R: ${live.val.rr.slice(-3).join(",") || "--"} ms | Dist: ${(live.val.dist / 1e3).toFixed(2)} km | Elev +${live.val.gain}/-${live.val.loss}m | TRIMP: ${trimp(live.val.zSec.map(s => s / 60))}`));
  unsubs.push(
    on("ble:hr", d => d?.hr && onHr(d.hr, d.rr)),
    on("wearos:hr", d => d?.hr && onHr(d.hr, d.rr)),
    on("cardio:prof", pr => { if (pr) prof = { ...prof, ...pr }; }),
    on("cardio:gps", g => { const L = live.val; if (L.on && g?.pt) live.val = { ...L, dist: +(L.dist + (g.d || 0)).toFixed(1), gain: +(L.gain + (g.gain || 0)).toFixed(1), loss: +(L.loss + (g.loss || 0)).toFixed(1), pts: [...L.pts, [g.pt[0], g.pt[1], g.pt[2], g.pt[3], L.hr, 0]] }; })
  );
  init();
  return {
    id: "cardio-live",
    dispose() { unsubs.splice(0).forEach(u => u?.()); clearInterval(timer); timer = null; },
    action: { label: "Start Cardio", icon: "🏃", run: () => { navigate("cardio-live"); if (!live.val.on) toggleRec(); } }
  };
};
