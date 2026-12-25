/**
 * @fileoverview Interactive muscle-focus SVG widget that visually highlights primary and secondary muscle zones for active lifts.
 * It has no database write side effects, instead issuing fault-tolerant read queries against str_log and str_ex whenever lift state updates.
 * As a zero-import sibling widget, it tracks str:set and db:changed events and emits str:filter when the user clicks a muscle group.
 */
export default ({ van, tags, db, emit, on }) => {
  const { div, section, span, button, strong } = tags;
  const S = van.state, pri = S('Chest'), sec = S('Triceps');
  const Z = { Chest: '21,22 39,22 37,33 23,33', Shoulders: '14,20 22,20 21,29 14,27', Back: '22,23 38,23 36,38 24,38', Lats: '19,28 24,28 24,42 20,39', Quads: '21,50 28,50 27,70 21,69', Hamstrings: '32,50 39,50 39,69 33,70', Glutes: '22,43 38,43 39,51 21,51', Abs: '26,33 34,33 34,44 26,44', Obliques: '22,34 26,34 26,43 22,42', Biceps: '14,28 19,28 19,38 14,38', Triceps: '41,28 46,28 46,38 41,38', Forearms: '13,39 18,39 17,49 13,49' };
  const svg = (p, s) => `<svg viewBox="0 0 60 88" width="90" height="130"><circle cx="30" cy="11" r="6" fill="none" stroke="var(--bd)" stroke-width="2"/><path d="M22 20h16l3 24-2 38h-6l-3-24-3 24h-6l-2-38z" fill="none" stroke="var(--bd)" stroke-width="1.5"/>${Z[s] ? `<polygon points="${Z[s]}" fill="var(--ac)" opacity=".35"/>` : ''}${Z[p] ? `<polygon points="${Z[p]}" fill="var(--ac)"><animate attributeName="opacity" values=".35;1;.35" dur="1.4s" repeatCount="indefinite"/></polygon>` : ''}</svg>`;
  const sync = async (exId) => {
    try {
      const id = exId || (await db.query('SELECT ex FROM str_log ORDER BY ts DESC LIMIT 1'))?.[0]?.ex;
      const e = id && (await db.query('SELECT pri,sec FROM str_ex WHERE id=?', [id]))?.[0];
      if (e?.pri) { pri.val = e.pri; sec.val = e.sec || ''; }
    } catch {}
  };
  const off = [on('str:set', ({ detail: d }) => sync(d?.ex)), on('db:changed', () => sync())];
  sync();
  const view = () => section(
    () => div(span({ innerHTML: svg(pri.val, sec.val) }), strong(` ${pri.val}${sec.val ? ' / ' + sec.val : ''}`)),
    div(...Object.keys(Z).map(m => button({ onclick: () => { pri.val = m; sec.val = ''; emit('str:filter', { muscle: m }); } }, m)))
  );
  return { id: 'strength-anatomy', dispose: () => off.forEach(f => f?.()), widget: { label: 'Muscle Focus', view } };
};
