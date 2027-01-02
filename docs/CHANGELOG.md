# gemx Changelog

## Sprint KV-FPAD-ID-FIX - 2026-12-23

- **Monotonic File-Pad Allocation & Legacy Tolerance (KvPossessionLedger):**
  Added non-mutating nextFilePadId(), duplicate fileId trailer rewriting on
  differing fileNames in registerFilePad(), and legacy duplicate-F1 variant
  retention across DOM rehydration so multi-pack chats never overwrite Turn 1
  file-pad slots.
- **Python & GemX file_pad_id Hint Plumbing (BridgeReadFilesService,
  ProbeRunner, BridgeDiagnosticsAndProbeRoutes, ReadCardController,
  ProbeCardController, SprintDiscoveryCoalescer):** Validated optional
  monotonic F{n} file_pad_id hints on /read-files and /probe routes (defaulting
  to F1) and replaced hardcoded id=F1 coalesced pack trailers with allocated
  F{n} identifiers.
- **Duplicate-F1 Rewrite, Collaborator Extraction, & Ignore Override
  (CompactionGuardController, KvGuardStorageAndUiHelper,
  CompactionDomRescuer):** Exposed nextFilePadId(), rewrote colliding F1
  fileSpecs prior to upload, extracted DOM rescue handoff into
  CompactionDomRescuer, and added a 1-click Ignore & Resume Turn override
  button (#gxBtnIgnoreCompacted) with persisted per-turn watermarks.

## Sprint CHELAX-NEON-ESC - 2026-12-23

- **Cold-Tab Post-Upload Settle Delay:** Added a 2,500ms post-upload settle
  wait on cold-tab uploads across UploadSpinnerTimeoutHelper, CdpTabKeepAwake,
  and GeminiComposerUploader with regression coverage in
  TestColdTabUploadSettle.
- **Latched Stop Auto-Clear on Error Stubs:** Added zero-char-delta error-stub
  Stop clearing in ThinkingIdleGuard, GeminiPageStateMonitor, and
  GeminiStreamAndStopRuntime so wedged black-square Stop states settle cleanly
  into error recovery without waiting for the 600s backstop.
- **12-18s Jittered Backoff & Carbon Escalation:** Updated RefusalStrikeLedger,
  FailedTurnRecoveryTracker, and PreMountRollbackRecoveryHelper to classify
  cold-tab Neon error stubs, run a cancel-aware 12-18s jittered backoff
  countdown, and escalate Strike-1 retries to /carbon high while pausing on
  Strike-2.
- **Prompt Template Split & Sync:** Split a lean <1.5 KB
  config/prompts/sprint_recon.md for Turn-1 Recon, deduplicated sprint_plan.md,
  synced acok_handoff_capsule.md and acok_attach_turn_n.md to the 1-turn
  same-turn write-plus-ATTACH protocol, and synced retry_aborted_with_draft.md.
- **Recon Template Wiring & Stub Stripping:** Added Stage-0 Recon template
  selection in SprintArchetypeHelper and cold-tab Neon error stub matching and
  stripping in RetryDraftFormatter with 1:1 regression tests.

## Sprint CHELAX-FORM-FILL - 2026-12-22

- **Single-Category Non-Disk FORM Channel & Prompt Template
  (FormDirectiveParser, CaptureFenceCategoryValidator, CaptureParser,
  portal_form_capture.md):** Registered [FORM] under disjoint category form
  with zero disk writes, sensitive-key rejection, and a zero-backtick prompt
  template compiled into prompts_catalog.json.
- **Least-Privilege MV3 Portal Capture & Per-Origin Grant Popup
  (manifest.json, ManifestPermissionValidator, PortalFormBridgeRouter,
  portal_grant.html/js):** Added activeTab, contextMenus, action, and
  optional_host_permissions while keeping required host_permissions locked to
  gemini.google.com and 127.0.0.1:8766; added an extension-context grant popup
  for cross-tab origin approval and drained chrome.runtime.lastError on menu
  registration.
- **On-Demand Scraper, MAIN-World Filler, & Shadow-DOM Form Assist
  (PortalFormScraper, PortalFormFiller, PortalFormAssistOverlay,
  FormCaptureController, HudActionsMenuController, GemxHudView):** Added
  Actions -> Capture Page, PromptCatalog template loading, isolated
  data-wmc-form-assist=1 Shadow-DOM drawer with budget badges and 1-click Undo
  Fill, ARIA Copy fallback, and MAIN-world prototype-setter auto-fill.

## Sprint CHELAX-M4A-FIX - 2026-12-21

- **Required MV3 Debugger Permission & Validator (manifest.json,
  ManifestPermissionValidator, check_gemx.js, SprintTabKeepAwake):** Moved
  debugger from optional_permissions into required permissions in
  manifest.json and added ManifestPermissionValidator wired into
  check_gemx.js validateManifest at zero net monolith growth. Updated
  SprintTabKeepAwake to check chrome.debugger.attach directly without calling
  chrome.permissions.contains or request.
- **Service-Worker Binary Media Hydration (BackgroundMediaHydrator,
  StagePayloadNormalizer, background.js):** Added BackgroundMediaHydrator with
  1:1 tests wired into executeStageAndSendRequest,
  executeAttachWorkflowRequest, executeSprintHandoffRequest, and
  STAGE_FILES_IN_TAB before MAIN-world staging. Hydrates /raw-file media in
  the Service Worker into JSON-serializable base64 payloads (up to 36 MiB)
  plus validated workspace localPath for CDP escalation, while keeping upload
  and sprint state seeds on slim descriptors.
- **Standalone /raw-file Streaming & TodoPluginHook Parity (BridgeHandler,
  TodoPluginHook):** Added GET /raw-file binary streaming and ?meta=1 JSON
  metadata mode with MIME inference, nosniff, CORS, and path guards to
  BridgeHandler, plus dispatchExtendedGet and complete EXTENDED_POST_ROUTES
  delegation in TodoPluginHook with 1:1 Python unit tests.

## Sprint CHELAX-THINK-SYNC - 2026-12-19

- **Luminous CDK Thinking Probe:** Added CdkThinkingProbe and delegated
  TurnAndThoughtInspector More-menu discovery and reveal logic to target the
  inner button inside data-test-id="more-menu-button", respect aria-expanded,
  resolve aria-controls ng-menu overlays inside .cdk-overlay-container (with
  visible role="menu" fallback), poll until items render, and match Show
  thinking / Show thinking steps / Thinking steps case-insensitively.
- **Inline-First Side-Panel Scraping & Flutter Suppression:** Updated
  HarvestSettlementThinkingHelper, GeminiChatHarvester, and
  ArchiveHudController to extract inline thinking containers/toggles first
  without touching the More menu, wait for the Thinking steps side-panel drawer
  to mount and populate before scraping and closing cleanly, reuse harvested
  non-empty thinking across repeated harvests, and cache has_no_thinking_menu
  turns in memory unless forceReharvest is true.
- **Authoritative sprint_id Lock in Stage-0 Discovery:** Added SprintIdLock and
  wired AttachCardController and SprintController so explicit caller sprint_id
  values alongside start_sprint_discovery: true are stamped into Stage-0
  discovery prompt headers and enforced when locking and registering the
  worker's [SPRINT] manifest (overriding LLM-renamed IDs while ignoring
  auto-generated attach-seed-* placeholders).

## Sprint CHELAX-PACK-MIME - 2026-12-19

- **MIME-Safe Browser File & DataTransfer Normalization
  (AttachmentMimeNormalizer, StagePayloadNormalizer, GeminiComposerUploader,
  CdpTabKeepAwake):** Added AttachmentMimeNormalizer with 1:1
  TestAttachmentMimeNormalizer wired into StagePayloadNormalizer and updated
  upstream common MAIN-world File/DataTransfer construction in
  GeminiComposerUploader and CdpTabKeepAwake so all UTF-8 source, config,
  shell, Lisp, Org, log (.el, .sh, .bash, .zsh, .org, .meta, .log, .jsonl,
  .toml, .yaml, .yml, .sql, .proto, .mk, .conf, .ini, Makefile, .gitignore,
  and extensionless UTF-8 text files) upload as text/plain with exact original
  filenames while preserving canonical binary MIME types for pdf, png, jpg,
  zip, gz, audio, and video.

## v1.13.49 - 2026-12-19 (Sprint AUTO-ARCHIVE)

- **Monotonic Virtual-Scroll Indexing, Pre-Collapse Buffering, & Drift Canary
  (LiveTurnIndexTracker, GeminiChatHarvester):** Added LiveTurnIndexTracker
  with 1:1 tests anchoring observeLiveDom turn indices to WMC-KV t=N tags,
  Context Telemetry Turn N footers, DOM node/message-ID anchors, and per-chat
  high-water marks so virtual-scrolled Turn 18+ never mis-files into slot 010,
  buffering pre-collapse thoughts and 4-phase stopwatches before settlement,
  and flagging amber ARCHIVE DRIFT on 0-turn selector regressions.
- **Markdown Hygiene & Unconditional Deep Side-Panel Harvest
  (MarkdownTurnSanitizer, HarvestSettlementThinkingHelper,
  GeminiChatHarvester):** Added MarkdownTurnSanitizer stripping non-prose
  attachment-chip DOM nodes and standalone chip lines while preserving Python
  dunder identifiers (__init__, __all__, __getattr__) from bold corruption;
  upgraded HarvestSettlementThinkingHelper to open, scrape, and close Gemini's
  Show-Thinking side-panel when inline thoughts are absent; and added
  archiveSingleTurn plus unconditional deep forceFull top-to-bottom Harvest
  defaults to repair shifted virtual-scroll slots.
- **O(1) T{k}/{N} Disk-Archive Badge & Zero-Growth HUD Wiring
  (TurnArchiveBadgeController, ArchiveHudController, GemxHudView):** Added
  TurnArchiveBadgeController maintaining O(1) archivedTurns and savingTurns
  Sets hydrated from bridge responses with zero scroll-time HTTP calls,
  coloring k green (on disk), amber (saving), or red (missing, click to archive
  Turn k), and wired badge, drift pill, and status sync through
  ArchiveHudController into GemxHudView at <= 0 net monolith line growth,
  bumped in lockstep to v1.13.49.

## v1.13.46 - 2026-12-17

- **WorkerGlobalScope Quota Fetch & /usage Route Exclusion (Sprint
  HUD-QUOTA-RES-46):** Bound globalThis.fetch, setTimeout, and clearTimeout
  via ThinkingIdleGuard.bindHostCallable in QuotaMonitorService to eliminate
  WorkerGlobalScope Illegal invocation errors on /u/{N}/usage, and extracted
  GemxRouteGate wired into gemx_bootstrap.js so GemxHudView, SprintController,
  and /status polling mount strictly on chat routes (/app and /u/{N}/app)
  while allowing a passive 1-shot usage DOM snapshot on /usage routes.
- **Compact Top-Rail Layout & Truncated Sprint Label:** Extracted
  HudTopRailCompactHelper wired into GemxHudView and SprintHudRenderer (at
  <= 0 net monolith growth) to remove border boxes and excess padding on the 4
  turn-navigation arrows, tighten #gxDot and #gxBand spacing, and cap
  #gxBtnSprint text width with single-char '$' truncation while keeping full
  batch titles in hover tooltips; relocated Triage (Alt+B) out of the top rail
  into HudActionsMenuController.
- **Start-Here Historical Auto-Skip, 25s Upload Timeout, & Picker Mutex:**
  Added applyStartHereTurnWatermark in SprintTurnWatermarkGuard wired into
  SprintController and SprintBatchHydrator so Start Here advances
  batchStartTurnNumber and lastProcessedTurnNumber to maxDomTurn and skips
  stale historical or quarantined Turn #3/#4 blocks on Resume; added a FIFO
  cross-tab picker mutex in TabPickerSeeder; paired synced 25s upload spinner
  timeout recovery (UploadSpinnerTimeoutHelper) and macOS right-docked
  chrome.windows.update bounds ({state: normal, left: 1128, top: 0, width:
  582}) in SafeTabSpawner and WindowBoundsController for lockstep v1.13.46.

## v1.13.45 - 2026-12-17

- **Primary-First Picker Sync, Offline Fail-Open, & Default Right Bounds
  (Sprint PICKER-HARV-45):** Reordered TabPickerSeeder to run primary
  ensureModelSelected and ensureThinkingLevelOnly before alternate fallback
  with one cold-tab idle-quiescence retry, set WindowBoundsController default
  Right-Docked Window fallback bounds to {left: 1128, top: 0, width: 582}, and
  updated gemx_bootstrap installPreSendThinkingGuard to fail-open native human
  Enter and Submit sends when bridge status is orange or offline.
- **Host-Callable Binding & 10-to-33 Turn Virtual-Scroll Harvest Fix:** Bound
  host timers and getComputedStyle across BusyStreamWaiter and
  GeminiChatHarvester, hardened GeminiHarvestTurnCache Turn-1 prepend
  hydration and verifiedFromTop cache replacement to eliminate 10-to-33 turn
  inflation, extracted HarvestSettlementThinkingHelper delegated from
  TurnAndThoughtInspector and GeminiChatHarvester.observeLiveDom for automatic
  collapsed thinking capture on live turn settlement, and bumped GemX in
  lockstep to v1.13.45.

