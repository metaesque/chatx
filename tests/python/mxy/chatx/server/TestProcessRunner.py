"""Unit tests for mxy.chatx.server.ProcessRunner."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict, List

_GEMX_LIB = Path(__file__).resolve().parents[5] / "lib" / "python"
if _GEMX_LIB.is_dir() and str(_GEMX_LIB) not in sys.path:
    sys.path.insert(0, str(_GEMX_LIB))

from mxy.chatx import server  # ProcessRunner  # noqa: E402


class _FakeProc:
    """Minimal Popen double supporting normal completion and timeout kills."""

    def __init__(
        self,
        pid: int = 4321,
        returncode: int = 0,
        stdout: str = "ok\r\n",
        stderr: str = "",
        timeout_count: int = 0,
    ) -> None:
        self.pid = pid
        self.returncode = returncode
        self._stdout = stdout
        self._stderr = stderr
        self._timeout_count = timeout_count
        self.killed = False
        self.terminated = False

    def communicate(self, timeout: Any = None) -> Any:
        if self._timeout_count > 0:
            self._timeout_count -= 1
            raise subprocess.TimeoutExpired(cmd=["sleep"], timeout=timeout or 1.0)
        return self._stdout, self._stderr

    def kill(self) -> None:
        self.killed = True

    def terminate(self) -> None:
        self.terminated = True


class TestProcessRunner(unittest.TestCase):
    """Tests common sandbox delegation, OS group kwargs, and timeout tree kills."""

    def test_normalizeOs_families(self) -> None:
        """Maps darwin, linux, and Windows platform strings to canonical names."""
        self.assertEqual(server.ProcessRunner.normalizeOs("darwin"), "darwin")
        self.assertEqual(server.ProcessRunner.normalizeOs("win32"), "win32")
        self.assertEqual(server.ProcessRunner.normalizeOs("linux"), "linux")

    def test_popenGroupKwargs_os(self) -> None:
        """Selects start_new_session on POSIX and CREATE_NEW_PROCESS_GROUP on Win."""
        posix_kw = server.ProcessRunner(platform_name="darwin").popenGroupKwargs()
        self.assertEqual(posix_kw, {"start_new_session": True})
        win_kw = server.ProcessRunner(platform_name="win32").popenGroupKwargs()
        self.assertIn("creationflags", win_kw)

    def test_run_sandbox(self) -> None:
        """Delegates execution to mxy.core.sandbox.Interface when available."""
        calls: List[Dict[str, Any]] = []

        class _FakeSandbox:
            def run(self, argv: Any, cwd: Any = None, env: Any = None, timeout_sec: float = 5.0) -> Dict[str, Any]:
                calls.append({"argv": argv, "cwd": cwd, "timeout_sec": timeout_sec})
                return {
                    "exit_code": 0,
                    "stdout": "jailed\r\n",
                    "stderr": "",
                    "timed_out": False,
                    "sandbox_mode": "common_seatbelt",
                }

        runner = server.ProcessRunner(
            platform_name="darwin",
            sandbox_loader=lambda: _FakeSandbox(),
        )
        res = runner.run(["echo", "hi"], timeout_sec=12.0, use_sandbox=True)
        self.assertTrue(res["ok"])
        self.assertEqual(res["stdout"], "jailed\n")
        self.assertEqual(res["backend"], "common_seatbelt")
        self.assertEqual(calls[0]["argv"], ["echo", "hi"])
        self.assertEqual(calls[0]["timeout_sec"], 12.0)

    def test_run_timeoutPosix(self) -> None:
        """Escalates POSIX process-tree kill via killpg on subprocess timeout."""
        kill_calls: List[Any] = []
        fake_proc = _FakeProc(pid=9001, timeout_count=2, stdout="partial\r\n")
        runner = server.ProcessRunner(
            platform_name="linux",
            popen_fn=lambda cmd, **kw: fake_proc,
            killpg_fn=lambda pid, sig: kill_calls.append((pid, sig)),
            sandbox_loader=lambda: None,
        )
        res = runner.run(["sleep", "99"], timeout_sec=0.1)
        self.assertFalse(res["ok"])
        self.assertTrue(res["timed_out"])
        self.assertEqual(res["stdout"], "partial\n")
        self.assertEqual(len(kill_calls), 2)
        self.assertEqual(kill_calls[0][0], 9001)

    def test_run_timeoutWin32(self) -> None:
        """Invokes taskkill /F /T /PID on Windows subprocess timeout."""
        taskkill_cmds: List[List[str]] = []
        fake_proc = _FakeProc(pid=7777, timeout_count=1, stdout="win\r\n")

        def _fake_run(cmd: List[str], **_kw: Any) -> Any:
            taskkill_cmds.append(list(cmd))
            return subprocess.CompletedProcess(cmd, 0, "", "")

        runner = server.ProcessRunner(
            platform_name="win32",
            popen_fn=lambda cmd, **kw: fake_proc,
            run_fn=_fake_run,
            sandbox_loader=lambda: None,
        )
        res = runner.run(["ping", "-n", "99", "127.0.0.1"], timeout_sec=0.1)
        self.assertFalse(res["ok"])
        self.assertTrue(res["timed_out"])
        self.assertEqual(taskkill_cmds, [["taskkill", "/F", "/T", "/PID", "7777"]])

    def test_run_realPython(self) -> None:
        """Captures real UTF-8 LF stdout inside a temp directory without sandbox."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            runner = server.ProcessRunner(sandbox_loader=lambda: None)
            res = runner.run(
                [sys.executable, "-c", "print('hello_xplat')"],
                cwd=root,
                use_sandbox=False,
                timeout_sec=10.0,
            )
            self.assertTrue(res["ok"])
            self.assertEqual(res["exit_code"], 0)
            self.assertEqual(res["stdout"], "hello_xplat\n")

    def test_describeCapabilities_fields(self) -> None:
        """Reports OS family, common sandbox presence, and binary metadata."""
        runner = server.ProcessRunner(
            platform_name="darwin",
            which_fn=lambda name: f"/usr/local/bin/{name}",
            sandbox_loader=lambda: None,
        )
        caps = runner.describeCapabilities()
        self.assertEqual(caps["os_family"], "darwin")
        self.assertFalse(caps["common_sandbox_available"])
        self.assertEqual(caps["node_bin"], "/usr/local/bin/node")


if __name__ == "__main__":
    unittest.main()
