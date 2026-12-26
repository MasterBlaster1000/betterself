/**
 * @fileoverview Computes body composition and strength scores including BMI, US Navy BF%, Jackson-Pollock 3/7-site BF%, Epley/Brzycki/Lombardi 1RM, relative strength, DOTS, and Wilks. Runs strictly in memory without SQLite writes, event bus side effects, or timers, surfacing clinical support links when calculated BMI falls below 18.5. Built as a pure, stateless reactive cartridge with zero external sibling dependencies and a no-op dispose() handler.
 */
export default (ctx) => {
  const { van, tags, navigate } = ctx;
  const { section, article, div, select, option, label, small, input, table, tr, th, td, p, a, span } = tags;
  const card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center";
  const poly = (c, x) => 500 / c.reduceRight((acc, b) => acc * x + b, 0);
  const DOTS = { M: [-307.75076, 24.0900756, -0.1918759221, 0.0007391293, -0.000001093], F: [-57.96288, 13.6175032, -0.1126655495, 0.0005158568, -0.0000010706] };
  const WILKS = { M: [-216.0475144, 16.2606339, -0.002388645, -0.00113732, 7.01863e-6, -1.291e-8], F: [594.31747775582, -27.23842536447, 0.82112226871, -0.00930733913, 4.731582e-5, -9.054e-8] };
  const JP = { M3: [1.10938, 0.0008267, 0.0000016, 0.0002574], F3: [1.0994921, 0.0009929, 0.0000023, 0.0001392], M7: [1.112, 0.00043499, 0.00000055, 0.00028826], F7: [1.097, 0.00046971, 0.00000056, 0.00012828] };
  const FIELDS = [["age", "Age"], ["ht", "Ht cm"], ["wt", "Wt kg"], ["neck", "Neck"], ["waist", "Waist"], ["hip", "Hip"], ["sf", "Skinfold"], ["lw", "Lift kg"], ["lr", "Reps"], ["tot", "Total kg"]];
  const calc = van.state({ sex: "M", age: 30, ht: 175, wt: 75, neck: 38, waist: 82, hip: 96, sf: 45, jpMode: "3", lw: 100, lr: 5, tot: 400 });
  const out = () => {
    const c = calc.val, hm = Math.max(0.5, c.ht / 100), bmi = c.wt / (hm * hm);
    const navy = c.sex === "M" ? 495 / (1.0324 - 0.19077 * Math.log10(Math.max(1, c.waist - c.neck)) + 0.15456 * Math.log10(Math.max(1, c.ht))) - 450 : 495 / (1.29579 - 0.35004 * Math.log10(Math.max(1, c.waist + c.hip - c.neck)) + 0.221 * Math.log10(Math.max(1, c.ht))) - 450;
    const k = JP[c.sex + c.jpMode], bd = k[0] - k[1] * c.sf + k[2] * c.sf * c.sf - k[3] * c.age;
    const ep = c.lr > 1 ? c.lw * (1 + c.lr / 30) : c.lw, br = (c.lw * 36) / (37 - Math.min(36, Math.max(1, c.lr))), lo = c.lw * Math.pow(Math.max(1, c.lr), 0.1), bw = Math.min(210, Math.max(40, c.wt));
    return { bmi: +bmi.toFixed(1), navy: +navy.toFixed(1), jpBf: +(495 / bd - 450).toFixed(1), ep: +ep.toFixed(1), br: +br.toFixed(1), lo: +lo.toFixed(1), rel: +(ep / Math.max(1, c.wt)).toFixed(2), dots: +(c.tot * poly(DOTS[c.sex], bw)).toFixed(1), wilks: +(c.tot * poly(WILKS[c.sex], bw)).toFixed(1) };
  };
  const set = (k) => (e) => (calc.val = { ...calc.val, [k]: isNaN(+e.target.value) ? e.target.value : +e.target.value });
  const view = () => section(
    article({ style: card }, div({ style: row }, select({ value: () => calc.val.sex, onchange: set("sex") }, option({ value: "M" }, "Male"), option({ value: "F" }, "Female")), select({ value: () => calc.val.jpMode, onchange: set("jpMode") }, option({ value: "3" }, "JP 3-Site"), option({ value: "7" }, "JP 7-Site")), ...FIELDS.map(([k, l]) => label(small(l + " "), input({ type: "number", value: calc.val[k], style: "width:4.5rem", oninput: set(k) }))))),
    () => { const o = out(); return article({ style: card }, table(tr(th("BMI"), th("US Navy BF%"), th("JP " + calc.val.jpMode + "-Site"), th("1RM (E/B/L)"), th("Rel / DOTS / Wilks")), tr(td(o.bmi), td(o.navy + "%"), td(o.jpBf + "%"), td(o.ep + " / " + o.br + " / " + o.lo + " kg"), td(o.rel + "x / " + o.dots + " / " + o.wilks))), p(small("BMI Context: Athletic or high lean-mass builds can read elevated without excess adiposity. "), o.bmi < 18.5 ? a({ href: "https://www.nationaleatingdisorders.org/get-help/", target: "_blank", rel: "noopener" }, "BMI under 18.5 — clinical support resources") : span())); });
  const dispose = () => {};
  return { id: "kine-calc", dispose };
};
