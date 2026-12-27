/**
* @fileoverview Vault configuration drawer, Smart Notifications, Adaptive JITAI Reminders, Flexible Scheduling & Quiet Hours preferences, OPFS storage telemetry, PIN/biometric EXIF-stripped photo gallery, zero-cloud Store-ZIP backup/restore, and clinician summary exporter.
* - Surfaces Trystero room pairing, manual outbox flushing with dead-letter quarantine badge (`state.deadLetters`), `colorScheme` theme switching, live OPFS quota bars comparing `snap.sqlite` mirror usage against media assets, opt-in pack toggles (`window.pocketPlug.togglePack`), and 4 one-tap athlete persona presets updating packs and `localStorage.home_widgets`.
* - Embeds collapsible `"Smart Reminders (JITAI)"` (`ctx.jitai`, `kv_cfg('jitai_cfg'/'jitai_state')`), `"Notifications"` (`kv_cfg('notif_cfg')` -> `state.notifCfg`), and `"Quiet Hours & Scheduling"` (`kv_cfg('quiet_hours')` -> `state.quietHours`) panels configuring JITAI Global Daily Cap (`0–4`), Quiet Hours override, Pause All toggle, active learned time shifts/cooldowns readout, 1-tap reset (`ctx.jitai.reset()`), 5-channel delivery toggles, 1-tap DND override, `"Send Test Alert"` via `ctx.notify`, Start/End Quiet Hours pickers, `"Auto-Sync with Sleep Window"`, gap buffer (`0/15/30m`), automatic conflict shifting, critical bypasses (`wake_alarm`, `race`), and missed-workout rippling via `ctx.sched`.
* - Secures progress photos (`vault_items` `kind='photo'`) behind a SHA-256 PIN (`kv_cfg('pin_hash')`) or native companion biometric Keychain unlock, providing an explicit destructive PIN-reset purge, client-side `createImageBitmap`/`OffscreenCanvas` WebP transcoding (stripping EXIF/GPS metadata), a CSS `clip-path` split-screen comparison slider, and an opt-in backup manifest toggle.
* - Discovers all user tables dynamically via `sqlite_master` (FK-safe order) to bundle JSON dumps and OPFS media into a zero-dependency Method-0 STORE `.zip` archive with tableless bitwise CRC32, downloads raw `snap.sqlite` binaries via companion RPC, restores `.zip`/`.json` backups idempotently (`INSERT OR IGNORE`, `db:changed` + `backup:restored`), and exports 30–90d read-only clinician summaries as standalone `.html` or hidden `@media print` `<iframe>` PDF printouts.
* - Side effects: Reads/writes `kv_cfg`, `vault_items`, all discovered tables, and OPFS `assets`; requests optional Notification permission; zeroes unlocked PIN buffers, revokes photo object URLs, and locks the gallery inside `dispose()`.
 */