## 2026-12-17 (Sprint SPRINT-FINISHER)

- **Automated End-of-Sprint Finisher & Background Tab Controls:** Added
  SprintCompletionAutomator wired into SprintRuntimeCoordinator and
  ExtensionReloader (with zero edits to SprintController.js, GemxHudView.js,
  SprintHudRenderer.js, or gemx/ext/background.js) so entering
  AWAITING_MANUAL_ACTIONS or COMPLETED runs canonical sidebar renaming, final
  Harvest with title overrides, and optional clean worker tab auto-close while
  mounting the 1-click Complete, Harvest & Close Tab button and Auto-Close
  Clean Worker Tabs toggle in Sprint Drawer and leaving the completion composer
  clean.
- **Continuation Handoff DONE Dedup & 1-Strike Refusal Rescue:** Added
  monotonic DONE batch deduplication in SprintPlanLedgerSync across
  SprintContextGate and SprintHandoffRecoveryHelper with passive stuck-stop
  recovery, and added 1-strike /neon med refusal-stub routing with effort-0.05
  picker re-selection across RefusalStrikeLedger, SprintUploadScope, and
  FailedTurnRecoveryTracker.

## v1.13.44 - 2026-12-17

- **Live gem-button Picker Sync and 64 MiB IPC Bypass:** Updated
  TabPickerSeeder bare-LOW closed-pill verification alongside the 3 live
  gem-button picker DOM fixes, added BinaryMediaSpecHydrator lightweight
  descriptors and sanitizeSpecsForIpc, stripped Uint8Array buffers in
  BridgeSocketPool binary relays, and kept SprintCorpusWaveHydrator wave
  descriptors slim so direct /raw-file fetches bypass the 64 MiB IPC limit.
- **50px HUD Anchor, Focus Guard, Tab Pinning, and Right Window:** Anchored
  GemxHudView at 50px below Gemini's 3-dot menu, added the Sprint Drawer title
  and #gxSelSpawnMode focus guard, pinned autonomous continuations and corpus
  waves to Same-Window Tab, added a per-ATTACH Open Right Window button, and
  bumped GemX in lockstep to v1.13.44 for Sprint PICKER-IPC-HUD.

## 2026-12-17 (Sprint QUOTA-HUD-FOCUS)

- **Unfocused New-Tab & Right-Docked Window Discovery Wakeup:** Added
  TabPickerSeeder.preWakeDiscoveryTab wired into gemx/ext/background.js
  (reducing background.js net lines) to register heartbeats, pre-attach
  CdpTabKeepAwake focus/screencast with armSleepBridge, and arm the MAIN-world
  timer/rAF bridge before Stage-0 Recon composer and picker polling even when
  document.hidden is false.
- **Live /u/{N}/usage Quota Pill Fallback & Click Diagnostics:** Added an
  injectable offscreen/background DOM fallback seam and per-slot last_error
  diagnostics in QuotaMonitorService under single-leader and WAF guards, and
  hardened QuotaHudPillController initial wait hydration and click-to-refresh
  diagnostics for #gxQuotaPill.
- **Sticky Intra-Batch YELLOW Context Leases:** Updated SprintContextGate and
  SprintHandoffRecoveryHelper (at negative net line growth with zero edits to
  SprintController.js) so operator 1 More Turn Here YELLOW leases remain sticky
  across intra-batch discovery and repair turns below the 780k hard compaction
  wall and clear cleanly on batch completion, compaction, or >= 780k wall.

## v1.13.43 - 2026-12-17

- **Monolith Prompt-Symbol Slice and Read-Only Auto-Hydration:** Upgraded
  SprintHydrationSlicePlanner and SprintBatchHydrator so >= 750L monolith
  targets hydrate #__imports__ plus up to 24 KB of prompt/title-matched
  ClassName.method, topLevelFn, and test('...') #Symbol slices (preferring
  server preflight specs with local fallback) and auto-attach up to 40 KB of
  prompt-referenced workspace files outside expected_files and active KV
  context as read-only input specs.
- **Continuation Context Retention <= 240 KB:** Updated SprintPackPruner and
  SprintContextGate to preserve declared sprint plan and remainingManifest
  context_files across fresh-chat continuation packs whenever total pack size
  stays <= 240 KB, prioritizing declared context ahead of optional bulk extras
  while enforcing the 240 KB cap and 300 KB guard.
- **4-Neon Default Routing Enforcement and Lockstep v1.13.43:** Aligned
  GemxConfig.MODEL_TIERS and NEON_FALLBACK with config/model_tiers.json at
  zero net line growth, updated ModelTierExecutionHelper and TabPickerSeeder
  so unpinned impl seeds and Blueprints resolve to standard 4 Neon HIGH and
  routine batches resolve to mechanical 4 Neon MED with allowFamilySwitch on
  fresh tabs (reserving 4 Carbon for frontier, Neon quota fallback, or
  2-strike escalation), and bumped gemx/manifest.json and GemxConfig to
  v1.13.43 for Sprint HYDRATE-MONO-43.

## v1.13.42 - 2026-12-17

- **4-Neon Closed-Pill Verification and Prefix Normalization:** Added
  TabPickerSeeder.normalizeModelPrefix and closed-pill thinking-level fallback
  in _syncModelAndThinkingInMainWorld paired with synced common
  GeminiModalAndPickerRuntime and AlternatePickerAdapter fixes so fresh ATTACH
  and corpus tabs requesting 4 Neon verify cleanly without picker unverified
  holds.
- **32-Tok/Sec Audio and Tile Image KvCacheLedger Math:** Updated
  BinaryMediaSpecHydrator to parse X-Wmc-Audio-Duration-Sec and preserve
  duration_sec on hydrated specs, forwarded duration_sec in
  SprintBatchHydrator.registerHydratedSpecs, and added
  KvCacheLedger.estimateAttachmentTokens scoring audio attachments strictly at
  32 tokens/sec (using duration_sec, filename spans, or bytes/128 compressed
  fallback) and image attachments at bounded 1,032 tile tokens instead of text
  byte division.
- **Native-Submit Corpus Auto-Advance and All-Batches-DONE Stage-4 Guard:**
  Added prepareNativeSubmitPromotion, needsBatchHydration, and
  verifyAllBatchesDoneForStage4 in SprintPlanLedgerSync wired into
  SprintExecutionGatekeeper and SprintController (at negative net monolith
  growth) so settling a manually submitted held batch cleanly hydrates and
  auto-advances the next corpus batch when context is GREEN and Stage-4
  completion cannot fire while any non-synthetic batch remains incomplete,
  bumped in lockstep to v1.13.42 for Sprint PICKER-AUDIO-42.

## v1.13.41 - 2026-12-17

- **Sticky-Carbon Repair Reset and Bare Gear Level-Only Routing:** Updated
  ModelTierExecutionHelper and SprintController (at zero net monolith growth)
  to track sprint baselineModel separately from temporary 2-strike 4 Carbon
  repair escalations, switch back to /neon med or /neon high with
  allowFamilySwitch=true once a repaired batch passes, and preserve bare
  [LOW], [MED], and [HIGH] headers without /{model} as level-only picker
  updates.
- **MV3 Reload Context-Invalidation Guard and Scoped Batch Testing:** Updated
  sendRuntimeMessage in gemx_bootstrap.js to resolve contextInvalidated
  cleanly on Extension context invalidated errors during MV3 reloads, scoped
  SprintController._collectBatchTestProjects against out-of-scope catalog
  fan-out, and aligned dynamic lockstep assertions for v1.13.41 in Sprint
  PICKER-SCOPE-41.

## v1.13.40 - 2026-12-16

- **Multi-Provider Slash Headers and Outbound /neon med Routing:** Extended
  GemxConfig and ModelTierExecutionHelper with multi-provider /[provider]
  <model> [level] parsing, level-free local model support, and canonical
  slash-header outbound batch formatting (such as /neon med and /carbon
  high) while keeping POSIX /path prompts untouched.
- **1-Strike Refusal-Stub Recovery and Right-Docked Windows:** Added
  1-strike /neon med refusal-stub auto-recovery with Strike-2 clean pauses
  in FailedTurnRecoveryTracker, added WindowBoundsController delegated from
  SprintHudRenderer with GEMX_CAPTURE_WINDOW_BOUNDS and right-docked window
  relay in gemx/ext/background.js, and wired ResponseActionBarController
  into GemxHudView for Copy Raw MD and 4-Tick Fence turn controls in
  lockstep v1.13.40 for Sprint 2C-2C-SLASH-WIN.

## v1.13.39 - 2026-12-16

- **Unconditional Corpus Sprint Seeding and Automatic Model Switching:** Added
  TabPickerSeeder wired across gemx/ext/background.js and SprintController so
  executeSprintHandoffRequest always seeds PAUSED sprint state with
  pendingOutbound on stage or send failures, and forwards explicit model, gear,
  tier, and allowFamilySwitch for automatic 4 Hydrogen, 4 Neon, and 4 Carbon
  picker switching.
- **Deterministic KvCacheLedger Authority:** Updated KvCacheLedger.computeLedger
  so effectiveContextTokens tracks deterministic runningRetainedTokens without
  allowing LLM-typed latestReported footers to inflate context estimates or
  trigger false Turn-7 1.05M PAUSED_COMPACTED halts when KV proof is intact.
- **2-Chip Tray Sync and Lockstep v1.13.39:** Synced Stage-3
  GeminiComposerUploader occluded/overflow tray counting and text-first binary
  upload scaling, and bumped GemX and CompactorX in lockstep to v1.13.39 for
  Wade Holst.

## v1.13.38 - 2026-12-16

- **Home-Row /{model} {level} and Relay Parity:** Added column-0
  /{model} {level} parsing and allowFamilySwitch KV-family override across
  GemxConfig, AttachCardController, BackgroundComposerRelay, and Emacs
  @@PROMPT composer queue relays while preserving POSIX /path prompts.
- **Session Fallback, Stage Errors, and Inert Focus:** Hardened
  SprintHandoffRecoveryHelper with sessionStorage and Map fallbacks when
  chrome.storage.session is restricted, normalized actionable
  STAGE_AND_SEND_IN_TAB diagnostics in SprintRuntimeCoordinator, and
  blurred focused descendants with inert before HUD aria-hidden toggles
  in SelectionGuard and GemxHudView.
- **Single-Pass WeakMap Harvest and 600s Readiness:** Added WeakMap
  mounted-turn memoization and zero-scroll bounds detection in
  GeminiHarvestTurnCache and GeminiChatHarvester, wired
  WebTurnReadinessMonitor and 600s zero-output thinking backstops into
  BusyStreamWaiter, synced 0-token 7..12-file batch auto-splitting and AST
  delta preflight, and bumped GemX in lockstep to v1.13.38 for Wade Holst.

## v1.13.37 - 2026-12-15

- **4 Neon Default Routine Routing and 2-Strike Carbon Escalation:** Updated
  config/model_tiers.json, config/prompts/sprint_plan.md, SprintQuotaPacer,
  ModelTierExecutionHelper, AttachCardController, SprintBatchHydrator, and
  SprintController so routine impl seeds, Recon, Blueprint, and state-machine
  batches route to standard 4 Neon HIGH and routine batches route to
  mechanical 4 Neon MED while escalating to frontier 4 Carbon HIGH after 2
  consecutive test or 422 quarantine repair strikes or Neon quota locks.
- **Premature-WAIT_STREAM Fix and BusyStreamWaiter Auto-Ingest:** Synced
  ThinkingIdleGuard pre-output thinking holds, 6s action-bar phantom stopVis
  clearing, and COMPLETE picker idle parity from common, and extracted
  BusyStreamWaiter delegated by SprintController to wait up to 180s across
  active THINKING, STREAMING, UPLOADING, and SUBMITTED_PRE_MOUNT polls,
  refresh DOM on settlement, and auto-ingest newly settled Mode B blocks
  instead of pausing with busy STREAMING toasts.
- **Short rescue_<id5>.txt Packs, 80%-Cap Queue, and 1-Click Reload ChelaX:**
  Shortened CompactionGuardController rescue pack filenames to deterministic
  16-character rescue_<id5>.txt tokens, paired queue drain telemetry with
  quota_calibration.json 80%-cap SprintQueueScheduler admission, extracted
  service-worker-safe ExtensionReloader for 1-click idle Reload ChelaX in
  SprintHudRenderer, auto-unpaused PAUSED_QUARANTINE sprints into STREAMING
  and WAIT_STREAM tracking on QuarantineView Send Error to Fix, and bumped
  GemX in lockstep to v1.13.37 for Wade Holst.

## v1.13.36 - 2026-12-15

- **Direct Pre-Seeded SPRINT Handoffs and Per-Batch /raw-file Hydration:**
  Added SprintCorpusWaveHydrator, preserved clean-slate handoff flags in
  StagePayloadNormalizer, wired executeSprintHandoffFn into
  BackgroundComposerRelay and gemx/ext/background.js, and delegated Batch 1..N
  input_files .m4a and text hydration from SprintBatchHydrator so pre-seeded
  corpus SPRINT waves on /composer-queue hydrate /raw-file media and start
  Batch 1 directly in fresh tabs.
