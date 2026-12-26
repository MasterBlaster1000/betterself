### features/cardio/adv/cardio-export.js
Serializes selected, active, or batch GPS tracks and cardio sessions into downloadable .GPX 1.1 or .TCX XML files and archives generated blobs through assets.put.
Synchronizes routes from SQLite cardio_routes and sessions/laps from cardio_sessions on cardio:route / cardio:session changes, and tracks live selections via cardio:track events.
Registers opt-in pro-lab tier metadata (tier: 'opt-in:pro-lab'), supports date-filtered batch exports, emits TCX  splits, and writes GPX gpxtpx:TrackPointExtension tags for HR, cadence, and power.

### features/cardio/adv/cardio-import.js
Parses uploaded .FIT binary and .GPX/.TCX XML files into timestamped trackpoints while detecting sport modality and computing Haversine distance, elevation gain, duration, HR/watts/cadence averages, and Edwards TRIMP.
Deduplicates workouts against existing cardio_sessions (start within 60s and duration within 5%), persists parsed tracks to SQLite cardio_routes and modality-accurate workouts to cardio_sessions, and emits cardio:track plus canonical training:load for sibling modules.
Operates as a self-contained, zero-import cartridge with no runtime dependencies on sibling modules.

### features/cardio/adv/cardio-zones.js
Manages zero-friction heart-rate zone calibration (Tanaka age bootstrap, optional overnight RHR auto-hydration from biometrics:daily for Karvonen HRR alongside Tanaka/LTHR, passive auto-calibration prompts inside the Cardio settings drawer, and collapsed manual overrides) with Talk-Test effort cues.
Embeds into the main Cardio settings drawer (no standalone top-level dock tab) and propagates profile updates via null-safe state.cardioProf assignments and cardio:prof events with zero SQLite dependency.
Functions as a standalone, zero-import cartridge that cleans up listeners and drawer registrations in dispose().

### features/cardio/cardio-activity.js
Consolidates workout history, telemetry inspection, and session CRUD into a unified SQL-filtered, paginated activity log paired with an independent recent-activity dashboard widget.
Queries SQLite cardio_sessions with unbounded LIMIT/OFFSET pagination, modality and date-range filter chips, inline source indicators (wearable-synced, imported, live-recorded), Oat sheet in-place editing, 8-second deferred Undo deletion, cardio:log db:changed synchronization, cardio:track emission for GPS map views, and training:load-updated / training:load-deleted event emissions.
Operates as an air-gapped, zero-import cartridge that flushes pending deletions, clears search timers, closes active sheets, and unsubscribes all runtime listeners in dispose().

### features/cardio/cardio-ble.js
Connects Web Bluetooth or native Capacitor BLE heart-rate straps (service 0x180d, characteristic 0x2a37; optional Battery Service 0x180f / 0x2a19) and parses live BPM, R-R intervals (rrMs[]), sensor contact status, and battery level.
Arbitrates shared GATT ownership via state.bleHrOwner with ble:connect-req / ble:disconnect-req events so cardio and HRV cartridges never contend for hardware locks, and performs exponential-backoff GATT reconnection on mid-workout strap drops.
Operates as a self-contained, zero-import cartridge that detaches GATT listeners, stops notifications, clears timers and state.bleHrOwner, and disconnects on dispose().

### features/cardio/cardio-gps.js
Captures GPS tracks via a native Capacitor background-location plugin routed through companion.js (Android foreground service notification, iOS background location updates), retaining the browser Geolocation API strictly as a degraded web fallback with Screen Wake Lock and a &quot;Keep screen awake&quot; banner.
Computes cumulative Haversine distance and elevation gain/loss, streams point deltas with accuracyM metadata through cardio:gps, sends full tracks via cardio:track, and reacts to cardio:live-state, cardio:pause, and cardio:interval without pause-gap distance spikes.
Functions as an air-gapped, zero-import cartridge that clears active native/web geolocation watchers, wake locks, visibility listeners, and event listeners in dispose().

### features/cardio/cardio-intervals.js
Lets athletes build, pre-load from quick-start templates, save, schedule into a shared training calendar, and execute custom work/rest interval workouts with live heart-rate zone coaching cues, kine:duck / audio:duck signaling for kine-audio.js, native haptics, and drift-resistant wall-clock timing.
Persists plans in SQLite cardio_intervals and scheduled sessions in shared training_schedule, consumes ble:hr and wearos:hr, emits kine:duck &amp; audio:duck before audio cues, and emits structured cardio:interval lifecycle &amp; split boundary events for sibling lap/live cartridges.
Runs as an air-gapped, zero-import cartridge that stops timers, releases audio ducking, suspends/closes its AudioContext, and removes listeners in dispose().

### features/cardio/cardio-laps.js
Headless/overlay companion to cardio-live.js providing pause/resume controls, manual lap splitting, interval metadata tracking, and crash recovery.
Persists interval metadata, splits, and active GPS track buffer pointers in SQLite cardio_checkpoints so crash recovery cleanly restores both splits and partial route points.
Reacts to cardio:live-state and cardio:gps, emits cardio:pause and cardio:lap, attaches splits/tracks to cardio_sessions, and cleans up timers, listeners, and overlay DOM in dispose().

### features/cardio/cardio-live.js
Runs the live cardio recording session with a 1-second timer, model-aware HR zone accumulation, Edwards TRIMP calculation, 1-tap post-workout CR-10 RPE capture, Screen Wake Lock management, and a quick-start app action.
Consumes ble:hr, wearos:hr, cardio:gps, cardio:prof, cardio:pause, and cardio:interval events; emits cardio:live-state lifecycle signals, native:live-activity lock-screen updates, and canonical training:load events on save; persists finished workouts (including interval splits) idempotently to SQLite cardio_sessions.
Operates as an independently deletable, zero-import cartridge that clears intervals, event listeners, Live Activity state, and Wake Lock handles on dispose().

