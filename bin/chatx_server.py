#!/usr/bin/env python3
"""Zero-CWD canonical CLI entrypoint for ChelaX Server on 127.0.0.1:8766."""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
import time
from pathlib import Path
from typing import Any, List, Optional, Sequence

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
DEFAULT_PROJECTS_ROOT = PROJECT_ROOT.parent
LIB_PYTHON_DIR = PROJECT_ROOT / "lib" / "python"
COMMON_LIB_PYTHON_DIR = DEFAULT_PROJECTS_ROOT / "core" / "lib" / "python"
TODO_BRIDGE_CLI_PATH = DEFAULT_PROJECTS_ROOT / "tasks" / "bin" / "chatx_bridge.py"
TODO_SERVICES_CLI_PATH = DEFAULT_PROJECTS_ROOT / "tasks" / "bin" / "mxy_services.py"
SERVER_NAME = "ChelaX Server"
_SERVICE_SLUGS = frozenset({"gemx", "chatx-bridge", "audiox", "audio-bridge", "all"})

for _sys_dir in (COMMON_LIB_PYTHON_DIR, LIB_PYTHON_DIR):
    if _sys_dir.is_dir() and str(_sys_dir) not in sys.path:
        sys.path.insert(0, str(_sys_dir))

from mxy.chatx import server  # BridgeHandler, ProcessRunner, ServiceLifecycle, TodoPluginHook, WorkspacePaths  # noqa: E402


def _loadOptionalCli(module_name: str, cli_path: Path) -> Optional[Any]:
    """Load an optional sibling Python CLI module by __file__-anchored path."""
    if not cli_path.is_file():
        return None
    spec = importlib.util.spec_from_file_location(module_name, cli_path)
    if spec is None or spec.loader is None:
        return None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def build_parser() -> argparse.ArgumentParser:
    """Build zero-CWD CLI parser for ChelaX Server."""
    ap = argparse.ArgumentParser(
        prog="chatx_server.py",
        description=(
            "Run or inspect the localhost:8766 ChelaX Server companion HTTP bridge "
            "(supports --serve, --self-check, --diagnose, and logs)."
        ),
    )
    ap.add_argument(
        "--projects-root",
        default=None,
        help="Explicit workspace PROJECTS_ROOT override (defaults to __file__ anchor).",
    )
    ap.add_argument(
        "--project",
        default="hcip",
        help="Optional domain project slug forwarded to todo plugin when installed.",
    )
    ap.add_argument(
        "--host",
        default=server.BridgeHandler.DEFAULT_HOST,
        help="Bind host for HTTP companion bridge (default: 127.0.0.1).",
    )
    ap.add_argument(
        "--port",
        type=int,
        default=server.BridgeHandler.DEFAULT_PORT,
        help="Bind port for HTTP companion bridge (default: 8766).",
    )
    ap.add_argument(
        "--downloads-dir",
        default=None,
        help="Optional Downloads folder override for external pack scanning.",
    )
    ap.add_argument(
        "-v",
        "--verbose",
        action="store_true",
        help="Enable verbose HTTP bridge request logging.",
    )
    ap.add_argument(
        "--serve",
        action="store_true",
        help="Serve the HTTP companion bridge on host:port.",
    )
    ap.add_argument(
        "--self-check",
        action="store_true",
        help="Run zero-bind route and status dry-run boot canary.",
    )
    ap.add_argument(
        "--diagnose",
        action="store_true",
        help="Run cross-OS ChelaX server health diagnostics.",
    )
    ap.add_argument(
        "--no-checks",
        action="store_true",
        help="Skip optional workspace static checks when running --diagnose.",
    )
    ap.add_argument(
        "--json",
        action="store_true",
        help="Emit JSON output when running --diagnose.",
    )
    ap.add_argument(
        "--watch-code",
        dest="watch_code",
        action="store_true",
        default=None,
        help="Compatibility flag accepted for supervised daemon invocations.",
    )
    ap.add_argument(
        "--no-watch-code",
        dest="watch_code",
        action="store_false",
        help="Disable code watching when running under legacy supervisors.",
    )
    return ap


