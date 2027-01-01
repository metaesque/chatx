import { EmailCardMountAdapter } from "./EmailCardMountAdapter.js";

/**
- Declarative constants, context-band thresholds, UI alignment offsets,
- picker/page status enums, token estimators, capture-channel detectors, and
- code-isolated telemetry parsers for gemx (v1.13.0).
 */

const END = String.fromCharCode(36);
const LBR = String.fromCharCode(91);
const RBR = String.fromCharCode(93);

/** Central configuration, protocol constants, and pure capture/telemetry parsers for gemx. */
export class GemxConfig {
  static FALLBACK_VERSION = "1.13.87";
  static STORAGE_KEY_SETTINGS = "wmcGemxSettings_v1";
  static DEFAULT_ENABLE_STREAM_SEMAPHORE = false;
  static MSG_SET_STREAM_SEMAPHORE = "GEMX_SET_STREAM_SEMAPHORE_ENABLED";
  static STORAGE_KEY_SPRINT_BACKUPS = "wmcGemxSprintBackups_v1";
  static STORAGE_KEY_HUD_POS = "wmcGemxHudPos_v1";
  static STORAGE_KEY_QUICK_SEED = "wmcGemxQuickSeed_v1";

  /** Returns the runtime Chrome manifest version when available, else FALLBACK_VERSION. */
  static get VERSION() {
    const rtManifest = globalThis.chrome?.runtime?.getManifest?.() || null;
    return (rtManifest && rtManifest.version) || GemxConfig.FALLBACK_VERSION;
  }

  static KEEPALIVE_PORT_NAME = "wmc-gemx-sprint-keepalive";
  static DEFAULT_PACK_NAME = "attach_pack.txt";
  static MAX_DEFAULT_PACK_NAME_CHARS = 20;

  /** Formats a safe pack_name capped deterministically at <= maxChars (20). */
  static formatShortPackName = (rawName = "", fallbackName = "attach_pack.txt", maxChars = 20) => {
    const limit = Math.max(8, Math.trunc(Number(maxChars) || GemxConfig.MAX_DEFAULT_PACK_NAME_CHARS));
    const sanitize = (val) =>
      String(val || "")
        .trim()
        .replace(/[^A-Za-z0-9_.-]+/g, "_")
        .replace(/\.{2,}/g, ".")
        .replace(/_+/g, "_")
        .replace(/^[._-]+|[._-]+$/g, "");
    let clean = sanitize(rawName);
    if (!clean) clean = sanitize(fallbackName) || "attach_pack.txt";
    const extMatch = clean.match(/(\.[A-Za-z]{2,6})$/);
    const ext = extMatch ? extMatch[1].toLowerCase() : ".txt";
    const rawStem = (extMatch ? clean.slice(0, -extMatch[1].length) : clean).replace(/[._-]+$/g, "") || "pack";
    const full = rawStem + ext;
    if (full.length <= limit) return full;
    const budget = Math.max(4, limit - ext.length);
    if (budget < 9) return (rawStem.slice(0, budget).replace(/[._-]+$/g, "") || "pack").slice(0, budget) + ext;
    const headLen = budget - 5;
    const head = rawStem.slice(0, headLen).replace(/[._-]+$/g, "") || "pack";
    return head + "_" + GemxConfig.fnv1aHex(full).slice(0, 4) + ext;
  };
  static IN_FLIGHT_POLL_INTERVAL_MS = 400;
  static UI_LABELS = Object.freeze({
    RAIL_SPRINT: "Sprint", RAIL_SEED: "Seed", RAIL_HARVEST: "Harvest", RAIL_YOLO: "⚡ YOLO",
    RAIL_TRIAGE: "Triage", RAIL_TOC: "TOC", RAIL_KV: "KV", RAIL_ISSUE: "Issue",
    TOAST_SEND_ANYWAY: "🚀 Send Anyway", TOAST_STRIP_GEAR: "✏️ Strip Gear & Send",
    TOAST_SEND_NOW: "⚡ Send Now", TOAST_ATTACH_LOG_FIX: "📎 Attach Log & Fix",
    GATE_PROCEED_ONE_TURN: "▶ Proceed 1 More Turn Here",
    GATE_SPAWN_FRESH_CHAT: "🔀 Spawn Fresh Chat & Continue Sprint",
    GATE_STAY_PAUSED: "⏸ Stay Paused",
    BAR_APPLY_AND_TEST: "⚡ Apply & Test", BAR_APPLY_HODO: "⬇️ Apply via hodo",
    BAR_PROMOTE_AND_TEST: "🔧 Promote & Test", BAR_PROMOTE_QUARANTINE: "🔧 Promote Quarantine",
    BAR_FORCE_OVERWRITE: "⚠️ Force Overwrite", BAR_CONFIRM_PRIVILEGED: "🛡️ Confirm Privileged Apply",
    PROBE_RUN_AND_SEND: "🚀 Run & Send", PROBE_RUN_AND_STAGE: "▶ Run & Stage in Composer",
    EXEC_QUEUE_IN_HODO: "📥 Queue in hodo-serve",
    EXEC_AUTO_SEND_AFTER_APPROVAL: "Auto-send after host approval",
    CARD_STAGE0_SEED: "🌱 Stage-0 Sprint Seed", CARD_SPRINT_PLAN: "🏁 Safe-Branch Sprint Plan",
    DRAWER_SEED_TITLE: "3-Tier Quick-Seed Launcher", BTN_LAUNCH_QUICK_SEED: "🚀 Launch Quick-Seed",
  });

  static PAGE_STATES = Object.freeze({
    IDLE: "IDLE", UPLOADING: "UPLOADING", SUBMITTED_PRE_MOUNT: "SUBMITTED_PRE_MOUNT", THINKING: "THINKING",
    STREAMING: "STREAMING", COMPLETE: "COMPLETE", ERROR_QUOTA: "ERROR_QUOTA",
    ERROR_QUOTA_TIER: "ERROR_QUOTA_TIER", ERROR_RATE_BURST: "ERROR_RATE_BURST",
    ERROR_UPLOAD_SESSION: "ERROR_UPLOAD_SESSION", ERROR_STREAM: "ERROR_STREAM",
  });

  static PICKER_STATUS = Object.freeze({
    VERIFIED: "VERIFIED", QUOTA_DOWNGRADED: "QUOTA_DOWNGRADED",
    ERROR_QUOTA_GEAR_LOCKED: "ERROR_QUOTA_GEAR_LOCKED",
    UNVERIFIED_PICKER_UI: "UNVERIFIED_PICKER_UI", EDITOR_BUSY: "EDITOR_BUSY",
  });
  static QUOTA = Object.freeze({
    STORAGE_KEY: "wmcGemxQuotaSnapshots_v1", ALARM_PREFIX: "wmc-gemx-quota-",
    PERIODIC_ALARM_NAME: "wmc-gemx-quota-periodic", PERIODIC_INTERVAL_MINUTES: 5,
    POST_TURN_SETTLE_DELAY_MS: 2000, ROLLOVER_LAG_MS: 61000, MIN_POLL_GAP_MS: 10000,
    PILL_AMBER_PCT: 75, PILL_RED_PCT: 90, SOFT_DOWNGRADE_PCT: 82, HARD_PAUSE_PCT: 92,
    FIVE_HOUR_PAUSE_PCT: 92, WEEKLY_PAUSE_PCT: 90, PER_STREAM_RESERVATION_PCT: 2,
    AUTO_STREAM_LOCK_FIVE_HOUR_PCT: 75, AUTO_STREAM_LOCK_WEEKLY_PCT: 85,
    AUTO_STREAM_LOCK_CONCURRENT_YOLO: 2,
  });

