### cart/kinetic.js
Kinetic orchestrator (Cardio, Strength, Kine).
Responsibility: Polymorphic Session VM, intervals, 1038+ catalog, PBs, OSM/FIT/GPX/TCX I/O, paginated CRUD, deep-launch, JITAI, Fuel badge.
Side effects: Spine writes; liveMask/clock/audio/wake/cast/visibility; emits training:load, challenge:proof, cv:open; full cleanup on dispose().
Context: Logical cartridge 2/5; core/kernel.js enforces RBAC, entitlements, paywall immunity &amp; refreshes declaratively.
Dependencies: ctx ABI; lazy @std/{geo-codec,osm-svg,str-kine}, @pack/{lift-grammar,kine-moves}; zero sibling imports.

### cart/soma.js
Bio-ingress, physiology, fuel solver &amp; calendar orchestrator (cartridge 3/5).
Responsibility: BLE/GPS/wearables, HRV/readiness/AR(1)/12-muscle, TDEE/Modes 1-3, vision meals, Calendar.
Side effects: SQL/OPFS/state/liveMask/UI/bus via apply(); frees HW/URLs on dispose().
Context: core/kernel.js (zero sibling imports; policy/routes in packs/ui-facets).
Dependencies: hal(ble,geo,health,scan), std/, packs/.

### cart/vault.js
Vault, Identity, Onboarding, Cloak, Backup &amp; Reports.
Role: Day-0/30d drift, Passkeys/SSO, Paywall/RBAC UI, Guest/45d seed, consoles, photo vault, Store-ZIP, HTML/PDF.
Side effects: kv_cfg, vault_items, OPFS, prefs, pk_oauth; zeroes PIN/keys/RBAC &amp; revokes URLs on guest:changed/dispose().
Context: Orchestrator #4 on core/kernel.js. Deps: lazy std/* &amp; pack/*.

### core/kernel.js
Isomorphic Web/Capacitor microkernel via swapped HAL.
Responsibility: #app boot, RBAC/entitle/paywall, liveMask, Profile/Sched/JITAI/Notify, Guest I/O, RPC, cartridge ABI.
Side effects: DOM/URL scrub, SQLite/OPFS/storage, WebRTC, pocketPlug.
Context: Zero-build ES2026 Layer-1 kernel.
Dependencies: @hal/{web,cap}, @std/{crypto,sql-spine,sched-jitai,ui-dsl,img-hsv}, @pack/ppp-personas.json.

