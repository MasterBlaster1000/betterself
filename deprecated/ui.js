/**
 * @fileoverview Zero-import microkernel presentation cartridge owning base styling,
 * top-layer modal and sheet dialogs with nested trigger focus restoration, sanitized
 * SVG/HTML slots, a deduplicated max-2 toast queue, error-isolated mounting, and shell rendering.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const MAX_ACTIVE_TOASTS = 2;
const MAX_QUEUED_TOASTS = 6;
const DEFAULT_TOAST_MS = 2800;

const CSS_TEXT = `
:root { color-scheme: light dark; --bg: light-dark(#fff, #111318); --bd: color-mix(in srgb, currentColor 14%, transparent); --ac: var(--primary, #2563eb); }
*, *::before, *::after { box-sizing: border-box; }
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
  border: 1px solid var(--bd); border-radius: 14px; background: var(--bg); color: inherit;
  padding: 1rem; width: min(520px, 94vw); max-height: 86dvh; overflow: auto;
  transition: opacity .18s, translate .18s, overlay .18s allow-discrete, display .18s allow-discrete;
  &::backdrop { background: #0006; backdrop-filter: blur(4px); }
  & > [data-hd] {
    display: flex; justify-content: space-between; align-items: center; gap: .5rem; margin-bottom: .75rem;
    & h3 { margin: 0; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    & > button {
      border: 0; background: transparent; color: inherit; cursor: pointer; border-radius: 8px;
      width: 30px; height: 30px; font-size: 1.15rem; line-height: 1;
      &:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
    }
  }
  & > [data-ft] { display: flex; justify-content: flex-end; align-items: center; flex-wrap: wrap; gap: .5rem; margin-top: .9rem; }
  &[data-sheet] {
    margin: auto 0 0; width: 100%; max-width: 100%; border-radius: 18px 18px 0 0; padding-bottom: max(1rem, env(safe-area-inset-bottom));
    @media (min-width: 768px) { margin: 0 0 0 auto; width: min(420px, 92vw); height: 100dvh; max-height: 100dvh; border-radius: 0; }
  }
  &[open] { @starting-style { opacity: 0; translate: 0 18px; } }
}
[data-slot="svg"] {
  display: flex; justify-content: center; align-items: center; margin-block: .35rem;
  & > svg { display: block; max-width: 100%; height: auto; max-height: 56dvh; }
}
[data-slot="html"] { overflow-wrap: anywhere; & img, & svg { max-width: 100%; height: auto; } }
[data-toasts] {
  position: fixed; top: max(12px, env(safe-area-inset-top)); left: 50%; translate: -50% 0; z-index: 90;
  margin: 0; padding: 0; border: 0; background: transparent; overflow: visible;
  display: flex; flex-direction: column; align-items: center; gap: .45rem;
  width: min(400px, calc(100vw - 1.25rem)); pointer-events: none;
}
[data-toast] {
  pointer-events: auto; width: 100%; display: flex; align-items: center; gap: .55rem;
  padding: .55rem .75rem; border-radius: 12px; border: 1px solid var(--bd);
  background: color-mix(in srgb, var(--bg) 88%, transparent); color: inherit;
  backdrop-filter: blur(18px) saturate(1.5); box-shadow: 0 10px 26px color-mix(in srgb, #000 20%, transparent);
  font: 500 .86rem/1.35 system-ui, sans-serif; transition: opacity .16s, translate .16s;
  @starting-style { opacity: 0; translate: 0 -10px; }
  &[data-type="error"] { border-color: color-mix(in srgb, #dc2626 48%, var(--bd)); }
  &[data-type="ok"], &[data-type="success"] { border-color: color-mix(in srgb, #16a34a 45%, var(--bd)); }
  &[data-type="warn"] { border-color: color-mix(in srgb, #d97706 48%, var(--bd)); }
  & > [data-msg] { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  & > [data-count] {
    font-size: .74rem; padding: .12rem .4rem; border-radius: 999px;
    background: color-mix(in srgb, currentColor 12%, transparent); flex: none;
  }
  & > button {
    border: 0; background: transparent; color: inherit; cursor: pointer; border-radius: 6px;
    padding: .2rem .4rem; font: 600 .8rem/1 inherit; opacity: .75; flex: none;
    &:hover { opacity: 1; background: color-mix(in srgb, currentColor 10%, transparent); }
  }
}`;

const css = new CSSStyleSheet();
css.replaceSync(CSS_TEXT);

const adoptStyles = () => {
  if (!document.adoptedStyleSheets.includes(css)) {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
  }
};

const removeStyles = () => {
  if (document.adoptedStyleSheets.includes(css)) {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== css);
  }
};

const DROP_SUBTREE_TAGS = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed", "applet",
  "base", "meta", "link", "noscript", "template", "portal", "form", "input",
  "textarea", "select", "option", "button", "foreignobject", "animate",
  "animatetransform", "animatemotion", "set", "mpath", "handler", "listener",
  "feimage", "audio", "video", "canvas", "head"
]);

const ALLOWED_HTML_TAGS = new Set([
  "a", "abbr", "article", "aside", "b", "blockquote", "br", "caption", "code",
  "dd", "details", "div", "dl", "dt", "em", "figcaption", "figure", "footer",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "i", "img", "kbd", "li",
  "mark", "nav", "ol", "p", "picture", "pre", "s", "samp", "section", "small",
  "source", "span", "strong", "sub", "summary", "sup", "table", "tbody", "td",
  "tfoot", "th", "thead", "time", "tr", "u", "ul"
]);

const ALLOWED_SVG_TAGS = new Set([
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "defs", "symbol", "use", "clippath", "mask", "pattern",
  "lineargradient", "radialgradient", "stop", "title", "desc", "image", "marker"
]);

const ALLOWED_HTML_ATTRS = new Set([
  "class", "id", "title", "role", "tabindex", "dir", "lang", "hidden", "open",
  "colspan", "rowspan", "scope", "headers", "datetime", "alt", "width", "height",
  "loading", "decoding", "href", "target", "rel", "src", "style"
]);

const ALLOWED_SVG_ATTRS = new Set([
  "xmlns", "xmlns:xlink", "version", "viewbox", "preserveaspectratio", "width",
  "height", "x", "y", "dx", "dy", "cx", "cy", "r", "rx", "ry", "x1", "y1", "x2",
  "y2", "d", "points", "transform", "gradientunits", "gradienttransform",
  "patternunits", "patterncontentunits", "patterntransform", "clippathunits",
  "maskunits", "maskcontentunits", "markerunits", "markerwidth", "markerheight",
  "refx", "refy", "orient", "spreadmethod", "offset", "stop-color", "stop-opacity",
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-linecap",
  "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset",
  "stroke-opacity", "opacity", "color", "display", "visibility", "overflow",
  "vector-effect", "shape-rendering", "text-anchor", "dominant-baseline",
  "alignment-baseline", "font-family", "font-size", "font-weight", "letter-spacing",
  "clip-path", "clip-rule", "mask", "marker-start", "marker-mid", "marker-end",
  "href", "xlink:href", "id", "class", "style", "role", "focusable"
]);

const RESERVED_DATA_ATTRS = new Set([
  "data-hd", "data-ft", "data-sheet", "data-toasts", "data-toast", "data-msg", "data-count"
]);

const SVG_URL_PAINT_ATTRS = new Set([
  "fill", "stroke", "clip-path", "mask", "marker-start", "marker-mid", "marker-end"
]);

const CLOBBER_IDS = new Set([
  "document", "window", "location", "top", "parent", "frames", "self",
  "name", "body", "head", "cookie", "domain", "forms", "scripts", "activeElement"
]);

const SAFE_ID_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const LOCAL_FRAG_RE = /^#[A-Za-z0-9_.-]+$/;
const LOCAL_URL_FUNC_RE = /^url\(\s*['"]?#[A-Za-z0-9_.-]+['"]?\s*\)$/i;
const SAFE_DATA_IMG_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const UNSAFE_STYLE_RE = /url\s*\(|expression\s*\(|@import|javascript:|vbscript:|behavior\s*:|-moz-binding|position\s*:\s*(?:fixed|sticky)/i;

const cleanUrlToken = (raw) => String(raw || "").replace(/[\u0000-\u0020\u007f]+/g, "");

const isSafeHref = (raw) => {
  const v = cleanUrlToken(raw);
  if (!v) return false;
  if (v.startsWith("#") || v.startsWith("/") || v.startsWith("./") || v.startsWith("../") || v.startsWith("?")) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(v)) {
    return /^(?:https?:|mailto:|tel:)/i.test(v);
  }
  return true;
};

const isSafeMediaSrc = (raw) => {
  const v = cleanUrlToken(raw);
  if (!v) return false;
  if (SAFE_DATA_IMG_RE.test(v)) return true;
  if (v.startsWith("/") || v.startsWith("./") || v.startsWith("../")) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(v)) {
    return /^(?:https?:|blob:)/i.test(v);
  }
  return true;
};

const isSafeStyle = (raw) => {
  const stripped = String(raw || "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\\/g, "");
  return !UNSAFE_STYLE_RE.test(stripped);
};

const sanitizeElementAttrs = (el, isSvg) => {
  const tag = (el.localName || el.tagName || "").toLowerCase();
  const allowed = isSvg ? ALLOWED_SVG_ATTRS : ALLOWED_HTML_ATTRS;

  for (const attr of [...el.attributes]) {
    const name = attr.name;
    const lower = name.toLowerCase();
    const val = attr.value;

    if (lower.startsWith("on") || RESERVED_DATA_ATTRS.has(lower)) {
      el.removeAttribute(name);
      continue;
    }

    const isAriaOrData = lower.startsWith("aria-") || (!isSvg && lower.startsWith("data-"));
    if (!allowed.has(lower) && !isAriaOrData) {
      el.removeAttribute(name);
      continue;
    }

    if (lower === "id") {
      if (!SAFE_ID_RE.test(val) || CLOBBER_IDS.has(val)) el.removeAttribute(name);
      continue;
    }

    if (lower === "tabindex") {
      const n = Number.parseInt(val, 10);
      if (!Number.isFinite(n) || n > 0) el.setAttribute(name, "0");
      continue;
    }

    if (lower === "style") {
      if (!isSafeStyle(val)) el.removeAttribute(name);
      continue;
    }

    if (lower === "href" || lower === "xlink:href") {
      if (isSvg) {
        const ok = tag === "image" ? isSafeMediaSrc(val) : LOCAL_FRAG_RE.test(cleanUrlToken(val));
        if (!ok) el.removeAttribute(name);
      } else if (tag !== "a" || !isSafeHref(val)) {
        el.removeAttribute(name);
      }
      continue;
    }

    if (lower === "src") {
      if (!isSafeMediaSrc(val)) el.removeAttribute(name);
      continue;
    }

    if (isSvg && SVG_URL_PAINT_ATTRS.has(lower)) {
      const stripped = val.replace(/\/\*[\s\S]*?\*\//g, "").trim();
      if (/url\s*\(/i.test(stripped) && !LOCAL_URL_FUNC_RE.test(stripped)) {
        el.removeAttribute(name);
      }
    }
  }

  if (!isSvg && tag === "a" && el.getAttribute("target") === "_blank") {
    el.setAttribute("rel", "noopener noreferrer");
  }
};

const sanitizeParsedTree = (root) => {
  for (const child of [...root.childNodes]) {
    if (child.nodeType === 8) {
      child.remove();
      continue;
    }
    if (child.nodeType === 3) continue;
    if (child.nodeType !== 1) {
      child.remove();
      continue;
    }

    const tag = (child.localName || child.tagName || "").toLowerCase();
    const isSvg = child.namespaceURI === SVG_NS;

    if (DROP_SUBTREE_TAGS.has(tag)) {
      child.remove();
      continue;
    }

    if (isSvg) {
      if (!ALLOWED_SVG_TAGS.has(tag)) {
        child.remove();
        continue;
      }
      sanitizeElementAttrs(child, true);
      sanitizeParsedTree(child);
      continue;
    }

    if (!ALLOWED_HTML_TAGS.has(tag)) {
      sanitizeParsedTree(child);
      child.replaceWith(...child.childNodes);
      continue;
    }

    sanitizeElementAttrs(child, false);
    sanitizeParsedTree(child);
  }
};

const scrubLiveTree = (node) => {
  if (!node || typeof node !== "object") return node;
  const check = (el) => {
    if (el.nodeType !== 1) return;
    const tag = (el.localName || el.tagName || "").toLowerCase();
    const isSvg = el.namespaceURI === SVG_NS;
    if (tag === "script" || tag === "iframe" || tag === "object" || tag === "embed" || tag === "foreignobject" || tag === "animate" || tag === "set") {
      el.remove();
      return;
    }
    for (const attr of [...el.attributes]) {
      const lower = attr.name.toLowerCase();
      if (lower.startsWith("on") || lower === "srcdoc" || lower === "formaction") {
        el.removeAttribute(attr.name);
      } else if ((lower === "href" || lower === "xlink:href") && !isSvg && !isSafeHref(attr.value)) {
        el.removeAttribute(attr.name);
      } else if ((lower === "href" || lower === "xlink:href") && isSvg && !(tag === "image" ? isSafeMediaSrc(attr.value) : LOCAL_FRAG_RE.test(cleanUrlToken(attr.value)))) {
        el.removeAttribute(attr.name);
      } else if (lower === "src" && !isSafeMediaSrc(attr.value)) {
        el.removeAttribute(attr.name);
      } else if (lower === "style" && !isSafeStyle(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
    for (const c of [...el.children]) check(c);
  };
  if (node.nodeType === 1) check(node);
  else if (node.nodeType === 11) {
    for (const c of [...node.children]) check(c);
  }
  return node;
};

const sanitizeMarkup = (markup, mode = "html") => {
  const frag = document.createDocumentFragment();
  if (markup == null) return frag;

  if (markup instanceof Node) {
    const clone = markup.cloneNode(true);
    if (clone.nodeType === 1) {
      const holder = document.createElement("div");
      holder.append(clone);
      sanitizeParsedTree(holder);
      const nodes = mode === "svg" ? [...holder.querySelectorAll("svg")].filter((s) => !s.parentElement?.closest("svg")) : [...holder.childNodes];
      frag.append(...nodes);
    } else if (clone.nodeType === 11) {
      sanitizeParsedTree(clone);
      frag.append(...(mode === "svg" ? [...clone.querySelectorAll("svg")] : [...clone.childNodes]));
    }
    return frag;
  }

  const raw = String(markup).trim();
  if (!raw) return frag;

  const doc = new DOMParser().parseFromString(raw, "text/html");
  sanitizeParsedTree(doc.body);

  if (mode === "svg") {
    for (const svgEl of doc.body.children) {
      if ((svgEl.localName || svgEl.tagName || "").toLowerCase() === "svg") {
        frag.append(document.importNode(svgEl, true));
      }
    }
    if (!frag.childNodes.length) {
      const nestedSvg = doc.body.querySelector("svg");
      if (nestedSvg) frag.append(document.importNode(nestedSvg, true));
    }
    return frag;
  }

  for (const child of [...doc.body.childNodes]) {
    frag.append(document.importNode(child, true));
  }
  return frag;
};

const isSvgMarkupString = (v) => {
  if (typeof v !== "string") return false;
  const stripped = v.trim().replace(/^(?:<\?xml[\s\S]*?\?>\s*|<!doctype\s+svg[\s\S]*?>\s*|<!--[\s\S]*?-->\s*)+/i, "");
  return /^<svg[\s>]/i.test(stripped) && /<\/svg>\s*$/i.test(stripped);
};

const makeFallbackDom = () => {
  const add = (dom, ...children) => {
    for (const c of children.flat(Infinity)) {
      if (c == null || typeof c === "boolean") continue;
      const resolved = typeof c === "function" ? c() : c;
      if (resolved == null || typeof resolved === "boolean") continue;
      dom.append(resolved instanceof Node ? resolved : String(resolved));
    }
    return dom;
  };
  const makeTag = (ns) => new Proxy({}, {
    get: (_, name) => (...args) => {
      const el = ns ? document.createElementNS(ns, name) : document.createElement(name);
      const first = args[0];
      const hasProps = first && typeof first === "object" && !(first instanceof Node) && !Array.isArray(first);
      const children = hasProps ? args.slice(1) : args;
      if (hasProps) {
        for (const [k, rawVal] of Object.entries(first)) {
          const val = typeof rawVal === "function" && !k.startsWith("on") ? rawVal() : rawVal;
          if (val == null || val === false) continue;
          if (k.startsWith("on") && typeof val === "function") el.addEventListener(k.slice(2).toLowerCase(), val);
          else if (val === true) el.setAttribute(k, "");
          else el.setAttribute(k, String(val));
        }
      }
      return add(el, ...children);
    }
  });
  const tags = new Proxy(makeTag(), { apply: (_, __, [ns]) => makeTag(ns) });
  return { van: { add, tags }, tags };
};

const resolveVan = (vanRef, tagsRef) => {
  const v = vanRef || globalThis.van;
  if (v && (tagsRef || v.tags)) return { van: v, tags: tagsRef || v.tags };
  return makeFallbackDom();
};

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])"
].join(",");

const isUsableFocusTarget = (el, scopeDialog = null) => {
  if (!el || typeof el.focus !== "function") return false;
  if (el === document.body || el === document.documentElement) return false;
  if (!el.isConnected || el.disabled) return false;
  if (el.closest("[hidden], [inert], dialog:not([open])")) return false;
  if (scopeDialog && !scopeDialog.contains(el)) return false;
  return true;
};

const focusWithinDialog = (dlg) => {
  if (!dlg || !dlg.isConnected || !dlg.open) return;
  const target = dlg.querySelector(FOCUSABLE_SELECTOR);
  if (isUsableFocusTarget(target, dlg)) {
    target.focus({ preventScroll: true });
    return;
  }
  if (!dlg.hasAttribute("tabindex")) dlg.setAttribute("tabindex", "-1");
  dlg.focus({ preventScroll: true });
};

const normalizeToastInput = (input, opts) => {
  const base = input && typeof input === "object" && !(input instanceof Node)
    ? { ...input, ...(opts && typeof opts === "object" ? opts : {}) }
    : {
        message: input,
        ...(typeof opts === "string" ? { type: opts } : typeof opts === "number" ? { duration: opts } : opts || {})
      };

  const rawMsg = base.message ?? base.msg ?? base.text ?? base.title ?? "";
  const message = String(rawMsg ?? "").trim();
  if (!message) return null;

  const type = String(base.type ?? base.kind ?? base.level ?? "info").toLowerCase();
  const rawDur = Number(base.duration ?? base.timeout ?? DEFAULT_TOAST_MS);
  const duration = Number.isFinite(rawDur) && rawDur > 0
    ? Math.min(Math.max(rawDur, 900), 12000)
    : DEFAULT_TOAST_MS;
  const dedupKey = String(base.key ?? base.tag ?? base.id ?? `${type}:${message.toLowerCase()}`);
  const action = base.action && typeof base.action.label === "string" && typeof base.action.run === "function"
    ? base.action
    : null;

  return { message, type, duration, key: dedupKey, action };
};

const createToastController = (tags) => {
  const { div, span, button } = tags;
  const active = [];
  const queue = [];
  let host = null;
  let disposed = false;

  const ensureHost = () => {
    if (host && host.isConnected) return host;
    host = div({
      "data-toasts": "",
      popover: "manual",
      role: "region",
      "aria-label": "Notifications",
      "aria-live": "polite",
      "aria-atomic": "false"
    });
    document.body.append(host);
    return host;
  };

  const syncPopoverTopLayer = () => {
    if (!host || !host.isConnected) return;
    try {
      if (active.length) {
        if (host.matches?.(":popover-open")) host.hidePopover?.();
        host.showPopover?.();
      } else if (host.matches?.(":popover-open")) {
        host.hidePopover?.();
      }
    } catch {
      /* Fallback to fixed z-index positioning when Popover API is unavailable */
    }
  };

  const scheduleDismiss = (entry) => {
    clearTimeout(entry.timer);
    if (entry.paused || disposed) return;
    entry.timer = setTimeout(() => dismissEntry(entry), entry.duration);
  };

  const updateActiveEntry = (entry, item) => {
    entry.count += 1;
    entry.message = item.message;
    entry.type = item.type;
    entry.duration = item.duration;
    entry.el.setAttribute("data-type", item.type);
    entry.msgEl.textContent = item.message;
    entry.countEl.textContent = `×${entry.count}`;
    entry.countEl.hidden = entry.count <= 1;
    scheduleDismiss(entry);
    syncPopoverTopLayer();
  };

  const pumpQueue = () => {
    if (disposed) return;
    while (active.length < MAX_ACTIVE_TOASTS && queue.length > 0) {
      mountToast(queue.shift());
    }
    if (!active.length && host) syncPopoverTopLayer();
  };

  const dismissEntry = (entry) => {
    clearTimeout(entry.timer);
    const idx = active.indexOf(entry);
    if (idx !== -1) active.splice(idx, 1);
    entry.el.remove();
    pumpQueue();
  };

  const mountToast = (item) => {
    const container = ensureHost();
    const msgEl = span({ "data-msg": "" }, item.message);
    const countEl = span({ "data-count": "", ...(item.count > 1 ? {} : { hidden: true }) }, `×${item.count}`);

    const entry = {
      key: item.key,
      message: item.message,
      type: item.type,
      duration: item.duration,
      count: item.count,
      paused: false,
      timer: null,
      el: null,
      msgEl,
      countEl
    };

    const actionBtn = item.action
      ? button({
          type: "button",
          onclick: async () => {
            try { await item.action.run(); } finally { dismissEntry(entry); }
          }
        }, item.action.label)
      : null;

    const closeBtn = button({
      type: "button",
      "aria-label": "Dismiss notification",
      onclick: () => dismissEntry(entry)
    }, "×");

    entry.el = div(
      {
        "data-toast": "",
        "data-type": item.type,
        role: item.type === "error" ? "alert" : "status",
        onpointerenter: () => { entry.paused = true; clearTimeout(entry.timer); },
        onpointerleave: () => { entry.paused = false; scheduleDismiss(entry); },
        onfocusin: () => { entry.paused = true; clearTimeout(entry.timer); },
        onfocusout: () => { entry.paused = false; scheduleDismiss(entry); }
      },
      msgEl,
      countEl,
      actionBtn,
      closeBtn
    );

    active.push(entry);
    container.append(entry.el);
    syncPopoverTopLayer();
    scheduleDismiss(entry);
  };

  const notify = (input, opts) => {
    if (disposed) return false;
    const item = normalizeToastInput(input, opts);
    if (!item) return false;

    const liveMatch = active.find((a) => a.key === item.key);
    if (liveMatch) {
      updateActiveEntry(liveMatch, item);
      return true;
    }

    const queuedMatch = queue.find((q) => q.key === item.key);
    if (queuedMatch) {
      queuedMatch.count += 1;
      queuedMatch.message = item.message;
      queuedMatch.type = item.type;
      queuedMatch.duration = item.duration;
      if (item.action) queuedMatch.action = item.action;
      return true;
    }

    const entry = { ...item, count: 1 };
    if (active.length < MAX_ACTIVE_TOASTS) {
      mountToast(entry);
    } else {
      if (queue.length >= MAX_QUEUED_TOASTS) queue.shift();
      queue.push(entry);
    }
    return true;
  };

  const liftAboveDialogs = () => {
    if (active.length) syncPopoverTopLayer();
  };

  const clear = () => {
    queue.length = 0;
    for (const entry of active.splice(0)) {
      clearTimeout(entry.timer);
      entry.el.remove();
    }
    syncPopoverTopLayer();
  };

  const dispose = () => {
    disposed = true;
    clear();
    host?.remove();
    host = null;
  };

  return { notify, clear, liftAboveDialogs, dispose };
};

