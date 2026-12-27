### features/endurance.js
Unified cardio training cartridge covering HR zones, live/interval recording, flexible Quiet-Hours-aware scheduling, quick logging, paginated CRUD, OSM map editing, running/multi-sport PBs, FIT/GPX/TCX I/O, Adaptive JITAI reminders, Unified Cross-Platform Entitlements, Contextual Paywalls, and Cryptographic RBAC.

Enforces kernel RBAC bitmasks (ctx.can: READ_SESS=2, WRITE_PLAN=4, MESH_POST=8, WRITE_OWN=16) across all UI facets, SQLite mutations, and background alarms: owners (WRITE_OWN) control live recording, imports, profile calibration, and session CRUD; delegated coaches (WRITE_PLAN) can author and schedule interval workouts into catalog/schedule without mutating personal history or triggering local device alarms; read-only clinicians (READ_SESS) inspect telemetry, routes, PBs, and free session summaries with zero write surface.
Integrates with the Unified Entitlement Engine (ctx.entitle.gate / ctx.capabilities) and Contextual Paywall Placement: keeps live recording, BLE/GPS, PBs, OSM map editing, FIT/GPX/TCX import, and single-session basic summary export on the free tier, while gating single/active/date-range .GPX 1.1 (gpxtpx HR/cadence/power) and .TCX (lap splits) export behind opt-in:pro-lab (src: 'batch_export') with active-workout paywall immunity (state.cardioActive / state.cardioLive).
Manages HR zone calibration inside the Cardio settings drawer (kv_cfg('cardio_prof') -&gt; state.cardioProf) with Tanaka bootstrap, 14d median RHR auto-hydration for Karvonen HRR alongside LTHR, Talk-Test cues, collapsed manual overrides, and passive HRmax/LTHR auto-calibration nudges routed through ctx.jitai.propose (with ctx.notify fallback).
Drives live cardio recording and compact-notation interval plans (catalog kind='interval', scheduled via ctx.sched.plan into schedule kind='cardio') via ctx.clock, 5-zone Uint32Array accumulation, Edwards TRIMP, manual laps, audio ducking/cues, haptics, lock-screen liveActivity, singleton ckpt_active crash recovery, and 1-tap CR-10 RPE saving (sessions kind='cardio') with automatic schedule reconciliation (done marking or ctx.sched.rippleMissed).
Routes scheduled daily cardio workout reminders through ctx.jitai.propose({ id: 'workout', ... }) with readiness-modulated copy (swapping high-intensity prompts to mobility/Z1 recovery when state.dailyReadiness?.tier === 'low'), auto-fulfills pending workout reminders via ctx.jitai.record('workout', 'acted') on completion, and relays notify:action / native:action outcomes back into JITAI telemetry.
Pairs a 2-tap quick workout logger with a SQL-paginated (LIMIT 25 OFFSET ?) filterable activity log, Home recent-activity widget, in-place sheet editing, 8-second deferred Undo deletion flushed deterministically on dispose(), paired SVG route/elevation plots, zero-library Web Mercator OSM slippy-tile map editing, sliding-window Haversine running &amp; multi-sport PBs (challenge:proof gated on MESH_POST), and zero-dependency .FIT/.GPX/.TCX I/O.

### features/ingress.js
Unified sensor and wearable data ingress cartridge combining BLE HR/R-R streaming,
5-beat median HRV scoring, background GPS, single-pass wearable backfill, smart BLE health alerts,
Smart Alarm wake-to-HRV handoff, OAuth 2.0 SSO token reuse, Freemium Entitlement hooks, and RBAC guards.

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
Integrates Unified Entitlement &amp; RBAC boundaries: gates Rear-Camera Optical PPG (hrv:ppg) behind
ctx.entitle.gate('opt-in:pro-lab', { src: 'hrv_ppg' }) at the lazy-load intent boundary, and enforces
WRITE_OWN (ctx.can(16)) so delegated clinician_ro and coach sessions cannot pair hardware, decrypt
SSO tokens, or mutate daily_bio / sessions / kv_cfg.
Closes the Smart Alarm wake loop on native:action (alarm:dismiss) when kv_cfg('sleep_prefs').alarm.promptHrvOnWake
is enabled and WRITE_OWN is permitted, opening the Morning HRV Capture sheet immediately upon waking.

### features/physiology.js
Systemic physiology, readiness, 3-tier load, AR(1) statistical insights, HRV, circadian sleep, Smart Alarms &amp; Wake-Window Policy, body composition, steps, 12-muscle recovery, Flexible Scheduling, Unified Entitlements, RBAC, Paywall Placement, and Pricing Localization cartridge.

