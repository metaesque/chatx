"""Cross-platform localhost HTTP bridge daemon (:8766) with zero todo dependency."""

import json
import mimetypes
import re
import shlex
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple
from urllib.parse import parse_qs, quote, urlparse

from .HarnessRoute import HarnessRoute
from .IngestReceiptBuilder import IngestReceiptBuilder
from .PortableStager import PortableStager
from .ProcessRunner import ProcessRunner
from .TodoPluginHook import TodoPluginHook
from .WorkspacePaths import WorkspacePaths

"""Cross-platform localhost HTTP bridge daemon (:8766) with zero todo dependency."""

"""Cross-platform localhost HTTP bridge daemon (:8766) with zero todo dependency."""

import json
import mimetypes
import re
import shlex
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple
from urllib.parse import parse_qs, quote, urlparse

from .PortableStager import PortableStager
from .ProcessRunner import ProcessRunner
from .TodoPluginHook import TodoPluginHook
from .WorkspacePaths import WorkspacePaths

_FILE_OPEN_RE = re.compile(r"^\[FILE:([^\s\]]+)(?:\s+PART=(\d+)/(\d+))?\]\s*$")
_PATCH_OPEN_RE = re.compile(r"^\[PATCH:([^\s\]]+)\]\s*$")
_SHELL_META_RE = re.compile(r"[|;&><`$]|\$\(")
_SAFE_PROBE_BINS = frozenset(
    { "cat", "dir", "echo", "find", "git", "grep", "head",
    "ls", "node", "pwd", "python", "python3", "rg", "tail", "wc", "where", "which", }
)
_SKIP_WALK_DIRS = frozenset(
    {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "server"}
)
_PACK_SEP = "=" * 88


