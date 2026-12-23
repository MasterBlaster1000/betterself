export default ({ van, tags: { div, input, button, span, small }, registry, navigate, ui, on, toast }) => {
  const q = van.state(""), toArr = (x) => x ? [].concat(x) : [];
  const open = () => {
    q.val = "";
    const inp = input({ type: "search", placeholder: "Jump to view or run command…", oninput: (e) => { q.val = e.target.value; } });
    const dlg = ui.openModal({
      title: "Command Palette",
      view: div({ style: "display:grid;gap:.5rem" }, inp, () => {
        const s = q.val.trim().toLowerCase(), fs = registry.val;
        const items = [
          ...fs.flatMap((f) => [...toArr(f.nav), ...toArr(f.tab)].map((v, i) => ({ l: `Go: ${v.label}`, g: "View", run: () => navigate(v.id || (i ? `${f.id}-${i}` : f.id)) }))),
          ...fs.flatMap((f) => toArr(f.drawer).map((d) => ({ l: `Open: ${d.label}`, g: "Drawer", run: () => ui.openSheet({ title: d.label, view: d.view }) }))),
          ...fs.flatMap((f) => toArr(f.action).map((a) => ({ l: a.label, g: "Action", run: async () => { const m = await a.run(); if (m) toast(m, a.label); } }))),
          ...fs.flatMap((f) => toArr(f.command).map((c) => ({ l: c.label, g: c.group || "Cmd", k: c.keywords || "", run: c.run })))
        ].filter((x) => !s || `${x.l} ${x.g} ${x.k || ""}`.toLowerCase().includes(s));
        return div({ style: "display:grid;gap:.35rem;max-height:50dvh;overflow:auto" },
          items.length ? items.map((i) => button({ style: "display:flex;justify-content:space-between", onclick: () => { dlg.close(); i.run(); } }, span(i.l), small(i.g))) : small("No matches."));
      })
    });
    queueMicrotask(() => inp.focus());
  };
  const onKey = (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); open(); } };
  addEventListener("keydown", onKey);
  const off = on("cmd:open", open);
  return { id: "cmd", dispose: () => { removeEventListener("keydown", onKey); off(); } };
};