Computes strictly partitioned (metric:method) HRV baselines (state.hrvReadiness: 7d mean/CV, 60d SWC, 14d calibration gate cleared immediately by backfill), 5-signal daily readiness (state.dailyReadiness with illness/injury/travel/taper/race overrides, +0.35 SD luteal phase adjustment, and soft reschedule suggestions via ctx.sched during illness/injury/low-readiness states), 3-tier cross-modality load (state.cardioLoad: weekly/WHO, 7d/28d EWMA, opt-in:pro-lab 60d z-score SVG &amp; raw bio-ledger), and 28d-gated lag-1 AR(1)-prewhitened Fisher-z + Benjamini-Hochberg FDR insights (state.loadInsights).
Enforces Unified Cross-Platform Entitlements (ctx.entitle / ctx.capabilities reactive over vault_items signed grants), contextual Surface A &quot;Aha-Moment&quot; paywall placement (unlocking the #1 personal AR(1)/FDR insight free at n &gt;= 28 while gating secondary correlations, full diagnostics, 60d z-score SVG, and raw bio-ledger behind opt-in:pro-lab with workout-active immunity and 24h soft-teaser snooze), and 3-tier Pricing Localization (native StoreKit 2 / Play Billing state.billingCatalog, cached 7d Web MoR PPP quote kv_cfg('price_quote'), and deterministic 12-currency offline Intl PPP fallback).
Enforces cryptographic RBAC bitmasks (ctx.can: READ_BIO=1, READ_SESS=2, WRITE_PLAN=4, WRITE_OWN=16) so delegated coach sessions can execute soft schedule shifts without mutating personal biometrics/alarms, and clinician_ro sessions operate in strict zero-write, zero-OS-alarm read-only mode.
Delegates behavioral nudge policy, snooze shifting, fatigue throttling, contextual suppression, and global daily caps to ctx.jitai (web/kernel.js), proposing circadian wind-down/wake (sleep_wind, sleep_wake), Social Jetlag (sleep_jetlag), post-wake Morning HRV (morning_hrv), and post-session recovery (recovery_check) intents and calling ctx.jitai.record(&lt;id&gt;, 'acted') on direct UI logs.
Integrates Smart Alarms &amp; Wake-Window Policy (kv_cfg('sleep_prefs').alarm): circular atan2 SCS jetlag guardrails (&quot;Bridge Wake&quot;), automatic wind-down anchoring, life-context overrides (race/travel strict deadline lock, illness/sleep-debt &quot;Recovery Shift&quot;), anti-inertia snooze caps, native notify.alarmSync OS scheduling, degraded Web Nightstand fallback (ble:hr + DeviceMotionEvent arousal + ctx.audio.ramp + hard deadline), and closed-loop alarm:dismiss wake-time auto-fill into daily_bio.
Provides manual and CSV raw-R-R/summary HRV logging (state.hrvMeta) paired with a 60-day context-annotated baseline SVG and free read-only hrv:inspect diagnostic triggers on rejected captures.
Implements the circadian sleep suite, 7-day rolling median body composition &amp; LBM sparklines, Home CSS conic-gradient step ring (kv_cfg('step_cfg')), and bilateral mirrored 12-muscle anatomy SVG driving active-lift focus, tap-to-cycle soreness/hard-sets logging, 36–72h exponential recovery decay (state.muscleReadiness), 7-day readiness calendar, guided cooldown timers, and post-workout report sheets.

### features/training.js
Unified resistance training and guided Kine movement engine integrating a procedural 1,038+ catalog, set/RIR/plate/rest logging, adaptive Kine playback, casting, Flexible Scheduling (ctx.sched), Adaptive JITAI Reminder Engine (ctx.jitai), 1RM analytics, Smart Notification Delivery, Unified Cross-Platform Entitlements (ctx.entitle), Cryptographic RBAC (ctx.can), Workout-Active Immunity Paywall Placement, and Localized Pricing cues (state.priceQuote).

Synthesizes 1,020+ resistance exercises from a biomechanical grammar (12 Implements x 7 Angles x 16 Roots) alongside 19 core Kine movements and custom user lifts (catalog kind='custom' with canonical 12-muscle keys and RBAC-guarded opt-in mesh publishing), applying live state.athleteConstraints (kv_cfg('kine_cfg')) equipment/injury swap flags and inline 5–10RM calibration onboarding.
Runs active strength sessions (state.strWid, state.strUnit, state.trainingActive) with ENDURANCE_SET (&gt;12 reps) clamping, paired RIR/RPE (10 - rir), supersets, tempo, notes, HTML5 drag-and-drop exercise reordering, inline greedy IWF plate-stack &amp; 4-step warm-up ramp sheets, entitlement-gated cv:open Form Review triggers (opt-in:studio with compact mid-workout sheet immunity), and ctx.clock Worker rest countdowns synchronized with liveActivity and urgent multi-channel ctx.notify.send alerts (NEXT/+30s) + notify:action tap-backs.
Builds readiness-modulated Kine plans (kv_cfg('kine_plan')) across bodyweight, mobility, balance, core, and active-aging archetypes with Compendium METs kcal estimates, flexible prio: 3 scheduling via ctx.sched.plan, interval playback (state.kineActive) with live skip/swap &amp; kine:cv-rep sync, visibility/blur auto-pause, a cosine-interpolated 2D stick-figure &lt;canvas&gt; with Presentation/AirPlay/remote casting, and ambient audio / youtube-nocookie playback routed through ctx.audio.gainNode.
Enforces bitmask RBAC (PERM.BIO=1, SESS=2, PLAN=4, MESH=8, OWN=16): permits delegated 'coach' (ctx.can(4)) to author templates (catalog kind='tpl') and schedule/ripple mesocycles (schedule), locks 'clinician_ro' (ctx.can(3)) to read-only analytics, gates active set/session deletion, workout completion, and profile/injury edits on 'owner' (ctx.can(16)), and gates Camera Studio (opt-in:studio) and team cohort program publishing (role:mint) with localized pricing metadata.
Side effects: Writes to sessions, catalog, schedule, kv_cfg, and vault_items (kind='proof'), invokes ctx.sched, ctx.jitai, ctx.notify, and ctx.entitle, emits training:load, cv:open, paywall:open, and challenge:proof, attaches document visibility/blur listeners, and releases timers, rAF loops, wake locks, audio nodes, and cast streams in dispose().

### features/vault.js
Vault, Identity, Unified Cross-Platform Entitlements, Cryptographic RBAC, Contextual Paywall &amp; 3-Tier Pricing Localization, W3C WebAuthn Level 3 Passkeys (PRF HKDF key derivation &amp; Signal API), OAuth 2.0 PKCE/Native SSO (Google, Sign in with Apple), Guest Preview Privacy Cloak &amp; 45-Day Correlated Biophysical Seeder, Smart Notifications, Adaptive JITAI Reminders, Flexible Scheduling &amp; Quiet Hours preferences, OPFS storage telemetry, Passkey/PIN/biometric EXIF-stripped photo gallery, zero-cloud Store-ZIP backup/restore, and clinician summary exporter.

Verifies offline cryptographic pck1.&lt;claims&gt;.&lt;sig&gt; capability grants (Ed25519 / ECDSA P-256 against #app entitlementPubKey) and StoreKit 2 / Google Play Billing companion transactions in vault_items(kind='grant'), computes P2P CRDT grant unions with offline grace windows (exp + grace), ingests #grant= / #role= URL hashes, and preserves ethical downgrade data sovereignty (local SQLite history, Store-ZIP backups, and clinician reports remain permanently free).
Enforces bitmask Role-Based Access Control (owner, coach, clinician_ro, member, guest) across vault UI and write actions, and mints/revokes WebCrypto-signed time-boxed clinician_ro (free) and coach (role:mint gated) delegation links stored in vault_items(kind='role').
Hosts the non-hostile Contextual Paywall Sheet (paywall:open) with Workout-Active Immunity (cardioActive / kineActive / strWid), 24-hour soft-teaser snoozing (kv_cfg('paywall_snooze')), offline pck1 license redemption, and 3-tier localized pricing: (1) native StoreKit 2 / Play Billing storefront RPC (billing.catalog/purchase/restore with allowExternalLink compliance), (2) 7-day cached Web Merchant-of-Record PPP/VAT quote (kv_cfg('price_quote')), and (3) offline deterministic 12-currency Intl timezone/locale PPP estimation.
Manages offline-verifiable WebAuthn L3 Passkeys (kv_cfg('auth_creds')) with local ECDSA P-256 assertion checks, prf HKDF-SHA256 derivation of in-memory AES-GCM-256 vault keys and optional deterministic Trystero room secrets, Conditional UI autofill, and Signal API credential hygiene, paired with Google &amp; Sign in with Apple OAuth 2.0 PKCE / native companion.js SSO (kv_cfg('auth_session'/'auth_tokens_enc'), state.auth, auth:changed).
Integrates Guest Preview Mode (ctx.guest, ctx.prefs, guest:changed) for unpaired cold-start onboarding (guest.autoOfferUnpaired) and 1-tap owner Vault Privacy Cloaking: zeroes unlocked PIN/PRF/RBAC secrets and photo object URLs on transition, cloaks billing/credentials and the Photo Vault with interactive placeholder silhouette comparison cards, and seeds 45 days of statistically coupled AR(1) HRV/sleep, 320s research/75s ectopic R-R traces, 5.25 km loop GPS tracks, multi-sport sessions, progressive strength sets, steps, body composition, and 12-muscle soreness data.
Surfaces Trystero room pairing (plus 1-tap PRF room-key derivation), manual outbox flushing with dead-letter quarantine badge (state.deadLetters), colorScheme theme switching, live OPFS quota bars comparing snap.sqlite mirror usage against media assets, entitlement-aware opt-in pack toggles (window.pocketPlug.togglePack), and 4 one-tap athlete persona presets updating packs and ctx.prefs (home_widgets).
Embeds collapsible &quot;Smart Reminders (JITAI)&quot;, &quot;Notifications&quot;, and &quot;Quiet Hours &amp; Scheduling&quot; panels configuring JITAI caps/cooldowns/resets, 5-channel delivery toggles, DND override, &quot;Send Test Alert&quot; via ctx.notify, Quiet Hours &amp; Sleep Window auto-sync, gap buffers, conflict shifting, critical bypasses, and missed-workout rippling via ctx.sched.
Secures progress photos (vault_items kind='photo') behind owner RBAC (VAULT_SEC), Passkey PRF unlock, native companion biometric Keychain unlock, or fallback SHA-256 PIN (kv_cfg('pin_hash')) with destructive PIN-reset purge, client-side WebP EXIF/GPS stripping, CSS clip-path comparison slider, and opt-in backup manifest toggle.
Discovers all user tables dynamically via sqlite_master (FK-safe order) to bundle JSON dumps (excluding auth_tokens_enc and rbac_keypair) and OPFS media into a zero-dependency Method-0 STORE .zip archive with bitwise CRC32, downloads raw snap.sqlite binaries via companion RPC, restores .zip/.json backups idempotently, and exports 30–90d read-only clinician summaries as standalone .html or hidden @media print &lt;iframe&gt; PDF printouts.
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
Lazy-loaded (defaultBundle: false, opt-in:social) P2P social cartridge providing cursor-paginated Cohort Chat, zero-server QR invites, cooperative proof-verified leaderboard, Passkey/SSO identity binding, and 60s burst-coalesced cohort-chat smart notification delivery.

Remains hidden from the default solo-athlete dock unless an active cohort (state.cohortId) is joined or opt-in:social is enabled in Vault capabilities.
Resolves verified state.auth.user (sub and display name) on auth:changed to pre-label cohort chat messages and cryptographically bind challenge:proof HMAC-SHA256 digests to a stable identity when signed in, degrading seamlessly to anonymous local actor IDs when signed out.
Implements keyset-paginated Cohort Chat (vault_items kind='chat', 50 messages per page via &quot;Load older messages&quot;), real-time Trystero mesh.publish('chat') sync, and a localStorage-backed unread dock badge cleared automatically when viewing chat.
Exposes the &quot;Share Cohort QR&quot; modal packing { cohortId, key } via ctx.share.packLink, sanitizing the QR SVG through DOMParser('image/svg+xml') and ctx.ui.slotSvg, showing a truncated URL preview, and copying the full link to the clipboard.
Renders a cooperative team-goal (shared distance and active minutes) and personal consistency-league leaderboard with raw PR rank sorting gated behind an explicit toggle; subscribes to opt-in challenge:proof drafts, signs digests via HMAC-SHA256 (crypto.subtle), publishes to mesh, and verifies/witnesses incoming peer proofs idempotently in vault_items (kind='proof').
Routes incoming peer chat messages (coalesced over a 60s burst window) and cooperative team-goal completions through ctx.notify.send into the grouped cohort-chat channel (cat: 'social'), and navigates to cohort-chat / cohort-board on notify:action.
Side effects: Writes chat and proof records to vault_items, broadcasts over ctx.mesh, reads/writes localStorage cursor/actor keys, schedules a 60s chat coalescing timer, and clears pending notification timers and any open invite modal in dispose().

### opt/cv-studio.js
Lazy-loaded (defaultBundle: false, opt-in:studio) camera studio uniting an OffscreenCanvas pose Worker, joint-angle voice coach, and headroom-safe OPFS form-review recorder.

Requests webcam permissions strictly on explicit user tap or cv:open, sharing one MediaStream across live pose estimation and video recording; spawns an inline OffscreenCanvas Web Worker transferring zero-copy ImageBitmap frames and runs a 3-second luma (16x16 mean 35..235) and landmark margin (0.05..0.95) gate that degrades cleanly to timer-only workout playback on failure.
Evaluates 3-point atan2 joint angles (wired identically to a manual 40–180° test slider) through an eccentric (&lt;95°) / concentric (&gt;160°) Schmitt trigger to count reps and tempo (state.cvReps, kine:cv-rep), delivering tone- and voiceURI-configured coaching cues (kv_cfg('kine_cfg')) via ctx.audio.duck + ctx.audio.say with a silent toggle.
Streams MediaRecorder WebM form clips into OPFS cv_clips/ (tmp_&lt;ts&gt;.webm promotable to keep_&lt;ts&gt;.webm), blocking recordings at the 150 MB cap or below 64 MB free origin headroom to protect snap.sqlite OPFS mirroring, with live quota bars, playback, download, and purge controls.
Side effects: Acquires camera hardware, spawns a Web Worker, writes/deletes OPFS cv_clips/ files, persists voiceURI to kv_cfg, and auto-purges unkept tmp_* clips whenever workouts end and inside dispose() alongside full track, recorder, speech, Worker, and URL teardown.

### opt/hrv-lab.js
Lazy-loaded (defaultBundle: false, opt-in:pro-lab) HRV research cartridge for optical camera PPG, interactive beat-override inspection, and 5-minute nonlinear/spectral DSP.

Implements Tier 4 rear-camera torch optical PPG using a 1x1 OffscreenCanvas GPU downsampler over requestVideoFrameCallback, enforcing a pre-timer finger-coverage/SQI gate, 280ms refractory peak extraction, automatic disablement if sustained frame rate drops below 24 fps, and raw R-R persistence to daily_bio (rmssd:ppg) for downstream scoring by features/ingress.js.
Mounts an on-demand hrv:inspect modal sheet plotting raw R-R intervals as clickable SVG vertices to toggle artifact flags, previewing live recalculated SQI/RMSSD and persisting overrides to daily_bio while invalidating stale nonlinear/spectral caches.
Analyzes qualifying stationary captures (durS &gt;= 300 and sqi &gt;= 95) for the active baseline, computing SDNN, pNN50, algebraic Poincaré SD1/SD2 with a scatter ellipse SVG, DFA alpha-1 (linearly detrended boxes n = 4..16), and 4 Hz Hann-windowed bounded-DFT LF (0.04–0.15 Hz) and HF (0.15–0.40 Hz) spectral power with PSD plotting and ECG/respiratory-confounding disclaimers.
Side effects: Requests rear camera/torch MediaStream, writes to daily_bio, emits biometrics:daily on passing overrides, and stops all camera tracks, frame callbacks, and active sheets in dispose().

### web/kernel.js
Microkernel substrate, multi-facet cartridge loader, dock shell,
UI layer, P2P mesh transport, offline SQLite outbox sync, Unified Cross-Platform
Freemium Entitlement Engine (ctx.entitle, state.entitlement, entitle:changed),
Cryptographic RBAC &amp; SQLite Boundary Guard (ctx.rbac, ctx.can, state.activeRole,
rbac:changed), Contextual Paywall &amp; 3-Tier Pricing Localization Engine (paywall:open),
Flexible Scheduling Engine (Quiet Hours Enforcement &amp; Conflict Resolution), 5-channel
Smart Notification Delivery router, Adaptive JITAI Reminder Engine (ctx.jitai),
OAuth/Passkey auth boot substrate (ctx.config.auth, state.auth, state.authCallback,
auth:changed), and Guest Preview I/O Virtualizer (ctx.guest, ctx.prefs, ctx.opfs,
state.guestMode, guest:changed).

Boots from the declarative JSON manifest inside #app, applies document.title and
ctx.prefs ui_theme (colorScheme), resolves ctx.config.auth and ctx.config.billing,
intercepts &amp; scrubs OAuth callback params plus #grant= / #role= capability tokens from
the URL, ingests ?guest=1, ?view=, ?act=, and #share= payloads, sweeps stale
guest_* OPFS directories, and bootstraps the canonical 6-table SQLite spine (sessions,
daily_bio, catalog, schedule, kv_cfg, vault_items).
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