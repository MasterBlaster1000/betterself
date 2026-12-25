/**
 * @fileoverview Persists athlete heart-rate zone thresholds (RHR, MaxHR, LTHR) and community PB opt-in settings in the SQLite cardio_profile table.
 * Hydrates null-safe state.cardioProf on startup, broadcasts updates via cardio:prof events, and mirrors incoming profile changes back to storage.
 * Functions as an independently deletable, zero-import cartridge with loop-safe syncing and full listener cleanup in dispose().
 */
export default ({ van, tags, toast, db, state, emit, on }) => {
  const { article, div, label, input, button, b, small } = tags, unsubs = [];
  const DEF = { rhr: 58, mhr: 190, lthr: 0, pbOptIn: false };
  const prof = van.state({ ...DEF }), savedAt = van.state(0);
  let syncing = false;
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_profile(id TEXT PRIMARY KEY,rhr INTEGER,mhr INTEGER,lthr INTEGER,pb_opt_in INTEGER,ts INTEGER)", [], "cardio:init");
  const broadcast = (p) => {
    syncing = true;
    prof.val = p;
    try { if (state?.cardioProf) state.cardioProf.val = p; } catch {}
    emit("cardio:prof", p);
    syncing = false;
  };
  const save = async (p, quiet = false) => {
    const n = { rhr: +p.rhr || 58, mhr: +p.mhr || 190, lthr: +p.lthr || 0, pbOptIn: !!p.pbOptIn }, ts = Date.now();
    await db.run("INSERT INTO cardio_profile VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET rhr=excluded.rhr,mhr=excluded.mhr,lthr=excluded.lthr,pb_opt_in=excluded.pb_opt_in,ts=excluded.ts", ["default", n.rhr, n.mhr, n.lthr, n.pbOptIn ? 1 : 0, ts], "cardio:prof");
    savedAt.val = ts;
    if (!quiet) { broadcast(n); toast("Zone profile saved to SQLite", "Profile"); }
  };
  const load = async () => {
    const r = (await db.query("SELECT * FROM cardio_profile WHERE id='default'"))?.[0];
    if (r) { savedAt.val = r.ts || 0; broadcast({ rhr: r.rhr, mhr: r.mhr, lthr: r.lthr, pbOptIn: !!r.pb_opt_in }); }
    else await save(state?.cardioProf?.val || DEF, true);
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem" },
    b("Persisted Athlete Profile"),
    div({ style: "display:flex;gap:.45rem;flex-wrap:wrap;align-items:center" },
      label("RHR ", input({ type: "number", value: () => prof.val.rhr, style: "width:4rem", onchange: e => save({ ...prof.val, rhr: +e.target.value }) })),
      label("MaxHR ", input({ type: "number", value: () => prof.val.mhr, style: "width:4rem", onchange: e => save({ ...prof.val, mhr: +e.target.value }) })),
      label("LTHR ", input({ type: "number", value: () => prof.val.lthr, style: "width:4rem", onchange: e => save({ ...prof.val, lthr: +e.target.value }) })),
      label(input({ type: "checkbox", checked: () => prof.val.pbOptIn, onchange: e => save({ ...prof.val, pbOptIn: e.target.checked }) }), " PB Opt-In"),
      button({ type: "button", onclick: () => save({ ...DEF }) }, "Reset")),
    small(() => savedAt.val ? `Synced to SQLite at ${new Date(savedAt.val).toLocaleTimeString()}` : "Using default profile"));
  unsubs.push(
    on("cardio:prof", p => { if (!syncing && p) save(p, true); }),
    on("db:changed", d => { if (d?.tag === "cardio:prof") load(); })
  );
  init().then(load);
  return { id: "cardio-profile-db", dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
