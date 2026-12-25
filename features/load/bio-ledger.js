/**
 * @fileoverview Ingests daily sleep and HRV biometric bus events and renders a reactive 7-day Load Ledger tab.
 * It initializes and upserts biometric columns in the daily_load_ledger SQLite table and emits load:open_log when the log button is triggered.
 * Built as an air-gapped sibling cartridge, it refreshes via db:changed and unsubscribes all listeners on dispose.
 */
export default ({ van, tags, db, emit, on }) => {
  const { section, header, button, strong, small, table, thead, tbody, tr, th, td, div } = tags;
  const rows = van.state([]);
  const ready = db.run(`CREATE TABLE IF NOT EXISTS daily_load_ledger(id TEXT PRIMARY KEY,day TEXT UNIQUE NOT NULL,srpe_load REAL,edwards_trimp REAL,hard_sets_by_muscle TEXT DEFAULT '{}',duration_min REAL,post_session_fatigue REAL,sleep_min REAL,sleep_qual REAL,rmssd_raw REAL,updated_at INTEGER NOT NULL)`);
  const refresh = async () => {
    await ready;
    rows.val = await db.query(`SELECT * FROM daily_load_ledger ORDER BY day DESC LIMIT 7`);
  };
  const ingestBio = async ev => {
    await ready;
    const day = (ev.day || new Date().toISOString()).slice(0, 10), num = v => v === "" || v == null ? null : +v;
    await db.run(`INSERT INTO daily_load_ledger(id,day,sleep_min,sleep_qual,rmssd_raw,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET sleep_min=COALESCE(excluded.sleep_min,sleep_min),sleep_qual=COALESCE(excluded.sleep_qual,sleep_qual),rmssd_raw=COALESCE(excluded.rmssd_raw,rmssd_raw),updated_at=excluded.updated_at`, [crypto.randomUUID(), day, num(ev.sleep_min), num(ev.sleep_qual), num(ev.rmssd_raw), Date.now()], "bio:day");
  };
  const unsubs = [
    ...["sleep:daily", "hrv:daily", "biometrics:daily"].map(t => on(t, e => e && ingestBio(e).then(refresh))),
    on("db:changed", refresh)
  ];
  return refresh(), {
    id: "bio-ledger",
    dispose: () => unsubs.forEach(u => u?.()),
    widget: {
      id: "load-ledger", label: "Load Ledger", icon: "⚡", order: 35, layout: "standard",
      view: () => section({ style: "display:grid;gap:.75rem" },
        header({ style: "display:flex;justify-content:space-between;align-items:center" },
          div(strong("Load Ledger"), small({ style: "display:block;opacity:.7" }, "7-Day Training Load & Biometrics")),
          button({ onclick: () => emit("load:open_log"), style: "border:1px solid var(--bd)" }, "+ Log")
        ),
        () => table({ style: "width:100%;font-size:.85rem" },
          thead(tr(...["Day", "sRPE", "TRIMP", "Fat", "Sleep", "RMSSD"].map(h => th(h)))),
          tbody(...rows.val.map(r => tr(td(r.day.slice(5)), td(r.srpe_load ?? "—"), td(r.edwards_trimp ?? "—"), td(r.post_session_fatigue ?? "—"), td(r.sleep_min ?? "—"), td(r.rmssd_raw ?? "—"))))
        )
      )
    }
  };
};
