# MetaClaw gemx Project Design

## 1. Purpose and Problem Statement

Working in gemini.google.com on multi-file specifications and software modules
creates nine recurring bottlenecks: manual scrolling across long turns,
forgotten thinking-level picker adjustments causing MOM HARD STOP refusals,
silent 5-hour quota downgrades to fast models, manual multi-batch execution
across code/test loops, manual multi-file packing when rotating to a fresh chat
tab, blind spots around KV-cache token consumption and duplicate-basename
attachments, lost pre-block reasoning on stream aborts, manual terminal loops
during hypothesis debugging, and manual Download plus hodo round-trips.

gemx eliminates all nine bottlenecks via an always-on Shadow-DOM HUD paired
with the cross-platform localhost ChelaX Server (127.0.0.1:8766) owned directly
by chatx/lib/python/mxy/chatx/server/.

## 2. Core Capabilities

* **Standalone Cross-Platform ChelaX Server (mxy.chatx.server):** Owns the local
  HTTP bridge daemon (:8766) across Windows, Linux, and macOS with zero runtime
  dependency on project todo so minimal friend installs only need AGENTS.md,
  common, and gemx. WorkspacePaths normalizes PurePosixPath to native Path with
  strict root containment, PortableStager enforces atomic UTF-8 plus LF writes
  and PART=k/N assembly, ProcessRunner delegates to mxy.core.sandbox when
  present with cross-OS process-tree timeout kills, TodoPluginHook lazily
  dispatches [TODO]/[REM]/[ADD]/[RFQ] and extended routes only when todo is
  installed, and ServiceLifecycle plus chatx_ctl.py manage setup, start, stop,
  status, doctor, and user-scope OS auto-start services alongside
  Start-ChelaX.bat and Start-ChelaX.command.
* **Safe-Branch SPRINT and SPRINT_UPDATE Automation:** Executes Turn-0 SPRINT
  manifests via SprintController, SprintHudRenderer, and SprintPlanReducer:
  freezes Turn-0 control-plane pre-authorization (excluding config/probe/*),
  handles PART=k/N continuations and dynamic SPRINT_UPDATE splits, overlays
  syntax quarantine repairs up to 3 attempts, runs per-batch and final Seatbelt
  unit/static suites with Track A/B scientific repair plus auto-PROBE, and
  pauses at the context-window gate (1-turn lease vs. fresh-chat handoff).
* **Optional Debugger Permission and Pre-Send Thinking Sync:** Declares
  debugger in manifest.json optional_permissions and checks
  chrome.permissions.contains inside SprintTabKeepAwake before attaching CDP so
  normal interactive Gemini browsing never displays Chrome's yellow debugging
  banner. Pre-send guards sync thinking effort without switching model families
  and hold throttled prompts unsent with 1-click override toasts.
* **DomCanary Structural Golden Drift Detector:** Defines declarative selector
  contracts in chatx/lib/javascript/mxy/chatx/dom/ (DomSkeletonNormalizer and
  DomCanary) for Gemini's turn action bar, CDK More menu, thinking drawer,
  model picker, and composer. Strips Angular _ngcontent-*, _nghost-*, dynamic
  ng-menu-* suffixes, BardVeMetadataKey metadata, and ripple styles, compares
  against chatx/data/dom_canary_goldens.json via make -C gemx dom-audit, and
  captures N-ancestor parent HTML whenever a primary selector misses.
* **Autonomous ATTACH, Smart Apply, PROBE, Recovery, and KV:** Applies
  companion FILE blocks before POST /pack, enforces 409 and 422 apply gates
  plus Quarantine promotion, runs sandboxed PROBE cards, stages aborted-turn
  retries, and tracks constituent KV freshness.
