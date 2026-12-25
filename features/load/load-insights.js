/**
 * @fileoverview Renders the Load Insights tab and dashboard widget displaying gated progress meters and AR(1)/FDR statistical cards.
 * On startup, it hydrates from null-safe state.loadInsights and emits analytics:sync to request fresh analytical results.
 * It functions as an air-gapped presentation cartridge that subscribes to analytics:load_insights and removes its listener on dispose.
 */
export default ({ van, tags, state, emit, on }) => {
  const { article, section, header, small, strong, meter, div } = tags;
  const N = 28, insights = van.state(state.loadInsights?.val || []);
  const off = on("analytics:load_insights", e => { if (e?.insights) insights.val = e.insights; });
  emit("analytics:sync");
  const card = x => article(
    { style: `background:var(--bg);border:1px solid ${x.sig ? "var(--ac)" : "var(--bd)"};padding:.6rem .75rem;border-radius:.5rem` },
    div({ style: "display:flex;justify-content:space-between;gap:.5rem" },
      strong(x.lbl),
      small({ style: x.sig ? "color:var(--ac);font-weight:600" : "opacity:.7" },
        x.gated ? `${x.n}/${N}d gated` : x.sig ? `FDR q=${x.q.toFixed(3)}` : `n.s. q=${x.q.toFixed(2)}`)
    ),
    x.gated
      ? meter({ min: 0, max: N, value: x.n, style: "width:100%" })
      : small(`+100 sRPE → ${x.b >= 0 ? "+" : ""}${x.b.toFixed(1)}${x.u} · r=${x.r.toFixed(2)} · n=${x.n} · φ=${x.phi.map(v => v.toFixed(2)).join("/")}`)
  );
  return {
    id: "load-insights",
    dispose: () => off?.(),
    tab: {
      id: "load-insights", label: "Load Insights", icon: "📈", order: 36, layout: "standard",
      view: () => section({ style: "display:grid;gap:.75rem" },
        header(div(strong("Load × Biometrics"), small({ style: "display:block;opacity:.7" }, "Daily sRPE → Next-Night Sleep & Raw AM RMSSD · AR(1)+FDR"))),
        () => div({ style: "display:grid;gap:.5rem" }, ...(insights.val.length ? insights.val.map(card) : [small("Awaiting analytics…")]))
      )
    },
    widget: {
      label: "Load × Bio",
      view: () => div(() => { const top = insights.val.find(x => x.sig) || insights.val[0]; return top ? card(top) : small("Awaiting paired days…"); })
    }
  };
};
