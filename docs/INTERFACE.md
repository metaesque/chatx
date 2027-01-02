# chatx Project Interface Index

Auto-generated interface index. Attach alongside CLI scripts or WORKSPACE_INTERFACE.md
so AI collaborators can pinpoint exact class files before requesting source.

## 1. CLI Entrypoints (bin/)

- See chatx/docs/CLI.md and WORKSPACE_CLI.md for CLI flags, subcommands, and Make targets.
- Entrypoints (4): chatx_ctl.py, chatx_server.py, check_chatx.js, dom_audit.js

## 2. Python Library Classes (lib/python/mxy/)

### chatx/lib/python/mxy/chatx/server/AliasCliController.py (361 lines, 13,011 bytes | Test: OK (chatx/tests/python/mxy/chatx/server/TestAliasCliController.py))

- Summary: Zero-tasks-import CLI controller for symbolic Gemini chat aliases.
- WMC Imports: mxy.core (workspace)
- Class AliasCliController - Manages tasks/data/.composer_queue/chat_aliases.json for chatx_ctl.
  - __init__(self, paths: WorkspacePaths) -> None - Bind WorkspacePaths for zero-CWD chat_aliases.json resolution.
  - utcNowIso() -> str - Return current UTC timestamp formatted as YYYY-MM-DDTHH:MM:SSZ.
  - aliasesPath(self) -> Path - Return canonical JSON path at tasks/data/.composer_queue/chat_aliases.json.
  - normalizeSlug(cls, raw_alias: Any) -> str - Validate and normalize an alias slug, rejecting reserved targets.
  - parseTargetSpec(raw_target: Any, tab_id: Optional[Any] = None) -> Tuple[Optional[str], Optional[str], Optional[Any]] - Parse a chat_id, /app/ scope, URL, or @chat: token into fields.
  - loadAliases(self) -> Dict[str, Dict[str, Any]] - Load and sanitize persisted symbolic chat aliases from disk.
  - saveAliases(self, aliases: Mapping[str, Dict[str, Any]]) -> None - Atomically persist aliases map to chat_aliases.json.
  - listAliases(self) -> Dict[str, Any] - Return structured payload listing all persisted symbolic aliases.
  - setAlias(self, alias: str, target: str = '', tab_id: Optional[Any] = None) -> Dict[str, Any] - Bind or update a symbolic alias and persist atomically.
  - removeAlias(self, alias: str) -> Dict[str, Any] - Remove a symbolic alias from chat_aliases.json.
  - dispatch(self, ns: argparse.Namespace) -> Dict[str, Any] - Dispatch parsed chatx_ctl.py alias list|set|rm namespace.
  - formatTable(cls, aliases: Mapping[str, Mapping[str, Any]]) -> str - Render deterministic fixed-width ASCII table for persisted aliases.
  - formatHuman(cls, payload: Mapping[str, Any]) -> str - Render human-readable output for alias list, set, or rm.
  - registerSubparser(cls, subparsers: Any, shared_parent: argparse.ArgumentParser) -> argparse.ArgumentParser - Register the 'alias list|set|rm' subcommand tree on chatx_ctl.py.

### chatx/lib/python/mxy/chatx/server/BridgeHandler.py (729 lines, 32,871 bytes | Test: OK (chatx/tests/python/mxy/chatx/server/TestBridgeHandler.py))

- Summary: Cross-platform localhost HTTP bridge daemon (:8766) with zero todo dependency.
- Class BridgeHandler(BaseHTTPRequestHandler) - Serves ChelaX localhost:8766 HTTP Mode B routes across macOS, Linux, Windows.
  - checkRequestAuth(cls, headers: Any, require_client: bool = False) -> Tuple[bool, int, str, str] - Validate Origin CORS header and optional X-Chatx-Client header.
  - buildStatusPayload(cls, paths: WorkspacePaths, runner: ProcessRunner, todo_hook: TodoPluginHook) -> Dict[str, Any] - Build lightweight lock-free GET /status response payload.
  - listWorkspaceFiles(cls, paths: WorkspacePaths, limit: int = 500) -> Dict[str, Any] - List safe workspace text files without touching secrets or build dirs.
  - executeReadFiles(cls, paths: WorkspacePaths, body: Mapping[str, Any]) -> Tuple[int, Dict[str, Any]] - Read 1..24 workspace-contained UTF-8 files for /read-file and /read-files.
  - executeRawFile(cls, paths: WorkspacePaths, rel_path: str, meta_only: bool = False) -> Tuple[int, Any, Dict[str, str]] - Serve raw workspace binary bytes or ?meta=1 JSON metadata safely.
  - executePack(cls, paths: WorkspacePaths, body: Mapping[str, Any]) -> Tuple[int, Dict[str, Any]] - Pack requested safe workspace files into a METACLAW multi-file pack.
  - executeIngest(cls, paths: WorkspacePaths, stager: PortableStager, todo_hook: TodoPluginHook, body: Mapping[str, Any]) -> Tuple[int, Dict[str, Any]] - Apply standalone [FILE]/[PART]/[PATCH] writes and optional todo blocks.
  - executeRunTests(cls, paths: WorkspacePaths, runner: ProcessRunner, body: Mapping[str, Any]) -> Tuple[int, Dict[str, Any]] - Run workspace or gemx unit tests via cross-OS ProcessRunner.
  - executeProbe(cls, paths: WorkspacePaths, runner: ProcessRunner, body: Mapping[str, Any]) -> Tuple[int, Dict[str, Any]] - Execute allowlisted pipe-free read-only probe commands safely.
  - createServer(cls, paths: WorkspacePaths, host: str = DEFAULT_HOST, port: int = DEFAULT_PORT, verbose: bool = False, stager: Optional[PortableStager] = None, runner: Optional[ProcessRunner] = None, todo_hook: Optional[TodoPluginHook] = None) -> ThreadingHTTPServer - Instantiate a ThreadingHTTPServer bound to ChelaX server collaborators.
  - serveForever(cls, paths: WorkspacePaths, host: str = DEFAULT_HOST, port: int = DEFAULT_PORT, verbose: bool = False) -> None - Run the ChelaX localhost HTTP bridge daemon until interrupted.
  - log_message(self, fmt: str, *args: Any) -> None - Suppress noisy default BaseHTTPRequestHandler stderr logging.
  - do_OPTIONS(self) -> None - Handle CORS preflight OPTIONS requests.
  - do_GET(self) -> None - Dispatch GET /ping, /status, /capabilities, /harness, /raw-file, and hooks.
  - do_POST(self) -> None - Dispatch host-only /harness and authenticated Mode B POST routes.

### chatx/lib/python/mxy/chatx/server/HarnessRoute.py (117 lines, 4,493 bytes | Test: OK (chatx/tests/python/mxy/chatx/server/TestHarnessRoute.py))

- Summary: Host-only HTTP route collaborator for GET and POST /harness on :8766.
- WMC Imports: mxy.core (harness)
- Class HarnessRoute - Serves GET /harness discovery and host-only POST /harness task dispatch.
  - checkHostOnly(cls, headers: Any) -> Tuple[bool, int, str] - Fail closed with HTTP 403 whenever browser fetch/origin headers exist.
  - buildDefaultRunner(cls, paths: WorkspacePaths, environ: Optional[Mapping[str, str]] = None, which_fn: Optional[Any] = None) -> Any - Construct a vendor-neutral HarnessRunner anchored at paths.projects_root.
  - handleGet(cls, paths: WorkspacePaths, qs: Optional[Mapping[str, Any]] = None, runner: Optional[Any] = None) -> Tuple[int, Dict[str, Any]] - Handle GET /harness returning provider readiness and transport discovery.
  - handlePost(cls, paths: WorkspacePaths, headers: Any, body: Mapping[str, Any], runner: Optional[Any] = None) -> Tuple[int, Dict[str, Any]] - Handle host-only POST /harness task dispatch after header validation.

### chatx/lib/python/mxy/chatx/server/IngestReceiptBuilder.py (347 lines, 14,012 bytes | Test: OK (chatx/tests/python/mxy/chatx/server/TestIngestReceiptBuilder.py))

- Summary: Standalone 4-bucket ingest receipts and audit logger with zero tasks imports.
- Class IngestReceiptBuilder - Computes 4-bucket ingest receipts and emits single-line INGEST_* logs.
  - nextRequestId(cls) -> int - Return next process-local monotonic ingest request ID.
  - extractChatId(cls, raw_scope_or_id: Any = None) -> str - Extract lowercase Gemini chat_id from URL, /app/ scope, or bare ID.
  - parseMergeOptions(cls, body: Mapping[str, Any]) -> Tuple[Optional[bool], Optional[str], Optional[int]] - Parse tri-state merge_quarantine, quarantine_id, and turn_number.
  - snapshotPreState(cls, paths: WorkspacePaths, rel_paths: Sequence[str]) -> Dict[str, Dict[str, Any]] - Capture pre-write SHA-256 and line counts for workspace rel_paths.
  - buildReceipts(cls, paths: WorkspacePaths, *, pre_state: Mapping[str, Mapping[str, Any]], written_rels: Sequence[str], channel_by_rel: Optional[Mapping[str, str]] = None, todo_payload: Optional[Mapping[str, Any]] = None, quarantine_id: Optional[str] = None) -> Dict[str, Any] - Build disjoint 4-bucket ingest receipts and per-artifact op_receipts.
  - emitStartLog(cls, *, request_id: Any, chat_scope: Optional[str] = None, chat_id: Optional[str] = None, turn: Optional[Any] = None, merge_quarantine: Optional[bool] = None, quarantine_id: Optional[str] = None, emit_fn: Optional[Callable[[str], None]] = None) -> str - Emit single-line INGEST_START bridge audit log.
  - emitCommitLogs(cls, *, request_id: Any, receipts: Mapping[str, Any], quarantine_id: Optional[str] = None, emit_fn: Optional[Callable[[str], None]] = None) -> List[str] - Emit one INGEST_OP per artifact and a closing INGEST_COMMIT summary.
  - emitQuarantineLog(cls, *, request_id: Any, quarantine_id: Optional[str] = None, staged_count: int = 0, error_count: int = 1, chat_scope: Optional[str] = None, chat_id: Optional[str] = None, turn: Optional[Any] = None, emit_fn: Optional[Callable[[str], None]] = None) -> str - Emit single-line INGEST_QUARANTINE audit log on ingest failure.
  - finalizeIngestResponse(cls, paths: WorkspacePaths, payload: Dict[str, Any], *, request_id: Any, pre_state: Mapping[str, Mapping[str, Any]], written_rels: Sequence[str], channel_by_rel: Optional[Mapping[str, str]] = None, todo_res: Optional[Mapping[str, Any]] = None, quarantine_id: Optional[str] = None, emit_fn: Optional[Callable[[str], None]] = None) -> Dict[str, Any] - Merge optional todo receipts, attach 4-bucket fields, and emit audit logs.

### chatx/lib/python/mxy/chatx/server/PortableStager.py (276 lines, 11,017 bytes | Test: OK (chatx/tests/python/mxy/chatx/server/TestPortableStager.py))

- Summary: Cross-OS UTF-8 LF atomic file stager, patcher, and PART=k/N assembler.
- Class PortableStager - Stages workspace files atomically with explicit UTF-8 and LF endings.
  - __init__(self, paths: WorkspacePaths, backup: bool = True) -> None - Bind WorkspacePaths and optional .bak backup creation.
  - normalizeText(cls, raw_text: str) -> str - Strip UTF-8 BOM and normalize CRLF and CR line endings to LF.
  - computeSha12(cls, text: str) -> str - Return 12-char lowercase hex SHA-256 of LF-normalized UTF-8 text.
  - computeFileSha12(cls, path: Path) -> Optional[str] - Return 12-char LF-normalized SHA-256 of an on-disk file, or None.
  - writeTextAtomic(self, target: Path, content: str, create_backup: Optional[bool] = None) -> str - Write UTF-8 LF text atomically with optional .bak and return SHA-12.
  - stageFiles(self, entries: Sequence[Tuple[str, str]]) -> Dict[str, Any] - Validate all paths first, then atomically write UTF-8 LF files.
  - applySearchReplacePatch(self, rel_path: str, old_text: str, new_text: str, expected_sha12: Optional[str] = None) -> Dict[str, Any] - Apply a unique LF-normalized search-and-replace patch atomically.
  - stagePart(self, rel_path: str, part_index: int, total_parts: int, body: str) -> Dict[str, Any] - Stage a 1-based PART=k/N chunk and assemble atomically once complete.
  - inspectPendingParts(self) -> List[Dict[str, Any]] - Return sorted metadata for incomplete PART=k/N buffers in shard.
  - prunePendingParts(self, rel_path: Optional[str] = None) -> int - Remove staged partial buffers for one rel_path or the active shard.

### chatx/lib/python/mxy/chatx/server/ProcessRunner.py (290 lines, 11,359 bytes | Test: OK (chatx/tests/python/mxy/chatx/server/TestProcessRunner.py))

- Summary: Cross-OS subprocess runner with common sandbox delegation and tree kills.
- Class ProcessRunner - Runs commands via mxy.core.sandbox when present, else portable fallback.
  - __init__(self, platform_name: Optional[str] = None, popen_fn: Optional[Callable[..., Any]] = None, run_fn: Optional[Callable[..., Any]] = None, killpg_fn: Optional[Callable[[int, int], None]] = None, which_fn: Optional[Callable[[str], Optional[str]]] = None, sandbox_loader: Optional[Callable[[], Optional[Any]]] = None, clock_fn: Callable[[], float] = time.monotonic) -> None - Bind host OS family and injectable subprocess and sandbox seams.
  - normalizeOs(cls, raw_platform: Optional[str] = None) -> str - Normalize sys.platform or OS label into darwin, linux, or win32.
  - loadCommonSandbox(self) -> Optional[Any] - Dynamically load mxy.core.sandbox.Interface.forCurrentOs() if present.
  - popenGroupKwargs(self) -> Dict[str, Any] - Return Popen kwargs placing child processes in a killable tree.
  - terminateTree(self, proc: Any, force: bool = False) -> Dict[str, Any] - Terminate a spawned child process tree safely on POSIX or Windows.
  - run(self, argv: Sequence[str], cwd: Optional[Path | str] = None, env: Optional[Mapping[str, str]] = None, timeout_sec: float = DEFAULT_TIMEOUT_SEC, use_sandbox: bool = True, max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES) -> Dict[str, Any] - Run argv via common sandbox or cross-OS tree-kill subprocess fallback.
  - describeCapabilities(self) -> Dict[str, Any] - Return JSON-serializable host OS and sandbox delegation metadata.

### chatx/lib/python/mxy/chatx/server/ServiceLifecycle.py (398 lines, 15,667 bytes | Test: OK (chatx/tests/python/mxy/chatx/server/TestServiceLifecycle.py))

- Summary: Cross-OS ChelaX server lifecycle manager (setup, start, stop, status, doctor).
- Class ServiceLifecycle - Manages cross-OS daemon lifecycle and user-scope OS service registration.
  - __init__(self, paths: WorkspacePaths, host: str = DEFAULT_HOST, port: int = DEFAULT_PORT, platform_name: Optional[str] = None, home_dir: Optional[Path | str] = None, python_exe: Optional[Path | str] = None, popen_fn: Optional[Callable[..., Any]] = None, run_fn: Optional[Callable[..., Any]] = None, http_get_fn: Optional[Callable[[str, float], Tuple[bool, int, str]]] = None, pid_alive_fn: Optional[Callable[[int], bool]] = None, kill_fn: Optional[Callable[[int, int], None]] = None, which_fn: Optional[Callable[[str], Optional[str]]] = None) -> None - Bind WorkspacePaths, OS family, and injectable lifecycle seams.
  - serverScriptPath(self) -> Path - Return canonical path to chatx/bin/chatx_server.py.
  - serviceArtifactPath(self) -> Path - Return native user-scope auto-start service path for this OS.
  - setup(self) -> Dict[str, Any] - Initialize runtime directories and verify friend-install prerequisites.
  - start(self) -> Dict[str, Any] - Spawn ChelaX server detached and record PID under chatx/data/server.
  - stop(self) -> Dict[str, Any] - Stop running ChelaX server by PID and clean up PID file.
  - status(self) -> Dict[str, Any] - Probe PID liveness, HTTP /ping reachability, and service install state.
  - doctor(self) -> Dict[str, Any] - Run cross-OS diagnostic checks for ChelaX server health and readiness.
  - renderServiceArtifact(self) -> str - Render native macOS launchd plist, Linux systemd unit, or Win batch.
  - installService(self, activate: bool = True) -> Dict[str, Any] - Install user-scope OS auto-start service artifact and optionally activate.
  - uninstallService(self, deactivate: bool = True) -> Dict[str, Any] - Deactivate and remove user-scope OS auto-start service artifact.

### chatx/lib/python/mxy/chatx/server/TodoPluginHook.py (462 lines, 19,657 bytes | Test: OK (chatx/tests/python/mxy/chatx/server/TestTodoPluginHook.py))

- Summary: Optional runtime plugin hook dispatching to mxy.tasks only when installed.
- Class TodoPluginHook - Lazily detects optional mxy.tasks and dispatches [TODO] blocks and routes.
  - __init__(self, paths: WorkspacePaths, domain_project: str = 'hcip', module_loader: Optional[Callable[[str], Any]] = None) -> None - Bind WorkspacePaths, default domain slug, and optional import seam.
  - isAvailable(self) -> bool - Return True when optional sibling mxy.tasks bridge plugin is importable.
  - loadTodoHandlerClass(self) -> Optional[Any] - Return HodoBridgeHandler class from optional mxy.tasks, else None.
  - buildTodoPaths(self) -> Optional[Any] - Construct optional mxy.tasks WorkspacePaths bound to projects_root.
  - hasTodoChannels(cls, raw_text: str) -> bool - Return True when raw_text contains [TODO], [REM], [ADD], or [RFQ] tags.
  - supportsExtendedRoute(cls, method: str, route: str) -> bool - Return True when (method, route) belongs to optional todo routes.
  - describe(self) -> Dict[str, Any] - Return JSON-serializable optional todo plugin availability metadata.
  - extractIngestOpts(cls, body: Mapping[str, Any]) -> Dict[str, Any] - Extract tri-state quarantine and provenance options for mxy.tasks.
  - dispatchCaptureBlocks(self, raw_text: str, source_label: str = 'chelax-server', extra_opts: Optional[Mapping[str, Any]] = None, force_dispatch: bool = False) -> Dict[str, Any] - Dispatch todo/MEM/quarantine capture text to mxy.tasks if installed.
  - dispatchExtendedGet(self, route: str, query_params: Optional[Mapping[str, Any]] = None) -> Optional[Tuple[int, Dict[str, Any]]] - Delegate supported extended GET routes to mxy.tasks when installed.
  - dispatchExtendedPost(self, route: str, body: Mapping[str, Any], headers: Optional[Mapping[str, Any]] = None) -> Optional[Tuple[int, Dict[str, Any]]] - Delegate supported extended POST routes to mxy.tasks when installed.

### chatx/lib/python/mxy/chatx/server/WorkspacePaths.py (143 lines, 6,032 bytes | Test: OK (chatx/tests/python/mxy/chatx/server/TestWorkspacePaths.py))

- Summary: Cross-OS workspace path normalizer and runtime dir anchor for ChelaX server.
- Class WorkspacePaths - Normalizes PurePosixPath inputs to native Paths contained in workspace root.
  - __init__(self, projects_root: Optional[Path | str] = None, scope_id: Optional[str] = None) -> None - Anchor workspace root via __file__ or explicit override.
  - sanitizeScopeId(cls, raw_scope: Optional[str]) -> Optional[str] - Normalize a session or tab scope ID into a safe shard folder name.
  - withScope(self, scope_id: Optional[str]) -> 'WorkspacePaths' - Return a WorkspacePaths view bound to the normalized scope_id.
  - normalizeRelPath(cls, raw_rel: str) -> Tuple[Optional[str], Optional[str]] - Validate and normalize a workspace-relative POSIX path string.
  - resolveSafePath(self, raw_rel: str) -> Tuple[Optional[Path], Optional[str]] - Resolve a PurePosixPath inside projects_root or metaxy/bin.
  - formatRel(self, path: Path | str) -> str - Return workspace-relative POSIX path inside root or metaxy/bin.
  - serverDataDir(self) -> Path - Return chatx/data/server runtime directory anchored under root.
  - partialFilesDir(self) -> Path - Return active partial_files directory for PART=k/N staging.
  - packsDir(self) -> Path - Return transient pack staging directory under chatx/data/server.
  - logsDir(self) -> Path - Return daemon log directory under chatx/data/server.
  - pidFilePath(self) -> Path - Return ChelaX server PID file path under chatx/data/server.
  - ensureDirs(self) -> None - Create runtime directories under chatx/data/server idempotently.

## 3. JavaScript Extension & Library Modules

### chatx/ext/background.js (1294 lines, 93,427 bytes | Frozen Monolith: 0 net growth (ratchet <= 1365L))

- Summary: MV3 Service Worker ("type": "module") for gemx (v1.8.0).
- Class SprintHeartbeatRegistry - Drives unthrottled periodic wake ticks from the MV3 service worker into registered sprint tabs.
  - constructor(opts = {}) - Initializes active sprint tab map, interval duration, chrome.alarms handle, and sleep/send hooks.
  - bindChromeApi(chromeApi = globalThis.chrome) - Binds the MV3 chrome API handle used to schedule and clear backup heartbeat alarms.
  - register(tabId, meta = {}) - Registers or refreshes an active sprint tabId and starts the unthrottled + alarm heartbeat loops.
  - unregister(tabId) - Removes tabId from active sprint heartbeats and clears the backup alarm when zero tabs remain.
  - has(tabId) - Returns true when tabId is currently registered for background sprint heartbeats.
  - list() - Returns shallow copies of all currently registered sprint heartbeat tab entries.
  - async tickAll(chromeApi = this.chromeApi || globalThis.chrome) - Dispatches one GEMX_SPRINT_HEARTBEAT_TICK wake message to every registered sprint tab.
  - dispose() - Stops the heartbeat loop, clears all registered sprint tabs, and cancels any scheduled alarm.
- Class CrossTabStreamSemaphore - Coordinates FIFO cross-tab [HIGH] and [SPRINT] active-stream leases across Gemini tabs.
  - constructor(opts = {}) - Initializes maxConcurrentStreams, lease TTL, clock source, and disabled-by-default Stream Lock.
  - get enabled() - Returns true when cross-tab stream locking is currently active.
  - set enabled(val) - Updates manual Stream Lock state while keeping any bound auto-policy synchronized.
  - setMaxConcurrentStreams(limit) - Updates maxConcurrentStreams and immediately wakes queued waiters if capacity increased.
  - setEnabled(enabled, opts = {}) - Enables or disables cross-tab stream locking and drains waiting tabs when disabled.
  - pruneExpired() - Evicts expired active leases exceeding leaseTtlMs and wakes eligible FIFO waiters.
  - async acquire(tabId, opts = {}) - Acquires a stream lease in FIFO order (or immediately when Stream Lock is disabled or forced).
  - overrideNow(tabId, opts = {}) - Immediately grants a stream lease to tabId (1-click Send Now override), waking any pending acquire.
  - release(tabId, reason = "completed") - Releases an active stream lease or queued waiter for tabId and wakes the next FIFO tab.
  - getStatus(forTabId = null) - Returns current active lease holders, FIFO wait queue order, and tabId queue position.
- Public Functions:
  - normalizeThinkingSyncResult(rawRes = {}) - Normalizes MAIN-world ensureThinkingLevelOnly output without coercing unverified UI into quotaDowngraded.
  - sleepMs(ms)
  - async unthrottledSleepMs(ms)
  - async daemonHeartbeatSleepMs(ms)
  - async waitForTabComplete(tabId, chromeApi = globalThis.chrome, timeoutMs = 20000)
  - async extractTabAccountIdentitySafe(tabId, fallbackUrl = "", chromeApi = globalThis.chrome)
  - async resolveVerifiedNewChatUrl({ senderTabId = null, senderUrl = "", explicitAccountEmail = "", chromeApi = globalThis.chrome, }) - Derives a direct /u/<N>/app or ?authuser=<email> new-chat URL from verified sender identity.
  - async verifyTargetTabAccountParity(targetTabId, expectedEmail, chromeApi = globalThis.chrome)
  - async seedUploadRecordsInTab(tabId, fileSpecs, chainCount = 0, chromeApi = globalThis.chrome)
  - async seedSprintStateInTab(tabId, seedSprintState, chromeApi = globalThis.chrome)
  - verifyExtensionContextPreflight(chromeApi = globalThis.chrome, msg = null) - Validates MV3 extension runtime and scripting availability before mutating Sprint or HUD state.
  - deduplicateStageFileSpecs(fileSpecs = []) - Deduplicates outgoing fileSpecs in FIFO order by normalized Gemini safe upload filename.
  - normalizeStageRuntimeFailure(err, tabId = null, extra = {})
  - async executeStageAndSendRequest(msg, sender, chromeApi = globalThis.chrome, opts = {}) - Stage prompt and files unsent, verify thinking gear, then submit turn.
  - async executeAttachWorkflowRequest(msg, sender, chromeApi = globalThis.chrome, opts = {}) - Execute current-tab or account-scoped new-tab/window ATTACH stage-and-send.
  - async executeSprintHandoffRequest(msg, sender, chromeApi = globalThis.chrome, opts = {}) - Open verified Gemini tab or right-docked window, stage sprint or seed, and submit.
  - installBackgroundListeners(chromeApi = globalThis.chrome, opts = {}) - Install MV3 message, socket pool, notifications, alarms, portal form, and quota hooks.

### chatx/ext/content.js (14 lines, 575 bytes)

- Summary: Classic MV3 Content-Script Loader for gemx.

### chatx/ext/gemx_bootstrap.js (506 lines, 23,685 bytes | Frozen Monolith: 0 net growth (ratchet <= 970L))

- Summary: ES6 In-Tab Bootstrapper for gemx on https://gemini.google.com/*.
- Public Functions:
  - sendRuntimeMessage(payload) - Sends an MV3 runtime message, resolving cleanly on invalidated context.
  - async computeSha12Hex(uint8Bytes, subtleApi = globalThis.crypto?.subtle) - Computes a 12-character lowercase hex SHA-256 prefix for uint8Bytes via WebCrypto.
  - async inspectBrowserFileForKv(fileObj, subtleApi = globalThis.crypto?.subtle) - Inspects a browser File object to extract LF-normalized sha256_12 and # METACLAW manifest rows.
  - installMainWorldSleepBridge({ doc = globalThis.document, win = globalThis.window, runtimeMessenger = sendRuntimeMessage, onInvalidated = null, setTimeoutFn = null, } = {}) - Bridges MAIN-world hidden-tab sleep requests (>= 5ms) via DOM CustomEvent to GEMX_SLEEP_MS.
  - installManualUploadSniffer(doc, injector, hud)
  - readComposerPromptText(doc)
  - async runFallbackUiSnapshot(hud, runtimeMessenger)
  - async runFallbackReportIssue(hud, runtimeMessenger)
  - installPreSendThinkingGuard({ doc = globalThis.document, win = globalThis.window, hud, attachmentGuard = null, enterKeyGuard = null, runtimeMessenger = sendRuntimeMessage, enableStreamSemaphore = GemxConfig.DEFAULT_ENABLE_STREAM_SEMAPHORE, } = {}) - Installs pre-send gear sync, sprint promotion, stream queue, & hotkeys.
  - handleRuntimeShowNoticeMessage(msg, hud, doc = globalThis.document) - Routes a background GEMX_SHOW_NOTICE payload into GemxHudView.showNotice and clears fallback banners.
  - bindBootstrapLifecycleTeardown({ win = globalThis.window } = {}) - Binds idempotent pagehide and invalidation disposal for bootstrap hooks.
  - async preloadGemxPrompts(opts = {}) - Preloads MV3 PromptCatalog from extension assets with hodo-serve /prompts fallback.
  - async bootGemxInPage() - Boots GemX HUD, Quick-Seed, Archive controls, quota pill, and guards.

### chatx/ext/portal_grant.js (79 lines, 3,292 bytes)

- Summary: Extension popup handler requesting least-privilege per-origin host access on user click.
- Public Functions:
  - initPortalGrantPage(doc = globalThis.document, win = globalThis.window, chromeApi = globalThis.chrome) - Initializes the per-origin permission grant popup and wires Allow and Cancel buttons.

### chatx/lib/javascript/mxy/chatx/ArchiveHudController.js (419 lines, 18,322 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestArchiveHudController.js))

- Class ArchiveHudController - Manages the Inspector Drawer Archive toggle, Top Rail Harvest button, and live hook.
  - constructor(opts = {}) - Initializes HUD, shared telemetry tracker, harvester, badge controller, and storage bindings.
  - static getStyles() - Returns Shadow-DOM CSS rules for the Archive toggle, Harvest button, turn badge, and drift pill.
  - static formatToggleLabel(_enabled = false) - Formats the single-word Archive pill label for the Inspector Drawer header toggle.
  - static formatHarvestLabel(harvesting = false, current = 0, total = 0, statusText = "") - Formats the Top Rail label string for the 1-click / click-to-stop Harvest button.
  - mountRailControls(railEl = null, beforeEl = null, drawerHdrEl = null, drawerBeforeEl = null) - Mounts Archive toggle into #gxDrawerHdrBar (if present), drift pill, and Harvest button onto railEl.
  - syncRailState() - Synchronizes Archive toggle and Top Rail Harvest button text, styling, and cancel state.
  - async loadPersistentSetting() - Loads the persisted Archive: ON / PAUSED setting from chrome.storage.local.
  - async setArchiveEnabled(nextEnabled, persist = true) - Updates and persists the Archive: ON / PAUSED privacy toggle in chrome.storage.local.
  - async toggleArchiveEnabled() - Flips the Archive: ON / PAUSED privacy toggle and notifies the operator.
  - syncScope(scopeOrPath = "") - Synchronizes active chat scope onto the O(1) turn-archive badge controller.
  - syncFromBridgePayload(payload = null, scopeOrChatId = "") - Hydrates O(1) archived/saving Sets and monotonic high-water marks from bridge payloads.
  - syncTurnBadge(badgeEl, currentTurn, totalTurns) - Updates T{k}/{N} text and O(1) green/amber/red disk-archive color class with zero HTTP calls.
  - async handleTurnBadgeClick(turnNum = null) - Handles clicks on the T{k}/{N} badge, archiving Turn k immediately when marked missing (red).
  - async archiveMissingTurn(turnNum, opts = {}) - Archives a single missing turn by monotonic turn number and updates badge state.
  - async runHarvestChat(opts = {}) - Starts an unconditional deep Harvest pass, or cancels immediately when already active.
  - async observeLiveTurns() - Runs a non-overlapping passive live/aborted turn check when Archive: ON is enabled.

### chatx/lib/javascript/mxy/chatx/AttachCardController.js (750 lines, 47,506 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestAttachCardController.js))

- Summary: State model, [FILE:...]-before-[ATTACH] coordinator, and new/current-tab
- Class AttachCardController - Coordinates Mode B [ATTACH] cards, companion file ingests, and new/current-tab staging.
  - constructor(opts = {}) - Initialize bridge, injector, relays, FIFO new-tab state, and history.
  - syncPathScope(nextScope) - Migrate /app -> /app/<id> evaluated IDs or reload on chat switch.
  - hasAutoEvaluated(blockOrId, attachIndex = undefined) - Return true when block or sub-card key was already auto-evaluated.
  - markEvaluated(blockOrId, attachIndex = undefined) - Record block or sub-card key as evaluated in bounded sessionStorage.
  - setChainCount(count) - Sets the consecutive auto-attach chain count seeded from a parent handoff tab.
  - resetChainCount() - Resets the consecutive auto-attach chain counter back to zero on manual user turns.
  - static formatCompanionSummary(infoOrState = null) - Format a compact companion mutation count hint for an [ATTACH] card.
  - static parseBlockAttachInfo(block) - Parse and validate Mode B [ATTACH] JSON payload(s) and companion counts.
  - static formatPrimaryButtonLabel(target = "new", shouldSend = false) - Formats the primary action button label for new, current, or alias targets.
  - static buildDiscoverySeedState(directive = {}, effectivePrompt = "", effectiveGear = "") - Build a validated Stage-0 seedDiscoveryState for [ATTACH] handoffs.
  - static evaluateContextSelfContainment(directive = {}, promptText = undefined) - Lint new-chat [ATTACH] prompts for back-references, AGENTS.md, and MVIP discovery seeds.
  - ensureCardState(block) - Return or initialize mutable UI card state keyed by blockId::attachIndex.
  - setDraftTarget(blockOrKey, target) - Update user-edited target tab mode ('new', 'current', or 'alias:<slug>') on card state.
  - setDraftGear(blockOrKey, gear) - Update user-edited thinking gear ('HIGH', 'MED', 'LOW', or 'NONE').
  - setDraftPrompt(blockOrKey, promptText) - Update user-edited outgoing prompt draft text on card state.
  - setDraftAutoSend(blockOrKey, autoSend) - Update inline Auto-send checkbox boolean on card state.
  - markCompanionIngested(blockOrId) - Mark companion [FILE:...] mutations on root block and sibling sub-cards applied.
  - shouldAutoEvaluateBlock(turn, block, isLastTurn, bridgeOnline, compactedDetected, autoAttachMode = "off") - Return true when sub-card qualifies for automatic [ATTACH] stage/send.
  - async executeAttach(block, opts = {}, onNotify = null) - Apply companion writes, guard duplicates, pack files, and relay ATTACH.
  - async evaluateAutoAttach(block, opts = {}, onNotify = null) - Evaluate an eligible [ATTACH] block under autoAttachMode.

### chatx/lib/javascript/mxy/chatx/AttachSubCardHelper.js (559 lines, 23,433 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestAttachSubCardHelper.js))

- Summary: Sub-card identity, indexed [ATTACH] payload parser, and sibling sub-block
- Class AttachSubCardHelper - Resolves blockId::attachIndex sub-card keys and expands multi-ATTACH fences.
  - static normalizeAttachIndex(rawIndex, fallback = 0) - Normalize a raw 0-based attachIndex integer with non-negative fallback.
  - static splitSubCardKey(rawId = "") - Split an optional trailing ::index suffix from a block or sub-card ID.
  - static formatSubCardKey(blockId = "", attachIndex = undefined) - Format canonical blockId::attachIndex sub-card key without double suffixes.
  - static resolveCardKey(blockOrId, attachIndex = undefined) - Resolve canonical blockId::attachIndex key from a block object or string ID.
  - static resolveRootBlockId(blockOrId) - Resolve the parent fence blockId stripped of sub-card ::index suffixes.
  - static lookupCardState(cardStates, blockOrId, attachIndex = undefined) - Look up a card state entry by sub-card key, block, or legacy #ordinal ID.
  - static formatCompanionSummary(infoOrState = null) - Format compact companion FILE/PATCH/ledger mutation summary text.
  - static parseBlockAttachInfo(block) - Parse indexed [ATTACH] payload and companion mutation counts for a sub-card.
  - static expandAttachSubBlocks(block) - Expand one Mode B capture block into 1..N sibling [ATTACH] sub-card blocks.
  - static summarizeAttachStates(attachStates = []) - Summarize aggregate status badge across 1..N sibling [ATTACH] card states.
  - static async resolveRightWindowOptions(windowBoundsCtrl = null, overrides = {}) - Resolve explicit right-docked window spawn options from WindowBoundsController.
  - static normalizeRelayTarget(state = null, opts = {}) - Normalize effective ATTACH relay target, spawnMode, and saved windowBounds.
  - static captureSpawnMemory(state = null, opts = {}, targetSpec = null) - Snapshot right-window spawn options onto ATTACH card state.
  - static buildHumanOverrideOptions(state = null, extraOpts = {}) - Build merged human-override retry options preserving right-window memory.
  - static resolveAttachBurstBehavior({ isNewSpawn = false, isAuto = false, humanOverride = false, relayRes = null, antiBurstMs = null, defaultBurstMs = 8000, } = {}) - Resolve queueAcrossBurstWindow and bounded burst-retry behavior for ATTACH relays.
  - static createRightWindowButton(doc, block, state, onClick, opts = {}) - Build the per-ATTACH Open Right Window action button element.

### chatx/lib/javascript/mxy/chatx/AttachmentMimeNormalizer.js (160 lines, 5,884 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestAttachmentMimeNormalizer.js))

- Summary: Normalizes outgoing GemX attachment fileSpecs so UTF-8 source, config, shell,
- Class AttachmentMimeNormalizer - Normalizes outgoing GemX fileSpecs to text/plain or canonical binary MIMEs.
  - static binaryMimeForPath(pathOrName = "") - Return canonical binary MIME type for a binary path, or null.
  - static isBinaryPath(pathOrName = "") - Return true when pathOrName ends with a known binary extension.
  - static isTextPath(pathOrName = "") - Return true when pathOrName matches a UTF-8 text extension or filename.
  - static isBinarySpec(spec = null) - Return true when spec represents a binary attachment payload.
  - static normalizeMimeType(pathOrName = "", explicitMime = "", isBinary = false) - Normalize MIME to text/plain for UTF-8 text and canonical binary MIMEs.
  - static normalizeSpec(spec = null) - Return a normalized copy of one fileSpec with text/plain or binary MIME.
  - static normalizeFileSpecs(fileSpecs = []) - Normalize an array of outgoing fileSpecs while preserving filenames.

### chatx/lib/javascript/mxy/chatx/BackgroundComposerRelay.js (674 lines, 26,819 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestBackgroundComposerRelay.js))

- Summary: MV3 Service-Worker southbound composer queue poller, tab tracker, and focus router.
- Class BackgroundComposerRelay - Polls hodo-serve every 1,500ms to stage or send queued composer items and post receipts.
  - constructor(opts = {}) - Initializes Chrome API handles, bridge client, callbacks, and poller.
  - static isGeminiUrl(urlStr = "") - Returns true when urlStr belongs to https://gemini.google.com.
  - static extractChatScope(urlStr = "") - Extracts the normalized pathname chat scope from a Gemini tab URL.
  - bindChromeApi(chromeApi = globalThis.chrome) - Binds MV3 tab activation, URL update, removal, and window focus listeners idempotently.
  - recordTabActivity(tabId, urlStr = "", isActive = true) - Records an observed active Gemini tab ID from content-script or tab events.
  - recordTabTelemetry(tabId, telemetry = {}) - Caches per-tab title, sprint, and JS-heap heartbeat metadata for sync_tabs.
  - handleRuntimeMessage(msg, sender = null, sendResponse = null) - Handles GEMX_TAB_TELEMETRY_HEARTBEAT runtime messages and caches tab telemetry.
  - async focusTab(tabId, opts = {}) - Activates tabId in Chrome and optionally focuses its enclosing browser window.
  - async collectOpenGeminiTabs() - Queries open Gemini tabs in Chrome and refreshes lastFocusedGeminiTabId fallback.
  - async syncOpenTabs(precollectedTabs = null) - Publishes the current open Gemini tab snapshot to hodo-serve via sync_tabs.
  - resolveTargetTabId(item, openTabs = []) - Resolves the target Gemini tab ID for a claimed current-tab composer queue item.
  - async deliverClaimedItem(item, openTabs = []) - Delivers a claimed composer queue item and returns receipt telemetry.
  - async pollOnce() - Executes one non-overlapping poll cycle with item_id idempotency and tab-heartbeat sync.
  - start(opts = {}) - Starts the single 1,500ms background composer relay timer idempotently.
  - stop() - Stops the background composer relay interval cleanly.

### chatx/lib/javascript/mxy/chatx/BackgroundMediaHydrator.js (434 lines, 19,481 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestBackgroundMediaHydrator.js))

- Class BackgroundMediaHydrator - Hydrates streaming binary /raw-file specs inside the MV3 Service Worker for MAIN-world and CDP staging.
  - static clearProjectsRootCache(bridge = null) - Clears the cached /status projects_root entry for a specific bridge client.
  - static hasRawSource(spec) - Returns true when spec declares a fetchable /raw-file route or workspace rel_path.
  - static isStrippedTextSpec(spec) - Returns true when a non-binary text spec lost inline content but carries rel_path or rawUrl.
  - static isSafeRelPath(relPath) - Returns true when relPath is a safe workspace-relative POSIX path without traversal.
  - static extractRelPath(spec) - Extracts a workspace-relative path from spec.rel_path, spec.relPath, or raw_url query params.
  - static resolveWorkspaceLocalPath(projectsRoot, relPath) - Joins a trusted projectsRoot with a validated relPath into an OS-appropriate localPath.
  - static stripNonSerializableFields(spec) - Clones a file spec while omitting File, Blob, Uint8Array, and ArrayBuffer fields for executeScript IPC.
  - static resolveBridge(opts = {}) - Resolves a pooled bridge client from opts.bridgeClient, opts.leaseBridge, or opts.socketPool.
  - static async resolveProjectsRoot(bridge, opts = {}) - Fetches and caches workspace projects_root from bridge.getStatus() with a bounded TTL.
  - static async hydrateSingleSpec(spec, bridge, opts = {}) - Hydrates one streaming binary or stripped text spec in the Service Worker into a stage spec.
  - static async prepareStageSpecs(fileSpecs = [], opts = {}) - Hydrates binary and stripped text specs for staging and returns slimSpecs for tab state seeding.
  - static async hydrateRetryTextSpecs(fileSpecs = [], opts = {}) - Re-hydrates fetchUrl and stripped disk-backed text specs into UTF-8 text for aborted-turn retries.

### chatx/lib/javascript/mxy/chatx/BinaryMediaSpecHydrator.js (431 lines, 16,970 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestBinaryMediaSpecHydrator.js))

- Summary: Streaming binary media file_spec hydrator, host-callable binder, and
- Class BinaryMediaSpecHydrator - Hydrates /raw-file binary specs into native File Blobs and paces new-tab ATTACHes.
  - static bindHostCallable(fn, receiver = globalThis) - Bind a host function (fetch, setTimeout, rAF, atob, clipboard) to its receiver.
  - static inferMediaMimeType(nameOrPath = "", explicitMime = "") - Return canonical MIME type for a binary media path or fallback mimeType.
  - static isBinaryMediaPath(pathOrName = "") - Return true when pathOrName ends with a supported binary media extension.
  - static isStreamingBinarySpec(spec = null) - Return true when spec represents an unhydrated streaming binary file_spec.
  - static normalizeRawFileRoute(relPathOrUrl = "") - Normalize a rel_path or raw_url into a canonical /raw-file?rel_path=... route.
  - static toLightweightDescriptor(spec = null) - Convert a binary file_spec into a slim IPC-safe descriptor without raw bytes.
  - static sanitizeSpecsForIpc(fileSpecs = []) - Strip Uint8Array, Blob, File, and base64 payloads from binary specs crossing IPC.
  - static bytesToBase64(uint8Bytes, env = globalThis) - Encode Uint8Array bytes to base64 in 3-byte-aligned chunks without mid-padding.
  - static base64ToBytes(b64Text = "", env = globalThis) - Decode a base64 string into a Uint8Array using a receiver-bound host atob.
  - static async readBinaryFetchResponse(resp) - Parse a fetch Response object into a binary bridge result payload.
  - static normalizeRawFetchResult(relPathOrUrl, res, opts = {}) - Normalize a direct or MV3-relayed binary /raw-file response into Uint8Array + base64.
  - static buildNativeFileAndBlob(uint8Bytes, fileName = "media.bin", mimeType = "", env = globalThis) - Construct native Blob and File instances for a binary media payload.
  - static async hydrateSingleSpec(spec, bridge, opts = {}) - Hydrate one streaming binary file_spec via bridge.fetchRawFile into File/Blob.
  - static async hydrateFileSpecs(fileSpecs = [], bridge = null, opts = {}) - Hydrate all streaming binary file_specs in fileSpecs while passing text specs through.
  - static enqueueTargetNewAttach(owner, asyncTaskFn, opts = {}) - Queue target='new' ATTACH tasks in FIFO order across SafeTabSpawner's anti-burst window.

### chatx/lib/javascript/mxy/chatx/BlockDispositionTracker.js (511 lines, 24,831 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestBlockDispositionTracker.js))

- Summary: Per-block Mode B disposition tracker, 1-click Skip toggle, pre-send warning
- Class BlockDispositionTracker - Manages Mode B block dispositions, Skip controls, pre-send gates, and receipts.
  - constructor(opts = {}) - Initialize per-chat disposition storage, byte cap, and watermark state.
  - static isReceiptLine(line = "") - Return true when line is a bracketed WMC-BLOCK-RECEIPTS trailer stamp.
  - static stripBlockReceipts(rawText = "") - Strip WMC-BLOCK-RECEIPTS lines outside fenced code blocks cleanly.
  - syncPathScope(nextScope) - Migrate /app -> /app/<id> dispositions or reload state on chat switch.
  - recordDisposition(blockOrId, status, meta = {}) - Record a canonical disposition status for a Mode B block or blockId.
  - getDisposition(blockOrId, inferCtx = null) - Resolve stored or live-inferred disposition metadata for blockOrId.
  - toggleSkip(blockOrId, meta = {}) - Toggle 1-click Skip state on blockOrId and restore prior status on unskip.
  - evaluatePreSend(turnsOrBlocks = [], opts = {}) - Evaluate settled turns or blocks for unhandled PENDING Mode B blocks.
  - showPreSendWarningModal(doc, verdict, callbacks = {}) - Render or replace the pre-send unhandled-block confirmation modal in doc.
  - renderBarControls(doc, block, hostEl, opts = {}) - Render disposition badge and 1-click Skip toggle button onto a Mode B bar.
  - formatReceiptLine(opts = {}) - Format a single-line <= 400B WMC-BLOCK-RECEIPTS summary string.
  - stampOutboundPrompt(promptText = "", opts = {}) - Stamp <= 400B WMC-BLOCK-RECEIPTS idempotently ahead of any WMC-KV tail.
- Public Functions:
  - optsHost(doc, explicitHost = null)

### chatx/lib/javascript/mxy/chatx/BridgeSocketPool.js (418 lines, 16,391 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestBridgeSocketPool.js))

- Summary: Southbound 3-socket heavy-route concurrency limiter and MV3 bridge lifecycle relay.
- Class BridgeSocketPool - Limits heavy hodo-serve routes to 3 concurrent requests in FIFO order.
  - constructor(opts = {}) - Initialize maxConcurrentHeavy cap, heavy-route set, and retry seams.
  - static normalizeRoute(route = "/") - Strip origin, query, hash, and trailing slash into a canonical '/route'.
  - static isRetryableRoute(route = "/") - Return true when route is eligible for transient watchdog fetch retry.
  - static isTransientError(errOrRes) - Return true when errOrRes is a retryable transient network failure.
  - isHeavyRoute(route = "/") - Return true when route belongs to the 3-socket heavy bridge route set.
  - getStatus() - Return active heavy count, FIFO queue length, and active route list.
  - async execute(reqOpts = {}) - Execute a JSON or binary bridge request with FIFO pool and backoff.
  - async relayBridgeMessage(msg = {}, formatErr = null, fetchFn = null, opts = {}) - Relay a GEMX_BRIDGE_REQUEST (JSON or binary) through the socket pool.
  - createPooledBridgeClient(opts = {}) - Create a HodoBridgeClient sharing this 3-socket heavy-route pool.
  - static async sendTabMessage(tabId, payload, chromeApi = globalThis.chrome, opts = {}) - Dispatch a 1-in-flight 4s timeout-guarded chrome.tabs.sendMessage call.
  - static async seedTabWithRetry(tabId, payload, opts = {}) - Send a seed payload to tabId with bounded retries and hung-tab short-circuit.
  - static bindLifecycleListeners({ chromeApi = globalThis.chrome, keepalivePortName = "wmc-gemx-sprint-keepalive", heartbeats = null, keepAwake = null, semaphore = null, leaseBridge = null, ipcGuard = null, } = {}) - Wire MV3 alarm wakeups, tab-close lease cleanup, and keepalive ports.

### chatx/lib/javascript/mxy/chatx/BusyStreamWaiter.js (517 lines, 20,406 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestBusyStreamWaiter.js))

- Class BusyStreamWaiter - Waits up to 180s for active streams and auto-ingests Mode B turns.
  - static isBusyPageState(pageState = "") - Returns true when pageState is an active Gemini stream or think state.
  - static extractBusyPageState(resOrErr = null) - Extracts a busy Gemini page state from a stage response or error string.
  - static isBusyStageResult(sendRes = null) - Returns true when a stage/send result failed due to an active stream.
  - static evaluatePollReadiness(poll = null, opts = {}) - Evaluates a stream-poll payload via WebTurnReadinessMonitor structural signals.
  - static isActiveBusyPoll(poll = null, opts = {}) - Returns true when a POLL_TURN_STREAM snapshot indicates active work.
  - static hasPreStageBusySignal(ctrl, opts = {}) - Returns true when turns or DOM show an active stream before staging.
  - static resolveWaitConfig(ctrl, opts = {}) - Resolves busy-wait timeout (default 600s) and poll interval settings.
  - static async pollAmbientStream(ctrl) - Polls GEMX_POLL_TURN_STREAM with an ambient zero-turn baseline.
  - static async interceptSettledBlocks(ctrl, outboundKind = "", opts = {}) - Refreshes DOM and intercepts newly settled Mode B or discovery blocks.
  - static async waitForActiveStreamToSettle(ctrl, opts = {}) - Waits up to 600s across structural DOM polls until the turn settles.
  - static async waitBeforeStage(ctrl, rawOpts = {}) - Holds pre-stage submission while busy and auto-ingests settled blocks.
  - static async retryWhileEditorBusy(ctrl, outboundRecord, initialRes = null) - Retries stage-and-send across 180s active polls and intercepts blocks.

### chatx/lib/javascript/mxy/chatx/CdkThinkingProbe.js (330 lines, 14,862 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestCdkThinkingProbe.js))

- Summary: Probes Gemini Luminous CDK More menus and Thinking steps side-panel overlays.
- Class CdkThinkingProbe - Probes Luminous CDK More menus, caches non-thinking turns, and awaits side-panel population.
  - static findMoreMenuButton(responseEl) - Locates the Luminous More-menu inner button inside responseEl before legacy fallbacks.
  - static resolveMenuOverlay(moreBtn, doc = globalThis.document) - Resolves the CDK menu overlay matching aria-controls or visible role=menu fallback.
  - static findThinkingMenuItem(overlayEl, doc = globalThis.document) - Finds visible menu items and the case-insensitive Show thinking item inside overlayEl.
  - static dismissMoreMenu(moreBtn, overlayEl = null, doc = globalThis.document) - Dismisses an open CDK More menu cleanly via Escape or aria-expanded toggle.
  - static hasNoThinkingMenu(responseEl, opts = {}) - Returns true when responseEl or turnKey is cached as lacking a thinking menu option.
  - static markNoThinkingMenu(responseEl, opts = {}) - Records responseEl and optional turnKey in memory as has_no_thinking_menu.
  - static clearNoThinkingMenu(responseEl, opts = {}) - Clears any in-memory has_no_thinking_menu marker for responseEl and optional turnKey.
  - static async openMoreMenuAndFindThinking(responseEl, doc = globalThis.document, opts = {}) - Opens More menu respecting aria-expanded, matches thinking item, and caches misses.
  - static async waitForThinkingSidePanel(doc = globalThis.document, opts = {}) - Polls until the right-hand Thinking steps side-panel mounts and populates content.

### chatx/lib/javascript/mxy/chatx/ChatAliasHelper.js (329 lines, 12,202 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestChatAliasHelper.js))

- Summary: Symbolic chat alias validation, Quick-Seed auto-bind storage, and tab resolution.
- Class ChatAliasHelper - Validates alias:<slug> targets, manages pending Seed binds, and resolves alias tabs.
  - static isAliasTarget(rawTarget = "") - Returns true when rawTarget uses the symbolic 'alias:<slug>' prefix.
  - static parseAliasTarget(rawTarget = "") - Extracts and validates the normalized lowercase slug from 'alias:<slug>', or null.
  - static validateAttachTarget(rawTarget = "new", validTargets = ["new", "current", "window"]) - Validates an [ATTACH] target ('new', 'current', 'window', or 'alias:<slug>').
  - static formatPrimaryButtonLabel(target = "new", shouldSend = false) - Formats the primary [ATTACH] button label for new, current, or alias:<slug> targets.
  - static async armPendingAliasBind(storage = globalThis.chrome?.storage?.local || null, { tabId = null, alias = "", presetId = "", ttlMs = ChatAliasHelper.DEFAULT_PENDING_TTL_MS, nowMs = Date.now(), } = {}) - Persists a short-TTL pending alias auto-bind entry for a newly spawned tabId.
  - static async consumePendingAliasBind(storage = globalThis.chrome?.storage?.local || null, { tabId = null, nowMs = Date.now(), peekOnly = false } = {}) - Reads and optionally removes a pending alias auto-bind entry for tabId.
  - static async maybeBindMountedTab({ tabId = null, url = "", chatScope = "", storage = globalThis.chrome?.storage?.local || null, bridgeClient = null, nowMs = Date.now(), } = {}) - Auto-binds a pending Seed alias via bridgeClient once tabId mounts /app/<chat_id>.
  - static resolveAliasTab(item = {}, openTabs = []) - Resolves an alias-targeted queue item against open Gemini tabs or returns a clear error.

### chatx/lib/javascript/mxy/chatx/CompactionDomRescuer.js (178 lines, 7,537 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestCompactionDomRescuer.js))

- Class CompactionDomRescuer - Harvests intact pre-compaction DOM turns and stages a clean-room ATTACH rescue tab.
  - static formatRescuePackName(opts = {}, chatId = "", shorthand = "", fallbackScope = "chat") - Formats a deterministic <= 16-char rescue pack filename from chat scope or shorthand.
  - static buildRescuePrompt(maxIntactTurn, compactedTurn, activePlan = null, evictedSummary = "") - Builds the clean-room compaction rescue handoff prompt for intact DOM turns.
  - static async harvestIntactDomPrefix(guard, maxIntactTurn, compactedTurn, domTurns, bridge, opts = {}) - Harvests intact DOM Turns 1..maxIntactTurn via GeminiChatHarvester or markdown fallback.
  - static async rescueAndHandoff(guard, opts = {}) - Orchestrates DOM prefix harvest, governance pack assembly, and new-tab ATTACH staging.

### chatx/lib/javascript/mxy/chatx/CompactionGuardController.js (690 lines, 37,970 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestCompactionGuardController.js))

- Class CompactionGuardController - Coordinates Two-Signal WMC-KV stamping, settled-turn KV-ACK verification, and 1-click DOM rescue.
  - constructor(opts = {}) - Initializes per-chat KV-possession ledgers, sticky storage/UI helper, and HUD/harvester bindings.
  - static getStyles() - Returns Shadow-DOM CSS rules for the KV Guard toggle, dual-metric KV rail tones, and rescue banner.
  - static extractExpectedChallengeFromPrompt(promptText = "", ledger = null) - Reconstructs pin-verified expectedChallenge metadata from the tail-anchored outbound prompt stamp.
  - isKvGuardEnabled() - Returns true when KV Guard outbound stamping and compaction verification are enabled.
  - async toggleKvGuardEnabled(explicitEnabled = undefined) - Toggles KV Guard between ON and PAUSED in 1 click (or sets explicit boolean when passed).
  - syncPathScope(nextScope = null) - Synchronizes active chat scope and migrates root /app pads onto newly promoted /app/{id} URLs.
  - nextFilePadId(targetLedger = null) - Returns the next unused monotonic F{n} file-pad identifier for read and probe pack callers.
  - ingestFileSpecs(fileSpecs = [], targetLedger = null) - Registers file_pad metadata or [WMC-FILE-PAD] trailers, rewriting duplicate F{n} IDs when fileName differs.
  - stampOutboundText(promptText = "", opts = {}) - Stamps an outbound user prompt idempotently with Turn-1/anchor_turn=k pad or WMC-KV challenge.
  - stampComposerDomSync(doc = this.doc, opts = {}) - Synchronously stamps Gemini's Quill composer DOM right before manual Enter, click, or replay send.
  - wrapRuntimeMessenger(rawMessenger) - Wraps an MV3 runtimeMessenger function synchronously to stamp automated stage, attach, and handoff prompts.
  - bindSprintController(sprintController) - Binds SprintController so PAUSED_COMPACTED halts stick and outbound/refresh hooks stay unified.
  - evaluateDomTurns(turns = [], explicitSprintCtrl = null) - Rehydrates ledger from DOM turns and enforces the Two-Signal Red Rule on settled responses.
  - applyDualKvBadge(bandEl, ledger = null) - Updates the GemX Top Rail KV badge with compact token count + band color when paused, or dual-metric KV state.
  - mountUi(shadowRoot, toastHost, beforeEl = null) - Mounts Shadow-DOM CSS, Top-Rail KV Guard switch, and crimson compaction rescue banner.
  - syncHudBanner(ledger = null) - Synchronizes visibility and evicted-anchor message on the crimson HUD compaction banner.
  - async rescueUncompactedDomAndHandoff(opts = {}) - Harvests intact browser DOM Turns 1..t-1 (quarantining Turn t) and stages a clean-room ATTACH tab.

### chatx/lib/javascript/mxy/chatx/ComposerDomStamper.js (466 lines, 18,036 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestComposerDomStamper.js))

- Class ComposerDomStamper - Preserves rich Quill list and paragraph DOM nodes during atomic staging and WMC-KV composer stamping.
  - static findComposerEditor(doc) - Locates the active Quill or contenteditable composer element inside doc.
  - static stripZeroWidthText(text = "") - Strips U+200B and U+FEFF zero-width characters from text while keeping spacing intact.
  - static cleanZeroWidthInDom(editor) - Removes U+200B and U+FEFF zero-width characters from non-UI text nodes inside editor.
  - static serializeEditorMarkdown(editor) - Serializes composer DOM to text while preserving bulleted and numbered list prefixes.
  - static removeTrailingKvNodes(editor) - Removes any existing trailing WMC-KV or WMC-KV-PAD paragraph blocks from editor.
  - static stripLeadingGearFromDom(editor, doc = null) - Strips leading bracketed gear or /{model} header from composer DOM.
  - static replaceStagedComposerDom(doc, promptText = "", opts = {}) - Atomically replaces composer DOM with clean paragraph and indented Quill list nodes.
  - static stampComposerDomSync(doc, opts = {}) - Stamps Gemini's composer DOM in place without flattening preceding list or paragraph elements.

### chatx/lib/javascript/mxy/chatx/ComposerEnterKeyGuard.js (419 lines, 15,611 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestComposerEnterKeyGuard.js))

- Summary: Capture-phase Quill Enter guard restoring bare-Enter newlines and Cmd/Ctrl+Enter sends.
- Class ComposerEnterKeyGuard - Intercepts bare Enter for blot-safe Quill newlines and Cmd/Ctrl+Enter for Send.
  - constructor(opts = {}) - Initializes composer Enter key guard with enabled defaulting to true.
  - static resolveEditorTarget(evt, doc = globalThis.document) - Resolves the enclosing .ql-editor element outside GemX HUD or modal nodes.
  - static classifyEditorEnterKey(evt) - Classifies a keydown event into newline, send, or passthrough.
  - static insertNewlineInEditor(editor, doc = globalThis.document, win = globalThis.window) - Dispatches synthetic Shift+Enter with pure Selection/DOM fallback if unchanged.
  - static clickSendButtonFallback(doc = globalThis.document) - Clicks Gemini's enabled Send button without triggering Stop or HUD buttons.
  - isAttachmentModalOpen() - Returns true when PromptAttachmentGuard's missing-file modal is open.
  - handleKeydown(evt) - Intercepts bare Enter for newline and Cmd/Ctrl+Enter for Send on .ql-editor.
  - bindAttachmentGuard(attachmentGuard = null) - Binds PromptAttachmentGuard and orders Cmd/Ctrl+Enter right after its capture hook.
  - install() - Attaches capture-phase keydown listeners onto window and document idempotently.
  - uninstall() - Detaches all capture-phase keydown listeners from window and document cleanly.

### chatx/lib/javascript/mxy/chatx/EmailCardMountAdapter.js (179 lines, 7,245 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestEmailCardMountAdapter.js))

- Summary: Adapter unifying Mode B EMAIL_READ and EMAIL_DRAFT detection, CSS, and HUD mounting.
- Class EmailCardMountAdapter - Encapsulates EMAIL_READ/EMAIL_DRAFT channel detection, labels, CSS, and HUD bar mounting.
  - constructor(opts = {}) - Initializes EmailReadCardController and human-gated EmailDraftCardController.
  - static getStyles() - Returns Shadow-DOM CSS rules for EMAIL_READ and EMAIL_DRAFT card surfaces.
  - static enrichCaptureMeta(scanState, baseMeta = {}) - Enriches GemxConfig.inspectCapturePayload metadata with EMAIL_READ/EMAIL_DRAFT fields.
  - static isEmailOnlyBlock(block = null) - Returns true when block contains only EMAIL_READ and/or EMAIL_DRAFT channels.
  - static formatChannelSummary(block = null) - Formats a compact Mode B bottom-bar summary string for email capture blocks.
  - syncPathScope(nextScope) - Synchronizes chat path scope onto the underlying EMAIL_READ controller.
  - mountStyles(shadowRoot, doc = globalThis.document) - Injects EMAIL_READ and EMAIL_DRAFT Shadow-DOM styles idempotently onto root.
  - decorateBlock(doc, block, bottomBar, opts = {}) - Mounts EMAIL_READ and/or human-gated EMAIL_DRAFT workbench panels under bottomBar.
  - async evaluateAutoEmailRead(turn, block, ctx = {}) - Auto-evaluates eligible EMAIL_READ blocks while unconditionally skipping EMAIL_DRAFT.

### chatx/lib/javascript/mxy/chatx/EmailDraftCardController.js (468 lines, 19,927 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestEmailDraftCardController.js))

- Summary: Human-gated editable Mode B [EMAIL_DRAFT] Shadow-DOM card controller.
- Class EmailDraftCardController - Coordinates strictly human-gated editable [EMAIL_DRAFT] cards via POST /email-draft.
  - constructor(opts = {}) - Initializes bridge, account cache, notification hook, and per-card state map.
  - shouldAutoEvaluateBlock(_turn, _block, _isLastTurn, _bridgeOnline, _compactedDetected) - Hardcoded false: Mode B [EMAIL_DRAFT] MUST NEVER auto-run under any mode.
  - static parseBlockEmailDraftInfo(block) - Parses Mode B [EMAIL_DRAFT] JSON blocks and rejects forbidden send/SMTP keys.
  - static getStyles() - Returns isolated Shadow-DOM CSS rules for editable [EMAIL_DRAFT] cards.
  - ensureCardState(block) - Creates or updates mutable editable card state for a Mode B [EMAIL_DRAFT] block.
  - updateDraftField(blockId, field, value) - Updates an editable field on blockId's draft state and marks userEdited.
  - async loadAccounts(force = false) - Hydrates redacted accounts from GET /email-accounts with setup hint fallback.
  - async stageDraft(block, opts = {}, onNotify = null) - Stages an edited draft via POST /email-draft strictly with humanConfirmed=true.
  - async copyDraftBody(blockOrId, onNotify = null) - Copies the current editable Markdown body to clipboard without staging.
  - renderWorkbenchPanel(doc, block, bottomBar, onRefresh = null) - Renders an isolated Shadow-DOM editable [EMAIL_DRAFT] card beneath bottomBar.

### chatx/lib/javascript/mxy/chatx/EmailReadCardController.js (366 lines, 14,342 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestEmailReadCardController.js))

- Summary: Mode B [EMAIL_READ] discovery card controller with >12 KB pack staging.
- Class EmailReadCardController - Coordinates Mode B [EMAIL_READ] discovery cards, /email-read calls, and pack staging.
  - constructor(opts = {}) - Initializes bridge, injector, storage, and chat-scoped pack tracking.
  - syncPathScope(nextScope) - Migrates /app evaluated IDs on chat promotion or reloads on chat switch.
  - hasAutoEvaluated(blockId) - Returns true when blockId has already been auto-evaluated in this chat.
  - markEvaluated(blockId) - Persists blockId as evaluated in bounded chat-scoped sessionStorage.
  - getStagedTurnSpecs(targetTurnNumber = null, opts = {}) - Returns uncommitted >12 KB email pack fileSpecs for targetTurnNumber.
  - markStagedTurnSpecsCommitted(targetTurnNumber = null) - Marks staged >12 KB email pack fileSpecs committed for targetTurnNumber.
  - static parseBlockEmailReadInfo(block) - Parses Mode B [EMAIL_READ] JSON directives into normalized request specs.
  - ensureCardState(block) - Creates or updates mutable UI card state for a Mode B [EMAIL_READ] block.
  - shouldAutoEvaluateBlock(turn, block, isLastTurn, bridgeOnline, compactedDetected) - Returns true when a settled last-turn [EMAIL_READ] block should auto-run.
  - async runEmailRead(block, opts = {}, onNotify = null) - Executes POST /email-read and stages inline or >12 KB pack output.
  - async evaluateAutoRead(block, opts = {}, onNotify = null) - Evaluates an eligible [EMAIL_READ] discovery block automatically once.
  - renderWorkbenchPanel(doc, block, bottomBar, onRefresh = null) - Renders a compact data-gemx-injected=1 [EMAIL_READ] card under bottomBar.

### chatx/lib/javascript/mxy/chatx/ExecCardController.js (293 lines, 12,340 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestExecCardController.js))

- Summary: Queue-only Mode B [EXEC] workbench card controller for GemX.
- Class ExecCardController - Coordinates strictly queue-only Mode B [EXEC] workbench cards via POST /exec-queue.
  - constructor(opts = {}) - Initializes bridge, runtime messenger, notification callback, and per-card state map.
  - shouldAutoEvaluateBlock(_turn, _block, _isLastTurn, _bridgeOnline, _compactedDetected) - Hardcoded false: Mode B [EXEC] blocks MUST NEVER auto-execute under any mode.
  - static parseBlockExecInfo(block) - Parses fence-safe [EXEC] ... [/EXEC] envelopes from a capture block into command specs.
  - ensureCardState(block) - Creates or updates mutable UI card state for a rendered Mode B [EXEC] block.
  - setDraftCommand(blockId, nextCmd) - Updates the user-edited command string on blockId's card state.
  - setAutoSend(blockId, autoSend) - Updates the Auto-send after host approval checkbox flag on blockId's card state.
  - async enqueueInteractiveExec(block, opts = {}, onNotify = this.onNotify) - Enqueues a human-clicked [EXEC] block in gemclaw-serve with repeat-click deduplication.
  - async runInteractiveExec(block, opts = {}, onNotify = this.onNotify) - Backward-compatible queue-only alias delegating strictly to enqueueInteractiveExec.
  - renderWorkbenchPanel(doc, block, bottomBar, onRefresh = null) - Renders a compact queue-only [EXEC] workbench panel beneath bottomBar.

### chatx/lib/javascript/mxy/chatx/ExtensionReloader.js (381 lines, 15,216 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestExtensionReloader.js))

- Class ExtensionReloader - Verifies zero active Gemini streams before MV3 chrome.runtime.reload().
  - static isBusyPageState(pageState = "") - Returns true when pageState represents an active Gemini stream or upload.
  - static inspectSemaphoreBusyTabs(semaphore = null) - Collects sorted active streaming tab IDs from CrossTabStreamSemaphore.
  - static inspectQuotaMonitorBusyTabs(quotaMonitor = null) - Collects sorted active streaming tab IDs from QuotaMonitorService.
  - static async probeGeminiTabInMainWorld(tabId, chromeApi = globalThis.chrome) - Probes a single Gemini tab's MAIN-world pageState and stopVisible state.
  - static async inspectLiveGeminiTabs(chromeApi = globalThis.chrome, opts = {}) - Queries open Gemini tabs and inspects each tab's live stream state.
  - static async evaluateIdleReloadReadiness(opts = {}) - Evaluates cross-tab semaphore, quota monitor, and live tab idle readiness.
  - static formatReloadNotice(result = {}) - Formats an operator-facing HUD notice for idle reload or busy refusal.
  - static async reloadIfIdle(opts = {}) - Verifies zero active Gemini streams, ACKs caller, and reloads extension.
  - static handleBackgroundMessage(msg, sender, sendResponse, ctx = {}) - Handles reload, close-tab, and sidebar-rename messages in the MV3 background loop.
  - static async requestIdleReload(opts = {}) - Sends GEMX_RELOAD_EXTENSION_IF_IDLE from HUD and surfaces toast notice.
  - static createReloadButton(doc, opts = {}) - Creates a 1-click Reload ChelaX HUD button bound to requestIdleReload.

### chatx/lib/javascript/mxy/chatx/FailedTurnRecoveryTracker.js (748 lines, 40,158 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestFailedTurnRecoveryTracker.js))

- Summary: Tracks live streaming turns in memory and sessionStorage so pre-code prose and
- Class FailedTurnRecoveryTracker - Snapshots streaming turns, classifies aborted/cut-off responses, and builds retry drafts.
  - static get DEFAULT_RETRY_TEMPLATE() - Returns canonical retry_aborted_with_draft template from catalog.
  - constructor(opts = {}) - Initializes snapshot store, refusal-strike ledger, pathScope, and retry bindings.
  - syncPathScope(nextScope) - Migrates /app -> /app/<id> turn snapshots and refusal strikes or reloads on chat switch.
  - recordStagedFileSpecs(turnNumber, fileSpecs = [], opts = {}) - Persists staged fileSpecs for turnNumber so uncommitted packs survive stream aborts.
  - markStagedSpecsCommitted(turnNumber) - Marks staged fileSpecs for turnNumber (and prior turns) committed once settled cleanly.
  - getUncommittedSpecsForTurn(turnNumber) - Returns persisted uncommitted staged fileSpecs for turnNumber, or [].
  - static filterUncommittedSpecs(candidateSpecs = [], turns = [], abortedTurnNumber = null, extraCommitted = null) - Deduplicates candidateSpecs and strips files committed on prior turns.
  - static extractPreCodeProse(fullVisibleText = "") - Extracts bounded pre-code prose generated prior to the first Mode B fence or tag.
  - static extractOutsidePreProse(turn) - Returns visible turn text outside rendered pre capture blocks to avoid nested-fence false positives.
  - recordTurnObservation(turn) - Records live pre-code prose, staged packs, and thought headings without post-wipe loss.
  - getSnapshotForTurn(turnNumber) - Retrieves the persisted stream observation snapshot for turnNumber, or null if absent.
  - static hasCompleteModeBFence(turn) - Returns true when a settled turn has a complete closed Mode B fence.
  - classifyTurnFailure(turn, chatUsesTelemetry = false) - Classifies settled turn failure unless a complete Mode B fence closed.
  - static buildRetryDraft(opts = {}) - Builds a continuation prompt reusing preserved pre-wipe prose or Neon MED refusal recovery.
  - static resolveTurnRecoverySpec(turn, { tracker = null, sprintController = null, readController = null, probeController = null, injector = null, ledger = null, turns = null, ...restOpts } = {}) - Resolves retry draft, uncommitted specs, gear, refusal-strike routing, and host bindings.
  - static async dispatchAbortedTurnRetry(turn, opts = {}) - Dispatches or stages aborted-turn retry unless Mode B fence closed or refusal retries exhausted.
  - static formatFailureCopyText(turn, spec = null) - Formats the full aborted-turn error text for 1-click clipboard copy.
  - static renderRecoveryBanner(doc, turn, host, opts = {}) - Renders in-page recovery banner unless a complete Mode B fence closed.

### chatx/lib/javascript/mxy/chatx/FailureLogDeduplicator.js (330 lines, 15,640 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestFailureLogDeduplicator.js))

- Summary: Deterministic SHA-12 failure-log deduplicator across composer staging, uploads, and KvCacheLedger.
- Class FailureLogDeduplicator - Computes 12-hex SHA-256 failure-log digests and deduplicates attachments per chat scope.
  - constructor(opts = {}) - Initializes optional chat-scoped composer staging state on a deduplicator instance.
  - static normalizeLogText(rawText = "") - Normalizes UTF-8 BOM and CRLF/CR line endings to LF for deterministic SHA-12 hashing.
  - static computeLogSha12(rawText = "") - Computes a synchronous 12-character lowercase hex SHA-256 digest over LF-normalized log text.
  - static isFailureLogRecord(entry = null) - Returns true when an upload, composer, or KV ledger entry represents a failure log attachment.
  - static recordComposerStagedSpecs(targetStore, fileSpecs = [], scopePath = "/app") - Records staged composer fileSpecs with SHA-12 digests on targetStore for scopePath.
  - static clearComposerStagedSpecs(targetStore, scopePath = null) - Clears unsent composer staging records on targetStore when scope changes or resets.
  - static inspectComposerDomChips(doc = null) - Extracts visible attachment chip labels from Gemini's composer input container when mounted.
  - static findMatchInComposer(sha12, { composerSpecs = null, injector = null, scopePath = null, doc = null } = {}) - Searches active composer staging records (and optional live DOM chip tray) for sha12.
  - static findMatchInUploadRegistry(sha12, uploadedRegistry = null) - Searches same-chat PromptAttachmentInjector uploadEvents for a matching sha256_12 digest.
  - static findMatchInKvLedger(sha12, { kvLedger = null, turns = null, workspaceFiles = [], uploadedRegistry = null } = {}) - Searches non-compacted KvCacheLedger files and conversation turn chips for sha12.
  - static findExistingLogAttachment(rawLogText = "", sources = {}) - Resolves whether rawLogText is already staged in composer or attached in the active chat.
  - static resolveFailureLogSpec({ rawLogText = "", preferredName = "last_test_output.txt", mimeType = "text/plain", sources = {}, } = {}) - Builds a deduplicated failure-log spec returning empty fileSpecs when already attached in chat.
- Public Functions:
  - rotr32(x, n)
  - extractEntrySha12(entry)
  - extractEntryFileName(entry)

### chatx/lib/javascript/mxy/chatx/FormCaptureController.js (379 lines, 17,800 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestFormCaptureController.js))

- Summary: Gemini-side controller for Capture Page modal, portal linking, and [FORM] cards.
- Class FormCaptureController - Coordinates Capture Page triggers and in-page [FORM] Mode B cards on Gemini tabs.
  - constructor(opts = {}) - Initializes FormCaptureController with runtime messaging, bridge, and HUD callbacks.
  - static parseFormDirectiveJson(rawJsonText = "") - Parses and validates one [FORM] JSON payload into a normalized form descriptor.
  - static extractFormPayloads(block = {}) - Extracts parsed [FORM] payload(s) from a Mode B capture block descriptor.
  - async loadCapturePromptText() - Resolves the portal_form_capture template from PromptCatalog or bridge with schema fallback.
  - async listPortalTabs() - Queries the background router for open external portal tabs and caches them.
  - async capturePortalTab(portalTabId, opts = {}) - Scrapes portalTabId via background router, links it to this chat, and stages composer.
  - async pushFormToPortal(portalTabId, form, opts = {}) - Pushes a validated [FORM] directive to the Shadow-DOM Form Assist overlay on portalTabId.
  - async openCaptureModal(doc = this.doc) - Opens an in-page Capture Page modal allowing portal tab selection and PNG toggle.
  - renderFormCard(doc, block, anchorEl, onStateChange = null) - Renders an in-page [FORM] Mode B card below bottomBar without routing to disk /ingest.

### chatx/lib/javascript/mxy/chatx/GeminiChatHarvester.js (623 lines, 41,907 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestGeminiChatHarvester.js))

- Class GeminiChatHarvester - Harvests full Gemini chats across virtual scroll and observes live/aborted turns.
  - constructor(opts = {}) - Initialize harvester bindings, WorkerTimer sleep, turn cache, and live index tracker.
  - setArchiveEnabled(enabled) - Enables or pauses passive live and aborted turn archiving.
  - cancelHarvest() - Signals an in-flight harvestFullChat traversal or /archive-chat save to abort immediately.
  - static extractChatId(urlOrPath = "") - Extracts the lowercase Gemini chat_id from a URL or pathname, or null on /app root.
  - static extractCustomChatTitle(doc = globalThis.document, chatId = "") - Extracts a user-defined sidebar conversation title for chatId before falling back to doc.title.
  - resolveAccountIdentity() - Resolves verified Google account identity metadata for archive scoping.
  - static findConversationScroller(doc = globalThis.document, win = globalThis.window) - Locates the scrollable conversation container strictly by walking turn ancestors upward.
  - static serializePromptMarkdown(userEl) - Serializes a user-query element to Markdown without clipping leading characters or list markers.
  - static serializeResponseMarkdown(responseEl, opts = {}) - Serializes a model-response element to Markdown stripping GemX chrome, chips, and dunder corruption.
  - async extractThinkingPayload(responseEl, opts = {}) - Extracts thinking Markdown and duration across broad Gemini thought containers and toggles.
  - async harvestFullChat(opts = {}) - Walk or incrementally tail-scrape chat (with optional deep side-panel thoughts) and save via /archive-chat.
  - async archiveSingleTurn(turnNumber, opts = {}) - Archives a single mounted conversation turn by monotonic turnNumber for 1-click missing-turn repair.
  - async observeLiveDom(opts = {}) - Passively archives newly settled live turns with monotonic indices and pre-collapse thought capture.

### chatx/lib/javascript/mxy/chatx/GeminiHarvestTurnCache.js (723 lines, 37,511 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestGeminiHarvestTurnCache.js))

- Summary: In-memory per-chat settled turn cache and prepend-spinner filter.
- Class GeminiHarvestTurnCache - Caches settled immutable turns 1..N-1 per chatId and filters spinners.
  - constructor(opts = {}) - Initialize per-chat turn cache storage and bounded LRU capacity.
  - static normalizeChatId(chatId = "") - Normalize a Gemini chatId slug to lowercase trimmed form.
  - static buildContentTurnKey(promptText = "", responseText = "", occurrence = 1) - Build a deterministic content-hash turn key when server IDs are absent.
  - static disambiguateContentKeys(rawKeys = [], priorCounts = null) - Disambiguate duplicate content-hash keys across an ordered key sequence.
  - static resolveViewportTurnKeys(rawKeys = [], walkState = null) - Align visible viewport base keys against walk history across remounts.
  - static cloneTurnRecord(turn) - Return a defensive deep clone of a harvested turn payload.
  - static hasTopLevelPrependSpinner(scroller) - Return true only for top-level conversation-prepend load spinners.
  - static measureTopTurnState(doc) - Measure top-level mounted turn count and leading turn signature.
  - static dispatchScrollEvent(scroller, win = globalThis.window) - Dispatch a synthetic scroll event on scroller safely.
  - static async scrollToTopUntilStable(scroller, opts = {}) - Scroll scroller to Turn 1 awaiting top-level prepend stability.
  - memoizeMountedTurn(userEl, responseEl, opts = {}) - Memoize serialized turn fields and content keys in WeakMaps by DOM node.
  - hasChat(chatId) - Return true when chatId currently holds a cached harvest entry.
  - getChatState(chatId) - Return cloned cached prefix state for chatId, or null on miss.
  - getPrefixTurns(chatId) - Return cloned settled immutable prefix turns 1..N-1 for chatId.
  - storeHarvest(chatId, entries = [], opts = {}) - Cache contiguous settled immutable turns 1..N-1 for chatId.
  - clear(chatId = null) - Clear cached harvest state for one chatId or all cached chats.
  - async prepareIncrementalWalk(chatId, opts = {}) - Seed cached prefix 1..N-1 and seek minimally to the tail boundary.

### chatx/lib/javascript/mxy/chatx/GemxConfig.js (722 lines, 45,451 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestGemxConfig.js) | Frozen Monolith: 0 net growth (ratchet <= 840L))

- Class GemxConfig - Central configuration, protocol constants, and pure capture/telemetry parsers for gemx.
  - static get VERSION() - Returns the runtime Chrome manifest version when available, else FALLBACK_VERSION.
  - static isCodeLikeFilename(filename = "") - Returns true when filename represents code, structured config, or a multi-file bundle/pack.
  - static isTestableWorkspacePath(relPath = "") - Returns true when relPath targets code or build/manifest files covered by unit or static tests.
  - static utf8ByteLength(text = "") - Computes exact UTF-8 byte length of text in browser and Node environments.
  - static estimateTokensForBytes(byteCount, filename = "") - Estimates token count from byteCount using code vs prose byte-per-token divisors.
  - static estimateTokensForText(text = "", isCode = false) - Estimates token count directly for a UTF-8 string using code vs prose divisors.
  - static syncVersion1132() - Synchronize v1.13.49 fallback version lock and Mode B/QUOTA constants.
  - static classifyContextBand(retainedTokens, isCompacted = false, turnCount = 0) - Classifies retained context tokens and turn counts into GREEN, YELLOW, or RED operating bands.
  - static computeAdaptiveContextGates(seedTokens = 0) - Computes Adaptive Soft Gate clamp(seedTokens + 300k, 680k, 740k) and 780k Hard Compaction Wall.
  - static formatCompactTokens(tokens) - Formats a raw token count into compact k or M display notation.
  - static parsePromptGearTag(promptText = "") - Extracts leading bracketed or /{model} {level} gear tag, else NONE.
  - static stripLeadingGearTag(promptText = "") - Strips leading bracketed or column-0 /[provider] <model> [level] header.
  - static normalizeAutoAttachMode(rawMode = "") - Normalizes an auto-attach mode string to off, stage, or send.
  - static parseReadPaths(rawReadText = "") - Parses a [READ] block or single-line spec into deduplicated paths while preserving #Symbol slices.
  - static parseAttachDirectiveJson(rawJsonText = "") - Validates and normalizes a Mode B [ATTACH] JSON directive payload.
  - static parseTelemetryFooter(turnText = "", opts = {}) - Parses the non-code Context Telemetry footer and top-of-turn compaction alert banner.
  - static inspectCapturePayload(rawBlockText = "") - Inspects a Mode B capture block for channels, FILE/PATCH/APPEND/MEM/RFQ/EXEC/FORM/EMAIL tags, PART=k/N, and closure.
  - static shouldRunTestsForCapture(captureMeta = {}) - Returns true when captureMeta contains complete, non-partial testable FILE or PATCH writes.
  - static hasUnclosedCodeFence(rawMarkdownText = "") - Returns true if rawMarkdownText leaves an outer 3-to-6 backtick code fence unclosed.
  - static fnv1aHex(str = "") - Computes a deterministic 8-hex-character 32-bit FNV-1a hash of str.

### chatx/lib/javascript/mxy/chatx/GemxHudView.js (2924 lines, 168,877 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestGemxHudView.js) | Frozen Monolith: 0 net growth (ratchet <= 3115L))

- Summary: Isolated Shadow-DOM HUD controller for gemx (v1.12.2) inside gemini.google.com:
- Class GemxHudView - Coordinates Shadow-DOM HUD rail, drawers, override toasts, and in-page Mode B cards.
  - constructor(opts = {}) - Initialize HUD controllers, sub-renderers, KV ledger, and storage.
  - static computeScrollTargetTurnIndex(turns, currentIdx, direction, promptScrolledAboveTop = false) - Computes the target 0-indexed turn index for prev or next prompt navigation.
  - static computeReplyTargetTurnIndex(turns, currentIdx, replyBelowReadingLine = true) - Computes the target 0-indexed turn index for replyTop navigation.
  - async loadPersistentSettings() - Load persisted autoAttach, Emacs quarantine, and YOLO settings.
  - async setAutoAttachMode(nextMode) - Update and persist autoAttachMode in chrome.storage.local.
  - async setAutoOpenQuarantineInEmacs(enabled) - Update and persist interactive autoOpenQuarantineInEmacs setting.
  - mount() - Mounts the isolated Shadow-DOM HUD rail at top:50px right:16px, toasts, and inspector drawer.
  - showQuotaOverrideToast({ gear = "HIGH", statusCode = "", quotaDowngraded = null, pageState = "", activeSummary = "", logMsg = "", onSendAnyway = null, onStripGearAndSend = null, } = {}) - Surfaces picker or quota override toast for gear locks and downgrades.
  - showStreamQueueToast({ activeTabIds = [], onSendNow = null } = {}) - Displays the cross-tab active-stream queue banner with a 1-click Send Now override button.
  - hideStreamQueueToast() - Hides the cross-tab active-stream queue banner and clears pending override callbacks.
  - hideQuotaOverrideToast() - Hides any visible quota/picker override toast and clears pending override callbacks.
  - async triggerQuotaSendAnyway() - Executes the 1-click Send Anyway override handler on the active picker/quota toast.
  - async triggerQuotaStripAndSend() - Executes the 1-click Strip Gear & Send override handler on the active picker/quota toast.
  - async triggerBugTriage() - Stages a Track B scientific bug-triage prompt (and failed test log if present) in composer.
  - dismissTestFailureToast(opts = {}) - Auto-dismiss the failed-test toast and optionally ack on server.
  - async acknowledgeTestRun(meta = this.pendingFailedTestMeta) - Acknowledge a failed test run locally and via POST /ack-test-run.
  - async triggerUiSnapshot(reason = "manual_snap_ui") - Captures a sanitized <= 16 KB UI skeleton snapshot and saves it via POST /ui-snapshot (Alt+Shift+D).
  - async triggerReportIssue(note = "") - Records a sanitized black-box diagnostic issue bundle via POST /report-issue (Alt+Shift+B).
  - async onSprintHeartbeatTick(msg = {}) - Forwards MV3 background heartbeat wake ticks into SprintRuntimeCoordinator or SprintController.
  - notifyManualUserSend(promptText = "") - Promotes a GemX-staged sprint prompt on native Submit or pauses Auto-Sprint on manual send.
  - async seedSprintState(seedState = {}) - Seeds a fresh tab with either a multi-batch SPRINT plan or a Stage-0 discovery seed.
  - toggleCollapsed() - Collapses or expands the top-right GemX HUD rail.
  - showNotice(message, isError = false, actionSpec = null) - Displays an informational or error toast banner under the GemX HUD rail.
  - mountSeedControls(seedRenderer = null) - Mounts 3-Tier Quick-Seed button, phase hooks, and SprintRuntimeCoordinator ergonomics.
  - stopInFlightPhasePolling() - Stops the fast 400ms in-flight GET /status phase poller when mutations finish.
  - toggleDrawer(mode) - Opens, switches, or closes the GemX inspector drawer (seed, sprint, toc, or kv).
  - scrollToChatTop() - Scrolls the active Gemini conversation container to the very top (0px).
  - syncActiveTurnFromScroll() - Synchronizes activeTurnIndex and the T<k>/<N> HUD rail badge with viewport scroll position.
  - navigateTurn(direction) - Navigates to top, prev prompt, next prompt, or replyTop at 72px offset.
  - static formatTimingsSummary(timingsMs = null, clientRttMs = null) - Formats a compact human-readable phase timing breakdown from POST /ingest timings_ms.
  - async pollBridgeStatus(refreshFiles = false) - Poll GET /status on gemclaw-serve for ops, quota, and test runs.
  - refreshFromDom() - Re-inspects the conversation DOM, syncs SPA scopes, hides stale override toasts, and updates HUD/cards.
  - renderDrawer() - Renders the currently open GemX drawer (seed, sprint, toc, or kv).

### chatx/lib/javascript/mxy/chatx/GemxRouteGate.js (127 lines, 5,654 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestGemxRouteGate.js))

- Summary: Route gate excluding non-chat Gemini pages from HUD chrome and polling.
- Class GemxRouteGate - Gates GemX bootstrap to chat routes and runs passive 1-shot /usage snapshots.
  - static extractPathname(urlOrPath = "") - Normalizes a full URL or path string into a clean pathname.
  - static isChatRoute(urlOrPath = "") - Returns true only for Gemini chat routes (/app or /u/{N}/app).
  - static isUsageRoute(urlOrPath = "") - Returns true for Gemini usage quota routes (/usage or /u/{N}/usage).
  - static parseUsageDocument(doc, opts = {}) - Parses live usage DOM via GeminiUsageScraper with HTML fallback.
  - static async runPassiveUsageSnapshot(opts = {}) - Runs a bounded 1-shot passive /usage DOM parse and reports to background.
  - static async handleNonChatRoute(opts = {}) - Handles non-chat Gemini routes without mounting HUD chrome or polling.

### chatx/lib/javascript/mxy/chatx/HarvestSettlementThinkingHelper.js (432 lines, 21,912 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestHarvestSettlementThinkingHelper.js))

- Class HarvestSettlementThinkingHelper - Extracts and restores collapsed/inline Gemini thinking blocks on settled turns.
  - static filterTopLevel(elements = []) - Filters an element collection to outermost non-nested elements.
  - static parseThoughtDurationSec(raw = "") - Parses a thinking duration header label into decimal seconds or null.
  - static findInlineThoughtToggle(responseEl) - Locates the inline thinking expand/collapse toggle button inside responseEl.
  - static extractThoughtTextAndHeadings(responseEl, opts = {}) - Extracts thinking markdown body, duration, and bold step headings from responseEl.
  - static findThinkingSidePanel(doc = globalThis.document) - Locates an open Gemini Show-Thinking side-panel container outside GemX and turn nodes.
  - static extractSidePanelThoughts(panelEl, opts = {}) - Extracts thinking markdown, duration, and bold step headings from an open Show-Thinking side-panel.
  - static closeThinkingSidePanel(panelEl, doc = globalThis.document) - Closes an open Show-Thinking side-panel via its close button or an Escape keydown fallback.
  - static shouldCaptureOnSettlement(turn, prevSnap = null, opts = {}) - Returns true when a settled live turn should run automatic collapsed-thought capture.
  - static async captureThinkingPayload(responseEl, opts = {}) - Expands collapsed, inline, or side-panel thinking blocks if requested and restores toggle state.
  - static async captureForSettledTurn(turn, opts = {}) - Automatically captures collapsed/inline thinking when a live turn settles and merges prior snapshots.

### chatx/lib/javascript/mxy/chatx/HarvestSinglePass.js (358 lines, 18,438 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestHarvestSinglePass.js))

- Summary: Executes unified 1-pass 1.2s/turn manual Harvest with thought-skip and sidebar-rename sync.
- Class HarvestSinglePass - Orchestrates single-pass top-to-bottom Harvest walks, pacing, and sidebar title sync.
  - static resolveTurnPaceMs(harvester, opts = {}) - Resolves per-turn pacing in ms (default 1200ms on single-pass/thought harvest).
  - static isThinkingAlreadyCapturedOrExpanded(respEl, existingThought = null) - Returns skip=true when thinking text is already captured or already expanded in respEl.
  - static resolveTitleSync(harvester, chatId, opts = {}) - Resolves effective title and force_title flag, detecting live sidebar renames for chatId.
  - static recordSyncedTitle(harvester, chatId, title = "") - Records the last synced title for chatId so subsequent sidebar renames trigger force_title.
  - static async syncSidebarRename(harvester, opts = {}) - Pushes a lightweight /archive-chat title sync when the sidebar title changed for chatId.
  - static async collectVisibleTurns(harvester, collectedMap, settledKeys, walkOpts = {}) - Collects visible mounted turns in one top-to-bottom pass with 1.2s pacing and thought-skip.
  - static async run(harvester, opts = {}) - Runs unified 1-pass top-to-bottom Harvest and persists via 90s-timeout /archive-chat.

### chatx/lib/javascript/mxy/chatx/HodoBridgeClient.js (745 lines, 41,430 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestHodoBridgeClient.js))

- Summary: Localhost HTTP companion client (127.0.0.1:8766) for sync_todos.py --serve.
- Class HodoBridgeClient - Client for all hodo-serve HTTP routes including /sprint-ledger, /report-issue, /ingest, and /probe.
  - constructor(opts = {}) - Bind base URL, client ID, fetch/relay/sleep seams, and session context.
  - setSessionContext(ctx = {}) - Updates default session_id, tab_id, and chat_scope provenance attached to bridge mutations.
  - static parseBundleManifestEntries(bundleContent = "") - Parse # METACLAW manifest rows into {rel_path, lines, bytes, sha256_12}.
  - static parseBundleManifestHashes(bundleContent = "") - Builds a {rel_path: sha256_12} lookup map from a # METACLAW bundle or pack header.
  - static formatRuntimeError(err) - Normalizes Chrome extension relay and Illegal invocation errors safely.
  - static async performHttpRequest({ baseUrl = GemxConfig.BRIDGE.DEFAULT_URL, method = "GET", route = "/ping", body = null, timeoutMs = GemxConfig.BRIDGE.REQUEST_TIMEOUT_MS, clientId = GemxConfig.BRIDGE.CLIENT_ID, fetchFn = globalThis.fetch, responseType = "json", sleepFn = null, retryDelaysMs = null, }) - Execute a JSON or binary HTTP request with 3-attempt transient retry.
  - async ping() - Pings GET /ping to verify hodo-serve liveness and version.
  - async getCapabilities(opts = {}) - Queries GET /capabilities for host OS sandbox and optional sibling repo status.
  - async getStatus(opts = {}) - Queries GET /status and caches lastStatusData (including active_operation and scoped receipts).
  - async listWorkspaceFiles() - Fetches curated workspace bundles, inventories, docs, specs, issues, and packs via GET /workspace-files.
  - async getPrompts() - Loads canonical config/prompts/*.md templates via GET /prompts.
  - async getPromptRegistry(opts = {}) - Loads root/project AGENTS.md briefings and runtime profiles via GET /prompt-registry.
  - async getPresets(opts = {}) - Lists 3-tier project and workflow Quick-Seed presets via GET /presets.
  - async seedPreset(opts = {}) - Resolves and packs a 3-tier Quick-Seed preset via POST /seed-preset.
  - async getLastTestOutput(opts = {}) - Retrieves the latest chat-scoped unit-test run metadata and output log via GET /test-output.
  - async ackTestRun(opts = {}) - Marks last_test_run.json acknowledged in-place via POST /ack-test-run.
  - async saveUiSnapshot(snapshot, opts = {}) - Persists a sanitized <= 16 KB DOM skeleton snapshot via POST /ui-snapshot.
  - async reportIssue(opts = {}) - Records a black-box diagnostic issue bundle + LATEST_ISSUE.txt via POST /report-issue.
  - async sprintLedger(opts = {}) - Queries or mutates headless SprintStateLedger state via POST /sprint-ledger.
  - async sessionSync(opts = {}) - Sync session Read/Write sets, compaction flags, and leases via bridge.
  - async releaseLeases(opts = {}) - Releases completed file leases or reaps all session leases via POST /release-leases.
  - async readWorkspaceFile(relPath, opts = {}) - Reads a single workspace-relative UTF-8 file via POST /read-file.
  - async readFiles(opts = {}, extraOpts = {}) - Read 1..12 safe workspace files or a [READ] block via POST /read-files.
  - async reconcileSprint(opts = {}) - Reconciles sprint expected_files, disk hashes, and SprintStateLedger state via POST /reconcile-sprint.
  - async claimSprintLaunch(launchId = null, opts = {}) - Atomically claims a pending CLI --sprint launch item via POST /claim-sprint-launch.
  - async completeSprint(payload = {}, opts = {}) - Persists post-sprint manual actions to tasks/data/LAST_SPRINT_ACTIONS.md via POST /complete-sprint.
  - async packFiles(opts = {}) - Packs or disambiguates workspace files and @bundle/@issue shorthands via POST /pack.
  - async fetchRawFile(relPathOrUrl, opts = {}) - Streams a workspace binary media file via GET /raw-file across direct fetch or MV3 relay.
  - async batchPreflight(opts = {}) - Queries sub-40ms OO headroom, PATCH/FILE mode, and impacted tests via POST /batch-preflight.
  - async archiveChat(payload = {}, opts = {}) - Archives a multi-turn Gemini conversation and thinking traces into mxy.qs via POST /archive-chat.
  - async archiveTurn(payload = {}, opts = {}) - Archives a single settled or pre-wipe aborted Gemini turn into mxy.qs via POST /archive-turn.
  - async countTokens(payloadOrText = "", opts = {}) - Counts Gemini tokens via POST /count-tokens using pure-Rust GeminiTokenCounter.
  - async ingestCapture(rawText, opts = {}) - Applies Mode B capture via POST /ingest with quarantine/turn options.
  - async applyQuarantine(opts = {}) - Promotes repaired quarantine shard files via POST /apply-quarantine.
  - async openInEmacs(opts = {}) - Opens a workspace-contained file or quarantine ERRORS.txt via POST /open-in-emacs.
  - async runTests(opts = {}) - Execute jailed unit tests and static verifiers via POST /run-tests.
  - async runProbe(rawText, opts = {}) - Executes or validates a [PROBE] diagnostic block via POST /probe.
  - async composerQueue(opts = {}) - Enqueues, claims, lists, peeks, or acknowledges outbound items via POST /composer-queue.
  - async execQueue(opts = {}) - Enqueues, lists, peeks, runs, sends, skips, or kills human-only items via POST /exec-queue.
  - async emailRequest(method = "POST", route = "/email-read", payload = null, timeoutMs = 30000) - Send a provenance-tagged request to an /email-* bridge route.

### chatx/lib/javascript/mxy/chatx/HudActionsMenuController.js (560 lines, 24,837 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestHudActionsMenuController.js))

- Class HudActionsMenuController - Manages the ultra-compact GemX Top-Rail Actions dropdown menu and its 6 grouped items.
  - constructor(opts = {}) - Initializes DOM handles, item callbacks, and listener state for Actions menu.
  - static getStyles() - Returns Shadow-DOM CSS rules for the Actions button and dropdown menu list.
  - isOpen() - Returns true when the Actions dropdown menu is currently expanded.
  - open(opts = {}) - Opens the Actions dropdown menu and focuses the first enabled menu item when requested.
  - close(opts = {}) - Closes the Actions dropdown menu and optionally returns focus to #gxBtnActions.
  - toggle(opts = {}) - Toggles the Actions dropdown menu between open and closed states.
  - mount(railEl, opts = {}) - Mounts #gxBtnActions and #gxActionsMenu onto railEl and adopts rail buttons.
  - adoptItem(key, node) - Replaces an Actions menu slot in place with a dynamically mounted Seed or Harvest button.
  - static installOnHud(hud) - Mounts the Actions menu, prompt picklist, adopters, and Shortcuts modal onto a GemxHudView.
  - syncState({ collapsed = false, activeDrawer = null, drawerOpen = false } = {}) - Synchronizes rail collapse visibility and active drawer highlighting on #gxBtnActions and items.
  - destroy() - Removes outside-click and Escape listeners registered by mount().

### chatx/lib/javascript/mxy/chatx/HudDragController.js (172 lines, 9,528 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestHudDragController.js))

- Summary: Viewport-clamped pointer drag controller and 720px drawer shift guard for GemX Top Rail.
- Class HudDragController - Manages GemX Top Rail placement, right/left viewport anchoring, drawer clamping, and persistence.
  - constructor(opts = {}) - Initializes DOM references, storage handle, and bound window resize listener.
  - static getStyles() - Returns Shadow-DOM CSS rules setting top:50px default, drawer shift transform, and grip styles.
  - static clampPosition({ top, left, width = 320, height = 38, viewWidth = 1280, viewHeight = 800 }) - Clamps candidate { top, left } coordinates strictly inside viewport bounds.
  - static computeDrawerShiftX({ left = 0, width = 320, viewWidth = 1280, alignEnd = true }) - Computes horizontal translateX shift so a 720px drawer stays inside [8px, viewWidth - 8px].
  - attach(shadowRoot, shellEl, railEl) - Mounts styles and drag grip onto railEl, applies top:50px default, and loads saved coords.
  - applyPosition(pos = {}) - Applies default or clamped custom coordinates with right/left half anchoring and drawer shift.
  - resetToDefault() - Resets HUD coordinates back to default (top: 50px, right: 16px) and clears saved overrides.
  - loadSavedPosition() - Restores any previously persisted custom HUD coordinates from chrome.storage.local.
  - destroy() - Detaches window resize listener when unmounting HUD.

### chatx/lib/javascript/mxy/chatx/HudShortcutModal.js (364 lines, 17,212 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestHudShortcutModal.js))

- Class HudShortcutModal - Renders the searchable Keyboard Shortcuts modal and dispatches guarded GemX hotkeys.
  - constructor(opts = {}) - Initializes shortcut definitions, action handlers, DOM references, and modal state.
  - static getStyles() - Returns Shadow-DOM CSS rules for the Keyboard Shortcuts modal backdrop, search bar, and table.
  - static isEditableTarget(eventOrTarget, doc = null) - Returns true when eventOrTarget originates inside .ql-editor, input, textarea, or contenteditable.
  - setHandlers(nextHandlers = {}) - Updates registered shortcut action callbacks dynamically.
  - isOpen() - Returns true when the Keyboard Shortcuts modal is currently visible.
  - filterShortcuts(query = "") - Filters shortcut entries matching query across keys, category, widget label, and description.
  - mount(hostEl, opts = {}) - Mounts the isolated Keyboard Shortcuts modal inside hostEl and optionally attaches keydown listener.
  - open() - Opens the Keyboard Shortcuts modal, resets any stale filter query, and focuses search input.
  - close() - Closes the Keyboard Shortcuts modal cleanly.
  - toggle() - Toggles the Keyboard Shortcuts modal between open and closed states.
  - handleKeydown(ev) - Processes a keydown event for ?, Alt+Shift+/, Escape, and registered widget/menu hotkeys.
  - installKeyListener(target = this.win || this.doc) - Installs a single global keydown listener onto target and returns its cleanup function.
  - destroy() - Detaches any installed global keydown listener and closes the modal.

### chatx/lib/javascript/mxy/chatx/HudToastSurfaceHelper.js (238 lines, 10,913 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestHudToastSurfaceHelper.js))

- Summary: Synchronizes HUD toast inert visibility, test-log provenance, and abort-toast dismissals.
- Class HudToastSurfaceHelper - Coordinates HUD toast inert/visible transitions, test-log provenance, and abort dismissals.
  - static setToastVisible(el, visible, doc = globalThis.document) - Synchronizes SelectionGuard inert/aria-hidden state with the visible class on el.
  - static shouldKeepTestFailureToast(hud, opts = {}) - Returns true when #gxTestToast should stay visible for halted or post-sprint test failures.
  - static syncQuotaDumpDomButton(hud, isUnverified = false) - Lazily mounts and toggles the 1-click Dump Picker DOM snapshot button inside quotaToast.
  - static normalizeChatScope(rawScope = "", fallbackPath = "/app") - Normalizes a Gemini URL or pathname into a trimmed chat scope without trailing slashes.
  - static resolveTestLogProvenance(meta = null, liveCtx = {}) - Merges pendingFailedTestMeta provenance with live pathname and bridge session defaults.
  - static buildAbortDismissKey(chatScope = "/app", turnNumber = 1) - Builds a canonical per-chat abort dismissal key from chatScope and turnNumber.
  - static loadDismissedAborts(sessionStore = globalThis.sessionStorage) - Loads persisted (chatScope, turnNumber) abort-toast dismissal entries from sessionStore.
  - static saveDismissedAborts(entriesMap, sessionStore = globalThis.sessionStorage) - Persists bounded (chatScope, turnNumber) abort-toast dismissal entries into sessionStore.
  - static isAbortDismissed(chatScope = "/app", turnNumber = 1, sessionStore = globalThis.sessionStorage) - Returns true when the abort toast for (chatScope, turnNumber) was dismissed in sessionStore.
  - static markAbortDismissed(chatScope = "/app", turnNumber = 1, sessionStore = globalThis.sessionStorage) - Persists dismissal of the abort toast for (chatScope, turnNumber) in sessionStore.
  - static migrateAbortDismissScope(prevScope = "/app", nextScope = "/app", sessionStore = globalThis.sessionStorage) - Migrates persisted root /app abort dismissals onto a promoted /app/<id> chat scope.

### chatx/lib/javascript/mxy/chatx/HudTopRailCompactHelper.js (74 lines, 3,253 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestHudTopRailCompactHelper.js))

- Summary: Compact top-rail CSS and '$'-truncated Sprint button formatter for GemX HUD.
- Class HudTopRailCompactHelper - Provides compact top-rail styles and '$'-truncated Sprint rail button formatting.
  - static getCompactRailStyles() - Returns compact Shadow-DOM CSS for borderless nav arrows and tight rail spacing.
  - static formatCompactSprintLabel(rawLabel = "", maxChars = HudTopRailCompactHelper.DEFAULT_SPRINT_LABEL_MAX_CHARS) - Caps a top-rail Sprint label with single-char '$' truncation and full title.
  - static applyCompactSprintButton(btnEl, rawLabel = "", opts = {}) - Applies '$'-truncated text and full batch hover tooltip onto #gxBtnSprint.

### chatx/lib/javascript/mxy/chatx/IdleTabDomPollGuard.js (368 lines, 14,949 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestIdleTabDomPollGuard.js))

- Summary: Pauses DOM-clone polling on idle unfocused non-sprint tabs and resumes on focus or sprint start.
- Class IdleTabDomPollGuard - Tracks focus, visibility, idle elapsed time, and sprint/stream state to gate DOM polling.
  - constructor(opts = {}) - Initializes document, window, sprint controller, clock, and resume callback bindings.
  - static isActiveSprintState(ctrlOrState = null) - Returns true when ctrlOrState represents an actively executing sprint or discovery run.
  - static isStreamingRuntime(win = globalThis.window) - Returns true when the MAIN-world Gemini runtime reports an active turn stream or thinking.
  - static shouldSkipHarvesterPoll(harvester = null, opts = {}) - Returns true when GeminiChatHarvester.observeLiveDom should skip DOM cloning while idle.
  - markActivity(reason = "activity") - Records user, focus, or sprint activity timestamp to reset idle tracking.
  - isTabUnfocusedOrHidden() - Returns true when the tab is hidden or unfocused based on document and focus events.
  - isIdle() - Returns true when elapsed time since last activity meets or exceeds idleThresholdMs.
  - shouldPausePoll(opts = {}) - Returns true when DOM-clone polling should pause on this unfocused idle non-sprint tab.
  - notifySprintActive(reason = "sprint_active") - Marks an active sprint transition and immediately wakes paused polling observers.
  - installListeners() - Subscribes to window focus/blur and document visibilitychange for instant resume.
  - dispose() - Removes attached focus, blur, and visibilitychange listeners cleanly.
  - static installBootstrapPolls(ctx = {}) - Installs guarded bootstrap MutationObserver, scroll sync, title pin, and poll interval.

### chatx/lib/javascript/mxy/chatx/IngestReceiptDrawer.js (437 lines, 18,633 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestIngestReceiptDrawer.js))

- Summary: Tracks per-chat pending quarantine state and renders 4-bucket HUD receipts.
- Class IngestReceiptDrawer - Manages chat-scoped pending quarantine state and inline Mode B receipt drawers.
  - constructor(opts = {}) - Initializes per-scope pending quarantine and cleared-ID maps.
  - static getOrCreate(hud) - Lazily returns or attaches an IngestReceiptDrawer singleton onto hud.
  - static normalizePendingQuarantine(raw = null, fallbackScope = "") - Normalizes a raw pending quarantine object into canonical HUD state or null.
  - static extractPendingFromTurns(turns = [], scopeKey = "") - Extracts pending quarantine metadata from recent self-heal prompt markers.
  - syncFromStatus(statusData = null, scopeKey = "") - Synchronizes active pending quarantine state from a GET /status payload.
  - recordQuarantineFailure(respData = null, scopeKey = "", meta = {}) - Records an active pending quarantine batch from a 400/422 bridge response.
  - recordIngestOutcome(respData = null, scopeKey = "") - Updates or clears pending quarantine state after a 200 POST /ingest response.
  - getPendingQuarantine(scopeKey = "", turns = null) - Returns active pending quarantine metadata for scopeKey or prompt markers.
  - clearPendingQuarantine(scopeKey = "", quarantineId = "") - Clears active pending quarantine state and tombstones promoted quarantineId.
  - static normalizeReceiptPayload(data = null) - Normalizes a bridge ingest payload into the 4 disjoint receipt buckets.
  - static formatReceiptSummary(data = null, actionPrefix = "Applied") - Formats 4-bucket receipt summary, reserving (0 changes) strictly for no-ops.
  - static buildSuccessBadge(data = null, actionPrefix = "Applied", timingsSummary = "") - Builds the complete Mode B success badge string with 4-bucket summary.
  - static renderReceiptDrawer(hud, block, bottomBar, barScope) - Renders or updates the expandable inline 4-bucket receipt drawer under bottomBar.

### chatx/lib/javascript/mxy/chatx/InteractivePickerFailOpenPolicy.js (186 lines, 10,098 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestInteractivePickerFailOpenPolicy.js))

- Summary: Policy governing fail-open interactive sends vs strict YOLO picker verification.
- Class InteractivePickerFailOpenPolicy - Evaluates when UNVERIFIED_PICKER_UI may fail-open on interactive non-YOLO sends.
  - static hasExplicitModelSwitch(pickerReq = null, sendCtx = null) - Returns true when an explicit /{model} or cross-family model switch was requested.
  - static isInteractiveNonYolo(sendCtx = null) - Returns true when sendCtx represents an interactive non-YOLO chat send.
  - static hasMountedModelPill(thinkRes = null, sendCtx = null) - Returns true when picker diagnostics confirm a model pill is visibly mounted.
  - static shouldFailOpen(_pickerReq = null, _thinkRes = null, _sendCtx = null) - Always returns false so UNVERIFIED_PICKER_UI holds prompts unsent in quotaToast.
  - static formatDiagnosticsSuffix(thinkRes = null) - Formats pillText, menuFound, and activeSlot diagnostics into a concise detail tag.
  - static formatUnverifiedWarning(pickerReq = null, thinkRes = null, sendCtx = null) - Builds a non-blocking warning message when an interactive send proceeds fail-open.
  - static evaluateStageResult(pickerReq = null, thinkRes = null, sendCtx = null) - Evaluates a background stage-and-send picker result into strict hold metadata.
  - static evaluateBootstrapGuardFailure(res = null, { gear = "HIGH", promptText = "", isSprintRunning = false } = {}) - Evaluates an in-tab manual pre-send guard failure for fail-open submission.
  - static normalizeRelayOrInjectorOutcome(resp = null, sendCtx = null) - Normalizes a relay, injector, or card send response for fail-open warning handling.
  - static formatCardNotice(kind = "READ", resp = null, sendCtx = null) - Formats a concise non-blocking warning notice for Read or Probe card auto-sends.

### chatx/lib/javascript/mxy/chatx/KvCacheLedger.js (623 lines, 33,017 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestKvCacheLedger.js))

- Summary: Pure, deterministic KV-cache token calculator, duplicate-basename disambiguator,
- Class KvCacheLedger - Computes retained KV-cache context tokens, constituent file staleness, and base hashes.
  - static estimateAttachmentTokens(bytes = 0, nameOrPath = "", opts = null) - Estimates Gemini tokens for audio (32 tok/s), images (tile cap), or text bytes.
  - static parseSliceSpec(entryOrSpec = null) - Parses a path or manifest entry into full-file vs #Symbol / #Lx-Ly slice metadata.
  - static indexWorkspaceFiles(workspaceFiles = []) - Indexes workspace file metadata by relative path, SHA-256 prefix, basename, and stem.
  - static matchChipToFileMeta(chipInput, wsIndex, uploadedRegistryInput = new Map(), claimedKeys = null, consumedEventIndices = null) - Resolves an attachment chip against FIFO upload records, __ disambiguation, and workspace files.
  - static computeLedger(turns = [], workspaceFiles = [], uploadedRegistryInput = null, kvGuardSummary = null) - Computes cumulative retained KV tokens, adaptive context gates, file status, and base hashes.
- Public Functions:
  - pushMapArray(map, key, item) - Appends item onto map.get(key) without duplicates when key is non-empty.

### chatx/lib/javascript/mxy/chatx/KvGuardAutoArm.js (163 lines, 7,231 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestKvGuardAutoArm.js))

- Class KvGuardAutoArm - Detects Quick-Seed / Mission Control handoffs and manages short-TTL KV Guard auto-arm tokens.
  - static normalizeScope(rawScope = "") - Normalizes a Gemini pathname or URL into a query-free scope key.
  - static shouldAutoArm(payload = {}) - Returns true when a Quick-Seed or Mission Control handoff payload should auto-arm KV Guard.
  - static pruneExpired(rawMap = {}, nowMs = Date.now()) - Prunes expired or malformed pending entries and caps map size by recency.
  - static consumeFromMap(rawMap = {}, { tabId = null, chatScope = "", nowMs = Date.now() } = {}) - Matches and consumes a pending arm entry from an in-memory map for tabId or chatScope.
  - static async armPendingTab(storage = globalThis.chrome?.storage?.local || null, { tabId = null, chatScope = "", reason = "auto_arm", ttlMs = KvGuardAutoArm.DEFAULT_TTL_MS, nowMs = Date.now() } = {}) - Persists a short-TTL pending KV Guard auto-arm entry for a target tabId and/or chatScope.
  - static async consumePendingTab(storage = globalThis.chrome?.storage?.local || null, { tabId = null, chatScope = "", nowMs = Date.now() } = {}) - Reads and consumes any matching pending KV Guard auto-arm entry from chrome.storage.local.

### chatx/lib/javascript/mxy/chatx/KvGuardStorageAndUiHelper.js (495 lines, 26,106 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestKvGuardStorageAndUiHelper.js))

- Class KvGuardStorageAndUiHelper - Sticky chrome.storage.local persistence and Top-Rail/Banner UI helper for GemX KV Guard.
  - constructor(opts = {}) - Initializes storage handles, default enabled state, snapshot cache, and UI callbacks.
  - static getStyles() - Returns Shadow-DOM CSS rules for the KV Guard toggle, dual-metric KV rail tones, and rescue banner.
  - static formatToggleLabel(enabled = false) - Formats the single-word Guard pill label for the Inspector Drawer header toggle.
  - static isRootScopeKey(scopeKey = "") - Returns true when scopeKey targets an ephemeral root route (/app, /u/N/app, or __root_app__).
  - static computeNextFilePadId(ledger = null) - Returns the next unused monotonic F{n} file-pad identifier for ledger without mutating state.
  - static rewriteAndRegisterFileSpec(ledger, spec) - Registers spec's file pad and rewrites colliding id=F{n} trailers when fileName differs.
  - static rehydrateTurnsToleratingDupF1(ledger, domTurns = [], opts = {}) - Rehydrates DOM turns into ledger while preserving legacy duplicate-F1 variants across distinct files.
  - isEnabled() - Returns true when outbound WMC-KV stamping and compaction verification are active.
  - loadPersistedState(onLoaded = null, opts = {}) - Loads sticky KV Guard enabled flag, pending auto-arm tokens, and per-scope ledger snapshots.
  - async setEnabled(nextEnabled, persist = true) - Updates and persists the sticky KV Guard: ON / PAUSED boolean in chrome.storage.local.
  - async toggleEnabled() - Toggles KV Guard between ON and PAUSED in 1 click, persists to storage, and notifies HUD.
  - getScopeSnapshot(scopeKey) - Returns the cached persisted ledger snapshot for scopeKey, or null when absent.
  - saveScopeSnapshot(scopeKey, snapshotObj) - Merges and persists scopeKey's ledger snapshot without clobbering sibling scopes or richer pads.
  - deleteScopeSnapshot(scopeKey) - Removes a scopeKey snapshot (such as promoted /app root) and writes updated map to storage.
  - mountUi({ shadowRoot, toastHost, beforeEl = null, drawerHdrEl = null, drawerBeforeEl = null, railEl = null, railBeforeEl = null, onRescue = null, onIgnore = null, onDismiss = null, } = {}) - Mounts Shadow-DOM styles, Inspector Drawer KV Guard toggle, and crimson rescue banner.
  - renderBadgeAndBanner(bandEl, ledger = null, lastSummary = {}, dismissedTurn = null) - Renders compact Dual-Metric DOM tokens, turn gates, and KV state onto bandEl, plus syncs banner.
- Public Functions:
  - sanitizePadFileName(raw) - Normalizes an attachment filename identically to KvPossessionLedger file-pad sanitization.
  - parseFilePadSlots(rawSlots, padLine = "") - Parses 1-based slot hex pairs from an object map or WMC-FILE-PAD trailer string.

### chatx/lib/javascript/mxy/chatx/LiveTurnIndexTracker.js (292 lines, 12,380 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestLiveTurnIndexTracker.js))

- Summary: Tracks monotonic live turn indices across virtual scroll, buffers pre-collapse thoughts, and detects selector drift.
- Class LiveTurnIndexTracker - Resolves monotonic 1-based turn indices, buffers live thoughts/stopwatches, and flags 0-turn drift.
  - constructor(opts = {}) - Initializes per-chat high-water marks, anchor maps, pre-collapse buffers, and drift counters.
  - static extractPromptKvTurn(promptText = "") - Extracts an explicit 1-based turn index from a prompt WMC-KV t=N tag outside fences.
  - static extractTelemetryTurn(turn = null) - Extracts an explicit 1-based turn index from Context Telemetry metadata or response text.
  - static extractTurnNodeKey(turn = null) - Derives a stable anchor key from message IDs, turn UIDs, or normalized prompt prefix.
  - seedHighWater(chatId, archivedTurnsOrMax) - Seeds the per-chat high-water mark from archived turn integers or a known turn count.
  - getHighWater(chatId) - Returns the current monotonic high-water turn number recorded for chatId.
  - resolveTurnIndices(chatId, turns = []) - Resolves monotonic 1-based turn indices for mounted DOM turns without slot regressions.
  - bufferLiveTurn(chatId, turnIndex, snapshot = {}) - Buffers live pre-collapse thoughts, response text, and 4-phase stopwatch timestamps.
  - getBufferedTurn(chatId, turnIndex) - Returns the pre-collapse buffered turn snapshot for (chatId, turnIndex) or null.
  - evaluateSelectorDrift({ chatId = "", doc = null, turns = [], immediate = false } = {}) - Evaluates whether a saved chat DOM shows visible prose with zero matched turn selectors.
  - getDriftState(chatId) - Returns the latest selector-drift canary status for chatId.
  - clearChat(chatId = "") - Clears cached indices, buffers, and drift state for chatId (or all chats if omitted).

### chatx/lib/javascript/mxy/chatx/LiveUiSelfTestRunner.js (305 lines, 14,883 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestLiveUiSelfTestRunner.js))

- Summary: Non-destructive toast-guided live Gemini UI self-test runner for HUD Actions -> Test UI.
- Class LiveUiSelfTestRunner - Runs 4 non-destructive live Gemini UI checks and captures /ui-snapshot on failure.
  - constructor(opts = {}) - Initializes runner dependencies from an options object or GemxHudView instance.
  - static async runFromHud(hud, opts = {}) - Launches a single-flight self-test run directly from a GemxHudView instance.
  - async runAll(opts = {}) - Runs all 4 non-destructive checks sequentially and saves /ui-snapshot on failure.
  - async checkModelLevelRoundTrip(opts = {}) - Check 1: Switches thinking level to an alternate gear and restores the original gear.
  - async checkShowThinkingReveal(opts = {}) - Check 2: Verifies Show thinking toggle reveals thoughts and restores collapsed state.
  - async checkDraftAndChipStageRestore() - Check 3: Stages a synthetic draft snippet + file chip with shouldSend=false and restores draft.
  - async checkTurnSidebarIdentity() - Check 4: Verifies turn DOM inspector, sidebar container, and account identity extraction.

### chatx/lib/javascript/mxy/chatx/ManifestPermissionValidator.js (102 lines, 4,161 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestManifestPermissionValidator.js))

- Class ManifestPermissionValidator - Validates MV3 manifest permissions, action, and least-privilege host patterns.
  - static findDisallowedOptionalPermissions(manifest) - Returns any MV3-disallowed permission strings declared in manifest.optional_permissions.
  - static findDisallowedHostPermissions(manifest) - Returns overly broad host patterns declared in required manifest.host_permissions.
  - static findInvalidOptionalHostPermissions(manifest) - Returns invalid or non-HTTP(S) entries declared in manifest.optional_host_permissions.
  - static validateManifest(manifest) - Validates MV3 manifest version, service worker, permissions, action, and host scope.

### chatx/lib/javascript/mxy/chatx/MarkdownTurnSanitizer.js (205 lines, 8,397 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestMarkdownTurnSanitizer.js))

- Summary: Sanitizes harvested turn Markdown by stripping attachment-chip labels and preserving Python dunders.
- Class MarkdownTurnSanitizer - Strips non-prose attachment chips and repairs bold-corrupted Python dunder identifiers.
  - static isAttachmentChipElement(node) - Returns true when node is a non-prose Gemini attachment-chip DOM element.
  - static stripAttachmentChipNodes(rootClone) - Removes non-prose attachment-chip DOM nodes from a cloned turn container in place.
  - static formatInlineBold(innerText = "", prevText = "", nextText = "") - Formats inline strong/bold text, preserving Python dunder identifiers when bold-corrupted.
  - static stripAttachmentChipLines(markdown = "", chipNames = []) - Strips standalone attachment-chip filename lines outside fenced code blocks.
  - static restoreDunderIdentifiers(markdown = "") - Restores bold-corrupted Python dunders (**init** -> __init__) outside fences and inline code.
  - static sanitizeResponseMarkdown(markdown = "", opts = {}) - Runs attachment-chip line stripping and Python dunder restoration on serialized Markdown.

### chatx/lib/javascript/mxy/chatx/ModelTierExecutionHelper.js (746 lines, 41,288 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestModelTierExecutionHelper.js))

- Class ModelTierExecutionHelper - Resolves 4-tier routing, KV affinity, escalation, quota fallback, and drift.
  - static slugifyModel(rawModel = "") - Normalizes a model label or ID into a canonical lowercase slug.
  - static extractModelFamily(rawModel = "") - Extracts the KV-cache model family key (such as neon or carbon).
  - static normalizeTier(rawTier = "", fallback = "") - Normalizes a capability tier name into one of the 4 canonical tiers.
  - static normalizeGear(rawGear = "", fallback = "") - Normalizes a thinking gear into XHIGH, HIGH, MED, LOW, or NONE.
  - static parseHomeRowHeader(promptText = "") - Parses a line-1 column-0 /[provider] <model> [level] header, or null.
  - static formatGearTag(rawGear = "MED", promptText = null) - Formats a bracketed [GEAR] tag or prefixes promptText when given.
  - static applyGearTagToPrompt(promptText = "", rawGear = "MED") - Replaces or prepends a leading [GEAR] tag on promptText cleanly.
  - static formatSlashHeader(rawModel = "", rawGear = "", promptText = null) - Formats a canonical /[provider] <model> [level] header (or /neon med shorthand).
  - static applySlashHeaderToPrompt(promptText = "", rawModel = "", rawGear = "") - Replaces or prepends a canonical slash model header on promptText cleanly.
  - static countRepairStrikes(stateOrOpts = {}) - Counts active consecutive test or 422 quarantine repair strikes.
  - static resolveRoutineTier(spec = {}, opts = {}) - Resolves default tier for routine seeds, discovery, and batches.
  - static resolveBaselineModel(spec = {}, opts = {}) - Resolves sticky-safe sprint baseline model across seeds and batches.
  - static resolveBatchRouting(batchOrSpec = {}, opts = {}) - Resolves tier, model, gear, slash header prefix, and KV-family affinity.
  - static escalateOneTier(currentOrBatch = {}, opts = {}) - Escalates routing +1 capability tier or to frontier on 2 strikes.
  - static applyNeonQuotaFallback(routingOrBatch = {}, quotaOrOpts = null) - Falls back from 4 Neon to 4 Carbon HIGH on Neon quota pressure.
  - static formatCatalogDriftBadge(catalogDrift = null) - Formats non-blocking CATALOG DRIFT HUD badge metadata from status.

### chatx/lib/javascript/mxy/chatx/PortalFormAssistOverlay.js (369 lines, 21,172 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestPortalFormAssistOverlay.js))

- Class PortalFormAssistOverlay - Isolated Shadow-DOM Form Assist drawer for external portal tabs.
  - static countWords(rawText = "") - Counts whitespace-delimited words in rawText.
  - static evaluateBudget(value = "", maxChars = null, maxWords = null) - Evaluates character and word counts against optional field budgets.
  - static getStyles() - Returns isolated Shadow-DOM CSS rules for the Portal Form Assist drawer.
  - static async copyValue(text = "", opts = {}) - Copies text to clipboard using navigator.clipboard or a tagged fallback textarea.
  - static mountOverlay(doc = globalThis.document, state = {}, callbacks = {}) - Mounts or refreshes the isolated Shadow-DOM Form Assist drawer inside doc.
  - static unmountOverlay(doc = globalThis.document) - Removes the mounted Portal Form Assist overlay host from doc if present.
  - static getInjectedOverlayFn() - Returns a zero-closure runner function for MV3 chrome.scripting.executeScript overlay mount.

### chatx/lib/javascript/mxy/chatx/PortalFormBridgeRouter.js (525 lines, 23,688 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestPortalFormBridgeRouter.js))

- Summary: MV3 service-worker router for portal form capture, chat linking, and Tier-2 auto-fill.
- Class PortalFormBridgeRouter - Coordinates MV3 action, contextMenus, tab linking, and on-demand portal form scripts.
  - constructor(opts = {}) - Binds MV3 chrome APIs, fetch seam, and Gemini staging callbacks for portal form routing.
  - static isExternalPortalUrl(rawUrl = "") - Returns true when rawUrl is a capturable external HTTP(S) portal URL.
  - static toOriginPattern(rawUrl = "") - Derives a narrow https://host/* or http://host/* optional host permission pattern.
  - async ensureOriginPermission(rawUrl = "", opts = {}) - Verifies per-origin host permission and prompts once via extension popup when ungranted.
  - install(chromeApi = this.chromeApi || globalThis.chrome) - Registers MV3 action click, context menu, popup close, and tab-removal listeners.
  - async linkPortalToGemini(portalTabId, geminiMeta = {}) - Persists a bidirectional portal-tab to Gemini-chat link in chrome.storage.local.
  - async getLink({ portalTabId = null, geminiTabId = null } = {}) - Resolves the stored link record for a portal tabId or Gemini tabId.
  - async pruneTabLink(tabId) - Removes stored link records referencing a closed portal or Gemini tabId.
  - async listOpenPortalTabs() - Lists open non-Gemini HTTP(S) portal tabs enriched with stored Gemini link metadata.
  - async captureVisibleTabPng(windowId = null) - Captures an optional visible-tab PNG attachment spec for visual portal context.
  - async loadCapturePromptText() - Loads portal_form_capture from bundled data/prompts_catalog.json with schema fallback.
  - async capturePortalToGemini(req = {}) - Scrapes a portal tab on demand, optionally captures PNG, links Gemini, and stages composer.
  - async pushFormToPortal(portalTabId, form = {}, opts = {}) - Injects the Shadow-DOM Portal Form Assist overlay into portalTabId with a FORM payload.
  - async runFillerInPortal(portalTabId, action = "fill", fields = [], opts = {}) - Runs PortalFormFiller fill or undo in MAIN world inside portalTabId for React/Angular sync.
  - handleBackgroundMessage(msg, sender, sendResponse) - Dispatches portal form MV3 runtime messages, returning true/false if handled or null.

### chatx/lib/javascript/mxy/chatx/PortalFormFiller.js (390 lines, 19,849 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestPortalFormFiller.js))

- Class PortalFormFiller - Framework-safe external web form filler with ARIA Copy fallback and Undo Fill.
  - static isBlockedTarget(el, fieldSpec = {}) - Returns blocked status and reason when el or fieldSpec is sensitive, submit, or overlay.
  - static isCopyOnlyWidget(el, fieldSpec = {}) - Returns true when el or fieldSpec is a custom ARIA or contenteditable copy-only widget.
  - static findControl(doc, fieldSpec = {}) - Resolves a matching DOM control for fieldSpec via selector, id, or name fallback.
  - static applyNativeValue(el, rawValue, opts = {}) - Mutates a native control via prototype setters, resets React tracker, and fires events.
  - static fillField(doc, fieldSpec = {}, opts = {}) - Fills a single field safely, returning status, reason, and pre-fill undo snapshot.
  - static fillFields(doc, fields = [], opts = {}) - Fills a batch of fields safely, recording an Undo Fill snapshot stack without submitting.
  - static undoFill(doc, explicitBatch = null, opts = {}) - Restores the most recent pre-fill snapshot batch through native prototype setters.
  - static getInjectedFillerFn() - Returns a zero-closure runner function for MV3 chrome.scripting.executeScript fill/undo.

### chatx/lib/javascript/mxy/chatx/PortalFormScraper.js (353 lines, 19,260 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestPortalFormScraper.js))

- Class PortalFormScraper - On-demand external web form scraper with budget extraction and security filtering.
  - static isSensitiveKey(rawText = "") - Returns true when rawText indicates a password, payment, MFA, or CSRF field.
  - static isInsideAssistOverlay(el) - Returns true when el lies inside an isolated ChelaX Form Assist overlay.
  - static isControlVisible(el, win = null) - Returns true when el is visible, enabled, and not hidden by ARIA or CSS.
  - static extractBudgets(el, labelText = "", hintText = "") - Extracts optional max_chars and max_words limits from attributes and hint text.
  - static resolveLabel(el, doc = null) - Resolves human-readable label and helper text for a form control or ARIA widget.
  - static buildSelector(el, index = 0) - Builds a deterministic CSS selector and stable field_id for a scraped control.
  - static scrapeDocument(doc = globalThis.document, opts = {}) - Scrapes safe visible form fields and ARIA widgets from doc into a structured payload.
  - static getInjectedScraperFn() - Returns a zero-closure runner function safe for MV3 chrome.scripting.executeScript.

### chatx/lib/javascript/mxy/chatx/PreMountRollbackRecoveryHelper.js (454 lines, 21,563 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestPreMountRollbackRecoveryHelper.js))

- Summary: Collaborator classifying pre-mount rollbacks, re-staging wiped chips, & running 45s burst retries.
- Class PreMountRollbackRecoveryHelper - Disambiguates pre-mount failures, restores wiped attachment chips, and drives 45s burst retries.
  - static classifyPollFailure(poll = null, fallbackLabel = "") - Classifies a stream-poll snapshot into ERROR_UPLOAD_SESSION, ERROR_RATE_BURST, ERROR_QUOTA_TIER, or STREAM_ERROR.
  - static resolveRollbackFileSpecs(ctrl, outboundCtx = null, poll = null) - Resolve uncommitted batch or seed fileSpecs for pre-mount rollbacks.
  - static formatUploadSessionGuidance(alertText = "", reStagedCount = 0) - Formats upload-session refresh and re-stage operator guidance preserving verbatim alert text.
  - static formatPillOverride(state = null) - Formats HUD status-pill override metadata during burst, backoff, or upload-session pauses.
  - static async reStageWipedSpecsIfNeeded(ctrl, specs = [], promptText = "", gear = "HIGH") - Re-stages wiped attachment chips and prompt draft in the tab composer without auto-sending.
  - static async runBurstCountdown(ctrl, totalDelayMs = null, reStagedCount = 0, alertText = "") - Runs a 1-second-tick 45s burst countdown while honoring pause/cancel signals on ctrl.
  - static async runNeonBackoffCountdown(ctrl, totalDelayMs = null, reStagedCount = 0, alertText = "", strike = 1) - Runs a cancel-aware same-model refusal retry countdown (4s, 120s, or 300s).
  - static async handleWaitStreamFailure(ctrl, settleRes = {}, outboundCtx = null, runId = 0) - Handles pre-mount/turn WAIT_STREAM failures across burst, upload-session, quota-tier, Neon stub, and stream retries.

### chatx/lib/javascript/mxy/chatx/PreSendThinkingGuard.js (748 lines, 32,958 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestPreSendThinkingGuard.js))

- Summary: Capture-phase pre-send model/effort sync, Stop-button bypass, and hotkey guard.
- Class PreSendThinkingGuard - Coordinates pre-send slash-header model sync, effort verification, and hotkeys.
  - static readComposerPromptText(doc) - Reads active Quill composer text while preserving serialized list Markdown.
  - static isStopResponseButton(btnEl, targetEl = null) - Returns true when a matched Send button is currently in Stop-response state.
  - static resolveManualPickerRequest(promptText = "") - Parses leading slash model header or bracketed gear tag into picker sync parameters.
  - static buildEnsureThinkingMessage(req = {}) - Builds the MV3 GEMX_ENSURE_THINKING_IN_TAB payload from a resolved picker request.
  - static install({ doc = globalThis.document, win = globalThis.window, hud, attachmentGuard = null, enterKeyGuard = null, runtimeMessenger, enableStreamSemaphore = GemxConfig.DEFAULT_ENABLE_STREAM_SEMAPHORE, onReportIssue = null, onUiSnapshot = null, evaluateBootstrapGuardFailure = InteractivePickerFailOpenPolicy.evaluateBootstrapGuardFailure, } = {}) - Installs pre-send model/effort sync, sprint promotion, stream queue, and hotkeys.

### chatx/lib/javascript/mxy/chatx/ProbeCardController.js (1101 lines, 63,887 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestProbeCardController.js) | Frozen Monolith: 0 net growth (ratchet <= 1125L))

- Summary: State and execution controller for Mode B [PROBE] scientific-debugging blocks (gemx v1.8.0):
- Class ProbeCardController - Parses, tracks, and executes Mode B [PROBE] cards across standalone and SPRINT turns.
  - constructor(opts = {}) - Initializes bridge/injector bindings, IDLE 5-round default, session history, and card map.
  - syncPathScope(nextScope) - Migrates /app -> /app/<id> evaluated IDs or reloads sessionStorage when switching chats.
  - hasAutoEvaluated(blockId) - Returns true if blockId has already been auto-evaluated in the current chat path scope.
  - markEvaluated(blockId) - Marks blockId as evaluated and persists the bounded set to sessionStorage.
  - static hasUnescapedTrailingBackslash(line = "") - Returns true when line ends with an odd (unescaped) count of trailing backslashes.
  - static collapseCommandContinuations(rawCmd = "") - Collapses unquoted and double-quoted trailing backslash continuations in rawCmd.
  - static joinProbeBlockLines(rawBlockText = "") - Joins quote-aware and trailing-backslash continuations on isolated [PROBE] entries.
  - static extractSiblingReadPaths(rawBlockText = "") - Extracts deduplicated block and single-line sibling [READ] specs from a capture block.
  - static stripProbeTags(rawBlockText = "") - Isolates strictly lines inside [PROBE] ... [/PROBE] and strips sibling [READ] specs.
  - static formatPrimaryButtonLabel(cardState = null, autoSend = null) - Formats primary button label and dimmed state (Run & Stage vs dimmed Re-run & Stage).
  - static lexProbeBlock(rawBlockText = "") - Lexes a [PROBE] block or envelope array fail-closed while unwrapping { lineNo, text } items.
  - static parseProbeBlockText(rawBlockText = "") - Parses a [PROBE] block fail-closed into cwdRel, hypotheses, and steps.
  - static computeProbeRoundForTurn(turns = [], targetTurnNumber = 1) - Computes the 1-indexed consecutive [PROBE] round number for targetTurnNumber.
  - static renderFollowupDirective(probeRound = 1, maxRounds = 1, customTemplates = null) - Hydrates Track B follow-up or round-cap directive via catalog.
  - static formatOfflineAskOnlyReply({ cwdRel = ".", steps = [], humanResponses = {}, gearTag = "[HIGH]", probeRound = 1, maxRounds = 3, customTemplates = null }) - Formats a standalone ask-only [PROBE] reply when hodo-serve is offline.
  - ensureCardState(block, turns = []) - Creates or updates per-block card state and fail-closed lex flags.
  - getEffectiveSteps(blockId) - Returns merged client+server step descriptors with live draft values and risk tiers.
  - setDraftCommand(blockId, stepIndex, value) - Updates the editable draft command string for a 1-indexed CMD step on blockId.
  - setDraftObservation(blockId, stepIndex, value) - Updates the user observation string for a 1-indexed ASK step on blockId.
  - setSandboxEnabled(blockId, enabled) - Sets whether interactive execution of blockId runs inside macOS Seatbelt sandbox.
  - serializeWorkbenchCopyText(panelEl, blockId, selection = null) - Serializes selected Diagnostic Workbench command lines verbatim for clipboard copy.
  - handleWorkbenchCopyEvent(copyEvent, panelEl, blockId, doc = globalThis.document) - Writes verbatim command plaintext to clipboardData when copying from a probe card.
  - shouldDeferCardRebuild(panelEl, bottomBar = null, doc = globalThis.document, shadowRoot = null) - Returns true when a non-collapsed selection inside panelEl or bottomBar should defer rebuilds.
  - renderErrorBanner(doc, blockId, opts = {}) - Renders a selectable red Mode B error banner with a 1-click 'Copy Error' button for blockId.
  - shouldAutoEvaluateBlock(turn, block, isLastTurn, bridgeOnline, compactedDetected) - Returns true when a newly settled [PROBE] block on the last turn should auto-evaluate.
  - async evaluateAutoProbe(block, turns = [], onNotify = null, opts = {}) - Evaluates an allowlisted read-only [PROBE] block via POST /probe.
  - async runInteractiveProbe(block, turns = [], opts = {}, onNotify = null) - Runs reviewed commands or observations interactively via POST /probe.

### chatx/lib/javascript/mxy/chatx/PromptAttachmentInjector.js (1023 lines, 53,254 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestPromptAttachmentInjector.js) | Frozen Monolith: 0 net growth (ratchet <= 1122L))

- Summary: Coordinates one-click workspace file and unit-test log uploads (with collision-safe
- Class PromptAttachmentInjector - Manages FIFO upload tracking, prompt template hydration, bug triage, and composer staging.
  - static get FALLBACK_PROMPT_TEMPLATES() - Returns canonical fallback prompt templates from PromptCatalog.
  - constructor(opts = {}) - Initializes bridge/runtime relays, chat-scoped upload registry, and prompt template cache.
  - static isNewChatRootScope(scopePath = "") - Returns true when scopePath points to a root new-chat route (/app or /u/<N>/app).
  - static expandTemplateVars(templateStr = "", vars = {}) - Expands {{UPPER_SNAKE}} and {{FIVE_TICKS}} placeholders in a single simultaneous pass.
  - static renderPromptTemplate(templateKey, vars = {}, customTemplates = null) - Renders templateKey via customTemplates or synced PromptCatalog.
  - renderPrompt(templateKey, vars = {}) - Renders templateKey against this instance's cached canonical promptTemplates.
  - static formatSprintFailureLogName(batchId = "batch", attempt = 1) - Formats a unique attachment filename for a sprint batch test-failure log attempt.
  - syncSessionScopeIfChanged() - Migrates or reloads sessionStorage upload records when Gemini's URL pathname changes.
  - setWorkspaceFiles(files = []) - Updates cached workspace file metadata and retroactively binds sniffed upload rel_paths.
  - static resolveRelPathBySha(rawName = "", sha12 = "", workspaceFiles = []) - Resolves a unique workspace file entry matching sha12 (and rawName on SHA ties).
  - static buildDisambiguatedUploadName(relPath = "", rawName = "", workspaceFiles = []) - Returns a __-disambiguated upload filename when rawName collides across workspace projects.
  - static classifyBugTrack(testMeta = null, logText = "") - Classifies a test failure into Track A ([MED]) vs Track B ([HIGH]) scientific triage.
  - static formatTracebackSlicesMarkdown(tracebackSlices = []) - Formats extracted traceback symbol slices from hodo-serve into fenced code blocks.
  - static buildScientificTriagePrompt({ symptomSummary = "", testMeta = null, logText = "", tracebackSlices = null, forceTrack = null, gearTag = null, hasAttachedLog = false, inlineLog = false, attachedLogName = "last_test_output.txt", deduplicatedLog = false, customTemplates = null, } = {}) - Builds a Track A or Track B triage prompt from logs and metadata.
  - static buildTestFailurePrompt(testMeta = null, gearTag = null, logText = "", customTemplates = null, tracebackSlices = null, opts = {}) - Builds a test-failure repair prompt with inline <=15 KB logs or hasAttachedLog and tracebackSlices.
  - static buildSprintTestRepairSpec({ batchId = "batch", attempt = 1, maxAttempts = GemxConfig.SPRINT.MAX_TEST_REPAIR_ATTEMPTS, gateLabel = "", testMeta = null, logText = "", tracebackSlices = null, customTemplates = null, existingLogName = "", dedupSources = null, inlineMaxBytes = PromptAttachmentInjector.INLINE_FAILURE_LOG_MAX_BYTES, } = {}) - Builds a sprint test-repair spec with inline or deduped logs.
  - static evaluateGearMismatch(promptText = "", activeModeSummary = "") - Checks whether activeModeSummary satisfies the [HIGH] or [MED] gear tag in promptText.
  - async refreshCanonicalPrompts(opts = {}) - Preloads MV3 PromptCatalog and refreshes bridge prompt templates.
  - recordAppliedHashes(updatedSha12Map = {}) - Records post-ingest SHA-256 base hashes across appliedShaByRel, workspaceFiles, and pack manifests.
  - recordSprintFailureLog({ uploadName = "", batchId = "batch", attempt = 1, content = "", logSha12 = null, mtime = null, } = {}) - Records an isolated sprint failure log upload entry without polluting workspace rel_paths.
  - recordUploadedFile(fileMeta) - Records a staged or manually uploaded file in FIFO order and persists to sessionStorage.
  - async stageFileFromBridge(relPath, promptSnippet = "", workspaceFiles = null) - Reads relPath from hodo-serve, disambiguates its upload name, and stages it in composer.
  - async stageLatestTestFailureLog(gearTag = null, dedupOpts = {}) - Fetches chat-scoped last_test_output.txt + traceback_slices and stages inline <=15 KB or deduplicated >15 KB triage prompt.
  - async stageBugTriageInComposer(opts = {}) - Stages a [HIGH] Track B bug-triage prompt (inlining <=15 KB logs or deduplicating >15 KB attachments).
  - async stageRetryPromptInComposer(promptText = "", opts = {}) - Pre-fills or appends promptText unsent in Gemini's Quill composer via MV3 relay or MAIN runtime.
  - async stageSpecsInComposer(fileSpecs = [], promptSnippet = "", opts = {}) - Uploads fileSpecs and non-destructively appends promptSnippet unsent into Gemini's composer.

### chatx/lib/javascript/mxy/chatx/PromptPicklistController.js (344 lines, 13,957 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestPromptPicklistController.js))

- Class PromptPicklistController - Manages the searchable HUD Insert Named Prompt picklist backed by GET /prompts-catalog.
  - constructor(opts = {}) - Initializes DOM handles, bridge/injector seams, and cached catalog state.
  - static getStyles() - Returns Shadow-DOM CSS rules for the searchable Insert Prompt drawer picklist.
  - static filterTemplates(templates = [], query = "") - Filters catalog templates case-insensitively across slug, title, and summary.
  - mountStyles(shadowRoot = this.shadowRoot) - Mounts picklist Shadow-DOM CSS rules idempotently onto shadowRoot.
  - async fetchCatalog(opts = {}) - Fetches prompt catalog entries from GET /prompts-catalog with optional query params.
  - async fetchTemplateBody(slug) - Resolves full Markdown body for slug from cache or GET /prompts-catalog?slug=...
  - async insertPromptBySlug(slug, opts = {}) - Inserts the named prompt template unsent into Gemini's composer without auto-sending.
  - renderDrawer(drawerTitleEl, drawerBodyEl, opts = {}) - Renders the searchable Insert Named Prompt picklist inside the GemX inspector drawer.

### chatx/lib/javascript/mxy/chatx/QuarantineRepairController.js (723 lines, 38,605 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestQuarantineRepairController.js))

- Summary: Computes 422 quarantine metrics, monotonic YOLO gates, & repair prompts.
- Class QuarantineRepairController - Evaluates monotonic 422 repair progress and dispatches Mode B fix prompts.
  - static extractTargetPaths(blockState = {}, block = null) - Extracts workspace-relative target paths from quarantine state and block.
  - static computeErrorSignature(diagInput = {}, block = null) - Computes a canonical quarantine error signature without run paths.
  - static resolveRepairGear(attempt = 1, baseGear = "MED") - Escalates MED or LOW repair gear to HIGH on repair attempt 2+.
  - static shouldSuppressEmacsPause({ autonomyMode = "yolo", attempt = 1, maxAttempts = QuarantineRepairController.MAX_YOLO_AUTO_REPAIR_ATTEMPTS, duplicateSignature = false, } = {}) - Returns true while YOLO 422 auto-repair suppresses Emacs pauses.
  - static extractDiagnosticMetrics(diagInput = {}, block = null) - Extracts errorCount, excessLines, targetPaths, and errorSignature.
  - static hasStrictMonotonicReduction(baselineMetrics = null, currentMetrics = null) - Returns true when currentMetrics strictly improves on baselineMetrics.
  - static evaluateYoloRepairDecision({ attempt = 1, baselineMetrics = null, currentMetrics = null, previousSignatures = [], baseMaxAttempts = 1, maxAttempts = null, monotonicMaxAttempts = QuarantineRepairController.MAX_YOLO_AUTO_REPAIR_ATTEMPTS, autonomyMode = "yolo", baseGear = "MED", batchId = "batch", } = {}) - Evaluates 3-round YOLO 422 auto-repair, dedup halt, and gear step.
  - static formatHeadroomContractLines(targetPaths = [], preflightData = null, workspaceFiles = []) - Formats zero-backtick per-file [OO-HEADROOM] contract lines for targets.
  - static extractStagedQuarantineFiles(diagInput = {}, qInfo = null, qErrors = []) - Extract validated staged_quarantine_files excluding broken targets.
  - static extractQuarantineId(diagInput = null, qInfo = null) - Extracts turn-scoped quarantine_id from 422 payloads, state, or prompt text.
  - static extractQuarantineBinding(diagInput = {}, qInfo = null, qErrors = []) - Extracts normalized quarantine_id, stagedFiles, and paths from 422 data.
  - static buildModeBRepairPrompt({ blockState = {}, block = null, preflightData = null, workspaceFiles = [], gear = "MED", enableOverlay = QuarantineRepairController.ENABLE_QUARANTINE_OVERLAY, } = {}) - Builds a zero-backtick Mode B 422 repair prompt via PromptCatalog.
  - static resetControllerQuarantineState(ctrl) - Resets per-batch quarantine repair counters and signature history.
  - static async handleSprintIngestFailure(ctrl, ingRes, actionableBlocks = [], primaryBlock = null) - Handles SprintController ingest 409, 422 3-round YOLO, and 400 gates.
  - static async dispatchSendErrorToFix(hud, block, opts = {}) - Hydrates headroom via /batch-preflight and dispatches the Mode B fix prompt.

### chatx/lib/javascript/mxy/chatx/QuarantineView.js (636 lines, 30,234 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestQuarantineView.js))

- Summary: Collaborator for Mode B quarantine panels, 1-click Copy Error buttons,
- Class QuarantineView - Renders Mode B quarantine panels, error copy controls, and Emacs/promote actions.
  - static isOverlayUiEnabled(hud = null) - Returns true when cross-turn quarantine overlay HUD controls are enabled.
  - static formatErrorCopyText(blockState = {}, fallbackBadge = "") - Formats badge and per-file quarantine errors into clipboard-ready plaintext.
  - static appendCopyErrorButton(doc, containerEl, errorText, opts = {}) - Appends a 1-click 'Copy Error' button to containerEl when errorText is non-empty.
  - static async sendErrorToFix(hud, block, opts = {}) - Formats 422 diagnostics + OO-HEADROOM contract and dispatches a fix turn.
  - static async openInEmacs(hud, relPath = null, line = 1, opts = {}) - Opens a workspace or quarantine error file in Emacs via POST /open-in-emacs.
  - static async promoteQuarantine(hud, block, opts = {}) - Validates and promotes repaired quarantine shard files via POST /apply-quarantine.
  - static resolvePendingQuarantine(hud, block = null, st = null) - Resolves active pending quarantine batch metadata for the current chat/tab.
  - static renderPendingQuarantineBanner(hud, block, bottomBar, barScope) - Renders or removes the amber warning banner when staged files remain unpromoted.
  - static renderQuarantinePanel(hud, block, bottomBar, barScope) - Renders or updates the red Mode B quarantine jump panel beneath bottomBar.
  - static appendCaptureGateButtons(hud, block, st, rightEl, mkBtn) - Appends Apply, Merge/Delta-Only, Emacs, Promote, and 422 gate buttons.
  - static syncTallBlockTopStrip(hud, block, host, barScope, bottomBar, chanSummary, folded, minLines, mkBtn, onToggleFold) - Renders or removes the top jump/fold strip on tall Mode B capture blocks.

### chatx/lib/javascript/mxy/chatx/QuotaHudPillController.js (370 lines, 14,964 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestQuotaHudPillController.js))

- Summary: Ultra-compact Top-Rail '<5h>% / <wk>%' quota badge and hover tooltip controller.
- Class QuotaHudPillController - Renders and updates the Top-Rail '<5h>% / <wk>%' Gemini usage quota badge.
  - constructor(opts = {}) - Initializes DOM handles, runtime messenger, scope resolver, and clock seam.
  - static getStyles() - Returns Shadow-DOM CSS rules for the Top-Rail quota pill tones.
  - static classifyTone(snapshot = null) - Classifies a quota snapshot into unsampled, green, amber, or red tone.
  - static formatCountdown(resetAtMs, nowMs = Date.now()) - Formats remaining ms until resetAtMs into compact human countdown text.
  - static formatBadgeText(snapshot = null) - Formats the ultra-compact '<5h>% / <wk>%' or '-- / --' badge string.
  - static formatTooltip(snapshot = null, nowMs = Date.now(), opts = {}) - Builds the hover tooltip detailing 5h and weekly percentages and resets.
  - static resolveSnapshotForScope(quotaStatus = null, urlOrScope = "") - Resolves the matching /u/{N} account snapshot from a bridge quota_status map.
  - mount(railEl, opts = {}) - Mounts Shadow-DOM styles and #gxQuotaPill onto the GemX Top Rail.
  - updateSnapshot(snapshot = null) - Applies snapshot state and refreshes #gxQuotaPill text, tone, and tooltip.
  - syncFromBridgeStatus(statusData = null, urlOrScope = "") - Extracts and applies the scoped quota snapshot from GET /status data.
  - async loadInitialSnapshot() - Requests cached or initial lazy quota status from the MV3 service worker.
  - async refreshNow() - Triggers an explicit single-leader /u/{N}/usage refresh on pill click.

### chatx/lib/javascript/mxy/chatx/QuotaMonitorService.js (735 lines, 30,528 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestQuotaMonitorService.js))

- Summary: Single-leader MV3 service-worker Gemini /u/{N}/usage quota monitor and bridge syncer.
- Class QuotaMonitorService - Coordinates single-leader per-account /u/{N}/usage polling, alarms, and bridge sync.
  - constructor(opts = {}) - Initializes per-account quota caches, timing thresholds, and injectable seams.
  - static formatRolloverAlarmName(windowKind = "5h", accountSlot = 0, prefix = GemxConfig.QUOTA.ALARM_PREFIX) - Formats a deterministic rollover alarm name for 5h or wk window and slot.
  - static parseRolloverAlarmName(alarmName = "", prefix = GemxConfig.QUOTA.ALARM_PREFIX) - Parses a rollover alarm name into {windowKind, accountSlot} or returns null.
  - bindChromeApi(chromeApi = globalThis.chrome, opts = {}) - Binds MV3 alarms and tab lifecycle listeners idempotently onto chromeApi.
  - async initialize() - Loads cached quota snapshots from storage and synchronizes active alarms.
  - recordTabSlot(tabId, urlOrSlot = 0) - Records the verified /u/{N} account slot associated with a Gemini tabId.
  - getSnapshot(slotOrUrl = 0) - Returns the latest cached quota snapshot for slotOrUrl, or null if unsampled.
  - getStatusPayload(slotOrUrl = null) - Builds a multi-account quota status payload matching GET /status quota_status.
  - async loadCachedSnapshots() - Hydrates cached per-account quota snapshots from chrome.storage.local.
  - async syncPeriodicAlarm() - Enables or clears the 5-minute periodic alarm based on live Gemini presence.
  - observeTabPageState(tabId, pageState, tabUrl = "") - Tracks tab stream state and schedules a +2s post-turn poll on stream settle.
  - schedulePostTurnPoll(opts = {}) - Debounces a single +2000ms post-turn quota scrape for the resolved account slot.
  - async pollSlot(slotOrUrl = 0, opts = {}) - Scrapes /u/{N}/usage as single leader per slot, persists, and syncs bridge.
  - async pollActiveAccounts(opts = {}) - Polls each active /u/{N} account slot once while Gemini tabs or sprints exist.
  - async handleAlarm(alarm) - Dispatches periodic 5-min and +61s rollover chrome.alarms wakeups.
  - handleMessage(msg, sender, sendResponse) - Routes MV3 runtime quota messages synchronously or asynchronously.
  - dispose() - Clears all pending timers and scheduled quota alarms cleanly.

### chatx/lib/javascript/mxy/chatx/ReadCardController.js (707 lines, 33,075 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestReadCardController.js))

- Summary: Standalone Mode B [READ] controller for gemx:
- Class ReadCardController - Coordinates standalone Mode B [READ] cards, POST /read-files calls, and composer staging.
  - constructor(opts = {}) - Initializes bridge/injector bindings, sessionStorage deduplication, and scoped pack store.
  - static buildStagedPackKey(sprintId = "", batchId = "", turnNumber = 1) - Builds canonical (sprintId, batchId, turnNumber) key with turn >= 1.
  - setActiveSprintScope(sprintId = "", batchId = "", opts = {}) - Binds active (sprintId, batchId) scope so prior-batch read packs never replay later.
  - getStagedTurnSpecs(targetTurnNumber = null, { includeCommitted = false, sprintId = undefined, batchId = undefined } = {}) - Returns uncommitted fileSpecs matching (sprintId, batchId, turnNumber).
  - markStagedTurnSpecsCommitted(targetTurnNumber = null, { sprintId = undefined, batchId = undefined } = {}) - Marks staged fileSpecs for (sprintId, batchId, turnNumber) committed.
  - syncPathScope(nextScope) - Migrates /app -> /app/<id> evaluated IDs and staged packs or reloads on chat switch.
  - hasAutoEvaluated(blockId) - Returns true when blockId has already been evaluated in the active chat path scope.
  - markEvaluated(blockId) - Marks blockId as evaluated and persists the bounded set to sessionStorage.
  - static parseBlockReadInfo(block, maxFiles = GemxConfig.SPRINT.MAX_READ_FILES) - Parses a Mode B [READ] block or single-line spec into deduplicated file/#Symbol specs and caps.
  - static formatPrimaryButtonLabel(cardState = null, autoSend = null) - Formats primary button label and dimmed state (Read & Stage vs dimmed Re-read & Stage).
  - formatBarSummary(block, cardState = null) - Formats the Mode B bottom-bar summary label for a standalone [READ] block.
  - getActionSpec(cardState = null, autoSend = null) - Returns primary button label and dimmed state for cardState and autoSend mode.
  - ensureCardState(block) - Creates or updates per-block card state for a Mode B [READ] block.
  - renderWorkbenchPanel(doc, block, bottomBar, barScope) - Renders a concise in-page [READ] slice list card beneath bottomBar, deferring on selection.
  - shouldAutoEvaluateBlock(turn, block, isLastTurn, bridgeOnline, compactedDetected) - Returns true when a standalone settled [READ] block on the last turn should auto-evaluate.
  - async evaluateAutoRead(block, onNotify = null, opts = {}) - Evaluates a standalone [READ] block automatically and stages or sends slices.
  - async runInteractiveRead(block, opts = {}, onNotify = null) - Evaluates or re-reads a [READ] block interactively on button click.

### chatx/lib/javascript/mxy/chatx/RefusalStrikeLedger.js (307 lines, 14,402 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestRefusalStrikeLedger.js))

- Summary: Tracks zero-code refusal-stub strikes per chat scope and formats same-model retries.
- Class RefusalStrikeLedger - Classifies zero-code refusal stubs, persists per-scope strikes, and builds same-model retry drafts.
  - static getRetryDelayMs(strike = 1) - Returns the same-model retry backoff delay in ms for strike 1..3, or null when exhausted.
  - static getStrike1Routing(strike = 1) - Returns a fresh copy of same-model refusal retry routing metadata for strike 1..3.
  - static computeJitteredBackoffMs({ strike = null, minMs = undefined, maxMs = undefined, rngFn = Math.random, } = {}) - Computes a strike-indexed or bounded jittered backoff delay in milliseconds.
  - static isRefusalText(text = "") - Returns true when plain non-code text is a short canned refusal stub.
  - static isWipedH1Stub(text = "", opts = {}) - Returns true when text is a single-line <= 120-char H1 heading stub without prose or blocks.
  - static isStage0Discovery(promptText = "", opts = {}) - Returns true when promptText or opts represents an active Stage-0 discovery turn.
  - static isCorpusContext(promptText = "", opts = {}) - Returns true when promptText or sprint options represent a corpus sprint or transcription run.
  - static isRefusalTurn(turn, outsidePreText = "") - Returns true when a settled turn contains a zero-code canned refusal stub.
  - static loadMap(sessionStore, targetMap) - Hydrates persisted scope strike records from sessionStore into targetMap.
  - static saveMap(sessionStore, targetMap, maxEntries = 12) - Trims and persists scope strike records from targetMap into sessionStore.
  - static migrateScope(targetMap, fromKeys = [], toScope = "") - Migrates root /app strike entries onto a newly assigned /app/chat_id scope.
  - static recordStrike(tracker, turnNumber) - Records an idempotent refusal strike for turnNumber in tracker's active scope.
  - static clearAfterTurn(tracker, turnNumber) - Clears recorded refusal strikes once a later turn settles with valid output.
  - static buildVerdict(tracker, turn, snapshot = null) - Builds the classifyTurnFailure REFUSAL_STUB verdict for a zero-code refusal turn.
  - static resolveState(turn, verdict, outsidePreText, tracker = null, restOpts = {}) - Resolves refusal-strike routing metadata for resolveTurnRecoverySpec.
  - static formatRetryDraft(cleanPrompt = "", emitTargetSentence = "", opts = {}) - Formats a same-model refusal recovery prompt for discovery, corpus, or code turns.

### chatx/lib/javascript/mxy/chatx/RelayAttachMapper.js (100 lines, 4,144 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestRelayAttachMapper.js))

- Summary: Maps claimed /composer-queue items into EXECUTE_ATTACH_WORKFLOW requests.
- Class RelayAttachMapper - Resolves window geometry, model, and tier routing for new-chat relay items.
  - static isNewChatTarget(item = {}) - Returns true when a claimed queue item spawns a new tab or right-docked window.
  - static resolveWindowSpawn(item = {}) - Computes target, spawnMode, and optional windowBounds for new-chat launches.
  - static buildAttachRequest(item = {}, prepared = {}, opts = {}) - Builds an EXECUTE_ATTACH_WORKFLOW payload forwarding window, model, and tier fields.

### chatx/lib/javascript/mxy/chatx/ResponseActionBarController.js (168 lines, 6,767 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestResponseActionBarController.js))

- Summary: Renders data-gemx-injected 1-click Copy Raw MD and Copy 4-Tick Fence controls on turn bars.
- Class ResponseActionBarController - Injects reusable Copy Raw MD and Copy 4-Tick Fence turn action controls inside Gemini chats.
  - constructor(opts = {}) - Binds DOM document, window/navigator clipboard seams, and HUD notification callback.
  - static shouldDecorateTurn(turn) - Returns true when turn is settled and exposes an appendable response container.
  - static resolveBarHost(turn) - Resolves the native message-actions container when available, else turn.responseEl.
  - async copyTurnAction(turn, actionId = GeminiResponseActionBar.ACTION_IDS.COPY_RAW_MD, opts = {}) - Extracts raw or >= 4-tick fenced turn Markdown, copies it to clipboard, and emits notice.
  - decorateTurn(turn, opts = {}) - Mounts or updates the 1-click Copy Raw MD and Copy 4-Tick Fence bar for one turn.
  - decorateTurns(turns = [], opts = {}) - Decorates all settled turns in turns with Copy Raw MD and Copy 4-Tick Fence bars.

### chatx/lib/javascript/mxy/chatx/RetryDraftFormatter.js (168 lines, 7,250 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestRetryDraftFormatter.js))

- Summary: Formats aborted-turn retry drafts with short-stub suppression and truthful
- Class RetryDraftFormatter - Formats aborted-turn continuation drafts and suppresses short wiped pre-fence stubs.
  - static isCannedErrorText(rawText = "") - Returns true when text is a canned platform error or Gemini-said error stub.
  - static stripCannedErrorLines(rawText = "") - Strips leading or standalone canned error and Gemini-said stub lines from text.
  - static hasUnclosedModeBTag(rawText = "") - Returns true when rawText contains an unclosed Mode B tag or unclosed code fence.
  - static isShortWipedStub(preCodeProse = "", opts = {}) - Returns true when preCodeProse is a short wiped pre-fence stub without unclosed Mode B tags.
  - static formatFailureReason(reasonLabel = "", reasonCode = "") - Resolves a truthful human-readable failure reason from reasonLabel or reasonCode.
  - static formatPhaseTarget({ originalPrompt = "", batchId = "", sprintController = null, isStage0Discovery = undefined, isCorpus = undefined, kind = "", } = {}) - Resolves the exact phase-target instruction sentence for discovery, corpus, batch, or standalone turns.
  - static buildRetryDraft({ originalPrompt = "", preCodeProse = "", thoughtSummary = "", batchId = "", refusalStub = false, reasonCode = "", reasonLabel = "", sprintController = null, isStage0Discovery = undefined, isCorpus = undefined, kind = "", hasExplicitStreamError = false, } = {}) - Builds a clean resend for short wiped stubs or a truthful continuation draft for preserved output.

### chatx/lib/javascript/mxy/chatx/RetryFileSpecRelay.js (245 lines, 9,448 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestRetryFileSpecRelay.js))

- Summary: Preserves, deduplicates, and forwards model, tier, and fileSpecs across aborted-turn retries.
- Class RetryFileSpecRelay - Relays uncommitted retry fileSpecs and model/tier routing onto aborted-turn retries.
  - static normalizeFileSpecs(rawSpecs = []) - Clones and filters valid fileSpec objects while deduplicating by path or filename.
  - static collectCandidateSpecs({ spec = null, lastOut = null, pendingOutbound = null, targetTurn = null, stagedTurnFileSpecs = null, seedFileSpecs = null, hasPlan = false, recoveryTracker = null, readController = null, probeController = null, turnNumber = 1, scope = null, } = {}) - Collects candidate uncommitted fileSpecs from spec, outbound records, turn, and trackers.
  - static buildAbortedRetryForwardOpts({ spec = null, snap = null, turn = null, sprintController = null, tracker = null, readController = null, probeController = null, injector = null, turns = null, fileSpecs = null, model = "", modelSlug = "", tier = "", allowFamilySwitch = undefined, committedUploadNames = null, filterSpecsFn = null, } = {}) - Collects model, tier, allowFamilySwitch, and uncommitted fileSpecs for aborted-turn retries.
  - static resolveForController(ctrl, lastOut = null, targetTurn = null, extraSpec = null) - Resolves uncommitted retry fileSpecs for a SprintController aborted turn.
  - static forwardToStep(stepSpec = {}, sourceOrSpecs = null) - Returns a shallow copy of stepSpec with deduplicated fileSpecs forwarded from sourceOrSpecs.

### chatx/lib/javascript/mxy/chatx/SeedHudRenderer.js (663 lines, 28,189 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSeedHudRenderer.js))

- Summary: 3-Tier Quick-Seed HUD & Drawer Renderer for gemx (v1.11.0).
- Class SeedHudRenderer - Renders the 3-tier Quick-Seed launcher drawer and dispatches /seed-preset workflows.
  - constructor(opts = {}) - Initializes Quick-Seed state, storage persistence, DOM factory, and bridge bindings.
  - static getStyles() - Returns Shadow-DOM CSS rules for the 3-tier Quick-Seed drawer controls.
  - mountRailButton(railEl, beforeEl = null, onToggle = null) - Mounts the canonical Seed button onto the GemX top-right HUD rail.
  - syncRailState(drawerMode = null) - Synchronizes active highlight state on the Seed HUD rail button.
  - async loadPersistentState() - Loads persisted Quick-Seed selections and steeringNote from chrome.storage.local.
  - async savePersistentState() - Persists Quick-Seed selections and steeringNote into chrome.storage.local.
  - async refreshPresets(force = false) - Fetches available project and workflow presets (including rfq tier) from GET /presets.
  - static formatTierLabel(tier = "") - Formats a Quick-Seed tier slug into its selector option label.
  - getAvailableTiersForProject(project = this.selectedProject) - Returns ordered Quick-Seed tiers supported by project (filtering rfq to RFQ campaigns).
  - getSelectedPreset() - Returns the active preset descriptor matching current project/tier or workflow selection.
  - formatPreflightSummary(preset = this.getSelectedPreset()) - Formats a concise file-count and KV token preflight summary string for preset.
  - async launchSelectedPreset(opts = {}) - Packs the selected preset via POST /seed-preset and stages or launches the target chat.
  - async launchAuditSprints(opts = {}) - Launches the 1-click Audit Sprints workflow backed by the <=120 KB delta bundle.
  - renderSeedDrawer(drawerTitleEl, drawerBodyEl) - Renders the 3-Tier Quick-Seed Launcher controls into the GemX inspector drawer.

### chatx/lib/javascript/mxy/chatx/SelectionGuard.js (255 lines, 11,231 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSelectionGuard.js))

- Summary: Shared selection-freeze detector, inert/aria-hidden focus guard, and 1-click error copy helper.
- Class SelectionGuard - Detects active GemX text selections and guards HUD focus/inert transitions.
  - static containsNode(container, node) - Returns true when node is equal to or nested inside container across DOM/Shadow trees.
  - static isGemxNode(node) - Returns true when node lies inside #wmc-gemx-root or any GemX-injected bar, card, or banner.
  - static syncAriaHiddenWithInert(containerEl, hidden, doc = globalThis.document) - Blurs focused descendants and syncs inert before aria-hidden.
  - static collectSelections(doc = globalThis.document, shadowRoot = null, win = globalThis.window, rootHint = null) - Collects distinct non-collapsed Selection objects across shadowRoot, document, and window.
  - static hasSelectionIn(targets, doc = globalThis.document, shadowRoot = null, win = globalThis.window) - Returns true when a non-collapsed selection is anchored inside targetEl (or array of targets).
  - static hasActiveGemxSelection(doc = globalThis.document, shadowRoot = null, win = globalThis.window) - Returns true when any non-collapsed selection is anchored inside any GemX HUD or Mode B node.
  - static async copyText(text, opts = {}) - Copies text to clipboard via navigator.clipboard.writeText with execCommand('copy') fallback.
  - static createCopyErrorButton(doc = globalThis.document, errorText = "", opts = {}) - Creates a 1-click 'Copy Error' button for red Mode B error banners and cards.
  - static buildErrorBanner(doc = globalThis.document, errorText = "", opts = {}) - Builds a selectable red Mode B error banner containing errorText and a 1-click Copy Error button.

### chatx/lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js (430 lines, 13,764 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestServiceWorkerImportVerifier.js))

- Class ServiceWorkerImportVerifier - Verifies MV3 service-worker transitive ES6 modules contain zero dynamic import() calls.
  - static tokenizeModuleSource(sourceText = "") - Tokenizes ES6 source while skipping comments, strings, templates, and regex literals.
  - static inspectSourceImports(sourceText = "", relPath = "module.js") - Extracts static ES6 import/export specifiers and dynamic import() violations from source.
  - static verifyServiceWorkerGraph(projectRoot, opts = {}) - Traverses manifest.background.service_worker and transitive ES6 imports fail-closed.

### chatx/lib/javascript/mxy/chatx/SprintArchetypeHelper.js (445 lines, 18,950 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintArchetypeHelper.js))

- Class SprintArchetypeHelper - Provides sprint archetype badges, design decision drawer helpers, and corpus-hook seams.
  - static resolveKind(specOrState = null, fallback = "impl") - Normalizes a sprint kind token to impl, design, corpus, or audit (or fallback).
  - static describeKindBadge(specOrKind = null) - Returns compact UI badge metadata {kind, label, icon, fg, bg, border, title} for kind.
  - static createKindBadgeEl(doc, specOrKind = null) - Builds a styled compact kind badge span element using doc.createElement.
  - static selectSeedTemplateKey(specOrKind = null, opts = null) - Selects canonical prompt key ('sprint_design', 'sprint_recon', or 'sprint_plan').
  - static selectReconTemplateKey(specOrKind = null) - Selects the lean Turn-1 Recon template key ('sprint_design' for design, else 'sprint_recon').
  - static buildFallbackDesignPrompt(taskDescription = "", customTemplates = null) - Renders collaborative design sprint prompt via PromptCatalog.
  - static isDesignBlockedForYolo(specOrState = null) - Returns true when specOrState represents a collaborative kind==='design' workflow.
  - static isPreSeededCorpusManifest(specOrPlan = null) - Returns true when manifest is a pre-seeded kind==='corpus' batch plan bypassing discovery/tests.
  - static resolveBatchHook(batch = null, plan = null) - Resolves effective validated post_batch_hook slug for a batch or enclosing plan, or null.
  - static enrichParsedAttachEntry(rawJson = "", parsedRes = {}) - Enriches a parsed [ATTACH] result with validated kind, post_batch_hook, and design locks.
  - static enrichDiscoverySeedState(seedState = {}, directive = {}) - Applies kind, design manual autonomy, corpus defaults, and post_batch_hook onto a discovery seed state.
  - static extractDesignDecisions(turns = []) - Extracts Open P{t}.{k} questions vs. Locked Design Decisions across conversation turns.
  - static buildImplHandoffSeed(specOrState = {}, decisions = { open: [], locked: [] }) - Builds a clean-room kind==='impl' Stage-0 seed manifest from a locked design sprint.
  - static renderDesignDecisionsSection(doc, specOrState = null, turns = [], onSpawnImpl = null) - Renders the Open vs. Locked Design Decisions section and 1-click impl handoff button.
  - static async invokePostBatchHook(bridge, payload = {}) - Invokes POST /corpus-hook on localhost:8766 when batch or plan defines post_batch_hook.

### chatx/lib/javascript/mxy/chatx/SprintAudioNotifier.js (487 lines, 18,786 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintAudioNotifier.js))

- Summary: Zero-asset Web Audio sprint chimes, MV3 notifications, and Sound pill.
- Class SprintAudioNotifier - Synthesizes Web Audio sprint chimes, MV3 notifications, and Sound pill.
  - constructor(opts = {}) - Initialize sound state, Web Audio factory, storage, and transition state.
  - static getStyles() - Return Shadow-DOM CSS rules for the Sprint Drawer Sound ON/MUTE pill.
  - static formatPillLabel(enabled = true) - Format persistent Sprint Drawer pill text as Sound: ON or Sound: MUTE.
  - static isActiveStatus(status = "") - Return true when status represents active sprint execution.
  - static classifyTransition(prevStatus = "", nextStatus = "", opts = {}) - Classify a status change into alert, complete, or null.
  - async loadPersistentSetting() - Load persisted sprintSoundEnabled setting from chrome.storage.local.
  - async setSoundEnabled(enabled, persist = true) - Update sprintSoundEnabled state, sync pill UI, and persist to storage.
  - async toggleSoundEnabled() - Flip sprintSoundEnabled between ON and MUTE and notify the operator.
  - syncPill(pillEl = this._pillEl) - Synchronize label, classes, and aria-pressed on a Sound pill button.
  - playChime(kind = "alert") - Synthesize 3-tone descending alert or 2-tone ascending completion chime.
  - observeSprintState(state = null, ctrl = null) - Evaluate sprint state transitions and fire chimes plus MV3 notifications.
  - notifyRunnerError(errorText = "", state = null) - Trigger 3-tone alert chime and MV3 notification on active runner error.
  - static mountDrawerHeaderPill(renderer, yoloLbl = null, drawerTitleEl = null) - Mount or refresh the persistent Sound ON/MUTE pill in Sprint Drawer.
  - static handleBackgroundMessage(msg, sender, sendResponse, chromeApi = globalThis.chrome, composerRelay = null) - Dispatch MV3 chrome.notifications alerts and tab focus in background.js.

### chatx/lib/javascript/mxy/chatx/SprintBatchHydrator.js (740 lines, 53,353 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintBatchHydrator.js))

- Summary: One-turn sprint batch file hydrator, >= 12 KB read-pack attachment adapter,
- Class SprintBatchHydrator - Pre-attaches missing batch expected_files, wires read packs, and filters stale unapplied blocks.
  - static deriveLibCounterpartPath(relPath = "") - Derives the 1:1 lib/ counterpart path for a s/tests/lib/ TestClass workspace path, or null.
  - static prioritizeAndCapBatchFiles(relPaths = [], { expectedFiles = [], priorBatchFiles = [], bytesByLow = null, maxPackBytes = SprintBatchHydrator.MAX_HYDRATE_PACK_BYTES } = {}) - Order batch, config, counterpart, and prior files within maxPackBytes.
  - static normalizeRelPath(rawPath = "") - Normalizes a workspace-relative path to clean forward-slash notation.
  - static collectMissingBatchFiles(batch = null, { ledger = null, workspaceFiles = [], preflightFiles = [], targetProjects = [], promptText = "", existingFileSpecs = [], priorBatchFiles = [], maxPackBytes = SprintBatchHydrator.MAX_HYDRATE_PACK_BYTES, maxSingleFileBytes = SprintBatchHydrator.MAX_FULL_HYDRATE_FILE_BYTES, maxCounterpartBytes = SprintBatchHydrator.MAX_COUNTERPART_BYTES, ignoreActiveBaseHashes = false } = {}) - Collect unattached expected, config, harness, ref, and prior files.
  - static collectHandoffTargetFiles(plan = null, { remainingManifest = null, workspaceFiles = [], completedBatchIds = [], verifiedBatchFiles = [], priorBatchFiles = [] } = {}) - Collects deduplicated prior-batch, remaining-batch, and 1:1 counterpart handoff paths.
  - static formatHydratePackName(sprintId = "", batchId = "b") - Formats a deterministic <= 20-char hydrate pack filename strictly from sprintId and batchId.
  - static registerHydratedSpecs(fileSpecs = [], { injector = null, compactionGuard = null } = {}) - Register packed or individual fileSpecs onto injector and compactionGuard.
  - static extractReadPackSpecs(readData = null, { injector = null, compactionGuard = null } = {}) - Extracts and registers >= 12 KB read_slices_pack.txt file_specs from POST /read-files data.
  - static injectPreBatchContract(promptText = "", contractMarkdown = "") - Injects a backtick-free Pre-Batch Mechanical Contract block idempotently into promptText.
  - static async hydrateBatchStepSpec(ctrl, stepSpec, provenance = {}) - Packs unattached expected_files (<= 180 KB) and injects the Pre-Batch Mechanical Contract.
  - static async hydrateRetryStepSpec(ctrl, stepSpec, provenance = {}, opts = {}) - Re-hydrates unattached expected_files (<= 180 KB) for Batch-1, split_current, or aborted/HARD-STOP retries.
  - static extractBlockTargetPaths(block = null) - Extracts normalized target paths touched by a Mode B FILE or PATCH block.
  - static partitionUnappliedBlocks(turns = [], { minTurn = 0, lastProcessedTurnNumber = 0, lastProcessedTurnSig = "", startHereWatermarkTurn = 0, skippedBlockIds = null, verifiedRels = [], hasAppliedFn = null, quarantinedIds = null, pendingQuarantineBlockId = null, inFinalAllGate = false, awaitingInitialStageCommit = false } = {}) - Partitions settled unapplied blocks into fresh replayable items vs stale superseded blocks.
  - static resolveSupersededBlocks(ctrl, staleItems = []) - Marks stale superseded historical blocks resolved on SprintController.
  - static evaluateControllerUnappliedBlocks(ctrl, turns = null) - Evaluate controller unapplied blocks and resolve stale historical items.
  - static async invokeWaitStreamStep(ctrl, step = {}, runId = 0) - Resolve and invoke SprintController's WAIT_STREAM waiter via Reflect.apply.

### chatx/lib/javascript/mxy/chatx/SprintBatchTableView.js (266 lines, 12,850 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintBatchTableView.js))

- Summary: Renders the Sprint Drawer 6-column batch queue table with an 8ch word-wrapping
- Class SprintBatchTableView - Renders the Sprint Drawer batch table, Model column formatting, and batch routing ledger.
  - static getStyles() - Returns Shadow-DOM CSS rules for batch row states and the 8ch Model column.
  - static recordBatchRouting(ctrlOrState, batchId, routing = null) - Records actual executed or escalated routing metadata onto controller state for batchId.
  - static formatModelLabel(routing = null) - Formats routing into lowercase '<model> <level>' for gemini or '<family> <model> <level>' otherwise.
  - static resolveBatchRowVisualState(ctrl, manifestSprintId, batchId, batchIdx) - Resolves visual row status (QUEUED, ACTIVE, DONE, or SKIPPED) for a plan batch.
  - static resolveBatchRowRouting(ctrl, st, batch, rowState = "QUEUED") - Resolves actual executed/escalated routing for ACTIVE/DONE rows or planned routing for QUEUED rows.
  - static buildPlanBatchesTable({ doc, ctrl, st, onMutateDone = null, onNotify = null } = {}) - Builds the Sprint Drawer 6-column batch table with 8ch Model column and override buttons.

### chatx/lib/javascript/mxy/chatx/SprintCompletionAutomator.js (473 lines, 25,113 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintCompletionAutomator.js))

- Summary: Automates end-of-sprint sidebar renaming, final Harvest, title sync, and clean tab closure.
- Class SprintCompletionAutomator - Coordinates zero-monkey-work end-of-sprint rename, harvest, drawer controls, and tab closing.
  - constructor(opts = {}) - Initializes HUD, storage, bridge, harvester, and idempotent end-of-sprint tracking.
  - static formatCanonicalTitle(planOrState = null) - Formats canonical '<primary_project>: Sprint <sprint_id>' from a sprint plan or state.
  - static extractChatId(urlOrPath = "") - Extracts the lowercase Gemini chat_id from a URL or pathname, or empty string.
  - static isCompletionStatus(status = "") - Returns true when sprint status is AWAITING_MANUAL_ACTIONS or COMPLETED.
  - static isCleanCompletedWorker(state = null, manualActions = null) - Returns true when sprint state is COMPLETED with zero pending manual actions.
  - async loadSettings() - Loads persisted Auto-Close Clean Worker Tabs toggle from chrome.storage.local.
  - async setAutoCloseCleanWorkers(enabled, persist = true) - Updates and persists the Auto-Close Clean Worker Tabs preference.
  - async renameChatInSidebar(opts = {}, ctrl = null) - Renames Gemini's left-sidebar chat row to canonical title via MAIN-world runtime or MV3 relay.
  - async syncTitleForSprint(ctrl = null, opts = {}) - Pins document.title to canonical sprint title and triggers Turn-1 sidebar rename sync.
  - async closeCurrentTab(ctrl = null, opts = {}) - Requests MV3 background worker to close the current Gemini worker tab.
  - async runAutoFinish(ctrl, opts = {}) - Runs idempotent end-of-sprint sidebar rename, final Harvest, title sync, and clean auto-close.
  - async completeHarvestAndClose(ctrl, opts = {}) - Completes host gate if needed, runs final Harvest + canonical title sync, and closes tab.
  - mountDrawerControls(drawerBodyEl, ctrl, opts = {}) - Mounts the Complete, Harvest & Close Tab button and Auto-Close toggle into Sprint Drawer.
  - static getMainWorldSidebarRenameRunner() - Returns a zero-closure MAIN-world sidebar rename runner for MV3 executeScript fallback.
  - static handleBackgroundMessage(msg, sender, sendResponse, ctx = {}) - Handles GEMX_CLOSE_CURRENT_TAB and GEMX_RENAME_CHAT_SIDEBAR in the MV3 service worker.

### chatx/lib/javascript/mxy/chatx/SprintContextGate.js (718 lines, 33,365 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintContextGate.js))

- Summary: Context-window soft/hard gate evaluator, 1-turn lease handler, fresh-chat handoff
- Class SprintContextGate - Evaluates sprint context/turn gates, 1-turn leases, handoff packs, and driver errors.
  - static computeByteCeilingHint(gear = "MED", ledger = null) - Computes the recommended visible Mode B output ceiling hint for gear and context band.
  - static hasExplicitDataOnlyContextBypass(primarySpec = null, fallbackSpec = null) - Returns true when spec has max_discovery_turns == 0, all batches run_tests == false, and explicit context_files.
  - static isDataOnlyContext(primarySpec = null, fallbackSpec = null) - Returns true when a seed, plan, or remaining manifest qualifies for data-only pack bypass.
  - static buildSeedPackFiles({ seed, workspaceFiles = [], maxBytes = SprintPackPruner.CONTINUATION_PACK_CAP_BYTES, } = {}) - Resolves <=240 KB governance, project router, and context_files paths for a seed.
  - static collectPriorBatchFiles({ plan = null, workspaceFiles = [], completedBatchIds = [], verifiedBatchFiles = [], priorBatchFiles = [], } = {}) - Collects existing safe workspace paths created or modified in completed prior batches.
  - static buildHandoffPackFiles({ plan, remainingManifest, workspaceFiles = [], completedBatchIds = [], verifiedBatchFiles = [], maxBytes = SprintPackPruner.CONTINUATION_PACK_CAP_BYTES, } = {}) - Builds <=240 KB pruned continuation handoff inputs (routers + active batch k only).
  - static resolveMonotonicTurnCount(ctrl, explicitLedger = null) - Resolve monotonic turn watermark across KV, state, telemetry, and DOM.
  - static isOverContextGate(ctrl, opts = {}) - Return true when sprint hits compaction, Turn-24/28 gate, or context gate.
  - static pauseAtContextGate(ctrl, prefixNote = "", pendingOutbound = null) - Pause sprint at context/Turn-24 gate or run YOLO boundary handoff.
  - static async maybeAutoHandoffBeforeRepair(ctrl, opts = {}) - Auto-handoff YOLO sprints at Turn-24/28 or context gate pre-repair.
  - static evaluateLeaseEligibility(ledger, defaultHardWall = GemxConfig.SPRINT.HARD_WALL_TOKENS) - Evaluates whether a 1-turn lease is permitted (allowing Turn >= 24 below the 780k hard wall).
  - static async proceedOneMoreTurnHere(ctrl) - Grants a 1-turn and sticky intra-batch YELLOW lease below the 780k hard wall.
  - static recordDriverError(ctrl, err, runId = null) - Populates state.lastError, pauses the sprint, persists state, and notifies HUD on driver errors.
  - static async launchDriver(ctrl, initialStep) - Runs the sprint step loop inside a Web Lock while capturing uncaught errors into state.lastError.
  - static formatHandoffPackName(sprintId = "sprint", batchId = "next") - Formats a deterministic <= 20-char safe handoff pack_name strictly from sprintId and batchId.
  - static async spawnFreshChatAndContinue(ctrl) - Packs pruned active-batch sprint context (<=240 KB, >300 KB guarded) and spawns a fresh tab.

### chatx/lib/javascript/mxy/chatx/SprintController.js (3447 lines, 217,327 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintController.js) | Frozen Monolith: 0 net growth (ratchet <= 3765L))

- Summary: Autonomous full-lifecycle [SPRINT], [READ], & [SPRINT_UPDATE] state machine (gemx v1.8.0).
- Class SprintController - Orchestrates autonomous Stage-0 discovery, safe-branch batch execution, and disk reconciliation.
  - constructor(opts = {}) - Initializes sprint state machine, timeouts, and HUD callbacks.
  - static createDefaultState() - Returns clean IDLE default sprint state with activeModel and ledger.
  - static isBusyStatus(status) - Returns true when status represents an actively executing sprint step.
  - static isPausedStatus(status) - Returns true when status represents any paused or host-verification sprint gate.
  - static isHaltedStatus(status) - Returns true when status represents a hard-halted sprint state (HALTED_*).
  - static isActiveOrPausedStatus(status) - Returns true when status is either busy/running or paused.
  - static resolveStage4Scope(plan = null) - Resolves the scoped Stage-4 project target list and pill label for a runtime plan.
  - static buildStagedPromptToken(promptText = "", gear = "HIGH", outboundKind = "step", baseline = null) - Build deterministic whole-prompt and header hash token for staged prompts.
  - recordStagedComposerPrompt(promptText = "", opts = {}) - Records a GemX-staged prompt in state.stagedBySprintInComposer for native-Submit promotion.
  - isStagedSprintPrompt(promptText = "") - Returns true when promptText matches a GemX-staged sprint seed, batch, probe/read, or repair prompt.
  - promoteStagedComposerSend(promptText = "") - Promotes a natively submitted GemX-staged prompt into DISCOVERING or STREAMING instead of pausing.
  - isRunning() - Returns true if this SprintController is currently in a busy status.
  - isPaused() - Returns true if this SprintController is currently in a paused status.
  - isActiveOrPaused() - Returns true if this SprintController is either running or paused.
  - isDiscovering() - Returns true when running or holding an unlocked Stage-0 discovery seed.
  - hasPlan() - Returns true when a validated multi-batch runtime plan is loaded.
  - hasSeed() - Returns true when a Stage-0 seed manifest is loaded.
  - hasPlanOrSeed() - Return true when a runtime plan, empty update plan, or seed is loaded.
  - getCurrentBatch() - Return the active batch object, or null in Stage-4 gate or completion.
  - getRemainingBatches() - Returns remaining uncompleted batch objects starting at currentBatchIndex.
  - getManualActions() - Returns deduplicated post-sprint manual action items across state and plan.
  - static computeByteCeilingHint(gear = "MED", ledger = null) - Computes the recommended visible [FILE:...] byte ceiling hint for gear and context band.
  - static parseBlockSprintManifest(block) - Validates and extracts a Turn-0 [SPRINT] manifest from a capture block descriptor.
  - static buildSeedPackFiles(opts = {}) - Resolves lean governance, interface, inventory, and context_files paths for a Stage-0 seed.
  - static buildHandoffPackFiles(opts = {}) - Builds workspace file/bundle inputs for fresh-chat sprint continuation handoffs.
  - static buildSeedTaskDescription(seed) - Formats a Stage-0 seed specification into the Turn-0 planner TASK_DESCRIPTION block.
  - syncSessionScopeIfChanged() - Migrates or reloads session-scoped sprint state when Gemini navigates from /app to /app/<id>.
  - async loadSettings() - Loads yoloAutoStart and quota pause threshold overrides from chrome.storage.local.
  - async setYoloAutoStart(enabled) - Arms or disarms YOLO Turn-0 auto-start and persists the flag to chrome.storage.local.
  - getInteractiveProbeOptions(block) - Returns interactive ProbeCardController execution options bound to active sprint state.
  - async completeManualActionsGate(reason = "Host actions verified.") - Marks post-sprint host actions verified, updates SprintStateLedger, and completes the sprint.
  - async startSeedDiscovery(seedInput) - Starts Stage-0 bounded discovery and Turn-0 planning from a seed.
  - async seedDiscoveryFromLaunch(seedPayload = {}) - Hydrates a fresh tab with a Stage-0 seed launch and awaits Turn 1.
  - async maybeClaimPendingLaunch(statusData = null) - Atomically claims and launches any pending CLI sync_todos.py --sprint item in a fresh tab.
  - async startSprintFromManifest(manifestInput, opts = {}) - Initializes runtime plan state, registers SprintStateLedger, and launches Batch 1 execution.
  - async startSprintFromBlock(block) - Validates and starts a sprint from a rendered Turn-0 [SPRINT] block.
  - async evaluateTurnZeroYolo(turns = [], opts = {}) - Auto-starts a newly settled Turn-0 [SPRINT] manifest when YOLO Auto-Start is armed.
  - pauseSprint(reason = "Sprint paused by user.") - Pauses the active sprint loop cleanly, unregisters heartbeats, and records reason.
  - pauseForCompaction(reason = "KV compaction detected — click Rescue & Handoff.", meta = null) - Halts the active sprint loop immediately under PAUSED_COMPACTED when KV eviction or missing proof is detected.
  - pauseForManualUserSend(promptText = "") - Pauses an actively running sprint when a non-staged manual user prompt is sent in the composer.
  - stopSprint(reason = "Sprint stopped by user.") - Stops the active sprint, unregisters heartbeats, and clears runtime plan/seed state.
  - resetSprint() - Resets sprint controller state completely back to IDLE and unregisters heartbeats.
  - async onHeartbeatTick(tickMsg = {}) - Handles MV3 service-worker heartbeat wake ticks and quota window auto-resume.
  - async mutateSprintBatch(action, batchSelector) - Applies Start Here, Mark Done, or Skip Batch overrides locally and on SprintStateLedger.
  - async resumeFromQuotaOverride(stripGearTag = false) - Submits a staged unsent prompt after a 1-click quota override.
  - applyServerSprintUpdates(sprintUpdates = []) - Applies validated server sprint_updates payloads onto the active runtime plan and manual actions.
  - async notifyManualBlockResolved(block, ingestData) - Resumes sprint continuation automatically after manual Apply, Force Overwrite, 422, or Quarantine promote.
  - async notifyProbeCompleted(eventPayload = {}) - Resumes stream monitoring after an interactive [PROBE] or [READ] Run & Send completes during a sprint.
  - async proceedOneMoreTurnHere() - Grants a 1-outbound-turn context lease at >= 750k or Turn >= 24 below the 780k hard wall.
  - async spawnFreshChatAndContinue() - Packs remaining sprint context and spawns one fresh Gemini tab.
  - async focusContinuationTab(explicitTabId = null) - Focuses the spawned continuation tab (state.handoffTabId) via GEMX_FOCUS_TAB.
  - async seedStateFromHandoff(seedPayload = {}) - Hydrates a fresh tab from a handoff payload, delegating Stage-0 seeds to seedDiscoveryFromLaunch.
  - async resumeSprint() - Reconciles SprintStateLedger, disk hashes, and DOM blocks and resumes cleanly.

### chatx/lib/javascript/mxy/chatx/SprintCorpusWaveHydrator.js (439 lines, 20,292 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintCorpusWaveHydrator.js))

- Summary: Pre-seeded [SPRINT] corpus wave normalizer and per-batch /raw-file hydrator.
- Class SprintCorpusWaveHydrator - Hydrates pre-seeded corpus [SPRINT] waves and per-batch media inputs.
  - static extractStandaloneSprintJson(rawPrompt = "") - Extracts standalone [SPRINT] JSON text from prompt, or null.
  - static detectPreSeededManifest(itemOrPrompt = null) - Detects a pre-seeded max_discovery_turns=0 [SPRINT] manifest.
  - static toBinaryFileSpec(rawEntry) - Normalizes a binary path or /raw-file object into a lightweight binary descriptor.
  - static partitionBatchInputEntries(inputEntries = []) - Partitions batch input_files into text paths and binary specs.
  - static prunePriorBatchInputSpecs(plan, batch, fileSpecs = []) - Prunes prior-batch binary input specs not used by the active batch.
  - static filterPendingBatchInputs(batch = null, { attachedLow = null, mergedSpecs = [], rawLedger = null } = {}) - Filters batch input entries down to unattached paths and media specs.
  - static async hydrateSpecsForTransport(fileSpecs = [], bridge = null, opts = {}) - Keeps binary specs as slim IPC-safe descriptors unless eagerFetch is set.
  - static async hydrateBatchInputSpecs(batch = null, { sprintId = "", bridge = null, packSharedFiles = [], existingFileSpecs = [], provenance = {}, opts = {} } = {}) - Packs text inputs and hydrates per-batch /raw-file media specs.
  - static buildSeedSprintState(manifest, { plan = null, prompt = "", gear = "", packName = "", fileSpecs = [], shouldSend = true } = {}) - Builds seedSprintState for direct EXECUTE_SPRINT_HANDOFF launch.
  - static async prepareRelayQueueItem(item = {}, bridge = null, opts = {}) - Normalizes and hydrates a claimed /composer-queue sprint item.

### chatx/lib/javascript/mxy/chatx/SprintDiscoveryCoalescer.js (718 lines, 31,362 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintDiscoveryCoalescer.js))

- Class SprintDiscoveryCoalescer - Coalesces SprintController READ and PROBE discovery turns into single-pack POST /probe calls.
  - static clampTurnNumber(rawTurn, fallback = 1) - Clamps rawTurn to a positive integer >= 1 using fallback when invalid.
  - static resolveTurnNumber(blocks = [], turns = [], fallback = 1) - Resolves a positive 1-indexed turn number across capture blocks, turns, or fallback.
  - static stripLeadingGearHeader(rawReply = "") - Strips a leading slash model header or [XHIGH|HIGH|MED|LOW|NONE] gear line from reply text.
  - static resolveBlueprintFollowupRouting(seed = {}, opts = {}) - Resolves Turn-2 Blueprint discovery follow-up routing switching Carbon-T1 Recon to 4 Neon HIGH.
  - static resolveNextFilePadId(guardOrLedger = null) - Resolves next monotonic F{n} file-pad ID from compactionGuard or ledger, defaulting to F1.
  - static ownsYoloTab(ctrl, turns = null) - Returns true when ctrl owns an active or Turn-0 YOLO sprint plan or Stage-0 seed on the tab.
  - static countConsecutiveReadTurns(turns = [], currentBlocks = null) - Counts contiguous trailing pure discovery READ turns across turns and optional currentBlocks.
  - static appendReadConvergenceNudge(promptText = "", opts = {}) - Appends consecutive-READ convergence nudge via PromptCatalog.
  - static collectTurnDiscovery(captureBlocks = [], explicitReadPaths = null) - Extracts readBlocks, probeBlocks, emailReadBlocks (excluding EMAIL_DRAFT), and capped readPaths.
  - static markBlocksEvaluated(ctrl, readBlocks = [], probeBlocks = [], opts = {}) - Marks READ, PROBE, and EMAIL_READ blocks evaluated across discovery controllers.
  - static normalizeAndCoalesceSpecs(rawSpecs = [], replyText = "", turnNumber = 1, scopeHint = "/app", opts = {}) - Normalizes t0 pack names to turn >= 1 and coalesces multiple packs into discovery_t{turn}_{scope6}.txt.
  - static async executeCoalescedProbe(ctrl, opts = {}) - Executes a coalesced READ+PROBE+EMAIL_READ discovery turn via POST /probe with fallbacks.
  - static async executeCoalescedEmailRead(ctrl, opts = {}) - Executes standalone EMAIL_READ discovery blocks (excluding EMAIL_DRAFT) with > 12 KB pack coalescing.

### chatx/lib/javascript/mxy/chatx/SprintDuplicateLaunchGuard.js (413 lines, 21,084 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintDuplicateLaunchGuard.js))

- Summary: Duplicate RUNNING and COMPLETED sprint_id launch guard and tab-focus helper.
- Class SprintDuplicateLaunchGuard - Guards Attach and Sprint HUD cards against duplicate sprint launches.
  - static classifySprintStatus(rawStatus = "") - Classify a sprint status token into RUNNING, COMPLETED, or null.
  - static parseTabId(rawTabId = null, rawSessionId = "") - Extract a positive integer Chrome tabId from rawTabId or sessionId.
  - static extractAttachSprintId(directive = null, effectivePrompt = "", effectiveGear = "HIGH", buildSeedFn = null) - Resolve target sprint_id for an ATTACH directive, skipping handoffs.
  - static collectStatusRecords(statusData = null, targetSprintId = "", sourceLabel = "status") - Collect matching sprint status records and tab maps from GET /status.
  - static evaluateLaunchSync(opts = {}) - Synchronously check local SprintController and cached bridge status.
  - static async evaluateLaunch(opts = {}) - Check local state, GET /status, and /sprint-ledger for duplicates.
  - static async focusRunningTab({ tabId = null, chatScope = "", sprintId = "", runtimeMessenger = null, bridge = null } = {}) - Focus an existing running sprint tab via GEMX_FOCUS_TAB or bridge.
  - static clearAttachGuardState(state) - Clear duplicate-launch guard fields on an AttachCardController card.
  - static async guardAttachExecution(attachCtrl, block, state, opts = {}, onNotify = null) - Evaluate and populate duplicate-launch guard state for executeAttach.
  - static getCardGuardSig(renderer, blockId = "") - Build a deterministic render signature segment for a HUD card guard.
  - static guardHudCardAction(renderer, block, sprintId, actionMode = "new_tab", opts = {}) - Guard SprintHudRenderer new-tab or in-tab launches against duplicates.
  - static renderCardGuardBanner(renderer, panel, block, onForceInTab = null) - Render inline Focus Running Tab and Force Re-Launch controls on card.

### chatx/lib/javascript/mxy/chatx/SprintEntropyBatchAdvisor.js (271 lines, 14,614 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintEntropyBatchAdvisor.js))

- Summary: Calibrates 80-90% entropy batch budgets, K-leaf splits, & [OO-HEADROOM] headers.
- Class SprintEntropyBatchAdvisor - Wraps read-only common sprint validators with entropy sizing, K-leaf checks, and headroom stamps.
  - static supportsHeadroomHeader(rawPath = "") - Returns true when rawPath ends in .py, .js, .mjs, or .cjs (ignoring #Symbol suffixes).
  - static formatHeadroomTag(currentLines = 0, maxLines = SprintEntropyBatchAdvisor.MAX_OO_LINES) - Formats '[OO-HEADROOM: {current} / 750L (...)]' or FROZEN MONOLITH at >=750 lines.
  - static resolveValidatorFileCap(relPaths = []) - Resolves the 6-file or 8-file config-weighted ceiling via read-only SprintManifestValidator.
  - static estimateEntryOutputBytes(entry = {}) - Estimates visible Mode B output bytes for one inspected or workspace file descriptor.
  - static calibrateBatch(fileEntries = [], { gear = "MED", consecutiveStreamDrops = 0 } = {}) - Calibrates 80-90% turn-capacity visible KB and file-count targets by task entropy.
  - static partitionKLeafBatches(fileEntries = [], opts = {}) - Partitions active batch entries into K right-sized leaf batches in one shot.
  - static validateSingleShotSplit(rawUpdate = {}, fileEntries = [], opts = {}) - Validates a split_current update via common normalizers and rejects degenerate 2-way tails.
  - static injectStreamDropAdvisory(promptText = "", drops = 0, batchId = "", chatScope = "") - Injects >=2 consecutive ERROR_STREAM step-down advisory via catalog.
  - static buildLineCountLookup(preflightFiles = [], workspaceFiles = [], fileSpecs = []) - Builds a lowercase rel_path -> line-count map across preflight files, workspace files, and specs.
  - static stampHydratedTextHeaders(rawText = "", linesByLow = null) - Stamps [OO-HEADROOM] onto .py/.js/.mjs/.cjs pack banners and inline slice headers.
  - static stampHydratedSpecs(fileSpecs = [], linesByLow = null) - Stamps [OO-HEADROOM] onto hydrated text pack fileSpecs in a non-mutating copy.

### chatx/lib/javascript/mxy/chatx/SprintExecutionGatekeeper.js (661 lines, 49,034 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintExecutionGatekeeper.js))

- Summary: Collaborator enforcing sprint batch file progress, test receipts, Mode B badges, & Stage-4 gates.
- Class SprintExecutionGatekeeper - Evaluates batch file progress, per-project test receipts, failure-log staging, & Stage-4 completion.
  - static resolveBridgeProvenance(ctrl) - Resolves effective sessionId, tabId, chatScope, and sprintId provenance from a SprintController instance.
  - static resetBatchGateProgress(state, nextBatchId = null, ctrl = null) - Reset per-batch file progress, repair counters, and OO-Trim state.
  - static evaluateIncompleteBatchFiles(ctrl) - Evaluate incomplete expected_files and rescue settled blocks pre-pause.
  - static verifyProjectTestReceipts(targetProjects = [], testResult = null) - Verify overall test ok status and per-project project_results receipts.
  - static stampDiscoveryBlocks(ctrl, blocks = [], phase = "running", kindLabel = "READ/PROBE", errText = "") - Stamp Mode B execution receipts onto automated READ and PROBE blocks.
  - static recordBatchAppliedBlocks(ctrl, blocks = [], countsSummary = "") - Record block IDs and channel summaries applied during the active batch.
  - static updateBatchTestBlockBadges(ctrl, phase = "running", projectLabels = []) - Update Mode B bars of applied batch blocks with live Seatbelt status.
  - static async handleFailedTestGate(ctrl, { gateKind, gateLabel, batchId, testResult, extraFailedProjects = [] }) - Build a chat-scoped test-repair turn, Turn-24 handoff, or rescue.
  - static buildActiveStreamBaseline(turns = [], lastTurn = null, nowTs = Date.now()) - Construct a live-stream baseline anchored to prevModelCount.
  - static async detectActiveStreamForResume(ctrl, turns = [], lastTurn = null) - Detect an in-flight turn stream and arm SprintController into STREAMING.
  - static buildStage4VerificationPrompt(plan = null, manualActions = []) - Build unsent Stage-4 Host Action Verification Prompt via catalog.
  - static resolveStage4TargetProjects(plan = null) - Resolve scoped Stage-4 projects from target_projects and batches.
  - static collectBatchChangedFiles(ctrl, batch = null) - Collect deduplicated changed_files for intermediate batch test gates.
  - static async runStage4FinalAllGate(ctrl) - Run the strict Stage-4 Seatbelt test gate and route host verification.
  - static syncPlanWithServerUpdates(ctrl, sprintUpdates = [], serverLedger = null, opts = null) - Synchronize runtime sprint plan batches and manual actions with server.
  - static async handleResumeSyncHalt(ctrl, syncRes, turns = []) - Route a Resume ingest halt into a 1-round Quarantine repair or draft.

### chatx/lib/javascript/mxy/chatx/SprintHandoffRecoveryHelper.js (716 lines, 32,726 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintHandoffRecoveryHelper.js))

- Summary: Coordinates pre-gate Mode B draining, Turn-24/28 intra-batch debug leases,
- Class SprintHandoffRecoveryHelper - Manages Turn-28 leases, pre-gate drains, session backups, and stall recovery.
  - static isActiveIntraBatchWork(ctrl, opts = {}) - Return true when ctrl or opts is in active intra-batch repair or discovery.
  - static isGreenAndKvIntact(ctrl, explicitLedger = null) - Return true when retained context is < 650k GREEN and KV proof is intact.
  - static evaluateTurnAndContextGate(ctrl, opts = {}) - Evaluate Turn-24 batch-boundary soft gate and sticky/Turn-28 intra-batch leases.
  - static clearPostBatchLeaseState(state) - Clear intra-batch and sticky YELLOW lease flags on batch completion.
  - static async drainSettledBlocksBeforeContextGate(ctrl, opts = {}) - Drain and apply any unapplied settled Mode B blocks before context gates.
  - static formatPrePromotionSessionKey(tabId) - Format the tabId-isolated chrome.storage.session pre-promotion key.
  - static async savePrePromotionTabState(state, { tabId = null, scopePath = "", sessionArea = null, chromeApi = globalThis.chrome } = {}) - Save pre-promotion /u/{N}/app sprint state in session storage or fallback.
  - static async loadPrePromotionTabState({ tabId = null, scopePath = "", sessionArea = null, chromeApi = globalThis.chrome, consumeOnPromoted = true, } = {}) - Load tabId-scoped pre-promotion sprint state after Cmd+R without pollution.
  - static async clearPrePromotionTabState({ tabId = null, sessionArea = null, chromeApi = globalThis.chrome, } = {}) - Remove tabId-scoped pre-promotion sprint state once promoted or stopped.
  - static isHandedOffParentState(ctrlOrState) - Return true when controller or state represents a handed-off parent tab.
  - static async respawnContinuationChat(ctrl) - Reconcile disk and respawn a fresh continuation chat from a parent tab.
  - static async reclaimAndResumeHere(ctrl, opts = {}) - Reclaim sprint ownership in a handed-off parent tab and resume execution.
  - static evaluateThinkingStall(poll = {}, tracker = {}, opts = {}) - Evaluate > 600s zero-output thinking stalls including vanished Stop buttons.
  - static async recoverThinkingStall(ctrl, stallInfo = {}, outboundCtx = null, opts = {}) - Auto-recover a > 600s thinking stall or passive stuck-stop turn without clicking Stop.

### chatx/lib/javascript/mxy/chatx/SprintHudRenderer.js (557 lines, 34,257 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintHudRenderer.js) | Frozen Monolith: 0 net growth (ratchet <= 1937L))

- Summary: Modular UI renderer for [SPRINT], Stage-0 [SPRINT] seeds, & [SPRINT_UPDATE] (gemx v1.8.0).
- Class SprintHudRenderer - Renders Shadow-DOM Sprint HUD controls, in-page Plan/Seed Cards, and Sprint Drawer.
  - constructor(opts = {}) - Binds DOM factory, SprintController, bridge/messenger relays, and HUD callbacks.
  - static hasActiveDrawerSelection(drawerEl, doc = globalThis.document, shadowRoot = null) - Returns true when shadowRoot or doc holds a non-collapsed selection inside drawerEl.
  - static formatDrawerTitle(state = null, { hasPlan = false, hasSeed = false } = {}) - Formats Sprint drawer header title with Safe-Branch Sprint prefix stripped.
  - static getStyles() - Returns Shadow-DOM CSS rules for the merged Sprint rail button, drawer, Model column, and toast.
  - static describeStatus(status) - Maps a SprintController.STATUS value to {label, icon, tone} pill metadata.
  - static parseBlockSprintSpec(block) - Parses a Mode B [SPRINT] block as either a Turn-0 manifest or a Stage-0 batchless seed.
  - static formatCaptureChannelSummary(block) - Format a compact Mode B bottom-bar summary string for SPRINT blocks.
  - static buildCardLaunchPackFiles(opts = {}) - Builds lean workspace paths to pack when launching a Seed or Manifest card in a new tab.
  - mountRailControls(railEl, beforeEl = null) - Mounts the unified #gxBtnSprint button (and continuation focus button) onto #gxRail.
  - mountContextGateBanner(shellEl, beforeEl = null) - Mounts the interactive >= 750k Context-Window Gate toast inside the Shadow-DOM shell.
  - syncHudState(ledger = null, collapsed = false, drawerOpen = false) - Synchronizes #gxBtnSprint pill, quota/burst countdowns, drift badge, and Context Gate.
  - async stageTurnZeroPlannerPrompt(taskDescription = "", opts = {}) - Hydrates config/prompts/sprint_plan.md (or sprint_design.md) in HIGH gear and stages unsent.
  - isSprintBlockSuperseded(block, parsedSpec = null) - Returns true when block is superseded by a newer [SPRINT] card or active sprint in this chat.
  - async launchSprintCardInNewTab(block, opts = {}) - Pack context files and launch a Seed or Manifest card in a fresh tab or window.
  - renderSprintPlanCard(block, bottomBar, barScope) - Render an in-page Mode B SPRINT card with superseded and launch guards.
  - renderSprintUpdateBadge(block, bottomBar, barScope) - Renders an inline badge summarizing dynamic [SPRINT_UPDATE] queue or action mutations.
  - renderSprintDrawer(drawerTitleEl, drawerBodyEl, ledger = null, opts = {}) - Render Sprint drawer with YOLO, Sound, Window Bounds, planner, and 409 gate.

### chatx/lib/javascript/mxy/chatx/SprintHydrationSlicePlanner.js (609 lines, 31,954 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintHydrationSlicePlanner.js))

- Summary: Plans >60 KB AST #Symbol slices, *TestHarness* / *Fixture* sibling packs,
- Class SprintHydrationSlicePlanner - Plans monolith #Symbol slices, test harnesses, all-NEW refs, and config pins.
  - static isUnconditionalConfigPath(relPath = "") - Returns true when relPath is a safe root dotfile (.gitignore) or project.json.
  - static isTestFilePath(relPath = "") - Returns true when relPath is a Test* source path or resides under /tests/.
  - static extractAstSymbolsFromSource(relPath = "", sourceText = "") - Indexes AST-level class, method, constant, JS test/describe, and __imports__ symbols from code.
  - static selectMonolithSliceSpecs(oversizedRels = [], { batch = null, promptText = "", preflightFiles = [], preflightData = null, existingFileSpecs = [], sourceByRel = null, maxSpecs = SprintHydrationSlicePlanner.MAX_MONOLITH_SLICE_SPECS, maxSliceBytes = SprintHydrationSlicePlanner.MAX_MONOLITH_SLICE_BYTES, } = {}) - Selects #__imports__ plus up to 24 KB of prompt-named #Symbol slice specs.
  - static shouldPreferSliceHydration(relPath = "", sizeBytes = 0, { lines = 0, batch = null, promptText = "", preflightFiles = [] } = {}) - Returns true when a >=750L monolith or >60 KB prompt-targeted code file prefers #Symbol slices.
  - static collectActiveKvPaths(ledger = null, existingFileSpecs = []) - Collects active full-file workspace paths from KV ledger and staged specs for preflight.
  - static planMonolithSliceSpecs(batch = null, { rawSearchPrompt = "", preflightFiles = [], preflightData = null, existingOnDiskLow = new Set(), bytesByLow = new Map(), linesByLow = new Map(), canonicalByLow = new Map(), attachedLow = new Set(), existingFileSpecs = [], targetProjects = [], sliceThresholdBytes = SprintHydrationSlicePlanner.MONOLITH_SLICE_BYTES, maxSliceBytes = SprintHydrationSlicePlanner.MAX_MONOLITH_SLICE_BYTES, } = {}) - Plans monolith #Symbol slice specs across >=750L and >60 KB targets with server preference.
  - static collectReadOnlyPromptFiles(batch = null, { preflightData = null, existingOnDiskLow = new Set(), bytesByLow = new Map(), canonicalByLow = new Map(), attachedLow = new Set(), maxBytes = SprintHydrationSlicePlanner.MAX_READONLY_INPUT_BYTES, } = {}) - Collects up to 40 KB of existing read-only workspace paths named in batch.prompt.
  - static collectAllNewPromptReferencedFiles(batch = null, { existingOnDiskLow = new Set(), canonicalByLow = new Map(), preflightFiles = [], targetProjects = [] } = {}) - Collects existing workspace source files referenced verbatim when all expected_files are NEW.
  - static discoverImportedHarnessFiles({ fileSpecs = [], existingOnDiskLow = new Set(), bytesByLow = new Map(), canonicalByLow = new Map(), attachedLow = new Set(), maxCounterpartBytes = SprintHydrationSlicePlanner.MONOLITH_SLICE_BYTES, } = {}) - Discovers unattached local *TestHarness* and *Fixture* modules imported by hydrated Test* specs.

### chatx/lib/javascript/mxy/chatx/SprintIdLock.js (184 lines, 7,667 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintIdLock.js))

- Summary: Enforces caller-provided authoritative sprint_id values across Stage-0 discovery and locking.
- Class SprintIdLock - Preserves and enforces explicit caller sprint_id values across discovery prompts and manifests.
  - static isAutoGeneratedId(rawId = "") - Returns true when rawId is an auto-generated attach-seed-* placeholder identifier.
  - static normalizeId(rawId = "") - Normalizes a raw sprint_id candidate into a trimmed string or empty string.
  - static extractAuthoritativeId(source = null, fallbackSource = null) - Extracts an explicit caller-provided sprint_id, ignoring attach-seed-* placeholders.
  - static formatHeadingLine(sprintId = "") - Formats the line-2 Markdown sprint heading '# <sprint_id>' for F3 and sidebar parity.
  - static formatHeaderLine(sprintId = "") - Formats the zero-backtick authoritative sprint_id Stage-0 discovery header line.
  - static stampDiscoveryPrompt(promptText = "", sprintId = "") - Idempotently stamps '# <SPRINT_ID>' on line 2 and the authoritative lock header.
  - static applyToSeedState(seedState = null, directive = null) - Attaches authoritativeSprintId onto seedState and stamps Stage-0 discovery prompt headers.
  - static resolveLockedId(stateOrSeed = null, explicitOverride = "") - Resolves the active authoritative sprint_id from controller state, seed, or explicit override.
  - static enforceOnManifest(manifest = null, authoritativeSprintId = "") - Returns a manifest copy overriding sprint_id to authoritativeSprintId when locked.
  - static enforceOnPlan(plan = null, authoritativeSprintId = "") - Returns a runtime plan copy enforcing authoritative sprint_id and sprintId fields.

### chatx/lib/javascript/mxy/chatx/SprintManualActionsView.js (479 lines, 25,912 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintManualActionsView.js))

- Summary: Renders Sprint Drawer active-plan controls, Stage-4 / post-sprint manual
- Class SprintManualActionsView - Renders Sprint Drawer manual actions, rescue banners, planner box, and active plan controls.
  - static async spawnImplSprintFromDesign(renderer, implSeed) - Spawns an implementation sprint in a new tab or in-tab from a locked design sprint seed.
  - static async triggerForceOverwriteConflict(renderer, btnEl, drawerTitleEl, drawerBodyEl, ledger = null) - Resolves a PAUSED_CONFLICT 409 base-hash conflict via forceOverwrite and refreshes drawer UI.
  - static buildManualActionsBox(renderer, ctrl, st, manualActions, drawerTitleEl, drawerBodyEl, ledger, isStage4Gate) - Builds the Stage-4 host-action verification card or post-sprint manual actions list.
  - static buildCompactedRescueBox(renderer, ctrl, st) - Builds the PAUSED_COMPACTED DOM Rescue & Handoff banner box for Sprint Drawer.
  - static mountDrawerPlannerAndIdleCtrls(renderer, drawerBodyEl, { hasPlan, hasSeed, st, yoloLbl, drawerTitleEl = null, ledger = null } = {}) - Mounts idle/seed header controls, drift badge, reclaim, reload, and Turn-0 planner box.
  - static renderActivePlanDrawerBox(renderer, ctrl, st, ctx = {}) - Renders the active sprint plan drawer box including controls, gates, and Model batch table.

### chatx/lib/javascript/mxy/chatx/SprintOoTrimHelper.js (581 lines, 22,684 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintOoTrimHelper.js))

- Summary: Dispatches 1-file OO-Trim turns, sibling write auth, and Turn-24 gates.
- Class SprintOoTrimHelper - Coordinates 1-file OO-Trim turns, sibling write auth, and Turn-24 gates.
  - static resetOoTrimState(state) - Reset per-batch OO-Trim tracking fields on SprintController state.
  - static normalizeOoDebtItems(ingestData = null) - Normalize structured oo_debt_items returned by HTTP 200 POST /ingest.
  - static deriveSiblingScope(targetRel = "") - Derive allowed sibling collaborator directory, extension, and mirror.
  - static verifyPromotionAndRecordDebt(ctrl, ingestData = null, actionableBlocks = []) - Record post-ingest OO debt items and verify non-noop repair writes.
  - static selectNextOoTrimTarget(ctrl, ingestData = null) - Select the single next untrimmed overweight file for 1-file OO-Trim.
  - static buildOoTrimPrompt(debtItem, opts = {}) - Build a zero-backtick 1-file OO-Trim prompt via PromptCatalog.
  - static async hydrateSingleOverweightFile(ctrl, targetRel, opts = {}) - Hydrate ONLY the single overweight file from disk for an OO-Trim turn.
  - static async hydrateOoTrimStepIfNeeded(ctrl, step, provenance = {}, batchId = "") - Ensure an outbound oo_trim step hydrates ONLY its single target file.
  - static async checkPreRepairContextGate(ctrl, opts = {}) - Check Turn-24/28 or context gate before sending automated repair turns.
  - static async evaluatePostIngestOoTrim(ctrl, ingestData = null, opts = {}) - Dispatch a bounded 1-file OO-Trim turn when untrimmed OO debt exists.
  - static validateOoTrimWriteTargets(ctrl, actionableBlocks = []) - Validate OO-Trim writes: target file + <=1 sibling collaborator + test.
  - static armIntermediateBatchRunTests(ctrl) - Ensure prototype hooks are installed without mutating bridge instances.
  - static ensureControllerHooks(ctrl) - Install non-mutating post-ingest OO-Trim and intermediate test hooks.

### chatx/lib/javascript/mxy/chatx/SprintPackPruner.js (632 lines, 28,330 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintPackPruner.js))

- Summary: Prunes Chat 2..N continuation packs, formats DONE tombstones, & guards >300 KB Turn-1 packs.
- Class SprintPackPruner - Prunes continuation handoff packs to <=240 KB, builds tombstones, and enforces >300 KB guards.
  - static isSyncedCommonMirror(rawPath = "") - Returns true when rawPath targets a downstream vendor-synced lib/javascript/mxy/core mirror.
  - static isGovernanceOrRouterPath(rawPath = "") - Returns true when rawPath is a root or project governance/interface/inventory router doc.
  - static deriveCounterpartPath(rawPath = "") - Derives the 1:1 lib/ or Test* counterpart workspace path for rawPath, or null.
  - static formatBatchTombstone(batch = null, fallbackIndex = 1) - Formats a single DONE batch into a compact 1-line 'B{i} [DONE]: {title} ({N} files)' tombstone.
  - static buildDoneBatchTombstones(plan = null, completedBatchIds = []) - Collects DONE batches 0..k-1 into ordered 1-line tombstone strings.
  - static formatCompletedSummary(plan = null, completedBatchIds = []) - Formats DONE batch tombstones into the continuation prompt summary string.
  - static indexWorkspaceFileBytes(workspaceFiles = [], constituentBytes = null) - Indexes disk paths, byte sizes, and measured paths from workspaceFiles.
  - static estimateFallbackBytes(rawPath = "") - Returns conservative UTF-8 byte estimate for unmeasured workspace files.
  - static buildContinuationPackFiles({ plan = null, remainingManifest = null, workspaceFiles = [], completedBatchIds = [], verifiedBatchFiles = [], isDataOnly = false, explicitContextOnly = false, maxBytes = SprintPackPruner.CONTINUATION_PACK_CAP_BYTES, } = {}) - Builds <=240 KB continuation handoff files with routers + active batch k only.
  - static evaluateTurn1PackGuard(packData = null, fileSpecs = []) - Evaluates POST /pack response against 240 KB continuation and 300 KB caps.
  - static trimPackFilesForGuard(files = [], packData = null, opts = {}) - Trims mirrors, duplicate root/inventory routers, and bulk files <=targetBytes.

### chatx/lib/javascript/mxy/chatx/SprintPlanCardView.js (681 lines, 38,546 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintPlanCardView.js))

- Summary: Renders in-page Mode B [SPRINT] Plan/Seed Cards, [SPRINT_UPDATE] badges,
- Class SprintPlanCardView - Renders Mode B SPRINT Plan/Seed cards, SPRINT_UPDATE badges, and card launch handoffs.
  - static parseBlockSprintSpec(block) - Parses a Mode B [SPRINT] block as either a Turn-0 manifest or a Stage-0 batchless seed.
  - static formatCaptureChannelSummary(block) - Format a compact Mode B bottom-bar summary string for SPRINT blocks.
  - static buildCardLaunchPackFiles({ kind = "manifest", manifest = null, seed = null, workspaceFiles = [] } = {}) - Builds lean workspace paths to pack when launching a Seed or Manifest card in a new tab.
  - static isSprintBlockSuperseded(renderer, block, parsedSpec = null) - Returns true when block is superseded by a newer [SPRINT] card or active sprint in this chat.
  - static async packCardLaunchSpecs(renderer, parsed, bridge) - Packs workspace context files via hodo bridge for a new-tab Seed or Manifest card launch.
  - static buildCardLaunchHandoff(renderer, parsed) - Builds the outgoing launch prompt and seedSprintState payload for a Seed or Manifest card.
  - static async launchSprintCardInNewTab(renderer, block, opts = {}) - Pack context files and launch a Seed or Manifest card in a fresh tab or window.
  - static renderSprintPlanCard(renderer, block, bottomBar, barScope) - Render an in-page Mode B SPRINT card with superseded and launch guards.
  - static renderSprintUpdateBadge(renderer, block, bottomBar, barScope) - Renders an inline badge summarizing dynamic [SPRINT_UPDATE] queue or action mutations.

### chatx/lib/javascript/mxy/chatx/SprintPlanLedgerSync.js (638 lines, 33,416 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintPlanLedgerSync.js))

- Summary: Syncs sprint plan batches, manual actions, and null-batch fallbacks.
- Class SprintPlanLedgerSync - Reconciles server sprint ledgers, SPRINT_UPDATE, and batch fallbacks.
  - static dedupeManualActions(...actionLists) - Deduplicate and merge manual actions by normalized title or command.
  - static collectCreditedBatchFiles(ctrl, curBatch) - Collect batch files credited via ingest, external writes, or parts.
  - static ensureUpdateBlockSets(ctrl) - Hydrate applied and rejected SPRINT_UPDATE sets on a controller.
  - static persistUpdateBlockSets(ctrl) - Persist applied and rejected SPRINT_UPDATE sets to controller state.
  - static applySingleUpdateIdempotent(plan, rawUpd, ctrlState) - Validate and apply one SPRINT_UPDATE payload idempotently to plan.
  - static syncBatchesFromServerLedger(ctrl, serverLedger) - Reconcile plan batches, receipts, and actions from serverLedger.
  - static reconcileMonotonicDoneBatches(plan, completedBatchIds = [], serverLedger = null, opts = {}) - Union-merge DONE and SKIPPED batches monotonically across plan and server ledger.
  - static async prepareHandoffRemainingManifest(ctrl, opts = {}) - Fetch live server ledger, reconcile DONE batches, and build remaining handoff manifest.
  - static syncPlanWithServerUpdates(ctrl, sprintUpdates = [], serverLedger = null, opts = null, onBindScope = null) - Synchronize runtime sprint plan batches and manual actions with server.
  - static findFirstIncompleteBatch(ctrl, opts = {}) - Return the first non-synthetic batch lacking DONE or SKIPPED status, or null.
  - static verifyAllBatchesDoneForStage4(ctrl) - Enforce that every non-synthetic batch carries DONE or SKIPPED before Stage-4 fires.
  - static needsBatchHydration(plan = null, batch = null, hasDataOnlyBypass = false) - Return true when a batch step requires hydration (including corpus per-batch inputs).
  - static prepareNativeSubmitPromotion(ctrl, promptText = "") - Promote a natively submitted held/staged sprint prompt into WAIT_STREAM monitoring.
  - static areAllPlanBatchesDone(ctrl, ignoreFinalFlag = false) - Return true when every non-synthetic plan batch carries status DONE.
  - static resolveNullBatchFallback(ctrl, opts = {}, hooks = {}) - Route null-batch states to Stage-0 discovery or Stage-4 completion.

### chatx/lib/javascript/mxy/chatx/SprintQueueDrainHelper.js (108 lines, 4,158 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintQueueDrainHelper.js))

- Summary: Evaluates 80%-cap drain-to-completion sprint queue admission for GemX.
- Class SprintQueueDrainHelper - Coordinates non-reentrant queue_admit checks and seed/manifest launches.
  - static resolveFiveHourPct(hud, ctx = {}, stData = null, qSnap = null) - Resolve live 5-hour quota percentage across context, pill, and bridge.
  - static async maybeDrainSprintQueue(coord, ctx = {}) - Request queue_admit when 5h quota < 75% and launch admitted sprint work.

### chatx/lib/javascript/mxy/chatx/SprintQuotaPacer.js (702 lines, 31,969 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintQuotaPacer.js))

- Summary: Sprint 82% soft MED downgrader, 92%/90% PAUSED_QUOTA_WINDOW pacer, & silent-0.05 clamp guard.
- Class SprintQuotaPacer - Paces autonomous sprints across 82% soft MED, 92%/90% quota gates, and 0.05 effort clamps.
  - static extractQuotaSnapshot(ctrl, scopeOverride = "") - Extracts the scoped /u/{N} quota snapshot from controller or bridge cache.
  - static rewritePromptGearTag(promptText = "", targetGear = "MED") - Rewrites a prompt's leading [HIGH|MED|LOW] tag to match targetGear.
  - static isBatchMedEligible(batch = null, ctrl = null, opts = {}) - Returns true when a HIGH batch opts into soft MED downgrade above 82%.
  - static evaluateQuotaDecision(snapshot, params = {}) - Evaluates quota into proceed, fallback_neon_to_carbon, downgrade_med, or pause.
  - static async refreshLiveQuotaSnapshot(ctrl) - Pulls a fresh quota snapshot via service-worker refresh or bridge /status.
  - static formatPauseDetail(decision = {}, yoloActive = false, nowMs = Date.now()) - Formats statusDetail copy for PAUSED_QUOTA_WINDOW halts and clamps.
  - static formatPillOverride(state = null, nowMs = Date.now()) - Formats HUD status-pill override metadata while in PAUSED_QUOTA_WINDOW.
  - static resolveNeonFallbackStep(stepSpec = {}, quotaOrOpts = null) - Falls back a 4 Neon stepSpec to 4 Carbon HIGH via ModelTierExecutionHelper.
  - static async evaluatePreStageStep(ctrl, stepSpec = {}, opts = {}) - Evaluates quota BEFORE staging composer chips, downgrading or pausing.
  - static async handleGearLockedFailure(ctrl, outboundRecord, sendRes = {}) - Falls back XHIGH/Neon-model lock to Carbon HIGH or pauses in PAUSED_QUOTA_WINDOW.
  - static detectSilentEffortClamp(turnOrText, opts = {}) - Detects non-code CARBON HIGH or <=0.10 effort clamps when UI synced.
  - static async handleSilentEffortClamp(ctrl, outboundRecord = null, turnOrOpts = {}) - Pauses sprint in PAUSED_QUOTA_WINDOW on silent 0.05 effort clamps.
  - static shouldHoldQuotaHeartbeat(ctrl) - Returns true when PAUSED_QUOTA_WINDOW should keep MV3 heartbeats armed.
  - static async maybeAutoResumeOnHeartbeat(ctrl, explicitNowMs = null) - Auto-resumes a PAUSED_QUOTA_WINDOW sprint at resetAt + 61000 ms under YOLO.
- Public Functions:
  - SprintControllerStatusKey(state)

### chatx/lib/javascript/mxy/chatx/SprintRecoveryCleaner.js (687 lines, 35,249 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintRecoveryCleaner.js))

- Class SprintRecoveryCleaner - Host-only callback binder, error normalizer, and pre-resume cleaner.
  - static bindHostGlobal(fn, receiver = globalThis) - Bind a true host global function to receiver via Reflect.apply.
  - static bindRuntimeMessenger(fn, opts = {}) - Bind chrome.runtime.sendMessage to chrome.runtime; never bind to ctrl.
  - static wrapHostTimer(rawTimer, receiver = globalThis) - Wrap a host timer so timer and callback run with host receiver.
  - static bindStreamRetryCallbacks(opts = {}) - Bind only host globals to globalThis; preserve object callbacks.
  - static collectCommittedUploadNames(sources = {}) - Collect lowercase committed upload names across settled turns and state.
  - static isIllegalInvocationError(err) - Return true when err represents a TypeError Illegal invocation.
  - static normalizeBridgeError(err, fallbackMsg = "Extension background relay error") - Normalize MV3 relay and Illegal invocation errors without throwing.
  - static isMachineStagedDraft(rawText = "", ctx = {}) - Return true when composer text matches a machine-staged draft.
  - static removeAllComposerChips(doc, opts = {}) - Remove all composer attachment chips and clear staged log records.
  - static removeFailureLogComposerChips(doc, opts = {}) - Remove only failure-log composer attachment chips and clear staged log specs.
  - static dismissTestFailureToast(hud, opts = {}) - Auto-dismiss the Tests Failed / Attach Log & Fix toast banner.
  - static dismissErrorAndTestToasts(hud, opts = {}) - Dismiss failed-test, abort, quota, and settled attachment error surfaces.
  - static clearBeforeManualResume(ctx = {}) - Clear pendingOutbound, stale draft/chips, and toasts pre-resume.
  - static clearStalePendingOnDiscovery(ctrl, captureBlocks = [], opts = {}) - Clear stale repair or retry pendingOutbound on valid READ/PROBE.
  - static recordAndCheckTestWatermark(stateHost, payload = {}, opts = {}) - Record monotonic ingest_seq/test_run_id and flag stale test runs.
  - static async retryTransientSendWithLateMountGuard(ctrl, outboundRecord = {}, initialRes = null, opts = {}) - Guard transient send retries against >6s late DOM turn mounts while streaming.

### chatx/lib/javascript/mxy/chatx/SprintRepairDiskGuard.js (302 lines, 12,035 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintRepairDiskGuard.js))

- Summary: Tracks pre-test disk digests, virtual-scroll turn eligibility, and closed
- Class SprintRepairDiskGuard - Evaluates repair disk-write progress, turn watermarks, and fence aborts.
  - static collectCurrentFileDigests(ctrl, batch = null) - Collect lowercase workspace path to SHA-12 digest map for active batch.
  - static recordDiskWriteDigestUpdates(ctrl, payload = null, wroteDisk = false) - Record post-ingest updated_sha12 digests and increment repair write count.
  - static snapshotPreTestDiskState(ctrl, batch = null) - Snapshot ingest sequence and batch file digests prior to running tests.
  - static hasNewDiskWritesSinceLastTest(ctrl, batch = null) - Return true when repair landed new disk writes since the failed test run.
  - static recordProcessedTurnWatermark(ctrl, turnNumber = 0, blocks = null) - Record monotonic lastProcessedTurnNumber and turn signature on ctrl.
  - static isLatestSettledTurnEligible(ctrl, turns = [], { allowDiscovery = false } = {}) - Return true when the newest settled DOM turn is eligible for evaluation.
  - static hasUnprocessedSettledTurn(ctrl, turns = [], lastTurn = null, inDiscovery = false) - Return true when newest settled turn holds unapplied closed Mode B blocks.
  - static hasClosedModeBCapture(turn = null) - Return true when turn carries a complete closed Mode B fence or capture block.
  - static abortStreamRetryIfClosedFence(ctrl, poll = null, lastTurn = null) - Abort stream retry and route to turn evaluation when Mode B fence closed.

### chatx/lib/javascript/mxy/chatx/SprintRepairPromotionGuard.js (418 lines, 18,427 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintRepairPromotionGuard.js))

- Summary: Collaborator enforcing fail-closed zero-write repair promotion, caller-test
- Class SprintRepairPromotionGuard - Guards repair promotion, caller PATCH auth, prompt dedup, & discovery.
  - static computePromptHeaderHashes(promptText = "") - Return deterministic whole-prompt and header FNV-1a hash tokens.
  - static deduplicatePromptBeforeStage(ctrl, outboundRecord = {}, opts = {}) - Deduplicate repeated composer staging of an identical prompt header.
  - static recordPromptHeaderStage(ctrl, outboundRecord = {}) - Record latest staged or sent prompt header hash watermark on state.
  - static extractFailingTestFiles(testResult = null, normLog = "", tracebackSlices = null) - Extract failing Test* paths from test output and traceback slices.
  - static recordFailingCallerTests(ctrl, testResult = null, normLog = "", tracebackSlices = null) - Record failing reverse-caller Test* files inside target_projects.
  - static resolveAllowedTargetProjects(ctrl) - Resolve lowercase target_projects set authorized for repair writes.
  - static validateRepairWriteTargets(ctrl, actionableBlocks = []) - Authorize repair writes to expected_files and caller Test* PATCHes.
  - static verifyRepairPromotion(ctrl, ingestData = null, actionableBlocks = []) - Verify a repair ingest promoted >=1 write before re-running tests.
  - static isLatestSettledTurn(turns = [], index = -1, { inFinalAllGate = false } = {}) - Return true when index points to the newest settled DOM turn outside Stage 4.
  - static shouldBypassVerifiedSkip(item = null, turns = [], { inFinalAllGate = false } = {}) - Return true when a candidate block sits on the newest settled DOM turn.
  - static isTestFailureFileSpec(spec = null) - Return true when a staged fileSpec represents a test-failure log attachment.
  - static clearSubturnFailureSpecs(ctrl) - Strip prior test-failure fileSpecs from state.lastOutbound on discovery sub-turns.
  - static async interceptPendingMidBatchDiscovery(ctrl) - Execute unapplied mid-batch [READ]/[PROBE] turns before restaging.

### chatx/lib/javascript/mxy/chatx/SprintRuntimeCoordinator.js (738 lines, 37,232 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintRuntimeCoordinator.js))

- Summary: Coordinates Stream Lock Off/On toggle, Cmd+R sprint rehydration, version-drift dot, and toast cleanup.
- Class SprintRuntimeCoordinator - Wires runtime ergonomics onto GemxHudView without bloating legacy HUD/Controller monoliths.
  - constructor(opts = {}) - Initialize HUD, storage, drag, audio notifier, completion automator, and sublist collaborators.
  - install() - Install drag positioning, Stream Lock, audio alerts, finisher hooks, backup, and listeners.
  - mountStreamLockControl() - Mounts the Stream Lock checkbox (default Off) inside the GemX Inspector Drawer header.
  - setStreamLockEnabled(enabled, persist = true) - Applies Stream Lock state to SprintController and background worker, persisting when requested.
  - syncBridgeStatusDrift(statusData) - Turns Top Rail status dot amber whenever RAM bridge or loaded GemX version differs from disk.
  - backupSprintState(state) - Save sprint state by chatScope or tabId-keyed pre-promotion session.
  - tryRehydrateReloadedSprint() - Rehydrate SprintController after Cmd+R and migrate root session state.
  - clearStagedInfoToast() - Immediately hides any visible staged-[PROBE] or staged-[READ] info toast on prompt send.
  - handleTurnAdvanceToastCleanup() - Auto-hides stale staged-probe or staged-read info banners once turn count advances or streams.
  - async evaluateStage4TurnSettlement() - Evaluates Stage-4 turn watermark and auto-completes AWAITING_MANUAL_ACTIONS once confirmation settles.
  - async handleHeartbeatTick(msg = {}) - Run non-reentrant DOM refresh and background sprint wakeups on ticks.
  - static hasEligibleUnappliedBlocks(ctrl, turns = null) - Returns true when settled turns after batch start contain an unapplied FILE, PATCH, or SPRINT_UPDATE block.
  - static async guardPreSendUnappliedBlocks(ctrl) - Refreshes DOM before outbound staging and applies any pending unapplied settled capture blocks instead.
  - static async inspectSettledTurnWithRecheck(ctrl, poll = null, opts = {}) - Refresh settled turn DOM and poll up to 1,500ms on hidden/fenced turns.
  - static prepareManualOrHaltedRecovery(ctrl, mode = "resume", block = null) - Clears wedged loop flags, stale pendingOutbound, and quarantine/halted repair counters.
  - static syncPlanWithServerUpdates(ctrl, sprintUpdates = [], serverLedger = null, opts = null) - Synchronizes runtime sprint plan batches and manual actions from server sprint_updates or ledger snapshots.
  - static async handleResumeSyncHalt(ctrl, syncRes, turns = []) - Routes a Resume ingest halt into a 1-round Quarantine repair turn or unsent composer draft + toast.

### chatx/lib/javascript/mxy/chatx/SprintSessionBackupStore.js (308 lines, 12,319 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintSessionBackupStore.js))

- Summary: Tab-isolated pre-promotion session backup and Cmd+R sprint rehydration store.
- Class SprintSessionBackupStore - Persists and rehydrates SprintController snapshots across root and chat scopes.
  - static resolveBackupScopeKey(rawScope) - Normalize a Gemini path into __root_app__ or a clean chat scope key.
  - static resolveTabId(coord) - Return a positive integer tabId from coordinator or HUD collaborators.
  - static async resolveTabIdAsync(coord) - Resolve sender tabId via runtimeMessenger when not synchronously bound.
  - static applyRehydratedSprintState(coord, ctrl, restored) - Apply restored sprint state onto SprintController and refresh HUD views.
  - static backupSprintState(coord, state, maxSavedScopes = 16) - Save sprint state by chatScope or tabId-keyed pre-promotion session.
  - static tryRehydrateReloadedSprint(coord) - Rehydrate SprintController after Cmd+R and migrate root session state.

### chatx/lib/javascript/mxy/chatx/SprintSettlementRechecker.js (533 lines, 22,374 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintSettlementRechecker.js))

- Summary: Hidden-tab and fence-aware turn settlement rechecker (up to 1,500ms) and
- Class SprintSettlementRechecker - Polls late-mounting hidden-tab Mode B blocks and auto-ingests before pauses.
  - static bindCallable(fn, receiver = globalThis) - Bind a host function or controller method safely to its owning receiver.
  - static resolveSleepFn(ctrl = null, explicitSleepFn = null) - Return a receiver-safe sleep function for ctrl or globalThis.setTimeout.
  - static isHiddenTab(ctrl = null) - Return true when ctrl's document is currently hidden in the background.
  - static hasPendingFenceSignals(lastTurn = null, captureBlocks = []) - Return true when raw turn text contains fences or Mode B tags awaiting DOM mount.
  - static readTurnSnapshot(ctrl = null) - Read the current settled turns and captureBlocks snapshot from ctrl.
  - static forceDomLayoutRead(ctrl = null, lastTurn = null) - Touch layout and scroll metrics to flush deferred DOM fence mounts.
  - static measureResponseChars(lastTurn = null) - Measure current settled response character length for stability polling.
  - static async confirmPostIdleFenceStability(ctrl, poll = null, opts = {}) - Poll >= 1,200ms confirming stable response chars and zero Mode B blocks.
  - static async settleTurnBeforeErrorOrIncomplete(ctrl, poll = null, opts = {}) - Stabilize a settled turn before retry, missing-block, or incomplete gates.
  - static clearStalePreDiscoveryPending(ctrl, captureBlocks = null, opts = {}) - Clear stale repair/retry pendingOutbound when settled turn has READ/PROBE.
  - static async inspectSettledTurnWithRecheck(ctrl, poll = null, opts = {}) - Refresh settled turn DOM and poll up to 1,500ms when hidden or fenced.
  - static collectFreshValidModeBBlocks(ctrl, turnsInput = null, opts = {}) - Collect fresh, unapplied, closed Mode B write blocks on settled turns.
  - static async tryAutoIngestSettledBlocksBeforePause(ctrl, opts = {}) - Re-verify settled turns up to 1,500ms and auto-ingest valid Mode B blocks before pausing.
  - static async rescueIncompleteBatchBeforeDraft(ctrl, opts = {}) - Double-poll >= 1,200ms and auto-ingest late blocks before missing-file drafts.
  - static async stabilizeSettledRepairTurn(ctrl, poll = null, opts = {}) - Stabilize settled repair turns pre-empty-check and clear stale pending.

### chatx/lib/javascript/mxy/chatx/SprintTabKeepAwake.js (155 lines, 7,261 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintTabKeepAwake.js))

- Class SprintTabKeepAwake - Thin GemX wrapper delegating MV3 debugger keep-awake and CDP uploads to CdpTabKeepAwake.
  - constructor(opts = {}) - Initializes a GemX SprintTabKeepAwake instance backed by shared CdpTabKeepAwake.
  - static async hasDebuggerPermission(chromeApi = globalThis.chrome) - Returns true when chrome.debugger.attach is directly available on chromeApi.
  - static async requestDebuggerPermission(chromeApi = globalThis.chrome) - Returns direct chrome.debugger.attach availability without invoking optional permissions APIs.
  - async acquire(tabId, opts = {}) - Checks direct debugger API availability before attaching chrome.debugger to tabId.
  - async uploadFilesViaDebugger(tabId, fileSpecs = [], opts = {}) - Checks direct debugger API availability before escalating CDP file uploads on tabId.
  - static isEditorUnmountedError(resOrErr = null) - Returns true when a ready/stage result or error indicates Gemini .ql-editor unmounted.
  - static async reloadTabAndWaitForEditor(tabId, { chromeApi = globalThis.chrome, waitCompleteFn = null, runReadyFn = null, editorWaitMs = 15000, sleepFn = null } = {}) - Reloads tabId via chrome.tabs.reload, awaits tab completion, and verifies .ql-editor mount.
  - static async ensureEditorReadyWithReload(tabId, { runReadyFn, isRetry = false, chromeApi = globalThis.chrome, waitCompleteFn = null, editorWaitMs = 15000, sleepFn = null } = {}) - Waits for .ql-editor readiness and reloads tabId once if unmounted during a retry turn.
  - static async stageWithColdEscalation(tabId, params = {}) - Runs MAIN-world attachment staging with CDP escalation, cold retry, and optional unmount reload.
  - static async notifyStageErrorInTab(tabId, errText, params = {}) - Surfaces a visible GemX error toast via GEMX_SHOW_NOTICE or MAIN-world banner before debugger detach.

### chatx/lib/javascript/mxy/chatx/SprintTitlePin.js (214 lines, 8,758 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintTitlePin.js))

- Summary: Pins '<proj>: Sprint <ID>' onto document.title for macOS F3 Expose and syncs Turn-1 sidebar titles.
- Class SprintTitlePin - Maintains a resilient document.title pin and one-shot Turn-1 sidebar rename per sprint chat.
  - constructor(opts = {}) - Initializes document, window, observer factory, and optional sidebar rename delegates.
  - static formatTitle(planOrTitle = null) - Formats canonical '<primary_project>: Sprint <sprint_id>' from a sprint plan, state, or string.
  - static extractChatId(urlOrPath = "") - Extracts the lowercase Gemini chat_id from a URL or pathname, or empty string.
  - pin(planOrTitle = null) - Pins '<proj>: Sprint <ID>' onto document.title and guards against SPA title resets.
  - ensurePinned() - Re-asserts the pinned document.title if Gemini's SPA overwrote it.
  - unpin(opts = {}) - Releases the title observer and optionally restores the prior document.title.
  - dispose(opts = {}) - Idempotently tears down the title observer and pagehide listener on unload.
  - async syncSidebarTitleOnce(planOrTitle = null, opts = {}) - Triggers an idempotent Turn-1 sidebar chat rename once /app/<chat_id> is mounted.
  - async syncForSprint(planOrState = null, opts = {}) - Pins document.title and triggers Turn-1 sidebar title sync for an active sprint.

### chatx/lib/javascript/mxy/chatx/SprintTurnSublistRenderer.js (295 lines, 11,260 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintTurnSublistRenderer.js))

- Summary: Renders Batch-0 discovery rows and nested per-turn status sub-rows in the Sprint Queue drawer.
- Class SprintTurnSublistRenderer - Enhances SprintHudRenderer tables with Batch 0 and per-turn activity sub-lists under ACTIVE rows.
  - constructor(opts = {}) - Initializes document reference for DOM row creation.
  - static getStyles() - Returns Shadow-DOM styles highlighting ACTIVE batches and formatting nested per-turn sub-rows.
  - static recordTurnEvent(state, { batchId = "0", turnNumber = 0, text = "", tone = "info" } = {}) - Appends a deduplicated per-turn activity entry onto sprintController.state.batchTurnLogs.
  - static buildActiveBatchEvents(state, batchObj, turnCount = 0) - Collects recorded per-turn entries plus live fallback progress for a batch row.
  - installOnHud(hud) - Hooks state-change logging and wraps SprintHudRenderer.renderSprintDrawer idempotently.
  - enhanceDrawerDom(drawerBodyEl, ctrl, turnCount = 0) - Injects Batch 0 and the indented per-turn sub-row beneath the ACTIVE batch row in drawerBodyEl.

### chatx/lib/javascript/mxy/chatx/SprintTurnWatermarkGuard.js (338 lines, 13,971 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintTurnWatermarkGuard.js))

- Summary: Virtual-scroll turn watermark exemption, turn content/block-ID signature
- Class SprintTurnWatermarkGuard - Guards virtual-scroll turn watermarks and historical block supersession.
  - static isNewestSettledTurn(turns = [], index = -1, { inFinalAllGate = false } = {}) - Return true when index points to the newest settled DOM turn outside Stage 4.
  - static computeBlockSignature(block = null, { hasTurnContent = false } = {}) - Build a deterministic signature fragment for a single Mode B capture block.
  - static computeTurnSignature(turn = null, explicitBlocks = null) - Compute a 16-hex content and block-ID digest for a settled conversation turn.
  - static hasProcessedTurnSignature(turn = null, stateOrSig = null, explicitBlocks = null) - Return true when turn matches the recorded lastProcessedTurnSig digest.
  - static shouldBypassWatermark(turns = [], index = -1, { minTurn = 0, lastProcessedTurnNumber = 0, lastProcessedTurnSig = "", startHereWatermarkTurn = 0, skippedBlockIds = null, inFinalAllGate = false, awaitingInitialStageCommit = false, } = {}) - Return true when the newest settled turn bypasses virtual-scroll watermarks.
  - static isTurnBlockedByWatermark(turns = [], index = -1, { minTurn = 0, lastProcessedTurnNumber = 0, lastProcessedTurnSig = "", inFinalAllGate = false, awaitingInitialStageCommit = false, } = {}) - Return true when turn is older than active watermarks and not exempted.
  - static recordProcessedTurn(state = null, turnOrNumber = 0, explicitBlocks = null) - Record monotonic lastProcessedTurnNumber and lastProcessedTurnSig on state.
  - static applyStartHereTurnWatermark(ctrl, targetBatch = null, explicitTurns = null) - Advance Start-Here turn watermarks to maxDomTurn and auto-skip prior stale blocks.
  - static classifyHistoricalCandidate(item, { turnCount = 0, maxDomTurn = 0, newestAppliedIdxByRel = null, newestFullFileIdxByRel = null, verifiedLow = null, inFinalAllGate = false, } = {}) - Classify a non-latest candidate block into fresh vs superseded/failed/stage4 stale.
  - static formatStaleBlockBadge(item = null) - Format the Mode B bar badge for a resolved non-replayed historical block.

### chatx/lib/javascript/mxy/chatx/SprintUploadScope.js (340 lines, 14,979 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintUploadScope.js))

- Summary: Persists committed upload names across virtual scroll, purges prior-batch
- Class SprintUploadScope - Coordinates committed upload tracking, batch spec purges, and retry hooks.
  - static recordCommittedUploads(ctrl, extraSpecs = []) - Record settled and outbound upload filenames onto controller and injector.
  - static purgeBatchDiscoverySpecs(ctrl, nextBatchId = "") - Purge staged discovery turn specs across state, read, and probe cards.
  - static installCommitAndRetryHooks(ctrl) - Install idempotent commit and retry-filter hooks on controller prototype.
  - static bindReadControllerScope(ctrl, captureTokenFn) - Bind ReadCardController sprint scope and register state owner reference.
  - static syncReadScope(ctrl, explicitBatchId = undefined, captureTokenFn = null) - Synchronize active (sprintId, batchId) scope and purge on batch change.
  - static resetBatchGateProgress(state, nextBatchId = null, ctrl = null) - Reset per-batch progress and purge discovery specs while keeping commits.
  - static async maybeAutoRetryEffortHardStop(ctrl, poll, lastTurn, outboundCtx = null, provenance = {}) - Force verified picker re-selection and auto-retry once on effort-drop HARD STOP.

### chatx/lib/javascript/mxy/chatx/SprintVcsReceiptView.js (148 lines, 6,355 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestSprintVcsReceiptView.js))

- Summary: SprintVcsReceiptView.js
- Class SprintVcsReceiptView - Renders per-sprint VCS seal receipts and manual seal triggers in Sprint Drawer.
  - static resolveSeal(ctrl = null, opts = {}) - Resolve active VCS seal metadata from options, controller state, or ledger.
  - static formatProviderBadge(seal = null) - Format compact provider and remote badge label for a VCS receipt.
  - static formatReceiptText(seal = null, sprintId = "") - Format human-readable Sprint Drawer receipt text for commit SHA12 and branch.
  - static async triggerManualSeal(ctrl, opts = {}) - Invoke POST /sprint-ledger git_seal via bridge and cache receipt on state.
  - static mountReceipt(drawerBodyEl, ctrl, opts = {}) - Mount or refresh the VCS commit SHA12 receipt and Seal button in drawerBodyEl.

### chatx/lib/javascript/mxy/chatx/StagePayloadNormalizer.js (197 lines, 8,083 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestStagePayloadNormalizer.js))

- Class StagePayloadNormalizer - Normalizes stage, attach, and sprint handoff payloads for MV3 background.
  - static isNewTabTarget(msg = {}, opts = {}) - Return true when flow or message targets a newly spawned Gemini tab.
  - static isAutomatedSprintTurn(msg = {}, opts = {}) - Return true when message represents an automated sprint or handoff turn.
  - static extractBurstClaimOpts(msg = {}) - Extract explicit burst-queue and exclusive-claim options from message.
  - static normalize(msg = {}, opts = {}) - Normalize clean-slate, chip-wipe, draft, burst, claim, and spawn flags.
  - static buildInlineStageFlags(msg = {}, opts = {}) - Build optional stage flag overrides for inline tab-staging messages.
  - static buildStagePayload(msg = {}, opts = {}) - Build normalized MAIN-world stage payload across stage/attach/handoff.

### chatx/lib/javascript/mxy/chatx/StagedDraftRevoker.js (521 lines, 22,655 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestStagedDraftRevoker.js))

- Class StagedDraftRevoker - Tracks machine-staged error drafts in memory and revokes stale drafts/chips.
  - static normalizePromptForHash(rawText = "") - Normalize composer text across Quill bullets, gear tags, and KV trailers.
  - static computePromptHash(rawText = "") - Compute an 8-hex FNV-1a digest over normalized machine-staged prompt text.
  - static extractChipNames(fileSpecs = []) - Extract deduplicated safe upload chip names from staged fileSpecs.
  - static recordAutoStagedDraft(target, opts = {}) - Tag a machine-staged retry, incomplete-batch, or repair draft in memory.
  - static getAutoStagedDraft(target, opts = {}) - Read active in-memory machine-staged draft provenance from target or peers.
  - static clearProvenance(target, opts = {}) - Clear in-memory machine-staged draft provenance across target and peers.
  - static doesComposerMatchProvenance(doc, prov) - Return true when live Quill composer text matches autoStagedPromptHash.
  - static clearAutoStagedComposerAndChips(doc, prov, opts = {}) - Clear matching machine-staged Quill text and remove auto-staged tray chips.
  - static hasValidUnappliedBlockForTurn(turn, appliedIds = null, opts = {}) - Return true when turn holds a closed, unapplied Mode B capture block.
  - static revokeOnManualResolution(ctx = {}) - Wipe stale machine-staged composer text, chips, and toasts on manual fix.
  - static revokeForManualResolution(ctx = {}) - Wipe pendingOutbound, stale draft/chips, and error toasts pre-resume.
  - static maybeRevokeOnValidTurnOrApply(ctx = {}) - Revoke stale machine-staged draft, chips, and banners on valid block or apply.

### chatx/lib/javascript/mxy/chatx/StreamLockAutoPolicy.js (347 lines, 13,299 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestStreamLockAutoPolicy.js))

- Summary: Auto-arms CrossTabStreamSemaphore on high quota or >=2 YOLO sprints.
- Class StreamLockAutoPolicy - Auto-arms CrossTabStreamSemaphore on high quota or >=2 YOLO sprints.
  - constructor(opts = {}) - Initializes thresholds, manual override state, and collaborators.
  - bindCollaborators({ semaphore, quotaMonitor, heartbeatRegistry } = {}) - Binds semaphore, quotaMonitor, and heartbeatRegistry handles.
  - static isActiveYoloEntry(entry = null) - Returns true when a heartbeat entry is an active YOLO sprint.
  - static countYoloSprintsBySlot(entries = [], slotResolver = null) - Counts active concurrent YOLO sprints grouped by /u/{N} slot.
  - static evaluateTriggers(input = {}) - Evaluates 5h/weekly quota and >=2 same-slot YOLO sprints for auto Stream Lock.
  - setManualEnabled(enabled, opts = {}) - Updates baseline manual Stream Lock preference and re-syncs.
  - setManualOverride(overrideVal = null) - Sets an explicit true, false, or null manual Stream Lock override.
  - evaluate(overrides = {}) - Computes effective Stream Lock state combining auto and manual.
  - sync(overrides = {}) - Evaluates policy and applies effective enabled state to semaphore.
  - getStatus(forTabId = null) - Merges semaphore lease status with auto-lock diagnostic fields.

### chatx/lib/javascript/mxy/chatx/TabPaceIpcGuard.js (288 lines, 15,973 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestTabPaceIpcGuard.js))

- Class TabPaceIpcGuard - Guards MV3 tab IPC with 1-in-flight 4s timeouts and 1.2-2.6s human dwell delays.
  - constructor(opts = {}) - Initializes per-tab IPC circuit breaker, keep-awake reference, and human dwell bounds.
  - static createBreaker(opts = {}) - Creates a 1-in-flight 4s IPC breaker delegating to CdpTabKeepAwake with pre-sync fallback.
  - static getShared(opts = {}) - Returns the shared TabPaceIpcGuard singleton, updating bound context when provided.
  - static resetShared() - Disposes and clears the shared TabPaceIpcGuard singleton for isolated tests.
  - bindContext(opts = {}) - Updates chromeApi, keepAwake, and onTabHung bindings on this guard and breaker.
  - shouldSkipTick(tabId) - Returns true when periodic ticks for tabId must pause due to in-flight or hung IPC.
  - resetTab(tabId) - Clears the hung-tab pause latch for tabId so ticks and IPC resume.
  - clearTab(tabId) - Clears all in-flight and hung state for tabId on tab removal.
  - getTabState(tabId) - Returns a shallow diagnostic snapshot of in-flight and hung IPC state for tabId.
  - async dwell(phase = "step", opts = {}) - Awaits a jittered 1.2-2.6s human dwell delay via UploadSpinnerTimeoutHelper or fallback.
  - async sendTabMessage(tabId, payload, opts = {}) - Dispatches a 1-in-flight 4s timeout-guarded chrome.tabs.sendMessage call to tabId.
  - async executeScript(tabId, injectSpec, opts = {}) - Dispatches a 1-in-flight 4s timeout-guarded chrome.scripting.executeScript call on tabId.
  - async tickHeartbeatTab(tabId, payload, opts = {}) - Dispatches a heartbeat tick unless tabId is in-flight or hung, classifying closed tabs.

### chatx/lib/javascript/mxy/chatx/TabPickerSeeder.js (664 lines, 35,798 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestTabPickerSeeder.js))

- Summary: Coordinates MAIN-world model+thinking picker sync and unconditional paused handoff seeding.
- Class TabPickerSeeder - Coordinates MAIN-world model+thinking picker sync and unconditional paused handoff seeding.
  - static getMainWorldPickerRunner() - Returns the zero-closure MAIN-world model and thinking picker runner function.
  - static getMainWorldWakeBridgeRunner() - Returns the zero-closure MAIN-world unfocused sleep-bridge arming function.
  - static async preWakeDiscoveryTab(tabId, opts = {}) - Pre-attaches CDP focus keep-awake (screencast off by default) and arms sleep bridge.
  - static normalizeModelPrefix(rawModel = "") - Normalizes leading Gemini version prefixes and hyphens into a canonical family label.
  - static normalizePickerResult(rawRes = {}) - Normalizes MAIN-world model and thinking picker output without coercing unverified UI.
  - static resolvePickerRequest(msg = {}, seedState = null) - Resolves explicit or Turn-1 Carbon Recon / 4-Neon default picker routing.
  - static buildPickerPayload(msg = {}, seedState = null) - Builds a normalized MAIN-world picker execution payload from a request message.
  - static resetPickerMutex() - Resets the cross-tab FIFO picker mutex, default IPC guard, and verified tab cache.
  - static async syncTabPicker(tabId, msg = {}, scriptingApi = globalThis.chrome?.scripting, opts = {}) - Synchronizes target model and thinking level in tabId via MAIN-world picker runtime.
  - static attachRoutingToMessage(msg = {}, routing = null) - Merges resolved model, tier, gear, and allowFamilySwitch onto an outbound message.
  - static buildHandoffSeedPayload(rawSeedSprintState, ctx = {}) - Constructs a handoff sprint seed payload, forcing PAUSED and pendingOutbound on failure.
  - static async seedHandoffState(tabId, rawSeedSprintState, ctx = {}, seedFn = null) - Unconditionally seeds a handoff tab with sprint state whenever rawSeedSprintState exists.

### chatx/lib/javascript/mxy/chatx/TabTelemetryReporter.js (224 lines, 9,655 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestTabTelemetryReporter.js))

- Summary: Samples JS heap memory, emits tab telemetry heartbeats, and formats #gxDot tooltips.
- Class TabTelemetryReporter - Collects per-tab telemetry, emits heartbeats, and renders #gxDot hover tooltips.
  - static sampleJsHeap(perfApi = globalThis.performance) - Samples Chrome performance.memory JS heap metrics or returns null when unsupported.
  - static cleanText(raw, maxLen = TabTelemetryReporter.MAX_TITLE_CHARS) - Collapses whitespace and clamps a single-line metadata string.
  - static collectSnapshot(hud = null, opts = {}) - Collects live tab title, sprint state, turn count, KV tokens, and JS heap snapshot.
  - static buildStatusQueryExtras(hud = null, opts = {}) - Builds flat query parameter extras for GET /status heartbeat enrichment.
  - static emitHeartbeat(hud = null, opts = {}) - Emits a GEMX_TAB_TELEMETRY_HEARTBEAT message to the MV3 service worker safely.
  - static formatWindowLine(label, winObj) - Formats a single rolling window line separating commands from /status polls.
  - static formatDotTooltip(opts = {}) - Formats a multi-line #gxDot hover tooltip combining bridge status and tab telemetry.
  - static applyDotTooltip(dotEl, opts = {}) - Formats and assigns the hover tooltip onto #gxDot and returns the tooltip text.

### chatx/lib/javascript/mxy/chatx/TurnAndThoughtInspector.js (765 lines, 43,148 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestTurnAndThoughtInspector.js) | Frozen Monolith: 0 net growth (ratchet <= 825L))

- Summary: - Indexes conversation turns, user attachment chips (preserving same-turn duplicate
- Class TurnAndThoughtInspector - Inspects Gemini conversation DOM turns, thinking activity, attachments, and capture blocks.
  - static filterTopLevelElements(elements = []) - Filters an element collection down to outermost non-nested elements.
  - static parseCompactSizeBytes(rawText = "") - Parses a compact attachment size badge (e.g. 283 KB) into an approximate byte count.
  - static extractCleanText(rootEl, excludeSelectors = NON_PROSE_UI_SEL, opts = null) - Clones rootEl, removes non-output chrome matching excludeSelectors, and returns trimmed text.
  - static expandUserPromptIfCollapsed(userEl, doc = globalThis.document) - Clicks an Expand text button on a collapsed user-query element without ever collapsing an open prompt.
  - static hasBottomActionBar(responseEl) - Returns true when responseEl renders a visible bottom response action bar (Copy/Good/Bad/More/Regenerate/Redo).
  - static detectExplicitTurnError(responseEl, visibleText = "", isLastTurn = false, doc = null) - Detects explicit non-code turn or snackbar errors while ignoring code blocks, HUD, and long prose.
  - static extractUserAttachmentMeta(userEl, doc = globalThis.document) - Extracts ordered attachment chip {name, approxBytes} metadata from a user-query element.
  - static extractUserAttachmentNames(userEl, doc = globalThis.document) - Extracts ordered attachment chip filenames from a user-query element.
  - static extractUserPromptText(userEl) - Extracts clean user prompt text preserving block newlines and lists while stripping UI chrome.
  - static summarizePromptPreview(promptText = "", maxChars = 68) - Summarizes the first meaningful line(s) of promptText for TOC display.
  - static inspectThinkingSection(responseEl, opts = {}) - Inspects model-thoughts containers, completed duration labels, spinners, and active thinking state.
  - static async revealThinkingViaMoreMenu(responseEl, doc = globalThis.document, opts = {}) - Expands or reveals hidden thinking steps on responseEl via header button or More menu.
  - static extractCaptureBlocks(responseEl, turnNumber = 1) - Extracts top-level pre/code-block payloads and Mode B channel metadata from responseEl.
  - static inspectConversationDom(doc = globalThis.document, opts = {}) - Scans the Gemini conversation DOM into structured turn descriptors with O(1) settled-turn caching.

### chatx/lib/javascript/mxy/chatx/TurnArchiveBadgeController.js (223 lines, 9,945 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestTurnArchiveBadgeController.js))

- Summary: Maintains O(1) archived/saving turn Sets for coloring k in T{k}/{N} and rendering ARCHIVE DRIFT.
- Class TurnArchiveBadgeController - Colors T{k}/{N} green/amber/red in O(1) with zero scroll-time HTTP calls and surfaces ARCHIVE DRIFT.
  - constructor(opts = {}) - Initializes per-chat O(1) Sets, click-to-archive handler, and drift pill bindings.
  - static getStyles() - Returns Shadow-DOM CSS rules for T{k}/{N} archive states and the amber ARCHIVE DRIFT pill.
  - static extractChatId(rawScopeOrId = "") - Extracts a lowercase Gemini chat_id from a pathname, URL, or bare ID, else empty string.
  - syncScope(scopeOrChatId = "") - Switches the active chat scope and refreshes the drift pill without HTTP calls.
  - hydrateFromPayload(payload = null, explicitChatId = "") - Hydrates O(1) archivedTurns and savingTurns Sets from /status, /session-sync, or /archive-* payloads.
  - markSaving(chatId, turnIndex) - Marks turnIndex as in-flight saving (amber) in O(1) for chatId.
  - markArchived(chatId, turnIndex = null, serverPayload = null) - Marks turnIndex archived (green) in O(1) and reconciles optional server archived_turns arrays.
  - setDriftState(chatId, driftInfo = null) - Updates the selector-drift canary state for chatId and synchronizes the amber HUD pill.
  - getTurnStatus(turnIndex, chatId = this.activeChatId) - Returns O(1) disk archive state ('archived', 'saving', 'missing', or 'unscoped') for turnIndex.
  - applyTurnBadge(badgeEl, currentTurn, totalTurns, opts = {}) - Colors k in T{k}/{N} green, amber, or red (click to archive) in O(1) with zero HTTP calls.
  - mountDriftPill(railEl, beforeEl = null) - Mounts the amber ARCHIVE DRIFT canary pill onto railEl idempotently.
  - async handleBadgeClick(turnIndex = null) - Triggers 1-click single-turn archiving when clicking a missing (red) turn badge.

### chatx/lib/javascript/mxy/chatx/TurnTelemetryTracker.js (417 lines, 18,610 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestTurnTelemetryTracker.js))

- Summary: Monotonic 4-phase turn stopwatch and live bard-mode-switcher model/gear scraper.
- Class TurnTelemetryTracker - Tracks 4-phase millisecond turn stopwatches and scrapes live picker model/gear.
  - constructor(opts = {}) - Initializes document, window, monotonic clock, and bounded per-turn caches.
  - static forContext(opts = {}) - Resolves a window-shared tracker instance unless an isolated clockFn is supplied.
  - static extractChatId(pathOrUrl = "") - Extracts lowercase Gemini chat_id from a URL or pathname, or empty string on /app.
  - static normalizeModelSlug(rawModel = "") - Normalizes a raw picker label or model ID into a canonical lowercase model_slug.
  - static normalizeGear(rawGear = "", fallback = "") - Normalizes a thinking effort label or tag into XHIGH, HIGH, MED, LOW, or NONE.
  - scrapeLivePicker(opts = {}) - Scrapes live bard-mode-switcher DOM for active model_slug and thinking gear.
  - markStaged(ctx = {}) - Starts or updates the staged_at_ms phase for an outbound turn.
  - markSent(ctx = {}) - Records monotonic sent_at_ms (>= staged_at_ms) when prompt submission succeeds.
  - markFirstChunk(ctx = {}) - Records monotonic first_chunk_at_ms (>= sent_at_ms) on initial stream delta.
  - settleTurn(ctx = {}) - Finalizes completed_at_ms, scrapes live picker model/gear, and caches by chat/turn.
  - getTurnTelemetry(chatId = "", turnIndex = 1) - Retrieves cached settled turn telemetry for (chatId, turnIndex) or null when absent.

### chatx/lib/javascript/mxy/chatx/WarmupHandshakeHelper.js (380 lines, 16,470 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestWarmupHandshakeHelper.js))

- Summary: Opt-in Turn-1 '/neon low' READY warm-up handshake helper for Autonomous
- Class WarmupHandshakeHelper - Coordinates opt-in Turn-1 warm-up checkbox UI, launch plans, and WARMING_TAB promotion.
  - static resolveWarmupFlag(source = null, opts = {}, isNewSpawn = undefined) - Resolve opt-in warmupTurn1 boolean (default false; always false when not new-chat).
  - static mountWarmupCheckbox(doc, block, state, onChange = null, opts = {}) - Render an unchecked-by-default Warm-up checkbox (data-attach-warmup) beside Auto-send.
  - static extractKvPadTrailer(promptText = "") - Extract any trailing Turn-1 WMC-KV-PAD (and optional WMC-KV t=1) lines from promptText.
  - static stripKvPadTrailer(promptText = "") - Strip a trailing Turn-1 WMC-KV-PAD trailer so Turn 2 stamps its own Turn-2 challenge.
  - static buildWarmupTurn1Prompt(opts = {}) - Build zero-attachment '/neon low' Turn-1 READY prompt preserving Turn-1 WMC-KV-PAD.
  - static buildWarmupLaunchPlan(msg = {}, opts = {}) - Build a 0-attachment Turn-1 launch plus WARMING_TAB seed carrying deferred Turn-2 payload.
  - static isChatIdMounted(urlOrPath = "") - Return true when urlOrPath has promoted from root /app to a mounted /app/<chat_id> URL.
  - static initWarmingTabState(ctrl, seedPayload = {}, opts = {}) - Initialize SprintController into WARMING_TAB without decrementing maxDiscoveryTurns.
  - static async handleWarmingTabSettledTurn(ctrl, poll = null, opts = {}) - Handle Turn-1 READY settlement in WARMING_TAB and dispatch deferred Turn-2 files + prompt.

### chatx/lib/javascript/mxy/chatx/WindowBoundsController.js (381 lines, 16,018 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/TestWindowBoundsController.js))

- Summary: Persists right-docked window spawn preferences and captures live Chrome window bounds.
- Class WindowBoundsController - Manages Same-Window Tab vs. Right-Docked Window spawn mode and saved window bounds.
  - constructor(opts = {}) - Initializes storage, messenger relay, notification callback, and cached bounds state.
  - static normalizeSpawnMode(rawMode = "") - Normalizes a raw spawn mode or target token into same_window_tab or right_docked_window.
  - static sanitizeBounds(rawBounds = null) - Sanitizes raw window bounds into integer {left, top, width, height} fields or null.
  - static formatBoundsSummary(bounds = null) - Formats saved window bounds into a compact summary string without parentheses.
  - static buildWindowUpdateOptions(rawBounds = null) - Builds a macOS-safe chrome.windows.update payload with state normal and bounds.
  - static async applyWindowBoundsUpdate(winId, rawBounds = null, chromeApi = globalThis.chrome) - Applies macOS-safe normal-state window bounds via chrome.windows.update.
  - async loadPreferences() - Loads persisted spawnMode and windowBounds from chrome.storage.local.
  - async savePreferences(patch = {}) - Updates and persists spawnMode and/or windowBounds in chrome.storage.local.
  - async setSpawnMode(nextMode) - Sets and persists the active new-chat spawn mode.
  - async captureCurrentWindowBounds() - Captures current Chrome window bounds via background relay and saves them to storage.
  - async resolveSpawnPayload(overrides = {}) - Resolves target, spawnMode, and windowBounds, keeping autonomous spawns in same-window tabs.
  - async resolveRightWindowPayload(overrides = {}) - Resolves an explicit Right-Docked Window spawn payload using saved or default fallback bounds.
  - isSpawnSelectFocused(containerEl = null, shadowRoot = null) - Returns true when #gxSelSpawnMode currently holds active focus in shadowRoot or document.
  - mountControls(parentEl, opts = {}) - Mounts Same-Window Tab | Right-Docked Window selector and Save Bounds button into parentEl.

### chatx/lib/javascript/mxy/chatx/dom/DomCanary.js (209 lines, 7,122 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/dom/TestDomCanary.js))

- Summary: Declarative Gemini DOM selector contracts and golden drift detector.
- Class DomCanary - Audits Gemini UI contracts against normalized golden HTML skeletons.
  - constructor(opts = {}) - Initializes DomCanary with optional custom contracts and ancestor depth.
  - static getContracts(overrides = null) - Returns the ordered array of declared Gemini surface contract specs.
  - auditSurface(doc, surfaceId, goldenSpec = null, opts = {}) - Audits one declarative surface contract against a DOM tree and golden.
  - auditDocument(doc, goldensMap = {}, opts = {}) - Audits all configured contracts against a DOM document and goldens map.
  - auditHtml(rawHtml = "", goldensMap = {}, opts = {}) - Audits a raw HTML string against all configured contracts and goldens.
  - auditGoldenBundle(goldenBundle = {}, opts = {}) - Audits every surface sampleHtml inside a tracked golden bundle JSON.

### chatx/lib/javascript/mxy/chatx/dom/DomSkeletonNormalizer.js (299 lines, 11,564 bytes | Test: OK (chatx/tests/javascript/mxy/chatx/dom/TestDomSkeletonNormalizer.js))

- Summary: Normalizes Gemini DOM trees and HTML into stable golden skeletons.
- Class DomSkeletonNormalizer - Strips Angular/ripple noise, matches selectors, and captures ancestors.
  - static isStrippedAttribute(attrName = "", attrVal = "") - Returns true when attrName or attrVal carries Angular or VE noise.
  - static normalizeAttributeValue(rawValue = "") - Strips dynamic ng-menu-* hex/numeric and cdk-overlay-* suffixes.
  - static normalizeClassList(rawClass = "") - Cleans ripple and Angular transient tokens from a class list.
  - static normalizeStyleValue(rawStyle = "") - Strips ripple and animation declarations from an inline style string.
  - static parseHtmlToDom(rawHtml = "") - Parses an HTML string into a queryable lightweight mini-DOM root.
  - static serializeElement(el) - Serializes a DOM element into its normalized structural HTML skeleton.
  - static normalizeHtml(rawHtml = "") - Normalizes a raw HTML snippet into a deterministic structural skeleton.
  - static captureAncestorHtml(node, opts = {}) - Walks up N ancestors from node and captures bounded parent HTML.

### chatx/lib/javascript/mxy/core/chromex/AlternatePickerAdapter.js (747 lines, 73,417 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestAlternatePickerAdapter.js))

- Class AlternatePickerAdapter - Adapter handling dialog, bottom-sheet, segmented pill, Periodic-Table, and two-step thinking menus.
  - constructor(runtime = null) - Initializes AlternatePickerAdapter with optional runtime reference.
  - get name() - Returns the canonical adapter identifier.
  - async ensureThinkingLevel(targetLevel, opts = {}, doc = globalThis.document) - Synchronizes thinking level across segmented pills, dialogs, bottom-sheets, and two-step menus.
  - async ensureModelAndThinking(targetModel, targetLevel = null, opts = {}, doc = globalThis.document) - Synchronizes both target model and thinking level with closest-live catalog fallback.
  - static getMainWorldBootstraps() - Returns ordered self-contained MAIN-world bootstrap functions with zero ES6 closures.
  - static getMainWorldBootstrap() - Returns the primary MAIN-world alternate-picker runner stage function.
  - static installInCurrentContext(targetKernel = null) - Installs all alternate-picker stages in deterministic order and returns the kernel.

### chatx/lib/javascript/mxy/core/chromex/CdpTabKeepAwake.js (749 lines, 58,365 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestCdpTabKeepAwake.js))

- Class CdpTabKeepAwake - Manages per-tab chrome.debugger focus/screencast keep-awake and CDP file-input upload escalation.
  - constructor(opts = {}) - Initializes per-tab debugger state, counters, and event listeners.
  - bindChromeApi(chromeApi = globalThis.chrome) - Binds chrome.debugger and chrome.tabs listeners idempotently.
  - isHeld(tabId) - Returns true when tabId holds an active keep-awake record.
  - isSuppressedByUser(tabId) - Returns true when user dismissed the debugger banner for tabId.
  - clearUserSuppression(tabId) - Clears canceled_by_user suppression on tabId upon explicit start.
  - getTabStatus(tabId) - Returns a shallow status snapshot for tabId and screencast counters.
  - static createIpcBreaker(opts = {}) - Creates a TabIpcBreaker wired to detach chrome.debugger when a tab hangs.
  - async acquire(tabId, opts = {}) - Attaches chrome.debugger to tabId and enables CDP focus (screencast opt-in).
  - async syncActive(tabId, active = true, opts = {}) - Acquires keep-awake when active is true and releases when false.
  - async uploadFilesViaDebugger(tabId, fileSpecs = [], opts = {}) - Escalates attachment staging sequentially with live tray diff.
  - async release(tabId, reason = "released", opts = {}) - Stops active screencast and detaches debugger without touching DevTools.
  - async releaseAll(reason = "dispose", opts = {}) - Releases all currently tracked keep-awake tabs cleanly.
  - static async stageWithColdEscalation(tabId, { runStageFn, runReadyFn = null, fileSpecs = [], prompt = "", isColdTab = false, editorWaitMs = 15000, keepAwake = null, chromeApi = globalThis.chrome, sleepFn = null, opts = {} } = {}) - Stages files and prompt with CDP escalation and chip settling.
  - static async notifyStageErrorInTab(tabId, errText, { fileSpecs = [], msg = {}, kind = "stage", brandLabel = "MetaClaw", noticeType = "WMC_SHOW_NOTICE", bannerId = "wmc-gemx-stage-error-banner", injectedAttr = "data-gemx-injected", chromeApi = globalThis.chrome, sleepFn = null, keepAwake = null, opts = {} } = {}) - Surfaces a stage error or warning via HUD notice or MAIN-world banner.
  - static async clearStageErrorBannerInTab(tabId, { keepAwake = null, chromeApi = globalThis.chrome, ipcBreaker = null } = {}) - Clears any injected stage-error banner in tabId once chips mount.
- Public Functions:
  - installCdpTabKeepAwakeRouter(keepAwake, chromeApi = globalThis.chrome) - Installs MV3 runtime.onMessage handlers for CdpTabKeepAwake messages.

### chatx/lib/javascript/mxy/core/chromex/DomFileChipHelper.js (312 lines, 26,646 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestDomFileChipHelper.js))

- Class DomFileChipHelper - Encapsulates generic DOM file-chip matching, tray inspection, and drop-target discovery.
  - static toSafeUploadName(rawName) - Normalizes a filename for attachment trays, wrapping .json and .dot with .txt.
  - static extractUploadStem(safeName) - Extracts the lowercase stem of a safe upload filename for chip comparisons.
  - static doesChipEntryMatchSpec(chipLabel, spec, opts = null) - Returns true when a rendered attachment chip label matches a normalized spec.
  - static hasNewChipForSpec(preLabels, curLabels, spec) - Returns true when curLabels contains a newly appeared chip matching spec.
  - static findMissingSpecsAgainstChips(fileNames, chipLabels, stepVerified = null) - Returns normalized specs from fileNames without a matching chip in chipLabels.
  - static hasUploadAffordanceInDoc(doc = globalThis.document, visFn = null) - Returns true when doc exposes an enabled upload button, file input, or dropzone.
  - static collectAttachmentChips(doc = globalThis.document, visFn = null, cleanFn = null) - Collects visible attachment chip entries and metadata from doc's composer zone.
  - static collectPriorityDropTargets(doc = globalThis.document, editorEl = null) - Collects prioritized dropzone and composer targets from doc for file dispatch.
  - static getMainWorldBootstrap() - Returns the self-contained MAIN-world chip-helper bootstrap function.
  - static getMainWorldBootstraps() - Returns the ordered array of native zero-closure MAIN-world stage functions.
  - static installInCurrentContext(targetRt = null) - Installs all chip-matching and tray-DOM runtime helpers onto targetRt or window.

### chatx/lib/javascript/mxy/core/chromex/FlightEventRingBuffer.js (161 lines, 6,242 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestFlightEventRingBuffer.js))

- Class FlightEventRingBuffer - Bounded FIFO ring buffer storing up to 50 state-transition and picker flight events.
  - constructor(capacity = FlightEventRingBuffer.DEFAULT_CAPACITY) - Creates a bounded flight event ring buffer with default capacity of 50 events.
  - get capacity() - Returns maximum ring buffer event capacity.
  - get size() - Returns current number of buffered flight events.
  - record(eventInput = {}) - Appends a structured flight event and evicts oldest entry when exceeding capacity.
  - recordStateTransition(fromState, toState, detail = "") - Records a state transition when fromState and toState differ; returns entry or null.
  - snapshot() - Returns a shallow-cloned chronological array of buffered flight events.
  - clear() - Clears all buffered flight events in place.
  - static getMainWorldBootstrap() - Returns the self-contained MAIN-world bootstrap function with zero ES6 module closures.
  - static installInCurrentContext() - Installs the flight ring buffer helpers and runtime hooks in the current context.

### chatx/lib/javascript/mxy/core/chromex/FsHandleStore.js (170 lines, 5,718 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestFsHandleStore.js))

- Class FsHandleStore - IndexedDB FileSystemDirectoryHandle store, permission verifier, relative
  - constructor(opts = {})
  - open(idbFactory = globalThis.indexedDB)
  - async saveHandle(handle, key = this.defaultKey, idbFactory = globalThis.indexedDB)
  - async loadHandle(key = this.defaultKey, idbFactory = globalThis.indexedDB)
  - static async verifyPermission(handle, readWrite = true, allowPrompt = true)
  - static splitRelPath(relPath)
  - static async resolveDirChain(rootDirHandle, dirs, createDirs = false)
  - static async readTextFile(rootDirHandle, relPath)
  - static async readBinaryBase64(rootDirHandle, relPath, sliceBytes = FsHandleStore.DEFAULT_BASE64_SLICE_BYTES)
  - static async writeTextFile(rootDirHandle, relPath, content)
  - static async removeEntryIfExists(rootDirHandle, relPath)

### chatx/lib/javascript/mxy/core/chromex/GemMenuPopoverAdapter.js (229 lines, 14,710 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGemMenuPopoverAdapter.js))

- Class GemMenuPopoverAdapter - Adapter driving Gemini primary gem-menu and CDK overlay popover picker surface.
  - constructor(runtime = null) - Initializes GemMenuPopoverAdapter with optional runtime reference.
  - get name() - Returns the canonical adapter identifier.
  - async ensureThinkingLevel(targetLevel, opts = {}, doc = globalThis.document) - Synchronizes thinking level via runtime ensureThinkingLevelOnly or standalone gem-menu scan.
  - static getMainWorldBootstraps() - Returns ordered self-contained MAIN-world bootstrap functions with zero ES6 closures.
  - static getMainWorldBootstrap() - Returns the primary MAIN-world runner stage function for single-step inspection.
  - static installInCurrentContext(targetKernel = null) - Installs standalone gem-menu helpers in the current context and returns the kernel.

### chatx/lib/javascript/mxy/core/chromex/GeminiAccountIdentity.js (231 lines, 11,219 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiAccountIdentity.js))

- Class GeminiAccountIdentity - Extracts verified Google account identity and constructs account-scoped Gemini URLs.
  - static extractVerifiedAccountIdentity(doc = globalThis.document, win = globalThis.window, urlStr = "") - Extracts verified Google account email, Gaia ID, and /u/N index from OneGoogleBar and WIZ_global_data.
  - static buildAccountScopedGeminiUrl(targetUrlOrPath = "/app", identityOrEmail = null, fallbackUrlStr = "") - Builds an account-scoped Gemini URL preferring same-origin /u/N paths with ?authuser=email fallback.
  - static getMainWorldBootstrap() - Returns the self-contained MAIN-world bootstrap function with zero ES6 module closures.
  - static installInCurrentContext() - Installs verified account identity helpers onto window and runtime in the current context.
- Public Functions:
  - extractVerifiedAccountIdentity(doc = globalThis.document, win = globalThis.window, urlStr = "") - Extracts verified Google account email, Gaia ID, and /u/N index from OneGoogleBar and WIZ_global_data.
  - buildAccountScopedGeminiUrl(targetUrlOrPath = "/app", identityOrEmail = null, fallbackUrlStr = "") - Builds an account-scoped Gemini URL preferring same-origin /u/N paths with ?authuser=email fallback.

### chatx/lib/javascript/mxy/core/chromex/GeminiComposerUploader.js (490 lines, 81,970 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiComposerUploader.js))

- Class GeminiComposerUploader - Encapsulates Stage-3 MAIN-world Quill composer, user-draft guard, and binary/audio attachment uploader.
  - static toSafeUploadName(rawName) - Normalizes a filename for Gemini's attachment tray, wrapping .json and .dot files with .txt.
  - static inferUploadMime(rawName, explicitMime = "", isBinary = false) - Normalizes upload MIME type to text/plain for UTF-8 text/code and canonical binary MIMEs.
  - static extractUploadStem(safeName) - Extracts the lowercase stem of a safe upload filename for chip-matching comparisons.
  - static doesChipEntryMatchSpec(chipLabel, spec, opts = null) - Returns true when a rendered Gemini attachment chip label matches a normalized upload spec.
  - static hasNewChipForSpec(preLabels, curLabels, spec) - Returns true when curLabels contains a newly appeared chip matching spec's stem prefix over preLabels.
  - static findMissingSpecsAgainstChips(fileNames, chipLabels, stepVerified = null) - Returns normalized specs from fileNames that do not yet have a matching chip in chipLabels.
  - static hasUploadAffordanceInDoc(doc = globalThis.document, visFn = null) - Returns true when doc exposes an enabled upload button, file input, or dropzone affordance.
  - static clearComposerAttachmentChips(doc = globalThis.document) - Click-removes all composer attachment chips and resets file inputs.
  - static pruneDuplicateAttachmentChips(doc = globalThis.document, expectedSpecs = []) - Click-removes numbered duplicate (1)/(2) chips when base chip exists.
  - static getMainWorldBootstrap() - Returns the self-contained Stage-3 MAIN-world bootstrap function with zero ES6 closures.
  - static getMainWorldBootstraps() - Returns the ordered array of native Stage-3 MAIN-world bootstrap functions.
  - static installInCurrentContext(targetRt = null) - Installs Stage-3 composer and uploader runtime helpers onto targetRt or window.

### chatx/lib/javascript/mxy/core/chromex/GeminiMainWorldKernel.js (406 lines, 25,899 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiMainWorldKernel.js))

- Class GeminiMainWorldKernel - Encapsulates Stage-1 MAIN-world state, velocity/auto-heal, CustomEvent sleep/rAF, and DOM helpers.
  - static getMainWorldBootstrap() - Returns the self-contained Stage-1 MAIN-world bootstrap function with zero ES6 closures.
  - static getMainWorldBootstraps() - Returns the ordered array of native Stage-1 MAIN-world bootstrap functions.
  - static getMainWorldSleepBootstrap() - Returns the self-contained MAIN-world hidden-tab CustomEvent sleep and rAF bridge bootstrap.
  - static installInCurrentContext(targetRt = null) - Installs all Stage-1 MAIN-world kernel primitives in the current context and returns version.

### chatx/lib/javascript/mxy/core/chromex/GeminiModalAndPickerRuntime.js (709 lines, 63,668 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiModalAndPickerRuntime.js))

- Class GeminiModalAndPickerRuntime - Encapsulates Stage-2 MAIN-world wellness modal dismissal and strict-IDLE thinking/model selection.
  - static dismissWellnessBreakModal(doc = globalThis.document) - Detects and clicks the dismiss or continue control on an open Gemini wellness-break modal.
  - static scrapeCatalogFromDoc(doc = globalThis.document, opts = {}) - Scrapes live bard-mode-switcher and CDK overlay model/thinking capabilities from doc.
  - static resolveClosestLiveOption(discoveredSnapshot, desired = {}) - Resolves the closest verified live model and thinking level when exact match is disabled.
  - static getMainWorldBootstrap() - Returns the self-contained Stage-2 MAIN-world bootstrap function with zero ES6 closures.
  - static getMainWorldBootstraps() - Returns the ordered array of native Stage-2 MAIN-world bootstrap functions.
  - static installInCurrentContext(targetRt = null) - Installs Stage-2 wellness dismissal and picker runtime helpers onto targetRt or window.

### chatx/lib/javascript/mxy/core/chromex/GeminiModelCatalogScraper.js (335 lines, 18,484 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiModelCatalogScraper.js))

- Class GeminiModelCatalogScraper - Scrapes live Gemini model/thinking pickers, caches per /u/{N} slot, and detects catalog drift.
  - static get VERSION() - Returns the scraper schema version string.
  - static normalizeSlotKey(urlOrSlot = "") - Extracts the non-negative integer /u/{N} account slot from a URL, path, or integer.
  - static slugifyModelLabel(rawLabel = "", rawId = "") - Normalizes a Gemini model label or identifier into a canonical lowercase slug.
  - static normalizeThinkingLevel(rawText = "") - Normalizes a thinking-level label into XHIGH, HIGH, MED, LOW, or NONE.
  - static scrapeCatalogFromDoc(doc = globalThis.document, opts = {}) - Scrapes live bard-mode-switcher and CDK overlay items and thinking levels from doc.
  - static buildSlotCatalogSnapshot(rawInput = {}, opts = {}) - Normalizes and caches a discovered model catalog snapshot keyed by /u/{N} slot.
  - static diffCatalogAgainstExpected(discoveredSnapshot, expectedCatalog, opts = {}) - Compares a discovered live catalog snapshot against expected_catalog for drift.
  - static resolveClosestLiveOption(discoveredSnapshot, desired = {}) - Resolves the closest verified live model and thinking level when exact match is unavailable.
  - static getMainWorldBootstrap() - Returns the primary MAIN-world catalog-scraper stage function with zero ES6 closures.
  - static getMainWorldBootstraps() - Returns the ordered array of native MAIN-world bootstrap functions with zero closures.
  - static installInCurrentContext(targetRt = null) - Installs all model catalog scraper stages onto targetRt or window in current context.

### chatx/lib/javascript/mxy/core/chromex/GeminiPageRuntime.js (303 lines, 18,005 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiPageRuntime.js))

- Class GeminiPageRuntime - ES6 wrapper for the self-contained Chrome MV3 MAIN-world Gemini DOM runtime.
  - static getMainWorldBootstrap() - Returns the self-contained MAIN-world bootstrap function suitable for executeScript serialization.
  - static getMainWorldPickerBootstrap() - Returns the self-contained MAIN-world picker, UI snapshot, and identity bootstrap function.
  - static getMainWorldWellnessBootstrap() - Returns the self-contained MAIN-world wellness-modal dismisser and strict IDLE picker guard bootstrap.
  - static getMainWorldSleepBootstrap() - Returns the self-contained MAIN-world hidden-tab CustomEvent sleep bridge bootstrap without hijacking global setTimeout.
  - static dismissWellnessBreakModal(doc = globalThis.document) - Detects and clicks the dismiss or continue control on an open Gemini wellness-break modal.
  - static serializeUiAnomalySnapshot(doc = globalThis.document, opts = {}) - Serializes a sanitized <= 8 KB UI anomaly DOM skeleton with zero chat or attachment text.
  - static extractVerifiedAccountIdentity(doc = globalThis.document, win = globalThis.window, urlStr = "") - Extracts verified Google account email, Gaia ID, and /u/N index from DOM and WIZ_global_data.
  - static buildAccountScopedGeminiUrl(targetUrlOrPath = "/app", identityOrEmail = null, fallbackUrlStr = "") - Builds an account-scoped Gemini URL preferring ?authuser=email with /u/N fallback.
  - static installInCurrentContext() - Installs the Gemini runtime, wellness/IDLE guards, sleep bridge, and picker/identity addon.
  - static toSafeUploadName(rawName) - Normalizes a filename for Gemini's attachment tray, wrapping .json and .dot files with .txt.
  - static extractUploadStem(safeName) - Extracts the lowercase stem of a safe upload filename for chip-matching comparisons.
  - static doesChipEntryMatchSpec(chipLabel, spec) - Returns true when a rendered Gemini attachment chip label matches a normalized upload spec.
  - static findMissingSpecsAgainstChips(fileNames, chipLabels) - Returns normalized specs from fileNames that do not yet have a matching chip in chipLabels.
  - static async waitForEditorReady(tabIdOrOpts = 15000, opts = {}, scriptingApi = globalThis.chrome?.scripting) - Waits up to maxWaitMs (default 15000ms) for Gemini's .ql-editor (and optional upload affordance) to mount.
  - static async attachAndPopulateOrSendInMainWorld(tabIdOrPayload = {}, payload = {}, scriptingApi = globalThis.chrome?.scripting) - Populates non-empty Quill prompt text first, uploads fileSpecs second, and optionally triggers Send in MAIN world.
  - static async executeInMainWorld(tabId, pageRunnerFn, payload, scriptingApi = globalThis.chrome?.scripting, opts = {}) - Ensures the MAIN-world bootstrap is mounted in tabId and executes pageRunnerFn with payload.

### chatx/lib/javascript/mxy/core/chromex/GeminiPageStateMonitor.js (672 lines, 33,150 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiPageStateMonitor.js))

- Class GeminiPageStateMonitor - Tracks canonical Gemini DOM lifecycle states, turn baselines, collapsed thinking, and strict non-code quota signals.
  - static get DEFAULT_CHAR_VELOCITY_WINDOW_MS() - Returns the default 2500ms character-velocity streaming tail window.
  - constructor(opts = {}) - Initializes stateful monitor counters, velocity/auto-heal windows, and transition history.
  - static get DEFAULT_STALE_STREAM_AUTO_HEAL_MS() - Returns the default 6000ms zero-delta auto-heal window for wedged baselines and streams.
  - ensureNodeTurnUid(node, prefix = "t") - Assigns or reads a stable monotonic turn UID on a user-query or model-response DOM node.
  - static extractNodeMessageId(node) - Extracts a server or Angular message identifier from a turn element or its immediate children if present.
  - static buildTurnFingerprint({ count = 0, uid = "", messageId = "", cleanText = "" } = {}) - Builds a deterministic turn fingerprint with UID, message ID, and text.
  - static evaluateBaselineAdvancement(baseline = {}, current = {}) - Evaluates whether a new user or model turn mounted relative to baseline.
  - static hasCompletedThoughtDurationLabel(headerText = "") - Returns true when thought header text reports completed duration.
  - static evaluateThinkingActivity(opts = {}) - Evaluates whether a turn is actively reasoning in thoughts or spinner.
  - static isHardStopRefusal(cleanText = "") - Returns true when cleanText begins with an explicit AGENTS.md HARD STOP refusal banner.
  - static classifyQuotaAndStreamErrors(opts = {}) - Disambiguates upload-session, rate-burst, quota-tier, and stream errors.
  - static evaluatePreMountRollback(opts = {}) - Computes pre-mount rollback telemetry including wiped chips and alerts.
  - static deriveCanonicalState(opts = {}) - Derives canonical page state from DOM signals, errors, and baseline.
  - markSubmissionStarted(baseline = null) - Records an outbound submission baseline so ambient state queries reflect SUBMITTED_PRE_MOUNT until settled.
  - clearActiveSubmission() - Clears any active outbound submission baseline and returns the monitor to IDLE when appropriate.
  - recordObservation(signalSnapshot = {}) - Updates velocity/auto-heal and rollback state and returns canonical state.

### chatx/lib/javascript/mxy/core/chromex/GeminiPickerAndIdentity.js (233 lines, 15,577 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiPickerAndIdentity.js))

- Class GeminiPickerAndIdentity - Static bootstrapper and backward-compatible facade for MAIN-world picker adapters and identity.
  - static getMainWorldBootstrap() - Returns the self-contained MAIN-world bootstrap function with zero ES6 module closures.
  - static getMainWorldBootstraps() - Returns the ordered array of native zero-closure MAIN-world stage bootstrap functions.
  - static installInCurrentContext() - Installs picker fallback adapters, flight ring buffer, snapshot, and identity in current context.

### chatx/lib/javascript/mxy/core/chromex/GeminiResponseActionBar.js (176 lines, 8,018 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiResponseActionBar.js))

- Class GeminiResponseActionBar - Extracts clean turn Markdown, wraps collision-safe >= 4-tick fences, and builds Copy action descriptors.
  - static findMaxBacktickRun(text = "") - Returns the length of the longest contiguous backtick run inside text.
  - static wrapMarkdownFence(rawMarkdown = "", opts = {}) - Wraps rawMarkdown in a collision-safe >= minTicks (default 4) backtick fence.
  - static extractRawMarkdown(turnOrText = "", opts = {}) - Extracts normalized raw Markdown from a string, turn record, or response DOM node.
  - static buildCopyPayload(turnOrText = "", actionId = GeminiResponseActionBar.ACTION_IDS.COPY_RAW_MD, opts = {}) - Builds the clipboard payload for either Copy Raw MD or Copy 4-Tick Fence.
  - static async copyTextToClipboard(text = "", opts = {}) - Copies text to the clipboard via navigator.clipboard with textarea execCommand fallback.
  - static buildActionDescriptors(turnOrText = "", opts = {}) - Builds reusable Copy Raw MD and Copy 4-Tick Fence action descriptors for a turn.

### chatx/lib/javascript/mxy/core/chromex/GeminiSidebarController.js (227 lines, 14,144 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiSidebarController.js))

- Class GeminiSidebarController - Drives Gemini left-sidebar canonical sprint chat renaming with safe collapsed fallback.
  - static formatCanonicalSprintTitle(opts = {}) - Formats a canonical '<primary_project>: Sprint <sprint_id>' chat title.
  - static extractChatIdFromUrl(urlOrPath = "") - Extracts the lowercase Gemini chatId from a conversation URL or pathname.
  - static isSidebarMounted(doc = globalThis.document) - Returns true when Gemini's left conversation sidebar is mounted and visible in doc.
  - static findChatRowInSidebar(doc = globalThis.document, chatId = "") - Locates the active or chatId-matched conversation row in Gemini's left sidebar.
  - static async renameChatInSidebar(opts = {}, doc = globalThis.document) - Renames the target chat in Gemini's left sidebar via 3-dot More -> Rename idempotently.
  - static getMainWorldBootstrap() - Returns the self-contained MAIN-world sidebar bootstrap function with zero closures.
  - static getMainWorldBootstraps() - Returns the ordered array of native zero-closure MAIN-world sidebar stages.
  - static installInCurrentContext(targetRt = null) - Installs sidebar discovery and rename runtime helpers onto targetRt or window.

### chatx/lib/javascript/mxy/core/chromex/GeminiStreamAndStopRuntime.js (472 lines, 56,685 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiStreamAndStopRuntime.js))

- Class GeminiStreamAndStopRuntime - Encapsulates Stage-4 MAIN-world stream polling, turn Markdown extraction, and zombie-stream Stop recovery.
  - static detectZombieReconnectBanner(doc = globalThis.document) - Detects an active non-code Reconnecting to response banner in doc and returns its text or empty string.
  - static getMainWorldBootstrap() - Returns the self-contained Stage-4 MAIN-world bootstrap function with zero ES6 closures.
  - static getMainWorldBootstraps() - Returns the ordered array of native Stage-4 MAIN-world bootstrap functions.
  - static installInCurrentContext(targetRt = null) - Installs Stage-4 stream, stop, Markdown, and zombie-recovery helpers onto targetRt or window.

### chatx/lib/javascript/mxy/core/chromex/GeminiUiAnomalySerializer.js (274 lines, 17,572 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiUiAnomalySerializer.js))

- Class GeminiUiAnomalySerializer - Serializes sanitized <= 8 KB UI anomaly DOM skeletons with zero chat or composer leakage.
  - static classifyNodePriority(el = null) - Classifies a candidate DOM element into priority bucket 0..3 for snapshot retention.
  - static serializeUiAnomalySnapshot(doc = globalThis.document, opts = {}) - Serializes a sanitized <= 8 KB DOM skeleton with zero chat prose, composer, or attachment text.
  - static sanitizeShortText(raw = "", maxLen = GeminiUiAnomalySerializer.MAX_LABEL_CHARS) - Sanitizes short UI control text, collapsing whitespace and redacting any email literals.
  - static utf8ByteLength(str = "") - Computes exact UTF-8 byte length of a string with pure-JS surrogate fallback.
  - static getMainWorldBootstrap() - Returns the self-contained MAIN-world bootstrap function with zero ES6 module closures.
  - static installInCurrentContext() - Installs the UI anomaly serializer onto window and runtime in the current context.
- Public Functions:
  - serializeUiAnomalySnapshot(doc = globalThis.document, opts = {}) - Serializes a sanitized <= 8 KB DOM skeleton with zero chat prose, composer, or attachment text.

### chatx/lib/javascript/mxy/core/chromex/GeminiUsageScraper.js (467 lines, 20,013 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestGeminiUsageScraper.js))

- Class GeminiUsageScraper - Extracts 5-hour and weekly quota percentages and reset epochs from Gemini usage pages.
  - static extractAccountSlot(urlOrSlot = "", fallbackSlot = 0) - Extracts non-negative integer /u/{N} account slot from a URL, path, or integer.
  - static buildUsageUrl(accountSlotOrUrl = 0, origin = GEMINI_DEFAULT_ORIGIN) - Builds the canonical https://gemini.google.com/u/{N}/usage endpoint URL.
  - static parsePercentage(rawVal) - Parses a percentage token or number into a clamped [0, 100] value, or null.
  - static parseResetTimestamp(rawInput, nowMs = Date.now()) - Parses relative countdowns, ISO dates, or wall times into epoch milliseconds.
  - static isSignInOrWafHtml(rawHtml = "", finalUrl = "") - Returns true when rawHtml indicates a Google /sorry WAF challenge or sign-in redirect.
  - static parseUsageHtml(htmlText = "", opts = {}) - Parses a /u/{N}/usage HTML or WIZ response string into a structured quota snapshot.
  - static parseUsageDom(doc, opts = {}) - Extracts a structured quota snapshot from a live or mock DOM Document or Element.
  - static parseUsageSnapshot(input, opts = {}) - Parses an HTML string, DOM root, or plain object into a normalized quota snapshot.

### chatx/lib/javascript/mxy/core/chromex/HumanPaceClock.js (172 lines, 8,004 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestHumanPaceClock.js))

- Class HumanPaceClock - Generates jittered 1.2-2.6s human dwell delays across MV3 service-worker and MAIN-world steps.
  - constructor(opts = {}) - Initializes a reusable dwell clock with optional range, rngFn, sleepFn, and skip defaults.
  - static resolveRange(opts = null) - Resolves normalized [minMs, maxMs] dwell bounds defaulting to 1200-2600ms.
  - static sampleDelayMs(opts = null) - Samples a jittered integer dwell duration in milliseconds, or 0 when skipped.
  - static async dwell(phase = "step", opts = {}) - Awaits a jittered 1.2-2.6s dwell delay for phase using injectable sleep or WorkerTimer.
  - sampleDelayMs(overrides = {}) - Samples a jittered dwell duration using instance defaults merged with overrides.
  - async dwell(phase = "step", overrides = {}) - Awaits a jittered dwell delay for phase using instance defaults merged with overrides.
  - static getMainWorldBootstrap() - Returns the zero-closure MAIN-world human-pace bootstrap function.
  - static getMainWorldBootstraps() - Returns the ordered array of zero-closure MAIN-world human-pace bootstrap functions.
  - static installInCurrentContext(targetRt = null) - Installs rt.dwellHumanPace onto targetRt or window in the current context.

### chatx/lib/javascript/mxy/core/chromex/KvPossessionLedger.js (752 lines, 35,168 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestKvPossessionLedger.js))

- Class KvPossessionLedger - Tracks CSPRNG multi-anchor Proof-of-KV-Possession pads, per-turn pins, and KV-ACK verification.
  - constructor(opts = {}) - Initializes a per-chat KV-possession ledger with optional crypto, chatScope, and maxKnownTurn bindings.
  - static classifyTurnBand(turnCount = 0) - Classifies turnCount into GREEN (0-19), YELLOW (20-23), or RED (24+) compaction-risk bands.
  - static generateHexSecret(hexLen = KvPossessionLedger.DEFAULT_HEX_LEN, cryptoApi = globalThis.crypto) - Generates a lowercase hexadecimal CSPRNG secret of hexLen characters via WebCrypto.
  - static stripFencedCodeBlocks(rawText = "") - Strips 3..6-backtick/tilde fenced blocks and inline backtick code spans so literals never spoof KV-ACK tags.
  - allocateFilePadId(preferredId = null) - Allocates or normalizes a monotonic F{n} file-pad identifier without colliding with prior file pads.
  - nextFilePadId() - Peeks the next unused monotonic F{n} file-pad identifier without mutating ledger state.
  - generateTurn1Pad(chatScope = this.chatScope, slotCount = KvPossessionLedger.DEFAULT_TURN1_SLOTS, opts = {}) - Mints and stores a 1-line 40-slot Turn-1 or late-bootstrap anchor_turn=k pad where each slot is used once.
  - generateFileEofPad(fileId = null, fileName = "attachment.txt", slotCount = KvPossessionLedger.DEFAULT_FILE_SLOTS) - Mints and registers an 8-slot attachment EOF pad trailer using monotonic F{n} identifiers.
  - registerFilePad(padSpec = {}, opts = {}) - Registers a file-EOF pad, rewriting duplicate F{n} IDs on different fileNames or recording legacy variants.
  - recordTurnPin(turnIndex, pinHex = null) - Records or mints the 6-hex breadcrumb pin for positive integer turnIndex and updates maxKnownTurn.
  - prepareOutboundChallenge(turnIndex, opts = {}) - Mints Turn-t pin and selects up to 3 un-echoed historical challenges (T1, midpoint T{m}, F{n}).
  - stampOutboundPrompt(promptText = "", turnIndex = 1, opts = {}) - Stamps an outbound user prompt idempotently with Turn-1/anchor_turn=k pad and tail WMC-KV challenge.
  - verifyAssistantResponse(responseText = "", expectedChallenge = null) - Verifies a settled assistant response against expectedChallenge outside fenced and inline code spans.
  - rehydrateFromDomTurns(domTurns = [], opts = {}) - Reconstructs pads, stamped t=N pins, maxKnownTurn, and consumed slots from rendered browser DOM turns.
  - toJSON() - Serializes ledger pads, stamped pins, monotonic counters, and consumed challenge state to plain JSON.
  - static fromJSON(snapshot = {}, opts = {}) - Hydrates a KvPossessionLedger instance from a serialized toJSON snapshot.
- Public Functions:
  - sanitizeIdentifier(rawVal, fallback = "chat", maxLen = 48) - Sanitizes a raw identifier into a bounded alphanumeric/underscore slug.
  - formatSlotNumber(slotNum, padWidth = 2) - Formats a 1-based slot number with leading zero-padding below 100.
  - normalizeChallengeKey(rawKey) - Normalizes a challenge key such as T1#02, F1#03, or T05 into canonical uppercase form.
  - parseSlotPairs(rawPairsText = "") - Parses whitespace-separated slot=hex pairs from a pad body string into a 1-based slot object.
  - maskPromptCodeSpans(rawPrompt = "") - Masks fenced (closed or unclosed) and inline code spans with non-whitespace sentinels for tail scans.

### chatx/lib/javascript/mxy/core/chromex/PeriodicTablePickerGuard.js (248 lines, 13,874 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestPeriodicTablePickerGuard.js))

- Class PeriodicTablePickerGuard - Manages MAIN-world Periodic Table Easter-egg detection, dismissal, and picker entry hooks.
  - static getPreSyncBootstraps() - Returns zero-closure stages that run after menu overlay setup and before picker sync.
  - static getPostSyncBootstraps() - Returns zero-closure stages that wrap ensureThinkingLevelOnly and ensureModelSelected.
  - static getMainWorldBootstraps() - Returns all zero-closure Periodic Table guard stages in installation order.
  - static getMainWorldBootstrap() - Returns the primary Periodic Table detection bootstrap stage.
  - static installInCurrentContext(targetRt = null) - Installs all Periodic Table guard stages onto targetRt or window runtime.

### chatx/lib/javascript/mxy/core/chromex/PickerClosedPillResolver.js (608 lines, 36,473 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestPickerClosedPillResolver.js))

- Class PickerClosedPillResolver - Resolves closed/split model & thinking pills, per-tab cache, and picker DOM diagnostics.
  - static isExplicitModeSwitcher(el = null) - Returns true when el is or resides inside an explicit bard-mode-switcher target.
  - static async unoccludeMobileSidenav(doc = globalThis.document, opts = {}) - Collapses an open mobile sidenav occluding the header mode picker before inspection.
  - static normalizeSlotKey(urlOrSlot = "") - Extracts the non-negative integer /u/{N} account slot key from a URL, path, or number.
  - static normalizeModelAndGear(rawText = "") - Normalizes a raw picker label into canonical model family and thinking gear tokens.
  - static parseCurrentlyAriaLabel(rawText = "") - Parses 'Open mode picker, currently <Family> <Level>' aria-labels into family and gear.
  - static readPickerSpans(el = null) - Reads live .picker-primary-text and .picker-secondary-text closed pill spans.
  - static recordVerifiedPickerState(state = {}, opts = {}) - Records verified model family and thinking gear in the per-slot/pathname tab cache.
  - static invalidateVerifiedPickerCache(opts = {}) - Invalidates cached verified picker state for the active scope or all scopes.
  - static resolveClosedOrSplitPill(doc = globalThis.document, desired = {}, opts = {}) - Resolves closed/split pills, open-menu checked state, or cached verified tab state.
  - static buildPickerDiagnostics(doc = globalThis.document, ctx = {}) - Collects structured pillText, menuFound, activeSlot, and sibling diagnostics from doc.
  - static formatFailureDetail(diag = {}, prefix = "") - Formats structured picker DOM diagnostics into an explicit failure detail suffix.
  - static getMainWorldBootstraps() - Returns ordered zero-closure MAIN-world bootstrap stage functions.
  - static getMainWorldBootstrap() - Returns the primary MAIN-world stage function.
  - static installInCurrentContext(targetRt = null) - Installs closed-pill resolver stages onto targetRt or window runtime and returns it.

### chatx/lib/javascript/mxy/core/chromex/PickerSubmenuHelper.js (312 lines, 17,865 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestPickerSubmenuHelper.js))

- Class PickerSubmenuHelper - Handles Helium family parsing, closed-pill aria-labels, and two-step Thinking submenus.
  - static get FAMILY_TOKENS() - Returns canonical model family tokens including helium alongside hydrogen.
  - static normalizeModelText(raw = "") - Normalizes raw picker text by stripping icons, prefixes, and hyphen separators.
  - static extractFamily(raw = "") - Extracts the canonical lowercase model family token including helium.
  - static normalizeGear(raw = "") - Normalizes thinking effort text into XHIGH, HIGH, MED, LOW, or empty string.
  - static parseCurrentlyAriaLabel(rawText = "") - Parses 'Open mode picker, currently <Family> <Level>' aria-labels into family and gear.
  - static isThinkingSubmenuRow(elOrText, getTextParts = null) - Returns true when elOrText represents a collapsed Thinking level submenu row.
  - static findThinkingSubmenuRow(items = [], getTextParts = null) - Finds the first collapsed Thinking level submenu trigger row in items.
  - static async expandThinkingSubmenu(submenuEl, opts = {}) - Expands a collapsed Thinking level submenu row via click or keyboard navigation.
  - static async selectLevelFromSubmenu(spec, opts = {}) - Expands a collapsed Thinking level submenu and selects/verifies the requested gear.
  - static getMainWorldBootstraps() - Returns ordered zero-closure MAIN-world bootstrap stage functions.
  - static getMainWorldBootstrap() - Returns the primary MAIN-world core stage function.
  - static installInCurrentContext(targetRt = null) - Installs all PickerSubmenuHelper stages onto targetRt or window runtime.

### chatx/lib/javascript/mxy/core/chromex/PromptAttachmentGuard.js (743 lines, 30,897 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestPromptAttachmentGuard.js))

- Class PromptAttachmentGuard - Capture-phase guard preventing composer sends with missing attachments.
  - constructor(opts = {}) - Bind DOM handles, upload registry, bypass callbacks, and modal state.
  - static stripIgnoredRegions(rawText = "") - Strip fenced blocks, blockquotes, and WMC-KV stamps from prompt text.
  - static normalizeAttachmentToken(rawName = "") - Strip paths, __ prefixes, and .txt wrappers into {full, stem} tokens.
  - static editDistance(a = "", b = "") - Compute Levenshtein edit distance between two strings.
  - static doesCandidateMatchClaim(claimName = "", candidateName = "") - Match claim against candidate by stem, prefix, or edit distance <= 2.
  - static extractAttachmentClaims(rawText = "", chipCount = 0) - Extract named and 0-chip unnamed attachment claims from prompt text.
  - static evaluatePrompt(rawText = "", { chipLabels = [], registryNames = [] } = {}) - Evaluate prompt text against chips and registry for missing files.
  - collectAvailableAttachments() - Collect live composer chip labels and scoped uploadedRegistry names.
  - inspectCurrentComposer(editorEl = null) - Inspect current composer text and attachments and return verdict.
  - dismissModal(focusEditor = true) - Close the confirmation modal and return focus to the composer.
  - async forceSubmitPending() - Close the modal and submit the pending prompt with guard bypassed.
  - install() - Attach capture-phase keydown and click listeners idempotently.
  - uninstall() - Remove capture-phase listeners and close any open modal cleanly.

### chatx/lib/javascript/mxy/core/chromex/SafeTabSpawner.js (481 lines, 20,624 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestSafeTabSpawner.js))

- Class SafeTabSpawner - Coordinates rate-limited, same-window, WAF-aware Gemini tab creation across Chrome MV3 extensions.
  - constructor(opts = {}) - Initialize rate-limit windows, bound sleep, WAF cooldown, and clock.
  - static isSorryOrWafUrl(urlStr = "") - Returns true when urlStr points to Google's /sorry rate-limit challenge endpoint.
  - static isUnusualTrafficError(errOrText = "") - Returns true when an error message or page text indicates a Google /sorry unusual-traffic block.
  - static formatWafBlockMessage(detail = "", remainingMs = 0) - Formats an operator-facing diagnostic message when Google's /sorry block trips the circuit breaker.
  - static formatRetryWait(waitMs = 0) - Formats a millisecond retry cooldown into compact human-readable minutes and seconds (e.g. '3m 42s').
  - static sanitizeWindowBounds(rawBounds = null) - Sanitizes optional Chrome window bounds into integer {left, top, width, height} fields.
  - recordWafBlock(reason = "google_sorry_redirect", chromeApi = globalThis.chrome) - Latches the browser-wide WAF cooldown circuit breaker and invokes onWafTripped to halt background activity.
  - clearWafBlock(chromeApi = globalThis.chrome) - Clears any active WAF cooldown latch and resets persisted session block timestamps.
  - getWafStatus(chromeApi = globalThis.chrome) - Returns current WAF cooldown status and remaining milliseconds for chromeApi.
  - async inspectTabForWaf(tabId, chromeApi = globalThis.chrome) - Inspects tabId URL after navigation and trips the WAF circuit breaker if redirected to google.com/sorry.
  - claimTab(tabId, claimOwner = "claimed", chromeApi = globalThis.chrome) - Exclusively claim tabId for claimOwner; return false if taken.
  - isTabClaimed(tabId, chromeApi = globalThis.chrome) - Return true when tabId has already been exclusively claimed.
  - async openGeminiTab(opts = {}) - Open a Gemini tab or right-docked window with optional FIFO queuing and tab claim.

### chatx/lib/javascript/mxy/core/chromex/TabIpcBreaker.js (221 lines, 10,173 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestTabIpcBreaker.js))

- Class TabIpcBreaker - Per-tab 1-in-flight 4s IPC timeout circuit breaker for MV3 sendMessage and executeScript.
  - constructor(opts = {}) - Initializes per-tab in-flight locks, hung-tab pause map, and injectable timer seams.
  - isInFlight(tabId) - Returns true when tabId currently has an in-flight IPC call.
  - isTabHung(tabId) - Returns true when tabId tripped the timeout circuit breaker and is paused.
  - shouldSkipTick(tabId) - Returns true when periodic ticks for tabId must pause due to in-flight or hung state.
  - getTabState(tabId) - Returns a shallow diagnostic snapshot of in-flight and hung state for tabId.
  - resetTab(tabId) - Clears the hung-tab pause latch for tabId so ticks and IPC resume.
  - clearTab(tabId) - Removes all in-flight and hung tracking state for tabId on tab removal.
  - async runWithGuard(tabId, opName, invokeFn, opts = {}) - Enforces 1-in-flight concurrency and a 4s timeout circuit breaker around invokeFn.
  - async sendMessage(tabId, payload, opts = {}) - Sends a 1-in-flight 4s timeout-guarded chrome.tabs.sendMessage call to tabId.
  - async executeScript(tabId, injectSpec, opts = {}) - Runs a 1-in-flight 4s timeout-guarded chrome.scripting.executeScript call on tabId.
  - dispose() - Clears all tracked in-flight and hung tab states on teardown.

### chatx/lib/javascript/mxy/core/chromex/TabSidePanelRouter.js (401 lines, 13,383 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestTabSidePanelRouter.js))

- Class TabSidePanelRouter - Shared Chrome MV3 per-tab sidepanel router, sidepanel-side tab resolver,
  - static install(opts = {}, chromeApi = globalThis.chrome)
  - static parseTabIdFromSearch(locationSearch = "")
  - static deriveAccountScopedUrl(currentTabUrl, origin, defaultUrl, appPathSuffix = "/app")
  - static async isTabOpen(tabId, chromeApi = globalThis.chrome)
  - static async resolveInitialTabId(initialTabId, origin = "", chromeApi = globalThis.chrome)
  - static async resolveLockedTab(opts = {}, chromeApi = globalThis.chrome)
  - static formatTabStateKey(keyPrefix, tabId = null)
  - static async loadIsolatedTabState(opts = {}, chromeApi = globalThis.chrome) - Loads isolated per-tab run state (<keyPrefix><tabId>) with live-tab verification:
  - static async saveIsolatedTabState(keyPrefix, tabId, stateObj, chromeApi = globalThis.chrome)
  - static async loadVersionedState(storageKey, schemaVersion, defaultState = {}, busyStatuses = [], pausedStatus = "PAUSED", chromeApi = globalThis.chrome)
  - static async saveVersionedState(storageKey, stateObj, chromeApi = globalThis.chrome)

### chatx/lib/javascript/mxy/core/chromex/ThinkingIdleGuard.js (233 lines, 9,021 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestThinkingIdleGuard.js))

- Class ThinkingIdleGuard - Evaluates 600s pre-output thinking holds and structural DOM readiness.
  - static bindMonitor(monitorCls) - Binds ThinkingIdleGuard onto a GeminiPageStateMonitor class seam.
  - static bindHostCallable(fn, receiver = globalThis) - Binds a host callable to its owning receiver to prevent Illegal invocation.
  - static hasCompletedDuration(headerText = "") - Returns true when headerText indicates a completed thought duration.
  - static evaluateThinking({ hasThoughtsContainer = false, thoughtHeaderText = "", hasBottomActionBar = false, ariaBusy = false, hasProgressSpinner = false, visibleChars = 0, stopVisible = false, hasExplicitError = false, stalledMs = 0, maxPreOutputStallMs = ThinkingIdleGuard.PRE_OUTPUT_THINKING_CAP_MS, maxPostOutputStallMs = ThinkingIdleGuard.POST_OUTPUT_THOUGHT_STALL_MS, } = {}) - Evaluates active pre-output (600s) and post-output (15s) thinking.
  - static hasTelemetryFooter(text = "") - Returns true when text contains a settled Context Telemetry footer.
  - static isSettledErrorStubText(text = "", { hasCodeBlocks = false } = {}) - Returns true when text is a short non-code canned Neon or platform error stub.
  - static canClearPhantomStop({ stopVisible = false, hasBottomActionBar = false, hasTurnTelemetry = false, hasTelemetryFooter = false, hasTelemetry = false, hasExplicitError = false, hasCodeBlocks = false, cleanTurnText = "", turnText = "", thinkingActive = false, uploadInProgress = false, replaySendActive = false, zeroDeltaMs = 0, minIdleMs = ThinkingIdleGuard.PHANTOM_STOP_AUTO_HEAL_MS, minErrorIdleMs = ThinkingIdleGuard.ERROR_STOP_AUTO_CLEAR_MS, } = {}) - Returns true when a phantom or error-stub Stop latch clears with zero char delta.
  - static canAutoHealStream({ stopVisible = false, explicitStoppedOrAbort = false, hasBottomActionBar = false, hasTurnTelemetry = false, hasTelemetryFooter = false, hasTelemetry = false, hasExplicitError = false, hasCodeBlocks = false, cleanTurnText = "", turnText = "", thinkingActive = false, uploadInProgress = false, replaySendActive = false, visibleChars = 0, hasNewModelTurn = false, zeroDeltaMs = 0, staleStreamAutoHealMs = ThinkingIdleGuard.PHANTOM_STOP_AUTO_HEAL_MS, minErrorIdleMs = ThinkingIdleGuard.ERROR_STOP_AUTO_CLEAR_MS, } = {}) - Evaluates whether a stalled stream, baseline, or error-stub Stop latch can auto-heal.
  - static normalizeStructuralSignals(raw = {}, opts = {}) - Normalizes raw or poll signals into structural DOM readiness fields.
  - static evaluateStructuralReadiness(raw = {}, opts = {}) - Evaluates structural DOM turn readiness with the 600s safety backstop.
  - static isPickerIdlePageState(pageState = "") - Returns true when pageState is IDLE or COMPLETE for picker checks.

### chatx/lib/javascript/mxy/core/chromex/UploadSpinnerTimeoutHelper.js (178 lines, 11,528 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestUploadSpinnerTimeoutHelper.js))

- Class UploadSpinnerTimeoutHelper - Encapsulates 25s UPLOADING chip-spinner timeout detection, wedged chip clearing, and 1-shot retry.
  - static resolveTimeoutMs(opts = null) - Resolves effective spinner timeout milliseconds, defaulting to 25000ms.
  - static isWedgedSpinnerActive(rt = null) - Returns true when the supplied runtime reports an active upload spinner.
  - static clearWedgedUploadChips(doc = globalThis.document, targetSpecs = []) - Click-removes wedged composer upload chips matching targetSpecs and resets file inputs.
  - static async waitForSpinnerOrTimeout(rtOrOpts = null, timeoutMs = UploadSpinnerTimeoutHelper.DEFAULT_SPINNER_TIMEOUT_MS, pollMs = 150) - Polls upload spinner activity until cleared or timeoutMs elapses.
  - static async runWithSpinnerTimeoutRetry(opts = {}) - Executes an upload attempt with bounded 1-shot clear-and-retry on spinner timeout.
  - static async waitColdTabPostUploadSettle(opts = {}) - Awaits the 2.5s post-upload settle delay on cold-tab uploads before submission.
  - static async dwellHumanPace(phase = "step", opts = {}) - Awaits a jittered 1.2-2.6s human dwell delay via HumanPaceClock.
  - static getMainWorldBootstrap() - Returns the self-contained MAIN-world spinner-timeout bootstrap function.
  - static getColdTabSettleBootstrap() - Returns the zero-closure MAIN-world cold-tab post-upload settle bootstrap stage.
  - static getMainWorldBootstraps() - Returns the ordered array of native zero-closure MAIN-world stage functions.
  - static installInCurrentContext(targetRt = null) - Installs upload spinner timeout recovery helpers onto targetRt or window.

### chatx/lib/javascript/mxy/core/chromex/WebTurnReadinessMonitor.js (492 lines, 18,015 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestWebTurnReadinessMonitor.js))

- Class WebTurnReadinessMonitor - Evaluates multi-LLM web turn readiness from structural DOM signals.
  - constructor(opts = {}) - Initializes provider adapter, 600s safety backstop, and mutation state.
  - static bindHostCallable(fn, receiver = globalThis) - Binds a host callable to its owning receiver to prevent Illegal invocation.
  - static normalizeProvider(provider = "gemini") - Normalizes a provider token to gemini, claude, chatgpt, or grok.
  - static getAdapterSpec(provider = "gemini") - Returns structural DOM selector descriptors for provider.
  - static normalizeSignals(raw = {}, opts = {}) - Normalizes raw or poll fields into the 5 structural DOM signals.
  - static extractDomSignals(doc, opts = {}) - Extracts normalized structural DOM signals from a document or container.
  - static evaluateReadiness(rawSignals = {}, opts = {}) - Evaluates structural DOM signals with a 600,000ms dead-socket backstop.
  - static isBusySnapshot(rawSignals = {}, opts = {}) - Returns true when structural signals indicate an active turn or lock.
  - observe(rawSignals = {}, opts = {}) - Records structural DOM mutation activity and evaluates turn readiness.
  - reset(nowMs = null) - Resets tracked DOM mutation timestamps and cached structural verdict.

### chatx/lib/javascript/mxy/core/chromex/WorkerTimer.js (219 lines, 6,930 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/chromex/TestWorkerTimer.js))

- Class WorkerTimer - Unthrottled MV3 Blob Worker timer with bound host fallbacks & Web Locks.
  - static bindHostFn(fn, receiver = globalThis) - Bind a host function to its receiver to avoid Illegal invocation.
  - static canUseBlobWorker(opts = {}) - Return true when Blob Workers are available and CSP-safe.
  - constructor(opts = {}) - Initialize an extension Blob Worker timer or setTimeout fallback.
  - sleep(ms) - Resolve after ms via the Blob Worker or bound setTimeout.
  - dispose() - Terminate active Blob Worker, revoke URL, and resolve sleeps.
  - static sleep(ms) - Sleep for ms using the shared process-wide WorkerTimer.
  - static resetSharedInstance() - Dispose and clear the shared WorkerTimer instance.
  - static formatTabLockName(lockPrefix, tabId = null) - Format a Web Lock name scoped to tabId or unpinned.
  - static async runWithWakeLock(lockName, asyncTaskFn, locksApi = globalThis.navigator?.locks) - Run asyncTaskFn inside a bound navigator.locks.request lease.
  - static async runWithTabWakeLock(lockPrefix, tabId, asyncTaskFn, locksApi = globalThis.navigator?.locks) - Run asyncTaskFn inside a tab-scoped Web Lock lease.

### chatx/lib/javascript/mxy/core/markdown/MarkdownFenceCodec.js (293 lines, 10,876 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/markdown/TestMarkdownFenceCodec.js))

- Class MarkdownFenceCodec - Provides outer code-fence unwrapping, stream pipe-escape repair, and chunk overlap joining.
  - static hasSanitizerCorruption(text) - Returns true when text contains Gemini's LaTeX pipe-escape corruption sequence.
  - static normalizePipeEscapes(text) - Replaces all LaTeX pipe-escape sequences with ASCII | characters.
  - static stripBracketTrailers(text, trailerTags = MarkdownFenceCodec.DEFAULT_TRAILER_TAGS) - Strips configured bracketed trailer tags and telemetry footers.
  - static unwrapOuterFence(rawResponse, opts = {}) - Unwraps an outer 3..6-backtick fence, strips trailers, and repairs pipe escapes for code payloads.
  - static stripDuplicatedLineOverlap(prevTrim, nextTrim, minMatchChars = 60, maxLines = 30) - Strips duplicated boundary lines between two adjacent continuation chunks.
  - static smartJoinChunks(chunks, explicitSeparator, dedupeCodeOverlap = true) - Joins multi-turn text or code chunks while deduplicating overlapping boundary lines.

### chatx/lib/javascript/mxy/core/prompts/PromptCatalog.js (373 lines, 13,201 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/prompts/TestPromptCatalog.js))

- Class PromptCatalog - Zero-data reader and hydrator for compiled prompts_catalog.json files.
  - static normalizeStem(nameOrStem = "") - Normalizes a prompt or snippet path/filename into a validated stem.
  - static resetCache() - Clears the in-memory prompt catalog cache and pending preload promise.
  - static setCatalog(catalogObj) - Installs a parsed prompt catalog object into the in-memory cache.
  - static loadFromFile(filePath) - Loads and caches a prompts_catalog.json file synchronously in Node.
  - static async preload(opts = {}) - Preloads data/prompts_catalog.json asynchronously in MV3 or browser.
  - static getCatalog(opts = {}) - Returns the active prompt catalog, lazily discovering it in Node tests.
  - static extractSection(markdownText = "", sectionTitle = "", strict = true) - Extracts trimmed Markdown beneath an ATX heading outside code fences.
  - static hydrateVars(templateText = "", vars = {}, opts = {}) - Substitutes {{VAR}} placeholders in a single simultaneous pass.
  - static getEntry(stemOrKey, bucket = "prompts", opts = {}) - Looks up a compiled entry object from prompts, profiles, or snippets.
  - static getTemplate(stemOrKey, opts = {}) - Returns expanded template text (supporting 'stem#Section' selectors).
  - static render(stemOrKey, vars = {}, opts = {}) - Renders a template or 'stem#Section' slice with single-pass variables.
  - static renderSection(stem, sectionTitle, vars = {}, opts = {}) - Renders an explicit ATX section inside stem with single-pass variables.

### chatx/lib/javascript/mxy/core/sprint/SprintManifestValidator.js (725 lines, 44,799 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/sprint/TestSprintManifestValidator.js))

- Class SprintManifestValidator - Validates workspace paths, BatchSpecs, Stage-0 seeds, [SPRINT] manifests, and [SPRINT_UPDATE] payloads.
  - static isValidSprintId(rawSprintId, opts = {}) - Checks rawSprintId against 16-char Blueprint or 80-char legacy cap.
  - static checkExpectedFilesCap(files, contextLabel = "batch") - Enforces MAX_EXPECTED_FILES (6, or 8 with >= 3 .json/.md/.markdown files) on batch expected_files.
  - static normalizeRelPath(rawPath) - Strips leading ./ prefixes and trims whitespace from a workspace-relative path string.
  - static isAlwaysGatedPath(rawPath) - Returns true when rawPath targets config/probe and must always require manual approval.
  - static isSafeRelPath(rawPath) - Returns true when rawPath is a safe, contained workspace-relative POSIX file path.
  - static deriveTestMirrorPath(rawPath) - Derives 1:1 s/lib/tests/ Test* mirror path for a lib module, or null.
  - static normalizeGear(rawGear, defaultGear = "MED") - Normalizes a thinking gear string to XHIGH, HIGH, MED, or LOW, returning null when invalid.
  - static normalizeAutonomyMode(rawMode, defaultMode = "yolo") - Normalizes an autonomy_mode string to yolo or manual, returning null when invalid.
  - static normalizeMaxDiscoveryTurns(rawVal, defaultTurns = SprintManifestValidator.DEFAULT_MAX_DISCOVERY_TURNS) - Parses and clamps max_discovery_turns into [0, 3], or null if invalid.
  - static normalizeManualAction(rawItem) - Normalizes string or object manual action to {title, command, note}.
  - static mergeManualActions(existingActions = [], incomingActions = []) - Merges and case-insensitively deduplicates existing and incoming manual action lists.
  - static validateBatchSpec(rawBatch, indexLabel = "batch", opts = {}) - Validates and normalizes a BatchSpec including the 6/8-file batch cap.
  - static validateSeedManifest(rawInput, opts = {}) - Validates and normalizes a Stage-0 batchless [SPRINT] seed manifest.
  - static validateBlueprintManifest(rawInput, opts = {}) - Validates a Turn-2 [SPRINT] Blueprint enforcing <= 16-char sprint_id.
  - static validateManifest(rawInput, opts = {}) - Validates and normalizes a Turn-0 locked [SPRINT] manifest (<= 16-char sprint_id, 1..32 batches).
  - static validateUpdate(rawInput, opts = {}) - Validates and normalizes a [SPRINT_UPDATE] payload and batch file caps.

### chatx/lib/javascript/mxy/core/sprint/SprintPlanReducer.js (477 lines, 23,422 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/sprint/TestSprintPlanReducer.js))

- Class SprintPlanReducer - Reduces validated Stage-0 seeds, [SPRINT] manifests, and immutable [SPRINT_UPDATE] plan transitions.
  - static normalizeRelPath(rawPath) - Strips leading ./ prefixes and trims whitespace from a workspace-relative path string.
  - static isAlwaysGatedPath(rawPath) - Returns true when rawPath targets config/probe and must always require manual approval.
  - static isSafeRelPath(rawPath) - Returns true when rawPath is a safe, contained workspace-relative POSIX file path.
  - static deriveTestMirrorPath(rawPath) - Derives the 1:1 s/lib/tests/ TestClass mirror path for a workspace lib module, or null.
  - static isDataOnlyArtifactPath(rawPath) - Returns true when rawPath is a safe non-code artifact under proj/data/....
  - static isDataOnlyManifestOrSeed(spec) - Returns true when spec sets data_only: true or 100% of batch expected_files are proj/data/* non-code files.
  - static formatSprintPackName(sprintId = "sp", batchId = "", opts = {}) - Formats a concise <= 14-char pack filename strictly from sprintId and optional batchId.
  - static normalizeGear(rawGear, defaultGear = "MED") - Normalizes a thinking gear string to HIGH, MED, or LOW, returning null when invalid.
  - static normalizeAutonomyMode(rawMode, defaultMode = "yolo") - Normalizes an autonomy_mode string to yolo or manual, returning null when invalid.
  - static normalizeKind(rawKind, defaultKind = SprintPlanReducer.DEFAULT_SPRINT_KIND) - Normalizes a sprint kind token to impl, design, corpus, or audit, returning null when invalid.
  - static normalizePostBatchHook(rawHook) - Validates an optional post_batch_hook slug matching [a-z][a-z0-9_]{1,31}, returning slug or null.
  - static normalizeMaxDiscoveryTurns(rawVal, defaultTurns = SprintPlanReducer.DEFAULT_MAX_DISCOVERY_TURNS) - Parses and clamps max_discovery_turns into [0, 3], returning null on non-integer inputs.
  - static normalizeManualAction(rawItem) - Normalizes a string or object manual action item into {title, command, note}, or null.
  - static mergeManualActions(existingActions = [], incomingActions = []) - Merges and case-insensitively deduplicates existing and incoming manual action lists.
  - static validateBatchSpec(rawBatch, indexLabel = "batch", opts = {}) - Validates and normalizes a single sprint BatchSpec object via SprintManifestValidator.
  - static validateSeedManifest(rawInput) - Validates and normalizes a Stage-0 batchless [SPRINT] seed manifest.
  - static validateManifest(rawInput) - Validates and normalizes a Turn-0 locked [SPRINT] manifest with 1..32 unique batches.
  - static validateUpdate(rawInput, opts = {}) - Validates and normalizes a dynamic [SPRINT_UPDATE] JSON payload.
  - static createBatchZeroSpec(opts = {}) - Builds a synthetic Batch 0 descriptor for Stage-0 discovery and Turn-0 planning.
  - static createSeedRuntimePlan(seedInput) - Creates a runtime plan initialized with synthetic Batch 0 for Stage-0 seed discovery.
  - static appendDiscoveryEvent(planState, eventInput) - Immutably appends a per-turn discovery sub-event onto synthetic Batch 0.
  - static lockManifestIntoPlan(seedPlanState, manifestInput) - Transitions a Stage-0 Batch-0 plan into locked Batches 1..N when [SPRINT] arrives.
  - static createRuntimePlan(manifestInput, opts = {}) - Creates a validated runtime sprint plan and freezes authorizedControlPlaneFiles.
  - static applyUpdate(planState, updateInput) - Applies a validated [SPRINT_UPDATE] immutably without expanding authorizedControlPlaneFiles.
  - static evaluateBatchFiles(batchSpec, verifiedRelPathsIterable = []) - Evaluates verified vs missing expected_files for a single sprint BatchSpec.
  - static buildRemainingManifest(planState, opts = {}) - Builds a clean [SPRINT] handoff manifest of remaining non-synthetic batches.

### chatx/lib/javascript/mxy/core/sprint/SprintUpdateNormalizer.js (544 lines, 23,608 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/sprint/TestSprintUpdateNormalizer.js))

- Class SprintUpdateNormalizer - Normalizes, deduplicates, and applies [SPRINT_UPDATE] payloads without expanding control-plane pre-auth.
  - static deriveTestMirrorPath(rawPath, isSafePathFn, normalizePathFn) - Derives the 1:1 s/lib/tests/ Test* mirror path for a workspace lib module, or null.
  - static pairFilesWithTestMirrors(files = [], opts = {}) - Groups expected_files in FIFO order keeping 1:1 (Class, TestClass) pairs together.
  - static partitionBatchFiles(files = [], opts = {}) - Partitions 7..12 expected_files into balanced <=6-file chunks keeping 1:1 pairs together.
  - static autoSplitBatches(batches = [], opts = {}) - Auto-splits 7..12-file batches in a list into <=6-file sub-batches ('{id}a', '{id}b', ...).
  - static autoSplitSplitCurrent(update, opts = {}) - Auto-splits 7..12-file current_batch and insert_batches inside a split_current update.
  - static dedupeBatchesById(batches = [], normalizePathFn = null, cloneBatchFn = null) - Deduplicates a batch list in FIFO order by case-insensitive batch.id while normalizing expected_files.
  - static normalizeSplitCurrent(obj, curPatch, appendManualActions, reason, validateBatchFn) - Validates and normalizes a split_current update, merging repeated current_batch.id entries.
  - static dedupeUpdateBatches(rawBatches, validateBatchFn) - Validates and deduplicates batches[] in insert_next, append, or replace_remaining updates.
  - static applyValidatedUpdate(planState, update, rawCurIdx, cloneBatchFn, normalizePathFn) - Computes idempotent queue transition for a validated [SPRINT_UPDATE] directive.

### chatx/lib/javascript/mxy/core/sprint/WorkspaceRootPolicy.js (121 lines, 3,130 bytes | Synced (core) | Test: OK (core/tests/javascript/mxy/core/sprint/TestWorkspaceRootPolicy.js))

- Class WorkspaceRootPolicy - Query helpers over the generated workspace root file policy.
  - static rootModeBFiles() - Returns ordered root filenames permitted in Mode B operations.
  - static rootGovernanceFiles() - Returns ordered root governance and build filenames for inventories.
  - static isRootAllowedFile(relPath) - Returns true when relPath is an allowed workspace-root filename.
