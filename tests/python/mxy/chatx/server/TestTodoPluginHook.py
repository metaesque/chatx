"""Unit tests for mxy.chatx.server.TodoPluginHook."""

import sys
import tempfile
import types
import unittest
from pathlib import Path
from typing import Any, Dict, List, Tuple

_GEMX_LIB = Path(__file__).resolve().parents[5] / "lib" / "python"
if _GEMX_LIB.is_dir() and str(_GEMX_LIB) not in sys.path:
    sys.path.insert(0, str(_GEMX_LIB))

from mxy.chatx import server  # TodoPluginHook, WorkspacePaths  # noqa: E402


class TestTodoPluginHook(unittest.TestCase):
    """Tests optional mxy.tasks detection, [TODO] dispatch, and extended routes."""

    def test_hasTodoChannels_detects(self) -> None:
        """Detects [TODO], [REM], [ADD], and [RFQ] tags while ignoring [FILE]."""
        self.assertTrue(server.TodoPluginHook.hasTodoChannels("[TODO]\n- item\n[/TODO]"))
        self.assertTrue(server.TodoPluginHook.hasTodoChannels("[RFQ:hcip]\n{}\n[/RFQ:hcip]"))
        self.assertFalse(server.TodoPluginHook.hasTodoChannels("[FILE:gemx/a.py]\nx=1\n[/FILE:gemx/a.py]"))

    def test_isAvailable_absent(self) -> None:
        """Reports unavailable and skips cleanly when sibling todo is not installed."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            hook = server.TodoPluginHook(wp)
            self.assertFalse(hook.isAvailable())
            desc = hook.describe()
            self.assertFalse(desc["installed"])
            self.assertIsNone(desc["bridge_version"])

            res = hook.dispatchCaptureBlocks("[TODO]\n- Call vendor\n[/TODO]")
            self.assertTrue(res["ok"])
            self.assertTrue(res["skipped"])
            self.assertEqual(res["reason"], "todo_plugin_not_installed")

    def test_dispatchCaptureBlocks_installed(self) -> None:
        """Dispatches [TODO] capture text to injected HodoBridgeHandler when present."""
        captured: List[Dict[str, Any]] = []

        class _FakeTodoPaths:
            def __init__(self, projects_root: Path, domain_project: str, scope_id: Any = None) -> None:
                self.projects_root = projects_root
                self.domain_project = domain_project
                self.scope_id = scope_id

        class _FakeHandler:
            BRIDGE_VERSION = "1.13.49"

            @classmethod
            def execute_ingest(cls, paths: Any, raw_text: str, source_label: str = "", **kw: Any) -> Tuple[int, Dict[str, Any]]:
                captured.append({"domain": paths.domain_project, "raw": raw_text, "src": source_label})
                return 200, {"ok": True, "counts": {"TODO": 1}}

            @classmethod
            def execute_count_tokens_request(cls, paths: Any, body: Dict[str, Any]) -> Tuple[int, Dict[str, Any]]:
                return 200, {"ok": True, "tokens": len(str(body.get("text", "")))}

        mods = {
            "mxy.tasks.HodoBridgeHandler": types.SimpleNamespace(HodoBridgeHandler=_FakeHandler),
            "mxy.tasks.WorkspacePaths": types.SimpleNamespace(WorkspacePaths=_FakeTodoPaths),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            hook = server.TodoPluginHook(wp, domain_project="hcip", module_loader=lambda name: mods[name])
            self.assertTrue(hook.isAvailable())
            self.assertEqual(hook.describe()["bridge_version"], "1.13.49")

            res = hook.dispatchCaptureBlocks("[TODO]\n- Ship release\n[/TODO]", source_label="gemx-test")
            self.assertTrue(res["ok"])
            self.assertTrue(res["dispatched"])
            self.assertEqual(res["payload"]["counts"]["TODO"], 1)
            self.assertEqual(captured[0]["src"], "gemx-test")

            st, pay = hook.dispatchExtendedPost("/count-tokens", {"text": "abcd"})
            self.assertEqual(st, 200)
            self.assertEqual(pay["tokens"], 4)

    def test_dispatchCaptureBlocks_quarantine(self) -> None:
        """Forwards merge_quarantine, quarantine_id, turn_number, and preserves receipts."""
        seen: List[Dict[str, Any]] = []

        class _FakeTodoPaths:
            def __init__(self, projects_root: Path, domain_project: str, scope_id: Any = None) -> None:
                self.projects_root = projects_root

        class _FakeHandler:
            BRIDGE_VERSION = "1.13.49"

            @classmethod
            def execute_ingest(
                cls, paths: Any, raw_text: str, source_label: str = "",
                merge_quarantine: Any = None, quarantine_id: Any = None,
                turn_number: Any = None, origin_chat_scope: Any = None,
            ) -> Tuple[int, Dict[str, Any]]:
                seen.append({
                    "merge_quarantine": merge_quarantine, "quarantine_id": quarantine_id,
                    "turn_number": turn_number, "origin_chat_scope": origin_chat_scope,
                })
                return 200, {
                    "ok": True,
                    "promoted_from_quarantine": True,
                    "quarantine_id": quarantine_id,
                    "direct_files_written": [],
                    "quarantine_files_promoted": ["chatx/a.py"],
                    "structured_records_applied": {"total": 1, "counts": {"MEM": 1}, "ledger_paths": []},
                    "noop_identical_files": [],
                    "total_mutations": 2,
                    "op_receipts": [],
                }

        mods = {
            "mxy.tasks.HodoBridgeHandler": types.SimpleNamespace(HodoBridgeHandler=_FakeHandler),
            "mxy.tasks.WorkspacePaths": types.SimpleNamespace(WorkspacePaths=_FakeTodoPaths),
        }
        with tempfile.TemporaryDirectory() as tmp:
            wp = server.WorkspacePaths(projects_root=Path(tmp).resolve())
            hook = server.TodoPluginHook(wp, module_loader=lambda n: mods[n])
            opts = server.TodoPluginHook.extractIngestOpts({
                "merge_quarantine": True,
                "quarantine_id": "gemx_705_t9_abcdef",
                "turn_number": 11,
                "chat_scope": "/app/chat705",
            })
            res = hook.dispatchCaptureBlocks(
                '[MEM]\n{"slug":"k","summary":"v"}\n[/MEM]\n',
                extra_opts=opts,
            )
            self.assertTrue(res["ok"] and res["dispatched"])
            self.assertEqual(seen[0]["merge_quarantine"], True)
            self.assertEqual(seen[0]["quarantine_id"], "gemx_705_t9_abcdef")
            self.assertEqual(seen[0]["turn_number"], 11)
            self.assertEqual(seen[0]["origin_chat_scope"], "/app/chat705")
            self.assertEqual(res["total_mutations"], 2)
            self.assertEqual(res["quarantine_files_promoted"], ["chatx/a.py"])

    def test_dispatchExtendedPost_allRoutes(self) -> None:
        """Maps every EXTENDED_POST_ROUTES entry and returns 501 when todo is absent."""
        self.assertEqual(
            set(server.TodoPluginHook._POST_DISPATCH_MAP.keys()),
            set(server.TodoPluginHook.EXTENDED_POST_ROUTES),
        )

        class _FakeTodoPaths:
            def __init__(self, projects_root: Path, domain_project: str, scope_id: Any = None) -> None:
                self.projects_root = projects_root

        handler_attrs: Dict[str, Any] = {"BRIDGE_VERSION": "1.13.49"}
        for route, candidates in server.TodoPluginHook._POST_DISPATCH_MAP.items():
            fn_name = candidates[0]

            def _make(r: str) -> Any:
                return classmethod(lambda cls, paths, body: (200, {"ok": True, "route": r, "echo": body.get("v")}))

            handler_attrs[fn_name] = _make(route)
        fake_cls = type("_FakeAllPostHandler", (), handler_attrs)
        mods = {
            "mxy.tasks.HodoBridgeHandler": types.SimpleNamespace(HodoBridgeHandler=fake_cls),
            "mxy.tasks.WorkspacePaths": types.SimpleNamespace(WorkspacePaths=_FakeTodoPaths),
        }

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            absent = server.TodoPluginHook(wp)
            out = absent.dispatchExtendedPost("/composer-queue", {"action": "status"})
            self.assertIsNotNone(out)
            self.assertEqual(out[0], 501)
            self.assertTrue(out[1]["skipped"])
            self.assertIsNone(absent.dispatchExtendedPost("/unknown-route", {}))

            hook = server.TodoPluginHook(wp, module_loader=lambda n: mods[n])
            for route in sorted(server.TodoPluginHook.EXTENDED_POST_ROUTES):
                res = hook.dispatchExtendedPost(route, {"v": route})
                self.assertIsNotNone(res)
                self.assertEqual(res[0], 200)
                self.assertEqual(res[1]["route"], route)
                self.assertEqual(res[1]["echo"], route)

    def test_dispatchExtendedGet_routes(self) -> None:
        """Dispatches EXTENDED_GET_ROUTES with flattened query params and 501 fallback."""
        self.assertEqual(
            set(server.TodoPluginHook._GET_DISPATCH_MAP.keys()),
            set(server.TodoPluginHook.EXTENDED_GET_ROUTES),
        )

        class _FakeTodoPaths:
            def __init__(self, projects_root: Path, domain_project: str, scope_id: Any = None) -> None:
                self.projects_root = projects_root

        class _FakeGetHandler:
            BRIDGE_VERSION = "1.13.49"

            @classmethod
            def execute_presets_request(cls, paths: Any, qs: Dict[str, Any]) -> Tuple[int, Dict[str, Any]]:
                return 200, {"ok": True, "project": qs.get("project")}

            @classmethod
            def execute_model_catalog_drift_request(cls, paths: Any) -> Tuple[int, Dict[str, Any]]:
                return 200, {"ok": True, "drift": False}

        mods = {
            "mxy.tasks.HodoBridgeHandler": types.SimpleNamespace(HodoBridgeHandler=_FakeGetHandler),
            "mxy.tasks.WorkspacePaths": types.SimpleNamespace(WorkspacePaths=_FakeTodoPaths),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            absent = server.TodoPluginHook(wp)
            miss = absent.dispatchExtendedGet("/presets", {"project": ["chatx"]})
            self.assertIsNotNone(miss)
            self.assertEqual(miss[0], 501)
            self.assertTrue(miss[1]["skipped"])
            self.assertIsNone(absent.dispatchExtendedGet("/not-a-route", {}))

            hook = server.TodoPluginHook(wp, module_loader=lambda n: mods[n])
            st1, pay1 = hook.dispatchExtendedGet("/presets", {"project": ["chatx"]})
            self.assertEqual(st1, 200)
            self.assertEqual(pay1["project"], "chatx")

            st2, pay2 = hook.dispatchExtendedGet("/model-catalog/drift", {})
            self.assertEqual(st2, 200)
            self.assertFalse(pay2["drift"])

    def test_dispatchExtendedGet_tabs(self) -> None:
        """Delegates GET /tabs to BridgeRuntimeCoordinator.get_tab_registry fallback."""
        self.assertTrue(server.TodoPluginHook.supportsExtendedRoute("GET", "/tabs"))

        class _FakeTodoPaths:
            def __init__(self, projects_root: Path, domain_project: str, scope_id: Any = None) -> None:
                self.projects_root = projects_root

        class _FakeTabReg:
            def build_tabs_payload(
                self, include_stale: bool = False, include_unscoped: bool = False
            ) -> Dict[str, Any]:
                return {
                    "ok": True,
                    "tab_count": 1,
                    "include_stale": include_stale,
                    "include_unscoped": include_unscoped,
                    "tabs": [{"tab_id": 77}],
                }

        class _FakeCoord:
            @classmethod
            def get_tab_registry(cls, _paths: Any, bridge_cls: Any = None) -> _FakeTabReg:
                return _FakeTabReg()

        class _MinimalHandler:
            BRIDGE_VERSION = "1.13.53"

        mods = {
            "mxy.tasks.HodoBridgeHandler": types.SimpleNamespace(HodoBridgeHandler=_MinimalHandler),
            "mxy.tasks.WorkspacePaths": types.SimpleNamespace(WorkspacePaths=_FakeTodoPaths),
            "mxy.tasks.BridgeRuntimeCoordinator": types.SimpleNamespace(BridgeRuntimeCoordinator=_FakeCoord),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            hook = server.TodoPluginHook(wp, module_loader=lambda n: mods[n])
            res = hook.dispatchExtendedGet("/tabs", {"include_stale": ["1"], "include_unscoped": ["true"]})
            self.assertIsNotNone(res)
            self.assertEqual(res[0], 200)
            self.assertTrue(res[1]["include_stale"])
            self.assertTrue(res[1]["include_unscoped"])
            self.assertEqual(res[1]["tabs"][0]["tab_id"], 77)

    def test_dispatchExtendedPost_queueBanners(self) -> None:
        """Suppresses banners on idle queue polls and logs active/error queue ops."""
        import contextlib
        import io

        scopes: List[Tuple[str, bool, str]] = []
        seen_headers: List[Any] = []

        class _FakeTodoPaths:
            def __init__(self, projects_root: Path, domain_project: str, scope_id: Any = None) -> None:
                self.projects_root = projects_root

        class _FakeFmt:
            @classmethod
            @contextlib.contextmanager
            def request_scope(cls, action: str, detail: str = "", emit_banners: bool = True, inherit_existing: bool = True):
                ctx = {"action": action, "emit_banners": emit_banners, "status": ""}
                sys.stdout.write(f"START {action}\n")
                try:
                    yield ctx
                finally:
                    scopes.append((action, emit_banners, str(ctx.get("status") or "")))
                    sys.stdout.write(f"DONE {action} -> {ctx.get('status')}\n")

        class _FakeSvc:
            @classmethod
            def execute_composer_queue_request(cls, paths: Any, body: Dict[str, Any], stdout: Any = None) -> Tuple[int, Dict[str, Any]]:
                act = body.get("action") or "peek"
                if act == "peek":
                    return 200, {"ok": True, "summary": {"pending_count": 0}}
                if act == "claim":
                    if body.get("hit"):
                        if stdout is not None:
                            stdout.write("  + [composer #1] claimed\n")
                        return 200, {"ok": True, "item": {"item_id": "cmp-0001"}}
                    return 200, {"ok": True, "item": None}
                print("  + [composer #2] queued")
                return 200, {"ok": True, "item": {"item_id": "cmp-0002"}}

            @classmethod
            def execute_exec_queue_request(cls, paths: Any, body: Dict[str, Any], headers: Any = None) -> Tuple[int, Dict[str, Any]]:
                seen_headers.append(headers)
                act = body.get("action") or "peek"
                if act == "peek":
                    return 200, {"ok": True, "summary": {"pending_count": 0}}
                if act == "claim":
                    return 403, {"ok": False, "error": "Forbidden"}
                return 200, {"ok": True, "item": {"selector": "#1"}}

        mods = {
            "mxy.tasks.HodoBridgeHandler": types.SimpleNamespace(HodoBridgeHandler=type("_Min", (), {"BRIDGE_VERSION": "1.13.56"})),
            "mxy.tasks.WorkspacePaths": types.SimpleNamespace(WorkspacePaths=_FakeTodoPaths),
            "mxy.tasks.BridgeRequestLogFormatter": types.SimpleNamespace(BridgeRequestLogFormatter=_FakeFmt),
            "mxy.tasks.BridgeComposerQueueService": types.SimpleNamespace(BridgeComposerQueueService=_FakeSvc),
        }
        with tempfile.TemporaryDirectory() as tmp:
            wp = server.WorkspacePaths(projects_root=Path(tmp).resolve())
            hook = server.TodoPluginHook(wp, module_loader=lambda n: mods.get(n))
            idle_buf = io.StringIO()
            with contextlib.redirect_stdout(idle_buf):
                self.assertEqual(hook.dispatchExtendedPost("/composer-queue", {"action": "peek"})[0], 200)
                self.assertEqual(hook.dispatchExtendedPost("/composer-queue", {"action": "claim"})[0], 200)
                self.assertEqual(hook.dispatchExtendedPost("/exec-queue", {}, headers={"X-Test": "1"})[0], 200)
            self.assertEqual(idle_buf.getvalue(), "")
            self.assertEqual(scopes, [])
            self.assertEqual(seen_headers[-1], {"X-Test": "1"})

            active_buf = io.StringIO()
            with contextlib.redirect_stdout(active_buf):
                self.assertEqual(hook.dispatchExtendedPost("/composer-queue", {"action": "enqueue", "prompt": "hi"})[0], 200)
                self.assertEqual(hook.dispatchExtendedPost("/composer-queue", {"action": "claim", "hit": True})[0], 200)
                self.assertEqual(hook.dispatchExtendedPost("/exec-queue", {"action": "claim"})[0], 403)
            out = active_buf.getvalue()
            self.assertTrue("  + [composer #1] claimed" in out)
            self.assertTrue("  + [composer #2] queued" in out)
            self.assertEqual(
                scopes,
                [
                    ("POST /composer-queue", True, "200"),
                    ("POST /composer-queue", True, "200"),
                    ("POST /exec-queue", True, "403"),
                ],
            )


if __name__ == "__main__":
    unittest.main()
