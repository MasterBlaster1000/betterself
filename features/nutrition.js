/**
 * @fileoverview Consolidated Hydration & Progressive Nutrition cartridge (Modes 1–3).
 *
 * - Owns hydration logging, meal photo/text check-ins, deterministic Vision-Assisted
 *   food matching, pantry expiry tracking, adaptive TDEE & macro planning, batch-cook
 *   scheduling, consolidated shopping lists, and precision micronutrient/GI-GL scoring
 *   behind a single `kv_cfg('nutr_cfg')` mode switch (1 = Essentials, 2 = Adaptive
 *   Planner & Macros, 3 = Precision Nutrition).
 * - Fits into the microkernel as a zero-import, independently mountable ES2026
 *   cartridge exporting `init(ctx)`. Registers five UI facets via the multi-facet ABI
 *   (Home `nutrition` widget at prio 2, Body → `nutrition-tab`, and quick actions
 *   `act-water`, `act-meal`, `act-barcode`) with zero direct imports from siblings.
 * - Integrates passively through the shared 6-table SQLite spine (`sessions`,
 *   `daily_bio`, `catalog`, `schedule`, `kv_cfg`; leaves `vault_items` untouched):
 *   reads `sessions` duration to bump hydration targets (+500 ml/hr) and flag training
 *   days (>=20 min) for macro splits; reads `daily_bio` body weights (7d median) for
 *   Mifflin-St Jeor and Day-21+ damped adaptive TDEE (±150 kcal/wk clamp, requiring
 *   >=21 intake days >=500 kcal and >=10 weight days); reads `daily_bio` sleep rows
 *   for 7d median bedtime; delegates barcode scans to `mobile/companion.js` via
 *   `ctx.mesh.rpc('scan', 'barcodeScan', [])` with web `BarcodeDetector`/prompt
 *   fallback; and exposes OPFS-backed meal photos and `daily_bio` rows automatically
 *   to `vault.js` backups and clinician summaries.
 * - Architectural notes: deterministic zero-cloud pipeline—food matching uses a
 *   32×32 `OffscreenCanvas` HSV hue-bin profile weighted by pantry stock and recent
 *   meals; EXIF/GPS metadata is stripped by re-encoding photos through
 *   `createImageBitmap` → `OffscreenCanvas` WebP (max 1024px, q=0.82) before storage;
 *   Mode 2 binds chips to visual portion anchors (palm 120g, fist 150g, cupped 80g,
 *   thumb 20g) or exact grams; Mode 3 packs sex-stratified EFSA (PRI/AI), USDA (RDA/AI),
 *   and UL thresholds for 18 nutrients into `Float32Array`s to compute an NRF9.3-style
 *   Nutrient Density Score (0–100) and optional GI/GL tags (`nutr_cfg.giOn`).
 * - Side effects & lifecycle: idempotently seeds 14 foods and 6 recipes into `catalog`
 *   (`INSERT OR IGNORE`) on boot; mutates `daily_bio` (`water`, `meal`, `tdee`),
 *   `catalog` (`food`, `pantry`), `schedule` (`meal_plan`, `batch_cook`), and `kv_cfg`
 *   (`nutr_cfg`); auto-deducts logged food grams from matching `pantry` rows; auto
 *   cross-tags meals logged 0–3h before typical bedtime as `daily_bio`
 *   `('factor', 'meal')` for downstream sleep/HRV annotation; writes EXIF-stripped
 *   WebP blobs via `ctx.assets.put`; updates `state.nutritionToday`; emits
 *   `biometrics:daily` (water/meal writes) and coalesced `db:changed` tags via
 *   `ctx.db`; subscribes to `db:changed` to refresh UI state; invokes `ui.toast`
 *   (with −250 ml undo callback on positive water taps) and native `prompt()` only
 *   for web barcode/new-item fallback. Relies on the scoped `ctx` `AbortController`
 *   proxy to revoke `ctx.url()` previews and unsubscribe listeners, and clears the
 *   local `photoUrls` map in `dispose()` / `defer()`.
 */

