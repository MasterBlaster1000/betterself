/**
* @fileoverview Exports all local cardio SQLite tables to a JSON archive or sessions to CSV, and restores backups with schema-safe conflict resolution (Smart Merge, Overwrite, or Fill Missing).
* Restores cardio_profile first so calibrated HR zones replace fresh-install Tanaka defaults, archives blobs through assets.put, and emits table-specific db:changed tags.
* Operates as a self-contained, zero-import cartridge with no runtime sibling dependencies or persistent subscriptions.
 */
export default ({ van, tags, toast, db, assets }) => {
  const { article, div, button, input, select, option, b, small } = tags;
  const TABLES = [
    ["cardio_profile", "cardio:prof"], ["cardio_sessions", "cardio:log"], ["cardio_steps", "cardio:steps"],
    ["cardio_routes", "cardio:route"], ["cardio_pbs", "cardio:pb"], ["cardio_multi_pbs", "cardio:multi-pb"],
    ["cardio_intervals", "cardio:intervals"], ["cardio_readiness", "cardio:readiness"]
  ];
  const status = van.state("Ready to export or restore local SQLite data.");
  const mode = van.state("merge");

  const dl = async (txt, name, mime) => {
    const blob = new Blob([txt], { type: mime }), h = await assets.put(blob);
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
    a.click(); URL.revokeObjectURL(a.href); return h;
  };

  const isDefaultProf = (r) => {
    if (!r) return true;
    const prov = String(r.provenance ?? r.src ?? r.source ?? "").toLowerCase();
    if (/tanaka|default|boot|est/.test(prov)) return true;
    if (r.calibrated === 0 || r.calibrated === false) return true;
    return !r.ts && !r.updated_at;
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
      const data = JSON.parse(await f.text()), m = mode.val;
      let applied = 0, skipped = 0;

      for (const [t, tag] of TABLES) {
        const rows = data?.tables?.[t];
        if (!Array.isArray(rows) || !rows.length) continue;
        let info = [];
        try { info = (await db.query(`PRAGMA table_info(${t})`)) || []; } catch {}
        if (!info.length) continue;

        const validCols = new Set(info.map(c => c.name));
        const pkCols = info.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name);
        const keyOf = (r) => pkCols.length ? pkCols.map(k => String(r[k] ?? "")).join("\0") : null;

        let existing = new Map();
        if (m !== "replace" && pkCols.length) {
          try {
            for (const ex of (await db.query(`SELECT * FROM ${t}`)) || []) existing.set(keyOf(ex), ex);
          } catch {}
        }

        const stmts = [];
        for (const r of rows) {
          const ks = Object.keys(r || {}).filter(k => validCols.has(k));
          if (!ks.length) continue;
          const k = keyOf(r), prev = k != null ? existing.get(k) : null;
          let verb = "INSERT OR REPLACE";

          if (m === "fill") {
            if (t === "cardio_profile" && prev && isDefaultProf(prev) && !isDefaultProf(r)) verb = "INSERT OR REPLACE";
            else {
              if (prev) { skipped++; continue; }
              verb = "INSERT OR IGNORE";
            }
          } else if (m === "merge" && prev) {
            const incTs = +(r.ts ?? r.updated_at ?? 0), prevTs = +(prev.ts ?? prev.updated_at ?? 0);
            const incPrio = +(r.prio ?? r.hrv_prio ?? 0), prevPrio = +(prev.prio ?? prev.hrv_prio ?? 0);
            const shouldReplace = t === "cardio_profile"
              ? (isDefaultProf(prev) || incTs >= prevTs)
              : (incPrio > prevPrio || (incTs > 0 && incTs > prevTs));
            if (!shouldReplace) { skipped++; continue; }
          }

          stmts.push([`${verb} INTO ${t}(${ks.join(",")}) VALUES(${ks.map(() => "?").join(",")})`, ks.map(c => r[c])]);
        }

        if (stmts.length) {
          try { await db.batch(stmts, tag); applied += stmts.length; } catch {}
        }
      }
      status.val = `Restored ${applied} records${skipped ? ` (${skipped} kept local)` : ""}.`;
      toast(`Restored ${applied} rows`, "Restore");
    } catch { toast("Invalid backup JSON", "Restore", { variant: "warning" }); }
    e.target.value = "";
  };

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem" },
    b("Backup, Export & Restore"),
    div({ style: "display:flex;gap:.4rem;flex-wrap:wrap;align-items:center" },
      button({ type: "button", style: "background:var(--ac);color:#fff", onclick: expJson }, "Export All (JSON)"),
      button({ type: "button", onclick: expCsv }, "Export Sessions (CSV)"),
      select({ value: () => mode.val, onchange: e => { mode.val = e.target.value; } },
        option({ value: "merge", selected: () => mode.val === "merge" }, "Restore: Smart Merge"),
        option({ value: "replace", selected: () => mode.val === "replace" }, "Restore: Overwrite Conflicts"),
        option({ value: "fill", selected: () => mode.val === "fill" }, "Restore: Fill Missing Only")),
      input({ type: "file", accept: ".json", onchange: restore })),
    small(status));

  return { id: "cardio-backup", view, dispose() {} };
};
