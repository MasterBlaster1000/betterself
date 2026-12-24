/**
 * @fileoverview Renders a community personal best feed and publishes local GPS-verified records to the community:pb mesh scope when sharing is opted in.
 * Coordinates exclusively through cardio:pb-new, cardio:prof, mesh:event, and null-safe state.cardioProf/state.phoneId without SQLite access.
 * Runs as an independently deletable, zero-import cartridge that removes all event listeners on dispose().
 */
export default ({ van, tags, mesh, state, on }) => {
  const { article, div, label, input, small, b } = tags, unsubs = [];
  const uid = () => crypto.randomUUID(), now = () => Date.now();
  const fm = (s) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
  const board = van.state([]), optIn = van.state(!!state?.cardioProf?.val?.pbOptIn);
  const pubPb = async (x) => {
    if (!(state?.cardioProf?.val?.pbOptIn ?? optIn.val) || !x?.verified) return;
    const { sid, ...payload } = x;
    await mesh.publish({ id: uid(), scope: "community:pb", kind: "cardio:pb", author: state?.phoneId?.val || "local", ref: sid || "", prev_hash: "", payload: JSON.stringify(payload), ts: now(), sig: "" });
  };
  const view = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.4rem" },
    div({ style: "display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.4rem" },
      b("Community PB Leaderboard"),
      label(input({ type: "checkbox", checked: () => optIn.val, onchange: e => { optIn.val = e.target.checked; } }), " Share verified PBs")),
    () => small(board.val.length ? board.val.slice(0, 5).map(x => `${x.bucket} ${fm(x.sec)}`).join(" · ") : "No community PBs received yet."));
  unsubs.push(
    on("cardio:prof", (p) => { if (p && "pbOptIn" in p) optIn.val = !!p.pbOptIn; }),
    on("cardio:pb-new", (x) => pubPb(x)),
    on("mesh:event", (ev) => { if (ev?.kind === "cardio:pb") try { board.val = [JSON.parse(ev.payload), ...board.val].slice(0, 20); } catch {} })
  );
  return { id: "cardio-board", dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
