# Architectural Decisions & Canonical GemX UI Terminology

## ADR-001: Shadow-DOM Isolation & Service-Worker Bridge Relay

GemX mounts inside an isolated Shadow-DOM host (#wmc-gemx-root) on
gemini.google.com tabs so it never collides with Chrome Side Panel extensions
(compactorx and audiox) or page styles. All localhost HTTP traffic to
hodo-serve (127.0.0.1:8766) relays through ext/background.js via
GEMX_BRIDGE_REQUEST so page CSP and Private Network Access rules never block
bridge requests. Injected in-page capture toolbars carry data-gemx-injected=1
so TurnAndThoughtInspector excludes HUD chrome from extracted model text.

## ADR-002: Persistent MV3 Sprint Keepalive & Idle-Wait Picker Guard

Chrome MV3 suspends idle service workers after ~30s and throttles hidden-tab
timers. Whenever a sprint or Stage-0 discovery seed is active, GemX holds an
open chrome.runtime.connect port named wmc-gemx-sprint-keepalive to
background.js and routes SprintController sleeps through GEMX_SLEEP_MS. Before
returning EDITOR_BUSY on thinking-picker synchronization, GeminiPageRuntime
awaits waitUntilGeminiIdle (up to 4500ms) so end-of-stream DOM settle jitter
never triggers false mid-stream picker alerts. While any Capture Action Bar
apply or test request is in flight, GemxHudView polls GET /status every 400ms
to render live active_operation phases in real time.

## ADR-003: Canonical GemX UI Terminology (1:1 Parity With GemxConfig.UI_LABELS)

Agents and documentation MUST use these exact verified UI labels (and NEVER
invent unverified synonyms):

- Top-Right HUD Rail Controls:
  - Sprint: Opens or closes the Sprint inspector drawer.
  - Seed: Opens or closes the 3-tier Quick-Seed launcher drawer.
  - Harvest: Walks Turn 1..N to archive the conversation to wmc.qs (click again
    while active to stop).
  - Triage: Stages a scientific Track A or Track B bug-triage prompt.
  - TOC: Opens or closes the Conversation Turn Navigator drawer.
  - KV: Opens or closes the KV-Cache & Turn Token Telemetry drawer.
  - Issue: Records a sanitized black-box diagnostic bundle to @issue:latest.
- Consolidated Sprint & Inspector Drawer Header Controls:
  - ⚡ YOLO: Arms or disarms automatic Turn-0 sprint execution inside the Sprint
    drawer controls row (#gxLblYolo / #gxChkYolo).
  - Archive: ON / Archive: PAUSED: Toggles passive live turn archiving inside
    the Inspector Drawer settings header bar (#gxDrawerHdrBar).
  - KV Guard: ON / KV Guard: PAUSED: Toggles Two-Signal WMC-KV stamping and
    compaction verification inside #gxDrawerHdrBar.
- Override, Queue, & Test Alert Toasts:
  - 🚀 Send Anyway: Bypasses thinking-picker check once (Alt+Shift+Enter).
  - ✏️ Strip Gear & Send: Strips leading gear tag in composer and submits.
  - ⚡ Send Now: Immediately claims a cross-tab stream slot override.
  - 📎 Attach Log & Fix: Attaches last_test_output.txt with a triage prompt.
- Context-Window Gate Toast:
  - ▶ Proceed 1 More Turn Here: Grants a 1-turn context lease below hard wall.
  - 🔀 Spawn Fresh Chat & Continue Sprint: Packs remaining sprint into new tab.
  - ⏸ Stay Paused: Leaves sprint paused at the context gate.
- Capture Action Bar & In-Page Workbench Cards:
  - ⚡ Apply & Test: Applies testable code/manifest blocks and runs Seatbelt.
  - ⬇️ Apply via hodo: Applies non-code specs, ledgers, or partial chunks.
  - 📝 Open in Emacs: Opens active quarantine ERRORS.txt inside Emacs.
  - 🔧 Promote & Test: Promotes repaired quarantine files and runs tests.
  - 🔧 Promote Quarantine: Promotes repaired non-code quarantine files.
  - ⚠️ Force Overwrite: Overrides 409 base-hash external disk edit conflicts.
  - 🛡️ Confirm Privileged Apply: Authorizes 422 control-plane/high-risk writes.
  - 🚀 Run & Send: Runs PROBE steps and auto-sends to resume an active sprint.
  - ▶ Run & Stage in Composer: Runs PROBE steps and stages output unsent.
  - 📥 Queue in hodo-serve: Enqueues a Mode B EXEC command as PENDING in
    hodo-serve for host-only approval via :run #N or Emacs.
  - Auto-send after host approval: Unchecked EXEC card checkbox setting queued
    mode=send while still requiring host approval and an empty composer draft.
  - 🌱 Stage-0 Sprint Seed: Header prefix on batchless discovery seed cards.
  - 🏁 Safe-Branch Sprint Plan: Header prefix on Turn-0 manifest cards.
- Quick-Seed Launcher Drawer (SeedHudRenderer):
  - 3-Tier Quick-Seed Launcher: Drawer header title for Seed mode.
  - 🚀 Launch Quick-Seed: Resolves preset via /seed-preset and stages/sends.

## ADR-004: 800px Split-Screen Top Rail Compaction & Persistent Quick-Seed State

### Chosen Architecture

Side-by-side macOS split-screen tabs (<= 768px to 800px viewport width)
previously overflowed #gxRail when persistent session switches shared the rail
with turn navigation and workflow triggers. GemX v1.13.9 enforces a strict
split between high-frequency rail actions and persistent drawer settings:

- Compact Token Badge & Turn Arrows: #gxBand omits redundant ceiling percentage
  suffixes on the rail (preserving exact percentages in the KV drawer title),
  turn-navigation arrows use 2px 3px padding, and the archive trigger uses the
  concise label Harvest.
- Drawer Header Consolidation: ⚡ YOLO moves into #gxSprintDrawerCtrls inside
  the Sprint drawer (preserving #gxLblYolo and #gxChkYolo IDs) alongside
  automatic hiding of #gxSprintPlannerBox whenever hasPlanOrSeed is true, while
  Archive: ON / PAUSED and KV Guard: ON / PAUSED move into #gxDrawerHdrBar
  alongside Auto-Attach and Stream Lock.
- Reload-Persistent Quick-Seed State: SeedHudRenderer persists steeringNote,
  selectedProject, selectedTier, modeKind, and selectedWorkflowId in
  chrome.storage.local (wmcGemxQuickSeed_v1) with dirty-field guards so async
  /presets responses never overwrite user edits.

### Evaluated Options and Why Rejected or Superseded

- Superseded v1.12.4–v1.13.8 Top Rail Toggles (⚡ YOLO, Archive: ON / PAUSED,
  KV Guard: ON / PAUSED, and Harvest Chat): Mounting stateful toggles directly
  on #gxRail pushed TOC, KV, Issue, and collapse buttons past 800px in half-
  screen browser layouts; relocating rare-flip toggles into drawer headers
  keeps 100% of Top Rail actions visible without horizontal clipping.
- Superseded v1.13.6–v1.13.11 Browser-Triggered EXEC Run, Send, & Kill Buttons:
  Allowing any browser or extension caller to trigger run, send, skip, or kill
  over POST /exec-queue exposed host shell execution to untrusted DOM/XSS
  injection. GemX v1.13.12 restricts browser callers strictly to action=enqueue
  plus read-only list and peek, gates host execution behind a 0600 CSPRNG
  secret at todo/data/.exec_auth_token with Origin and Sec-Fetch-Site HTTP 403
  blocks, and enforces the Sacred Active-Draft Send Guard on relayed mode=send
  composer deliveries.
