"""Host-only HTTP route collaborator for GET and POST /harness on :8766."""

import os
from typing import Any, Dict, Mapping, Optional, Tuple

from mxy.core import harness  # HarnessRunner, LocalFarmDriver

from .WorkspacePaths import WorkspacePaths


class HarnessRoute:
    """Serves GET /harness discovery and host-only POST /harness task dispatch."""

    ROUTE_PATH: str = "/harness"
    FORBIDDEN_BROWSER_HEADERS: tuple[str, ...] = (
        "origin",
        "sec-fetch-site",
        "sec-fetch-mode",
    )
    DEFAULT_LITELLM_PORT: int = 4000

    @classmethod
    def checkHostOnly(cls, headers: Any) -> Tuple[bool, int, str]:
        """Fail closed with HTTP 403 whenever browser fetch/origin headers exist."""
        if not headers:
            return True, 200, ""
        items = headers.items() if hasattr(headers, "items") else ()
        for raw_key, raw_val in items:
            low = str(raw_key or "").strip().lower()
            if low in cls.FORBIDDEN_BROWSER_HEADERS and str(raw_val or "").strip():
                return (
                    False,
                    403,
                    f"POST /harness is host-only (forbidden header: {raw_key}).",
                )
        return True, 200, ""

    @classmethod
    def buildDefaultRunner(
        cls,
        paths: WorkspacePaths,
        environ: Optional[Mapping[str, str]] = None,
        which_fn: Optional[Any] = None,
    ) -> Any:
        """Construct a vendor-neutral HarnessRunner anchored at paths.projects_root."""
        env = environ if environ is not None else os.environ
        endpoint = str(
            env.get("LITELLM_PROXY_URL") or env.get("LITELLM_ENDPOINT") or ""
        ).strip()
        if not endpoint:
            bind_ip = str(env.get("MESH_BIND_IP") or "").strip()
            port = str(env.get("LITELLM_PORT") or cls.DEFAULT_LITELLM_PORT).strip()
            if bind_ip:
                endpoint = f"http://{bind_ip}:{port}/v1"
        api_key = str(
            env.get("ACTIVE_PROXY_KEY") or env.get("LITELLM_MASTER_KEY") or ""
        ).strip()
        farm_driver = harness.LocalFarmDriver(endpoint=endpoint, api_key=api_key)
        return harness.HarnessRunner(
            projects_root=paths.projects_root,
            which_fn=which_fn,
            farm_driver=farm_driver,
        )

    @classmethod
    def handleGet(
        cls,
        paths: WorkspacePaths,
        qs: Optional[Mapping[str, Any]] = None,
        runner: Optional[Any] = None,
    ) -> Tuple[int, Dict[str, Any]]:
        """Handle GET /harness returning provider readiness and transport discovery."""
        eff_runner = runner if runner is not None else cls.buildDefaultRunner(paths)
        report = eff_runner.doctor()
        payload: Dict[str, Any] = {
            "ok": True,
            "route": cls.ROUTE_PATH,
            "host_only_post": True,
            "ready": bool(report.get("ok")),
            "ready_count": int(report.get("ready_count") or 0),
            "total_count": int(report.get("total_count") or 0),
            "ready_providers": list(report.get("ready_providers") or ()),
            "providers": list(report.get("providers") or ()),
            "farm": dict(report.get("farm") or {}),
            "projects_root": str(paths.projects_root),
        }
        view = ""
        if isinstance(qs, Mapping):
            raw_view = qs.get("view")
            if isinstance(raw_view, list) and raw_view:
                view = str(raw_view[0] or "").strip().lower()
            elif isinstance(raw_view, str):
                view = raw_view.strip().lower()
        if view == "list":
            payload["view"] = "list"
        return 200, payload

    @classmethod
    def handlePost(
        cls,
        paths: WorkspacePaths,
        headers: Any,
        body: Mapping[str, Any],
        runner: Optional[Any] = None,
    ) -> Tuple[int, Dict[str, Any]]:
        """Handle host-only POST /harness task dispatch after header validation."""
        ok, code, err = cls.checkHostOnly(headers)
        if not ok:
            return code, {"ok": False, "error": err}
        if not isinstance(body, Mapping):
            return 400, {"ok": False, "error": "Request body must be a JSON object."}
        eff_runner = runner if runner is not None else cls.buildDefaultRunner(paths)
        try:
            res = eff_runner.runTask(body)
        except ValueError as exc:
            return 400, {"ok": False, "error": str(exc)}
        return 200, dict(res)
