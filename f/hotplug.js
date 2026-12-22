export default ({ tags: { div, textarea, button, small }, registry, toast }) => ({
  id: "hotplug",
  drawer: {
    label: "Cartridge Bay", icon: "⚡",
    view: () => {
      const box = textarea({ rows: 8, placeholder: "Paste zero-import cartridge JS…" });
      return div({ style: "display:grid;gap:.6rem" },
        box,
        button({ onclick: async () => { await window.plugCode(box.value); box.value = ""; toast("Mounted live", "Hot-Plug"); } }, "Plug Cartridge"),
        () => div({ style: "display:flex;flex-wrap:wrap;gap:.35rem" },
          registry.val.map((f) => button({ onclick: () => window.unplug(f.id) }, `× ${f.id}`))),
        small("Loaded cartridges hot-swap in <1s with zero reload.")
      );
    }
  }
});
