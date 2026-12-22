export default ({ van, tags: { div, aside, main, section, button, span, style }, state, navigate, ui, emit }) => {
  const compact = van.state(localStorage.getItem("ui_rail") === "1"), toArr = (x) => x ? [].concat(x) : [];
  const css = style(`
    .pro { display:grid; min-height:100dvh; grid-template-columns:var(--r,220px) minmax(0,1fr); }
    .pro[data-c="1"] { --r:64px; } .pro[data-c="1"] .lbl { display:none; }
    .pro aside { display:flex; flex-direction:column; gap:.35rem; padding:.6rem; border-right:1px solid var(--bd); }
    .pro .split { display:grid; gap:1rem; grid-template-columns:minmax(260px,320px) minmax(0,1fr); }
    .pro .fab { position:fixed; right:20px; bottom:20px; border-radius:999px; }
    @media (max-width:767px) { .pro { grid-template-columns:1fr; } .pro aside { flex-direction:row; overflow:auto; border-right:0; border-bottom:1px solid var(--bd); } .pro .split { grid-template-columns:1fr; } }
  `);
  document.head.append(css);
  return {
    id: "shell-pro",
    dispose: () => css.remove(),
    shell: (fs) => {
      const views = fs.flatMap((f) => [...toArr(f.nav), ...toArr(f.tab)].map((v, i) => ({ id: v.id || (i ? `${f.id}-${i}` : f.id), icon: "•", order: 50, ...v }))).sort((a, b) => a.order - b.order);
      const banners = fs.flatMap((f) => toArr(f.banner)), fabs = fs.flatMap((f) => toArr(f.fab));
      const active = () => views.some((v) => v.id === state.activeView.val) ? state.activeView.val : views[0]?.id;
      const body = (v) => v.layout === "split" && v.master && v.detail
        ? div({ class: "split" }, ui.mount(`${v.id}-m`, v.master), ui.mount(`${v.id}-d`, v.detail))
        : ui.mount(v.id, v.view);
      return div({ class: "pro", "data-c": () => compact.val ? "1" : "0" },
        aside(
          button({ onclick: () => { compact.val = !compact.val; localStorage.setItem("ui_rail", compact.val ? "1" : "0"); } }, "☰"),
          ...views.map((v) => button({ "aria-current": () => active() === v.id ? "page" : "false", onclick: () => navigate(v.id) }, span(v.icon), span({ class: "lbl" }, v.label))),
          button({ style: "margin-top:auto", onclick: () => emit("cmd:open") }, "⌘", span({ class: "lbl" }, " Search"))
        ),
        main(
          ...banners.map((bn) => ui.mount("banner", bn.view)),
          ...views.map((v) => section({ "data-layout": v.layout || "standard", hidden: () => active() !== v.id }, body(v))),
          () => { const f = fabs.find((x) => !x.onlyOnView || x.onlyOnView === active()); return f ? button({ class: "fab", onclick: () => f.run() }, `${f.icon || "+"} ${f.label}`) : span({ hidden: true }); }
        )
      );
    }
  };
};
