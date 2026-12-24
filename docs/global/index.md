---
title: Globals
kind: global
longname: Globals
---

# Globals

---

## Other

<MemberHeading id="featurescardiocardio-blejs" depth="3" name="features/cardio/cardio-ble.js" sig="features/cardio/cardio-ble.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-ble-js/#L5" sourceLabel="cardio-ble.js:5" />

Connects Web Bluetooth or native BLE heart-rate straps and parses R-R intervals. Emits ble:hr events and cleans up GATT listeners on dispose.

<MemberHeading id="featurescardiocardio-boardjs" depth="3" name="features/cardio/cardio-board.js" sig="features/cardio/cardio-board.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-board-js/#L5" sourceLabel="cardio-board.js:5" />

Displays community personal bests and publishes opt-in verified records over mesh. Coordinates exclusively through cardio:pb-new, cardio:prof, and incoming mesh:event listeners.

<MemberHeading id="featurescardiocardio-exportjs" depth="3" name="features/cardio/cardio-export.js" sig="features/cardio/cardio-export.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-export-js/#L5" sourceLabel="cardio-export.js:5" />

Exports saved or active GPS tracks to downloadable GPX and TCX XML files. Stores generated blobs via assets.put and tracks updates via cardio:route and cardio:track.

<MemberHeading id="featurescardiocardio-gpsjs" depth="3" name="features/cardio/cardio-gps.js" sig="features/cardio/cardio-gps.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-gps-js/#L5" sourceLabel="cardio-gps.js:5" />

Records foreground GPS tracks, distance, and elevation changes. Emits cardio:gps and cardio:track updates while syncing watch lifecycle to cardio:live-state.

<MemberHeading id="featurescardiocardio-historyjs" depth="3" name="features/cardio/cardio-history.js" sig="features/cardio/cardio-history.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-history-js/#L5" sourceLabel="cardio-history.js:5" />

Displays recent cardio sessions and a summary widget from SQLite. Refreshes on cardio:log changes and emits cardio:track to map selected routes.

<MemberHeading id="featurescardiocardio-importjs" depth="3" name="features/cardio/cardio-import.js" sig="features/cardio/cardio-import.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-import-js/#L5" sourceLabel="cardio-import.js:5" />

Imports GPX and TCX files into trackpoints, computing distance and elevation gain. Persists new routes and running sessions to SQLite and emits cardio:track.

<MemberHeading id="featurescardiocardio-livejs" depth="3" name="features/cardio/cardio-live.js" sig="features/cardio/cardio-live.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-live-js/#L5" sourceLabel="cardio-live.js:5" />

Runs the live cardio workout timer, HR zone tracking, and TRIMP calculation. Consumes HR/GPS events, emits cardio:live-state, and persists finished sessions to SQLite.

<MemberHeading id="featurescardiocardio-loadjs" depth="3" name="features/cardio/cardio-load.js" sig="features/cardio/cardio-load.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-load-js/#L5" sourceLabel="cardio-load.js:5" />

Renders dual-axis cold-start and 60-day harmonized sRPE/TRIMP SVG load charts. Queries cardio_sessions on db:changed and publishes metrics via state.cardioLoad and cardio:load.

<MemberHeading id="featurescardiocardio-logjs" depth="3" name="features/cardio/cardio-log.js" sig="features/cardio/cardio-log.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-log-js/#L5" sourceLabel="cardio-log.js:5" />

Provides a manual form for structured workouts including pace, watts, and sRPE. Reads zone profiles via state/events and inserts sessions into SQLite cardio_sessions.

<MemberHeading id="featurescardiocardio-pbsjs" depth="3" name="features/cardio/cardio-pbs.js" sig="features/cardio/cardio-pbs.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-pbs-js/#L5" sourceLabel="cardio-pbs.js:5" />

Computes verified running personal bests using sliding-window GPS splits. Updates SQLite cardio_pbs on cardio:log changes and emits cardio:pb-new for new records.

<MemberHeading id="featurescardiocardio-routesjs" depth="3" name="features/cardio/cardio-routes.js" sig="features/cardio/cardio-routes.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-routes-js/#L5" sourceLabel="cardio-routes.js:5" />

