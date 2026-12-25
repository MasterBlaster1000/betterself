/**
 * @fileoverview Owns the microkernel presentation layer, providing base styling, top-layer modal and sheet dialogs, error-isolated mounting helpers, and shell rendering.
 * It exposes a frozen `ui` API (`mount`, `open`, `openModal`, `openSheet`, `closeSheet`, `openCommand`, and `confirm`) alongside `mountShell` to render the first registered cartridge implementing a `shell()` function.
 * As module-level and runtime side effects, importing it immediately appends a constructable `CSSStyleSheet` to `document.adoptedStyleSheets`, while dialog calls dynamically append, show, and remove `<dialog>` elements in `document.body`.
 */
import van from "van";

const { div, main, dialog, button, span, b, small, p, h3 } = van.tags;

const css = new CSSStyleSheet();
css.replaceSync(`
:root { color-scheme: light dark; --bg: light-dark(#fff, #111318); --bd: color-mix(in srgb, currentColor 14%, transparent); --ac: var(--primary, #2563eb); }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100dvh; background: var(--bg); }
main {
  max-width: var(--w, 1080px); margin: 0 auto; padding: 1rem 1rem 6rem; container: main / inline-size;
  &:has(> [data-layout="prose"]:not([hidden])) { --w: 66ch; }
  &:has(> [data-layout="wide"]:not([hidden])) { --w: 100%; }
}
.dock {
  position: fixed; left: 50%; bottom: max(14px, env(safe-area-inset-bottom)); translate: -50%; z-index: 40;
  display: flex; align-items: center; gap: .25rem; padding: .35rem .45rem; max-width: calc(100vw - 1.25rem);
  overflow-x: auto; scrollbar-width: none; border-radius: 999px; border: 1px solid var(--bd);
  background: color-mix(in srgb, var(--bg) 78%, transparent); backdrop-filter: blur(18px) saturate(1.5);
  box-shadow: 0 10px 30px color-mix(in srgb, #000 18%, transparent);
  button {
    margin: 0; min-height: 38px; padding: .35rem .75rem; border: 0; border-radius: 999px;
    background: transparent; color: inherit; cursor: pointer; white-space: nowrap;
    display: inline-flex; align-items: center; gap: .35rem; font: 500 .86rem/1 inherit;
    &:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
    &[aria-current="page"] { background: var(--ac); color: #fff; }
  }
}
.dot { width: 8px; height: 8px; margin-inline: .35rem; border-radius: 50%; background: #d97706; flex: none; cursor: pointer; &[data-live="1"] { background: #16a34a; } }
dialog {
  border: 1px solid var(--bd); border-radius: 14px; background: var(--bg); padding: 1rem; width: min(520px, 94vw); max-height: 86dvh;
  transition: opacity .18s, translate .18s, overlay .18s allow-discrete, display .18s allow-discrete;
  &::backdrop { background: #0006; backdrop-filter: blur(4px); }
  & > [data-hd] { display: flex; justify-content: space-between; align-items: center; margin-bottom: .75rem; & h3 { margin: 0; } }
  & > [data-ft] { display: flex; justify-content: flex-end; gap: .5rem; margin-top: .9rem; }
  &[data-sheet] {
    margin: auto 0 0; width: 100%; max-width: 100%; border-radius: 18px 18px 0 0; padding-bottom: max(1rem, env(safe-area-inset-bottom));
    @media (min-width: 768px) { margin: 0 0 0 auto; width: min(420px, 92vw); height: 100dvh; max-height: 100dvh; border-radius: 0; }
  }
  &[open] { @starting-style { opacity: 0; translate: 0 18px; } }
}`);
document.adoptedStyleSheets.push(css);

const tryNode = (id, fn) => { try { return fn() ?? span(); } catch (e) { return div({ role: "alert", style: "color:#dc2626" }, b(`${id}: `), small(e.message)); } };
const mount = (id, v) => typeof v === "function" ? () => tryNode(id, v) : (v ?? span());

const open = ({ title, view, actions = [], sheet = false }) => {
  const d = dialog({ closedby: "any", ...(sheet ? { "data-sheet": "" } : {}) },
    div({ "data-hd": "" }, h3(title || ""), button({ onclick: () => d.close(), "aria-label": "Close" }, "×")),
    mount(title || "dialog", view),
    actions.length ? div({ "data-ft": "" }, actions.map((a) => button({ onclick: async () => { await a.run?.(d); if (a.close !== false) d.close(); } }, a.label))) : null
  );
  document.body.append(d); d.addEventListener("close", () => d.remove()); d.showModal(); return d;
};

export const createUI = (emit) => Object.freeze({
  mount, open, openModal: open, openSheet: (s) => open({ ...s, sheet: true }),
  closeSheet: () => document.querySelector("dialog[data-sheet][open]")?.close(),
  openCommand: () => emit("cmd:open"),
  confirm: ({ title = "Confirm", message, confirmLabel = "Confirm" }) => {
    const { promise, resolve } = Promise.withResolvers();
    let done; const pick = (v) => () => { done = 1; resolve(v); };
    open({ title, view: p(message), actions: [{ label: "Cancel", run: pick(false) }, { label: confirmLabel, run: pick(true) }] })
      .addEventListener("close", () => done || resolve(false));
    return promise;
  }
});

export const mountShell = (registry) => van.add(document.body, () => {
  const s = registry.val.find((f) => typeof f.shell === "function");
  return s ? tryNode(s.id || "shell", () => s.shell(registry.val)) : main({ id: "main-content" }, p({ style: "text-align:center;opacity:.6;margin-top:25dvh" }, "No shell cartridge loaded"));
});
