# Technical Architecture (`gemx` v1.6.0)

## 1. Directory & Module Layout

*   `gemx/manifest.json` & `package.json`: Chrome MV3 manifest (`storage`,
    `scripting`, `tabs`; host permissions for `https://gemini.google.com/*` and
    `http://127.0.0.1:8766/*`) and ES6 module configuration.
*   `chatx/bin/check_chatx.js`: Zero-CWD manifest and `node --check` validator.
*   `chatx/ext/`:
    *   `background.js`: MV3 service worker proxying `127.0.0.1:8766` requests,
        running `MAIN`-world `GeminiPageRuntime` (`v1.4.0`) thinking sync,
        baseline stream polling, `[SPRINT]` stage-and-send, and account-scoped
        new-tab `[ATTACH]` / `[SPRINT]` handoffs + KV/state seeding.
    *   `content.js` & `gemx_bootstrap.js`: Dynamic ES6 HUD loader, passive
        upload SHA-256 sniffer, `GEMX_SEED_UPLOAD_RECORDS` and
        `GEMX_SEED_SPRINT_STATE` listeners, synchronous pre-send thinking guard
        (with `setVerifiedEffort` & manual-send sprint pause), and hotkeys.
*   `chatx/lib/javascript/mxy/chatx/` (mirrored 1:1 in `chatx/tests/`):
    *   `GemxConfig`: Thresholds, `[PROBE]`/`[ATTACH]`/`[SPRINT]`/smart-test
        detectors, and code-isolated `📊 Context Telemetry` parsers.
    *   `HodoBridgeClient`: Relayed `127.0.0.1:8766` client (`/pack`, `/ingest`,
        `/apply-quarantine`, `/run-tests`, `/probe`, `/prompts`).
    *   `SprintController`: Safe-branch `[SPRINT]` & `[SPRINT_UPDATE]` state
        machine, 2-phase stream poller, 3-round quarantine/Track A-B repair
        loops, and `>= 750k` Context-Window Gate + fresh-chat handoff driver.
    *   `SprintHudRenderer`: Rail `Sprint` / `⚡ YOLO` controls, `[SPRINT]` Plan
        Cards, `[SPRINT_UPDATE]` badges, Context Gate banner, & Sprint drawer.
    *   `AttachCardController`: `[FILE:...]`-before-`[ATTACH]` coordinator.
    *   `ProbeCardController`: Sandboxed `[PROBE]` runner (`autoSend` support).
    *   `FailedTurnRecoveryTracker`: Pre-code prose snapshotter & retry builder.
    *   `TurnAndThoughtInspector`: DOM turn, chip, thought, & block extractor.
    *   `KvCacheLedger`: Disambiguated & expandable constituent KV engine.
    *   `PromptAttachmentInjector`: Multi-account FIFO upload & prompt stager.
    *   `GemxHudView`: Shadow-DOM HUD rail, drawers, and Mode B workbench bars.