### features/cardio/cardio-load.js
Computes and renders a 3-tier progressive training load view:

Tier 1: Cross-modality weekly load totals (consuming daily_load_ledger when present, falling back to cardio_sessions so cardio, strength, and kine are unified) plus WHO weekly active minutes.
Tier 2: 7d/28d EWMA pacing, consistency, and volume-progression awareness (life-context aware, without injury-risk alarm framing).
Tier 3: 60-day rolling z-score SVG gated strictly behind the Pro Lab opt-in setting.
Publishes backward-compatible harmonized load metrics via null-safe state.cardioLoad and cardio:load events for the unified Readiness/Load Home card (no redundant Home widget registration).
Operates as an independently deletable, zero-import cartridge that disposes all listeners cleanly.

### features/cardio/cardio-log.js
Provides a low-friction 2-tap quick workout logger (modality, duration, optional sRPE and muscle-group fatigue tag) with granular telemetry (distance, elevation, HR, watts, cadence, splits) tucked inside an expandable drawer.
Reads zone thresholds from null-safe state.cardioProf or cardio:prof events, derives TRIMP/sRPE load, inserts idempotent records into SQLite cardio_sessions with tag cardio:log, and emits canonical training:load events for load-ingest.js, recovery-report.js, and recovery-decay.js.
Operates as an isolated, zero-import cartridge that unsubscribes all listeners on dispose().

### features/cardio/cardio-map.js
On-demand recorded-track viewer and editor sheet over OpenStreetMap tiles with an offline grid fallback.
Mounts inside a modal sheet when triggered via cardio:track (&quot;Inspect / Edit Track&quot; on a session or route) without adding a top-level dock entry.
Supports pan/zoom, auto-fit framing, start/end track trimming, GPS speed-spike outlier filtering, idempotent persistence to cardio_routes and cardio_sessions, and re-emitting cardio:log so cardio-pbs.js immediately recalculates verified PRs.
Runs as an independently deletable, zero-import cartridge that cleans up sheet DOM, pointer/keyboard listeners, tile caches, and event subscriptions in dispose().

### features/cardio/cardio-multi-pbs.js
Computes non-running performance personal bests across cycling, rowing, and swimming sessions (peak power, longest distance, and best swim pace).
Embeds as a sub-panel inside cardio-pbs.js (unified &quot;Personal Bests&quot; view) instead of occupying a separate dock tab.
Automatically reconciles deleted or edited source sessions on cardio:log changes, removes legacy strain/TRIMP PB entries, supports per-PB exclusion with runner-up promotion, emits cardio:multi-pb on actual changes, and optionally emits opt-in challenge:proof drafts for new verified multi-sport PBs when the user has joined a cohort and enabled sharing.
Functions as an independently deletable, zero-import cartridge with full cleanup in dispose().

### features/cardio/cardio-pbs.js
Evaluates running sessions using a sliding-window Haversine split algorithm to compute verified personal bests across 1K, 5K, 10K, HM, and Marathon distances.
Rejects GPS trackpoints with poor horizontal accuracy (&gt;25m) or impossible speed spikes (&gt;12 m/s) prior to split evaluation.
Automatically reconciles deleted or edited source sessions on cardio:log updates, supports per-PB exclusion/removal with runner-up promotion, emits cardio:pb-new for newly GPS-verified records, and optionally emits opt-in challenge:proof payloads when cohort challenges are enabled.
Operates as an air-gapped, zero-import cartridge that cleans up its db:changed subscription on dispose().

### features/cardio/cardio-profile-db.js
Persists athlete heart-rate zone thresholds, calibration provenance, rolling resting HR baselines, and passive auto-calibration suggestions in SQLite cardio_profile and cardio_rhr_samples.
Hydrates Tanaka defaults into null-safe state.cardioProf on startup, broadcasts updates via cardio:prof events, and runs passive HR/LTHR/RHR detection across workout logs, synced readiness records, and biometrics:daily events.
Functions as an independently deletable, zero-import cartridge with loop-safe syncing and full listener cleanup in dispose().

### features/cardio/cardio-routes.js
Displays saved and active GPS tracks as paired SVG route map and elevation profile plots with on-demand track editing, optional offline route export, one-click share link generation, and confirmed route deletion.
Manages SQLite cardio_routes storage, reacts to cardio:track and cardio:route updates, emits cardio:edit-track and optional cardio:export-route events, and persists incoming share:join community routes.
Runs as an air-gapped, zero-import cartridge that unsubscribes all runtime event listeners in dispose().

### features/cardio/cardio-steps.js
Home dashboard step widget with a tap-to-expand detail sheet (no standalone dock tab).
Reads priority-ranked daily counts from SQLite cardio_steps and persists editable step target
(default 8,000) and optional streak visibility in cardio_profile.
Operates as an air-gapped, zero-import cartridge that cleans up all subscriptions and listeners in dispose().

### features/chat.js
Defines the chat cartridge, providing a VanJS-powered &quot;Cohort Chat&quot; tab for sending and viewing cohort-scoped messages.
Hidden from the default solo-athlete dock unless an active cohort (state.cohortId) is joined or the Social pack is enabled.
Supports cursor-based pagination (&quot;Load older messages&quot;) beyond the initial 50-message page and tracks an unread badge count on the dock entry when active.

