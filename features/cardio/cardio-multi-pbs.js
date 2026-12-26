/**
 * @fileoverview Computes non-running performance personal bests across cycling, rowing, and swimming sessions (peak power, longest distance, and best swim pace).
 * Embeds as a sub-panel inside cardio-pbs.js (unified "Personal Bests" view) instead of occupying a separate dock tab.
 * Automatically reconciles deleted or edited source sessions on cardio:log changes, removes legacy strain/TRIMP PB entries, supports per-PB exclusion with runner-up promotion, emits cardio:multi-pb on actual changes, and optionally emits opt-in challenge:proof drafts for new verified multi-sport PBs when the user has joined a cohort and enabled sharing.
 * Functions as an independently deletable, zero-import cartridge with full cleanup in dispose().
 */
export default ({ van, tags, toast, db, emit, on, state, mesh, ui, registry }) => {
  const { article, div, table, thead, tbody, tr, th, td, button, b, small, label, input, span } = tags;
  const ID = "cardio-multi-pbs";
  const TARGET = "cardio-pbs";
  const unsubs = [];
  let disposed = false;

  const now = () => Date.now();
  const pbs = van.state([]);
  const exclCount = van.state(0);
  const confirmDel = van.state(null);
  const cohort = van.state(null);
  const shareProofs = van.state(false);

  const RULES = [
    ["cycling", "Peak Power", "W", "max", s => s.watts, v => v > 0 && v <= 2500],
    ["cycling", "Longest Ride", "km", "max", s => +(s.dist / 1e3).toFixed(2), v => v > 0 && v <= 1000],
    ["rowing", "Peak Power", "W", "max", s => s.watts, v => v > 0 && v <= 1500],
    ["rowing", "Longest Row", "km", "max", s => +(s.dist / 1e3).toFixed(2), v => v > 0 && v <= 250],
    ["swimming", "Longest Swim", "m", "max", s => Math.round(s.dist), v => v > 0 && v <= 100000],
    ["swimming", "Best Pace", "min/100m", "min", s => s.dist >= 100 && s.dur > 0 ? +(s.dur / (s.dist / 100)).toFixed(2) : 0, v => v >= 0.7 && v <= 10]
  ];
  const RULE_MAP = Object.fromEntries(RULES.map(r => [`${r[0]}:${r[1]}`, r]));
  const RULE_IDS = new Set(Object.keys(RULE_MAP));
  const VERIFIED_SRC_RE = /^(ble|ant\+?|gps|gpx|fit|tcx|watch|device|sensor|erg|pm5|health|healthkit|health_connect|garmin|wahoo|strava|zwift|polar|suunto|coros|native|verified)$/;

  const unwrap = v => (v && typeof v === "object" && "val" in v ? v.val : v);

  const parseMeta = (raw) => {
    if (!raw) return null;
    if (typeof raw === "object") return raw;
    if (typeof raw === "string") {
      try { return JSON.parse(raw); } catch { return null; }
    }
    return null;
  };

  const isVerifiedSession = (s, val, validFn) => {
    if (!validFn(val)) return false;
    const meta = parseMeta(s.meta);
    if (s.verified === 0 || s.verified === false || s.verified === "0" || s.verified === "false") return false;
    if (meta?.verified === false || meta?.verified === 0) return false;
    const src = String(s.source || meta?.source || "").toLowerCase();
    if (s.manual === 1 || s.manual === true || src === "manual") return false;
    if (s.verified === 1 || s.verified === true || s.verified === "1" || s.verified === "true") return true;
    if (meta?.verified === true || meta?.verified === 1) return true;
    if (s.proof || s.proof_hash || s.sig || s.signature || s.hash || s.sensor_id || s.device_id) return true;
    if (meta?.proof || meta?.sig || meta?.hash || meta?.deviceId || meta?.sensorId) return true;
    return VERIFIED_SRC_RE.test(src);
  };

  const normalizeCohort = (raw) => {
    const val = unwrap(raw);
    if (!val) return null;
    if (Array.isArray(val)) {
      const active = val.find(c => c && c.joined !== false && c.active !== false && c.left !== true);
      return active ? normalizeCohort(active) : null;
    }
    if (typeof val === "string") return { id: val, name: val };
    if (typeof val === "object") {
      if (val.joined === false || val.active === false || val.left === true) return null;
      const cid = val.id || val.cohortId || val.cohort_id;
      if (!cid) return null;
      return { id: String(cid), name: String(val.name || val.title || cid) };
    }
    return null;
  };

  const refreshCohort = async () => {
    if (disposed) return null;
    let found =
      normalizeCohort(state?.activeCohort) ||
      normalizeCohort(state?.cohort) ||
      normalizeCohort(state?.challengeCohort) ||
      normalizeCohort(state?.cohorts) ||
      normalizeCohort(mesh?.activeCohort) ||
      normalizeCohort(mesh?.cohort) ||
      normalizeCohort(mesh?.cohorts);

    if (!found && typeof mesh?.getCohort === "function") {
      try { found = normalizeCohort(await mesh.getCohort()); } catch {}
    }

    if (!found) {
      const queries = [
        "SELECT id,name FROM cohorts WHERE joined=1 OR active=1 OR status='joined' LIMIT 1",
        "SELECT cohort_id AS id,name FROM cohort_members WHERE active=1 OR status='joined' LIMIT 1",
        "SELECT cohort_id AS id FROM cohort_members LIMIT 1",
        "SELECT id,name FROM challenge_cohorts WHERE joined=1 OR active=1 LIMIT 1"
      ];
      for (const sql of queries) {
        try {
          const row = (await db.query(sql))?.[0];
          found = normalizeCohort(row);
          if (found) break;
        } catch {}
      }
    }

    if (!disposed) cohort.val = found;
    return found;
  };

  const init = async () => {
    await db.run(
      "CREATE TABLE IF NOT EXISTS cardio_multi_pbs(id TEXT PRIMARY KEY,mod TEXT,metric TEXT,val REAL,unit TEXT,sid TEXT,ts INTEGER,verified INTEGER DEFAULT 0)",
      [],
      "cardio:init"
    );
    try {
      await db.run("ALTER TABLE cardio_multi_pbs ADD COLUMN verified INTEGER DEFAULT 0", [], "cardio:init");
    } catch {}
    await db.run(
      "CREATE TABLE IF NOT EXISTS cardio_multi_pb_exclusions(pb_id TEXT,sid TEXT,ts INTEGER,PRIMARY KEY(pb_id,sid))",
      [],
      "cardio:init"
    );
    await db.run(
      "CREATE TABLE IF NOT EXISTS cardio_multi_pb_settings(key TEXT PRIMARY KEY,val TEXT,ts INTEGER)",
      [],
      "cardio:init"
    );
    await db.run(
      "CREATE TABLE IF NOT EXISTS cardio_multi_pb_proofs(id TEXT PRIMARY KEY,pb_id TEXT,sid TEXT,val REAL,cohort_id TEXT,ts INTEGER,UNIQUE(pb_id,sid,val))",
      [],
      "cardio:init"
    );
  };

  const loadSettings = async () => {
    if (disposed) return;
    try {
      const row = (await db.query("SELECT val FROM cardio_multi_pb_settings WHERE key=?", ["share_challenge_proofs"]))?.[0];
      if (!disposed) shareProofs.val = row?.val === "1";
    } catch {}
  };

  const setShareProofs = async (enabled) => {
    const next = !!enabled;
    shareProofs.val = next;
    await db.run(
      "INSERT INTO cardio_multi_pb_settings(key,val,ts) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET val=excluded.val,ts=excluded.ts",
      ["share_challenge_proofs", next ? "1" : "0", now()],
      "cardio:multi-pb-settings"
    );
    toast?.(
      next ? "Opted in: new verified multi-sport PBs will draft challenge proofs" : "Disabled automatic challenge proof drafts",
      "Multi-Sport PBs"
    );
  };

  const load = async () => {
    if (disposed) return;
    pbs.val = (await db.query("SELECT * FROM cardio_multi_pbs ORDER BY mod,metric")) || [];
    const ex = (await db.query("SELECT COUNT(*) AS n FROM cardio_multi_pb_exclusions"))?.[0];
    exclCount.val = ex?.n || 0;
    if (confirmDel.val && !pbs.val.some(x => x.id === confirmDel.val.id)) confirmDel.val = null;
  };

  const scan = async (emitChanged = true, allowProof = false) => {
    if (disposed) return;
    let rows = [];
    try {
      rows = (await db.query("SELECT * FROM cardio_sessions WHERE mod IN ('cycling','rowing','swimming') ORDER BY ts DESC")) || [];
    } catch {
      return load();
    }
    if (disposed) return;

    const curRows = (await db.query("SELECT * FROM cardio_multi_pbs")) || [];
    const curMap = Object.fromEntries(curRows.map(r => [r.id, r]));
    const exclRows = (await db.query("SELECT pb_id,sid FROM cardio_multi_pb_exclusions")) || [];
    const excluded = new Set(exclRows.map(e => `${e.pb_id}:${e.sid}`));

    const best = {};
    for (const s of rows) {
      for (const [mod, metric, unit, dir, fn, validFn] of RULES) {
        if (s.mod !== mod) continue;
        const id = `${mod}:${metric}`;
        if (excluded.has(`${id}:${s.id}`)) continue;
        const v = +fn(s) || 0;
        if (v <= 0) continue;
        if (!best[id] || (dir === "max" ? v > best[id].val : v < best[id].val)) {
          const verified = isVerifiedSession(s, v, validFn) ? 1 : 0;
          const meta = parseMeta(s.meta);
          best[id] = {
            id,
            mod,
            metric,
            val: v,
            unit,
            sid: s.id,
            verified,
            source: String(s.source || meta?.source || (verified ? "verified" : "manual"))
          };
        }
      }
    }

    const stmts = [];
    const ts = now();
    const candidates = [];

    for (const id of RULE_IDS) {
      const bBest = best[id];
      const prev = curMap[id];
      const dir = RULE_MAP[id][3];
      if (bBest) {
        const changed =
          !prev ||
          Math.abs(prev.val - bBest.val) > 1e-6 ||
          prev.sid !== bBest.sid ||
          prev.unit !== bBest.unit ||
          (prev.verified || 0) !== bBest.verified;
        if (changed) {
          stmts.push([
            "INSERT INTO cardio_multi_pbs(id,mod,metric,val,unit,sid,ts,verified) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET val=excluded.val,unit=excluded.unit,sid=excluded.sid,ts=excluded.ts,verified=excluded.verified",
            [bBest.id, bBest.mod, bBest.metric, bBest.val, bBest.unit, bBest.sid, ts, bBest.verified]
          ]);
        }
        const improved =
          !prev ||
          (dir === "max" ? bBest.val > prev.val + 1e-6 : bBest.val < prev.val - 1e-6);
        if (allowProof && bBest.verified && improved) {
          candidates.push({ bBest, prev });
        }
      } else if (prev) {
        stmts.push(["DELETE FROM cardio_multi_pbs WHERE id=?", [id]]);
      }
    }

    for (const prev of curRows) {
      if (!RULE_IDS.has(prev.id)) stmts.push(["DELETE FROM cardio_multi_pbs WHERE id=?", [prev.id]]);
    }

    if (stmts.length) {
      await db.batch(stmts, "cardio:multi-pb");
      if (!disposed && emitChanged) emit("cardio:multi-pb", Object.values(best));
    }

    if (!disposed && candidates.length && shareProofs.val) {
      const activeCohort = (await refreshCohort()) || cohort.val;
      if (activeCohort && shareProofs.val && !disposed) {
        const existingProofs = (await db.query("SELECT pb_id,sid,val FROM cardio_multi_pb_proofs")) || [];
        const draftedKeys = new Set(existingProofs.map(p => `${p.pb_id}:${p.sid}:${p.val}`));
        const proofStmts = [];
        const drafts = [];

        for (const { bBest, prev } of candidates) {
          const key = `${bBest.id}:${bBest.sid}:${bBest.val}`;
          if (draftedKeys.has(key)) continue;
          draftedKeys.add(key);
          const proofId = crypto.randomUUID();
          proofStmts.push([
            "INSERT OR IGNORE INTO cardio_multi_pb_proofs(id,pb_id,sid,val,cohort_id,ts) VALUES(?,?,?,?,?,?)",
            [proofId, bBest.id, bBest.sid, bBest.val, activeCohort.id, ts]
          ]);
          drafts.push({
            id: proofId,
            kind: "cardio:multi-pb",
            status: "draft",
            optIn: true,
            verified: true,
            cohortId: activeCohort.id,
            cohortName: activeCohort.name,
            pbId: bBest.id,
            mod: bBest.mod,
            metric: bBest.metric,
            val: bBest.val,
            unit: bBest.unit,
            prevVal: prev ? prev.val : null,
            sessionId: bBest.sid,
            source: bBest.source,
            summary: `New verified ${bBest.mod} ${bBest.metric} PB: ${bBest.val} ${bBest.unit}`,
            ts
          });
        }

        if (proofStmts.length && !disposed) {
          await db.batch(proofStmts, "cardio:multi-pb-proof");
          for (const draft of drafts) {
            emit("challenge:proof", draft);
          }
          if (drafts.length === 1) {
            const d = drafts[0];
            toast?.(`Drafted challenge proof: ${d.mod} ${d.metric} (${d.val} ${d.unit})`, "Multi-Sport PBs");
          } else if (drafts.length > 1) {
            toast?.(`Drafted ${drafts.length} challenge proofs for new verified PBs`, "Multi-Sport PBs");
          }
        }
      }
    }

    await load();
  };

  const removePb = async (pb) => {
    if (pb.sid) {
      await db.run(
        "INSERT INTO cardio_multi_pb_exclusions(pb_id,sid,ts) VALUES(?,?,?) ON CONFLICT(pb_id,sid) DO UPDATE SET ts=excluded.ts",
        [pb.id, pb.sid, now()],
        "cardio:multi-pb"
      );
    } else {
      await db.run("DELETE FROM cardio_multi_pbs WHERE id=?", [pb.id], "cardio:multi-pb");
    }
    confirmDel.val = null;
    await scan(true, false);
    const next = pbs.val.find(x => x.id === pb.id);
    toast?.(
      next ? `Removed ${pb.mod} ${pb.metric} — promoted ${next.val} ${next.unit}` : `Removed ${pb.mod} ${pb.metric}`,
      "Multi-Sport PBs"
    );
  };

  const clearExclusions = async () => {
    await db.run("DELETE FROM cardio_multi_pb_exclusions", [], "cardio:multi-pb");
    await scan(true, false);
    toast?.("Restored excluded sessions and recalculated multi-sport PBs", "Multi-Sport PBs");
  };

  const view = () => article({ style: "display:grid;gap:.45rem" },
    div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.45rem;flex-wrap:wrap" },
      b("Multi-Sport Personal Bests"),
      div({ style: "display:flex;gap:.35rem;flex-wrap:wrap" },
        () => exclCount.val > 0
          ? button({ type: "button", onclick: clearExclusions }, `Restore Excluded (${exclCount.val})`)
          : "",
        button({ type: "button", onclick: async () => { await scan(true, false); toast?.("Recalculated multi-sport PBs", "Multi-Sport PBs"); } }, "Recalculate"))),
    () => {
      const activeCohort = cohort.val;
      const enabled = shareProofs.val;
      return div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.45rem;flex-wrap:wrap" },
        label({ style: `display:inline-flex;align-items:center;gap:.35rem;font-size:.82rem;cursor:${activeCohort ? "pointer" : "not-allowed"};opacity:${activeCohort ? "1" : ".65"}` },
          input({
            type: "checkbox",
            checked: enabled,
            disabled: !activeCohort,
            onchange: e => setShareProofs(!!e.target.checked)
          }),
          span("Draft challenge proof on new verified PB")),
        small({ style: "opacity:.75" },
          activeCohort
            ? `Cohort: ${activeCohort.name}${enabled ? " (sharing on)" : " (sharing off)"}`
            : "Join a cohort to enable proof drafts"));
    },
    () => {
      const c = confirmDel.val;
      if (!c) return "";
      return div({ style: "border:1px solid #dc2626;padding:.45rem .55rem;border-radius:6px;display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap" },
        small(b(`Remove ${c.mod} ${c.metric} (${c.val} ${c.unit})?`), c.sid ? " This session will be excluded and your next-best session promoted." : " This cannot be undone."),
        div({ style: "display:flex;gap:.35rem" },
          button({ type: "button", style: "background:#dc2626;color:#fff;border:1px solid #dc2626", onclick: () => removePb(c) }, "Remove PB"),
          button({ type: "button", onclick: () => { confirmDel.val = null; } }, "Keep PB")));
    },
    () => pbs.val.length
      ? table(
          thead(tr(th("Modality"), th("Metric"), th("Best"), th("Updated"), th(""))),
          tbody(...pbs.val.map(x => tr(
            td(x.mod),
            td(x.metric),
            td(
              `${x.val} ${x.unit}`,
              x.verified ? small({ title: "Verified session", style: "margin-left:.3rem;color:#16a34a" }, "✓") : ""
            ),
            td(new Date(x.ts).toISOString().slice(0, 10)),
            td(button({ type: "button", style: "color:#dc2626;border:1px solid var(--bd);background:transparent;font-size:.8rem;padding:.15rem .4rem", onclick: () => { confirmDel.val = x; } }, "Remove"))))))
      : small("Log cycling, rowing, or swimming sessions to compute performance PBs."));

  const panelDef = {
    id: ID,
    target: TARGET,
    title: "Multi-Sport",
    subtitle: "Cycling, Rowing & Swimming",
    order: 20,
    render: view,
    view
  };

  const syncStatePanels = (add) => {
    if (!state || typeof state !== "object") return;
    const cur = state.cardioPbPanels;
    const list = (cur && typeof cur === "object" && "val" in cur ? cur.val : Array.isArray(cur) ? cur : []) || [];
    const next = add ? [...list.filter(p => p?.id !== ID), panelDef] : list.filter(p => p?.id !== ID);
    if (cur && typeof cur === "object" && "val" in cur) cur.val = next;
    else state.cardioPbPanels = van.state(next);
  };

  syncStatePanels(true);

  const uiUnsub =
    typeof ui?.registerPanel === "function" ? ui.registerPanel(TARGET, panelDef) :
    typeof ui?.slot === "function" ? ui.slot(`${TARGET}:panels`, panelDef) :
    typeof ui?.addPanel === "function" ? ui.addPanel(TARGET, panelDef) : null;
  if (typeof uiUnsub === "function") unsubs.push(uiUnsub);
  else if (typeof ui?.unregisterPanel === "function") unsubs.push(() => ui.unregisterPanel(TARGET, ID));

  const regUnsub =
    typeof registry?.registerPanel === "function" ? registry.registerPanel(TARGET, panelDef) :
    typeof registry?.register === "function" ? registry.register(`${TARGET}:panels`, panelDef) : null;
  if (typeof regUnsub === "function") unsubs.push(regUnsub);
  else if (typeof registry?.unregister === "function") unsubs.push(() => registry.unregister(`${TARGET}:panels`, ID));

  unsubs.push(on("cardio-pbs:panels:query", () => {
    if (!disposed) emit("cardio-pbs:panel:register", panelDef);
  }));
  emit("cardio-pbs:panel:register", panelDef);

  for (const ev of ["cohort:joined", "cohort:left", "cohort:changed", "challenge:cohort"]) {
    unsubs.push(on(ev, () => refreshCohort()));
  }

  unsubs.push(on("db:changed", d => {
    const tag = String(d?.tag || "");
    if (tag === "cardio:log") scan(true, true);
    else if (tag === "cardio:multi-pb") load();
    else if (tag === "cardio:multi-pb-settings") loadSettings();
    else if (tag.includes("cohort") || tag.includes("challenge")) refreshCohort();
  }));

  init().then(() => Promise.all([loadSettings(), refreshCohort()])).then(() => scan(false, false));

  return {
    id: ID,
    dock: false,
    embedIn: TARGET,
    panel: panelDef,
    dispose() {
      disposed = true;
      syncStatePanels(false);
      emit("cardio-pbs:panel:unregister", { id: ID, target: TARGET });
      unsubs.splice(0).forEach(u => { try { u?.(); } catch {} });
    }
  };
};