Visualizes GPS routes and elevation profiles as SVGs with link sharing. Syncs cardio_routes via SQLite, listens for cardio:track, and saves incoming share:join routes.

<MemberHeading id="featurescardiocardio-stepsjs" depth="3" name="features/cardio/cardio-steps.js" sig="features/cardio/cardio-steps.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-steps-js/#L6" sourceLabel="cardio-steps.js:6" />

Tracks daily step totals via a standalone view, summary widget, and manual +1k increment control. Persists priority-ranked counts to SQLite cardio_steps and refreshes automatically on cardio:steps db:changed events. Operates as an air-gapped, zero-import cartridge that cleans up all event subscriptions in dispose().

<MemberHeading id="featurescardiocardio-syncjs" depth="3" name="features/cardio/cardio-sync.js" sig="features/cardio/cardio-sync.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-sync-js/#L5" sourceLabel="cardio-sync.js:5" />

Bridges native wearable and OAuth cloud providers into local storage. Invokes platform sync APIs and writes steps and sessions to SQLite.

<MemberHeading id="featurescardiocardio-zonesjs" depth="3" name="features/cardio/cardio-zones.js" sig="features/cardio/cardio-zones.js" />

<MemberMeta sourceHref="/source/features/cardio/cardio-zones-js/#L5" sourceLabel="cardio-zones.js:5" />

Manages heart-rate zone thresholds (RHR, MaxHR, LTHR) and leaderboard opt-in. Broadcasts profile updates via state.cardioProf and cardio:prof events with zero DB dependency.

<MemberHeading id="featureshrvhrv-blejs" depth="3" name="features/hrv/hrv-ble.js" sig="features/hrv/hrv-ble.js" />

<MemberMeta sourceHref="/source/features/hrv/hrv-ble-js/#L6" sourceLabel="hrv-ble.js:6" />

Captures BLE RR beats via native or Web Bluetooth. Persists raw traces to hrv_logs and emits hrv:pair. Standalone cartridge exposing a morning command and dispose cleanup.

<MemberHeading id="featureshrvhrv-chartjs" depth="3" name="features/hrv/hrv-chart.js" sig="features/hrv/hrv-chart.js" />

<MemberMeta sourceHref="/source/features/hrv/hrv-chart-js/#L6" sourceLabel="hrv-chart.js:6" />

Plots 60d baseline SVG trends, SWC bands, and 7d averages. Reads hrv_logs on db:changed and syncs selection via hrv:pair. Standalone chart cartridge removing listeners on dispose.

<MemberHeading id="featureshrvhrv-manualjs" depth="3" name="features/hrv/hrv-manual.js" sig="features/hrv/hrv-manual.js" />

<MemberMeta sourceHref="/source/features/hrv/hrv-manual-js/#L6" sourceLabel="hrv-manual.js:6" />

Handles manual HRV entry, CSV imports, and posture/RPE state. Writes rows to hrv_logs, updates hrvMeta, and emits hrv:pair. Standalone cartridge supporting raw RR and summary files.

<MemberHeading id="featureshrvhrv-nonlinearjs" depth="3" name="features/hrv/hrv-nonlinear.js" sig="features/hrv/hrv-nonlinear.js" />

<MemberMeta sourceHref="/source/features/hrv/hrv-nonlinear-js/#L6" sourceLabel="hrv-nonlinear.js:6" />

Computes 5-min SDNN, pNN50, Poincaré SD1/SD2, and DFA α1 metrics. Queries high-SQI hrv_logs on db:changed and follows hrv:pair. Standalone Poincaré SVG cartridge removing listeners on dispose.

<MemberHeading id="featureshrvhrv-ppgjs" depth="3" name="features/hrv/hrv-ppg.js" sig="features/hrv/hrv-ppg.js" />

<MemberMeta sourceHref="/source/features/hrv/hrv-ppg-js/#L6" sourceLabel="hrv-ppg.js:6" />

Probes camera torch capability for optical PPG beat detection. Writes raw RR traces to hrv_logs and emits hrv:pair. Standalone cartridge releasing media streams and frames on dispose.

<MemberHeading id="featureshrvhrv-readinessjs" depth="3" name="features/hrv/hrv-readiness.js" sig="features/hrv/hrv-readiness.js" />

