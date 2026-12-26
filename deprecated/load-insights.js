/**
 * @fileoverview Renders the Load Insights tab with plain-language behavioral takeaways prominently above collapsible AR(1)/FDR technical diagnostics.
 * On startup, it hydrates from null-safe state.loadInsights and emits analytics:sync to request fresh analytical results.
 * It functions as an air-gapped presentation cartridge without a Home dashboard widget, subscribes to analytics:load_insights, and removes its listener on dispose.
 */
export default ({ van, tags, state, emit, on }) => {
  const { article, section, header, small, strong, meter, div, p, details, summary } = tags;
  const N = 28, insights = van.state(state.loadInsights?.val || []);
  const off = on("analytics:load_insights", e => { if (e?.insights) insights.val = e.insights; });
  emit("analytics:sync");

  const fmt = (v, d = 2) => Number.isFinite(v) ? v.toFixed(d) : "—";
  const takeaway = x => {
    const n = x.n ?? 0, u = x.u || "";
    if (x.gated) {
      const rem = Math.max(0, N - n);
      return `Log ${rem} more paired ${rem === 1 ? "day" : "days"} to see how daily training load affects your ${x.lbl}.`;
    }
    if (!x.sig) return `Daily training load isn't showing a reliable effect on ${x.lbl} yet — normal day-to-day variation still dominates.`;
    const mag = `${fmt(Math.abs(x.b), 1)}${u}`;
    return x.b < 0
      ? `Harder training days (+100 sRPE) tend to reduce ${x.lbl} by ~${mag}. Prioritize extra recovery and earlier wind-down after peak-load sessions.`
      : `Harder training days (+100 sRPE) tend to raise ${x.lbl} by ~${mag}. Your recovery is responding well to current training load.`;
  };

  const takeawayCard = x => {
    const n = x.n ?? 0;
    const status = x.gated ? `Building baseline · ${n}/${N}d` : x.sig ? "Reliable pattern" : "No clear link yet";
    return article(
      { style: `background:var(--bg);border:1px solid ${x.sig ? "var(--ac)" : "var(--bd)"};padding:.75rem .85rem;border-radius:.6rem` },
      div({ style: "display:flex;justify-content:space-between;align-items:baseline;gap:.5rem" },
        strong({ style: "font-size:.95rem" }, x.lbl),
        small({ style: x.sig ? "color:var(--ac);font-weight:600" : "opacity:.7" }, status)
      ),
      p({ style: "margin:.4rem 0 0;font-size:.92rem;line-height:1.45" }, takeaway(x)),
      x.gated ? meter({ min: 0, max: N, value: n, style: "width:100%;margin-top:.45rem" }) : null
    );
  };

  const diagCard = x => {
    const n = x.n ?? 0, u = x.u || "";
    const phi = Array.isArray(x.phi) ? x.phi.map(v => fmt(v, 2)).join("/") : "—";
    return article(
      { style: `background:var(--bg);border:1px solid ${x.sig ? "var(--ac)" : "var(--bd)"};padding:.55rem .7rem;border-radius:.45rem` },
      div({ style: "display:flex;justify-content:space-between;gap:.5rem" },
        strong({ style: "font-size:.85rem" }, x.lbl),
        small({ style: x.sig ? "color:var(--ac);font-weight:600" : "opacity:.7" },
          x.gated ? `${n}/${N}d gated` : x.sig ? `FDR q=${fmt(x.q, 3)}` : `n.s. q=${fmt(x.q, 2)}`)
      ),
      x.gated
        ? meter({ min: 0, max: N, value: n, style: "width:100%;margin-top:.3rem" })
        : small({ style: "display:block;margin-top:.25rem;opacity:.85" },
            `+100 sRPE → ${x.b >= 0 ? "+" : ""}${fmt(x.b, 1)}${u} · r=${fmt(x.r, 2)} · n=${n} · φ=${phi}`)
    );
  };

  return {
    id: "load-insights",
    dispose: () => off?.(),
    tab: {
      id: "load-insights", label: "Load Insights", icon: "📈", order: 36, layout: "standard",
      view: () => section({ style: "display:grid;gap:.85rem" },
        header(div(
          strong("Load × Biometrics"),
          small({ style: "display:block;opacity:.7" }, "Plain-language takeaways from daily training load & recovery")
        )),
        () => div({ style: "display:grid;gap:.6rem" },
          ...(insights.val.length ? insights.val.map(takeawayCard) : [small({ style: "opacity:.7" }, "Awaiting analytics…")])
        ),
        details({ style: "border:1px solid var(--bd);border-radius:.55rem;padding:.55rem .75rem;background:var(--bg)" },
          summary({ style: "cursor:pointer;font-size:.82rem;font-weight:600;opacity:.8" }, "AR(1) / FDR Technical Diagnostics"),
          () => div({ style: "display:grid;gap:.5rem;margin-top:.6rem" },
            small({ style: "opacity:.7" }, "Daily sRPE → Next-Night Sleep & Raw AM RMSSD · AR(1)+FDR"),
            ...(insights.val.length ? insights.val.map(diagCard) : [small({ style: "opacity:.7" }, "Awaiting analytics…")])
          )
        )
      )
    }
  };
};
