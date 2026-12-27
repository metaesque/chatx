"""Cross-OS ChelaX server lifecycle manager (setup, start, stop, status, doctor)."""

import json
import os
import plistlib
import shutil
import signal
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from .PortableStager import PortableStager
from .ProcessRunner import ProcessRunner
from .TodoPluginHook import TodoPluginHook
from .WorkspacePaths import WorkspacePaths


class ServiceLifecycle:
    """Manages cross-OS daemon lifecycle and user-scope OS service registration."""

    LAUNCHD_LABEL = "ca.holst.metaclaw.chelax"
    SYSTEMD_UNIT_NAME = "chelax-server.service"
    WINDOWS_STARTUP_NAME = "Start-ChelaX.bat"
    DEFAULT_HOST = "127.0.0.1"
    DEFAULT_PORT = 8766
    WINDOWS_DETACHED_PROCESS = 0x00000008

    def __init__(
        self,
        paths: WorkspacePaths,
        host: str = DEFAULT_HOST,
        port: int = DEFAULT_PORT,
        platform_name: Optional[str] = None,
        home_dir: Optional[Path | str] = None,
        python_exe: Optional[Path | str] = None,
        popen_fn: Optional[Callable[..., Any]] = None,
        run_fn: Optional[Callable[..., Any]] = None,
        http_get_fn: Optional[Callable[[str, float], Tuple[bool, int, str]]] = None,
        pid_alive_fn: Optional[Callable[[int], bool]] = None,
        kill_fn: Optional[Callable[[int, int], None]] = None,
        which_fn: Optional[Callable[[str], Optional[str]]] = None,
    ) -> None:
        """Bind WorkspacePaths, OS family, and injectable lifecycle seams."""
        self.paths: WorkspacePaths = paths
        self.host: str = str(host or self.DEFAULT_HOST)
        self.port: int = int(port or self.DEFAULT_PORT)
        self.os_family: str = ProcessRunner.normalizeOs(platform_name or sys.platform)
        self.home_dir: Path = (
            Path(home_dir).expanduser().resolve()
            if home_dir is not None
            else Path.home().resolve()
        )
        self.python_exe: Path = Path(python_exe or sys.executable)
        self._popen_fn = popen_fn or subprocess.Popen
        self._run_fn = run_fn or subprocess.run
        self._http_get_fn = http_get_fn or self._defaultHttpGet
        self._pid_alive_fn = pid_alive_fn or self._defaultPidAlive
        self._kill_fn = kill_fn or os.kill
        self._which_fn = which_fn or shutil.which

    @staticmethod
    def _defaultHttpGet(url: str, timeout_sec: float = 1.5) -> Tuple[bool, int, str]:
        """Perform a simple stdlib HTTP GET returning (ok, status_code, body)."""
        try:
            with urllib.request.urlopen(url, timeout=timeout_sec) as resp:
                return True, int(resp.status), resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            return False, int(exc.code), ""
        except Exception:
            return False, 0, ""

    @staticmethod
    def _defaultPidAlive(pid: int) -> bool:
        """Return True when pid appears alive on the current OS."""
        if pid <= 0:
            return False
        try:
            os.kill(pid, 0)
            return True
        except PermissionError:
            return True
        except OSError:
            return False

    def serverScriptPath(self) -> Path:
        """Return canonical path to chatx/bin/chatx_server.py."""
        return self.paths.projects_root / "chatx" / "bin" / "chatx_server.py"

    def serviceArtifactPath(self) -> Path:
        """Return native user-scope auto-start service path for this OS."""
        if self.os_family == "darwin":
            return self.home_dir / "Library" / "LaunchAgents" / f"{self.LAUNCHD_LABEL}.plist"
        if self.os_family == "linux":
            return self.home_dir / ".config" / "systemd" / "user" / self.SYSTEMD_UNIT_NAME
        return (
            self.home_dir
            / "AppData"
            / "Roaming"
            / "Microsoft"
            / "Windows"
            / "Start Menu"
            / "Programs"
            / "Startup"
            / self.WINDOWS_STARTUP_NAME
        )

    def _readPid(self) -> Optional[int]:
        """Read integer PID from chatx/data/server/chelax_server.pid if valid."""
        pid_file = self.paths.pidFilePath()
        if not pid_file.is_file():
            return None
        try:
            val = int(pid_file.read_text(encoding="utf-8").strip())
            return val if val > 0 else None
        except (OSError, ValueError):
            return None

    def _resolvePythonwExe(self) -> str:
        """Return pythonw.exe sibling for headless Windows startup if present."""
        cand = self.python_exe.with_name("pythonw.exe")
        if cand.is_file():
            return str(cand)
        return self._which_fn("pythonw") or str(self.python_exe)

    def setup(self) -> Dict[str, Any]:
        """Initialize runtime directories and verify friend-install prerequisites."""
        self.paths.ensureDirs()
        manifest_path = self.paths.projects_root / "chatx" / "manifest.json"
        common_dir = self.paths.projects_root / "core"
        py_ok = sys.version_info >= (3, 10)
        return {
            "ok": py_ok and manifest_path.is_file(),
            "os_family": self.os_family,
            "projects_root": str(self.paths.projects_root),
            "server_data_dir": str(self.paths.serverDataDir()),
            "manifest_present": manifest_path.is_file(),
            "common_present": common_dir.is_dir(),
            "python_version": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
            "todo_installed": TodoPluginHook(self.paths).isAvailable(),
        }

    def start(self) -> Dict[str, Any]:
        """Spawn ChelaX server detached and record PID under chatx/data/server."""
        self.paths.ensureDirs()
        cur = self.status()
        if cur["running"]:
            return {"ok": True, "already_running": True, "pid": cur["pid"], "url": cur["url"]}

        cmd = [
            str(self.python_exe),
            str(self.serverScriptPath()),
            "--serve",
            "--host",
            self.host,
            "--port",
            str(self.port),
            "--projects-root",
            str(self.paths.projects_root),
        ]
        log_path = self.paths.logsDir() / "chelax_server.log"
        kwargs: Dict[str, Any] = {
            "cwd": str(self.paths.projects_root),
            "stdin": subprocess.DEVNULL,
        }
        if self.os_family == "win32":
            flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200) | getattr(
                subprocess, "DETACHED_PROCESS", self.WINDOWS_DETACHED_PROCESS
            )
            kwargs["creationflags"] = flags
        else:
            kwargs["start_new_session"] = True

        with log_path.open("a", encoding="utf-8") as log_fh:
            kwargs["stdout"] = log_fh
            kwargs["stderr"] = log_fh
            proc = self._popen_fn(cmd, **kwargs)
        pid = int(getattr(proc, "pid", 0))
        PortableStager(self.paths, backup=False).writeTextAtomic(
            self.paths.pidFilePath(), f"{pid}\n", create_backup=False
        )
        return {
            "ok": pid > 0,
            "already_running": False,
            "pid": pid,
            "log_path": str(log_path),
            "url": f"http://{self.host}:{self.port}",
        }

    def stop(self) -> Dict[str, Any]:
        """Stop running ChelaX server by PID and clean up PID file."""
        pid = self._readPid()
        pid_file = self.paths.pidFilePath()
        if pid is None:
            return {"ok": True, "stopped": False, "reason": "not_running"}
        stopped = False
        if self._pid_alive_fn(pid):
            if self.os_family == "win32":
                res = self._run_fn(
                    ["taskkill", "/F", "/T", "/PID", str(pid)],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    check=False,
                )
                stopped = getattr(res, "returncode", 1) == 0
            else:
                try:
                    self._kill_fn(pid, signal.SIGTERM)
                    stopped = True
                except OSError:
                    stopped = False
        if pid_file.is_file():
            pid_file.unlink()
        return {"ok": True, "stopped": stopped, "pid": pid}

    def status(self) -> Dict[str, Any]:
        """Probe PID liveness, HTTP /ping reachability, and service install state."""
        pid = self._readPid()
        pid_alive = bool(pid is not None and self._pid_alive_fn(pid))
        url = f"http://{self.host}:{self.port}"
        http_ok, http_code, body = self._http_get_fn(f"{url}/ping", 1.5)
        version = None
        if http_ok and body:
            try:
                version = json.loads(body).get("version")
            except ValueError:
                version = None
        artifact = self.serviceArtifactPath()
        return {
            "ok": True,
            "running": pid_alive or http_ok,
            "pid": pid,
            "pid_alive": pid_alive,
            "http_ok": http_ok,
            "http_status": http_code,
            "version": version,
            "url": url,
            "os_family": self.os_family,
            "service_installed": artifact.is_file(),
            "service_path": str(artifact),
        }

    def doctor(self) -> Dict[str, Any]:
        """Run cross-OS diagnostic checks for ChelaX server health and readiness."""
        manifest_path = self.paths.projects_root / "chatx" / "manifest.json"
        server_script = self.serverScriptPath()
        st = self.status()
        todo_desc = TodoPluginHook(self.paths).describe()
        checks = [
            {
                "name": "python_version",
                "ok": sys.version_info >= (3, 10),
                "detail": f"{sys.version_info.major}.{sys.version_info.minor}",
            },
            {
                "name": "gemx_manifest",
                "ok": manifest_path.is_file(),
                "detail": str(manifest_path),
            },
            {
                "name": "server_entrypoint",
                "ok": server_script.is_file(),
                "detail": str(server_script),
            },
            {
                "name": "common_sibling",
                "ok": (self.paths.projects_root / "core").is_dir(),
                "detail": str(self.paths.projects_root / "core"),
            },
            {
                "name": "node_optional",
                "ok": True,
                "detail": self._which_fn("node") or "not installed (optional)",
            },
            {
                "name": "todo_plugin_optional",
                "ok": True,
                "detail": "installed" if todo_desc["installed"] else "not installed (optional)",
            },
        ]
        all_ok = all(item["ok"] for item in checks)
        return {
            "ok": all_ok,
            "os_family": self.os_family,
            "status": st,
            "checks": checks,
        }

    def renderServiceArtifact(self) -> str:
        """Render native macOS launchd plist, Linux systemd unit, or Win batch."""
        script = str(self.serverScriptPath())
        root = str(self.paths.projects_root)
        log_out = str(self.paths.logsDir() / "chelax_server.log")
        if self.os_family == "darwin":
            plist_obj = {
                "Label": self.LAUNCHD_LABEL,
                "ProgramArguments": [
                    str(self.python_exe),
                    script,
                    "--serve",
                    "--host",
                    self.host,
                    "--port",
                    str(self.port),
                    "--projects-root",
                    root,
                ],
                "RunAtLoad": True,
                "KeepAlive": True,
                "WorkingDirectory": root,
                "StandardOutPath": log_out,
                "StandardErrorPath": log_out,
            }
            return plistlib.dumps(plist_obj).decode("utf-8")
        if self.os_family == "linux":
            return (
                "[Unit]\n"
                "Description=ChelaX Local HTTP Companion Server\n"
                "After=network.target\n\n"
                "[Service]\n"
                "Type=simple\n"
                f"WorkingDirectory={root}\n"
                f'ExecStart="{self.python_exe}" "{script}" --serve --host {self.host} '
                f'--port {self.port} --projects-root "{root}"\n'
                "Restart=on-failure\n"
                "RestartSec=3\n\n"
                "[Install]\n"
                "WantedBy=default.target\n"
            )
        pyw = self._resolvePythonwExe()
        return (
            "@echo off\r\n"
            f'start "" /B "{pyw}" "{script}" --serve --host {self.host} '
            f'--port {self.port} --projects-root "{root}"\r\n'
        )

    def installService(self, activate: bool = True) -> Dict[str, Any]:
        """Install user-scope OS auto-start service artifact and optionally activate."""
        self.paths.ensureDirs()
        artifact = self.serviceArtifactPath()
        rendered = self.renderServiceArtifact()
        artifact.parent.mkdir(parents=True, exist_ok=True)
        if self.os_family == "win32":
            artifact.write_bytes(rendered.encode("utf-8"))
        else:
            PortableStager(self.paths, backup=False).writeTextAtomic(
                artifact, rendered, create_backup=False
            )

        cmds_run: List[List[str]] = []
        if activate and self.os_family == "darwin":
            uid = os.getuid() if hasattr(os, "getuid") else 501
            cmd = ["launchctl", "bootstrap", f"gui/{uid}", str(artifact)]
            cmds_run.append(cmd)
            self._run_fn(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        elif activate and self.os_family == "linux":
            for cmd in (
                ["systemctl", "--user", "daemon-reload"],
                ["systemctl", "--user", "enable", "--now", self.SYSTEMD_UNIT_NAME],
            ):
                cmds_run.append(cmd)
                self._run_fn(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        return {
            "ok": True,
            "os_family": self.os_family,
            "service_path": str(artifact),
            "commands": cmds_run,
        }

    def uninstallService(self, deactivate: bool = True) -> Dict[str, Any]:
        """Deactivate and remove user-scope OS auto-start service artifact."""
        artifact = self.serviceArtifactPath()
        cmds_run: List[List[str]] = []
        if deactivate and self.os_family == "darwin":
            uid = os.getuid() if hasattr(os, "getuid") else 501
            cmd = ["launchctl", "bootout", f"gui/{uid}/{self.LAUNCHD_LABEL}"]
            cmds_run.append(cmd)
            self._run_fn(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        elif deactivate and self.os_family == "linux":
            for cmd in (
                ["systemctl", "--user", "disable", "--now", self.SYSTEMD_UNIT_NAME],
                ["systemctl", "--user", "daemon-reload"],
            ):
                cmds_run.append(cmd)
                self._run_fn(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        removed = False
        if artifact.is_file():
            artifact.unlink()
            removed = True
        return {
            "ok": True,
            "os_family": self.os_family,
            "service_path": str(artifact),
            "removed": removed,
            "commands": cmds_run,
        }