### features/daily-readiness.js
Unified 5-signal daily readiness engine combining:
(1) passive overnight lnRMSSD/RHR trends from hrv_logs and biometrics:daily,
(2) Sleep Consistency Score and duration from sleep_logs,
(3) cross-modality weekly volume progression from daily_load_ledger (with cardio_sessions fallback),
(4) 1-tap subjective + life-context check-in (illness, injury, travel, taper, race-day mute), and
(5) optional menstrual cycle phase adjustment (state.cyclePhase) to prevent false fatigue alerts.
Publishes plain-language actionable guidance via state.dailyReadiness, readiness:updated, and cardio:readiness,
persists check-ins idempotently in SQLite cardio_readiness, and cleans up all listeners in dispose().

### features/hrv/hrv-ble.js
Captures Tier 1 heart rate R-R intervals (60–120s RMSSD window) by consuming ble:hr frames from cardio-ble.js (via ble:connect-req / ble:disconnect-req with owner 'hrv') when present, falling back to native BLE or direct Web Bluetooth GATT only when cardio-ble.js is absent.
Scores RMSSD, lnRMSSD, RHR, and SQI, idempotently persists captures with state.hrvMeta metadata into hrv_logs, emits hrv:pair and biometrics:daily, and registers the morning capture command.
Operates as a zero-import, independently deletable sibling cartridge with full listener, timer, bus, and GATT cleanup in dispose().

### features/hrv/hrv-chart.js
Renders a 60-day isolated baseline SVG trend chart visualizing daily HRV points, partial-to-full 7-day rolling trend lines from Day 3 onward (&quot;Building baseline&quot;), the smallest worthwhile change band, and life-context badges (illness, travel, alcohol, late caffeine, and cycle phase).
Queries hrv_logs and optional sibling context tables (sleep_factors, cycle logs) on db:changed and stays synchronized with sibling modules via hrv:pair.
Operates as a standalone, air-gapped visualization cartridge that ensures table creation and unsubscribes all listeners upon dispose().

### features/hrv/hrv-manual.js
Provides Tier 3 manual HRV logging, shared posture and RPE context controls, and a collapsible Advanced Import disclosure for CSV raw R-R traces and summary values.
Writes imported or entered measurements to hrv_logs idempotently, updates reactive state.hrvMeta for sibling capture modules, and emits hrv:pair and biometrics:daily to synchronize downstream views and readiness ledgers.
Operates as a standalone, zero-import cartridge that provisions hrv_logs independently and guards asynchronous writes with dispose().

### features/hrv/hrv-nonlinear.js
Optional research cartridge (excluded from default bundle: requires ≥300s captures at ≥95% SQI with minimal consumer actionability).
Calculates 5-minute time-domain and nonlinear biometrics—SDNN, pNN50, Poincaré SD1/SD2, and detrended fluctuation analysis (DFA α1)—alongside a Poincaré scatter SVG.
Loads qualifying hrv_logs captures (&gt;=300s duration and &gt;=95% SQI) in response to db:changed and follows active baseline switches via hrv:pair.
Methodological disclaimer: DFA α1 and Poincaré metrics require stationary ECG-grade chest-strap recordings and are informational research metrics, not diagnostic tools.
Operates as a zero-import, air-gapped analytics cartridge that ensures hrv_logs schema readiness and unregisters all listeners on dispose().

### features/hrv/hrv-ppg.js
Optional Tier 4 optical PPG cartridge (excluded from default bundle due to &gt;50% empirical sample loss under strict SQI gates and lower retention vs. wearables/BLE straps).
Probes rear camera torch and 30fps capabilities, runs a live pre-timer finger-pressure and signal-quality (SQI) alignment gate before starting R-R extraction via an offscreen canvas, and disables itself if sustained frame rates drop below 24fps.
Writes raw optical R-R traces with state.hrvMeta context into hrv_logs, emits hrv:pair, and cleans up all camera tracks and animation frames in dispose().
defaultBundle false
optional true

### features/hrv/hrv-readiness.js
Models isolated metric-and-method baselines to calculate 7-day rolling lnRMSSD/SDNN averages, coefficients of variation, 60-day SWC bands, 14-day calibration status, and fatigue nudges.
Supports 30-to-60-day backfilled wearable history from wearable-sync.js to clear the 14-day calibration gate immediately on Day 1 when historical data exists.
Publishes computed readiness metrics to state.hrvReadiness, hrv:baseline-updated, and biometrics:daily for daily-readiness.js without registering a duplicate Home dashboard widget.
Functions as a zero-import sibling cartridge that initializes hrv_logs idempotently and cleans up all event listeners in dispose().

### features/hrv/hrv-scorer.js
Performs headless signal quality analysis on unscored raw R-R traces using a 5-beat median artifact filter to compute SQI, RMSSD, ln(RMSSD), and readiness scores.
Reacts to db:changed events by updating hrv_logs, enforces the 80% hard SQI and 60-second duration quality gates, flags 80–85% SQI captures as &quot;Low confidence&quot; without hard rejection, emits hrv:inspect only for SQI &lt; 80%, and emits biometrics:daily for passing captures.
Serves as a zero-import, air-gapped background cartridge that initializes hrv_logs and unsubscribes all event listeners during dispose().

### features/hrv/hrv-spectral.js
Optional (excluded from the default bundle) 5-minute frequency-domain HRV spectral band cartridge.
Computes raw descriptive spectral power bands (LF: 0.04–0.15 Hz, HF: 0.15–0.40 Hz) via 4 Hz linear resampling
and discrete Fourier transform, rendering the power spectral density curve as an SVG with a respiratory-confounding warning.
Queries qualifying hrv_logs captures meeting the 300-second duration and 95% SQI thresholds on db:changed
while tracking the active baseline via hrv:pair.
Runs as an independently installable/deletable, zero-import analytics cartridge that idempotently provisions
hrv_logs and removes all event subscriptions in dispose().

