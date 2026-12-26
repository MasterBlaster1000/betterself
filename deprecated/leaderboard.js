/**
 * @fileoverview Defines the opt-in `leaderboard` cartridge (`defaultBundle: false`), rendering a VanJS-backed
 * "Leaderboard" tab focused on cooperative cohort goals (shared team distance/minutes targets) and
 * self-comparison / consistency leagues alongside opt-in raw rank sorting.
 * Removed from the default bundle based on empirical JMIR 2026 findings that global leaderboards
 * demotivate lower-ranked users. Subscribes to opt-in `"challenge:proof"` events from fitness cartridges
 * to automatically sign and publish verified proofs without manual cryptographic plumbing, and listens
 * to `"mesh:event"` updates for `proof` and `witness` events with full cleanup in `dispose()`.
 */
export default ({ van, tags, db, native, mesh, state, emit, on, toast } = {}) => {
  const {
    div, section, nav, button, table, thead, tbody, tr, th, td,
    small, span, strong, p, form, input, select, option, label, progress
  } = tags;

  const DAY_MS = 86400000;
  const isoDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
  const daysAgo = (n) => isoDay(Date.now() - n * DAY_MS);
  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const shortId = (id) => String(id || "").slice(0, 8);

  const normalizeMetric = (m) => {
    const s = String(m || "km").toLowerCase().trim();
    if (s === "min" || s === "mins" || s === "minute" || s === "minutes") return "minutes";
    if (s === "mi" || s === "mile" || s === "miles") return "miles";
    if (s === "m" || s === "meter" || s === "meters") return "m";
    if (s === "km" || s === "kilometer" || s === "kilometers") return "km";
    return s;
  };

  const toGoalValue = (delta, proofMetric, goalMetric) => {
    const pm = normalizeMetric(proofMetric);
    const gm = normalizeMetric(goalMetric);
    if (pm === gm) return delta;
    if (gm === "km" && pm === "m") return delta / 1000;
    if (gm === "km" && pm === "miles") return delta * 1.60934;
    return null;
  };

  const calcStreak = (daySet) => {
    if (!daySet || !daySet.size) return 0;
    let offset = daySet.has(daysAgo(0)) ? 0 : daySet.has(daysAgo(1)) ? 1 : -1;
    if (offset < 0) return 0;
    let streak = 0;
    while (daySet.has(daysAgo(offset))) {
      streak += 1;
      offset += 1;
    }
    return streak;
  };

  const classifyLeague = (activeDays14, streak) => {
    if (activeDays14 >= 10 || streak >= 7) return "Anchor";
    if (activeDays14 >= 6 || streak >= 4) return "Steady";
    if (activeDays14 >= 3 || streak >= 2) return "Rhythm";
    return "Starter";
  };

  const dbRun = (sql, params = []) =>
    typeof db.run === "function"
      ? db.run(sql, params)
      : typeof db.execute === "function"
        ? db.execute(sql, params)
        : typeof db.query === "function"
          ? db.query(sql, params)
          : db.exec(sql, params);

  const mode = van.state("cohort");
  const rows = van.state([]);
  const verifiedProofs = van.state([]);
  const pendingProofs = van.state([]);
  const goals = van.state([]);
  const myAuthor = van.state("");
  const optInPublish = van.state(true);

  const goalTitle = van.state("");
  const goalMetric = van.state("km");
  const goalTarget = van.state("100");
  const goalDays = van.state("14");

  let disposed = false;
  let eventCols = null;

  const getEventCols = async () => {
    if (eventCols) return eventCols;
    try {
      const cols = await db.query("PRAGMA table_info(events)");
      eventCols = new Set((cols || []).map((c) => c.name));
    } catch {
      eventCols = new Set(["id", "author", "kind", "ref", "payload", "sig"]);
    }
    return eventCols;
  };

  const getPref = async (key, fallback = "") => {
    const res = (await db.query("SELECT value FROM leaderboard_prefs WHERE key = ?", [key])) || [];
    return res.length ? String(res[0].value) : fallback;
  };

  const setPref = async (key, value) => {
    await dbRun(
      `INSERT INTO leaderboard_prefs (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [key, String(value)]
    );
  };

  const resolveAuthor = async () => {
    const external = mesh?.author || mesh?.peerId || mesh?.id || state?.author || state?.peerId || state?.userId;
    if (external) return String(external);
    return getPref("author_id", "");
  };

  const signPayload = async (payload) => {
    if (typeof mesh?.sign === "function") {
      const sig = await mesh.sign(payload);
      if (sig) return typeof sig === "string" ? sig : JSON.stringify(sig);
    }
    if (typeof native?.sign === "function") {
      const sig = await native.sign(payload);
      if (sig) return typeof sig === "string" ? sig : JSON.stringify(sig);
    }
    const secret = await getPref("signing_secret", "");
    if (globalThis.crypto?.subtle && typeof TextEncoder !== "undefined") {
      const enc = new TextEncoder();
      const key = await crypto.subtle.importKey(
        "raw",
        enc.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const mac = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
      return "hmac-sha256:" + Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
    }
    return "local-proof:" + crypto.randomUUID();
  };

  const insertEvent = async (evt) => {
    const cols = await getEventCols();
    const fields = ["id", "author", "kind", "ref", "payload", "sig"];
    const vals = [evt.id, evt.author, evt.kind, evt.ref ?? "", evt.payload, evt.sig];
    if (cols.has("ts")) {
      fields.push("ts");
      vals.push(evt.ts ?? Date.now());
    }
    const placeholders = fields.map(() => "?").join(", ");
    await dbRun(
      `INSERT OR IGNORE INTO events (${fields.join(", ")}) VALUES (${placeholders})`,
      vals
    );
  };

  const broadcastEvent = async (evt) => {
    if (typeof mesh?.publish === "function") {
      await mesh.publish(evt);
    } else if (typeof mesh?.broadcast === "function") {
      await mesh.broadcast(evt);
    } else if (typeof emit === "function") {
      emit("mesh:event", evt);
    }
  };

  const initSchema = async () => {
    await dbRun(`
      CREATE TABLE IF NOT EXISTS leaderboard_goals (
        id TEXT PRIMARY KEY,
        slug TEXT UNIQUE,
        title TEXT NOT NULL,
        metric TEXT NOT NULL DEFAULT 'km',
        target REAL NOT NULL,
        start_day TEXT NOT NULL,
        end_day TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )
    `);
    await dbRun(`
      CREATE TABLE IF NOT EXISTS leaderboard_prefs (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);
    const now = Date.now();
    const startDay = isoDay(now);
    const endDay = isoDay(now + 13 * DAY_MS);
    await dbRun(
      `INSERT OR IGNORE INTO leaderboard_goals (id, slug, title, metric, target, start_day, end_day, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), "cohort-team-distance", "Cohort 100 km Together", "km", 100, startDay, endDay, now]
    );
    await dbRun(
      `INSERT OR IGNORE INTO leaderboard_goals (id, slug, title, metric, target, start_day, end_day, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), "cohort-team-minutes", "Cohort 600 Active Minutes", "minutes", 600, startDay, endDay, now]
    );
    await dbRun(
      "INSERT OR IGNORE INTO leaderboard_prefs (key, value) VALUES ('author_id', ?)",
      [crypto.randomUUID()]
    );
    await dbRun(
      "INSERT OR IGNORE INTO leaderboard_prefs (key, value) VALUES ('signing_secret', ?)",
      [crypto.randomUUID()]
    );
    await dbRun(
      "INSERT OR IGNORE INTO leaderboard_prefs (key, value) VALUES ('opt_in_publish', '1')"
    );
    const [author, publishPref] = await Promise.all([
      resolveAuthor(),
      getPref("opt_in_publish", "1")
    ]);
    if (!disposed) {
      myAuthor.val = author;
      optInPublish.val = publishPref !== "0";
    }
  };

  const ready = initSchema();

  const load = async () => {
    await ready;
    if (disposed) return;

    const [rankRows, proofs, pending, goalRows] = await Promise.all([
      db.query(`
        SELECT v.author,
               ROUND(SUM(v.delta), 2) AS score,
               (
                 SELECT COUNT(DISTINCT w2.author)
                 FROM events e2
                 JOIN events w2 ON w2.kind = 'witness' AND w2.ref = e2.id
                 WHERE e2.kind = 'proof' AND e2.sig != '' AND e2.author = v.author
               ) AS witnesses
        FROM (
          SELECT e.id, e.author,
                 CAST(COALESCE(json_extract(e.payload, '$.delta'), 0) AS REAL) AS delta
          FROM events e
          JOIN events w ON w.kind = 'witness' AND w.ref = e.id
          WHERE e.kind = 'proof' AND e.sig != ''
          GROUP BY e.id
          HAVING COUNT(DISTINCT w.author) >= 1
        ) v
        GROUP BY v.author
        ORDER BY score DESC
      `),
      db.query(`
        SELECT e.id,
               e.author,
               CAST(COALESCE(json_extract(e.payload, '$.delta'), 0) AS REAL) AS delta,
               COALESCE(NULLIF(json_extract(e.payload, '$.metric'), ''), 'km') AS metric,
               COALESCE(NULLIF(json_extract(e.payload, '$.challengeId'), ''), '') AS challenge_id,
               COALESCE(
                 NULLIF(json_extract(e.payload, '$.day'), ''),
                 CASE
                   WHEN typeof(json_extract(e.payload, '$.ts')) IN ('integer', 'real')
                     THEN date(json_extract(e.payload, '$.ts') / 1000, 'unixepoch')
                   WHEN typeof(json_extract(e.payload, '$.ts')) = 'text'
                     THEN substr(json_extract(e.payload, '$.ts'), 1, 10)
                   ELSE date('now')
                 END
               ) AS day,
               COUNT(DISTINCT w.author) AS witnesses
        FROM events e
        JOIN events w ON w.kind = 'witness' AND w.ref = e.id
        WHERE e.kind = 'proof' AND e.sig != ''
        GROUP BY e.id
        HAVING witnesses >= 1
        ORDER BY day DESC
      `),
      db.query(`
        SELECT e.id,
               e.author,
               CAST(COALESCE(json_extract(e.payload, '$.delta'), 0) AS REAL) AS delta,
               COALESCE(NULLIF(json_extract(e.payload, '$.metric'), ''), 'km') AS metric,
               COALESCE(NULLIF(json_extract(e.payload, '$.activity'), ''), 'activity') AS activity,
               COALESCE(NULLIF(json_extract(e.payload, '$.day'), ''), date('now')) AS day
        FROM events e
        LEFT JOIN events w ON w.kind = 'witness' AND w.ref = e.id
        WHERE e.kind = 'proof' AND e.sig != ''
        GROUP BY e.id
        HAVING COUNT(DISTINCT w.author) = 0
        ORDER BY day DESC, e.id DESC
        LIMIT 10
      `),
      db.query(`
        SELECT id, slug, title, metric, target, start_day, end_day
        FROM leaderboard_goals
        ORDER BY created_at ASC
      `)
    ]);

    if (disposed) return;
    rows.val = rankRows || [];
    verifiedProofs.val = proofs || [];
    pendingProofs.val = pending || [];
    goals.val = goalRows || [];
  };

  const handleChallengeProof = async (evt) => {
    if (disposed || !evt || evt.optIn === false) return;
    await ready;
    if (disposed || !optInPublish.val) return;

    const rawDelta = evt.delta ?? evt.distance ?? evt.minutes ?? evt.value;
    const delta = Number(rawDelta);
    if (!Number.isFinite(delta) || delta <= 0) return;

    const ts = Number.isFinite(Number(evt.ts)) ? Number(evt.ts) : Date.now();
    const metric = normalizeMetric(
      evt.metric ?? evt.unit ?? (evt.minutes != null && evt.distance == null ? "minutes" : "km")
    );
    const day = typeof evt.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(evt.day)
      ? evt.day
      : isoDay(ts);
    const author = myAuthor.val || (await resolveAuthor());
    const id = typeof evt.id === "string" && evt.id ? evt.id : crypto.randomUUID();
    const payload = JSON.stringify({
      delta: round2(delta),
      metric,
      activity: String(evt.activity || evt.workout || "activity"),
      challengeId: String(evt.challengeId || ""),
      day,
      ts,
      source: String(evt.source || "fitness"),
      optIn: true
    });
    const sig = await signPayload(payload);
    const record = {
      id,
      author,
      kind: "proof",
      ref: String(evt.ref || evt.challengeId || ""),
      payload,
      sig,
      ts
    };

    await insertEvent(record);
    await broadcastEvent(record);
    toast?.(`Published signed proof (${round2(delta)} ${metric})`);
    await load();
  };

  const witnessProof = async (proofId) => {
    await ready;
    if (disposed || !proofId) return;
    const author = myAuthor.val || (await resolveAuthor());
    const existing = (await db.query(
      "SELECT id FROM events WHERE kind = 'witness' AND ref = ? AND author = ? LIMIT 1",
      [proofId, author]
    )) || [];
    if (existing.length) return;

    const ts = Date.now();
    const payload = JSON.stringify({ attestedAt: ts });
    const sig = await signPayload(payload);
    const record = {
      id: crypto.randomUUID(),
      author,
      kind: "witness",
      ref: proofId,
      payload,
      sig,
      ts
    };
    await insertEvent(record);
    await broadcastEvent(record);
    toast?.("Witness attestation published");
    await load();
  };

  const toggleOptIn = async (checked) => {
    optInPublish.val = checked;
    await ready;
    await setPref("opt_in_publish", checked ? "1" : "0");
    toast?.(checked ? "Opt-in fitness proof publishing enabled" : "Fitness proof publishing paused");
  };

  const addCohortGoal = async (e) => {
    e.preventDefault();
    await ready;
    const title = goalTitle.val.trim();
    const target = Number(goalTarget.val);
    const duration = Math.max(1, Math.min(365, Math.floor(Number(goalDays.val) || 14)));
    if (!title || !Number.isFinite(target) || target <= 0) return;

    const now = Date.now();
    const startDay = isoDay(now);
    const endDay = isoDay(now + (duration - 1) * DAY_MS);
    await dbRun(
      `INSERT OR IGNORE INTO leaderboard_goals (id, slug, title, metric, target, start_day, end_day, created_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), title, normalizeMetric(goalMetric.val), round2(target), startDay, endDay, now]
    );
    goalTitle.val = "";
    toast?.(`Added cohort goal: ${title}`);
    await load();
  };

  const buildCohortSummaries = (goalList, proofs) =>
    goalList.map((g) => {
      let total = 0;
      const contributors = new Set();
      for (const p of proofs) {
        const matchesChallenge = p.challenge_id && p.challenge_id === g.id;
        const inWindow = p.day >= g.start_day && p.day <= g.end_day;
        if (!matchesChallenge && !inWindow) continue;
        const val = toGoalValue(Number(p.delta) || 0, p.metric, g.metric);
        if (val == null) continue;
        total += val;
        contributors.add(p.author);
      }
      const rounded = round2(total);
      const pct = g.target > 0 ? Math.min(100, Math.round((rounded / g.target) * 100)) : 0;
      return {
        ...g,
        total: rounded,
        pct,
        remaining: round2(Math.max(0, g.target - rounded)),
        contributors: contributors.size
      };
    });

  const buildConsistencyStats = (proofs, selfId) => {
    const cut7 = daysAgo(6);
    const cut14 = daysAgo(13);
    const byAuthor = new Map();

    const ensure = (author) => {
      let entry = byAuthor.get(author);
      if (!entry) {
        entry = {
          author,
          recent7: 0,
          prior7: 0,
          days7: new Set(),
          days14: new Set(),
          allDays: new Set(),
          perDay: new Map()
        };
        byAuthor.set(author, entry);
      }
      return entry;
    };

    for (const p of proofs) {
      const delta = Number(p.delta) || 0;
      const entry = ensure(p.author);
      entry.allDays.add(p.day);
      entry.perDay.set(p.day, (entry.perDay.get(p.day) || 0) + delta);
      if (p.day >= cut7) {
        entry.recent7 += delta;
        entry.days7.add(p.day);
        entry.days14.add(p.day);
      } else if (p.day >= cut14) {
        entry.prior7 += delta;
        entry.days14.add(p.day);
      }
    }

    const members = Array.from(byAuthor.values()).map((m) => {
      const streak = calcStreak(m.allDays);
      const activeDays14 = m.days14.size;
      const activeDays7 = m.days7.size;
      const recent7 = round2(m.recent7);
      const prior7 = round2(m.prior7);
      const trendPct = prior7 > 0 ? Math.round(((recent7 - prior7) / prior7) * 100) : null;
      const bestDay = round2(Math.max(0, ...m.perDay.values()));
      return {
        author: m.author,
        isSelf: m.author === selfId,
        recent7,
        prior7,
        trendPct,
        activeDays7,
        activeDays14,
        consistencyPct: Math.min(100, Math.round((activeDays14 / 14) * 100)),
        streak,
        bestDay,
        league: classifyLeague(activeDays14, streak)
      };
    });

    members.sort((a, b) =>
      b.activeDays14 - a.activeDays14 ||
      b.streak - a.streak ||
      b.recent7 - a.recent7
    );

    const selfStats = members.find((m) => m.isSelf) || {
      author: selfId,
      isSelf: true,
      recent7: 0,
      prior7: 0,
      trendPct: null,
      activeDays7: 0,
      activeDays14: 0,
      consistencyPct: 0,
      streak: 0,
      bestDay: 0,
      league: "Starter"
    };

    return { members, selfStats };
  };

  load();

  const offs = [
    typeof on === "function"
      ? on("mesh:event", (e) => (e?.kind === "proof" || e?.kind === "witness") && load())
      : null,
    typeof on === "function"
      ? on("challenge:proof", handleChallengeProof)
      : null
  ];

  const renderModeNav = () =>
    nav(
      { style: "display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;" },
      [
        ["cohort", "Cohort Goals"],
        ["consistency", "Self & Consistency"],
        ["rank", "Raw Rank (Opt-In)"]
      ].map(([key, text]) =>
        button(
          {
            type: "button",
            onclick: () => { mode.val = key; },
            style: () =>
              mode.val === key
                ? "font-weight:700;text-decoration:underline;"
                : "opacity:0.8;"
          },
          text
        )
      )
    );

  const renderOptInBar = () =>
    div(
      { style: "margin-bottom:10px;" },
      label(
        { style: "display:inline-flex;align-items:center;gap:6px;" },
        input({
          type: "checkbox",
          checked: () => optInPublish.val,
          onchange: (e) => toggleOptIn(e.target.checked)
        }),
        small("Auto-sign & publish opt-in fitness challenge:proof events")
      )
    );

  const renderPendingStrip = () => () => {
    const items = pendingProofs.val;
    if (!items.length) return div();
    return section(
      { style: "margin-top:12px;" },
      small(strong("Awaiting witness attestation ("), items.length, strong("):")),
      table(
        thead(tr(th("Member"), th("Activity"), th("Delta"), th("Action"))),
        tbody(
          items.map((p) =>
            tr(
              td(p.author === myAuthor.val ? `You (${shortId(p.author)})` : shortId(p.author)),
              td(p.activity),
              td(`${round2(p.delta)} ${p.metric}`),
              td(
                p.author === myAuthor.val
                  ? small("Waiting for peer")
                  : button({ type: "button", onclick: () => witnessProof(p.id) }, "Witness")
              )
            )
          )
        )
      )
    );
  };

  const renderCohortView = () =>
    section(
      () => {
        const summaries = buildCohortSummaries(goals.val, verifiedProofs.val);
        return div(
          summaries.map((g) =>
            div(
              { style: "margin-bottom:10px;" },
              div(
                strong(g.title),
                " ",
                small(`(${g.start_day} to ${g.end_day})`)
              ),
              progress({ value: g.total, max: g.target, style: "width:100%;" }),
              div(
                small(
                  `${g.total} / ${g.target} ${g.metric} (${g.pct}%) · ` +
                  `${g.contributors} contributor${g.contributors === 1 ? "" : "s"} · ` +
                  (g.remaining > 0 ? `${g.remaining} ${g.metric} to go` : "Goal reached!")
                )
              )
            )
          )
        );
      },
      form(
        { onsubmit: addCohortGoal, style: "display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:8px;" },
        input({
          type: "text",
          placeholder: "New cohort goal title",
          value: goalTitle,
          oninput: (e) => { goalTitle.val = e.target.value; }
        }),
        select(
          {
            value: goalMetric,
            onchange: (e) => { goalMetric.val = e.target.value; }
          },
          option({ value: "km" }, "km"),
          option({ value: "minutes" }, "minutes")
        ),
        input({
          type: "number",
          min: "1",
          step: "any",
          placeholder: "Target",
          style: "width:80px;",
          value: goalTarget,
          oninput: (e) => { goalTarget.val = e.target.value; }
        }),
        input({
          type: "number",
          min: "1",
          max: "365",
          placeholder: "Days",
          style: "width:65px;",
          value: goalDays,
          oninput: (e) => { goalDays.val = e.target.value; }
        }),
        button({ type: "submit" }, "Add Goal")
      )
    );

  const renderConsistencyView = () => () => {
    const { members, selfStats } = buildConsistencyStats(verifiedProofs.val, myAuthor.val);
    const trendText = selfStats.trendPct == null
      ? (selfStats.recent7 > 0 ? "New baseline" : "No verified proofs yet")
      : `${selfStats.trendPct >= 0 ? "+" : ""}${selfStats.trendPct}% vs prior 7d`;

    return section(
      div(
        { style: "margin-bottom:10px;" },
        p(
          strong("Your Self-Comparison (Last 7d vs Prior 7d): "),
          `${selfStats.recent7} vs ${selfStats.prior7} (${trendText})`
        ),
        small(
          `League: ${selfStats.league} · ` +
          `Active Days: ${selfStats.activeDays7}/7d (${selfStats.activeDays14}/14d) · ` +
          `Streak: ${selfStats.streak}d · ` +
          `Personal Best Day: ${selfStats.bestDay}`
        )
      ),
      members.length
        ? table(
            thead(
              tr(
                th("League"),
                th("Member"),
                th("Active Days (14d)"),
                th("Streak"),
                th("Consistency"),
                th("Self-Trend")
              )
            ),
            tbody(
              members.map((m) =>
                tr(
                  td(strong(m.league)),
                  td(m.isSelf ? `You (${shortId(m.author)})` : shortId(m.author)),
                  td(`${m.activeDays14}/14`),
                  td(`${m.streak}d`),
                  td(`${m.consistencyPct}%`),
                  td(
                    m.trendPct == null
                      ? "Baseline"
                      : `${m.trendPct >= 0 ? "+" : ""}${m.trendPct}%`
                  )
                )
              )
            )
          )
        : small("No witness-verified consistency data yet.")
    );
  };

  const renderRawRankView = () => () =>
    section(
      p(small("Raw rank sorting is opt-in; cooperative goals and consistency leagues better sustain participation.")),
      rows.val.length
        ? table(
            thead(tr(th("Member"), th("Verified Score"), th("Witnesses"))),
            tbody(
              rows.val.map((r) =>
                tr(
                  td(r.author === myAuthor.val ? `You (${shortId(r.author)})` : shortId(r.author)),
                  td(r.score),
                  td(r.witnesses)
                )
              )
            )
          )
        : small("No witness-verified challenge proofs yet.")
    );

  return {
    id: "leaderboard",
    defaultBundle: false,
    optIn: true,
    meta: {
      defaultBundle: false,
      optIn: true,
      rationale: "JMIR 2026: global leaderboards demotivate lower-ranked users; defaults to cooperative cohort goals and self-comparison leagues."
    },
    tab: {
      label: "Leaderboard",
      view: () =>
        div(
          renderOptInBar(),
          renderModeNav(),
          () => {
            if (mode.val === "consistency") return renderConsistencyView()();
            if (mode.val === "rank") return renderRawRankView()();
            return renderCohortView();
          },
          renderPendingStrip()
        )
    },
    dispose: () => {
      disposed = true;
      for (const off of offs) {
        if (typeof off === "function") off();
      }
    }
  };
};