class BridgeHandler(BaseHTTPRequestHandler):
    """Serves ChelaX localhost:8766 HTTP Mode B routes across macOS, Linux, Windows."""

    BRIDGE_VERSION = "1.13.49"
    SERVER_NAME = "ChelaX Server"
    DEFAULT_HOST = "127.0.0.1"
    DEFAULT_PORT = 8766
    MAX_POST_BYTES = 16 * 1024 * 1024
    MAX_READ_BYTES = 512 * 1024
    MAX_RAW_FILE_BYTES = 128 * 1024 * 1024
    _RAW_MIME_OVERRIDES = {
        ".m4a": "audio/mp4",
        ".mp4": "video/mp4",
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".ogg": "audio/ogg",
        ".opus": "audio/opus",
        ".aac": "audio/aac",
        ".flac": "audio/flac",
        ".webm": "audio/webm",
        ".pdf": "application/pdf",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".svg": "image/svg+xml",
        ".zip": "application/zip",
        ".gz": "application/gzip",
    }
    ALLOWED_ORIGINS = ("https://gemini.google.com",)
    CLIENT_HEADERS = ("X-Chelax-Client", "X-WMC-Hodo-Client")
    CLIENT_PREFIXES = ("gemx", "chelax")
    STARTED_AT_NS: int = time.time_ns()

    paths: WorkspacePaths
    stager: PortableStager
    runner: ProcessRunner
    todo_hook: TodoPluginHook
    verbose: bool = False

    @classmethod
    def checkRequestAuth(
        cls, headers: Any, require_client: bool = False
    ) -> Tuple[bool, int, str, str]:
        """Validate Origin CORS header and optional ChelaX/Hodo client header."""
        origin = str(headers.get("Origin") or "").strip() if headers else ""
        if origin and origin not in cls.ALLOWED_ORIGINS and not origin.startswith("chrome-extension://"):
            return False, 403, "", f"Forbidden Origin: {origin}"
        if not require_client:
            return True, 200, origin, ""
        found_val = ""
        if headers:
            for key in cls.CLIENT_HEADERS:
                val = headers.get(key)
                if val:
                    found_val = str(val).strip()
                    break
        low = found_val.lower()
        if not low or not any(low.startswith(p) for p in cls.CLIENT_PREFIXES):
            return False, 403, origin, "Missing or invalid X-Chelax-Client header."
        return True, 200, origin, ""

    @classmethod
    def buildStatusPayload(
        cls, paths: WorkspacePaths, runner: ProcessRunner, todo_hook: TodoPluginHook
    ) -> Dict[str, Any]:
        """Build lightweight lock-free GET /status response payload."""
        stager = PortableStager(paths)
        return {
            "ok": True, "service": "chelax-server", "server_name": cls.SERVER_NAME,
            "version": cls.BRIDGE_VERSION, "started_at_ns": int(cls.STARTED_AT_NS),
            "projects_root": str(paths.projects_root), "os_family": runner.os_family,
            "todo_plugin": todo_hook.describe(), "pending_parts": stager.inspectPendingParts()
        }

    @classmethod
    def listWorkspaceFiles(cls, paths: WorkspacePaths, limit: int = 500) -> Dict[str, Any]:
        """List safe workspace text files without touching secrets or build dirs."""
        root = paths.projects_root.resolve()
        items: List[Dict[str, Any]] = []
        if not root.is_dir():
            return {"ok": True, "files": items}
        for path in sorted(root.rglob("*")):
            if len(items) >= limit:
                break
            if not path.is_file():
                continue
            rel = paths.formatRel(path)
            parts = rel.split("/")
            if any(seg in _SKIP_WALK_DIRS for seg in parts[:-1]):
                continue
            norm_rel, err = paths.normalizeRelPath(rel)
            if err is not None or norm_rel is None:
                continue
            try:
                st = path.stat()
            except OSError:
                continue
            items.append(
                { "rel_path": norm_rel, "name": path.name, "bytes": int(st.st_size),
                "mtime": float(st.st_mtime), }
            )
        return {"ok": True, "files": items, "count": len(items)}

    @classmethod
    def executeReadFiles(
        cls, paths: WorkspacePaths, body: Mapping[str, Any]
    ) -> Tuple[int, Dict[str, Any]]:
        """Read 1..24 workspace-contained UTF-8 files for /read-file and /read-files."""
        raw_list: List[str] = []
        if body.get("rel_path") or body.get("path"):
            raw_list.append(str(body.get("rel_path") or body.get("path")))
        elif isinstance(body.get("files"), list):
            raw_list.extend(str(item) for item in body["files"])
        elif body.get("raw_text"):
            for ln in str(body["raw_text"]).splitlines():
                tok = ln.strip()
                if tok and not tok.startswith(("[READ]", "[/READ]", "#")):
                    raw_list.append(tok)
        if not raw_list or len(raw_list) > 24:
            return 400, {"ok": False, "error": "Provide between 1 and 24 file paths."}

        results: List[Dict[str, Any]] = []
        total_bytes = 0
        for raw_spec in raw_list:
            rel_only = raw_spec.split("#", 1)[0].strip()
            norm_rel, err = paths.normalizeRelPath(rel_only)
            if err is not None or norm_rel is None:
                code = 403 if "secret" in str(err).lower() else 400
                return code, {"ok": False, "error": err or "Invalid path."}
            target, res_err = paths.resolveSafePath(norm_rel)
            if res_err is not None or target is None:
                return 403, {"ok": False, "error": res_err or "Unsafe path."}
            if not target.is_file():
                results.append({"rel_path": norm_rel, "exists": False, "content": ""})
                continue
            raw_text = PortableStager.normalizeText(
                target.read_text(encoding="utf-8", errors="replace")
            )
            byte_len = len(raw_text.encode("utf-8"))
            total_bytes += byte_len
            if total_bytes > cls.MAX_READ_BYTES:
                return 413, {"ok": False, "error": "Read batch exceeds size limit."}
            results.append(
                { "rel_path": norm_rel, "exists": True, "bytes": byte_len,
                "sha256_12": PortableStager.computeSha12(raw_text), "content": raw_text, }
            )
        payload: Dict[str, Any] = {"ok": True, "files": results}
        if len(results) == 1 and (body.get("rel_path") or body.get("path")):
            payload.update(results[0])
        return 200, payload

    @classmethod
    def _inferRawMime(cls, target: Path) -> str:
        """Infer a canonical MIME type for raw binary or media workspace files."""
        ext = target.suffix.lower()
        if ext in cls._RAW_MIME_OVERRIDES:
            return cls._RAW_MIME_OVERRIDES[ext]
        guessed, _enc = mimetypes.guess_type(target.name)
        return guessed or "application/octet-stream"

    @classmethod
    def executeRawFile(
        cls, paths: WorkspacePaths, rel_path: str, meta_only: bool = False
    ) -> Tuple[int, Any, Dict[str, str]]:
        """Serve raw workspace binary bytes or ?meta=1 JSON metadata safely."""
        norm_rel, err = paths.normalizeRelPath(str(rel_path or ""))
        if err is not None or norm_rel is None:
            code = 403 if "secret" in str(err).lower() else 400
            return code, {"ok": False, "error": err or "Invalid rel_path."}, {}
        target, res_err = paths.resolveSafePath(norm_rel)
        if res_err is not None or target is None:
            return 403, {"ok": False, "error": res_err or "Unsafe path."}, {}
        if not target.is_file():
            return 404, {"ok": False, "error": f"File not found: {norm_rel}"}, {}
        size_bytes = int(target.stat().st_size)
        if size_bytes > cls.MAX_RAW_FILE_BYTES:
            return 413, {"ok": False, "error": "Raw file exceeds size limit."}, {}
        mime_type = cls._inferRawMime(target)
        raw_url = f"/raw-file?rel_path={quote(norm_rel, safe='/')}"
        if meta_only:
            return (
                200, { "ok": True, "rel_path": norm_rel, "name": target.name,
                "mime_type": mime_type, "size_bytes": size_bytes,
                "is_binary": not mime_type.startswith("text/"), "raw_url": raw_url,
                "local_path": str(target), }, {}
            )
        headers = {
            "Content-Type": mime_type,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        }
        return 200, target.read_bytes(), headers

    @classmethod
    def executePack(
        cls,
        paths: WorkspacePaths,
        body: Mapping[str, Any],
    ) -> Tuple[int, Dict[str, Any]]:
        """Pack requested safe workspace files into a METACLAW multi-file pack."""
        raw_files = body.get("files")
        if not isinstance(raw_files, list) or not raw_files:
            return 400, {"ok": False, "error": "files must be a non-empty list."}
        raw_name = str(body.get("pack_name") or "attach_pack.txt").strip()
        safe_name = Path(raw_name).name
        if not safe_name or safe_name in (".", "..") or "/" in raw_name or "\\" in raw_name:
            return 400, {"ok": False, "error": f"Invalid pack_name: {raw_name}"}
        if not safe_name.endswith(".txt"):
            safe_name = f"{safe_name}.txt"

        entries: List[Tuple[str, str, int, int, str]] = []
        for raw_rel in raw_files:
            norm_rel, err = paths.normalizeRelPath(str(raw_rel))
            if err is not None or norm_rel is None:
                code = 403 if "secret" in str(err).lower() else 400
                return code, {"ok": False, "error": err or "Invalid path."}
            target, res_err = paths.resolveSafePath(norm_rel)
            if res_err is not None or target is None or not target.is_file():
                return 404, {"ok": False, "error": f"File not found: {norm_rel}"}
            text = PortableStager.normalizeText(
                target.read_text(encoding="utf-8", errors="replace")
            )
            entries.append(
                (
                    norm_rel,
                    text,
                    text.count("\n") + (0 if text.endswith("\n") or not text else 1),
                    len(text.encode("utf-8")),
                    PortableStager.computeSha12(text),
                )
            )

        manifest_lines = [
            "# METACLAW MULTI-FILE PACK",
            f"# Files     : {len(entries)}",
            "# Manifest  :",
        ]
        for rel, _txt, n_ln, n_b, sha12 in entries:
            manifest_lines.append(f"  - {rel:<56} | {n_ln:>5} lines | {n_b:>8,} B | sha256:{sha12}")
        sections = ["\n".join(manifest_lines), ""]
        for rel, txt, n_ln, n_b, _sha12 in entries:
            sections.append(f"{_PACK_SEP}\nFILE: {rel} ({n_ln} lines, {n_b:,} bytes)\n{_PACK_SEP}\n{txt}")
        packed_text = "\n".join(sections).rstrip("\n") + "\n"
        paths.ensureDirs()
        pack_path = paths.packsDir() / safe_name
        sha12 = PortableStager(paths, backup=False).writeTextAtomic(pack_path, packed_text, create_backup=False)
        spec = {
            "name": safe_name,
            "content": packed_text,
            "bytes": len(packed_text.encode("utf-8")),
            "sha256_12": sha12,
            "mimeType": "text/plain",
        }
        return 200, {"ok": True, "packed": True, "pack_name": safe_name, "file_specs": [spec]}

    @classmethod
    def _parseModeBCapture(cls, raw_text: str) -> Tuple[Dict[str, Any], Optional[str]]:
        """Parse [FILE], [FILE PART=k/N], and JSON [PATCH] blocks cleanly."""
        lines = PortableStager.normalizeText(raw_text).splitlines()
        if lines and lines[0].lstrip().startswith("```"):
            lines = lines[1:]
            if lines and lines[-1].lstrip().startswith("```"):
                lines = lines[:-1]
        files: List[Tuple[str, str]] = []
        parts: List[Tuple[str, int, int, str]] = []
        patches: List[Tuple[str, str]] = []
        idx = 0
        while idx < len(lines):
            cur = lines[idx].strip()
            m_file = _FILE_OPEN_RE.match(cur)
            m_patch = _PATCH_OPEN_RE.match(cur)
            if m_file:
                rel, p_idx, p_tot = m_file.group(1), m_file.group(2), m_file.group(3)
                close_tag = f"[/FILE:{rel}]"
                body_lines: List[str] = []
                idx += 1
                while idx < len(lines) and lines[idx].strip() != close_tag:
                    body_lines.append(lines[idx])
                    idx += 1
                if idx >= len(lines):
                    return {}, f"Unclosed FILE tag for {rel}"
                body = "\n".join(body_lines) + ("\n" if body_lines else "")
                if p_idx and p_tot:
                    parts.append((rel, int(p_idx), int(p_tot), body))
                else:
                    files.append((rel, body))
            elif m_patch:
                rel = m_patch.group(1)
                close_tag = f"[/PATCH:{rel}]"
                body_lines = []
                idx += 1
                while idx < len(lines) and lines[idx].strip() != close_tag:
                    body_lines.append(lines[idx])
                    idx += 1
                if idx >= len(lines):
                    return {}, f"Unclosed PATCH tag for {rel}"
                patches.append((rel, "\n".join(body_lines)))
            idx += 1
        return {"files": files, "parts": parts, "patches": patches}, None

    @classmethod
    def executeIngest(
        cls,
        paths: WorkspacePaths,
        stager: PortableStager,
        todo_hook: TodoPluginHook,
        body: Mapping[str, Any],
    ) -> Tuple[int, Dict[str, Any]]:
        """Apply standalone [FILE]/[PART]/[PATCH] writes and optional todo blocks."""
        raw_text = str(body.get("raw_text") or body.get("content") or "")
        if not raw_text.strip():
            return 400, {"ok": False, "error": "raw_text is required."}
        merge_opt, qid_opt, turn_opt = IngestReceiptBuilder.parseMergeOptions(body)
        req_id = IngestReceiptBuilder.nextRequestId()
        chat_scope = str(body.get("chat_scope") or body.get("chatScope") or "")
        source_label = str(body.get("source_label") or "chelax-server")
        extra_opts = TodoPluginHook.extractIngestOpts(body)
        if (merge_opt is True or qid_opt is not None) and todo_hook.isAvailable():
            todo_res = todo_hook.dispatchCaptureBlocks(
                raw_text, source_label=source_label, extra_opts=extra_opts, force_dispatch=True
            )
            st_code = int(todo_res.get("status_code") or (200 if todo_res.get("ok") else 400))
            pay = dict(todo_res.get("payload") or {"ok": bool(todo_res.get("ok"))})
            pay["todo_plugin"] = todo_res
            return st_code, pay

        IngestReceiptBuilder.emitStartLog(
            request_id=req_id, chat_scope=chat_scope, turn=turn_opt,
            merge_quarantine=merge_opt, quarantine_id=qid_opt,
        )
        parsed, parse_err = cls._parseModeBCapture(raw_text)
        if parse_err is not None:
            IngestReceiptBuilder.emitQuarantineLog(
                request_id=req_id, quarantine_id=qid_opt, error_count=1, chat_scope=chat_scope, turn=turn_opt
            )
            return 422, {"ok": False, "error": parse_err}

        ch_by_rel: Dict[str, str] = {}
        for rel, _b in parsed["files"]:
            ch_by_rel[rel] = "FILE"
        for rel, _pi, _pt, _b in parsed["parts"]:
            ch_by_rel[rel] = "FILE"
        for rel, _b in parsed["patches"]:
            ch_by_rel[rel] = "PATCH"
        pre_state = IngestReceiptBuilder.snapshotPreState(paths, list(ch_by_rel.keys()))

        written: List[str] = []
        sha12_map: Dict[str, str] = {}
        part_results: List[Dict[str, Any]] = []
        if parsed["files"]:
            res = stager.stageFiles(parsed["files"])
            if not res.get("ok"):
                IngestReceiptBuilder.emitQuarantineLog(request_id=req_id, quarantine_id=qid_opt, error_count=1, chat_scope=chat_scope, turn=turn_opt)
                return 422, {"ok": False, "error": res.get("error", "Stage failed.")}
            written.extend(res["written"])
            sha12_map.update(res["sha12"])
        for rel, p_idx, p_tot, p_body in parsed["parts"]:
            p_res = stager.stagePart(rel, p_idx, p_tot, p_body)
            if not p_res.get("ok"):
                IngestReceiptBuilder.emitQuarantineLog(request_id=req_id, quarantine_id=qid_opt, error_count=1, chat_scope=chat_scope, turn=turn_opt)
                return 422, {"ok": False, "error": p_res.get("error", "Part stage failed.")}
            part_results.append(p_res)
            if p_res.get("assembled"):
                written.append(p_res["rel_path"])
                sha12_map[p_res["rel_path"]] = p_res["sha12"]
        for rel, p_body in parsed["patches"]:
            try:
                patch_obj = json.loads(p_body)
            except ValueError as exc:
                IngestReceiptBuilder.emitQuarantineLog(request_id=req_id, quarantine_id=qid_opt, error_count=1, chat_scope=chat_scope, turn=turn_opt)
                return 422, {"ok": False, "error": f"Invalid PATCH JSON for {rel}: {exc}"}
            if not isinstance(patch_obj, dict) or "old" not in patch_obj or "new" not in patch_obj:
                IngestReceiptBuilder.emitQuarantineLog(request_id=req_id, quarantine_id=qid_opt, error_count=1, chat_scope=chat_scope, turn=turn_opt)
                return 422, {"ok": False, "error": f"PATCH for {rel} requires old and new keys."}
            p_res = stager.applySearchReplacePatch(rel, str(patch_obj["old"]), str(patch_obj["new"]), expected_sha12=patch_obj.get("base_sha12"))
            if not p_res.get("ok"):
                IngestReceiptBuilder.emitQuarantineLog(request_id=req_id, quarantine_id=qid_opt, error_count=1, chat_scope=chat_scope, turn=turn_opt)
                return (409 if p_res.get("conflict") else 422), p_res
            written.append(p_res["rel_path"])
            sha12_map[p_res["rel_path"]] = p_res["sha12"]

        todo_res = todo_hook.dispatchCaptureBlocks(raw_text, source_label=source_label, extra_opts=extra_opts)
        resp: Dict[str, Any] = {
            "ok": True, "written_files": written, "sha12": sha12_map,
            "parts": part_results, "todo_plugin": todo_res,
        }
        IngestReceiptBuilder.finalizeIngestResponse(
            paths, resp, request_id=req_id, pre_state=pre_state, written_rels=written,
            channel_by_rel=ch_by_rel, todo_res=todo_res, quarantine_id=qid_opt,
        )
        return 200, resp

    @classmethod
    def executeRunTests(
        cls,
        paths: WorkspacePaths,
        runner: ProcessRunner,
        body: Mapping[str, Any],
    ) -> Tuple[int, Dict[str, Any]]:
        """Run workspace or gemx unit tests via cross-OS ProcessRunner."""
        raw_projs = body.get("projects")
        projects = [str(p) for p in raw_projs] if isinstance(raw_projs, list) and raw_projs else ["chatx"]
        timeout_sec = float(body.get("timeout_sec") or ProcessRunner.DEFAULT_TIMEOUT_SEC)
        use_sandbox = bool(body.get("use_sandbox", True))
        todo_runner = paths.projects_root / "tasks" / "bin" / "run_tests.py"
        if todo_runner.is_file():
            argv = [sys.executable, str(todo_runner), *projects]
        else:
            py_tests = paths.projects_root / "chatx" / "tests" / "python"
            argv = [sys.executable, "-m", "unittest", "discover", "-s", str(py_tests), "-p", "Test*.py"]
        res = runner.run(
            argv,
            cwd=paths.projects_root,
            timeout_sec=timeout_sec,
            use_sandbox=use_sandbox,
        )
        return 200, {"ok": bool(res["ok"]), "projects": projects, "test_result": res}

    @classmethod
    def executeProbe(
        cls,
        paths: WorkspacePaths,
        runner: ProcessRunner,
        body: Mapping[str, Any],
    ) -> Tuple[int, Dict[str, Any]]:
        """Execute allowlisted pipe-free read-only probe commands safely."""
        cmds: List[str] = []
        if isinstance(body.get("commands"), list):
            cmds = [str(c).strip() for c in body["commands"] if str(c).strip()]
        elif body.get("raw_text"):
            for ln in str(body["raw_text"]).splitlines():
                s = ln.strip()
                if s.lower().startswith("cmd:"):
                    cmds.append(s[4:].strip())
        if not cmds or len(cmds) > 24:
            return 400, {"ok": False, "error": "Provide 1..24 probe commands."}

        cwd_rel = str(body.get("cwd") or ".").strip()
        if cwd_rel in ("", "."):
            resolved_cwd = paths.projects_root
        else:
            resolved_cwd, err = paths.resolveSafePath(cwd_rel)
            if err is not None or resolved_cwd is None:
                return 400, {"ok": False, "error": err or "Invalid cwd."}

        timeout_sec = float(body.get("timeout_sec") or 20.0)
        results: List[Dict[str, Any]] = []
        for raw_cmd in cmds:
            if _SHELL_META_RE.search(raw_cmd):
                return 403, {"ok": False, "error": f"Shell metacharacters forbidden: {raw_cmd}"}
            try:
                argv = shlex.split(raw_cmd)
            except ValueError as exc:
                return 400, {"ok": False, "error": f"Invalid command quoting: {exc}"}
            if not argv or Path(argv[0]).name.lower() not in _SAFE_PROBE_BINS:
                return 403, {"ok": False, "error": f"Command not allowlisted: {raw_cmd}"}
            run_res = runner.run(
                argv,
                cwd=resolved_cwd,
                timeout_sec=timeout_sec,
                use_sandbox=bool(body.get("use_sandbox", True)),
            )
            results.append({"command": raw_cmd, **run_res})
        return 200, {"ok": all(r["ok"] for r in results), "results": results}

    @classmethod
    def createServer(
        cls,
        paths: WorkspacePaths,
        host: str = DEFAULT_HOST,
        port: int = DEFAULT_PORT,
        verbose: bool = False,
        stager: Optional[PortableStager] = None,
        runner: Optional[ProcessRunner] = None,
        todo_hook: Optional[TodoPluginHook] = None,
    ) -> ThreadingHTTPServer:
        """Instantiate a ThreadingHTTPServer bound to ChelaX server collaborators."""
        eff_stager = stager or PortableStager(paths)
        eff_runner = runner or ProcessRunner()
        eff_hook = todo_hook or TodoPluginHook(paths)
        bound = type(
            "BoundChelaxBridgeHandler",
            (cls,),
            {
                "paths": paths,
                "stager": eff_stager,
                "runner": eff_runner,
                "todo_hook": eff_hook,
                "verbose": bool(verbose),
            },
        )
        return ThreadingHTTPServer((host, int(port)), bound)

    @classmethod
    def serveForever(
        cls,
        paths: WorkspacePaths,
        host: str = DEFAULT_HOST,
        port: int = DEFAULT_PORT,
        verbose: bool = False,
    ) -> None:
        """Run the ChelaX localhost HTTP bridge daemon until interrupted."""
        paths.ensureDirs()
        srv = cls.createServer(paths, host=host, port=port, verbose=verbose)
        print(
            f"[{cls.SERVER_NAME} v{cls.BRIDGE_VERSION}] Listening on http://{host}:{port} "
            f"(root={paths.projects_root})",
            flush=True,
        )
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            print(f"\n[{cls.SERVER_NAME}] Shutting down cleanly.", flush=True)
        finally:
            srv.server_close()

    def log_message(self, fmt: str, *args: Any) -> None:
        """Suppress noisy default BaseHTTPRequestHandler stderr logging."""
        if self.verbose:
            sys.stderr.write(f"[chelax-http] {fmt % args}\n")

    def _sendCors(self, origin: str) -> None:
        """Write CORS headers for allowed Gemini or extension origins."""
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header(
            "Access-Control-Allow-Headers",
            ", ".join(("Content-Type", *self.CLIENT_HEADERS)),
        )

    def _sendJson(self, status_code: int, payload: Dict[str, Any], origin: str = "") -> None:
        """Serialize UTF-8 JSON response cleanly handling client disconnects."""
        raw = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
        try:
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self._sendCors(origin)
            self.end_headers()
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError):
            return

    def _sendBinary(
        self,
        status_code: int,
        raw_bytes: bytes,
        mime_type: str,
        origin: str = "",
        extra_headers: Optional[Mapping[str, str]] = None,
    ) -> None:
        """Stream raw binary bytes with CORS and nosniff headers."""
        try:
            self.send_response(status_code)
            self.send_header("Content-Type", mime_type or "application/octet-stream")
            self.send_header("Content-Length", str(len(raw_bytes)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            for key, val in (extra_headers or {}).items():
                if key.lower() not in ("content-type", "content-length", "x-content-type-options", "cache-control"):
                    self.send_header(key, str(val))
            self._sendCors(origin)
            self.end_headers()
            self.wfile.write(raw_bytes)
        except (BrokenPipeError, ConnectionResetError):
            return

    def _readJsonBody(self) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        """Read and parse a bounded JSON object POST request body."""
        raw_len = int(self.headers.get("Content-Length") or "0")
        if raw_len <= 0:
            return {}, None
        if raw_len > self.MAX_POST_BYTES:
            return None, f"Payload exceeds {self.MAX_POST_BYTES} byte limit."
        text = self.rfile.read(raw_len).decode("utf-8", errors="replace")
        try:
            parsed = json.loads(text)
        except ValueError as exc:
            return None, f"Invalid JSON body: {exc}"
        if not isinstance(parsed, dict):
            return None, "Request JSON body must be an object."
        return parsed, None

    def do_OPTIONS(self) -> None:
        """Handle CORS preflight OPTIONS requests."""
        ok, code, origin, err = self.checkRequestAuth(self.headers, require_client=False)
        if not ok:
            self._sendJson(code, {"ok": False, "error": err})
            return
        try:
            self.send_response(204)
            self._sendCors(origin)
            self.end_headers()
        except (BrokenPipeError, ConnectionResetError):
            return

    def do_GET(self) -> None:
        """Dispatch GET /ping, /status, /capabilities, /harness, /raw-file, and hooks."""
        ok, code, origin, err = self.checkRequestAuth(self.headers, require_client=False)
        if not ok:
            self._sendJson(code, {"ok": False, "error": err})
            return
        parsed = urlparse(self.path)
        route = parsed.path.rstrip("/") or "/"
        qs = parse_qs(parsed.query)
        if route == "/ping":
            self._sendJson(
                200,
                {
                    "ok": True, "service": "chelax-server", "server_name": self.SERVER_NAME,
                    "version": self.BRIDGE_VERSION, "started_at_ns": int(self.STARTED_AT_NS),
                },
                origin,
            )
            return
        if route == "/status":
            self._sendJson(200, self.buildStatusPayload(self.paths, self.runner, self.todo_hook), origin)
            return
        if route == "/capabilities":
            self._sendJson(
                200,
                {
                    "ok": True, "version": self.BRIDGE_VERSION,
                    "process_runner": self.runner.describeCapabilities(),
                    "todo_plugin": self.todo_hook.describe(),
                },
                origin,
            )
            return
        if route == "/workspace-files":
            self._sendJson(200, self.listWorkspaceFiles(self.paths), origin)
            return
        if route == "/harness":
            st, pay = HarnessRoute.handleGet(self.paths, qs, runner=getattr(self, "harness_runner", None))
            self._sendJson(st, pay, origin)
            return
        if route == "/raw-file":
            rel_val = (qs.get("rel_path") or qs.get("path") or [""])[0]
            meta_flag = str((qs.get("meta") or [""])[0]).strip().lower() in ("1", "true", "yes")
            st, body, hdrs = self.executeRawFile(self.paths, rel_val, meta_only=meta_flag)
            if isinstance(body, bytes):
                self._sendBinary(st, body, hdrs.get("Content-Type", "application/octet-stream"), origin, hdrs)
            else:
                self._sendJson(st, body, origin)
            return
        ext = self.todo_hook.dispatchExtendedGet(route, qs)
        if ext is not None:
            self._sendJson(ext[0], ext[1], origin)
            return
        self._sendJson(404, {"ok": False, "error": f"Unknown endpoint: {route}"}, origin)

    def do_POST(self) -> None:
        """Dispatch host-only /harness and authenticated Mode B POST routes."""
        route = urlparse(self.path).path.rstrip("/") or "/"
        if route == "/harness":
            ok_h, code_h, err_h = HarnessRoute.checkHostOnly(self.headers)
            if not ok_h:
                self._sendJson(code_h, {"ok": False, "error": err_h})
                return
            body, b_err = self._readJsonBody()
            if b_err is not None or body is None:
                self._sendJson(400, {"ok": False, "error": b_err or "Bad JSON"})
                return
            st, pay = HarnessRoute.handlePost(
                self.paths, self.headers, body, runner=getattr(self, "harness_runner", None)
            )
            self._sendJson(st, pay)
            return
        ok, code, origin, err = self.checkRequestAuth(self.headers, require_client=True)
        if not ok:
            self._sendJson(code, {"ok": False, "error": err}, origin)
            return
        body, b_err = self._readJsonBody()
        if b_err is not None or body is None:
            self._sendJson(400, {"ok": False, "error": b_err or "Bad JSON"}, origin)
            return
        if route in ("/read-file", "/read-files"):
            st, pay = self.executeReadFiles(self.paths, body)
        elif route == "/pack":
            st, pay = self.executePack(self.paths, body)
        elif route == "/ingest":
            st, pay = self.executeIngest(self.paths, self.stager, self.todo_hook, body)
        elif route == "/run-tests":
            st, pay = self.executeRunTests(self.paths, self.runner, body)
        elif route == "/probe":
            st, pay = self.executeProbe(self.paths, self.runner, body)
        else:
            ext = self.todo_hook.dispatchExtendedPost(route, body)
            st, pay = ext if ext is not None else (404, {"ok": False, "error": f"Unknown endpoint: {route}"})
        self._sendJson(st, pay, origin)