- **False-Negative Attachment Toast Auto-Dismissal:** Updated
  SprintRecoveryCleaner and synced Stage-3 GeminiComposerUploader plus
  CdpTabKeepAwake vendor modules so unique >= 6-char stem prefix matches and
  post-spinner chip settling auto-clear transient attachment-failure notices
  and wmc-gemx-stage-error-banner elements as soon as missing DOM chips reach
  zero.
- **Content-Keyed Fast Harvest and Lockstep v1.13.36:** Replaced transient
  DOM uid:hv-* turn keys in GeminiHarvestTurnCache and GeminiChatHarvester
  with deterministic content-hash keys and duplicate disambiguation, skipped
  collapsed-thought toggle clicks when includeThoughts is false while keeping
  thought-duration labels, and bumped GemX manifests, defaults, and GemxConfig
  in lockstep to v1.13.36 for Wade Holst.

## v1.13.35 - 2026-12-15

- **Virtual-Scroll Watermark, Disk Re-Test, and Closed-Fence Guards:**
  Extracted SprintTurnWatermarkGuard and SprintRepairDiskGuard wired across
  SprintBatchHydrator, SprintRepairPromotionGuard, SprintExecutionGatekeeper,
  and SprintController so virtual-scroll re-indexed latest turns bypass stale
  turn watermarks with 16-hex signature deduplication, unpatched repair turns
  pause instead of re-testing unchanged disk files, and closed Mode B fences
  abort redundant stream retries.
- **MV3 Messenger Binding, Seed-Spec Isolation, and Upload Purges:** Fixed
  chrome.runtime.sendMessage and host timer Illegal invocation receivers across
  SprintRecoveryCleaner, SprintRuntimeCoordinator, and PromptAttachmentInjector,
  isolated post-plan batch rollbacks from Turn-0 seedFileSpecs in
  PreMountRollbackRecoveryHelper, and added SprintUploadScope to persist
  committedUploadNames across virtual scroll while purging prior-batch READ and
  PROBE specs on batch advance.
- **Turn-24/28 Lease, Session Restore, Parent UI, and 180s Stall Recovery:**
  Extracted SprintHandoffRecoveryHelper and SprintSessionBackupStore wired into
  SprintContextGate, SprintOoTrimHelper, SprintRuntimeCoordinator,
  SprintHudRenderer, and SprintController for pre-gate Mode B draining,
  Turn-24..27 (<650k GREEN, KV-intact) intra-batch debug leases with post-pass
  batch rotation, tabId-isolated chrome.storage.session Cmd+R restore, sticky
  Respawn Continuation Chat and Reclaim and Resume Here controls in handed-off
  parent drawers, and >180s zero-output thinking-stall auto-recovery (including
  vanished Stop buttons with frozen thinking labels).
- **StagePayloadNormalizer Clean-Slate Staging and Lockstep v1.13.35:**
  Extracted StagePayloadNormalizer statically imported in gemx/ext/background.js
  to normalize and forward cleanSlate, clearExistingChips, replaceDraft,
  queueAcrossBurstWindow, exclusiveClaim, and claimId across stage, attach, and
  sprint handoff flows, paired with Stage-3 GeminiComposerUploader clean-slate
  draft/chip wiping and lockstep v1.13.35 across manifests and GemxConfig for
  Wade Holst.

## v1.13.34 - 2026-12-15

- **Latest-Turn Historical-Skip and Same-File Repair Fix:** Exempted the latest
  settled turn from historical and already-verified skip filters, wired
  SprintController Resume verified-bypass, and cleared stale sub-turn failure
  specs across SprintBatchHydrator and SprintController so same-file follow-up
  repairs on the latest turn apply and re-test reliably.
- **Multi-ATTACH Sub-Card Keying via AttachSubCardHelper:** Extracted
  AttachSubCardHelper with 1:1 TestAttachSubCardHelper and wired
  AttachCardController and GemxHudView to key multi-ATTACH sub-cards by
  blockId::attachIndex so turns emitting multiple ATTACH blocks track stage,
  send, and applied state independently.
- **Workspace .pth / PATH Env Pairing and Lockstep v1.13.34:** Paired GemX with
  METACLAW_WORKSPACE_ROOT and WorkspaceEnvInstaller .pth and named PATH CLI
  wrappers, and bumped gemx/project.json, gemx/manifest.json, gemx/package.json,
  GemxConfig fallback version, and lockstep version suites to v1.13.34 for Wade
  Holst.

## v1.13.33 - 2026-12-14

- **Cross-Turn StagedDraftRevoker Fix:** Updated StagedDraftRevoker and
  SprintRecoveryCleaner so any valid closed Mode B block mount or Apply and
  Test on turnNumber >= autoStagedForTurn revokes stale machine-staged composer
  text, failure-log tray chips, pendingOutbound state, recovery banners, and
  failed-test toasts while preserving human-typed drafts.
- **Late-Mount Send-Retry Stream Guard:** Added
  SprintRecoveryCleaner.retryTransientSendWithLateMountGuard delegated by
  SprintController._retryTransientSendError (at negative net line growth on
  SprintController.js) alongside synced Stage-3 GeminiComposerUploader guards
  so >6s late DOM turn mounts never re-populate Turn k-1 failure prompts while
  Turn k is already streaming.
- **80-Percent-Cap Queue Drain and Lockstep v1.13.33:** Added
  SprintQueueDrainHelper delegated by SprintRuntimeCoordinator across
  heartbeat, completion, and GET /status ticks to admit and launch queued
  lock-disjoint sprints only when current 5h quota is below 75% and projected
  5h usage stays <= 80%, and bumped GemX in lockstep to v1.13.33 for Wade
  Holst.

## v1.13.32 - 2026-12-14

- **Host-Only Callback Binding and Illegal-Invocation Normalization:** Added
  SprintRecoveryCleaner delegated by FailedTurnRecoveryTracker and
  HodoBridgeClient to bind only true host globals (fetch, timers, and
  requestAnimationFrame) to globalThis while preserving owned object receivers
  and normalizing MV3 Illegal invocation errors without throwing or wiping
  cached bridge status.
- **Pre-Resume Draft/Chip Cleanup, CleanSlate, and Sequence Guards:** Extracted
  SprintPlanLedgerSync from SprintExecutionGatekeeper and wired
  StagedDraftRevoker, SprintSettlementRechecker, SprintExecutionGatekeeper,
  SprintController, and GemxHudView to wipe machine-staged composer text,
  attachment chips, and failure toasts before manual resume, pass cleanSlate on
  fresh automated sprint turns, stabilize settled repair turns before empty
  checks, clear stale repair_tests and stream_retry pendingOutbound on settled
  READ or PROBE blocks, enforce monotonic ingest_seq and test_run_id
  watermarks, and auto-dismiss failed-test toasts on repair send or pass.
- **Sub-2s Cached Repeat Harvest and Lockstep v1.13.32:** Added
  GeminiHarvestTurnCache wired into GeminiChatHarvester to use
  WorkerTimer.sleep by default, filter load-spinner checks strictly to
  top-level conversation-prepend spinners before Turn 1, cache settled
  immutable turns 1..N-1 per chatId for sub-2s incremental repeat harvests, and
  bump GemX in lockstep to v1.13.32 for Wade Holst.

## v1.13.31 - 2026-12-14

- **Duplicate-Launch Guard, 1-Click Skip Bars, and Block Receipts:** Synced
  gemx/package.json to v1.13.31, added SprintDuplicateLaunchGuard delegated
  from AttachCardController and SprintHudRenderer to block duplicate RUNNING
  or COMPLETED sprint_id launches with Focus Running Tab (via GEMX_FOCUS_TAB)
  and Force Re-Launch overrides, and added BlockDispositionTracker wired
  across GemxHudView, ComposerDomStamper, GeminiChatHarvester, and
  gemx_bootstrap for Mode B disposition badges, 1-click Skip toggles, pre-send
  unhandled-block warnings, compact <= 400-byte WMC-BLOCK-RECEIPTS outbound
  stamping, and clean prompt archive stripping.
- **Watchdog Fetch Retry and Audible Sprint Chimes:** Added 3-attempt backoff
  retries (350ms, 800ms, 1600ms) across HodoBridgeClient.performHttpRequest
  and BridgeSocketPool for transient watchdog reload socket resets, and added
  zero-asset Web Audio API pause, error, and completion chimes in
  SprintAudioNotifier paired with MV3 chrome.notifications alerts and a
  persistent Sound ON/MUTE pill in the Sprint Drawer header.
- **Auto 1-File OO-Trim, Monotonic Turn-24 Handoff, and Quota Stream Lock:**
  Added SprintOoTrimHelper delegated by SprintExecutionGatekeeper to dispatch
  bounded 1-file OO-Trim turns on HTTP 200 oo_debt_items while skipping
  intermediate batch OoGranularityVerifier checks, listed already-staged
  clean quarantine files in QuarantineRepairController prompts, anchored
  SprintContextGate to a monotonic turn watermark for pre-repair YOLO Turn-24
  handoffs, scoped StreamLockAutoPolicy strictly to 5h (75%) and weekly (85%)
  quota thresholds, and bumped GemX to v1.13.31 for Wade Holst.

## v1.13.30 - 2026-12-14

- **Null-Batch Guard and Settled Stage-4 Routing:** Added
  SprintExecutionGatekeeper.resolveNullBatchFallback and delegated from
  SprintController (at negative net line growth on the frozen monolith) so
  Stage-0 seeds and empty-queue SPRINT_UPDATE states route cleanly to Stage-0
  discovery while all-DONE batch plans auto-ingest late-settled Mode B blocks
  via SprintSettlementRechecker and advance directly to Stage-4.
- **Bridge Hardening, >= 680L Danger Banners, and Single-Test CLI:** Paired
  GemX with sub-5ms GET /status, non-blocking SWR GET /workspace-files, async
  POST /archive-turn, launchd 24576-FD plus --self-check hot-reload guards,
  SingleTestTargetResolver single-test and -k regex execution, and >= 680L
  per-method danger-zone banners across preflight contracts and code reads.
- **Canonical docs/CHANGELOG.md Lockstep v1.13.30:** Aligned gemx/project.json,
  todo/project.json, common/project.json, ProjectVersionManager, Quick-Seed
  version presets, and sprint_plan.md 3-way restart rules strictly to
  {project}/docs/CHANGELOG.md, and bumped HodoBridgeHandler and GemX in
  lockstep to 1.13.30 for Wade Holst.

## v1.13.20 - 2026-12-05

-   Added a 10-slot localStorage draft rescue buffer (wmcGemxDraftRescue_v1) and
    restoreLatestDraftInEditor in zero-closure Stage-3 GeminiComposerUploader,
    non-destructively appended staged prompts with tail deduplication unless
    replaceDraft matches a prior bot prompt, downgraded relayed sends to unsent
    appends with a composer-guard warning toast when human text is in
    .ql-editor, and drained multi-chip upload spinners before fallback file
    input reassignment across GeminiComposerUploader and CdpTabKeepAwake.
-   Removed unconditional clearPromptEditor calls from GemX composer staging
    across background.js and PromptAttachmentInjector, routed
    GEMX_RESTORE_DRAFT_IN_TAB with MAIN-world fallback, added Restore Draft and
    composer-safe Alt+Z / macOS Option+Z shortcuts in HudActionsMenuController
    and HudShortcutModal, and registered SprintHeartbeatRegistry plus
    SprintTabKeepAwake immediately on pre-SPRINT discovery and handoff spawns.
-   Auto-adopted rotated continuation chat_scope, tab_id, and session_id in
    SprintStateLedger, BridgeIngestAndQuarantineRoutes, and
    BridgeSprintAndSessionRoutes when sprint_id matches a non-terminal sprint
    while refusing foreign cross-chat mutations, added universal #Lx-Ly
    line-range READ slices in BridgeReadFilesService and CaptureParser, added
    colon, comma, and dash heading prefix matching in
    MarkdownSectionPatchApplier, added the Mode B Directive Reference card under
    the 20 KB AGENTS.md cap, and bumped HodoBridgeHandler and GemX in lockstep
    to 1.13.20 for Wade Holst.

## v1.13.19 - 2026-12-04

-   Separated machine sprint_id slugs from human display names across
    SprintManifestValidator, SprintPlanReducer, CaptureDirectiveValidator,
    CaptureLaunchAndDownloadHelper, SprintContextGate, and
    AttachCardController, accepting name alongside legacy title, making
    pack_name optional on ATTACH, and deriving <= 20-character internal pack
    filenames strictly from sprint_id and batch_id.
