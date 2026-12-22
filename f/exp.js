export default ({ van, tags: { div, ul, li, b, p, button, small }, db, on, ui }) => {
  const rows = van.state(null), selected = van.state(null);
  const load = async () => { rows.val = await db.query("SELECT * FROM events WHERE kind='challenge' ORDER BY ts DESC"); };
  load();
  const off = on("mesh:event", (e) => e.kind === "challenge" && load());

  return {
    id: "challenges",
    banner: { variant: "warning", view: () => rows.val?.length === 0 ? "No active challenges yet — create one to begin." : null },
    widget: { label: "Active Challenges", order: 10, view: () => rows.val ? p(b(rows.val.length), " tracked") : ui.skeleton(2) },
    nav: {
      label: "Challenges", icon: "🏆", order: 20, layout: "split",
      badge: () => rows.val?.length || "",
      hasSelection: () => Boolean(selected.val),
      onBack: () => { selected.val = null; },
      master: () => !rows.val ? ui.skeleton(4)
        : rows.val.length ? ul(rows.val.map((r) => li(button({ onclick: () => { selected.val = r; } }, JSON.parse(r.payload).title || r.id.slice(0, 8)))))
        : ui.empty({ icon: "🏆", title: "No challenges", detail: "Tap New Challenge to start." }),
      detail: () => selected.val
        ? div(b(JSON.parse(selected.val.payload).title), p(small(selected.val.id)),
            button({ onclick: () => ui.openSheet({ title: "Raw Proof Envelope", view: () => p(small(selected.val.payload)) }) }, "Inspect JSON"))
        : ui.empty({ icon: "👈", title: "Select a challenge", detail: "Choose an item from the list." })
    },
    fab: { label: "New", icon: "+", onlyOnView: "challenges", run: async () => "Ready to create challenge" },
    dispose: off
  };
};