const buildUILayer = (emit = () => {}, env = {}) => {
  adoptStyles();
  const { van, tags } = resolveVan(env.van, env.tags);
  const { div, dialog, button, span, b, small, p, h3 } = tags;
  const toaster = env.toaster || createToastController(tags);
  const dialogStack = [];
  let tearingDown = false;

  const renderSlotMarkup = (markup, mode = "html", props = {}) => {
    const { class: cls, style, ...rest } = props && typeof props === "object" ? props : {};
    const safeProps = {};
    if (cls) safeProps.class = cls;
    if (style && isSafeStyle(style)) safeProps.style = style;
    for (const [k, v] of Object.entries(rest)) {
      if ((k.startsWith("aria-") || k === "role" || k === "title") && v != null) safeProps[k] = String(v);
    }
    const build = (raw) => {
      const box = div({ "data-slot": mode, ...safeProps });
      box.append(sanitizeMarkup(raw, mode));
      return box;
    };
    return typeof markup === "function" ? () => tryNode(`${mode}-slot`, () => build(markup())) : build(markup);
  };

  const svg = (markup, props) => renderSlotMarkup(markup, "svg", props);
  const html = (markup, props) => renderSlotMarkup(markup, "html", props);

  const normalizeViewNode = (id, val) => {
    if (val == null || val === false) return span();
    if (val instanceof Node) return scrubLiveTree(val);
    if (typeof val === "string") {
      return isSvgMarkupString(val) ? renderSlotMarkup(val, "svg") : val;
    }
    if (Array.isArray(val)) {
      return div(...val.map((item, i) => mount(`${id}[${i}]`, item)));
    }
    if (typeof val === "object" && ("svg" in val || "html" in val || "view" in val)) {
      return div(
        val.svg != null ? svg(val.svg) : null,
        val.html != null ? html(val.html) : null,
        val.view != null ? mount(id, val.view) : null
      );
    }
    return String(val);
  };

  const tryNode = (id, fn) => {
    try {
      return normalizeViewNode(id, fn());
    } catch (e) {
      return div({ role: "alert", style: "color:#dc2626" }, b(`${id}: `), small(e?.message || String(e)));
    }
  };

  const mount = (id, v) => (typeof v === "function" ? () => tryNode(id, v) : tryNode(id, () => v));

  const handleDialogClose = (entry) => {
    const idx = dialogStack.indexOf(entry);
    const hasInnerOpen = idx !== -1 && idx < dialogStack.length - 1;
    if (idx !== -1) dialogStack.splice(idx, 1);

    if (hasInnerOpen) {
      for (const upper of dialogStack.slice(idx)) {
        if (!upper.trigger || entry.el.contains(upper.trigger)) {
          upper.fallbackTrigger = entry.trigger || entry.fallbackTrigger || upper.fallbackTrigger;
        }
      }
      entry.el.remove();
      return;
    }

    entry.el.remove();
    if (tearingDown) return;

    const parentEntry = dialogStack.at(-1) || null;
    if (parentEntry && parentEntry.el.open) {
      if (isUsableFocusTarget(entry.trigger, parentEntry.el)) {
        entry.trigger.focus({ preventScroll: true });
      } else {
        focusWithinDialog(parentEntry.el);
      }
      return;
    }

    const candidates = [entry.trigger, entry.fallbackTrigger];
    for (const candidate of candidates) {
      if (isUsableFocusTarget(candidate)) {
        candidate.focus({ preventScroll: true });
        break;
      }
    }
  };

  const open = (opts = {}) => {
    const {
      title = "",
      view,
      svg: svgSlot,
      html: htmlSlot,
      header,
      footer,
      slots,
      actions = [],
      sheet = false,
      trigger: explicitTrigger
    } = opts;

    const label = title || (sheet ? "sheet" : "dialog");
    const activeBeforeOpen = explicitTrigger instanceof HTMLElement
      ? explicitTrigger
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const parentTop = dialogStack.at(-1) || null;
    const inheritedFallback = parentTop ? (parentTop.trigger || parentTop.fallbackTrigger || null) : null;

    const hdSlot = header ?? slots?.header;
    const svgContent = svgSlot ?? slots?.svg;
    const htmlContent = htmlSlot ?? slots?.html;
    const bodyContent = view ?? slots?.body ?? slots?.view;
    const ftSlot = footer ?? slots?.footer;

    let d;
    const renderAction = (a) => {
      let busy = false;
      return button({
        type: "button",
        onclick: async () => {
          if (busy) return;
          busy = true;
          try {
            await a.run?.(d);
            if (a.close !== false && d.open) d.close();
          } catch (e) {
            toaster.notify(e?.message || "Action failed", "error");
          } finally {
            busy = false;
          }
        }
      }, a.label);
    };

    d = dialog(
      { closedby: "any", ...(sheet ? { "data-sheet": "" } : {}) },
      div(
        { "data-hd": "" },
        h3(title || ""),
        hdSlot != null ? mount(`${label}:header`, hdSlot) : null,
        button({ type: "button", onclick: () => d.close(), "aria-label": "Close" }, "×")
      ),
      svgContent != null ? tryNode(`${label}:svg`, () => svg(svgContent)) : null,
      htmlContent != null ? tryNode(`${label}:html`, () => html(htmlContent)) : null,
      bodyContent != null ? mount(label, bodyContent) : null,
      ftSlot != null || actions.length
        ? div(
            { "data-ft": "" },
            ftSlot != null ? mount(`${label}:footer`, ftSlot) : null,
            ...actions.map(renderAction)
          )
        : null
    );

    const entry = {
      el: d,
      sheet: Boolean(sheet),
      trigger: activeBeforeOpen,
      fallbackTrigger: inheritedFallback
    };

    dialogStack.push(entry);
    document.body.append(d);
    d.addEventListener("close", () => handleDialogClose(entry), { once: true });
    d.showModal();
    toaster.liftAboveDialogs();
    return d;
  };

  const closeSheet = () => {
    const topManagedSheet = [...dialogStack].reverse().find((e) => e.sheet && e.el.open);
    if (topManagedSheet) {
      topManagedSheet.el.close();
      return;
    }
    const openSheets = document.querySelectorAll("dialog[data-sheet][open]");
    openSheets[openSheets.length - 1]?.close();
  };

  const closeAll = () => {
    for (const entry of [...dialogStack].reverse()) {
      if (entry.el.open) entry.el.close();
      else entry.el.remove();
    }
    dialogStack.length = 0;
  };

  const api = Object.freeze({
    mount,
    open,
    openModal: (m) => open({ ...m, sheet: false }),
    openSheet: (s) => open({ ...s, sheet: true }),
    closeSheet,
    closeAll,
    openCommand: () => emit("cmd:open"),
    toast: toaster.notify,
    svg,
    html,
    sanitize: sanitizeMarkup,
    confirm: ({ title = "Confirm", message, svg: confirmSvg, html: confirmHtml, confirmLabel = "Confirm", trigger } = {}) =>
      new Promise((resolve) => {
        let done = false;
        const pick = (v) => () => {
          done = true;
          resolve(v);
        };
        open({
          title,
          trigger,
          svg: confirmSvg,
          html: confirmHtml,
          view: message != null ? p(message) : null,
          actions: [
            { label: "Cancel", run: pick(false) },
            { label: confirmLabel, run: pick(true) }
          ]
        }).addEventListener("close", () => {
          if (!done) resolve(false);
        }, { once: true });
      })
  });

  const dispose = () => {
    tearingDown = true;
    closeAll();
    if (!env.toaster) toaster.dispose();
  };

  return { api, toaster, tryNode, van, tags, dispose };
};

