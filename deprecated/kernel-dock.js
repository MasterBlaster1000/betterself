/**
 * @fileoverview Implements the `kernel-dock` shell cartridge that composes
 * loaded feature cartridges into a main view container and a 5-pillar
 * persistent navigation dock (`Home`, `Train`, `Sleep`, `Recovery`,
 * `Body/More`) with contextual secondary sub-tabs per pillar. Enforces a
 * curated Home dashboard widget budget (5 default priority cards, max 6 active)
 * with user reordering and hide/show toggles persisted in `localStorage`, and
 * reactively respects cartridge `tier` and `hiddenWhenEmpty` metadata. Keeps
 * `state.activeView` synchronized with URL query parameters and `nav:change`
 * events, cleaning up all listeners inside `dispose()`.
 */
export default ({ van, tags, state: s = {}, emit, on, toast, navigate, ui = {} }) => {
  const { div, main, nav, section, button, span, b, p, small } = tags;
  const arr = (x) => (x ? [].concat(x) : []);
  const mnt = ui.mount || ((_, v) => v ?? span());
  const mkState = (v) => (van?.state ? van.state(v) : { val: v });
  const unw = (x) => (x && typeof x === "object" && "val" in x ? x.val : x);
  const norm = (x) => String(x || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().trim();
  const slug = (x) => norm(x).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const toCamel = (x) => slug(x).replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());

  const STORAGE_KEY = "pocket:kernel-dock:home-widgets";
  const BUDGET_DEFAULT = 5;
  const BUDGET_MAX = 6;

  const PILLARS = [
    { id: "home", label: "Home", icon: "⌂" },
    { id: "train", label: "Train", icon: "⚡" },
    { id: "sleep", label: "Sleep", icon: "☾" },
    { id: "recovery", label: "Recovery", icon: "♡" },
    { id: "body", label: "Body/More", icon: "⊞" }
  ];

  const CURATED_SLOTS = [
    {
      exact: /unified\s*readiness|readiness\s*score/,
      broad: /\breadiness\b|\brecovery\s*score\b/
    },
    {
      exact: /today'?s?\s*plan|quick[\s-]*start/,
      broad: /\bdaily\s*plan\b|\bworkout\s*plan\b|\bplan\b|\bstart\s*workout\b/
    },
    {
      exact: /daily\s*steps|step\s*count/,
      broad: /\bsteps\b|\bpedometer\b/
    },
    {
      exact: /sleep\s*consistency/,
      broad: /\bsleep\s*score\b|\bsleep\b/
    },
    {
      exact: /weekly\s*load|load\s*(?:&|and|\/)?\s*trends?|training\s*load/,
      broad: /\bload\b|\btrends?\b|\bacwr\b|\bweekly\s*strain\b/
    }
  ];

  const readCfg = () => {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      return {
        order: Array.isArray(raw?.order) ? raw.order.map(String) : [],
        vis: raw?.vis && typeof raw.vis === "object" && !Array.isArray(raw.vis) ? { ...raw.vis } : {}
      };
    } catch {
      return { order: [], vis: {} };
    }
  };

  const writeCfg = (cfg) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {}
  };

  let cfg = readCfg();
  const cfgRev = mkState(0);
  const bumpCfg = () => { cfgRev.val += 1; };

  const live = () => s.phoneId?.val;
  const onPop = () => {
    if (s.activeView) s.activeView.val = new URLSearchParams(location.search).get("v");
  };
  const onStorage = (e) => {
    if (!e || e.key === STORAGE_KEY) {
      cfg = readCfg();
      bumpCfg();
    }
  };

  addEventListener("popstate", onPop);
  addEventListener("storage", onStorage);
  const off = on?.("nav:change", (d) => d && s.activeView && (s.activeView.val = d.viewId));

  const hasContent = (raw) => {
    const v = typeof raw === "function" ? raw(s) : unw(raw);
    if (v == null || v === false || v === "" || v === 0) return false;
    if (Array.isArray(v)) return v.length > 0;
    if (v instanceof Set || v instanceof Map) return v.size > 0;
    if (typeof v === "object") {
      if ("active" in v && !unw(v.active)) return false;
      if ("empty" in v && Boolean(unw(v.empty))) return false;
      if ("count" in v) return Number(unw(v.count)) > 0;
      if ("length" in v) return Number(unw(v.length)) > 0;
      return Object.keys(v).length > 0;
    }
    return true;
  };

  const tierRank = (f, d) => {
    const t = unw(d?.tier ?? f?.tier);
    if (t == null || t === "") return 2;
    if (typeof t === "number") return t <= 1 ? 1 : t >= 3 ? 3 : 2;
    const st = String(t).toLowerCase().trim();
    if (/^(1|core|primary|essential|tier1|t1)$/.test(st)) return 1;
    if (/^(2|standard|secondary|default|tier2|t2)$/.test(st)) return 2;
    return 3;
  };

  const isTierAllowed = (f, d, allowHeadless = false) => {
    const t = unw(d?.tier ?? f?.tier);
    if (t === false || (!allowHeadless && t === 0)) return false;
    if (t != null && t !== "") {
      const st = String(t).toLowerCase().trim();
      if (/^(disabled|none)$/.test(st)) return false;
      if (!allowHeadless && /^(hidden|headless|background|service|daemon|internal)$/.test(st)) return false;
      if (/^(dev|debug)$/.test(st) && !(unw(s.devMode) || unw(s.debug))) return false;
      if (/^(experimental|labs|beta)$/.test(st) && (s.experimental != null || s.labs != null)) {
        if (!Boolean(unw(s.experimental ?? s.labs))) return false;
      }
      const plan = String(unw(s.userTier ?? s.tier ?? s.plan) || "").toLowerCase();
      if (/^(pro|premium|plus)$/.test(st) && /^(free|basic|guest)$/.test(plan)) return false;
      const limRaw = unw(s.maxTier ?? s.tierLimit);
      if (limRaw != null && limRaw !== "") {
        const lim = Number(limRaw);
        const num = typeof t === "number" ? t : tierRank(f, d);
        if (!Number.isNaN(lim) && num > lim) return false;
      }
    }
    return true;
  };

  const isEmptyHidden = (f, d) => {
    const ev = (x) => (typeof x === "function" ? x(s) : unw(x));
    if (d?.hidden != null && Boolean(ev(d.hidden))) return true;
    if (f?.hidden != null && Boolean(ev(f.hidden))) return true;
    if (d?.visible != null && !ev(d.visible)) return true;
    if (f?.visible != null && !ev(f.visible)) return true;
    if (d?.when != null && !ev(d.when)) return true;
    if (f?.when != null && !ev(f.when)) return true;

    const hwe = d?.hiddenWhenEmpty ?? f?.hiddenWhenEmpty;
    if (hwe == null || hwe === false) return false;
    if (typeof hwe === "function") return Boolean(hwe(s));
    const hweVal = unw(hwe);
    if (!hweVal) return false;
    if (typeof hweVal === "string" && hweVal !== "true") return !hasContent(s[hweVal]);

    for (const src of [d, f]) {
      if (!src) continue;
      if (src.isEmpty != null) return Boolean(ev(src.isEmpty));
      if (src.empty != null) return Boolean(ev(src.empty));
      if (src.hasData != null) return !hasContent(src.hasData);
      if (src.isActive != null) return !hasContent(src.isActive);
      if (src.active != null) return !hasContent(src.active);
      if (src.count != null) return !hasContent(src.count);
      if (src.items != null) return !hasContent(src.items);
      if (src.data != null) return !hasContent(src.data);
      const sk = src.stateKey || src.emptyKey;
      if (sk) return !hasContent(s[sk]);
    }

    const hay = norm(`${d?.id || ""} ${f?.id || ""} ${d?.label || ""} ${f?.label || ""}`);
    if (/\bcohort\b/.test(hay)) {
      return !["activeCohort", "cohortId", "cohort", "cohortActive", "currentCohort", "cohorts"]
        .some((k) => hasContent(s[k]));
    }

    const rawId = String(d?.id || f?.id || "");
    const base = toCamel(rawId);
    const pas = base ? base[0].toUpperCase() + base.slice(1) : "";
    const keys = [rawId, base, base && `${base}Id`, base && `${base}Count`, base && `${base}List`, base && `${base}s`, pas && `active${pas}`];
    return !keys.some((k) => k && hasContent(s[k]));
  };

  const isAllowed = (f, d, allowHeadless = false) => isTierAllowed(f, d, allowHeadless) && !isEmptyHidden(f, d);

  const resolvePillar = (f, v) => {
    const raw = norm(v?.pillar ?? f?.pillar ?? v?.domain ?? f?.domain ?? v?.category ?? f?.category ?? v?.group ?? f?.group);
    if (raw) {
      if (/^(home|dashboard|overview)$/.test(raw)) return "home";
      if (/^(train|training|workout|workouts|fitness|activity|exercise)$/.test(raw)) return "train";
      if (/^(sleep|rest|circadian)$/.test(raw)) return "sleep";
      if (/^(recovery|readiness|restore|hrv|stress|mind|mindfulness)$/.test(raw)) return "recovery";
      if (/^(body|more|body[\s/_-]*more|biometrics|metrics|health|nutrition|social|community|settings|tools|other)$/.test(raw)) return "body";
    }
    if (v?.id === "home") return "home";
    const hay = norm(`${v?.id || ""} ${f?.id || ""} ${v?.label || ""} ${f?.label || ""}`);
    if (/\b(sleep|nap|bedtime|wake|circadian|chronotype|dream|insomnia|alarm|slumber)\b/.test(hay)) return "sleep";
    if (/\b(recover|recovery|readiness|hrv|breath|breathwork|breathing|meditat|meditation|mindful|stress|sauna|cold|plunge|journal|soreness|recharge|rhr|parasympathetic)\b/.test(hay)) return "recovery";
    if (/\b(train|training|workout|workouts|exercise|plan|quick[\s-]*start|coach|lift|lifting|strength|cardio|run|running|cycle|cycling|swim|swimming|hiit|pace|zone|zones|step|steps|walk|walking|activity|load|acwr|volume|pr|timer|interval|intervals|program|session|gym|sport|strain)\b/.test(hay)) return "train";
    return "body";
  };

  const run = async (a) => {
    ui.closeSheet?.();
    try {
      const r = await a.run?.();
      r && toast?.(r, a.label);
    } catch (e) {
      toast?.(e.message, a.label, { variant: "danger" });
    }
  };

  const shell = (fs = []) => {
    const seenWids = new Set();
    const rawWidgets = fs.flatMap((f, fi) => {
      const list = arr(f.widget);
      return list.map((w, wi) => {
        let wid = String(w.id || w.key || (list.length === 1 && f.id ? f.id : `${f.id || `w${fi}`}-${slug(w.label) || wi}`));
        if (seenWids.has(wid)) wid = `${wid}-${wi}`;
        seenWids.add(wid);
        return {
          ...w,
          _f: f,
          id: wid,
          order: w.order ?? f.order ?? 50,
          tierRank: tierRank(f, w),
          hay: norm(`${wid} ${w.label || ""} ${f.id || ""} ${f.label || ""}`)
        };
      });
    });

    const computeHomeState = () => {
      void cfgRev.val;
      const eligible = rawWidgets.filter((w) => isAllowed(w._f, w));
      const byRank = [...eligible].sort((a, b) => a.tierRank - b.tierRank || a.order - b.order);
      const claimed = new Set();
      const slotPicks = [];

      for (const slot of CURATED_SLOTS) {
        let hit = byRank.find((w) => !claimed.has(w.id) && !w.defaultHidden && w.curated !== false && slot.exact.test(w.hay));
        if (!hit) {
          hit = byRank.find((w) => !claimed.has(w.id) && w.tierRank <= 2 && !w.defaultHidden && w.curated !== false && slot.broad.test(w.hay));
        }
        if (hit) {
          claimed.add(hit.id);
          slotPicks.push(hit);
        }
      }

      const pinned = byRank.filter(
        (w) => !claimed.has(w.id) && (w.curated === true || w.defaultVisible === true || w.pinned === true)
      );
      pinned.forEach((w) => claimed.add(w.id));
      const rest = byRank.filter((w) => !claimed.has(w.id));

      const defOrder = [...slotPicks, ...pinned, ...rest];
      const defVis = new Set();
      for (const w of slotPicks) {
        if (defVis.size < BUDGET_MAX) defVis.add(w.id);
      }
      for (const w of pinned) {
        if (defVis.size < BUDGET_MAX) defVis.add(w.id);
      }
      for (const w of rest) {
        if (defVis.size >= BUDGET_DEFAULT) break;
        if (w.tierRank <= 2 && !w.defaultHidden && w.curated !== false) defVis.add(w.id);
      }

      const byId = new Map(eligible.map((w) => [w.id, w]));
      const ordered = [];
      const placed = new Set();
      for (const id of cfg.order) {
        if (byId.has(id) && !placed.has(id)) {
          placed.add(id);
          ordered.push(byId.get(id));
        }
      }
      for (const w of defOrder) {
        if (!placed.has(w.id)) {
          placed.add(w.id);
          ordered.push(w);
        }
      }

      const shown = [];
      for (const w of ordered) {
        const want = typeof cfg.vis[w.id] === "boolean" ? cfg.vis[w.id] : defVis.has(w.id);
        if (want && shown.length < BUDGET_MAX) shown.push(w.id);
      }
      const shownSet = new Set(shown);
      const hiddenEligible = ordered.filter((w) => !shownSet.has(w.id));

      return { ordered, shown, shownSet, hiddenEligible };
    };

    const editing = mkState(false);
    const cardEls = new Map();
    let gridEl = null;
    let syncManual = () => {};

    const syncGridOrder = () => {
      const { ordered } = computeHomeState();
      if (gridEl) {
        for (const w of ordered) {
          const el = cardEls.get(w.id);
          if (el) gridEl.appendChild(el);
        }
      }
      syncManual();
    };

    const moveWidget = (wid, dir) => {
      const { ordered, shown } = computeHomeState();
      const vi = shown.indexOf(wid);
      const ni = vi + dir;
      if (vi < 0 || ni < 0 || ni >= shown.length) return;
      const ids = ordered.map((w) => w.id);
      const a = ids.indexOf(wid);
      const bIdx = ids.indexOf(shown[ni]);
      if (a < 0 || bIdx < 0) return;
      [ids[a], ids[bIdx]] = [ids[bIdx], ids[a]];
      cfg = { ...cfg, order: ids };
      writeCfg(cfg);
      bumpCfg();
      syncGridOrder();
    };

    const toggleWidget = (wid, show) => {
      const { ordered, shown, shownSet } = computeHomeState();
      if (show && !shownSet.has(wid) && shown.length >= BUDGET_MAX) {
        toast?.(`Home budget full (max ${BUDGET_MAX} cards). Hide a card first.`, "Home");
        return;
      }
      const ids = ordered.map((w) => w.id);
      if (show && shown.length) {
        const curIdx = ids.indexOf(wid);
        if (curIdx >= 0) ids.splice(curIdx, 1);
        const lastVisIdx = ids.indexOf(shown[shown.length - 1]);
        ids.splice(lastVisIdx + 1, 0, wid);
      }
      cfg = { order: ids, vis: { ...cfg.vis, [wid]: Boolean(show) } };
      writeCfg(cfg);
      bumpCfg();
      syncGridOrder();
    };

    const resetHome = () => {
      cfg = { order: [], vis: {} };
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {}
      bumpCfg();
      syncGridOrder();
    };

    const buildHomeView = () => {
      const cards = rawWidgets.map((w) => {
        const upBtn = button(
          {
            type: "button",
            title: "Move up",
            "aria-label": `Move ${w.label || w.id} up`,
            disabled: () => computeHomeState().shown.indexOf(w.id) <= 0,
            onclick: () => moveWidget(w.id, -1)
          },
          "↑"
        );
        const dnBtn = button(
          {
            type: "button",
            title: "Move down",
            "aria-label": `Move ${w.label || w.id} down`,
            disabled: () => {
              const sh = computeHomeState().shown;
              const ix = sh.indexOf(w.id);
              return ix < 0 || ix >= sh.length - 1;
            },
            onclick: () => moveWidget(w.id, 1)
          },
          "↓"
        );
        const hideBtn = button(
          {
            type: "button",
            title: "Hide widget",
            "aria-label": `Hide ${w.label || w.id}`,
            onclick: () => toggleWidget(w.id, false)
          },
          "✕"
        );
        const ctrls = span(
          {
            class: "widget-controls",
            hidden: () => !editing.val,
            style: () => (editing.val ? "display:inline-flex;gap:.25rem;margin-left:auto" : "display:none")
          },
          upBtn,
          dnBtn,
          hideBtn
        );
        const head = div(
          {
            hidden: () => !w.label && !editing.val,
            style: () => (!w.label && !editing.val ? "display:none" : "display:flex;align-items:center;gap:.5rem")
          },
          w.label ? b(w.label) : span(),
          ctrls
        );
        const card = div(
          {
            "data-widget-id": w.id,
            hidden: () => !computeHomeState().shownSet.has(w.id),
            style: () => {
              const ix = computeHomeState().shown.indexOf(w.id);
              return ix < 0
                ? "display:none"
                : `border:1px solid var(--bd,rgba(128,128,128,.25));padding:1rem;border-radius:12px;display:flex;flex-direction:column;gap:.5rem;order:${ix}`;
            }
          },
          head,
          mnt(w.label || w.id || "w", w.view)
        );
        cardEls.set(w.id, card);
        return card;
      });

      gridEl = div(
        {
          class: "home-grid",
          style: "display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(240px,1fr))"
        },
        ...cards
      );

      const hiddenRows = rawWidgets.map((w) =>
        button(
          {
            type: "button",
            "data-add-widget": w.id,
            disabled: () => computeHomeState().shown.length >= BUDGET_MAX,
            hidden: () => {
              const hs = computeHomeState();
              return !editing.val || hs.shownSet.has(w.id) || !isAllowed(w._f, w);
            },
            style: () => {
              const hs = computeHomeState();
              return !editing.val || hs.shownSet.has(w.id) || !isAllowed(w._f, w)
                ? "display:none"
                : "display:inline-flex;align-items:center;gap:.35rem;padding:.35rem .65rem;border-radius:999px;border:1px solid var(--bd,rgba(128,128,128,.3));background:transparent;color:inherit;cursor:pointer";
            },
            onclick: () => toggleWidget(w.id, true)
          },
          `+ ${w.label || w.id}`
        )
      );

      const tray = div(
        {
          class: "home-customize-tray",
          hidden: () => !editing.val,
          style: () =>
            editing.val
              ? "display:flex;flex-direction:column;gap:.5rem;padding:.75rem;border:1px dashed var(--bd,rgba(128,128,128,.35));border-radius:12px"
              : "display:none"
        },
        div(
          { style: "display:flex;align-items:center;justify-content:space-between;gap:.5rem;flex-wrap:wrap" },
          small(() => `Curated budget: ${computeHomeState().shown.length} / ${BUDGET_MAX} cards active`),
          button({ type: "button", onclick: resetHome }, "Reset Defaults")
        ),
        div(
          {
            hidden: () => !computeHomeState().hiddenEligible.length,
            style: () =>
              computeHomeState().hiddenEligible.length
                ? "display:flex;flex-wrap:wrap;gap:.5rem;align-items:center"
                : "display:none"
          },
          ...hiddenRows
        )
      );

      const emptyMsg = p(
        {
          hidden: () => computeHomeState().shown.length > 0,
          style: () => (computeHomeState().shown.length > 0 ? "display:none" : "opacity:.7;text-align:center;padding:1rem 0")
        },
        "No dashboard cards active. Open Customize to show cards."
      );

      const toggleEditBtn = button(
        {
          type: "button",
          class: "home-customize-toggle",
          onclick: () => {
            editing.val = !editing.val;
            syncManual();
          }
        },
        () => (editing.val ? "Done" : "⚙ Customize")
      );

      if (!van?.state) {
        syncManual = () => {
          const hs = computeHomeState();
          toggleEditBtn.textContent = editing.val ? "Done" : "⚙ Customize";
          tray.hidden = !editing.val;
          tray.style.display = editing.val ? "flex" : "none";
          emptyMsg.hidden = hs.shown.length > 0;
          emptyMsg.style.display = hs.shown.length > 0 ? "none" : "";
          for (const w of rawWidgets) {
            const card = cardEls.get(w.id);
            if (!card) continue;
            const ix = hs.shown.indexOf(w.id);
            card.hidden = ix < 0;
            card.style.display = ix < 0 ? "none" : "flex";
            const ctrl = card.querySelector(".widget-controls");
            if (ctrl) {
              ctrl.hidden = !editing.val;
              ctrl.style.display = editing.val ? "inline-flex" : "none";
            }
          }
          hiddenRows.forEach((btn, idx) => {
            const w = rawWidgets[idx];
            const vis = editing.val && !hs.shownSet.has(w.id) && isAllowed(w._f, w);
            btn.hidden = !vis;
            btn.style.display = vis ? "inline-flex" : "none";
            btn.disabled = hs.shown.length >= BUDGET_MAX;
          });
        };
      }

      syncGridOrder();

      return div(
        { style: "display:flex;flex-direction:column;gap:.75rem" },
        div({ style: "display:flex;justify-content:flex-end" }, toggleEditBtn),
        tray,
        gridEl,
        emptyMsg
      );
    };

    const vs = fs
      .flatMap((f) =>
        [...arr(f.nav), ...arr(f.tab)].map((v, i) => {
          const id = String(v.id || (i ? `${f.id}-${i}` : f.id));
          return {
            icon: "•",
            order: v.order ?? f.order ?? 50,
            ...v,
            id,
            _f: f,
            tierRank: tierRank(f, v),
            pillar: resolvePillar(f, { ...v, id })
          };
        })
      )
      .sort((a, b) => a.tierRank - b.tierRank || a.order - b.order);

    if (rawWidgets.length && !vs.some((v) => v.id === "home")) {
      vs.unshift({
        id: "home",
        label: "Home",
        icon: "⌂",
        order: 0,
        tierRank: 0,
        pillar: "home",
        view: buildHomeView
      });
    }

    const isViewVis = (v) => v.id === "home" || isAllowed(v._f, v);
    const visViews = () => vs.filter(isViewVis);
    const pillarViews = (pid) => vs.filter((v) => v.pillar === pid && isViewVis(v));

    const lastByPillar = {};
    const act = () => {
      const vv = visViews();
      const cur = s.activeView?.val;
      const picked = cur && vv.some((v) => v.id === cur) ? cur : vv[0]?.id;
      const found = vs.find((v) => v.id === picked);
      if (found) lastByPillar[found.pillar] = found.id;
      return picked;
    };

    const actPillar = () => {
      const curId = act();
      const found = vs.find((v) => v.id === curId);
      return found?.pillar || PILLARS.find((p) => pillarViews(p.id).length)?.id || "home";
    };

    const allActs = fs.flatMap((f) => [
      ...arr(f.action).map((a) => ({ ...a, _f: f })),
      ...arr(f.drawer).map((d) => ({
        icon: "▤",
        ...d,
        _f: f,
        run: () => ui.openSheet?.({ title: d.label, view: d.view })
      }))
    ]);
    const visActs = () => allActs.filter((a) => isAllowed(a._f, a, true));

    const menu = () =>
      ui.openSheet?.({
        title: document.title,
        view: div(
          { style: "display:grid;gap:.5rem" },
          visActs().map((a) => button({ onclick: () => run(a) }, a.icon ? `${a.icon} ${a.label}` : a.label))
        )
      });

    const subTabBar = nav(
      {
        class: "sub-tabs",
        role: "tablist",
        "aria-label": () => `${PILLARS.find((p) => p.id === actPillar())?.label || "Section"} sub-tabs`,
        hidden: () => pillarViews(actPillar()).length <= 1,
        style: () =>
          pillarViews(actPillar()).length <= 1
            ? "display:none"
            : "display:flex;gap:.5rem;overflow-x:auto;padding:.25rem 0 .75rem;margin-bottom:.75rem;border-bottom:1px solid var(--bd,rgba(128,128,128,.25))"
      },
      ...vs.map((v) =>
        button(
          {
            type: "button",
            role: "tab",
            "data-pillar": v.pillar,
            "data-view": v.id,
            "aria-selected": () => (act() === v.id ? "true" : "false"),
            "aria-current": () => (act() === v.id ? "page" : "false"),
            hidden: () => v.pillar !== actPillar() || !isViewVis(v),
            style: () => {
              if (v.pillar !== actPillar() || !isViewVis(v)) return "display:none";
              const onTab = act() === v.id;
              return `display:inline-flex;align-items:center;gap:.35rem;white-space:nowrap;padding:.35rem .75rem;border-radius:999px;border:1px solid var(--bd,rgba(128,128,128,.3));background:${
                onTab ? "var(--fg,currentColor)" : "transparent"
              };color:${onTab ? "var(--bg,#fff)" : "inherit"};font-weight:${onTab ? "600" : "400"};cursor:pointer`;
            },
            onclick: () => {
              lastByPillar[v.pillar] = v.id;
              navigate(v.id);
            }
          },
          `${v.icon} ${v.label || v.id}`
        )
      )
    );

    const hasCmd = () => fs.some((f) => f.id === "cmd" && isAllowed(f, f, true));

    return div(
      main(
        { id: "main-content" },
        vs.length
          ? [
              subTabBar,
              ...vs.map((v) =>
                section(
                  {
                    "data-view": v.id,
                    "data-pillar": v.pillar,
                    "data-layout": v.layout || "standard",
                    hidden: () => act() !== v.id || !isViewVis(v)
                  },
                  mnt(v.id, v.view)
                )
              )
            ]
          : p("No cartridges loaded")
      ),
      nav(
        { class: "dock" },
        span({
          class: "dot",
          "data-live": () => (live() ? "1" : "0"),
          title: () => (live() ? "Live" : `Offline (${s.outboxCount?.val ?? 0})`),
          onclick: () => emit(live() ? "outbox:flush" : "mesh:reconnect")
        }),
        ...(vs.length
          ? PILLARS.map((pItem) =>
              button(
                {
                  type: "button",
                  "data-pillar": pItem.id,
                  disabled: () => !pillarViews(pItem.id).length,
                  "aria-current": () => (actPillar() === pItem.id && pillarViews(pItem.id).length ? "page" : "false"),
                  onclick: () => {
                    const pvs = pillarViews(pItem.id);
                    if (!pvs.length) return;
                    const curP = actPillar();
                    const rem = lastByPillar[pItem.id];
                    const target = curP !== pItem.id && rem && pvs.some((v) => v.id === rem) ? rem : pvs[0].id;
                    lastByPillar[pItem.id] = target;
                    navigate(target);
                  }
                },
                `${pItem.icon} ${pItem.label}`
              )
            )
          : []),
        allActs.length
          ? button({ type: "button", title: "Actions", hidden: () => !visActs().length, onclick: menu }, "⋯")
          : null,
        fs.some((f) => f.id === "cmd")
          ? button({ type: "button", title: "Command", hidden: () => !hasCmd(), onclick: () => emit("cmd:open") }, "⌘")
          : null
      )
    );
  };

  return {
    id: "kernel-dock",
    shell,
    dispose: () => {
      off?.();
      removeEventListener("popstate", onPop);
      removeEventListener("storage", onStorage);
    }
  };
};
