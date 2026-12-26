/**
 * @fileoverview Standalone sleep history browser displaying manual and wearable sleep entries with source provenance.
 * Consumes unified `wearable:sync` payloads from `cardio-sync.js`, idempotently upserting wearable sleep into SQLite `sleep_logs` while null-safely overlaying `state.wearableSleep`.
 * Coordinates with siblings via `db:changed` and `wearable:sync` listeners, emits `sleep:saved`, `sleep:edit`, and `biometrics:daily` on wearable upserts, and cleans up all subscriptions on `dispose()`.
 */
export default (ctx) => {
  const { van, tags: T, db, state, on, emit, navigate } = ctx, id = 'sleep-history';
  const { div, article, button, small, b, span } = T;
  const box = 'border:1px solid var(--bd);border-radius:8px;padding:8px;margin:6px 0';
  const row = 'display:flex;gap:6px;flex-wrap:wrap;align-items:center';
  const badge = w => `font-size:11px;padding:1px 6px;border-radius:999px;border:1px solid ${w ? 'var(--ac)' : 'var(--bd)'};color:${w ? 'var(--ac)' : 'inherit'};text-transform:uppercase`;
  const logs = van.state([]);
  let alive = true;

  const toNum = v => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
  const toDay = (v, ts) => {
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
    const d = new Date(Number.isFinite(ts) ? ts : Date.now());
    return Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
  };

  const normalizeWearable = raw => {
    if (!raw || typeof raw !== 'object') return [];
    const items = Array.isArray(raw.sleeps) ? raw.sleeps
      : Array.isArray(raw.sleep) ? raw.sleep
      : raw.sleep && typeof raw.sleep === 'object'
        ? [{ ...raw.sleep, date: raw.sleep.date ?? raw.date, day: raw.sleep.day ?? raw.day, ts: raw.sleep.ts ?? raw.ts, logId: raw.sleep.logId ?? raw.logId }]
        : [raw];
    const fromNested = Boolean(raw.sleep || raw.sleeps);
    return items.map(s => {
      if (!s || typeof s !== 'object') return null;
      const explicitSleep = fromNested || s.type === 'sleep' || s.logId != null || s.sleepDur != null || s.sleep_dur != null || s.w_dur != null || s.sleepEff != null || s.sleep_eff != null || s.w_eff != null;
      if (s.type && s.type !== 'sleep' && !explicitSleep) return null;
      const hrs = toNum(s.sleepHours ?? s.sleep_hours);
      const wDurRaw = toNum(s.w_dur ?? s.sleepDur ?? s.sleep_dur ?? s.sleepMinutes ?? (hrs != null ? hrs * 60 : null) ?? (explicitSleep || s.eff != null || s.bed || s.wake ? (s.dur ?? s.duration) : null));
      const wEff = toNum(s.w_eff ?? s.sleepEff ?? s.sleep_eff ?? s.efficiency ?? (explicitSleep || wDurRaw != null ? s.eff : null));
      if (wDurRaw == null && wEff == null) return null;
      const wDur = wDurRaw != null ? Math.round(wDurRaw) : null;
      const rawTs = toNum(s.ts ?? s.timestamp);
      const normTs = rawTs != null && rawTs > 1e8 && rawTs < 1e12 ? rawTs * 1000 : rawTs;
      const dateStr = s.date ?? s.day ?? null;
      const parsedDate = dateStr ? Date.parse(dateStr) : NaN;
      const ts = normTs ?? (Number.isFinite(parsedDate) ? parsedDate : Date.now());
      const day = toDay(dateStr, ts);
      const isNap = s.is_nap || s.isNap ? 1 : 0;
      const deterministicId = dateStr || normTs != null ? `wearable:${day}:${isNap ? 'nap' : 'main'}` : null;
      const rowId = String(s.logId ?? s.id ?? s.sessionId ?? s.syncId ?? deterministicId ?? crypto.randomUUID());
      return {
        id: rowId,
        bed: String(s.bed ?? s.bedtime ?? s.start ?? s.startTime ?? '—'),
        wake: String(s.wake ?? s.waketime ?? s.end ?? s.endTime ?? '—'),
        sol: Math.round(toNum(s.sol ?? s.latency) ?? 0),
        awk_n: Math.round(toNum(s.awk_n ?? s.awakenings) ?? 0),
        awk_m: Math.round(toNum(s.awk_m ?? s.awakeMin ?? s.awake_m) ?? 0),
        qual: toNum(s.qual ?? s.quality),
        mood: toNum(s.mood),
        dur: wDur,
        is_nap: isNap,
        w_dur: wDur,
        w_eff: wEff,
        source: 'wearable',
        ts,
        day
      };
    }).filter(Boolean);
  };

  const load = async () => {
    const rows = (await db.query('SELECT * FROM sleep_logs ORDER BY ts DESC LIMIT 60')) || [];
    if (alive) logs.val = rows;
  };

  const init = (async () => {
    await db.run(
      "CREATE TABLE IF NOT EXISTS sleep_logs(id TEXT PRIMARY KEY,bed TEXT,wake TEXT,sol INT,awk_n INT,awk_m INT,qual INT,mood INT,dur INT,is_nap INT,w_dur INT,w_eff REAL,source TEXT DEFAULT 'manual',ts INT)",
      [],
      id
    );
    try { await db.run("ALTER TABLE sleep_logs ADD COLUMN source TEXT DEFAULT 'manual'", [], id); } catch {}
    await load();
  })();

  const upsertWearable = async entry => {
    await init;
    if (!alive) return;
    await db.run(
      `INSERT INTO sleep_logs(id,bed,wake,sol,awk_n,awk_m,qual,mood,dur,is_nap,w_dur,w_eff,source,ts)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         bed=CASE WHEN sleep_logs.source='wearable' AND excluded.bed!='—' THEN excluded.bed ELSE sleep_logs.bed END,
         wake=CASE WHEN sleep_logs.source='wearable' AND excluded.wake!='—' THEN excluded.wake ELSE sleep_logs.wake END,
         sol=CASE WHEN sleep_logs.source='wearable' THEN COALESCE(excluded.sol,sleep_logs.sol) ELSE sleep_logs.sol END,
         awk_n=CASE WHEN sleep_logs.source='wearable' THEN COALESCE(excluded.awk_n,sleep_logs.awk_n) ELSE sleep_logs.awk_n END,
         awk_m=CASE WHEN sleep_logs.source='wearable' THEN COALESCE(excluded.awk_m,sleep_logs.awk_m) ELSE sleep_logs.awk_m END,
         qual=CASE WHEN sleep_logs.source='wearable' THEN COALESCE(excluded.qual,sleep_logs.qual) ELSE sleep_logs.qual END,
         mood=CASE WHEN sleep_logs.source='wearable' THEN COALESCE(excluded.mood,sleep_logs.mood) ELSE sleep_logs.mood END,
         dur=CASE WHEN sleep_logs.source='wearable' THEN COALESCE(excluded.dur,sleep_logs.dur) ELSE sleep_logs.dur END,
         w_dur=COALESCE(excluded.w_dur,sleep_logs.w_dur),
         w_eff=COALESCE(excluded.w_eff,sleep_logs.w_eff),
         source=COALESCE(NULLIF(sleep_logs.source,''),'manual'),
         ts=CASE WHEN sleep_logs.source='wearable' THEN COALESCE(excluded.ts,sleep_logs.ts) ELSE sleep_logs.ts END`,
      [entry.id, entry.bed, entry.wake, entry.sol, entry.awk_n, entry.awk_m, entry.qual, entry.mood, entry.dur, entry.is_nap, entry.w_dur, entry.w_eff, 'wearable', entry.ts],
      id
    );
    if (!alive) return;
    emit('biometrics:daily', {
      date: entry.day,
      source: 'wearable',
      logId: entry.id,
      sleepDur: entry.w_dur,
      sleepEff: entry.w_eff,
      sleep: { id: entry.id, bed: entry.bed, wake: entry.wake, dur: entry.w_dur, eff: entry.w_eff, sol: entry.sol, awk_n: entry.awk_n, awk_m: entry.awk_m, is_nap: entry.is_nap },
      ts: entry.ts
    });
  };

  const toggleNap = async r => {
    const n = r.is_nap ? 0 : 1;
    await db.run('UPDATE sleep_logs SET is_nap=? WHERE id=?', [n, r.id], id);
    await load();
    if (alive) emit('sleep:saved', { id: r.id, prev: r, next: { ...r, is_nap: n } });
  };

  const un = [
    on('db:changed', e => (e?.detail?.tag ?? e?.tag) !== id && load()),
    on('wearable:sync', async e => {
      const entries = normalizeWearable(e?.detail ?? e);
      if (!entries.length) return;
      for (const entry of entries) await upsertWearable(entry);
      await load();
    })
  ];

  const view = () => div(() => div(...(logs.val.length ? logs.val.slice(0, 15).map(r => {
    const src = r.source === 'wearable' ? 'wearable' : 'manual';
    const w = state?.wearableSleep?.val?.[r.id] || (r.w_dur != null || r.w_eff != null ? { dur: r.w_dur, eff: r.w_eff } : null);
    const dur = r.dur ?? r.w_dur ?? '—';
    const label = r.bed && r.wake && r.bed !== '—' && r.wake !== '—' ? `${r.bed}→${r.wake}` : toDay(null, r.ts);
    return article({ style: box },
      div({ style: `${row};justify-content:space-between` },
        div({ style: row }, b(`${label} (${dur}m)`), span({ style: badge(src === 'wearable') }, src)),
        div({ style: row }, button({ onclick: () => toggleNap(r) }, r.is_nap ? 'NAP' : 'PRIMARY'), button({ onclick: () => emit('sleep:edit', r) }, 'Edit'))),
      small(`SOL ${r.sol ?? 0}m · Awk ${r.awk_n ?? 0}×(${r.awk_m ?? 0}m) · Q${r.qual ?? '—'}/5 · Mood ${r.mood ?? '—'}/5`),
      w ? div(small({ style: 'color:var(--ac)' }, `Wearable: ${w.dur ?? '—'}m · ${w.eff ?? '—'}% eff`)) : '');
  }) : [small('No sleep logs yet.')])));

  return {
    id,
    view,
    dispose: () => { alive = false; un.forEach(u => u?.()); un.length = 0; },
    command: { label: 'Sleep History', group: 'Lifestyle', keywords: ['sleep', 'history'], run: () => navigate(id) }
  };
};
