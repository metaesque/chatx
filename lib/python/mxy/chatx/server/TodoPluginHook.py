"""Optional runtime plugin hook dispatching to mxy.tasks only when installed."""

import importlib
import inspect
import io
import re
import sys
from pathlib import Path
from typing import Any, Callable, Dict, Mapping, Optional, Sequence, Tuple

from .WorkspacePaths import WorkspacePaths


class TodoPluginHook:
    """Lazily detects optional mxy.tasks and dispatches [TODO] blocks and routes."""

    TODO_CHANNEL_RE = re.compile(
        r"^\s*\[(TODO|REM|ADD|MEM|SPRINT_UPDATE|RFQ(?::[A-Za-z0-9_.-]+)?)\]\s*$",
        re.MULTILINE,
    )
    EXTENDED_POST_ROUTES = frozenset(
        {
            "/apply-quarantine",
            "/archive-chat",
            "/archive-turn",
            "/ack-test-run",
            "/batch-preflight",
            "/claim-sprint-launch",
            "/complete-sprint",
            "/composer-queue",
            "/corpus-hook",
            "/count-tokens",
            "/exec-queue",
            "/model-catalog",
            "/open-in-emacs",
            "/reconcile-sprint",
            "/release-leases",
            "/report-issue",
            "/seed-preset",
            "/session-sync",
            "/sprint-ledger",
            "/ui-snapshot",
        }
    )
    EXTENDED_GET_ROUTES = frozenset(
        {
            "/model-catalog",
            "/model-catalog/drift",
            "/presets",
            "/prompt-registry",
            "/prompts",
            "/prompts-catalog",
            "/raw-file",
            "/tabs",
            "/test-output",
        }
    )
    _POST_DISPATCH_MAP: Dict[str, Tuple[str, ...]] = {
        "/apply-quarantine": ("execute_apply_quarantine_request", "execute_apply_quarantine"),
        "/archive-chat": ("execute_archive_chat_request", "execute_archive_chat"),
        "/archive-turn": ("execute_archive_turn_request", "execute_archive_turn"),
        "/ack-test-run": ("execute_ack_test_run_request", "execute_ack_test_run"),
        "/batch-preflight": ("execute_batch_preflight_request",),
        "/claim-sprint-launch": ("execute_claim_sprint_launch_request", "execute_claim_sprint_launch"),
        "/complete-sprint": ("execute_complete_sprint_request", "execute_complete_sprint"),
        "/composer-queue": ("execute_composer_queue_request", "execute_composer_queue"),
        "/corpus-hook": ("execute_corpus_hook_request", "execute_corpus_hook"),
        "/count-tokens": ("execute_count_tokens_request",),
        "/exec-queue": ("execute_exec_queue_request", "execute_exec_queue"),
        "/model-catalog": ("execute_model_catalog_request", "execute_model_catalog_post"),
        "/open-in-emacs": ("execute_open_in_emacs", "execute_open_in_emacs_request"),
        "/reconcile-sprint": ("execute_reconcile_sprint_request", "execute_reconcile_sprint"),
        "/release-leases": ("execute_release_leases_request",),
        "/report-issue": ("execute_report_issue_request",),
        "/seed-preset": ("execute_seed_preset_request", "execute_seed_preset"),
        "/session-sync": ("execute_session_sync_request",),
        "/sprint-ledger": ("execute_sprint_ledger_request",),
        "/ui-snapshot": ("execute_ui_snapshot_request",),
    }
    _GET_DISPATCH_MAP: Dict[str, Tuple[str, ...]] = {
        "/model-catalog": ("execute_get_model_catalog_request", "execute_model_catalog_get", "execute_model_catalog_request"),
        "/model-catalog/drift": ("execute_model_catalog_drift_request", "execute_model_catalog_drift"),
        "/presets": ("execute_presets_request", "execute_get_presets"),
        "/prompt-registry": ("execute_prompt_registry_request", "execute_get_prompt_registry"),
        "/prompts": ("execute_prompts_request", "execute_get_prompts"),
        "/prompts-catalog": ("execute_prompts_catalog_request", "execute_get_prompts_catalog"),
        "/raw-file": ("execute_raw_file_request", "execute_raw_file"),
        "/tabs": ("execute_tabs_request", "execute_get_tabs"),
        "/test-output": ("execute_test_output_request", "execute_get_test_output"),
    }

    def __init__(
        self,
        paths: WorkspacePaths,
        domain_project: str = "hcip",
        module_loader: Optional[Callable[[str], Any]] = None,
    ) -> None:
        """Bind WorkspacePaths, default domain slug, and optional import seam."""
        self.paths: WorkspacePaths = paths
        self.domain_project: str = str(domain_project or "hcip")
        self._module_loader = module_loader

    def _todoLibDir(self) -> Path:
        """Return sibling tasks/lib/python directory under projects_root."""
        return self.paths.projects_root / "tasks" / "lib" / "python"

    def _hasWorkspaceTodoPackage(self) -> bool:
        """Return True when sibling tasks/lib/python/mxy/tasks exists on disk."""
        return (self._todoLibDir() / "mxy" / "tasks").is_dir()

    def _loadModule(self, module_name: str) -> Optional[Any]:
        """Dynamically import a mxy.tasks submodule only if installed."""
        if self._module_loader is not None:
            try:
                return self._module_loader(module_name)
            except Exception:
                return None
        if not self._hasWorkspaceTodoPackage():
            return None
        lib_dir = str(self._todoLibDir())
        if lib_dir not in sys.path:
            sys.path.insert(0, lib_dir)
        common_lib = self.paths.projects_root / "core" / "lib" / "python"
        if common_lib.is_dir() and str(common_lib) not in sys.path:
            sys.path.insert(0, str(common_lib))
        try:
            return importlib.import_module(module_name)
        except Exception:
            return None

    def isAvailable(self) -> bool:
        """Return True when optional sibling mxy.tasks bridge plugin is importable."""
        return self.loadTodoHandlerClass() is not None

    def loadTodoHandlerClass(self) -> Optional[Any]:
        """Return HodoBridgeHandler class from optional mxy.tasks, else None."""
        mod = self._loadModule("mxy.tasks.HodoBridgeHandler")
        if mod is None:
            return None
        return getattr(mod, "HodoBridgeHandler", None)

    def buildTodoPaths(self) -> Optional[Any]:
        """Construct optional mxy.tasks WorkspacePaths bound to projects_root."""
        mod = self._loadModule("mxy.tasks.WorkspacePaths")
        if mod is None:
            return None
        wp_cls = getattr(mod, "WorkspacePaths", None)
        if wp_cls is None:
            return None
        return wp_cls(
            projects_root=self.paths.projects_root,
            domain_project=self.domain_project,
            scope_id=self.paths.scope_id,
        )

    @classmethod
    def hasTodoChannels(cls, raw_text: str) -> bool:
        """Return True when raw_text contains [TODO], [REM], [ADD], or [RFQ] tags."""
        return bool(cls.TODO_CHANNEL_RE.search(str(raw_text or "")))

    @classmethod
    def supportsExtendedRoute(cls, method: str, route: str) -> bool:
        """Return True when (method, route) belongs to optional todo routes."""
        norm_method = str(method or "").upper()
        norm_route = str(route or "").rstrip("/") or "/"
        if norm_method == "POST":
            return norm_route in cls.EXTENDED_POST_ROUTES
        if norm_method == "GET":
            return norm_route in cls.EXTENDED_GET_ROUTES
        return False

    def describe(self) -> Dict[str, Any]:
        """Return JSON-serializable optional todo plugin availability metadata."""
        handler_cls = self.loadTodoHandlerClass()
        return {
            "installed": handler_cls is not None,
            "domain_project": self.domain_project,
            "bridge_version": (
                str(getattr(handler_cls, "BRIDGE_VERSION", ""))
                if handler_cls is not None
                else None
            ),
        }

    @classmethod
    def extractIngestOpts(cls, body: Mapping[str, Any]) -> Dict[str, Any]:
        """Extract tri-state quarantine and provenance options for mxy.tasks."""
        opts: Dict[str, Any] = {}
        if "merge_quarantine" in body:
            opts["merge_quarantine"] = body.get("merge_quarantine")
        elif "mergeQuarantine" in body:
            opts["merge_quarantine"] = body.get("mergeQuarantine")
        qid = body.get("quarantine_id") or body.get("quarantineId")
        if qid not in (None, ""):
            opts["quarantine_id"] = str(qid).strip()
        for key in ("turn_number", "turnNumber", "turn"):
            if body.get(key) is not None:
                opts["turn_number"] = body.get(key)
                break
        for out_k, in_keys in (
            ("origin_session_id", ("origin_session_id", "session_id", "sessionId")),
            ("origin_tab_id", ("origin_tab_id", "tab_id", "tabId")),
            ("origin_chat_scope", ("origin_chat_scope", "chat_scope", "chatScope")),
            ("sprint_id", ("sprint_id", "sprintId")),
            ("batch_id", ("batch_id", "batchId")),
        ):
            for k in in_keys:
                if body.get(k) not in (None, ""):
                    opts[out_k] = body.get(k)
                    break
        return opts

    @staticmethod
    def _filterSupportedKwargs(fn: Any, raw_opts: Mapping[str, Any]) -> Dict[str, Any]:
        """Filter raw_opts to keyword arguments accepted by fn's signature."""
        try:
            sig = inspect.signature(fn)
        except (TypeError, ValueError):
            return dict(raw_opts)
        if any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()):
            return dict(raw_opts)
        return {k: v for k, v in raw_opts.items() if k in sig.parameters}

    def dispatchCaptureBlocks(
        self,
        raw_text: str,
        source_label: str = "chelax-server",
        extra_opts: Optional[Mapping[str, Any]] = None,
        force_dispatch: bool = False,
    ) -> Dict[str, Any]:
        """Dispatch todo/MEM/quarantine capture text to mxy.tasks if installed."""
        if not force_dispatch and not self.hasTodoChannels(raw_text):
            return {
                "ok": True,
                "available": self.isAvailable(),
                "dispatched": False,
                "skipped": True,
                "reason": "no_todo_channels",
            }
        handler_cls = self.loadTodoHandlerClass()
        todo_paths = self.buildTodoPaths()
        if handler_cls is None or todo_paths is None:
            return {
                "ok": True,
                "available": False,
                "dispatched": False,
                "skipped": True,
                "reason": "todo_plugin_not_installed",
            }
        opts = self._filterSupportedKwargs(handler_cls.execute_ingest, extra_opts or {})
        status, payload = handler_cls.execute_ingest(
            todo_paths,
            raw_text=raw_text,
            source_label=source_label,
            **opts,
        )
        res: Dict[str, Any] = {
            "ok": status < 400 and bool(payload.get("ok", True)),
            "available": True,
            "dispatched": True,
            "skipped": False,
            "status_code": int(status),
            "payload": payload,
        }
        for key in (
            "direct_files_written",
            "quarantine_files_promoted",
            "structured_records_applied",
            "noop_identical_files",
            "total_mutations",
            "op_receipts",
            "quarantine_id",
            "pending_quarantine",
            "pending_quarantine_warning",
            "promoted_from_quarantine",
        ):
            if key in payload:
                res[key] = payload[key]
        return res

    @classmethod
    def _invokeMappedMethod(
        cls,
        handler_cls: Any,
        todo_paths: Any,
        candidates: Sequence[str],
        payload: Dict[str, Any],
    ) -> Optional[Tuple[int, Dict[str, Any]]]:
        """Invoke the first matching classmethod on HodoBridgeHandler."""
        for name in candidates:
            fn = getattr(handler_cls, name, None)
            if not callable(fn):
                continue
            try:
                params = list(inspect.signature(fn).parameters.values())
                has_varargs = any(
                    p.kind in (inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD)
                    for p in params
                )
                if not has_varargs and len(params) <= 1:
                    return fn(todo_paths)
            except (TypeError, ValueError):
                pass
            return fn(todo_paths, payload)
        return None

    @classmethod
    def _isIdleQueueRequest(
        cls,
        route: str,
        body: Mapping[str, Any],
        status_code: Optional[int] = None,
        payload: Optional[Mapping[str, Any]] = None,
        fmt_cls: Optional[Any] = None,
    ) -> bool:
        """Return True when a queue route request is an idle peek or empty claim."""
        if fmt_cls is not None and callable(getattr(fmt_cls, "is_idle_queue_request", None)):
            pay_arg = dict(payload) if isinstance(payload, Mapping) else None
            return bool(fmt_cls.is_idle_queue_request(route, dict(body), status_code, pay_arg))
        if route not in ("/composer-queue", "/exec-queue"):
            return False
        act = str(body.get("action") or ("peek" if route == "/exec-queue" else "")).strip().lower()
        if act not in ("peek", "claim"):
            return False
        if status_code is not None and int(status_code) >= 400:
            return False
        if act == "claim" and isinstance(payload, Mapping) and payload.get("item") is not None:
            return False
        return True

    def _dispatchQueuePost(
        self,
        norm_route: str,
        handler_cls: Any,
        todo_paths: Any,
        payload: Dict[str, Any],
        headers: Optional[Mapping[str, Any]] = None,
    ) -> Tuple[int, Dict[str, Any]]:
        """Dispatch /composer-queue or /exec-queue suppressing banners on idle polls."""
        fmt_mod = self._loadModule("mxy.tasks.BridgeRequestLogFormatter")
        fmt_cls = getattr(fmt_mod, "BridgeRequestLogFormatter", None) if fmt_mod else None
        is_idle = self._isIdleQueueRequest(norm_route, payload, fmt_cls=fmt_cls)
        q_buf = io.StringIO() if is_idle else None
        candidates = self._POST_DISPATCH_MAP.get(norm_route, ())

        def _invoke(out_stream: Optional[Any]) -> Tuple[int, Dict[str, Any]]:
            mapped = self._invokeMappedMethod(handler_cls, todo_paths, candidates, payload)
            if mapped is not None:
                return mapped
            svc_mod = self._loadModule("mxy.tasks.BridgeComposerQueueService")
            svc_cls = getattr(svc_mod, "BridgeComposerQueueService", None) if svc_mod else None
            if svc_cls is not None:
                if norm_route == "/composer-queue":
                    return svc_cls.execute_composer_queue_request(todo_paths, payload, stdout=out_stream)
                return svc_cls.execute_exec_queue_request(todo_paths, payload, headers=headers)
            return 501, {"ok": False, "error": f"Extended route {norm_route} is not wired for direct dispatch."}

        if not is_idle and fmt_cls is not None:
            with fmt_cls.request_scope(
                f"POST {norm_route}", detail="scope=local", emit_banners=True, inherit_existing=False
            ) as ctx:
                res = _invoke(None)
                ctx["status"] = str(res[0])
                return res

        res = _invoke(q_buf)
        if is_idle and fmt_cls is not None and not self._isIdleQueueRequest(
            norm_route, payload, res[0], res[1], fmt_cls=fmt_cls
        ):
            with fmt_cls.request_scope(
                f"POST {norm_route}", detail="scope=local", emit_banners=True, inherit_existing=False
            ) as ctx:
                if q_buf is not None and q_buf.getvalue():
                    sys.stdout.write(q_buf.getvalue())
                ctx["status"] = str(res[0])
        return res

    def dispatchExtendedGet(
        self,
        route: str,
        query_params: Optional[Mapping[str, Any]] = None,
    ) -> Optional[Tuple[int, Dict[str, Any]]]:
        """Delegate supported extended GET routes to mxy.tasks when installed."""
        norm_route = str(route or "").rstrip("/") or "/"
        if norm_route not in self.EXTENDED_GET_ROUTES:
            return None
        handler_cls = self.loadTodoHandlerClass()
        todo_paths = self.buildTodoPaths()
        if handler_cls is None or todo_paths is None:
            return (
                501,
                {
                    "ok": False,
                    "skipped": True,
                    "error": f"Route {norm_route} requires optional project todo.",
                },
            )
        flat_qs: Dict[str, Any] = {}
        for key, val in (query_params or {}).items():
            if isinstance(val, (list, tuple)):
                flat_qs[str(key)] = val[0] if len(val) == 1 else list(val)
            else:
                flat_qs[str(key)] = val
        candidates = self._GET_DISPATCH_MAP.get(norm_route, ())
        res = self._invokeMappedMethod(handler_cls, todo_paths, candidates, flat_qs)
        if res is not None:
            return res
        if norm_route == "/tabs":
            coord_mod = self._loadModule("mxy.tasks.BridgeRuntimeCoordinator")
            coord_cls = getattr(coord_mod, "BridgeRuntimeCoordinator", None) if coord_mod else None
            if coord_cls is not None and callable(getattr(coord_cls, "get_tab_registry", None)):
                reg = coord_cls.get_tab_registry(todo_paths, bridge_cls=handler_cls)
                truthy = ("1", "true", "yes")
                inc_stale = str(flat_qs.get("include_stale") or flat_qs.get("stale") or "").strip().lower() in truthy
                inc_unscoped = str(flat_qs.get("include_unscoped") or "").strip().lower() in truthy
                return 200, reg.build_tabs_payload(
                    include_stale=inc_stale, include_unscoped=inc_unscoped
                )
        return (
            501,
            {
                "ok": False,
                "error": f"Extended GET route {norm_route} is not wired for direct dispatch.",
            },
        )

    def dispatchExtendedPost(
        self,
        route: str,
        body: Mapping[str, Any],
        headers: Optional[Mapping[str, Any]] = None,
    ) -> Optional[Tuple[int, Dict[str, Any]]]:
        """Delegate supported extended POST routes to mxy.tasks when installed."""
        norm_route = str(route or "").rstrip("/") or "/"
        if norm_route not in self.EXTENDED_POST_ROUTES:
            return None
        handler_cls = self.loadTodoHandlerClass()
        todo_paths = self.buildTodoPaths()
        if handler_cls is None or todo_paths is None:
            return (
                501,
                {
                    "ok": False,
                    "skipped": True,
                    "error": f"Route {norm_route} requires optional project todo.",
                },
            )
        if norm_route in ("/composer-queue", "/exec-queue"):
            return self._dispatchQueuePost(
                norm_route, handler_cls, todo_paths, dict(body), headers=headers
            )
        candidates = self._POST_DISPATCH_MAP.get(norm_route, ())
        res = self._invokeMappedMethod(handler_cls, todo_paths, candidates, dict(body))
        if res is not None:
            return res
        return (
            501,
            {
                "ok": False,
                "error": f"Extended route {norm_route} is not wired for direct dispatch.",
            },
        )