  static PROBE = Object.freeze({ MAX_STEPS: 24 });

  static UI = Object.freeze({
    PROMPT_TOP_OFFSET_PX: 72, TALL_BLOCK_JUMP_MIN_LINES: 45,
    MAX_AUTO_PROBE_ROUNDS: 1, MAX_AUTO_ATTACH_CHAIN: 5, MAX_INDIVIDUAL_ATTACH_FILES: 9,
  });

  static SPRINT = Object.freeze({
    CONTEXT_GATE_TOKENS: 750000, SOFT_GATE_MIN_TOKENS: 680000, SOFT_GATE_MAX_TOKENS: 740000,
    SOFT_GATE_DELTA_TOKENS: 300000, HARD_WALL_TOKENS: 780000, DEFAULT_MAX_DISCOVERY_TURNS: 1,
    MAX_DISCOVERY_TURNS_CAP: 3, MAX_READ_FILES: 12, MAX_REPAIR_ATTEMPTS: 3,
    MAX_TEST_REPAIR_ATTEMPTS: 2, MAX_PROBE_SUBTURNS: 1, MAX_STREAM_RETRIES: 1,
    BURST_RETRY_DELAY_MS: 45000, MAX_MISSING_FILE_PROMPTS: 2, POLL_INTERVAL_MS: 800,
    HEARTBEAT_INTERVAL_MS: 2500, DEFAULT_MAX_CONCURRENT_STREAMS: 1, STREAM_LEASE_TTL_MS: 420000,
    MOUNT_TIMEOUT_MS: 90000, STREAM_TIMEOUT_MS: 360000, FROZEN_STREAM_STALL_MS: 180000,
    QUIESCENCE_MS: 750, NO_ACTION_BAR_SETTLE_MS: 2500, STORAGE_KEY_STATE: "wmcGemxSprintState_v1",
  });

  static AUTO_ATTACH_MODES = Object.freeze({ OFF: "off", STAGE: "stage", SEND: "send" });

  static BRIDGE = Object.freeze({
    DEFAULT_URL: "http://127.0.0.1:8766", CLIENT_HEADER: "X-WMC-Hodo-Client", CLIENT_ID: "gemx-v1",
    POLL_INTERVAL_MS: 4000, REQUEST_TIMEOUT_MS: 15000, ARCHIVE_CHAT_TIMEOUT_MS: 90000, INGEST_TIMEOUT_MS: 300000, WORKSPACE_TEST_TIMEOUT_MS: 300000,
  });

  static ARCHIVE = Object.freeze({
    STORAGE_KEY: "wmcGemxArchiveLive_v1", DEFAULT_ENABLED: false,
    LABEL_TOGGLE_ON: "Archive: ON", LABEL_TOGGLE_PAUSED: "Archive: PAUSED", LABEL_HARVEST_IDLE: "Harvest",
  });

  static CONTEXT = Object.freeze({
    MAX_WINDOW_TOKENS: 1048576, GREEN_MAX_TOKENS: 650000, YELLOW_MAX_TOKENS: 800000,
    EMPIRICAL_COMPACTION_TOKENS: 835000, NEAR_HORIZON_AGE_TOKENS: 600000, MAX_TURN_OUTPUT_TOKENS: 65536,
    BYTES_PER_TOKEN_CODE: 3.5, BYTES_PER_TOKEN_PROSE: 4.0,
  });

  static MSG = Object.freeze({
    BRIDGE_REQUEST: "GEMX_BRIDGE_REQUEST", STAGE_FILES_IN_TAB: "GEMX_STAGE_FILES_IN_TAB",
    INJECT_PROMPT_IN_TAB: "GEMX_INJECT_PROMPT_IN_TAB", RESTORE_DRAFT_IN_TAB: "GEMX_RESTORE_DRAFT_IN_TAB",
    INSPECT_MODE_IN_TAB: "GEMX_INSPECT_MODE_IN_TAB", ENSURE_THINKING_IN_TAB: "GEMX_ENSURE_THINKING_IN_TAB",
    TRIGGER_SEND_IN_TAB: "GEMX_TRIGGER_SEND_IN_TAB", EXECUTE_ATTACH_WORKFLOW: "GEMX_EXECUTE_ATTACH_WORKFLOW",
    SEED_UPLOAD_RECORDS: "GEMX_SEED_UPLOAD_RECORDS", SLEEP_MS: "GEMX_SLEEP_MS",
    CAPTURE_TURN_BASELINE: "GEMX_CAPTURE_TURN_BASELINE", POLL_TURN_STREAM: "GEMX_POLL_TURN_STREAM",
    STAGE_AND_SEND_IN_TAB: "GEMX_STAGE_AND_SEND_IN_TAB", EXECUTE_SPRINT_HANDOFF: "GEMX_EXECUTE_SPRINT_HANDOFF",
    SEED_SPRINT_STATE: "GEMX_SEED_SPRINT_STATE", LAUNCH_SEED_SPRINT: "GEMX_LAUNCH_SEED_SPRINT",
    SEED_SPRINT_DISCOVERY: "GEMX_SEED_SPRINT_DISCOVERY", REGISTER_SPRINT_HEARTBEAT: "GEMX_REGISTER_SPRINT_HEARTBEAT",
    UNREGISTER_SPRINT_HEARTBEAT: "GEMX_UNREGISTER_SPRINT_HEARTBEAT", SYNC_TAB_KEEP_AWAKE: "GEMX_SYNC_TAB_KEEP_AWAKE",
    SHOW_NOTICE: "GEMX_SHOW_NOTICE", SPRINT_HEARTBEAT_TICK: "GEMX_SPRINT_HEARTBEAT_TICK",
    ACQUIRE_STREAM_SLOT: "GEMX_ACQUIRE_STREAM_SLOT", RELEASE_STREAM_SLOT: "GEMX_RELEASE_STREAM_SLOT",
    OVERRIDE_STREAM_SLOT: "GEMX_OVERRIDE_STREAM_SLOT", GET_STREAM_SEMAPHORE_STATUS: "GEMX_GET_STREAM_SEMAPHORE_STATUS",
    EXTRACT_ACCOUNT_IDENTITY: "GEMX_EXTRACT_ACCOUNT_IDENTITY", CAPTURE_UI_SNAPSHOT: "GEMX_CAPTURE_UI_SNAPSHOT",
    CAPTURE_ISSUE_DIAGNOSTICS: "GEMX_CAPTURE_ISSUE_DIAGNOSTICS", GET_SENDER_TAB_CONTEXT: "GEMX_GET_SENDER_TAB_CONTEXT",
    CAPTURE_WINDOW_BOUNDS: "GEMX_CAPTURE_WINDOW_BOUNDS",
  });

