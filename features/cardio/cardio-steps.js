/**
 * @fileoverview Tracks daily step totals via a standalone view, summary widget, and manual +1k increment control.
 * Persists priority-ranked counts to SQLite cardio_steps and refreshes automatically on cardio:steps db:changed events.
 * Operates as an air-gapped, zero-import cartridge that cleans up all event subscriptions in dispose().
 * @module ./features/cardio/cardio-steps.js
 * @requires ctx.van
 * @requires ctx.tags
 * @requires ctx.db
 * @requires ctx.on
 * @typedef {Object} StepRecord
 * @property {number} steps Daily accumulated step count.
 * @property {string} src Authoritative data source name.
 * @constant {Object<string, number>} PRIO Priority map resolving conflicting step sources.
 * @param {Object} ctx Cartridge runtime context (`van`, `tags`, `db`, `on`).
 * @returns {{id: string, dispose: Function, nav: Object, widget: Object}} Cartridge descriptor.
 * @throws {Error} When SQLite table initialization, query, or upsert fails.
 */
export default ({ van, tags, db, on }) => {
  const { article, header, button, div, b } = tags, unsubs = [];
  const now = () => Date.now(), day = () => new Date().toISOString().slice(0, 10);
  const PRIO = { healthkit: 4, healthconnect: 4, pedometer: 3, google_health: 2, garmin: 2, oura: 2, manual: 1 };
  const steps = van.state({ steps: 0, src: "none" });
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_steps(day TEXT PRIMARY KEY,steps INTEGER,src TEXT,prio INTEGER,ts INTEGER)", [], "cardio:init");
  const refresh = async () => {
    steps.val = (await db.query("SELECT * FROM cardio_steps WHERE day=?", [day()]))?.[0] || { steps: 0, src: "none" };
  };
  const putSteps = async (n, src = "manual") => {
    await db.run("INSERT INTO cardio_steps VALUES(?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET steps=excluded.steps,src=excluded.src,prio=excluded.prio,ts=excluded.ts WHERE excluded.prio>=cardio_steps.prio", [day(), Math.max(0, +n || 0), src, PRIO[src] || 1, now()], "cardio:steps");
    await refresh();
  };
  const st = "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px";
  const view = () => article({ style: st }, header({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
    b(() => `Daily Steps: ${steps.val.steps.toLocaleString()} (${steps.val.src})`),
    button({ type: "button", onclick: () => putSteps(steps.val.steps + 1000, "manual") }, "+1k")));
  unsubs.push(on("db:changed", (d) => { if (d?.tag === "cardio:steps") refresh(); }));
  init().then(refresh);
  return {
    id: "cardio-steps",
    dispose() { unsubs.splice(0).forEach(u => u?.()); },
    widget: { label: "Daily Steps", view: () => div({ style: st }, b(() => `${steps.val.steps.toLocaleString()} steps (${steps.val.src})`)) }
  };
};
