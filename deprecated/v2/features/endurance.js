/**
 * @fileoverview Unified cardio training cartridge covering HR zones, live/interval recording, flexible Quiet-Hours-aware scheduling, quick logging, paginated CRUD, OSM map editing, running/multi-sport PBs, FIT/GPX/TCX I/O, Adaptive JITAI reminders, Master Profile / Staged JIT / Adaptive Refresh integration, Unified Cross-Platform Entitlements, Contextual Paywalls, Calendar deep-launch hooks, null-safe Energy/Macro/Hydration ("Today's Fuel & Fluid") badge integration, and Cryptographic RBAC.
 *
 * - Enforces kernel RBAC bitmasks (`ctx.can`: `READ_BIO=1`, `READ_SESS=2`, `WRITE_PLAN=4`, `MESH_POST=8`, `WRITE_OWN=16`) across all UI facets, SQLite mutations, and background alarms: owners (`WRITE_OWN`) control live recording, imports, profile calibration, and session CRUD; delegated coaches (`WRITE_PLAN`) can author and schedule interval workouts into `catalog`/`schedule` without mutating personal history or triggering local device alarms; read-only clinicians (`READ_SESS`) inspect telemetry, routes, PBs, and free session summaries with zero write surface.
 * - Integrates with the Unified Entitlement Engine (`ctx.entitle.gate` / `ctx.capabilities`) and Contextual Paywall Placement: keeps live recording, BLE/GPS, PBs, OSM map editing, FIT/GPX/TCX import, and single-session basic summary export on the `free` tier, while gating single/active/date-range `.GPX 1.1` (`gpxtpx` HR/cadence/power) and `.TCX` (lap splits) export behind `opt-in:pro-lab` (`src: 'batch_export'`) with active-workout paywall immunity (`state.cardioActive` / `state.cardioLive`).
 * - Reads HR zone and privacy settings directly from Master Profile (`state.profile` / `kv_cfg('profile')`, never duplicating `cardio_prof`), hydrates 14d median RHR from `daily_bio` when `hr.rhr` is null, gates zone setup via `ctx.profile.ensure(['bio.birthYear','hr.max'])` (plus `['hr.rhr']` for Karvonen HRR when no RHR history exists) with Talk-Test RPE fallback, and proposes HRmax (sustained 10s rolling HR >= `hr.max + 3`) and LTHR (20m steady effort × 0.95 shift >= 3 bpm) adaptive refreshes via `ctx.profile.propose` (with `ctx.jitai` / `ctx.notify` fallback).
 * - Drives live cardio recording and compact-notation interval plans (`catalog` `kind='interval'`, scheduled via `ctx.sched.plan` into `schedule` `kind='cardio'` with `dur_m` feeding the +500 ml/hr hydration offset) via `ctx.clock`, 5-zone `Uint32Array` accumulation, Edwards TRIMP, manual laps, audio ducking/cues, haptics, lock-screen `liveActivity`, singleton `ckpt_active` crash recovery, and 1-tap CR-10 RPE saving (`sessions` `kind='cardio'` with `srpe` feeding carb periodization) with automatic schedule reconciliation (`done` + `sessionId` marking or `ctx.sched.rippleMissed`).
 * - Null-safely reads `state.energyTarget` (gated on `READ_BIO`, zero import/write coupling to `physiology.js`) to render today's compact carb-periodization badge (`High-Carb Day` / `Base`) and direct beverage hydration target (`fluidMl`) inside the active workout header and read-only clinician status bar.
 * - Handles Unified Calendar deep-launch payloads via `nav:change` / `state.pendingLaunch` (`launch.kind === 'cardio'`): hydrates scheduled `catalog` intervals (applying optional `spec.loadMul` zone/rep/duration scaling), clears `state.pendingLaunch`, and stamps the exact `sched_id` row `status:'done'` + `sessionId` on save (persisted across `ckpt_active` crash recovery).
 * - Routes scheduled daily cardio workout reminders through `ctx.jitai.propose({ id: 'workout', ... })` with readiness-modulated copy (swapping high-intensity prompts to mobility/Z1 recovery when `state.dailyReadiness?.tier === 'low'`), auto-fulfills pending workout reminders via `ctx.jitai.record('workout', 'acted')` on completion, and relays `notify:action` / `native:action` outcomes back into JITAI telemetry.
 * - Pairs a 2-tap quick workout logger with a SQL-paginated (`LIMIT 25 OFFSET ?`) filterable activity log, Home recent-activity widget, in-place sheet editing, 8-second deferred Undo deletion flushed deterministically on `dispose()`, paired SVG route/elevation plots, zero-library Web Mercator OSM slippy-tile map editing, sliding-window Haversine running & multi-sport PBs (`challenge:proof` gated on `MESH_POST` and `state.profile.privacy.cohortShare`), and zero-dependency `.FIT`/`.GPX`/`.TCX` I/O.
 */
