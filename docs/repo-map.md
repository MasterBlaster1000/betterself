### features/endurance.js
Unified cardio training cartridge covering HR zones, live/interval recording, flexible Quiet-Hours-aware scheduling, quick logging, paginated CRUD, OSM map editing, running/multi-sport PBs, FIT/GPX/TCX I/O, Adaptive JITAI reminders, Master Profile / Staged JIT / Adaptive Refresh integration, Unified Cross-Platform Entitlements, Contextual Paywalls, Calendar deep-launch hooks, null-safe Energy/Macro/Hydration (&quot;Today's Fuel &amp; Fluid&quot;) badge integration, and Cryptographic RBAC.

Enforces kernel RBAC bitmasks (ctx.can: READ_BIO=1, READ_SESS=2, WRITE_PLAN=4, MESH_POST=8, WRITE_OWN=16) across all UI facets, SQLite mutations, and background alarms: owners (WRITE_OWN) control live recording, imports, profile calibration, and session CRUD; delegated coaches (WRITE_PLAN) can author and schedule interval workouts into catalog/schedule without mutating personal history or triggering local device alarms; read-only clinicians (READ_SESS) inspect telemetry, routes, PBs, and free session summaries with zero write surface.
Integrates with the Unified Entitlement Engine (ctx.entitle.gate / ctx.capabilities) and Contextual Paywall Placement: keeps live recording, BLE/GPS, PBs, OSM map editing, FIT/GPX/TCX import, and single-session basic summary export on the free tier, while gating single/active/date-range .GPX 1.1 (gpxtpx HR/cadence/power) and .TCX (lap splits) export behind opt-in:pro-lab (src: 'batch_export') with active-workout paywall immunity (state.cardioActive / state.cardioLive).
Reads HR zone and privacy settings directly from Master Profile (state.profile / kv_cfg('profile'), never duplicating cardio_prof), hydrates 14d median RHR from daily_bio when hr.rhr is null, gates zone setup via ctx.profile.ensure(['bio.birthYear','hr.max']) (plus ['hr.rhr'] for Karvonen HRR when no RHR history exists) with Talk-Test RPE fallback, and proposes HRmax (sustained 10s rolling HR &gt;= hr.max + 3) and LTHR (20m steady effort × 0.95 shift &gt;= 3 bpm) adaptive refreshes via ctx.profile.propose (with ctx.jitai / ctx.notify fallback).
Drives live cardio recording and compact-notation interval plans (catalog kind='interval', scheduled via ctx.sched.plan into schedule kind='cardio' with dur_m feeding the +500 ml/hr hydration offset) via ctx.clock, 5-zone Uint32Array accumulation, Edwards TRIMP, manual laps, audio ducking/cues, haptics, lock-screen liveActivity, singleton ckpt_active crash recovery, and 1-tap CR-10 RPE saving (sessions kind='cardio' with srpe feeding carb periodization) with automatic schedule reconciliation (done + sessionId marking or ctx.sched.rippleMissed).
Null-safely reads state.energyTarget (gated on READ_BIO, zero import/write coupling to physiology.js) to render today's compact carb-periodization badge (High-Carb Day / Base) and direct beverage hydration target (fluidMl) inside the active workout header and read-only clinician status bar.
Handles Unified Calendar deep-launch payloads via nav:change / state.pendingLaunch (launch.kind === 'cardio'): hydrates scheduled catalog intervals (applying optional spec.loadMul zone/rep/duration scaling), clears state.pendingLaunch, and stamps the exact sched_id row status:'done' + sessionId on save (persisted across ckpt_active crash recovery).
Routes scheduled daily cardio workout reminders through ctx.jitai.propose({ id: 'workout', ... }) with readiness-modulated copy (swapping high-intensity prompts to mobility/Z1 recovery when state.dailyReadiness?.tier === 'low'), auto-fulfills pending workout reminders via ctx.jitai.record('workout', 'acted') on completion, and relays notify:action / native:action outcomes back into JITAI telemetry.
Pairs a 2-tap quick workout logger with a SQL-paginated (LIMIT 25 OFFSET ?) filterable activity log, Home recent-activity widget, in-place sheet editing, 8-second deferred Undo deletion flushed deterministically on dispose(), paired SVG route/elevation plots, zero-library Web Mercator OSM slippy-tile map editing, sliding-window Haversine running &amp; multi-sport PBs (challenge:proof gated on MESH_POST and state.profile.privacy.cohortShare), and zero-dependency .FIT/.GPX/.TCX I/O.

### features/ingress.js
Unified sensor and wearable data ingress cartridge combining BLE HR/R-R streaming,
5-beat median HRV scoring, background GPS, single-pass wearable backfill, Master Profile auto-hydration,
smart BLE health alerts, Smart Alarm wake-to-HRV handoff, OAuth 2.0 SSO token reuse, Freemium Entitlement
hooks, RBAC guards, and Energy/TDEE provenance policies.

Owns a single-owner BLE GATT heart-rate connection (0x180d/0x2a37, optional battery 0x180f/0x2a19)
across Capacitor BLE, companion RPC, and Web Bluetooth with exponential-backoff reconnection, eliminating
hardware lock contention by feeding both live workout ble:hr telemetry and the 60–120s Morning HRV Capture
sheet (state.hrvMeta) from one stream while asserting state.hrvCaptureActive for paywall immunity.
Routes urgent mid-workout HR strap disconnect alerts (ble:drop, forceNative: true, covering cardio,
Kine, strength state.strWid, and active HRV capture) and daily deduplicated low-battery nudges
(&lt;15%, dedupKey: 'ble-batt:'+day) through ctx.notify.
Runs an inline 5-beat sliding-median artifact filter (&gt;20% deviation threshold) on live BLE captures and
unscored raw R-R rows in daily_bio (including PPG/CSV imports), enforcing 60s duration and 80% SQI hard
gates, flagging 80–85% SQI as low confidence, and emitting hrv:inspect (free diagnostic preview) when SQI &lt; 80%.
Captures pause-safe Haversine distance and jitter-filtered (&gt;=2m) elevation via companion.js geo.watch
(state.gpsApi), degrading strictly to navigator.geolocation + Screen Wake Lock (state.gpsWebFallback)
on web and resetting the anchor point across pauses to prevent distance spikes.
Executes un-gated free-tier single-pass wearable syncing (60d Day-1 historical backfill to unlock
physiology.js HRV baselines and AR(1) &quot;Aha-moment&quot; insight previews, 7d incremental thereafter) across
companion.js health hubs and OAuth providers (Oura, Google, Fitbit) in one db.batch(), reusing decrypted
Google OAuth 2.0 SSO grants from state.auth / auth:changed and Passkey PRF-encrypted kv_cfg('auth_tokens_enc').
Tags synced smart-scale body composition in daily_bio(day,'body','weight') with explicit meta.bfSrc
provenance (defaulting strictly to 'CONSUMER_BIA', promoting only validated 'DXA', 'BODPOD', or
'MULTI_FREQ_BIA' sources/models so consumer scales never unlock Katch-McArdle in physiology.js), and
stores wearable active calories strictly as passive session telemetry (activeKcalMode: 'passive')—never
emitted or persisted as additive daily TDEE offsets.
Auto-hydrates ONLY currently null Master Profile fields (bio.kg, bio.birthYear, bio.sex, hr.rhr)
via ctx.profile.patch(..., 'wearable') after wearable sync / backfill (never overwriting explicit values).
Integrates Unified Entitlement &amp; RBAC boundaries: gates Rear-Camera Optical PPG (hrv:ppg) behind
ctx.entitle.gate('opt-in:pro-lab', { src: 'hrv_ppg' }) at the lazy-load intent boundary, and enforces
WRITE_OWN (ctx.can(16)) so delegated clinician_ro and coach sessions cannot pair hardware, decrypt
SSO tokens, or mutate daily_bio / sessions / kv_cfg.
Closes the Smart Alarm wake loop on native:action (alarm:dismiss) reading state.profile (no separate
sleep_prefs row; fallback kv_cfg('profile')) when promptHrvOnWake is enabled and WRITE_OWN is permitted,
opening the Morning HRV Capture sheet immediately upon waking.

### features/nutrition.js
Consolidated Hydration, Progressive Nutrition &amp; Hybrid Meal-Plan Solver (Modes 1–3).

Owns hydration logging, meal photo/text check-ins, deterministic Vision-Assisted
food matching, pantry expiry tracking, adaptive TDEE &amp; macro planning, a
zero-cloud Two-Stage Hybrid Constraint Solver (1–7 day meal plans, EU 14 + US 9
allergen/diet/equipment bitmasks, batch-cook leftover scheduling, Beam Search +
bounded 0.5×–2.5× coordinate descent, &lt;300 ms One-Tap Swap, meal/day locking,
manual dining-out entries, Weekly Calorie Banking re-solve), ISO 4217 grocery
budgeting, and precision micronutrient/GI-GL scoring behind kv_cfg('nutr_cfg')
(1 = Essentials, 2 = Adaptive Planner &amp; Macros, 3 = Precision Nutrition).
Fits into the microkernel as a zero-import, independently mountable ES2026
cartridge exporting init(ctx). Registers five UI facets via the multi-facet ABI
(Home nutrition widget at prio 2, Body → nutrition-tab, and quick actions
act-water, act-meal, act-barcode) with zero direct imports from siblings.
Integrates passively through the shared 6-table SQLite spine (sessions,
daily_bio, catalog, schedule, kv_cfg; leaves vault_items untouched):
reads sessions and schedule (cardio/strength) to bump hydration targets
(+500 ml/hr), flag training days (&gt;=20 min) per date for macro splits, and
anchor optional pre/post-workout snacks; reads daily_bio body weights (7d
median) for Mifflin-St Jeor and Day-21+ damped adaptive TDEE (±150 kcal/wk);
reads daily_bio sleep rows for 7d median bedtime; delegates barcode scans to
mobile/companion.js via ctx.mesh.rpc('scan', 'barcodeScan', []) with web
BarcodeDetector/prompt fallback; exposes OPFS photos and daily_bio rows to
vault.js backups and clinician summaries automatically.
Architectural notes: deterministic zero-cloud pipeline—food matching uses a
32×32 OffscreenCanvas HSV hue-bin profile weighted by pantry stock and recent
meals; EXIF/GPS metadata is stripped via createImageBitmap → OffscreenCanvas
WebP (max 1024px, q=0.82); transitive sub-ingredient closure propagates EU 14 +
US 9 allergens onto 28 seeded foods, 6 curated recipes, and 240+ procedurally
assembled canonical recipes whose macros/cost derive strictly from ingredient
grams; Mode 2 binds chips to visual anchors (palm 120g, fist 150g, cupped 80g,
thumb 20g) or exact grams; Mode 3 packs sex-stratified EFSA (PRI/AI), USDA
(RDA/AI), and UL thresholds for 18 nutrients into Float32Arrays for NRF9.3-style
Nutrient Density Score (0–100) and optional GI/GL tags (nutr_cfg.giOn).
Side effects &amp; lifecycle: idempotently seeds 28 foods and 6 curated recipes into
catalog (INSERT OR IGNORE) on boot; mutates daily_bio (water, meal,
tdee, nutrition), catalog (food, pantry), schedule (meal_plan,
batch_cook), and kv_cfg (nutr_cfg); auto-deducts logged food grams from
matching pantry rows; auto cross-tags meals logged 0–3h before typical bedtime
as daily_bio('factor', 'meal'); writes EXIF-stripped WebP blobs via
ctx.assets.put; updates state.nutritionToday; emits biometrics:daily,
nutrition:plan, and coalesced db:changed tags via ctx.db; subscribes to
db:changed; uses ui.toast (with −250 ml undo) and prompt() only for web
barcode fallback; clears local photoUrls map in dispose() / defer().

### features/physiology.js
Systemic physiology, readiness, 3-tier load, AR(1) statistical insights, HRV, circadian sleep, Smart Alarms &amp; Wake-Window Policy, body composition, steps, 12-muscle recovery, Energy/Macro/Hydration Target Engine (Bootstrap + Adaptive TDEE Loop + Nutrition Plan integration), Human-in-the-Loop Vision-Assisted Meal Capture (strictly zero-hallucination USDA FDC / EFSA canonical resolution, deterministic macro/allergen math, mandatory confirmation sheet), Unified Cross-Domain Interactive Calendar (Month/Week/Agenda, Home 7d mini-strip, drag/touch reschedule + block shift, auto-reconcile, readiness-aware auto-adapt, Day-Inspector sheet, nav:change deep launch, RFC 5545 .ics export), Flexible Scheduling, Master Profile / Staged JIT / Adaptive Refresh integration, Unified Entitlements, RBAC, Paywall Placement, and Pricing Localization cartridge.

Consumes Master Profile (state.profile / ctx.profile) replacing standalone sleep_prefs, step_cfg, and report_mute kv_cfg rows (goals.steps, goals.streak, goals.sleepMin, goals.wakeTargetMin, goals.sleepMask, goals.sleepRem, goals.windMin, goals.windDownMin, goals.alarm, privacy.reportMute, bio.cycleTrack, bio.kg, bio.sex, bio.age, bio.hCm, hr.rhr).
Implements the Energy, Macro &amp; Hydration Target Engine over existing daily_bio (kind='body', kind='intake', kind='nutrition', kind='meal'), sessions, schedule (including kind='meal'), and kv_cfg('energy_cfg') with zero new SQLite tables: validity-gated Katch-McArdle (bfSrc IN ('DXA','BODPOD','MULTI_FREQ_BIA')) vs Mifflin-St Jeor BMR, Anti-Double-Count TDEE policy, clamped goal offsets &amp; physiological floors, BMI &gt;= 30 reference-weight macro/beverage allocation, optional iso-caloric +15% high-sRPE carb periodization, explicit direct-beverage hydration labeling, and the Day 21+ Closed-Loop Adaptive TDEE engine (Days 1–7 stabilization exclusion, &gt;=11/14 complete food days + &gt;=6 weigh-ins with &gt;=3 per 7-day half sufficiency gate, alpha=0.35 EMA clamped to +/-150 kcal, and 14-day Apply / Keep Current check-in card), publishing state.energyTarget and state.bodyMed7Kg.
Enforces Zero-Hallucination Vision-Assisted Meal Capture over existing catalog(kind='food'), daily_bio(kind='meal'), kv_cfg('nutri_cfg'), and opt-in vault_items(kind='meal_photo'): triggers cv:meal -&gt; listens to meal:proposed, strips every non-proposal key (discarding any freehand CV/LLM kcal or macro numbers), resolves items deterministically against verified USDA FoodData Central / EFSA records, blocks commit on any unresolved item, highlights EU-14 / FDA-9 allergen flags against user exclusions, and requires explicit one-tap user confirmation via editable portion-slider sheet before committing to daily_bio and rolling up into daily_bio(kind='intake', key='food').
Integrates features/nutrition.js over the 6-table spine: reads daily_bio(kind='nutrition'), daily_bio(kind='meal'), and schedule(kind='meal') during sleep/readiness/calendar passes, auto-tags heavy dinners (kcal &gt;= 600 within 3h of bedtime) inside sleep-factors (daily_bio kind='factor'), supplies 7d median bodyweight (state.bodyMed7Kg / state.energyTarget.wKg) for nutrition target defaults, reflects 7d weekly energy adherence across Readiness/Fuel/Calendar views, and reacts to nutrition:plan events.
Gates circadian reminder toggles via ctx.profile.ensure(['goals.wakeTargetMin', 'goals.sleepMin']) and surfaces inline ctx.profile.ensure(['bio.cycleTrack'], { mode: 'inline' }) once when bio.sex === 'f'.
Dispatches ctx.profile.propose(...) on &gt;=4 bpm 14d RHR shift (hr.rhr), &gt;=3% or &gt;=2 kg 7d median weight drift (bio.kg), 28d step-goal drift (goals.steps: &gt;125% or &lt;65%), and &gt;45m 28d circular wake-target drift (goals.wakeTargetMin).
Computes strictly partitioned (metric:method) HRV baselines (state.hrvReadiness), 5-signal daily readiness (state.dailyReadiness), 3-tier cross-modality load (state.cardioLoad), and 28d-gated lag-1 AR(1)-prewhitened Fisher-z + Benjamini-Hochberg FDR insights (state.loadInsights).
Owns the Unified Cross-Domain Interactive Calendar, Unified Cross-Platform Entitlements (ctx.entitle), cryptographic RBAC bitmasks (ctx.can), JITAI nudge delegation (ctx.jitai), Smart Alarms &amp; Web Nightstand fallback, HRV/Sleep/Body/Steps suites, and bilateral 12-muscle anatomy/recovery engine.

### features/training.js
Unified resistance training and guided Kine movement engine integrating a procedural 1,038+ catalog, set/RIR/plate/rest logging, adaptive Kine playback, casting, Master Profile (state.profile, ctx.profile), Staged JIT capture (ensure), Adaptive Refresh checks (propose), Flexible Scheduling (ctx.sched), Adaptive JITAI Reminder Engine (ctx.jitai), Calendar Deep-Launch (state.pendingLaunch / nav:change), 1RM analytics, Smart Notification Delivery, Unified Cross-Platform Entitlements (ctx.entitle), Cryptographic RBAC (ctx.can), Workout-Active Immunity Paywall Placement, Localized Pricing cues (state.priceQuote), and read-only state.energyTarget Fuel &amp; Fluid header badges.

Synthesizes 1,020+ resistance exercises from a biomechanical grammar (12 Implements x 7 Angles x 16 Roots) alongside 19 core Kine movements and custom user lifts (catalog kind='custom' with canonical 12-muscle keys and RBAC-guarded opt-in mesh publishing), reading all settings exclusively from state.profile (kv_cfg('profile'), never kine_cfg) with live state.athleteConstraints equipment/injury swap flags and staged JIT calibration onboarding.
Runs active strength sessions (state.strWid, state.strUnit, state.trainingActive) with ENDURANCE_SET (&gt;12 reps) clamping, paired RIR/RPE (10 - rir), supersets, tempo, notes, HTML5 drag-and-drop exercise reordering, inline greedy IWF plate-stack &amp; 4-step warm-up ramp sheets, entitlement-gated cv:open Form Review triggers (opt-in:studio with compact mid-workout sheet immunity), null-safe read-only state.energyTarget carb-periodization &amp; direct beverage hydration pills (zero import/write coupling to physiology.js), and ctx.clock Worker rest countdowns synchronized with liveActivity and urgent multi-channel ctx.notify.send alerts (NEXT/+30s) + notify:action tap-backs.
Builds readiness-modulated Kine plans (kv_cfg('kine_plan')) across bodyweight, mobility, balance, core, and active-aging archetypes with Compendium METs session kcal estimates (hydrating 7d median daily_bio weight before prompting bio.kg; anti-double-count: session estimates are never added onto TDEE), flexible prio: 3 scheduling via ctx.sched.plan, interval playback (state.kineActive) with live skip/swap &amp; kine:cv-rep sync, visibility/blur auto-pause, a cosine-interpolated 2D stick-figure &lt;canvas&gt; with Presentation/AirPlay/remote casting, and ambient audio / youtube-nocookie playback routed through ctx.audio.gainNode.
Handles Unified Calendar deep-launches via nav:change / state.pendingLaunch ({ kind:'strength'|'kine', tpl_id, sched_id, spec }), hydrating scheduled templates/plans with optional spec.loadMul scaling and stamping the matching schedule row status:'done' (sessionId) on workout save.
Enforces bitmask RBAC (PERM.BIO=1, SESS=2, PLAN=4, MESH=8, OWN=16, SEC=32): permits delegated 'coach' (ctx.can(4)) to author templates (catalog kind='tpl') and schedule/ripple mesocycles (schedule), locks 'clinician_ro' (ctx.can(3)) to read-only analytics, gates active set/session deletion, workout completion, and profile/injury edits on 'owner' (ctx.can(16)), and gates Camera Studio (opt-in:studio) and team cohort program publishing (role:mint) with localized pricing metadata.
Proposes adaptive profile refreshes via ctx.profile.propose for 21d active injury staleness (prio 1), 1RM / 8+ week overload tier progression (prio 2), and &gt;40% 14d exercise swap rate or 90d equipment staleness (prio 3).
Side effects: Writes to sessions, catalog, schedule, kv_cfg (profile via ctx.profile, kine_plan, str_favs), and vault_items (kind='proof'), invokes ctx.profile, ctx.sched, ctx.jitai, ctx.notify, and ctx.entitle, emits training:load, cv:open, paywall:open, and challenge:proof, attaches document visibility/blur listeners, and releases timers, rAF loops, wake locks, audio nodes, and cast streams in dispose().

### features/vault.js
Vault, Identity, Master Profile &amp; Day-0 Staged Onboarding, 30d Persona Evolution Refresh, Unified Cross-Platform Entitlements, Cryptographic RBAC, Contextual Paywall &amp; 3-Tier Pricing Localization, W3C WebAuthn Level 3 Passkeys (PRF HKDF key derivation &amp; Signal API), OAuth 2.0 PKCE/Native SSO (Google, Sign in with Apple), Guest Preview Privacy Cloak &amp; 45-Day Correlated Biophysical Seeder (including BF% provenance, intake/fluid logs, vision-confirmed canonical meal sample, nutrition plan/pantry/adherence, nutri_cfg &amp; energy_cfg), Vision Meal Capture privacy/allergen config (cvMode, zeroRetention, cvUrl, savePhoto, allergens), Smart Notifications, Adaptive JITAI Reminders, Flexible Scheduling &amp; Quiet Hours preferences, OPFS storage telemetry, Passkey/PIN/biometric EXIF-stripped photo gallery, zero-cloud Store-ZIP backup/restore, and clinician summary exporter (with Nutrition, Logged Intake/Macro Split/Protein g/kg/Vision-Confirmed Meals, Meal Plan Adherence &amp; Energy Balance block).

Manages the version-1 Master Profile (kv_cfg('profile'), state.profile, ctx.profile), launches a 2-step (&lt;20s) Day-0 onboarding modal when !state.profile.persona (Persona, Units, optional 60d wearable backfill, skippable birth year + equipment preset with 'day0' provenance and Tanaka 'default' HRmax bootstrap), exposes a collapsible &quot;Master Profile&quot; editor with provenance badges (wearable/passive/manual/jit/day0/default), and monitors 30d+ session history on db:changed (sessions) to trigger ctx.profile.propose('persona', ...) when &gt;35% of recent sessions fall outside the current persona focus.
Verifies offline cryptographic pck1.&lt;claims&gt;.&lt;sig&gt; capability grants (Ed25519 / ECDSA P-256 against #app entitlementPubKey) and StoreKit 2 / Google Play Billing companion transactions in vault_items(kind='grant'), computes P2P CRDT grant unions with offline grace windows (exp + grace), ingests #grant= / #role= URL hashes, and preserves ethical downgrade data sovereignty (local SQLite history, Store-ZIP backups, and clinician reports remain permanently free).
Enforces bitmask Role-Based Access Control (owner, coach, clinician_ro, member, guest) across vault UI and write actions, and mints/revokes WebCrypto-signed time-boxed clinician_ro (free) and coach (role:mint gated) delegation links stored in vault_items(kind='role').
Hosts the non-hostile Contextual Paywall Sheet (paywall:open) with Workout-Active Immunity (cardioActive / kineActive / strWid), 24-hour soft-teaser snoozing (kv_cfg('paywall_snooze')), offline pck1 license redemption, and 3-tier localized pricing: (1) native StoreKit 2 / Play Billing storefront RPC (billing.catalog/purchase/restore with allowExternalLink compliance), (2) 7-day cached Web Merchant-of-Record PPP/VAT quote (kv_cfg('price_quote')), and (3) offline deterministic 12-currency Intl timezone/locale PPP estimation.
Manages offline-verifiable WebAuthn L3 Passkeys (kv_cfg('auth_creds')) with local ECDSA P-256 assertion checks, prf HKDF-SHA256 derivation of in-memory AES-GCM-256 vault keys and optional deterministic Trystero room secrets, Conditional UI autofill, and Signal API credential hygiene, paired with Google &amp; Sign in with Apple OAuth 2.0 PKCE / native companion.js SSO (kv_cfg('auth_session'/'auth_tokens_enc'), state.auth, auth:changed).
Integrates Guest Preview Mode (ctx.guest, ctx.prefs, guest:changed) for unpaired cold-start onboarding (guest.autoOfferUnpaired) and 1-tap owner Vault Privacy Cloaking: zeroes unlocked PIN/PRF/RBAC secrets and photo object URLs on transition, cloaks billing/credentials/vision endpoint URL and the Photo Vault with interactive placeholder silhouette comparison cards, and seeds 45 days of statistically coupled AR(1) HRV/sleep, 320s research/75s ectopic R-R traces, 5.25 km loop GPS tracks, multi-sport sessions, progressive strength sets, steps, body composition (tagged bfSrc:'CONSUMER_BIA'), daily food/fluid intake, a canonical USDA-backed vision_confirmed meal entry, nutrition plan adherence logs, expiring pantry items, batch-cook/leftover/locked meal schedule slots, 12-muscle soreness data, canonical kv_cfg('profile'), kv_cfg('nutri_cfg'), and kv_cfg('energy_cfg').
Surfaces Trystero room pairing (plus 1-tap PRF room-key derivation), manual outbox flushing with dead-letter quarantine badge (state.deadLetters), colorScheme theme switching, live OPFS quota bars comparing snap.sqlite mirror usage against media assets, entitlement-aware opt-in pack toggles (window.pocketPlug.togglePack, dynamically including opt-in:nutrition when declared as opt-in in #app), and 4 one-tap athlete persona presets updating packs and ctx.prefs (home_widgets).
Embeds collapsible &quot;Vision Meal Capture&quot; (On-Device vs Zero-Retention remote endpoint, savePhoto default Off zero-retention toggle with OPFS meal_photo purge, EU-14/FDA-9 allergen exclusion chips, and &quot;Snap Meal&quot; cv:meal trigger), &quot;Smart Reminders (JITAI)&quot;, &quot;Notifications&quot;, and &quot;Quiet Hours &amp; Scheduling&quot; panels configuring JITAI caps/cooldowns/resets, 5-channel delivery toggles, DND override, &quot;Send Test Alert&quot; via ctx.notify, Quiet Hours &amp; Sleep Window auto-sync, gap buffers, conflict shifting, critical bypasses, and missed-workout rippling via ctx.sched.
Secures progress photos (vault_items kind='photo') behind owner RBAC (VAULT_SEC), Passkey PRF unlock, native companion biometric Keychain unlock, or fallback SHA-256 PIN (kv_cfg('pin_hash')) with destructive PIN-reset purge, client-side WebP EXIF/GPS stripping, CSS clip-path comparison slider, and opt-in backup manifest toggle (privacy.photoBackup, gating both photo and opt-in meal_photo blobs).
Discovers all user tables dynamically via sqlite_master (FK-safe order) to bundle JSON dumps (including canonical nutrition recipes, pantry stock, meal plans, and nutri_cfg; excluding auth_tokens_enc, rbac_keypair, active_role_sess, and non-owner photo/meal_photo rows) and OPFS media into a zero-dependency Method-0 STORE .zip archive with bitwise CRC32, downloads raw snap.sqlite binaries via companion RPC, restores .zip/.json backups idempotently, and exports 30–90d read-only clinician summaries (including Nutrition, Mean Daily Intake, Protein g/kg, Macro Split, Vision-Confirmed Meal count, Meal Plan Adherence/Budget/Banking &amp; Energy Balance reading kv_cfg('energy_cfg'), kv_cfg('nutri_cfg'), trailing daily_bio(kind='intake'|'nutrition'|'meal'), and upcoming race/taper milestones from schedule) as standalone .html or hidden @media print &lt;iframe&gt; PDF printouts.
Side effects: Reads/writes kv_cfg, vault_items, all discovered tables, sessionStorage.pk_oauth, ctx.prefs, and OPFS assets; requests optional Notification permission; zeroes unlocked PIN buffers, in-memory CryptoKey/PRF/RBAC secrets, closes active modals/sheets, revokes photo object URLs, and locks the gallery inside dispose() and on guest:changed.

### mobile/companion.js
Zero-cloud Capacitor mobile companion bridge uniting encrypted local FastSQL SQLite,
Unified Cross-Platform Entitlements (StoreKit 2 / Play Billing + Ed25519 pck1 grants), cryptographic RBAC,
localized storefront pricing, and native device plugins over Trystero WebRTC.

Operates as the physical mobile runtime boundary (pocket-companion), opening an encrypted local SQLite database
(pocket.db) via FastSQL, bootstrapping/migrating the 6-table spine (including Flexible Scheduling columns
start_m, dur_m, prio on schedule), and hosting a password-protected Trystero peer room with a strict
RBAC-enforced allowlist RPC dispatcher (db, billing, rbac, haptics, geo, ble, health, notify, auth, scan/barcode/qr).
Unified Entitlement Engine &amp; Tier-1 Pricing Localization (billing.*): Queries native StoreKit 2 / Google Play Billing
catalogs for authoritative storefront currency, localized displayPrice, intro/trial eligibility, and regional external-link
compliance flags (EU DMA / storefront policy, with deterministic 12-currency Intl + PPP offline fallback); executes native
purchases/restores (with live-workout interruption immunity for soft triggers); verifies offline Ed25519 (pck1.*) Web MoR
license grants (pocket://grant deep-link + RPC import); enforces 14-day offline grace windows and ethical non-destructive
downgrades while syncing vault_items(kind='grant') across paired Trystero peers.
Cryptographic RBAC (rbac.* + SQL/RPC boundary guard): Verifies vendor (pck1.*) and zero-server owner-minted (pckr1.*)
capability tokens (owner, coach, clinician_ro, admin, member, guest) against vault_items(kind='role') revocation
tombstones. Keeps clinician_ro 30–90d medical sharing free while gating coach/admin delegation minting on role:mint;
enforces read-only queries for clinician_ro, restricts coach writes strictly to catalog/schedule, and isolates
vault_items (photo/grant) and kv_cfg('pin_hash') secrets from non-owner peers.
Hardware &amp; Smart Notifications: Haptics, BackgroundGeolocation + fallback Geolocation, optional native Capacitor BLE
(0x180d/0x2a37 HR + R-R + 0x180f battery) bridge, single-pass 30–60d HealthKit/Health Connect/WearOS/Garmin/Pedometer
backfill preserving strict rmssd vs HealthKit sdnn isolation, biometric Keychain unlock, WebAuthn Level 3 passkeys,
Apple/Google SSO, barcode/QR scan, and Multi-Channel Smart Notifications (exact wake-window alarms, DND checks, Live Activity,
and Adaptive JITAI interactive actions with offline daily_bio telemetry persistence).

### opt/cohort.js
Lazy-loaded (defaultBundle: false, opt-in:social, entitle: 'cohort:access') P2P social cartridge providing cursor-paginated Cohort Chat, signed zero-server QR invites, Cohort RBAC (cohort:admin / cohort:member / cohort:guest with ECDSA P-256 revocation tombstones and signed goal updates), Viral Join vs Paid Host entitlement gating (role:mint -&gt; localized paywall:open), cooperative proof-verified leaderboard, Passkey/SSO identity binding, and 60s burst-coalesced cohort-chat smart notification delivery.

Remains hidden from the default solo-athlete dock unless an active cohort (state.cohortId) is joined or opt-in:social is enabled in ctx.capabilities.
Enforces Viral Join Asymmetry: joining an existing cohort via a signed QR/link invite (cohort:join or #role=) grants cohort:member or cohort:guest access on the free tier, whereas &quot;Create Cohort&quot; and &quot;Invite as Coach/Admin&quot; gate behind ctx.entitle.gate('role:mint', { src: 'cohort_host' }, ...).
Enforces Cohort RBAC and kernel ctx.can(mask) boundaries: MESH_POST (8) is denied for cohort:guest and revoked peers across UI, chat, and challenge:proof signing/ingestion; cohort goal edits, admin invite minting, and ECDSA-signed peer revocations are restricted strictly to cohort:admin.
Resolves verified state.auth.user (sub and display name) on auth:changed to pre-label cohort chat messages and bind challenge:proof HMAC-SHA256 digests to a stable identity when signed in, degrading seamlessly to anonymous local actor IDs when signed out.
Implements keyset-paginated Cohort Chat (vault_items kind='chat', 50 messages per page via &quot;Load older messages&quot;), real-time Trystero mesh.publish('chat') sync, and a localStorage-backed unread dock badge cleared automatically when viewing chat.
Exposes the &quot;Share Cohort QR&quot; modal packing signed { cid, key, role, exp, iat, apub, sig } payloads via ctx.share.packLink (aprv included strictly for role: 'admin'), sanitizing the QR SVG through DOMParser('image/svg+xml') and ctx.ui.slotSvg, showing a truncated URL preview, and copying the full link to the clipboard.
Renders a cooperative team-goal (shared distance and active minutes) and personal consistency-league leaderboard with raw PR rank sorting gated behind an explicit toggle; signs challenge:proof drafts via HMAC-SHA256 (crypto.subtle) and verifies/witnesses incoming non-revoked peer proofs idempotently in vault_items (kind='proof').
Routes incoming peer chat messages (coalesced over a 60s burst window) and cooperative team-goal completions through ctx.notify.send into the grouped cohort-chat channel (cat: 'social'), and navigates to cohort-chat / cohort-board on notify:action.
Side effects: Writes chat, proof, goal, and role/revocation records to vault_items, broadcasts over ctx.mesh, reads/writes localStorage cursor/actor/cohort keys, schedules a 60s chat coalescing timer, and clears pending notification timers, cached private keys, and any open invite modal in dispose().

### opt/cv-studio.js
Lazy-loaded (defaultBundle: false, opt-in:studio) camera studio uniting an OffscreenCanvas pose Worker, joint-angle voice coach, headroom-safe OPFS form-review recorder, and opt-in zero-hallucination vision meal capture (cv:meal -&gt; meal:proposed) with unified entitlement, RBAC, and graceful mid-set expiry handling.

Requests webcam permissions strictly on explicit user tap, cv:open, or cv:meal, sharing one MediaStream across live pose estimation and video recording; spawns an inline OffscreenCanvas Web Worker transferring zero-copy ImageBitmap frames and runs a 3-second luma (16x16 mean 35..235) and landmark margin (0.05..0.95) gate that degrades cleanly to timer-only workout playback on failure.
Evaluates 3-point atan2 joint angles (wired identically to a manual 40–180° test slider) through an eccentric (&lt;95°) / concentric (&gt;160°) Schmitt trigger to count reps and tempo (state.cvReps, kine:cv-rep), delivering tone- and voiceURI-configured coaching cues (kv_cfg('kine_cfg')) via ctx.audio.duck + ctx.audio.say with a silent toggle.
Streams MediaRecorder WebM form clips into OPFS cv_clips/ (tmp_&lt;ts&gt;.webm promotable to keep_&lt;ts&gt;.webm), blocking recordings at the 150 MB cap or below 64 MB free origin headroom to protect snap.sqlite OPFS mirroring, with live quota bars, playback, download, and purge controls.
Meal Capture (cv:meal -&gt; meal:proposed): Opens a plated-meal viewfinder (26 cm plate guide ring + file upload fallback) supporting opt-in kv_cfg('nutri_cfg').cvMode ('on-device' Worker plate-area segmentation / optional ctx.mealModel hook, or 'zero-retention' EXIF/GPS-stripped 512px WebP POST to HTTPS nutri_cfg.visionUrl). Strictly sanitizes output to { label, grams, volMl, conf, bbox? } (dropping any calorie, macro, or allergen keys), never writes to SQLite, closes the ImageBitmap and stops camera tracks immediately, and enforces zero retention unless nutri_cfg.savePhoto === true.
Entitlement &amp; RBAC: Requires ctx.entitle.has('opt-in:studio') &amp;&amp; ctx.can(16) only to start new camera coach, recording, or meal-vision sessions (routing unentitled taps through ctx.entitle.gate to the paywall sheet with explicit/workout-active metadata). Gracefully lets an active set/clip finish before stopping the camera if access lapses mid-session, preserves full owner playback/download/delete sovereignty over existing keep_*.webm clips after downgrade, and locks camera/private clips/writes when ctx.can(16) is denied (coach/clinician_ro).
Side effects: Acquires camera hardware, spawns Web Workers, writes/deletes OPFS cv_clips/ files (and content-addressed EXIF-stripped meal WebP blobs via ctx.assets.put only when nutri_cfg.savePhoto === true), persists voiceURI to kv_cfg, and auto-purges unkept tmp_* clips whenever workouts end and inside dispose() alongside full track, recorder, speech, Worker, request, and URL teardown.

### opt/hrv-lab.js
Lazy-loaded (defaultBundle: false, opt-in:pro-lab) HRV research cartridge for optical camera PPG, interactive beat-override inspection, and 5-minute nonlinear/spectral DSP.

Implements Tier 4 rear-camera torch optical PPG using a 1x1 OffscreenCanvas GPU downsampler over requestVideoFrameCallback, enforcing a pre-timer finger-coverage/SQI gate, 280ms refractory peak extraction, automatic disablement if sustained frame rate drops below 24 fps, and raw R-R persistence to daily_bio (rmssd:ppg) for downstream scoring by features/ingress.js.
Mounts an on-demand hrv:inspect modal sheet plotting raw R-R intervals as SVG vertices; rejected captures open in read-only diagnostic preview on free, while editing/saving artifact overrides requires opt-in:pro-lab and WRITE_OWN (ctx.can(16)).
Analyzes qualifying stationary captures (durS &gt;= 300 and sqi &gt;= 95) for the active baseline, computing SDNN, pNN50, algebraic Poincaré SD1/SD2 with a scatter ellipse SVG, DFA alpha-1 (linearly detrended boxes n = 4..16), and 4 Hz Hann-windowed bounded-DFT LF (0.04–0.15 Hz) and HF (0.15–0.40 Hz) spectral power with PSD plotting and ECG/respiratory-confounding disclaimers.
Entitlement &amp; RBAC: Integrates ctx.entitle (opt-in:pro-lab, { src: 'hrv_lab' }) and ctx.can bitmask (READ_BIO=1, WRITE_OWN=16); handles hrv:ppg, hrv:inspect, biometrics:daily, db:changed, and backup:restored; cleans up tracks, callbacks, and sheets in dispose().

### web/kernel.js
Microkernel substrate, multi-facet cartridge loader, dock shell,
UI layer, P2P mesh transport, offline SQLite outbox sync, Unified Cross-Platform
Freemium Entitlement Engine (ctx.entitle, state.entitlement, entitle:changed),
Cryptographic RBAC &amp; SQLite Boundary Guard (ctx.rbac, ctx.can, state.activeRole,
rbac:changed), Contextual Paywall &amp; 3-Tier Pricing Localization Engine (paywall:open),
Flexible Scheduling Engine (Quiet Hours Enforcement, Conflict Resolution &amp; kind='meal'
lane isolation with locked-slot protection), 5-channel Smart Notification Delivery router,
Adaptive JITAI Reminder Engine (ctx.jitai), Master Profile, Staged Capture
(Day-0 -&gt; JIT) &amp; Adaptive Refresh Engine (ctx.profile, state.profile,
state.refreshQueue, derived state.cardioProf / state.athleteConstraints /
state.nutriProf with EU-14 + US-9 allergen, diet &amp; equipment bitmasks), OAuth/Passkey
auth boot substrate (ctx.config.auth, state.auth, state.authCallback,
auth:changed), and Guest Preview I/O Virtualizer (ctx.guest, ctx.prefs, ctx.opfs,
state.guestMode, guest:changed).

Boots from the declarative JSON manifest inside #app, applies document.title and
ctx.prefs ui_theme (colorScheme), resolves ctx.config.auth and ctx.config.billing,
intercepts &amp; scrubs OAuth callback params plus #grant= / #role= capability tokens from
the URL, ingests ?guest=1, ?view=, ?act=, and #share= payloads, sweeps stale
guest_* OPFS directories, and bootstraps the canonical 6-table SQLite spine (sessions,
daily_bio, catalog, schedule, kv_cfg, vault_items) supporting features/nutrition.js
(catalog recipe/pantry, schedule meal, daily_bio nutrition, kv_cfg('nutri_cfg'),
and canonical nutrition:plan boundary events).
Hydrates versioned Master Profile kv_cfg('profile') into state.profile with live
van.derive projections (state.cardioProf, state.athleteConstraints, state.nutriProf),
provenance precedence, contextual JIT sheet/inline prompts (7d snooze), and workout-immune
Adaptive Refresh banners (72h global cooldown, 30d field snooze, 8s Undo rollback).
Verifies offline Ed25519 (pck1.) and paired-companion HMAC-SHA256 (pckh.) grants
stored in vault_items(kind='grant') with offline grace windows and CRDT set union across
StoreKit 2, Google Play Billing, and Web MoR checkouts, while preserving read/export access
on subscription lapse.
Enforces bitmask RBAC (owner, coach, clinician_ro, plus cohort admin/member/guest)
via self-sovereign Ed25519 (pckr.) capability tokens and revocation tombstones in
vault_items(kind='role'), guarding ctx.db reads/writes and ctx.assets mutations.
Intercepts unentitled lazy module triggers and gated facets with workout-active immunity,
24-hour soft-teaser snoozing, viral free cohort-join asymmetry, and 3-tier localized pricing
(Native StoreKit/Play RPC -&gt; cached 7d Web MoR PPP/VAT quote -&gt; offline 12-currency Intl PPP).