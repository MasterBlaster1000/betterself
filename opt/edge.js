/**
 * @fileoverview Lazy edge multiplexer unifying Camera Pose/Meal Vision, Optical PPG/HRV Lab, and P2P Cohort Social.
 * Main responsibility: Orchestrates one shared camera/OffscreenCanvas pump, OPFS form clips, zero-hallucination meal capture, HRV beat-override/5m DSP, and RBAC P2P cohort chat/proofs.
 * Side effects: Acquires camera/torch/Worker/MediaRecorder; writes OPFS cv_clips, opt-in meal WebP, vault_items, daily_bio, kv_cfg, localStorage; broadcasts mesh/notify; full teardown in dispose().
 * Architectural context: Lazy cartridge (defaultBundle: false) on core/kernel.js; zero Day-0 boot cost; mid-set expiry immunity; permanent owner clip sovereignty.
 * Dependencies: ctx kernel ABI; lazy pure stateless @std/{cam-cv,ppg-dsp,crypto,ui-dsl}.
 */
export const meta = {
  id: 'edge', defaultBundle: false,
  policy: {
    'cv:open': [16, 'opt-in:studio', 'cv_studio'], 'cv:meal': [16, 'opt-in:studio', 'cv_meal'],
    'hrv:ppg': [16, 'opt-in:pro-lab', 'hrv_ppg'], 'hrv:save': [16, 'opt-in:pro-lab', 'hrv_lab'],
    'cohort:host': [16, 'role:mint', 'cohort_host'],
  },
};

export function init(ctx) {
  const { state, bus, db, ui, std, opfs, can, entitle, mesh } = ctx, S = [], K = [], U = [], ls = localStorage;
  const emit = bus.emit.bind(bus), on = (e, f) => S.push(bus.on(e, f));
  const pv = db.putVault.bind(db), qv = db.queryVault.bind(db), pub = (k, v) => (pv(k, v), mesh.publish(k, v));
  const purge = () => opfs.purgePrefix('cv_clips', 'tmp_');
  const postJson = (u, body) => fetch(u, { method: 'POST', body }).then(r => r.json());
  let st, end, busy, pend, burst;

  const cam = e => st || navigator.mediaDevices.getUserMedia({ video: { facingMode: e ? 'environment' : 'user' } }).then(s => (st = s));
  const stop = f => !f && busy ? (pend = 1) : (pend = 0, end?.(), st?.getTracks().map(t => t.stop()), st = end = 0, speechSynthesis?.cancel?.());
  const soc = () => !!(state.cohortId || ctx.capabilities?.has('opt-in:social'));
  const me = () => state.auth?.user?.sub ? state.auth.user : { sub: ls.pk_aid ||= crypto.randomUUID(), name: 'Athlete' };

  on('cv:open', async o => {
    const [cv, dsl, cfg] = await Promise.all([std('cam-cv'), std('ui-dsl'), db.kv('kine_cfg')]);
    ui.sheet('cv-studio', dsl.studio(cv.studio(await cam(0), {
      cfg, opfs, U, silent: o?.silent, setEnd: f => (end = f), setBusy: b => (busy = b),
      rep: m => (state.cvReps = m.reps, emit('kine:cv-rep', m)),
      cue: c => !o?.silent && ctx.audio.duck(() => ctx.audio.say(c, cfg?.voiceURI)),
      fb: () => (stop(1), emit('kine:timer-only')),
      voice: v => db.kv('kine_cfg', { ...cfg, voiceURI: v }),
      done: () => pend && stop(1), close: () => stop(1),
    })));
  });

  on('cv:meal', async ({ file } = {}) => {
    const [cv, cfg = {}] = await Promise.all([std('cam-cv'), db.kv('nutri_cfg')]);
    try {
      const { proposal, webp } = await cv.meal(file || await cam(1), cfg, { webp: ctx.img.webp, model: ctx.mealModel, post: postJson });
      if (cfg.savePhoto === true && webp) await ctx.assets.put('meal_photo', webp);
      emit('meal:proposed', proposal);
    } finally { stop(1); }
  });

  on('hrv:ppg', async () => {
    busy = 1;
    try {
      const r = await (await std('ppg-dsp')).torch(await cam(1), () => !st);
      if (r?.rr?.length) await db.putBio('rmssd:ppg', r);
    } finally { busy = 0; stop(1); }
  });

  on('hrv:inspect', async ({ row }) => {
    const [ppg, dsl] = await Promise.all([std('ppg-dsp'), std('ui-dsl')]), ed = can(16) && entitle.has('opt-in:pro-lab');
    ui.sheet('hrv-inspect', dsl.hrv({ row, ...ppg.inspect(row), ed, save: ed && (rr => db.putBio(row.key, { ...row, rr, edited: 1 })) }));
  });

  on('entitle:changed', () => !entitle.has('opt-in:studio') && stop(0));
  on('workout:end', purge);
  ['biometrics:daily', 'db:changed', 'backup:restored'].map(e => on(e, () => emit('hrv:refresh')));

  on('cohort:join', async p => (state.cohortId = p.cid, await pv('role', p), emit('cohort:ready')));
  on('challenge:proof', async d => can(8) && soc() && pub('proof', await (await std('crypto')).signProof(d, me(), K)));
  on('mesh:msg', async ({ kind, data }) => {
    if (!soc()) return;
    const [cr, cv, roles] = await Promise.all([std('crypto'), std('cam-cv'), qv('role')]);
    if (cr.revoked(roles, data.sub)) return;
    if (kind === 'chat') (await pv('chat', data), ls.pk_unread = (+ls.pk_unread || 0) + 1, (burst ||= cv.burst(n => ctx.notify.send({ cat: 'social', ch: 'cohort-chat', n }), 6e4))(data));
    else if (kind === 'proof' && await cr.verifyProof(data)) await pv('proof', data);
  });
  on('notify:action', a => a.ch === 'cohort-chat' && emit('nav:change', { view: a.nav || 'cohort-chat' }));

  return {
    soc, clips: () => opfs.list('cv_clips'),
    chat: cur => ((ls.pk_unread = 0), qv('chat', { limit: 50, cur })),
    post: text => can(8) && soc() && pub('chat', { text, ...me(), ts: Date.now() }),
    shareQR: async role => {
      if (role === 'admin' && !entitle.gate('role:mint', { src: 'cohort_host' })) return;
      const { url, svg } = await (await std('cam-cv')).packQR(ctx.share.packLink, state.cohortId, role, K);
      ui.sheet('cohort-qr', { url, svg: ui.slotSvg(svg), copy: () => navigator.clipboard.writeText(url) });
    },
    board: async pr => (await std('ui-dsl')).board(await qv('proof'), await qv('goal'), pr),
    goal: g => can(16) && pv('goal', g),
    revoke: id => can(16) && pv('role', { revoked: id, ts: Date.now() }),
    dispose: async () => { S.map(u => u?.()); S.length = 0; stop(1); burst?.cancel(); K.length = 0; U.map(URL.revokeObjectURL); U.length = 0; ui.closeAll?.(); await purge(); },
  };
}