-   Fixed Turn-1 Recon slice-read hydration poisoning in KvCacheLedger and
    SprintBatchHydrator by tracking #Symbol and #Lx-Ly slice reads separately
    in activeSliceHashes so partial reads never suppress full-file hydration,
    and bypassed WORKSPACE_INTERFACE.md, WORKSPACE_INVENTORY.md, and code
    bundles on data_only or 100% proj/data/* non-code corpus waves.
-   Removed the 95 KB ceiling and (+N) or (+K) signature and method elision on
    WORKSPACE_INTERFACE.md in InterfaceGenerator to render full parameter
    defaults and 1-line summaries across Python and JS, and added
    OoGranularityVerifier.inspect_candidate_deltas for <= 80-character public
    docstrings and cross-file _private call bans while keeping locked sibling
    projects 100% green.
-   Updated JsonPatchApplier so op set on a missing leaf key of an existing
    parent dict auto-upserts while failing closed on missing parents, wired
    CalledProcessError stderr and stdout into WmcTestLineFormatter and
    WmcStreamTestResult tracebacks, added the Turn-1 live-corpus verifier
    calibration rule to sprint_plan.md, and bumped HodoBridgeHandler and GemX
    in lockstep to 1.13.19 for Wade Holst.

## v1.13.18 — 2026-12-04

-   Fixed >28-character prefix-ellipsis attachment chip verification and
    false-negative duplicate upload retries across zero-closure MAIN-world
    GeminiComposerUploader and CdpTabKeepAwake by space-separating child chip
    labels and split type badges, supporting >= 10-character prefix ellipses on
    unambiguous internal _partN stems while preserving terminal _tryN guards,
    and verifying newly appeared prefix-matching chips against pre-step tray
    snapshots during sequential 1-by-1 and CDP uploads.
-   Sharded 177 KB TestSprintController.js and 117 KB TestGemxHudView.js into
    cohesive <= 45 KB parallel unit suites backed by
    SprintControllerTestHarness.js and GemxHudViewTestHarness.js while
    preserving 100% of existing test cases and assertions under <= 45-character
    method-anchored identifiers.
-   Added GemxConfig.formatShortPackName and SprintContextGate
    formatHandoffPackName wired into AttachCardController and fresh-chat
    continuation handoffs to cap default and synthesized pack_name values at
    <= 24 safe characters, and bumped HodoBridgeHandler and GemX in lockstep to
    1.13.18 for Wade Holst.

## v1.13.17 — 2026-12-04

-   Upgraded TracebackSliceExtractor to extract complete Python AST and JS
    test, describe, and classic-IIFE call spans up to 180 lines (falling back
    to line windows above 180 lines) and annotate every slice header with its
    exact surgical PATCH selector.
-   Extended JsCallSpanIndexer, SymbolPatchApplier, and
    BridgeBatchPreflightInspector to index and patch unambiguous 1-level
    classic-IIFE const/let/var bindings, Namespace.prop assignments, and
    comment-delimited @section blocks; keyed AtomicFileStager .partial_files/
    by (scope_id, sprint_id, batch_id) with batch-start stale pruning; and
    credited multipart writes in BridgeIngestAndQuarantineRoutes.
-   Upgraded SprintBatchHydrator, SprintExecutionGatekeeper, and
    BridgeReadFilesService to auto-hydrate missing <= 60 KB 1:1 lib/
    counterparts for expected TestClass files, fetch up to 24 #Symbol slices
    for > 80 KB monoliths, and credit multipart receipts at batch gates.
-   Updated sprint_plan.md, sprint_batch_step.md,
    metaclaw_tooling_invariants.md, PromptAttachmentInjector, and
    ProjectPromptRegistry for Turn-1 blast-radius greps, >= 480L/+80L
    collaborator extraction, unified PATCH-first prompts, a 6-line PATCH
    syntax reference, and deterministic test guards, and bumped
    HodoBridgeHandler and GemX in lockstep to 1.13.17 for Wade Holst.

## v1.13.16 — 2026-12-04

-   Upgraded BridgeBatchPreflightInspector on >= 12 KB files to emit exact
    AST-patchable symbols (flagging 0-symbol IIFE JS modules and duplicate
    class attributes), active top-level imported symbol names, and up to 8
    1-line reverse-caller test snippets; made SymbolPatchApplier adjacent
    insert_before and insert_after hunks idempotent; and raised
    OoGranularityVerifier MAX_METHOD_LINES from 90 to 110 with a single-line
    statement and code-char density guard.
-   Guaranteed <= 180 KB priority expected_files pre-hydration across Batch
    1, split_current sub-batches, and post-abort or post-HARD-STOP retries
    in SprintBatchHydrator, keyed ReadCardController staged slice packs by
    (sprintId, batchId, turnNumber), and removed raw line-count assertions
    from TestGemxHudView.
-   Routed repair-turn READ and PROBE discovery without re-running unchanged
    tests or incrementing repair attempts, stamped and verified
    (sprintId, batchId) callback tokens across async ingest and test gates,
    and auto-retried CARBON HIGH VERIFICATION FAILED once per turn after a
    ~3s jittered pause across SprintExecutionGatekeeper and SprintController.
-   Updated sprint_plan.md, sprint_batch_step.md, and
    metaclaw_tooling_invariants.md (verified by ProjectPromptRegistry) for
    <= 20 KB HIGH / <= 30 KB MED Turn-2 Blueprint budgets, <= 65L / <= 650L
    authoring targets, and Zero-Probe Track-A slice repairs, and bumped
    HodoBridgeHandler and GemX in lockstep to 1.13.16 for Wade Holst.

## v1.13.14 — 2026-12-04

-   Eliminated per-keystroke Emacs typing lag in config/emacs/wmc-gemx-prompt.el
    by replacing synchronous full-buffer rescans inside after-change-functions
    with O(1) dirty-region bounds tracking and a coalesced 0.30s idle timer that
    rescans only the enclosing PROMPT or EXEC span in-process via built-in Elisp
    secure-hash (verified at < 25ms for 500 edits on a 2,000-line buffer with 0
    subprocesses).
-   Removed USER_COMPOSER_DRAFT_PRESENT pre-populate aborts, pauses, and active
    draft send blocks across GeminiComposerUploader, GeminiPageRuntime,
    BackgroundComposerRelay, gemx/ext/background.js, SprintExecutionGatekeeper,
    and SprintController while keeping southbound 0600 CSPRNG .exec_auth_token
    protections intact.
-   Compacted the GemX top rail across CompactionGuardController,
    SprintHudRenderer, HudActionsMenuController, HudShortcutModal, and
    GemxHudView: dropped KV PAUSED text from gxBand, merged gxBtnSprint and
    status pill into a single button, grouped Seed, Harvest, TOC, KV, Issue, and
    Shortcuts (?) inside one Actions dropdown, and wired guarded ? and
    Alt+Shift+/ keyboard shortcuts.
-   Upgraded todo/bin/gemx_sprint.py list to aligned <= 80-column tabular output
    showing YYYY-MM-DD completion dates, 8-hex chat suffixes, --wide, --full-id,
    and --completed-on / --since / --until filters, capped new Blueprint
    sprint_id slugs at <= 16 chars, and bumped HodoBridgeHandler and GemX in
    lockstep to 1.13.14 for Wade Holst.

## v1.13.13 — 2026-12-03

-   Slimmed common SprintPlanReducer to <= 455 lines by delegating manifest,
    seed, batch, and update validation to SprintManifestValidator while
    preserving all 21 static entrypoints and synced MV3 copies, lowered
    OoGranularityVerifier monolith baselines for GeminiPageRuntime (325),
    GeminiPickerAndIdentity (255), and SprintPlanReducer (455), and enforced
    MAX_EXPECTED_FILES = 6 per batch (up to 8 with >= 3 .json or .md files)
    across SprintManifestValidator and CaptureDirectiveValidator.
-   Added GitThreeWayMerger wired into WorkspaceSessionBroker and
    LedgerApplier to cache served BASE file texts by SHA-256 across /pack,
    /read-files, and /workspace-files, run index-free git merge-file -p
    3-way auto-merges on drifted FILE and PATCH writes (with post-image
    idempotency and HTTP 409 strictly on overlapping line collisions), and
    record green-batch git checkpoints under refs/metaclaw/checkpoints/.
-   Added sub-5ms non-allowlisted binary fast-fail in ProbeRunner, forced
    DEVNULL stdin across ProbeSeatbeltExecutor subprocesses, packed
    >= 12,288-byte /probe outputs into probe_output_pack.txt with
    WMC-FILE-PAD trailers forwarded by ProbeCardController, enriched
    INVENTORY.md with compact class method names in InterfaceGenerator,
    added near-750L and reverse-caller preflight advisories plus sub-25ms
    POST /ingest OO checks, and added zero-CWD todo/bin/bump_version.py.
-   Updated ComposerEnterKeyGuard so both Cmd+Enter and Ctrl+Enter submit
    via Gemini's enabled Send button while bare and Shift+Enter insert
    newlines, persisted per-turn staged fileSpecs across ReadCardController,
    FailedTurnRecoveryTracker, and SprintController to re-attach uncommitted
    packs on stream aborts and Retry w/ Draft & Send, auto-downgraded
    static-only repairs to MED gear, deduplicated manual_actions, capped
    sprint_plan.md Turn-2 Blueprint notes to 6-10 bullets (<= 1,500 chars),
    and bumped HodoBridgeHandler and GemX in lockstep to 1.13.13 for Wade
    Holst.

## v1.13.12 — 2026-12-03

-   Hardened southbound POST /exec-queue execution behind a host-only gate and
    0600 256-bit CSPRNG hex token minted at todo/data/.exec_auth_token across
    ExecQueueStore, BridgeSecurityGateInspector, BridgeComposerQueueService,
    ExecRunner, HodoBridgeHandler, and todo/bin/gemx_exec.py, rejecting any
    browser Origin or Sec-Fetch-Site execution or mutation request with HTTP
    403 Forbidden, hard-blocking .exec_auth_token across /read-file,
    /read-files, /pack, /composer-queue, and /workspace-files, honoring queued
    stage/send modes in ExecRunner, and keeping BridgeInteractiveRepl (:run,
    :send, :skip, and :kill) in-process.
-   Converted ExecCardController.renderWorkbenchPanel to a strictly queue-only
    📥 Queue in hodo-serve button plus an unchecked Auto-send after host
    approval checkbox calling POST /exec-queue with action=enqueue and
    repeat-click deduplication per block, and enforced the Sacred Active-Draft
    Send Guard across BackgroundComposerRelay.deliverClaimedItem and
    gemx/ext/background.js#executeStageAndSendRequest so relayed mode=send
    items never overwrite or click Submit when non-GemX user draft text is
    present in .ql-editor.
-   Synchronized EXEC UI labels across GemxConfig.UI_LABELS,
    gemx/docs/AGENTS.md, and gemx/docs/DECISIONS.md (<= 80 columns, zero inline
    backticks), and bumped HodoBridgeHandler and GemX in lockstep to 1.13.12
    for Wade Holst.

## v1.13.11 — 2026-12-03

-   Eliminated duplicate bulleted composer staging and U+200B zero-width
    artifacts across zero-closure Stage-3 GeminiComposerUploader,
    ComposerDomStamper, and BackgroundComposerRelay by normalizing Quill bullet
    and ordered list markers during post-populate text verification, resetting
    editor DOM atomically before fallback retries or re-staging, and enforcing
    bounded item_id single-claim idempotency in the relay poller.
-   Fixed wmc-gemx-projects-root resolution and live reload via
    wmc-gemx-reload-config in config/emacs/wmc-gemx-prompt.el, added leading
    multi-line file: body headers and <= 76-column status=STAGED@HH:MM and
    status=SENT@HH:MM header stamping in EmacsPromptExtractor and
    todo/bin/gemx_prompt.py, rendered colorized PENDING, STAGED, SENT, and
    MODIFIED Emacs overlays via after-change-functions, and bound keys q and t
    for quarantine jumps and zero-payload Chrome tab switching (:tabs and :tab
    in BridgeInteractiveRepl with silent Chrome flips by default and macOS
    osascript raise on C-u or --focus-browser).
-   Added contained non-blocking POST /open-in-emacs via EmacsClientLauncher
    and BridgeIngestAndQuarantineRoutes (strictly inside PROJECTS_ROOT with
    zero --eval execution), added 1-click Open in Emacs controls on GemX
    quarantine banners plus opt-in interactive-only autoOpenQuarantineInEmacs
    strictly suppressed during autonomous YOLO sprint turns, and added
    unambiguous suffix and parenthetical-prefix ATX section resolution in
    MarkdownSectionPatchApplier with self-teaching 422 candidate paths.
-   Added lock-safe [APPEND:rel/path] ... [/APPEND:rel/path] across
    AppendDirectiveApplier, CaptureDirectiveValidator, CaptureParser,
    LedgerApplier, BridgeConcurrencyCoordinator, and GemxConfig restricted to
    .md, .markdown, .jsonl, .txt, and .csv under per-project WRITE locks with
    normalized tail-hash deduplication and self-teaching 422 redirects to
    [PATCH:rel/path] on code and JSON files, and bumped HodoBridgeHandler and
    GemX in lockstep to 1.13.11 for Wade Holst.

## v1.13.10 — 2026-12-03

-   Fixed external CasArchiveStore symlink ValueError crashes on GET
    /workspace-files and POST /ingest in
    InterfaceParseCache.compute_project_fingerprint by computing lexical
    workspace-relative paths via os.path.abspath without dereferencing external
    symlink targets and falling back to lstat on broken symlinks, and guarded
    GeminiChatArchiveService (/archive-chat, /archive-turn, and
    bundle_chat_digest) with a per-chat reentrant threading lock.
-   Disambiguated pre-mount and turn alerts into ERROR_QUOTA_TIER,
    ERROR_RATE_BURST, and ERROR_UPLOAD_SESSION across common
    GeminiPageStateMonitor and zero-closure Stage-4 GeminiStreamAndStopRuntime
    while surfacing restoredEditorChars, wipedChipCount, and verbatim
    snackbar/alert text on SUBMITTED_PRE_MOUNT rollbacks, and enforced a 750ms
    post-spinner upload-commit quiescence check before auto-sending in
    zero-closure Stage-3 GeminiComposerUploader.
-   Added PreMountRollbackRecoveryHelper in gemx wired into SprintController and
    SprintHudRenderer to automatically re-stage wiped seedFileSpecs or batch
    fileSpecs on pre-mount rollbacks, run one automatic 45s countdown retry on
    ERROR_RATE_BURST, surface tab-refresh guidance on ERROR_UPLOAD_SESSION, and
    halt cleanly on ERROR_QUOTA_TIER, while capping code baseline and Recon seed
    packs at <= 120 KB in ChatPresetCatalog via WORKSPACE_INTERFACE.md plus
    per-project INVENTORY.md substitution.
-   Made companion ATTACH applies idempotent on both client and server by
    sharing hud.appliedBlockIds with AttachCardController and treating
    already-applied replace (including renamed headings), insert, and delete
    hunks as clean no-ops in MarkdownSectionPatchApplier, added Archiving N
    turns... progress telemetry plus a 25s MV3-safe cancellable save lock in
    GeminiChatHarvester and ArchiveHudController, and bumped HodoBridgeHandler
    and GemX in lockstep to 1.13.10 for Wade Holst.

## v1.13.9 — 2026-12-03

-   Eliminated POST /ingest indexing and validation bottlenecks in todo via
    incremental changed_files forwarding in
    BridgePostApplyFinalizer._maybe_run_post_apply_tests, full downstream common
    vendor synchronization across gemx, audiox, and compactorx when
    sync_common_targets is None, mtime-gated TODO HTML/ICS dashboard skipping
    with open_tasks memoization, process-memory InterfaceParseCache for sub-80ms
    warm Python/JS contract and INVENTORY.md indexing in InterfaceGenerator, and
    SHA-256 plus suffix node --check memoization in CodeValidator.
-   Compacted the GemX Top Rail for <= 768px to 800px split-screen tabs across
    GemxHudView, SprintHudRenderer, KvGuardStorageAndUiHelper, and
    ArchiveHudController by stripping percentage suffixes from #gxBand,
    tightening turn-navigation arrow padding, relocating ⚡ YOLO into the Sprint
    drawer controls bar (#gxSprintDrawerCtrls) while auto-hiding
    #gxSprintPlannerBox whenever hasPlanOrSeed is true, moving Archive: ON /
    PAUSED and KV Guard: ON / PAUSED into the Inspector Drawer settings header
    bar (#gxDrawerHdrBar), and shortening the Top Rail harvest button label to
    Harvest.
-   Added reload-persistent Quick-Seed state in SeedHudRenderer storing
    steeringNote, selectedProject, selectedTier, modeKind, and
    selectedWorkflowId in chrome.storage.local (wmcGemxQuickSeed_v1) with
    dirty-field guards against async /presets races, synced gemx/docs/AGENTS.md
    and gemx/docs/DECISIONS.md (ADR-004), and bumped HodoBridgeHandler and GemX
    in lockstep to 1.13.9 for Wade Holst.

## v1.13.8 — 2026-12-03

-   Added ClassConstantAndImportIndexer in todo wired into SymbolPatchApplier
    to index unambiguous Python and ES6 JavaScript class-level attribute and
    constant assignments for surgical replace, insert_before, insert_after, and
    delete operations with commuting SHA-256 digests, guard synthetic
    __imports__ on mid-header sys.path bootstrap modules so stdlib imports
    above sys.path are never wiped, preserve __init__ and constructor parameter
    signatures in slim WORKSPACE_INTERFACE.md within the 95 KB cap in
    InterfaceGenerator, and ratchet TurnAndThoughtInspector.js to 800 lines in
    OoGranularityVerifier.
-   Synced openclaw_api.md, local_farm.md, and sprint_schema_and_test_rigor.md
    with root AGENTS.md Section 6 (fast 4-6 bullet Turn-1 Recon target
    localization with zero pre-code design sketch; 15-25 bullet Carbon HIGH
    Turn-2 Blueprint with Hybrid-Gear <= 22-28 KB HIGH and <= 28-38 KB MED
    batches) enforced by ProjectPromptRegistry.validate_sprint_lifecycle_sync,
    and updated KvPossessionLedger.stampOutboundPrompt to evaluate
    tail-anchored TURN1_PAD_RE and OUTBOUND_KV_RE after maskPromptCodeSpans so
    prose or fenced WMC-KV mentions never suppress Turn-1 CSPRNG pad minting.
-   Restored first-class Quick-Seed tier rfq for hcip and hays75 across
    chat_presets.json, ChatPresetCatalog, and SeedHudRenderer per-project tier
    selection, updated comprehensive presets to emit standalone new-tab Recon
    ATTACH launchers rather than raw in-place SPRINT blocks, hardened
    SprintController.buildSeedTaskDescription for zero inline backticks and
    fast Turn-1 Recon, removed legacy raw file line-count assertions across
    common, todo, and gemx unit suites, and bumped HodoBridgeHandler and GemX
    in lockstep to 1.13.8 for Wade Holst.

## v1.13.7 — 2026-12-03

-   Silenced idle queue polling across HodoBridgeHandler.do_POST and
    BackgroundComposerRelay.pollOnce by suppressing request and DONE banners on
    empty peek and empty claim calls while querying lightweight peek status
    before enumerating open Gemini tabs in Chrome.
-   Added WmcTestLineFormatter, WmcStreamTestResult, and zero-CWD
    todo/bin/wmc_node_test_reporter.mjs for <= 80-column integer-microsecond
    test rows, middle-elided passing labels, pipe-prefixed captured stdio, and
    E|-framed 70-dash tracebacks compatible with Emacs compilation-mode and
    TracebackSliceExtractor.parse_workspace_frames.
-   Upgraded ProjectTestShardRunner and todo/bin/run_tests.py to multiplex
    concurrent Python and Node.js shard pipes in real time via
    selectors.DefaultSelector on complete newline boundaries, concluding each
    project with top-5 slowest hotspots (> 250,000 microseconds) and canonical
    per-project OK or FAILED summaries.
-   Updated SeatbeltTestRunner, OoGranularityVerifier, and check_gemx.js for
    live <= 80-column terminal streaming, compact failure-only persisted
    last_test_output.txt logs, incremental --files static checks on batch
    changed_files, and lockstep version 1.13.7 for Wade Holst across GemX and
    HodoBridgeHandler.

## v1.13.6 — 2026-12-03

-   Added EmacsPromptExtractor, BridgeComposerQueueService, and ExecQueueStore
    in todo for fence-safe <= 76-column @@PROMPT and @@EXEC spans, Mode B EXEC
    capture parsing (rejecting mixes with SPRINT, READ, or PROBE), outbound
    stage/send composer items targeting chat_scope, tab_id, or
    lastFocusedGeminiTabId with <= 78-column stdout enqueue and Chrome
    delivery receipts, and lock-free GET /status queue peek metadata.
-   Added process-group ExecRunner and non-blocking BridgeInteractiveRepl in
    todo alongside zero-CWD CLIs todo/bin/gemx_prompt.py and
    todo/bin/gemx_exec.py plus config/emacs/wmc-gemx-prompt.el (unbound sparse
    wmc-gemx-prompt-map with n/s/g, p/e/x, and h keeping OS focus in Emacs by
    default and honoring C-u --focus-browser), refreshing workspace generation
    and WorkspaceSessionBroker SHA-256 digests post-exec and staging <= 10 KB
    inline vs > 10 KB WMC-FILE-PAD output.
-   Added ComposerEnterKeyGuard (bare Enter inserts newline in Quill while
    Cmd/Ctrl+Enter syncs thinking gear, stamps WMC-KV, and submits),
    click-only ExecCardController, multi-directive ATTACH cards with a compact
    inline Auto-send checkbox, CompactionGuardController runtimeMessenger
    wrapping across card/seed/sprint controllers, and 1-click Focus
    Continuation Tab in SprintController and SprintHudRenderer.
-   Added BackgroundComposerRelay in gemx/ext/background.js running a single
    1,500ms poller tracking lastFocusedGeminiTabId, claiming and delivering
    queued composer items, honoring focus_browser and GEMX_FOCUS_TAB, upgraded
    TestRuntimeVersionInspector to dynamic manifest version parity, and bumped
    HodoBridgeHandler and GemX in lockstep to 1.13.6.

## v1.13.5 — 2026-12-02

-   Defaulted KV Guard to PAUSED when unset in chrome.storage.local across
    KvGuardStorageAndUiHelper and CompactionGuardController while preserving
    sticky user toggle persistence; kept pre-promotion root scopes (/app,
    /u/N/app, and __root_app__) strictly in memory and pruned legacy root
    storage keys on load across KvGuardStorageAndUiHelper,
    CompactionGuardController, and SprintRuntimeCoordinator; cleared local
    compaction banner and sprint halt state and synced compacted False with
    compacted_at_turn None to WorkspaceSessionBroker.sync_session on pause; and
    fixed ProbeCardController sibling READ pack forwarding (>= 12 KB
    file_specs) across composer staging and automated tab sends via
    SprintBatchHydrator.extractReadPackSpecs.
-   Updated common AlternatePickerAdapter and GeminiModalAndPickerRuntime so
    open Periodic-Table Easter-egg modals are detected unconditionally
    regardless of existing CDK overlay panes and cleared via a bounded
    3-attempt dismiss-and-reopen loop (close button, backdrop click, and Escape
    with hidden-tab-safe unmount polling followed by non-orb mode-switcher
    re-click and thinking-level verification) with zero ES6 closures in
    MAIN-world bootstraps.
-   Added sub-40ms BridgeBatchPreflightInspector and POST /batch-preflight in
    todo and HodoBridgeClient, wired SprintBatchHydrator.hydrateBatchStepSpec
    to inject a backtick-free Pre-Batch Mechanical Contract into outbound batch
    prompts, hardened Turn-16 failed-turn and Stage-4 stale-replay suppression,
    and synced gemini_web.md and sprint_batch_step.md to PATCH-first ceilings.
-   Updated WorkspaceSessionBroker.record_committed_writes for incremental
    symbol_index.json persistence on written and synced vendor targets with
    symbol_index_ms recorded in BridgePostApplyFinalizer timings_ms, updated
    GemxHudView so Apply via hodo renders completion and client RTT in under
    300ms before background /workspace-files refresh, and bumped
    HodoBridgeHandler and GemX in lockstep to 1.13.5.

## v1.13.4 — 2026-12-02

-   Added JsCallSpanIndexer in todo wired into SymbolPatchApplier so top-level
    Node test and describe call spans in JavaScript test suites are addressable
    via surgical replace, insert_after, insert_before, and delete hunks with
    quote canonicalization, non-conflicting hunk coalescing, and commuting
    per-span SHA-256 digests, and upgraded BridgeReadFilesService so combined
    /read-files payloads >= 12 KB pack into read_slices_pack.txt with a
    WMC-FILE-PAD trailer and compact inline summary.
-   Added SprintBatchHydrator in gemx wired across SprintExecutionGatekeeper,
    SprintController, SprintRuntimeCoordinator, and ReadCardController to
    pre-attach missing on-disk expected_files before batch dispatch, attach
    >= 12 KB read_slices_pack.txt file_specs, and skip replaying superseded
    unapplied blocks from historical turns; updated computeByteCeilingHint and
    sprint_batch_step.md to advertise <= 22-28 KB in HIGH gear and <= 35-45 KB
    in MED gear; synced workspaceFiles in PromptAttachmentInjector
    recordAppliedHashes; and cleared settled progressive-tail telemetry footer
    warnings in FailedTurnRecoveryTracker.
-   Updated SprintHudRenderer and GemxHudView to preserve active non-collapsed
    text selections inside open drawers, strip Safe-Branch Sprint prefixes from
    drawer titles, and expose a 1-click Force Overwrite control on HTTP 409
    sprint conflict halts; upgraded ProbeCardController and Diagnostic
    Workbench command rows to plaintext-editable elements with copy-event
    serialization; broadened GeminiChatHarvester thought-container and duration
    extraction; and bumped HodoBridgeHandler and GemX in lockstep to 1.13.4.

## v1.13.3 — 2026-11-30

-   Added sacred user composer draft protection across common GeminiPageRuntime,
    background.js, SprintController, and SprintExecutionGatekeeper, aborting
    automated staging with USER_COMPOSER_DRAFT_PRESENT whenever non-empty user
    text is present in the Quill composer and staging Stage-0 discovery
    follow-ups unsent whenever YOLO is off or autonomy_mode is manual.
-   Lowered KvPossessionLedger default Turn-1 pad size from 96 slots to 40 slots
    while preserving 96-slot DOM rehydration compatibility, and upgraded
    gemx/bin/check_gemx.js to validate all ES6 modules inside a single Node
    vm.SourceTextModule subprocess with single-file caret fallback.
-   Added IncrementalTestImpactResolver (1:1 mirror plus depth-2 Python and JS
    reverse-import resolution with safe full-suite escalation on foundation
    edits) and Longest-Processing-Time class-sharded execution in
    ProjectTestShardRunner (splitting multi-class Python test files above 45 KB
    across workers), wired through HodoBridgeClient.runTests,
    BridgeDiagnosticsAndProbeRoutes, and SeatbeltTestRunner with
    test_scope_mode stamped in last_test_run.json alongside deduplicated single
    HodoBridgeHandler BRIDGE_VERSION 1.13.3 and AST last-assignment inspection
    in RuntimeVersionInspector.
-   Fixed sticky PROOF_MISSING halts and fence-wrapped KV-ACK scanning in
    CompactionGuardController (verifying proseOnlyText then rawVisibleText,
    clearing historical PROOF_MISSING verdicts, turn telemetry flags, and
    southbound bridge sessionSync state when a later turn verifies or on
    explicit Resume, and re-showing #gxCompactedToast on new compaction halts)
    and exposed a 1-click Rescue & Handoff button inside
    SprintHudRenderer.renderSprintDrawer whenever status is PAUSED_COMPACTED.

## v1.13.2 — 2026-11-30

-   Added BridgeConcurrencyCoordinator in todo with FIFO-fair per-project shared
    TEST locks for /run-tests, exclusive WRITE locks for /ingest and
    /apply-quarantine (expanding common writes to audiox, compactorx, and gemx),
    dedicated workspace index stitching locks, multi-operation active_operations
    telemetry on GET /status, and mtime plus write-generation caching on GET
    /workspace-files returning warm responses in under 50ms.
-   Added ProjectTestShardRunner in todo (wired into todo/bin/run_tests.py and
    SeatbeltTestRunner) partitioning Python unittest suites with 8 or more test
    files across bounded parallel worker subprocesses and passing bounded
    --test-concurrency flags to Node test runs while preserving deterministic
    shard log ordering and failing-harness stdout dumps.
-   Raised root AGENTS.md hygiene cap to 20,000 bytes and per-project
    docs/AGENTS.md cap to 8,000 bytes in ProjectPromptRegistry, documenting
    synthetic __imports__, keyed JSON predicates, Markdown ATX section and
    #preamble patching, and the Directive Expressivity vs. Budget Gate.
-   Added pure-Rust GeminiTokenCounter in common (zero PyTorch or transformers
    imports, thread-safe lazy tokenizers.Tokenizer singleton, workspace cache
    staging, deterministic byte-divisor fallback, and optional REST countTokens)
    wired across wmc.qs Harvest Chat models, POST /count-tokens in
    BridgePackAndWorkspaceRoutes and HodoBridgeHandler BRIDGE_VERSION 1.13.2,
    and HodoBridgeClient.countTokens in gemx v1.13.2.

## v1.13.1 — 2026-11-30

-   Upgraded SprintTabKeepAwake with low-CPU CDP Page.startScreencast capture
    (64x64 JPEG quality 1, everyNthFrame 30), automatic Page.screencastFrameAck
    handling via chrome.debugger.onEvent, per-tab screencastFramesAcked and
    lastScreencastFrameAt telemetry, and clean Page.stopScreencast teardown on
    release so occluded Chromium tabs keep BeginMainFrame compositor ticks live.
-   Closed the Open New Chat and Stage native-Submit keep-awake gap across
    SprintController.promoteStagedComposerSend, SprintRuntimeCoordinator, and
    background.js by forcing GEMX_SYNC_TAB_KEEP_AWAKE with explicitStart true on
    DISCOVERING, STREAMING, RUNNING, and TESTING transitions while surfacing
    keepAwake and screencastFramesAcked in heartbeat ticks and issue bundles.
-   Added proactive turn-count compaction gates (TURN_AMBER_THRESHOLD = 20 for
    Turns 20-23 Amber and TURN_RED_THRESHOLD = 24 for Turns 24+ Red regardless
    of token count) across KvPossessionLedger, GemxConfig.classifyContextBand,
    KvCacheLedger.computeLedger, CompactionGuardController dual-metric rail
    badges, and SprintController batch-boundary YOLO handoffs.
-   Added PatchFormatRegistry and MarkdownSectionPatchApplier in todo (wired
    across CaptureParser, LedgerApplier, QuarantineShardInspector,
    BridgeReadFilesService, and WorkspaceSessionBroker) supporting fence-safe
    hierarchical Markdown subsection and #preamble patching, Markdown section
    READ slices, and commuting per-section SHA-256 conflict checks paired in
    lockstep with HodoBridgeHandler BRIDGE_VERSION 1.13.1.

## v1.13.0 — 2026-11-30

-   Added KvPossessionLedger in common (synced into gemx, compactorx, and
    audiox) and KvPadBuilder in todo (wired into BridgePackAndWorkspaceRoutes
    POST /pack) implementing CSPRNG 6-hex multi-anchor Proof-of-KV-Possession
    across 96-slot Turn-1 pads (WMC-KV-PAD), sliding midpoint user-turn pins,
    and 8-slot F{n}#{slot} attachment EOF trailers (WMC-FILE-PAD) with KV-ACK
    and WMC-KV trailer stripping in MarkdownFenceCodec.
-   Added the Anti-Gag Compaction Wrapper Override to root AGENTS.md,
    config/prompts/profiles/gemini_web.md, telemetry_and_effort_gate.md, and
    config/prompts/gemini_saved_info_anti_gag_override.md overriding Google's
    synthetic summary gag wrapper and requiring COMPACTED on line 1 plus
    KV-ACK: COMPACTED whenever early context is summarized or any challenged
    hex token is absent.
-   Added CompactionGuardController in gemx with surgical hooks across
    gemx_bootstrap, GemxHudView, KvCacheLedger, TurnAndThoughtInspector, and
    SprintController for universal manual and automated Quill outbound WMC-KV
    stamping, reload-safe DOM scrollback rehydration, dual-metric KV rail
    badges (KV OK T{t}, KV UNVERIFIED / HIGH TURN RISK, and flashing crimson
    COMPACTED @ T{t}), immediate PAUSED_COMPACTED hard-halts blocking
    auto-cards, and 1-click Rescue & Handoff harvesting intact browser DOM
    Turns 1..t-1 via GeminiChatHarvester.
-   Wired per-turn KvPossessionLedger challenges into CompactorX v2.7.0
    (FenceAndSentinelCodec and sidepanel.js) halting C1-C5 auto-advance under
    PAUSED_COMPACTED on mismatch or omission, paired in lockstep with
    HodoBridgeHandler BRIDGE_VERSION 1.13.0.

## v1.12.11 — 2026-11-30

-   Tightened cold-tab upload readiness in common GeminiPageRuntime so
    hasUploadAffordanceInDoc ignores bare unhydrated uploader shells, bare add
    icons, and disabled upload buttons, requiring a live dropzone, enabled
    upload button, or file input element plus a cold zero-turn hydration beat.
-   Replaced the 4000ms paste wait and single-node document-order drop helper
    in attachOrStageFiles with a deterministic 3-step transfer ladder:
    pre-mounted file input or 1200ms paste poll, 1500ms priority multi-target
    drop across dropzone and composer containers, and upload-trigger file-input
    mounting with Escape menu dismissal while preserving prompt text.
-   Added SprintTabKeepAwake.uploadFilesViaDebugger, stageWithColdEscalation,
    and notifyStageErrorInTab using CDP DOM.setFileInputFiles and user-gesture
    Runtime.evaluate escalation plus one cold-tab retry across background.js
    attach, handoff, and stage-and-send workflows.
-   Surfaced visible error toasts on both the source tab (AttachCardController
    executeAttach onNotify on all non-ok outcomes) and newly opened target tabs
    (GEMX_SHOW_NOTICE in gemx_bootstrap plus a MAIN-world error banner fallback
    before debugger detach) paired with HodoBridgeHandler v1.12.11.

## v1.12.10 — 2026-11-30

-   Added SprintTabKeepAwake (MV3 chrome.debugger protocol 1.3 with CDP
    Emulation.setFocusEmulationEnabled and Page.setWebLifecycleState active
    pumping, non-fatal external debugger handling, canceled_by_user suppression
    until explicit start or resume, and automatic release on pause, halt, stop,
    complete, or tab close) wired before waitForEditorReadyInMainWorld and
    attachAndPopulateOrSendInMainWorld across background.js attach, handoff, and
    stage-and-send workflows.
-   Upgraded GeminiPageRuntime MAIN-world composer staging to populate non-empty
    Quill prompt text before uploading attachments so upload verification errors
    never leave an empty composer, added cold-tab upload button and dropzone
    hydration polling, broadened attachment-chip tray selectors across mat-chip,
    remove button, and input-container filename elements, and bounded 0-chip
    recovery to one full initial poll window plus at most one retry drop.
-   Inlined failure logs up to 15 KB (15360 bytes) inside fenced repair and
    triage prompt blocks with empty fileSpecs in PromptAttachmentInjector and
    SprintExecutionGatekeeper (reserving FailureLogDeduplicator file uploads for
    logs above 15 KB), forwarded explicit chatScope, tabId, and sessionId
    provenance on stageLatestTestFailureLog, and enforced strict per-chat
    .test_runs shard isolation without global fallback plus silent
    BrokenPipeError and ConnectionResetError socket handling in
    HodoBridgeHandler v1.12.10.
-   Required exact chatScope parity before surfacing the red failed-test banner
    in GemxHudView.pollBridgeStatus, restricted SprintController
    evaluateTurnZeroYolo to seeded discovery chats or turns.length <= 2 with an
    empty user composer, and scrubbed retired MOM snippet headers in favor of
    AGENTS.md rules.

## v1.12.9 — 2026-11-29

-   Eliminated cross-tab active_sprint.json overwrite poisoning across
    SprintStateLedger, BridgeIngestAndQuarantineRoutes,
    BridgeSprintAndSessionRoutes, HodoBridgeClient, GemxHudView,
    SprintExecutionGatekeeper, and SprintRuntimeCoordinator by resolving sprint
    ledgers strictly via explicit sprint_id or exact chat_scope across
    todo/data/sprints/*.json, refusing cross-chat SPRINT_UPDATE writes,
    forwarding sprintId on Mode B ingest and quarantine calls, and ignoring
    server ledger snapshots whose sprint_id mismatches the active client plan.
-   Verified case-insensitive idempotent SPRINT_UPDATE batch deduplication,
    1:1 s/lib/tests/ TestClass mirror-path splits on split_current, and
    Pending, Applied, and Rejected inline SPRINT_UPDATE badges in
    SprintHudRenderer.
-   Persisted numeric tabId in GemxHudView.constructor and added a unique
    per-instance fallback lock nonce in SprintController so WorkerTimer tab
    wake locks never collide on shared unpinned lock names across tabs.
-   Centered top HUD toasts inside a fixed full-width flex viewport wrapper
    safe at 800px widths without horizontal sidebar jumps, cleared stale
    appliedShaByRel base hashes on newer rel_path or unambiguous basename
    uploads in PromptAttachmentInjector.recordUploadedFile, and rendered
    immediate synchronous pre-await statusDetail and disabled-button feedback
    on Resume and Start clicks paired with HodoBridgeHandler v1.12.9.

## v1.12.8 — 2026-11-29

-   Reordered background.js stage/attach/handoff workflows
    (executeStageAndSendRequest, executeAttachWorkflowRequest, and
    executeSprintHandoffRequest) to Stage-First, Picker-Second execution so
    deduplicated attachments and prompts populate the composer unsent before
    mode-picker checks, paired with MV3 extension-context invalidation
    preflight notices and Post-Stage State Commit rollback in SprintController.
-   Added FailureLogDeduplicator (synchronous LF-normalized SHA-256 12-hex
    digests across composer staging, PromptAttachmentInjector upload records,
    and middle-ellipsis KvCacheLedger turn chips with post-compaction guards)
    so repeated sprint test-repair rounds, HALTED_MAX_DEBUG halts, and manual
    triage attach zero duplicate log files and cite the existing filename.
-   Added native-Submit and Enter staged-prompt promotion across
    gemx_bootstrap.installPreSendThinkingGuard,
    GemxHudView.notifyManualUserSend, and
    SprintController.promoteStagedComposerSend, keeping _loopRunning = false
    on unsent Open New Chat & Stage seeds/handoffs and transitioning cleanly
    into DISCOVERING or STREAMING without spurious manual-send pauses.
-   Replaced wedged _loopRunning flags with monotonic _loopRunId cancellation
    and unwrapped run-scoped bridge proxies in SprintController so Resume
    succeeds on click 1 after paused test/final gates, and scoped
    SprintExecutionGatekeeper.runStage4FinalAllGate plus SprintHudRenderer
    pills to plan.target_projects (mapping config/root files to todo and
    auto-expanding audiox, compactorx, and gemx when common is touched),
    paired with HodoBridgeHandler v1.12.8.

## v1.12.7 — 2026-11-29

-   Fixed premature green fast-forwarding of future sprint batches in
    SprintStateLedger by snapshotting pre-sprint SHA-256 baseline digests across
    all batches 0..N-1, refreshing next-batch baselines on test completion, and
    blocking future-batch fast-forwards unless expected files actually changed
    or were recorded in external_writes.
-   Added zero-width pure insert_before and insert_after symbol splices,
    enclosing-only spans_nested checks, and synthetic __imports__ patching in
    SymbolPatchApplier alongside bounded parallel ThreadPoolExecutor test and
    static-check execution with unconditional failing-harness stdout banners in
    SeatbeltTestRunner and HodoBridgeHandler v1.12.7.
-   Synchronized manual Mode B SPRINT_UPDATE payloads and server ledger batch
    splits across GemxHudView, SprintController, and SprintExecutionGatekeeper,
    pruned downstream completedBatchIds on start_here overrides, cleared wedged
    paused/halted loop locks on Resume, and bounded Resume quarantine recovery
    to 1 auto-repair round followed by unsent composer staging and toast alerts.
-   Added config/prompts/retry_aborted_with_draft.md and wired
    FailedTurnRecoveryTracker.buildRetryDraft into SprintController ERROR_STREAM
    retries, in-page recovery bars on failed or DOM-wiped turns, and a Top-Rail
    abort toast with 1-click Retry w/ Pre-Wipe Draft and Retry w/ Draft & Send
    controls without duplicating attachments.

## v1.12.6 — 2026-11-28

-   Added per-chat sharded test artifact routing across HodoBridgeClient
    GET /status, GET /test-output, POST /run-tests (240s timeout), and
    POST /ack-test-run paired with HodoBridgeHandler v1.12.6 per-project
    project_results receipts and monotonic hodo-req lifecycle banners.
-   Extracted SprintExecutionGatekeeper from SprintController to enforce
    progress-aware missing-file tracking (resetting stall counts whenever
    verifiedBatchFiles grows and pausing zero-progress stalls under
    PAUSED_INCOMPLETE_FILES), automatic unsent failure-log composer staging on
    HALTED_MAX_DEBUG, click-anytime Resume stream arming, and Mode B execution
    and Seatbelt test outcome badges.
-   Added MV3 chrome.alarms backup sprint heartbeats in background.js,
    hidden-tab GEMX_SLEEP_MS routing in GemxHudView, and hidden-tab
    sleepCompat and requestAnimationFrame bridging in common
    GeminiPickerAndIdentity and GeminiPageRuntime.
-   Added the Stage-4 AWAITING_MANUAL_ACTIONS verification gate across
    SprintExecutionGatekeeper, SprintController, SprintHudRenderer, and
    SprintRuntimeCoordinator with Sprint Drawer fenced command cards,
    1-click verification completion, unsent Stage-4 composer prompts, and
    settled confirmation turn auto-completion.

## v1.12.5 — 2026-11-28

-   Added stateful 2500ms character-velocity streaming tail tracking across
    visibleChars and thoughtChars plus 6000ms stale-STREAMING baseline
    auto-healing in GeminiPageStateMonitor and GeminiPageRuntime so Send-arrow
    progressive Markdown tails never settle prematurely and wedged baselines
    never block thinking-picker synchronization.
-   Lowered the hidden-tab CustomEvent sleep bridge threshold from 40ms to 5ms
    when document.hidden is true across GeminiPageRuntime and gemx_bootstrap,
    and serialized unthrottled MV3 GEMX_SPRINT_HEARTBEAT_TICK wakeups in
    SprintRuntimeCoordinator to run DOM refreshes plus automatic PROBE, READ,
    and sprint turn evaluations in background tabs.
-   Added the pre-send and post-EDITOR_BUSY unapplied-block hard gate, a 400ms
    post-settle zero-block DOM double-check, stale pendingOutbound cleanup on
    manual applies, post-ingest METACLAW pack constituent SHA-256 base-hash
    synchronization in PromptAttachmentInjector and KvCacheLedger, 2-round
    MAX_TEST_REPAIR_ATTEMPTS and 1-round MAX_PROBE_SUBTURNS defaults, and
    HALTED_MAX_DEBUG and HALTED_HARD_STOP Resume counter resets.
-   Added O(1) WeakMap settled-turn caching in TurnAndThoughtInspector plus a
    2000ms live onRefreshDom stream throttle in SprintController to prevent
    renderer out-of-memory kills on large chats, paired with HodoBridgeHandler
    BRIDGE_VERSION 1.12.5.

## v1.12.3 — 2026-11-27

-   Added GeminiChatHarvester for virtual-scroll-safe retroactive full-chat
    harvesting (upward scrollTop = 0 lazy-prepend stabilization, downward walk
    keyed by message ID, turn UID, or fingerprint, safe collapsed user prompt
    and accessible thinking expansion, attachment filename and byte metadata
    extraction, and fenced-code-preserving Markdown serialization stripping
    GemX DOM nodes) plus passive live settled-turn and pre-wipe aborted-turn
    archival scoped per verified Google account identity.
-   Added ArchiveHudController mounted onto the GemX Top Rail via
    gemx_bootstrap.js without touching GemxHudView.js or SprintController.js,
    exposing a persisted Archive: ON / PAUSED privacy toggle and a 1-click
    Harvest Chat button with live turn progress and chat shorthand notices.
-   Added HodoBridgeClient.archiveChat and HodoBridgeClient.archiveTurn paired
    with HodoBridgeHandler v1.12.3 and wmc.qs compaction-safe digest bundling.

## v1.12.2 — 2026-11-27

-   Removed the rigid 360-second wall-clock stream cutoff in SprintController
    in favor of state-driven live generation tracking (Stop-icon visibility,
    thinking activity, and advancing visible or thought character counts) with
    a configurable 180-second frozen-socket stall guard, and broadened common
    composer Stop-square glyph, unfocused/occluded Quill, strict IDLE-first
    picker ordering, and Periodic-Table Easter-egg modal handling.
-   Added a shared per-chat appliedBlockIds ledger across GemxHudView and
    SprintController (stamping blocks and lastProcessedTurnNumber strictly
    after HTTP 200 ingests or quarantine promotions), live Mode B busy badges
    during Auto-Sprint applies, and chronological unapplied-block
    synchronization on resumeSprint() across settled automated and manual
    turns before any retry.
-   Moved ReadCardController and SprintRuntimeCoordinator to top-level static
    ES6 imports in GemxHudView and surfaced PATCH and RFQ counts across Mode B
    and Auto-Sprint apply receipts.

## v1.12.1 — 2026-11-26

-   Fixed right-half HUD rail anchoring and horizontal drawer shift clamping in
    HudDragController so opening the 720px drawer never clips off-screen or
    shifts the rail.
-   Updated GemxConfig capture stream scanning to strip outer 5-to-6 backtick
    fences and ignore inner triple-backticks inside FILE and PATCH blocks,
    expanded FailedTurnRecoveryTracker Mode B markers, and added
    AttachCardController new-chat self-containment linting.
-   Unmasked DOM send errors and added transient send retries, synced
    SprintStateLedger milestones, retired legacy MOM pack paths in favor of
    AGENTS.md and the Gemini web profile, and added SPA pathScope migration
    across HUD controllers.

## v1.11.0 — 2026-11-25

-   Added persistent MV3 sprint keepalive ports (wmc-gemx-sprint-keepalive)
    paired with GEMX_SLEEP_MS background sleeps so hidden sprint tabs never
    stall across 30-second service-worker idle windows, fast 400ms in-flight
    GET /status phase polling during Capture Action Bar operations, zero-touch
    start_sprint_discovery ATTACH handoffs, canonical [RFQ] / [RFQ:project]
    capture detection, 3-tier Quick-Seeds (SeedHudRenderer), and 1:1
    GemxConfig.UI_LABELS parity with gemx/docs/AGENTS.md and DECISIONS.md.

## v1.9.0 — 2026-11-25

-   Integrated headless server-authoritative SprintStateLedger
    (POST /sprint-ledger and POST /reconcile-sprint with gemx:tabId and
    openclaw:agentId session provenance), enabling smart test-only Resume
    without re-prompting Gemini when batch files were promoted via CLI hodo
    / hodo -Q, multi-batch fast-forward, SUPERSEDED badging on older
    SPRINT cards, and Start Here, Mark Done, and Skip Batch overrides in
    the Sprint drawer.
-   Added unthrottled MV3 service-worker sprint heartbeats
    (SprintHeartbeatRegistry), FIFO cross-tab HIGH and SPRINT stream
    serialization (CrossTabStreamSemaphore, maxConcurrentStreams = 1 with
    automatic idle/close/TTL release and 1-click Send Now override), and
    verified authuser=email new-tab handoffs that halt unsent on account
    mismatch.
-   Scoped red unit-test failure toasts strictly to matching unacknowledged
    origin_tab_id / origin_session_id / origin_chat_scope runs with
    POST /ack-test-run, added live active_operation phase telemetry plus
    timings_ms completion summaries, added 1-click Report Issue
    (Alt+Shift+B -> @issue:latest) and Snap UI (Alt+Shift+D), isolated
    PROBE envelopes from sibling READ sections, and enforced 1-line
    JSDoc across all public GemX modules via check_gemx.js --check-jsdoc.

## v1.8.0 — 2026-11-23

-   Stabilized core SPRINT execution, canonical Gemini DOM state monitoring
    (90s thinking-aware pre-mount guard and collapsed-thinking quiescence hold),
    and non-code error classification so quota or error text inside code blocks
    and prose >= 300 characters never false-triggers stream or quota halts.
-   Propagated explicit picker status codes (VERIFIED, QUOTA_DOWNGRADED,
    UNVERIFIED_PICKER_UI, EDITOR_BUSY) across background, bootstrap, HUD toasts
    (auto-hiding stale override toasts on active thinking or streaming), and
    SprintController without coercing unverified UI states into false quota
    walls.
-   Added HodoBridgeClient.reconcileSprint (POST /reconcile-sprint) pre-turn and
    Resume disk synchronization so CLI hodo / hodo -Q runs and assembled
    PART=k/N receipts never re-prompt stale continuations, expanded PROBE
    parsing to 16 backslash-continued steps, and added 1-click Launch in New Tab
    on Stage-0 seed and Turn-0 manifest SPRINT cards.

## v1.7.0 — 2026-11-21

-   Added full-lifecycle Stage-0 SPRINT discovery (STATUS.DISCOVERING,
    <= 2 turns with auto-READ via POST /read-files, auto-PROBE, and 1x
    pipe-free bounce on soft 422 probe syntax snags), CLI --sprint auto-claim
    polling (POST /claim-sprint-launch), lean context_files fresh-chat handoff
    packing, and a Post-Sprint Manual Action Checklist with 1-click Copy
    buttons backed by POST /complete-sprint (todo/data/LAST_SPRINT_ACTIONS.md).

## v1.6.0 — 2026-11-20

-   Added end-to-end SPRINT and dynamic SPRINT_UPDATE safe-branch automation
    (SprintController + SprintHudRenderer + vendored @wmc/common
    SprintPlanReducer), including interactive Sprint Plan Cards, armable YOLO
    auto-start, PART=1/N continuation, 3-round quarantine overlay + Track A/B
    scientific repair loops with auto-PROBE, scoped control-plane
    pre-authorization, final --all Seatbelt workspace test gate, and the
    interactive >= 750k context-window gate.

## v1.5.1 — 2026-11-18

-   Added HodoBridgeClient.applyQuarantine() (POST /apply-quarantine) and
    multi-error Quarantine panels + Promote Quarantine / Promote & Test controls
    on GemxHudView Mode B bars so syntax errors unpacked into
    todo/data/.quarantine/files/ can be inspected across all broken files at
    once, repaired in Emacs, and promoted in 1 click (or via hodo -Q).

## v1.5.0 — 2026-11-18

-   Added synchronous pre-send thinking-level auto-sync (HIGH, MED, LOW) in
    ext/gemx_bootstrap.js and ext/background.js using
    GeminiPageRuntime.ensureThinkingLevelOnly() (v1.3.0), with a 1-click
    Quota-Wall Override Toast (Send Anyway / Alt+Shift+Enter and
    Strip Gear & Send).
-   Added AttachCardController, POST /pack support, persistent Auto-Attach in
    the KV drawer header, and account-scoped new-tab handoffs with KV seeding.

## v1.0.0–v1.4.0 — 2026-11-17 to 2026-11-18

-   Shadow-DOM HUD rail, smart Mode B apply, FailedTurnRecoveryTracker, Track
    A/B Triage, sandboxed PROBE cards, and expandable KV telemetry.

## 2026-12-18 (Sprint PICKER-TOGGLE-46)

- **Bounded Cross-Tab Picker Mutex Lease (TabPickerSeeder):** Added a bounded
  15000ms default lease timeout (DEFAULT_PICKER_MUTEX_LEASE_MS, injectable
  via opts.leaseTimeoutMs) with guaranteed finally release in
  _runWithPickerMutex so a hung tab never deadlocks concurrent tab picker
  synchronization while keeping gemx/ext/background.js at zero net line
  growth.
- **Non-Fatal macOS Window Bounds Helper (WindowBoundsController):** Added
  static applyWindowBoundsUpdate(winId, rawBounds, chromeApi) delegating to
  buildWindowUpdateOptions ({state: normal, left: 1128, top: 0, width: 582})
  with non-fatal error handling and 1:1 unit coverage alongside synced common
  picker and SafeTabSpawner hotfixes.

## 2026-12-18 (Sprint PICKER-SEND-47)

- **Tab Picker Cache & Diagnostics Plumbing (TabPickerSeeder):** Wired
  PickerClosedPillResolver MAIN-world hooks and a per-tab verified picker cache
  into TabPickerSeeder (invalidated on quota downgrades) while preserving
  pillText, pillMounted, menuFound, and activeSlot across normalizePickerResult.
- **Fail-Open Interactive Sends (InteractivePickerFailOpenPolicy):** Added
  InteractivePickerFailOpenPolicy and wired it across gemx/ext/background.js,
  gemx/ext/gemx_bootstrap.js, PromptAttachmentInjector, BackgroundComposerRelay,
  ReadCardController, and ProbeCardController (at <= 0 net lines on frozen
  monoliths) so interactive non-YOLO sends with a mounted model pill and no
  explicit /{model} family switch proceed cleanly with a non-blocking warning
  notice on UNVERIFIED_PICKER_UI while keeping fresh YOLO worker switches,
  explicit model switches, and quota/busy blocks strictly fail-closed.

## v1.13.47 - 2026-12-18 (Sprint CHELAX-BIN-ENV)

- **Searchable HUD Insert-Prompt Picklist (PromptPicklistController):** Added
  PromptPicklistController with 1:1 TestPromptPicklistController wired into
  HudActionsMenuController (with zero edits to GemxHudView.js or
  HodoBridgeClient.js) exposing an Actions -> Insert Prompt drawer backed by
  GET /prompts-catalog that filters templates and inserts prompt text unsent
  into the composer without auto-sending.
- **Immediate Manual Tab-Limit Override Toast & make -C gemx status:** Added
  AttachSubCardHelper.resolveAttachBurstBehavior delegated from
  AttachCardController._relayAttachStage (at negative net line growth) so
  manual ATTACH clicks send queueAcrossBurstWindow false and skip the silent
  10-30s burst retry sleep to immediately surface TAB_SPAWN_RATE_LIMITED with
  countdown and Open Anyway (Override Limit), added zero-variable status to
  gemx/Makefile delegating to todo/bin/wmc_services.py diagnose, and bumped
  GemX manifests and GemxConfig in lockstep to v1.13.47.

## v1.13.48 - 2026-12-18 (Sprint TEST-PAR-LOGS-48)

- **300s Bridge Timeouts & Explicit TimeoutError Aborts (GemxConfig &
  HodoBridgeClient):** Raised INGEST_TIMEOUT_MS, WORKSPACE_TEST_TIMEOUT_MS, and
  execQueue run/send defaults to 300,000 ms and updated
  HodoBridgeClient.performHttpRequest to pass an explicit TimeoutError Error
  naming the HTTP method, route, and millisecond budget to
  controller.abort(reason), eliminating bare signal-is-aborted-without-reason
  failures on long /ingest and /run-tests calls.
- **Right-Window Override Memory (AttachSubCardHelper, AttachCardController, &
  GemxHudView):** Added captureSpawnMemory and buildHumanOverrideOptions in
  AttachSubCardHelper wired into AttachCardController and GemxHudView (at <= 0
  net monolith growth) to persist lastOpenRightWindow, lastSpawnMode, and
  lastWindowBounds on rate-limited card state and forward them through
  retryWithHumanOverride so clicking Open Anyway (Override Limit) after Open
  Right Window opens in the right-docked window with saved bounds.
- **Lockstep v1.13.48:** Bumped gemx/project.json, gemx/manifest.json,
  gemx/package.json, gemx/data/gemx_defaults.json, and GemxConfig
  FALLBACK_VERSION and syncVersion1132 in atomic lockstep to v1.13.48.

## Sprint CHELAX-GITHUB-1 - 2026-12-18

- **Sprint Drawer VCS Receipt & Stage-4 Capture (SprintVcsReceiptView,
  SprintCompletionAutomator, SprintExecutionGatekeeper):** Added
  SprintVcsReceiptView mounted via SprintCompletionAutomator.mountDrawerControls
  (zero lines added to frozen SprintHudRenderer.js) to display sealed commit
  SHA12, sprint/<id> branch, provider/remote badge, and a 1-click Seal Sprint
  button via POST /sprint-ledger git_seal, and updated
  SprintExecutionGatekeeper.runStage4FinalAllGate to store compRes.data.vcs_seal
  onto ctrl.state.vcsSeal.

## Sprint CHELAX-SERVER-XPLAT - 2026-12-20

- **Standalone Cross-Platform ChelaX Server (wmc.gemx.server):** Established
  PEP 420 subpackage gemx/lib/python/wmc/gemx/server/ with six single-mandate
  classes and 1:1 unit tests (WorkspacePaths, PortableStager, ProcessRunner,
  TodoPluginHook, BridgeHandler, and ServiceLifecycle) owning the localhost
  :8766 HTTP bridge across Windows, Linux, and macOS with explicit UTF-8 and LF
  staging, PurePosixPath normalization, cross-OS process-tree timeout kills
  (delegating to wmc.common.sandbox when present), and optional TodoPluginHook
  dispatch with zero runtime dependency on project todo.
- **Lifecycle CLIs, Double-Click Launchers, and Friend Guide:** Added zero-CWD
  gemx/bin/chelax_server.py and gemx/bin/chelax_ctl.py (setup, start, stop,
  status, doctor, install-service, uninstall-service), double-clickable
  Start-ChelaX.bat (Windows headless pythonw) and Start-ChelaX.command (macOS),
  zero-variable gemx/Makefile targets (serve, dom-audit, ctl-status,
  ctl-doctor), gemx/.gitignore rules for data/server/ and Python caches, and
  non-technical gemx/docs/INSTALL_FRIENDS.md.
- **Optional Debugger Permission Guard (manifest.json, SprintTabKeepAwake):**
  Moved debugger from required permissions to optional_permissions in
  gemx/manifest.json and added chrome.permissions.contains checks in
  SprintTabKeepAwake before CDP attach/upload so normal interactive Gemini
  browsing never triggers Chrome's yellow debugging banner.
- **DomCanary Structural Golden Drift Detector:** Added DomSkeletonNormalizer
  and DomCanary under gemx/lib/javascript/wmc/gemx/dom/ with 1:1 JS unit tests,
  tracked gemx/data/dom_canary_goldens.json, and zero-CWD gemx/bin/dom_audit.js
  (make -C gemx dom-audit) covering Gemini's turn action bar, CDK More menu,
  thinking drawer, model picker, and composer with Angular/ripple normalization
  and automatic N-ancestor parent HTML capture on primary selector misses.

## Sprint CHELAX-DOM-HARV - 2026-12-22

- **DomCanary Goldens, F3 Sprint Titles, & Line-2 Headers
  (dom_canary_goldens.json, dom_audit.js, SprintIdLock, SprintTitlePin,
  SprintCompletionAutomator):** Added structural goldens for the live
  thinking_level accordion and closed picker spans, stamped line-2 sprint
  headings in SprintIdLock, and pinned canonical project sprint titles onto
  Chrome document.title with Turn-1 sidebar rename synchronization.
- **Retry FileSpecs, Concurrent YOLO Stream Lock, 1-Pass Harvest, & Idle
  Memory Guard (RetryFileSpecRelay, StreamLockAutoPolicy, SprintController,
  HarvestSinglePass, GeminiChatHarvester, HodoBridgeClient, GemxConfig,
  IdleTabDomPollGuard, gemx_bootstrap.js):** Forwarded uncommitted retry
  spec.fileSpecs across aborted turns, auto-armed Stream Lock at >= 2 same-slot
  YOLO sprints, unified manual Harvest into one 1.2s/turn pass with 90s
  /archive-chat timeout and sidebar-rename sync, and paused DOM-clone polling
  on idle unfocused non-sprint tabs at zero net monolith growth.

## Sprint CHELAX-WAKE-FIX - 2026-12-23

- **PreSendThinkingGuard Collaborator & Stop-Button Bypass:** Extracted
  PreSendThinkingGuard from gemx/ext/gemx_bootstrap.js so manual Enter,
  Cmd/Ctrl+Enter, and Send clicks parse home-row slash model headers via
  ModelTierExecutionHelper.parseHomeRowHeader, forward model and
  allowFamilySwitch to picker sync, invalidate effort cache on family switches,
  and skip Send interception when the button is in Stop-response state.
- **Stage-0 4 Neon MED Seeds, INVENTORY Packing, & Stream Recovery:** Defaulted
  unoverridden Stage-0 discovery seeds in TabPickerSeeder to 4 Neon MED,
  auto-included target-project docs/INVENTORY.md files up to 75 KB in
  SprintContextGate.buildSeedPackFiles, emitted READ and PROBE discovery
  refusal retries in RefusalStrikeLedger, and discarded single-line H1 stubs up
  to 120 chars on explicit stream errors in FailedTurnRecoveryTracker.
- **Independent Bridge & GemX Version Drift Checks:** Updated
  SprintRuntimeCoordinator.syncBridgeStatusDrift to compare bridge RAM versus
  bridge disk versions independently from loaded GemX extension versus GemX
  disk versions without cross-project false positives.

## Sprint CHELAX-PACE-IPC - 2026-12-24

- **TabPaceIpcGuard 4s Breaker & Human Dwell (TabPaceIpcGuard,
  BridgeSocketPool, background.js):** Added TabPaceIpcGuard enforcing
  1-in-flight 4,000ms tab IPC timeouts, hung-tab debugger detachment, heartbeat
  tick pausing, and jittered 1.2-2.6s human dwell delays across
  BridgeSocketPool and gemx/ext/background.js.
- **Aborted-Turn Retry Forwarding (RetryFileSpecRelay,
  FailedTurnRecoveryTracker, GemxHudView):** Added buildAbortedRetryForwardOpts
  in RetryFileSpecRelay and wired FailedTurnRecoveryTracker and
  GemxHudView._triggerAbortedTurnRetry to forward model, tier,
  allowFamilySwitch, and deduplicated uncommitted fileSpecs.
- **TabPickerSeeder IPC Guard & Screencast-Off Wakeup (TabPickerSeeder):**
  Routed syncTabPicker and preWakeDiscoveryTab executeScript calls through
  TabPaceIpcGuard 1-in-flight 4s timeout breaker with hung-tab debugger
  detachment and kept preWakeDiscoveryTab screencast-off by default.

## Sprint MC-ROUTING-SEED - 2027-01-02

- **Opt-In Warm-Up Default Off (WarmupHandshakeHelper, RelayAttachMapper,
  TabPickerSeeder):** Enforced strict boolean opt-in so warmupTurn1 defaults to
  false across composer-queue relays, Stage-0 discovery launches, and ATTACH
  handoffs unless explicitly set to true.
- **Carbon-T1 Recon -> Neon-T2+ Blueprint & Batch Routing
  (ModelTierExecutionHelper, TabPickerSeeder, SprintDiscoveryCoalescer,
  SprintController):** Routed default impl and corpus Turn-1 Recon seeds on 4
  Carbon MED (/carbon med), switched Turn-2 Blueprint discovery follow-ups
  automatically to /neon high (4 Neon HIGH, tier standard, allowFamilySwitch
  true, baselineModel 4 Neon), and dispatched Turns 3..N mechanical batches on
  /neon med (4 Neon MED) while preserving Neon quota fallback and 2-strike
  Carbon HIGH repair escalation.

## Sprint CLI-SHADOW-ROUTE - 2027-01-02

- **Carbon-HIGH Turn-1 Recon & Neon Turn-2+ Guard (ModelTierExecutionHelper,
  AttachCardController, SprintDiscoveryCoalescer, SprintController):** Updated
  ModelTierExecutionHelper.RECON_ROUTING and AttachCardController discovery
  seeds to 4 Carbon HIGH (/carbon high) while keeping baselineModel 4 Neon
  unless tier is frontier, and hardened SprintDiscoveryCoalescer and
  SprintController so Turn-2 Blueprint switches to /neon high (4 Neon HIGH,
  allowFamilySwitch true) and Turns 3..N mechanical batches switch to /neon med
  (4 Neon MED) even when an ATTACH discovery card explicitly passed model 4
  Carbon on Turn 1.
