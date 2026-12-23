export default ({ van, tags: { div, form, input, button, ul, li, b, small }, db, mesh, state, on }) => {
  const msgs = van.state([]), text = input({ placeholder: "Encrypted cohort message...", required: true });
  const load = async () => { msgs.val = await db.query("SELECT * FROM events WHERE kind='msg' ORDER BY ts DESC LIMIT 50"); };
  load();
  const off = on("mesh:event", (e) => e.kind === "msg" && load());
  const send = async (ev) => {
    ev.preventDefault();
    await mesh.publish({ id: crypto.randomUUID(), scope: state.cohortId.val || "cohort-1", kind: "msg", author: state.myPub.val || "me", ref: null, prev_hash: null, payload: { text: text.value.trim() }, ts: Date.now(), sig: "local-sig" });
    text.value = ""; load();
  };
  return {
    id: "chat",
    tab: {
      label: "Cohort Chat",
      view: () => div(
        form({ onsubmit: send, style: "display:flex;gap:.5rem" }, text, button("Send")),
        msgs.val.length ? ul(msgs.val.map((m) => li(b(m.author.slice(0, 6)), ": ", JSON.parse(m.payload).text))) : small("No messages yet.")
      )
    },
    dispose: off
  };
};