<MemberMeta sourceHref="/source/features/hrv/hrv-readiness-js/#L6" sourceLabel="hrv-readiness.js:6" />

Models isolated 7d readiness, 60d SWC bands, and fatigue nudges. Syncs hrvReadiness state and emits hrv:nudge from hrv_logs. Standalone cartridge exposing a widget and dispose cleanup.

<MemberHeading id="featureshrvhrv-scorerjs" depth="3" name="features/hrv/hrv-scorer.js" sig="features/hrv/hrv-scorer.js" />

<MemberMeta sourceHref="/source/features/hrv/hrv-scorer-js/#L6" sourceLabel="hrv-scorer.js:6" />

Filters RR artifacts and scores SQI, RMSSD, and readiness. Watches db:changed, updates hrv_logs, and emits hrv:inspect when gated. Headless standalone cartridge cleaning listeners on dispose.

<MemberHeading id="featureshrvhrv-spectraljs" depth="3" name="features/hrv/hrv-spectral.js" sig="features/hrv/hrv-spectral.js" />

<MemberMeta sourceHref="/source/features/hrv/hrv-spectral-js/#L6" sourceLabel="hrv-spectral.js:6" />

Computes 5-min LF, HF, and PSD graphs via 4Hz DFT. Queries high-SQI hrv_logs on db:changed and follows hrv:pair. Standalone SVG cartridge removing listeners on dispose.

<MemberHeading id="featureshrvhrv-tracejs" depth="3" name="features/hrv/hrv-trace.js" sig="features/hrv/hrv-trace.js" />

<MemberMeta sourceHref="/source/features/hrv/hrv-trace-js/#L6" sourceLabel="hrv-trace.js:6" />

Renders HRV capture history and a beat override sheet. Watches db:changed and hrv:inspect, saving overrides to hrv_logs. Standalone cartridge removing all listeners on dispose.

<MemberHeading id="featureshrvhrv-wearablesjs" depth="3" name="features/hrv/hrv-wearables.js" sig="features/hrv/hrv-wearables.js" />

<MemberMeta sourceHref="/source/features/hrv/hrv-wearables-js/#L6" sourceLabel="hrv-wearables.js:6" />

Syncs Tier 2 HRV metrics from Garmin, Fitbit, Oura, and HealthKit. Upserts scored records into hrv_logs and emits hrv:pair. Standalone cartridge isolating HealthKit SDNN from RMSSD baselines.

<MemberHeading id="featureskinekine-audiojs" depth="3" name="features/kine/kine-audio.js" sig="features/kine/kine-audio.js" />

<MemberMeta sourceHref="/source/features/kine/kine-audio-js/#L4" sourceLabel="kine-audio.js:4" />

Plays local soundtracks and embeds public YouTube playlists. Ducks Web Audio gain on kine:duck and manages blob URLs. Standalone cartridge closing audio context on dispose.

<MemberHeading id="featureskinekine-bodyjs" depth="3" name="features/kine/kine-body.js" sig="features/kine/kine-body.js" />

<MemberMeta sourceHref="/source/features/kine/kine-body-js/#L4" sourceLabel="kine-body.js:4" />

Logs anthropometrics and 7-day rolling medians. Persists SQLite kineBody, emits kine:body, and syncs on db:changed. Standalone cartridge with widget and listener cleanup.

<MemberHeading id="featureskinekine-calcjs" depth="3" name="features/kine/kine-calc.js" sig="features/kine/kine-calc.js" />

<MemberMeta sourceHref="/source/features/kine/kine-calc-js/#L4" sourceLabel="kine-calc.js:4" />

Computes BMI, Navy, Jackson-Pollock, 1RM, DOTS, and Wilks metrics. Runs purely in memory without storage or event side effects. Stateless standalone cartridge with no-op dispose.

<MemberHeading id="featureskinekine-calibrationjs" depth="3" name="features/kine/kine-calibration.js" sig="features/kine/kine-calibration.js" />

<MemberMeta sourceHref="/source/features/kine/kine-calibration-js/#L4" sourceLabel="kine-calibration.js:4" />

Estimates strength tier and load from calibration inputs. Persists settings to SQLite kineCfg and syncs on db:changed. Isolated cartridge disposing event listeners.

