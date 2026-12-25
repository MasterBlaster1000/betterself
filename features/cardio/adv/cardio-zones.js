/**
 * @fileoverview Manages athlete heart-rate zone settings (RHR, MaxHR, LTHR), previews calculated BPM zone bands, and controls community PB leaderboard opt-in.
 * Propagates profile updates to sibling cartridges solely via null-safe state.cardioProf assignments and cardio:prof events with zero SQLite dependency.
 * Functions as a standalone, zero-import cartridge that can be removed without disrupting sibling modules.
 */
export default ({ van, tags, state, emit }) => {
  const { article, div, label, input, b, small } = tags;
  const prof = van.state(state?.cardioProf?.val || { rhr: 58, mhr: 190, lthr: 0, pbOptIn: false });
  const set = (patch) => {
    const next = { ...prof.val, ...patch };
    prof.val = next;
    try { if (state?.cardioProf) state.cardioProf.val = next; } catch {}
    emit("cardio:prof", next);
  };
  const bands = () => {
    const { rhr, mhr, lthr } = prof.val;
    const th = rhr > 0 && mhr > rhr ? [.5, .6, .7, .8, .9].map(k => Math.round(rhr + k * (mhr - rhr))) : lthr > 0 ? [.81, .89, .93, .99, 1.06].map(k => Math.round(k * lthr)) : [.5, .6, .7, .8, .9].map(k => Math.round(k * (mhr || 190)));
    return th.map((v, i) => `Z${i + 1}≥${v}`).join(" · ") + " bpm";
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.45rem" },
    div({ style: "display:flex;gap:.5rem;align-items:center;flex-wrap:wrap" },
      b("HR Zones & Privacy:"),
      label("RHR ", input({ type: "number", value: () => prof.val.rhr, style: "width:4rem", onchange: e => set({ rhr: +e.target.value }) })),
      label("MaxHR ", input({ type: "number", value: () => prof.val.mhr, style: "width:4rem", onchange: e => set({ mhr: +e.target.value }) })),
      label("LTHR ", input({ type: "number", value: () => prof.val.lthr, style: "width:4rem", onchange: e => set({ lthr: +e.target.value }) })),
      label(input({ type: "checkbox", checked: () => prof.val.pbOptIn, onchange: e => set({ pbOptIn: e.target.checked }) }), " Opt-in PB Leaderboard")),
    small(bands));
  emit("cardio:prof", prof.val);
  return { id: "cardio-zones", dispose() {} };
};
