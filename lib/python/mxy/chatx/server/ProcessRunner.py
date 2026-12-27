"""Cross-OS subprocess runner with common sandbox delegation and tree kills."""

import importlib
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple


class ProcessRunner:
    """Runs commands via mxy.core.sandbox when present, else portable fallback."""

    DEFAULT_TIMEOUT_SEC = 60.0
    DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024
    WINDOWS_CREATE_NEW_PROCESS_GROUP = 0x00000200

    def __init__(
        self,
        platform_name: Optional[str] = None,
        popen_fn: Optional[Callable[..., Any]] = None,
        run_fn: Optional[Callable[..., Any]] = None,
        killpg_fn: Optional[Callable[[int, int], None]] = None,
        which_fn: Optional[Callable[[str], Optional[str]]] = None,
        sandbox_loader: Optional[Callable[[], Optional[Any]]] = None,
        clock_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        """Bind host OS family and injectable subprocess and sandbox seams."""
        self.os_family: str = self.normalizeOs(platform_name or sys.platform)
        self._popen_fn = popen_fn or subprocess.Popen
        self._run_fn = run_fn or subprocess.run
        self._killpg_fn = killpg_fn
        self._which_fn = which_fn or shutil.which
        self._sandbox_loader = sandbox_loader
        self._clock_fn = clock_fn

    @classmethod
    def normalizeOs(cls, raw_platform: Optional[str] = None) -> str:
        """Normalize sys.platform or OS label into darwin, linux, or win32."""
        val = str(raw_platform or sys.platform).strip().lower()
        if val.startswith("darwin") or val in ("mac", "macos"):
            return "darwin"
        if val.startswith("win") or val in ("cygwin", "msys"):
            return "win32"
        return "linux"

    def loadCommonSandbox(self) -> Optional[Any]:
        """Dynamically load mxy.core.sandbox.Interface.forCurrentOs() if present."""
        if self._sandbox_loader is not None:
            return self._sandbox_loader()
        try:
            mod = importlib.import_module("mxy.core.sandbox.Interface")
        except Exception:
            return None
        iface_cls = getattr(mod, "Interface", mod)
        factory = getattr(iface_cls, "forCurrentOs", None)
        if not callable(factory):
            return None
        try:
            return factory()
        except Exception:
            return None

    def popenGroupKwargs(self) -> Dict[str, Any]:
        """Return Popen kwargs placing child processes in a killable tree."""
        if self.os_family == "win32":
            flag = getattr(
                subprocess,
                "CREATE_NEW_PROCESS_GROUP",
                self.WINDOWS_CREATE_NEW_PROCESS_GROUP,
            )
            return {"creationflags": flag}
        return {"start_new_session": True}

    def terminateTree(self, proc: Any, force: bool = False) -> Dict[str, Any]:
        """Terminate a spawned child process tree safely on POSIX or Windows."""
        pid = getattr(proc, "pid", None)
        if not isinstance(pid, int) or pid <= 0:
            return {"ok": False, "method": "none", "pid": pid}
        if self.os_family == "win32":
            cmd = ["taskkill", "/F", "/T", "/PID", str(pid)]
            try:
                res = self._run_fn(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    check=False,
                )
                return {
                    "ok": getattr(res, "returncode", 1) == 0,
                    "method": "taskkill",
                    "pid": pid,
                }
            except OSError:
                if hasattr(proc, "kill"):
                    proc.kill()
                return {"ok": True, "method": "proc_kill", "pid": pid}

        killpg = self._killpg_fn or getattr(os, "killpg", None)
        sig = (
            getattr(signal, "SIGKILL", signal.SIGTERM)
            if force
            else signal.SIGTERM
        )
        if callable(killpg):
            try:
                killpg(pid, sig)
                return {"ok": True, "method": "killpg", "pid": pid, "signal": int(sig)}
            except ProcessLookupError:
                return {"ok": True, "method": "already_exited", "pid": pid}
            except OSError:
                pass
        if force and hasattr(proc, "kill"):
            proc.kill()
            return {"ok": True, "method": "proc_kill", "pid": pid}
        if hasattr(proc, "terminate"):
            proc.terminate()
            return {"ok": True, "method": "proc_terminate", "pid": pid}
        return {"ok": False, "method": "none", "pid": pid}

    @staticmethod
    def _normalizeOutput(raw: Any, max_bytes: int) -> Tuple[str, bool]:
        """Decode optional bytes/str to LF UTF-8 text bounded by max_bytes."""
        if raw is None:
            return "", False
        text = raw.decode("utf-8", errors="replace") if isinstance(raw, bytes) else str(raw)
        norm = text.replace("\r\n", "\n").replace("\r", "\n")
        encoded = norm.encode("utf-8")
        if max_bytes > 0 and len(encoded) > max_bytes:
            clipped = encoded[:max_bytes].decode("utf-8", errors="ignore")
            return clipped, True
        return norm, False

    def _runViaCommonSandbox(
        self,
        sandbox: Any,
        argv: List[str],
        cwd: Optional[Path],
        env: Optional[Dict[str, str]],
        timeout_sec: float,
        max_output_bytes: int,
        t0: float,
    ) -> Optional[Dict[str, Any]]:
        """Invoke common sandbox Interface.run and normalize its return structure."""
        run_method = getattr(sandbox, "run", None)
        if not callable(run_method):
            return None
        try:
            raw_res = run_method(
                argv, cwd=cwd, env=env, timeout_sec=timeout_sec
            )
        except TypeError:
            raw_res = run_method(argv, cwd=cwd, env=env, timeout=timeout_sec)

        if isinstance(raw_res, Mapping):
            exit_code = int(raw_res.get("exit_code", raw_res.get("returncode", 1)))
            timed_out = bool(raw_res.get("timed_out", False))
            raw_out = raw_res.get("stdout", "")
            raw_err = raw_res.get("stderr", "")
            backend = str(raw_res.get("backend") or raw_res.get("sandbox_mode") or "common_sandbox")
        else:
            exit_code = int(getattr(raw_res, "exit_code", getattr(raw_res, "returncode", 1)))
            timed_out = bool(getattr(raw_res, "timed_out", False))
            raw_out = getattr(raw_res, "stdout", "")
            raw_err = getattr(raw_res, "stderr", "")
            backend = str(getattr(raw_res, "backend", getattr(raw_res, "sandbox_mode", "common_sandbox")))

        out_s, trunc_o = self._normalizeOutput(raw_out, max_output_bytes)
        err_s, trunc_e = self._normalizeOutput(raw_err, max_output_bytes)
        dur_ms = max(0, int((self._clock_fn() - t0) * 1000))
        return {
            "ok": exit_code == 0 and not timed_out,
            "exit_code": exit_code,
            "stdout": out_s,
            "stderr": err_s,
            "timed_out": timed_out,
            "truncated": trunc_o or trunc_e,
            "backend": backend,
            "os_family": self.os_family,
            "duration_ms": dur_ms,
        }

    def run(
        self,
        argv: Sequence[str],
        cwd: Optional[Path | str] = None,
        env: Optional[Mapping[str, str]] = None,
        timeout_sec: float = DEFAULT_TIMEOUT_SEC,
        use_sandbox: bool = True,
        max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES,
    ) -> Dict[str, Any]:
        """Run argv via common sandbox or cross-OS tree-kill subprocess fallback."""
        cmd = [str(part) for part in argv]
        if not cmd:
            return {
                "ok": False,
                "exit_code": 2,
                "stdout": "",
                "stderr": "Command argv must be non-empty.",
                "timed_out": False,
                "truncated": False,
                "backend": "none",
                "os_family": self.os_family,
                "duration_ms": 0,
            }

        eff_cwd = Path(cwd).expanduser().resolve() if cwd is not None else None
        eff_env = dict(env) if env is not None else None
        t0 = self._clock_fn()

        if use_sandbox:
            sandbox = self.loadCommonSandbox()
            if sandbox is not None:
                delegated = self._runViaCommonSandbox(
                    sandbox, cmd, eff_cwd, eff_env, timeout_sec, max_output_bytes, t0
                )
                if delegated is not None:
                    return delegated

        kwargs: Dict[str, Any] = {
            "cwd": str(eff_cwd) if eff_cwd is not None else None,
            "env": eff_env,
            "stdin": subprocess.DEVNULL,
            "stdout": subprocess.PIPE,
            "stderr": subprocess.PIPE,
            "text": True,
            "encoding": "utf-8",
            "errors": "replace",
        }
        kwargs.update(self.popenGroupKwargs())
        try:
            proc = self._popen_fn(cmd, **kwargs)
        except OSError as exc:
            dur_ms = max(0, int((self._clock_fn() - t0) * 1000))
            return {
                "ok": False,
                "exit_code": 127,
                "stdout": "",
                "stderr": str(exc),
                "timed_out": False,
                "truncated": False,
                "backend": f"subprocess_{self.os_family}",
                "os_family": self.os_family,
                "duration_ms": dur_ms,
            }

        timed_out = False
        try:
            raw_out, raw_err = proc.communicate(timeout=timeout_sec)
        except subprocess.TimeoutExpired:
            timed_out = True
            self.terminateTree(proc, force=False)
            try:
                raw_out, raw_err = proc.communicate(timeout=1.0)
            except subprocess.TimeoutExpired:
                self.terminateTree(proc, force=True)
                raw_out, raw_err = proc.communicate()

        exit_code = -1 if timed_out else int(getattr(proc, "returncode", 1))
        out_s, trunc_o = self._normalizeOutput(raw_out, max_output_bytes)
        err_s, trunc_e = self._normalizeOutput(raw_err, max_output_bytes)
        dur_ms = max(0, int((self._clock_fn() - t0) * 1000))
        return {
            "ok": exit_code == 0 and not timed_out,
            "exit_code": exit_code,
            "stdout": out_s,
            "stderr": err_s,
            "timed_out": timed_out,
            "truncated": trunc_o or trunc_e,
            "backend": f"subprocess_{self.os_family}",
            "os_family": self.os_family,
            "duration_ms": dur_ms,
        }

    def describeCapabilities(self) -> Dict[str, Any]:
        """Return JSON-serializable host OS and sandbox delegation metadata."""
        sandbox = self.loadCommonSandbox()
        return {
            "os_family": self.os_family,
            "common_sandbox_available": sandbox is not None,
            "fallback_backend": f"subprocess_{self.os_family}",
            "python_exe": sys.executable,
            "node_bin": self._which_fn("node"),
        }