<MemberHeading id="featureskinekine-catalogjs" depth="3" name="features/kine/kine-catalog.js" sig="features/kine/kine-catalog.js" />

<MemberMeta sourceHref="/source/features/kine/kine-catalog-js/#L4" sourceLabel="kine-catalog.js:4" />

Displays the exercise library and movement substitution graph. Seeds SQLite kineEx and reacts to kineCfg updates via db:changed. Standalone cartridge disposing listeners.

<MemberHeading id="featureskinekine-cv-coachjs" depth="3" name="features/kine/kine-cv-coach.js" sig="features/kine/kine-cv-coach.js" />

<MemberMeta sourceHref="/source/features/kine/kine-cv-coach-js/#L4" sourceLabel="kine-cv-coach.js:4" />

Tracks joint angles, reps, tempo, and voice cues. Consumes kine:pose and kineCfg, emitting rep and duck events. Standalone cartridge canceling speech and listeners on dispose.

<MemberHeading id="featureskinekine-cv-reviewjs" depth="3" name="features/kine/kine-cv-review.js" sig="features/kine/kine-cv-review.js" />

<MemberMeta sourceHref="/source/features/kine/kine-cv-review-js/#L4" sourceLabel="kine-cv-review.js:4" />

Records webcam review clips to OPFS storage. Auto-purges unkept WebM clips on kine:session. Standalone cartridge stopping recorders and revoking URLs on dispose.

<MemberHeading id="featureskinekine-cv-visionjs" depth="3" name="features/kine/kine-cv-vision.js" sig="features/kine/kine-cv-vision.js" />

<MemberMeta sourceHref="/source/features/kine/kine-cv-vision-js/#L4" sourceLabel="kine-cv-vision.js:4" />

Runs webcam pose tracking in an OffscreenCanvas Worker. Emits kine:pose landmarks and reads active exercise plane. Standalone cartridge closing workers and camera streams.

<MemberHeading id="featureskinekine-demojs" depth="3" name="features/kine/kine-demo.js" sig="features/kine/kine-demo.js" />

<MemberMeta sourceHref="/source/features/kine/kine-demo-js/#L4" sourceLabel="kine-demo.js:4" />

Animates exercise demos and triggers device casting. Listens to kine:tick, kine:cast-req, and state.kineActive. Stateless cartridge canceling frames and listeners on dispose.

<MemberHeading id="featureskinekine-photosjs" depth="3" name="features/kine/kine-photos.js" sig="features/kine/kine-photos.js" />

<MemberMeta sourceHref="/source/features/kine/kine-photos-js/#L4" sourceLabel="kine-photos.js:4" />

Stores PIN-locked, EXIF-stripped WebP photos with split compare. Saves hashes to SQLite kinePhotos and kineCfg. Standalone cartridge revoking object URLs on dispose.

<MemberHeading id="featureskinekine-plannerjs" depth="3" name="features/kine/kine-planner.js" sig="features/kine/kine-planner.js" />

<MemberMeta sourceHref="/source/features/kine/kine-planner-js/#L4" sourceLabel="kine-planner.js:4" />

Builds adaptive workouts and estimates METs calorie burn. Reads SQLite logs and catalog, caching plans and emitting kine:start. Standalone cartridge with dashboard widget.

<MemberHeading id="featureskinekine-playerjs" depth="3" name="features/kine/kine-player.js" sig="features/kine/kine-player.js" />

<MemberMeta sourceHref="/source/features/kine/kine-player-js/#L4" sourceLabel="kine-player.js:4" />

Runs workout timers, wake lock, cues, and session logging. Persists SQLite kineLogs and emits kine:\* playback events. Standalone cartridge disposing timers, audio, and listeners.

<MemberHeading id="featureskinekine-profilejs" depth="3" name="features/kine/kine-profile.js" sig="features/kine/kine-profile.js" />

<MemberMeta sourceHref="/source/features/kine/kine-profile-js/#L4" sourceLabel="kine-profile.js:4" />

Manages workout program, format, equipment, and injury limits. Saves changes to SQLite kineCfg and reloads on db:changed. Standalone cartridge with listener cleanup.

<MemberHeading id="featuresloadload-ingestjs" depth="3" name="features/load/load-ingest.js" sig="features/load/load-ingest.js" />

