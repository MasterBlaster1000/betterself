/**
 * @fileoverview Barbell plate stack and warm-up ramp calculator supporting custom bar weights and plate inventories.
 * It runs entirely in memory with no SQLite writes, reading state.strUnit and auto-syncing target loads from incoming str:set events.
 * Following the air-gapped cartridge architecture, it adds generated warm-up sets to the active workout solely by emitting str:add events.
 */
export default ({ van, tags, state, emit, on }) => {
  const { div, section, input, select, option, button, span, small, strong } = tags;
  const S = van.state, R = (v, n) => n > 0 ? Math.max(0, Math.round(v / n) * n) : v;
  const u = state?.strUnit || S('kg'), bar = S(20), w = S(100), ex = S('c0');
  const inv = S([25, 20, 15, 10, 5, 2.5, 1.25]);
  const plates = (tw, b, iv) => { let rem = Math.max(0, (tw - b) / 2), o = []; for (const p of [...iv].sort((a, c) => c - a)) if (p > 0) while (rem >= p - 1e-4) { o.push(p); rem -= p; } return o; };
  const warmups = (tw, b, iv) => { const st = (iv.length ? Math.min(...iv) : 1.25) * 2; return [[b, 10], [Math.max(b, R(tw * .5, st)), 6], [Math.max(b, R(tw * .7, st)), 3], [Math.max(b, R(tw * .85, st)), 1]]; };
  const off = [on('str:set', ({ detail: d }) => { if (d?.ex) ex.val = d.ex; if (d?.w) w.val = d.w; })];
  const view = () => section(
    div(
      small('Target'), input({ type: 'number', value: w, oninput: e => w.val = +e.target.value }),
      small('Bar'), select({ onchange: e => bar.val = +e.target.value }, ...[20, 15, 45, 10].map(b => option({ value: b, selected: b === bar.val }, b))),
      input({ type: 'number', value: bar, oninput: e => bar.val = +e.target.value }),
      small('Plates'), input({ value: () => inv.val.join(','), onchange: e => inv.val = e.target.value.split(',').map(Number).filter(n => n > 0) })
    ),
    () => {
      const ps = plates(w.val, bar.val, inv.val), wu = warmups(w.val, bar.val, inv.val), un = u.val || 'kg';
      return div(
        strong(`Per-Side (Bar ${bar.val}${un}): `),
        div({ style: 'display:flex;gap:3px;align-items:center;min-height:40px' }, ...(ps.length ? ps.map(p => span({ style: `padding:2px 4px;height:${Math.min(40, 14 + p)}px;background:var(--ac);color:var(--bg)` }, p)) : [small('Empty bar')])),
        strong('Warm-Up Ramp: '),
        div(...wu.map(([ww, rr], i) => small(`${['Bar', '50%', '70%', '85%'][i]}:${ww}${un}x${rr} `)), button({ onclick: () => wu.forEach(([ww, rr]) => emit('str:add', { ex: ex.val, kind: 'WARMUP', w: ww, r: rr })) }, '+Warmups'))
      );
    }
  );
  return { id: 'strength-plates', dispose: () => off.forEach(f => f?.()) };
};
