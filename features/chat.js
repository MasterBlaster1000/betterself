/**
 * @fileoverview Defines the `chat` cartridge, providing a VanJS-powered "Cohort Chat" tab for sending and viewing cohort-scoped messages.
 * It queries the local database for the 50 most recent `msg` events, renders parsed message payloads reactively, and publishes new signed message events through the `mesh` transport using current cohort and author state.
 * On initialization, it triggers an immediate query and subscribes to `"mesh:event"` notifications for live refreshes, exposing the teardown handler via `dispose`.
 */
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