<MemberMeta sourceHref="/source/features/load/load-ingest-js/#L6" sourceLabel="load-ingest.js:6" />

Ingests load bus events into daily rollups. Writes training_load_events and daily_load_ledger tables. Runs air-gapped, clearing bus listeners on dispose.

<MemberHeading id="featuresrecoveryrecovery-decayjs" depth="3" name="features/recovery/recovery-decay.js" sig="features/recovery/recovery-decay.js" />

<MemberMeta sourceHref="/source/features/recovery/recovery-decay-js/#L2" sourceLabel="recovery-decay.js:2" />

Computes 36-72h muscle decay and 7-day forecast. Reads SQLite recovery_logs and state.readiness, emitting recovery:log. Runs standalone as a tab and widget.

<MemberHeading id="featuresrecoveryrecovery-ewmajs" depth="3" name="features/recovery/recovery-ewma.js" sig="features/recovery/recovery-ewma.js" />

<MemberMeta sourceHref="/source/features/recovery/recovery-ewma-js/#L2" sourceLabel="recovery-ewma.js:2" />

Charts 28-day EWMA load and flags HRV-aware spikes. Reads SQLite recovery_logs and updates state.readiness. Runs standalone and syncs via database events.

<MemberHeading id="featuresrecoveryrecovery-logjs" depth="3" name="features/recovery/recovery-log.js" sig="features/recovery/recovery-log.js" />

<MemberMeta sourceHref="/source/features/recovery/recovery-log-js/#L2" sourceLabel="recovery-log.js:2" />

Logs workout RPE, fatigue, and notes via modal. Writes SQLite recovery_logs and emits recovery:logged. Runs standalone to handle completion events.

<MemberHeading id="featuresrecoveryrecovery-protocolsjs" depth="3" name="features/recovery/recovery-protocols.js" sig="features/recovery/recovery-protocols.js" />

<MemberMeta sourceHref="/source/features/recovery/recovery-protocols-js/#L2" sourceLabel="recovery-protocols.js:2" />

Displays strength and cardio recovery protocol checklists. Queries latest SQLite modality and emits recovery:log. Runs standalone and syncs via log events.

<MemberHeading id="featuresrecoveryrecovery-reportjs" depth="3" name="features/recovery/recovery-report.js" sig="features/recovery/recovery-report.js" />

<MemberMeta sourceHref="/source/features/recovery/recovery-report-js/#L2" sourceLabel="recovery-report.js:2" />

Renders session deltas, kcal, and HR zone splits. Reads SQLite recovery_logs and opens post-log sheets. Runs standalone and syncs via log events.

<MemberHeading id="featuresrecoveryrecovery-sorenessjs" depth="3" name="features/recovery/recovery-soreness.js" sig="features/recovery/recovery-soreness.js" />

<MemberMeta sourceHref="/source/features/recovery/recovery-soreness-js/#L2" sourceLabel="recovery-soreness.js:2" />

Edits 12-muscle soreness, sets, and session metrics. Updates latest SQLite recovery_logs and emits recovery:log. Runs standalone and syncs via database events.

<MemberHeading id="featuressleepsleep-auditjs" depth="3" name="features/sleep/sleep-audit.js" sig="features/sleep/sleep-audit.js" />

<MemberMeta sourceHref="/source/features/sleep/sleep-audit-js/#L6" sourceLabel="sleep-audit.js:6" />

Standalone audit log recording sleep entry revision diffs. Owns SQLite sleep_log_audit and opens detail sheets on demand. Syncs via sleep:saved, sleep:audit, and db:changed listeners.

<MemberHeading id="featuressleepsleep-cyclesjs" depth="3" name="features/sleep/sleep-cycles.js" sig="features/sleep/sleep-cycles.js" />

<MemberMeta sourceHref="/source/features/sleep/sleep-cycles-js/#L6" sourceLabel="sleep-cycles.js:6" />

Standalone 90-minute bedtime and wake-cycle calculator. Persists user sleep duration targets in SQLite sleep_prefs. Stays synchronized with sibling cartridges via db:changed listeners.

<MemberHeading id="featuressleepsleep-dream-archivejs" depth="3" name="features/sleep/sleep-dream-archive.js" sig="features/sleep/sleep-dream-archive.js" />

