/**
 * @fileoverview Computes and renders modality-filtered SVG training load charts transitioning from dual-axis cold-start sRPE/TRIMP plots (<21 sessions) to 60-day rolling z-scores.
 * Queries SQLite cardio_sessions on cardio:log changes and publishes harmonized load series via null-safe state.cardioLoad and cardio:load events.
 * Operates as an independently deletable, zero-import cartridge that disposes its db:changed listener cleanly.
 */
export default ({ van, tags, db, state, emit, on }) => {
  const { section, div, select, option, small, b } = tags, unsubs = [];
  const S = van.tags("http://www.w3.org/2000/svg");
  const MODS = ["running", "cycling", "rowing", "swimming", "elliptical", "HIIT", "walking"];
  const sess = van.state([]), filt = van.state("running");
  const zScore = (a, v) => {
    if (a.length < 2) return 0;
    const mu = a.reduce((x, y) => x + y, 0) / a.length;
    const sd = Math.sqrt(a.reduce((x, y) => x + (y - mu) ** 2, 0) / (a.length - 1));
    return sd ? +((v - mu) / sd).toFixed(2) : 0;
  };
  const harmonize = (rows, mod) => {
    const m = rows.filter(r => r.mod === mod).sort((a, b) => a.ts - b.ts), cold = m.length < 21;
    return { cold, n: m.length, pts: m.map(s => {
      const srpe = (s.rpe || 0) * (s.dur || 0), tr = s.trimp || 0, w = cold ? [] : m.filter(x => x.ts <= s.ts && x.ts >= s.ts - 5184e6);
      return { ts: s.ts, srpe, tr, zR: cold ? null : zScore(w.map(x => (x.rpe || 0) * (x.dur || 0)), srpe), zT: cold ? null : zScore(w.map(x => x.trimp || 0), tr) };
    }) };
  };
  const refresh = async () => {
    try { sess.val = (await db.query("SELECT ts,mod,dur,rpe,trimp FROM cardio_sessions ORDER BY ts DESC LIMIT 200")) || []; }
    catch { sess.val = []; }
    const h = harmonize(sess.val, filt.val);
    try { if (state?.cardioLoad) state.cardioLoad.val = h; } catch {}
    emit("cardio:load", { mod: filt.val, ...h });
  };
  const chart = () => {
    const { cold, n, pts } = harmonize(sess.val, filt.val), W = 360, H = 110, pad = 22, last = pts.slice(-30);
    if (!last.length) return small("Log sessions in this modality to view load chart.");
    const sx = (i) => pad + (i / Math.max(1, last.length - 1)) * (W - pad * 2);
    const maxL = Math.max(10, ...last.map(p => p.srpe)), maxT = Math.max(10, ...last.map(p => p.tr));
    const yL = (p) => cold ? H - 18 - (p.srpe / maxL) * (H - 34) : H / 2 - Math.max(-2.5, Math.min(2.5, p.zR)) * 16;
    const yT = (p) => cold ? H - 18 - (p.tr / maxT) * (H - 34) : H / 2 - Math.max(-2.5, Math.min(2.5, p.zT)) * 16;
    return div({ style: "border:1px solid var(--bd);background:var(--bg);padding:.5rem;border-radius:6px" },
      small(cold ? `Cold start (${n}/21): Dual-axis — Left sRPE (AU) | Right Edward's TRIMP` : `Harmonized 60d rolling z-scores (${n} sessions): z_sRPE vs z_TRIMP`),
      S.svg({ viewBox: `0 0 ${W} ${H}`, style: "width:100%;height:110px;display:block" },
        S.line({ x1: pad, y1: cold ? H - 18 : H / 2, x2: W - pad, y2: cold ? H - 18 : H / 2, stroke: "var(--bd)", "stroke-dasharray": "3 3" }),
        S.polyline({ fill: "none", stroke: "var(--ac)", "stroke-width": 2, points: last.map((p, i) => `${sx(i)},${yL(p)}`).join(" ") }),
        S.polyline({ fill: "none", stroke: "#e67e22", "stroke-width": 2, points: last.map((p, i) => `${sx(i)},${yT(p)}`).join(" ") }),
        ...last.flatMap((p, i) => [S.circle({ cx: sx(i), cy: yL(p), r: 2.5, fill: "var(--ac)" }), S.circle({ cx: sx(i), cy: yT(p), r: 2.5, fill: "#e67e22" })]),
        S.text({ x: 2, y: 12, fill: "var(--ac)", "font-size": 9 }, cold ? `sRPE ${Math.round(maxL)}` : "+2σ"),
        S.text({ x: W - 52, y: 12, fill: "#e67e22", "font-size": 9 }, cold ? `TRIMP ${Math.round(maxT)}` : "zTRIMP")));
  };
  const view = () => section({ style: "display:grid;gap:.45rem" },
    div({ style: "display:flex;gap:.45rem;align-items:center" }, b("Training Load:"), select({ onchange: e => { filt.val = e.target.value; refresh(); } }, ...MODS.map(m => option({ value: m }, m)))),
    chart);
  unsubs.push(on("db:changed", (d) => { if (d?.tag === "cardio:log") refresh(); }));
  refresh();
  return { id: "cardio-load", dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
