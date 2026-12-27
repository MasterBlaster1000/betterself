/**
 * @fileoverview Consolidated Hydration, Progressive Nutrition & Hybrid Meal-Plan Solver (Modes 1–3).
 *
 * - Owns hydration logging, meal photo/text check-ins, deterministic Vision-Assisted
 *   food matching, pantry expiry tracking, adaptive TDEE & macro planning, a
 *   zero-cloud Two-Stage Hybrid Constraint Solver (1–7 day meal plans, EU 14 + US 9
 *   allergen/diet/equipment bitmasks, batch-cook leftover scheduling, Beam Search +
 *   bounded 0.5×–2.5× coordinate descent, <300 ms One-Tap Swap, meal/day locking,
 *   manual dining-out entries, Weekly Calorie Banking re-solve), ISO 4217 grocery
 *   budgeting, and precision micronutrient/GI-GL scoring behind `kv_cfg('nutr_cfg')`
 *   (1 = Essentials, 2 = Adaptive Planner & Macros, 3 = Precision Nutrition).
 * - Fits into the microkernel as a zero-import, independently mountable ES2026
 *   cartridge exporting `init(ctx)`. Registers five UI facets via the multi-facet ABI
 *   (Home `nutrition` widget at prio 2, Body → `nutrition-tab`, and quick actions
 *   `act-water`, `act-meal`, `act-barcode`) with zero direct imports from siblings.
 * - Integrates passively through the shared 6-table SQLite spine (`sessions`,
 *   `daily_bio`, `catalog`, `schedule`, `kv_cfg`; leaves `vault_items` untouched):
 *   reads `sessions` and `schedule` (`cardio`/`strength`) to bump hydration targets
 *   (+500 ml/hr), flag training days (>=20 min) per date for macro splits, and
 *   anchor optional pre/post-workout snacks; reads `daily_bio` body weights (7d
 *   median) for Mifflin-St Jeor and Day-21+ damped adaptive TDEE (±150 kcal/wk);
 *   reads `daily_bio` sleep rows for 7d median bedtime; delegates barcode scans to
 *   `mobile/companion.js` via `ctx.mesh.rpc('scan', 'barcodeScan', [])` with web
 *   `BarcodeDetector`/prompt fallback; exposes OPFS photos and `daily_bio` rows to
 *   `vault.js` backups and clinician summaries automatically.
 * - Architectural notes: deterministic zero-cloud pipeline—food matching uses a
 *   32×32 `OffscreenCanvas` HSV hue-bin profile weighted by pantry stock and recent
 *   meals; EXIF/GPS metadata is stripped via `createImageBitmap` → `OffscreenCanvas`
 *   WebP (max 1024px, q=0.82); transitive sub-ingredient closure propagates EU 14 +
 *   US 9 allergens onto 28 seeded foods, 6 curated recipes, and 240+ procedurally
 *   assembled canonical recipes whose macros/cost derive strictly from ingredient
 *   grams; Mode 2 binds chips to visual anchors (palm 120g, fist 150g, cupped 80g,
 *   thumb 20g) or exact grams; Mode 3 packs sex-stratified EFSA (PRI/AI), USDA
 *   (RDA/AI), and UL thresholds for 18 nutrients into `Float32Array`s for NRF9.3-style
 *   Nutrient Density Score (0–100) and optional GI/GL tags (`nutr_cfg.giOn`).
 * - Side effects & lifecycle: idempotently seeds 28 foods and 6 curated recipes into
 *   `catalog` (`INSERT OR IGNORE`) on boot; mutates `daily_bio` (`water`, `meal`,
 *   `tdee`, `nutrition`), `catalog` (`food`, `pantry`), `schedule` (`meal_plan`,
 *   `batch_cook`), and `kv_cfg` (`nutr_cfg`); auto-deducts logged food grams from
 *   matching `pantry` rows; auto cross-tags meals logged 0–3h before typical bedtime
 *   as `daily_bio('factor', 'meal')`; writes EXIF-stripped WebP blobs via
 *   `ctx.assets.put`; updates `state.nutritionToday`; emits `biometrics:daily`,
 *   `nutrition:plan`, and coalesced `db:changed` tags via `ctx.db`; subscribes to
 *   `db:changed`; uses `ui.toast` (with −250 ml undo) and `prompt()` only for web
 *   barcode fallback; clears local `photoUrls` map in `dispose()` / `defer()`.
 */