### hal/cap.js
Capacitor Native HAL (mode:'host') for core/kernel.js (mirrors hal/web.js).
Responsibility: Implement 10 drivers (sql,billing,ble,geo,health,notify,bioAuth,scan,haptics,wake) via Capacitor plugins.
Side effects: Encrypted pocket.db I/O, native BLE, BG-GPS, StoreKit/Play, HealthKit/Connect, alarms/LiveActivity, Keychain/SSO, scan, haptics, wake.
Architectural context: Stateless hal/* layer; zero domain state or cartridge imports.
Dependencies: Capacitor.Plugins (or injected plugin map).

### hal/web.js
Browser Platform HAL (mode:'web') for core/kernel.js (mirrors hal/cap.js).
Responsibility: Implement 10 drivers (sql,billing,ble,geo,health,notify,bioAuth,scan,haptics,wake) via Web APIs + Trystero-RPC fallback.
Side effects: BLE GATT, Geolocation, WakeLock, Notifications, WebAuthn, vibrate, prompt, RPC.
Architectural context: Stateless hal/* layer; zero domain state or cartridge imports.
Dependencies: Browser Web APIs + optional { rpc, opfs } bridge.

### opt/edge.js
Lazy edge multiplexer unifying Camera Pose/Meal Vision, Optical PPG/HRV Lab, and P2P Cohort Social.
Main responsibility: Orchestrates one shared camera/OffscreenCanvas pump, OPFS form clips, zero-hallucination meal capture, HRV beat-override/5m DSP, and RBAC P2P cohort chat/proofs.
Side effects: Acquires camera/torch/Worker/MediaRecorder; writes OPFS cv_clips, opt-in meal WebP, vault_items, daily_bio, kv_cfg, localStorage; broadcasts mesh/notify; full teardown in dispose().
Architectural context: Lazy cartridge (defaultBundle: false) on core/kernel.js; zero Day-0 boot cost; mid-set expiry immunity; permanent owner clip sovereignty.
Dependencies: ctx kernel ABI; lazy pure stateless @std/{cam-cv,ppg-dsp,crypto,ui-dsl}.

### std/auth-l3.js
std/auth-l3.js — Pure WebAuthn Level 3 Passkey and OAuth 2.0 PKCE helpers.
Responsibility: Passkey/Conditional UI/Signal API builders, offline ECDSA P-256 assertion verification, and Google/Apple PKCE URL/body builders.
Side effects: None (pure WebCrypto/URL transforms; caller handles credential prompts and storage).
Architectural context: Pure std/ module loaded on demand by cart/vault.js and core/kernel.js.
Dependencies: Browser-native crypto.subtle, TextEncoder, URLSearchParams only.

### std/cal-ics.js
std/cal-ics.js — Unified cross-domain calendar layout projections, drag/block-shift scheduling, auto-reconcile, readiness auto-adapt, and RFC 5545 .ics export.
Responsibility: Project multi-domain calendar views, transform schedules safely around locked meals, and serialize valid .ics files.
Side effects: None (pure stateless transforms).
Architectural context: Pure std/ micro-module dynamically loaded by cart/soma.js.
Dependencies: None.

### std/cam-cv.js
std/cam-cv.js — Pure camera pose/meal CV math, Worker source, OPFS quota guard, and cohort helpers.
Responsibility: 3-point atan2 Schmitt rep trigger, inline OffscreenCanvas Worker source, strict meal sanitizer, quota guard, QR payload packer, and 60s chat coalescer.
Side effects: None (pure functions and static Worker source string).
Architectural context: Pure std/ module loaded on demand by opt/edge.js.
Dependencies: None (zero external/std imports).

### std/crypto.js
Pure cryptographic verification, key derivation, and CRDT grant algebra.
Main responsibility: Verify Ed25519/P-256/HMAC capability tokens (pck1/pckr1/pckh),
compute offline-grace CRDT grant unions, derive WebAuthn PRF HKDF-SHA256 keys, and hash PINs.
Side effects: None (pure stateless).
Architectural context: Layer-2 std module consumed by core/kernel.js, cart/vault.js, opt/edge.js.
Dependencies: None (WebCrypto SubtleCrypto injected or via globalThis.crypto.subtle).

### std/geo-codec.js
Pure Haversine track accumulator, PB window finder, and zero-dep FIT/GPX/TCX codec.
Main responsibility: Compute pause-safe GPS distance and jitter-filtered elevation, extract
sliding-window running/multi-sport PBs, and encode/decode GPX 1.1 (gpxtpx), TCX, and FIT tracks.
Side effects: None (pure stateless).
Architectural context: Layer-2 std module consumed by cart/kinetic.js and cart/soma.js.
Dependencies: None.

### std/hrv-stats.js
std/hrv-stats.js — 5-beat median R-R scoring, partitioned HRV baselines, 5-signal readiness, 3-tier load, AR(1)+BH-FDR insights, 12-muscle recovery, and drift checks.
Responsibility: Compute validated physiological indices and statistical insights from raw biometric series.
Side effects: None (pure stateless transforms).
Architectural context: Pure std/ micro-module dynamically loaded by cart/soma.js.
Dependencies: None.

### std/img-hsv.js
Pure EXIF/GPS-stripping WebP encoder and deterministic 32x32 HSV food matcher.
Main responsibility: Transcode images via createImageBitmap/OffscreenCanvas to WebP without
metadata, extract 12-bin normalized HSV hue histograms, and rank canonical foods by pantry/recency.
Side effects: None (pure stateless; closes allocated ImageBitmap before returning).
Architectural context: Layer-2 std module consumed by core/kernel.js, cart/soma.js, cart/vault.js, opt/edge.js.
Dependencies: None (OffscreenCanvas &amp; createImageBitmap via injected env or globalThis).

### std/meal-solver.js
std/meal-solver.js — Transitive recipe compiler, Two-Stage Hybrid Constraint Meal Solver (Beam Search + coordinate descent), One-Tap Swap, visual portion anchors, and Mode-3 NRF9.3/GI-GL scorer.
Responsibility: Compile canonical recipes and solve multi-day constrained meal plans deterministically in &lt;300ms.
Side effects: None (pure stateless transforms).
Architectural context: Pure std/ micro-module dynamically loaded by cart/soma.js.
Dependencies: None.

### std/osm-svg.js
std/osm-svg.js — Web Mercator OSM slippy-tile math, pure track editing, and paired route/elevation SVG path generation.
Responsibility: Project GPS coordinates to/from OSM tiles, compute edit transforms, and emit SVG geometry/metrics.
Side effects: None (pure stateless transforms).
Architectural context: Pure std/ micro-module dynamically loaded by cart/kinetic.js.
Dependencies: None.

### std/ppg-dsp.js
std/ppg-dsp.js — Pure Tier-4 optical PPG peak extraction, SVG inspector, and 5-min HRV DSP.
Responsibility: &lt;24fps &amp; finger-coverage PPG R-R extraction (280ms refractory), SVG beat plot, SDNN/pNN50, Poincaré SD1/SD2, DFA alpha-1 (n=4..16), and 4Hz Hann DFT LF/HF PSD.
Side effects: None (pure numeric &amp; SVG geometry transforms).
Architectural context: Pure std/ module loaded on demand by opt/edge.js.
Dependencies: None (zero external/std imports).

### std/report-html.js
std/report-html.js — Standalone 30–90d clinician summary HTML/print serializer.
Responsibility: Render escaped, print-ready clinical reports with telemetry, nutrition, energy balance, and milestones.
Side effects: None (pure string generator).
Architectural context: Pure std/ module loaded on demand by cart/vault.js for .html export or print iframe.
Dependencies: None (zero external/std imports).

### std/sched-jitai.js
Pure Quiet-Hours scheduler, lane-isolated conflict solver, and JITAI nudge evaluator.
Main responsibility: Sync Quiet Hours with sleep goals, resolve schedule overlaps with meal-lane
isolation and locked-slot protection, ripple missed workouts, and gate readiness-aware JITAI nudges.
Side effects: None (pure stateless).
Architectural context: Layer-2 std module consumed by core/kernel.js, cart/kinetic.js, cart/soma.js.
Dependencies: None.

### std/seed45.js
std/seed45.js — Deterministic 45-day correlated biophysical dataset generator.
Responsibility: Synthesize AR(1) HRV/sleep, R-R traces, 5.25km GPS loops, strength sets, body comp, nutrition/vision logs, pantry, schedule, and canonical kv_cfg.
Side effects: None (pure seeded generator returning table row arrays).
Architectural context: Pure std/ module loaded on demand by cart/vault.js for Guest Preview and onboarding demos.
Dependencies: None (consumes optional packs/seed-params.json object).

### std/sql-spine.js
Canonical 6-table SQLite DDL, kv_cfg consolidation, RBAC SQL guard, and FK ordering.
Main responsibility: Define schema/migrations, unify legacy nutrition/energy configs, enforce
bitmask SQL access boundaries, and compute FK-safe sqlite_master dump order.
Side effects: None (pure stateless).
Architectural context: Layer-2 std module consumed by core/kernel.js and cart/vault.js.
Dependencies: None.

### std/str-kine.js
std/str-kine.js — HR zone/TRIMP math, procedural lift grammar, strength set/plate/ramp logic, Kine METs, and cosine stick-figure interpolation.
Responsibility: Compute cardio/strength/Kine metrics, adaptive refresh triggers, and 2D stick-figure kinematics.
Side effects: None (pure stateless transforms).
Architectural context: Pure std/ micro-module dynamically loaded by cart/kinetic.js.
Dependencies: None.

### std/tdee-fuel.js
std/tdee-fuel.js — Validity-gated BMR/TDEE, Day-21+ adaptive EMA energy loop, carb periodization, direct-beverage hydration, and zero-hallucination vision meal resolution.
Responsibility: Compute deterministic energy/macro/fluid targets and resolve CV meal proposals against canonical USDA/EFSA records.
Side effects: None (pure stateless transforms).
Architectural context: Pure std/ micro-module dynamically loaded by cart/soma.js.
Dependencies: None.

### std/ui-dsl.js
Pure declarative UI hyperscript renderer, SVG sanitizer, and sheet/toast builders.
Main responsibility: Render packs/ui-facets.json descriptors into DOM nodes via injected document,
sanitize untrusted SVG strings (QR/charts) via DOMParser, and construct toast/sheet payloads.
Side effects: None (mutates only caller-owned nodes created via injected doc factory).
Architectural context: Layer-2 std module consumed by core/kernel.js, cart/vault.js, opt/edge.js.
Dependencies: None (doc and Parser passed by caller).

### std/zip-store.js
std/zip-store.js — Zero-dependency Method-0 STORE ZIP codec and backup merger.
Responsibility: Bitwise CRC32, STORE .zip pack/unpack, and FK-safe idempotent backup filtering/migration.
Side effects: None (pure stateless transforms).
Architectural context: Pure std/ module loaded on demand by cart/vault.js.
Dependencies: Browser-native TextEncoder, TextDecoder, DataView only (zero external/std imports).