/**
 * @fileoverview Manages zero-friction heart-rate zone calibration (Tanaka age bootstrap, optional overnight RHR auto-hydration from biometrics:daily for Karvonen HRR alongside Tanaka/LTHR, passive auto-calibration prompts inside the Cardio settings drawer, and collapsed manual overrides) with Talk-Test effort cues.
 * Embeds into the main Cardio settings drawer (no standalone top-level dock tab) and propagates profile updates via null-safe state.cardioProf assignments and cardio:prof events with zero SQLite dependency.
 * Functions as a standalone, zero-import cartridge that cleans up listeners and drawer registrations in dispose().
 */
export default ({ van, tags, state, emit, on, ui, registry }) => {
  const { article, div, label, input, select, option, button, details, summary, b, small, span } = tags;
  const unsubs = [];
  const tanaka = (age) => Math.round(208 - 0.7 * Math.max(10, Math.min(100, +age || 35)));
  const CUES = [
    ["Recovery", "Easy conversation"],
    ["Aerobic", "Full sentences"],
    ["Tempo", "Short phrases"],
    ["Threshold", "Few words only"],
    ["Max", "Unable to talk"]
  ];
  const effectiveMode = (p) => {
    const mhr = +p.mhr || tanaka(p.age), rhr = +p.rhr || 0, lthr = +p.lthr || 0;
    return p.method === "lthr" && lthr > 0 ? "lthr" : p.method === "hrr" && rhr > 0 && mhr > rhr ? "hrr" : "pct_max";
  };
  const calcZones = (p) => {
    const mhr = +p.mhr || tanaka(p.age), rhr = +p.rhr || 0, lthr = +p.lthr || 0;
    const mode = effectiveMode(p);
    const mins = mode === "hrr"
      ? [.5, .6, .7, .8, .9].map(k => Math.round(rhr + k * (mhr - rhr)))
      : mode === "lthr"
        ? [.81, .89, .93, .99, 1.06].map(k => Math.round(k * lthr))
        : [.5, .6, .7, .8, .9].map(k => Math.round(k * mhr));
    return mins.map((min, i) => ({ z: i + 1, min, max: i < 4 ? mins[i + 1] - 1 : Math.max(min, mhr), label: CUES[i][0], cue: CUES[i][1] }));
  };
  const baseDefaults = () => ({
    age: 35,
    rhr: 0,
    mhr: tanaka(35),
    lthr: 0,
    method: "pct_max",
    source: "default",
    pbOptIn: false,
    rhrAutoHydrate: false,
    rhrSource: null,
    rhrUpdatedAt: null,
    wearableRhr: null,
    wearableRhrAt: null,
    wearableRhrDevice: null,
    pendingSuggestion: null,
    dismissed: {}
  });
  const seed = () => {
    const d = { ...baseDefaults(), ...(state?.cardioProf?.val || {}) };
    return { ...d, zones: calcZones(d) };
  };
  const prof = van.state(seed());
  let syncing = false;

  const safeEmit = (ev, payload) => { try { emit?.(ev, payload); } catch {} };

  const extractOvernightRhr = (payload) => {
    if (!payload) return null;
    const pick = (rec) => {
      if (!rec || typeof rec !== "object") return null;
      const raw = rec.overnightRhr ?? rec.overnight_rhr ?? rec.restingHr ?? rec.resting_hr ?? rec.rhr ?? rec.rhrBpm ?? rec.rhr_bpm
        ?? rec.metrics?.overnightRhr ?? rec.metrics?.restingHr ?? rec.metrics?.rhr;
      const val = Math.round(+raw);
      if (!Number.isFinite(val) || val < 30 || val > 120) return null;
      const at = rec.date || rec.day || rec.updatedAt || rec.ts || Date.now();
      const device = rec.device || rec.wearable || rec.source || "wearable";
      return { value: val, at, device };
    };
    if (Array.isArray(payload)) {
      for (let i = payload.length - 1; i >= 0; i--) {
        const hit = pick(payload[i]);
        if (hit) return hit;
      }
      return null;
    }
    return pick(payload)
      || pick(payload.latest)
      || pick(payload.daily)
      || (Array.isArray(payload.days) ? extractOvernightRhr(payload.days) : null)
      || (Array.isArray(payload.entries) ? extractOvernightRhr(payload.entries) : null);
  };

  const notifyPrompt = (suggestion) => {
    safeEmit("cardio:calibration:prompt", {
      id: "cardio-zones",
      slot: "cardio:settings",
      suggestion: suggestion || null,
      accept: () => acceptSuggestion(false),
      dismiss: dismissSuggestion,
      render: promptView
    });
  };

  const set = (patch) => {
    const prevPrompt = prof.val.pendingSuggestion;
    const merged = { ...prof.val, ...patch };
    const next = { ...merged, zones: calcZones(merged) };
    syncing = true;
    prof.val = next;
    try { if (state?.cardioProf) state.cardioProf.val = next; } catch {}
    safeEmit("cardio:prof", next);
    syncing = false;
    if (next.pendingSuggestion !== prevPrompt) notifyPrompt(next.pendingSuggestion);
  };

  const onAge = (val) => {
    const age = Math.max(10, Math.min(100, +val || 35));
    const patch = { age };
    if (prof.val.source !== "manual") {
      patch.mhr = tanaka(age);
      patch.source = "age_tanaka";
    }
    set(patch);
  };

  const acceptSuggestion = (enableRhrSync = false) => {
    const s = prof.val.pendingSuggestion;
    if (!s) return;
    const patch = { [s.field]: s.value, source: "auto_calibrated", pendingSuggestion: null };
    if (s.field === "rhr") {
      if (prof.val.method !== "lthr" || !(+prof.val.lthr > 0)) patch.method = "hrr";
      if (s.source) patch.rhrSource = s.source;
      if (s.at) patch.rhrUpdatedAt = s.at;
      if (enableRhrSync && s.source === "biometrics:daily") patch.rhrAutoHydrate = true;
    }
    if (s.field === "lthr") patch.method = "lthr";
    set(patch);
  };

  const dismissSuggestion = () => {
    const s = prof.val.pendingSuggestion;
    if (!s) return;
    set({ pendingSuggestion: null, dismissed: { ...(prof.val.dismissed || {}), [`${s.field}:${s.value}`]: Date.now() } });
  };

  const applyWearableRhr = (hit, forceEnable = false) => {
    const cur = prof.val;
    const mhr = +cur.mhr || tanaka(cur.age);
    const keepLthr = cur.method === "lthr" && +cur.lthr > 0;
    const nextMethod = keepLthr ? "lthr" : mhr > hit.value ? "hrr" : cur.method;
    const patch = {
      wearableRhr: hit.value,
      wearableRhrAt: hit.at,
      wearableRhrDevice: hit.device,
      rhr: hit.value,
      rhrSource: "biometrics:daily",
      rhrUpdatedAt: hit.at,
      method: nextMethod
    };
    if (forceEnable) patch.rhrAutoHydrate = true;
    if (cur.source !== "manual") patch.source = "auto_calibrated";
    if (cur.pendingSuggestion?.field === "rhr") patch.pendingSuggestion = null;
    if (
      forceEnable
      || cur.rhr !== hit.value
      || cur.wearableRhr !== hit.value
      || cur.method !== nextMethod
      || cur.rhrSource !== "biometrics:daily"
    ) {
      set(patch);
    }
  };

  const onBiometricsDaily = (payload) => {
    const hit = extractOvernightRhr(payload);
    if (!hit) return;
    const cur = prof.val;
    if (cur.rhrAutoHydrate) {
      applyWearableRhr(hit, false);
      return;
    }
    const patch = {
      wearableRhr: hit.value,
      wearableRhrAt: hit.at,
      wearableRhrDevice: hit.device
    };
    const key = `rhr:${hit.value}`;
    const dismissed = Boolean(cur.dismissed?.[key]);
    const diff = Math.abs((+cur.rhr || 0) - hit.value);
    const canPrompt = !dismissed
      && (+cur.rhr === 0 || (cur.source !== "manual" && diff >= 2))
      && (!cur.pendingSuggestion || cur.pendingSuggestion.field === "rhr");
    if (canPrompt) {
      patch.pendingSuggestion = {
        field: "rhr",
        value: hit.value,
        source: "biometrics:daily",
        at: hit.at,
        label: `Overnight RHR ${hit.value} bpm (${hit.device}) — enable Karvonen HRR`
      };
    }
    if (cur.wearableRhr !== hit.value || cur.wearableRhrAt !== hit.at || patch.pendingSuggestion) {
      set(patch);
    }
  };

  const toggleRhrAutoHydrate = (enabled) => {
    const onFlag = Boolean(enabled);
    if (!onFlag) {
      set({ rhrAutoHydrate: false });
      return;
    }
    const cached = prof.val.wearableRhr
      ? { value: prof.val.wearableRhr, at: prof.val.wearableRhrAt || Date.now(), device: prof.val.wearableRhrDevice || "wearable" }
      : extractOvernightRhr(state?.biometricsDaily?.val ?? state?.["biometrics:daily"]?.val);
    if (cached) {
      applyWearableRhr(cached, true);
    } else {
      set({ rhrAutoHydrate: true });
      safeEmit("biometrics:daily:request", { from: "cardio-zones" });
    }
  };

  const badgeText = () => {
    if (prof.val.source === "auto_calibrated" && prof.val.rhrSource === "biometrics:daily") {
      return "Auto-Calibrated (Wearable RHR)";
    }
    return ({
      default: "Estimated (Tanaka default)",
      age_tanaka: "Estimated (Age Tanaka)",
      auto_calibrated: "Auto-Calibrated",
      manual: "Manual Override"
    }[prof.val.source] || "Estimated");
  };

  const modelSummary = () => {
    const p = prof.val;
    const mode = effectiveMode(p);
    const modelLabel = mode === "hrr"
      ? `Karvonen HRR (${Math.max(0, (+p.mhr || tanaka(p.age)) - (+p.rhr || 0))} bpm reserve)`
      : mode === "lthr"
        ? `Friel %LTHR (${p.lthr} bpm)`
        : p.method === "hrr"
          ? "%HRmax (needs RHR for HRR)"
          : "%HRmax (Tanaka)";
    const rhrPart = +p.rhr > 0 ? ` · RHR ${p.rhr} bpm` : "";
    return `MaxHR ${p.mhr} bpm${rhrPart} · ${modelLabel}`;
  };

  const promptView = () => {
    const s = prof.val.pendingSuggestion;
    if (!s) return "";
    const isWearableRhr = s.field === "rhr" && s.source === "biometrics:daily" && !prof.val.rhrAutoHydrate;
    return div({ style: "border:1px solid var(--ac);padding:.45rem .55rem;border-radius:6px;display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap" },
      small(b("Calibration Ready: "), s.label),
      div({ style: "display:flex;gap:.35rem;flex-wrap:wrap" },
        button({ type: "button", style: "background:var(--ac);color:#fff", onclick: () => acceptSuggestion(false) }, "Accept"),
        isWearableRhr
          ? button({ type: "button", onclick: () => acceptSuggestion(true) }, "Accept & Auto-Sync")
          : "",
        button({ type: "button", onclick: dismissSuggestion }, "Dismiss")));
  };

  const settingsView = () => article({ style: "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;display:grid;gap:.55rem" },
    div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap" },
      b("Heart Rate Zones"),
      small({ style: "padding:.1rem .45rem;border:1px solid var(--bd);border-radius:99px" }, badgeText)),
    promptView,
    div({ style: "display:flex;gap:.6rem;align-items:center;flex-wrap:wrap" },
      label("Age (optional) ", input({ type: "number", min: 10, max: 100, value: () => prof.val.age || 35, style: "width:4.2rem", onchange: e => onAge(e.target.value) })),
      small(modelSummary)),
    div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap;padding:.35rem .45rem;border:1px solid var(--bd);border-radius:6px" },
      label({ style: "display:flex;align-items:center;gap:.4rem;font-size:.86rem;cursor:pointer" },
        input({ type: "checkbox", checked: () => Boolean(prof.val.rhrAutoHydrate), onchange: e => toggleRhrAutoHydrate(e.target.checked) }),
        span("Auto-hydrate overnight RHR (wearable)")),
      small({ style: "opacity:.8" }, () => {
        const p = prof.val;
        if (p.rhrAutoHydrate && p.rhrSource === "biometrics:daily" && +p.rhr > 0) return `Synced ${p.rhr} bpm`;
        if (+p.wearableRhr > 0) return `Available: ${p.wearableRhr} bpm`;
        return p.rhrAutoHydrate ? "Listening to biometrics:daily" : "Optional for Karvonen HRR";
      })),
    () => div({ style: "display:grid;gap:.25rem" },
      ...calcZones(prof.val).map(z =>
        div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;padding:.25rem .45rem;border:1px solid var(--bd);border-radius:6px;font-size:.88rem" },
          span(b(`Z${z.z} ${z.label}`), small(` — ${z.cue}`)),
          small(b(`${z.min}–${z.max} bpm`))))),
    details(
      summary({ style: "cursor:pointer;font-size:.88rem;opacity:.85" }, "Advanced Calibration (Manual Override)"),
      div({ style: "display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;padding-top:.45rem" },
        label("Model ", select({ value: () => prof.val.method, onchange: e => set({ method: e.target.value, source: "manual" }) },
          option({ value: "pct_max", selected: () => prof.val.method === "pct_max" }, "%HRmax (Tanaka)"),
          option({ value: "hrr", selected: () => prof.val.method === "hrr" }, "Karvonen HRR"),
          option({ value: "lthr", selected: () => prof.val.method === "lthr" }, "Friel %LTHR"))),
        label("RHR ", input({ type: "number", min: 0, max: 120, value: () => prof.val.rhr, style: "width:4rem", onchange: e => set({ rhr: Math.max(0, +e.target.value || 0), rhrSource: "manual", rhrAutoHydrate: false, source: "manual" }) })),
        label("MaxHR ", input({ type: "number", min: 100, max: 230, value: () => prof.val.mhr, style: "width:4rem", onchange: e => set({ mhr: Math.max(100, +e.target.value || tanaka(prof.val.age)), source: "manual" }) })),
        label("LTHR ", input({ type: "number", min: 0, max: 220, value: () => prof.val.lthr, style: "width:4rem", onchange: e => set({ lthr: Math.max(0, +e.target.value || 0), source: "manual" }) })),
        button({ type: "button", onclick: () => set({ rhr: 0, lthr: 0, mhr: tanaka(prof.val.age), method: "pct_max", source: "age_tanaka", rhrSource: null, rhrUpdatedAt: null, rhrAutoHydrate: false, pendingSuggestion: null }) }, "Use Age Estimate"))));

  const drawerPanel = {
    id: "cardio-zones",
    slot: "cardio:settings",
    title: "Heart Rate Zones",
    order: 20,
    view: settingsView,
    render: settingsView,
    renderPrompt: promptView,
    hasPending: () => Boolean(prof.val.pendingSuggestion)
  };

  const registerDrawer = () => {
    safeEmit("cardio:settings:register", drawerPanel);
    if (prof.val.pendingSuggestion) notifyPrompt(prof.val.pendingSuggestion);
  };

  try {
    if (typeof registry?.register === "function") {
      const off = registry.register("cardio:settings", drawerPanel);
      unsubs.push(typeof off === "function" ? off : () => { try { registry.unregister?.("cardio:settings", "cardio-zones"); } catch {} });
    } else if (typeof registry?.registerSlot === "function") {
      const off = registry.registerSlot("cardio:settings", drawerPanel);
      unsubs.push(typeof off === "function" ? off : () => { try { registry.unregisterSlot?.("cardio:settings", "cardio-zones"); } catch {} });
    }
  } catch {}

  try {
    if (typeof ui?.registerDrawerSection === "function") {
      const off = ui.registerDrawerSection("cardio:settings", drawerPanel);
      if (typeof off === "function") unsubs.push(off);
    }
  } catch {}

  try {
    if (state?.cardioSettingsPanels && Array.isArray(state.cardioSettingsPanels.val)) {
      state.cardioSettingsPanels.val = [...state.cardioSettingsPanels.val.filter(x => x?.id !== "cardio-zones"), drawerPanel];
      unsubs.push(() => {
        try {
          if (Array.isArray(state?.cardioSettingsPanels?.val)) {
            state.cardioSettingsPanels.val = state.cardioSettingsPanels.val.filter(x => x?.id !== "cardio-zones");
          }
        } catch {}
      });
    }
  } catch {}

  if (on) {
    unsubs.push(on("cardio:prof", p => {
      if (syncing || !p) return;
      const prevPrompt = prof.val.pendingSuggestion;
      const merged = { ...prof.val, ...p };
      prof.val = { ...merged, zones: calcZones(merged) };
      if (prof.val.pendingSuggestion !== prevPrompt) notifyPrompt(prof.val.pendingSuggestion);
    }));
    unsubs.push(on("biometrics:daily", onBiometricsDaily));
    unsubs.push(on("cardio:settings:discover", registerDrawer));
    unsubs.push(on("cardio:settings:open", registerDrawer));
  }

  registerDrawer();
  const initialBio = state?.biometricsDaily?.val ?? state?.["biometrics:daily"]?.val;
  if (initialBio) onBiometricsDaily(initialBio);
  else if (prof.val.rhrAutoHydrate) safeEmit("biometrics:daily:request", { from: "cardio-zones" });

  return {
    id: "cardio-zones",
    dock: false,
    tab: false,
    slot: "cardio:settings",
    title: "Heart Rate Zones",
    settingsView,
    promptView,
    drawerPanel,
    dispose() {
      safeEmit("cardio:settings:unregister", { id: "cardio-zones", slot: "cardio:settings" });
      safeEmit("cardio:calibration:prompt", { id: "cardio-zones", slot: "cardio:settings", suggestion: null });
      unsubs.splice(0).forEach(u => { try { u?.(); } catch {} });
    }
  };
};