### features/hrv/hrv-trace.js
Optional diagnostic HRV signal-inspector cartridge (excluded from the default bundle).
Surfaces only via an &quot;Inspect Signal&quot; button on rejected captures (and the hrv:inspect event) rather than occupying a persistent tab, opening an interactive beat-override sheet for manually toggling artifact flags on raw R-R traces.
Subscribes to db:changed and hrv:inspect, recalculates SQI and RMSSD live during inspection, persists idempotent manual overrides to hrv_logs while clearing stale advanced metrics, and removes all listeners and UI state on dispose().

### features/hrv/hrv-wearables.js
Ingests Tier 2 wearable HRV summaries (Garmin, Oura, Apple HealthKit) via the unified Health Sync hub to eliminate duplicate native bridge calls, retaining native fallback only for non-hub sources such as Fitbit.
Preserves strict metric isolation by keeping HealthKit SDNN (hrv_sdnn_ms) separated from RMSSD (hrv_rmssd_ms) baselines, natural logs, and readiness scores.
Performs idempotent SQLite upserts into hrv_logs using state.hrvMeta defaults, emits biometrics:daily on every upserted night and hrv:pair per metric/method batch, and tears down all listeners and pending writes inside dispose().

### features/invite-qr.js
Defines the invite-qr cartridge, exposing a &quot;Share Cohort QR&quot; action for generating zero-server cohort invitations.
When triggered, it packs the active cohort ID and key from reactive state via share.packLink, safely parses the corresponding QR code SVG via DOMParser (image/svg+xml), and presents a truncated invite link using ui.openModal.
Copying the invite link writes the full URL to the system clipboard and closes the modal, and dispose() explicitly closes and removes any open invite modal.

### features/kine/kine-audio.js
Provides local audio file playback routed through an ambient Web Audio gain bus alongside embedded public YouTube playlists. Configures native/browser ambient audio sessions, creates object URLs for uploaded tracks, and temporarily ducks playback volume on kine:duck and audio:duck events. Functions as a zero-import media cartridge decoupled from the player, closing the AudioContext, revoking blob URLs, and removing listeners in dispose().

### features/kine/kine-body.js
Logs body weight, body fat percentage, and girth measurements while computing 7-day rolling medians and estimated lean body mass (LBM). Initializes and writes idempotently to SQLite kineBody, emits kine:body and biometrics:daily on writes, consumes synced smart-scale weights from unified Health Sync (cardio-sync.js), and provides an optional body-measurement trend sparkline with gentle, non-alarmist 7-day median framing. Ships as a self-contained zero-import cartridge with full view, dashboard widget, and listener cleanup in dispose().

### features/kine/kine-calibration.js
Inline strength &amp; fitness calibration onboarding step for kine-profile and kine-planner.
Estimates strength tier, experience level, and baseline training load from 5-10 RM, bodyweight, or cardio/RPE inputs,
persists calibrated defaults idempotently to SQLite kineCfg (id='main'), removes itself from planner once completed,
and collapses to a compact recalibration drawer inside profile with no standalone navigation tab.

### features/kine/kine-catalog.js
Displays the 19-exercise movement library and any connected strength-catalog (1,000+ exercises)
alongside live equipment- and injury-aware substitution mappings. Seeds SQLite kineEx and shared kineSubRules
idempotently, reads/writes kineCfg, discovers strength-catalog exercises via SQLite/registry/state/events,
exposes a reusable substitution engine via ctx.state/events/exports, and cleans up all resources in dispose().

### features/kine/kine-cv-coach.js
Optional, opt-in CV form coaching cartridge (excluded from the default bundle to avoid high cognitive and camera/audio permission friction in gyms and non-home settings). Computes live joint angles, counts repetitions, tracks eccentric/concentric tempo, and delivers tone-adapted voice coaching with a silent toggle and manual angle test slider. Reads coaching tone from SQLite kineCfg, persists optional voice preference idempotently, triggers SpeechSynthesis cues, consumes kine:pose, kine:tick, and db:changed, and emits kine:cv-rep, kine:duck, and generalized audio:duck. Structured as an independently installable/deletable coaching sibling decoupled from camera capture, canceling active speech and unsubscribing listeners in dispose().

### features/kine/kine-cv-review.js
Records temporary and kept webcam form-review videos into the Origin Private File System (OPFS) with an explicit quota/size indicator, a 150 MB hard cap (plus origin headroom reservation so SQLite snapshot mirroring in OPFS is never starved), in-app playback, download, and purge controls. Supports quick form-review triggers from kine-player.js and opt-in quick triggers from strength-log.js via event bus, shared state facade, and embeddable button helper. Listens to kine:session to auto-purge unkept temporary clips when a workout ends, and stops active recorders, purges temporary files, revokes all blob URLs, and unsubscribes listeners in dispose().

### features/kine/kine-cv-vision.js
Optional lazy-loaded vision cartridge (excluded from the default bundle).
Lazily requests webcam permissions and spawns the OffscreenCanvas pose-tracking Web Worker
ONLY when the user explicitly taps &quot;Start Camera Coach&quot;. Performs a 3-second lighting and
framing check, tracks the active movement plane from kine:tick or state.kineActive, and emits
kine:pose telemetry. On camera permission denial, unsupported APIs, or sustained lighting/framing
failures, releases hardware resources and switches cleanly to timer-only playback without
blocking the workout. Full cleanup runs in dispose().

