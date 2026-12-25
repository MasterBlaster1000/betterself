/**
 * @fileoverview Exports all local cardio SQLite tables to a JSON archive or sessions to CSV, and restores backups idempotently via file upload.
 * Archives generated blobs through assets.put, triggers browser downloads, and executes INSERT OR IGNORE batches emitting table-specific db:changed tags.
 * Operates as a self-contained, zero-import cartridge with no runtime sibling dependencies or persistent subscriptions.
 */
export default ({ van, tags, toast, db, assets }) => {
  const { article, div, button, input, b, small } = tags;
  const TABLES = [
    ["cardio_sessions", "cardio:log"], ["cardio_steps", "cardio:steps"], ["cardio_routes", "cardio:route"],
    ["cardio_pbs", "cardio:pb"], ["cardio_profile", "cardio:prof"], ["cardio_multi_pbs", "cardio:multi-pb"],
    ["cardio_intervals", "cardio:intervals"], ["cardio_readiness", "cardio:readiness"]
  ];
  const status = van.state("Ready to export or restore local SQLite data.");
  const dl = async (txt, name, mime) => {
    const blob = new Blob([txt], { type: mime }), h = await assets.put(blob);
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
    a.click(); URL.revokeObjectURL(a.href); return h;
  };
  const expJson = async () => {
    const dump = { exportedAt: new Date().toISOString(), tables: {} };
    for (const [t] of TABLES) try { dump.tables[t] = (await db.query(`SELECT * FROM ${t}`)) || []; } catch {}
    const h = await dl(JSON.stringify(dump, null, 2), `cardio-backup-${Date.now()}.json`, "application/json");
    status.val = `JSON archive saved (${h.slice(0, 8)}).`; toast("Exported JSON backup", "Backup");
  };
  const expCsv = async () => {
    let rows = []; try { rows = (await db.query("SELECT id,ts,mod,dur,dist,elev,avg_hr,max_hr,watts,cad,rpe,trimp,src FROM cardio_sessions ORDER BY ts DESC")) || []; } catch {}
    if (!rows.length) return toast("No sessions to export", "Backup");
    const cols = Object.keys(rows[0]), csv = [cols.join(","), ...rows.map(r => cols.map(c => JSON.stringify(r[c] ?? "")).join(","))].join("\n");
    const h = await dl(csv, `cardio-sessions-${Date.now()}.csv`, "text/csv");
    status.val = `CSV exported (${rows.length} rows, ${h.slice(0, 8)}).`; toast("Exported CSV", "Backup");
  };
  const restore = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text()), map = Object.fromEntries(TABLES); let total = 0;
      for (const [t, rows] of Object.entries(data?.tables || {})) {
        if (!map[t] || !Array.isArray(rows) || !rows.length) continue;
        const stmts = rows.map(r => { const ks = Object.keys(r); return [`INSERT OR IGNORE INTO ${t}(${ks.join(",")}) VALUES(${ks.map(() => "?").join(",")})`, ks.map(k => r[k])]; });
        try { await db.batch(stmts, map[t]); total += stmts.length; } catch {}
      }
      status.val = `Restored ${total} records.`; toast(`Restored ${total} rows`, "Restore");
    } catch { toast("Invalid backup JSON", "Restore", { variant: "warning" }); }
    e.target.value = "";
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem" },
    b("Backup, Export & Restore"),
    div({ style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center" },
      button({ type: "button", style: "background:var(--ac);color:#fff", onclick: expJson }, "Export All (JSON)"),
      button({ type: "button", onclick: expCsv }, "Export Sessions (CSV)"),
      input({ type: "file", accept: ".json", onchange: restore })),
    small(status));
  return { id: "cardio-backup", dispose() {} };
};
