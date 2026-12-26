/**
 * @fileoverview Displays the 19-exercise movement library and any connected strength-catalog (1,000+ exercises)
 * alongside live equipment- and injury-aware substitution mappings. Seeds SQLite kineEx and shared kineSubRules
 * idempotently, reads/writes kineCfg, discovers strength-catalog exercises via SQLite/registry/state/events,
 * exposes a reusable substitution engine via ctx.state/events/exports, and cleans up all resources in dispose().
 */
export default (ctx) => {
  const { van, tags, navigate, db, on, emit, state, registry } = ctx;
  const { section, article, div, header, table, tr, th, td, small, strong, span, button, input, select, option } = tags;
  const cl = [];
  let disposed = false;

  const card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const rowCss = "display:flex;flex-wrap:wrap;gap:.35rem;align-items:center;margin:.4rem 0";
  const chip = (active) => `cursor:pointer;font-size:.75rem;padding:.2rem .5rem;border-radius:999px;border:1px solid var(--bd);background:${active ? "var(--ac,#2563eb)" : "transparent"};color:${active ? "#fff" : "inherit"}`;
  const uid = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `kine-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const P = ["squat,quad", "hinge,post", "push,chest", "pull,back", "core,core", "cond,cardio", "mob,hip"];
  const M = { b: "bb", d: "db", n: "none", r: "bar", a: "band", k: "knee", h: "hip", e: "elbow", s: "spine", p: "shoulder", w: "wrist", c: "back" };
  const RAW = "sq,Back Squat,0,b,6,s,k,95,165,k|gsq,Goblet Squat,0,d,5.5,s,k,95,165,k|bsq,BW Squat,0,n,5,s,k,100,165,k|glt,Glute Bridge,0,n,3.8,s,h,155,175,|dl,Deadlift,1,b,6,s,h,100,170,c|rdl,DB RDL,1,d,5.5,s,h,110,170,c|hng,Hip Hinge,1,n,4,s,h,115,170,|bp,Bench Press,2,b,5.5,f,e,85,165,p|ohp,DB Press,2,d,5,f,e,90,170,p|pu,Push-Up,2,n,6,s,e,90,165,w|row,Bent Row,3,d,5.5,s,e,80,160,c|plu,Pull-Up,3,r,6.5,f,e,75,165,p|brw,Band Row,3,a,4.5,s,e,85,160,|ytw,Floor YTW,3,n,3.5,f,s,160,180,|plk,Plank,4,n,3.8,s,s,165,180,w|dbg,Dead Bug,4,n,3.5,s,h,90,170,|brp,Burpee,5,n,8.5,s,k,100,165,k|jj,Jumping Jacks,5,n,8,f,e,45,160,|mob,World Stretch,6,n,3,s,h,100,170,";
  const EX = RAW.split("|").map((r) => {
    const [id, name, p, eq, met, pl, j, rMin, rMax, lm] = r.split(",");
    const [pat, mus] = P[p].split(",");
    const lim = M[lm] || "";
    return {
      id, name, pat, mus, eq: M[eq], met: +met,
      plane: pl === "f" ? "frontal" : "sagittal",
      joint: M[j], rMin: +rMin, rMax: +rMax,
      lim, lims: lim ? [lim] : [], source: "kine", curated: true
    };
  });

  // Shared canonical rules reusable across both kine (19) and strength-catalog (1,000+)
  const EQ_LIST = ["none", "db", "bb", "kb", "bar", "band", "cable", "machine", "bench"];
  const LIM_LIST = ["knee", "back", "shoulder", "wrist", "elbow", "hip", "ankle", "neck"];

  const EQ_ALIASES = {
    none: ["none", "bodyweight", "body weight", "body only", "bw", "calisthenics", "floor", "mat", "unweighted", ""],
    bb: ["bb", "barbell", "olympic barbell", "ez bar", "ez-bar", "ez curl bar", "trap bar", "hex bar", "safety squat bar", "ssb", "swiss bar", "axle", "landmine"],
    db: ["db", "dumbbell", "dumbbells"],
    kb: ["kb", "kettlebell", "kettlebells"],
    bar: ["bar", "pull-up bar", "pullup bar", "chin-up bar", "dip bar", "dip station", "parallel bars", "rings", "gymnastic rings", "trx", "suspension", "rack"],
    band: ["band", "bands", "resistance band", "mini band", "loop band", "tube", "tubing"],
    cable: ["cable", "cables", "pulley", "cable machine", "functional trainer"],
    machine: ["machine", "smith", "smith machine", "leg press", "hack squat", "pec deck", "plate loaded", "selectorized", "sled", "prowler", "ghd", "reverse hyper", "leverage machine", "leverage"],
    bench: ["bench", "box", "plyo box", "step", "stability ball", "swiss ball", "exercise ball", "medicine ball", "med ball", "ab wheel", "foam roller"]
  };

  const LIM_ALIASES = {
    knee: ["knee", "knees", "patella", "acl", "mcl", "meniscus"],
    back: ["back", "spine", "lower back", "low back", "lumbar", "thoracic", "disc", "sciatica"],
    shoulder: ["shoulder", "shoulders", "rotator", "rotator cuff", "ac joint", "impingement", "labrum"],
    wrist: ["wrist", "wrists", "hand", "carpal", "tfcc"],
    elbow: ["elbow", "elbows", "epicondylitis", "tennis elbow", "golfer elbow"],
    hip: ["hip", "hips", "groin", "adductor", "hip flexor", "piriformis"],
    ankle: ["ankle", "ankles", "foot", "feet", "achilles", "plantar"],
    neck: ["neck", "cervical", "traps"]
  };

  const PAT_ALIASES = {
    squat: ["squat", "quad", "quads", "quadriceps", "lunge", "knee dominant", "legs"],
    hinge: ["hinge", "post", "posterior", "hamstring", "hamstrings", "glute", "glutes", "hip dominant", "deadlift"],
    push: ["push", "chest", "pectorals", "pecs", "shoulder", "shoulders", "delts", "deltoids", "tricep", "triceps", "press", "pushing"],
    pull: ["pull", "back", "lat", "lats", "bicep", "biceps", "trap", "traps", "rhomboids", "rear delt", "row", "pulling", "forearms"],
    core: ["core", "abs", "abdominals", "obliques", "trunk", "carry", "anti-rotation"],
    cond: ["cond", "cardio", "conditioning", "plyo", "plyometrics", "hiit", "metcon", "olympic", "power"],
    mob: ["mob", "mobility", "stretch", "stretching", "warmup", "rehab", "recovery"]
  };

  const PAT_RX = [
    ["mob", /\b(stretch|mobility|foam roll|opener|rotation|cat.?cow|world|dislocate|pigeon|couch|scorpion|cars?\b)\b/i],
    ["cond", /\b(burpee|jump|sprint|sled|prowler|battle rope|box jump|skater|mountain climber|high knee|jumping jack|rower|ski erg|assault|bike|plyo|hop|skip)\b/i],
    ["core", /\b(plank|dead bug|crunch|sit.?up|leg raise|hollow|pallof|woodchop|russian twist|ab wheel|rollout|farmer|suitcase|carry|bird dog|side bend|v.?up|flutter|windshield|dragon flag)\b/i],
    ["hinge", /\b(deadlift|rdl|hinge|good morning|hip thrust|glute bridge|leg curl|hamstring|kettlebell swing|kb swing|swing|hyperext|back ext|pull.?through|nordic|clean|snatch|rack pull|romanian|stiff.?leg)\b/i],
    ["squat", /\b(squat|lunge|split squat|step.?up|leg press|hack|leg ext|sissy|pistol|goblet|bulgarian|wall sit|calf|thruster)\b/i],
    ["pull", /\b(row|pull.?up|chin.?up|pulldown|pullover|curl|face pull|shrug|lat\b|inverted|ytw|rear delt|reverse fly|muscle.?up|high pull|pull.?apart|meadows|pendlay|seal row)\b/i],
    ["push", /\b(bench|press|push.?up|dip|fly|flye|crossover|skullcrusher|tricep|overhead|ohp|lateral raise|front raise|arnold|jerk|chest|pec|kickback|jm press)\b/i]
  ];

  const MUS_RX = [
    ["quad", /quad|squat|lunge|step.?up|leg press|leg ext|hack|sissy|pistol|wall sit/i],
    ["glute", /glute|hip thrust|bridge|kickback|abduction|clamshell|bulgarian/i],
    ["ham", /hamstring|rdl|romanian|stiff.?leg|leg curl|nordic|good morning|hinge/i],
    ["calf", /calf|calves|soleus|tibialis/i],
    ["chest", /chest|pec|bench|push.?up|fly|flye|crossover|svend|floor press/i],
    ["shoulder", /shoulder|delt|overhead|ohp|military|arnold|lateral raise|front raise|upright|handstand|ytw|face pull/i],
    ["tricep", /tricep|skullcrusher|pushdown|dip|close.?grip|french press|jm press/i],
    ["bicep", /bicep|curl|chin.?up|preacher|hammer|concentration/i],
    ["back", /back|lat|row|pull.?up|pulldown|shrug|deadlift|rhomboid|trap|pullover/i],
    ["core", /core|ab|oblique|plank|dead bug|crunch|sit.?up|pallof|rollout|carry|leg raise/i],
    ["cardio", /cardio|burpee|jump|sprint|sled|jack|rope|erg|bike|cond/i],
    ["hip", /hip|groin|adductor|stretch|mobility|pigeon/i]
  ];

  const LIM_RULES = [
    {
      lim: "knee",
      match: /\b(squat|lunge|split|step.?up|leg ext|leg press|hack|sissy|pistol|burpee|jump|box jump|plyo|sprint|skater|kneeling|bulgarian|wall sit|thruster)\b/i,
      exempt: /\b(glute bridge|hip thrust|rdl|romanian|good morning|leg curl|hamstring|pull.?through|box squat|isometric)\b/i
    },
    {
      lim: "back",
      match: /\b(deadlift|good morning|bent.?over|barbell row|pendlay|t.?bar|back squat|front squat|jefferson|sit.?up|crunch|hyperext|back ext|clean|snatch|rdl|stiff.?leg|romanian|standing.*press|ohp|military|push press|thruster|rack pull|kettlebell swing|kb swing)\b/i,
      exempt: /\b(chest.?supported|seal row|machine|dead bug|bird dog|glute bridge|hip thrust|wall|seated|band|floor)\b/i
    },
    {
      lim: "shoulder",
      match: /\b(bench|overhead|ohp|military|push press|arnold|incline|decline|dip|upright row|pull.?up|chin.?up|lat pulldown|fly|flye|lateral raise|front raise|snatch|jerk|thruster|handstand|behind.?the.?neck|muscle.?up|db press|shoulder press|barbell press)\b/i,
      exempt: /\b(floor press|face pull|external rotation|ytw|scap|pull.?apart|neutral grip|landmine|wall slide)\b/i
    },
    {
      lim: "wrist",
      match: /\b(push.?up|plank|front squat|clean|thruster|handstand|dip|wrist|barbell curl|skullcrusher|bench|overhead|burpee|mountain climber|bear crawl|turkish|planche)\b/i,
      exempt: /\b(forearm plank|elbow plank|knuckle|neutral|machine|cable|band|strap|hammer)\b/i
    },
    {
      lim: "elbow",
      match: /\b(skullcrusher|tricep|extension|dip|chin.?up|pull.?up|preacher|curl|close.?grip|muscle.?up|upright row|french press|jm press)\b/i,
      exempt: /\b(back ext|hip ext|leg ext|band|isometric)\b/i
    },
    {
      lim: "hip",
      match: /\b(squat|lunge|deadlift|sumo|hip thrust|good morning|leg raise|sprint|bulgarian|pistol|clean|snatch|step.?up|swing)\b/i,
      exempt: /\b(stretch|mobility|band|isometric|dead bug|glute bridge)\b/i
    },
    {
      lim: "ankle",
      match: /\b(calf|jump|burpee|sprint|plyo|box|skip|hop|lunge|split squat|pistol|sled|clean|snatch|back squat|front squat|running)\b/i,
      exempt: /\b(seated|machine|leg curl|leg ext|glute bridge|hip thrust)\b/i
    },
    {
      lim: "neck",
      match: /\b(shrug|neck|behind.?the.?neck|back squat|upright row|handstand|wrestler bridge)\b/i,
      exempt: /\b(stretch|mobility|chin tuck)\b/i
    }
  ];

  const buildLookup = (map) => {
    const out = Object.create(null);
    for (const [canon, list] of Object.entries(map)) {
      out[canon] = canon;
      for (const a of list) out[a.toLowerCase()] = canon;
    }
    return out;
  };
  const EQ_LOOKUP = buildLookup(EQ_ALIASES);
  const LIM_LOOKUP = buildLookup(LIM_ALIASES);
  const PAT_LOOKUP = buildLookup(PAT_ALIASES);

  const str = (v) => (Array.isArray(v) ? v.join(" ") : v == null ? "" : String(v)).trim();
  const low = (v) => str(v).toLowerCase();

  const normEq = (raw) => {
    const k = low(raw).replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    if (!k) return "none";
    if (EQ_LOOKUP[k]) return EQ_LOOKUP[k];
    for (const [alias, canon] of Object.entries(EQ_LOOKUP)) {
      if (alias && k.includes(alias)) return canon;
    }
    return k;
  };

  const normLim = (raw) => {
    const k = low(raw).replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    if (!k) return "";
    if (LIM_LOOKUP[k]) return LIM_LOOKUP[k];
    for (const [alias, canon] of Object.entries(LIM_LOOKUP)) {
      if (alias && k.includes(alias)) return canon;
    }
    return k;
  };

  const inferPat = (raw) => {
    const direct = low(raw.pat || raw.pattern || raw.movement);
    if (direct && PAT_LOOKUP[direct]) return PAT_LOOKUP[direct];
    const name = str(raw.name || raw.title || raw.exercise);
    for (const [pat, rx] of PAT_RX) if (rx.test(name)) return pat;
    const hint = `${str(raw.category)} ${str(raw.force)} ${str(raw.mus || raw.muscle || raw.muscleGroup || raw.target || raw.primaryMuscles || raw.bodyPart)}`;
    const hl = hint.toLowerCase();
    for (const [alias, canon] of Object.entries(PAT_LOOKUP)) {
      if (alias && hl.includes(alias)) return canon;
    }
    for (const [pat, rx] of PAT_RX) if (rx.test(hint)) return pat;
    return "cond";
  };

  const inferMus = (raw, pat) => {
    const txt = `${str(raw.mus || raw.muscle || raw.muscleGroup || raw.target || raw.primaryMuscles || raw.bodyPart)} ${str(raw.name || raw.title)}`;
    for (const [mus, rx] of MUS_RX) if (rx.test(txt)) return mus;
    const fallback = { squat: "quad", hinge: "post", push: "chest", pull: "back", core: "core", cond: "cardio", mob: "hip" };
    return fallback[pat] || "full";
  };

  const inferLims = (raw, eq) => {
    const explicit = [];
    const addList = (v) => {
      if (!v) return;
      const arr = Array.isArray(v) ? v : String(v).split(/[,;|/]+/);
      for (const item of arr) {
        const n = normLim(item);
        if (n && !explicit.includes(n)) explicit.push(n);
      }
    };
    addList(raw.lims || raw.contraindications || raw.injuries || raw.avoid);
    if (raw.lim) addList(raw.lim);
    if (raw.curated || raw.source === "kine" || Array.isArray(raw.lims) || Array.isArray(raw.contraindications)) {
      return explicit;
    }
    const text = `${str(raw.name || raw.title || raw.exercise)} ${str(raw.category)} ${str(raw.mechanic)} ${str(raw.joint || raw.joints)} ${str(raw.equipment || raw.eq)}`;
    const out = new Set(explicit);
    for (const r of LIM_RULES) {
      if (r.match.test(text) && !(r.exempt && r.exempt.test(text))) out.add(r.lim);
    }
    if (eq === "bb" && /\b(squat|deadlift|row|press|clean|snatch)\b/i.test(text) && !/\b(bench|floor|curl)\b/i.test(text)) {
      out.add("back");
    }
    return [...out];
  };

  const normalize = (raw, defaultSource = "strength") => {
    if (!raw || typeof raw !== "object") return null;
    if (raw._norm && Array.isArray(raw.lims)) return raw;
    const name = str(raw.name || raw.title || raw.exercise || raw.label);
    if (!name) return null;
    const source = raw.source || defaultSource;
    const rawEq = str(raw.eq || raw.equipment || raw.gear || (Array.isArray(raw.equipments) ? raw.equipments[0] : ""));
    const eq = normEq(rawEq);
    const pat = inferPat(raw);
    const mus = inferMus(raw, pat);
    const lims = inferLims(raw, eq);
    const id = str(raw.id || raw.slug || raw.code) || `${source}:${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48)}:${uid().slice(0, 6)}`;
    const plane = raw.plane || (/\b(lateral|side|fly|flye|abduct|adduct|overhead|pull.?up|pulldown|bench|ytw|jack)\b/i.test(name) ? "frontal" : "sagittal");
    const met = Number(raw.met) || (pat === "cond" ? 8 : pat === "mob" ? 3 : eq === "bb" ? 6 : eq === "none" ? 4.5 : 5);
    return {
      ...raw,
      id, name, pat, mus, eq, rawEq: rawEq || eq, met, plane,
      joint: raw.joint || lims[0] || "",
      lim: lims[0] || "",
      lims,
      source,
      _norm: true
    };
  };

  const toEqSet = (eqInput) => {
    const s = new Set(["none"]);
    const list = eqInput instanceof Set ? [...eqInput] : Array.isArray(eqInput) ? eqInput : [];
    for (const item of list) {
      const l = low(item);
      if (l) s.add(l);
      s.add(normEq(item));
    }
    return s;
  };

  const toLimSet = (limInput) => {
    const s = new Set();
    const list = limInput instanceof Set ? [...limInput] : Array.isArray(limInput) ? limInput : [];
    for (const item of list) {
      const n = normLim(item);
      if (n) s.add(n);
      const l = low(item);
      if (l) s.add(l);
    }
    return s;
  };

  const hasEq = (ex, eqSet) => ex.eq === "none" || eqSet.has(ex.eq) || (ex.rawEq && eqSet.has(low(ex.rawEq)));

  const cfg = van.state({ eq: ["none", "db"], lim: [] });
  const strengthPool = van.state([]);
  const catalogMeta = van.state({ source: "", count: 0 });
  const tab = van.state("kine");
  const queryText = van.state("");
  const patFilter = van.state("all");
  const onlySwaps = van.state(false);
  const rowLimit = van.state(50);

  let poolCache = EX;
  let patIndex = new Map();
  const rebuildIndex = (list) => {
    const map = new Map();
    for (const x of list) {
      if (!map.has(x.pat)) map.set(x.pat, []);
      map.get(x.pat).push(x);
    }
    return map;
  };
  const syncPool = () => {
    const seen = new Set();
    const merged = [];
    for (const x of [...strengthPool.val, ...EX]) {
      const k = `${x.source}:${x.id}`;
      if (!seen.has(k)) { seen.add(k); merged.push(x); }
    }
    poolCache = merged;
    patIndex = rebuildIndex(merged);
  };
  syncPool();

  const check = (rawEx, opts = {}) => {
    const nx = normalize(rawEx, rawEx?.source || "strength");
    if (!nx) return { ok: false, direct: false, status: "Invalid", missingEq: true, blockedBy: [], reason: ["invalid"], exercise: null };
    const eqSet = opts.eq instanceof Set ? opts.eq : toEqSet(opts.eq || cfg.val.eq);
    const limSet = opts.lim instanceof Set ? opts.lim : toLimSet(opts.lim || cfg.val.lim);
    const missingEq = !hasEq(nx, eqSet);
    const blockedBy = nx.lims.filter((l) => limSet.has(l));
    const ok = !missingEq && blockedBy.length === 0;
    const reason = [];
    if (missingEq) reason.push(`needs ${nx.eq}`);
    if (blockedBy.length) reason.push(`avoid ${blockedBy.join("/")}`);
    return { ok, direct: ok, status: ok ? "Direct" : "Swap", missingEq, blockedBy, reason, exercise: nx };
  };

  const scoreCandidate = (nx, c, preferSameSource) => {
    let sc = 0;
    if (c.pat === nx.pat) sc += 50;
    if (c.mus === nx.mus) sc += 35;
    if (c.plane === nx.plane) sc += 8;
    if (preferSameSource && c.source === nx.source) sc += 14;
    if (nx.eq !== "none" && c.eq !== "none") sc += 10;
    if (c.eq === nx.eq) sc += 6;
    sc += Math.max(0, 5 - Math.abs((nx.met || 5) - (c.met || 5)));
    sc += Math.max(0, 3 - c.lims.length);
    return sc;
  };

  const pickBest = (nx, candidates, eqSet, limSet, preferSameSource) => {
    let best = null, bestScore = -1;
    const nxName = nx.name.toLowerCase();
    for (const c of candidates) {
      if (c.id === nx.id || c.name.toLowerCase() === nxName) continue;
      if (!hasEq(c, eqSet)) continue;
      if (c.lims.some((l) => limSet.has(l))) continue;
      const sc = scoreCandidate(nx, c, preferSameSource);
      if (sc > bestScore) { bestScore = sc; best = c; }
    }
    return best;
  };

  const sub = (rawEx, arg2, arg3) => {
    let eqSet, limSet, customPool = null, preferSameSource = true, customIndex = null;
    if (arg2 instanceof Set || (Array.isArray(arg2) && (arg2.length === 0 || typeof arg2[0] === "string"))) {
      eqSet = toEqSet(arg2);
      limSet = toLimSet(arg3 || cfg.val.lim);
    } else if (Array.isArray(arg2)) {
      customPool = arg2.map((x) => normalize(x, x?.source || "strength")).filter(Boolean);
      const opts = arg3 || {};
      eqSet = toEqSet(opts.eq || cfg.val.eq);
      limSet = toLimSet(opts.lim || cfg.val.lim);
      if (opts.preferSameSource === false) preferSameSource = false;
      customIndex = opts._index || null;
    } else {
      const opts = arg2 || {};
      eqSet = toEqSet(opts.eq || cfg.val.eq);
      limSet = toLimSet(opts.lim || cfg.val.lim);
      if (Array.isArray(opts.pool)) customPool = opts.pool.map((x) => normalize(x, x?.source || "strength")).filter(Boolean);
      if (opts.preferSameSource === false) preferSameSource = false;
      customIndex = opts._index || null;
    }

    const res = check(rawEx, { eq: eqSet, lim: limSet });
    if (!res.exercise) return { ...res, name: "Rest / Modify", substitute: null, original: rawEx };
    if (res.ok) return { ...res, name: res.exercise.name, status: "Direct", substitute: res.exercise, original: rawEx };

    const nx = res.exercise;
    const idx = customIndex || (customPool ? rebuildIndex(customPool) : patIndex);
    const full = customPool ? [...customPool, ...EX] : poolCache;
    const samePat = idx.get(nx.pat) || [];
    let best = pickBest(nx, samePat, eqSet, limSet, preferSameSource);
    if (!best) best = pickBest(nx, full, eqSet, limSet, preferSameSource);
    if (!best) best = EX.find((y) => hasEq(y, eqSet) && y.lims.every((l) => !limSet.has(l))) || null;

    return {
      ...res,
      ok: false,
      direct: false,
      status: best ? best.name : "Rest / Modify",
      name: best ? best.name : "Rest / Modify",
      substitute: best,
      original: rawEx
    };
  };

  const swapCatalog = (list, opts = {}) => {
    if (!Array.isArray(list) || !list.length) return [];
    const normList = list.map((x) => normalize(x, opts.source || x?.source || "strength")).filter(Boolean);
    const mergedPool = opts.includeKine === false ? normList : [...normList, ...EX];
    const index = rebuildIndex(mergedPool);
    const eqSet = toEqSet(opts.eq || cfg.val.eq);
    const limSet = toLimSet(opts.lim || cfg.val.lim);
    return normList.map((nx) => ({
      ...nx,
      swap: sub(nx, { eq: eqSet, lim: limSet, pool: mergedPool, _index: index, preferSameSource: opts.preferSameSource !== false })
    }));
  };

  const ingestStrength = (payload, source = "strength-catalog") => {
    if (disposed || !payload) return strengthPool.val;
    const rawArr = Array.isArray(payload)
      ? payload
      : Array.isArray(payload.exercises) ? payload.exercises
      : Array.isArray(payload.catalog) ? payload.catalog
      : Array.isArray(payload.items) ? payload.items
      : Array.isArray(payload.val) ? payload.val
      : [];
    if (!rawArr.length) return strengthPool.val;
    const norm = [];
    const seen = new Set();
    for (const item of rawArr) {
      const n = normalize(item, source);
      if (n && !seen.has(n.id)) { seen.add(n.id); norm.push(n); }
    }
    if (!norm.length) return strengthPool.val;
    strengthPool.val = norm;
    catalogMeta.val = { source, count: norm.length };
    syncPool();
    emit?.("kine:rules:updated", { cfg: cfg.val, count: { kine: EX.length, strength: norm.length } });
    return norm;
  };

  const discoverStrength = async () => {
    if (disposed) return;
    // 1. Check ctx.registry
    try {
      const regEntry = registry?.get?.("strength-catalog") || registry?.["strength-catalog"]
        || (typeof registry?.list === "function" ? registry.list().find((c) => c?.id === "strength-catalog") : null);
      if (regEntry) {
        const list = typeof regEntry.getAll === "function" ? await regEntry.getAll()
          : typeof regEntry.list === "function" ? await regEntry.list()
          : regEntry.exercises || regEntry.catalog || regEntry.items;
        if (Array.isArray(list) && list.length) { ingestStrength(list, "strength-catalog"); return; }
      }
    } catch {}

    // 2. Check ctx.state
    try {
      const sCandidates = [state?.strengthCatalog, state?.strengthExercises, state?.["strength-catalog"], state?.strength?.exercises, state?.exercises];
      for (const c of sCandidates) {
        const v = c?.val ?? c;
        if (Array.isArray(v) && v.length) { ingestStrength(v, "strength-catalog"); return; }
      }
    } catch {}

    // 3. Probe SQLite tables created by strength-catalog.js
    const dbs = [undefined, "strength", "catalog", "kine"];
    const skip = new Set(["kineEx", "kineCfg", "kineSubRules"]);
    for (const dbName of dbs) {
      if (disposed) return;
      const tables = await db.query("SELECT name FROM sqlite_master WHERE type='table'", [], dbName).catch(() => []);
      for (const t of tables || []) {
        const tbl = t?.name;
        if (!tbl || skip.has(tbl) || tbl.startsWith("sqlite_") || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(tbl)) continue;
        if (!/(strength|exercise|catalog|lift|strEx)/i.test(tbl)) continue;
        const rows = await db.query(`SELECT * FROM "${tbl}" LIMIT 2500`, [], dbName).catch(() => []);
        if (Array.isArray(rows) && rows.length && rows.some((r) => typeof (r?.name || r?.title || r?.exercise) === "string")) {
          ingestStrength(rows, `sqlite:${tbl}`);
          return;
        }
      }
    }
  };

  const RULES = {
    eqList: EQ_LIST,
    limList: LIM_LIST,
    eqAliases: EQ_ALIASES,
    limAliases: LIM_ALIASES,
    patAliases: PAT_ALIASES,
    limRules: LIM_RULES.map((r) => ({ lim: r.lim, match: r.match.source, exempt: r.exempt ? r.exempt.source : "" }))
  };

  const init = async () => {
    await db.batch([
      "CREATE TABLE IF NOT EXISTS kineCfg(id TEXT PRIMARY KEY,val TEXT)",
      "CREATE TABLE IF NOT EXISTS kineEx(id TEXT PRIMARY KEY,name TEXT,pat TEXT,mus TEXT,eq TEXT,met REAL,plane TEXT,joint TEXT,rMin INTEGER,rMax INTEGER,lim TEXT)",
      "CREATE TABLE IF NOT EXISTS kineSubRules(id TEXT PRIMARY KEY,kind TEXT,key TEXT,val TEXT)"
    ], "kine").catch(() => {});
    for (const x of EX) {
      await db.run(
        "INSERT OR IGNORE INTO kineEx VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        [x.id, x.name, x.pat, x.mus, x.eq, x.met, x.plane, x.joint, x.rMin, x.rMax, x.lim],
        "kine"
      ).catch(() => {});
    }
    const ruleRows = [
      ["eq:aliases", "eq", "aliases", JSON.stringify(EQ_ALIASES)],
      ["lim:aliases", "lim", "aliases", JSON.stringify(LIM_ALIASES)],
      ["pat:aliases", "pat", "aliases", JSON.stringify(PAT_ALIASES)],
      ["lim:rules", "lim", "rules", JSON.stringify(RULES.limRules)]
    ];
    for (const [id, kind, key, val] of ruleRows) {
      await db.run(
        "INSERT INTO kineSubRules(id,kind,key,val) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET val=excluded.val",
        [id, kind, key, val],
        "kine"
      ).catch(() => {});
    }
  };

  const load = async () => {
    if (disposed) return;
    const r = await db.query("SELECT val FROM kineCfg WHERE id='main'", [], "kine").catch(() =>
      db.query("SELECT val FROM kineCfg WHERE id='main'").catch(() => [])
    );
    if (!disposed && r?.[0]?.val) {
      try {
        const parsed = JSON.parse(r[0].val);
        cfg.val = { eq: ["none", "db"], lim: [], ...cfg.val, ...parsed };
      } catch {}
    }
    await discoverStrength();
    if (!disposed) emit?.("kine:rules:updated", { cfg: cfg.val, count: { kine: EX.length, strength: strengthPool.val.length } });
  };

  const setConfig = async (patch) => {
    const next = {
      ...cfg.val,
      ...patch,
      eq: [...new Set(["none", ...((patch?.eq ?? cfg.val.eq) || []).map(normEq)])],
      lim: [...new Set(((patch?.lim ?? cfg.val.lim) || []).map(normLim).filter(Boolean))]
    };
    cfg.val = next;
    await db.run(
      "INSERT INTO kineCfg(id,val) VALUES('main',?) ON CONFLICT(id) DO UPDATE SET val=excluded.val",
      [JSON.stringify(next)],
      "kine"
    ).catch(() => {});
    emit?.("db:changed", { table: "kineCfg", id: "main" });
    emit?.("kine:rules:updated", { cfg: next, count: { kine: EX.length, strength: strengthPool.val.length } });
    return next;
  };

  const toggleCfg = (field, value) => {
    const cur = new Set(cfg.val[field] || []);
    if (field === "eq" && value === "none") return;
    if (cur.has(value)) cur.delete(value); else cur.add(value);
    setConfig({ [field]: [...cur] });
  };

  const api = {
    id: "kine-catalog",
    rules: RULES,
    cfg,
    kineExercises: EX,
    getStrengthPool: () => strengthPool.val,
    normEq,
    normLim,
    inferPat,
    inferLims,
    normalize,
    check,
    sub,
    substitute: sub,
    swapCatalog,
    registerCatalog: ingestStrength,
    getConfig: () => ({ eq: [...(cfg.val.eq || [])], lim: [...(cfg.val.lim || [])] }),
    setConfig
  };

  // Expose reusable substitution engine via ctx.state (restored in dispose)
  const hadKineSub = state ? Object.prototype.hasOwnProperty.call(state, "kineSub") : false;
  const prevKineSub = state?.kineSub;
  const hadSubRules = state ? Object.prototype.hasOwnProperty.call(state, "subRules") : false;
  const prevSubRules = state?.subRules;
  if (state) {
    state.kineSub = api;
    state.subRules = api;
  }

  init().then(load).then(() => {
    if (disposed) return;
    emit?.("kine:sub:ready", api);
    if (!strengthPool.val.length) emit?.("strength:catalog:request", { from: "kine-catalog" });
  });

  const listen = (ev, fn) => { const u = on?.(ev, fn); if (typeof u === "function") cl.push(u); };
  listen("db:changed", load);
  listen("strength:catalog", (p) => ingestStrength(p, "strength-catalog"));
  listen("strength-catalog:ready", (p) => ingestStrength(p, "strength-catalog"));
  listen("catalog:loaded", (p) => { if (p?.id === "strength-catalog" || p?.source === "strength-catalog" || Array.isArray(p?.exercises)) ingestStrength(p, p?.id || "strength-catalog"); });
  listen("kine:cfg", (p) => { if (p && typeof p === "object") setConfig(p); });
  listen("kine:sub:request", (req) => {
    if (!req) return;
    const result = Array.isArray(req.exercises)
      ? swapCatalog(req.exercises, req.opts || req)
      : req.exercise ? sub(req.exercise, req.opts || req) : null;
    if (typeof req.reply === "function") req.reply(result);
    else emit?.("kine:sub:response", { requestId: req.requestId || uid(), result });
  });

  const view = () => section(
    article({ style: card },
      header({ style: "display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.4rem" },
        strong("Exercise Library & Injury Substitution Graph"),
        div({ style: "display:flex;gap:.35rem" },
          () => button({ style: chip(tab.val === "kine"), onclick: () => { tab.val = "kine"; rowLimit.val = 50; } }, `Kine (${EX.length})`),
          () => button({
            style: chip(tab.val === "strength"),
            onclick: () => { tab.val = "strength"; rowLimit.val = 50; if (!strengthPool.val.length) discoverStrength(); }
          }, `Strength (${strengthPool.val.length})`)
        )
      ),
      () => {
        const eqSet = new Set(["none", ...(cfg.val.eq || []).map(normEq)]);
        const lmSet = new Set((cfg.val.lim || []).map(normLim));
        return div(
          div({ style: rowCss }, small(strong("Equip:")), ...EQ_LIST.map((e) =>
            button({ style: chip(eqSet.has(e)), onclick: () => toggleCfg("eq", e) }, e)
          )),
          div({ style: rowCss }, small(strong("Avoid / Injury:")), ...LIM_LIST.map((l) =>
            button({ style: chip(lmSet.has(l)), onclick: () => toggleCfg("lim", l) }, l)
          ))
        );
      },
      div({ style: rowCss },
        input({
          type: "search",
          placeholder: "Filter exercise or muscle...",
          value: queryText,
          oninput: (e) => { queryText.val = e.target.value; rowLimit.val = 50; },
          style: "flex:1;min-width:140px;padding:.3rem .5rem;border-radius:6px;border:1px solid var(--bd);background:var(--bg);color:inherit"
        }),
        select({
          onchange: (e) => { patFilter.val = e.target.value; rowLimit.val = 50; },
          style: "padding:.3rem .4rem;border-radius:6px;border:1px solid var(--bd);background:var(--bg);color:inherit"
        },
          option({ value: "all" }, "All patterns"),
          ...["squat", "hinge", "push", "pull", "core", "cond", "mob"].map((p) => option({ value: p }, p))
        ),
        () => button({ style: chip(onlySwaps.val), onclick: () => { onlySwaps.val = !onlySwaps.val; } }, "Swaps only")
      ),
      () => {
        const eq = toEqSet(cfg.val.eq);
        const lm = toLimSet(cfg.val.lim);
        const isStr = tab.val === "strength";
        const srcList = isStr ? strengthPool.val : EX;
        const q = queryText.val.trim().toLowerCase();
        const pf = patFilter.val;
        const swapsOnly = onlySwaps.val;

        if (isStr && !srcList.length) {
          return div({ style: "padding:.6rem 0" },
            small("No strength-catalog exercises detected yet. Load strength-catalog.js or pass exercises via ctx.state.kineSub.registerCatalog(list) / emit('strength:catalog', list) to apply these equipment & injury rules across all 1,000+ exercises.")
          );
        }

        const matched = [];
        for (const x of srcList) {
          if (pf !== "all" && x.pat !== pf) continue;
          if (q && !x.name.toLowerCase().includes(q) && !x.mus.toLowerCase().includes(q) && !x.eq.toLowerCase().includes(q)) continue;
          const res = sub(x, { eq, lim: lm });
          if (swapsOnly && res.direct) continue;
          matched.push({ x, res });
        }

        const shown = matched.slice(0, rowLimit.val);
        return div(
          small(`Showing ${shown.length} of ${matched.length} ${isStr ? "strength" : "kine"} exercises${catalogMeta.val.count ? ` · Shared pool: ${poolCache.length}` : ""}`),
          table({ style: "width:100%;margin-top:.35rem" },
            tr(th("Exercise"), th("Pattern"), th("Equip"), th("Joints"), th("Status")),
            ...shown.map(({ x, res }) => tr(
              td(x.name),
              td(x.pat),
              td(x.eq),
              td(small(x.lims.join(", ") || "—")),
              td(small(res.direct ? "Direct" : `→ ${res.status}${res.reason.length ? ` (${res.reason.join(", ")})` : ""}`))
            ))
          ),
          matched.length > shown.length
            ? div({ style: "margin-top:.5rem;text-align:center" },
                button({ style: chip(false), onclick: () => { rowLimit.val += 50; } }, `Show 50 more (${matched.length - shown.length} left)`)
              )
            : span()
        );
      }
    )
  );

  const dispose = () => {
    disposed = true;
    cl.splice(0).forEach((f) => { try { f(); } catch {} });
    if (state) {
      if (state.kineSub === api) {
        if (hadKineSub) state.kineSub = prevKineSub; else delete state.kineSub;
      }
      if (state.subRules === api) {
        if (hadSubRules) state.subRules = prevSubRules; else delete state.subRules;
      }
    }
  };

  return { id: "kine-catalog", view, ...api, dispose };
};