export default function init(ctx) {
  const { van, state, capabilities, db, assets, mesh, notify, sched, jitai, events, ui, url, defer } = ctx;
  const { tags: h, state: vState } = van;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const PACKS = ['opt-in:pro-lab', 'opt-in:studio', 'opt-in:social'];
  const DEF_NOTIF = { ch: { inapp: 1, web: 1, native: 1, mesh: 1 }, dailyCap: 3, quiet: [1320, 420], autoSleep: 1, dnd: 0, webhook: '' };
  const DEF_QUIET = { startM: 1320, endM: 420, syncSleep: true, bufferM: 15, autoShift: true, allow: ['wake_alarm', 'race'] };
  const DEF_JITAI = { capDay: 2, minGapMin: 180, quietStart: 1320, quietEnd: 420, paused: false, fired: { day: '', n: 0, ts: 0 } };
  const PERSONAS = {
    Runner: [[], ['readiness', 'cardio-recent', 'steps', 'cardio-load', 'sleep-scs']],
    'Strength Lifter': [[], ['readiness', 'strength-plan', 'muscle-readiness', 'steps', 'cardio-load']],
    'Holistic Health': [[], ['readiness', 'steps', 'sleep-scs', 'kine-plan', 'body-trend']],
    'Power User': [PACKS, ['readiness', 'cardio-load', 'cardio-recent', 'strength-plan', 'steps', 'sleep-scs']]
  };

  const quota = vState({ sqliteBytes: 0, mediaBytes: 0, usage: 0, quota: 1 });
  const jitaiCfg = vState({ ...DEF_JITAI }), jitaiMem = vState({});
  const pinHash = vState(''), photoBak = vState(false), unlocked = vState(false);
  const photos = vState([]), cmpA = vState(''), cmpB = vState(''), split = vState(50), summaryDays = vState(30);
  const photoUrls = new Map();
  let secretBuf = '';

  const sha256 = async txt => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(txt)))].map(b => b.toString(16).padStart(2, '0')).join('');
  const fmtMB = b => `${(b / 1048576).toFixed(1)} MB`;
  const fmtMin = m => `${String(Math.floor((m ?? 0) / 60) % 24).padStart(2, '0')}:${String((m ?? 0) % 60).padStart(2, '0')}`;
  const parseMin = hhmm => { const [hr, mn] = String(hhmm || '00:00').split(':').map(Number); return ((hr || 0) * 60 + (mn || 0)) % 1440; };
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dlBlob = (blob, name) => { const a = h.a({ href: url(blob), download: name }); a.click(); };

  const crc32 = u8 => {
    let c = 0xffffffff;
    for (const b of u8) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
    return (c ^ 0xffffffff) >>> 0;
  };

  const zipStore = entries => {
    const locals = [], cds = [];
    let off = 0, cdLen = 0;
    for (const { name, data } of entries) {
      const nb = enc.encode(name), crc = crc32(data), sz = data.byteLength;
      const lh = new Uint8Array(30 + nb.length), ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true); ldv.setUint16(4, 20, true); ldv.setUint16(6, 0x0800, true);
      ldv.setUint32(14, crc, true); ldv.setUint32(18, sz, true); ldv.setUint32(22, sz, true); ldv.setUint16(26, nb.length, true);
      lh.set(nb, 30); locals.push(lh, data);
      const ch = new Uint8Array(46 + nb.length), cdv = new DataView(ch.buffer);
      cdv.setUint32(0, 0x02014b50, true); cdv.setUint16(4, 20, true); cdv.setUint16(6, 20, true); cdv.setUint16(8, 0x0800, true);
      cdv.setUint32(16, crc, true); cdv.setUint32(20, sz, true); cdv.setUint32(24, sz, true);
      cdv.setUint16(28, nb.length, true); cdv.setUint32(42, off, true);
      ch.set(nb, 46); cds.push(ch); off += lh.length + sz; cdLen += ch.length;
    }
    const eo = new Uint8Array(22), edv = new DataView(eo.buffer);
    edv.setUint32(0, 0x06054b50, true); edv.setUint16(8, entries.length, true); edv.setUint16(10, entries.length, true);
    edv.setUint32(12, cdLen, true); edv.setUint32(16, off, true);
    return new Blob([...locals, ...cds, eo], { type: 'application/zip' });
  };

  const unzipStore = u8 => {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), files = {};
    let e = u8.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('Invalid ZIP archive');
    let p = dv.getUint32(e + 16, true), n = dv.getUint16(e + 10, true);
    for (let i = 0; i < n; i++) {
      const m = dv.getUint16(p + 10, true), sz = dv.getUint32(p + 20, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      const lh = dv.getUint32(p + 42, true), name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
      const off = lh + 30 + dv.getUint16(lh + 26, true) + dv.getUint16(lh + 28, true);
      if (m === 0) files[name] = u8.subarray(off, off + sz);
      p += 46 + nl + el + cl;
    }
    return files;
  };

  const refreshQuota = async () => { quota.val = await assets.quota().catch(() => quota.val); };
  const clearPhotoUrls = () => { photoUrls.forEach(u => URL.revokeObjectURL(u)); photoUrls.clear(); };
  const lockVault = () => { secretBuf = ''; unlocked.val = false; clearPhotoUrls(); photos.val = []; };

  const getNotifCfg = () => ({ ...DEF_NOTIF, ...(state.notifCfg || {}), ch: { ...DEF_NOTIF.ch, ...(state.notifCfg?.ch || {}) } });
  const getQuietCfg = () => ({ ...DEF_QUIET, ...(state.quietHours || {}), allow: [...(state.quietHours?.allow || DEF_QUIET.allow)] });

  const saveNotifCfg = async patch => {
    const cur = getNotifCfg(), next = { ...cur, ...patch, ch: { ...cur.ch, ...(patch.ch || {}) } };
    state.notifCfg = next;
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('notif_cfg',?)`, [JSON.stringify(next)], ['kv_cfg']);
  };

  const saveQuietCfg = async patch => {
    const cur = getQuietCfg(), next = { ...cur, ...patch, allow: patch.allow ? [...patch.allow] : cur.allow };
    const nNext = { ...getNotifCfg(), quiet: [next.startM, next.endM], autoSleep: next.syncSleep ? 1 : 0 };
    state.quietHours = next;
    state.notifCfg = nNext;
    await db.batch([
      [`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('quiet_hours',?)`, [JSON.stringify(next)]],
      [`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('notif_cfg',?)`, [JSON.stringify(nNext)]]
    ], ['kv_cfg']);
  };

  const saveJitaiCfg = async patch => {
    const next = { ...jitaiCfg.val, ...patch };
    jitaiCfg.val = next;
    if (jitai?.setCfg) await jitai.setCfg(patch);
    else await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('jitai_cfg',?)`, [JSON.stringify(next)], ['kv_cfg']);
  };

  const resetJitai = async () => {
    jitaiMem.val = {};
    if (jitai?.reset) await jitai.reset();
    else await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('jitai_state','{}')`, [], ['kv_cfg']);
    ui.toast('Learned reminder timings reset');
  };

  const toggleQuietAllow = (tag, checked) => {
    const set = new Set(getQuietCfg().allow);
    checked ? set.add(tag) : set.delete(tag);
    return saveQuietCfg({ allow: [...set] });
  };

  const toggleNotifCh = async (key, checked) => {
    if (key === 'web' && checked && globalThis.Notification?.permission === 'default') {
      const p = await Notification.requestPermission().catch(() => 'denied');
      if (p !== 'granted') return ui.toast('Browser notifications denied');
    }
    await saveNotifCfg({ ch: { [key]: checked ? 1 : 0 } });
  };

  const loadCfg = async () => {
    const rows = await db.query(`SELECT k,v FROM kv_cfg WHERE k IN ('pin_hash','photo_backup','notif_cfg','quiet_hours','jitai_cfg','jitai_state')`).catch(() => []);
    const map = Object.fromEntries(rows.map(r => [r.k, r.v]));
    pinHash.val = map.pin_hash || '';
    photoBak.val = map.photo_backup === '1';
    if (map.notif_cfg) {
      try { state.notifCfg = { ...DEF_NOTIF, ...JSON.parse(map.notif_cfg) }; } catch {}
    } else if (!state.notifCfg) state.notifCfg = { ...DEF_NOTIF };
    if (map.quiet_hours) {
      try { state.quietHours = { ...DEF_QUIET, ...JSON.parse(map.quiet_hours) }; } catch {}
    } else if (!state.quietHours) {
      const n = getNotifCfg();
      state.quietHours = { ...DEF_QUIET, startM: n.quiet[0], endM: n.quiet[1], syncSleep: !!n.autoSleep };
    }
    try { jitaiCfg.val = { ...DEF_JITAI, ...(jitai?.cfg || {}), ...(map.jitai_cfg ? JSON.parse(map.jitai_cfg) : {}) }; } catch {}
    try { jitaiMem.val = { ...(jitai?.state || {}), ...(map.jitai_state ? JSON.parse(map.jitai_state) : {}) }; } catch {}
  };

  const loadPhotos = async () => {
    if (!unlocked.val) return;
    const rows = await db.query(`SELECT id,ts,hash,meta FROM vault_items WHERE kind='photo' ORDER BY ts DESC`).catch(() => []);
    const list = [];
    for (const r of rows) {
      let src = photoUrls.get(r.hash);
      if (!src) {
        const f = await assets.get(r.hash).catch(() => null);
        if (f) { src = URL.createObjectURL(f); photoUrls.set(r.hash, src); }
      }
      list.push({ ...r, src, meta: JSON.parse(r.meta || '{}') });
    }
    photos.val = list;
    if (!cmpA.val && list[0]) cmpA.val = list[0].id;
    if (!cmpB.val && list[1]) cmpB.val = list[1].id;
  };

  const uploadPhoto = async file => {
    if (!file) return;
    const bmp = await createImageBitmap(file);
    const cv = new OffscreenCanvas(bmp.width, bmp.height);
    cv.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
    const webp = await cv.convertToBlob({ type: 'image/webp', quality: 0.82 });
    const hash = await assets.put(webp), day = new Date().toISOString().slice(0, 10);
    await db.exec(
      `INSERT OR IGNORE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)`,
      [crypto.randomUUID(), 'photo', Date.now(), hash, JSON.stringify({ day })],
      ['vault_items']
    );
    await Promise.all([loadPhotos(), refreshQuota()]);
    ui.toast('Photo saved (EXIF stripped)');
  };

  const destructivePinReset = async () => {
    if (!confirm('Resetting a forgotten PIN permanently deletes all encrypted progress photos. Continue?')) return;
    const rows = await db.query(`SELECT hash FROM vault_items WHERE kind='photo'`).catch(() => []);
    for (const r of rows) if (r.hash) await assets.del(r.hash);
    await db.batch([[`DELETE FROM vault_items WHERE kind='photo'`, []], [`DELETE FROM kv_cfg WHERE k='pin_hash'`, []]], ['vault_items', 'kv_cfg']);
    pinHash.val = ''; lockVault(); await refreshQuota();
    ui.toast('PIN reset and photos purged');
  };

  const discoverTables = async () => {
    const rows = await db.query(`SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`);
    return rows.filter(r => /^[a-zA-Z_]\w*$/.test(r.name)).sort((a, b) => /\bREFERENCES\b/i.test(a.sql) - /\bREFERENCES\b/i.test(b.sql));
  };

  const exportBackup = async () => {
    const tables = await discoverTables(), dump = { v: 1, ts: Date.now(), tables: {}, manifest: { photosIncluded: photoBak.val } };
    for (const { name } of tables) dump.tables[name] = await db.query(`SELECT * FROM ${name}`);
    const entries = [{ name: 'db.json', data: enc.encode(JSON.stringify(dump)) }];
    const items = (dump.tables.vault_items || []).filter(r => r.hash && (r.kind !== 'photo' || photoBak.val));
    for (const r of items) {
      const blob = await assets.get(r.hash).catch(() => null);
      if (blob) entries.push({ name: `assets/${r.hash}`, data: new Uint8Array(await blob.arrayBuffer()) });
    }
    dlBlob(zipStore(entries), `pocket-backup-${new Date().toISOString().slice(0, 10)}.zip`);
    ui.toast(`Backup exported (${entries.length - 1} assets)`);
  };

  const exportSnap = async () => {
    try {
      const raw = await mesh.rpc('db', 'exportSnap', []);
      const blob = raw instanceof Blob ? raw : new Blob(Array.isArray(raw) ? raw : [raw], { type: 'application/x-sqlite3' });
      dlBlob(blob, `snap-${new Date().toISOString().slice(0, 10)}.sqlite`);
    } catch { ui.toast('Companion offline for snap.sqlite'); }
  };

  const restoreBackup = async file => {
    if (!file) return;
    const u8 = new Uint8Array(await file.arrayBuffer());
    let dump, fileMap = {};
    if (u8[0] === 0x50 && u8[1] === 0x4b) {
      fileMap = unzipStore(u8);
      dump = JSON.parse(dec.decode(fileMap['db.json']));
      for (const [k, v] of Object.entries(fileMap)) if (k.startsWith('assets/')) await assets.put(new Blob([v]));
    } else dump = JSON.parse(dec.decode(u8));
    const schema = await discoverTables(), order = schema.map(s => s.name);
    const idTables = new Set(schema.filter(s => /\bid\s+TEXT\s+PRIMARY\s+KEY/i.test(s.sql)).map(s => s.name));
    const stmts = [], touched = [];
    for (const t of [...order, ...Object.keys(dump.tables || {}).filter(x => !order.includes(x))]) {
      const rows = dump.tables?.[t];
      if (!/^[a-zA-Z_]\w*$/.test(t) || !rows?.length) continue;
      touched.push(t);
      for (const r of rows) {
        const row = { ...r };
        if (idTables.has(t) && !row.id) row.id = crypto.randomUUID();
        const cols = Object.keys(row).filter(c => /^[a-zA-Z_]\w*$/.test(c));
        stmts.push([`INSERT OR IGNORE INTO ${t}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, cols.map(c => row[c])]);
      }
    }
    if (stmts.length) await db.batch(stmts, touched);
    events.emit('backup:restored', { tables: touched, rows: stmts.length });
    await Promise.all([loadCfg(), refreshQuota()]);
    ui.toast(`Restored ${stmts.length} rows`);
  };

  const buildClinicianHtml = async days => {
    const cutTs = Date.now() - days * 864e5, cutDay = new Date(cutTs).toISOString().slice(0, 10);
    const [bio, sess] = await Promise.all([
      db.query(`SELECT day,kind,key,val,meta FROM daily_bio WHERE day>=? ORDER BY day ASC`, [cutDay]).catch(() => []),
      db.query(`SELECT day,sport,kind,dur_s,srpe,trimp,metrics FROM sessions WHERE ts>=? AND kind!='ckpt' ORDER BY ts DESC`, [cutTs]).catch(() => [])
    ]);
    const avg = arr => arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1) : '—';
    const hrvVals = bio.filter(b => b.kind === 'hrv' && b.val != null).map(b => Math.exp(b.val));
    const rhrVals = bio.filter(b => b.kind === 'rhr' && b.val != null).map(b => b.val);
    const slpVals = bio.filter(b => b.kind === 'sleep' && b.val != null).map(b => b.val / 60);
    const dayLoad = new Map();
    for (const s of sess) dayLoad.set(s.day, (dayLoad.get(s.day) || 0) + (s.srpe || s.trimp || (s.dur_s || 0) / 60));
    let ew7 = 0, ew28 = 0;
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10), v = dayLoad.get(d) || 0;
      ew7 += (2 / 8) * (v - ew7); ew28 += (2 / 29) * (v - ew28);
    }
    const wkLoad = [...dayLoad.entries()].filter(([d]) => d >= new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)).reduce((a, [, v]) => a + v, 0);
    const rowsHtml = sess.slice(0, 60).map(s => `<tr><td>${esc(s.day)}</td><td>${esc(s.sport || s.kind)}</td><td>${Math.round((s.dur_s || 0) / 60)}m</td><td>${(s.srpe || s.trimp || 0).toFixed(0)}</td></tr>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Clinician Summary (${days}d)</title><style>
body{font:13px/1.5 system-ui,sans-serif;max-width:760px;margin:24px auto;color:#111}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0}.box{border:1px solid #ccc;border-radius:8px;padding:10px}
table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border-bottom:1px solid #ddd;padding:6px;text-align:left}
@media print{body{margin:0;max-width:none}.box{break-inside:avoid}}
</style></head><body><h1>Athlete Health & Load Summary (${days} Days)</h1>
<p>Generated ${new Date().toISOString().slice(0, 10)} · Read-only local export</p>
<div class="grid">
<div class="box"><b>HRV / RHR</b><br>${avg(hrvVals)} ms · ${avg(rhrVals)} bpm</div>
<div class="box"><b>Sleep / SCS</b><br>${avg(slpVals)} h · SCS ${state.sleepScs?.scs ?? '—'}</div>
<div class="box"><b>7d Load</b><br>${wkLoad.toFixed(0)} AU</div>
<div class="box"><b>EWMA 7d / 28d</b><br>${ew7.toFixed(1)} / ${ew28.toFixed(1)}</div>
</div><table><thead><tr><th>Date</th><th>Modality</th><th>Duration</th><th>Load</th></tr></thead><tbody>${rowsHtml || '<tr><td colspan="4">No sessions in range</td></tr>'}</tbody></table></body></html>`;
  };

  const exportClinician = async (asPdf = false) => {
    const html = await buildClinicianHtml(summaryDays.val);
    if (!asPdf) return dlBlob(new Blob([html], { type: 'text/html' }), `clinician-summary-${summaryDays.val}d.html`);
    const ifr = h.iframe({ style: 'position:fixed;width:0;height:0;border:0', srcdoc: html });
    ifr.onload = () => { ifr.contentWindow.focus(); ifr.contentWindow.print(); setTimeout(() => ifr.remove(), 2000); };
    document.body.append(ifr);
  };

  const applyPersona = async name => {
    const [packs, widgets] = PERSONAS[name];
    for (const p of PACKS) await window.pocketPlug?.togglePack(p, packs.includes(p));
    localStorage.home_widgets = JSON.stringify({ order: widgets, hidden: [] });
    ui.toast(`Applied ${name} preset`);
  };

  const renderJitaiSection = () => h.details({ class: 'pk-card' },
    h.summary(h.b('Smart Reminders (JITAI)')),
    () => {
      const c = jitaiCfg.val, mem = jitaiMem.val, now = Date.now(), today = new Date().toISOString().slice(0, 10);
      const firedN = c.fired?.day === today ? (c.fired.n || 0) : 0;
      const notes = Object.entries(mem).flatMap(([id, r]) => {
        const parts = [];
        if (r?.shiftMin) parts.push(`${r.shiftMin > 0 ? '+' : ''}${r.shiftMin}m`);
        if ((r?.coolUntil || 0) > now) parts.push(`cool ${Math.ceil((r.coolUntil - now) / 36e5)}h`);
        if ((r?.sDis || 0) >= 4) parts.push('badge-only');
        return parts.length ? [`${id}: ${parts.join(', ')}`] : [];
      });
      return h.fieldset({ style: 'border:0;padding:0;margin:8px 0 0;display:grid;gap:8px' },
        h.div({ style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
          h.label(`Daily Cap: ${c.capDay} `, h.input({ type: 'range', min: 0, max: 4, value: c.capDay, oninput: e => saveJitaiCfg({ capDay: +e.target.value }) })),
          h.label('Quiet ', h.input({ type: 'time', value: fmtMin(c.quietStart), onchange: e => saveJitaiCfg({ quietStart: parseMin(e.target.value) }) })),
          h.label('to ', h.input({ type: 'time', value: fmtMin(c.quietEnd), onchange: e => saveJitaiCfg({ quietEnd: parseMin(e.target.value) }) }))
        ),
        h.small(notes.length ? `Learned: ${notes.join(' · ')}` : `No active shifts or cooldowns (${firedN}/${c.capDay} sent today)`),
        h.div({ style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
          h.label(h.input({ type: 'checkbox', checked: !!c.paused, onchange: e => saveJitaiCfg({ paused: e.target.checked }) }), ' Pause All'),
          h.button({ type: 'button', onclick: resetJitai }, 'Reset Learned Timings')
        )
      );
    }
  );

  const renderQuietSchedSection = () => h.details({ class: 'pk-card' },
    h.summary(h.b('Quiet Hours & Scheduling')),
    () => {
      const q = getQuietCfg();
      const active = q.syncSleep && state.sleepScs?.bedM != null ? [state.sleepScs.bedM, state.sleepScs.wakeM] : [q.startM, q.endM];
      return h.div({ style: 'display:grid;gap:8px;margin-top:8px' },
        h.label(h.input({ type: 'checkbox', checked: !!q.syncSleep, onchange: e => saveQuietCfg({ syncSleep: e.target.checked }) }), ' Auto-Sync with Sleep Window'),
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.label('Quiet ', h.input({ type: 'time', value: fmtMin(active[0]), disabled: !!q.syncSleep, onchange: e => saveQuietCfg({ startM: parseMin(e.target.value) }) })),
          h.label('to ', h.input({ type: 'time', value: fmtMin(active[1]), disabled: !!q.syncSleep, onchange: e => saveQuietCfg({ endM: parseMin(e.target.value) }) }))
        ),
        h.div({ style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
          h.label('Gap Buffer ', h.select({ onchange: e => saveQuietCfg({ bufferM: +e.target.value }) },
            ...[0, 15, 30].map(m => h.option({ value: m, selected: q.bufferM === m }, `${m}m`))
          )),
          h.label(h.input({ type: 'checkbox', checked: !!q.autoShift, onchange: e => saveQuietCfg({ autoShift: e.target.checked }) }), ' Auto-Shift Conflicts')
        ),
        h.div({ style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
          h.small('Allow Bypass:'),
          ...[['wake_alarm', 'Wake Alarm'], ['race', 'Race / Fixed']].map(([tag, lbl]) =>
            h.label(h.input({ type: 'checkbox', checked: q.allow.includes(tag), onchange: e => toggleQuietAllow(tag, e.target.checked) }), ` ${lbl}`)
          )
        ),
        sched?.rippleMissed ? h.button({
          type: 'button',
          onclick: async () => { const res = await sched.rippleMissed(new Date().toISOString().slice(0, 10)); ui.toast(`Rippled ${res?.moved ?? 0} missed workouts`); }
        }, 'Ripple Missed Workouts') : null
      );
    }
  );

  const renderNotifSection = () => h.details({ class: 'pk-card' },
    h.summary(h.b('Smart Notifications')),
    () => {
      const c = getNotifCfg();
      return h.div({ style: 'display:grid;gap:8px;margin-top:8px' },
        h.label(h.input({ type: 'checkbox', checked: !!c.dnd, onchange: e => saveNotifCfg({ dnd: e.target.checked ? 1 : 0 }) }), ' Do Not Disturb (urgent timers bypass)'),
        h.div({ style: 'display:flex;gap:8px;flex-wrap:wrap' },
          ...[['inapp', 'In-App'], ['web', 'Browser/PWA'], ['native', 'Phone/Watch'], ['mesh', 'P2P Relay']].map(([k, lbl]) =>
            h.label(h.input({ type: 'checkbox', checked: !!c.ch[k], onchange: e => toggleNotifCh(k, e.target.checked) }), ` ${lbl}`)
          )
        ),
        h.label(`Daily Nudge Cap: ${c.dailyCap} `, h.input({ type: 'range', min: 1, max: 6, value: c.dailyCap, oninput: e => saveNotifCfg({ dailyCap: +e.target.value }) })),
        h.input({ type: 'url', placeholder: 'Self-hosted webhook (e.g. https://ntfy.sh/topic)', value: c.webhook || '', onchange: e => saveNotifCfg({ webhook: e.target.value.trim() }) }),
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.button({
            type: 'button',
            onclick: () => notify ? notify.send({ id: `test:${Date.now()}`, cat: 'urgent', prio: 'urgent', title: 'Pocket Hub Test Alert', body: 'Smart multi-channel delivery active.' }) : ui.toast('Notify router unavailable')
          }, 'Send Test Alert'),
          h.small('Nudges auto-mute during illness, injury, travel, or race day.')
        )
      );
    }
  );

  const renderDrawer = () => {
    refreshQuota();
    const rIn = h.input({ placeholder: 'Room ID', value: state.roomId || '' });
    const pIn = h.input({ type: 'password', placeholder: 'Room password', value: state.roomPass || '' });
    const fIn = h.input({ type: 'file', accept: '.zip,.json', style: 'display:none', onchange: e => restoreBackup(e.target.files[0]) });
    return h.div({ style: 'display:grid;gap:12px' },
      h.h3({ style: 'margin:0' }, 'Vault & Display'),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Peer Mesh & Outbox'),
        h.div({ style: 'display:flex;gap:6px' }, rIn, pIn),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ onclick: () => { state.roomId = localStorage.pk_room = rIn.value.trim(); state.roomPass = localStorage.pk_pass = pIn.value; events.emit('mesh:reconnect'); ui.toast('Reconnecting mesh'); } }, 'Pair / Reconnect'),
          h.button({ onclick: () => mesh.flush(true) }, () => `Flush Outbox${state.deadLetters ? ` (${state.deadLetters} dead)` : ''}`)
        )
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Theme & OPFS Storage'),
        h.div({ style: 'display:flex;gap:6px' }, ...['light dark', 'light', 'dark'].map(t => h.button({
          'data-on': () => (state.uiTheme || 'light dark') === t,
          onclick: () => { state.uiTheme = t; }
        }, t === 'light dark' ? 'System' : t))),
        () => {
          const q = quota.val, tot = Math.max(q.quota || 1, q.sqliteBytes + q.mediaBytes, 1);
          const sP = Math.min(100, (q.sqliteBytes / tot) * 100), mP = Math.min(100 - sP, (q.mediaBytes / tot) * 100);
          return h.div(
            h.small(`SQLite: ${fmtMB(q.sqliteBytes)} · Media: ${fmtMB(q.mediaBytes)} / ${fmtMB(q.quota)}`),
            h.div({ style: 'height:8px;background:#8883;border-radius:4px;overflow:hidden;display:flex;margin-top:4px' },
              h.div({ style: `width:${sP}%;background:#2563eb` }), h.div({ style: `width:${mP}%;background:#10b981` }))
          );
        }
      ),
      renderJitaiSection(),
      renderQuietSchedSection(),
      renderNotifSection(),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Modules, Packs & Personas'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, ...PACKS.map(p => h.button({
          'data-on': () => capabilities.has(p),
          onclick: () => window.pocketPlug?.togglePack(p)
        }, p.replace('opt-in:', '')))),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, ...Object.keys(PERSONAS).map(k => h.button({ onclick: () => applyPersona(k) }, k)))
      ),
      h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.b('Zero-Cloud Backup & Clinician Report'),
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ onclick: exportBackup }, 'Export ZIP'),
          h.button({ onclick: exportSnap }, 'snap.sqlite'),
          h.button({ onclick: () => fIn.click() }, 'Restore'), fIn
        ),
        h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
          h.select({ onchange: e => { summaryDays.val = +e.target.value; } }, ...[30, 60, 90].map(d => h.option({ value: d }, `${d}d`))),
          h.button({ onclick: () => exportClinician(false) }, 'Summary HTML'),
          h.button({ onclick: () => exportClinician(true) }, 'Print / PDF')
        )
      )
    );
  };

  const renderPhotos = () => h.div({ style: 'display:grid;gap:12px' }, () => {
    if (!unlocked.val) {
      const pIn = h.input({ type: 'password', inputmode: 'numeric', placeholder: pinHash.val ? 'Enter PIN' : 'Create Vault PIN' });
      const submit = async () => {
        secretBuf = pIn.value.trim(); pIn.value = '';
        if (secretBuf.length < 4) return ui.toast('PIN must be 4+ digits');
        const hsh = await sha256(secretBuf); secretBuf = '';
        if (!pinHash.val) {
          await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('pin_hash',?)`, [hsh], ['kv_cfg']);
          pinHash.val = hsh; unlocked.val = true; await loadPhotos();
        } else if (hsh === pinHash.val) {
          unlocked.val = true; await loadPhotos();
        } else ui.toast('Incorrect PIN');
      };
      const bioUnlock = async () => {
        try {
          if (await mesh.rpc('auth', 'unlock', ['photo_pin'])) { unlocked.val = true; await loadPhotos(); }
        } catch { ui.toast('Biometric unlock unavailable'); }
      };
      return h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.b('Progress Photos Vault (Locked)'), pIn,
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h.button({ onclick: submit }, pinHash.val ? 'Unlock' : 'Set PIN'),
          pinHash.val ? h.button({ onclick: bioUnlock }, 'Biometric Unlock') : null,
          pinHash.val ? h.button({ onclick: destructivePinReset }, 'Reset PIN (Purge)') : null
        )
      );
    }
    const upIn = h.input({ type: 'file', accept: 'image/*', style: 'display:none', onchange: e => uploadPhoto(e.target.files[0]) });
    const a = photos.val.find(p => p.id === cmpA.val), b = photos.val.find(p => p.id === cmpB.val);
    return h.div({ style: 'display:grid;gap:10px' },
      h.div({ class: 'pk-card', style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
        h.button({ onclick: () => upIn.click() }, '+ Add Photo'), upIn,
        h.label(h.input({
          type: 'checkbox', checked: photoBak.val,
          onchange: async e => { photoBak.val = e.target.checked; await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('photo_backup',?)`, [photoBak.val ? '1' : '0'], ['kv_cfg']); }
        }), ' Include in ZIP backup'),
        h.button({ style: 'margin-left:auto', onclick: lockVault }, 'Lock')
      ),
      a && b && a.src && b.src ? h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
        h.div({ style: `position:relative;aspect-ratio:3/4;max-height:360px;overflow:hidden;border-radius:8px;--split:${split.val}%` },
          h.img({ src: a.src, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover' }),
          h.img({ src: b.src, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 0 0 var(--split))' })
        ),
        h.input({ type: 'range', min: 0, max: 100, value: split, oninput: e => { split.val = +e.target.value; } })
      ) : null,
      h.div({ style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(100px,1fr));gap:8px' }, ...photos.val.map(p =>
        h.div({ class: 'pk-card', style: 'padding:6px;display:grid;gap:4px' },
          p.src ? h.img({ src: p.src, style: 'width:100%;aspect-ratio:1;object-fit:cover;border-radius:6px' }) : null,
          h.small(p.meta.day || ''),
          h.div({ style: 'display:flex;gap:4px' },
            h.button({ 'data-on': () => cmpA.val === p.id, onclick: () => { cmpA.val = p.id; } }, 'A'),
            h.button({ 'data-on': () => cmpB.val === p.id, onclick: () => { cmpB.val = p.id; } }, 'B')
          )
        )
      ))
    );
  });

  events.on('db:changed', tags => {
    if (tags.includes('*') || tags.includes('kv_cfg')) loadCfg();
    if (unlocked.val && (tags.includes('*') || tags.includes('vault_items'))) loadPhotos();
  });
  events.on('vault:backup', exportBackup);
  defer(lockVault);
  loadCfg(); refreshQuota();

  return {
    facets: [
      { kind: 'drawer', id: 'vault', title: 'Vault', badge: () => state.deadLetters || 0, render: renderDrawer },
      { kind: 'tab', id: 'vault-photos', pillar: 'Body/More', title: 'Photos', render: renderPhotos },
      { kind: 'action', id: 'vault-backup-cmd', title: 'Backup', run: exportBackup }
    ],
    dispose: lockVault
  };
}
