/**
 * @fileoverview Standalone sleep logger and editor cartridge that calculates net sleep duration and midpoint from bedtime, wake time, onset latency, and awakenings, automatically tagging entries under 240 minutes as naps.
 * Persists and updates records idempotently in the SQLite `sleep_logs` table while remaining completely air-gapped from sibling cartridges.
 * Pre-fills bedtime and wake time from the latest synced wearable record when available, listens for `sleep:edit` and wearable sync events, emits `sleep:saved` and `biometrics:daily` payloads for downstream modules, and unregisters all listeners on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, state, toast, on, emit, navigate } = ctx, id = 'sleep-entry';
  const { div, button, input, label, small, b } = T;
  const DEF = { bed: '23:00', wake: '07:00', sol: 15, awk_n: 0, awk_m: 0, qual: 4, mood: 4, is_nap: null };
  const ks = ['bed', 'wake', 'sol', 'awk_n', 'awk_m', 'qual', 'mood'];
  const f = { ...DEF };
  const ed = van.state(null), rev = van.state(0), wHint = van.state(null);
  let disposed = false, dirtyBed = false, dirtyWake = false, wCache = null;

  const tm = s => { const [h, m] = (s || '0:0').split(':'); return ((+h * 60 + +m) % 1440 + 1440) % 1440; };
  const fm = m => { const t = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
  const toHM = v => {
    if (v == null || v === '') return null;
    if (typeof v === 'string') {
      const m = v.trim().match(/^(\d{1,2}):(\d{2})/);
      if (m) return `${String(+m[1] % 24).padStart(2, '0')}:${m[2]}`;
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : fm(d.getHours() * 60 + d.getMinutes());
    }
    if (typeof v === 'number' && Number.isFinite(v)) {
      if (v >= 0 && v < 1440) return fm(v);
      const d = new Date(v < 1e12 ? v * 1000 : v);
      return Number.isNaN(d.getTime()) ? null : fm(d.getHours() * 60 + d.getMinutes());
    }
    return null;
  };
  const normW = x => {
    const s = x?.sleep ?? x;
    if (!s || typeof s !== 'object') return null;
    const wDur = +(s.w_dur ?? s.sleep_min ?? s.dur ?? s.duration_min ?? 0) || 0;
    const ts = +(s.ts ?? s.synced_at ?? s.updated_at ?? s.end_ts ?? 0) || 0;
    let bed = toHM(s.bed ?? s.bedtime ?? s.sleep_start ?? s.start_time ?? s.start_ts ?? s.start);
    let wake = toHM(s.wake ?? s.waketime ?? s.sleep_end ?? s.end_time ?? s.end_ts ?? s.end);
    if (!bed && wake && wDur > 0) bed = fm(tm(wake) - wDur);
    if (!wake && bed && wDur > 0) wake = fm(tm(bed) + wDur);
    if (!bed && !wake && wDur > 0 && ts > 0) {
      const ms = ts < 1e12 ? ts * 1000 : ts;
      wake = toHM(ms);
      bed = toHM(ms - wDur * 60000);
    }
    return (bed || wake) ? { bed, wake, ts } : null;
  };

  const init = db.run(
    'CREATE TABLE IF NOT EXISTS sleep_logs(id TEXT PRIMARY KEY,bed TEXT,wake TEXT,sol INT,awk_n INT,awk_m INT,qual INT,mood INT,dur INT,is_nap INT,w_dur INT,w_eff REAL,ts INT)',
    [],
    id
  );

  const getLatestWearable = async () => {
    await init;
    const cands = [];
    if (wCache) cands.push(wCache);
    const stW = normW(state?.wearable_sleep ?? state?.wearable?.sleep ?? state?.wearable);
    if (stW) cands.push(stW);
    try {
      const row = (await db.query('SELECT bed,wake,w_dur,w_eff,ts FROM sleep_logs WHERE w_dur IS NOT NULL OR w_eff IS NOT NULL ORDER BY ts DESC LIMIT 1'))?.[0];
      const w = normW(row);
      if (w) cands.push(w);
    } catch {}
    try {
      const tbls = await db.query("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('wearable_sleep','wearable_logs','wearable_sync','health_sleep')");
      for (const t of (tbls || [])) {
        const row = (await db.query(`SELECT * FROM ${t.name} ORDER BY rowid DESC LIMIT 1`))?.[0];
        const w = normW(row);
        if (w) cands.push(w);
      }
    } catch {}
    if (!cands.length) return null;
    cands.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    return cands[0];
  };

  const applyWearable = async (force = false) => {
    const w = await getLatestWearable();
    if (disposed || !w) return;
    wHint.val = w;
    let changed = false;
    if (w.bed && (force || !f.bed || (!dirtyBed && f.bed === DEF.bed))) { f.bed = w.bed; changed = true; }
    if (w.wake && (force || !f.wake || (!dirtyWake && f.wake === DEF.wake))) { f.wake = w.wake; changed = true; }
    if (changed) rev.val++;
  };

  const resetForm = () => {
    Object.assign(f, DEF);
    ed.val = null;
    dirtyBed = false;
    dirtyWake = false;
    rev.val++;
    applyWearable(false);
  };

  const save = async () => {
    await init;
    if (disposed) return;
    const lid = ed.val || crypto.randomUUID();
    const p = (await db.query('SELECT * FROM sleep_logs WHERE id=?', [lid]))?.[0] || null;
    const bedM = tm(f.bed), wakeM = tm(f.wake);
    const tib = (wakeM - bedM + 1440) % 1440;
    const sol = Math.max(0, +f.sol || 0), awkM = Math.max(0, +f.awk_m || 0);
    const dur = Math.max(0, tib - sol - awkM);
    const effSol = Math.min(sol, tib);
    const midMin = ((Math.round(bedM + effSol + Math.max(0, tib - effSol) / 2) % 1440) + 1440) % 1440;
    const nap = f.is_nap ?? (dur < 240 ? 1 : 0), cl = v => Math.max(1, Math.min(5, +v || 3));
    const ts = p?.ts || Date.now();
    const r = { bed: f.bed, wake: f.wake, sol, awk_n: Math.max(0, +f.awk_n || 0), awk_m: awkM, qual: cl(f.qual), mood: cl(f.mood), dur, is_nap: nap ? 1 : 0 };
    await db.run(
      'INSERT INTO sleep_logs(id,bed,wake,sol,awk_n,awk_m,qual,mood,dur,is_nap,w_dur,w_eff,ts) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET bed=excluded.bed,wake=excluded.wake,sol=excluded.sol,awk_n=excluded.awk_n,awk_m=excluded.awk_m,qual=excluded.qual,mood=excluded.mood,dur=excluded.dur,is_nap=excluded.is_nap,w_dur=COALESCE(excluded.w_dur,sleep_logs.w_dur),w_eff=COALESCE(excluded.w_eff,sleep_logs.w_eff),ts=excluded.ts',
      [lid, r.bed, r.wake, r.sol, r.awk_n, r.awk_m, r.qual, r.mood, r.dur, r.is_nap, p?.w_dur ?? null, p?.w_eff ?? null, ts],
      id
    );
    emit('sleep:saved', { id: lid, prev: p, next: r });
    emit('biometrics:daily', {
      source: id,
      id: lid,
      date: new Date(ts).toISOString().slice(0, 10),
      ts,
      sleep_min: dur,
      midpoint: fm(midMin),
      midpoint_min: midMin,
      onset_latency: r.sol,
      quality: r.qual,
      is_nap: !!r.is_nap
    });
    resetForm();
    toast(`${nap ? 'NAP' : 'Primary'} logged (${dur}m).`, 'Sleep');
  };

  const onWearable = e => {
    const w = normW(e?.detail ?? e);
    if (!w || disposed) return;
    wCache = w;
    wHint.val = w;
    if (!ed.val) applyWearable(false);
  };

  const offs = [
    on('sleep:edit', async e => {
      const raw = e?.detail ?? e;
      if (!raw?.id || disposed) return;
      await init;
      if (disposed) return;
      const row = (await db.query('SELECT * FROM sleep_logs WHERE id=?', [raw.id]))?.[0] || {};
      const r = { ...row, ...raw };
      const hasBed = Boolean(r.bed), hasWake = Boolean(r.wake);
      Object.assign(f, DEF, r);
      dirtyBed = hasBed;
      dirtyWake = hasWake;
      ed.val = r.id;
      rev.val++;
      navigate(id);
      const w = await getLatestWearable();
      if (disposed || !w) return;
      wHint.val = w;
      let changed = false;
      if (!hasBed && w.bed) { f.bed = w.bed; changed = true; }
      if (!hasWake && w.wake) { f.wake = w.wake; changed = true; }
      if (changed) rev.val++;
    }),
    on('wearable:synced', onWearable),
    on('wearable:sleep', onWearable)
  ];

  applyWearable(false);

  const view = () => div({ style: 'border:1px solid var(--bd);padding:8px;border-radius:8px' }, b(() => ed.val ? 'Edit Sleep' : 'Log Sleep'), () => {
    ed.val; rev.val;
    const w = wHint.val;
    return div(
      { style: 'display:flex;gap:6px;flex-wrap:wrap;margin:6px 0;align-items:center' },
      ...ks.map((k, i) => label(k, input({
        type: i < 2 ? 'time' : 'number',
        value: f[k],
        style: i < 2 ? '' : 'width:52px',
        oninput: e => {
          f[k] = e.target.value;
          if (k === 'bed') dirtyBed = true;
          if (k === 'wake') dirtyWake = true;
        }
      }))),
      button({ onclick: save }, 'Save'),
      ed.val ? button({ onclick: resetForm }, 'Cancel') : '',
      w ? button({ onclick: () => { dirtyBed = true; dirtyWake = true; applyWearable(true); } }, `Wearable ${w.bed || '--:--'}-${w.wake || '--:--'}`) : ''
    );
  }, small('Auto-tags <240m as NAP.'));

  const dispose = () => {
    disposed = true;
    offs.forEach(u => u?.());
    offs.length = 0;
  };

  return {
    id,
    view,
    dispose,
    command: { label: 'Log Sleep', group: 'Lifestyle', keywords: ['sleep', 'nap'], run: () => { if (!ed.val) applyWearable(false); navigate(id); } }
  };
};
