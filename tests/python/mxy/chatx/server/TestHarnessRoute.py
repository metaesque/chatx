"""Unit tests for mxy.chatx.server.HarnessRoute."""

from pathlib import Path
import sys
import tempfile
import unittest
from typing import Any, Dict, Mapping

_CHATX_LIB = Path(__file__).resolve().parents[5] / "lib" / "python"
_CORE_LIB = Path(__file__).resolve().parents[6] / "core" / "lib" / "python"
for _lib in (_CHATX_LIB, _CORE_LIB):
    if _lib.is_dir() and str(_lib) not in sys.path:
        sys.path.insert(0, str(_lib))

from mxy.chatx import server  # HarnessRoute, WorkspacePaths  # noqa: E402


class _FakeHarnessRunner:
    """Offline HarnessRunner double for HarnessRoute collaborator tests."""

    def __init__(self, fail_value_error: bool = False) -> None:
        self.fail_value_error = fail_value_error
        self.last_request: Dict[str, Any] = {}

    def doctor(self) -> Dict[str, Any]:
        return {
            "ok": True,
            "ready_count": 2,
            "total_count": 5,
            "ready_providers": ["agy", "local_farm"],
            "providers": [
                {"id": "agy", "ready": True, "available_transports": ["acp", "print"]},
                {"id": "local_farm", "ready": True, "available_transports": ["openai_http"]},
            ],
            "farm": {"endpoint": "http://100.64.0.5:4000/v1", "has_api_key": True},
        }

    def runTask(self, request: Mapping[str, Any]) -> Dict[str, Any]:
        if self.fail_value_error:
            raise ValueError("Harness request requires a non-empty prompt.")
        self.last_request = dict(request)
        return {
            "ok": True,
            "provider": str(request.get("provider") or "agy"),
            "transport": str(request.get("transport") or "print"),
            "output": "route-ok",
            "exit_code": 0,
        }


class TestHarnessRoute(unittest.TestCase):
    """Verify host-only header guards, GET discovery, and POST dispatch."""

    def test_checkHostOnly_host(self) -> None:
        """Accept local host CLI/daemon requests with no browser headers."""
        ok, code, err = server.HarnessRoute.checkHostOnly(
            {"Host": "127.0.0.1:8766", "Content-Type": "application/json"}
        )
        self.assertTrue(ok)
        self.assertEqual(code, 200)
        self.assertEqual(err, "")

    def test_checkHostOnly_browser(self) -> None:
        """Fail closed with HTTP 403 on Origin, Sec-Fetch-Site, or Sec-Fetch-Mode."""
        for bad_hdrs in (
            {"Origin": "https://gemini.google.com"},
            {"origin": "chrome-extension://abcdef"},
            {"Sec-Fetch-Site": "same-origin"},
            {"Sec-Fetch-Mode": "cors"},
        ):
            ok, code, err = server.HarnessRoute.checkHostOnly(bad_hdrs)
            self.assertFalse(ok)
            self.assertEqual(code, 403)
            self.assertTrue("host-only" in err)

    def test_handleGet_ready(self) -> None:
        """Return HTTP 200 readiness payload with provider and farm metadata."""
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            st, pay = server.HarnessRoute.handleGet(
                wp, qs={"view": ["list"]}, runner=_FakeHarnessRunner()
            )
            self.assertEqual(st, 200)
            self.assertTrue(pay["ok"])
            self.assertTrue(pay["ready"])
            self.assertTrue(pay["host_only_post"])
            self.assertEqual(pay["ready_providers"], ["agy", "local_farm"])
            self.assertEqual(pay["view"], "list")

    def test_handlePost_dispatch(self) -> None:
        """Dispatch valid host POST /harness request to the injected runner."""
        fake = _FakeHarnessRunner()
        with tempfile.TemporaryDirectory() as td:
            wp = server.WorkspacePaths(projects_root=Path(td).resolve())
            st, pay = server.HarnessRoute.handlePost(
                wp,
                {"Host": "127.0.0.1:8766"},
                {"provider": "agy", "transport": "print", "prompt": "Ping"},
                runner=fake,
            )
            self.assertEqual(st, 200)
            self.assertTrue(pay["ok"])
            self.assertEqual(pay["output"], "route-ok")
            self.assertEqual(fake.last_request["prompt"], "Ping")

    def test_handlePost_forbidden(self) -> None:
        """Reject browser-origin POST /harness before invoking the runner."""
        fake = _FakeHarnessRunner()
        with tempfile.TemporaryDirectory() as td:
            wp = server.WorkspacePaths(projects_root=Path(td).resolve())
            st, pay = server.HarnessRoute.handlePost(
                wp,
                {"Origin": "https://gemini.google.com", "Sec-Fetch-Site": "cross-site"},
                {"provider": "agy", "prompt": "Blocked"},
                runner=fake,
            )
            self.assertEqual(st, 403)
            self.assertFalse(pay["ok"])
            self.assertEqual(fake.last_request, {})

    def test_handlePost_invalid(self) -> None:
        """Return HTTP 400 when runner rejects invalid task parameters."""
        fake = _FakeHarnessRunner(fail_value_error=True)
        with tempfile.TemporaryDirectory() as td:
            wp = server.WorkspacePaths(projects_root=Path(td).resolve())
            st, pay = server.HarnessRoute.handlePost(
                wp, {"Host": "127.0.0.1:8766"}, {"provider": "agy"}, runner=fake
            )
            self.assertEqual(st, 400)
            self.assertFalse(pay["ok"])
            self.assertTrue("prompt" in pay["error"])

    def test_buildDefaultRunner_env(self) -> None:
        """Resolve farm endpoint from env without leaking secret key in doctor."""
        with tempfile.TemporaryDirectory() as td:
            wp = server.WorkspacePaths(projects_root=Path(td).resolve())
            runner = server.HarnessRoute.buildDefaultRunner(
                wp,
                environ={"MESH_BIND_IP": "100.64.0.9", "ACTIVE_PROXY_KEY": "sk-top"},
                which_fn=lambda _n: None,
            )
            doc = runner.doctor()
            self.assertEqual(doc["farm"]["endpoint"], "http://100.64.0.9:4000/v1")
            self.assertTrue(doc["farm"]["has_api_key"])


if __name__ == "__main__":
    unittest.main()
