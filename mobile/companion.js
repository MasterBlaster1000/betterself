/**
 * @fileoverview Zero-cloud Capacitor mobile companion bridge uniting encrypted local FastSQL SQLite,
 * Unified Cross-Platform Entitlements (StoreKit 2 / Play Billing + Ed25519 `pck1` grants), cryptographic RBAC,
 * localized storefront pricing, Zero-Hallucination Vision-Assisted Meal Capture, and native device plugins over Trystero WebRTC.
 *
 * - Operates as the physical mobile runtime boundary (`pocket-companion`), opening an encrypted local SQLite database
 *   (`pocket.db`) via `FastSQL`, bootstrapping/migrating the 6-table spine (including Flexible Scheduling columns
 *   `start_m`, `dur_m`, `prio` on `schedule` and `catalog(kind)` index), and hosting a password-protected Trystero peer
 *   room with a strict RBAC-enforced allowlist RPC dispatcher (`db`, `billing`, `rbac`, `haptics`, `geo`, `ble`, `health`,
 *   `notify`, `auth`, `vision`, `nutrition`, `scan`/`barcode`/`qr`).
 * - Unified Entitlement Engine & Tier-1 Pricing Localization (`billing.*`): Queries native StoreKit 2 / Google Play Billing
 *   catalogs for authoritative storefront currency, localized `displayPrice`, intro/trial eligibility, and regional external-link
 *   compliance flags (EU DMA / storefront policy, with deterministic 12-currency `Intl` + PPP offline fallback); executes native
 *   purchases/restores (with live-workout interruption immunity for soft triggers); verifies offline `Ed25519` (`pck1.*`) Web MoR
 *   license grants (`pocket://grant` deep-link + RPC import); enforces 14-day offline grace windows and ethical non-destructive
 *   downgrades while syncing `vault_items(kind='grant')` across paired Trystero peers.
 * - Cryptographic RBAC (`rbac.*` + SQL/RPC boundary guard): Verifies vendor (`pck1.*`) and zero-server owner-minted (`pckr1.*`)
 *   capability tokens (`owner`, `coach`, `clinician_ro`, `admin`, `member`, `guest`) against `vault_items(kind='role')` revocation
 *   tombstones. Keeps `clinician_ro` 30–90d medical sharing free while gating `coach`/`admin` delegation minting on `role:mint`;
 *   enforces read-only queries for `clinician_ro`, restricts `coach` writes strictly to `catalog`/`schedule`, and isolates
 *   `vault_items` (`photo`/`meal_photo`/`grant`), `kv_cfg('pin_hash')`, `kv_cfg('rbac_priv')`, and `nutri_cfg` endpoint secrets
 *   from non-owner peers.
 * - Human-in-the-Loop Vision-Assisted Meal Capture (`vision.*`, `nutrition.*`): Enforces Zero-Hallucination Nutrition Math at the
 *   native mobile boundary. `vision.proposeMeal` captures/accepts ephemeral frames (zero-retention by default, `saveToGallery: false`),
 *   runs opt-in on-device vision (`MealVision`/`FoodVision`/`Vision`) or explicit HTTPS zero-retention endpoint, and strips every
 *   nutrition/kcal/macro key down to `{ label, grams, volMl, conf, bbox? }`. `nutrition.*` resolves items and barcodes strictly
 *   against verified canonical USDA FDC / EFSA rows (`fdc:*` / `efsa:*`) in `catalog(kind='food')`, computes kcal/macros/allergens
 *   deterministically (`per100g * g / 100`), requires `confirmed === true` before committing `daily_bio(kind='meal')`, and
 *   auto-cross-tags late meals (>500 kcal within 3h before circular-mean bedtime) in `daily_bio(kind='factor')`.
 * - Hardware & Smart Notifications: Haptics, `BackgroundGeolocation` + fallback `Geolocation`, optional native Capacitor BLE
 *   (`0x180d`/`0x2a37` HR + R-R + `0x180f` battery) bridge, single-pass 30–60d HealthKit/Health Connect/WearOS/Garmin/Pedometer
 *   backfill preserving strict `rmssd` vs HealthKit `sdnn` isolation, biometric Keychain unlock, WebAuthn Level 3 passkeys,
 *   Apple/Google SSO, barcode/QR scan, and Multi-Channel Smart Notifications (exact wake-window alarms, DND checks, Live Activity,
 *   and Adaptive JITAI interactive actions with offline `daily_bio` telemetry persistence).
 */
