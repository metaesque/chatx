"""Unit tests for mxy.chatx.server.ServiceLifecycle."""

import plistlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, List

_GEMX_LIB = Path(__file__).resolve().parents[5] / "lib" / "python"
if _GEMX_LIB.is_dir() and str(_GEMX_LIB) not in sys.path:
    sys.path.insert(0, str(_GEMX_LIB))

from mxy.chatx import server  # ServiceLifecycle, WorkspacePaths  # noqa: E402


class TestServiceLifecycle(unittest.TestCase):
    """Tests cross-OS setup, start/stop/status, doctor, and service install."""

    def test_setup_doctor(self) -> None:
        """Initializes chatx/data/server and reports setup and doctor status."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "chatx" / "bin").mkdir(parents=True)
            (root / "chatx" / "manifest.json").write_text("{}", encoding="utf-8")
            (root / "chatx" / "bin" / "chatx_server.py").write_text("#!/usr/bin/env python3\n", encoding="utf-8")
            (root / "core").mkdir(parents=True)
            wp = server.WorkspacePaths(projects_root=root)
            svc = server.ServiceLifecycle(
                wp,
                platform_name="darwin",
                home_dir=root / "home",
                http_get_fn=lambda url, t: (False, 0, ""),
                which_fn=lambda name: None,
            )
            setup_res = svc.setup()
            self.assertTrue(setup_res["ok"])
            self.assertTrue(wp.serverDataDir().is_dir())
            doc_res = svc.doctor()
            self.assertTrue(doc_res["ok"])
            self.assertFalse(doc_res["status"]["running"])

    def test_start_stop_status(self) -> None:
        """Spawns server, persists PID, checks status, and stops cleanly."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            alive = {"pid": 0}
            killed: List[Any] = []

            class _FakeProc:
                pid = 54321

            def _fake_popen(cmd: List[str], **kw: Any) -> _FakeProc:
                alive["pid"] = 54321
                return _FakeProc()

            def _fake_kill(pid: int, sig: int) -> None:
                killed.append((pid, sig))
                alive["pid"] = 0

            svc = server.ServiceLifecycle(
                wp,
                platform_name="linux",
                home_dir=root / "home",
                popen_fn=_fake_popen,
                http_get_fn=lambda url, t: (alive["pid"] > 0, 200 if alive["pid"] else 0, '{"version":"1.13.49"}'),
                pid_alive_fn=lambda p: p == alive["pid"],
                kill_fn=_fake_kill,
            )
            st_start = svc.start()
            self.assertTrue(st_start["ok"])
            self.assertEqual(st_start["pid"], 54321)
            self.assertTrue(wp.pidFilePath().is_file())

            st_stat = svc.status()
            self.assertTrue(st_stat["running"])
            self.assertEqual(st_stat["version"], "1.13.49")

            st_stop = svc.stop()
            self.assertTrue(st_stop["stopped"])
            self.assertEqual(killed[0][0], 54321)
            self.assertFalse(wp.pidFilePath().is_file())

    def test_installService_darwin(self) -> None:
        """Writes valid launchd plist and invokes launchctl bootstrap/bootout."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            cmds: List[List[str]] = []

            def _fake_run(cmd: List[str], **kw: Any) -> Any:
                cmds.append(list(cmd))
                return subprocess.CompletedProcess(cmd, 0, "", "")

            svc = server.ServiceLifecycle(
                wp, platform_name="darwin", home_dir=root / "home", run_fn=_fake_run
            )
            inst = svc.installService(activate=True)
            plist_path = Path(inst["service_path"])
            self.assertTrue(plist_path.is_file())
            parsed = plistlib.loads(plist_path.read_bytes())
            self.assertEqual(parsed["Label"], server.ServiceLifecycle.LAUNCHD_LABEL)
            self.assertEqual(cmds[0][0], "launchctl")

            uninst = svc.uninstallService(deactivate=True)
            self.assertTrue(uninst["removed"])
            self.assertFalse(plist_path.is_file())

    def test_installService_linuxWin(self) -> None:
        """Writes systemd user unit on Linux and Startup .bat script on Windows."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            noop_run = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, "", "")

            linux_svc = server.ServiceLifecycle(
                wp, platform_name="linux", home_dir=root / "home_lin", run_fn=noop_run
            )
            lin_res = linux_svc.installService(activate=True)
            lin_text = Path(lin_res["service_path"]).read_text(encoding="utf-8")
            self.assertTrue("[Service]" in lin_text)
            self.assertTrue("ExecStart=" in lin_text)
            self.assertTrue(linux_svc.uninstallService(deactivate=True)["removed"])

            win_svc = server.ServiceLifecycle(
                wp,
                platform_name="win32",
                home_dir=root / "home_win",
                run_fn=noop_run,
                which_fn=lambda n: "C:\\Python312\\pythonw.exe" if n == "pythonw" else None,
            )
            win_res = win_svc.installService(activate=True)
            win_bytes = Path(win_res["service_path"]).read_bytes()
            self.assertTrue(b"pythonw.exe" in win_bytes)
            self.assertTrue(b"\r\n" in win_bytes)
            self.assertTrue(win_svc.uninstallService(deactivate=True)["removed"])


if __name__ == "__main__":
    unittest.main()
