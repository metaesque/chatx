PROJECT_DESC := Always-on Chrome MV3 Gemini HUD (turn nav, KV-cache telemetry, ChelaX server & DomCanary)
PROJECT_BUILD_TARGETS := check-gemx

include ../.Makefile.inherit

.PHONY: check-gemx sync-common status serve dom-audit ctl-status ctl-doctor

check-gemx: ## Validate gemx manifest.json, defaults JSON, and ES6 module syntax
	@$(NODE) "$(PROJECT_DIR)/bin/check_chatx.js"

sync-common: ## Sync pinned @mxy/core JS subpackages into chatx/lib/javascript/mxy/core
	@$(PYTHON) "$(PROJECTS_ROOT)/core/bin/sync_vendor.py" --apply --prune --target gemx

serve: ## Launch standalone cross-platform ChelaX Server HTTP bridge on 127.0.0.1:8766
	@$(PYTHON) "$(PROJECT_DIR)/bin/chatx_server.py" --serve

dom-audit: ## Run DomCanary structural golden drift audit against Gemini DOM contracts
	@$(NODE) "$(PROJECT_DIR)/bin/dom_audit.js"

ctl-status: ## Check ChelaX Server PID, HTTP /ping, and OS auto-start service status
	@$(PYTHON) "$(PROJECT_DIR)/bin/chatx_ctl.py" status

ctl-doctor: ## Run cross-OS ChelaX Server installation and readiness diagnostics
	@$(PYTHON) "$(PROJECT_DIR)/bin/chatx_ctl.py" doctor

status: ## Single-screen health report across launchd PIDs, port-8766 /status, checks, and log errors
	@$(PYTHON) "$(PROJECTS_ROOT)/tasks/bin/mxy_services.py" diagnose
