/**
 * @fileoverview Live rest timer widget and quick-log action that tracks the next pending set and automates inter-set countdowns.
 * Its side effects include Web Worker and fallback timers, Web Audio chimes, speech synthesis cues, haptics, native live-activity updates, and marking sets done in str_log.
 * It coordinates with siblings via str:set, db:changed, and native:action events and releases all timers, workers, audio, and listeners inside dispose().
 */
export default ({ van, tags, db, native, state, emit, on }) => {
  const { div, button, input, small, strong, progress } = tags;
  const S = van.state, rest = S(0), dur = S(90), vox = S(true), next = S(null);
  let ac, wrk, wUrl, fbT;
  const load = () => db.query('SELECT * FROM str_log WHERE done=0 ORDER BY ord,ts').then(r => { const w = state?.strWid?.val; next.val = (w ? r.find(x => x.wid === w) : r[0]) || null; }).catch(() => next.val = null);
  const beep = (hz = 880, d = .2) => { try { ac ||= new (globalThis.AudioContext || globalThis.webkitAudioContext)(); const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = hz; g.gain.value = .1; o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + d); } catch {} };
  const cue = (m) => { if (vox.val && globalThis.speechSynthesis) { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(m)); } };
  const sync = (s = rest.val) => { const c = next.val, p = { exercise: c?.ex || 'Strength', load: c?.w || 0, reps: c?.r || 0, unit: c?.unit || state?.strUnit?.val || 'kg', rest: s }; [native?.LiveActivity, native?.OngoingNotification].forEach(x => x?.update?.(p)?.catch?.(() => {})); };
  const tick = (s) => { rest.val = s; sync(s); if (s === 30 || s === 10) cue(s + 's'); if (!s) { beep(980, .3); cue('Done'); native?.Haptics?.notification?.({ type: 'SUCCESS' })?.catch?.(() => {}); navigator.vibrate?.([60, 40, 60]); } };
  const start = (sec) => {
    rest.val = Math.max(0, sec); sync(rest.val);
    if (!wrk) try { wUrl = URL.createObjectURL(new Blob(['let t,s=0;onmessage=e=>{clearInterval(t);if((s=e.data)>0)t=setInterval(()=>(--s<=0&&clearInterval(t),postMessage(s)),1e3)}'], { type: 'text/javascript' })); wrk = new Worker(wUrl); wrk.onmessage = e => tick(e.data); } catch {}
    if (wrk) wrk.postMessage(rest.val); else { clearInterval(fbT); if (rest.val > 0) fbT = setInterval(() => { tick(rest.val - 1); if (rest.val <= 0) clearInterval(fbT); }, 1e3); }
  };
  const qLog = () => next.val && db.run('UPDATE str_log SET done=1 WHERE id=?', [next.val.id], 'str:set').then(() => { emit('str:set', { ex: next.val.ex, done: true }); start(+dur.val || 90); load(); }).catch(() => {});
  const off = [on('db:changed', load), on('str:set', ({ detail: d }) => { load(); if (d?.done) start(+dur.val || 90); }), on('native:action', ({ detail: d }) => { if (d?.action === 'LOG_SET') qLog(); if (d?.action === 'ADD_15S') start(rest.val + 15); })];
  load();
  const view = () => div(
    () => strong(next.val ? `${next.val.ex} ${next.val.w}${next.val.unit}x${next.val.r}` : 'Ready'),
    () => progress({ value: rest.val, max: Math.max(1, dur.val) }),
    div(button({ onclick: qLog }, 'Log'), button({ onclick: () => start(rest.val + 15) }, '+15s'), input({ type: 'number', value: dur.val, onchange: e => dur.val = +e.target.value }), button({ onclick: () => vox.val = !vox.val }, () => vox.val ? '🔊' : '🔇'), () => small(rest.val ? ` ${rest.val}s` : ''))
  );
  const dispose = () => { off.forEach(f => f?.()); wrk?.terminate?.(); wUrl && URL.revokeObjectURL(wUrl); clearInterval(fbT); globalThis.speechSynthesis?.cancel?.(); ac?.close?.(); };
  return { id: 'strength-rest', dispose, widget: { label: 'Live Set & Rest', view }, action: { label: 'Log Next Set', icon: '⚡', run: qLog } };
};