  static VALID_GEARS = Object.freeze(["XHIGH", "HIGH", "MED", "LOW", "NONE"]);
  static SPRINT_GEARS = Object.freeze(["XHIGH", "HIGH", "MED", "LOW"]);
  static MODEL_TIERS = Object.freeze({
    FRONTIER: "frontier", STANDARD: "standard", MECHANICAL: "mechanical", FAST: "fast",
    DEFAULT_TIER: "standard", CATALOG_DRIFT_BADGE: "CATALOG DRIFT",
    ORDER: Object.freeze(["fast", "mechanical", "standard", "frontier"]),
    TIERS: Object.freeze({
      frontier: Object.freeze({ tier: "frontier", model: "4 Carbon", modelSlug: "4-carbon", family: "carbon", gear: "HIGH", apiGear: "XHIGH" }),
      standard: Object.freeze({ tier: "standard", model: "4 Neon", modelSlug: "4-neon", family: "neon", gear: "HIGH" }),
      mechanical: Object.freeze({ tier: "mechanical", model: "4 Neon", modelSlug: "4-neon", family: "neon", gear: "MED" }),
      fast: Object.freeze({ tier: "fast", model: "4 Hydrogen", modelSlug: "4-hydrogen", family: "hydrogen", gear: "LOW" }),
    }),
    NEON_FALLBACK: Object.freeze({ tier: "frontier", model: "4 Carbon", modelSlug: "4-carbon", family: "carbon", gear: "HIGH" }),
    FAMILY_GEARS: Object.freeze({
      neon: Object.freeze(["HIGH", "MED", "LOW", "NONE"]),
      carbon: Object.freeze(["HIGH", "MED", "LOW", "NONE"]),
    }),
  });
  static CODE_EXT_RE = new RegExp("\\.(?:py|js|mjs|cjs|ts|tsx|jsx|json|html|css|dot|sh|toml|yml|yaml)" + END, "i");
  static TESTABLE_FILE_RE = new RegExp("(?:^|/)(?:Makefile|\\.Makefile\\.inherit|package\\.json|manifest\\.json|vendor_targets\\.json)" + END + "|\\.(?:py|js|mjs|cjs|ts|tsx|jsx)" + END, "i");
  static GEAR_PREFIX_RE = new RegExp("^\\s*\\" + LBR + "(XHIGH|HIGH|MED|MEDIUM|LOW|NONE)\\" + RBR, "i");
  static LEADING_GEAR_STRIP_RE = new RegExp("^\\s*\\" + LBR + "(?:XHIGH|HIGH|MED|MEDIUM|LOW|NONE)\\" + RBR + LBR + " \\t" + RBR + "*(?:\\r?\\n)?", "i");
  static HOME_ROW_MODELS = Object.freeze({ carbon: "4 Carbon", neon: "4 Neon", hydrogen: "4 Hydrogen", helium: "4 Helium", argon: "4 Argon", auto: "Auto" });
  static HOME_ROW_DEFAULT_GEARS = Object.freeze({ carbon: "HIGH", neon: "HIGH", hydrogen: "LOW", helium: "LOW", argon: "HIGH", auto: "MED" });
  static SLASH_PROVIDER_MODELS = Object.freeze({
    gemini: Object.freeze({
      carbon: Object.freeze({ provider: "gemini", modelKey: "carbon", model: "4 Carbon", modelSlug: "4-carbon", family: "carbon", defaultGear: "HIGH", supportsThinking: true }),
      neon: Object.freeze({ provider: "gemini", modelKey: "neon", model: "4 Neon", modelSlug: "4-neon", family: "neon", defaultGear: "HIGH", supportsThinking: true }),
      hydrogen: Object.freeze({ provider: "gemini", modelKey: "hydrogen", model: "4 Hydrogen", modelSlug: "4-hydrogen", family: "hydrogen", defaultGear: "LOW", supportsThinking: true }),
      helium: Object.freeze({ provider: "gemini", modelKey: "helium", model: "4 Helium", modelSlug: "4-helium", family: "helium", defaultGear: "LOW", supportsThinking: true }),
      argon: Object.freeze({ provider: "gemini", modelKey: "argon", model: "4 Argon", modelSlug: "4-argon", family: "argon", defaultGear: "HIGH", supportsThinking: true }),
      auto: Object.freeze({ provider: "gemini", modelKey: "auto", model: "Auto", modelSlug: "auto", family: "auto", defaultGear: "MED", supportsThinking: true }),
    }),
    gemma: Object.freeze({ e4b: Object.freeze({ provider: "gemma", modelKey: "e4b", model: "Gemma E4B", modelSlug: "gemma-e4b", family: "gemma", defaultGear: "MED", supportsThinking: true }), "31b": Object.freeze({ provider: "gemma", modelKey: "31b", model: "Gemma 31B", modelSlug: "gemma-31b", family: "gemma", defaultGear: "HIGH", supportsThinking: true }) }),
    llama: Object.freeze({
      scout: Object.freeze({ provider: "llama", modelKey: "scout", model: "Llama Scout", modelSlug: "llama-scout", family: "llama", defaultGear: "NONE", supportsThinking: false }),
      maverick: Object.freeze({ provider: "llama", modelKey: "maverick", model: "Llama Maverick", modelSlug: "llama-maverick", family: "llama", defaultGear: "NONE", supportsThinking: false }),
    }),
    qwen: Object.freeze({ "32b": Object.freeze({ provider: "qwen", modelKey: "32b", model: "Qwen 32B", modelSlug: "qwen-32b", family: "qwen", defaultGear: "NONE", supportsThinking: false }) }),
    claude: Object.freeze({
      sonnet: Object.freeze({ provider: "claude", modelKey: "sonnet", model: "Claude Sonnet", modelSlug: "claude-sonnet", family: "claude", defaultGear: "HIGH", supportsThinking: true }),
      opus: Object.freeze({ provider: "claude", modelKey: "opus", model: "Claude Opus", modelSlug: "claude-opus", family: "claude", defaultGear: "HIGH", supportsThinking: true }),
      haiku: Object.freeze({ provider: "claude", modelKey: "haiku", model: "Claude Haiku", modelSlug: "claude-haiku", family: "claude", defaultGear: "LOW", supportsThinking: true }),
    }),
  });
  static HOME_ROW_HEADER_RE = /^\/(carbon|neon|hydrogen|helium|argon|auto)(?:[ \t]+(xhigh|high|medium|med|low|none)(?=[ \t]*(?:\r?\n|$)|[ \t]+\S)|(?=[ \t]*(?:\r?\n|$)))/i;
  static SLASH_PROVIDER_HEADER_RE = /^\/(gemini|gemma|llama|qwen|claude)[ \t]+([a-z0-9][a-z0-9._-]{0,23})(?:[ \t]+(xhigh|high|medium|med|low|none)(?=[ \t]*(?:\r?\n|$)|[ \t]+\S)|(?=[ \t]*(?:\r?\n|$)))/i;
  static HOME_ROW_STRIP_RE = /^\/(?:carbon|neon|hydrogen|helium|argon|auto)(?:[ \t]+(?:xhigh|high|medium|med|low|none)(?:[ \t]*\r?\n|[ \t]+|$)|[ \t]*(?:\r?\n|$))/i;
  static COMPACTED_WORD_RE = /\bCOMPACTED\b/i;
  static TOP_COMPACTED_BANNER_RE = new RegExp("^(?:#{1,4}\\s+)?(?:\\*\\*)?\\uD83D\\uDD34\\uD83D\\uDEA8\\s*COMPACTED!\\s*\\uD83D\\uDEA8\\uD83D\\uDD34(?:\\*\\*)?(?:\\s*[\\u2014:-].*|\\s*)" + END, "iu");
  static TELEMETRY_HEADER_RE = new RegExp("^(?:\\*\\*)?(?:\\uD83D\\uDCCA\\s*)?Context Telemetry:\\s*(.+)" + END, "i");
  static INLINE_READ_SPACE_RE = new RegExp("^\\s*\\" + LBR + "READ\\" + RBR + "\\s+(.+?)(?:\\s*\\" + LBR + "/READ\\" + RBR + ")?\\s*" + END, "i");
  static INLINE_READ_COLON_RE = new RegExp("^\\s*\\" + LBR + "READ:([^\\" + RBR + "]+)\\" + RBR + "(?:\\s*\\" + LBR + "/READ(?::[^\\" + RBR + "]*)?\\" + RBR + ")?\\s*" + END, "i");
  static CAPTURE_OPEN_TAG_RE = new RegExp("^\\s*\\" + LBR + "(?:(FILE|PATCH|APPEND):([^\\" + RBR + "]+)|(TODO|REM|ADD|MEM|JSON|PROBE|READ|EMAIL_READ|EMAIL_DRAFT|EXEC|ATTACH|SPRINT_UPDATE|SPRINT|FORM))\\" + RBR + "\\s*" + END, "i");
  static CAPTURE_CLOSE_TAG_RE = new RegExp("^\\s*\\" + LBR + "/(?:(FILE|PATCH|APPEND)(?::([^\\" + RBR + "]+))?|(TODO|REM|ADD|MEM|JSON|PROBE|READ|EMAIL_READ|EMAIL_DRAFT|EXEC|ATTACH|SPRINT_UPDATE|SPRINT|FORM))\\" + RBR + "\\s*" + END, "i");
  static PART_SPEC_RE = new RegExp("(?:^|\\s|;)(?:PART\\s*=\\s*|PART\\s+)(\\d+)/(\\d+)\\s*" + END, "i");
  static READ_BULLET_PREFIX_RE = /^(?:[-*+]\s+|\d+[.)]\s+)/;

  static SPRINT_HEARTBEAT_ALARM_NAME = "wmc-gemx-sprint-heartbeat";
  static RETRY_LABELS = Object.freeze({
    STAGE_DRAFT: "🔁 Retry w/ Pre-Wipe Draft",
    SEND_DRAFT: "🚀 Retry w/ Draft & Send",
  });
  static _FALLBACK_VERSION_2CR6 = (GemxConfig.FALLBACK_VERSION = "1.13.0");

  /** Returns true when filename represents code, structured config, or a multi-file bundle/pack. */
  static isCodeLikeFilename(filename = "") {
    const low = String(filename || "").toLowerCase().trim();
    if (!low) return false;
    if (low.includes("_bundle") || low.includes("_pack") || low.endsWith("_data.txt") || low.endsWith(".json.txt") || low.endsWith(".dot.txt")) return true;
    return GemxConfig.CODE_EXT_RE.test(low);
  }

  /** Returns true when relPath targets code or build/manifest files covered by unit or static tests. */
  static isTestableWorkspacePath(relPath = "") {
    const clean = String(relPath || "").split("#")[0].trim();
    return clean ? GemxConfig.TESTABLE_FILE_RE.test(clean) : false;
  }

  /** Computes exact UTF-8 byte length of text in browser and Node environments. */
  static utf8ByteLength(text = "") {
    const str = String(text || "");
    return typeof TextEncoder === "function" ? new TextEncoder().encode(str).byteLength : Buffer.byteLength(str, "utf8");
  }

  /** Estimates token count from byteCount using code vs prose byte-per-token divisors. */
  static estimateTokensForBytes(byteCount, filename = "") {
    const safeBytes = Math.max(0, Number(byteCount) || 0);
    if (safeBytes === 0) return 0;
    const divisor = GemxConfig.isCodeLikeFilename(filename) ? GemxConfig.CONTEXT.BYTES_PER_TOKEN_CODE : GemxConfig.CONTEXT.BYTES_PER_TOKEN_PROSE;
    return Math.ceil(safeBytes / divisor);
  }

  /** Estimates token count directly for a UTF-8 string using code vs prose divisors. */
  static estimateTokensForText(text = "", isCode = false) {
    const bytes = GemxConfig.utf8ByteLength(text);
    if (bytes === 0) return 0;
    return Math.ceil(bytes / (isCode ? GemxConfig.CONTEXT.BYTES_PER_TOKEN_CODE : GemxConfig.CONTEXT.BYTES_PER_TOKEN_PROSE));
  }

  static _INIT_2CR7 = (() => {
    GemxConfig.FALLBACK_VERSION = "1.13.1";
    GemxConfig.CONTEXT = Object.freeze({
      ...GemxConfig.CONTEXT,
      TURN_AMBER_THRESHOLD: 20,
      TURN_RED_THRESHOLD: 24,
    });
    GemxConfig.SPRINT = Object.freeze({
      ...GemxConfig.SPRINT,
      TURN_AMBER_THRESHOLD: 20,
      TURN_RED_THRESHOLD: 24,
    });
    return "1.13.1";
  })();

  /** Synchronize v1.13.49 fallback version lock and Mode B/QUOTA constants. */
  static syncVersion1132() {
    GemxConfig.FALLBACK_VERSION = "1.13.87";
    GemxConfig.MSG = Object.freeze({
      ...GemxConfig.MSG,
      FOCUS_TAB: "GEMX_FOCUS_TAB", GET_QUOTA_STATUS: "GEMX_GET_QUOTA_STATUS",
      REFRESH_QUOTA_STATUS: "GEMX_REFRESH_QUOTA_STATUS", NOTIFY_TURN_SETTLED: "GEMX_NOTIFY_TURN_SETTLED",
    });
    GemxConfig.QUARANTINE_LABELS = Object.freeze({ OPEN_IN_EMACS: "📝 Open in Emacs" });
    GemxConfig.CAPTURE_OPEN_TAG_RE = /^\s*\[(?:(FILE|PATCH|APPEND):([^\]]+)|(TODO|REM|ADD|MEM|JSON|PROBE|READ|EMAIL_READ|EMAIL_DRAFT|EXEC|ATTACH|SPRINT|SPRINT_UPDATE|FORM))\]\s*$/i;
    GemxConfig.CAPTURE_CLOSE_TAG_RE = /^\s*\[\/(?:(FILE|PATCH|APPEND)(?::([^\]]+))?|(TODO|REM|ADD|MEM|JSON|PROBE|READ|EMAIL_READ|EMAIL_DRAFT|EXEC|ATTACH|SPRINT|SPRINT_UPDATE|FORM))\]\s*$/i;
    return GemxConfig.FALLBACK_VERSION;
  }

  static _INIT_2E1 = GemxConfig.syncVersion1132();
  static ACTIONS_MENU_LABELS = Object.freeze({
    RAIL_ACTIONS: "Actions",
    ITEM_RESTORE_DRAFT: "Restore Draft",
    ITEM_SHORTCUTS: "Shortcuts (?)",
    MODAL_TITLE: "GemX Keyboard Shortcuts",
  });

  static SHORTCUT_HOTKEYS = Object.freeze({
    MODAL_QUESTION: "?", MODAL_GLOBAL: "Alt+Shift+/", ACTIONS_MENU: "Alt+A",
    COLLAPSE_RAIL: "Alt+M", SPRINT_DRAWER: "Alt+S", SPRINT_PAUSE_RESUME: "Alt+P",
    YOLO_TOGGLE: "Alt+Y", SEED_DRAWER: "Alt+G", HARVEST_CHAT: "Alt+H",
    TOC_DRAWER: "Alt+T", KV_DRAWER: "Alt+K", RESTORE_DRAFT: "Alt+Z",
    TRIAGE: "Alt+B", REPORT_ISSUE: "Alt+Shift+B", SNAP_UI: "Alt+Shift+D",
  });

  /** Classifies retained context tokens and turn counts into GREEN, YELLOW, or RED operating bands. */
  static classifyContextBand(retainedTokens, isCompacted = false, turnCount = 0) {
    const tok = Math.max(0, Number(retainedTokens) || 0), turns = Math.max(0, Math.trunc(Number(turnCount) || 0));
    if (isCompacted || tok >= GemxConfig.CONTEXT.YELLOW_MAX_TOKENS || turns >= GemxConfig.CONTEXT.TURN_RED_THRESHOLD) return "RED";
    if (tok >= GemxConfig.CONTEXT.GREEN_MAX_TOKENS || turns >= GemxConfig.CONTEXT.TURN_AMBER_THRESHOLD) return "YELLOW";
    return "GREEN";
  }

  /** Computes Adaptive Soft Gate clamp(seedTokens + 300k, 680k, 740k) and 780k Hard Compaction Wall. */
  static computeAdaptiveContextGates(seedTokens = 0) {
    const safeSeed = Math.max(0, Math.round(Number(seedTokens) || 0));
    const softGateTokens = Math.min(GemxConfig.SPRINT.SOFT_GATE_MAX_TOKENS, Math.max(GemxConfig.SPRINT.SOFT_GATE_MIN_TOKENS, safeSeed + GemxConfig.SPRINT.SOFT_GATE_DELTA_TOKENS));
    return { seedTokens: safeSeed, softGateTokens, hardWallTokens: GemxConfig.SPRINT.HARD_WALL_TOKENS };
  }

  /** Formats a raw token count into compact k or M display notation. */
  static formatCompactTokens(tokens) {
    const n = Math.max(0, Math.round(Number(tokens) || 0));
    if (n >= 1000000) return (n / 1000000).toFixed(2) + "M";
    return n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
  }

  static _parseHomeRowHeader(promptText = "") {
    const raw = String(promptText ?? "");
    let m = raw.match(GemxConfig.HOME_ROW_HEADER_RE);
    let provider = "gemini", modelKey = "", rawLvl = "";
    if (m) {
      modelKey = m[1].toLowerCase();
      rawLvl = m[2] ? m[2].toUpperCase() : "";
    } else {
      m = raw.match(GemxConfig.SLASH_PROVIDER_HEADER_RE);
      if (!m) return null;
      provider = m[1].toLowerCase();
      modelKey = m[2].toLowerCase();
      rawLvl = m[3] ? m[3].toUpperCase() : "";
    }
    const spec = GemxConfig.SLASH_PROVIDER_MODELS[provider]?.[modelKey];
    if (!spec) return null;
    const normLvl = rawLvl === "MEDIUM" ? "MED" : rawLvl;
    const gear = spec.supportsThinking ? normLvl : "";
    const effectiveGear = spec.supportsThinking ? (gear || spec.defaultGear) : "NONE";
    return {
      ...spec, gear, effectiveGear, hasExplicitGear: Boolean(gear),
      headerText: m[0].trim(), matchLen: m[0].length,
    };
  }

  /** Extracts leading bracketed or /{model} {level} gear tag, else NONE. */
  static parsePromptGearTag(promptText = "") {
    const raw = String(promptText || ""), slash = GemxConfig._parseHomeRowHeader(raw);
    if (slash) return slash.gear || slash.defaultGear;
    const m = raw.match(GemxConfig.GEAR_PREFIX_RE);
    return m ? (m[1].toUpperCase() === "MEDIUM" ? "MED" : m[1].toUpperCase()) : "NONE";
  }

  /** Strips leading bracketed or column-0 /[provider] <model> [level] header. */
  static stripLeadingGearTag(promptText = "") {
    const raw = String(promptText || ""), slash = GemxConfig._parseHomeRowHeader(raw);
    if (slash) return raw.slice(slash.matchLen).trimStart();
    return GemxConfig.LEADING_GEAR_STRIP_RE.test(raw) ? raw.replace(GemxConfig.LEADING_GEAR_STRIP_RE, "").trimStart() : raw;
  }

  /** Normalizes an auto-attach mode string to off, stage, or send. */
  static normalizeAutoAttachMode(rawMode = "") {
    const clean = String(rawMode || "").trim().toLowerCase();
    return clean === "stage" || clean === "send" ? clean : "off";
  }

  static _extractInlineReadSpec(rawLine = "") {
    const s = String(rawLine || "").trim();
    const mSpace = s.match(GemxConfig.INLINE_READ_SPACE_RE);
    if (mSpace && mSpace[1]) return mSpace[1].trim();
    const mColon = s.match(GemxConfig.INLINE_READ_COLON_RE);
    return mColon && mColon[1] ? mColon[1].trim() : null;
  }

  /** Parses a [READ] block or single-line spec into deduplicated paths while preserving #Symbol slices. */
  static parseReadPaths(rawReadText = "") {
    let trimmed = String(rawReadText || "").trim();
    if (!trimmed) return [];
    const fenceMatch = trimmed.match(/^`{3,}[a-z0-9_-]*\n([\s\S]*?)\n`{3,}$/i);
    if (fenceMatch) trimmed = fenceMatch[1].trim();

    let rawItems = [];
    if ((trimmed.startsWith(LBR) && !/^\[\/?READ(?:\b|:)/i.test(trimmed)) || trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) rawItems = parsed;
        else if (parsed && typeof parsed === "object" && Array.isArray(parsed.files)) rawItems = parsed.files;
      } catch (_) {
        rawItems = [];
      }
    } else {
      for (const line of trimmed.replace(/\r\n/g, "\n").split("\n")) {
        let clean = line.trim();
        if (!clean || clean.startsWith("#") || /^\[\/?READ\]$/i.test(clean)) continue;
        const inlineSpec = GemxConfig._extractInlineReadSpec(clean);
        if (inlineSpec) clean = inlineSpec;
        clean = clean.replace(GemxConfig.READ_BULLET_PREFIX_RE, "").trim();
        if (clean.endsWith(",")) clean = clean.slice(0, -1).trim();
        if (clean.length >= 2 && (clean[0] === "`" || clean[0] === "'" || clean[0] === '"') && clean[clean.length - 1] === clean[0]) clean = clean.slice(1, -1).trim();
        if (clean && !clean.startsWith("#")) rawItems.push(clean);
      }
    }

    const out = [];
    for (const item of rawItems) {
      if (typeof item !== "string") continue;
      const tok = item.trim().replace(/^[`'"]+|[`'"]+$/g, "").trim();
      if (!tok || tok.startsWith("#")) continue;
      const hashIdx = tok.indexOf("#");
      let pathPart = hashIdx === -1 ? tok : tok.slice(0, hashIdx).trim();
      const symPart = hashIdx === -1 ? "" : tok.slice(hashIdx + 1).trim();
      while (pathPart.startsWith("./")) pathPart = pathPart.slice(2).trim();
      if (!pathPart) continue;
      const normalized = hashIdx !== -1 && symPart ? pathPart + "#" + symPart : pathPart;
      if (!out.includes(normalized)) out.push(normalized);
    }
    return out;
  }

  static _parseAttachTierAndModel(parsed) {
    let tier = "";
    if (parsed.tier !== undefined && parsed.tier !== null) {
      if (typeof parsed.tier !== "string" || !GemxConfig.MODEL_TIERS.ORDER.includes(parsed.tier.trim().toLowerCase())) {
        return { ok: false, error: "Invalid [ATTACH] tier '" + String(parsed.tier) + "'." };
      }
      tier = parsed.tier.trim().toLowerCase();
    }
    let model = "";
    if (parsed.model !== undefined && parsed.model !== null) {
      if (typeof parsed.model !== "string" || !parsed.model.trim()) {
        return { ok: false, error: "[ATTACH] 'model' must be a non-empty string." };
      }
      model = parsed.model.trim();
    }
    return { ok: true, tier, model };
  }

  /** Validates and normalizes a Mode B [ATTACH] JSON directive payload. */
  static parseAttachDirectiveJson(rawJsonText = "") {
    let trimmed = String(rawJsonText || "").trim();
    if (!trimmed) return { ok: false, directive: null, error: "Empty [ATTACH] JSON payload." };
    const fenceMatch = trimmed.match(/^`{3,}[a-z0-9_-]*\n([\s\S]*?)\n`{3,}$/i);
    if (fenceMatch) trimmed = fenceMatch[1].trim();
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch (err) {
      return { ok: false, directive: null, error: "Invalid JSON in [ATTACH]: " + (err?.message || String(err)) };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, directive: null, error: "[ATTACH] payload must be a JSON object." };
    const target = String(parsed.target || "new").trim().toLowerCase();
    if (target !== "new" && target !== "current" && target !== "window") return { ok: false, directive: null, error: "Invalid [ATTACH] target '" + target + "'; expected 'new', 'current', or 'window'." };
    const mode = String(parsed.mode || "auto").trim().toLowerCase();
    if (mode !== "auto" && mode !== "pack" && mode !== "individual") return { ok: false, directive: null, error: "Invalid [ATTACH] mode '" + mode + "'; expected 'auto', 'pack', or 'individual'." };
    if (parsed.pack_name !== undefined && parsed.pack_name !== null && typeof parsed.pack_name !== "string") return { ok: false, directive: null, error: "[ATTACH] 'pack_name' must be a string." };
    const explicitPack = typeof parsed.pack_name === "string" ? parsed.pack_name.trim() : "";
    if (explicitPack.includes("/") || explicitPack.includes("\\") || explicitPack.includes("..")) return { ok: false, directive: null, error: "Invalid [ATTACH] pack_name '" + explicitPack + "'." };
    const tm = GemxConfig._parseAttachTierAndModel(parsed);
    if (!tm.ok) return { ok: false, directive: null, error: tm.error };
    const rawGear = parsed.gear !== undefined && parsed.gear !== null ? String(parsed.gear).trim().replace(/^\[+|\]+$/g, "").toUpperCase() : "";
    const normRawGear = rawGear === "MEDIUM" ? "MED" : rawGear;
    const prompt = parsed.prompt !== undefined && parsed.prompt !== null ? String(parsed.prompt) : "";
    const slashHdr = GemxConfig._parseHomeRowHeader(prompt);
    const effModel = tm.model || slashHdr?.model || "";
    const tierDefaultGear = tm.tier && !GemxConfig.GEAR_PREFIX_RE.test(prompt) && !slashHdr ? GemxConfig.MODEL_TIERS.TIERS[tm.tier].gear : "";
    const inferredGear = normRawGear || tierDefaultGear || GemxConfig.parsePromptGearTag(prompt);
    if (!GemxConfig.VALID_GEARS.includes(inferredGear)) return { ok: false, directive: null, error: "Invalid [ATTACH] gear '" + rawGear + "'; expected XHIGH, HIGH, MED, LOW, or NONE." };
    if (parsed.auto_send !== undefined && parsed.auto_send !== null && typeof parsed.auto_send !== "boolean") return { ok: false, directive: null, error: "[ATTACH] 'auto_send' must be a boolean." };
    const rawWarmup = parsed.warmup_turn1 ?? parsed.warmupTurn1 ?? parsed.warm_up ?? parsed.warmUp;
    if (rawWarmup !== undefined && rawWarmup !== null && typeof rawWarmup !== "boolean") return { ok: false, directive: null, error: "[ATTACH] 'warmup_turn1' must be a boolean." };
    const rawStartDisc = parsed.start_sprint_discovery !== undefined ? parsed.start_sprint_discovery : parsed.startSprintDiscovery;
    if (rawStartDisc !== undefined && rawStartDisc !== null && typeof rawStartDisc !== "boolean") return { ok: false, directive: null, error: "[ATTACH] 'start_sprint_discovery' must be a boolean." };
    const rawSeed = parsed.sprint_seed !== undefined ? parsed.sprint_seed : parsed.sprintSeed;
    if (rawSeed !== undefined && rawSeed !== null && (typeof rawSeed !== "object" || Array.isArray(rawSeed))) return { ok: false, directive: null, error: "[ATTACH] 'sprint_seed' must be a JSON object." };
    const sidHint = !explicitPack ? String(rawSeed?.sprint_id || parsed.sprint_id || "").trim() : "";
    const packName = GemxConfig.formatShortPackName(explicitPack || (sidHint ? "sprint_" + sidHint + ".txt" : ""), GemxConfig.DEFAULT_PACK_NAME, GemxConfig.MAX_DEFAULT_PACK_NAME_CHARS);
    const rawFiles = parsed.files === undefined || parsed.files === null ? [] : parsed.files;
    if (!Array.isArray(rawFiles)) return { ok: false, directive: null, error: "[ATTACH] 'files' must be an array." };
    const files = [];
    for (const item of rawFiles) {
      if (typeof item !== "string" || !item.trim()) return { ok: false, directive: null, error: "[ATTACH] 'files' entries must be non-empty strings." };
      if (!files.includes(item.trim())) files.push(item.trim());
    }
    if (mode === "individual" && files.length > GemxConfig.UI.MAX_INDIVIDUAL_ATTACH_FILES) return { ok: false, directive: null, error: "[ATTACH] mode='individual' exceeds " + GemxConfig.UI.MAX_INDIVIDUAL_ATTACH_FILES + "-file limit." };
    if (files.length === 0 && !prompt.trim()) return { ok: false, directive: null, error: "[ATTACH] must specify non-empty 'files' and/or 'prompt'." };
    const directive = { target, mode, pack_name: packName, gear: inferredGear, auto_send: Boolean(parsed.auto_send), files, prompt };
    if (tm.tier) directive.tier = tm.tier;
    if (effModel) directive.model = effModel;
    if (typeof parsed.name === "string" && parsed.name.trim()) directive.name = parsed.name.trim();
    if (typeof parsed.data_only === "boolean") directive.data_only = parsed.data_only;
    if (typeof parsed.sprint_id === "string" && parsed.sprint_id.trim()) directive.sprint_id = parsed.sprint_id.trim();
    if (rawWarmup === true) directive.warmup_turn1 = true;
    if (rawStartDisc === true) directive.start_sprint_discovery = true;
    if (rawSeed && typeof rawSeed === "object") directive.sprint_seed = rawSeed;
    return { ok: true, error: null, directive };
  }

  static _stripFencedBlocksFromRawText(text = "") {
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n"), kept = [];
    let openTicks = 0;
    for (const line of lines) {
      const m = line.trim().match(new RegExp("^(`{3,6})(.*)" + END));
      if (m) {
        if (openTicks === 0) { openTicks = m[1].length; continue; }
        if (m[1].length >= openTicks && m[2].trim() === "") { openTicks = 0; continue; }
      }
      if (openTicks === 0) kept.push(line);
    }
    return kept.join("\n");
  }

  /** Parses the non-code Context Telemetry footer and top-of-turn compaction alert banner. */
  static parseTelemetryFooter(turnText = "", opts = {}) {
    const rawOutsideCode = GemxConfig._stripFencedBlocksFromRawText(String(turnText || ""));
    const plainNoInline = opts && typeof opts.plainTextNoInlineCode === "string"
      ? GemxConfig._stripFencedBlocksFromRawText(opts.plainTextNoInlineCode)
      : rawOutsideCode.replace(/`[^`\n]*`/g, "");
    const firstNonEmpty = plainNoInline.split("\n").map((l) => l.trim()).find(Boolean) || "";
    const hasTopCompactedBanner =
      GemxConfig.TOP_COMPACTED_BANNER_RE.test(firstNonEmpty) ||
      /^COMPACTED\b/i.test(firstNonEmpty) ||
      /\[KV-ACK:\s*COMPACTED\]/i.test(rawOutsideCode);

    const lines = rawOutsideCode.split("\n");
    let matchedBody = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith("`")) continue;
      const m = trimmed.match(GemxConfig.TELEMETRY_HEADER_RE);
      if (!m) continue;
      const candidate = m[1].replace(/\*\*$/, "").trim();
      if (!candidate.includes("|") || !/(?:Context|Turn-1 Anchor|KV-Proof):/i.test(candidate)) continue;
      if (/Turn:\s*#?\s*<|Model:\s*<|(?:Turn-1 Anchor|KV-Proof):\s*<|Context:\s*~?\s*</i.test(candidate)) continue;
      matchedBody = candidate;
      break;
    }
    if (!matchedBody) {
      return {
        present: false, compacted: hasTopCompactedBanner, reportedTurn: null, model: null,
        promptGear: null, runtimeEffort: null, turn1Anchor: hasTopCompactedBanner ? "COMPACTED" : null, reportedTokens: null,
      };
    }
    const segments = matchedBody.split("|").map((s) => s.trim());
    const getField = (label) => {
      const prefix = label.toLowerCase() + ":";
      for (const seg of segments) if (seg.toLowerCase().startsWith(prefix)) return seg.slice(prefix.length).trim() || null;
      return null;
    };
    const turnMatch = (getField("Turn") || "").match(/^#?\s*([0-9]+)\b/);
    const reportedTurn = turnMatch ? parseInt(turnMatch[1], 10) : null;
    const tokMatch = (getField("Context") || "").match(/~?\s*([0-9][0-9,]*)\s*\//);
    const reportedTokens = tokMatch ? parseInt(tokMatch[1].replace(/,/g, ""), 10) : null;
    const anchorField = getField("KV-Proof") || getField("Turn-1 Anchor");
    const anchorCompacted = Boolean(anchorField && !anchorField.startsWith("<") && !anchorField.startsWith("{") && GemxConfig.COMPACTED_WORD_RE.test(anchorField));
    return {
      present: true, compacted: hasTopCompactedBanner || anchorCompacted,
      reportedTurn: Number.isFinite(reportedTurn) ? reportedTurn : null, model: getField("Model"),
      promptGear: getField("Prompt Gear"), runtimeEffort: getField("Runtime Effort"),
      turn1Anchor: anchorField, reportedTokens: Number.isFinite(reportedTokens) ? reportedTokens : null,
    };
  }

  static _normalizeCaptureRelPath(rawRel = "") {
    let clean = String(rawRel || "").trim();
    while (clean.startsWith("./")) clean = clean.slice(2).trim();
    return clean;
  }

  static _parseFileHeaderArg(rawArg = "") {
    const s = String(rawArg || "").trim(), m = s.match(GemxConfig.PART_SPEC_RE);
    if (!m) return { relPath: GemxConfig._normalizeCaptureRelPath(s.split(";")[0]), partIdx: null, partTotal: null };
    return { relPath: GemxConfig._normalizeCaptureRelPath(s.slice(0, m.index)), partIdx: parseInt(m[1], 10), partTotal: parseInt(m[2], 10) };
  }

  static _scanCaptureTagStream(lines) {
    let scanLines = Array.isArray(lines) ? lines : [], firstIdx = 0, lastIdx = scanLines.length - 1;
    while (firstIdx < lastIdx && scanLines[firstIdx].trim() === "") firstIdx++;
    while (lastIdx > firstIdx && scanLines[lastIdx].trim() === "") lastIdx--;
    if (lastIdx > firstIdx) {
      const outerOpen = scanLines[firstIdx].trim().match(/^(\x60{5,6})(?:[a-z0-9_+-]*)?\s*$/i);
      const outerClose = outerOpen ? scanLines[lastIdx].trim().match(/^(\x60{5,6})\s*$/) : null;
      if (outerOpen && outerClose && outerClose[1].length >= outerOpen[1].length) scanLines = scanLines.slice(firstIdx + 1, lastIdx);
    }
    const rfqOpenRe = new RegExp("^\\s*\\" + LBR + "RFQ(?::([^\\" + RBR + "]*))?\\" + RBR + "\\s*" + END, "i");
    const rfqCloseRe = new RegExp("^\\s*\\" + LBR + "/RFQ(?::([^\\" + RBR + "]*))?\\" + RBR + "\\s*" + END, "i");
    const state = {
      channels: new Set(), filePaths: [], patchPaths: [], appendPaths: [], fileParts: [], rfqProjects: [],
      readPayloads: [], readPaths: [], execPayloads: [], memPayloads: [], attachPayloads: [], sprintPayloads: [], sprintUpdatePayloads: [], formPayloads: [], emailReadPayloads: [], emailDraftPayloads: [],
      hasIncompletePart: false, openTag: null, openArg: null,
    };
    const bufKeys = { EXEC: "execPayloads", MEM: "memPayloads", ATTACH: "attachPayloads", SPRINT: "sprintPayloads", SPRINT_UPDATE: "sprintUpdatePayloads", FORM: "formPayloads", EMAIL_READ: "emailReadPayloads", EMAIL_DRAFT: "emailDraftPayloads" };
    let bodyBuf = [], innerTicks = 0;
    const isBuf = (t) => t === "READ" || Boolean(bufKeys[t]);
    const recordReadText = (txt) => {
      const clean = String(txt || "").trim();
      if (!clean) return;
      state.readPayloads.push(clean);
      for (const rp of GemxConfig.parseReadPaths(clean)) if (!state.readPaths.includes(rp)) state.readPaths.push(rp);
    };
    const flush = (t) => {
      const joined = bodyBuf.join("\n").trim();
      if (joined) { if (t === "READ") recordReadText(joined); else if (bufKeys[t]) state[bufKeys[t]].push(joined); }
      bodyBuf = [];
    };

    for (const rawLine of scanLines) {
      const trimmed = rawLine.trim();
      if (state.openTag !== "FILE" && state.openTag !== "PATCH" && state.openTag !== "APPEND") {
        const tickMatch = trimmed.match(/^\x60{3,}/);
        if (tickMatch) {
          const n = tickMatch[0].length;
          if (innerTicks === 0) innerTicks = n;
          else if (n >= innerTicks && trimmed === "\x60".repeat(n)) innerTicks = 0;
          if (isBuf(state.openTag)) bodyBuf.push(rawLine);
          continue;
        }
        if (innerTicks > 0) {
          if (isBuf(state.openTag)) bodyBuf.push(rawLine);
          continue;
        }
      }
      if (!state.openTag) {
        const inlineRead = GemxConfig._extractInlineReadSpec(trimmed);
        if (inlineRead) { state.channels.add("READ"); recordReadText(inlineRead); continue; }
        const mRfqOpen = trimmed.match(rfqOpenRe);
        if (mRfqOpen) {
          const slug = mRfqOpen[1] !== undefined ? mRfqOpen[1].trim() : null;
          state.channels.add("RFQ");
          if (slug && !state.rfqProjects.includes(slug.toLowerCase())) state.rfqProjects.push(slug.toLowerCase());
          state.openTag = "RFQ"; state.openArg = slug; continue;
        }
        const mOpen = trimmed.match(GemxConfig.CAPTURE_OPEN_TAG_RE);
        if (!mOpen) continue;
        if (mOpen[1] && mOpen[2]) {
          const kind = mOpen[1].toUpperCase();
          state.channels.add(kind);
          const { relPath, partIdx, partTotal } = GemxConfig._parseFileHeaderArg(mOpen[2]);
          if (relPath && !state.filePaths.includes(relPath)) state.filePaths.push(relPath);
          if (kind === "PATCH") {
            if (relPath && !state.patchPaths.includes(relPath)) state.patchPaths.push(relPath);
          } else if (kind === "APPEND") {
            if (relPath && !state.appendPaths.includes(relPath)) state.appendPaths.push(relPath);
          } else if (partIdx !== null && partTotal !== null) {
            state.fileParts.push({ relPath, partIdx, partTotal });
            if (partIdx < partTotal) state.hasIncompletePart = true;
          }
          state.openTag = kind; state.openArg = relPath; innerTicks = 0;
        } else if (mOpen[3]) {
          const ch = mOpen[3].toUpperCase();
          state.channels.add(ch); state.openTag = ch; state.openArg = null;
          if (isBuf(ch)) bodyBuf = [];
        }
      } else if (state.openTag === "RFQ") {
        const mRfqClose = trimmed.match(rfqCloseRe);
        if (mRfqClose) {
          const closeSlug = mRfqClose[1] !== undefined ? mRfqClose[1].trim() : null;
          const slugOk = closeSlug === null || (state.openArg !== null && state.openArg !== "" && closeSlug.toLowerCase() === state.openArg.toLowerCase());
          if (slugOk && state.openArg !== "") { state.openTag = null; state.openArg = null; }
        }
      } else {
        const mClose = trimmed.match(GemxConfig.CAPTURE_CLOSE_TAG_RE);
        if (mClose && (state.openTag === "FILE" || state.openTag === "PATCH" || state.openTag === "APPEND") && mClose[1] && mClose[1].toUpperCase() === state.openTag && mClose[3] === undefined) {
          const closeRel = mClose[2] ? GemxConfig._parseFileHeaderArg(mClose[2]).relPath : null;
          if (!closeRel || !state.openArg || closeRel.toLowerCase() === state.openArg.toLowerCase()) { state.openTag = null; state.openArg = null; }
        } else if (mClose && mClose[3] && mClose[3].toUpperCase() === state.openTag) {
          if (isBuf(state.openTag)) flush(state.openTag);
          state.openTag = null; state.openArg = null;
        } else if (isBuf(state.openTag)) {
          bodyBuf.push(rawLine);
        }
      }
    }
    return state;
  }

  /** Inspects a Mode B capture block for channels, FILE/PATCH/APPEND/MEM/RFQ/EXEC/FORM/EMAIL tags, PART=k/N, and closure. */
  static inspectCapturePayload(rawBlockText = "") {
    const lines = String(rawBlockText || "").replace(/\r\n/g, "\n").split("\n"), st = GemxConfig._scanCaptureTagStream(lines);
    const channelList = Array.from(st.channels), hasPatchBlock = st.channels.has("PATCH"), hasAppendBlock = st.channels.has("APPEND");
    const hasMemBlock = st.channels.has("MEM"), hasRfqBlock = st.channels.has("RFQ") || st.channels.has("JSON");
    const hasReadBlock = st.channels.has("READ"), hasExecBlock = st.channels.has("EXEC"), hasAttachBlock = st.channels.has("ATTACH");
    const hasSprintBlock = st.channels.has("SPRINT"), hasSprintUpdateBlock = st.channels.has("SPRINT_UPDATE"), hasFormBlock = st.channels.has("FORM");
    return EmailCardMountAdapter.enrichCaptureMeta(st, {
      isCaptureBlock: st.channels.size > 0, isProbeBlock: st.channels.has("PROBE"), hasPatchBlock, hasAppendBlock,
      hasMemBlock, isMemOnlyBlock: hasMemBlock && st.channels.size === 1, hasRfqBlock, rfqProjects: st.rfqProjects,
      hasReadBlock, isReadOnlyBlock: hasReadBlock && st.channels.size === 1, hasExecBlock, isExecOnlyBlock: hasExecBlock && st.channels.size === 1,
      hasAttachBlock, isAttachOnlyBlock: hasAttachBlock && st.channels.size === 1, hasSprintBlock, isSprintOnlyBlock: hasSprintBlock && st.channels.size === 1,
      hasSprintUpdateBlock, hasFormBlock, isFormOnlyBlock: hasFormBlock && st.channels.size === 1,
      channels: channelList, filePaths: st.filePaths, patchPaths: st.patchPaths, appendPaths: st.appendPaths, fileParts: st.fileParts,
      readPayloads: st.readPayloads, readPaths: st.readPaths, execPayloads: st.execPayloads, memPayloads: st.memPayloads, attachPayloads: st.attachPayloads,
      sprintPayloads: st.sprintPayloads, sprintUpdatePayloads: st.sprintUpdatePayloads, formPayloads: st.formPayloads,
      hasIncompletePart: st.hasIncompletePart, allTagsClosed: st.channels.size > 0 && st.openTag === null,
      unclosedTag: st.openTag ? (st.openArg ? st.openTag + ":" + st.openArg : st.openTag) : null,
    });
  }

  /** Returns true when captureMeta contains complete, non-partial testable FILE or PATCH writes. */
  static shouldRunTestsForCapture(captureMeta = {}) {
    if (!captureMeta || !captureMeta.isCaptureBlock || captureMeta.hasIncompletePart) return false;
    const channels = Array.isArray(captureMeta.channels) ? captureMeta.channels : [];
    if (!channels.includes("FILE") && !channels.includes("PATCH")) return false;
    const fPaths = Array.isArray(captureMeta.filePaths) ? captureMeta.filePaths : [], pPaths = Array.isArray(captureMeta.patchPaths) ? captureMeta.patchPaths : [];
    return (pPaths.length > 0 ? fPaths.concat(pPaths) : fPaths).some((p) => GemxConfig.isTestableWorkspacePath(p));
  }

  /** Returns true if rawMarkdownText leaves an outer 3-to-6 backtick code fence unclosed. */
  static hasUnclosedCodeFence(rawMarkdownText = "") {
    let openTicks = 0;
    for (const line of String(rawMarkdownText || "").replace(/\r\n/g, "\n").split("\n")) {
      const m = line.trim().match(new RegExp("^(`{3,6})(.*)" + END));
      if (!m) continue;
      if (openTicks === 0) openTicks = m[1].length;
      else if (m[1].length >= openTicks && m[2].trim() === "") openTicks = 0;
    }
    return openTicks > 0;
  }

  /** Computes a deterministic 8-hex-character 32-bit FNV-1a hash of str. */
  static fnv1aHex(str = "") {
    const s = String(str || "");
    let hash = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) hash = Math.imul(hash ^ s.charCodeAt(i), 0x01000193) >>> 0;
    return hash.toString(16).padStart(8, "0");
  }
}