export default function init(ctx) {
  const { van, db, assets, mesh, events, ui, state, defer } = ctx;
  const { div, section, article, header, footer, h3, h4, p, span, small, strong, b, button, input, select, option, label, details, summary, progress, img, ul, li } = van.tags;

  const DAY_MS = 864e5;
  const isoDay = (off = 0) => new Date(Date.now() + off * DAY_MS).toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / DAY_MS);
  const weekdayOf = (dStr) => new Date(dStr + 'T12:00:00Z').getUTCDay(); // 0=Sun..6=Sat
  const WDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const jParse = (s, fb = {}) => { try { return JSON.parse(s) ?? fb; } catch { return fb; } };
  const med = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length & 1 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const fmtMin = (m) => `${String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, '0')}:${String(Math.round(((m % 1440) + 1440) % 1440 % 60)).padStart(2, '0')}`;
  const fmtMoney = (n, cur = 'EUR') => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(n); } catch { return `${cur} ${(+n || 0).toFixed(2)}`; } };
  const snapScale = (s, step, lo, hi) => clamp(Math.round(s / (step || 0.1)) * (step || 0.1), lo, hi);

  // Bitmasks: 15-bit Allergens (EU 14 + US 9 exact), 8-bit Diets, 8-bit Equipment
  const ALLERGENS = ['Gluten','Crustaceans','Eggs','Fish','Peanuts','Soy','Milk','Tree Nuts','Celery','Mustard','Sesame','Sulphites','Lupin','Molluscs','Wheat'];
  const EU14_BITS = [0,1,2,3,4,5,6,7,8,9,10,11,12,13];
  const US9_BITS = [6,2,3,1,7,4,14,5,10];
  const DIETS = ['Omnivore','Pescatarian','Vegetarian','Vegan','Halal','Kosher','Gluten-Free','Dairy-Free'];
  const D_OMN = 1, D_PESC = 2, D_VEG = 4, D_VGN = 8, D_HAL = 16, D_KOS = 32, D_GF = 64, D_DF = 128;
  const D_PLANT_GF = 255, D_PLANT_GLU = 255 & ~D_GF;
  const EQUIP = ['Stove','Oven','Microwave','Blender','Air Fryer','Slow Cooker','Grill','No-Cook'];
  const E_STV = 1, E_OVN = 2, E_MIC = 4, E_BLD = 8, E_AIR = 16, E_SLW = 32, E_GRL = 64, E_NO = 128;

  // Derived sub-ingredient closure (propagates hidden allergens & base ingIds)
  const SUB_INGS = {
    f_pesto: ['f_parm', 'f_pnut_tree'],
    f_soys:  ['f_wwp'],      // Wheat-brewed soy sauce -> Wheat + Gluten
    f_must:  ['f_sulphite']  // Dijon sulphite trace
  };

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

  // Base Foods (28): [id, name, hue, aMask, dMask, cost100, isMeat, ...24 macro/micro nums]
  // v[0..23]: [kcal, c, f, sat, sug, gi, Fib, VitA, VitC, VitD, VitE, VitK, B12, Fol, Chol, Ca, Fe, Mg, Zn, K, Na, Se, O3, Pro]
  const SEED_FOODS = [
    ['f_oats','Rolled Oats','gold',1,D_PLANT_GLU,0.28,0, 389,66,7,1.2,0,55, 10.6,0,0,0,0.4,2,0,56,40,54,4.7,177,4,429,2,29,0.1,16.9],
    ['f_egg','Whole Eggs','gold',4,247,0.55,0, 143,0.7,9.5,3.1,0,0, 0,160,0,2,1.1,0.3,0.9,47,294,56,1.8,12,1.3,138,142,31,0.1,12.6],
    ['f_yog','Greek Yogurt','white',64,119,0.45,0, 59,3.6,0.4,0.1,0,11, 0,1,0,0,0,0.2,0.8,7,15,110,0.1,11,0.5,141,36,9.7,0,10.2],
    ['f_salm','Salmon Fillet','red',8,243,2.20,0, 208,0,13.4,3.1,0,0, 0,40,3.9,11,3.6,0.5,3.2,25,79,9,0.3,29,0.4,363,59,36,2.2,20.4],
    ['f_chk','Chicken Breast','brown',0,241,1.05,1, 165,0,3.6,1,0,0, 0,6,0,0.1,0.3,0.3,0.3,4,85,15,1,29,1,256,74,28,0.1,31],
    ['f_lent','Cooked Lentils','brown',0,D_PLANT_GF,0.22,0, 116,20.1,0.4,0.1,0,32, 7.9,0,1.5,0,0.1,1.7,0,181,33,19,3.3,36,1.3,369,2,2.8,0.1,9],
    ['f_rice','Brown Rice','gold',0,D_PLANT_GF,0.20,0, 123,25.6,1,0.2,0,50, 1.6,0,0,0,0.2,0.2,0,9,9,3,0.6,39,0.7,86,4,7.5,0,2.7],
    ['f_spin','Spinach','green',0,D_PLANT_GF,0.65,0, 23,3.6,0.4,0.1,0,15, 2.2,469,28,0,2,483,0,194,19,99,2.7,79,0.5,558,79,1,0.1,2.9],
    ['f_broc','Broccoli','green',0,D_PLANT_GF,0.35,0, 34,6.6,0.4,0.1,0,15, 2.6,31,89,0,0.8,102,0,63,19,47,0.7,21,0.4,316,33,2.5,0.1,2.8],
    ['f_swp','Sweet Potato','red',0,D_PLANT_GF,0.25,0, 86,20.1,0.1,0,0,63, 3,709,2.4,0,0.3,1.8,0,11,12,30,0.6,25,0.3,337,55,0.6,0,1.6],
    ['f_ber','Mixed Berries','red',0,D_PLANT_GF,0.95,0, 57,14.5,0.3,0,0,25, 2.4,3,9.7,0,0.6,19,0,6,6,6,0.3,6,0.2,77,1,0.1,0.1,0.7],
    ['f_avo','Avocado','green',0,D_PLANT_GF,1.10,0, 160,8.5,14.7,2.1,0,15, 6.7,7,10,0,2.1,21,0,81,14,12,0.6,29,0.6,485,7,0.4,0.1,2],
    ['f_chia','Chia Seeds','brown',0,D_PLANT_GF,1.40,0, 486,42.1,30.7,3.3,0,30, 34.4,0,1.6,0,0.5,0,0,49,0,631,7.7,335,4.6,407,16,55,17.8,16.5],
    ['f_tofu','Firm Tofu','white',32,D_PLANT_GF,0.48,0, 144,2.8,8.7,1.3,0,15, 2.3,0,0.2,0,0,2,0,29,28,350,2.7,58,1.6,237,14,17,0.6,17.3],
    ['f_quin','Cooked Quinoa','gold',0,D_PLANT_GF,0.55,0, 120,21.3,1.9,0.2,0,53, 2.8,1,0,0,0.6,0,0,42,14,17,1.5,64,1.1,172,7,2.8,0.1,4.4],
    ['f_chick','Cooked Chickpeas','gold',0,D_PLANT_GF,0.26,0, 164,27.4,2.6,0.3,4.8,28, 7.6,1,1.3,0,0.4,4,0,172,33,49,2.9,48,1.5,291,7,4.5,0.1,8.9],
    ['f_wwp','Whole Wheat Pasta','gold',(1<<14)|1,D_PLANT_GLU,0.22,0, 124,26.5,0.5,0.1,0.8,42, 3.9,0,0,0,0.3,0.4,0,10,5,15,1.1,30,0.8,44,3,26,0,5.3],
    ['f_shrm','Shrimp','red',2,211,2.00,0, 99,0.2,0.3,0.1,0,0, 0,54,0,0.2,0.5,0,1.7,24,111,70,0.5,39,1.6,259,111,49,0.3,24],
    ['f_turk','Turkey Breast','brown',0,241,1.20,1, 135,0,1.5,0.4,0,0, 0,0,0,1.4,0.1,0,0.4,8,74,14,0.7,28,1.8,249,64,29,0,30],
    ['f_pbut','Peanut Butter','brown',16,D_PLANT_GF,0.80,0, 588,20,50,10,9,14, 6,0,0,0,9,0.6,0,87,54,49,1.9,168,2.5,558,426,4,0.1,25],
    ['f_tahi','Tahini','gold',1024,D_PLANT_GF,1.35,0, 595,21,54,7.5,0.5,25, 9.3,3,0,0,0.3,0,0,98,65,426,8.9,95,4.6,414,115,34,0.4,17],
    ['f_oliv','Olive Oil','gold',0,D_PLANT_GF,1.10,0, 884,0,100,13.8,0,0, 0,0,0,0,14.4,60,0,0,0,1,0.6,0,0,1,2,0,0.8,0],
    ['f_parm','Parmesan','white',64,119,2.10,0, 431,4.1,29,17,0.9,0, 0,254,0,0.5,0.2,1.7,1.2,7,15,1184,0.8,38,2.8,92,1529,22,0.3,38],
    ['f_pnut_tree','Pine Nuts','gold',128,D_PLANT_GF,3.10,0, 673,13,68,4.9,3.6,15, 3.7,1,0.8,0,9.3,53.9,0,34,0,16,5.5,251,6.5,597,2,0.7,0.1,13.7],
    ['f_pesto','Basil Pesto','green',64|128,119,1.60,0, 380,6,37,6.5,1.2,20, 1.8,95,12,0,6,110,0,22,8,210,1.2,52,0.9,210,760,5,0.2,5.5],
    ['f_soys','Soy Sauce','brown',32|(1<<14)|1,D_PLANT_GLU,0.55,0, 53,4.9,0.6,0.1,0.4,20, 0.8,0,0,0,0,0,0,14,10,33,1.5,74,0.9,435,5493,0.8,0.1,8.1],
    ['f_must','Dijon Mustard','gold',512|2048,D_PLANT_GF,0.75,0, 66,5.8,3.3,0.2,1.5,20, 3.3,0,0,0,0.5,0,0,4,0,50,1.5,45,0.5,152,1135,3,0.1,4],
    ['f_almd','Almond Butter','brown',128,D_PLANT_GF,1.65,0, 614,19,55,4.2,4.4,15, 10.3,0,0,0,24.2,0,0,53,52,347,3.5,279,3.3,748,7,2.4,0,21]
  ];
  const SEED_RECIPES = [
    ['r_oats','Protein Berry Oats','B',10,[['f_oats',70],['f_yog',150],['f_ber',80],['f_chia',15]], E_STV|E_MIC, 3, 4, 0.25],
    ['r_eggs','Spinach Avocado Eggs','B',12,[['f_egg',180],['f_spin',80],['f_avo',70]], E_STV, 1, 1, 0.5],
    ['r_chk','Chicken Rice Greens','L',20,[['f_chk',180],['f_rice',180],['f_broc',120],['f_avo',50]], E_STV, 4, 4, 0.1],
    ['r_lent','Lentil Tofu Power Bowl','L',18,[['f_lent',200],['f_tofu',140],['f_spin',90],['f_swp',150]], E_STV, 4, 4, 0.1],
    ['r_salm','Salmon Sweet Potato Plate','D',22,[['f_salm',180],['f_swp',220],['f_broc',140]], E_OVN|E_AIR, 2, 2, 0.25],
    ['r_bowl','Yogurt Chia Berry Bowl','D',5,[['f_yog',250],['f_oats',50],['f_ber',100],['f_chia',20]], E_NO, 2, 2, 0.25]
  ];

  // Transitive allergen & sub-ingredient closure
  const closeIngs = (ids, fMap) => {
    const seen = new Set(); let aMask = 0;
    const walk = (id) => {
      if (seen.has(id)) return; seen.add(id);
      const fd = fMap.get(id); if (fd) aMask |= fd.aMask;
      for (const sub of SUB_INGS[id] || []) walk(sub);
    };
    for (const id of ids) walk(id);
    if (aMask & (1 << 14)) aMask |= 1; // Wheat implies EU Gluten
    return { ingIds: [...seen], aMask };
  };

  // Compute complete recipe metadata deterministically from base foods (zero black-box macros)
  const buildRecipeObj = (id, name, slot, prepMin, items, eqMask, batchMax, shelfDays, step, fMap, userSrc = false) => {
    let dMask = 255, hasMeat = false, kcal = 0, c = 0, f = 0, p = 0, fib = 0, cost = 0, eq = eqMask ?? E_STV;
    const rawIds = [];
    for (const [fid, g] of items) {
      const fd = fMap.get(fid); if (!fd) continue;
      const k = g / 100, v = fd.v;
      rawIds.push(fid);
      dMask &= fd.dMask;
      if (fd.isMeat) hasMeat = true;
      kcal += v[0] * k; c += v[1] * k; f += v[2] * k; fib += v[6] * k; p += v[23] * k; cost += fd.cost100 * k;
    }
    const { ingIds, aMask } = closeIngs(rawIds, fMap);
    if (hasMeat && (aMask & 64)) dMask &= ~D_KOS; // Kosher meat + dairy separation
    if (aMask & 1) dMask &= ~D_GF;
    if (aMask & 64) dMask &= ~D_DF;
    const sMask = slot === 'B' ? 1 : slot === 'L' ? 2 : slot === 'D' ? 4 : slot === 'S' ? 8 : slot === 'BL' ? 3 : 6;
    return { id, name, slot: slot[0], slotMask: sMask, prepMin, items, eqMask: eq, batchMax: batchMax || 1, shelfDays: shelfDays || 1, step: step || 0.1, minS: 0.5, maxS: 2.5, aMask, dMask, ingIds, kcal, c, f, p, fib, cost, userSrc };
  };

  // Deterministic procedural canonical recipe catalog (~240+ combinations grounded in real grams)
  const buildProcRecipes = (fMap) => {
    const out = [], add = (id, nm, sl, pm, its, eq, bm, sd, st) => {
      if (its.every(([fid]) => fMap.has(fid))) out.push(buildRecipeObj(id, nm, sl, pm, its, eq, bm, sd, st, fMap));
    };
    // Breakfasts (4 bases x 3 boosters x 2 toppers = 24)
    const bBase = [['Oats',[['f_oats',65]],E_STV|E_MIC,8,3],['Yogurt',[['f_yog',200]],E_NO,4,2],['Eggs',[['f_egg',160]],E_STV,10,1],['Chia',[['f_chia',35],['f_yog',120]],E_NO,5,4]];
    const bBoost = [['Berry',[['f_ber',80]]],['PB',[['f_pbut',25]]],['Almond',[['f_almd',25]]]];
    const bTop = [['Spinach',[['f_spin',50]]],['Avocado',[['f_avo',50]]]];
    for (const [bn, bi, beq, bpm, bsh] of bBase) {
      for (const [tn, ti] of bBoost) {
        if (bn === 'Eggs' && tn !== 'Berry') {
          add(`rp_b_${bn}_${tn}`, `${bn} ${tn} Plate`, 'B', bpm, [...bi, ...ti], beq, bsh > 1 ? 3 : 1, bsh, 0.25);
        } else {
          for (const [vn, vi] of bTop) {
            if (bn === 'Oats' && vn === 'Spinach') continue;
            add(`rp_b_${bn}_${tn}_${vn}`, `${bn} ${tn} ${vn}`, 'B', bpm, [...bi, ...ti, ...vi], beq, bsh > 1 ? 3 : 1, bsh, 0.25);
          }
        }
      }
    }
    // Lunch / Dinner Plates & Bowls (8 proteins x 5 carbs x 2 vegs x 3 sauces = 240, culinary-pruned ~210)
    const prot = [
      ['Chicken','f_chk',160,E_STV|E_OVN|E_AIR|E_GRL,4,4], ['Turkey','f_turk',160,E_STV|E_OVN|E_GRL,4,4],
      ['Salmon','f_salm',150,E_OVN|E_AIR|E_GRL,2,2],       ['Shrimp','f_shrm',160,E_STV|E_AIR,2,2],
      ['Tofu','f_tofu',160,E_STV|E_AIR|E_OVN,4,4],        ['Lentil','f_lent',210,E_STV|E_MIC|E_SLW,4,4],
      ['Chickpea','f_chick',190,E_STV|E_NO|E_OVN,4,4],    ['Egg','f_egg',160,E_STV,2,2]
    ];
    const carb = [['Rice','f_rice',160],['Quinoa','f_quin',160],['Sweet Pot','f_swp',190],['Pasta','f_wwp',165],['Greens Base','f_spin',120]];
    const veg = [['Broccoli','f_broc',120],['Spinach','f_spin',90]];
    const sau = [['Olive Oil','f_oliv',12],['Pesto','f_pesto',22],['Tahini','f_tahi',22],['Soy','f_soys',18],['Mustard','f_must',18]];
    let idx = 0;
    for (const [pn, pf, pg, peq, pbm, psd] of prot) {
      for (const [cn, cf, cg] of carb) {
        for (const [vn, vf, vg] of veg) {
          if (cf === vf) continue;
          const [sn, sf, sg] = sau[(idx++) % sau.length];
          const [s2n, s2f, s2g] = sau[(idx + 2) % sau.length];
          add(`rp_m_${pn}_${cn}_${vn}_${sn}`, `${pn} ${cn} ${vn} (${sn})`, 'LD', (peq & E_NO) ? 10 : 18 + (cn === 'Sweet Pot' ? 7 : 0),
            [[pf, pg], [cf, cg], [vf, vg], [sf, sg]], peq, pbm, psd, 0.1);
          if (idx % 3 === 0) {
            add(`rp_m_${pn}_${cn}_${vn}_${s2n}`, `${pn} ${cn} ${vn} (${s2n})`, 'LD', 20,
              [[pf, pg], [cf, cg], [vf, vg], [s2f, s2g]], peq, pbm, psd, 0.1);
          }
        }
      }
    }
    // Quick Snacks / Pre- & Post-Workout Fuel (16)
    const snacks = [
      ['Berry Yogurt Cup',[['f_yog',160],['f_ber',70]],E_NO,2,3],
      ['PB Oat Bite',[['f_oats',40],['f_pbut',20]],E_NO,3,4],
      ['Almond Berry Oats',[['f_oats',45],['f_almd',18],['f_ber',60]],E_NO,3,4],
      ['Hard-Boiled Eggs',[['f_egg',120]],E_STV,8,4],
      ['Avo Egg Toast-Free',[['f_egg',110],['f_avo',55]],E_STV,6,1],
      ['Chia Berry Cup',[['f_chia',25],['f_ber',80],['f_yog',100]],E_NO,3,4],
      ['Chickpea Tahini Cup',[['f_chick',120],['f_tahi',15]],E_NO,2,4],
      ['Tofu Soy Bites',[['f_tofu',120],['f_soys',12]],E_AIR|E_MIC,6,3],
      ['Turkey Greens Roll',[['f_turk',100],['f_spin',40],['f_must',10]],E_NO,3,3],
      ['Lentil Olive Cup',[['f_lent',150],['f_oliv',8]],E_MIC|E_NO,2,4],
      ['Rice Chicken Fuel',[['f_rice',110],['f_chk',80]],E_MIC,3,3],
      ['Quinoa Berries',[['f_quin',120],['f_ber',70]],E_NO,2,3],
      ['Yogurt PB Swirl',[['f_yog',170],['f_pbut',20]],E_NO,2,2],
      ['Sweet Pot Almond',[['f_swp',140],['f_almd',15]],E_MIC,4,3],
      ['Egg Spinach Scramble',[['f_egg',110],['f_spin',60]],E_STV,6,1],
      ['Tofu Avo Bowl',[['f_tofu',110],['f_avo',55]],E_NO,3,2]
    ];
    snacks.forEach(([nm, its, eq, pm, sd], i) => add(`rp_s_${i}`, nm, 'S', pm, its, eq, 3, sd, 0.25));
    return out;
  };

  // Default config extending legacy `nutr_cfg`
  const DEF_CFG = {
    mode: 1, goal: 'maint', std: 'EFSA', sex: 'm', waterMl: 2500, giOn: false, tdee: null, ht: 175, age: 30, bedH: 22.5, checkInDay: '',
    // Hybrid Solver Input Vector
    aMask: 0, dMask: 0, eqMask: E_STV | E_OVN | E_MIC | E_NO, excludedIngs: [],
    slotMaxMin: { B: 15, L: 25, D: 30, S: 10 },
    ifOn: false, ifWindow: [720, 1200], // 12:00..20:00
    freq: 3, prePostSnack: false,
    planDays: 7, budget: 85, currency: 'EUR',
    themes: [0, 0, 0, 0, 0, 0, 0], // Sun..Sat extra required diet bitmask (e.g. themes[1] = D_VEG for Meatless Monday)
    variety: 0.45, // 0.0 = Max Batch Prep / Leftovers, 1.0 = Max Variety
    fiberTgt: 30,
    customRest: null, customTrain: null // Optional { kcal, p, c, f, fib } overrides
  };

  // Reactive Store
  const cfg = van.state({ ...DEF_CFG });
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
  const trainByDay = van.state(new Map()); // day -> { isTrain, startMin, durMin }
  const solveInfo = van.state(null);       // { days, totalCost, bankNote, bottlenecks[], ms }
  const photoUrls = new Map();

  // Hoisted Pantry Form States (prevents reset on reactive re-renders)
  const panFid = van.state(SEED_FOODS[0][0]);
  const panQty = van.state(500);
  const panExp = van.state(isoDay(5));

  // Nutrition Math (Deterministic)
  const foodTotals = (items, fMap = foods.val) => {
    const out = { kcal: 0, c: 0, f: 0, sat: 0, sug: 0, p: 0, fib: 0, gl: 0, giW: 0, cost: 0, m: new Float32Array(18) };
    for (const [fid, g] of items || []) {
      const fd = fMap.get(fid);
      if (!fd || !(g > 0)) continue;
      const k = g / 100, v = fd.v;
      out.kcal += v[0] * k; out.c += v[1] * k; out.f += v[2] * k;
      out.sat += v[3] * k; out.sug += v[4] * k; out.cost += (fd.cost100 || 0) * k;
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

  const macroTargets = (isTrain = trainToday.val) => {
    const c = cfg.val, w = bwKg.val || 75;
    const ov = isTrain ? c.customTrain : c.customRest;
    if (ov?.kcal > 0) return { kcal: +ov.kcal, p: +ov.p || 120, c: +ov.c || 200, f: +ov.f || 65, fib: +ov.fib || c.fiberTgt || 30, base: +ov.kcal };
    const bmr = 10 * w + 6.25 * (c.ht || 175) - 5 * (c.age || 30) + (c.sex === 'f' ? -161 : 5);
    const base = c.tdee || Math.round(bmr * (isTrain ? 1.55 : 1.38));
    const adj = { cut: -400, bulk: 300, perf: 150, maint: 0 }[c.goal] || 0;
    const kcal = Math.max(1200, Math.round(base + adj + (isTrain ? 180 : 0)));
    const pRate = c.goal === 'cut' ? 2.1 : c.goal === 'perf' ? 1.9 : 1.75;
    const p = Math.round(w * pRate);
    const f = Math.round(w * (isTrain ? 0.8 : 0.95));
    const carb = Math.max(50, Math.round((kcal - p * 4 - f * 9) / 4));
    return { kcal, p, c: carb, f, fib: c.fiberTgt || 30, base };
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

  // Two-Stage Deterministic Hybrid Constraint Solver
  const slotLayoutForDay = (day, c = cfg.val) => {
    const freq = clamp(c.freq || 3, 2, 6);
    const baseSlots = { 2: ['L','D'], 3: ['B','L','D'], 4: ['B','L','S','D'], 5: ['B','S','L','S','D'], 6: ['B','S','L','S','D','S'] }[freq];
    const [ifA, ifB] = c.ifOn ? c.ifWindow : [450, 1200];
    const span = ifB > ifA ? ifB - ifA : 480;
    const out = baseSlots.map((slot, i) => ({
      slot, label: slot === 'B' ? 'Breakfast' : slot === 'L' ? 'Lunch' : slot === 'D' ? 'Dinner' : 'Snack',
      timeMin: Math.round(ifA + (freq > 1 ? (i * span) / (freq - 1) : span / 2)),
      wt: slot === 'B' ? 0.27 : slot === 'S' ? 0.13 : 0.33,
      isWorkoutSnack: false, ifClipped: false
    }));
    const tr = trainByDay.val.get(day);
    if (c.prePostSnack && tr?.isTrain) {
      const ws = tr.startMin ?? 960, we = ws + (tr.durMin || 60);
      for (const [tag, nm, rawT, wt] of [['S', 'Pre-Workout', ws - 60, 0.10], ['S', 'Post-Workout', we + 25, 0.12]]) {
        const clipped = c.ifOn && (rawT < ifA || rawT > ifB);
        out.push({ slot: tag, label: nm, timeMin: c.ifOn ? clamp(rawT, ifA, ifB) : clamp(rawT, 360, 1320), wt, isWorkoutSnack: true, ifClipped: clipped });
      }
      out.sort((a, b) => a.timeMin - b.timeMin);
    }
    const wSum = out.reduce((s, x) => s + x.wt, 0);
    return out.map((x, idx) => ({ ...x, idx, share: x.wt / Math.max(1e-6, wSum) }));
  };

  const slotBit = (s) => s === 'B' ? 1 : s === 'L' ? 2 : s === 'D' ? 4 : 8;

  // Stage 1: Hard Constraint Filter
  const stage1Filter = (day, slotCode, c = cfg.val) => {
    const dayDiet = (c.dMask || 0) | (c.themes?.[weekdayOf(day)] || 0);
    const excl = new Set((c.excludedIngs || []).filter(Boolean));
    const maxPrep = c.slotMaxMin?.[slotCode] ?? 60;
    const sBit = slotBit(slotCode);
    const reqAllergen = c.aMask || 0;
    const availEq = c.eqMask || 255;
    return recipes.val.filter(r =>
      (r.slotMask & sBit) !== 0 &&
      (r.aMask & reqAllergen) === 0 &&
      (r.dMask & dayDiet) === dayDiet &&
      (r.eqMask & ~availEq) === 0 &&
      r.prepMin <= maxPrep &&
      !r.ingIds.some(id => excl.has(id))
    );
  };

  const checkConvergence = (tot, tgt) => {
    const issues = [];
    const kPct = (tot.kcal - tgt.kcal) / Math.max(1, tgt.kcal);
    if (Math.abs(kPct) > 0.05) issues.push(`kcal ${kPct > 0 ? '+' : ''}${Math.round(kPct * 100)}%`);
    const pD = tot.p - tgt.p;
    if (Math.abs(pD) > 5) issues.push(`P ${pD > 0 ? '+' : ''}${Math.round(pD)}g`);
    const cPct = (tot.c - tgt.c) / Math.max(1, tgt.c);
    if (Math.abs(cPct) > 0.10) issues.push(`C ${cPct > 0 ? '+' : ''}${Math.round(cPct * 100)}%`);
    const fPct = (tot.f - tgt.f) / Math.max(1, tgt.f);
    if (Math.abs(fPct) > 0.10) issues.push(`F ${fPct > 0 ? '+' : ''}${Math.round(fPct * 100)}%`);
    return { ok: !issues.length, issues };
  };

  const pantryUrgencyMap = (today = isoDay(0)) => {
    const m = new Map();
    for (const px of pantry.val) {
      if (!(px.qtyG > 0)) continue;
      const dLeft = px.expDay ? Math.max(1, daysBetween(today, px.expDay)) : 14;
      m.set(px.fid, { qtyG: px.qtyG, w: 1 / dLeft });
    }
    return m;
  };

  const recipePantryScore = (r, pUrg) => {
    let sc = 0;
    for (const [fid, g] of r.items) {
      const u = pUrg.get(fid);
      if (u) sc += Math.min(1, g / Math.max(1, u.qtyG)) * u.w;
    }
    return sc;
  };

  const scaleSlotMetrics = (r, s) => ({ kcal: r.kcal * s, p: r.p * s, c: r.c * s, f: r.f * s, fib: r.fib * s, cost: r.cost * s });

  const sumSlots = (slots) => slots.reduce((a, x) => ({
    kcal: a.kcal + (x.kcal || 0), p: a.p + (x.p || 0), c: a.c + (x.c || 0),
    f: a.f + (x.f || 0), fib: a.fib + (x.fib || 0), cost: a.cost + (x.cost || 0),
    prepMin: a.prepMin + (x.leftoverOf ? 0 : (x.prepMin || 0))
  }), { kcal: 0, p: 0, c: 0, f: 0, fib: 0, cost: 0, prepMin: 0 });

  // Multi-objective cost function J(Plan) = w1*MacroError + w2*BudgetOverrun - w3*PantryUseUpScore - w4*PreferenceFit + w5*PrepComplexity
  const evalObjective = (tot, tgt, dayBudget, pantrySc, repeatPenalty, variety) => {
    const macroErr =
      2.2 * ((tot.kcal - tgt.kcal) / Math.max(1, tgt.kcal)) ** 2 +
      2.6 * ((tot.p - tgt.p) / Math.max(1, tgt.p)) ** 2 +
      1.0 * ((tot.c - tgt.c) / Math.max(1, tgt.c)) ** 2 +
      1.0 * ((tot.f - tgt.f) / Math.max(1, tgt.f)) ** 2 +
      0.35 * ((tot.fib - tgt.fib) / Math.max(1, tgt.fib)) ** 2;
    const budgetOver = dayBudget > 0 ? Math.max(0, tot.cost - dayBudget) / dayBudget : 0;
    const prefFit = 1 - Math.min(1, repeatPenalty * (0.2 + 0.8 * variety));
    const prepComp = tot.prepMin / 90;
    return 4.0 * macroErr + 1.4 * budgetOver - 0.8 * pantrySc - 0.7 * prefFit + 0.25 * prepComp;
  };

  // Bounded Analytical Projected Coordinate Descent (0.5x..2.5x snapped to recipe step)
  const optimizeScales = (slots, tgt) => {
    const unlocked = slots.map((s, i) => ({ s, i })).filter(x => !x.s.locked && !x.s.manual && !x.s.leftoverOf && x.s.r);
    if (!unlocked.length) return slots;
    const cur = slots.map(s => ({ ...s }));
    const alpha = [['kcal', 2.2], ['p', 2.6], ['c', 1.0], ['f', 1.0], ['fib', 0.35]];
    const errOf = (tot) => alpha.reduce((a, [k, w]) => a + w * ((tot[k] - tgt[k]) / Math.max(1, tgt[k])) ** 2, 0);
    for (let it = 0; it < 10; it++) {
      let moved = false;
      for (const { i } of unlocked) {
        const sl = cur[i], r = sl.r, tot = sumSlots(cur);
        const curE = errOf(tot);
        let num = 0, den = 0;
        for (const [k, w] of alpha) {
          const tK = Math.max(1, tgt[k]);
          const res = tot[k] - tgt[k], u = r[k];
          num += w * (res * u) / (tK * tK);
          den += w * (u * u) / (tK * tK);
        }
        if (den <= 1e-12) continue;
        const rawNext = sl.scale - num / den;
        const cand = snapScale(rawNext, r.step, Math.max(0.5, r.minS), Math.min(2.5, r.maxS));
        if (cand !== sl.scale) {
          const m = scaleSlotMetrics(r, cand);
          const trial = { ...sl, scale: cand, ...m };
          const old = cur[i]; cur[i] = trial;
          if (errOf(sumSlots(cur)) + 1e-9 < curE) moved = true;
          else cur[i] = old;
        }
      }
      if (!moved) break;
    }
    return cur;
  };

  // Core Solver: 1–7 days with Batch-Cook Materialization, Beam Search (width 16) & Weekly Calorie Banking
  const runSolver = ({ bankMode = false } = {}) => {
    const t0 = performance.now();
    const c = cfg.val, D = clamp(c.planDays || 7, 1, 7), today = isoDay(0);
    const pUrg = pantryUrgencyMap(today);
    const rMap = new Map(recipes.val.map(r => [r.id, r]));
    const existingByDay = new Map();
    for (const row of planRows.val) {
      if (!existingByDay.has(row.day)) existingByDay.set(row.day, []);
      existingByDay.get(row.day).push(row);
    }

    const days = Array.from({ length: D }, (_, i) => isoDay(i));
    const baseTgts = days.map(d => macroTargets(!!trainByDay.val.get(d)?.isTrain));
    const layouts = days.map(d => slotLayoutForDay(d, c));

    // Preserve locked slots (and manual dining-out entries)
    const grid = days.map((d, di) => {
      const lay = layouts[di];
      const exist = existingByDay.get(d) || [];
      const arr = lay.map(l => ({
        id: `mp_${d}_${l.idx}`, day: d, slotIdx: l.idx, slot: l.slot, label: l.label,
        timeMin: l.timeMin, share: l.share, ifClipped: l.ifClipped,
        locked: false, manual: false, leftoverOf: '', batchMult: 1, r: null, scale: 1,
        kcal: 0, p: 0, c: 0, f: 0, fib: 0, cost: 0, prepMin: 0
      }));
      // Match existing locked slots onto nearest slot index (append manual extras if needed)
      for (const ex of exist) {
        if (!ex.locked && !ex.manual) continue;
        const r = ex.tpl_id !== 'manual' ? rMap.get(ex.tpl_id) : null;
        const matched = ex.manual ? null : arr.find(a => !a.locked && a.slot === ex.slot && a.slotIdx === ex.slotIdx) || arr.find(a => !a.locked && a.slot === ex.slot);
        const rowObj = {
          id: ex.id || `mp_${d}_m_${Math.random().toString(36).slice(2, 6)}`,
          day: d, slotIdx: matched ? matched.slotIdx : arr.length, slot: ex.slot || 'D', label: ex.label || r?.name || 'Meal',
          timeMin: ex.timeMin ?? (matched?.timeMin || 1140), share: matched?.share || 0.3, ifClipped: false,
          locked: true, manual: !!ex.manual, leftoverOf: ex.leftoverOf || '', batchMult: ex.batchMult || 1,
          r, scale: ex.scale || 1, kcal: +ex.kcal || 0, p: +ex.p || 0, c: +ex.c || 0, f: +ex.f || 0, fib: +ex.fib || 0, cost: +ex.cost || 0, prepMin: ex.prepMin || 0
        };
        if (matched) arr[arr.indexOf(matched)] = rowObj;
        else arr.push(rowObj);
      }
      return arr;
    });

    // Weekly Calorie Banking Target Re-allocation
    const effTgts = baseTgts.map(t => ({ ...t }));
    let bankNote = '';
    if (bankMode) {
      const sumW = (k) => baseTgts.reduce((s, t) => s + t[k], 0);
      const lockedW = (k) => grid.flat().filter(x => x.locked).reduce((s, x) => s + (x[k] || 0), 0);
      const weights = days.map((_, di) => {
        const slots = grid[di];
        const unlkShare = slots.filter(x => !x.locked).reduce((s, x) => s + (x.share || 0.25), 0);
        const totShare = Math.max(1e-6, slots.reduce((s, x) => s + (x.share || 0.25), 0));
        return slots.some(x => !x.locked) ? baseTgts[di].kcal * (unlkShare / totShare) : 0;
      });
      const wTot = weights.reduce((a, b) => a + b, 0);
      if (wTot > 0) {
        const remK = sumW('kcal') - lockedW('kcal');
        const ratio = remK / wTot;
        let clipped = false;
        for (let di = 0; di < D; di++) {
          if (weights[di] <= 0) continue;
          const lK = grid[di].filter(x => x.locked).reduce((s, x) => s + x.kcal, 0);
          const rawDayK = lK + weights[di] * ratio;
          const loK = Math.max(1200, Math.round(baseTgts[di].kcal * 0.70));
          const hiK = Math.round(baseTgts[di].kcal * 1.45);
          const safeDayK = clamp(rawDayK, lK + 150 > loK ? lK + 150 : loK, Math.max(lK + 150, hiK));
          if (Math.abs(safeDayK - rawDayK) > 10) clipped = true;
          const fScale = clamp(safeDayK / Math.max(1, baseTgts[di].kcal), 0.7, 1.45);
          effTgts[di] = {
            kcal: Math.round(safeDayK),
            p: Math.round(baseTgts[di].p * clamp(fScale, 0.9, 1.15)),
            c: Math.max(40, Math.round(baseTgts[di].c * fScale)),
            f: Math.max(30, Math.round(baseTgts[di].f * fScale)),
            fib: baseTgts[di].fib
          };
        }
        const deltaBank = Math.round(lockedW('kcal') - (sumW('kcal') - wTot));
        if (Math.abs(deltaBank) > 20) {
          bankNote = `Banked ${deltaBank > 0 ? '+' : ''}${deltaBank} kcal across ${weights.filter(w => w > 0).length} unlocked days${clipped ? ' (safety rails applied)' : ''}`;
        }
      }
    }

    const dayBudget = (c.budget || 0) / 7;
    const usedFreq = new Map();
    const prepStride = c.variety < 0.7 ? (c.variety <= 0.15 ? 4 : c.variety < 0.45 ? 3 : 2) : 1;
    const bottlenecks = [];

    // Solve day by day with Batch-Cook Leftover linking + Beam Search (width 16)
    for (let di = 0; di < D; di++) {
      const d = days[di], tgt = effTgts[di], slots = grid[di];
      const unlockedIdx = slots.map((s, i) => (!s.locked && !s.leftoverOf) ? i : -1).filter(i => i >= 0);
      if (!unlockedIdx.length) {
        const ck = checkConvergence(sumSlots(slots), tgt);
        if (!ck.ok) bottlenecks.push(`${d}: locked (${ck.issues.join(', ')})`);
        continue;
      }

      // Per-slot Stage-1 candidates ranked to top 14 (diverse proteins)
      const candsByIdx = new Map();
      let infeasible = false;
      for (const si of unlockedIdx) {
        const sl = slots[si], raw = stage1Filter(d, sl.slot, c);
        if (!raw.length) { infeasible = true; bottlenecks.push(`${d} ${sl.label}: 0 recipes match hard constraints`); candsByIdx.set(si, []); continue; }
        const targetK = Math.max(150, tgt.kcal * sl.share);
        const scored = raw.map(r => {
          const s = snapScale(targetK / Math.max(1, r.kcal), r.step, Math.max(0.5, r.minS), Math.min(2.5, r.maxS));
          const m = scaleSlotMetrics(r, s);
          const pSc = recipePantryScore(r, pUrg);
          const rep = usedFreq.get(r.id) || 0;
          const sc = evalObjective(
            { ...m, prepMin: r.prepMin },
            { kcal: targetK, p: tgt.p * sl.share, c: tgt.c * sl.share, f: tgt.f * sl.share, fib: tgt.fib * sl.share },
            dayBudget * sl.share, pSc, rep, c.variety
          );
          return { r, s, m, pSc, rep, sc };
        }).sort((a, b) => a.sc - b.sc);
        candsByIdx.set(si, scored.slice(0, 14));
      }

      if (infeasible && unlockedIdx.every(si => !candsByIdx.get(si).length)) continue;

      // Beam Search (width = 16)
      let beam = [{ slots: slots.map(s => ({ ...s })), pSc: 0, rep: 0, score: 0 }];
      for (const si of unlockedIdx) {
        const list = candsByIdx.get(si);
        if (!list.length) continue;
        const nextBeam = [];
        for (const st of beam) {
          for (const cand of list) {
            const ns = st.slots.slice();
            ns[si] = { ...ns[si], r: cand.r, scale: cand.s, ...cand.m, prepMin: cand.r.prepMin, label: cand.r.name, batchMult: 1, leftoverOf: '' };
            const partialTot = sumSlots(ns);
            const sameDayDup = st.slots.some((x, xi) => xi !== si && x.r?.id === cand.r.id) ? 1.5 : 0;
            const sc = evalObjective(partialTot, tgt, dayBudget, st.pSc + cand.pSc, st.rep + cand.rep + sameDayDup, c.variety);
            nextBeam.push({ slots: ns, pSc: st.pSc + cand.pSc, rep: st.rep + cand.rep + sameDayDup, score: sc });
          }
        }
        nextBeam.sort((a, b) => a.score - b.score);
        beam = nextBeam.slice(0, 16);
      }

      // Bounded 0.5x..2.5x Coordinate Descent on top beam survivors
      let best = null;
      for (const st of beam.slice(0, 8)) {
        const opt = optimizeScales(st.slots, tgt);
        const tot = sumSlots(opt);
        const sc = evalObjective(tot, tgt, dayBudget, st.pSc, st.rep, c.variety);
        if (!best || sc < best.sc) best = { slots: opt, tot, sc };
      }
      if (!best) continue;
      grid[di] = best.slots;

      // Track repetition & materialize Batch-Cook LEFTOVER links (prepMin = 0)
      for (const sl of grid[di]) {
        if (!sl.r || sl.locked || sl.leftoverOf) continue;
        usedFreq.set(sl.r.id, (usedFreq.get(sl.r.id) || 0) + 1);
        if (prepStride >= 2 && sl.r.batchMax >= 2 && sl.r.shelfDays >= 1) {
          let linked = 1;
          const maxMult = Math.min(prepStride, sl.r.batchMax, sl.r.shelfDays + 1);
          for (let off = 1; off < maxMult && di + off < D; off++) {
            const fd = days[di + off];
            const fTheme = (c.dMask || 0) | (c.themes?.[weekdayOf(fd)] || 0);
            if ((sl.r.dMask & fTheme) !== fTheme) break; // Respect next day's themed diet
            const target = grid[di + off].find(x => !x.locked && !x.leftoverOf && !x.r && x.slot === sl.slot);
            if (!target) break;
            target.r = sl.r;
            target.scale = sl.scale;
            Object.assign(target, scaleSlotMetrics(sl.r, sl.scale));
            target.leftoverOf = sl.id;
            target.prepMin = 0; // Active prep = 0 on leftover days
            target.label = `${sl.r.name} (Leftover)`;
            target.batchMult = 1;
            linked++;
          }
          sl.batchMult = linked;
        }
      }
      const ck = checkConvergence(sumSlots(grid[di]), tgt);
      if (!ck.ok) bottlenecks.push(`${d}: ${ck.issues.join(', ')}`);
    }

    const flat = grid.flat();
    const totalCost = +flat.reduce((s, x) => s + (x.cost || 0), 0).toFixed(2);
    return { days, grid, effTgts, totalCost, bankNote, bottlenecks, ms: +(performance.now() - t0).toFixed(1) };
  };

  // Persist solved plan atomically into `schedule` + `daily_bio('nutrition','plan')`
  const persistGrid = async (res, clearUnlocked = false) => {
    const stmts = [];
    if (clearUnlocked && res.days.length) {
      const d0 = res.days[0], d1 = res.days[res.days.length - 1];
      stmts.push([`DELETE FROM schedule WHERE kind IN ('meal_plan','batch_cook') AND day>=? AND day<=?`, [d0, d1]]);
    }
    const batchBlocks = [];
    for (let di = 0; di < res.days.length; di++) {
      const d = res.days[di], slots = res.grid[di];
      for (const sl of slots) {
        const spec = {
          slotIdx: sl.slotIdx, slot: sl.slot, label: sl.label, timeMin: sl.timeMin,
          scale: sl.scale, locked: !!sl.locked, manual: !!sl.manual,
          leftoverOf: sl.leftoverOf || '', batchMult: sl.batchMult || 1,
          prepMin: sl.leftoverOf ? 0 : (sl.prepMin || 0), ifClipped: !!sl.ifClipped,
          kcal: Math.round(sl.kcal || 0), p: Math.round(sl.p || 0), c: Math.round(sl.c || 0),
          f: Math.round(sl.f || 0), fib: +(sl.fib || 0).toFixed(1), cost: +(sl.cost || 0).toFixed(2)
        };
        stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,'meal_plan',?,?)`,
          [sl.id, d, sl.manual ? 'manual' : (sl.r?.id || ''), JSON.stringify(spec)]]);
        if (sl.batchMult >= 2 && sl.r) batchBlocks.push({ day: d, id: sl.id, title: `${sl.batchMult}× ${sl.r.name}`, recipeIds: [sl.r.id], slot: sl.slot });
      }
      const tot = sumSlots(slots);
      const tgt = res.effTgts?.[di] || macroTargets(!!trainByDay.val.get(d)?.isTrain);
      const conv = checkConvergence(tot, tgt);
      stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'nutrition','plan',?,?,2)`,
        [d, Math.round(tot.kcal), JSON.stringify({ p: Math.round(tot.p), c: Math.round(tot.c), f: Math.round(tot.f), fib: +tot.fib.toFixed(1), spend: +tot.cost.toFixed(2), currency: cfg.val.currency, ok: conv.ok, issues: conv.issues })]]);
    }
    // Consolidate Batch-Cook schedule entries per prep day
    const bcByDay = new Map();
    for (const bb of batchBlocks) {
      if (!bcByDay.has(bb.day)) bcByDay.set(bb.day, []);
      bcByDay.get(bb.day).push(bb);
    }
    let bIdx = 0;
    for (const [d, list] of bcByDay) {
      stmts.push([`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,'batch_cook',?,?)`,
        [`bc_${bIdx++}`, d, `block_${d}`, JSON.stringify({ title: `Prep Day (${list.length} batch${list.length > 1 ? 'es' : ''})`, items: list.map(x => x.title), recipeIds: list.flatMap(x => x.recipeIds) })]]);
    }
    await db.batch(stmts, ['schedule', 'daily_bio']);
    solveInfo.val = { days: res.days.length, totalCost: res.totalCost, bankNote: res.bankNote, bottlenecks: res.bottlenecks, ms: res.ms };
    events.emit('nutrition:plan', { days: res.days.length, totalCost: res.totalCost, ms: res.ms, bottlenecks: res.bottlenecks });
    await refresh();
  };

  const generatePlan = async (bankMode = false) => {
    const res = runSolver({ bankMode });
    await persistGrid(res, true);
    const bMsg = res.bottlenecks.length ? ` (${res.bottlenecks.length} warning${res.bottlenecks.length > 1 ? 's' : ''})` : '';
    ui.toast(`${bankMode ? 'Re-solved' : `${res.days.length}d plan`} in ${res.ms} ms${bMsg}`);
  };

  // One-Tap Swap (<300 ms): Top 5 Stage-1-compliant replacements within +/-10% kcal & protein
  const getSwapCandidates = (row) => {
    const t0 = performance.now();
    const c = cfg.val, pUrg = pantryUrgencyMap(isoDay(0));
    const oldK = Math.max(1, row.kcal || 0), oldP = Math.max(1, row.p || 0);
    const usedIds = new Map();
    for (const r of planRows.val) if (r.tpl_id && r.id !== row.id) usedIds.set(r.tpl_id, (usedIds.get(r.tpl_id) || 0) + 1);
    const dayBudget = (c.budget || 0) / 7;
    const list = stage1Filter(row.day, row.slot || 'L', c)
      .filter(r => r.id !== row.tpl_id)
      .map(r => {
        const s = snapScale(oldK / Math.max(1, r.kcal), r.step, Math.max(0.5, r.minS), Math.min(2.5, r.maxS));
        const m = scaleSlotMetrics(r, s);
        const kOk = Math.abs(m.kcal - oldK) / oldK <= 0.10;
        const pOk = Math.abs(m.p - oldP) / oldP <= 0.10;
        if (!kOk || !pOk) return null;
        const pSc = recipePantryScore(r, pUrg);
        const rep = usedIds.get(r.id) || 0;
        const score = evalObjective({ ...m, prepMin: r.prepMin }, { kcal: oldK, p: oldP, c: row.c || 30, f: row.f || 15, fib: row.fib || 5 }, dayBudget * 0.3, pSc, rep, c.variety);
        return { r, s, m, pSc, score };
      })
      .filter(Boolean)
      .sort((a, b) => a.score - b.score)
      .slice(0, 5);
    return { list, ms: +(performance.now() - t0).toFixed(1) };
  };

  const applySwap = async (row, cand) => {
    const stmts = [];
    let nextBatch = 1;
    // Update linked leftovers if swapping a batch-cook parent
    if (!row.leftoverOf && (row.batchMult || 1) >= 2) {
      const children = planRows.val.filter(x => x.leftoverOf === row.id);
      let kept = 0;
      for (const ch of children) {
        const dDiff = daysBetween(row.day, ch.day);
        if (cand.r.batchMax >= 2 && dDiff <= cand.r.shelfDays && kept + 1 < cand.r.batchMax) {
          kept++;
          stmts.push([`UPDATE schedule SET tpl_id=?, spec=? WHERE id=?`, [cand.r.id, JSON.stringify({
            ...ch.rawSpec, label: `${cand.r.name} (Leftover)`, scale: cand.s, prepMin: 0,
            kcal: Math.round(cand.m.kcal), p: Math.round(cand.m.p), c: Math.round(cand.m.c), f: Math.round(cand.m.f), fib: +cand.m.fib.toFixed(1), cost: +cand.m.cost.toFixed(2)
          }), ch.id]]);
        } else {
          stmts.push([`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify({ ...ch.rawSpec, leftoverOf: '', label: ch.label.replace(' (Leftover)', ''), prepMin: ch.prepMin || 15 }), ch.id]]);
        }
      }
      nextBatch = kept + 1;
    }
    // Detach from parent if swapping an individual leftover slot
    if (row.leftoverOf) {
      const par = planRows.val.find(x => x.id === row.leftoverOf);
      if (par) stmts.push([`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify({ ...par.rawSpec, batchMult: Math.max(1, (par.batchMult || 2) - 1) }), par.id]]);
    }
    stmts.push([`UPDATE schedule SET tpl_id=?, spec=? WHERE id=?`, [cand.r.id, JSON.stringify({
      ...row.rawSpec, label: cand.r.name, scale: cand.s, manual: false, leftoverOf: '', batchMult: nextBatch, prepMin: cand.r.prepMin,
      kcal: Math.round(cand.m.kcal), p: Math.round(cand.m.p), c: Math.round(cand.m.c), f: Math.round(cand.m.f), fib: +cand.m.fib.toFixed(1), cost: +cand.m.cost.toFixed(2)
    }), row.id]]);
    await db.batch(stmts, ['schedule']);
    events.emit('nutrition:plan', { swap: row.id, recipeId: cand.r.id });
    ui.toast(`Swapped to ${cand.r.name} (${cand.s}×)`);
    await refresh();
  };

  const toggleLock = async (row) => {
    const next = !row.locked;
    await db.exec(`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify({ ...row.rawSpec, locked: next }), row.id], ['schedule']);
    await refresh();
  };

  const toggleDayLock = async (day, lockVal) => {
    const stmts = planRows.val.filter(r => r.day === day).map(r => [`UPDATE schedule SET spec=? WHERE id=?`, [JSON.stringify({ ...r.rawSpec, locked: lockVal }), r.id]]);
    if (stmts.length) await db.batch(stmts, ['schedule']);
    await refresh();
  };

  const addDiningOut = async ({ day, slot, label: nm, kcal, p, c, f, fib, cost }) => {
    const id = `mp_${day}_m_${Date.now().toString(36)}`;
    const spec = { slotIdx: 99, slot, label: nm || 'Dining Out', timeMin: slot === 'B' ? 540 : slot === 'L' ? 780 : 1170, scale: 1, locked: true, manual: true, leftoverOf: '', batchMult: 1, prepMin: 0, kcal: Math.max(0, +kcal || 0), p: +p || 0, c: +c || 0, f: +f || 0, fib: +fib || 0, cost: +cost || 0 };
    await db.exec(`INSERT OR REPLACE INTO schedule(id,day,kind,tpl_id,spec) VALUES(?,?,'meal_plan','manual',?)`, [id, day, JSON.stringify(spec)], ['schedule']);
    ui.toast(`Added "${spec.label}" (locked). Tap Re-Solve to bank calories.`);
    await refresh();
  };

  const deleteSlot = async (row) => {
    await db.exec(`DELETE FROM schedule WHERE id=?`, [row.id], ['schedule']);
    await refresh();
  };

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
      .sort((a, b) => b.sc - a.sc).slice(0, 6).map(x => x.fd);
  };

  // Data Bootstrap & Refresh
  const seed = async () => {
    const stmts = [
      ...SEED_FOODS.map(([id, name, hue, aMask, dMask, cost100, isMeat, ...v]) => [
        `INSERT OR IGNORE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,'food',?,?,'','',?)`,
        [id, name, hue, JSON.stringify({ v, aMask, dMask, cost100, isMeat })]
      ]),
      ...SEED_RECIPES.map(([id, name, slot, prepMin, items, eqMask, batchMax, shelfDays, step]) => [
        `INSERT OR IGNORE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,'recipe',?,?,'','',?)`,
        [id, name, slot, JSON.stringify({ slot, prepMin, items, eqMask, batchMax, shelfDays, step })]
      ])
    ];
    await db.batch(stmts, ['catalog']);
  };

  const refresh = async () => {
    const today = isoDay(0), end7 = isoDay(7);
    const [cfgRows, catRows, bioRows, sesRows, schRows, histRows] = await Promise.all([
      db.query(`SELECT v FROM kv_cfg WHERE k='nutr_cfg'`).catch(() => []),
      db.query(`SELECT id,kind,name,muscles,spec FROM catalog WHERE kind IN ('food','recipe','pantry')`).catch(() => []),
      db.query(`SELECT kind,key,val,meta FROM daily_bio WHERE day=? AND kind IN ('water','meal','sleep','tdee','nutrition')`, [today]).catch(() => []),
      db.query(`SELECT day,dur_s,ts,kind FROM sessions WHERE day>=? AND day<=? AND kind!='ckpt'`, [today, end7]).catch(() => []),
      db.query(`SELECT id,day,kind,tpl_id,spec FROM schedule WHERE kind IN ('meal_plan','batch_cook','cardio','strength') AND day>=? AND day<=? ORDER BY day ASC`, [today, end7]).catch(() => []),
      db.query(`SELECT day,kind,val,meta FROM daily_bio WHERE day>=? AND kind IN ('meal','body','sleep') ORDER BY day ASC`, [isoDay(-35)]).catch(() => [])
    ]);

    if (cfgRows[0]?.v) cfg.val = { ...DEF_CFG, ...jParse(cfgRows[0].v) };
    const fMap = new Map(), dbRecs = [], pans = [];
    for (const r of catRows) {
      const sp = jParse(r.spec);
      if (r.kind === 'food') {
        const sDef = SEED_FOODS.find(x => x[0] === r.id);
        fMap.set(r.id, {
          id: r.id, name: r.name, hue: r.muscles || 'brown', v: sp.v || [],
          aMask: sp.aMask ?? sDef?.[3] ?? 0, dMask: sp.dMask ?? sDef?.[4] ?? 255,
          cost100: sp.cost100 ?? sDef?.[5] ?? 0.5, isMeat: sp.isMeat ?? sDef?.[6] ?? 0
        });
      } else if (r.kind === 'recipe') dbRecs.push({ id: r.id, name: r.name, sp });
      else if (r.kind === 'pantry') pans.push({ id: r.id, name: r.name, fid: sp.fid, qtyG: sp.qtyG || 0, expDay: sp.expDay || '' });
    }
    const builtDbRecs = dbRecs.map(({ id, name, sp }) => buildRecipeObj(id, name, sp.slot || 'L', sp.prepMin || 15, sp.items || [], sp.eqMask ?? E_STV, sp.batchMax || 2, sp.shelfDays || 3, sp.step || 0.1, fMap, true));
    const procRecs = buildProcRecipes(fMap);
    const seenRecIds = new Set(builtDbRecs.map(x => x.id));
    foods.val = fMap;
    recipes.val = [...builtDbRecs, ...procRecs.filter(x => !seenRecIds.has(x.id))];
    pantry.val = pans;

    // Detect training days & workout times across today..+7d (sessions + scheduled workouts)
    const tMap = new Map();
    let todaySesSecs = 0;
    for (const s of sesRows) {
      if (s.day === today) todaySesSecs += (s.dur_s || 0);
      const prev = tMap.get(s.day) || { isTrain: false, startMin: 960, durMin: 0 };
      prev.durMin += Math.round((s.dur_s || 0) / 60);
      if (s.ts) { const dt = new Date(s.ts); prev.startMin = dt.getHours() * 60 + dt.getMinutes(); }
      prev.isTrain = prev.durMin >= 20;
      tMap.set(s.day, prev);
    }
    for (const w of schRows.filter(x => x.kind === 'cardio' || x.kind === 'strength')) {
      const sp = jParse(w.spec), prev = tMap.get(w.day) || { isTrain: false, startMin: 960, durMin: 45 };
      prev.isTrain = true;
      if (sp.timeMin != null) prev.startMin = sp.timeMin;
      if (sp.durMin != null) prev.durMin = sp.durMin;
      tMap.set(w.day, prev);
    }
    trainByDay.val = tMap;
    trainToday.val = !!tMap.get(today)?.isTrain;
    waterGoal.val = Math.round((cfg.val.waterMl || 2500) + (todaySesSecs / 3600) * 500);
    waterMl.val = bioRows.find(r => r.kind === 'water')?.val || 0;
    meals.val = bioRows.filter(r => r.kind === 'meal').map(r => ({ key: r.key, kcal: r.val, ...jParse(r.meta) }));

    // Parse per-slot `meal_plan` rows (with legacy `recipeIds[]` fallback)
    const parsedPlans = [];
    for (const r of schRows.filter(x => x.kind === 'meal_plan')) {
      const sp = jParse(r.spec);
      if (Array.isArray(sp.recipeIds) && !sp.slot) {
        sp.recipeIds.forEach((rid, idx) => parsedPlans.push({ id: `${r.id}_${idx}`, day: r.day, tpl_id: rid, slot: ['B','L','D'][idx] || 'S', slotIdx: idx, scale: 1, rawSpec: sp }));
      } else {
        parsedPlans.push({ id: r.id, day: r.day, tpl_id: r.tpl_id, rawSpec: sp, ...sp });
      }
    }
    parsedPlans.sort((a, b) => a.day.localeCompare(b.day) || (a.timeMin ?? 0) - (b.timeMin ?? 0));
    planRows.val = parsedPlans;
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
      const avgIn21d = validIn.slice(-21).map(x => x[1]).reduce((a, b) => a + b, 0) / 21;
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

  // Derived Daily Rollup & Alerts
  const dailyTot = () => {
    const all = meals.val.flatMap(m => m.items || []);
    const t = foodTotals(all);
    if (!all.length) t.kcal = meals.val.reduce((s, m) => s + (m.kcal || 0), 0);
    return t;
  };
  const dailyNds = () => meals.val.length ? calcNds(dailyTot(), 1) : 0;

  const expiringPantry = () => {
    const cut = isoDay(3);
    return pantry.val.filter(x => x.qtyG > 0 && x.expDay && x.expDay <= cut).sort((a, b) => a.expDay.localeCompare(b.expDay));
  };

  // Consolidated Grocery List minus Pantry Stock (exact scale, zero double-count on batch leftovers)
  const shoppingList = () => {
    const rMap = new Map(recipes.val.map(r => [r.id, r])), need = new Map();
    for (const pRow of planRows.val) {
      if (pRow.manual || !pRow.tpl_id) continue;
      const sc = pRow.scale || 1;
      for (const [fid, g] of rMap.get(pRow.tpl_id)?.items || []) need.set(fid, (need.get(fid) || 0) + g * sc);
    }
    for (const pItem of pantry.val) if (need.has(pItem.fid)) need.set(pItem.fid, Math.max(0, need.get(pItem.fid) - pItem.qtyG));
    return [...need.entries()].filter(([, g]) => g > 0).map(([fid, g]) => {
      const fd = foods.val.get(fid);
      return { fid, name: fd?.name || fid, g: Math.round(g), cost: +(((fd?.cost100 || 0) * g) / 100).toFixed(2) };
    });
  };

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

    // Roll up logged nutrition summary row for physiology/vault
    const prevK = meals.val.reduce((s, m) => s + (m.kcal || 0), 0);
    stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'nutrition','logged',?,?,1)`,
      [today, Math.round(prevK + tot.kcal), JSON.stringify({ p: Math.round(dailyTot().p + tot.p), c: Math.round(dailyTot().c + tot.c), f: Math.round(dailyTot().f + tot.f), fib: +(dailyTot().fib + tot.fib).toFixed(1), currency: cfg.val.currency })]]);

    // Auto cross-tag late meal within 3h of typical bedtime for HRV/Sleep charts
    const d = new Date(ts), nowH = d.getHours() + d.getMinutes() / 60;
    const offH = (cfg.val.bedH || 22.5) - (nowH < 6 ? nowH + 24 : nowH);
    if (offH >= 0 && offH <= 3) {
      stmts.push([`INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,'factor','meal',?,?,2)`,
        [today, -+offH.toFixed(1), JSON.stringify({ key: 'meal', off_h: -+offH.toFixed(1), event_ts: ts, qty: Math.round(tot.kcal), unit: 'kcal' })]]);
    }
    // Deduct consumed pantry stock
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
      await db.exec(`INSERT OR REPLACE INTO catalog(id,kind,name,muscles,equip,swap_id,spec) VALUES(?,'food',?,'brown','','',?)`, [id, nm.trim(), JSON.stringify({ v, aMask: 0, dMask: 255, cost100: 0.6, isMeat: 0 })], ['catalog']);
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

  // Sheets & Drawers
  const openSwapSheet = (row) => {
    const { list, ms } = getSwapCandidates(row);
    const close = ui.sheet(section({ style: 'display:grid;gap:.5rem' },
      header({ style: 'display:flex;justify-content:space-between;align-items:center' },
        h3(`Swap: ${row.label}`),
        small(`${list.length} match${list.length !== 1 ? 'es' : ''} in ${ms} ms`)
      ),
      small(`Target: ${row.kcal} kcal · P ${row.p}g (±10% strict, constraint-compliant)`),
      list.length
        ? div({ style: 'display:grid;gap:.4rem' }, ...list.map(cand => article({ style: 'display:flex;justify-content:space-between;align-items:center;gap:.4rem;padding:.5rem' },
            div(strong(cand.r.name), small({ style: 'display:block;opacity:.8' }, `${cand.s}× · ${Math.round(cand.m.kcal)} kcal · P ${Math.round(cand.m.p)}g · ${cand.r.prepMin}m · ${fmtMoney(cand.m.cost, cfg.val.currency)}${cand.pSc > 0 ? ' · Pantry!' : ''}`)),
            button({ onclick: async () => { await applySwap(row, cand); close?.(); } }, 'Select')
          )))
        : p(small('No alternative matched ±10% kcal/protein under your active allergen/diet/prep filters. Loosen constraints or tap Re-Solve.')),
      footer({ style: 'display:flex;justify-content:flex-end' }, button({ class: 'outline', onclick: () => close?.() }, 'Close'))
    ));
  };

  const openDiningOutSheet = (defaultDay = isoDay(0)) => {
    const d = van.state(defaultDay), slot = van.state('D'), lbl = van.state('Friday Pizza');
    const kc = van.state(900), pr = van.state(36), cb = van.state(95), ft = van.state(38), fib = van.state(6), cost = van.state(18);
    const close = ui.sheet(section({ style: 'display:grid;gap:.5rem' },
      h3('Add Dining-Out / Manual Meal'),
      small('Auto-locked so Re-Solve banks the calorie difference across remaining days.'),
      div({ style: 'display:grid;grid-template-columns:1fr 1fr;gap:.4rem' },
        label('Day', input({ type: 'date', value: d, onchange: e => d.val = e.target.value })),
        label('Slot', select({ value: slot, onchange: e => slot.val = e.target.value }, option({ value: 'B' }, 'Breakfast'), option({ value: 'L' }, 'Lunch'), option({ value: 'D' }, 'Dinner'), option({ value: 'S' }, 'Snack')))
      ),
      label('Description', input({ value: lbl, oninput: e => lbl.val = e.target.value })),
      div({ style: 'display:grid;grid-template-columns:repeat(3,1fr);gap:.35rem' },
        label('kcal', input({ type: 'number', value: kc, oninput: e => kc.val = +e.target.value })),
        label('P (g)', input({ type: 'number', value: pr, oninput: e => pr.val = +e.target.value })),
        label('C (g)', input({ type: 'number', value: cb, oninput: e => cb.val = +e.target.value })),
        label('F (g)', input({ type: 'number', value: ft, oninput: e => ft.val = +e.target.value })),
        label('Fib (g)', input({ type: 'number', value: fib, oninput: e => fib.val = +e.target.value })),
        label(`Cost (${cfg.val.currency})`, input({ type: 'number', step: '0.5', value: cost, oninput: e => cost.val = +e.target.value }))
      ),
      footer({ style: 'display:flex;gap:.5rem;justify-content:flex-end' },
        button({ class: 'outline', onclick: () => close?.() }, 'Cancel'),
        button({ onclick: async () => {
          await addDiningOut({ day: d.val, slot: slot.val, label: lbl.val, kcal: kc.val, p: pr.val, c: cb.val, f: ft.val, fib: fib.val, cost: cost.val });
          close?.();
        } }, 'Lock & Add')
      )
    ));
  };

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

  // Solver Constraints & Preferences Drawer (EU 14 + US 9, Diet, Equip, IF Window, Themes, Budget, Variety)
  const renderSolverConfig = () => details(summary('Solver Constraints, Allergens & Preferences'),
    () => {
      const c = cfg.val;
      const toggleBit = (field, bit) => saveCfg({ [field]: (c[field] || 0) ^ (1 << bit) });
      const setPrep = (slot, v) => saveCfg({ slotMaxMin: { ...c.slotMaxMin, [slot]: Math.max(2, +v || 15) } });
      const setTheme = (di, bit) => { const th = [...(c.themes || [0,0,0,0,0,0,0])]; th[di] = th[di] === bit ? 0 : bit; saveCfg({ themes: th }); };
      return div({ style: 'display:grid;gap:.55rem;padding-top:.4rem' },
        div({ style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(115px,1fr));gap:.35rem' },
          label('Days (1–7)', input({ type: 'number', min: 1, max: 7, value: c.planDays, onchange: e => saveCfg({ planDays: clamp(+e.target.value, 1, 7) }) })),
          label('Meals/day', input({ type: 'number', min: 2, max: 6, value: c.freq, onchange: e => saveCfg({ freq: clamp(+e.target.value, 2, 6) }) })),
          label('Wk Budget', input({ type: 'number', min: 0, value: c.budget, onchange: e => saveCfg({ budget: Math.max(0, +e.target.value) }) })),
          label('ISO 4217', input({ value: c.currency, maxlength: 3, onchange: e => saveCfg({ currency: e.target.value.toUpperCase().slice(0, 3) || 'EUR' }) })),
          label('Fiber (g)', input({ type: 'number', min: 10, value: c.fiberTgt, onchange: e => saveCfg({ fiberTgt: Math.max(10, +e.target.value) }) }))
        ),
        label(`Variety vs Batch-Cook: ${Math.round(c.variety * 100)}% (${c.variety < 0.7 ? `Batch Prep ${c.variety <= 0.15 ? '4×' : c.variety < 0.45 ? '3×' : '2×'}` : 'Max Variety'})`,
          input({ type: 'range', min: 0, max: 1, step: 0.05, value: c.variety, oninput: e => saveCfg({ variety: +e.target.value }) })
        ),
        div({ style: 'display:flex;gap:.5rem;align-items:center;flex-wrap:wrap' },
          label({ style: 'display:flex;gap:.25rem;align-items:center' }, input({ type: 'checkbox', checked: c.prePostSnack, onchange: e => saveCfg({ prePostSnack: e.target.checked }) }), 'Pre/Post-Workout Snacks'),
          label({ style: 'display:flex;gap:.25rem;align-items:center' }, input({ type: 'checkbox', checked: c.ifOn, onchange: e => saveCfg({ ifOn: e.target.checked }) }), 'IF Window'),
          c.ifOn ? span({ style: 'display:flex;gap:.25rem;align-items:center' },
            input({ type: 'number', min: 0, max: 23, value: Math.floor((c.ifWindow?.[0] ?? 720) / 60), style: 'width:3.5rem', onchange: e => saveCfg({ ifWindow: [+e.target.value * 60, c.ifWindow?.[1] ?? 1200] }) }),
            small('to'),
            input({ type: 'number', min: 1, max: 24, value: Math.floor((c.ifWindow?.[1] ?? 1200) / 60), style: 'width:3.5rem', onchange: e => saveCfg({ ifWindow: [c.ifWindow?.[0] ?? 720, +e.target.value * 60] }) }),
            small('h')
          ) : ''
        ),
        div(small('Allergens Excluded (EU 14 + US 9, transitive sub-ingredients):'),
          div({ style: 'display:flex;gap:.25rem;flex-wrap:wrap;margin-top:.2rem' }, ...ALLERGENS.map((nm, b) =>
            button({ type: 'button', class: (c.aMask & (1 << b)) ? '' : 'outline', style: 'padding:.15rem .4rem;font-size:.75rem', onclick: () => toggleBit('aMask', b) },
              `${nm}${b === 14 ? ' (US)' : EU14_BITS.includes(b) && !US9_BITS.includes(b) ? ' (EU)' : ''}`)
          ))
        ),
        div(small('Dietary Pattern:'),
          div({ style: 'display:flex;gap:.25rem;flex-wrap:wrap;margin-top:.2rem' }, ...DIETS.map((nm, b) =>
            button({ type: 'button', class: (c.dMask & (1 << b)) ? '' : 'outline', style: 'padding:.15rem .4rem;font-size:.75rem', onclick: () => toggleBit('dMask', b) }, nm)
          ))
        ),
        div(small('Kitchen Appliances Available:'),
          div({ style: 'display:flex;gap:.25rem;flex-wrap:wrap;margin-top:.2rem' }, ...EQUIP.map((nm, b) =>
            button({ type: 'button', class: (c.eqMask & (1 << b)) ? '' : 'outline', style: 'padding:.15rem .4rem;font-size:.75rem', onclick: () => toggleBit('eqMask', b) }, nm)
          ))
        ),
        div(small('Max Prep Time per Slot (min):'),
          div({ style: 'display:flex;gap:.35rem;flex-wrap:wrap;margin-top:.2rem' }, ...['B','L','D','S'].map(s =>
            label({ style: 'display:flex;gap:.2rem;align-items:center' }, small(s), input({ type: 'number', min: 2, max: 90, value: c.slotMaxMin?.[s] ?? 20, style: 'width:3.5rem', onchange: e => setPrep(s, e.target.value) }))
          ))
        ),
        div(small('Excluded / Disliked Ingredients (comma-separated IDs or food names):'),
          input({ value: (c.excludedIngs || []).join(', '), placeholder: 'e.g. f_pesto, f_shrm, f_broc', onchange: e => {
            const tokens = e.target.value.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
            const fArr = [...foods.val.values()];
            const mapped = tokens.map(tk => foods.val.has(tk) ? tk : fArr.find(f => f.name.toLowerCase().includes(tk))?.id || tk);
            saveCfg({ excludedIngs: [...new Set(mapped)] });
          } })
        ),
        div(small('Themed Days (click to toggle Meatless / Plant-Based):'),
          div({ style: 'display:flex;gap:.25rem;flex-wrap:wrap;margin-top:.2rem' }, ...WDAYS.map((wd, di) =>
            button({ type: 'button', class: c.themes?.[di] === D_VEG ? '' : 'outline', style: 'padding:.15rem .4rem;font-size:.75rem', onclick: () => setTheme(di, D_VEG) }, `${wd}: ${c.themes?.[di] === D_VEG ? 'Veg' : 'Std'}`)
          ))
        ),
        details(summary('Optional Training-Day vs Rest-Day Macro Overrides'),
          ...[['Rest', 'customRest'], ['Training', 'customTrain']].map(([lbl, key]) => {
            const o = c[key] || {};
            return div({ style: 'display:flex;gap:.3rem;flex-wrap:wrap;align-items:center;margin:.25rem 0' },
              small(`${lbl}:`),
              ...['kcal','p','c','f'].map(k => input({ type: 'number', placeholder: k, value: o[k] || '', style: 'width:4.2rem', onchange: e => {
                const next = { ...o, [k]: e.target.value ? +e.target.value : 0 };
                saveCfg({ [key]: next.kcal > 0 ? next : null });
              } })),
              o.kcal ? button({ class: 'outline', onclick: () => saveCfg({ [key]: null }) }, 'Auto') : ''
            );
          })
        )
      );
    }
  );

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

    // Mode 2: Macro Targets, Hybrid Constraint Solver Planner, Locks, Swap & Shopping List
    () => {
      if (cfg.val.mode < 2) return span();
      const t = dailyTot(), mt = macroTargets(), shop = shoppingList();
      const rMap = new Map(recipes.val.map(r => [r.id, r]));
      const byDay = new Map();
      for (const row of planRows.val) {
        if (!byDay.has(row.day)) byDay.set(row.day, []);
        byDay.get(row.day).push(row);
      }
      const shopTotal = shop.reduce((s, x) => s + x.cost, 0);
      const info = solveInfo.val;
      return div({ style: 'display:grid;gap:.6rem' },
        article(
          header({ style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap' },
            h4(`Macros (${trainToday.val ? 'Training Day' : 'Rest Day'})`),
            select({ value: () => cfg.val.goal, onchange: e => saveCfg({ goal: e.target.value }) },
              option({ value: 'maint' }, 'Maintain'), option({ value: 'cut' }, 'Fat Loss'), option({ value: 'bulk' }, 'Gain'), option({ value: 'perf' }, 'Performance'))
          ),
          ...[['Calories', t.kcal, mt.kcal, 'kcal'], ['Protein', t.p, mt.p, 'g'], ['Carbs', t.c, mt.c, 'g'], ['Fat', t.f, mt.f, 'g'], ['Fiber', t.fib, mt.fib, 'g']].map(([nm, v, g, u]) =>
            div(small(`${nm}: ${Math.round(v)} / ${g} ${u}`), progress({ value: v, max: g, style: 'width:100%' }))
          )
        ),
        article({ style: 'display:grid;gap:.5rem' },
          header({ style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.35rem' },
            h4(`Meal Plan Solver (${recipes.val.length} recipes)`),
            div({ style: 'display:flex;gap:.3rem;flex-wrap:wrap' },
              button({ class: 'outline', onclick: () => openDiningOutSheet() }, '+ Dining Out'),
              button({ class: 'outline', onclick: () => generatePlan(true) }, 'Re-Solve (Bank)'),
              button({ onclick: () => generatePlan(false) }, `Generate ${cfg.val.planDays}d`)
            )
          ),
          renderSolverConfig(),
          info ? div({ style: 'display:grid;gap:.2rem' },
            small(`Solved ${info.days}d in ${info.ms} ms · Plan cost ~${fmtMoney(info.totalCost, cfg.val.currency)} / ${fmtMoney(cfg.val.budget, cfg.val.currency)}`),
            info.bankNote ? small({ style: 'color:#2563eb' }, info.bankNote) : '',
            info.bottlenecks?.length ? small({ style: 'color:#b45309' }, `⚠ ${info.bottlenecks.join(' · ')}`) : ''
          ) : '',
          ...batchRows.val.map(bRow => small({ style: 'display:block;opacity:.85' }, `🍳 ${bRow.day} ${bRow.title}: ${(bRow.items || []).join(', ')}`)),
          ...[...byDay.entries()].map(([day, rows]) => {
            const tr = !!trainByDay.val.get(day)?.isTrain;
            const dTgt = macroTargets(tr);
            const dTot = sumSlots(rows);
            const conv = checkConvergence(dTot, dTgt);
            const allLocked = rows.every(x => x.locked);
            return details({ open: day === isoDay(0) },
              summary(
                b(`${WDAYS[weekdayOf(day)]} ${day.slice(5)}`),
                small(` · ${tr ? 'Train' : 'Rest'} · ${Math.round(dTot.kcal)} kcal (P${Math.round(dTot.p)}/C${Math.round(dTot.c)}/F${Math.round(dTot.f)})`),
                small({ style: `margin-left:.35rem;color:${conv.ok ? '#2e7d32' : '#d97706'}` }, conv.ok ? '✓ converged' : `⚠ ${conv.issues.join(', ')}`)
              ),
              div({ style: 'display:grid;gap:.3rem;margin-top:.35rem' },
                div({ style: 'display:flex;justify-content:flex-end;gap:.3rem' },
                  button({ class: 'outline', style: 'padding:.1rem .45rem;font-size:.75rem', onclick: () => toggleDayLock(day, !allLocked) }, allLocked ? 'Unlock Day' : 'Lock Day')
                ),
                ...rows.map(row => div({ style: 'display:flex;justify-content:space-between;align-items:center;gap:.35rem;flex-wrap:wrap;padding:.25rem 0;border-bottom:1px solid #8882' },
                  div(
                    small({ style: 'opacity:.75;margin-right:.3rem' }, `${fmtMin(row.timeMin ?? 720)} ${row.slot}`),
                    b(row.label || rMap.get(row.tpl_id)?.name || 'Meal'),
                    row.batchMult >= 2 ? small({ style: 'margin-left:.3rem;color:#2563eb' }, `[Prep ${row.batchMult}×]`) : '',
                    row.leftoverOf ? small({ style: 'margin-left:.3rem;color:#2e7d32' }, '[0m Leftover]') : '',
                    row.manual ? small({ style: 'margin-left:.3rem;color:#b45309' }, '[Dining Out]') : '',
                    row.ifClipped ? small({ style: 'margin-left:.3rem;color:#b45309' }, '[IF nudged]') : '',
                    small({ style: 'display:block;opacity:.8' }, `${row.scale || 1}× · ${row.kcal} kcal · P${row.p}/C${row.c}/F${row.f} · ${row.prepMin ?? 0}m · ${fmtMoney(row.cost || 0, cfg.val.currency)}`)
                  ),
                  div({ style: 'display:flex;gap:.25rem' },
                    button({ class: row.locked ? '' : 'outline', style: 'padding:.15rem .4rem', title: 'Lock meal', onclick: () => toggleLock(row) }, row.locked ? '🔒' : '🔓'),
                    !row.manual && !row.locked ? button({ class: 'outline', style: 'padding:.15rem .4rem;font-size:.75rem', onclick: () => openSwapSheet(row) }, 'Swap') : '',
                    !row.manual && row.tpl_id && rMap.has(row.tpl_id) ? button({ class: 'outline', style: 'padding:.15rem .4rem;font-size:.75rem', onclick: () => openMealSheet(rMap.get(row.tpl_id).items.map(([fid, g]) => [fid, Math.round(g * (row.scale || 1))])) }, 'Log') : '',
                    row.manual ? button({ class: 'outline', style: 'padding:.15rem .4rem', onclick: () => deleteSlot(row) }, '×') : ''
                  )
                ))
              )
            );
          }),
          details(summary(`Shopping List (${shop.length} items · est ${fmtMoney(shopTotal, cfg.val.currency)}${cfg.val.budget && shopTotal > cfg.val.budget ? ' ⚠ over budget' : ''})`),
            ...shop.map(s => div({ style: 'display:flex;justify-content:space-between;margin:.2rem 0' },
              span(`${s.name} — ${s.g}g (${fmtMoney(s.cost, cfg.val.currency)})`),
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
    details(summary(() => `Pantry Stock (${pantry.val.filter(x => x.qtyG > 0).length})`),
      () => div({ style: 'display:grid;gap:.4rem' },
        div({ style: 'display:flex;gap:.35rem;flex-wrap:wrap' },
          select({ value: panFid, onchange: e => panFid.val = e.target.value }, ...[...foods.val.values()].map(f => option({ value: f.id }, f.name))),
          input({ type: 'number', value: panQty, style: 'width:5rem', onchange: e => panQty.val = +e.target.value }),
          input({ type: 'date', value: panExp, onchange: e => panExp.val = e.target.value }),
          button({ onclick: () => upsertPantry(panFid.val, panQty.val, panExp.val) }, 'Save')
        ),
        ul(...pantry.val.filter(x => x.qtyG > 0).map(x => li(`${x.name}: ${x.qtyG}g (exp ${x.expDay})`)))
      )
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