### features/kine/kine-demo.js
Renders a live 2D canvas stick-figure movement animation and triggers remote display casting via Chromecast, AirPlay, native cast plugins, or PresentationRequest. Runs a requestAnimationFrame draw loop that automatically pauses whenever the view is backgrounded, hidden (document.hidden or offscreen/detached), or no active session is running (!state.kineActive), displays casting status toasts, and subscribes to kine:tick and kine:cast-req events. Operates as a stateless, independently deletable visual sibling reading null-safe state.kineActive and canceling animation frames, observers, and listeners on dispose().

### features/kine/kine-photos.js
Manages a PIN- and biometric-protected progress photo gallery with client-side WebP conversion (stripping EXIF/GPS metadata), split-screen comparison slider, opt-in encrypted vault-backup.js export manifest registration, and safe biometric/destructive PIN-reset flows. Saves compressed assets via assets.put, persists SHA-256 PIN hashes, preferences, and photo records in SQLite kineCfg and kinePhotos, creates object URLs, listens to db:changed and vault backup events, and cleans up all URLs, registrations, secrets, and listeners via dispose().

### features/kine/kine-planner.js
Generates adaptive workout plans modulated by unified state.dailyReadiness (sleep, HRV, muscular recovery) and recent kineLogs, while estimating session calorie burn using Compendium METs. Supports standard bodyweight/home workouts alongside guided mobility, balance, core, and active-aging templates (ACSM 2026–2027 growth segments). Reads/writes SQLite kineCfg, kineLogs, and kineEx idempotently, caches the active plan under kineCfg (id='plan'), and emits kine:start to launch playback. Exposes a standalone planner view, dashboard widget, and quick-start action with full listener cleanup in dispose().

### features/kine/kine-player.js
Drives interval work/rest timers, tempo audio beeps, speech cues, fullscreen controls, exercise skipping/swapping, and post-workout RPE/soreness logging. Writes completed sessions to SQLite kineLogs, acquires Screen Wake Lock, auto-pauses on document blur/visibility loss, and coordinates via kine:tick, kine:duck, audio:duck, kine:cast-req, kine:session, training:load, kine:start, and kine:cv-rep events. Serves as an isolated playback cartridge updating optional state.kineActive and releasing timers, wake locks, audio contexts, speech synthesis, and DOM/event listeners in dispose().

### features/kine/kine-profile.js
Manages core workout configuration including program split, session format, coaching tone, duration, body weight, tempo BPM, equipment, and injury limitations. Writes updates directly to the SQLite kineCfg table (id='main'), stays synchronized with sibling modules via db:changed, and exposes equipment inventory and active injury limitations globally via state.athleteConstraints and the athlete:constraints event. Designed as an independently deletable settings cartridge that cleans up its subscriptions and shared state in dispose().

### features/leaderboard.js
Defines the opt-in leaderboard cartridge (defaultBundle: false), rendering a VanJS-backed
&quot;Leaderboard&quot; tab focused on cooperative cohort goals (shared team distance/minutes targets) and
self-comparison / consistency leagues alongside opt-in raw rank sorting.
Removed from the default bundle based on empirical JMIR 2026 findings that global leaderboards
demotivate lower-ranked users. Subscribes to opt-in &quot;challenge:proof&quot; events from fitness cartridges
to automatically sign and publish verified proofs without manual cryptographic plumbing, and listens
to &quot;mesh:event&quot; updates for proof and witness events with full cleanup in dispose().

### features/load/bio-ledger.js
Bridges sleep (sleep-entry, cardio-sync), HRV (hrv-scorer, hrv-wearables, cardio-sync),
and body (kine-body) cartridges into canonical biometrics:daily events and daily_load_ledger.
Embeds into the unified Load &amp; Readiness view and demotes the standalone tab behind the pro-lab pack,
hiding the manual load:open_log button whenever automatic workout ingestion is active.

### features/load/load-analytics.js
Computes 28-day gated AR(1)-prewhitened correlations with Benjamini-Hochberg FDR correction between daily sRPE load and next-day biometrics.
Automatically triggers historical backfill calculation when 28+ days of wearable data are synced via cardio-sync.js so users do not wait 28 calendar days.
Translates statistically significant findings into structured plain-language takeaways on null-safe state.loadInsights and emits analytics:load_insights payloads.
Operating as a headless, air-gapped analytics cartridge, it recalculates on db:changed, analytics:sync, and cardio-sync events, clearing all listeners on dispose.

### features/load/load-ingest.js
Listens for training load bus events (create, update, delete), normalizes session metadata across emitters, upserts idempotently on (source, source_id), and aggregates daily session totals.
As a side effect, it initializes/migrates and writes to the training_load_events and daily_load_ledger SQLite tables, triggering db:changed notifications.
It operates as an air-gapped sibling cartridge with zero imports and clears its event listeners and deduplication cache on dispose.

### features/load/load-insights.js
Renders the Load Insights tab with plain-language behavioral takeaways prominently above collapsible AR(1)/FDR technical diagnostics.
On startup, it hydrates from null-safe state.loadInsights and emits analytics:sync to request fresh analytical results.
It functions as an air-gapped presentation cartridge without a Home dashboard widget, subscribes to analytics:load_insights, and removes its listener on dispose.

### features/load/load-log.js
Provides a manual entry sheet, quick action, and command palette trigger for logging training load and daily biometrics.
Form submission broadcasts training:load and biometrics:daily events, closes the active sheet, and displays a confirmation toast.
It runs as a stateless, air-gapped UI cartridge decoupled from SQLite that responds to load:open_log and releases its listener on dispose.

