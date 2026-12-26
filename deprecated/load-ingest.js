/**
* @fileoverview Listens for training load bus events (create, update, delete), normalizes session metadata across emitters, upserts idempotently on (source, source_id), and aggregates daily session totals.
* As a side effect, it initializes/migrates and writes to the training_load_events and daily_load_ledger SQLite tables, triggering db:changed notifications.
* It operates as an air-gapped sibling cartridge with zero imports and clears its event listeners and deduplication cache on dispose.
 */
export default ({ db, on }) => {
  const seen = new Map();
  let disposed = false;
  let queue = Promise.resolve();
  const enqueue = fn => (queue = queue.then(fn, fn));

  const num = v => +v || 0;
  const optNum = v => (v === null || v === undefined || v === "" || Number.isNaN(+v) ? null : +v);

  const MODALITY_BY_SOURCE = {
    "cardio-live": "cardio",
    "cardio-log": "cardio",
    "cardio-import": "cardio",
    "cardio-sync": "cardio",
    cardio: "cardio",
    "strength-log": "strength",
    strength: "strength",
    "kine-player": "mobility",
    "recovery-log": "recovery",
    recovery: "recovery"
  };

  const normSource = (s, fallback = "training") =>
    String(s || fallback || "training").trim().toLowerCase() || "training";

  const normModality = (m, source) => {
    const clean = String(m || "").trim().toLowerCase();
    return clean || MODALITY_BY_SOURCE[source] || "general";
  };

  const toDay = ev => {
    const raw = ev.day ?? ev.date ?? ev.startedAt ?? ev.started_at ?? ev.ts;
    if (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}/.test(raw.trim())) return raw.trim().slice(0, 10);
    const d = raw != null ? new Date(raw) : new Date();
    return (Number.isNaN(d.getTime()) ? new Date() : d).toISOString().slice(0, 10);
  };

  const parseSets = s => {
    if (Array.isArray(s)) return {};
    if (s && typeof s === "object") {
      const o = {};
      for (const [k, v] of Object.entries(s)) if (k.trim() && +v) o[k.trim()] = +v;
      return o;
    }
    try {
      const o = JSON.parse(s);
      if (o && typeof o === "object" && !Array.isArray(o)) return parseSets(o);
    } catch {}
    const o = {};
    String(s || "").replace(/([^,:]+):([^,]+)/g, (_, k, v) => { if (k.trim() && +v) o[k.trim()] = +v; });
    return o;
  };

  const parseMuscles = (raw, setsObj = {}) => {
    const out = new Set();
    const add = v => {
      const s = String(v || "").trim().toLowerCase();
      if (s) out.add(s);
    };
    let v = raw;
    if (typeof v === "string") {
      try { v = JSON.parse(v); } catch {}
    }
    if (Array.isArray(v)) {
      for (const item of v) add(typeof item === "object" && item ? (item.muscle ?? item.name ?? item.id) : item);
    } else if (v && typeof v === "object") {
      for (const [k, val] of Object.entries(v)) if (val) add(k);
    } else if (typeof v === "string" && v.trim()) {
      for (const part of v.split(",")) add(part.split(":")[0]);
    }
    for (const k of Object.keys(setsObj)) add(k);
    return [...out];
  };

  const expand = e =>
    Array.isArray(e) ? e : Array.isArray(e?.events) ? e.events : Array.isArray(e?.items) ? e.items : (e ? [e] : []);

  const expandDel = e => {
    if (!e) return [];
    if (Array.isArray(e)) return e;
    if (Array.isArray(e.sourceIds)) return e.sourceIds.map(sourceId => ({ ...e, sourceId }));
    if (Array.isArray(e.ids)) return e.ids.map(id => ({ ...e, id }));
    return expand(e);
  };

  const ready = (async () => {
    await Promise.all([
      db.run(`CREATE TABLE IF NOT EXISTS training_load_events(id TEXT PRIMARY KEY,day TEXT NOT NULL,source TEXT NOT NULL,source_id TEXT NOT NULL,modality TEXT NOT NULL DEFAULT 'general',srpe_load REAL NOT NULL,edwards_trimp REAL NOT NULL,volume_load REAL NOT NULL DEFAULT 0,hard_sets_by_muscle TEXT NOT NULL,muscles_worked TEXT NOT NULL DEFAULT '[]',duration_min REAL NOT NULL,post_session_fatigue REAL NOT NULL,ts INTEGER NOT NULL,UNIQUE(source,source_id))`),
      db.run(`CREATE TABLE IF NOT EXISTS daily_load_ledger(id TEXT PRIMARY KEY,day TEXT UNIQUE NOT NULL,srpe_load REAL,edwards_trimp REAL,hard_sets_by_muscle TEXT DEFAULT '{}',duration_min REAL,post_session_fatigue REAL,volume_load REAL DEFAULT 0,sleep_min REAL,sleep_qual REAL,rmssd_raw REAL,updated_at INTEGER NOT NULL)`)
    ]);
    for (const sql of [
      `ALTER TABLE training_load_events ADD COLUMN source_id TEXT`,
      `ALTER TABLE training_load_events ADD COLUMN modality TEXT NOT NULL DEFAULT 'general'`,
      `ALTER TABLE training_load_events ADD COLUMN volume_load REAL NOT NULL DEFAULT 0`,
      `ALTER TABLE training_load_events ADD COLUMN muscles_worked TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE daily_load_ledger ADD COLUMN volume_load REAL DEFAULT 0`
    ]) {
      try { await db.run(sql); } catch {}
    }
    await db.run(`UPDATE training_load_events SET source_id=id WHERE source_id IS NULL OR source_id=''`);
    await db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_training_load_source_sid ON training_load_events(source,source_id)`);
  })();

  const rebuildDay = async (day, ts, recovery = {}) => {
    const evs = await db.query(`SELECT * FROM training_load_events WHERE day=?`, [day]);
    const sets = {};
    let s = 0, t = 0, v = 0, d = 0, f = 0;
    for (const e of evs) {
      s += num(e.srpe_load);
      t += num(e.edwards_trimp);
      v += num(e.volume_load);
      d += num(e.duration_min);
      f += num(e.post_session_fatigue);
      for (const [m, c] of Object.entries(parseSets(e.hard_sets_by_muscle))) sets[m] = (sets[m] || 0) + c;
    }
    await db.run(
      `INSERT INTO daily_load_ledger(id,day,srpe_load,edwards_trimp,hard_sets_by_muscle,duration_min,post_session_fatigue,volume_load,sleep_min,sleep_qual,rmssd_raw,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET srpe_load=excluded.srpe_load,edwards_trimp=excluded.edwards_trimp,hard_sets_by_muscle=excluded.hard_sets_by_muscle,duration_min=excluded.duration_min,post_session_fatigue=excluded.post_session_fatigue,volume_load=excluded.volume_load,sleep_min=COALESCE(excluded.sleep_min,daily_load_ledger.sleep_min),sleep_qual=COALESCE(excluded.sleep_qual,daily_load_ledger.sleep_qual),rmssd_raw=COALESCE(excluded.rmssd_raw,daily_load_ledger.rmssd_raw),updated_at=excluded.updated_at`,
      [
        crypto.randomUUID(),
        day,
        +s.toFixed(2),
        +t.toFixed(2),
        JSON.stringify(sets),
        +d.toFixed(2),
        evs.length ? +(f / evs.length).toFixed(2) : null,
        +v.toFixed(2),
        recovery.sleepMin ?? null,
        recovery.sleepQual ?? null,
        recovery.rmssdRaw ?? null,
        ts
      ],
      "load:day"
    );
  };

  const upsert = async (raw, fallbackSource) => {
    if (disposed || !raw || typeof raw !== "object") return;
    await ready;
    if (disposed) return;

    const source = normSource(raw.source, fallbackSource);
    const rawSid = raw.sourceId ?? raw.source_id ?? raw.sessionId ?? raw.session_id ?? raw.externalId ?? raw.external_id ?? raw.id;
    const sourceId = rawSid != null && String(rawSid).trim() !== "" ? String(rawSid).trim() : crypto.randomUUID();
    const day = toDay(raw);
    const ts = num(raw.ts) || Date.now();
    const modality = normModality(raw.modality ?? raw.activityType ?? raw.activity_type ?? raw.type, source);
    const durationMin = num(
      raw.durationMin ?? raw.duration_min ?? raw.duration ??
      (raw.durationSec ?? raw.duration_sec ? num(raw.durationSec ?? raw.duration_sec) / 60 : 0)
    );
    const sRpeLoad = num(
      raw.sRpeLoad ?? raw.srpeLoad ?? raw.srpe_load ??
      (raw.rpe != null && durationMin ? num(raw.rpe) * durationMin : 0)
    );
    const trimp = num(raw.trimp ?? raw.edwardsTrimp ?? raw.edwards_trimp);
    const volumeLoad = num(raw.volumeLoad ?? raw.volume_load ?? raw.totalVolume ?? raw.tonnage);
    const fatigue = num(raw.postSessionFatigue ?? raw.post_session_fatigue ?? raw.fatigue);
    const setsObj = parseSets(
      raw.hard_sets_by_muscle ?? raw.hardSetsByMuscle ??
      (raw.musclesWorked && typeof raw.musclesWorked === "object" && !Array.isArray(raw.musclesWorked) ? raw.musclesWorked : null)
    );
    const muscles = parseMuscles(raw.musclesWorked ?? raw.muscles_worked ?? raw.muscles, setsObj);
    const setsJson = JSON.stringify(setsObj);
    const musclesJson = JSON.stringify(muscles);
    const sleepMin = optNum(raw.sleep_min ?? raw.sleepMin);
    const sleepQual = optNum(raw.sleep_qual ?? raw.sleepQual);
    const rmssdRaw = optNum(raw.rmssd_raw ?? raw.rmssdRaw);

    const key = `${source}::${sourceId}`;
    const sig = JSON.stringify([day, modality, sRpeLoad, trimp, volumeLoad, setsJson, musclesJson, durationMin, fatigue, sleepMin, sleepQual, rmssdRaw]);
    if (seen.get(key) === sig) return;

    const prev = await db.query(`SELECT id,day FROM training_load_events WHERE source=? AND source_id=?`, [source, sourceId]);
    const rowId = prev[0]?.id || crypto.randomUUID();
    const prevDay = prev[0]?.day;

    await db.run(
      `INSERT INTO training_load_events(id,day,source,source_id,modality,srpe_load,edwards_trimp,volume_load,hard_sets_by_muscle,muscles_worked,duration_min,post_session_fatigue,ts) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source,source_id) DO UPDATE SET day=excluded.day,modality=excluded.modality,srpe_load=excluded.srpe_load,edwards_trimp=excluded.edwards_trimp,volume_load=excluded.volume_load,hard_sets_by_muscle=excluded.hard_sets_by_muscle,muscles_worked=excluded.muscles_worked,duration_min=excluded.duration_min,post_session_fatigue=excluded.post_session_fatigue,ts=excluded.ts`,
      [rowId, day, source, sourceId, modality, sRpeLoad, trimp, volumeLoad, setsJson, musclesJson, durationMin, fatigue, ts],
      "load:ev"
    );
    seen.set(key, sig);

    await rebuildDay(day, ts, { sleepMin, sleepQual, rmssdRaw });
    if (prevDay && prevDay !== day) await rebuildDay(prevDay, ts);
  };

  const remove = async raw => {
    if (disposed || !raw || typeof raw !== "object") return;
    await ready;
    if (disposed) return;

    const source = raw.source ? normSource(raw.source) : "";
    const rawSid = raw.sourceId ?? raw.source_id ?? raw.sessionId ?? raw.session_id ?? raw.externalId ?? raw.external_id;
    const sourceId = rawSid != null && String(rawSid).trim() !== "" ? String(rawSid).trim() : "";
    const id = raw.id != null && String(raw.id).trim() !== "" ? String(raw.id).trim() : "";

    let rows = [];
    if (source && sourceId) {
      rows = await db.query(`SELECT id,day,source,source_id FROM training_load_events WHERE source=? AND source_id=?`, [source, sourceId]);
    } else if (source && id) {
      rows = await db.query(`SELECT id,day,source,source_id FROM training_load_events WHERE (source=? AND source_id=?) OR id=?`, [source, id, id]);
    } else if (id || sourceId) {
      const k = id || sourceId;
      rows = await db.query(`SELECT id,day,source,source_id FROM training_load_events WHERE id=? OR source_id=?`, [k, k]);
    }

    if (!rows.length) {
      if (source && (sourceId || id)) seen.delete(`${source}::${sourceId || id}`);
      return;
    }

    const days = new Set();
    for (const r of rows) {
      days.add(r.day);
      seen.delete(`${r.source}::${r.source_id}`);
      await db.run(`DELETE FROM training_load_events WHERE id=?`, [r.id], "load:ev");
    }
    const ts = num(raw.ts) || Date.now();
    for (const day of days) await rebuildDay(day, ts);
  };

  const unsubs = [
    ...["strength:load", "cardio:load", "recovery:load", "training:load", "training:load-updated"].map(t =>
      on(t, e => {
        const fb = t.split(":")[0];
        for (const item of expand(e)) enqueue(() => upsert(item, fb));
      })
    ),
    on("training:load-deleted", e => {
      for (const item of expandDel(e)) enqueue(() => remove(item));
    })
  ];

  return {
    id: "load-ingest",
    dispose: () => {
      disposed = true;
      unsubs.forEach(u => u?.());
      seen.clear();
    }
  };
};
