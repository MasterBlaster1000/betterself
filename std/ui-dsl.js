/**
 * @fileoverview Pure declarative UI hyperscript renderer, SVG sanitizer, and sheet/toast builders.
 * Main responsibility: Render packs/ui-facets.json descriptors into DOM nodes via injected document,
 * sanitize untrusted SVG strings (QR/charts) via DOMParser, and construct toast/sheet payloads.
 * Side effects: None (mutates only caller-owned nodes created via injected doc factory).
 * Architectural context: Layer-2 std module consumed by core/kernel.js, cart/vault.js, opt/edge.js.
 * Dependencies: None (doc and Parser passed by caller).
 */
const BAD_TAG = /^(script|foreignobject|iframe|object|embed|style)$/i;
const BAD_URI = /^\s*(javascript|vbscript|data:(?!image\/(png|webp)))/i;

export const el = (doc, tag, props = null, ...kids) => {
  const n = doc.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') n.className = v;
    else if (k === 'value' || k === 'checked') n[k] = v;
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false)
    n.append(typeof c === 'object' ? c : doc.createTextNode(String(c)));
  return n;
};

export const renderSpec = (doc, spec, data = {}, on = {}) => {
  const frag = doc.createDocumentFragment();
  for (const f of spec || []) {
    if (f.when && !data[f.when]) continue;
    const val = f.key ? data[f.key] : f.val;
    if (f.type === 'toggle') {
      const inp = el(doc, 'input', { type: 'checkbox', checked: !!val, onChange: (e) => on[f.act]?.(e.target.checked, f.key) });
      frag.append(el(doc, 'label', { class: 'row' }, inp, el(doc, 'span', null, f.label)));
    } else if (f.type === 'btn') {
      frag.append(el(doc, 'button', { class: f.cls || 'btn', onClick: () => on[f.act]?.(f.arg) }, f.label));
    } else if (f.type === 'field') {
      const inp = el(doc, 'input', { type: f.in || 'text', value: val ?? '', placeholder: f.ph || '', onChange: (e) => on[f.act]?.(e.target.value, f.key) });
      frag.append(el(doc, 'label', { class: 'fld' }, el(doc, 'span', null, f.label), inp));
    } else if (f.type === 'bar') {
      frag.append(el(doc, 'div', { class: 'bar' }, el(doc, 'span', null, `${f.label}: ${Math.round(val || 0)}%`),
        el(doc, 'progress', { max: '100', value: String(val || 0) })));
    } else if (f.type === 'group') {
      frag.append(el(doc, 'details', { open: !!f.open }, el(doc, 'summary', null, f.label), renderSpec(doc, f.items, data, on)));
    } else {
      frag.append(el(doc, 'p', { class: f.cls || 'txt' }, f.label ?? String(val ?? '')));
    }
  }
  return frag;
};

export const slotSvg = (doc, Parser, svgStr) => {
  const parsed = new Parser().parseFromString(String(svgStr || ''), 'image/svg+xml');
  const root = parsed.documentElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg') return null;
  const walk = (node) => {
    for (const c of [...node.children]) {
      if (BAD_TAG.test(c.nodeName)) { c.remove(); continue; }
      for (const a of [...c.attributes])
        if (/^on/i.test(a.name) || (/(href|src)$/i.test(a.name) && BAD_URI.test(a.value))) c.removeAttribute(a.name);
      walk(c);
    }
  };
  walk(root);
  return doc.importNode(root, true);
};

export const toastSpec = (msg, undoAct = null, ms = 4000) => ({ msg, undoAct, ms });
export const sheetSpec = (id, title, body, actions = []) => ({ id, title, body, actions });
