/**
 * @fileoverview Home dashboard step widget with a tap-to-expand detail sheet (no standalone dock tab).
 * Reads priority-ranked daily counts from SQLite cardio_steps and persists editable step target
 * (default 8,000) and optional streak visibility in cardio_profile.
 * Operates as an air-gapped, zero-import cartridge that cleans up all subscriptions and listeners in dispose().
 */
export default ({ van, tags, db, on, toast }) => {
  const { article, header, section, form, div, span, b, small, button, input, label } = tags;
  const DEFAULT_TARGET = 8000;
  const PRESETS = [6000, 8000, 10000, 12000];
  const unsubs = [];
  let disposed = false;

  const dayOffset = (n = 0) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const steps = van.state({ steps: 0, src: "none" });
  const profile = van.state({ target: DEFAULT_TARGET, showStreak: true });
  const history = van.state([]);
  const streak = van.state(0);
  const open = van.state(false);
  const draft = van.state(String(DEFAULT_TARGET));
  const saving = van.state(false);

  const calcStreak = (rows, target) => {
    const hit = new Set((rows || []).filter(r => Number(r.steps) >= target).map(r => r.day));
    let count = 0;
    let i = hit.has(dayOffset(0)) ? 0 : 1;
    while (hit.has(dayOffset(i))) { count++; i++; }
    return count;
  };

  const init = async () => {
    await db.run(
      "CREATE TABLE IF NOT EXISTS cardio_steps(day TEXT PRIMARY KEY,steps INTEGER,src TEXT,prio INTEGER,ts INTEGER)",
      [],
      "cardio:init"
    );
    await db.run(
      "CREATE TABLE IF NOT EXISTS cardio_profile(id TEXT PRIMARY KEY,step_target INTEGER NOT NULL DEFAULT 8000,show_streak INTEGER NOT NULL DEFAULT 1,ts INTEGER)",
      [],
      "cardio:init"
    );
    await db.run(
      "INSERT OR IGNORE INTO cardio_profile(id,step_target,show_streak,ts) VALUES('default',?,?,?)",
      [DEFAULT_TARGET, 1, Date.now()],
      "cardio:init"
    );
  };

  const refresh = async () => {
    const today = dayOffset(0);
    const [stepRows, profRows, recentRows] = await Promise.all([
      db.query("SELECT * FROM cardio_steps WHERE day=?", [today]),
      db.query("SELECT step_target, show_streak FROM cardio_profile WHERE id='default'"),
      db.query("SELECT day, steps FROM cardio_steps ORDER BY day DESC LIMIT 366")
    ]);
    if (disposed) return;
    const pRow = profRows?.[0];
    const target = Number(pRow?.step_target) > 0 ? Math.round(Number(pRow.step_target)) : DEFAULT_TARGET;
    const showStreak = pRow?.show_streak == null ? true : Boolean(Number(pRow.show_streak));
    steps.val = stepRows?.[0] || { steps: 0, src: "none" };
    profile.val = { target, showStreak };
    history.val = recentRows || [];
    streak.val = calcStreak(history.val, target);
    if (!open.val) draft.val = String(target);
  };

  const saveProfile = async (nextTarget, nextShowStreak, notify = false) => {
    const target = Math.max(500, Math.min(100000, Math.round(Number(nextTarget) || DEFAULT_TARGET)));
    const showStreak = Boolean(nextShowStreak);
    saving.val = true;
    try {
      await db.run(
        "INSERT INTO cardio_profile(id,step_target,show_streak,ts) VALUES('default',?,?,?) ON CONFLICT(id) DO UPDATE SET step_target=excluded.step_target,show_streak=excluded.show_streak,ts=excluded.ts",
        [target, showStreak ? 1 : 0, Date.now()],
        "cardio:profile"
      );
      if (disposed) return;
      profile.val = { target, showStreak };
      draft.val = String(target);
      streak.val = calcStreak(history.val, target);
      if (notify) toast?.(`Daily step target set to ${target.toLocaleString()}`);
    } finally {
      if (!disposed) saving.val = false;
    }
  };

  const openSheet = () => {
    draft.val = String(profile.val.target);
    open.val = true;
  };
  const closeSheet = () => { open.val = false; };

  const pct = () => {
    const t = profile.val.target || DEFAULT_TARGET;
    return Math.round((Number(steps.val.steps || 0) / t) * 100);
  };
  const barWidth = () => `${Math.min(100, Math.max(0, pct()))}%`;
  const sourceText = () => {
    const { src } = steps.val;
    return src && src !== "none" ? `Synced via ${src}` : "Awaiting passive sync";
  };

  const cardSt = "border:1px solid var(--bd);background:var(--bg);padding:.65rem;border-radius:8px;cursor:pointer;display:flex;flex-direction:column;gap:.4rem;user-select:none";
  const trackSt = "height:6px;width:100%;border-radius:999px;background:var(--bd);overflow:hidden";
  const fillSt = () => `height:100%;width:${barWidth()};background:var(--accent,currentColor);border-radius:999px;transition:width .2s ease`;
  const pillSt = "font-size:.75rem;padding:.1rem .45rem;border-radius:999px;border:1px solid var(--bd);white-space:nowrap";
  const btnSt = "border:1px solid var(--bd);background:var(--bg);color:inherit;padding:.35rem .65rem;border-radius:6px;cursor:pointer;font-size:.85rem";

  const recentStrip = () => {
    const byDay = new Map((history.val || []).map(r => [r.day, Number(r.steps || 0)]));
    const target = profile.val.target || DEFAULT_TARGET;
    const days = Array.from({ length: 7 }, (_, idx) => {
      const d = dayOffset(6 - idx);
      const val = byDay.get(d) || 0;
      const hit = val >= target;
      return div(
        {
          title: `${d}: ${val.toLocaleString()} steps`,
          style: "flex:1;display:flex;flex-direction:column;align-items:center;gap:.2rem"
        },
        div({
          style: `width:100%;height:6px;border-radius:999px;background:${hit ? "var(--accent,currentColor)" : "var(--bd)"};opacity:${hit ? "1" : val > 0 ? ".55" : ".25"}`
        }),
        small({ style: "font-size:.68rem;opacity:.75" }, d.slice(8))
      );
    });
    return div({ style: "display:flex;gap:.3rem;align-items:center" }, ...days);
  };

  const sheetView = () => div(
    {
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Daily Steps Details",
      onclick: (e) => { if (e.target === e.currentTarget) closeSheet(); },
      style: "position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;padding:.5rem"
    },
    article(
      {
        style: "width:100%;max-width:460px;max-height:85vh;overflow:auto;border:1px solid var(--bd);background:var(--bg);border-radius:14px 14px 8px 8px;padding:1rem;display:flex;flex-direction:column;gap:.85rem;box-shadow:0 8px 30px rgba(0,0,0,.25)"
      },
      header(
        { style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem" },
        div(
          { style: "display:flex;flex-direction:column;gap:.1rem" },
          b({ style: "font-size:1.05rem" }, "Daily Steps"),
          small({ style: "opacity:.75" }, sourceText)
        ),
        button({ type: "button", onclick: closeSheet, "aria-label": "Close", style: btnSt }, "Close")
      ),
      section(
        { style: "display:flex;flex-direction:column;gap:.45rem" },
        div(
          { style: "display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:.4rem" },
          b({ style: "font-size:1.4rem" }, () => Number(steps.val.steps || 0).toLocaleString()),
          small({ style: "opacity:.8" }, () => `${pct()}% of ${profile.val.target.toLocaleString()} target`)
        ),
        div({ style: trackSt }, div({ style: fillSt })),
        () => profile.val.showStreak
          ? div(
              { style: "display:flex;justify-content:space-between;align-items:center;gap:.5rem;margin-top:.15rem" },
              small({ style: "opacity:.8" }, "Current Streak"),
              span({ style: pillSt }, () => streak.val > 0 ? `${streak.val} day${streak.val === 1 ? "" : "s"}` : "0 days")
            )
          : span({ style: "display:none" }),
        div(
          { style: "display:flex;flex-direction:column;gap:.25rem;margin-top:.2rem" },
          small({ style: "opacity:.7" }, "Last 7 days"),
          recentStrip
        )
      ),
      form(
        {
          onsubmit: (e) => {
            e.preventDefault();
            saveProfile(draft.val, profile.val.showStreak, true);
          },
          style: "display:flex;flex-direction:column;gap:.55rem;border-top:1px solid var(--bd);padding-top:.75rem"
        },
        label(
          { style: "display:flex;flex-direction:column;gap:.3rem;font-size:.85rem" },
          b("Daily Step Target"),
          div(
            { style: "display:flex;gap:.4rem;align-items:center" },
            input({
              type: "number",
              min: 500,
              max: 100000,
              step: 500,
              value: () => draft.val,
              oninput: (e) => { draft.val = e.target.value; },
              style: "flex:1;min-width:0;border:1px solid var(--bd);background:var(--bg);color:inherit;padding:.4rem .55rem;border-radius:6px"
            }),
            button(
              { type: "submit", disabled: () => saving.val, style: `${btnSt};font-weight:600` },
              () => saving.val ? "Saving..." : "Save"
            )
          )
        ),
        div(
          { style: "display:flex;gap:.35rem;flex-wrap:wrap" },
          ...PRESETS.map(n => button(
            {
              type: "button",
              onclick: () => { draft.val = String(n); },
              style: () => `${btnSt};font-size:.78rem;padding:.2rem .5rem;opacity:${Number(draft.val) === n ? "1" : ".75"};font-weight:${Number(draft.val) === n ? "600" : "400"}`
            },
            `${n / 1000}k`
          ))
        ),
        label(
          { style: "display:flex;align-items:center;gap:.45rem;font-size:.85rem;cursor:pointer;margin-top:.15rem" },
          input({
            type: "checkbox",
            checked: () => profile.val.showStreak,
            onchange: (e) => saveProfile(profile.val.target, e.target.checked, false)
          }),
          span("Show streak indicator")
        )
      )
    )
  );

  const widgetView = () => div(
    div(
      {
        role: "button",
        tabindex: 0,
        "aria-expanded": () => String(open.val),
        onclick: openSheet,
        onkeydown: (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSheet(); }
        },
        style: cardSt
      },
      div(
        { style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem;flex-wrap:wrap" },
        b(() => `${Number(steps.val.steps || 0).toLocaleString()} / ${profile.val.target.toLocaleString()} steps`),
        () => profile.val.showStreak
          ? span({ style: pillSt }, () => `${streak.val}d streak`)
          : span({ style: "display:none" })
      ),
      div({ style: trackSt }, div({ style: fillSt })),
      div(
        { style: "display:flex;justify-content:space-between;align-items:center;gap:.4rem" },
        small({ style: "opacity:.75" }, sourceText),
        small({ style: "opacity:.7" }, () => `${pct()}% · Tap to edit`)
      )
    ),
    () => open.val ? sheetView() : span({ style: "display:none" })
  );

  const onKeyDown = (e) => { if (e.key === "Escape" && open.val) closeSheet(); };
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKeyDown);
    unsubs.push(() => window.removeEventListener("keydown", onKeyDown));
  }

  unsubs.push(on("db:changed", (d) => {
    if (d?.tag === "cardio:steps" || d?.tag === "cardio:profile") refresh();
  }));
  init().then(refresh);

  return {
    id: "cardio-steps",
    dispose() {
      disposed = true;
      open.val = false;
      unsubs.splice(0).forEach(u => u?.());
    },
    widget: { label: "Daily Steps", view: widgetView }
  };
};
