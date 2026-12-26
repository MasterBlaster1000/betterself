/**
 * @fileoverview Barbell plate stack and warm-up ramp calculator supporting custom bar weights and plate inventories.
 * Runs entirely in memory with no SQLite writes, reading state.strUnit and auto-syncing target loads from incoming str:set events.
 * Omits any top-level dock navigation entry and exposes a one-tap barbell icon row action for active set rows in strength-log.js.
 * Following the air-gapped cartridge architecture, it adds generated warm-up sets to the active workout solely by emitting str:add events.
 */
export default ({ van, tags, state, emit, on, toast }) => {
  const { div, section, input, select, option, button, span, small, strong } = tags;
  const S = van.state;
  const R = (v, n) => (n > 0 ? Math.max(0, Math.round(v / n) * n) : v);
  const fmt = (n) => Math.round(n * 100) / 100;
  const valOf = (v) => (typeof v === 'function' ? v() : (v && typeof v === 'object' && 'val' in v ? v.val : v));

  const svgNS = 'http://www.w3.org/2000/svg';
  const svgTags = typeof van?.tags === 'function'
    ? van.tags(svgNS)
    : (typeof tags === 'function'
      ? tags(svgNS)
      : (typeof van?.tagsNS === 'function' ? van.tagsNS(svgNS) : null));
  const mkSvg = (tag, attrs, ...children) => {
    if (svgTags) return svgTags[tag](attrs, ...children);
    if (typeof document === 'undefined') return null;
    const el = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    for (const c of children) if (c) el.appendChild(c);
    return el;
  };

  const u = state?.strUnit || S('kg');
  const bar = S(20);
  const w = S(100);
  const ex = S('c0');
  const exLabel = S('');
  const inv = S([25, 20, 15, 10, 5, 2.5, 1.25]);
  const isOpen = S(false);

  const plates = (tw, b, iv) => {
    let rem = Math.max(0, (tw - b) / 2);
    const list = [];
    for (const p of [...iv].sort((a, c) => c - a)) {
      if (p > 0) {
        while (rem >= p - 1e-4) {
          list.push(p);
          rem -= p;
        }
      }
    }
    return { list, rem: rem < 1e-4 ? 0 : rem };
  };

  const warmups = (tw, b, iv) => {
    const st = (iv.length ? Math.min(...iv) : 1.25) * 2;
    return [
      [b, 10],
      [Math.max(b, R(tw * 0.5, st)), 6],
      [Math.max(b, R(tw * 0.7, st)), 3],
      [Math.max(b, R(tw * 0.85, st)), 1],
    ];
  };

  const emitWarmup = (ww, rr) => emit('str:add', { ex: ex.val, kind: 'WARMUP', w: ww, r: rr });

  const applyTarget = (row) => {
    const d = typeof row === 'function' ? row() : row;
    if (!d) return;
    const nextEx = valOf(d.ex);
    const nextW = valOf(d.w);
    const nextBar = valOf(d.bar);
    const nextName = valOf(d.name ?? d.label);
    if (nextEx != null && nextEx !== '') ex.val = nextEx;
    if (nextName != null) exLabel.val = String(nextName);
    if (nextW != null && nextW !== '' && Number.isFinite(+nextW)) w.val = Math.max(0, +nextW);
    if (nextBar != null && nextBar !== '' && Number.isFinite(+nextBar) && +nextBar >= 0) bar.val = +nextBar;
  };

  const barbellIcon = (size = 16) => mkSvg(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 2,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    },
    mkSvg('line', { x1: 2, y1: 12, x2: 22, y2: 12 }),
    mkSvg('rect', { x: 4, y: 8.5, width: 2, height: 7, rx: 0.5, fill: 'currentColor', stroke: 'none' }),
    mkSvg('rect', { x: 6.8, y: 5.5, width: 2.4, height: 13, rx: 0.75, fill: 'currentColor', stroke: 'none' }),
    mkSvg('rect', { x: 14.8, y: 5.5, width: 2.4, height: 13, rx: 0.75, fill: 'currentColor', stroke: 'none' }),
    mkSvg('rect', { x: 18, y: 8.5, width: 2, height: 7, rx: 0.5, fill: 'currentColor', stroke: 'none' })
  );

  const inputStyle = 'padding:6px 8px;border:1px solid var(--bd,rgba(128,128,128,.35));border-radius:6px;background:transparent;color:inherit;font-size:16px;min-width:0';
  const btnStyle = 'padding:6px 10px;border:1px solid var(--bd,rgba(128,128,128,.35));border-radius:6px;background:transparent;color:inherit;cursor:pointer;touch-action:manipulation';
  const presetBars = [20, 15, 45, 10];

  let overlayEl = null;
  let disposed = false;

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && isOpen.val) closeCalc();
  };

  const view = (opts = {}) => section(
    { style: 'display:flex;flex-direction:column;gap:12px' },
    div(
      { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px' },
      div(
        { style: 'display:flex;align-items:center;gap:6px;min-width:0' },
        barbellIcon(18),
        strong(() => exLabel.val || 'Plate Calculator')
      ),
      opts.showClose
        ? button(
            {
              type: 'button',
              'aria-label': 'Close plate calculator',
              style: `${btnStyle};padding:4px 10px;font-size:16px;line-height:1`,
              onclick: () => closeCalc(),
            },
            '×'
          )
        : null
    ),
    div(
      { style: 'display:grid;grid-template-columns:auto 1fr;gap:8px;align-items:center' },
      small('Target'),
      input({
        type: 'number',
        step: 'any',
        min: 0,
        inputmode: 'decimal',
        value: w,
        style: inputStyle,
        oninput: (e) => {
          const v = +e.target.value;
          w.val = Number.isFinite(v) ? Math.max(0, v) : 0;
        },
      }),
      small('Bar'),
      div(
        { style: 'display:flex;gap:6px;min-width:0' },
        select(
          {
            'aria-label': 'Bar weight preset',
            style: inputStyle,
            onchange: (e) => {
              const v = +e.target.value;
              if (e.target.value !== '' && Number.isFinite(v) && v >= 0) bar.val = v;
            },
          },
          ...presetBars.map((b) => option({ value: String(b), selected: () => b === +bar.val }, b)),
          option({ value: '', selected: () => !presetBars.includes(+bar.val) }, 'Custom')
        ),
        input({
          type: 'number',
          step: 'any',
          min: 0,
          inputmode: 'decimal',
          value: bar,
          style: `${inputStyle};flex:1`,
          oninput: (e) => {
            const v = +e.target.value;
            bar.val = Number.isFinite(v) ? Math.max(0, v) : 0;
          },
        })
      ),
      small('Plates'),
      input({
        value: () => inv.val.join(','),
        style: inputStyle,
        onchange: (e) => {
          const parsed = e.target.value
            .split(',')
            .map((s) => +s.trim())
            .filter((n) => Number.isFinite(n) && n > 0);
          inv.val = [...new Set(parsed)].sort((a, b) => b - a);
        },
      })
    ),
    () => {
      const safeW = Math.max(0, Number.isFinite(+w.val) ? +w.val : 0);
      const safeBar = Math.max(0, Number.isFinite(+bar.val) ? +bar.val : 0);
      const { list: ps, rem } = plates(safeW, safeBar, inv.val);
      const loaded = fmt(safeBar + ps.reduce((sum, p) => sum + p, 0) * 2);
      const wu = warmups(safeW, safeBar, inv.val);
      const un = u.val || 'kg';
      const labels = ['Bar', '50%', '70%', '85%'];
      return div(
        { style: 'display:flex;flex-direction:column;gap:10px' },
        div(
          { style: 'display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap' },
          strong(`Per-Side (Bar ${fmt(safeBar)}${un}):`),
          small(`Loaded ${loaded}${un}${rem > 0 ? ` · ${fmt(rem)}${un}/side short` : ''}`)
        ),
        div(
          { style: 'display:flex;gap:4px;align-items:center;min-height:42px;flex-wrap:wrap' },
          ...(ps.length
            ? ps.map((p) =>
                span(
                  {
                    style: `display:inline-flex;align-items:center;justify-content:center;padding:2px 6px;height:${Math.min(40, 14 + p)}px;border-radius:4px;background:var(--ac,#3b82f6);color:var(--bg,#111);font-weight:600;font-size:12px`,
                  },
                  fmt(p)
                )
              )
            : [small('Empty bar')])
        ),
        strong('Warm-Up Ramp:'),
        div(
          { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
          ...wu.map(([ww, rr], i) =>
            button(
              {
                type: 'button',
                style: `${btnStyle};font-size:12px;padding:4px 8px`,
                title: `Add ${labels[i]} warm-up set`,
                onclick: () => {
                  emitWarmup(ww, rr);
                  toast?.(`Added ${ww}${un}×${rr}`);
                },
              },
              `${labels[i]}: ${fmt(ww)}${un}×${rr}`
            )
          ),
          button(
            {
              type: 'button',
              style: `${btnStyle};background:var(--ac,#3b82f6);color:var(--bg,#111);border-color:transparent;font-weight:600`,
              onclick: () => {
                wu.forEach(([ww, rr]) => emitWarmup(ww, rr));
                toast?.(`Added ${wu.length} warm-ups`);
              },
            },
            '+Warmups'
          )
        )
      );
    }
  );

  const closeCalc = () => {
    isOpen.val = false;
    if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeyDown);
    if (overlayEl) {
      overlayEl.remove();
      overlayEl = null;
    }
  };

  const openCalc = (row = null) => {
    if (disposed) return;
    applyTarget(row);
    if (typeof document === 'undefined' || !document.body) return;
    if (overlayEl && overlayEl.isConnected) {
      isOpen.val = true;
      return;
    }
    overlayEl = div(
      {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'Barbell plate calculator',
        'data-cartridge': 'strength-plates',
        style: 'position:fixed;inset:0;z-index:1000;display:flex;align-items:flex-end;justify-content:center;padding:12px;background:rgba(0,0,0,.55);box-sizing:border-box',
        onclick: (e) => {
          if (e.target === overlayEl) closeCalc();
        },
      },
      div(
        {
          style: 'width:100%;max-width:440px;max-height:85vh;overflow:auto;padding:14px;border-radius:14px;border:1px solid var(--bd,rgba(128,128,128,.35));background:var(--bg,#141416);color:var(--fg,#f4f4f5);box-sizing:border-box',
          onclick: (e) => e.stopPropagation(),
        },
        view({ showClose: true })
      )
    );
    document.body.appendChild(overlayEl);
    isOpen.val = true;
    if (typeof window !== 'undefined') window.addEventListener('keydown', onKeyDown);
  };

  const rowTrigger = (row, opts = {}) => button(
    {
      type: 'button',
      class: opts.class || 'str-plates-btn',
      title: opts.title || 'Plate calculator',
      'aria-label': opts.ariaLabel || 'Open barbell plate calculator',
      'data-cartridge': 'strength-plates',
      style: opts.style || 'display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border:1px solid var(--bd,rgba(128,128,128,.35));border-radius:6px;background:transparent;color:var(--fg,inherit);cursor:pointer;flex:0 0 auto;touch-action:manipulation',
      onclick: (e) => {
        e?.stopPropagation?.();
        openCalc(row);
      },
    },
    barbellIcon(opts.size || 16)
  );

  const rowAction = {
    id: 'strength-plates',
    target: 'strength-log',
    slot: 'set-row',
    label: 'Plates',
    title: 'Plate & Warm-Up Calculator',
    icon: barbellIcon,
    render: rowTrigger,
    open: openCalc,
    close: closeCalc,
  };

  const canAttachState = Boolean(state && typeof state === 'object' && Object.isExtensible(state));
  const hadStateSlot = canAttachState && Object.prototype.hasOwnProperty.call(state, 'strPlates');
  const prevStateSlot = hadStateSlot ? state.strPlates : undefined;
  if (canAttachState) state.strPlates = rowAction;

  const off = [
    on('str:set', (ev) => {
      const d = ev?.detail ?? ev;
      applyTarget(d);
      if (d?.open) openCalc();
    }),
  ];

  const dispose = () => {
    disposed = true;
    closeCalc();
    off.splice(0).forEach((f) => f?.());
    if (canAttachState && state.strPlates === rowAction) {
      if (hadStateSlot) state.strPlates = prevStateSlot;
      else delete state.strPlates;
    }
  };

  return {
    id: 'strength-plates',
    dock: false,
    nav: false,
    placement: 'inline',
    rowAction,
    trigger: rowTrigger,
    open: openCalc,
    close: closeCalc,
    view,
    dispose,
  };
};