### features/recovery/recovery-decay.js
Models 36-to-72-hour per-muscle recovery decay from hard sets, RIR, and soreness to render a 7-day readiness calendar, decay rationales, and a dashboard Readiness widget.
Reads session history from the SQLite recovery_logs table, consumes null-safe state.readiness for spike status, emits recovery:log, and refreshes on db:changed and recovery:logged.
Operates as an independently deletable, zero-import vertical cartridge with strict sibling isolation and complete listener teardown in dispose().

### features/recovery/recovery-ewma.js
Calculates 7-day acute and 28-day chronic EWMA training loads, renders a 28-day SVG trend chart, and flags HRV- or fatigue-confirmed load spikes past a 21-day, 150 AU calibration floor.
Queries recovery_logs from SQLite, reads null-safe state.hrv, writes computed metrics to state.readiness, emits recovery:log, and syncs on db:changed and recovery:logged.
Runs as an air-gapped, zero-import vertical cartridge designed to survive sibling removal while releasing all event listeners via dispose().

### features/recovery/recovery-log.js
Captures post-workout recovery metrics—including modality, duration, CR-10/Borg RPE, fatigue, and notes—via a modal, global action, and command palette entry.
Persists entries to the SQLite recovery_logs table, listens for recovery:log and workout completion events, emits recovery:logged, and triggers load summary toasts.
Operates as an isolated, zero-import vertical cartridge that remains functional if sibling modules are deleted and cleans up all subscriptions via dispose().

### features/recovery/recovery-protocols.js
Displays actionable post-session recovery checklists tailored to strength or cardio modalities, covering active recovery, mobility, foam rolling, sleep/hydration, and thermal therapy.
Queries the latest logged modality from the SQLite recovery_logs table, updates automatically on db:changed and recovery:logged, and emits recovery:log to trigger session entry.
Functions as a standalone, zero-import vertical cartridge that degrades gracefully without sibling files and cleans up its event listeners via dispose().

### features/recovery/recovery-report.js
Renders per-session performance breakdowns featuring prior-session deltas, estimated kilocalories, personal records, and a five-zone heart-rate distribution bar with a recent-session selector.
Queries recovery_logs from SQLite, reads state.activeView, and opens a post-log summary sheet with navigation whenever recovery:logged fires outside the report tab.
Functions as a standalone, zero-import vertical cartridge that stays error-free when siblings are absent and unregisters all listeners through dispose().

### features/recovery/recovery-soreness.js
Provides an interactive 12-muscle soreness and hard-sets tap grid alongside editors for volume, average heart rate, RIR, and personal records on the latest session.
Reads and updates the most recent row in the SQLite recovery_logs table, emits recovery:log when no session exists, and refreshes on db:changed and recovery:logged.
Operates as an independently deletable, zero-import vertical cartridge that coordinates strictly through SQLite and events with full listener cleanup in dispose().

### features/sleep/sleep-audit.js
Standalone revision history and audit trail cartridge that captures field-level diffs whenever sleep logs are created or updated.
Owns the SQLite sleep_log_audit table, renders a chronological revision feed, and opens per-entry audit sheets on demand via ui.openSheet.
Operates independently through sleep:saved, sleep:audit, and db:changed listeners, releasing all subscriptions on dispose().

### features/sleep/sleep-cycles.js
Standalone 90-minute bedtime and wake-cycle calculator that computes 4-, 5-, and 6-cycle schedules adjusted for sleep onset latency.
Reads and persists the user's sleep duration target in the SQLite sleep_prefs table with zero cross-module imports.
Listens for external db:changed events to keep target settings synchronized across air-gapped siblings and unsubscribes on dispose().

### features/sleep/sleep-dream-archive.js
Standalone dream archive browser that lists saved dream entries and opens detail sheets with collapsible text chunks, transcripts, and audio playback.
Reads sleep_dreams and sleep_dream_chunks from SQLite, resolves stored audio via assets.get, and revokes all generated object URLs on dispose().
Applies incoming transcripts via sleep:transcript, reloads on external db:changed events, and detaches all listeners on dispose().

### features/sleep/sleep-dream-write.js
Standalone virtualized dream journal editor that paginates long entries into 2,000-character chunks up to a 50,000-character limit.
Owns the SQLite sleep_dreams and sleep_dream_chunks tables while safely querying sleep_logs and sleep_prefs for log linkage and cloud transcription settings.
Attaches recorded voice memos via sleep:audio-ready, optionally emits sleep:transcribe on save, and removes its listener on dispose().

### features/sleep/sleep-entry.js
Standalone sleep logger and editor cartridge that calculates net sleep duration from bedtime, wake time, onset latency, and awakenings, automatically tagging entries under 240 minutes as naps.
Persists and updates records directly in the SQLite sleep_logs table while remaining completely air-gapped from sibling cartridges.
Listens for sleep:edit events to populate the form, emits sleep:saved payloads for downstream modules, and unregisters its listener on dispose().

### features/sleep/sleep-factors.js
Standalone pre-sleep factor tracker that logs preset or custom lifestyle triggers with timing offsets and intensity levels alongside correlated sleep quality averages.
Owns the SQLite sleep_factors table and performs fault-tolerant read queries against sleep_logs without importing sibling code.
Stays synchronized with external writes via db:changed listeners and cleans up its subscription on dispose().

### features/sleep/sleep-history.js
Standalone sleep history browser that displays recent sleep entries alongside optional wearable duration and efficiency metrics.
Reads and updates the SQLite sleep_logs table for nap toggling and wearable syncs while null-safely overlaying live data from state.wearableSleep.
Coordinates with siblings via db:changed and wearable:sync listeners, emits sleep:saved, sleep:edit, and sleep:audit, and cleans up all subscriptions on dispose().