export default async function init(cfg = {}) {
  const P = Capacitor.Plugins, N = P.LocalNotifications, B = P.BackgroundGeolocation, BL = P.BluetoothLe;
  const IAP = P.NativePurchases || P.InAppPurchase2 || P.Purchases || P.Billing || P.StoreKit2 || P.PlayBilling;
  const VIS = P.MealVision || P.FoodVision || P.Vision, CAM = P.Camera;
  const c = { ...JSON.parse(localStorage.pk_pair || '{}'), ...cfg };
  const d = await FastSQL.open({ name: 'pocket.db', encrypted: true, key: c.dbKey || c.secret || c.password || '' });
  for (const s of 'sessions(id @,day,ts,dur_s,kind,sport,srpe,trimp,metrics,details,track,src)|daily_bio(day,kind,key,val,meta,prio DEFAULT 9,@(day,kind,key))|catalog(id @,kind,name,muscles,equip,swap_id,spec)|schedule(id @,day,start_m INT,dur_m INT,prio INT DEFAULT 2,kind,tpl_id,spec)|kv_cfg(k @,v)|vault_items(id @,kind,ts,hash,meta)'.split('|'))
    await d.exec('CREATE TABLE IF NOT EXISTS ' + s.replace(/@/g, 'PRIMARY KEY'));
  for (const col of ['start_m INT', 'dur_m INT', 'prio INT DEFAULT 2'])
    await d.exec('ALTER TABLE schedule ADD COLUMN ' + col).catch(() => {});
  await d.exec('CREATE INDEX IF NOT EXISTS idx_cat_kind ON catalog(kind)').catch(() => {});

  const r = joinRoom({ appId: c.appId || 'pocket-v1', password: c.password || c.secret || '' }, c.roomId || c.room || 'pocket');
  const [tx, rx] = r.makeAction('rpc'), [pub] = r.makeAction('pub');
  const gw = new Set(), jn = new Map(), peerRoles = new Map(), visAborts = new Set();
  let ap = null, bleDev = null;
  r.onPeerLeave?.(p => peerRoles.delete(p));

  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64u = u => btoa(String.fromCharCode(...(u instanceof Uint8Array ? u : new Uint8Array(u)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const ub64 = s => Uint8Array.from(atob(String(s || '').replace(/-/g, '+').replace(/_/g, '/')), x => x.charCodeAt(0));
  const jParse = (s, fb = {}) => { try { return typeof s === 'string' ? JSON.parse(s) : (s || fb); } catch { return fb; } };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+v) ? +v : lo));
  const r1 = v => Math.round((Number(v) || 0) * 10) / 10;

  // RBAC permission bitmask: 1:READ_BIO 2:READ_SESS 4:WRITE_PLAN 8:MESH_POST 16:WRITE_OWN 32:VAULT_SEC 64:BILLING 128:ADMIN
  const PERMS = { owner: 255, admin: 1 | 2 | 4 | 8 | 128, coach: 1 | 2 | 4, clinician_ro: 1 | 2, member: 1 | 8, guest: 1 };
  const SKUS = c.billing?.skus || {
    pro_m:   { tier: 'pro',   baseUsd: 6.99,  period: 'mo', caps: ['opt-in:pro-lab', 'opt-in:studio'] },
    pro_y:   { tier: 'pro',   baseUsd: 49.99, period: 'yr', caps: ['opt-in:pro-lab', 'opt-in:studio'], trialDays: 14 },
    coach_y: { tier: 'coach', baseUsd: 99.99, period: 'yr', caps: ['opt-in:pro-lab', 'opt-in:studio', 'opt-in:social', 'role:mint'] }
  };
  const EU_DMA = new Set('AT,BE,BG,HR,CY,CZ,DK,EE,FI,FR,DE,GR,HU,IE,IT,LV,LT,LU,MT,NL,PL,PT,RO,SE,SI,ES,SK'.split(','));
  const PPP = {
    JP: ['JPY', 110, 0], KR: ['KRW', 950, 0], IN: ['INR', 35, 0], BR: ['BRL', 2.8, 2], MX: ['MXN', 9.5, 2],
    PL: ['PLN', 2.6, 2], GB: ['GBP', 0.82, 2], CH: ['CHF', 0.95, 2], CA: ['CAD', 1.35, 2], AU: ['AUD', 1.35, 2]
  };
  const TZ_CC = { Tokyo: 'JP', Seoul: 'KR', Kolkata: 'IN', Calcutta: 'IN', Sao_Paulo: 'BR', Mexico: 'MX', Warsaw: 'PL', London: 'GB', Zurich: 'CH', Toronto: 'CA', Sydney: 'AU' };

  // Zero-Hallucination Nutrition Math helpers (strict canonical USDA FDC / EFSA IDs only)
  const CANON_FOOD_RE = /^(?:fdc|efsa):[A-Za-z0-9_-]+$/;
  const MEAL_SRC_OK = new Set(['vision_confirmed', 'barcode_confirmed', 'manual_confirmed']);
  const normToks = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const parseAlgs = eq => String(eq || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const scoreFood = (qToks, name) => {
    if (!qToks.length) return 0;
    const tArr = normToks(name), tSet = new Set(tArr);
    if (!tSet.size) return 0;
    let hit = 0;
    for (const w of qToks) {
      if (tSet.has(w)) hit += 1;
      else if (w.length >= 3 && tArr.some(x => x.startsWith(w) || (x.length >= 4 && w.startsWith(x)))) hit += 0.8;
    }
    return Math.round((0.65 * (hit / qToks.length) + 0.35 * (hit / tSet.size)) * 1e3) / 1e3;
  };
  const sanitizeProposals = raw => {
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.proposals) ? raw.proposals : (Array.isArray(raw?.items) ? raw.items : []));
    const out = [];
    for (const x of list) {
      if (!x || typeof x !== 'object') continue;
      const label = String(x.label || x.name || x.food || '').trim().slice(0, 120);
      if (!label) continue;
      const gRaw = x.grams ?? x.weightG ?? x.portionG ?? x.estimatedGrams;
      const grams = Math.round(clamp(gRaw == null ? 100 : gRaw, 1, 2000));
      const volMl = x.volMl != null && Number.isFinite(+x.volMl) ? Math.round(clamp(x.volMl, 0, 5000)) : 0;
      const cRaw = x.conf ?? x.confidence;
      const conf = cRaw != null ? Math.round(clamp(cRaw, 0, 1) * 1e3) / 1e3 : 0;
      const item = { label, grams, volMl, conf };
      if (Array.isArray(x.bbox) && x.bbox.length === 4 && x.bbox.every(n => Number.isFinite(+n)))
        item.bbox = x.bbox.map(n => Math.round(clamp(n, 0, 1) * 1e3) / 1e3);
      out.push(item);
    }
    return out;
  };
  const calcFoodMacros = (row, g) => {
    const s = jParse(row?.spec, {}), f = Number(g) / 100;
    return {
      k: r1((s.k || 0) * f), p: r1((s.p || 0) * f), c: r1((s.c || 0) * f),
      f: r1((s.f || 0) * f), fib: r1((s.fib || 0) * f), na: r1((s.na || 0) * f),
      src: s.src || (String(row?.id || '').startsWith('efsa:') ? 'EFSA' : 'USDA')
    };
  };
  const getNutriCfg = async () => jParse((await d.query("SELECT v FROM kv_cfg WHERE k='nutri_cfg'").catch(() => []))?.[0]?.v, {});
  const resolveProposals = async rawProposals => {
    const proposals = sanitizeProposals(rawProposals);
    const allFoods = (await d.query("SELECT id,name,muscles,equip,swap_id,spec FROM catalog WHERE kind='food'").catch(() => [])) || [];
    const foods = allFoods.filter(f => CANON_FOOD_RE.test(String(f?.id || '')));
    const cfg = await getNutriCfg();
    const userAlg = new Set((cfg.allergens || []).map(a => String(a).toLowerCase()));
    const tot = { k: 0, p: 0, c: 0, f: 0, fib: 0, na: 0 }, algSet = new Set();
    let unresolved = 0;
    const items = proposals.map(p => {
      const q = normToks(p.label);
      const top = foods.map(f => [scoreFood(q, f.name), f]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, 3);
      const bestScore = top[0]?.[0] || 0, match = bestScore >= 0.55 ? top[0][1] : null;
      let macros = null, allergens = [], allergenHits = [];
      if (match) {
        macros = calcFoodMacros(match, p.grams);
        allergens = parseAlgs(match.equip);
        allergenHits = allergens.filter(a => userAlg.has(a));
        allergens.forEach(a => algSet.add(a));
        for (const k of ['k', 'p', 'c', 'f', 'fib', 'na']) tot[k] = r1(tot[k] + macros[k]);
      } else unresolved++;
      return {
        raw: p.label, grams: p.grams, volMl: p.volMl, conf: p.conf, ...(p.bbox ? { bbox: p.bbox } : {}),
        status: match ? 'matched' : 'UNRESOLVED', score: bestScore,
        selectedId: match?.id || null, name: match?.name || null,
        macros, allergens, allergenHits,
        candidates: top.map(([sc, f]) => {
          const sp = jParse(f.spec, {});
          return { id: f.id, name: f.name, score: sc, equip: f.equip || '', src: sp.src || (f.id.startsWith('efsa:') ? 'EFSA' : 'USDA'), per100g: sp };
        })
      };
    });
    const alg = [...algSet];
    return {
      items,
      summary: { tot, alg, algHits: alg.filter(a => userAlg.has(a)), unresolved, canCommit: items.length > 0 && unresolved === 0 }
    };
  };
  const computeCanonicalItems = async reqItems => {
    if (!Array.isArray(reqItems) || !reqItems.length) throw new Error('ERR_MEAL_EMPTY');
    const ids = [...new Set(reqItems.map(x => String(x?.id || '')))];
    for (const id of ids) if (!CANON_FOOD_RE.test(id)) throw new Error(`ERR_FOOD_UNVERIFIED:${id}`);
    const rows = await d.query(`SELECT id,name,muscles,equip,swap_id,spec FROM catalog WHERE kind='food' AND id IN (${ids.map(() => '?').join(',')})`, ids);
    const byId = new Map((rows || []).map(row => [row.id, row]));
    for (const id of ids) if (!byId.has(id)) throw new Error(`ERR_FOOD_UNVERIFIED:${id}`);
    const cfg = await getNutriCfg();
    const userAlg = new Set((cfg.allergens || []).map(a => String(a).toLowerCase()));
    const items = [], tot = { k: 0, p: 0, c: 0, f: 0, fib: 0, na: 0 }, algSet = new Set();
    for (const x of reqItems) {
      const rawG = Number(x?.grams ?? x?.g);
      if (!Number.isFinite(rawG) || rawG <= 0) throw new Error('ERR_PORTION_INVALID');
      const row = byId.get(String(x.id)), g = Math.round(clamp(rawG, 1, 2000) * 10) / 10;
      const m = calcFoodMacros(row, g), alg = parseAlgs(row.equip);
      alg.forEach(a => algSet.add(a));
      for (const k of ['k', 'p', 'c', 'f', 'fib', 'na']) tot[k] = r1(tot[k] + m[k]);
      items.push({ id: row.id, name: row.name, g, ...m, alg });
    }
    const alg = [...algSet];
    return { items, tot, alg, algHits: alg.filter(a => userAlg.has(a)), cfg };
  };
  const typicalBedMin = async () => {
    const slp = await d.query("SELECT meta FROM daily_bio WHERE kind='sleep' AND json_extract(meta,'$.bedMin') IS NOT NULL ORDER BY day DESC LIMIT 7").catch(() => []);
    const beds = (slp || []).map(x => Number(jParse(x.meta, {}).bedMin)).filter(Number.isFinite);
    if (beds.length) {
      const T = (Math.PI * 2) / 1440;
      const sy = beds.reduce((a, m) => a + Math.sin(m * T), 0);
      const sx = beds.reduce((a, m) => a + Math.cos(m * T), 0);
      return Math.round(((Math.atan2(sy, sx) / T) + 1440) % 1440);
    }
    const sp = jParse((await d.query("SELECT v FROM kv_cfg WHERE k='sleep_prefs'").catch(() => []))?.[0]?.v, {});
    return Number.isFinite(Number(sp.bedMin)) ? ((Number(sp.bedMin) % 1440) + 1440) % 1440 : null;
  };

  const detectRegion = async sf => {
    const lang = (await P.Device?.getLanguageTag?.().catch(() => null))?.value || navigator.language || 'en-US';
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const tzCity = tz.split('/')[1] || '';
    const cc = String(sf?.countryCode || sf?.country || TZ_CC[tzCity] || lang.split('-')[1] || (tz.startsWith('Europe/') ? 'DE' : 'US')).toUpperCase().slice(0, 2);
    const [currency, mult, digits] = PPP[cc] || (EU_DMA.has(cc) ? ['EUR', 0.95, 2] : ['USD', 1, 2]);
    return { lang, cc, currency: sf?.currency || currency, mult, digits };
  };

  const verifySig = async (prefix, b64P, b64S, spkiB64, alg = 'Ed25519') => {
    if (!spkiB64 || !crypto?.subtle) return null;
    const p = alg === 'ES256' ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'Ed25519' };
    const v = alg === 'ES256' ? { name: 'ECDSA', hash: 'SHA-256' } : { name: 'Ed25519' };
    const k = await crypto.subtle.importKey('spki', ub64(spkiB64), p, false, ['verify']).catch(() => null);
    if (!k) return null;
    const ok = await crypto.subtle.verify(v, k, ub64(b64S), enc.encode(`${prefix}.${b64P}`)).catch(() => false);
    return ok ? jParse(dec.decode(ub64(b64P)), null) : null;
  };

  const ensureRbacKeys = async () => {
    const S = P.SecureStoragePlugin || P.Keychain;
    const row = (await d.query("SELECT v FROM kv_cfg WHERE k='rbac_pub'").catch(() => []))?.[0];
    const sav = row ? jParse(row.v, null) : null;
    const privRaw = (await S?.get?.({ key: 'pk_rbac_priv' }).catch(() => null))?.value || localStorage.pk_rbac_priv;
    if (sav?.pub && privRaw) return { ...sav, privJwk: jParse(privRaw, null) };
    let alg = 'Ed25519', kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']).catch(() => null);
    if (!kp) { alg = 'ES256'; kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']); }
    const pubSpki = b64u(await crypto.subtle.exportKey('spki', kp.publicKey));
    const privJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
    await d.exec("INSERT OR REPLACE INTO kv_cfg(k,v) VALUES('rbac_pub',?)", [JSON.stringify({ pub: pubSpki, alg })]);
    if (S?.set) await S.set({ key: 'pk_rbac_priv', value: JSON.stringify(privJwk) }).catch(() => { localStorage.pk_rbac_priv = JSON.stringify(privJwk); });
    else localStorage.pk_rbac_priv = JSON.stringify(privJwk);
    return { pub: pubSpki, alg, privJwk };
  };

  const verifyTok = async tok => {
    const [pre, b64P, b64S] = String(tok || '').trim().split('.');
    if (!b64P || !b64S) return null;
    if (pre === 'pck1') return verifySig('pck1', b64P, b64S, c.entitlementPubKey, 'Ed25519');
    if (pre === 'pckr1') {
      const row = (await d.query("SELECT v FROM kv_cfg WHERE k='rbac_pub'").catch(() => []))?.[0];
      const k = row ? jParse(row.v, null) : null;
      return k?.pub ? verifySig('pckr1', b64P, b64S, k.pub, k.alg || 'Ed25519') : null;
    }
    return null;
  };

  const evalEntitlements = async () => {
    const rows = await d.query("SELECT id, meta FROM vault_items WHERE kind='grant'").catch(() => []);
    const now = Date.now() / 1e3, offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const caps = new Set(['core']), grants = [];
    let tier = 'free', graceActive = false;
    for (const row of rows || []) {
      const g = jParse(row.meta, null);
      if (!g || g.rev) continue;
      if (g.tok) {
        const vc = await verifyTok(g.tok);
        if (!vc) continue;
      }
      const grace = Number(g.grace ?? 1209600), valid = !g.exp || now <= g.exp || (offline && now <= g.exp + grace);
      if (!valid) continue;
      if (g.exp && now > g.exp) graceActive = true;
      const skuCfg = SKUS[g.sku] || {};
      for (const cp of (g.caps || g.tiers?.map(t => t.startsWith('opt-in:') || t === 'role:mint' ? t : `opt-in:${t}`) || skuCfg.caps || [])) caps.add(cp);
      const gt = g.tier || skuCfg.tier || (caps.has('role:mint') ? 'coach' : (caps.size > 1 ? 'pro' : 'free'));
      if (gt === 'coach' || (gt === 'pro' && tier === 'free')) tier = gt;
      grants.push({ gid: g.gid || row.id, sku: g.sku, tier: gt, exp: g.exp, src: g.src });
    }
    return { tier, capabilities: [...caps], grants, graceActive };
  };

  const upsertGrant = async g => {
    const id = `grant:${g.gid}`;
    await d.exec('INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)',
      [id, 'grant', Date.now(), g.jws ? String(g.jws).slice(0, 64) : id, JSON.stringify(g)]);
    const st = await evalEntitlements();
    pub({ topic: 'db:changed', payload: ['vault_items'] });
    pub({ topic: 'entitle:updated', payload: st });
    return st;
  };

  const normNativeTx = txObj => {
    if (!txObj) return null;
    const sku = txObj.productIdentifier || txObj.productId || txObj.sku || (Array.isArray(txObj.products) && txObj.products[0]);
    if (!sku) return null;
    const cfgSku = SKUS[sku] || { tier: 'pro', caps: ['opt-in:pro-lab', 'opt-in:studio'], period: 'mo' };
    const iat = Math.floor(Number(txObj.purchaseDate || txObj.transactionDate || txObj.purchaseTime || Date.now()) / (Number(txObj.purchaseDate) > 1e11 ? 1e3 : 1));
    const rawExp = txObj.expirationDate || txObj.expiresDate || txObj.expiryTimeMillis;
    const defSpan = cfgSku.period === 'yr' ? 31622400 : 2678400;
    const exp = rawExp ? Math.floor(Number(rawExp) / (Number(rawExp) > 1e11 ? 1e3 : 1)) : (iat + defSpan);
    const plat = Capacitor.getPlatform?.() || 'native';
    const gid = String(txObj.originalTransactionId || txObj.transactionId || txObj.orderId || txObj.purchaseToken || `${sku}:${iat}`);
    return {
      gid, sku, tier: cfgSku.tier, caps: cfgSku.caps, seats: cfgSku.tier === 'coach' ? 25 : 1,
      iat, exp, grace: 1209600, src: plat === 'ios' ? 'sk2' : 'gpb',
      jws: txObj.jwsRepresentation || txObj.purchaseToken || txObj.receipt || null,
      rev: txObj.revocationDate || txObj.purchaseState === 'CANCELED' ? 1 : 0
    };
  };

  const isRevokedRole = async rid => {
    if (!rid) return false;
    const row = (await d.query("SELECT meta FROM vault_items WHERE id=? AND kind='role'", [`role:${rid}`]).catch(() => []))?.[0];
    return Boolean(row && jParse(row.meta, {}).rev);
  };

  const resolveRole = async (peerId, roleTok) => {
    if (roleTok) {
      const cl = await verifyTok(roleTok);
      if (!cl || !PERMS[cl.role]) throw new Error('ERR_RBAC_INVALID');
      if (cl.exp && Date.now() / 1e3 > cl.exp) throw new Error('ERR_RBAC_EXPIRED');
      if (await isRevokedRole(cl.rid)) throw new Error('ERR_RBAC_REVOKED');
      const ctx = { role: cl.role, perms: PERMS[cl.role], rid: cl.rid, cid: cl.cid || null, exp: cl.exp || null };
      if (peerId) peerRoles.set(peerId, ctx);
      return ctx;
    }
    if (peerId && peerRoles.has(peerId)) {
      const ctx = peerRoles.get(peerId);
      if (ctx.exp && Date.now() / 1e3 > ctx.exp) { peerRoles.delete(peerId); throw new Error('ERR_RBAC_EXPIRED'); }
      if (ctx.rid && await isRevokedRole(ctx.rid)) { peerRoles.delete(peerId); throw new Error('ERR_RBAC_REVOKED'); }
      return ctx;
    }
    const def = c.defaultRole && PERMS[c.defaultRole] ? c.defaultRole : 'owner';
    return { role: def, perms: PERMS[def], rid: null, cid: null, exp: null };
  };

  const cleanSql = s => String(s || '').replace(/\/\*[\s\S]*?\*\/|--.*$/gm, '').trim();
  const guardSqlWrite = (sql, params, rc) => {
    if (rc.perms === 255) return;
    if (!(rc.perms & (4 | 8 | 16))) throw new Error('ERR_RBAC_RO');
    const parts = cleanSql(sql).split(';').map(x => x.trim()).filter(Boolean);
    if (parts.length !== 1) throw new Error('ERR_RBAC_MULTI');
    const st = parts[0], m = st.match(/^(INSERT(?:\s+OR\s+(?:REPLACE|IGNORE))?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+([a-z_]+)\b/i);
    if (!m) throw new Error('ERR_RBAC_DDL');
    const verb = m[1].toUpperCase(), tbl = m[2].toLowerCase();
    if (rc.role === 'coach') {
      if ((tbl !== 'catalog' && tbl !== 'schedule') || /\b(sessions|daily_bio|vault_items|kv_cfg|sqlite_master)\b/i.test(st))
        throw new Error('ERR_RBAC_SCOPE');
      return;
    }
    if (rc.role === 'member' || rc.role === 'admin') {
      if (rc.role === 'admin' && (tbl === 'catalog' || tbl === 'schedule')) return;
      if (tbl !== 'vault_items' || !verb.startsWith('INSERT')) throw new Error('ERR_RBAC_SCOPE');
      const pStr = JSON.stringify(params || []);
      if (/"(grant|photo|meal_photo)"/i.test(pStr) || /'(grant|photo|meal_photo)'/i.test(st) || (rc.role === 'member' && (/"role"/i.test(pStr) || /'role'/i.test(st))))
        throw new Error('ERR_RBAC_VAULT');
      return;
    }
    throw new Error('ERR_RBAC_DENIED');
  };

  const guardRpc = (rc, ns, fn, args) => {
    if (rc.perms === 255) return;
    if (ns === 'rbac') {
      if ((fn === 'mint' || fn === 'revoke') && !(rc.perms & (32 | 128))) throw new Error('ERR_RBAC_DENIED');
      return;
    }
    if (ns === 'billing') {
      if (fn !== 'catalog' && fn !== 'entitlements' && !(rc.perms & 64)) throw new Error('ERR_RBAC_DENIED');
      return;
    }
    if (ns === 'auth') {
      if (fn !== 'assumeRole') throw new Error('ERR_RBAC_DENIED');
      return;
    }
    if (ns === 'nutrition') {
      if (fn === 'commit' && rc.perms !== 255) throw new Error('ERR_RBAC_DENIED');
      if (!(rc.perms & 1)) throw new Error('ERR_RBAC_DENIED');
      return;
    }
    if (ns !== 'db') {
      if (!(rc.perms & 16)) throw new Error('ERR_RBAC_DENIED');
      return;
    }
    if (fn === 'restore' || fn === 'exportSnap') throw new Error('ERR_RBAC_DENIED');
    if (fn === 'query') {
      const parts = cleanSql(args[0]).split(';').map(x => x.trim()).filter(Boolean);
      if (parts.length !== 1 || !/^(SELECT|WITH)\b/i.test(parts[0]) || /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|ATTACH|DETACH|PRAGMA|VACUUM)\b/i.test(parts[0]))
        throw new Error('ERR_RBAC_RO');
      if (/\bvault_items\b/i.test(parts[0]) && !(rc.perms & (8 | 32))) throw new Error('ERR_RBAC_VAULT');
      return;
    }
    if (fn === 'exec') return guardSqlWrite(args[0], args[1], rc);
    if (fn === 'batch') { for (const [s, p] of (args[0] || [])) guardSqlWrite(s, p, rc); return; }
    throw new Error('ERR_RBAC_DENIED');
  };

  const CH = [
    { id: 'workout-live', name: 'Live Workout & Rest', importance: 2, sound: null, vibration: false, lv: 'passive' },
    { id: 'coach-urgent', name: 'Urgent Coaching & Alarms', importance: 5, sound: 'default', vibration: true, lv: 'time-sensitive' },
    { id: 'alarm-soft', name: 'Gentle Wake Window', importance: 3, sound: null, vibration: true, lv: 'time-sensitive' },
    { id: 'daily-nudge', name: 'Daily Readiness & Sleep', importance: 3, sound: 'default', vibration: true, lv: 'active' },
    { id: 'silent-nudge', name: 'Silent Scheduled Reminders', importance: 2, sound: null, vibration: false, lv: 'passive' },
    { id: 'cohort-chat', name: 'Cohort Messages & Goals', importance: 3, sound: 'default', vibration: true, lv: 'active' }
  ];
  const CAT = { live: 'workout-live', urgent: 'coach-urgent', alarm: 'coach-urgent', alarmSoft: 'alarm-soft', nudge: 'daily-nudge', silent: 'silent-nudge', jitai: 'daily-nudge', social: 'cohort-chat' };
  const LV = Object.fromEntries(CH.map(x => [x.id, x.lv]));
  const JITAI_ACT = { DONE: 'acted', act: 'acted', SNOOZE: 'snoozed', snooze: 'snoozed', DISMISS: 'dismissed', dismiss: 'dismissed' };
  const hid = s => Number.isInteger(s) && s > 0 ? s : (Math.abs([...String(s || '0')].reduce((h, ch) => ((h << 5) - h + ch.charCodeAt(0)) | 0, 0)) % 2147483640 || 1);
  const isDnd = async () => Boolean((await P.DeviceSettings?.getInterruptionFilter?.().catch(() => null))?.dnd);
  const minToAt = m => {
    const now = new Date(), t = new Date(now), mm = ((Number(m) % 1440) + 1440) % 1440;
    t.setHours(Math.floor(mm / 60), mm % 60, 0, 0);
    if (t <= now) t.setDate(t.getDate() + 1);
    return t;
  };
  const mkN = (n = {}, useAt = false) => {
    const rid = String(n.id ?? ''), id = hid(n.id);
    const isJ = n.actionTypeId === 'JITAI' || n.actionTypeId === 'JITAI_ACTIONS' || /^jitai[:_]/.test(rid) || n.cat === 'jitai' || (Array.isArray(n.actions) && n.actions.includes('DISMISS') && n.actions.includes('SNOOZE'));
    if (rid) jn.set(rid, id);
    const silent = Boolean(n.silent), bypass = Boolean(n.bypassQuiet), chReq = n.channel || n.channelId;
    const channelId = (chReq && (LV[chReq] ? chReq : CAT[chReq])) || (silent ? 'silent-nudge' : (CAT[n.cat] || (n.prio === 'urgent' || bypass ? 'coach-urgent' : 'daily-nudge')));
    const actionTypeId = isJ ? 'JITAI' : (n.actionTypeId || (n.actions?.includes('NEXT') ? 'REST' : (n.actions?.length ? 'DEFAULT' : undefined)));
    const at = useAt ? (n.at != null ? new Date(n.at) : (n.atMin != null ? minToAt(n.atMin) : null)) : null;
    const exact = bypass || n.prio === 'urgent' || n.cat === 'alarm' || n.cat === 'alarmSoft';
    const interruptionLevel = silent ? 'passive' : (bypass ? 'time-sensitive' : LV[channelId]);
    const ruleId = n.ruleId || (isJ ? rid.replace(/^jitai[:_]/, '').split(':')[0] : undefined);
    const snoozeMin = isJ ? (Number(n.snoozeMin) || 15) : undefined;
    return {
      id, title: n.title || 'Pocket', body: n.body || '', channelId, actionTypeId, interruptionLevel,
      ...(silent ? { sound: null } : {}),
      group: n.group || (channelId === 'cohort-chat' ? 'cohort-chat' : undefined),
      ongoing: channelId === 'workout-live', autoCancel: channelId !== 'workout-live',
      extra: {
        id: n.id, cat: n.cat || (isJ ? 'jitai' : undefined),
        ...(n.tag ? { tag: n.tag } : {}),
        ...(silent ? { silent: true } : {}),
        ...(bypass ? { bypassQuiet: true } : {}),
        ...(ruleId ? { ruleId } : {}),
        ...(snoozeMin ? { snoozeMin, firedTs: at && !Number.isNaN(at.getTime()) ? at.getTime() : Date.now() } : {}),
        ...(n.data || n.extra || {})
      },
      ...(at && !Number.isNaN(at.getTime()) ? { schedule: { at, allowWhileIdle: exact } } : {})
    };
  };
  const nextTs = (day, m) => {
    const now = new Date(), t = new Date(now);
    t.setHours(Math.floor(m / 60), m % 60, 0, 0);
    let diff = (day - now.getDay() + 7) % 7;
    if (!diff && t <= now) diff = 7;
    t.setDate(t.getDate() + diff);
    return t.getTime();
  };
  const mkAlarm = (p, dayIdx, baseTs) => {
    const win = p.sensorMode === 'strict' ? 0 : Math.max(0, Math.min(45, Number(p.windowMin || 0)));
    const snz = p.snooze || 'single5', act = snz === 'off' ? 'ALARM_STRICT' : 'ALARM', now = Date.now();
    const st = win > 0 ? [
      [win, 1, 'alarmSoft', 'staged_os', 'Wake Window', 'Gentle wake window open'],
      [Math.round(win / 2), 2, 'alarmSoft', 'staged_os', 'Wake Window', 'Approaching wake deadline']
    ] : [];
    st.push([0, 3, 'alarm', 'deadline', 'Wake Up', 'Wake deadline reached']);
    return st.map(([off, stage, cat, trigger, title, body]) => {
      const at = baseTs - off * 6e4;
      return at > now - 1e3 ? mkN({
        id: `pocket_alarm_d${dayIdx}_s${stage}`, cat, prio: stage === 3 ? 'urgent' : 'normal',
        bypassQuiet: true, title, body, actionTypeId: act, at,
        data: { dayIdx, stage, trigger, snooze: snz, snoozes: 0, deadlineTs: baseTs, rampS: Number(p.rampS ?? 45) }
      }, true) : null;
    }).filter(Boolean);
  };

  if (N) {
    await N.requestPermissions?.().catch(() => {});
    await Promise.all(CH.map(({ lv, ...ch }) => N.createChannel?.(ch).catch(() => {})));
    await N.registerActionTypes?.({
      types: [
        { id: 'REST', actions: [{ id: 'NEXT', title: 'Next Set' }, { id: '+30s', title: '+30s' }] },
        { id: 'JITAI', actions: [{ id: 'DONE', title: 'Done', foreground: true }, { id: 'SNOOZE', title: 'Snooze +15m' }, { id: 'DISMISS', title: 'Dismiss', destructive: true }] },
        { id: 'ALARM', actions: [{ id: 'dismiss', title: 'Dismiss', foreground: true }, { id: 'snooze', title: 'Snooze 5m' }] },
        { id: 'ALARM_STRICT', actions: [{ id: 'dismiss', title: 'Dismiss', foreground: true }] },
        { id: 'DEFAULT', actions: [{ id: 'DONE', title: 'Done' }, { id: 'SNOOZE', title: 'Snooze' }, { id: 'OPEN', title: 'Open', foreground: true }] }
      ]
    }).catch(() => {});
  }

  const nf = list => N?.schedule({ notifications: [].concat(list) });
  const bt = async l => { await d.exec('BEGIN IMMEDIATE'); try { for (const [s, p] of l) await d.exec(s, p); await d.exec('COMMIT'); } catch (e) { await d.exec('ROLLBACK'); throw e; } };
  const sc = async o => (await (P.BarcodeScanner || P.MLKitBarcodeScanner)?.scan(o))?.barcodes?.[0]?.rawValue ?? null;

  const parseHr2a37 = dv => {
    const fl = dv.getUint8(0), u16 = fl & 1;
    let o = 1, bpm = u16 ? dv.getUint16(o, true) : dv.getUint8(o);
    o += u16 ? 2 : 1;
    const contact = (fl & 4) ? Boolean(fl & 2) : null;
    if (fl & 8) o += 2;
    const rrMs = [];
    if (fl & 16) while (o + 1 < dv.byteLength) { rrMs.push(Math.round(dv.getUint16(o, true) * 125 / 128 * 10) / 10); o += 2; }
    return { bpm, contact, rrMs };
  };

  const A = {
    db: {
      query: (s, p) => d.query(s, p), exec: (s, p) => d.exec(s, p), batch: bt,
      restore: m => bt(Object.entries(m).flatMap(([t, a]) => /^\w+$/.test(t) ? a.map(x => { const k = Object.keys(x).filter(v => /^\w+$/.test(v)); return [`INSERT OR IGNORE INTO ${t}(${k}) VALUES(${k.map(() => '?')})`, k.map(v => x[v])]; }) : [])),
      exportSnap: async () => { const u = new Uint8Array(await d.export('snap.sqlite')), o = []; for (let i = 0; i < u.length; i += 65536) o.push(u.subarray(i, i + 65536)); return o; }
    },
    billing: {
      entitlements: evalEntitlements,
      catalog: async (skuIds = Object.keys(SKUS)) => {
        const ids = Array.isArray(skuIds) && skuIds.length ? skuIds : Object.keys(SKUS);
        const plat = Capacitor.getPlatform?.() || 'web';
        const storefront = plat === 'ios' ? 'appstore' : (plat === 'android' ? 'playstore' : 'web');
        const sf = await IAP?.getStorefront?.().catch(() => null);
        const reg = await detectRegion(sf);
        const rawProds = (await (IAP?.getProducts?.({ productIdentifiers: ids, skus: ids }) || IAP?.querySkuDetails?.({ skus: ids }))?.catch?.(() => null));
        const pList = Array.isArray(rawProds) ? rawProds : (rawProds?.products || rawProds?.items || []);
        const byId = new Map(pList.map(x => [x.identifier || x.productIdentifier || x.productId || x.sku, x]));
        const allowExternalLink = Boolean(sf?.allowExternalLink ?? sf?.canMakeExternalPurchases ?? (storefront === 'web' || EU_DMA.has(reg.cc)));
        const fmt = (amt, cur, dig = reg.digits) => new Intl.NumberFormat(reg.lang, { style: 'currency', currency: cur, maximumFractionDigits: dig }).format(amt);
        const items = ids.map(sku => {
          const base = SKUS[sku] || { tier: 'pro', baseUsd: 6.99, period: 'mo', caps: ['opt-in:pro-lab'] }, np = byId.get(sku);
          const cur = np?.currencyCode || np?.currency || reg.currency;
          const rawAmt = np?.price ?? np?.priceAmount ?? (reg.digits === 0 ? Math.round(base.baseUsd * reg.mult) : Math.round(base.baseUsd * reg.mult * 100) / 100);
          const displayPrice = np?.priceString || np?.localizedPrice || np?.formattedPrice || fmt(rawAmt, cur);
          return {
            sku, tier: base.tier, period: base.period, caps: base.caps, currency: cur, priceAmount: Number(rawAmt),
            displayPrice, source: np ? 'storefront' : 'intl-ppp', estimated: !np,
            introEligible: Boolean(np?.introPrice || np?.introductoryPrice || np?.freeTrialPeriod || base.trialDays),
            trialDays: Number(np?.trialDays ?? base.trialDays ?? 0)
          };
        });
        const ent = await evalEntitlements();
        return { storefront, countryCode: reg.cc, currency: items[0]?.currency || reg.currency, allowExternalLink, paywallMode: allowExternalLink ? 'hybrid' : 'native-only', items, ...ent };
      },
      purchase: async (sku, opts = {}) => {
        if (opts?.workoutActive && opts?.soft) return { ok: false, deferred: 'workout_active' };
        if (!IAP) throw new Error('ERR_IAP_UNAVAILABLE');
        const fn = IAP.purchaseProduct || IAP.purchasePackage || IAP.purchase || IAP.buy;
        if (!fn) throw new Error('ERR_IAP_UNSUPPORTED');
        const res = await fn.call(IAP, { productIdentifier: sku, productId: sku, sku });
        const g = normNativeTx(res?.transaction || res?.purchase || res);
        if (!g) throw new Error('ERR_IAP_INVALID_TX');
        const st = await upsertGrant(g);
        return { ok: true, grant: g, ...st };
      },
      restore: async () => {
        const fn = IAP && (IAP.restorePurchases || IAP.getCurrentEntitlements || IAP.restore || IAP.queryPurchases);
        const res = fn ? await fn.call(IAP).catch(() => null) : null;
        const list = Array.isArray(res) ? res : (res?.transactions || res?.purchases || res?.activeSubscriptions || []);
        let restored = 0;
        for (const item of list) {
          const g = normNativeTx(item);
          if (g && !g.rev) {
            await d.exec('INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,?,?,?,?)',
              [`grant:${g.gid}`, 'grant', Date.now(), g.jws ? String(g.jws).slice(0, 64) : `grant:${g.gid}`, JSON.stringify(g)]);
            restored++;
          }
        }
        const st = await evalEntitlements();
        if (restored) { pub({ topic: 'db:changed', payload: ['vault_items'] }); pub({ topic: 'entitle:updated', payload: st }); }
        return { restored, ...st };
      },
      importGrant: async tok => {
        const cl = await verifyTok(tok);
        if (!cl || (!cl.caps && !cl.tiers && !cl.sku)) throw new Error('ERR_GRANT_INVALID');
        const gid = String(cl.gid || cl.jti || `web:${cl.iat || Date.now()}`);
        const st = await upsertGrant({ ...cl, gid, src: cl.src || 'web', tok: String(tok).trim() });
        return { ok: true, gid, ...st };
      }
    },
    rbac: {
      assume: (tok, peerId) => resolveRole(peerId, tok),
      me: peerId => resolveRole(peerId, null),
      mint: async ({ role = 'clinician_ro', ttlSec = 2592000, sub = null, cid = null } = {}, peerId = null) => {
        if (!PERMS[role] || role === 'owner') throw new Error('ERR_RBAC_ROLE');
        const caller = await resolveRole(peerId, null);
        if (caller.role === 'admin' && role !== 'member' && role !== 'guest') throw new Error('ERR_RBAC_DENIED');
        if (role === 'coach' || role === 'admin') {
          const ent = await evalEntitlements();
          if (!ent.capabilities.includes('role:mint')) throw new Error('ERR_ENTITLE_REQUIRED:role:mint');
        }
        const ks = await ensureRbacKeys(), now = Math.floor(Date.now() / 1e3);
        const rid = (crypto.randomUUID?.() || `${now}-${Math.random().toString(36).slice(2, 10)}`);
        const claims = { rid, role, iat: now, exp: now + Math.max(60, Number(ttlSec) || 2592000), ...(sub ? { sub } : {}), ...(cid ? { cid } : {}) };
        const b64P = b64u(enc.encode(JSON.stringify(claims)));
        const p = ks.alg === 'ES256' ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'Ed25519' };
        const sAlg = ks.alg === 'ES256' ? { name: 'ECDSA', hash: 'SHA-256' } : { name: 'Ed25519' };
        const sk = await crypto.subtle.importKey('jwk', ks.privJwk, p, false, ['sign']);
        const sig = b64u(await crypto.subtle.sign(sAlg, sk, enc.encode(`pckr1.${b64P}`)));
        const token = `pckr1.${b64P}.${sig}`;
        await d.exec("INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'role',?,?,?)",
          [`role:${rid}`, Date.now(), sig.slice(0, 32), JSON.stringify({ ...claims, rev: 0 })]);
        pub({ topic: 'db:changed', payload: ['vault_items'] });
        return { token, rid, role, exp: claims.exp, cid, pubKey: ks.pub };
      },
      revoke: async (rid, peerId = null) => {
        const caller = await resolveRole(peerId, null);
        if (!(caller.perms & (32 | 128))) throw new Error('ERR_RBAC_DENIED');
        const id = String(rid || '').startsWith('role:') ? String(rid) : `role:${rid}`;
        const rawId = id.slice(5);
        const row = (await d.query("SELECT meta FROM vault_items WHERE id=? AND kind='role'", [id]).catch(() => []))?.[0];
        const meta = { ...(row ? jParse(row.meta, {}) : { rid: rawId }), rev: 1, revTs: Date.now() };
        await d.exec("INSERT OR REPLACE INTO vault_items(id,kind,ts,hash,meta) VALUES(?,'role',?,?,?)", [id, Date.now(), 'revoked', JSON.stringify(meta)]);
        for (const [p, ctx] of peerRoles) if (ctx.rid === rawId) peerRoles.delete(p);
        pub({ topic: 'db:changed', payload: ['vault_items'] });
        pub({ topic: 'rbac:revoked', payload: { rid: rawId } });
        return { revoked: rawId };
      }
    },
    haptics: { impact: (style = 'MEDIUM') => P.Haptics?.impact({ style }), vibrate: (duration = 80) => P.Haptics?.vibrate({ duration }) },
    geo: {
      watch: async (o = {}) => {
        const f = (p, e) => { const g = !e && (p?.coords || p); g && pub({ topic: 'geo', payload: { lat: g.latitude, lon: g.longitude, ele: g.altitude || 0, acc: g.accuracy || 99, speed: g.speed || 0, ts: p.time || p.timestamp || Date.now() } }); };
        const id = B ? await B.addWatcher({ background: true, backgroundTitle: o.title || 'Workout', backgroundMessage: o.body || 'GPS active', requestPermissions: true }, f) : await P.Geolocation?.watchPosition({ enableHighAccuracy: true }, f);
        return gw.add(id), id;
      },
      stop: id => (gw.delete(id), B ? B.removeWatcher({ id }) : P.Geolocation?.clearWatch({ id }))
    },
    ble: {
      connect: async (o = {}) => {
        if (!BL) throw new Error('ERR_BLE_UNAVAILABLE');
        const HR_S = '0000180d-0000-1000-8000-00805f9b34fb', HR_C = '00002a37-0000-1000-8000-00805f9b34fb';
        const BT_S = '0000180f-0000-1000-8000-00805f9b34fb', BT_C = '00002a19-0000-1000-8000-00805f9b34fb';
        await BL.initialize?.().catch(() => {});
        const dev = o.deviceId ? { deviceId: o.deviceId } : await BL.requestDevice({ services: [HR_S], optionalServices: [BT_S] });
        if (bleDev && bleDev !== dev.deviceId) await A.ble.disconnect().catch(() => {});
        bleDev = dev.deviceId;
        await BL.connect({ deviceId: bleDev }, () => pub({ topic: 'ble:disconnect', payload: { deviceId: bleDev } }));
        let batt = null;
        const bVal = await BL.read({ deviceId: bleDev, service: BT_S, characteristic: BT_C }).catch(() => null);
        if (bVal?.value) batt = (bVal.value instanceof DataView ? bVal.value : new DataView(ub64(bVal.value).buffer)).getUint8(0);
        await BL.startNotifications({ deviceId: bleDev, service: HR_S, characteristic: HR_C }, ev => {
          const dv = ev?.value instanceof DataView ? ev.value : (ev?.value?.buffer ? new DataView(ev.value.buffer) : null);
          if (dv) pub({ topic: 'ble:hr', payload: { ...parseHr2a37(dv), batt, deviceId: bleDev, ts: Date.now() } });
        });
        return { deviceId: bleDev, batt };
      },
      disconnect: async () => {
        if (!BL || !bleDev) return { disconnected: true };
        const id = bleDev; bleDev = null;
        await BL.stopNotifications?.({ deviceId: id, service: '0000180d-0000-1000-8000-00805f9b34fb', characteristic: '00002a37-0000-1000-8000-00805f9b34fb' }).catch(() => {});
        await BL.disconnect?.({ deviceId: id }).catch(() => {});
        return { disconnected: true, deviceId: id };
      }
    },
    health: {
      sync: async ({ days = 45 } = {}) => {
        const since = Date.now() - days * 864e5;
        const q = await (P.Health || P.HealthKit || P.HealthConnect)?.queryAll({ since }) || {};
        const w = await P.WearOS?.sync({ since }) || {}, gm = await P.Garmin?.sync?.({ since }).catch(() => null) || {}, o = {};
        for (const k of 'steps hrv rhr sleep workouts body cycle'.split(' ')) o[k] = [...(q[k] || []), ...(w[k] || []), ...(gm[k] || [])];
        o.steps.push(...((await P.Pedometer?.query({ since }))?.steps || []));
        o.hrv = o.hrv.map(x => ({ ...x, metric: x.source === 'healthkit' || x.metric === 'sdnn' ? 'sdnn' : 'rmssd' }));
        return o;
      }
    },
    vision: {
      proposeMeal: async (opts = {}) => {
        const cfg = await getNutriCfg();
        const mode = opts.mode || cfg.cvMode || 'on-device';
        let imgB64 = String(opts.imageBase64 || opts.dataUrl || '').replace(/^data:image\/[^;]+;base64,/, '').trim() || null;
        if (!imgB64 && CAM?.getPhoto) {
          const ph = await CAM.getPhoto({
            quality: 80, resultType: 'base64', source: opts.source === 'PHOTOS' ? 'PHOTOS' : 'CAMERA',
            saveToGallery: false, correctOrientation: true, width: 512
          });
          imgB64 = ph?.base64String || null;
        }
        if (!imgB64) throw new Error('ERR_VISION_NO_IMAGE');
        if (imgB64.length > 4e6) { imgB64 = null; throw new Error('ERR_VISION_IMAGE_SIZE'); }
        let raw = null, ac = null, to = null;
        try {
          if (mode === 'zero-retention') {
            const ep = String(opts.endpoint || cfg.endpoint || '').trim();
            if (!/^https:\/\//i.test(ep)) throw new Error('ERR_VISION_ENDPOINT');
            ac = new AbortController(); visAborts.add(ac);
            to = setTimeout(() => ac.abort(), 15000);
            const res = await fetch(ep, {
              method: 'POST', signal: ac.signal,
              headers: { 'content-type': 'application/json', 'x-zero-retention': '1' },
              body: JSON.stringify({
                imageBase64: imgB64, mimeType: opts.mimeType || 'image/webp',
                plateCm: clamp(Number(opts.plateCm) || 26, 12, 40), zeroRetention: true,
                schema: 'proposals_label_grams_only'
              })
            });
            if (!res.ok) throw new Error(`ERR_VISION_HTTP:${res.status}`);
            raw = await res.json();
          } else {
            const fn = VIS && (VIS.proposeMeal || VIS.detectMeal || VIS.analyzeFood);
            if (!fn) throw new Error('ERR_VISION_UNAVAILABLE');
            raw = await fn.call(VIS, {
              imageBase64: imgB64, mimeType: opts.mimeType || 'image/webp',
              plateCm: clamp(Number(opts.plateCm) || 26, 12, 40), zeroRetention: true
            });
          }
        } finally {
          imgB64 = null;
          if (to) clearTimeout(to);
          if (ac) visAborts.delete(ac);
        }
        const proposals = sanitizeProposals(raw);
        const out = { ok: true, mode, zeroRetention: true, proposals, ts: Date.now() };
        if (opts.resolve === true) out.resolved = await resolveProposals(proposals);
        return out;
      }
    },
    nutrition: {
      resolve: proposals => resolveProposals(proposals),
      search: async (q = '', limit = 20) => {
        const lim = Math.round(clamp(limit, 1, 50));
        const toks = normToks(q);
        const all = (await d.query("SELECT id,name,muscles,equip,swap_id,spec FROM catalog WHERE kind='food'").catch(() => [])) || [];
        const foods = all.filter(f => CANON_FOOD_RE.test(String(f?.id || '')));
        const ranked = toks.length
          ? foods.map(f => [scoreFood(toks, f.name), f]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, lim).map(([sc, f]) => ({ id: f.id, name: f.name, muscles: f.muscles, equip: f.equip || '', score: sc, per100g: jParse(f.spec, {}), allergens: parseAlgs(f.equip) }))
          : foods.slice(0, lim).map(f => ({ id: f.id, name: f.name, muscles: f.muscles, equip: f.equip || '', score: 1, per100g: jParse(f.spec, {}), allergens: parseAlgs(f.equip) }));
        return { items: ranked };
      },
      lookupBarcode: async rawGtin => {
        const gtin = String(rawGtin || '').replace(/\D/g, '');
        if (gtin.length < 8 || gtin.length > 14) return { found: false, gtin };
        const rows = (await d.query(
          "SELECT id,name,muscles,equip,swap_id,spec FROM catalog WHERE kind='food' AND (id=? OR id=? OR json_extract(spec,'$.gtin')=? OR json_extract(spec,'$.barcode')=?) LIMIT 3",
          [`fdc:${gtin}`, `efsa:${gtin}`, gtin, gtin]
        ).catch(() => [])) || [];
        const match = rows.find(f => CANON_FOOD_RE.test(String(f?.id || '')));
        if (!match) return { found: false, gtin };
        const sp = jParse(match.spec, {});
        return { found: true, gtin, item: { id: match.id, name: match.name, muscles: match.muscles, equip: match.equip || '', per100g: sp, allergens: parseAlgs(match.equip), src: sp.src || (match.id.startsWith('efsa:') ? 'EFSA' : 'USDA') } };
      },
      calc: async reqItems => {
        const { items, tot, alg, algHits } = await computeCanonicalItems(reqItems);
        return { items, tot, alg, algHits };
      },
      commit: async (payload = {}) => {
        if (payload.confirmed !== true) throw new Error('ERR_CONFIRM_REQUIRED');
        const { items, tot, alg, algHits, cfg } = await computeCanonicalItems(payload.items);
        const ts = Number.isFinite(+payload.ts) && +payload.ts > 0 ? Math.floor(+payload.ts) : Date.now();
        const day = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.day || '')) ? String(payload.day) : new Date(ts).toISOString().slice(0, 10);
        const key = /^meal_[A-Za-z0-9_-]+$/.test(String(payload.key || '')) ? String(payload.key) : `meal_${ts}`;
        const label = String(payload.label || 'Meal').trim().slice(0, 48) || 'Meal';
        const src = MEAL_SRC_OK.has(payload.src) ? payload.src : 'manual_confirmed';
        const photoHash = cfg.savePhoto === true && /^[a-f0-9]{64}$/i.test(String(payload.photoHash || '')) ? String(payload.photoHash).toLowerCase() : null;
        const meta = { ts, label, items, tot, alg, algHits, src, confirmedAt: Date.now(), ...(photoHash ? { photoHash } : {}) };
        const stmts = [
          ['INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,1)', [day, 'meal', key, tot.k, JSON.stringify(meta)]]
        ];
        if (tot.k > 500) {
          const bedMin = await typicalBedMin();
          if (bedMin != null) {
            const dt = new Date(ts), mealMin = dt.getHours() * 60 + dt.getMinutes();
            const deltaToBed = ((bedMin - mealMin) % 1440 + 1440) % 1440;
            if (deltaToBed > 0 && deltaToBed <= 180) {
              const offH = -Math.round((deltaToBed / 60) * 10) / 10;
              stmts.push([
                'INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,5)',
                [day, 'factor', `meal_late:${key}`, tot.k, JSON.stringify({ key, meal: label, off_h: offH, event_ts: ts, ts })]
              ]);
            }
          }
        }
        await bt(stmts);
        pub({ topic: 'db:changed', payload: ['daily_bio'] });
        pub({ topic: 'biometrics:daily', payload: { day, kind: 'meal', key, kcal: tot.k, tot, alg, algHits, src } });
        return { ok: true, day, key, kcal: tot.k, meta };
      }
    },
    notify: {
      deliver: async n => (!(n?.prio === 'urgent' || n?.bypassQuiet) && await isDnd()) ? { skipped: 'dnd' } : nf(mkN(n, false)),
      schedule: n => nf([].concat(n).map(x => mkN(x, true))),
      alarmSync: async (p = null) => {
        ap = p?.enabled ? { ...p } : null;
        await A.notify.cancel('pocket_alarm_*');
        if (!ap) return { scheduled: 0 };
        const m = Math.max(0, Math.min(1439, Number(ap.deadlineMin ?? 420))), mask = Number(ap.daysMask ?? 62), list = [];
        if (mask) {
          for (let day = 0; day < 7; day++) if (mask & (1 << day)) list.push(...mkAlarm(ap, day, nextTs(day, m)));
        } else {
          const now = new Date(), t = new Date(now);
          t.setHours(Math.floor(m / 60), m % 60, 0, 0);
          if (t <= now) t.setDate(t.getDate() + 1);
          list.push(...mkAlarm(ap, t.getDay(), t.getTime()));
        }
        if (list.length) await nf(list);
        return { scheduled: list.length };
      },
      cancel: async i => {
        const list = [].concat(i ?? []), ids = new Set(), pf = list.filter(x => String(x).endsWith('*')).map(x => String(x).slice(0, -1));
        if (pf.length) {
          for (const p of (await N?.getPending?.().catch(() => null))?.notifications || []) {
            const rid = String(p.extra?.id || '');
            if (pf.some(s => rid.startsWith(s))) { ids.add(p.id); jn.delete(rid); }
          }
          for (const [k, v] of jn) if (pf.some(s => k.startsWith(s))) { ids.add(v); jn.delete(k); }
        }
        for (const x of list) if (!String(x).endsWith('*')) { ids.add(hid(x)); jn.delete(String(x)); }
        return ids.size ? N?.cancel({ notifications: [...ids].map(id => ({ id })) }) : undefined;
      },
      liveActivity: s => P.LiveActivity?.update?.(s) || nf(mkN({ id: 'live:active', cat: 'live', prio: 'low', title: s?.title || 'Active', body: s?.body || '', actions: s?.actions, data: s }, false))
    },
    auth: {
      assumeRole: (tok, peerId) => resolveRole(peerId, tok),
      unlock: async (key, value) => { await P.NativeBiometric?.verifyIdentity({ reason: 'Unlock' }); const S = P.SecureStoragePlugin || P.Keychain; return value === undefined ? (await S?.get({ key }))?.value ?? true : (await S?.set({ key, value }), true); },
      passkey: async (mode, jsonOpts = {}) => {
        if (mode !== 'create' && mode !== 'get') throw new Error('invalid mode');
        const K = P.Passkeys || P.Passkey || P.CredentialManager || P.WebAuthn;
        const fn = K && (mode === 'create' ? (K.create || K.createPasskey || K.register) : (K.get || K.getPasskey || K.authenticate));
        if (!fn) throw new Error('passkey unavailable');
        const res = await fn.call(K, jsonOpts);
        return res?.credential || res;
      },
      sso: async (provider, scopes = []) => {
        if (provider === 'apple') {
          if (!P.SignInWithApple?.authorize) throw new Error('apple sso unavailable');
          const res = await P.SignInWithApple.authorize({ scopes: Array.isArray(scopes) && scopes.length ? scopes.join(' ') : 'email name' });
          const u = res?.response || res || {}, name = [u.givenName, u.familyName].filter(Boolean).join(' ') || u.name || null;
          return { provider: 'apple', idToken: u.identityToken || u.idToken || null, accessToken: u.authorizationCode || u.accessToken || null, refreshToken: null, user: { sub: u.user || u.sub || null, email: u.email || null, name } };
        }
        if (provider === 'google') {
          const G = P.GoogleAuth || P.GoogleSignIn;
          if (!G?.signIn) throw new Error('google sso unavailable');
          const res = await G.signIn({ scopes: Array.isArray(scopes) ? scopes : [] }), a = res?.authentication || res || {};
          return { provider: 'google', idToken: a.idToken || res?.idToken || null, accessToken: a.accessToken || res?.accessToken || null, refreshToken: a.refreshToken || null, user: { sub: res?.id || res?.sub || null, email: res?.email || null, name: res?.name || res?.displayName || null } };
        }
        throw new Error('unsupported provider');
      }
    },
    scan: { barcodeScan: sc, 'barcode.scan': sc, 'qr.scan': sc, scan: sc }, barcode: { scan: sc }, qr: { scan: sc }
  };

  const ls = [
    await N?.addListener?.('localNotificationActionPerformed', async e => {
      const ex = e.notification?.extra || {}, id = String(ex.id || e.notification?.id || '');
      const isA = /^ALARM/.test(e.notification?.actionTypeId || '') || id.startsWith('pocket_alarm_') || ex.cat === 'alarm' || ex.cat === 'alarmSoft';
      jn.delete(id);
      if (isA) {
        const aId = e.actionId === 'tap' ? 'dismiss' : e.actionId, ts = Date.now(), trigger = ex.trigger || 'deadline';
        let snoozes = Number(ex.snoozes || 0);
        const canSnz = aId === 'snooze' && ex.snooze !== 'off' && !(ex.snooze === 'single5' && snoozes >= 1);
        await A.notify.cancel(['pocket_alarm_snooze', ...(ex.dayIdx != null ? [`pocket_alarm_d${ex.dayIdx}_*`] : [])]).catch(() => {});
        if (canSnz) {
          snoozes++;
          await nf(mkN({
            id: 'pocket_alarm_snooze', cat: 'alarm', prio: 'urgent', bypassQuiet: true, title: 'Wake Up (Snooze)', body: 'Wake deadline reached',
            actionTypeId: ex.snooze === 'single5' ? 'ALARM_STRICT' : 'ALARM', at: ts + 3e5,
            data: { ...ex, trigger, snoozes }
          }, true))?.catch?.(() => {});
          return pub({ topic: 'native:action', payload: { id, actionId: 'snooze', type: 'alarm:snooze', ts, trigger, snoozes, data: ex } });
        }
        if (ap?.enabled && ex.dayIdx != null && (Number(ap.daysMask ?? 62) & (1 << ex.dayIdx)) && ex.deadlineTs) {
          const next = mkAlarm(ap, ex.dayIdx, ex.deadlineTs + 6048e5);
          if (next.length) await nf(next)?.catch?.(() => {});
        }
        return pub({ topic: 'native:action', payload: { id, actionId: 'dismiss', type: 'alarm:dismiss', ts, trigger, snoozes, data: ex } });
      }
      const isJ = e.notification?.actionTypeId === 'JITAI' || /^jitai[:_]/.test(id) || ex.cat === 'jitai';
      if (isJ) {
        const ts = Date.now(), snoozeMin = Number(ex.snoozeMin) || 15;
        const actionId = e.actionId === 'tap' ? 'DONE' : e.actionId, act = JITAI_ACT[actionId] || 'acted';
        const ruleId = ex.ruleId || id.replace(/^jitai[:_]/, '').split(':')[0];
        if (act === 'snoozed') {
          await nf(mkN({
            id, cat: 'jitai', title: e.notification?.title || 'Pocket', body: e.notification?.body || '',
            actionTypeId: 'JITAI', at: ts + snoozeMin * 6e4, ruleId, snoozeMin, data: ex
          }, true))?.catch?.(() => {});
        }
        if (!Object.keys(r.getPeers?.() || {}).length) {
          const day = new Date(ts).toISOString().slice(0, 10), lat = ex.firedTs ? Math.max(0, Math.round((ts - ex.firedTs) / 1e3)) : -1;
          await d.exec('INSERT OR REPLACE INTO daily_bio(day,kind,key,val,meta,prio) VALUES(?,?,?,?,?,9)',
            [day, 'jitai', `${ruleId}:${ts}`, lat, JSON.stringify({ act, snoozeMin, native: true, ts })]).catch(() => {});
        }
        return pub({
          topic: 'native:action',
          payload: { kind: 'jitai', id: ruleId, ruleId, notifId: id, act, actionId, action: `jitai:${act}:${ruleId}`, snoozeMin, ts, data: ex }
        });
      }
      const actionId = e.actionId === 'tap' ? 'OPEN' : e.actionId;
      pub({ topic: 'native:action', payload: { id, actionId, data: ex } });
    }),
    await (IAP?.addListener?.('transactionUpdated', async ev => { const g = normNativeTx(ev?.transaction || ev); if (g) await upsertGrant(g).catch(() => {}); })
      || IAP?.addListener?.('purchasesUpdated', async ev => { for (const x of (ev?.purchases || [ev])) { const g = normNativeTx(x); if (g) await upsertGrant(g).catch(() => {}); } }))?.catch?.(() => null),
    await P.App?.addListener?.('appUrlOpen', async ({ url = '' } = {}) => {
      try {
        const u = new URL(url), tok = u.searchParams.get('t') || u.searchParams.get('grant') || u.hash.replace(/^#(grant|role)=/, '');
        if (tok?.startsWith('pck1.')) await A.billing.importGrant(tok);
        else if (tok?.startsWith('pckr1.')) pub({ topic: 'rbac:token', payload: { token: tok } });
      } catch {}
    })?.catch?.(() => null)
  ].filter(Boolean);

  rx(async (m, p) => {
    const [n, f, a = []] = Array.isArray(m) ? m : [m?.ns, m?.fn, m?.args];
    const h = Object.hasOwn(A, n) && Object.hasOwn(A[n], f) && A[n][f];
    try {
      if (!h) throw new Error('denied');
      const rc = await resolveRole(p, m?.roleTok);
      guardRpc(rc, n, f, a);
      const passPeer = (n === 'rbac') || (n === 'auth' && f === 'assumeRole');
      let res = await (passPeer ? h(...a.slice(0, h.length - 1), p) : h(...a));
      if (n === 'db' && f === 'query' && rc.perms !== 255 && Array.isArray(res))
        res = res
          .filter(row => row?.k !== 'pin_hash' && row?.k !== 'rbac_priv' && row?.kind !== 'photo' && row?.kind !== 'meal_photo' && row?.kind !== 'grant')
          .map(row => {
            if (row?.k !== 'nutri_cfg') return row;
            const { endpoint, apiKey, token, ...safe } = jParse(row.v, {});
            return { ...row, v: JSON.stringify(safe) };
          });
      tx({ id: m?.id, res }, p);
    } catch (e) {
      tx({ id: m?.id, err: e?.message || 'denied' }, p);
    }
  });

  return {
    dispose: async () => {
      for (const ac of [...visAborts]) ac.abort();
      visAborts.clear();
      for (const id of [...gw]) await A.geo.stop(id);
      if (bleDev) await A.ble.disconnect().catch(() => {});
      for (const l of ls) await l?.remove?.();
      jn.clear(); peerRoles.clear(); ap = null; r.leave?.();
    }
  };
}
