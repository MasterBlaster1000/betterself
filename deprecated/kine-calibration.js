/**
 * @fileoverview Inline strength & fitness calibration onboarding step for kine-profile and kine-planner.
 * Estimates strength tier, experience level, and baseline training load from 5-10 RM, bodyweight, or cardio/RPE inputs,
 * persists calibrated defaults idempotently to SQLite kineCfg (id='main'), removes itself from planner once completed,
 * and collapses to a compact recalibration drawer inside profile with no standalone navigation tab.
 */
export default (ctx) => {
  const { van, tags, toast, db, on, emit, ui, registry } = ctx;
  const { section, details, summary, div, span, select, option, input, button, small, strong } = tags;
  const cl = [], mounted = new Set();
  let disposed = false, syncQueued = false;

  const card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const row = "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.45rem 0";
  const muted = "opacity:.75;font-size:.82rem";
  const ghostBtn = "background:transparent;border:1px solid var(--bd);opacity:.85";

  const DEF = { tier: "Intermediate", exp: "1-2y", load: 40, calibrated: false };
  const cfg = van.state(DEF);
  const ready = van.state(false);
  const calibrated = van.state(false);
  const cal = van.state({ m: "rm", a: 60, b: 8 });

  const uid = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `cal-${Date.now()}`);
  const initP = db.run("CREATE TABLE IF NOT EXISTS kineCfg(id TEXT PRIMARY KEY,val TEXT)", [], "kine").catch(() => {});

  const load = async () => {
    await initP;
    const r = await db.query("SELECT val FROM kineCfg WHERE id='main'").catch(() => []);
    if (disposed) return;
    if (r?.[0]?.val) {
      try {
        const parsed = JSON.parse(r[0].val);
        const isDone =
          parsed.calibrated === true ||
          (parsed.calibrated !== false && typeof parsed.load === "number" && !!parsed.tier && !!parsed.exp);
        cfg.val = { ...DEF, ...parsed, calibrated: isDone };
        calibrated.val = isDone;
      } catch {}
    } else {
      cfg.val = { ...DEF };
      calibrated.val = false;
    }
    ready.val = true;
  };

  const persist = async (next) => {
    await initP;
    await db.run(
      "INSERT INTO kineCfg(id,val) VALUES('main',?) ON CONFLICT(id) DO UPDATE SET val=excluded.val",
      [JSON.stringify(next)],
      "kine"
    );
    if (disposed) return;
    cfg.val = next;
    calibrated.val = !!next.calibrated;
    emit?.("kine:calibrated", next);
  };

  const runCal = async () => {
    const { m } = cal.val;
    const a = Math.max(1, Number(cal.val.a) || 0);
    const b = Math.max(1, Number(cal.val.b) || 0);
    const rm = m === "rm" ? a * (1 + b / 30) : m === "bw" ? a * 2.5 : Math.max(20, (a * 10) / Math.max(1, b));
    const tier = rm > 95 ? "Advanced" : rm > 55 ? "Intermediate" : "Beginner";
    const exp = tier === "Advanced" ? "3y+" : tier === "Intermediate" ? "1-2y" : "under 6m";
    const next = {
      ...cfg.val,
      calId: cfg.val.calId || uid(),
      tier,
      exp,
      load: Math.round(rm * 0.72),
      calibrated: true,
      skipped: false,
      calibratedAt: Date.now()
    };
    await persist(next);
    toast?.("Seeded " + tier + " (" + next.load + "kg)", "Calibration");
  };

  const skipCal = async () => {
    const next = {
      ...cfg.val,
      calId: cfg.val.calId || uid(),
      calibrated: true,
      skipped: true,
      calibratedAt: Date.now()
    };
    await persist(next);
    toast?.("Using default baseline (" + next.tier + " · " + next.load + "kg)", "Calibration");
  };

  const phA = () => (cal.val.m === "rm" ? "Load (kg)" : cal.val.m === "bw" ? "BW Reps" : "Minutes");
  const phB = () => (cal.val.m === "rm" ? "Reps (5-10)" : "RPE (1-10)");

  const formControls = (showSkip) =>
    div(
      div({ style: row },
        select({ onchange: (e) => (cal.val = { ...cal.val, m: e.target.value }) },
          option({ value: "rm", selected: () => cal.val.m === "rm" }, "5-10 RM Estimator"),
          option({ value: "bw", selected: () => cal.val.m === "bw" }, "Bodyweight Benchmark"),
          option({ value: "cardio", selected: () => cal.val.m === "cardio" }, "Timed Cardio/RPE")
        ),
        input({
          type: "number",
          min: 1,
          value: cal.val.a,
          placeholder: phA,
          oninput: (e) => (cal.val = { ...cal.val, a: +e.target.value })
        }),
        input({
          type: "number",
          min: 1,
          value: cal.val.b,
          placeholder: phB,
          oninput: (e) => (cal.val = { ...cal.val, b: +e.target.value })
        }),
        button({ type: "button", onclick: runCal }, "Seed Baseline"),
        showSkip ? button({ type: "button", style: ghostBtn, onclick: skipCal }, "Skip") : ""
      ),
      small({ style: muted }, () => "Current: " + cfg.val.tier + " · " + cfg.val.exp + " · " + cfg.val.load + "kg")
    );

  const renderInline = (opts = {}) => {
    const host = opts.host || "profile";
    const forceOpen = !!opts.forceOpen;
    return div({ "data-kine-calibration": "inline", "data-host": host }, () => {
      if (!ready.val) return "";
      const done = calibrated.val;
      if (done && host === "planner" && !forceOpen) return "";
      if (!done || forceOpen) {
        return section({ style: card },
          div({ style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem" },
            strong("Onboarding · Quick Strength & Fitness Calibration"),
            small({ style: muted }, "Sets initial training load")
          ),
          formControls(!done)
        );
      }
      return section(
        details({ style: card, open: false },
          summary(
            span("Baseline Calibration · "),
            small({ style: muted }, () => cfg.val.tier + " · " + cfg.val.exp + " · " + cfg.val.load + "kg (Recalibrate)")
          ),
          formControls(false)
        )
      );
    });
  };

  const TARGETS = [
    { host: "profile", sel: '[data-kine-onboarding="profile"],[data-slot="kine-profile:onboarding"],[data-cartridge="kine-profile"],#kine-profile' },
    { host: "planner", sel: '[data-kine-onboarding="planner"],[data-slot="kine-planner:onboarding"],[data-cartridge="kine-planner"],#kine-planner' }
  ];

  const mountInto = (container, host = "profile", forceOpen = false) => {
    if (disposed || !container || container.querySelector('[data-kine-calibration="inline"]')) return null;
    const node = renderInline({ host, forceOpen });
    container.prepend(node);
    mounted.add(node);
    return node;
  };

  const syncMounts = () => {
    if (disposed || typeof document === "undefined") return;
    mounted.forEach((n) => { if (!n.isConnected) mounted.delete(n); });
    for (const { host, sel } of TARGETS) {
      document.querySelectorAll(sel).forEach((el) => mountInto(el, host));
    }
  };

  const scheduleSync = () => {
    if (syncQueued || disposed) return;
    syncQueued = true;
    queueMicrotask(() => {
      syncQueued = false;
      syncMounts();
    });
  };

  const api = {
    id: "kine-calibration",
    targets: ["kine-profile", "kine-planner"],
    render: renderInline,
    mountInto,
    isCalibrated: () => calibrated.val,
    cfg,
    runCal,
    skipCal,
    reload: load
  };

  if (registry) {
    if (typeof registry.register === "function") {
      const off = registry.register("kine-calibration", api);
      cl.push(typeof off === "function" ? off : () => registry.unregister?.("kine-calibration"));
    } else if (typeof registry.set === "function") {
      registry.set("kine-calibration", api);
      cl.push(() => registry.delete?.("kine-calibration"));
    } else {
      registry["kine-calibration"] = api;
      cl.push(() => { if (registry["kine-calibration"] === api) delete registry["kine-calibration"]; });
    }
  }

  const regSlot =
    typeof ui?.registerSlot === "function"
      ? ui.registerSlot.bind(ui)
      : typeof ui?.slot === "function"
        ? ui.slot.bind(ui)
        : null;
  if (regSlot) {
    for (const host of ["profile", "planner"]) {
      const off = regSlot(`kine-${host}:onboarding`, () => renderInline({ host }));
      if (typeof off === "function") cl.push(off);
    }
  }

  load().then(scheduleSync);
  cl.push(on("db:changed", load));
  cl.push(on("nav:changed", scheduleSync));
  cl.push(on("route:changed", scheduleSync));
  cl.push(on("kine:onboarding:mount", (p) => p?.el && mountInto(p.el, p.host || "profile", !!p.forceOpen)));

  if (typeof MutationObserver !== "undefined" && typeof document !== "undefined" && document.body) {
    const mo = new MutationObserver(scheduleSync);
    mo.observe(document.body, { childList: true, subtree: true });
    cl.push(() => mo.disconnect());
  }

  const dispose = () => {
    disposed = true;
    cl.splice(0).forEach((f) => { try { if (typeof f === "function") f(); } catch {} });
    mounted.forEach((n) => { try { n.remove(); } catch {} });
    mounted.clear();
  };

  return {
    id: "kine-calibration",
    inline: renderInline,
    renderOnboarding: renderInline,
    isCalibrated: () => calibrated.val,
    dispose
  };
};