### features/sleep/sleep-hygiene.js
Standalone sleep hygiene module offering an interactive bedroom environment checklist alongside collapsible, educational CBT-I-inspired guides.
Persists checklist toggles directly in the SQLite sleep_prefs table without coupling to or importing from sibling cartridges.
Listens to db:changed notifications to reflect external preference updates and removes its event subscription on dispose().

### features/sleep/sleep-scs.js
Standalone Sleep Consistency Score (0–100) calculator and dashboard readiness widget combining circular bedtime/midpoint variability with duration and quality metrics.
Queries SQLite sleep_logs and sleep_prefs inside guarded blocks so it degrades gracefully if sibling tables are missing.
Subscribes to db:changed and sleep:saved to refresh scores and fire Social Jetlag (&gt;45m) toast nudges, detaching all listeners on dispose().

### features/sleep/sleep-voice.js
Standalone dream voice-note recorder capturing compressed audio at ≤64 kbps with optional local Web Speech API transcription and a cloud opt-in toggle.
Stores audio blobs via assets.put, persists the cloud preference in SQLite sleep_prefs, and emits sleep:audio-ready for sibling dream editors.
Syncs preferences via db:changed and stops active media tracks, recorders, speech recognition, and listeners on dispose().

### features/strength/strength-1rm.js
One-rep max estimator and PR sparkline view using Epley, Brzycki, and Lombardi formulas clamped to 1-12 reps.
It performs fault-tolerant read queries on completed working sets in str_log, respects state.strUnit, and registers a Fitness command palette entry.
Staying decoupled from logger internals, it refreshes calculations through db:changed and str:set listeners cleaned up in dispose().

### features/strength/strength-anatomy.js
Interactive muscle-focus SVG widget that visually highlights primary and secondary muscle zones for active lifts.
It has no database write side effects, instead issuing fault-tolerant read queries against str_log and str_ex whenever lift state updates.
As a zero-import sibling widget, it tracks str:set and db:changed events and emits str:filter when the user clicks a muscle group.

### features/strength/strength-catalog.js
Searchable 1,000-exercise library and quick routine builder with favorite filtering and one-tap set insertion.
It initializes and persists favorite overrides to the str_ex SQLite table while displaying toast notifications on routine generation.
Designed as a standalone sibling cartridge, it pushes exercises via str:add and reacts to db:changed and str:filter events with full listener cleanup.

### features/strength/strength-custom-ex.js
Custom exercise manager that creates user-defined movements and toggles per-exercise weight units.
It initializes and writes custom records to SQLite str_ex and optionally broadcasts community submissions over mesh.publish using state.phoneId.
Running independently of the main catalog sibling, it stays synchronized solely via db:changed listeners and null-safe state.strUnit fallbacks.

### features/strength/strength-log.js
Core workout set logger that manages active sessions, unit toggles, and set completion with automatic ENDURANCE_SET clamping above 12 reps.
It owns and initializes the str_log SQLite table, mutating shared state.strUnit and state.strWid while persisting set updates as its primary side effects.
As an air-gapped sibling cartridge, it coordinates via str:set emissions and db:changed, str:add, and str:session listeners that are cleaned up in dispose().

### features/strength/strength-overload.js
Progressive overload and deload advisor that computes next-session load and rep recommendations by experience level and movement pattern.
It performs read-only, null-safe queries across str_log, str_meta, and str_ex while toggling state.strDeload without owning any database table.
Operating as a decoupled sibling tab, it refreshes on db:changed and str:set and applies recommendations solely by emitting str:add events.

### features/strength/strength-plates.js
Barbell plate stack and warm-up ramp calculator supporting custom bar weights and plate inventories.
It runs entirely in memory with no SQLite writes, reading state.strUnit and auto-syncing target loads from incoming str:set events.
Following the air-gapped cartridge architecture, it adds generated warm-up sets to the active workout solely by emitting str:add events.

### features/strength/strength-programs.js
Mesocycle template and deload scheduler that saves current workouts and launches multi-week training blocks.
It owns the str_tpl SQLite table, snapshots exercises from str_log, mutates state.strWid and state.strDeload, and triggers route navigation.
Maintaining strict sibling isolation, it orchestrates new sessions purely via str:session and str:add emissions while refreshing on db:changed.

### features/strength/strength-rest.js
Live rest timer widget and quick-log action that tracks the next pending set and automates inter-set countdowns.
Its side effects include Web Worker and fallback timers, Web Audio chimes, speech synthesis cues, haptics, native live-activity updates, and marking sets done in str_log.
It coordinates with siblings via str:set, db:changed, and native:action events and releases all timers, workers, audio, and listeners inside dispose().

### features/strength/strength-rpe.js
Effort and annotation editor that tracks supersets, paired RPE/RIR values, tempo, notes, and custom metadata per set.
It owns the str_meta SQLite table and updates str_log sort order during drag-and-drop exercise reordering while reading state.strWid and state.strExp.
Built for independent deletion, it safely tolerates missing str_log tables and syncs strictly through db:changed and str:session listeners disposed on teardown.

### features/vault-backup.js
Zero-import Zero-Cloud Pocket Backup, Media Bundler, Native SQLite Snapshot &amp; Clinician Summary cartridge.
Dynamically discovers all SQLite domain tables via sqlite_master, supports optional OPFS media bundling (ZIP + manifest),
downloads native snap.sqlite binary snapshots via companion.js, restores tables in dependency order with idempotent
SQLite writes (INSERT OR IGNORE / ON CONFLICT + crypto.randomUUID()), emits per-table db:changed tags plus a single
backup:restored event, and exports read-only 30-90 day clinician/coach HTML/PDF summaries.