<MemberMeta sourceHref="/source/features/sleep/sleep-dream-archive-js/#L6" sourceLabel="sleep-dream-archive.js:6" />

Standalone dream archive with chunk sheets and audio playback. Reads sleep_dreams and chunks while revoking blob URLs on dispose. Updates transcripts via sleep:transcript and reloads on db:changed.

<MemberHeading id="featuressleepsleep-dream-writejs" depth="3" name="features/sleep/sleep-dream-write.js" sig="features/sleep/sleep-dream-write.js" />

<MemberMeta sourceHref="/source/features/sleep/sleep-dream-write-js/#L6" sourceLabel="sleep-dream-write.js:6" />

Standalone virtualized dream editor supporting 2k-char chunks. Owns sleep_dreams and sleep_dream_chunks in SQLite. Attaches voice notes via sleep:audio-ready and emits sleep:transcribe.

<MemberHeading id="featuressleepsleep-entryjs" depth="3" name="features/sleep/sleep-entry.js" sig="features/sleep/sleep-entry.js" />

<MemberMeta sourceHref="/source/features/sleep/sleep-entry-js/#L6" sourceLabel="sleep-entry.js:6" />

Standalone logger and editor for sleep sessions with auto-nap tagging. Owns sleep_logs in SQLite and calculates net duration. Listens to sleep:edit and emits sleep:saved.

<MemberHeading id="featuressleepsleep-factorsjs" depth="3" name="features/sleep/sleep-factors.js" sig="features/sleep/sleep-factors.js" />

<MemberMeta sourceHref="/source/features/sleep/sleep-factors-js/#L6" sourceLabel="sleep-factors.js:6" />

Standalone tracker for pre-sleep factors and quality correlations. Owns SQLite sleep_factors and safely reads sleep_logs for averages. Reloads automatically on external db:changed events.

<MemberHeading id="featuressleepsleep-historyjs" depth="3" name="features/sleep/sleep-history.js" sig="features/sleep/sleep-history.js" />

<MemberMeta sourceHref="/source/features/sleep/sleep-history-js/#L6" sourceLabel="sleep-history.js:6" />

Standalone viewer for recent sleep logs and wearable metrics. Updates sleep_logs and reads state.wearableSleep safely. Syncs via wearable:sync and db:changed, emitting edit and audit events.

<MemberHeading id="featuressleepsleep-hygienejs" depth="3" name="features/sleep/sleep-hygiene.js" sig="features/sleep/sleep-hygiene.js" />

<MemberMeta sourceHref="/source/features/sleep/sleep-hygiene-js/#L6" sourceLabel="sleep-hygiene.js:6" />

Standalone bedroom checklist and educational CBT-I hygiene guide. Persists checklist toggles in SQLite sleep_prefs. Stays synchronized across air-gapped siblings via db:changed listeners.

<MemberHeading id="featuressleepsleep-scsjs" depth="3" name="features/sleep/sleep-scs.js" sig="features/sleep/sleep-scs.js" />

<MemberMeta sourceHref="/source/features/sleep/sleep-scs-js/#L6" sourceLabel="sleep-scs.js:6" />

Standalone Sleep Consistency Score calculator and dashboard widget. Reads sleep_logs and sleep_prefs safely to compute circular variability. Listens to db:changed and sleep:saved, triggering jetlag toasts.

<MemberHeading id="featuressleepsleep-voicejs" depth="3" name="features/sleep/sleep-voice.js" sig="features/sleep/sleep-voice.js" />

<MemberMeta sourceHref="/source/features/sleep/sleep-voice-js/#L6" sourceLabel="sleep-voice.js:6" />

Standalone dream voice recorder with local speech transcription. Stores audio blobs in assets and cloud flags in sleep_prefs. Emits sleep:audio-ready and stops media streams on dispose.

<MemberHeading id="featuresstrengthstrength-1rmjs" depth="3" name="features/strength/strength-1rm.js" sig="features/strength/strength-1rm.js" />

<MemberMeta sourceHref="/source/features/strength/strength-1rm-js/#L2" sourceLabel="strength-1rm.js:2" />

./features/strength-1rm.js estimates 1RM values and renders PR sparklines. It reads completed str_log working sets and unit state. It refreshes on db:changed and str:set events.

