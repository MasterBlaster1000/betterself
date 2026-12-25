/**
 * @fileoverview Manages zero-friction heart-rate zone calibration (Tanaka age bootstrap, passive auto-calibration prompts, and collapsed manual overrides) with Talk-Test effort cues.
 * Propagates profile updates to sibling cartridges solely via null-safe state.cardioProf assignments and cardio:prof events with zero SQLite dependency.
 * Functions as a standalone, zero-import cartridge that cleans up listeners in dispose().
 */
export default ({ van, tags, state, emit, on }) => {
  const { article, div, label, input, select, option, button, details, summary, b, small, span } = tags, unsubs = [];
  const tanaka = (age) => Math.round(208 - 0.7 * Math.max(10, Math.min(100, +age || 35)));
  const CUES = [
    ["Recovery", "Easy conversation"],
    ["Aerobic", "Full sentences"],
    ["Tempo", "Short phrases"],
    ["Threshold", "Few words only"],
    ["Max", "Unable to talk"]
  ];
  const calcZones = (p) => {
    const mhr = +p.mhr || tanaka(p.age), rhr = +p.rhr || 0, lthr = +p.lthr || 0;
    const mode = p.method === "lthr" && lthr > 0 ? "lthr" : p.method === "hrr" && rhr > 0 && mhr > rhr ? "hrr" : "pct_max";
    const mins = mode === "hrr"
      ? [.5, .6, .7, .8, .9].map(k => Math.round(rhr + k * (mhr - rhr)))
      : mode === "lthr"
        ? [.81, .89, .93, .99, 1.06].map(k => Math.round(k * lthr))
        : [.5, .6, .7, .8, .9].map(k => Math.round(k * mhr));
    return mins.map((min, i) => ({ z: i + 1, min, max: i < 4 ? mins[i + 1] - 1 : Math.max(min, mhr), label: CUES[i][0], cue: CUES[i][1] }));
  };
  const seed = () => {
    const s = state?.cardioProf?.val;
    if (s) return { age: 35, rhr: 0, mhr: tanaka(35), lthr: 0, method: "pct_max", source: "default", pbOptIn: false, pendingSuggestion: null, dismissed: {}, ...s };
    const d = { age: 35, rhr: 0, mhr: tanaka(35), lthr: 0, method: "pct_max", source: "default", pbOptIn: false, pendingSuggestion: null, dismissed: {} };
    return { ...d, zones: calcZones(d) };
  };
  const prof = van.state(seed());
  let syncing = false;

  const set = (patch) => {
    const merged = { ...prof.val, ...patch };
    const next = { ...merged, zones: calcZones(merged) };
    syncing = true;
    prof.val = next;
    try { if (state?.cardioProf) state.cardioProf.val = next; } catch {}
    emit("cardio:prof", next);
    syncing = false;
  };
  const onAge = (val) => {
    const age = Math.max(10, Math.min(100, +val || 35));
    const patch = { age };
    if (prof.val.source !== "manual") {
      patch.mhr = tanaka(age);
      patch.source = "age_tanaka";
    }
    set(patch);
  };
  const acceptSuggestion = () => {
    const s = prof.val.pendingSuggestion;
    if (!s) return;
    const patch = { [s.field]: s.value, source: "auto_calibrated", pendingSuggestion: null };
    if (s.field === "rhr") patch.method = "hrr";
    if (s.field === "lthr") patch.method = "lthr";
    set(patch);
  };
  const dismissSuggestion = () => {
    const s = prof.val.pendingSuggestion;
    if (!s) return;
    set({ pendingSuggestion: null, dismissed: { ...(prof.val.dismissed || {}), [`${s.field}:${s.value}`]: Date.now() } });
  };
  const badgeText = () => ({
    default: "Estimated (Tanaka default)",
    age_tanaka: "Estimated (Age Tanaka)",
    auto_calibrated: "Auto-Calibrated",
    manual: "Manual Override"
  }[prof.val.source] || "Estimated");

  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.55rem" },
    div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap" },
      b("Heart Rate Zones"),
      small({ style: "padding:.1rem .45rem;border:1px solid var(--bd);border-radius:99px" }, badgeText)),
    div({ style: "display:flex;gap:.6rem;align-items:center;flex-wrap:wrap" },
      label("Age (optional) ", input({ type: "number", min: 10, max: 100, value: () => prof.val.age || 35, style: "width:4.2rem", onchange: e => onAge(e.target.value) })),
      small(() => `MaxHR ${prof.val.mhr} bpm · ${prof.val.method === "hrr" ? "Karvonen HRR" : prof.val.method === "lthr" ? "Friel %LTHR" : "%HRmax"}`)),
    () => {
      const s = prof.val.pendingSuggestion;
      if (!s) return "";
      return div({ style: "border:1px solid var(--ac);padding:.45rem .55rem;border-radius:6px;display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap" },
        small(b("Calibration Ready: "), s.label),
        div({ style: "display:flex;gap:.35rem" },
          button({ type: "button", style: "background:var(--ac);color:#fff", onclick: acceptSuggestion }, "Accept"),
          button({ type: "button", onclick: dismissSuggestion }, "Dismiss")));
    },
    () => div({ style: "display:grid;gap:.25rem" },
      ...calcZones(prof.val).map(z =>
        div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;padding:.25rem .45rem;border:1px solid var(--bd);border-radius:6px;font-size:.88rem" },
          span(b(`Z${z.z} ${z.label}`), small(` — ${z.cue}`)),
          small(b(`${z.min}–${z.max} bpm`))))),
    details(
      summary({ style: "cursor:pointer;font-size:.88rem;opacity:.85" }, "Advanced Calibration (Manual Override)"),
      div({ style: "display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;padding-top:.45rem" },
        label("Model ", select({ value: () => prof.val.method, onchange: e => set({ method: e.target.value, source: "manual" }) },
          option({ value: "pct_max", selected: () => prof.val.method === "pct_max" }, "%HRmax"),
          option({ value: "hrr", selected: () => prof.val.method === "hrr" }, "Karvonen HRR"),
          option({ value: "lthr", selected: () => prof.val.method === "lthr" }, "Friel %LTHR"))),
        label("RHR ", input({ type: "number", min: 0, max: 120, value: () => prof.val.rhr, style: "width:4rem", onchange: e => set({ rhr: +e.target.value, source: "manual" }) })),
        label("MaxHR ", input({ type: "number", min: 100, max: 230, value: () => prof.val.mhr, style: "width:4rem", onchange: e => set({ mhr: +e.target.value, source: "manual" }) })),
        label("LTHR ", input({ type: "number", min: 0, max: 220, value: () => prof.val.lthr, style: "width:4rem", onchange: e => set({ lthr: +e.target.value, source: "manual" }) })),
        button({ type: "button", onclick: () => set({ rhr: 0, lthr: 0, mhr: tanaka(prof.val.age), method: "pct_max", source: "age_tanaka", pendingSuggestion: null }) }, "Use Age Estimate"))));

  if (on) unsubs.push(on("cardio:prof", p => { if (!syncing && p) prof.val = { ...prof.val, ...p }; }));
  return { id: "cardio-zones", view, dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