### features/vault.js
Defines the vault cartridge, registering a &quot;Vault &amp; Display&quot; configuration drawer alongside a &quot;Toggle Light / Dark Theme&quot; system command.
It displays device connection state, queued outbox counts, and OPFS mirror revision while providing controls to edit pairing credentials, trigger outbox flushes, and toggle the UI color scheme.
User actions produce side effects by persisting credentials and theme preferences to localStorage, updating document.documentElement.style.colorScheme, emitting &quot;mesh:reconnect&quot; and &quot;outbox:flush&quot; events, and dispatching toast notifications.

### features/wearable-sync.js
Bridges native Capacitor wearable SDKs (HealthKit, Health Connect, Wear OS, Garmin, pedometer) and OAuth providers (Google Health, Oura) into local SQLite storage in a single unified pass.
Upserts priority-resolved daily steps into cardio_steps, overnight HRV (RMSSD and isolated HealthKit SDNN) into hrv_logs, overnight RHR/RMSSD into cardio_readiness, sleep sessions/efficiency into sleep_logs + state.wearableSleep, and deduplicated/telemetry-merged workouts into cardio_sessions.
Performs Day-1 30-to-60-day historical backfill on initial provider connection to eliminate cold-start lockouts in hrv-readiness, cardio-load, sleep-scs, and load-analytics, emitting wearable:sync, biometrics:daily, and training:load events.

### kernel/kernel-dock.js
Implements the kernel-dock shell cartridge that composes
loaded feature cartridges into a main view container and persistent
navigation dock. It aggregates nav, tab, widget, action, and drawer
descriptors—synthesizing a grid-based Home view when widgets exist, rendering
live/offline outbox and command-palette triggers, and executing actions or
drawers via UI sheets with toast feedback. As side effects, it keeps
state.activeView synchronized with URL query parameters and navigation
events through global popstate and nav:change listeners that are removed
when dispose() is called.

### kernel/kernel-sync.js
Implements the kernel-sync cartridge to manage offline
IndexedDB outbox flushing and URL hash payload ingestion for the application
kernel. It periodically and on-demand drains queued SQL write batches from
the outbox object store into db.batch() when a phoneId session is
active, keeping state.outboxCount synchronized, emitting db:changed
events, and surfacing status notifications via toast. As side effects, it
decodes and strips rpc_res and deflate-compressed join hash fragments via
history.replaceState to dispatch bounce:* or share:join events, and
registers hashchange, online, event-bus, and 15-second interval listeners
cleaned up by dispose().

### mobile/companion.js
Initializes a zero-cloud peer-to-peer companion that bridges an encrypted local SQLite database (FastSQL) and native Capacitor plugins over a password-protected Trystero room.
Exposes an allowlisted RPC handler enabling remote peers to execute database queries, mutations, batches, and restores alongside native device haptics, geolocation, local notifications, and barcode scanning.
Tracks database revisions in localStorage, broadcasts change events, and schedules debounced 30-second native snapshot exports (snap.sqlite) over P2P while returning a teardown callback to clear timers, leave the room, and close the database.

### web/boot.js
Is the microkernel entry point that parses the declarative JSON manifest from #app and composes the core, mesh, UI, and plugin subsystems.
It constructs the frozen ctx dependency container shared across all cartridges and awaits sequential discovery and initialization of configured module directories.
As boot-time side effects, it updates document.title, initiates the P2P mesh connection via createMesh, registers runtime hot-plug hooks on window, and mounts the active shell cartridge to document.body.

### web/core.js
Implements the Tier 0 browser-local substrate for reactive state, pub/sub messaging, URL routing, persistent storage, and compact share-link encoding.
Its key responsibilities include exposing a lazy VanJS state proxy, an EventTarget bus, content-addressed OPFS asset storage, a cached IndexedDB outbox queue, and deflate-raw Base64URL/QR codecs.
Upon initialization, it hydrates session defaults from localStorage and location.search, applies any saved ui_theme to document.documentElement.style.colorScheme, and mutates browser history via history.replaceState during navigation.

### web/mesh.js
Provides the Tier 1 encrypted peer-to-peer transport layer, native companion RPC proxy, and offline-tolerant SQLite/event bridge built on Trystero.
It routes native plugin calls over WebRTC requests to a connected companion phone (falling back to pocket:// deep links on mobile), caches query results in localStorage, and diverts offline writes into the IndexedDB outbox.
Initializing this module immediately joins the configured Trystero room, subscribes to mesh:reconnect, requests persistent storage to mirror incoming SQLite snapshots to OPFS, and dispatches live connection events and toasts.

### web/plug.js
Implements the recursive module discovery engine and runtime hot-plugging lifecycle for ./kernel/ and ./features/ cartridges.
It resolves module URLs via the GitHub Git Trees API with localStorage ETag caching on GitHub Pages—falling back to recursive HTTP directory, HTML, and index.json scanning—before dynamically importing and invoking each cartridge's default export.
Beyond updating the reactive registry state as module groups settle, it attaches window.plugCode and window.unplug globals to support live blob-URL cartridge injection, disposal, and removal.

### web/ui.js
Owns the microkernel presentation layer, providing base styling, top-layer modal and sheet dialogs, error-isolated mounting helpers, and shell rendering.
It exposes a frozen ui API (mount, open, openModal, openSheet, closeSheet, openCommand, and confirm) alongside mountShell to render the first registered cartridge implementing a shell() function.
As module-level and runtime side effects, importing it immediately appends a constructable CSSStyleSheet to document.adoptedStyleSheets, while dialog calls dynamically append, show, and remove &lt;dialog&gt; elements in document.body.