<MemberHeading id="featuresstrengthstrength-anatomyjs" depth="3" name="features/strength/strength-anatomy.js" sig="features/strength/strength-anatomy.js" />

<MemberMeta sourceHref="/source/features/strength/strength-anatomy-js/#L2" sourceLabel="strength-anatomy.js:2" />

./features/strength-anatomy.js renders a muscle-focus SVG widget for active lifts. It queries str_log and str_ex to highlight primary and secondary muscles. Clicking muscles emits str:filter to siblings.

<MemberHeading id="featuresstrengthstrength-catalogjs" depth="3" name="features/strength/strength-catalog.js" sig="features/strength/strength-catalog.js" />

<MemberMeta sourceHref="/source/features/strength/strength-catalog-js/#L2" sourceLabel="strength-catalog.js:2" />

./features/strength-catalog.js serves a searchable 1000-exercise catalog and routine builder. It saves favorites to SQLite str_ex. It emits str:add and listens to str:filter and db:changed.

<MemberHeading id="featuresstrengthstrength-custom-exjs" depth="3" name="features/strength/strength-custom-ex.js" sig="features/strength/strength-custom-ex.js" />

<MemberMeta sourceHref="/source/features/strength/strength-custom-ex-js/#L2" sourceLabel="strength-custom-ex.js:2" />

./features/strength-custom-ex.js creates custom exercises and toggles per-exercise units. It writes rows to SQLite str_ex and optionally publishes via mesh. It stays synced through db:changed listeners.

<MemberHeading id="featuresstrengthstrength-logjs" depth="3" name="features/strength/strength-log.js" sig="features/strength/strength-log.js" />

<MemberMeta sourceHref="/source/features/strength/strength-log-js/#L2" sourceLabel="strength-log.js:2" />

./features/strength-log.js logs sets in SQLite str_log. It toggles units, sessions, and endurance clamping via state. It emits str:set and listens to str:add and session events.

<MemberHeading id="featuresstrengthstrength-overloadjs" depth="3" name="features/strength/strength-overload.js" sig="features/strength/strength-overload.js" />

<MemberMeta sourceHref="/source/features/strength/strength-overload-js/#L2" sourceLabel="strength-overload.js:2" />

./features/strength-overload.js calculates progressive overload and deload targets. It reads strength SQLite tables and shared state safely. Applying targets emits str:add to sibling cartridges.

<MemberHeading id="featuresstrengthstrength-platesjs" depth="3" name="features/strength/strength-plates.js" sig="features/strength/strength-plates.js" />

<MemberMeta sourceHref="/source/features/strength/strength-plates-js/#L2" sourceLabel="strength-plates.js:2" />

./features/strength-plates.js calculates barbell plate stacks and warm-up ramps. It reads shared unit state and reacts to str:set updates. Adding warm-ups emits str:add with zero database writes.

<MemberHeading id="featuresstrengthstrength-programsjs" depth="3" name="features/strength/strength-programs.js" sig="features/strength/strength-programs.js" />

<MemberMeta sourceHref="/source/features/strength/strength-programs-js/#L2" sourceLabel="strength-programs.js:2" />

./features/strength-programs.js manages mesocycle templates and deload weeks in SQLite str_tpl. It snapshots str_log sessions and updates shared session state. Applying weeks emits str:session and str:add.

<MemberHeading id="featuresstrengthstrength-restjs" depth="3" name="features/strength/strength-rest.js" sig="features/strength/strength-rest.js" />

<MemberMeta sourceHref="/source/features/strength/strength-rest-js/#L2" sourceLabel="strength-rest.js:2" />

./features/strength-rest.js runs a rest timer widget and quick-log action. It drives worker countdowns, audio cues, haptics, and native updates. It updates str_log and emits str:set.

<MemberHeading id="featuresstrengthstrength-rpejs" depth="3" name="features/strength/strength-rpe.js" sig="features/strength/strength-rpe.js" />

<MemberMeta sourceHref="/source/features/strength/strength-rpe-js/#L2" sourceLabel="strength-rpe.js:2" />

./features/strength-rpe.js stores RPE, tempo, and notes in SQLite str_meta. It reorders exercises by updating str_log rows. It syncs via shared state and db:changed events.