export default function init(ctx) {
  const { van, state, db, assets, mesh, share, audio, ui, clock, notify, sched, jitai, entitle, capabilities, profile, events, url, wake, defer } = ctx;
  const { tags: h, state: vState } = van;

  const PERM = { READ_BIO: 1, READ_SESS: 2, WRITE_PLAN: 4, MESH_POST: 8, WRITE_OWN: 16, VAULT_SEC: 32 };
  const PRO_CAP = 'opt-in:pro-lab';
  const SPORTS = ['run', 'cycle', 'swim', 'row', 'walk'];
  const FIT_SPORT = { 1: 'run', 2: 'cycle', 5: 'swim', 11: 'walk', 15: 'row' };
  const TALK = ['Easy nose breathing', 'Full sentences', 'Short phrases', 'Few words', 'All-out'];
  const RUN_DISTS = [['1K', 1e3], ['5K', 5e3], ['10K', 1e4], ['HM', 21097.5], ['FM', 42195]];
  const TPLS = [
    ['tpl_thresh', 'Threshold 4x4m', '4x(240@4:Threshold,120@2:Easy)'],
    ['tpl_vo2', 'VO2 8x1m', '8x(60@5:VO2,60@1:Jog)'],
    ['tpl_base', 'Aerobic 30m', '1x(1800@2:Base)']
  ];

  const authRev = vState(0);
  const energyRev = vState(0);
  const can = mask => (authRev.val, state.activeRole, ctx.can ? Boolean(ctx.can(mask)) : true);
  const hasCap = cap => (authRev.val, entitle?.has ? entitle.has(cap) : (capabilities?.has ? capabilities.has(cap) : true));
  const gate = (cap, meta, fn) => {
    const payload = { cap, activeWorkout: Boolean(state.cardioLive || state.cardioActive), ...meta };
    if (entitle?.gate) return entitle.gate(cap, payload, fn);
    if (capabilities?.has && !capabilities.has(cap)) return events.emit('paywall:open', payload);
    return fn();
  };

  const curYear = () => new Date().getFullYear();
  const isoDay = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);
  const fmtT = s => { const a = Math.max(0, Math.round(s)), m = (a / 60) | 0; return m >= 60 ? `${(m / 60) | 0}:${String(m % 60).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}` : `${m}:${String(a % 60).padStart(2, '0')}`; };
  const fmtM = m => `${String(((m ?? 0) / 60) | 0).padStart(2, '0')}:${String((m ?? 0) % 60).padStart(2, '0')}`;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const jParse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
  const cohortShareOn = () => Boolean(state.profile?.privacy?.cohortShare ?? state.cohortShare);
  const hav = (a, b) => {
    const R = 6371e3, dLat = (b[0] - a[0]) * Math.PI / 180, dLon = (b[1] - a[1]) * Math.PI / 180;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  };

  const fuelBadge = () => {
    energyRev.val; authRev.val;
    if (!can(PERM.READ_BIO)) return '';
    const et = state.energyTarget;
    if (!et || !(et.fluidMl > 0 || et.carbDay)) return '';
    const high = et.carbDay === 'high';
    const carb = high ? 'High-Carb Day' : 'Base';
    const fluid = et.fluidMl > 0 ? `${Math.round(et.fluidMl)} ml fluid` : '';
    const tip = [
      et.fluidLabel || 'Direct Fluid / Beverage Target (excludes ~20% water from food)',
      et.c != null ? `${Math.round(et.c)}g carbs` : '',
      et.kcal != null ? `${Math.round(et.kcal)} kcal` : ''
    ].filter(Boolean).join(' · ');
    return h.small(
      {
        class: 'pk-pill',
        'data-fuel': high ? 'high' : 'base',
        title: tip,
        style: `padding:2px 7px;border-radius:999px;border:1px solid ${high ? '#10b98188' : '#8884'};background:${high ? '#10b98118' : 'transparent'};white-space:nowrap`
      },
      [carb, fluid].filter(Boolean).join(' · ')
    );
  };

  const schedNotify = req => (sched?.notify ? sched.notify(req) : notify?.schedule(req));
  const lowReadiness = () => state.dailyReadiness?.tier === 'low';
  let lastProposedSch = '', lastCalKey = '', lastHydratedRhr = null;

  const queryDaySchedule = async day => db.query(
    `SELECT id,day,start_m,tpl_id,spec FROM schedule WHERE day=? AND kind='cardio' ORDER BY start_m ASC`, [day]
  ).catch(() => db.query(`SELECT id,day,tpl_id,spec FROM schedule WHERE day=? AND kind='cardio'`, [day]).catch(() => []));

  const proposeWorkout = (placed, name, steps) => {
    if (!can(PERM.WRITE_OWN)) return;
    const sp = jParse(placed.spec, placed.spec || {});
    const m0 = placed.start_m ?? sp.start_m ?? 450, low = lowReadiness();
    const title = low ? 'Recovery Swap: Easy Mobility / Z1 Walk' : `Interval Workout: ${name}`;
    const body = low
      ? `Readiness is low — consider swapping "${name}" for light aerobic recovery.`
      : (steps || 'Scheduled cardio session ready.');
    const data = { intervalId: placed.id, name, steps, lowReadiness: low };
    if (jitai?.propose) {
      return jitai.propose({
        id: 'workout', prio: 2, baseMin: m0, scheduleOnly: true, title, body, data,
        ctxGate: s => !s.cardioLive && !s.cardioActive
      });
    }
    const at = new Date(`${placed.day}T00:00:00`).getTime() + m0 * 6e4;
    if (at > Date.now()) {
      return schedNotify({
        id: `intv:${placed.id}`, tag: 'cardio_interval', cat: 'nudge', prio: 'normal', at,
        title, body, actions: ['OPEN', 'SNOOZE'], data
      });
    }
  };

  const syncTodaySchedule = async () => {
    if (!can(PERM.WRITE_OWN)) return;
    const day = isoDay(), rows = await queryDaySchedule(day);
    const open = rows.find(r => jParse(r.spec, {}).status !== 'done');
    if (!open) return;
    const key = `${day}:${open.id}:${lowReadiness()}`;
    if (key === lastProposedSch) return;
    lastProposedSch = key;
    const sp = jParse(open.spec, {});
    await proposeWorkout(open, sp.title || open.tpl_id || 'Cardio', sp.steps || '');
  };

  const reconcileSchedule = async (day, sport, sessionId = null, schedId = null) => {
    if (!can(PERM.WRITE_OWN) && !can(PERM.WRITE_PLAN)) return;
    let open = schedId ? (await db.query(`SELECT id,day,tpl_id,spec FROM schedule WHERE id=? AND kind='cardio'`, [schedId]).catch(() => []))[0] : null;
    if (open && jParse(open.spec, {}).status === 'done') open = null;
    if (!open) {
      const rows = await queryDaySchedule(day);
      open = rows.find(r => jParse(r.spec, {}).status !== 'done');
    }
    if (open) {
      const sp = { ...jParse(open.spec, {}), status: 'done', completedSport: sport, ...(sessionId ? { sessionId } : {}) };
      await db.exec(`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify(sp), open.id], ['schedule']).catch(() => {});
      notify?.cancel(`intv:${open.id}`);
    } else if (can(PERM.WRITE_OWN)) {
      await sched?.rippleMissed?.(day);
    }
    if (day === isoDay() && can(PERM.WRITE_OWN)) jitai?.record?.('workout', 'acted', { sport, auto: true });
  };

  // --- 1. ZONES, MASTER PROFILE, JIT & ADAPTIVE REFRESH ---
  const readHrProf = (mp = state.profile) => {
    const bio = mp?.bio || {}, hr = mp?.hr || {};
    const age = bio.birthYear ? Math.max(10, Math.min(105, curYear() - bio.birthYear)) : null;
    const hrMax = hr.max ?? (age ? Math.round(208 - 0.7 * age) : 187);
    const rhr = hr.rhr ?? 58;
    const lthr = hr.lthr ?? Math.round(hrMax * 0.89);
    const model = hr.model || 'tanaka';
    const manual = Array.isArray(hr.zones) && hr.zones.length === 5 ? hr.zones : null;
    return {
      birthYear: bio.birthYear ?? null,
      age, model, hrMax, rhr, lthr, manual,
      rawMax: hr.max ?? null, rawRhr: hr.rhr ?? null, rawLthr: hr.lthr ?? null
    };
  };

  const prof = vState(readHrProf());
  const calNudge = vState(null);
  const zonesFallback = vState(false);
  let lastProfJson = '', hasBioRhr = false;

  const zoneBounds = (p = prof.val) => {
    if (p.manual?.length === 5) return p.manual;
    const pcts = p.model === 'lthr' ? [0.81, 0.89, 0.93, 0.99, 1.15] : [0.6, 0.7, 0.8, 0.9, 1];
    const base = p.model === 'hrr' ? (p.rhr || 58) : 0;
    const span = p.model === 'lthr' ? (p.lthr || Math.round(p.hrMax * 0.89)) : (p.hrMax - base);
    return pcts.map(k => Math.round(base + k * span));
  };
  const hrZone = (hr, p = prof.val) => {
    const b = zoneBounds(p);
    for (let i = 0; i < 4; i++) if (hr <= b[i]) return i;
    return 4;
  };

  const fetchBioRhr = async () => {
    if (!can(PERM.READ_BIO)) return null;
    const rhrRows = await db.query(`SELECT val FROM daily_bio WHERE kind='rhr' AND val>0 ORDER BY day DESC LIMIT 14`).catch(() => []);
    if (!rhrRows.length) return null;
    const s = rhrRows.map(r => r.val).sort((a, b) => a - b);
    return Math.round(s[s.length >> 1]);
  };

  const saveProf = async (next, src = 'manual') => {
    if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only profile');
    const patch = {};
    const merged = { ...prof.val, ...next };
    if ('birthYear' in next) {
      patch['bio.birthYear'] = next.birthYear || null;
      merged.age = next.birthYear ? Math.max(10, Math.min(105, curYear() - next.birthYear)) : null;
      if (!('hrMax' in next) && next.birthYear) {
        merged.hrMax = Math.round(208 - 0.7 * merged.age);
        patch['hr.max'] = merged.hrMax;
        merged.rawMax = merged.hrMax;
      }
    }
    if ('model' in next) patch['hr.model'] = next.model;
    if ('hrMax' in next) { patch['hr.max'] = next.hrMax; merged.rawMax = next.hrMax; }
    if ('rhr' in next) { patch['hr.rhr'] = next.rhr; merged.rawRhr = next.rhr; }
    if ('lthr' in next) { patch['hr.lthr'] = next.lthr; merged.rawLthr = next.lthr; }
    if ('manual' in next) patch['hr.zones'] = next.manual;
    const sig = JSON.stringify({ ...merged, zones: zoneBounds(merged) });
    if (!Object.keys(patch).length || sig === lastProfJson) return;
    lastProfJson = sig;
    prof.val = merged;
    if (profile?.patch) {
      await profile.patch(patch, src);
    } else {
      state.cardioProf = { ...merged, zones: zoneBounds(merged) };
    }
  };

  const loadProf = async () => {
    const p = readHrProf(state.profile);
    const medRhr = await fetchBioRhr();
    hasBioRhr = medRhr != null;
    if (hasBioRhr && p.rawRhr == null) {
      p.rhr = medRhr;
      if (can(PERM.WRITE_OWN) && profile?.patch && lastHydratedRhr !== medRhr) {
        lastHydratedRhr = medRhr;
        await profile.patch({ 'hr.rhr': medRhr }, 'wearable');
        p.rawRhr = medRhr;
      }
    }
    lastProfJson = JSON.stringify({ ...p, zones: zoneBounds(p) });
    prof.val = p;
    if (!profile) state.cardioProf = { ...p, zones: zoneBounds(p) };
    if (p.rawMax != null || p.birthYear != null) zonesFallback.val = false;
    if (calNudge.val) {
      if (calNudge.val.path === 'hr.max' && p.hrMax >= calNudge.val.val) calNudge.val = null;
      else if (calNudge.val.path === 'hr.lthr' && Math.abs(p.lthr - calNudge.val.val) < 3) calNudge.val = null;
    }
  };

  const ensureZones = async (model = prof.val.model) => {
    if (!can(PERM.WRITE_OWN) || !profile?.ensure) return true;
    const ok = await profile.ensure(['bio.birthYear', 'hr.max'], { why: 'Needed for your 5 HR zones' });
    if (ok) await loadProf();
    else zonesFallback.val = prof.val.rawMax == null && prof.val.birthYear == null;
    if (model === 'hrr' && prof.val.rawRhr == null && !hasBioRhr) {
      const medRhr = await fetchBioRhr();
      hasBioRhr = medRhr != null;
      if (hasBioRhr) {
        await saveProf({ rhr: medRhr }, 'wearable');
        return ok;
      }
      const rhrOk = await profile.ensure(['hr.rhr'], { why: 'Needed for Karvonen HRR zones' });
      if (rhrOk) await loadProf();
      return ok && rhrOk;
    }
    return ok;
  };

  const onModelChange = async (nextModel, selEl) => {
    if (nextModel === 'hrr' && prof.val.rawRhr == null) {
      const medRhr = await fetchBioRhr();
      hasBioRhr = medRhr != null;
      if (hasBioRhr) {
        await saveProf({ model: 'hrr', rhr: medRhr }, 'manual');
        return;
      }
      if (can(PERM.WRITE_OWN) && profile?.ensure) {
        const ok = await profile.ensure(['hr.rhr'], { why: 'Needed for Karvonen HRR zones' });
        if (ok) {
          await loadProf();
          await saveProf({ model: 'hrr' }, 'manual');
          return;
        }
        if (selEl) selEl.value = prof.val.model;
        ui.toast('Skipped RHR — keeping current zone model');
        return;
      }
    }
    await saveProf({ model: nextModel }, 'manual');
  };

  const evaluateHrRefresh = (pts, durS, hrAvg) => {
    if (!can(PERM.WRITE_OWN)) return;
    const p = readHrProf(state.profile);
    const hrPts = (pts || []).filter(x => x && x[4] >= 35 && x[4] <= 235 && Number.isFinite(x[3]));
    let peak10s = 0, best20mAvg = 0;

    if (hrPts.length >= 2) {
      for (let i = 0, j = 0, sum = 0; j < hrPts.length; j++) {
        sum += hrPts[j][4];
        while (i < j && (hrPts[j][3] - hrPts[i + 1][3]) >= 10000) { sum -= hrPts[i][4]; i++; }
        if (j > i && (hrPts[j][3] - hrPts[i][3]) >= 10000) {
          const avg = sum / (j - i + 1);
          if (avg > peak10s) peak10s = avg;
        }
      }
      for (let i = 0, j = 0, sum = 0, sum2 = 0; j < hrPts.length; j++) {
        const v = hrPts[j][4]; sum += v; sum2 += v * v;
        while (i < j && (hrPts[j][3] - hrPts[i + 1][3]) >= 1200000) {
          const old = hrPts[i][4]; sum -= old; sum2 -= old * old; i++;
        }
        const n = j - i + 1, span = hrPts[j][3] - hrPts[i][3];
        if (n >= 10 && span >= 1190000) {
          const mean = sum / n;
          const cv = mean > 0 ? Math.sqrt(Math.max(0, sum2 / n - mean * mean)) / mean : 1;
          if (cv <= 0.08 && mean >= p.hrMax * 0.72 && mean > best20mAvg) best20mAvg = mean;
        }
      }
    }
    if (!best20mAvg && durS >= 1200 && hrAvg >= p.hrMax * 0.72 && hrAvg <= 225) best20mAvg = hrAvg;

    const pk = peak10s ? Math.round(peak10s) : 0;
    const lthrEst = best20mAvg ? Math.round(best20mAvg * 0.95) : 0;
    let proposal = null;
    if (pk >= p.hrMax + 3) {
      proposal = {
        path: 'hr.max', field: 'hrMax', val: pk,
        title: `New HRmax Detected (${pk} bpm)`,
        reason: `Sustained 10s HR (${pk} bpm) exceeded hr.max (${p.hrMax} bpm).`
      };
    } else if (lthrEst > 0 && Math.abs(lthrEst - p.lthr) >= 3) {
      proposal = {
        path: 'hr.lthr', field: 'lthr', val: lthrEst,
        title: `LTHR Calibration Shift (${lthrEst} bpm)`,
        reason: `20m steady effort × 0.95 suggests LTHR ${lthrEst} bpm (current ${p.lthr} bpm).`
      };
    }
    if (!proposal) return;
    const day = isoDay(), ck = `${day}:${proposal.path}:${proposal.val}`;
    if (ck === lastCalKey) return;
    lastCalKey = ck;
    calNudge.val = { path: proposal.path, field: proposal.field, val: proposal.val, msg: proposal.reason };
    const data = { kind: 'zone-cal', path: proposal.path, field: proposal.field, val: proposal.val };
    if (profile?.propose) {
      profile.propose(proposal.path, proposal.val, proposal.reason, 2);
    } else if (jitai?.propose) {
      jitai.propose({ id: 'cardio_cal', prio: 2, title: proposal.title, body: proposal.reason, data });
    } else {
      notify?.send({ id: `cal:${proposal.field}:${day}`, dedupKey: `cal:${proposal.field}:${day}`, cat: 'nudge', prio: 'normal', title: proposal.title, body: proposal.reason, actions: ['OPEN'], data });
    }
  };

  // --- 2. INTERVALS, LIVE RECORDER & CRASH RECOVERY ---
  const parseSpec = str => {
    const out = [], seg = s => s.split(',').forEach(t => {
      const m = t.trim().match(/^(\d+)@([1-5]):?(.*)$/);
      if (m) out.push({ dur: +m[1], z: +m[2], label: m[3] || `Z${m[2]}` });
    });
    for (const part of String(str || '').split(';')) {
      const r = part.trim().match(/^(\d+)x\((.+)\)$/i);
      if (r) for (let i = 0; i < +r[1]; i++) seg(r[2]);
      else seg(part);
    }
    return out;
  };
  const scaleSpec = (str, mul) => {
    const k = Number(mul);
    if (!str || !Number.isFinite(k) || k <= 0 || Math.abs(k - 1) < 0.01) return str;
    const scSeg = (s, scDur) => s.split(',').map(t => {
      const m = t.trim().match(/^(\d+)@([1-5]):?(.*)$/);
      if (!m) return t.trim();
      const dur = scDur ? Math.max(30, Math.round(+m[1] * k)) : +m[1];
      const z = k <= 0.85 && +m[2] >= 3 ? Math.max(2, +m[2] - 1) : (k >= 1.15 && +m[2] < 5 ? +m[2] + 1 : +m[2]);
      return `${dur}@${z}${m[3] ? `:${m[3]}` : ''}`;
    }).join(',');
    return String(str).split(';').map(part => {
      const r = part.trim().match(/^(\d+)x\((.+)\)$/i);
      if (!r) return scSeg(part, true);
      const n = +r[1], nReps = n > 1 ? Math.max(1, Math.round(n * k)) : 1;
      return `${nReps}x(${scSeg(r[2], n === 1)})`;
    }).join(';');
  };
  const specDurMin = str => Math.max(10, Math.round(parseSpec(str).reduce((a, x) => a + x.dur, 0) / 60) || 45);

  const liveOn = vState(false), livePaused = vState(false), liveSec = vState(0), liveSport = vState('run');
  const liveDist = vState(0), liveEle = vState(0), liveHr = vState(0), liveSplits = vState([]), rpePrompt = vState(null);
  const ckptAvail = vState(null), ivSpec = vState(TPLS[0][2]), ivName = vState(TPLS[0][1]), ivIdx = vState(-1);
  const ivPlans = vState([]), ivStepLabel = vState('');

  let liveT0 = 0, pausedAt = 0, pausedMs = 0, lastTickMs = 0, lastLiveNotif = 0, ckptCount = 0;
  let liveZones = new Uint32Array(5), liveTrack = [], liveHrSamples = [], liveHrSum = 0, liveHrN = 0, liveSteps = [], wakeHandle = null, clockOff = null;
  let activeSchedId = null, launchBusy = false;

  const trimpFromZones = z => +[0, 1, 2, 3, 4].reduce((a, i) => a + (z[i] / 60) * (i + 1), 0).toFixed(1);
  const ivStepsSpec = () => liveSteps.length ? ivSpec.val : '';

  const saveCkpt = () => !can(PERM.WRITE_OWN) ? Promise.resolve() : db.exec(
    `INSERT OR REPLACE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES('ckpt_active',?,?,?,'ckpt',?,NULL,?,?,?,?,'live')`,
    [isoDay(liveT0), liveT0, liveSec.val, liveSport.val, trimpFromZones(liveZones),
      JSON.stringify({ distM: liveDist.val, eleGainM: liveEle.val, zones: [...liveZones], pausedMs, hrSum: liveHrSum, hrN: liveHrN }),
      JSON.stringify({ splits: liveSplits.val, spec: ivStepsSpec(), schedId: activeSchedId }), JSON.stringify(liveTrack)],
    ['sessions']
  ).catch(() => {});

  const startLive = async (useIv = false, restore = null, schedId = null) => {
    if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only role cannot record live sessions');
    if (liveOn.val) return;
    if (useIv && !restore) {
      const ok = await ensureZones();
      if (!ok) ui.toast('Using Talk-Test RPE cues for interval zones');
    }
    liveSteps = useIv ? parseSpec(restore?.details?.spec || ivSpec.val) : [];
    if (restore) {
      const m = restore.metrics || {}, d = restore.details || {};
      liveT0 = restore.ts || Date.now() - (restore.dur_s || 0) * 1e3;
      pausedMs = m.pausedMs || 0; liveSport.val = restore.sport || 'run';
      liveDist.val = m.distM || 0; liveEle.val = m.eleGainM || 0;
      liveZones = Uint32Array.from(m.zones || [0, 0, 0, 0, 0]);
      liveHrSum = m.hrSum || 0; liveHrN = m.hrN || 0;
      liveSplits.val = d.splits || []; liveTrack = restore.track || [];
      liveHrSamples = liveTrack.filter(p => p && p[4] >= 35 && p[4] <= 235);
      if (d.spec) liveSteps = parseSpec(d.spec);
      activeSchedId = d.schedId || null;
      ckptAvail.val = null;
      notify?.cancel('cardio:ckpt');
    } else {
      liveT0 = Date.now(); pausedMs = 0; liveDist.val = 0; liveEle.val = 0;
      liveZones = new Uint32Array(5); liveHrSum = liveHrN = 0;
      liveSplits.val = []; liveTrack = []; liveHrSamples = [];
      activeSchedId = schedId || null;
    }
    pausedAt = 0; lastTickMs = Date.now(); ivIdx.val = -1; ivStepLabel.val = '';
    livePaused.val = state.cardioPaused = false;
    liveOn.val = state.cardioActive = state.cardioLive = true;
    wakeHandle = await wake();
    await state.gpsApi?.start?.({ reset: !restore, title: `Live ${liveSport.val}` });

    clockOff = clock(now => {
      if (!liveOn.val || livePaused.val) return;
      const dt = Math.min(2, (now - lastTickMs) / 1000); lastTickMs = now;
      const el = Math.max(0, (now - liveT0 - pausedMs) / 1000);
      liveSec.val = Math.floor(el);
      const bpm = state.bleHr?.bpm || liveHr.val;
      if (bpm > 30) {
        liveZones[hrZone(bpm)] += dt; liveHrSum += bpm * dt; liveHrN += dt;
        if (bpm >= 35 && bpm <= 235 && (!liveHrSamples.length || now - liveHrSamples[liveHrSamples.length - 1][3] >= 900)) {
          liveHrSamples.push([0, 0, 0, now, bpm]);
        }
      }
      if (liveSteps.length) {
        let acc = 0, idx = liveSteps.length - 1;
        for (let i = 0; i < liveSteps.length; i++) { acc += liveSteps[i].dur; if (el < acc) { idx = i; break; } }
        const st = liveSteps[idx];
        const cueHint = zonesFallback.val ? TALK[st.z - 1] : `Z${st.z}`;
        ivStepLabel.val = `${st.label} (${cueHint}) · ${fmtT(acc - el)}`;
        if (idx !== ivIdx.val) {
          if (ivIdx.val >= 0) addLap(liveSteps[ivIdx.val].label);
          ivIdx.val = idx;
          audio.duck(1100); audio.beep(880, 120); audio.say(`${st.label}, ${zonesFallback.val ? TALK[st.z - 1] : `Zone ${st.z}`}`);
          mesh.rpc('haptics', 'impact', ['MEDIUM']).catch(() => {});
        }
      }
      if (now - lastLiveNotif >= 5000) {
        lastLiveNotif = now;
        mesh.rpc('notify', 'liveActivity', [{ title: `${liveSport.val.toUpperCase()} ${fmtT(el)}`, body: `${(liveDist.val / 1e3).toFixed(2)}km · HR ${bpm || '--'}` }]).catch(() => {});
        if (++ckptCount % 3 === 0) saveCkpt();
      }
    });
  };

  const consumeLaunch = async launch => {
    if (!launch || launch.kind !== 'cardio' || launchBusy) return;
    state.pendingLaunch = null;
    if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only role cannot start scheduled workouts');
    if (liveOn.val) return ui.toast('Cardio session already active');
    launchBusy = true;
    try {
      const sp = typeof launch.spec === 'string' ? jParse(launch.spec, {}) : (launch.spec && typeof launch.spec === 'object' ? launch.spec : {});
      const tplKey = launch.tpl_id || sp.tpl_id || '';
      const [cat] = tplKey
        ? await db.query(`SELECT id,name,spec FROM catalog WHERE kind='interval' AND (id=? OR name=?) LIMIT 1`, [tplKey, tplKey]).catch(() => [])
        : [];
      const catSp = jParse(cat?.spec, {});
      const tMatch = tplKey ? TPLS.find(t => t[0] === tplKey || t[1] === tplKey) : null;
      const name = cat?.name || tMatch?.[1] || sp.title || tplKey || 'Scheduled Cardio';
      const rawSteps = catSp.steps || tMatch?.[2] || sp.steps || '';
      const mul = Number(sp.loadMul ?? launch.loadMul);
      const steps = scaleSpec(rawSteps, mul);
      const spSport = sp.sport || catSp.sport;
      if (SPORTS.includes(spSport)) liveSport.val = spSport;
      if (steps) { ivName.val = name; ivSpec.val = steps; }
      state.activeView = 'cardio-live';
      await startLive(Boolean(steps), null, launch.sched_id || sp.sched_id || null);
      if (Number.isFinite(mul) && mul > 0 && Math.abs(mul - 1) >= 0.01) {
        ui.toast(`Loaded ${name} (scaled ${Math.round(mul * 100)}%)`);
      } else {
        ui.toast(`Loaded ${name}`);
      }
    } finally {
      launchBusy = false;
    }
  };

  const togglePause = () => {
    if (!liveOn.val) return;
    if (!livePaused.val) { pausedAt = Date.now(); livePaused.val = state.cardioPaused = true; saveCkpt(); }
    else { pausedMs += Date.now() - pausedAt; lastTickMs = Date.now(); livePaused.val = state.cardioPaused = false; }
  };

  const addLap = (label = `Lap ${liveSplits.val.length + 1}`) => {
    const prev = liveSplits.val[liveSplits.val.length - 1];
    liveSplits.val = [...liveSplits.val, {
      label, ts: Date.now(), elapsed: liveSec.val, dur: liveSec.val - (prev?.elapsed || 0),
      distM: +(liveDist.val - (prev?.distM || 0)).toFixed(1), hrAvg: liveHrN ? Math.round(liveHrSum / liveHrN) : null
    }];
    saveCkpt();
  };

  const finishLive = async () => {
    if (!liveOn.val) return;
    clockOff?.(); clockOff = null;
    await state.gpsApi?.stop?.();
    await wakeHandle?.release?.().catch(() => {}); wakeHandle = null;
    liveOn.val = state.cardioActive = state.cardioLive = false;
    livePaused.val = state.cardioPaused = false;
    const hrMaxVal = Math.max(
      liveTrack.reduce((mx, p) => Math.max(mx, p[4] || 0), 0),
      liveHrSamples.reduce((mx, p) => Math.max(mx, p[4] || 0), 0)
    ) || null;
    rpePrompt.val = {
      id: `live_${liveT0}`, day: isoDay(liveT0), ts: liveT0, dur_s: Math.max(1, liveSec.val), sport: liveSport.val,
      trimp: trimpFromZones(liveZones),
      metrics: { distM: liveDist.val, eleGainM: liveEle.val, hrAvg: liveHrN ? Math.round(liveHrSum / liveHrN) : null, hrMax: hrMaxVal, zones: [...liveZones] },
      details: { splits: liveSplits.val }, track: liveTrack, hrSamples: liveHrSamples, schedId: activeSchedId
    };
    activeSchedId = null;
  };

  const commitLiveRpe = async rpe => {
    if (!can(PERM.WRITE_OWN)) return;
    const p = rpePrompt.val; if (!p) return;
    const srpe = +(rpe * (p.dur_s / 60)).toFixed(1);
    p.metrics.rpe = rpe;
    await db.batch([
      [`INSERT OR REPLACE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES(?,?,?,?,'cardio',?,?,?,?,?,?,'live')`,
        [p.id, p.day, p.ts, p.dur_s, p.sport, srpe, p.trimp, JSON.stringify(p.metrics), JSON.stringify(p.details), p.track.length ? JSON.stringify(p.track) : null]],
      [`DELETE FROM sessions WHERE id='ckpt_active'`, []]
    ], ['sessions']);
    const trkHrCount = (p.track || []).filter(x => x?.[4] >= 35 && x?.[4] <= 235).length;
    const hrSrc = (p.hrSamples?.length || 0) >= trkHrCount ? p.hrSamples : p.track;
    rpePrompt.val = null;
    liveHrSamples = [];
    notify?.cancel('cardio:ckpt');
    await reconcileSchedule(p.day, p.sport, p.id, p.schedId);
    events.emit('training:load', { id: p.id, kind: 'cardio', sport: p.sport, srpe, trimp: p.trimp });
    evaluateHrRefresh(hrSrc, p.dur_s, p.metrics.hrAvg);
    ui.toast(`Saved ${p.sport} (RPE ${rpe})`);
  };

  // --- 3. QUICK LOGGER & PAGINATED ACTIVITY CRUD ---
  const actRows = vState([]), actPage = vState(0), actSport = vState('all'), actRange = vState(30), recentRows = vState([]);
  const pendingDel = new Map();

  const flushDeletions = async () => {
    if (!pendingDel.size) return;
    const ids = [...pendingDel.keys()];
    for (const t of pendingDel.values()) clearTimeout(t);
    pendingDel.clear();
    if (!can(PERM.WRITE_OWN)) return;
    await db.batch(ids.map(id => [`DELETE FROM sessions WHERE id=?`, [id]]), ['sessions']);
    ids.forEach(id => events.emit('training:load', { id, deleted: true }));
  };

  const loadActivity = async () => {
    if (!can(PERM.READ_SESS)) { actRows.val = []; recentRows.val = []; return; }
    const cond = [`kind='cardio'`], p = [];
    if (actSport.val !== 'all') { cond.push(`sport=?`); p.push(actSport.val); }
    if (actRange.val > 0) { cond.push(`ts>=?`); p.push(Date.now() - actRange.val * 864e5); }
    const rows = await db.query(
      `SELECT id,day,ts,dur_s,sport,srpe,trimp,metrics,details,track IS NOT NULL hasTrack,src FROM sessions WHERE ${cond.join(' AND ')} ORDER BY ts DESC LIMIT 25 OFFSET ?`,
      [...p, actPage.val * 25]
    ).catch(() => []);
    actRows.val = rows.filter(r => !pendingDel.has(r.id));
    recentRows.val = (await db.query(`SELECT id,day,ts,dur_s,sport,srpe,trimp,metrics,src FROM sessions WHERE kind='cardio' ORDER BY ts DESC LIMIT 3`).catch(() => [])).filter(r => !pendingDel.has(r.id));
  };

  const deleteDeferred = id => {
    if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only role cannot delete sessions');
    actRows.val = actRows.val.filter(r => r.id !== id);
    recentRows.val = recentRows.val.filter(r => r.id !== id);
    const tid = setTimeout(async () => {
      pendingDel.delete(id);
      if (!can(PERM.WRITE_OWN)) return;
      await db.exec(`DELETE FROM sessions WHERE id=?`, [id], ['sessions']);
      events.emit('training:load', { id, deleted: true });
    }, 8000);
    pendingDel.set(id, tid);
    ui.toast('Session deleted', () => { clearTimeout(pendingDel.get(id)); pendingDel.delete(id); loadActivity(); }, 8000);
  };

  const exportBasicSummary = row => {
    if (!can(PERM.READ_SESS)) return;
    const m = jParse(row.metrics, {}), d = jParse(row.details, {});
    const summary = {
      id: row.id, day: row.day, sport: row.sport, durationSec: row.dur_s,
      srpe: row.srpe ?? null, trimp: row.trimp ?? null,
      distKm: m.distM ? +(m.distM / 1e3).toFixed(2) : null,
      eleGainM: m.eleGainM ?? null, hrAvg: m.hrAvg ?? null, wattsAvg: m.wattsAvg ?? null,
      splits: d.splits?.length || 0, source: row.src || 'live'
    };
    const blob = new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' });
    h.a({ href: url(blob), download: `summary-${row.day}-${row.sport}.json` }).click();
    ui.toast('Downloaded basic session summary');
  };

  const openEditSheet = row => {
    if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only role cannot edit sessions');
    const m = jParse(row.metrics, {}), d = jParse(row.details, {});
    const f = h.form({
      style: 'display:grid;gap:8px',
      onsubmit: async e => {
        e.preventDefault();
        if (!can(PERM.WRITE_OWN)) return;
        const fd = Object.fromEntries(new FormData(f)), dur = Math.max(60, (+fd.min || 0) * 60), rpe = fd.rpe ? +fd.rpe : null;
        const nm = { ...m, distM: fd.km ? +fd.km * 1e3 : m.distM, hrAvg: fd.hr ? +fd.hr : m.hrAvg, rpe };
        const srpe = rpe != null ? +(rpe * dur / 60).toFixed(1) : row.srpe;
        await db.exec(`UPDATE sessions SET sport=?,dur_s=?,srpe=?,metrics=?,details=? WHERE id=?`,
          [fd.sport, dur, srpe, JSON.stringify(nm), JSON.stringify({ ...d, note: fd.note || '' }), row.id], ['sessions']);
        events.emit('training:load', { id: row.id, kind: 'cardio', sport: fd.sport, srpe, updated: true });
        if (nm.hrAvg) evaluateHrRefresh(null, dur, nm.hrAvg);
        sh.close();
      }
    },
      h.h3({ style: 'margin:0' }, `Edit ${row.day}`),
      h.select({ name: 'sport' }, ...SPORTS.map(s => h.option({ value: s, selected: row.sport === s }, s))),
      h.input({ name: 'min', type: 'number', value: Math.round(row.dur_s / 60), placeholder: 'Minutes' }),
      h.input({ name: 'km', type: 'number', step: '0.01', value: m.distM ? (m.distM / 1e3).toFixed(2) : '', placeholder: 'Distance (km)' }),
      h.input({ name: 'hr', type: 'number', value: m.hrAvg || '', placeholder: 'Avg HR' }),
      h.input({ name: 'rpe', type: 'number', min: 0, max: 10, value: m.rpe ?? '', placeholder: 'RPE (0-10)' }),
      h.input({ name: 'note', value: d.note || '', placeholder: 'Notes' }),
      h.button({ type: 'submit', 'data-on': 'true' }, 'Save Changes')
    );
    const sh = ui.sheet(f);
  };

  // --- 4. PAIRED SVG ROUTES & ZERO-LIB OSM SLIPPY-TILE MAP SHEET ---
  const routeRows = vState([]);
  const loadRoutes = async () => {
    if (!can(PERM.READ_SESS)) { routeRows.val = []; return; }
    routeRows.val = await db.query(`SELECT id,day,sport,dur_s,metrics,track FROM sessions WHERE kind='cardio' AND track IS NOT NULL ORDER BY ts DESC LIMIT 30`).catch(() => []);
  };

  const routeSvgs = trk => {
    if (!trk?.length) return h.small('No GPS points');
    const lats = trk.map(p => p[0]), lons = trk.map(p => p[1]), eles = trk.map(p => p[2] || 0);
    const minLa = Math.min(...lats), maxLa = Math.max(...lats), minLo = Math.min(...lons), maxLo = Math.max(...lons);
    const minE = Math.min(...eles), maxE = Math.max(...eles);
    const rPts = trk.map(p => `${((p[1] - minLo) / (maxLo - minLo || 1e-5) * 92 + 4).toFixed(1)},${(96 - (p[0] - minLa) / (maxLa - minLa || 1e-5) * 92).toFixed(1)}`).join(' ');
    const ePts = trk.map((p, i) => `${(i / Math.max(1, trk.length - 1) * 100).toFixed(1)},${(38 - ((p[2] || 0) - minE) / (maxE - minE || 1) * 34).toFixed(1)}`).join(' ');
    const box = h.div({ style: 'display:grid;grid-template-columns:1fr 1fr;gap:8px' }, h.div(), h.div());
    ui.slotSvg(box.children[0], `<svg viewBox="0 0 100 100" style="width:100%;height:96px;border:1px solid #8883;border-radius:8px"><polyline fill="none" stroke="#2563eb" stroke-width="2" vector-effect="non-scaling-stroke" points="${rPts}"/></svg>`);
    ui.slotSvg(box.children[1], `<svg viewBox="0 0 100 40" style="width:100%;height:96px;border:1px solid #8883;border-radius:8px"><polygon fill="#10b98133" stroke="#10b981" stroke-width="1.5" vector-effect="non-scaling-stroke" points="0,40 ${ePts} 100,40"/></svg>`);
    return box;
  };

  const openMapSheet = async (id, initialTrack) => {
    if (!can(PERM.READ_SESS)) return;
    const row = id ? (await db.query(`SELECT id,day,ts,sport,dur_s,metrics,details,track FROM sessions WHERE id=?`, [id]).catch(() => []))[0] : null;
    const rawPts = initialTrack || jParse(row?.track, []);
    if (!rawPts?.length) return ui.toast('No GPS track points');
    const pts = vState(rawPts), trimA = vState(0), trimB = vState(rawPts.length - 1);
    const W = 340, H = 260, proj = (la, lo, z) => {
      const n = 2 ** z * 256, r = la * Math.PI / 180;
      return [(lo + 180) / 360 * n, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n];
    };
    const fitView = arr => {
      const la = arr.map(p => p[0]), lo = arr.map(p => p[1]);
      const cLa = (Math.min(...la) + Math.max(...la)) / 2, cLo = (Math.min(...lo) + Math.max(...lo)) / 2;
      let z = 15;
      while (z > 2) {
        const [x1, y1] = proj(Math.max(...la), Math.min(...lo), z), [x2, y2] = proj(Math.min(...la), Math.max(...lo), z);
        if (Math.abs(x2 - x1) < W * 0.8 && Math.abs(y2 - y1) < H * 0.8) break;
        z--;
      }
      const [cx, cy] = proj(cLa, cLo, z);
      return { z, cx, cy };
    };
    const cam = vState(fitView(rawPts));
    let drag = null;

    const filterSpikes = () => {
      if (!can(PERM.WRITE_OWN)) return;
      const cur = pts.val, out = [cur[0]];
      for (let i = 1; i < cur.length; i++) {
        const prev = out[out.length - 1], dt = Math.max(0.5, ((cur[i][3] || 0) - (prev[3] || 0)) / 1e3);
        if (hav(prev, cur[i]) / dt <= 12) out.push(cur[i]);
      }
      pts.val = out; trimA.val = 0; trimB.val = out.length - 1;
      ui.toast(`Removed ${cur.length - out.length} speed spikes`);
    };

    const saveTrack = async () => {
      if (!can(PERM.WRITE_OWN)) return;
      const sub = pts.val.slice(trimA.val, trimB.val + 1);
      if (sub.length < 2 || !row) return sh.close();
      let dist = 0, eg = 0;
      for (let i = 1; i < sub.length; i++) {
        dist += hav(sub[i - 1], sub[i]);
        const de = (sub[i][2] || 0) - (sub[i - 1][2] || 0);
        if (de > 0) eg += de;
      }
      const m = { ...jParse(row.metrics, {}), distM: +dist.toFixed(1), eleGainM: +eg.toFixed(1) };
      const dur = sub[sub.length - 1][3] > sub[0][3] ? Math.round((sub[sub.length - 1][3] - sub[0][3]) / 1e3) : row.dur_s;
      await db.exec(`UPDATE sessions SET dur_s=?,metrics=?,track=? WHERE id=?`, [dur, JSON.stringify(m), JSON.stringify(sub), row.id], ['sessions']);
      events.emit('training:load', { id: row.id, updated: true });
      evaluateHrRefresh(sub, dur, m.hrAvg);
      sh.close();
      ui.toast('Track saved & PBs recalculated');
    };

    const view = h.div({ style: 'display:grid;gap:8px' },
      h.div({ style: 'display:flex;gap:6px;align-items:center' },
        h.b({ style: 'margin-right:auto' }, () => can(PERM.WRITE_OWN) ? 'Inspect / Edit Track' : 'Inspect Track (Read-Only)'),
        h.button({ onclick: () => { cam.val = { ...cam.val, z: Math.min(18, cam.val.z + 1), cx: cam.val.cx * 2, cy: cam.val.cy * 2 }; } }, '+'),
        h.button({ onclick: () => { cam.val = { ...cam.val, z: Math.max(2, cam.val.z - 1), cx: cam.val.cx / 2, cy: cam.val.cy / 2 }; } }, '−'),
        h.button({ onclick: () => { cam.val = fitView(pts.val.slice(trimA.val, trimB.val + 1)); } }, 'Fit')
      ),
      () => {
        const { z, cx, cy } = cam.val, x0 = cx - W / 2, y0 = cy - H / 2, sub = pts.val.slice(trimA.val, trimB.val + 1);
        const tx0 = Math.floor(x0 / 256), tx1 = Math.floor((x0 + W) / 256), ty0 = Math.floor(y0 / 256), ty1 = Math.floor((y0 + H) / 256), maxT = 2 ** z;
        const tiles = [];
        for (let tx = tx0; tx <= tx1; tx++) for (let ty = ty0; ty <= ty1; ty++) {
          if (ty < 0 || ty >= maxT) continue;
          const wx = ((tx % maxT) + maxT) % maxT;
          tiles.push(h.img({
            src: `https://tile.openstreetmap.org/${z}/${wx}/${ty}.png`, draggable: false,
            onerror: e => { e.target.style.display = 'none'; },
            style: `position:absolute;left:${tx * 256 - x0}px;top:${ty * 256 - y0}px;width:256px;height:256px;pointer-events:none`
          }));
        }
        const poly = sub.map(p => { const [px, py] = proj(p[0], p[1], z); return `${(px - x0).toFixed(1)},${(py - y0).toFixed(1)}`; }).join(' ');
        const svgHost = h.div({ style: 'position:absolute;inset:0;pointer-events:none' });
        ui.slotSvg(svgHost, `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><polyline fill="none" stroke="#ef4444" stroke-width="3" points="${poly}"/></svg>`);
        return h.div({
          style: `position:relative;width:${W}px;height:${H}px;overflow:hidden;border-radius:10px;border:1px solid #8884;touch-action:none;background-image:linear-gradient(#8882 1px,transparent 1px),linear-gradient(90deg,#8882 1px,transparent 1px);background-size:24px 24px`,
          onpointerdown: e => { drag = [e.clientX, e.clientY, cam.val.cx, cam.val.cy]; e.target.setPointerCapture?.(e.pointerId); },
          onpointermove: e => { if (drag) cam.val = { ...cam.val, cx: drag[2] - (e.clientX - drag[0]), cy: drag[3] - (e.clientY - drag[1]) }; },
          onpointerup: () => { drag = null; },
          onwheel: e => { e.preventDefault(); const dz = e.deltaY < 0 ? 1 : -1, nz = Math.max(2, Math.min(18, z + dz)), s = 2 ** (nz - z); cam.val = { z: nz, cx: cx * s, cy: cy * s }; }
        }, ...tiles, svgHost);
      },
      h.label('Start trim ', h.input({ type: 'range', min: 0, max: () => Math.max(0, pts.val.length - 2), value: trimA, oninput: e => { trimA.val = Math.min(+e.target.value, trimB.val - 1); } })),
      h.label('End trim ', h.input({ type: 'range', min: 1, max: () => Math.max(1, pts.val.length - 1), value: trimB, oninput: e => { trimB.val = Math.max(+e.target.value, trimA.val + 1); } })),
      () => h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
        can(PERM.WRITE_OWN) ? h.button({ onclick: filterSpikes }, 'Filter >12m/s Spikes') : null,
        can(PERM.WRITE_OWN) && row ? h.button({ 'data-on': 'true', onclick: saveTrack }, 'Save Track') : null,
        row ? h.button({ onclick: () => runExport('gpx', null, null, [row]) }, hasCap(PRO_CAP) ? 'Export .GPX' : 'Export .GPX (Pro)') : null
      )
    );
    const sh = ui.sheet(view);
  };

  // --- 5. UNIFIED RUNNING & MULTI-SPORT PBs ---
  const runPbs = vState({}), multiPbs = vState({});
  let prevPbSnap = {};

  const computePbs = async () => {
    if (!can(PERM.READ_SESS)) { runPbs.val = {}; multiPbs.val = {}; return; }
    const [exCfg] = await db.query(`SELECT v FROM kv_cfg WHERE k='pb_excl'`).catch(() => []);
    const excl = new Set(jParse(exCfg?.v, []));
    const rows = await db.query(`SELECT id,day,sport,dur_s,metrics,track FROM sessions WHERE kind='cardio' ORDER BY ts DESC`).catch(() => []);
    const rBest = {}, mBest = {};

    for (const r of rows) {
      const m = jParse(r.metrics, {});
      if (r.sport === 'run' && r.track) {
        const raw = jParse(r.track, []), pts = [];
        for (const p of raw) {
          if ((p[7] ?? 5) > 25) continue;
          if (pts.length) {
            const pr = pts[pts.length - 1], dt = ((p[3] || 0) - (pr[3] || 0)) / 1e3;
            if (dt <= 0 || hav(pr, p) / dt > 12) continue;
          }
          pts.push(p);
        }
        if (pts.length >= 2) {
          const n = pts.length, D = new Float64Array(n), T = new Float64Array(n);
          for (let i = 1; i < n; i++) { D[i] = D[i - 1] + hav(pts[i - 1], pts[i]); T[i] = (pts[i][3] - pts[0][3]) / 1e3; }
          for (const [lbl, target] of RUN_DISTS) {
            if (excl.has(`${r.id}:${lbl}`) || D[n - 1] < target) continue;
            let best = Infinity;
            for (let i = 0, j = 1; j < n; j++) {
              while (i + 1 < j && D[j] - D[i + 1] >= target) i++;
              if (D[j] - D[i] >= target) {
                const segD = D[j] - D[j - 1], over = D[j] - D[i] - target;
                const tEnd = segD > 0 ? T[j] - (over / segD) * (T[j] - T[j - 1]) : T[j];
                const dt = tEnd - T[i];
                if (dt > target / 12 && dt < best) best = dt;
              }
            }
            if (best < Infinity && (!rBest[lbl] || best < rBest[lbl].val)) rBest[lbl] = { id: r.id, day: r.day, val: +best.toFixed(1), disp: fmtT(best), lower: true };
          }
        }
      }
      const upd = (k, val, disp, lower = false) => {
        if (!(val > 0) || excl.has(`${r.id}:${k}`)) return;
        if (!mBest[k] || (lower ? val < mBest[k].val : val > mBest[k].val)) mBest[k] = { id: r.id, day: r.day, val, disp, lower, sport: r.sport };
      };
      if (r.sport === 'cycle') {
        upd('cycle_watts', m.wattsMax || m.wattsAvg, `${Math.round(m.wattsMax || m.wattsAvg)} W`);
        upd('cycle_dist', m.distM, `${(m.distM / 1e3).toFixed(1)} km`);
      } else if (r.sport === 'row') {
        upd('row_watts', m.wattsMax || m.wattsAvg, `${Math.round(m.wattsMax || m.wattsAvg)} W`);
        upd('row_dist', m.distM, `${(m.distM / 1e3).toFixed(1)} km`);
      } else if (r.sport === 'swim') {
        upd('swim_dist', m.distM, `${Math.round(m.distM)} m`);
        if (m.distM >= 100 && r.dur_s > 0) {
          const p100 = r.dur_s / (m.distM / 100);
          upd('swim_pace', +p100.toFixed(1), `${fmtT(p100)} /100m`, true);
        }
      }
    }

    if (cohortShareOn() && can(PERM.MESH_POST) && Object.keys(prevPbSnap).length) {
      for (const [k, rec] of [...Object.entries(rBest), ...Object.entries(mBest)]) {
        const old = prevPbSnap[k];
        if (!old || (rec.lower ? rec.val < old.val : rec.val > old.val))
          events.emit('challenge:proof', { sport: rec.sport || 'run', metric: k, val: rec.val, sessionId: rec.id, ts: Date.now() });
      }
    }
    prevPbSnap = { ...rBest, ...mBest };
    runPbs.val = rBest; multiPbs.val = mBest;
  };

  const excludePb = async (id, metric) => {
    if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only role cannot modify PBs');
    const [exCfg] = await db.query(`SELECT v FROM kv_cfg WHERE k='pb_excl'`).catch(() => []);
    const arr = [...new Set([...jParse(exCfg?.v, []), `${id}:${metric}`])];
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('pb_excl',?)`, [JSON.stringify(arr)], ['kv_cfg']);
    await computePbs();
    ui.toast(`Excluded ${metric} PB — runner-up promoted`);
  };

  // --- 6. FIT/GPX/TCX IMPORT & PRO-LAB EXPORT ---
  const parseFit = buf => {
    const dv = new DataView(buf), hdrLen = dv.getUint8(0), dataSz = dv.getUint32(4, true), end = Math.min(dv.byteLength, hdrLen + dataSz);
    const defs = {}, pts = []; let sport = 'run', o = hdrLen, lastTs = 0;
    const readV = (bt, off, le) => bt === 0 || bt === 2 ? dv.getUint8(off) : bt === 1 ? dv.getInt8(off) : bt === 3 ? dv.getInt16(off, le) : bt === 4 ? dv.getUint16(off, le) : bt === 5 ? dv.getInt32(off, le) : bt === 6 ? dv.getUint32(off, le) : null;
    while (o < end) {
      const rh = dv.getUint8(o++);
      if (rh & 0x80) {
        const d = defs[(rh >> 5) & 3]; if (!d) break;
        const off5 = rh & 31; lastTs = (lastTs & ~31) + off5 + (off5 < (lastTs & 31) ? 32 : 0);
        o += d.size; continue;
      }
      const lmt = rh & 15;
      if (rh & 40 || rh & 0x40) {
        if (!(rh & 0x40)) {
          const d = defs[lmt]; if (!d) break;
          let rec = {}, p = o;
          for (const [fn, sz, bt] of d.fields) { if (d.gmn === 18 || d.gmn === 20) rec[fn] = readV(bt, p, d.le); p += sz; }
          o += d.size;
          if (d.gmn === 18 && FIT_SPORT[rec[5]]) sport = FIT_SPORT[rec[5]];
          if (d.gmn === 20) {
            if (rec[253] && rec[253] !== 0xffffffff) lastTs = rec[253];
            const la = rec[0] != null && rec[0] !== 0x7fffffff ? rec[0] * 180 / 2 ** 31 : null;
            const lo = rec[1] != null && rec[1] !== 0x7fffffff ? rec[1] * 180 / 2 ** 31 : null;
            const ele = rec[2] != null && rec[2] !== 0xffff ? rec[2] / 5 - 500 : 0;
            const hr = rec[3] > 0 && rec[3] < 255 ? rec[3] : null;
            const cad = rec[4] != null && rec[4] < 255 ? rec[4] : null;
            const w = rec[7] != null && rec[7] < 65535 ? rec[7] : null;
            if (la != null && lo != null) pts.push([la, lo, ele, (lastTs + 631065600) * 1e3, hr, cad, w, 5]);
          }
          continue;
        }
        o++; const arch = dv.getUint8(o++), le = arch === 0, gmn = dv.getUint16(o, le); o += 2;
        const nf = dv.getUint8(o++), fields = []; let size = 0;
        for (let i = 0; i < nf; i++) { const fn = dv.getUint8(o++), sz = dv.getUint8(o++), bt = dv.getUint8(o++) & 31; fields.push([fn, sz, bt]); size += sz; }
        if (rh & 0x20) { const nd = dv.getUint8(o++); for (let i = 0; i < nd; i++) { o++; size += dv.getUint8(o++); o++; } }
        defs[lmt] = { gmn, le, fields, size };
      } else {
        const d = defs[lmt]; if (!d) break;
        let rec = {}, p = o;
        for (const [fn, sz, bt] of d.fields) { if (d.gmn === 18 || d.gmn === 20) rec[fn] = readV(bt, p, d.le); p += sz; }
        o += d.size;
        if (d.gmn === 18 && FIT_SPORT[rec[5]]) sport = FIT_SPORT[rec[5]];
        if (d.gmn === 20) {
          if (rec[253] && rec[253] !== 0xffffffff) lastTs = rec[253];
          const la = rec[0] != null && rec[0] !== 0x7fffffff ? rec[0] * 180 / 2 ** 31 : null;
          const lo = rec[1] != null && rec[1] !== 0x7fffffff ? rec[1] * 180 / 2 ** 31 : null;
          const ele = rec[2] != null && rec[2] !== 0xffff ? rec[2] / 5 - 500 : 0;
          const hr = rec[3] > 0 && rec[3] < 255 ? rec[3] : null;
          const cad = rec[4] != null && rec[4] < 255 ? rec[4] : null;
          const w = rec[7] != null && rec[7] < 65535 ? rec[7] : null;
          if (la != null && lo != null) pts.push([la, lo, ele, (lastTs + 631065600) * 1e3, hr, cad, w, 5]);
        }
      }
    }
    return { sport, pts };
  };

  const parseXmlTrack = txt => {
    const doc = new DOMParser().parseFromString(txt, 'application/xml');
    const spRaw = (doc.querySelector('Activity')?.getAttribute('Sport') || doc.querySelector('type')?.textContent || 'run').toLowerCase();
    const sport = SPORTS.find(s => spRaw.includes(s)) || (/bik|cyc/.test(spRaw) ? 'cycle' : 'run');
    const qN = (el, sel) => { const v = el.querySelector(sel)?.textContent; return v != null && v !== '' ? +v : null; };
    const pts = [];
    for (const el of doc.querySelectorAll('trkpt,Trackpoint')) {
      const la = +(el.getAttribute('lat') ?? qN(el, 'LatitudeDegrees')), lo = +(el.getAttribute('lon') ?? qN(el, 'LongitudeDegrees'));
      if (!Number.isFinite(la) || !Number.isFinite(lo)) continue;
      const ts = Date.parse(el.querySelector('time,Time')?.textContent || '') || Date.now();
      const ele = qN(el, 'ele,AltitudeMeters') ?? 0;
      const hr = qN(el, 'hr,HeartRateBpm Value');
      const cad = qN(el, 'cad,Cadence,RunCadence');
      const w = qN(el, 'power,Watts');
      pts.push([la, lo, ele, ts, hr, cad, w, 5]);
    }
    return { sport, pts };
  };

  const importFile = async file => {
    if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only role cannot import workouts');
    if (!file) return;
    const { sport, pts } = /\.fit$/i.test(file.name) ? parseFit(await file.arrayBuffer()) : parseXmlTrack(await file.text());
    if (pts.length < 2) return ui.toast('No valid trackpoints found');
    let dist = 0, eg = 0, hrS = 0, hrN = 0, hrM = 0, wS = 0, wN = 0, wM = 0, cS = 0, cN = 0;
    const z = new Uint32Array(5);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], dt = i ? Math.max(0, (p[3] - pts[i - 1][3]) / 1e3) : 1;
      if (i) { dist += hav(pts[i - 1], p); const de = (p[2] || 0) - (pts[i - 1][2] || 0); if (de > 0) eg += de; }
      if (p[4] > 0) { hrS += p[4]; hrN++; if (p[4] > hrM) hrM = p[4]; z[hrZone(p[4])] += Math.min(dt, 10); }
      if (p[5] > 0) { cS += p[5]; cN++; }
      if (p[6] > 0) { wS += p[6]; wN++; if (p[6] > wM) wM = p[6]; }
    }
    const ts = pts[0][3], dur = Math.max(1, Math.round((pts[pts.length - 1][3] - ts) / 1e3));
    const dup = await db.query(`SELECT id FROM sessions WHERE kind='cardio' AND ABS(ts-?)<=60000 AND ABS(dur_s-?)<=MAX(1,dur_s)*0.05 LIMIT 1`, [ts, dur]).catch(() => []);
    if (dup.length) return ui.toast('Duplicate workout skipped');
    const id = `imp_${ts}`, day = isoDay(ts), trimp = trimpFromZones(z);
    const metrics = {
      distM: +dist.toFixed(1), eleGainM: +eg.toFixed(1), hrAvg: hrN ? Math.round(hrS / hrN) : null, hrMax: hrM || null,
      wattsAvg: wN ? Math.round(wS / wN) : null, wattsMax: wM || null, cadAvg: cN ? Math.round(cS / cN) : null, zones: [...z]
    };
    await db.exec(
      `INSERT OR IGNORE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES(?,?,?,?,'cardio',?,NULL,?,?,'{}',?,'import')`,
      [id, day, ts, dur, sport, trimp, JSON.stringify(metrics), JSON.stringify(pts)], ['sessions']
    );
    await reconcileSchedule(day, sport, id);
    events.emit('cardio:track', { id, track: pts, distM: dist });
    events.emit('training:load', { id, kind: 'cardio', sport, trimp });
    evaluateHrRefresh(pts, dur, metrics.hrAvg);
    ui.toast(`Imported ${sport} (${(dist / 1e3).toFixed(2)}km)`);
  };

  const toGpx = sessList => {
    const trks = sessList.map(s => {
      const trk = Array.isArray(s.track) ? s.track : jParse(s.track, []);
      const pts = trk.map(p => {
        const ext = [p[4] ? `<gpxtpx:hr>${Math.round(p[4])}</gpxtpx:hr>` : '', p[5] ? `<gpxtpx:cad>${Math.round(p[5])}</gpxtpx:cad>` : '', p[6] ? `<gpxtpx:power>${Math.round(p[6])}</gpxtpx:power>` : ''].filter(Boolean).join('');
        return `<trkpt lat="${p[0]}" lon="${p[1]}"><ele>${p[2] || 0}</ele><time>${new Date(p[3]).toISOString()}</time>${ext ? `<extensions><gpxtpx:TrackPointExtension>${ext}</gpxtpx:TrackPointExtension></extensions>` : ''}</trkpt>`;
      }).join('');
      return `<trk><name>${esc(`${s.sport} ${s.day}`)}</name><type>${esc(s.sport)}</type><trkseg>${pts}</trkseg></trk>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Pocket" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">${trks}</gpx>`;
  };

  const toTcx = sessList => {
    const acts = sessList.map(s => {
      const pts = Array.isArray(s.track) ? s.track : jParse(s.track, []);
      const d = typeof s.details === 'object' && s.details ? s.details : jParse(s.details, {});
      const m = typeof s.metrics === 'object' && s.metrics ? s.metrics : jParse(s.metrics, {});
      const splits = d.splits?.length ? d.splits : [{ ts: s.ts, dur: s.dur_s, distM: m.distM || 0 }];
      const laps = splits.map((sp, i) => {
        const t0 = i ? splits[i - 1].ts : s.ts, t1 = i === splits.length - 1 ? Infinity : sp.ts;
        const lPts = pts.filter(p => p[3] >= t0 && p[3] <= t1).map(p =>
          `<Trackpoint><Time>${new Date(p[3]).toISOString()}</Time><Position><LatitudeDegrees>${p[0]}</LatitudeDegrees><LongitudeDegrees>${p[1]}</LongitudeDegrees></Position><AltitudeMeters>${p[2] || 0}</AltitudeMeters>${p[4] ? `<HeartRateBpm><Value>${Math.round(p[4])}</Value></HeartRateBpm>` : ''}${p[5] ? `<Cadence>${Math.round(p[5])}</Cadence>` : ''}</Trackpoint>`
        ).join('');
        return `<Lap StartTime="${new Date(t0).toISOString()}"><TotalTimeSeconds>${sp.dur || s.dur_s}</TotalTimeSeconds><DistanceMeters>${sp.distM || 0}</DistanceMeters><Track>${lPts}</Track></Lap>`;
      }).join('');
      return `<Activity Sport="${esc(s.sport)}"><Id>${new Date(s.ts).toISOString()}</Id>${laps}</Activity>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities>${acts}</Activities></TrainingCenterDatabase>`;
  };

  const runExport = (fmt, fromDay, toDay, explicitRows = null) => gate(
    PRO_CAP,
    { src: 'batch_export', feature: 'Pro-Lab GPX 1.1 & TCX Split Export' },
    async () => {
      if (!can(PERM.READ_SESS)) return;
      const rows = explicitRows || await db.query(
        `SELECT id,day,ts,dur_s,sport,metrics,details,track FROM sessions WHERE kind='cardio' AND day>=? AND day<=? ORDER BY ts DESC`,
        [fromDay, toDay]
      );
      if (!rows.length) return ui.toast('No sessions in selection');
      const xml = fmt === 'tcx' ? toTcx(rows) : toGpx(rows);
      const blob = new Blob([xml], { type: 'application/xml' });
      if (can(PERM.WRITE_OWN)) await assets.put(blob).catch(() => {});
      const tag = explicitRows?.length === 1 ? explicitRows[0].day : `${fromDay}-${toDay}`;
      h.a({ href: url(blob), download: `cardio-${tag}.${fmt}` }).click();
      ui.toast(`Exported ${rows.length} session(s) as .${fmt.toUpperCase()}`);
    }
  );

  const openExportSheet = () => gate(
    PRO_CAP,
    { src: 'batch_export', feature: 'Pro-Lab GPX 1.1 & TCX Split Export' },
    () => ui.sheet(renderExportDrawer())
  );

  // --- VIEWS & FACETS ---
  const renderIntervalBuilder = () => {
    const schDay = h.input({ type: 'date', value: isoDay() });
    const schTime = h.input({ type: 'time', value: '07:30' });
    return h.div({ style: 'display:grid;gap:6px;margin-top:6px' },
      () => h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap' }, ...[...TPLS, ...ivPlans.val.map(p => [p.id, p.name, jParse(p.spec, {}).steps])].map(([, n, sp]) =>
        h.button({ type: 'button', onclick: () => { ivName.val = n; ivSpec.val = sp; } }, n)
      )),
      h.input({ value: ivName, oninput: e => { ivName.val = e.target.value; }, placeholder: 'Plan name' }),
      h.input({ value: ivSpec, oninput: e => { ivSpec.val = e.target.value; }, placeholder: '6x(180@4:Work,90@2:Rest)' }),
      () => can(PERM.WRITE_PLAN) || can(PERM.WRITE_OWN)
        ? h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
          h.button({
            type: 'button',
            onclick: async () => {
              const id = `iv_${Date.now()}`;
              await db.exec(`INSERT OR REPLACE INTO catalog(id,kind,name,spec) VALUES(?,'interval',?,?)`, [id, ivName.val, JSON.stringify({ steps: ivSpec.val })], ['catalog']);
              ui.toast('Interval saved');
            }
          }, 'Save Plan'),
          schDay,
          schTime,
          h.button({
            type: 'button',
            onclick: async () => {
              const sid = `sch_${schDay.value}_${Date.now()}`;
              const [hh = 7, mm = 30] = (schTime.value || '07:30').split(':').map(Number);
              const start_m = hh * 60 + mm, dur_m = specDurMin(ivSpec.val);
              const item = {
                id: sid, day: schDay.value, start_m, dur_m, prio: 2, kind: 'cardio', tpl_id: ivName.val,
                spec: { title: ivName.val, steps: ivSpec.val, start_m, dur_m, status: 'planned', flex: { shiftD: 2, readinessMin: 45 } }
              };
              const res = sched?.plan
                ? await sched.plan(item)
                : (await db.exec(
                  `INSERT OR REPLACE INTO schedule(id,day,start_m,dur_m,prio,kind,tpl_id,spec) VALUES(?,?,?,?,?,?,?,?)`,
                  [item.id, item.day, item.start_m, item.dur_m, item.prio, item.kind, item.tpl_id, JSON.stringify(item.spec)], ['schedule']
                ).catch(() => db.exec(
                  `INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,?,?,?)`,
                  [item.id, item.day, item.kind, item.tpl_id, JSON.stringify(item.spec)], ['schedule']
                )), { status: 'placed', item });
              const placed = res?.item || item;
              if (res?.status !== 'prompted') {
                const m0 = placed.start_m ?? start_m;
                await proposeWorkout(placed, ivName.val, ivSpec.val);
                ui.toast(res?.status === 'shifted'
                  ? `Shifted to ${placed.day} ${fmtM(m0)} (conflict/quiet resolved)`
                  : `Scheduled ${placed.day} ${fmtM(m0)}`);
              }
            }
          }, 'Schedule')
        )
        : h.small('Read-only view — interval scheduling disabled')
    );
  };

  const renderMain = () => {
    const qSport = vState('run'), qMin = vState(30), qRpe = vState(5);
    const qForm = h.form({
      class: 'pk-card', style: 'display:grid;gap:8px',
      onsubmit: async e => {
        e.preventDefault();
        if (!can(PERM.WRITE_OWN)) return;
        const fd = Object.fromEntries(new FormData(qForm)), dur = Math.max(60, qMin.val * 60), ts = Date.now(), day = isoDay(ts), id = `qk_${ts}`;
        const rpe = qRpe.val, srpe = +(rpe * qMin.val).toFixed(1), hr = fd.hr ? +fd.hr : null;
        const trimp = hr ? +(qMin.val * (hrZone(hr) + 1)).toFixed(1) : +(srpe * 0.5).toFixed(1);
        const m = { distM: fd.km ? +fd.km * 1e3 : null, eleGainM: fd.ele ? +fd.ele : null, hrAvg: hr, wattsAvg: fd.w ? +fd.w : null, cadAvg: fd.cad ? +fd.cad : null, rpe };
        await db.exec(
          `INSERT OR IGNORE INTO sessions(id,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src) VALUES(?,?,?,?,'cardio',?,?,?,?,?,NULL,'quick')`,
          [id, day, ts, dur, qSport.val, srpe, trimp, JSON.stringify(m), JSON.stringify({ muscles: fd.mus ? [fd.mus] : [], splits: fd.spl ? fd.spl.split(',') : [] })],
          ['sessions']
        );
        await reconcileSchedule(day, qSport.val, id);
        events.emit('training:load', { id, kind: 'cardio', sport: qSport.val, srpe, trimp });
        evaluateHrRefresh(null, dur, hr);
        qForm.reset(); ui.toast(`Logged ${qMin.val}m ${qSport.val}`);
      }
    },
      h.b('Quick Log'),
      h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' }, ...SPORTS.map(s => h.button({ type: 'button', 'data-on': () => qSport.val === s, onclick: () => { qSport.val = s; } }, s))),
      h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
        ...[20, 30, 45, 60].map(m => h.button({ type: 'button', 'data-on': () => qMin.val === m, onclick: () => { qMin.val = m; } }, `${m}m`)),
        h.input({ type: 'number', value: qMin, style: 'width:68px', oninput: e => { qMin.val = +e.target.value || 1; } }),
        h.label('RPE ', h.input({ type: 'number', min: 0, max: 10, value: qRpe, style: 'width:54px', oninput: e => { qRpe.val = +e.target.value; } }))
      ),
      h.details(h.summary('Granular telemetry & fatigue'),
        h.div({ style: 'display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:6px' },
          h.input({ name: 'km', type: 'number', step: '0.1', placeholder: 'Dist km' }),
          h.input({ name: 'ele', type: 'number', placeholder: 'Ele m' }),
          h.input({ name: 'hr', type: 'number', placeholder: 'Avg HR' }),
          h.input({ name: 'w', type: 'number', placeholder: 'Watts' }),
          h.input({ name: 'cad', type: 'number', placeholder: 'Cadence' }),
          h.input({ name: 'mus', placeholder: 'Muscle tag' })
        ),
        h.input({ name: 'spl', style: 'width:100%;margin-top:6px', placeholder: 'Splits (comma separated)' })
      ),
      h.button({ type: 'submit', 'data-on': 'true' }, 'Save Quick Workout')
    );

    const impIn = h.input({ type: 'file', accept: '.fit,.gpx,.tcx', style: 'display:none', onchange: e => importFile(e.target.files[0]) });

    return h.div({ style: 'display:grid;gap:12px' },
      () => !can(PERM.READ_SESS) ? h.div({ class: 'pk-card' }, h.small('Session history restricted for current role.')) : h.span(),
      () => !can(PERM.WRITE_OWN) && can(PERM.READ_SESS)
        ? h.div({ class: 'pk-card', style: 'display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap' },
          h.small(can(PERM.WRITE_PLAN) ? 'Coach Mode: Interval authoring & scheduling enabled' : 'Clinician Read-Only View: Personal mutations disabled'),
          () => fuelBadge()
        )
        : h.span(),
      () => can(PERM.WRITE_OWN) && ckptAvail.val && !liveOn.val ? h.div({ class: 'pk-card', style: 'border-color:#f59e0b;display:flex;gap:8px;align-items:center' },
        h.span(`Recover crashed ${ckptAvail.val.sport} (${fmtT(ckptAvail.val.dur_s)})`),
        h.button({ 'data-on': 'true', onclick: () => startLive(false, ckptAvail.val) }, 'Resume'),
        h.button({ onclick: async () => { await db.exec(`DELETE FROM sessions WHERE id='ckpt_active'`, [], ['sessions']); ckptAvail.val = null; notify?.cancel('cardio:ckpt'); } }, 'Discard')
      ) : h.span(),
      () => can(PERM.WRITE_OWN)
        ? h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
          h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
            h.b('Live & Intervals'),
            h.select({ onchange: e => { liveSport.val = e.target.value; } }, ...SPORTS.map(s => h.option({ value: s, selected: liveSport.val === s }, s))),
            () => fuelBadge(),
            h.button({ style: 'margin-left:auto', onclick: () => impIn.click() }, 'Import .FIT/.GPX/.TCX'), impIn
          ),
          () => liveOn.val
            ? h.div({ style: 'display:grid;gap:6px' },
              h.div({ style: 'font-size:22px;font-weight:700' }, `${fmtT(liveSec.val)} · ${(liveDist.val / 1e3).toFixed(2)}km · ${state.bleHr?.bpm || liveHr.val || '--'} bpm`),
              ivStepLabel.val ? h.div(h.b(ivStepLabel.val)) : null,
              h.small(`Ele +${liveEle.val.toFixed(0)}m · TRIMP ${trimpFromZones(liveZones)} · Laps ${liveSplits.val.length}`),
              h.div({ style: 'display:flex;gap:6px' },
                h.button({ onclick: togglePause }, livePaused.val ? 'Resume' : 'Pause'),
                h.button({ onclick: () => addLap() }, 'Lap'),
                h.button({ 'data-on': 'true', onclick: finishLive }, 'Finish')
              )
            )
            : h.div({ style: 'display:grid;gap:6px' },
              h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
                h.button({ 'data-on': 'true', onclick: () => startLive(false) }, 'Start Free Session'),
                h.button({ onclick: () => startLive(true) }, 'Run Interval Plan')
              ),
              h.details(h.summary('Interval Builder & Scheduler'), renderIntervalBuilder())
            ),
          () => rpePrompt.val ? h.div({ class: 'pk-card' },
            h.b('Session RPE (CR-10): '),
            h.div({ style: 'display:flex;gap:4px;flex-wrap:wrap;margin-top:6px' }, ...Array.from({ length: 11 }, (_, i) => h.button({ onclick: () => commitLiveRpe(i) }, String(i))))
          ) : null
        )
        : (can(PERM.WRITE_PLAN)
          ? h.div({ class: 'pk-card', style: 'display:grid;gap:6px' }, h.b('Coach Interval Builder & Scheduler'), renderIntervalBuilder())
          : h.span()),
      () => can(PERM.WRITE_OWN) ? qForm : h.span(),
      () => can(PERM.READ_SESS) ? h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
        h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
          h.b('Activity Log'),
          ...['all', ...SPORTS].map(s => h.button({ 'data-on': () => actSport.val === s, onclick: () => { actSport.val = s; actPage.val = 0; loadActivity(); } }, s)),
          ...[7, 30, 90, 0].map(d => h.button({ 'data-on': () => actRange.val === d, onclick: () => { actRange.val = d; actPage.val = 0; loadActivity(); } }, d ? `${d}d` : 'All')),
          h.button({ style: 'margin-left:auto', onclick: openExportSheet }, () => hasCap(PRO_CAP) ? 'Batch GPX/TCX' : 'Batch GPX/TCX (Pro)')
        ),
        () => h.div({ style: 'display:grid;gap:6px' }, ...actRows.val.map(r => {
          const m = jParse(r.metrics, {});
          return h.div({ style: 'display:flex;gap:6px;align-items:center;border-top:1px solid #8883;padding-top:6px;flex-wrap:wrap' },
            h.span({ style: 'margin-right:auto' }, h.b(`${r.day} ${r.sport}`), ` · ${fmtT(r.dur_s)}${m.distM ? ` · ${(m.distM / 1e3).toFixed(2)}km` : ''} `, h.small(`[${r.src || 'live'}]`)),
            r.hasTrack ? h.button({ onclick: () => openMapSheet(r.id) }, 'Map') : null,
            h.button({ onclick: () => exportBasicSummary(r) }, 'Summary'),
            can(PERM.WRITE_OWN) ? h.button({ onclick: () => openEditSheet(r) }, 'Edit') : null,
            can(PERM.WRITE_OWN) ? h.button({ onclick: () => deleteDeferred(r.id) }, 'Del') : null
          );
        })),
        h.div({ style: 'display:flex;gap:6px' },
          h.button({ onclick: () => { if (actPage.val > 0) { actPage.val--; loadActivity(); } } }, 'Prev'),
          h.button({ onclick: () => { if (actRows.val.length === 25) { actPage.val++; loadActivity(); } } }, 'Next')
        )
      ) : h.span()
    );
  };

  const renderRoutesPbs = () => h.div({ style: 'display:grid;gap:12px' },
    h.div({ class: 'pk-card', style: 'display:grid;gap:8px' },
      h.b('Personal Bests (Running & Multi-Sport)'),
      () => h.div({ style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px' },
        ...[...Object.entries(runPbs.val), ...Object.entries(multiPbs.val)].map(([k, v]) => h.div({ class: 'pk-card', style: 'padding:8px' },
          h.small(k.replace('_', ' ').toUpperCase()), h.div(h.b(v.disp)), h.small(v.day), ' ',
          can(PERM.WRITE_OWN) ? h.button({ style: 'padding:2px 6px;font-size:11px', onclick: () => excludePb(v.id, k) }, '×') : null
        ))
      )
    ),
    h.div({ class: 'pk-card', style: 'display:grid;gap:10px' },
      h.div({ style: 'display:flex;justify-content:space-between;align-items:center' },
        h.b('Saved GPS Routes'),
        h.button({ onclick: openExportSheet }, () => hasCap(PRO_CAP) ? 'Batch GPX/TCX' : 'Batch GPX/TCX (Pro)')
      ),
      () => h.div({ style: 'display:grid;gap:10px' }, ...routeRows.val.map(r => {
        const trk = jParse(r.track, []), m = jParse(r.metrics, {});
        return h.div({ class: 'pk-card', style: 'display:grid;gap:6px' },
          h.div({ style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
            h.b({ style: 'margin-right:auto' }, `${r.day} ${r.sport} · ${((m.distM || 0) / 1e3).toFixed(2)}km`),
            h.button({ onclick: () => openMapSheet(r.id) }, () => can(PERM.WRITE_OWN) ? 'Inspect / Edit Track' : 'Inspect Track'),
            h.button({
              onclick: async () => {
                const step = Math.max(1, Math.ceil(trk.length / 120));
                const link = await share.packLink({ type: 'route', sport: r.sport, day: r.day, track: trk.filter((_, i) => i % step === 0).map(p => [p[0], p[1], p[2] || 0]) });
                await navigator.clipboard?.writeText(link).catch(() => {});
                ui.toast('Route share link copied');
              }
            }, 'Share'),
            can(PERM.WRITE_OWN) ? h.button({ onclick: () => { if (confirm('Delete route?')) deleteDeferred(r.id); } }, 'Delete') : null
          ),
          routeSvgs(trk)
        );
      }))
    )
  );

  const renderZoneDrawer = () => {
    ensureZones();
    return h.div({ style: 'display:grid;gap:10px' },
      h.h3({ style: 'margin:0' }, 'Heart-Rate Zones'),
      () => zonesFallback.val && prof.val.rawMax == null && prof.val.birthYear == null
        ? h.small('Talk-Test RPE zone fallback active until birth year or Max HR is set.')
        : h.span(),
      () => calNudge.val && can(PERM.WRITE_OWN) ? h.div({ class: 'pk-card', style: 'border-color:#10b981' },
        calNudge.val.msg, ' ',
        h.button({
          'data-on': 'true',
          onclick: () => {
            const { path, field, val } = calNudge.val;
            saveProf({ [field]: val }, 'passive');
            calNudge.val = null;
            jitai?.record?.('cardio_cal', 'acted', { path, field, val });
          }
        }, 'Apply')
      ) : h.span(),
      () => {
        const p = prof.val, ro = !can(PERM.WRITE_OWN);
        const sel = h.select({ disabled: ro, onchange: e => onModelChange(e.target.value, sel) },
          ...[['tanaka', 'Tanaka'], ['hrr', 'Karvonen HRR'], ['lthr', 'LTHR']].map(([v, l]) => h.option({ value: v, selected: p.model === v }, l))
        );
        return h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
          h.label('Birth year ', h.input({
            type: 'number', min: 1920, max: 2015, placeholder: 'YYYY', value: p.birthYear ?? '', disabled: ro, style: 'width:74px',
            onchange: e => {
              const y = e.target.value ? +e.target.value : null;
              if (y && (y < 1920 || y > 2015)) return;
              saveProf({ birthYear: y }, 'manual');
            }
          })),
          sel,
          h.small(`${p.age ? `Age ${p.age} · ` : ''}Max ${p.hrMax} · RHR ${p.rhr} · LTHR ${p.lthr}`)
        );
      },
      () => h.div({ style: 'display:grid;gap:4px' }, ...zoneBounds().map((hi, i, arr) => h.div({ style: 'display:flex;justify-content:space-between' }, h.b(`Z${i + 1}: ${i ? arr[i - 1] + 1 : 0}–${hi} bpm`), h.small(TALK[i])))),
      () => can(PERM.WRITE_OWN) ? h.details(h.summary('Manual Zone Overrides'),
        h.div({ style: 'display:flex;gap:4px;margin-top:6px' }, ...zoneBounds().map((v, i) => h.input({
          type: 'number', value: v, style: 'width:58px',
          onchange: e => { const m = [...zoneBounds()]; m[i] = +e.target.value; saveProf({ manual: m }, 'manual'); }
        }))),
        h.button({ style: 'margin-top:6px', onclick: () => saveProf({ manual: null }, 'manual') }, 'Reset Auto')
      ) : h.span()
    );
  };

  const renderExportDrawer = () => {
    const fDay = h.input({ type: 'date', value: isoDay(Date.now() - 30 * 864e5) }), tDay = h.input({ type: 'date', value: isoDay() });
    const exportActive = fmt => {
      if (!liveTrack.length) return ui.toast('No active live GPS track');
      runExport(fmt, null, null, [{
        id: `live_${liveT0}`, day: isoDay(liveT0 || Date.now()), ts: liveT0 || Date.now(),
        dur_s: Math.max(1, liveSec.val), sport: liveSport.val,
        metrics: { distM: liveDist.val, eleGainM: liveEle.val },
        details: { splits: liveSplits.val }, track: liveTrack
      }]);
    };
    return h.div({ style: 'display:grid;gap:10px' },
      h.h3({ style: 'margin:0' }, 'Pro-Lab GPX / TCX Export'),
      h.div({ style: 'display:flex;gap:6px;align-items:center' }, fDay, '→', tDay),
      h.div({ style: 'display:flex;gap:6px;flex-wrap:wrap' },
        h.button({ 'data-on': 'true', onclick: () => runExport('gpx', fDay.value, tDay.value) }, 'Batch .GPX 1.1'),
        h.button({ onclick: () => runExport('tcx', fDay.value, tDay.value) }, 'Batch .TCX (Splits)'),
        () => liveTrack.length ? h.button({ onclick: () => exportActive('gpx') }, 'Active Track .GPX') : null
      )
    );
  };

  const renderWidget = () => h.div({ style: 'display:grid;gap:6px' },
    h.div({ style: 'display:flex;justify-content:space-between' }, h.b('Recent Cardio'), h.button({ onclick: () => { state.activeView = 'cardio-live'; } }, 'Open')),
    () => recentRows.val.length
      ? h.div({ style: 'display:grid;gap:4px' }, ...recentRows.val.map(r => {
        const m = jParse(r.metrics, {});
        return h.div({ style: 'display:flex;justify-content:space-between' }, h.span(`${r.day} ${r.sport}`), h.small(`${fmtT(r.dur_s)}${m.distM ? ` · ${(m.distM / 1e3).toFixed(1)}km` : ''}`));
      }))
      : h.small('No recent cardio sessions')
  );

  // --- EVENTS & BOOTSTRAP ---
  const handleNotifAction = a => {
    if (!can(PERM.WRITE_OWN)) return;
    const d = a?.detail || a || {};
    const id = String(d.id || ''), act = String(d.actionId || d.act || '').toUpperCase(), data = d.data || {};
    if (id === 'workout' || id.startsWith('intv:')) {
      if (act === 'SNOOZE' || act === 'SNOOZED') {
        if (jitai?.record) jitai.record('workout', 'snoozed', { snoozeMin: d.snoozeMin || 15 });
        else schedNotify({
          id, tag: 'cardio_interval', cat: 'nudge', prio: 'normal', at: Date.now() + 3600e3,
          title: `Interval Workout: ${data.name || 'Cardio'}`, body: data.steps || 'Scheduled cardio session ready.',
          actions: ['OPEN', 'SNOOZE'], data
        });
      } else if (act === 'DISMISS' || act === 'DISMISSED') {
        jitai?.record?.('workout', 'dismissed');
      } else if (act === 'OPEN' || act === 'DONE' || act === 'ACTED') {
        jitai?.record?.('workout', 'acted');
        if (data.name) ivName.val = data.name;
        if (data.steps) ivSpec.val = data.steps;
        state.activeView = 'cardio-live';
        if (!liveOn.val && !data.lowReadiness) startLive(true, null, data.intervalId || null);
      }
    } else if (id === 'cardio_cal' || data.kind === 'zone-cal') {
      if (act === 'DISMISS' || act === 'DISMISSED') jitai?.record?.('cardio_cal', 'dismissed');
      else if (act === 'SNOOZE' || act === 'SNOOZED') jitai?.record?.('cardio_cal', 'snoozed', { snoozeMin: d.snoozeMin || 15 });
      else if (act === 'OPEN' || act === 'DONE' || act === 'ACTED') ui.sheet(renderZoneDrawer());
    } else if (act === 'OPEN' && data.kind === 'ckpt' && ckptAvail.val && !liveOn.val) {
      state.activeView = 'cardio-live';
      startLive(false, ckptAvail.val);
    }
  };

  events.on('ble:hr', f => { if (f?.bpm) liveHr.val = f.bpm; });
  events.on('gps:delta', d => { if (liveOn.val && !livePaused.val && d?.pt) { liveDist.val = d.distM; liveEle.val = d.eleGainM; liveTrack.push(d.pt); } });
  events.on('cardio:track', d => { if (d && !d.live && (d.inspect || d.id)) openMapSheet(d.id, d.track); });
  events.on('biometrics:daily', () => { energyRev.val++; });
  events.on('nav:change', d => {
    const l = d?.detail?.launch || d?.launch || state.pendingLaunch;
    if (l?.kind === 'cardio') consumeLaunch(l);
  });
  events.on('notify:action', handleNotifAction);
  events.on('native:action', a => {
    const d = a?.detail || a || {};
    if (d.kind === 'jitai' || String(d.id || '').startsWith('intv:') || d.id === 'workout' || d.id === 'cardio_cal') handleNotifAction(d);
  });
  events.on('share:join', async p => {
    if (p?.type !== 'route' || !p.track?.length) return;
    if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only role cannot import shared routes');
    const ts = Date.now(), id = `shr_${ts}`;
    await db.exec(`INSERT OR IGNORE INTO sessions(id,day,ts,dur_s,kind,sport,metrics,details,track,src) VALUES(?,?,?,0,'cardio',?,'{}','{}',?,'share')`,
      [id, p.day || isoDay(ts), ts, p.sport || 'run', JSON.stringify(p.track)], ['sessions']);
    ui.toast('Community route saved');
  });
  events.on('db:changed', tags => {
    if (tags.includes('*') || tags.includes('vault_items')) { authRev.val++; loadActivity(); loadRoutes(); computePbs(); }
    if (tags.includes('*') || tags.includes('sessions')) { energyRev.val++; loadActivity(); loadRoutes(); computePbs(); }
    if (tags.includes('*') || tags.includes('profile') || tags.includes('kv_cfg') || tags.includes('daily_bio')) { energyRev.val++; loadProf(); syncTodaySchedule(); }
    if (tags.includes('*') || tags.includes('schedule')) { energyRev.val++; syncTodaySchedule(); }
    if (tags.includes('*') || tags.includes('catalog')) db.query(`SELECT id,name,spec FROM catalog WHERE kind='interval'`).then(r => { ivPlans.val = r; }).catch(() => {});
  });

  const dispose = () => {
    clockOff?.(); wakeHandle?.release?.().catch(() => {});
    if (liveOn.val) saveCkpt();
    activeSchedId = null;
    state.cardioActive = state.cardioLive = state.cardioPaused = false;
    flushDeletions();
  };
  defer(dispose);

  (async () => {
    await Promise.all([loadProf(), loadActivity(), loadRoutes(), computePbs(), syncTodaySchedule()]);
    ivPlans.val = await db.query(`SELECT id,name,spec FROM catalog WHERE kind='interval'`).catch(() => []);
    if (!can(PERM.WRITE_OWN)) return;
    const [ck] = await db.query(`SELECT ts,dur_s,sport,metrics,details,track FROM sessions WHERE id='ckpt_active'`).catch(() => []);
    if (ck) {
      const parsedCk = { ...ck, metrics: jParse(ck.metrics, {}), details: jParse(ck.details, {}), track: jParse(ck.track, []) };
      ckptAvail.val = parsedCk;
      notify?.send({
        id: 'cardio:ckpt', dedupKey: `ckpt:${ck.ts}`, cat: 'urgent', prio: 'normal',
        title: 'Unfinished Cardio Session Found',
        body: `${Math.round((ck.dur_s || 0) / 60)}m ${ck.sport || 'cardio'} & ${parsedCk.details?.splits?.length || 0} splits preserved.`,
        actions: ['OPEN'], data: { kind: 'ckpt' }
      });
    }
    if (state.pendingLaunch?.kind === 'cardio') consumeLaunch(state.pendingLaunch);
  })();

  return {
    facets: [
      { kind: 'tab', id: 'cardio-live', pillar: 'Train', title: 'Cardio', render: renderMain },
      { kind: 'tab', id: 'cardio-routes', pillar: 'Train', title: 'Routes & PBs', render: renderRoutesPbs },
      { kind: 'widget', id: 'cardio-recent', title: 'Recent Cardio', prio: 20, render: renderWidget },
      { kind: 'drawer', id: 'cardio-zones', title: 'HR Zones', render: renderZoneDrawer },
      { kind: 'action', id: 'cardio-quick', title: 'Start Cardio', run: () => { if (!can(PERM.WRITE_OWN)) return ui.toast('Read-only role'); state.activeView = 'cardio-live'; if (!liveOn.val) startLive(); } },
      { kind: 'drawer', id: 'cardio-export', title: 'Export GPX/TCX', tier: PRO_CAP, entitle: PRO_CAP, render: renderExportDrawer }
    ],
    dispose
  };
}
