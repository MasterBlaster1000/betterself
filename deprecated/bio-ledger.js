/**
 * @fileoverview Bridges sleep (sleep-entry, cardio-sync), HRV (hrv-scorer, hrv-wearables, cardio-sync),
 * and body (kine-body) cartridges into canonical biometrics:daily events and daily_load_ledger.
 * Embeds into the unified Load & Readiness view and demotes the standalone tab behind the pro-lab pack,
 * hiding the manual load:open_log button whenever automatic workout ingestion is active.
 */
export default ({ van, tags, db, state, emit, on, ui, registry }) => {
  const { section, header, button, strong, small, table, thead, tbody, tr, th, td, div } = tags;
  const BIO_KEYS = ["sleep_min", "sleep_qual", "rmssd_raw", "body_mass_kg", "body_fat_pct", "rhr_bpm"];
  const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
  const BIO_TBL_RE = /(?:sleep|hrv|cardio|wearable|health_?sync|biometric|kine_?body|body_?metric|body_?log|body_?comp|anthropometr|weight_?log)/i;
  const WORKOUT_TBL_RE = /^(?:workouts?|workout_sessions?|training_sessions?|cardio_sessions?|lift_sessions?|sessions|activities)$/i;
  const AUTO_CART_RE = /(?:^|[-_])(workout|session|cardio-sync|load-ingest|load-sync|auto-load|srpe|trimp|lift|activity-sync|garmin|strava|whoop|oura)(?:$|[-_])/i;
  const DAY_COLS = ["day", "date", "log_date", "sleep_date", "recorded_date", "measured_date", "recorded_at", "measured_at", "timestamp", "ts", "created_at", "updated_at"];

  const rows = van.state([]);
  const autoIngest = van.state(false);
  const lastBridgedSig = new Map();
  let disposed = false, syncing = false, pendingSync = false;

  const unwrap = v => (v && typeof v === "object" && "val" in v ? v.val : v);
  const num = v => {
    if (v === "" || v == null || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const sameVal = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(+a - +b) < 1e-4);
  const fmt = (v, d = 1) => v == null || Number.isNaN(+v) ? "—" : (d === 0 ? String(Math.round(+v)) : (Number.isInteger(+v) ? String(+v) : (+v).toFixed(d)));
  const toDay = v => {
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
    if (typeof v === "number" && Number.isFinite(v)) return new Date(v < 1e12 ? v * 1000 : v).toISOString().slice(0, 10);
    const d = v ? new Date(v) : new Date();
    return Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
  };

  const isProLab = () => {
    const packs = unwrap(state?.packs) ?? unwrap(state?.enabledPacks);
    const inPacks = packs instanceof Set ? packs.has("pro-lab")
      : Array.isArray(packs) ? packs.includes("pro-lab")
      : Boolean(packs?.["pro-lab"]);
    return Boolean(inPacks || unwrap(state?.proLab) || unwrap(state?.pro_lab) || registry?.has?.("pro-lab") || registry?.get?.("pro-lab"));
  };

  const registryIds = () => {
    if (!registry) return [];
    const list = typeof registry.list === "function" ? registry.list()
      : typeof registry.all === "function" ? registry.all()
      : Array.isArray(registry.cartridges) ? registry.cartridges
      : registry instanceof Map ? [...registry.keys()]
      : Object.keys(registry);
    return (Array.isArray(list) ? list : []).map(x => String(typeof x === "string" ? x : (x?.id ?? ""))).filter(Boolean);
  };

  const ready = (async () => {
    await db.run(`CREATE TABLE IF NOT EXISTS daily_load_ledger(id TEXT PRIMARY KEY,day TEXT UNIQUE NOT NULL,srpe_load REAL,edwards_trimp REAL,hard_sets_by_muscle TEXT DEFAULT '{}',duration_min REAL,post_session_fatigue REAL,sleep_min REAL,sleep_qual REAL,rmssd_raw REAL,body_mass_kg REAL,body_fat_pct REAL,rhr_bpm REAL,updated_at INTEGER NOT NULL)`);
    const cols = new Set((await db.query(`PRAGMA table_info(daily_load_ledger)`)).map(c => c.name));
    for (const col of ["body_mass_kg", "body_fat_pct", "rhr_bpm"]) {
      if (!cols.has(col)) await db.run(`ALTER TABLE daily_load_ledger ADD COLUMN ${col} REAL`).catch(() => {});
    }
  })();

  const normalizeBio = (ev, topic = "") => {
    if (!ev || typeof ev !== "object") return null;
    const d = ev.metrics && typeof ev.metrics === "object" ? { ...ev, ...ev.metrics } : ev;
    const hint = String(topic || d.source || d.kind || d.type || "").toLowerCase();
    const isSleep = /sleep/.test(hint);
    const isHrv = /hrv/.test(hint);
    const isBody = /body|kine|weight|anthro/.test(hint);
    const day = toDay(d.day ?? d.date ?? d.log_date ?? d.sleep_date ?? d.recorded_date ?? d.measured_date ?? d.recorded_at ?? d.measured_at ?? d.timestamp ?? d.ts ?? d.created_at);

    let sleep_min = num(d.sleep_min ?? d.sleepMin ?? d.sleep_minutes ?? d.total_sleep_min ?? d.asleep_min ?? (isSleep ? (d.duration_min ?? d.durationMin ?? d.minutes) : null));
    if (sleep_min == null) {
      const hrs = num(d.sleep_hours ?? d.sleepHours ?? d.sleep_hr ?? d.sleep_hrs ?? (isSleep ? (d.duration_hours ?? d.duration_h ?? d.hours) : null));
      if (hrs != null) sleep_min = +(hrs * 60).toFixed(1);
      else {
        const sec = num(d.sleep_sec ?? d.sleep_seconds ?? (isSleep ? d.duration_sec : null));
        if (sec != null) sleep_min = +(sec / 60).toFixed(1);
      }
    }
    const sleep_qual = num(d.sleep_qual ?? d.sleepQual ?? d.sleep_quality ?? d.sleep_score ?? d.sleepScore ?? d.efficiency ?? (isSleep ? (d.quality ?? d.rating ?? d.score) : null));

    let rmssd_raw = num(d.rmssd_raw ?? d.rmssdRaw ?? d.rmssd ?? d.rmssd_ms ?? d.rmssdMs ?? d.hrv_rmssd ?? d.hrv_ms ?? (isHrv ? (d.hrv ?? d.value) : null));
    if (rmssd_raw == null) {
      const ln = num(d.ln_rmssd ?? d.lnRmssd ?? d.lnrmssd);
      if (ln != null && ln > 0 && ln < 10) rmssd_raw = +Math.exp(ln).toFixed(2);
    }

    let body_mass_kg = num(d.body_mass_kg ?? d.bodyMassKg ?? d.weight_kg ?? d.weightKg ?? d.mass_kg ?? d.massKg);
    if (body_mass_kg == null) {
      const lb = num(d.weight_lb ?? d.weight_lbs ?? d.body_mass_lb);
      if (lb != null) body_mass_kg = +(lb * 0.45359237).toFixed(2);
      else if (isBody) {
        const rawW = num(d.weight ?? d.mass);
        if (rawW != null) body_mass_kg = /^(lb|lbs)$/i.test(String(d.unit || d.weight_unit || "")) ? +(rawW * 0.45359237).toFixed(2) : rawW;
      }
    }
    const body_fat_pct = num(d.body_fat_pct ?? d.bodyFatPct ?? d.body_fat ?? d.bodyFat ?? d.bf_pct ?? d.fat_pct);
    const rhr_bpm = num(d.rhr_bpm ?? d.rhrBpm ?? d.resting_hr ?? d.restingHr ?? d.rhr ?? d.hr_rest);

    if ([sleep_min, sleep_qual, rmssd_raw, body_mass_kg, body_fat_pct, rhr_bpm].every(v => v == null)) return null;
    return { day, sleep_min, sleep_qual, rmssd_raw, body_mass_kg, body_fat_pct, rhr_bpm };
  };

  const upsertBio = async (bio, source = "bio-ledger", relay = false) => {
    if (disposed || !bio) return false;
    await ready;
    if (disposed) return false;
    await db.run(
      `INSERT INTO daily_load_ledger(id,day,sleep_min,sleep_qual,rmssd_raw,body_mass_kg,body_fat_pct,rhr_bpm,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET sleep_min=COALESCE(excluded.sleep_min,sleep_min),sleep_qual=COALESCE(excluded.sleep_qual,sleep_qual),rmssd_raw=COALESCE(excluded.rmssd_raw,rmssd_raw),body_mass_kg=COALESCE(excluded.body_mass_kg,body_mass_kg),body_fat_pct=COALESCE(excluded.body_fat_pct,body_fat_pct),rhr_bpm=COALESCE(excluded.rhr_bpm,rhr_bpm),updated_at=excluded.updated_at`,
      [crypto.randomUUID(), bio.day, bio.sleep_min, bio.sleep_qual, bio.rmssd_raw, bio.body_mass_kg, bio.body_fat_pct, bio.rhr_bpm, Date.now()],
      "bio:day"
    );
    if (relay && !disposed) emit("biometrics:daily", { ...bio, source, _bridge: "bio-ledger" });
    return true;
  };

  const ingestBio = async (ev, topic = "biometrics:daily") => {
    if (disposed || !ev || ev._bridge === "bio-ledger") return false;
    const bio = normalizeBio(ev, topic);
    if (!bio) return false;
    return upsertBio(bio, ev.source || topic, topic !== "biometrics:daily");
  };

  const tablePriority = name => /sleep_?entry|hrv_?scorer|kine_?body/i.test(name) ? 3 : /sleep|hrv_?wearable|hrv|body/i.test(name) ? 2 : 1;

  const bridgeTables = async () => {
    await ready;
    if (disposed) return;
    const tbls = (await db.query(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`))
      .map(r => r.name)
      .filter(n => n && n !== "daily_load_ledger" && SAFE_IDENT.test(n));

    const explicitAuto = unwrap(state?.autoWorkoutIngest) ?? unwrap(state?.autoLoadIngest) ?? unwrap(state?.workoutAutoIngest);
    if (typeof explicitAuto === "boolean") {
      autoIngest.val = explicitAuto;
    } else if (!autoIngest.val) {
      const hasAutoCart = registryIds().some(id => id !== "bio-ledger" && id !== "load-ledger" && AUTO_CART_RE.test(id));
      const hasWorkoutTbl = tbls.some(n => WORKOUT_TBL_RE.test(n));
      if (hasAutoCart || hasWorkoutTbl) autoIngest.val = true;
    }

    const bioTbls = tbls.filter(n => BIO_TBL_RE.test(n)).sort((a, b) => tablePriority(a) - tablePriority(b));
    if (!bioTbls.length) return;

    const mergedByDay = new Map();
    for (const name of bioTbls) {
      try {
        const cols = (await db.query(`PRAGMA table_info("${name}")`)).map(c => c.name);
        const dayCol = DAY_COLS.find(c => cols.includes(c));
        if (!dayCol || !SAFE_IDENT.test(dayCol)) continue;
        const recs = await db.query(`SELECT * FROM "${name}" ORDER BY "${dayCol}" DESC LIMIT 14`);
        const seenDay = new Map();
        for (const rec of recs) {
          const bio = normalizeBio({ ...rec, day: rec[dayCol] }, name);
          if (!bio) continue;
          const prev = seenDay.get(bio.day) || { day: bio.day };
          for (const k of BIO_KEYS) if (prev[k] == null && bio[k] != null) prev[k] = bio[k];
          seenDay.set(bio.day, prev);
        }
        for (const [day, bio] of seenDay) {
          const cur = mergedByDay.get(day) || { day, sleep_min: null, sleep_qual: null, rmssd_raw: null, body_mass_kg: null, body_fat_pct: null, rhr_bpm: null };
          for (const k of BIO_KEYS) if (bio[k] != null) cur[k] = bio[k];
          mergedByDay.set(day, cur);
        }
      } catch {}
    }

    if (!mergedByDay.size || disposed) return;
    const existingRows = await db.query(`SELECT * FROM daily_load_ledger ORDER BY day DESC LIMIT 30`);
    const existingByDay = new Map(existingRows.map(r => [r.day, r]));
    for (const [day, merged] of mergedByDay) {
      const sig = JSON.stringify(BIO_KEYS.map(k => merged[k]));
      if (lastBridgedSig.get(day) === sig) continue;
      const cur = existingByDay.get(day);
      const differs = !cur || BIO_KEYS.some(k => merged[k] != null && !sameVal(cur[k], merged[k]));
      lastBridgedSig.set(day, sig);
      if (differs) await upsertBio(merged, "bio-bridge", true);
    }
  };

  const refresh = async () => {
    await ready;
    if (disposed) return;
    rows.val = await db.query(`SELECT * FROM daily_load_ledger ORDER BY day DESC LIMIT 7`);
  };

  const syncAndRefresh = async () => {
    if (disposed) return;
    if (syncing) { pendingSync = true; return; }
    syncing = true;
    try {
      await bridgeTables();
      await refresh();
    } finally {
      syncing = false;
      if (pendingSync && !disposed) {
        pendingSync = false;
        syncAndRefresh();
      }
    }
  };

  const renderLedger = (embedded = false) => section({ style: "display:grid;gap:.75rem" },
    header({ style: "display:flex;justify-content:space-between;align-items:center" },
      div(
        strong(embedded ? "7-Day Load & Biometrics Ledger" : "Load Ledger"),
        small({ style: "display:block;opacity:.7" }, () => autoIngest.val ? "7-Day Training Load & Biometrics · Auto-Sync" : "7-Day Training Load & Biometrics")
      ),
      () => autoIngest.val
        ? ""
        : button({ onclick: () => emit("load:open_log"), style: "border:1px solid var(--bd)" }, "+ Log")
    ),
    () => table({ style: "width:100%;font-size:.85rem" },
      thead(tr(...["Day", "sRPE", "TRIMP", "Fat", "Sleep", "RMSSD", "Mass"].map(h => th(h)))),
      tbody(...rows.val.map(r => tr(
        td(r.day.slice(5)),
        td(fmt(r.srpe_load, 0)),
        td(fmt(r.edwards_trimp, 0)),
        td(fmt(r.post_session_fatigue, 1)),
        td(fmt(r.sleep_min, 0)),
        td(fmt(r.rmssd_raw, 0)),
        td(fmt(r.body_mass_kg, 1))
      )))
    )
  );

  const embedSpec = {
    id: "load-ledger",
    source: "bio-ledger",
    target: "load-readiness",
    slot: "load-readiness:ledger",
    label: "Load Ledger",
    title: "7-Day Load & Biometrics Ledger",
    icon: "⚡",
    order: 35,
    rows,
    view: () => renderLedger(true)
  };
  const publishEmbed = () => !disposed && emit("load-readiness:register", embedSpec);

  const bioTopics = [
    "sleep:daily", "sleep:logged", "sleep:saved", "sleep:updated", "sleep:synced", "sleep-entry:saved",
    "hrv:daily", "hrv:logged", "hrv:scored", "hrv:saved", "hrv:updated", "hrv:synced", "hrv:reading", "hrv-scorer:scored", "hrv-wearables:synced",
    "cardio:synced", "cardio:daily", "cardio-sync:done", "wearable:synced", "wearable:daily",
    "body:daily", "body:logged", "body:saved", "body:updated", "body:metrics", "kine:body", "kine-body:saved", "kine-body:logged", "weight:logged",
    "biometrics:daily"
  ];
  const workoutTopics = ["workout:logged", "workout:completed", "workout:synced", "session:logged", "session:completed", "load:ingested", "load:auto", "cardio:synced"];

  const unsubs = [
    ...bioTopics.map(t => on(t, e => e && ingestBio(e, t).then(ok => ok && refresh()))),
    ...workoutTopics.map(t => on(t, () => { autoIngest.val = true; })),
    on("load:auto_ingest", e => { autoIngest.val = Boolean(e?.active ?? e?.enabled ?? e); }),
    on("load-readiness:ready", publishEmbed),
    on("load-readiness:request", publishEmbed),
    on("db:changed", ev => (ev === "bio:day" || ev?.tag === "bio:day" || ev?.source === "bio:day") ? refresh() : syncAndRefresh())
  ];

  const uiReg = ui?.registerEmbed?.("load-readiness", embedSpec) || ui?.registerSlot?.("load-readiness", embedSpec);
  if (typeof uiReg === "function") unsubs.push(uiReg);

  publishEmbed();
  syncAndRefresh();

  return {
    id: "bio-ledger",
    pack: "pro-lab",
    embed: embedSpec,
    rows,
    view: () => renderLedger(true),
    dispose: () => {
      disposed = true;
      unsubs.forEach(u => u?.());
      unsubs.length = 0;
      lastBridgedSig.clear();
      emit("load-readiness:unregister", { id: "load-ledger", source: "bio-ledger" });
    },
    get widget() {
      return isProLab()
        ? { id: "load-ledger", label: "Load Ledger", icon: "⚡", order: 85, layout: "standard", pack: "pro-lab", view: () => renderLedger(false) }
        : null;
    }
  };
};