export default function init(ctx) {
  const { van, db, assets, mesh, events, ui, state, defer } = ctx;
  const { div, section, article, header, footer, h3, h4, p, span, small, strong, b, button, input, select, option, label, details, summary, progress, img, ul, li } = van.tags;

  const DAY_MS = 864e5;
  const isoDay = (off = 0) => new Date(Date.now() + off * DAY_MS).toISOString().slice(0, 10);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const jParse = (s, fb = {}) => { try { return JSON.parse(s) ?? fb; } catch { return fb; } };
  const med = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length & 1 ? s[m] : (s[m - 1] + s[m]) / 2; };

  // 18 Micronutrients: [0:Fib, 1:VitA, 2:VitC, 3:VitD, 4:VitE, 5:VitK, 6:B12, 7:Fol, 8:Chol, 9:Ca, 10:Fe, 11:Mg, 12:Zn, 13:K, 14:Na, 15:Se, 16:O3, 17:Pro]
  const MNAMES = ['Fiber','Vit A','Vit C','Vit D','Vit E','Vit K','B12','Folate','Choline','Ca','Fe','Mg','Zn','K','Na','Se','Omega-3','Protein'];
  const MUNITS = ['g','µg','mg','µg','mg','µg','µg','µg','mg','mg','mg','mg','mg','mg','mg','µg','g','g'];
  const NRF_IX = [17, 0, 1, 2, 3, 9, 10, 13, 11];
  const REF = {
    EFSA: {
      m: new Float32Array([25,750,110,15,13,70,4,330,400,950,11,350,11,3500,2000,70,1.6,58]),
      f: new Float32Array([25,650,95,15,11,70,4,330,400,950,16,300,8,3500,2000,70,1.1,48])
    },
    USDA: {
      m: new Float32Array([38,900,90,15,15,120,2.4,400,550,1000,8,420,11,3400,1500,55,1.6,56]),
      f: new Float32Array([25,700,75,15,15,90,2.4,400,425,1000,18,320,8,2600,1500,55,1.1,46])
    },
    UL: new Float32Array([0,3000,2000,100,300,0,0,1000,3500,2500,45,0,40,0,2300,300,0,0])
  };
  const PORTIONS = { palm: 120, fist: 150, cupped: 80, thumb: 20 };

  // Seed Foods: [id, name, hue, kcal, c, f, sat, sug, gi, ...18 micros per 100g]
  const SEED_FOODS = [
    ['f_oats','Rolled Oats','gold',389,66,7,1.2,0,55, 10.6,0,0,0,0.4,2,0,56,40,54,4.7,177,4,429,2,29,0.1,16.9],
    ['f_egg','Whole Eggs','gold',143,0.7,9.5,3.1,0,0, 0,160,0,2,1.1,0.3,0.9,47,294,56,1.8,12,1.3,138,142,31,0.1,12.6],
    ['f_yog','Greek Yogurt','white',59,3.6,0.4,0.1,0,11, 0,1,0,0,0,0.2,0.8,7,15,110,0.1,11,0.5,141,36,9.7,0,10.2],
    ['f_salm','Salmon Fillet','red',208,0,13.4,3.1,0,0, 0,40,3.9,11,3.6,0.5,3.2,25,79,9,0.3,29,0.4,363,59,36,2.2,20.4],
    ['f_chk','Chicken Breast','brown',165,0,3.6,1,0,0, 0,6,0,0.1,0.3,0.3,0.3,4,85,15,1,29,1,256,74,28,0.1,31],
    ['f_lent','Cooked Lentils','brown',116,20.1,0.4,0.1,0,32, 7.9,0,1.5,0,0.1,1.7,0,181,33,19,3.3,36,1.3,369,2,2.8,0.1,9],
    ['f_rice','Brown Rice','gold',123,25.6,1,0.2,0,50, 1.6,0,0,0,0.2,0.2,0,9,9,3,0.6,39,0.7,86,4,7.5,0,2.7],
    ['f_spin','Spinach','green',23,3.6,0.4,0.1,0,15, 2.2,469,28,0,2,483,0,194,19,99,2.7,79,0.5,558,79,1,0.1,2.9],
    ['f_broc','Broccoli','green',34,6.6,0.4,0.1,0,15, 2.6,31,89,0,0.8,102,0,63,19,47,0.7,21,0.4,316,33,2.5,0.1,2.8],
    ['f_swp','Sweet Potato','red',86,20.1,0.1,0,0,63, 3,709,2.4,0,0.3,1.8,0,11,12,30,0.6,25,0.3,337,55,0.6,0,1.6],
    ['f_ber','Mixed Berries','red',57,14.5,0.3,0,0,25, 2.4,3,9.7,0,0.6,19,0,6,6,6,0.3,6,0.2,77,1,0.1,0.1,0.7],
    ['f_avo','Avocado','green',160,8.5,14.7,2.1,0,15, 6.7,7,10,0,2.1,21,0,81,14,12,0.6,29,0.6,485,7,0.4,0.1,2],
    ['f_chia','Chia Seeds','brown',486,42.1,30.7,3.3,0,30, 34.4,0,1.6,0,0.5,0,0,49,0,631,7.7,335,4.6,407,16,55,17.8,16.5],
    ['f_tofu','Firm Tofu','white',144,2.8,8.7,1.3,0,15, 2.3,0,0.2,0,0,2,0,29,28,350,2.7,58,1.6,237,14,17,0.6,17.3]
  ];
  const SEED_RECIPES = [
    ['r_oats','Protein Berry Oats','B',10,[['f_oats',70],['f_yog',150],['f_ber',80],['f_chia',15]]],
    ['r_eggs','Spinach Avocado Eggs','B',12,[['f_egg',180],['f_spin',80],['f_avo',70]]],
    ['r_chk','Chicken Rice Greens','L',20,[['f_chk',180],['f_rice',180],['f_broc',120],['f_avo',50]]],
    ['r_lent','Lentil Tofu Power Bowl','L',18,[['f_lent',200],['f_tofu',140],['f_spin',90],['f_swp',150]]],
    ['r_salm','Salmon Sweet Potato Plate','D',22,[['f_salm',180],['f_swp',220],['f_broc',140]]],
    ['r_bowl','Yogurt Chia Berry Bowl','D',5,[['f_yog',250],['f_oats',50],['f_ber',100],['f_chia',20]]]
  ];

  // Reactive Store
  const cfg = van.state({ mode: 1, goal: 'maint', std: 'EFSA', sex: 'm', waterMl: 2500, giOn: false, tdee: null, ht: 175, age: 30, bedH: 22.5, checkInDay: '' });
  const waterMl = van.state(0);
  const waterGoal = van.state(2500);
  const meals = van.state([]);
  const foods = van.state(new Map());
  const recipes = van.state([]);
  const pantry = van.state([]);
  const planRows = van.state([]);
  const batchRows = van.state([]);
  const tdeeCheck = van.state(null);
  const bwKg = van.state(75);
  const trainToday = van.state(false);
  const photoUrls = new Map();

  // Nutrition Math (Deterministic)
  const foodTotals = (items, fMap = foods.val) => {
    const out = { kcal: 0, c: 0, f: 0, sat: 0, sug: 0, p: 0, fib: 0, gl: 0, giW: 0, m: new Float32Array(18) };
    for (const [fid, g] of items || []) {
      const fd = fMap.get(fid);
      if (!fd || !(g > 0)) continue;
      const k = g / 100, v = fd.v;
      out.kcal += v[0] * k; out.c += v[1] * k; out.f += v[2] * k;
      out.sat += v[3] * k; out.sug += v[4] * k;
      const netC = Math.max(0, (v[1] - v[6]) * k);
      out.gl += (v[5] * netC) / 100;
      out.giW += netC;
      for (let i = 0; i < 18; i++) out.m[i] += v[6 + i] * k;
    }
    out.fib = out.m[0]; out.p = out.m[17];
    out.gi = out.giW > 0 ? Math.round((out.gl * 100) / out.giW) : 0;
    out.gl = +out.gl.toFixed(1);
    return out;
  };

  const macroTargets = () => {
    const c = cfg.val, w = bwKg.val || 75;
    const bmr = 10 * w + 6.25 * (c.ht || 175) - 5 * (c.age || 30) + (c.sex === 'f' ? -161 : 5);
    const base = c.tdee || Math.round(bmr * (trainToday.val ? 1.55 : 1.38));
    const adj = { cut: -400, bulk: 300, perf: 150, maint: 0 }[c.goal] || 0;
    const kcal = Math.max(1200, Math.round(base + adj + (trainToday.val ? 180 : 0)));
    const pRate = c.goal === 'cut' ? 2.1 : c.goal === 'perf' ? 1.9 : 1.75;
    const p = Math.round(w * pRate);
    const f = Math.round(w * (trainToday.val ? 0.8 : 0.95));
    const carb = Math.max(50, Math.round((kcal - p * 4 - f * 9) / 4));
    return { kcal, p, c: carb, f, base };
  };

  const calcNds = (tot, scale = 1) => {
    const c = cfg.val, ref = REF[c.std]?.[c.sex] || REF.EFSA.m;
    const s = Math.max(0.15, scale);
    let pos = 0;
    for (const ix of NRF_IX) {
      const tgt = (ix === 17 ? macroTargets().p : ref[ix]) * s;
      pos += Math.min(1, tot.m[ix] / Math.max(1e-6, tgt));
    }
    const pen = Math.max(0, tot.sat / (20 * s) - 1) + Math.max(0, tot.sug / (25 * s) - 1) + Math.max(0, tot.m[14] / (2300 * s) - 1);
    return Math.round(clamp((pos / NRF_IX.length - pen * 0.18) * 100, 0, 100));
  };

  const glTag = (gl) => gl < 10 ? ['Low', '#2e7d32'] : gl < 20 ? ['Med', '#ed6c02'] : ['High', '#c62828'];

  // Vision-Assisted Deterministic Food Matcher (32x32 OffscreenCanvas HSV + Pantry/Recent Weighting)
  const analyzeImageHues = async (blob) => {
    const bmp = await createImageBitmap(blob);
    const c1 = new OffscreenCanvas(Math.min(1024, bmp.width), Math.min(1024, bmp.height));
    c1.getContext('2d').drawImage(bmp, 0, 0, c1.width, c1.height);
    const cleanWebp = await c1.convertToBlob({ type: 'image/webp', quality: 0.82 }); // EXIF-stripped
    const c2 = new OffscreenCanvas(32, 32), g = c2.getContext('2d');
    g.drawImage(bmp, 0, 0, 32, 32);
    bmp.close();
    const d = g.getImageData(0, 0, 32, 32).data;
    const bins = { green: 0, red: 0, gold: 0, brown: 0, white: 0 };
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i] / 255, gr = d[i + 1] / 255, bl = d[i + 2] / 255;
      const mx = Math.max(r, gr, bl), mn = Math.min(r, gr, bl), df = mx - mn;
      const sat = mx ? df / mx : 0;
      if (sat < 0.16 && mx > 0.72) { bins.white++; continue; }
      if (mx < 0.45 && sat < 0.45) { bins.brown++; continue; }
      const h = !df ? 0 : mx === r ? ((gr - bl) / df + 6) % 6 * 60 : mx === gr ? ((bl - r) / df + 2) * 60 : ((r - gr) / df + 4) * 60;
      if (h >= 65 && h <= 165) bins.green++;
      else if (h < 22 || h > 330) bins.red++;
      else if (h < 65) bins.gold++;
      else bins.brown++;
    }
    return { cleanWebp, bins };
  };

  const rankCandidates = (bins, query = '') => {
    const pSet = new Set(pantry.val.filter(x => x.qtyG > 0).map(x => x.fid));
    const recFreq = new Map();
    for (const m of meals.val) for (const [fid] of m.items || []) recFreq.set(fid, (recFreq.get(fid) || 0) + 1);
    const q = query.trim().toLowerCase();
    return [...foods.val.values()]
      .map(fd => {
        let sc = (bins?.[fd.hue] || 0) / 1024 * 5 + (pSet.has(fd.id) ? 1.8 : 0) + (recFreq.get(fd.id) || 0) * 0.6;
        if (q && fd.name.toLowerCase().includes(q)) sc += 6;
        return { fd, sc };
      })
      .sort((a, b) => b.sc - a.sc)
      .slice(0, 6)
      .map(x => x.fd);
  };

  // Data Bootstrap & Refresh
  const seed = async () => {
    const stmts = [
      ...SEED_FOODS.map(([id, name, hue, ...v]) => [
        `INSERT OR IGNORE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,'food',?,?,'','',?)`,
        [id, name, hue, JSON.stringify({ v })]
      ]),
      ...SEED_RECIPES.map(([id, name, slot, prepMin, items]) => [
        `INSERT OR IGNORE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,'recipe',?,?,'','',?)`,
        [id, name, slot, JSON.stringify({ slot, prepMin, items })]
      ])
    ];
    await db.batch(stmts, ['catalog']);
  };

  const refresh = async () => {
    const today = isoDay(0);
    const [cfgRows, catRows, bioRows, sesRows, schRows, histRows] = await Promise.all([
      db.query(`SELECT v FROM kv_cfg WHERE k='nutr_cfg'`).catch(() => []),
      db.query(`SELECT id,kind,name,muscles,spec FROM catalog WHERE kind IN ('food','recipe','pantry')`).catch(() => []),
      db.query(`SELECT kind,key,val,meta FROM daily_bio WHERE day=? AND kind IN ('water','meal','sleep','tdee')`, [today]).catch(() => []),
      db.query(`SELECT dur_s FROM sessions WHERE day=? AND kind!='ckpt'`, [today]).catch(() => []),
      db.query(`SELECT id,day,kind,tpl_id,spec FROM schedule WHERE kind IN ('meal_plan','batch_cook') AND day>=? ORDER BY day ASC`, [today]).catch(() => []),
      db.query(`SELECT day,kind,val,meta FROM daily_bio WHERE day>=? AND kind IN ('meal','body','sleep') ORDER BY day ASC`, [isoDay(-35)]).catch(() => [])
    ]);

    if (cfgRows[0]?.v) cfg.val = { ...cfg.val, ...jParse(cfgRows[0].v) };
    const fMap = new Map(), recs = [], pans = [];
    for (const r of catRows) {
      const sp = jParse(r.spec);
      if (r.kind === 'food') fMap.set(r.id, { id: r.id, name: r.name, hue: r.muscles || 'brown', v: sp.v || [] });
      else if (r.kind === 'recipe') recs.push({ id: r.id, name: r.name, slot: sp.slot || 'L', prepMin: sp.prepMin || 15, items: sp.items || [] });
      else if (r.kind === 'pantry') pans.push({ id: r.id, name: r.name, fid: sp.fid, qtyG: sp.qtyG || 0, expDay: sp.expDay || '' });
    }
    foods.val = fMap; recipes.val = recs; pantry.val = pans;

    const sesSecs = sesRows.reduce((s, r) => s + (r.dur_s || 0), 0);
    trainToday.val = sesSecs >= 1200;
    waterGoal.val = Math.round((cfg.val.waterMl || 2500) + (sesSecs / 3600) * 500);
    waterMl.val = bioRows.find(r => r.kind === 'water')?.val || 0;
    meals.val = bioRows.filter(r => r.kind === 'meal').map(r => ({ key: r.key, kcal: r.val, ...jParse(r.meta) }));
    planRows.val = schRows.filter(r => r.kind === 'meal_plan').map(r => ({ ...r, ...jParse(r.spec) }));
    batchRows.val = schRows.filter(r => r.kind === 'batch_cook').map(r => ({ ...r, ...jParse(r.spec) }));

    // 7d median BW + Day 21+ Adaptive TDEE + Typical Bedtime
    const bwByDay = new Map(), kcalByDay = new Map(), beds = [];
    for (const r of histRows) {
      if (r.kind === 'body' && r.val > 30) bwByDay.set(r.day, r.val);
      else if (r.kind === 'meal') kcalByDay.set(r.day, (kcalByDay.get(r.day) || 0) + (r.val || 0));
      else if (r.kind === 'sleep') { const bm = jParse(r.meta).bedMin; if (bm != null) beds.push(bm < 360 ? bm / 60 + 24 : bm / 60); }
    }
    const recentBw = [...bwByDay.entries()].slice(-7).map(x => x[1]);
    if (recentBw.length) bwKg.val = +med(recentBw).toFixed(1);
    if (beds.length) cfg.val.bedH = +med(beds.slice(-7)).toFixed(2);

    const validIn = [...kcalByDay.entries()].filter(([, v]) => v >= 500);
    const bwArr = [...bwByDay.entries()];
    if (validIn.length >= 21 && bwArr.length >= 10) {
      const last21 = validIn.slice(-21).map(x => x[1]);
      const avgIn21d = last21.reduce((a, b) => a + b, 0) / 21;
      const wStart = med(bwArr.slice(0, Math.min(7, bwArr.length >> 1)).map(x => x[1]));
      const wEnd = med(bwArr.slice(-7).map(x => x[1]));
      const dBw21d = wEnd - wStart;
      const est = avgIn21d - (dBw21d * 7700) / 21;
      const old = cfg.val.tdee || macroTargets().base;
      const next = Math.round(old + clamp(0.3 * (est - old), -150, 150));
      const meta = { bwMed7d: +wEnd.toFixed(1), avgIn21d: Math.round(avgIn21d), dBw21d: +dBw21d.toFixed(2), nDays: validIn.length };
      await db.exec(`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'tdee','est',?,?,1)`, [today, next, JSON.stringify(meta)]);
      tdeeCheck.val = Math.abs(next - old) >= 25 && cfg.val.checkInDay !== today ? { old, next, ...meta } : null;
    } else tdeeCheck.val = null;

    state.nutritionToday = { waterMl: waterMl.val, waterGoal: waterGoal.val, kcal: Math.round(dailyTot().kcal), nds: dailyNds() };
  };

  // Derived Daily Rollup
  const dailyTot = () => {
    const all = meals.val.flatMap(m => m.items || []);
    const t = foodTotals(all);
    if (!all.length) t.kcal = meals.val.reduce((s, m) => s + (m.kcal || 0), 0);
    return t;
  };
  const dailyNds = () => meals.val.length ? calcNds(dailyTot(), 1) : 0;

  // Core Actions
  const saveCfg = async (patch) => {
    cfg.val = { ...cfg.val, ...patch };
    await db.exec(`INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('nutr_cfg',?)`, [JSON.stringify(cfg.val)], ['kv_cfg']);
    await refresh();
  };

  const addWater = async (ml) => {
    const today = isoDay(0);
    const meta = JSON.stringify({ targetMl: waterGoal.val, ts: Date.now() });
    await db.exec(
      `INSERT INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'water','main',MAX(0,?),?,1)
       ON CONFLICT(day,kind,key) DO UPDATE SET val=MAX(0,daily_bio.val+?), meta=excluded.meta`,
      [today, ml, meta, ml], ['daily_bio']
    );
    events.emit('biometrics:daily', { day: today, kind: 'water', delta: ml });
    if (ml > 0) ui.toast(`+${ml} ml water`, () => addWater(-ml), 3500);
    await refresh();
  };

  const logMeal = async ({ slot = 'M', note = '', photoHash = '', items = [] }) => {
    const today = isoDay(0), ts = Date.now(), tot = foodTotals(items);
    const mt = macroTargets();
    const nds = items.length ? calcNds(tot, Math.max(0.15, tot.kcal / mt.kcal)) : null;
    const meta = { slot, note, photoHash, items, p: Math.round(tot.p), c: Math.round(tot.c), f: Math.round(tot.f), fib: +tot.fib.toFixed(1), gi: tot.gi, gl: tot.gl, nds };
    const stmts = [[`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'meal',?,?,?,1)`, [today, `${ts}_${slot}`, Math.round(tot.kcal), JSON.stringify(meta)]]];

    // Auto cross-tag late meal within 3h of typical bedtime for HRV/Sleep charts
    const d = new Date(ts), nowH = d.getHours() + d.getMinutes() / 60;
    const offH = (cfg.val.bedH || 22.5) - (nowH < 6 ? nowH + 24 : nowH);
    if (offH >= 0 && offH <= 3) {
      stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'factor','meal',?,?,2)`,
        [today, -+offH.toFixed(1), JSON.stringify({ key: 'meal', off_h: -+offH.toFixed(1), event_ts: ts, qty: Math.round(tot.kcal), unit: 'kcal' })]]);
    }
    // Deduct consumed pantry stock when present
    for (const [fid, g] of items) {
      const pan = pantry.val.find(x => x.fid === fid && x.qtyG > 0);
      if (pan) {
        const rem = Math.max(0, Math.round(pan.qtyG - g));
        stmts.push([`UPDATE catalog SET spec=? WHERE id=?`, [JSON.stringify({ fid, qtyG: rem, expDay: pan.expDay }), pan.id]]);
      }
    }
    await db.batch(stmts, ['daily_bio', 'catalog']);
    events.emit('biometrics:daily', { day: today, kind: 'meal', kcal: Math.round(tot.kcal), nds });
    ui.toast(items.length ? `Logged ${Math.round(tot.kcal)} kcal` : 'Meal check-in saved');
    await refresh();
  };

  const scanBarcode = async () => {
    let code = await mesh.rpc?.('scan', 'barcodeScan', []).catch(() => null);
    if (!code && 'BarcodeDetector' in globalThis) {
      ui.toast('Point camera or enter barcode');
      code = prompt('Barcode (EAN/UPC):');
    }
    if (!code) return null;
    const id = `f_bc_${code}`;
    if (!foods.val.has(id)) {
      const name = prompt(`New food for ${code} (Name,kcal,P,C,F per 100g):`, `Packaged Item,200,15,20,6`);
      if (!name) return null;
      const [nm, kc = 200, pr = 10, cb = 20, ft = 5] = name.split(',');
      const v = [+kc, +cb, +ft, +ft * 0.3, +cb * 0.2, 50, 2,0,0,0,0,0,0,0,0,20,1,20,1,150,250,5,0, +pr];
      await db.exec(`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,'food',?,'brown','','',?)`, [id, nm.trim(), JSON.stringify({ v })], ['catalog']);
      await refresh();
    }
    return foods.val.get(id);
  };

  const upsertPantry = async (fid, qtyG, expDay) => {
    const fd = foods.val.get(fid);
    if (!fd) return;
    await db.exec(`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,'pantry',?,'','','',?)`,
      [`pan_${fid}`, fd.name, JSON.stringify({ fid, qtyG: Math.max(0, +qtyG), expDay })], ['catalog']);
    await refresh();
  };

  // Mode 2: Weekly Meal Plan + 2 Batch-Cooking Blocks
  const generatePlan = async () => {
    const expSet = new Set(expiringPantry().map(x => x.fid));
    const bySlot = (s) => recipes.val.filter(r => r.slot === s).sort((a, b) =>
      b.items.filter(([id]) => expSet.has(id)).length - a.items.filter(([id]) => expSet.has(id)).length);
    const B = bySlot('B'), L = bySlot('L'), D = bySlot('D');
    const stmts = [], weekRecs = [];
    for (let i = 0; i < 7; i++) {
      const day = isoDay(i), picks = [B[i % B.length], L[i % L.length], D[i % D.length]].filter(Boolean);
      weekRecs.push({ day, picks });
      stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,'meal_plan',?,?)`,
        [`mp_${day}`, day, picks[0]?.id || '', JSON.stringify({ recipeIds: picks.map(r => r.id) })]]);
    }
    // 2 Batch-Cooking Blocks (Days 0-3 and Days 4-6)
    [[0, 4, 'Prep Block A (Days 1–4)'], [4, 7, 'Prep Block B (Days 5–7)']].forEach(([s, e, title], idx) => {
      const ids = [...new Set(weekRecs.slice(s, e).flatMap(x => x.picks.map(r => r.id)))];
      stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,'batch_cook',?,?)`,
        [`bc_${idx}`, isoDay(s), `block_${idx}`, JSON.stringify({ title, recipeIds: ids })]]);
    });
    await db.batch(stmts, ['schedule']);
    ui.toast('7-day plan & 2 batch-cook blocks ready');
    await refresh();
  };

  const expiringPantry = () => {
    const cut = isoDay(3);
    return pantry.val.filter(x => x.qtyG > 0 && x.expDay && x.expDay <= cut).sort((a, b) => a.expDay.localeCompare(b.expDay));
  };

  const shoppingList = () => {
    const rMap = new Map(recipes.val.map(r => [r.id, r])), need = new Map();
    for (const pRow of planRows.val.slice(0, 7)) {
      for (const rid of pRow.recipeIds || []) {
        for (const [fid, g] of rMap.get(rid)?.items || []) need.set(fid, (need.get(fid) || 0) + g);
      }
    }
    for (const pItem of pantry.val) if (need.has(pItem.fid)) need.set(pItem.fid, Math.max(0, need.get(pItem.fid) - pItem.qtyG));
    return [...need.entries()].filter(([, g]) => g > 0).map(([fid, g]) => ({ fid, name: foods.val.get(fid)?.name || fid, g: Math.round(g) }));
  };

  // Interactive Meal Check-In & Vision-Assisted Logger Sheet
  const openMealSheet = (preItems = []) => {
    const note = van.state(''), query = van.state(''), photoHash = van.state(''), photoPreview = van.state('');
    const bins = van.state(null), chosen = van.state(preItems.map(([fid, g]) => ({ fid, g })));
    const slot = van.state(new Date().getHours() < 11 ? 'B' : new Date().getHours() < 16 ? 'L' : 'D');

    const pickPhoto = async (e) => {
      const f = e.target.files?.[0]; if (!f) return;
      const { cleanWebp, bins: bMap } = await analyzeImageHues(f);
      bins.val = bMap;
      photoHash.val = await assets.put(cleanWebp);
      photoPreview.val = ctx.url(cleanWebp);
    };

    const addFood = (fd, g = 120) => { chosen.val = [...chosen.val, { fid: fd.id, g }]; };
    const close = ui.sheet(section({ style: 'display:grid;gap:.6rem' },
      header({ style: 'display:flex;justify-content:space-between;align-items:center' },
        h3('Meal Check-In'),
        select({ value: slot, onchange: e => slot.val = e.target.value },
          option({ value: 'B' }, 'Breakfast'), option({ value: 'L' }, 'Lunch'), option({ value: 'D' }, 'Dinner'), option({ value: 'S' }, 'Snack'))
      ),
      div({ style: 'display:flex;gap:.5rem;flex-wrap:wrap' },
        label({ role: 'button', class: 'outline' }, 'Photo', input({ type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: pickPhoto })),
        button({ type: 'button', class: 'outline', onclick: async () => { const fd = await scanBarcode(); if (fd) addFood(fd, 100); } }, 'Barcode'),
        input({ placeholder: 'Note or search food...', value: note, oninput: e => { note.val = e.target.value; query.val = e.target.value; }, style: 'flex:1' })
      ),
      () => photoPreview.val ? img({ src: photoPreview.val, style: 'max-height:110px;border-radius:8px;object-fit:cover' }) : span(),
      div(small('Vision / Pantry Suggestions (1-tap):'),
        () => div({ style: 'display:flex;gap:.35rem;flex-wrap:wrap;margin-top:.3rem' },
          ...rankCandidates(bins.val, query.val).map(fd => button({ type: 'button', class: 'secondary', onclick: () => addFood(fd, 120) }, `+ ${fd.name}`))
        )
      ),
      () => {
        if (!chosen.val.length) return small('Mode 1 allows quick photo/note save without portions.');
        const tot = foodTotals(chosen.val.map(x => [x.fid, x.g]));
        const [glLbl, glCol] = glTag(tot.gl);
        return div({ style: 'display:grid;gap:.4rem' },
          ...chosen.val.map((it, idx) => div({ style: 'display:flex;gap:.35rem;align-items:center;flex-wrap:wrap' },
            b(foods.val.get(it.fid)?.name || it.fid),
            ...(cfg.val.mode >= 2 ? [
              ...Object.entries(PORTIONS).map(([k, gr]) => button({ type: 'button', class: it.g === gr ? '' : 'outline', onclick: () => { const cp = [...chosen.val]; cp[idx] = { ...it, g: gr }; chosen.val = cp; } }, k)),
              input({ type: 'number', value: it.g, min: 5, step: 10, style: 'width:4.5rem', onchange: e => { const cp = [...chosen.val]; cp[idx] = { ...it, g: +e.target.value || 0 }; chosen.val = cp; } }),
              small('g')
            ] : []),
            button({ type: 'button', class: 'outline', onclick: () => chosen.val = chosen.val.filter((_, i) => i !== idx) }, '×')
          )),
          cfg.val.mode >= 2 ? small(`${Math.round(tot.kcal)} kcal · P ${Math.round(tot.p)}g · C ${Math.round(tot.c)}g · F ${Math.round(tot.f)}g · Fib ${tot.fib.toFixed(1)}g`,
            cfg.val.mode === 3 && cfg.val.giOn ? span({ style: `margin-left:.4rem;color:${glCol};font-weight:600` }, `GL ${tot.gl} (${glLbl})`) : '') : ''
        );
      },
      footer({ style: 'display:flex;gap:.5rem;justify-content:flex-end' },
        button({ type: 'button', onclick: async () => {
          await logMeal({ slot: slot.val, note: note.val, photoHash: photoHash.val, items: chosen.val.map(x => [x.fid, x.g]) });
          close?.();
        } }, 'Save Meal')
      )
    ));
  };

  // Home Dashboard Widget (Mode-Aware)
  const renderWidget = () => article({ style: 'display:grid;gap:.45rem' },
    header({ style: 'display:flex;justify-content:space-between;align-items:center' },
      strong('Hydration & Fuel'),
      () => small(`Mode ${cfg.val.mode}${cfg.val.mode === 3 ? ` · NDS ${dailyNds()}` : ''}`)
    ),
    () => {
      const pct = Math.min(100, Math.round((waterMl.val / Math.max(1, waterGoal.val)) * 100));
      return div(
        div({ style: 'display:flex;justify-content:space-between;font-size:.85rem' },
          span(`${waterMl.val} / ${waterGoal.val} ml`),
          span(trainToday.val ? '+sweat adj' : `${pct}%`)
        ),
        progress({ value: waterMl.val, max: waterGoal.val, style: 'width:100%' })
      );
    },
    div({ style: 'display:flex;gap:.35rem;flex-wrap:wrap' },
      button({ onclick: () => addWater(250) }, '+250 ml'),
      button({ class: 'outline', onclick: () => addWater(500) }, '+500'),
      button({ class: 'outline', onclick: () => addWater(-250) }, '−250'),
      button({ class: 'secondary', onclick: () => openMealSheet() }, 'Meal Check-In')
    ),
    () => {
      if (cfg.val.mode < 2) {
        const exp = expiringPantry()[0];
        return exp ? small({ style: 'color:#b45309' }, `Use It Up: ${exp.name} (${exp.expDay})`) : small(`${meals.val.length} check-ins today`);
      }
      const t = dailyTot(), mt = macroTargets();
      return small(`${Math.round(t.kcal)}/${mt.kcal} kcal · P ${Math.round(t.p)}/${mt.p}g · C ${Math.round(t.c)}/${mt.c}g · F ${Math.round(t.f)}/${mt.f}g`);
    }
  );

  // Full Body -> Nutrition Tab (Progressive Modes 1 -> 2 -> 3)
  const renderTab = () => section({ style: 'display:grid;gap:.8rem' },
    header({ style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.4rem' },
      h3('Nutrition'),
      div({ role: 'group' }, ...[1, 2, 3].map(m =>
        button({ class: () => cfg.val.mode === m ? '' : 'outline', onclick: () => saveCfg({ mode: m }) }, `M${m}`)
      ))
    ),

    // Hydration & Quick Entry Bar
    renderWidget(),

    // Pantry "Use It Up" Alerts (Mode 1+)
    () => {
      const alerts = expiringPantry();
      if (!alerts.length) return span();
      return article({ style: 'border-left:3px solid #d97706' },
        h4('Pantry "Use It Up" Alerts'),
        ...alerts.slice(0, 4).map(a => div({ style: 'display:flex;justify-content:space-between;align-items:center;margin:.25rem 0' },
          span(`${a.name} (${a.qtyG}g · exp ${a.expDay})`),
          button({ class: 'outline', onclick: () => {
            const rec = recipes.val.find(r => r.items.some(([fid]) => fid === a.fid));
            openMealSheet(rec ? rec.items : [[a.fid, Math.min(150, a.qtyG)]]);
          } }, 'Cook / Log')
        ))
      );
    },

    // Simplified Daily Suggestions (Mode 1)
    () => {
      if (cfg.val.mode !== 1) return span();
      const expIds = new Set(expiringPantry().map(x => x.fid));
      const picks = ['B', 'L', 'D'].map(s => recipes.val.filter(r => r.slot === s)
        .sort((a, b) => b.items.filter(([id]) => expIds.has(id)).length - a.items.filter(([id]) => expIds.has(id)).length)[0]).filter(Boolean);
      return article(h4('Today’s Simple Meal Ideas'),
        ...picks.map(r => div({ style: 'display:flex;justify-content:space-between;align-items:center;margin:.25rem 0' },
          span(`${r.slot}: ${r.name} (${r.prepMin}m)`),
          button({ class: 'outline', onclick: () => openMealSheet(r.items) }, 'Log')
        ))
      );
    },

    // Adaptive TDEE Day-21+ Check-In Card (Mode 2+)
    () => {
      const ck = tdeeCheck.val;
      if (cfg.val.mode < 2 || !ck) return span();
      return article({ style: 'border-left:3px solid #2563eb' },
        h4('Adaptive TDEE Check-In (21d+)'),
        p(`Avg intake ${ck.avgIn21d} kcal · 21d ΔBW ${ck.dBw21d} kg -> Recommended TDEE: ${ck.next} kcal (was ${ck.old})`),
        button({ onclick: () => saveCfg({ tdee: ck.next, checkInDay: isoDay(0) }) }, `Accept ${ck.next} kcal Target`)
      );
    },

    // Mode 2: Macro Targets, Weekly Plan, Batch-Cook & Shopping List
    () => {
      if (cfg.val.mode < 2) return span();
      const t = dailyTot(), mt = macroTargets(), shop = shoppingList();
      const rMap = new Map(recipes.val.map(r => [r.id, r]));
      return div({ style: 'display:grid;gap:.6rem' },
        article(
          header({ style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap' },
            h4(`Macros (${trainToday.val ? 'Training Day' : 'Rest Day'})`),
            select({ value: () => cfg.val.goal, onchange: e => saveCfg({ goal: e.target.value }) },
              option({ value: 'maint' }, 'Maintain'), option({ value: 'cut' }, 'Fat Loss'), option({ value: 'bulk' }, 'Gain'), option({ value: 'perf' }, 'Performance'))
          ),
          ...[['Calories', t.kcal, mt.kcal, 'kcal'], ['Protein', t.p, mt.p, 'g'], ['Carbs', t.c, mt.c, 'g'], ['Fat', t.f, mt.f, 'g']].map(([nm, v, g, u]) =>
            div(small(`${nm}: ${Math.round(v)} / ${g} ${u}`), progress({ value: v, max: g, style: 'width:100%' }))
          )
        ),
        article(
          header({ style: 'display:flex;justify-content:space-between;align-items:center' },
            h4('Adaptive Plan & Batch Cook'),
            button({ class: 'outline', onclick: generatePlan }, 'Generate 7d Plan')
          ),
          ...batchRows.val.map(bRow => small({ style: 'display:block;margin:.2rem 0' }, `${bRow.title}: ${(bRow.recipeIds || []).map(id => rMap.get(id)?.name).filter(Boolean).join(', ')}`)),
          details(summary(`Shopping List (${shop.length} items)`),
            ...shop.map(s => div({ style: 'display:flex;justify-content:space-between;margin:.2rem 0' },
              span(`${s.name} — ${s.g}g`),
              button({ class: 'outline', onclick: () => upsertPantry(s.fid, (pantry.val.find(x => x.fid === s.fid)?.qtyG || 0) + s.g, isoDay(7)) }, 'Bought -> Pantry')
            ))
          )
        )
      );
    },

    // Mode 3: Precision USDA/EFSA Micros, NDS & GI/GL
    () => {
      if (cfg.val.mode < 3) return span();
      const t = dailyTot(), c = cfg.val, ref = REF[c.std]?.[c.sex] || REF.EFSA.m, mt = macroTargets();
      const [glLbl, glCol] = glTag(t.gl);
      return article(
        header({ style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.35rem' },
          h4(`Precision Micros · NDS ${dailyNds()}/100`),
          div({ style: 'display:flex;gap:.35rem' },
            button({ class: 'outline', onclick: () => saveCfg({ std: c.std === 'EFSA' ? 'USDA' : 'EFSA' }) }, c.std),
            button({ class: 'outline', onclick: () => saveCfg({ sex: c.sex === 'm' ? 'f' : 'm' }) }, c.sex.toUpperCase()),
            button({ class: c.giOn ? '' : 'outline', onclick: () => saveCfg({ giOn: !c.giOn }) }, 'GI/GL')
          )
        ),
        c.giOn ? p(small(`Daily Glycemic Load: `), span({ style: `color:${glCol};font-weight:600` }, `${t.gl} (${glLbl}) · Avg GI ${t.gi}`)) : '',
        div({ style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(135px,1fr));gap:.4rem' },
          ...MNAMES.map((nm, i) => {
            const tgt = i === 17 ? mt.p : ref[i], ul = REF.UL[i], val = t.m[i];
            const pct = Math.round((val / Math.max(1e-6, tgt)) * 100);
            const warn = ul > 0 && val > ul ? '⚠ UL' : pct < 75 ? '↓' : '✓';
            const col = ul > 0 && val > ul ? '#c62828' : pct < 75 ? '#d97706' : '#2e7d32';
            return div(
              small({ style: `display:flex;justify-content:space-between;color:${col}` }, span(nm), span(`${pct}% ${warn}`)),
              progress({ value: Math.min(pct, 100), max: 100, style: 'width:100%' }),
              small({ style: 'opacity:.7' }, `${val.toFixed(val < 10 ? 1 : 0)}/${tgt}${MUNITS[i]}`)
            );
          })
        )
      );
    },

    // Pantry Manager & Today's Meals Log
    details(summary(`Pantry Stock (${pantry.val.filter(x => x.qtyG > 0).length})`),
      () => {
        const fid = van.state(SEED_FOODS[0][0]), g = van.state(500), exp = van.state(isoDay(5));
        return div({ style: 'display:grid;gap:.4rem' },
          div({ style: 'display:flex;gap:.35rem;flex-wrap:wrap' },
            select({ onchange: e => fid.val = e.target.value }, ...[...foods.val.values()].map(f => option({ value: f.id }, f.name))),
            input({ type: 'number', value: g, style: 'width:5rem', onchange: e => g.val = +e.target.value }),
            input({ type: 'date', value: exp, onchange: e => exp.val = e.target.value }),
            button({ onclick: () => upsertPantry(fid.val, g.val, exp.val) }, 'Save')
          ),
          ul(...pantry.val.filter(x => x.qtyG > 0).map(x => li(`${x.name}: ${x.qtyG}g (exp ${x.expDay})`)))
        );
      }
    ),
    details({ open: true }, summary(() => `Today’s Meals (${meals.val.length})`),
      () => ul(...meals.val.map(m => {
        const [glLbl, glCol] = glTag(m.gl || 0);
        return li(
          b(`${m.slot}: `),
          m.note || (m.items || []).map(([id]) => foods.val.get(id)?.name).filter(Boolean).join(', ') || 'Check-in',
          cfg.val.mode >= 2 ? small(` — ${m.kcal} kcal (P${m.p}/C${m.c}/F${m.f})`) : '',
          cfg.val.mode === 3 && m.nds != null ? small(` · NDS ${m.nds}`) : '',
          cfg.val.mode === 3 && cfg.val.giOn && m.gl > 0 ? small({ style: `color:${glCol}` }, ` · GL ${m.gl} (${glLbl})`) : ''
        );
      }))
    )
  );

  // Lifecycle Subscriptions
  events.on('db:changed', (tags = []) => {
    if (tags.some(t => ['daily_bio', 'sessions', 'catalog', 'schedule', 'kv_cfg'].includes(t))) refresh();
  });
  defer(() => photoUrls.clear());
  seed().then(refresh);

  return {
    facets: [
      { kind: 'widget', id: 'nutrition', pillar: 'home', title: 'Hydration & Fuel', prio: 2, render: renderWidget },
      { kind: 'tab', id: 'nutrition-tab', pillar: 'body', title: 'Nutrition', render: renderTab },
      { kind: 'action', id: 'act-water', title: 'Quick +250 ml Water', run: () => addWater(250) },
      { kind: 'action', id: 'act-meal', title: 'Snap Meal Check-In', run: () => openMealSheet() },
      { kind: 'action', id: 'act-barcode', title: 'Scan Food Barcode', run: async () => { const fd = await scanBarcode(); if (fd) openMealSheet([[fd.id, 100]]); } }
    ],
    dispose() { photoUrls.clear(); }
  };
}
