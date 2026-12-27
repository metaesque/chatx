# chatx CLI & Make Target Reference

Auto-generated Zero-CWD CLI and Make target index for chatx.

## 1. Make Targets

- **make -C chatx check-gemx** - Validate gemx manifest.json, defaults JSON, and ES6 module syntax
- **make -C chatx sync-common** - Sync pinned @mxy/core JS subpackages into chatx/lib/javascript/mxy/core
- **make -C chatx serve** - Launch standalone cross-platform ChelaX Server HTTP bridge on 127.0.0.1:8766
- **make -C chatx dom-audit** - Run DomCanary structural golden drift audit against Gemini DOM contracts
- **make -C chatx ctl-status** - Check ChelaX Server PID, HTTP /ping, and OS auto-start service status
- **make -C chatx ctl-doctor** - Run cross-OS ChelaX Server installation and readiness diagnostics
- **make -C chatx status** - Single-screen health report across launchd PIDs, port-8766 /status, checks, and log errors
- **Inherited (.Makefile.inherit):** help, test, index, bundle, bundle-dl, bundle-tests, scan, build, version-check, release-preflight, clean-temp, clean

## 2. CLI Entrypoints (bin/)

### chatx/bin/chatx_ctl.py

- **Summary:** Zero-CWD cross-OS lifecycle CLI for ChelaX Server.
- **Invoke:** python3 chatx/bin/chatx_ctl.py
- **Options:**
  - --projects-root - Override PROJECTS_ROOT path.
  - --host - Server host.
  - --port - Server port.
  - --json - Emit structured JSON output.
  - --no-activate - Write the service artifact without invoking launchctl or systemctl.
  - --no-deactivate - Delete the service artifact without invoking launchctl or systemctl.
- **Subcommands:**
  - **setup** - Initialize directories and check prerequisites.
  - **start** - Start ChelaX Server in the background.
  - **stop** - Stop the running ChelaX Server process.
  - **status** - Show PID, HTTP /ping, and service status.
  - **doctor** - Run cross-OS installation diagnostics.
  - **install-service** - Install user-scope auto-start service for macOS, Linux, or Windows.
  - **uninstall-service** - Remove the user-scope auto-start service artifact.

### chatx/bin/chatx_server.py

- **Summary:** Zero-CWD canonical CLI entrypoint for ChelaX Server on 127.0.0.1:8766.
- **Invoke:** python3 chatx/bin/chatx_server.py
- **Options:**
  - --projects-root - Explicit workspace PROJECTS_ROOT override (defaults to __file__ anchor).
  - --project - Optional domain project slug forwarded to todo plugin when installed.
  - --host - Bind host for HTTP companion bridge (default: 127.0.0.1).
  - --port - Bind port for HTTP companion bridge (default: 8766).
  - --downloads-dir - Optional Downloads folder override for external pack scanning.
  - -v, --verbose - Enable verbose HTTP bridge request logging.
  - --serve - Serve the HTTP companion bridge on host:port.
  - --self-check - Run zero-bind route and status dry-run boot canary.
  - --diagnose - Run cross-OS ChelaX server health diagnostics.
  - --no-checks - Skip optional workspace static checks when running --diagnose.
  - --json - Emit JSON output when running --diagnose.
  - --watch-code - Compatibility flag accepted for supervised daemon invocations.
  - --no-watch-code - Disable code watching when running under legacy supervisors.
  - -g, --grep
  - -n, --lines

### chatx/bin/check_chatx.js

- **Summary:** Zero-CWD static verifier for the MetaClaw gemx Chrome MV3 extension.
- **Invoke:** node chatx/bin/check_chatx.js
- **Options:**
  - --check-jsdoc
  - --check
  - --no-warnings
  - --experimental-vm-modules
  - --input-type
  - --files

### chatx/bin/dom_audit.js

- **Summary:** Zero-CWD DomCanary structural golden audit CLI for make -C gemx dom-audit.
- **Invoke:** node chatx/bin/dom_audit.js
- **Options:**
  - --json
  - --all-surfaces
  - --goldens
  - --html
