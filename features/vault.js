/**
 * @fileoverview Defines the `vault` cartridge, registering a "Vault & Display" configuration drawer alongside a "Toggle Light / Dark Theme" system command.
 * It displays device connection state, queued outbox counts, and OPFS mirror revision while providing controls to edit pairing credentials, trigger outbox flushes, and toggle the UI color scheme.
 * User actions produce side effects by persisting credentials and theme preferences to `localStorage`, updating `document.documentElement.style.colorScheme`, emitting `"mesh:reconnect"` and `"outbox:flush"` events, and dispatching toast notifications.
 */
export default ({ tags: { div, label, input, button, small, hr }, state, emit, toast }) => {
  const toggleTheme = () => {
    const next = getComputedStyle(document.documentElement).colorScheme.includes("dark") ? "light" : "dark";
    document.documentElement.style.colorScheme = next;
    localStorage.setItem("ui_theme", next);
  };
  return {
    id: "vault",
    drawer: {
      label: "Vault & Display", icon: "⚙",
      view: () => div({ style: "display:grid;gap:.75rem" },
        small(() => state.phoneId.val ? `Connected: ${state.phoneId.val.slice(0, 10)}…` : `Offline · Outbox queued: ${state.outboxCount.val}`),
        small(() => `OPFS Mirror Rev: ${localStorage.getItem("mirror_rev") || "none"}`),
        label("Room ID", input({ value: state.roomId.val, oninput: (e) => { state.roomId.val = e.target.value; } })),
        label("Secret", input({ type: "password", value: state.secret.val, oninput: (e) => { state.secret.val = e.target.value; } })),
        button({ onclick: () => { localStorage.setItem("pair_room", state.roomId.val); localStorage.setItem("pair_secret", state.secret.val); emit("mesh:reconnect"); toast("Reconnecting…", "Vault"); } }, "Save & Reconnect"),
        button({ onclick: () => emit("outbox:flush") }, "Flush Offline Outbox"),
        hr(),
        button({ onclick: toggleTheme }, "Toggle Light / Dark")
      )
    },
    command: [{ label: "Toggle Light / Dark Theme", group: "System", run: toggleTheme }]
  };
};
