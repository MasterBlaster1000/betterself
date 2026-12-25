/**
 * @fileoverview Displays passive daily step totals via a read-only standalone view and summary widget.
 * Reads priority-ranked counts from SQLite cardio_steps and refreshes automatically on cardio:steps db:changed events.
 * Operates as an air-gapped, zero-import cartridge that cleans up all event subscriptions in dispose().
 */
export default ({ van, tags, db, on }) => {
  const { article, header, div, b, small } = tags, unsubs = [];
  const day = () => new Date().toISOString().slice(0, 10);
  const steps = van.state({ steps: 0, src: "none" });
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_steps(day TEXT PRIMARY KEY,steps INTEGER,src TEXT,prio INTEGER,ts INTEGER)", [], "cardio:init");
  const refresh = async () => {
    steps.val = (await db.query("SELECT * FROM cardio_steps WHERE day=?", [day()]))?.[0] || { steps: 0, src: "none" };
  };
  const summaryText = () => {
    const { steps: n, src } = steps.val;
    return src && src !== "none" ? `${n.toLocaleString()} steps (${src})` : `${n.toLocaleString()} steps (awaiting sync)`;
  };
  const st = "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px";
  const view = () => article({ style: st },
    header({ style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
      b(() => `Daily Steps: ${steps.val.steps.toLocaleString()}`),
      small(() => steps.val.src && steps.val.src !== "none" ? `Synced via ${steps.val.src}` : "Passive wearable/pedometer sync")));
  unsubs.push(on("db:changed", (d) => { if (d?.tag === "cardio:steps") refresh(); }));
  init().then(refresh);
  return {
    id: "cardio-steps",
    view,
    dispose() { unsubs.splice(0).forEach(u => u?.()); },
    widget: { label: "Daily Steps", view: () => div({ style: st }, b(summaryText)) }
  };
};
