/**
 * @fileoverview Live rest timer widget and quick-log action that tracks the next pending set and automates inter-set countdowns.
 * Its side effects include Web Worker and fallback timers, generalized audio:duck events prior to Web Audio chimes and speech synthesis cues,
 * haptics, allowlisted mobile/companion.js native live-activity and ongoing-notification updates, and idempotently marking sets done in str_log.
 * It coordinates with siblings via str:set, db:changed, audio:duck, and native:action events and releases all timers, workers, audio, and listeners inside dispose().
 */
export default ({ van, tags, db, native, state, emit, on }) => {
  const { div, button, input, small, strong, progress } = tags;
  const S = van.state, rest = S(0), dur = S(90), vox = S(true), next = S(null);
  const ALLOW_RPC = /^(LiveActivity|OngoingNotification|Haptics)\.(start|update|end|show|clear|dismiss|action|notification|impact|selection)$/i;
  const ACTIONS = [
    { id: 'LOG_SET', action: 'LOG_SET', label: 'Log Set' },
    { id: 'ADD_15S', action: 'ADD_15S', label: '+15s' }
  ];
  let ac, wrk, wUrl, fbT, dead = false, busy = false, duckUntil = 0;

  const duck = (ms = 900, reason = 'cue') => {
    if (dead) return;
    const now = Date.now(), durationMs = Math.max(ms, duckUntil - now);
    duckUntil = now + durationMs;
    emit('audio:duck', {
      source: 'strength-rest',
      reason,
      active: true,
      gain: 0.25,
      level: 0.25,
      ms: durationMs,
      durationMs
    });
  };

  const load = () =>
    db.query('SELECT * FROM str_log WHERE done=0 ORDER BY ord,ts')
      .then(r => {
        if (dead) return;
        const rows = Array.isArray(r) ? r : [];
        const w = state?.strWid?.val;
        next.val = (w ? rows.find(x => x.wid === w) : rows[0]) || null;
      })
      .catch(() => { if (!dead) next.val = null; });

  const beep = (hz = 880, d = 0.2) => {
    if (dead) return;
    duck(Math.max(350, Math.ceil(d * 1e3) + 200), 'chime');
    try {
      const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctx) return;
      ac ||= new Ctx();
      if (ac.state === 'suspended') ac.resume?.()?.catch?.(() => {});
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = hz;
      g.gain.value = 0.1;
      o.connect(g);
      g.connect(ac.destination);
      o.start();
      o.stop((ac.currentTime || 0) + d);
    } catch {}
  };

  const cue = (m) => {
    if (dead || !vox.val || !globalThis.speechSynthesis || !m) return;
    const text = String(m);
    duck(Math.max(800, Math.min(4e3, text.length * 90 + 550)), 'speech');
    try {
      globalThis.speechSynthesis.cancel?.();
      const U = globalThis.SpeechSynthesisUtterance;
      globalThis.speechSynthesis.speak?.(typeof U === 'function' ? new U(text) : { text });
    } catch {}
  };

  const sync = (s = rest.val) => {
    const c = next.val, sec = Math.max(0, Math.floor(+s || 0));
    const p = {
      exercise: c?.ex || 'Strength',
      load: +(c?.w ?? 0) || 0,
      reps: +(c?.r ?? 0) || 0,
      unit: c?.unit || state?.strUnit?.val || 'kg',
      rest: sec,
      actions: ACTIONS
    };
    [native?.LiveActivity, native?.OngoingNotification].forEach(x => {
      try { x?.update?.(p)?.catch?.(() => {}); } catch {}
    });
  };

  const tick = (s) => {
    if (dead) return;
    const sec = Math.max(0, Math.floor(+s || 0));
    rest.val = sec;
    sync(sec);
    if (sec === 30 || sec === 10) cue(`${sec}s`);
    if (!sec) {
      beep(980, 0.3);
      cue('Done');
      try { native?.Haptics?.notification?.({ type: 'SUCCESS' })?.catch?.(() => {}); } catch {}
      globalThis.navigator?.vibrate?.([60, 40, 60]);
    }
  };

  const stepFb = () => {
    const s = Math.max(0, rest.val - 1);
    if (!s) clearInterval(fbT);
    tick(s);
  };

  const start = (sec) => {
    if (dead) return;
    rest.val = Math.max(0, Math.floor(+sec || 0));
    sync(rest.val);
    clearInterval(fbT);
    if (!wrk && typeof globalThis.Worker === 'function') {
      try {
        wUrl = URL.createObjectURL(new Blob([
          'let t,s=0;onmessage=e=>{clearInterval(t);if((s=e.data)>0)t=setInterval(()=>(--s<=0&&clearInterval(t),postMessage(s)),1e3)}'
        ], { type: 'text/javascript' }));
        wrk = new Worker(wUrl);
        wrk.onmessage = e => tick(e.data);
        wrk.onerror = () => {
          try { wrk?.terminate?.(); } catch {}
          wrk = null;
          if (wUrl) { try { URL.revokeObjectURL(wUrl); } catch {} wUrl = null; }
          clearInterval(fbT);
          if (!dead && rest.val > 0) fbT = setInterval(stepFb, 1e3);
        };
      } catch {
        wrk = null;
        if (wUrl) { try { URL.revokeObjectURL(wUrl); } catch {} wUrl = null; }
      }
    }
    if (wrk) wrk.postMessage(rest.val);
    else if (rest.val > 0) fbT = setInterval(stepFb, 1e3);
  };

  const qLog = () => {
    const c = next.val;
    if (!c || busy || dead) return;
    busy = true;
    return db.run('UPDATE str_log SET done=1 WHERE id=?', [c.id], 'str:set')
      .then(() => load())
      .then(() => {
        if (dead) return;
        emit('str:set', { ex: c.ex, done: true });
        start(+dur.val || 90);
      })
      .catch(() => {})
      .finally(() => { busy = false; });
  };

  const onNativeAction = (ev) => {
    if (dead) return;
    const d = ev?.detail ?? ev;
    if (!d || typeof d !== 'object') return;
    if (d.target && d.target !== 'strength-rest') return;
    const rpc = d.method ?? d.rpc;
    if (rpc != null && !ALLOW_RPC.test(String(rpc))) return;
    const raw = d.action ?? d.actionId ?? d.params?.action ?? d.params?.actionId ?? d.payload?.action ?? d.payload?.actionId ??
      (typeof d.id === 'string' && d.id !== 'strength-rest' ? d.id : '') ?? '';
    const act = String(raw || (rpc && /\.(end|clear|dismiss)$/i.test(String(rpc)) ? 'STOP_REST' : ''))
      .trim()
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .split(/[.:/]/)
      .pop()
      .toUpperCase()
      .replace(/-/g, '_');
    if (act === 'LOG_SET') qLog();
    else if (act === 'ADD_15S' || act === 'ADD15S' || act === 'ADD_REST') {
      const add = Math.max(1, Math.floor(+(d.seconds ?? d.delta ?? d.params?.seconds ?? d.params?.delta) || 15));
      start(rest.val + add);
    } else if (act === 'SKIP_REST' || act === 'STOP_REST' || act === 'END_REST' || act === 'CLEAR_REST') {
      start(0);
    }
  };

  const off = [
    on('db:changed', load),
    on('str:set', (ev) => {
      const d = ev?.detail ?? ev;
      load();
      if (d?.done) start(+dur.val || 90);
    }),
    on('native:action', onNativeAction)
  ];

  load();

  const view = () => div(
    () => strong(next.val ? `${next.val.ex} ${next.val.w}${next.val.unit || state?.strUnit?.val || 'kg'}x${next.val.r}` : 'Ready'),
    () => progress({ value: rest.val, max: Math.max(1, dur.val, rest.val) }),
    div(
      button({ onclick: qLog }, 'Log'),
      button({ onclick: () => start(rest.val + 15) }, '+15s'),
      input({ type: 'number', value: dur.val, onchange: e => { dur.val = Math.max(1, Math.floor(+e.target.value || 90)); } }),
      button({ onclick: () => { vox.val = !vox.val; } }, () => vox.val ? '🔊' : '🔇'),
      () => small(rest.val ? ` ${rest.val}s` : '')
    )
  );

  const dispose = () => {
    if (dead) return;
    if (rest.val > 0) {
      rest.val = 0;
      sync(0);
    }
    dead = true;
    duckUntil = 0;
    off.forEach(f => { try { f?.(); } catch {} });
    off.length = 0;
    try { wrk?.terminate?.(); } catch {}
    wrk = null;
    if (wUrl) {
      try { URL.revokeObjectURL(wUrl); } catch {}
      wUrl = null;
    }
    clearInterval(fbT);
    fbT = null;
    try { globalThis.speechSynthesis?.cancel?.(); } catch {}
    try { ac?.close?.()?.catch?.(() => {}); } catch {}
    ac = null;
  };

  return {
    id: 'strength-rest',
    dispose,
    widget: { label: 'Live Set & Rest', view },
    action: { label: 'Log Next Set', icon: '⚡', run: qLog }
  };
};