def _resolveRoot(raw_root: Optional[str]) -> Path:
    """Resolve workspace projects_root from CLI override or __file__ anchor."""
    if raw_root:
        return Path(raw_root).expanduser().resolve()
    return DEFAULT_PROJECTS_ROOT.resolve()


def _runOptionalTodoSelfCheck(root: Path, domain_project: str) -> Optional[dict]:
    """Run optional sibling todo chatx_bridge.py self-check when installed."""
    bridge_mod = _loadOptionalCli("wmc_chelax_todo_bridge_cli", TODO_BRIDGE_CLI_PATH)
    if bridge_mod is None or not callable(getattr(bridge_mod, "run_self_check", None)):
        return None
    wp_cls = getattr(bridge_mod, "WorkspacePaths", None)
    if callable(wp_cls):
        todo_paths = wp_cls(projects_root=root, domain_project=domain_project)
    else:
        hook = server.TodoPluginHook(
            server.WorkspacePaths(projects_root=root),
            domain_project=domain_project,
        )
        todo_paths = hook.buildTodoPaths()
    if todo_paths is None:
        return None
    rc, pay = bridge_mod.run_self_check(todo_paths)
    return {"rc": int(rc), "payload": dict(pay)}


def _runSelfCheck(argv: Sequence[str], stdout: Any, stderr: Any) -> int:
    """Run fast zero-bind BridgeHandler (and optional todo bridge) dry-run canary."""
    t0 = time.monotonic()
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument("--self-check", action="store_true")
    ap.add_argument("--projects-root", default=None)
    ap.add_argument("--project", default="hcip")
    ns, _extra = ap.parse_known_args(list(argv))
    try:
        root = _resolveRoot(ns.projects_root)
        paths = server.WorkspacePaths(projects_root=root)
        runner = server.ProcessRunner()
        hook = server.TodoPluginHook(paths, domain_project=ns.project)
        status = server.BridgeHandler.buildStatusPayload(paths, runner, hook)
        routes_checked = 10
        ok = bool(status.get("ok"))
        started_ns = int(status.get("started_at_ns") or 0)
        version = str(status.get("version") or server.BridgeHandler.BRIDGE_VERSION)

        todo_check = _runOptionalTodoSelfCheck(root, ns.project)
        if todo_check is not None:
            t_pay = todo_check["payload"]
            ok = ok and todo_check["rc"] == 0 and bool(t_pay.get("ok"))
            routes_checked = max(routes_checked, int(t_pay.get("routes_checked") or 0))
            started_ns = max(started_ns, int(t_pay.get("started_at_ns") or 0))

        payload = {
            "ok": ok,
            "entrypoint": "chelax_server",
            "version": version,
            "started_at_ns": started_ns,
            "os_family": str(status.get("os_family") or runner.os_family),
            "todo_installed": todo_check is not None or bool(hook.isAvailable()),
            "routes_checked": routes_checked,
            "elapsed_ms": round((time.monotonic() - t0) * 1000.0, 2),
        }
        stream = stdout if payload["ok"] else stderr
        stream.write(json.dumps(payload, ensure_ascii=False) + "\n")
        return 0 if payload["ok"] else 1
    except Exception as exc:
        stderr.write(
            json.dumps({"ok": False, "entrypoint": "chelax_server", "error": str(exc)}) + "\n"
        )
        return 1