export const createUI = (emit, env) => buildUILayer(emit, env).api;

export const mountShell = (registry, env = {}) => {
  const { van, tags } = resolveVan(env.van, env.tags);
  const { main, p, div, b, small, span } = tags;
  const safeCall = (id, fn) => {
    try {
      return fn() ?? span();
    } catch (e) {
      return div({ role: "alert", style: "color:#dc2626" }, b(`${id}: `), small(e?.message || String(e)));
    }
  };
  return van.add(document.body, () => {
    const list = registry?.val || [];
    const s = list.find((f) => f && f.id !== "ui" && typeof f.shell === "function");
    return s
      ? safeCall(s.id || "shell", () => s.shell(list))
      : main({ id: "main-content" }, p({ style: "text-align:center;opacity:.6;margin-top:25dvh" }, "No shell cartridge loaded"));
  });
};

export default (ctx = {}) => {
  const { van, tags, emit = () => {}, on, registry } = ctx;
  const resolved = resolveVan(van, tags);
  const toaster = createToastController(resolved.tags);
  const layer = buildUILayer(emit, { van: resolved.van, tags: resolved.tags, toaster });
  const offs = [];

  if (typeof on === "function") {
    const sub = (ev, fn) => {
      const off = on(ev, fn);
      if (typeof off === "function") offs.push(off);
    };
    sub("toast", (payload, opts) => toaster.notify(payload, opts));
    sub("ui:modal", (opts) => layer.api.openModal(opts));
    sub("ui:sheet", (opts) => layer.api.openSheet(opts));
    sub("ui:close-sheet", () => layer.api.closeSheet());
  }

  const prevUI = ctx.ui;
  const prevToast = ctx.toast;
  let patchedCtxUI = false;
  let patchedCtxToast = false;
  const patchedUIMethods = [];

  if (ctx && typeof ctx === "object" && !Object.isFrozen(ctx)) {
    const uiDesc = Object.getOwnPropertyDescriptor(ctx, "ui");
    if (!uiDesc || uiDesc.writable || uiDesc.set) {
      ctx.ui = layer.api;
      patchedCtxUI = true;
    }
    const toastDesc = Object.getOwnPropertyDescriptor(ctx, "toast");
    if (!toastDesc || toastDesc.writable || toastDesc.set) {
      ctx.toast = toaster.notify;
      patchedCtxToast = true;
    }
  }

  if (prevUI && typeof prevUI === "object" && !Object.isFrozen(prevUI)) {
    for (const [k, fn] of Object.entries(layer.api)) {
      const d = Object.getOwnPropertyDescriptor(prevUI, k);
      if (!d || d.writable || d.set) {
        patchedUIMethods.push([k, prevUI[k], Object.prototype.hasOwnProperty.call(prevUI, k)]);
        prevUI[k] = fn;
      }
    }
  }

  return {
    id: "ui",
    ui: layer.api,
    toast: toaster.notify,
    mountShell: (reg = registry) => mountShell(reg, { van: resolved.van, tags: resolved.tags }),
    dispose() {
      while (offs.length) {
        try { offs.pop()(); } catch { /* ignore listener cleanup errors */ }
      }
      for (const [k, oldVal, hadOwn] of patchedUIMethods) {
        if (hadOwn) prevUI[k] = oldVal;
        else delete prevUI[k];
      }
      if (patchedCtxUI) ctx.ui = prevUI;
      if (patchedCtxToast) ctx.toast = prevToast;
      layer.dispose();
      toaster.dispose();
      removeStyles();
    }
  };
};
