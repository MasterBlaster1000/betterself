/**
 * @fileoverview Bio-ingress, physiology, fuel solver & calendar orchestrator (cartridge 3/5).
 * Responsibility: BLE/GPS/wearables, HRV/readiness/AR(1)/12-muscle, TDEE/Modes 1-3, vision meals, Calendar.
 * Side effects: SQL/OPFS/state/liveMask/UI/bus via apply(); frees HW/URLs on dispose().
 * Context: core/kernel.js (zero sibling imports; policy/routes in packs/ui-facets).
 * Dependencies: hal(ble,geo,health,scan), std/*, packs/*.
 */
const med = a => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length & 1 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export async function init(ctx) {
  const { db, hal, state: S, std, pack, on, emit, ui, can, assets } = ctx;
  const urls = new Set(), hw = {};
  let rr = [], tHrv;

  const refresh = async () => {
    const [H, F, C] = await Promise.all(['hrv-stats', 'tdee-fuel', 'cal-ics'].map(std));
    const bio = db.all('daily_bio'), sess = db.all('sessions'), sched = db.all('schedule');
    const nc = (await db.kv('nutri_cfg')) || {}, p = S.profile || {}, b0 = p.bio || {};
    const hRows = bio.filter(r => r.kind === 'hrv').map(r => {
      const [metric, method = 'ble'] = String(r.key || '').split(':');
      return { metric, method, val: r.val };
    });
    const hrv = H.hrvBaseline(hRows, 'rmssd', 'ble');
    const wRows = bio.filter(r => r.kind === 'body' && r.key === 'weight');
    const w7 = med(wRows.slice(-7).map(r => r.val)) || b0.kg || 70, wL = wRows.at(-1);
    const load = H.calcLoad(sess.map(s => s.meta?.trimp || 0));
    const slp = bio.filter(r => r.kind === 'sleep' && r.key === 'total').at(-1);
    const ready = H.dailyReadiness({
      hrvZ: hrv.z,
      sleepRatio: slp ? slp.val / (p.goals?.sleepMin || 450) : 1,
      acwr: load.acwr
    });
    const d0 = new Date().toISOString().slice(0, 10), ts = sess.filter(s => s.day === d0);
    const flat = {
      kg: w7, hCm: b0.hCm || 175,
      age: b0.birthYear ? new Date().getFullYear() - b0.birthYear : 32,
      sex: b0.sex || 'm',
      bfPct: wL?.meta?.bfPct ?? null, bfSrc: wL?.meta?.bfSrc || 'CONSUMER_BIA'
    };
    const en = F.energyTargets(flat, nc, {
      med7Kg: w7,
      trainMin: ts.reduce((a, s) => a + (s.durMin || (s.dur_s || 0) / 60), 0),
      srpe: ts.reduce((a, s) => a + (s.srpe || 0) * (s.durMin || 0), 0)
    });
    Object.assign(S, {
      hrvReadiness: hrv, dailyReadiness: ready, cardioLoad: load, bodyMed7Kg: w7, energyTarget: en,
      calendar: C.projectCalendar('strip7', d0, { schedule: sched, sessions: sess, bio }),
      calRecon: C.reconcileDay(sched, sess)
    });
    emit('biometrics:daily', { ready, hrv, en });
  };

  const scoreRR = async raw => {
    const r = (await std('hrv-stats')).scoreRR(raw);
    if (r.inspect) return emit('hrv:inspect', r);
    if (r.ok && can(16)) db.put('daily_bio', {
      day: new Date().toISOString().slice(0, 10), kind: 'hrv', key: 'rmssd:ble', val: r.rmssd,
      meta: { sqi: r.sqi, durS: r.durS, lowConf: r.lowConf }
    });
    return r;
  };
  const ble = async () => {
    await hal.ble.connect(
      v => { if ((S.liveMask & 8) && v?.rr) rr.push(...v.rr); emit('ble:hr', v); },
      () => emit('ble:drop', { liveMask: S.liveMask })
    );
    hw.ble = () => hal.ble.disconnect();
  };
  const hrv = async (d = 60) => {
    rr = []; S.liveMask |= 8; if (!hw.ble) await ble();
    tHrv = setTimeout(() => { S.liveMask &= ~8; scoreRR(rr); }, d * 1e3);
  };
  const gps = async cb => {
    const { haversineM } = await std('geo-codec'); let a;
    hw.gps = hal.geo.watch(p => {
      if (p.paused) { a = null; return; }
      if (a) cb?.(haversineM({ lat: a.latitude ?? a.lat, lon: a.longitude ?? a.lon }, { lat: p.latitude ?? p.lat, lon: p.longitude ?? p.lon }));
      a = p;
    })?.stop;
  };
  const sync = async () => can(16) && hal.health.sync?.((await db.kv('backfill')) ? 7 : 60);
  const vision = async raw => {
    const F = await std('tdee-fuel'), f = await pack('foods').catch(() => []);
    const rows = Array.isArray(f?.rows) && Array.isArray(f?.cols)
      ? f.rows.map(r => Object.fromEntries(f.cols.map((k, i) => [k, r[i]])))
      : Array.isArray(f) ? f : [];
    const res = F.resolveVisionMeal(Array.isArray(raw) ? raw : [], rows.filter(x => x?.name), S.profile?.allergens || 0);
    ui.toast?.(res.blocked ? 'Unresolved meal item' : `Meal: ${res.totals.kcal} kcal`);
    return res;
  };
  const photo = async b => {
    const w = await (await std('img-hsv')).stripToWebp(b, { withHue: true });
    urls.add(URL.createObjectURL(w.blob)); await assets.put(w.blob); return w;
  };
  const barcode = () => hal.scan.barcode?.().then(x => x && vision([{ label: x, grams: 100 }]));
  const off = [
    on('db:changed', t => /bio|sess|sched|cat/.test(String(t)) && refresh()),
    on('auth:changed', () => S.auth?.user && sync()),
    on('native:action', a => a?.id === 'alarm:dismiss' && S.profile?.goals?.promptHrvOnWake && can(16) && hrv()),
    on('meal:proposed', vision), on('nutrition:plan', refresh), on('backup:restored', refresh)
  ];
  await refresh();
  const free = () => {
    clearTimeout(tHrv); hw.ble?.(); hw.gps?.(); hw.ble = hw.gps = null;
    S.liveMask &= ~8; urls.forEach(URL.revokeObjectURL); urls.clear();
  };
  return { api: { refresh, ble, hrv, gps, sync, scoreRR, vision, photo, barcode }, defer: free, dispose: () => { free(); off.forEach(f => f()); } };
}
