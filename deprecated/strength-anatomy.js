/**
* @fileoverview Interactive muscle-focus SVG widget that highlights primary/secondary muscle zones for active lifts and doubles as a shared 36–72h recovery-decay readiness visualization.
* It has no database write side effects, issuing fault-tolerant read queries against str_log and str_ex whenever lift state or recovery readiness updates.
* As a zero-import sibling widget, it tracks str:set, db:changed, recovery:update, and recovery:mode events, emits str:filter and anatomy:mode, and exposes renderSvg/setMode for recovery-decay.js.
 */
export default ({ van, tags, db, state, emit, on }) => {
  const { div, section, span, button, strong, small } = tags;
  const S = van.state, pri = S('Chest'), sec = S('Triceps'), mode = S('focus'), rec = S({});
  const Z = { Chest: '21,22 39,22 37,33 23,33', Shoulders: '14,20 22,20 21,29 14,27', Back: '22,23 38,23 36,38 24,38', Lats: '19,28 24,28 24,42 20,39', Quads: '21,50 28,50 27,70 21,69', Hamstrings: '32,50 39,50 39,69 33,70', Glutes: '22,43 38,43 39,51 21,51', Abs: '26,33 34,33 34,44 26,44', Obliques: '22,34 26,34 26,43 22,42', Biceps: '14,28 19,28 19,38 14,38', Triceps: '41,28 46,28 46,38 41,38', Forearms: '13,39 18,39 17,49 13,49' };
  const W = { Chest: 48, Shoulders: 48, Back: 72, Lats: 48, Quads: 72, Hamstrings: 72, Glutes: 72, Abs: 36, Obliques: 36, Biceps: 36, Triceps: 36, Forearms: 36 };
  const M = Object.keys(Z);
  let extRec = null;

  const toMs = t => (typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : Date.parse(String(t || '').replace(' ', 'T')) || 0);
  const clamp = n => Math.min(1, Math.max(0, Number(n) || 0));
  const shade = r => r < 0.5
    ? { fill: 'var(--er,#ef4444)', op: (0.9 - r * 0.55).toFixed(2), tag: 'Fatigued' }
    : r < 1
      ? { fill: 'var(--wn,#f59e0b)', op: (0.78 - (r - 0.5) * 0.35).toFixed(2), tag: 'Recovering' }
      : { fill: 'var(--ok,#22c55e)', op: '0.32', tag: 'Ready' };

  const normRec = raw => {
    if (!raw || typeof raw !== 'object') return null;
    const src = raw.muscles || raw.readiness || raw.scores || raw, out = {};
    for (const m of M) {
      const v = src[m];
      if (v == null) continue;
      const w = W[m];
      if (typeof v === 'number') {
        out[m] = { r: clamp(v > 1 ? v / 100 : v), hrs: null, win: w };
      } else if (typeof v === 'object') {
        const rv = v.r ?? v.readiness ?? v.pct ?? v.score;
        const hrs = v.hrs ?? v.hours ?? null;
        const win = Number(v.win ?? v.window) || w;
        const r = rv != null ? clamp(rv > 1 ? rv / 100 : rv) : (hrs != null ? clamp(hrs / win) : 1);
        out[m] = { r, hrs, win };
      }
    }
    return Object.keys(out).length ? out : null;
  };

  const renderSvg = (opts = {}) => {
    const md = opts.mode || mode.val, p = opts.pri ?? pri.val, s = opts.sec ?? sec.val, map = opts.recovery || rec.val;
    const base = `<circle cx="30" cy="11" r="6" fill="none" stroke="var(--bd)" stroke-width="2"/><path d="M22 20h16l3 24-2 38h-6l-3-24-3 24h-6l-2-38z" fill="none" stroke="var(--bd)" stroke-width="1.5"/>`;
    if (md === 'recovery') {
      const order = [...M].sort((a, b) => (a === p ? 1 : b === p ? -1 : (map[b]?.r ?? 1) - (map[a]?.r ?? 1)));
      const polys = order.map(m => {
        const info = map[m] || { r: 1, hrs: null, win: W[m] };
        const st = shade(info.r), pct = Math.round(info.r * 100);
        const sel = m === p ? ' stroke="var(--fg,currentColor)" stroke-width="1.1"' : '';
        return `<polygon data-m="${m}" points="${Z[m]}" fill="${st.fill}" opacity="${st.op}"${sel} style="cursor:pointer"><title>${m}: ${st.tag} (${pct}% · ${info.win}h)</title></polygon>`;
      }).join('');
      return `<svg viewBox="0 0 60 88" width="90" height="130">${base}${polys}</svg>`;
    }
    const secPoly = Z[s] ? `<polygon data-m="${s}" points="${Z[s]}" fill="var(--ac)" opacity=".35" style="cursor:pointer"/>` : '';
    const priPoly = Z[p] ? `<polygon data-m="${p}" points="${Z[p]}" fill="var(--ac)" style="cursor:pointer"><animate attributeName="opacity" values=".35;1;.35" dur="1.4s" repeatCount="indefinite"/></polygon>` : '';
    return `<svg viewBox="0 0 60 88" width="90" height="130">${base}${secPoly}${priPoly}</svg>`;
  };

  const syncRecovery = async () => {
    const now = Date.now(), next = {};
    for (const m of M) next[m] = { r: 1, hrs: null, win: W[m] };
    try {
      const rows = (await db.query('SELECT e.pri,e.sec,l.ts FROM str_log l JOIN str_ex e ON e.id=l.ex ORDER BY l.ts DESC LIMIT 400')) || [];
      for (const row of rows) {
        const ms = toMs(row.ts);
        if (!ms) continue;
        const hrs = Math.max(0, (now - ms) / 36e5);
        if (hrs > 72) continue;
        const apply = (m, scale) => {
          if (!Z[m]) return;
          const r = clamp(hrs / (W[m] * scale)), cur = next[m];
          if (r < cur.r) cur.r = r;
          if (cur.hrs == null || hrs < cur.hrs) cur.hrs = hrs;
        };
        if (row.pri) apply(String(row.pri).trim(), 1);
        if (row.sec) String(row.sec).split(/[,/]+/).forEach(x => apply(x.trim(), 0.5));
      }
    } catch {}
    const shared = extRec || normRec(state?.recovery?.val ?? state?.recovery);
    if (shared) for (const [m, v] of Object.entries(shared)) next[m] = v;
    rec.val = next;
  };

  const sync = async (exId) => {
    try {
      const id = exId || (await db.query('SELECT ex FROM str_log ORDER BY ts DESC LIMIT 1'))?.[0]?.ex;
      const e = id && (await db.query('SELECT pri,sec FROM str_ex WHERE id=?', [id]))?.[0];
      if (e?.pri) { pri.val = e.pri; sec.val = e.sec || ''; }
    } catch {}
    await syncRecovery();
  };

  const setMode = (nextMode) => {
    const m = nextMode === 'recovery' || nextMode === 'focus' ? nextMode : (mode.val === 'focus' ? 'recovery' : 'focus');
    if (mode.val !== m) {
      mode.val = m;
      if (m === 'recovery') syncRecovery();
      emit('anatomy:mode', { mode: m });
    }
  };

  const setRecovery = (payload) => {
    if (payload === null || payload?.reset) extRec = null;
    else {
      const parsed = normRec(payload);
      if (parsed) extRec = parsed;
    }
    syncRecovery();
  };

  const selectMuscle = (m) => {
    if (!Z[m]) return;
    pri.val = m;
    sec.val = '';
    emit('str:filter', { muscle: m });
  };

  const off = [
    on('str:set', ({ detail: d }) => sync(d?.ex)),
    on('db:changed', () => sync()),
    on('recovery:update', ({ detail: d }) => {
      if (d?.mode) setMode(d.mode);
      setRecovery(d ?? null);
    }),
    on('recovery:mode', ({ detail: d }) => setMode(typeof d === 'string' ? d : d?.mode)),
    on('anatomy:mode', ({ detail: d }) => {
      const m = typeof d === 'string' ? d : d?.mode;
      if ((m === 'focus' || m === 'recovery') && mode.val !== m) {
        mode.val = m;
        if (m === 'recovery') syncRecovery();
      }
    })
  ];
  const timer = setInterval(() => { if (mode.val === 'recovery') syncRecovery(); }, 60000);
  sync();

  const view = () => section(
    div(
      { style: 'display:flex;gap:4px;margin-bottom:6px' },
      button({ onclick: () => setMode('focus'), style: () => mode.val === 'focus' ? 'font-weight:700;border-color:var(--ac)' : 'opacity:.7' }, 'Focus'),
      button({ onclick: () => setMode('recovery'), style: () => mode.val === 'recovery' ? 'font-weight:700;border-color:var(--ac)' : 'opacity:.7' }, 'Recovery (36–72h)')
    ),
    () => {
      const md = mode.val, p = pri.val, s = sec.val, map = rec.val;
      const info = map[p] || { r: 1, hrs: null, win: W[p] || 48 };
      const st = shade(info.r), pct = Math.round(info.r * 100);
      const hrsText = info.hrs != null ? `${Math.round(info.hrs)}h / ${info.win}h` : `${info.win}h+`;
      return div(
        { style: 'display:flex;align-items:center;gap:8px' },
        span({
          innerHTML: renderSvg({ mode: md, pri: p, sec: s, recovery: map }),
          onclick: e => { const m = e.target?.closest?.('[data-m]')?.getAttribute?.('data-m'); if (m) selectMuscle(m); }
        }),
        md === 'recovery'
          ? div(
              strong(`${p} · ${st.tag} (${pct}%)`),
              div(small({ style: 'opacity:.75' }, `Window: ${hrsText}`)),
              div({ style: 'display:flex;gap:6px;margin-top:4px;font-size:.75em;opacity:.85' },
                span({ style: 'color:var(--er,#ef4444)' }, '● <50%'),
                span({ style: 'color:var(--wn,#f59e0b)' }, '● 50–99%'),
                span({ style: 'color:var(--ok,#22c55e)' }, '● Ready')
              )
            )
          : strong(` ${p}${s ? ' / ' + s : ''}`)
      );
    },
    div(...M.map(m => button({
      onclick: () => selectMuscle(m),
      style: () => {
        if (mode.val !== 'recovery') return pri.val === m ? 'border-color:var(--ac)' : '';
        const st = shade((rec.val[m] || { r: 1 }).r);
        return `border-left:3px solid ${st.fill};${pri.val === m ? 'font-weight:700' : ''}`;
      }
    }, m)))
  );

  return {
    id: 'strength-anatomy',
    dispose: () => { clearInterval(timer); off.forEach(f => f?.()); },
    widget: { label: 'Muscle Focus', view },
    renderSvg,
    setMode,
    setRecovery,
    zones: Z,
    windows: W
  };
};
