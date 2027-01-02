#!/usr/bin/env python3
"""Zero-CWD cross-OS lifecycle CLI for ChelaX Server."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, Optional, Sequence

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
DEFAULT_PROJECTS_ROOT = PROJECT_ROOT.parent
LIB_PYTHON_DIR = PROJECT_ROOT / "lib" / "python"
COMMON_LIB_PYTHON_DIR = DEFAULT_PROJECTS_ROOT / "core" / "lib" / "python"

for _sys_dir in (COMMON_LIB_PYTHON_DIR, LIB_PYTHON_DIR):
    if _sys_dir.is_dir() and str(_sys_dir) not in sys.path:
        sys.path.insert(0, str(_sys_dir))

from mxy.chatx import server  # AliasCliController, ServiceLifecycle, WorkspacePaths  # noqa: E402


def _addSharedArgs(
    parser: argparse.ArgumentParser, suppress_defaults: bool = False
) -> None:
    """Attach shared CLI options with explicit defaults or argparse.SUPPRESS."""
    sup = argparse.SUPPRESS
    parser.add_argument(
        "--projects-root",
        default=sup if suppress_defaults else None,
        help="Override PROJECTS_ROOT path.",
    )
    parser.add_argument(
        "--host",
        default=sup if suppress_defaults else server.ServiceLifecycle.DEFAULT_HOST,
        help="Server host.",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=sup if suppress_defaults else server.ServiceLifecycle.DEFAULT_PORT,
        help="Server port.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        default=sup if suppress_defaults else False,
        help="Emit structured JSON output.",
    )


def build_parser() -> argparse.ArgumentParser:
    """Build argument parser for chatx_ctl.py lifecycle and alias subcommands."""
    shared = argparse.ArgumentParser(add_help=False)
    _addSharedArgs(shared, suppress_defaults=False)
    sub_shared = argparse.ArgumentParser(add_help=False)
    _addSharedArgs(sub_shared, suppress_defaults=True)

    ap = argparse.ArgumentParser(
        prog="chatx_ctl.py",
        description="Manage the cross-platform ChelaX local HTTP companion server.",
        parents=[shared],
    )
    sub = ap.add_subparsers(dest="command", required=True)
    sub.add_parser("setup", parents=[sub_shared], help="Initialize directories and check prerequisites.")
    sub.add_parser("start", parents=[sub_shared], help="Start ChelaX Server in the background.")
    sub.add_parser("stop", parents=[sub_shared], help="Stop the running ChelaX Server process.")
    sub.add_parser("status", parents=[sub_shared], help="Show PID, HTTP /ping, and service status.")
    sub.add_parser("doctor", parents=[sub_shared], help="Run cross-OS installation diagnostics.")
    server.AliasCliController.registerSubparser(sub, sub_shared)

    inst = sub.add_parser(
        "install-service",
        parents=[sub_shared],
        help="Install user-scope auto-start service for macOS, Linux, or Windows.",
    )
    inst.add_argument(
        "--no-activate",
        action="store_true",
        help="Write the service artifact without invoking launchctl or systemctl.",
    )
    uninst = sub.add_parser(
        "uninstall-service",
        parents=[sub_shared],
        help="Remove the user-scope auto-start service artifact.",
    )
    uninst.add_argument(
        "--no-deactivate",
        action="store_true",
        help="Delete the service artifact without invoking launchctl or systemctl.",
    )
    return ap


def _formatHuman(command: str, payload: Dict[str, Any]) -> str:
    """Render concise human-readable output for one lifecycle or alias command."""
    if command == "alias":
        return server.AliasCliController.formatHuman(payload)
    if command == "doctor":
        lines = [f"ChelaX Doctor ({payload.get('os_family')}) - ok={payload.get('ok')}"]
        for chk in payload.get("checks") or []:
            mark = "OK" if chk.get("ok") else "FAIL"
            lines.append(f"  [{mark}] {chk.get('name')}: {chk.get('detail')}")
        st = payload.get("status") or {}
        lines.append(f"  Server: running={st.get('running')} url={st.get('url')}")
        return "\n".join(lines) + "\n"
    if command == "status":
        state = "RUNNING" if payload.get("running") else "STOPPED"
        return (
            f"ChelaX Server: {state} ({payload.get('url')})\n"
            f"  PID     : {payload.get('pid')} (alive={payload.get('pid_alive')})\n"
            f"  HTTP    : ok={payload.get('http_ok')} version={payload.get('version')}\n"
            f"  Service : installed={payload.get('service_installed')} ({payload.get('service_path')})\n"
        )
    parts = [f"{k}={v}" for k, v in payload.items() if k != "commands"]
    return f"chelax_ctl {command}: " + ", ".join(parts) + "\n"


def main(
    argv: Optional[Sequence[str]] = None,
    stdout: Optional[Any] = None,
    stderr: Optional[Any] = None,
) -> int:
    """Dispatch chatx_ctl.py lifecycle and alias subcommands."""
    _ = stderr
    out = stdout if stdout is not None else sys.stdout
    ns = build_parser().parse_args(list(argv) if argv is not None else None)
    root = (
        Path(ns.projects_root).expanduser().resolve()
        if ns.projects_root
        else DEFAULT_PROJECTS_ROOT.resolve()
    )
    paths = server.WorkspacePaths(projects_root=root)
    cmd = str(ns.command)

    if cmd == "alias":
        payload = server.AliasCliController(paths).dispatch(ns)
    else:
        svc = server.ServiceLifecycle(paths, host=ns.host, port=ns.port)
        if cmd == "setup":
            payload = svc.setup()
        elif cmd == "start":
            payload = svc.start()
        elif cmd == "stop":
            payload = svc.stop()
        elif cmd == "status":
            payload = svc.status()
        elif cmd == "doctor":
            payload = svc.doctor()
        elif cmd == "install-service":
            payload = svc.installService(activate=not bool(ns.no_activate))
        elif cmd == "uninstall-service":
            payload = svc.uninstallService(deactivate=not bool(ns.no_deactivate))
        else:
            payload = {"ok": False, "error": f"Unknown command: {cmd}"}

    if ns.json:
        out.write(json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
    else:
        out.write(_formatHuman(cmd, payload))
    return 0 if payload.get("ok", False) else 1


if __name__ == "__main__":
    raise SystemExit(main())