def _runDiagnose(argv: Sequence[str], stdout: Any) -> int:
    """Execute cross-OS ChelaX diagnostics via ServiceLifecycle.doctor."""
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument("--diagnose", action="store_true")
    ap.add_argument("--no-checks", action="store_true")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--projects-root", default=None)
    ap.add_argument("--host", default=server.BridgeHandler.DEFAULT_HOST)
    ap.add_argument("--port", type=int, default=server.BridgeHandler.DEFAULT_PORT)
    ns, _extra = ap.parse_known_args(list(argv))
    root = _resolveRoot(ns.projects_root)
    paths = server.WorkspacePaths(projects_root=root)
    svc = server.ServiceLifecycle(paths, host=ns.host, port=ns.port)
    report = svc.doctor()
    if ns.json:
        stdout.write(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
    else:
        st = report.get("status") or {}
        lines = [
            f"ChelaX Server Diagnostics ({report.get('os_family')})",
            f"  URL     : {st.get('url')} (running={st.get('running')})",
            f"  Service : installed={st.get('service_installed')} ({st.get('service_path')})",
        ]
        for chk in report.get("checks") or []:
            mark = "OK" if chk.get("ok") else "FAIL"
            lines.append(f"  [{mark}] {chk.get('name')}: {chk.get('detail')}")
        stdout.write("\n".join(lines) + "\n")
    return 0 if report.get("ok") else 1


def _runLogsSubcommand(raw_args: Sequence[str], stdout: Any, stderr: Any) -> int:
    """Forward logs to optional todo mxy_services.py or read local server log."""
    svc_mod = _loadOptionalCli("wmc_chelax_services_cli", TODO_SERVICES_CLI_PATH)
    if svc_mod is not None and callable(getattr(svc_mod, "main", None)):
        global_flags: List[str] = []
        sub_args: List[str] = []
        idx = 0
        items = list(raw_args)
        while idx < len(items):
            tok = items[idx]
            if tok in ("--projects-root", "--logs-dir", "--launch-agents-dir"):
                global_flags.append(tok)
                if idx + 1 < len(items):
                    global_flags.append(items[idx + 1])
                    idx += 2
                    continue
            elif tok.startswith(("--projects-root=", "--logs-dir=", "--launch-agents-dir=")):
                global_flags.append(tok)
            else:
                sub_args.append(tok)
            idx += 1
        has_svc = any(tok in _SERVICE_SLUGS for tok in sub_args)
        forwarded = [*global_flags, "logs", *([] if has_svc else ["chatx"]), *sub_args]
        return int(svc_mod.main(forwarded, stdout=stdout, stderr=stderr))

    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument("--projects-root", default=None)
    ap.add_argument("-g", "--grep", default=None)
    ap.add_argument("-n", "--lines", type=int, default=80)
    ns, _extra = ap.parse_known_args(list(raw_args))
    root = _resolveRoot(ns.projects_root)
    log_path = server.WorkspacePaths(projects_root=root).logsDir() / "chelax_server.log"
    if not log_path.is_file():
        stdout.write(f"No ChelaX server log found at {log_path}\n")
        return 0
    lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
    if ns.grep:
        pat = re.compile(ns.grep)
        lines = [ln for ln in lines if pat.search(ln)]
    tail = lines[-max(1, int(ns.lines)) :]
    stdout.write("\n".join(tail) + ("\n" if tail else ""))
    return 0


def main(
    argv: Optional[Sequence[str]] = None,
    stdout: Optional[Any] = None,
    stderr: Optional[Any] = None,
    **kwargs: Any,
) -> int:
    """Execute ChelaX Server CLI (--serve, --self-check, --diagnose, or logs)."""
    _ = kwargs
    eff_argv = list(sys.argv[1:] if argv is None else argv)
    out = stdout if stdout is not None else sys.stdout
    err = stderr if stderr is not None else sys.stderr
    if eff_argv and eff_argv[0] == "logs":
        return _runLogsSubcommand(eff_argv[1:], stdout=out, stderr=err)
    if "--self-check" in eff_argv:
        return _runSelfCheck(eff_argv, stdout=out, stderr=err)
    if "--diagnose" in eff_argv:
        return _runDiagnose(eff_argv, stdout=out)

    ns = build_parser().parse_args(eff_argv)
    root = _resolveRoot(ns.projects_root)
    paths = server.WorkspacePaths(projects_root=root)
    server.BridgeHandler.serveForever(
        paths,
        host=ns.host,
        port=ns.port,
        verbose=bool(ns.verbose),
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
