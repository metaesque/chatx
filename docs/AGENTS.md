# gemx Agent Directives

Agents modifying gemx MUST enforce these project-specific invariants:

- Shadow-DOM & Service-Worker Relay: Mount GemX inside #wmc-gemx-root with
  data-gemx-injected=1 on in-page bars so TurnAndThoughtInspector ignores HUD
  text. Route all 127.0.0.1:8766 HodoBridgeClient calls through background.js
  (GEMX_BRIDGE_REQUEST); hydrate binary /raw-file media inside the MV3 Service
  Worker (never via MAIN-world localhost fetch), NEVER hand-edit synced
  chatx/lib/javascript/mxy/core/ files, and maintain 1-line JSDoc on all
  public symbols for check_chatx.js.
- MV3 Debugger Permission, Lean MVIP Seeds, & HUD Limits: Keep debugger in
  required permissions in manifest.json (checking chrome.debugger.attach
  availability directly without chrome.permissions.contains) and attach lazily
  only for background sprints or cold/binary upload escalation. Seed
  start_sprint_discovery ATTACH cards strictly with MVIP routers (<= 75 KB,
  zero raw lib/ or ext/ code files, <= 1,800-char single-domain prompt),
  enforce <= 12 entries per [READ] block, and emit one Mode B category per
  5-backtick fence.
- Portal Form Capture, FORM Channel, & Least-Privilege MV3: Keep required
  host_permissions locked to gemini.google.com and 127.0.0.1:8766, declaring
  activeTab, contextMenus, action, and optional_host_permissions for on-demand
  external portal scraping and Tier-2 auto-fill via Actions -> Capture Page,
  toolbar click, or context menu. Tag Portal Form Assist overlays with
  data-wmc-form-assist=1 inside isolated Shadow DOM so PortalFormScraper and
  PortalFormFiller skip overlay controls, never auto-fill password/payment/
  MFA/hidden/CSRF/submit controls, and keep [FORM] blocks strictly non-disk.
- Mode B Email Read & Human-Gated Draft Cards: Mount EMAIL_READ and
  EMAIL_DRAFT cards via EmailCardMountAdapter. Treat EMAIL_READ as a discovery
  channel handled by EmailReadCardController and SprintDiscoveryCoalescer
  (coalescing > 12 KB results into a single pack alongside READ/PROBE). Treat
  EMAIL_DRAFT as a standalone email_draft channel rendered by
  EmailDraftCardController for human-confirmed IMAP Drafts or .eml staging
  via POST /email-draft (zero SMTP, NEVER auto-run under YOLO, and never
  retried by BridgeSocketPool).
- Unthrottled Keepalive, 400ms Phase Poll, & Zero-Touch Handoffs: Hold open
  port wmc-gemx-sprint-keepalive and route SprintController sleeps via
  GEMX_SLEEP_MS while any sprint or discovery seed is active. Poll GET /status
  every 400ms while a Capture Action Bar apply/test request is in flight.
  Honor start_sprint_discovery: true on ATTACH directives to seed fresh tabs,
  keep interactive quarantine Emacs auto-open strictly suppressed during YOLO
  sprint turns, and persist Quick-Seed state in chrome.storage.local across
  page reloads.
- Host-Only EXEC Queue Gate & Sacred Draft Guard: Browser EXEC cards are
  strictly queue-only (calling POST /exec-queue with action=enqueue for
  operator approval via :run #N in hodo-serve or Emacs); relayed mode=send
  composer items MUST NEVER click Submit when non-GemX user draft text is
  present in .ql-editor.
- Stage-0 SPRINT Seed Schema: Batchless [SPRINT] discovery seeds accept
  sprint_id, title, target_projects, gear, autonomy_mode, max_discovery_turns,
  context_files, manual_actions, and objective (or prompt).
- Canonical UI Labels (1:1 Parity With GemxConfig.UI_LABELS & DECISIONS.md):
  - Compact 800px Rail: Sprint, Seed, Harvest, Triage, TOC, KV, Issue
  - Actions Menu: Seed, Insert Prompt, Capture Page, Harvest, Triage, TOC, KV,
    Restore Draft, Issue, Test UI, Shortcuts (?)
  - Drawer Headers: ⚡ YOLO, Archive: ON, Archive: PAUSED, KV Guard: ON,
    KV Guard: PAUSED
  - Toasts: 🚀 Send Anyway, ✏️ Strip Gear & Send, Dump Picker DOM, ⚡ Send Now,
    📎 Attach Log & Fix
  - Context Gate: ▶ Proceed 1 More Turn Here,
    🔀 Spawn Fresh Chat & Continue Sprint, ⏸ Stay Paused
  - Capture & Cards: ⚡ Apply & Test, ⬇️ Apply via hodo, 📝 Open in Emacs,
    🔧 Promote & Test, 🔧 Promote Quarantine, ⚠️ Force Overwrite,
    🛡️ Confirm Privileged Apply, 🚀 Run & Send, ▶ Run & Stage in Composer,
    📥 Queue in hodo-serve, Auto-send after host approval,
    🌱 Stage-0 Sprint Seed, 🏁 Safe-Branch Sprint Plan
  - Quick-Seed Drawer: 3-Tier Quick-Seed Launcher, 🚀 Launch Quick-Seed
