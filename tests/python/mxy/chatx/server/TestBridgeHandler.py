"""Unit tests for mxy.chatx.server.BridgeHandler."""

import json
import sys
import tempfile
import threading
import types
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

_GEMX_LIB = Path(__file__).resolve().parents[5] / "lib" / "python"
if _GEMX_LIB.is_dir() and str(_GEMX_LIB) not in sys.path:
    sys.path.insert(0, str(_GEMX_LIB))

from mxy.chatx import server  # BridgeHandler, ProcessRunner, TodoPluginHook, WorkspacePaths  # noqa: E402


class TestBridgeHandler(unittest.TestCase):
    """Tests localhost HTTP routes, CORS/header auth, raw streaming, and hooks."""

    def _httpReq(
        self,
        url: str,
        method: str = "GET",
        body: Optional[Dict[str, Any]] = None,
        headers: Optional[Dict[str, str]] = None,
    ) -> Tuple[int, Dict[str, Any], Dict[str, str]]:
        """Send an HTTP JSON request and return (status, parsed_json, headers)."""
        hdrs = dict(headers or {})
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5.0) as resp:
                raw = resp.read().decode("utf-8")
                return int(resp.status), json.loads(raw), dict(resp.headers.items())
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            return int(exc.code), json.loads(raw), dict(exc.headers.items())

    def _httpRaw(
        self,
        url: str,
        headers: Optional[Dict[str, str]] = None,
    ) -> Tuple[int, bytes, Dict[str, str]]:
        """Send an HTTP GET request and return (status, raw_bytes, headers)."""
        req = urllib.request.Request(url, headers=dict(headers or {}), method="GET")
        try:
            with urllib.request.urlopen(req, timeout=5.0) as resp:
                return int(resp.status), resp.read(), dict(resp.headers.items())
        except urllib.error.HTTPError as exc:
            return int(exc.code), exc.read(), dict(exc.headers.items())

    def test_checkRequestAuth_cors(self) -> None:
        """Accepts Gemini/extension Origins and X-Chelax-Client, rejects others."""
        ok, code, origin, _err = server.BridgeHandler.checkRequestAuth(
            {"Origin": "https://gemini.google.com", "X-Chelax-Client": "gemx-hud"},
            require_client=True,
        )
        self.assertTrue(ok)
        self.assertEqual(code, 200)
        self.assertEqual(origin, "https://gemini.google.com")

        bad_o, code_o, _o, _e = server.BridgeHandler.checkRequestAuth(
            {"Origin": "https://evil.example"}, require_client=False
        )
        self.assertFalse(bad_o)
        self.assertEqual(code_o, 403)

        bad_c, code_c, _o2, _e2 = server.BridgeHandler.checkRequestAuth(
            {"Origin": "https://gemini.google.com"}, require_client=True
        )
        self.assertFalse(bad_c)
        self.assertEqual(code_c, 403)

    def test_do_GET_status(self) -> None:
        """Serves /ping, /status, /capabilities, and /workspace-files over HTTP."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "chatx").mkdir(parents=True)
            (root / "chatx" / "hello.txt").write_text("hi\n", encoding="utf-8")
            wp = server.WorkspacePaths(projects_root=root)
            srv = server.BridgeHandler.createServer(wp, host="127.0.0.1", port=0)
            port = srv.server_address[1]
            thread = threading.Thread(target=srv.serve_forever, daemon=True)
            thread.start()
            try:
                base = f"http://127.0.0.1:{port}"
                st_p, pay_p, hdrs_p = self._httpReq(
                    f"{base}/ping", headers={"Origin": "https://gemini.google.com"}
                )
                self.assertEqual(st_p, 200)
                self.assertTrue(pay_p["ok"])
                self.assertEqual(hdrs_p.get("Access-Control-Allow-Origin"), "https://gemini.google.com")

                st_s, pay_s, _ = self._httpReq(f"{base}/status")
                self.assertEqual(st_s, 200)
                self.assertEqual(pay_s["service"], "chelax-server")
                self.assertEqual(pay_s["projects_root"], str(root))

                st_c, pay_c, _ = self._httpReq(f"{base}/capabilities")
                self.assertEqual(st_c, 200)
                self.assertIn("process_runner", pay_c)

                st_w, pay_w, _ = self._httpReq(f"{base}/workspace-files")
                self.assertEqual(st_w, 200)
                rels = [f["rel_path"] for f in pay_w["files"]]
                self.assertIn("chatx/hello.txt", rels)
            finally:
                srv.shutdown()
                srv.server_close()

    def test_executeRawFile_binary(self) -> None:
        """Streams binary /raw-file bytes, ?meta=1 JSON, and blocks unsafe paths."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            media_dir = root / "hcip" / "data"
            media_dir.mkdir(parents=True)
            payload = b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00"
            clip = media_dir / "meeting.m4a"
            clip.write_bytes(payload)
            wp = server.WorkspacePaths(projects_root=root)

            st_b, raw_b, hdrs = server.BridgeHandler.executeRawFile(wp, "hcip/data/meeting.m4a")
            self.assertEqual(st_b, 200)
            self.assertEqual(raw_b, payload)
            self.assertEqual(hdrs["Content-Type"], "audio/mp4")
            self.assertEqual(hdrs["X-Content-Type-Options"], "nosniff")

            st_m, meta, _ = server.BridgeHandler.executeRawFile(
                wp, "hcip/data/meeting.m4a", meta_only=True
            )
            self.assertEqual(st_m, 200)
            self.assertTrue(meta["ok"])
            self.assertEqual(meta["mime_type"], "audio/mp4")
            self.assertEqual(meta["size_bytes"], len(payload))
            self.assertTrue(meta["is_binary"])
            self.assertEqual(meta["local_path"], str(clip))

            st_sec, _, _ = server.BridgeHandler.executeRawFile(wp, "tasks/data/.exec_auth_token")
            self.assertEqual(st_sec, 403)
            st_esc, _, _ = server.BridgeHandler.executeRawFile(wp, "../outside.m4a")
            self.assertEqual(st_esc, 400)
            st_404, _, _ = server.BridgeHandler.executeRawFile(wp, "hcip/data/missing.m4a")
            self.assertEqual(st_404, 404)

    def test_do_GET_rawAndHook(self) -> None:
        """Serves HTTP GET /raw-file binary/?meta=1 and delegates extended GET routes."""
        class _FakeTodoPaths:
            def __init__(self, projects_root: Path, domain_project: str, scope_id: Any = None) -> None:
                self.projects_root = projects_root

        class _FakeHandler:
            BRIDGE_VERSION = "1.13.49"

            @classmethod
            def execute_presets_request(cls, paths: Any, qs: Dict[str, Any]) -> Tuple[int, Dict[str, Any]]:
                return 200, {"ok": True, "presets": ["quick"], "slot": qs.get("slot", "")}

        mods = {
            "mxy.tasks.HodoBridgeHandler": types.SimpleNamespace(HodoBridgeHandler=_FakeHandler),
            "mxy.tasks.WorkspacePaths": types.SimpleNamespace(WorkspacePaths=_FakeTodoPaths),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "audio").mkdir(parents=True)
            clip_bytes = b"RIFF1234WAVE"
            (root / "audio" / "sample.wav").write_bytes(clip_bytes)
            wp = server.WorkspacePaths(projects_root=root)
            hook = server.TodoPluginHook(wp, module_loader=lambda n: mods[n])
            srv = server.BridgeHandler.createServer(wp, host="127.0.0.1", port=0, todo_hook=hook)
            port = srv.server_address[1]
            thread = threading.Thread(target=srv.serve_forever, daemon=True)
            thread.start()
            try:
                base = f"http://127.0.0.1:{port}"
                st_r, body_r, hdrs_r = self._httpRaw(
                    f"{base}/raw-file?rel_path=audio/sample.wav",
                    headers={"Origin": "https://gemini.google.com"},
                )
                self.assertEqual(st_r, 200)
                self.assertEqual(body_r, clip_bytes)
                self.assertEqual(hdrs_r.get("Content-Type"), "audio/wav")
                self.assertEqual(hdrs_r.get("X-Content-Type-Options"), "nosniff")
                self.assertEqual(hdrs_r.get("Access-Control-Allow-Origin"), "https://gemini.google.com")

                st_m, pay_m, _ = self._httpReq(f"{base}/raw-file?rel_path=audio/sample.wav&meta=1")
                self.assertEqual(st_m, 200)
                self.assertEqual(pay_m["size_bytes"], len(clip_bytes))

                st_g, pay_g, _ = self._httpReq(f"{base}/presets?slot=u0")
                self.assertEqual(st_g, 200)
                self.assertEqual(pay_g["presets"], ["quick"])
                self.assertEqual(pay_g["slot"], "u0")
            finally:
                srv.shutdown()
                srv.server_close()

    def test_executeIngest_standalone(self) -> None:
        """Writes [FILE], PART=k/N, and [PATCH] cleanly without todo installed."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            stager = server.PortableStager(wp)
            hook = server.TodoPluginHook(wp)
            raw = (
                "`````text\n"
                "[FILE:chatx/note.txt]\nhello\r\nworld\n[/FILE:chatx/note.txt]\n"
                "[FILE:chatx/chunk.txt PART=1/2]\nA\n[/FILE:chatx/chunk.txt]\n"
                "[FILE:chatx/chunk.txt PART=2/2]\nB\n[/FILE:chatx/chunk.txt]\n"
                "[TODO]\n- optional item\n[/TODO]\n"
                "`````\n"
            )
            st, pay = server.BridgeHandler.executeIngest(wp, stager, hook, {"raw_text": raw})
            self.assertEqual(st, 200)
            self.assertEqual(pay["written_files"], ["chatx/note.txt", "chatx/chunk.txt"])
            self.assertEqual((root / "chatx" / "note.txt").read_bytes(), b"hello\nworld\n")
            self.assertEqual((root / "chatx" / "chunk.txt").read_bytes(), b"A\nB\n")
            self.assertTrue(pay["todo_plugin"]["skipped"])

            patch_raw = '[PATCH:chatx/note.txt]\n{"old": "world", "new": "chelax"}\n[/PATCH:chatx/note.txt]\n'
            st2, _pay2 = server.BridgeHandler.executeIngest(wp, stager, hook, {"raw_text": patch_raw})
            self.assertEqual(st2, 200)
            self.assertEqual((root / "chatx" / "note.txt").read_bytes(), b"hello\nchelax\n")

    def test_executeIngest_receipts(self) -> None:
        """Emits 4-bucket receipts, no-op classification, and INGEST_* logs."""
        import contextlib
        import io

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            stager = server.PortableStager(wp)
            hook = server.TodoPluginHook(wp)
            raw = "[FILE:chatx/alpha.txt]\nline1\nline2\n[/FILE:chatx/alpha.txt]\n"
            buf1 = io.StringIO()
            with contextlib.redirect_stdout(buf1):
                st1, pay1 = server.BridgeHandler.executeIngest(
                    wp, stager, hook, {"raw_text": raw, "chat_scope": "/app/chat123456", "turn_number": 4}
                )
            self.assertEqual(st1, 200)
            self.assertEqual(pay1["direct_files_written"], ["chatx/alpha.txt"])
            self.assertEqual(pay1["noop_identical_files"], [])
            self.assertEqual(pay1["total_mutations"], 1)
            out1 = buf1.getvalue()
            self.assertTrue("INGEST_START" in out1 and "INGEST_OP op=FILE rel_path=chatx/alpha.txt" in out1)
            self.assertTrue("INGEST_COMMIT" in out1)

            buf2 = io.StringIO()
            with contextlib.redirect_stdout(buf2):
                st2, pay2 = server.BridgeHandler.executeIngest(wp, stager, hook, {"raw_text": raw})
            self.assertEqual(st2, 200)
            self.assertEqual(pay2["direct_files_written"], [])
            self.assertEqual(pay2["noop_identical_files"], ["chatx/alpha.txt"])
            self.assertEqual(pay2["total_mutations"], 0)

    def test_executePack_readFiles(self) -> None:
        """Reads and packs workspace files while blocking .exec_auth_token."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "chatx").mkdir(parents=True)
            (root / "chatx" / "a.txt").write_text("alpha\r\n", encoding="utf-8")
            wp = server.WorkspacePaths(projects_root=root)

            st_r, pay_r = server.BridgeHandler.executeReadFiles(wp, {"rel_path": "chatx/a.txt"})
            self.assertEqual(st_r, 200)
            self.assertEqual(pay_r["content"], "alpha\n")

            st_f, _ = server.BridgeHandler.executeReadFiles(wp, {"rel_path": "tasks/data/.exec_auth_token"})
            self.assertEqual(st_f, 403)

            st_p, pay_p = server.BridgeHandler.executePack(wp, {"files": ["chatx/a.txt"], "pack_name": "demo.txt"})
            self.assertEqual(st_p, 200)
            self.assertEqual(pay_p["file_specs"][0]["name"], "demo.txt")
            self.assertTrue("FILE: chatx/a.txt" in pay_p["file_specs"][0]["content"])

    def test_executeProbe_guard(self) -> None:
        """Executes allowlisted probe commands and blocks shell metacharacters."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            runner = server.ProcessRunner(sandbox_loader=lambda: None)

            st_bad, _ = server.BridgeHandler.executeProbe(wp, runner, {"commands": ["echo hi | cat"]})
            self.assertEqual(st_bad, 403)

            st_ok, pay_ok = server.BridgeHandler.executeProbe(
                wp, runner, {"raw_text": "cmd: echo probe_ok\n", "use_sandbox": False}
            )
            self.assertEqual(st_ok, 200)
            self.assertTrue(pay_ok["ok"])
            self.assertEqual(pay_ok["results"][0]["stdout"].strip(), "probe_ok")

    def test_do_POST_todoHook(self) -> None:
        """Delegates extended POST route to TodoPluginHook when todo is installed."""
        class _FakeTodoPaths:
            def __init__(self, projects_root: Path, domain_project: str, scope_id: Any = None) -> None:
                self.projects_root = projects_root

        class _FakeHandler:
            BRIDGE_VERSION = "1.13.49"

            @classmethod
            def execute_count_tokens_request(cls, paths: Any, body: Dict[str, Any]) -> Tuple[int, Dict[str, Any]]:
                return 200, {"ok": True, "tokens": 42}

        mods = {
            "mxy.tasks.HodoBridgeHandler": types.SimpleNamespace(HodoBridgeHandler=_FakeHandler),
            "mxy.tasks.WorkspacePaths": types.SimpleNamespace(WorkspacePaths=_FakeTodoPaths),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            hook = server.TodoPluginHook(wp, module_loader=lambda n: mods[n])
            srv = server.BridgeHandler.createServer(wp, host="127.0.0.1", port=0, todo_hook=hook)
            port = srv.server_address[1]
            thread = threading.Thread(target=srv.serve_forever, daemon=True)
            thread.start()
            try:
                st, pay, _ = self._httpReq(
                    f"http://127.0.0.1:{port}/count-tokens",
                    method="POST",
                    body={"text": "hello"},
                    headers={"X-Chelax-Client": "gemx-hud"},
                )
                self.assertEqual(st, 200)
                self.assertEqual(pay["tokens"], 42)
            finally:
                srv.shutdown()
                srv.server_close()

    def test_do_GET_harness(self) -> None:
        """Serves GET /harness readiness discovery via HarnessRoute collaborator."""
        class _StubRunner:
            def doctor(self) -> Dict[str, Any]:
                return {
                    "ok": True,
                    "ready_count": 1,
                    "total_count": 5,
                    "ready_providers": ["agy"],
                    "providers": [{"id": "agy", "ready": True, "available_transports": ["acp"]}],
                    "farm": {"endpoint": "", "has_api_key": False},
                }

        with tempfile.TemporaryDirectory() as tmp:
            wp = server.WorkspacePaths(projects_root=Path(tmp).resolve())
            srv = server.BridgeHandler.createServer(wp, host="127.0.0.1", port=0)
            srv.RequestHandlerClass.harness_runner = _StubRunner()
            port = srv.server_address[1]
            thread = threading.Thread(target=srv.serve_forever, daemon=True)
            thread.start()
            try:
                st, pay, _ = self._httpReq(f"http://127.0.0.1:{port}/harness")
                self.assertEqual(st, 200)
                self.assertTrue(pay["ok"])
                self.assertTrue(pay["host_only_post"])
                self.assertEqual(pay["ready_providers"], ["agy"])
            finally:
                srv.shutdown()
                srv.server_close()

    def test_do_POST_harness(self) -> None:
        """Rejects browser Origin/Sec-Fetch-Site on POST /harness and accepts host CLI."""
        class _StubRunner:
            def runTask(self, req: Dict[str, Any]) -> Dict[str, Any]:
                return {
                    "ok": True,
                    "provider": req.get("provider", "agy"),
                    "transport": req.get("transport", "print"),
                    "output": "host-ok",
                    "exit_code": 0,
                }

        with tempfile.TemporaryDirectory() as tmp:
            wp = server.WorkspacePaths(projects_root=Path(tmp).resolve())
            srv = server.BridgeHandler.createServer(wp, host="127.0.0.1", port=0)
            srv.RequestHandlerClass.harness_runner = _StubRunner()
            port = srv.server_address[1]
            thread = threading.Thread(target=srv.serve_forever, daemon=True)
            thread.start()
            try:
                url = f"http://127.0.0.1:{port}/harness"
                st_o, pay_o, _ = self._httpReq(
                    url,
                    method="POST",
                    body={"provider": "agy", "prompt": "blocked"},
                    headers={"Origin": "https://gemini.google.com"},
                )
                self.assertEqual(st_o, 403)
                self.assertFalse(pay_o["ok"])

                st_s, pay_s, _ = self._httpReq(
                    url,
                    method="POST",
                    body={"provider": "agy", "prompt": "blocked"},
                    headers={"Sec-Fetch-Site": "same-origin"},
                )
                self.assertEqual(st_s, 403)
                self.assertFalse(pay_s["ok"])

                st_ok, pay_ok, _ = self._httpReq(
                    url,
                    method="POST",
                    body={"provider": "agy", "transport": "print", "prompt": "ping"},
                )
                self.assertEqual(st_ok, 200)
                self.assertTrue(pay_ok["ok"])
                self.assertEqual(pay_ok["output"], "host-ok")
            finally:
                srv.shutdown()
                srv.server_close()

    def test_do_POST_idleQueuePolls(self) -> None:
        """Verifies header dedup, zero mxy.tasks imports, and silent idle queue polls."""
        import ast
        import contextlib

        src_path = _GEMX_LIB / "mxy" / "chatx" / "server" / "BridgeHandler.py"
        tree = ast.parse(src_path.read_text(encoding="utf-8"))
        top_docs = [
            n for n in tree.body
            if isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant) and isinstance(n.value.value, str)
        ]
        self.assertEqual(len(top_docs), 1)
        seen_imports = []
        for n in tree.body:
            if isinstance(n, ast.Import):
                for alias in n.names:
                    self.assertFalse(alias.name.startswith("mxy.tasks"))
                    seen_imports.append(alias.name)
            elif isinstance(n, ast.ImportFrom):
                mod_name = n.module or ""
                self.assertFalse(mod_name.startswith("mxy.tasks"))
                for alias in n.names:
                    seen_imports.append(f"{n.level}.{mod_name}.{alias.name}")
        self.assertEqual(len(seen_imports), len(set(seen_imports)))

        events = []

        class _FakeFmt:
            @classmethod
            @contextlib.contextmanager
            def request_scope(cls, action: str, detail: str = "", emit_banners: bool = True, inherit_existing: bool = True):
                ctx = {"action": action, "emit_banners": emit_banners, "status": ""}
                yield ctx
                events.append((action, emit_banners, ctx["status"]))

        class _FakeTodoPaths:
            def __init__(self, projects_root: Path, domain_project: str, scope_id: Any = None) -> None:
                self.projects_root = projects_root

        class _FakeSvc:
            @classmethod
            def execute_composer_queue_request(cls, paths: Any, body: Dict[str, Any], stdout: Any = None) -> Tuple[int, Dict[str, Any]]:
                act = body.get("action")
                if act == "peek":
                    return 200, {"ok": True, "summary": {"pending_count": 0}}
                if act == "claim":
                    return 200, {"ok": True, "item": {"item_id": "cmp-1"} if body.get("hit") else None}
                return 200, {"ok": True, "item": {"item_id": "cmp-2"}}

            @classmethod
            def execute_exec_queue_request(cls, paths: Any, body: Dict[str, Any], headers: Any = None) -> Tuple[int, Dict[str, Any]]:
                act = body.get("action") or "peek"
                if act == "peek":
                    return 200, {"ok": True, "summary": {"pending_count": 0}}
                return 200, {"ok": True, "item": {"selector": "#1"}}

        mods = {
            "mxy.tasks.HodoBridgeHandler": types.SimpleNamespace(HodoBridgeHandler=type("_H", (), {"BRIDGE_VERSION": "1.13.56"})),
            "mxy.tasks.WorkspacePaths": types.SimpleNamespace(WorkspacePaths=_FakeTodoPaths),
            "mxy.tasks.BridgeRequestLogFormatter": types.SimpleNamespace(BridgeRequestLogFormatter=_FakeFmt),
            "mxy.tasks.BridgeComposerQueueService": types.SimpleNamespace(BridgeComposerQueueService=_FakeSvc),
        }
        with tempfile.TemporaryDirectory() as tmp:
            wp = server.WorkspacePaths(projects_root=Path(tmp).resolve())
            hook = server.TodoPluginHook(wp, module_loader=lambda n: mods.get(n))
            srv = server.BridgeHandler.createServer(wp, host="127.0.0.1", port=0, todo_hook=hook)
            port = srv.server_address[1]
            thread = threading.Thread(target=srv.serve_forever, daemon=True)
            thread.start()
            try:
                hdrs = {"X-Chelax-Client": "gemx-hud"}
                base = f"http://127.0.0.1:{port}"
                st1, _, _ = self._httpReq(f"{base}/composer-queue", "POST", {"action": "peek"}, hdrs)
                st2, _, _ = self._httpReq(f"{base}/composer-queue", "POST", {"action": "claim"}, hdrs)
                st3, _, _ = self._httpReq(f"{base}/exec-queue", "POST", {}, hdrs)
                self.assertEqual((st1, st2, st3), (200, 200, 200))
                self.assertEqual(events, [])

                st4, _, _ = self._httpReq(f"{base}/composer-queue", "POST", {"action": "enqueue", "prompt": "hi"}, hdrs)
                st5, _, _ = self._httpReq(f"{base}/composer-queue", "POST", {"action": "claim", "hit": True}, hdrs)
                self.assertEqual((st4, st5), (200, 200))
                self.assertEqual(events, [("POST /composer-queue", True, "200"), ("POST /composer-queue", True, "200")])
            finally:
                srv.shutdown()
                srv.server_close()


if __name__ == "__main__":
    unittest.main()
