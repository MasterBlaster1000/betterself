/**
 * @fileoverview Implements the `kernel-dock` shell cartridge that composes
 * loaded feature cartridges into a main view container and persistent
 * navigation dock. It aggregates `nav`, `tab`, `widget`, `action`, and `drawer`
 * descriptors—synthesizing a grid-based Home view when widgets exist, rendering
 * live/offline outbox and command-palette triggers, and executing actions or
 * drawers via UI sheets with toast feedback. As side effects, it keeps
 * `state.activeView` synchronized with URL query parameters and navigation
 * events through global `popstate` and `nav:change` listeners that are removed
 * when `dispose()` is called.
 */
export default ({ tags, state: s, emit, on, toast, navigate, ui = {} }) => {
  const { div, main, nav, section, button, span, b, p } = tags;
  const arr = (x) => (x ? [].concat(x) : []);
  const mnt = ui.mount || ((_, v) => v ?? span());
  const live = () => s.phoneId?.val;
  const onPop = () => { s.activeView.val = new URLSearchParams(location.search).get("v"); };
  addEventListener("popstate", onPop);
  const off = on("nav:change", (d) => d && (s.activeView.val = d.viewId));

  const run = async (a) => {
    ui.closeSheet?.();
    try { const r = await a.run?.(); r && toast?.(r, a.label); }
    catch (e) { toast?.(e.message, a.label, { variant: "danger" }); }
  };

  const shell = (fs = []) => {
    const ws = fs.flatMap((f) => arr(f.widget));
    const vs = fs.flatMap((f) => [...arr(f.nav), ...arr(f.tab)]
      .map((v, i) => ({ id: v.id || (i ? `${f.id}-${i}` : f.id), icon: "•", order: 50, ...v }))
    ).sort((a, b) => a.order - b.order);
    if (ws.length) vs.unshift({
      id: "home", label: "Home", icon: "⌂", order: 0,
      view: () => div({ style: "display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(240px,1fr))" },
        ws.map((w) => div({ style: "border:1px solid var(--bd);padding:1rem;border-radius:12px" }, w.label ? b(w.label) : null, mnt(w.label || "w", w.view))))
    });
    const acts = fs.flatMap((f) => [
      ...arr(f.action),
      ...arr(f.drawer).map((d) => ({ icon: "▤", ...d, run: () => ui.openSheet?.({ title: d.label, view: d.view }) }))
    ]);
    const act = () => (vs.some((v) => v.id === s.activeView?.val) ? s.activeView.val : vs[0]?.id);
    const menu = () => ui.openSheet?.({ title: document.title, view: div({ style: "display:grid;gap:.5rem" },
      acts.map((a) => button({ onclick: () => run(a) }, a.icon ? `${a.icon} ${a.label}` : a.label))) });

    return div(
      main({ id: "main-content" }, vs.length
        ? vs.map((v) => section({ "data-layout": v.layout || "standard", hidden: () => act() !== v.id }, mnt(v.id, v.view)))
        : p("No cartridges loaded")),
      nav({ class: "dock" },
        span({ class: "dot", "data-live": () => (live() ? "1" : "0"), title: () => (live() ? "Live" : `Offline (${s.outboxCount?.val ?? 0})`), onclick: () => emit(live() ? "outbox:flush" : "mesh:reconnect") }),
        ...vs.map((v) => button({ "aria-current": () => (act() === v.id ? "page" : "false"), onclick: () => navigate(v.id) }, `${v.icon} ${v.label}`)),
        acts.length ? button({ title: "Actions", onclick: menu }, "⋯") : null,
        fs.some((f) => f.id === "cmd") ? button({ title: "Command", onclick: () => emit("cmd:open") }, "⌘") : null
      )
    );
  };

  return { id: "kernel-dock", shell, dispose: () => { off(); removeEventListener("popstate", onPop); } };
};
