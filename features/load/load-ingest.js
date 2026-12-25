/**
 * @fileoverview Listens for training load bus events, deduplicates entries, and aggregates daily session totals.
 * As a side effect, it initializes and writes to the training_load_events and daily_load_ledger SQLite tables, triggering db:changed notifications.
 * It operates as an air-gapped sibling cartridge with zero imports and clears its event listeners and deduplication cache on dispose.
 */
export default ({ db, on }) => {
  const seen = new Set(), num = v => +v || 0;
  const parseSets = s => {
    if (s && typeof s === "object") return s;
    try { const o = JSON.parse(s); if (o && typeof o === "object") return o; } catch {}
    const o = {};
    String(s || "").replace(/([^,:]+):([^,]+)/g, (_, k, v) => { if (k.trim() && +v) o[k.trim()] = +v; });
    return o;
  };
  const ready = Promise.all([
    db.run(`CREATE TABLE IF NOT EXISTS training_load_events(id TEXT PRIMARY KEY,day TEXT NOT NULL,source TEXT NOT NULL,srpe_load REAL NOT NULL,edwards_trimp REAL NOT NULL,hard_sets_by_muscle TEXT NOT NULL,duration_min REAL NOT NULL,post_session_fatigue REAL NOT NULL,ts INTEGER NOT NULL)`),
    db.run(`CREATE TABLE IF NOT EXISTS daily_load_ledger(id TEXT PRIMARY KEY,day TEXT UNIQUE NOT NULL,srpe_load REAL,edwards_trimp REAL,hard_sets_by_muscle TEXT DEFAULT '{}',duration_min REAL,post_session_fatigue REAL,sleep_min REAL,sleep_qual REAL,rmssd_raw REAL,updated_at INTEGER NOT NULL)`)
  ]);
  const ingest = async ev => {
    await ready;
    const id = ev.id || crypto.randomUUID(), day = (ev.day || new Date().toISOString()).slice(0, 10), ts = ev.ts || Date.now();
    if (seen.has(id)) return;
    seen.add(id);
    await db.run(`INSERT OR IGNORE INTO training_load_events VALUES(?,?,?,?,?,?,?,?,?)`, [id, day, ev.source || "Strength", num(ev.srpe_load), num(ev.edwards_trimp), JSON.stringify(parseSets(ev.hard_sets_by_muscle)), num(ev.duration_min), num(ev.post_session_fatigue), ts], "load:ev");
    const evs = await db.query(`SELECT * FROM training_load_events WHERE day=?`, [day]), sets = {};
    let s = 0, t = 0, d = 0, f = 0;
    for (const e of evs) {
      s += e.srpe_load; t += e.edwards_trimp; d += e.duration_min; f += e.post_session_fatigue;
      for (const [m, v] of Object.entries(parseSets(e.hard_sets_by_muscle))) sets[m] = (sets[m] || 0) + v;
    }
    await db.run(`INSERT OR IGNORE INTO daily_load_ledger(id,day,updated_at) VALUES(?,?,?)`, [crypto.randomUUID(), day, ts]);
    await db.run(`UPDATE daily_load_ledger SET srpe_load=?,edwards_trimp=?,hard_sets_by_muscle=?,duration_min=?,post_session_fatigue=?,updated_at=? WHERE day=?`, [s, t, JSON.stringify(sets), d, evs.length ? +(f / evs.length).toFixed(2) : null, ts, day], "load:day");
  };
  const unsubs = ["strength:load", "cardio:load", "recovery:load", "training:load"].map(t =>
    on(t, e => e && !(e.id && seen.has(e.id)) && ingest({ source: t.split(":")[0], ...e }))
  );
  return { id: "load-ingest", dispose: () => { unsubs.forEach(u => u?.()); seen.clear(); } };
};
