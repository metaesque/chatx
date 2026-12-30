"""Standalone 4-bucket ingest receipts and audit logger with zero tasks imports."""

import hashlib
import re
import threading
from pathlib import Path
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from .PortableStager import PortableStager
from .WorkspacePaths import WorkspacePaths


class IngestReceiptBuilder:
    """Computes 4-bucket ingest receipts and emits single-line INGEST_* logs."""

    _REQ_LOCK = threading.Lock()
    _REQ_SEQ = 0
    _CHAT_ID_RE = re.compile(
        r"(?:^|/)(?:u/\d+/)?app/([a-z0-9_-]{6,64})(?:[/?#]|$)", re.I
    )
    _BARE_CHAT_ID_RE = re.compile(r"^[a-z0-9_-]{6,64}$", re.I)

    @classmethod
    def nextRequestId(cls) -> int:
        """Return next process-local monotonic ingest request ID."""
        with cls._REQ_LOCK:
            cls._REQ_SEQ += 1
            return cls._REQ_SEQ

    @classmethod
    def extractChatId(cls, raw_scope_or_id: Any = None) -> str:
        """Extract lowercase Gemini chat_id from URL, /app/ scope, or bare ID."""
        raw = str(raw_scope_or_id or "").strip()
        if not raw:
            return ""
        hit = cls._CHAT_ID_RE.search(raw)
        if hit:
            return hit.group(1).lower()
        if "/" not in raw and cls._BARE_CHAT_ID_RE.match(raw):
            return raw.lower()
        return ""

    @classmethod
    def parseMergeOptions(
        cls, body: Mapping[str, Any]
    ) -> Tuple[Optional[bool], Optional[str], Optional[int]]:
        """Parse tri-state merge_quarantine, quarantine_id, and turn_number."""
        raw_mq = None
        if "merge_quarantine" in body:
            raw_mq = body.get("merge_quarantine")
        elif "mergeQuarantine" in body:
            raw_mq = body.get("mergeQuarantine")
        merge_opt: Optional[bool] = None
        if raw_mq is not None:
            if isinstance(raw_mq, bool):
                merge_opt = raw_mq
            elif isinstance(raw_mq, str):
                low = raw_mq.strip().lower()
                if low in ("true", "1", "yes"):
                    merge_opt = True
                elif low in ("false", "0", "no"):
                    merge_opt = False
            else:
                merge_opt = bool(raw_mq)
        raw_qid = body.get("quarantine_id") or body.get("quarantineId")
        qid = str(raw_qid).strip() if raw_qid not in (None, "") else None
        turn_num: Optional[int] = None
        for key in ("turn_number", "turnNumber", "turn"):
            val = body.get(key)
            if val is not None and not isinstance(val, bool):
                try:
                    parsed = int(str(val).strip())
                    if parsed > 0:
                        turn_num = parsed
                        break
                except (TypeError, ValueError):
                    continue
        return merge_opt, qid, turn_num

    @classmethod
    def _statFile(cls, abs_path: Path) -> Dict[str, Any]:
        """Return LF-normalized SHA-256 hex digest and line count for abs_path."""
        if not abs_path.is_file():
            return {"sha256": None, "lines": 0}
        try:
            raw = abs_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return {"sha256": None, "lines": 0}
        norm = PortableStager.normalizeText(raw)
        sha = hashlib.sha256(norm.encode("utf-8")).hexdigest()
        return {"sha256": sha, "lines": len(norm.splitlines()) if norm else 0}

    @classmethod
    def _formatSha8(cls, sha_val: Optional[str]) -> str:
        """Return 8-hex digest prefix or literal none when absent."""
        clean = str(sha_val or "").strip().lower()
        return clean[:8] if clean else "none"

    @classmethod
    def _formatDelta(cls, delta: int) -> str:
        """Format signed integer line delta string for audit log lines."""
        return f"+{delta}" if delta > 0 else str(int(delta))

    @classmethod
    def _emitLine(
        cls, line: str, emit_fn: Optional[Callable[[str], None]] = None
    ) -> str:
        """Emit one audit log line via emit_fn or stdout and return it."""
        if callable(emit_fn):
            emit_fn(line)
        else:
            print(line, flush=True)
        return line

    @classmethod
    def snapshotPreState(
        cls, paths: WorkspacePaths, rel_paths: Sequence[str]
    ) -> Dict[str, Dict[str, Any]]:
        """Capture pre-write SHA-256 and line counts for workspace rel_paths."""
        snap: Dict[str, Dict[str, Any]] = {}
        for raw_rel in rel_paths:
            norm_rel, err = paths.normalizeRelPath(str(raw_rel or ""))
            if err is not None or norm_rel is None or norm_rel in snap:
                continue
            target, res_err = paths.resolveSafePath(norm_rel)
            if res_err is None and target is not None:
                snap[norm_rel] = cls._statFile(target)
        return snap

    @classmethod
    def buildReceipts(
        cls,
        paths: WorkspacePaths,
        *,
        pre_state: Mapping[str, Mapping[str, Any]],
        written_rels: Sequence[str],
        channel_by_rel: Optional[Mapping[str, str]] = None,
        todo_payload: Optional[Mapping[str, Any]] = None,
        quarantine_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Build disjoint 4-bucket ingest receipts and per-artifact op_receipts."""
        ch_map = dict(channel_by_rel or {})
        todo_p = todo_payload if isinstance(todo_payload, Mapping) else {}
        todo_struct = todo_p.get("structured_records_applied")
        if isinstance(todo_struct, Mapping):
            structured = {
                "total": int(todo_struct.get("total") or 0),
                "counts": dict(todo_struct.get("counts") or {}),
                "ledger_paths": list(todo_struct.get("ledger_paths") or []),
            }
        else:
            structured = {"total": 0, "counts": {}, "ledger_paths": []}
        ledger_set = set(structured["ledger_paths"])

        direct_written: List[str] = []
        promoted_written: List[str] = [
            str(r) for r in (todo_p.get("quarantine_files_promoted") or ()) if str(r).strip()
        ]
        noop_files: List[str] = []
        op_receipts: List[Dict[str, Any]] = []
        seen_ops: set[Tuple[str, str]] = set()

        seen_rels: set[str] = set()
        for raw_rel in written_rels:
            rel = str(raw_rel or "").strip()
            if not rel or rel in seen_rels:
                continue
            seen_rels.add(rel)
            if rel in ledger_set and rel not in ch_map:
                continue
            target, err = paths.resolveSafePath(rel)
            if err is not None or target is None:
                continue
            pre = pre_state.get(rel) or {"sha256": None, "lines": 0}
            post = cls._statFile(target)
            pre_sha, post_sha = pre.get("sha256"), post.get("sha256")
            if post_sha is None:
                continue
            if pre_sha is not None and pre_sha == post_sha:
                noop_files.append(rel)
                rec = {
                    "op": "NOOP", "rel_path": rel,
                    "pre_sha8": cls._formatSha8(pre_sha), "post_sha8": cls._formatSha8(post_sha),
                    "line_delta": 0, "bucket": "noop",
                }
            else:
                op_tag = str(ch_map.get(rel) or "FILE").upper()
                direct_written.append(rel)
                rec = {
                    "op": op_tag, "rel_path": rel,
                    "pre_sha8": cls._formatSha8(pre_sha), "post_sha8": cls._formatSha8(post_sha),
                    "line_delta": int(post.get("lines") or 0) - int(pre.get("lines") or 0),
                    "bucket": "direct",
                }
            op_receipts.append(rec)
            seen_ops.add((rec["op"], rel))

        for item in todo_p.get("op_receipts") or ():
            if not isinstance(item, Mapping):
                continue
            key = (str(item.get("op") or ""), str(item.get("rel_path") or ""))
            if key in seen_ops:
                continue
            seen_ops.add(key)
            op_receipts.append(dict(item))

        eff_qid = quarantine_id or todo_p.get("source_quarantine_id") or todo_p.get("quarantine_id")
        total_mutations = (
            len(direct_written) + len(promoted_written) + int(structured["total"])
        )
        return {
            "direct_files_written": direct_written,
            "quarantine_files_promoted": promoted_written,
            "source_quarantine_id": eff_qid if promoted_written else None,
            "structured_records_applied": structured,
            "noop_identical_files": noop_files,
            "total_mutations": total_mutations,
            "op_receipts": op_receipts,
        }

    @classmethod
    def emitStartLog(
        cls,
        *,
        request_id: Any,
        chat_scope: Optional[str] = None,
        chat_id: Optional[str] = None,
        turn: Optional[Any] = None,
        merge_quarantine: Optional[bool] = None,
        quarantine_id: Optional[str] = None,
        emit_fn: Optional[Callable[[str], None]] = None,
    ) -> str:
        """Emit single-line INGEST_START bridge audit log."""
        eff_chat = cls.extractChatId(chat_id) or cls.extractChatId(chat_scope) or "none"
        mq_lbl = "omitted" if merge_quarantine is None else str(bool(merge_quarantine)).lower()
        qid_lbl = str(quarantine_id or "none").strip() or "none"
        turn_lbl = int(turn) if isinstance(turn, int) and turn > 0 else 0
        line = (
            f"INGEST_START request_id={request_id} chat_id={eff_chat} "
            f"turn={turn_lbl} merge_quarantine={mq_lbl} quarantine_id={qid_lbl}"
        )
        return cls._emitLine(line, emit_fn=emit_fn)

    @classmethod
    def emitCommitLogs(
        cls,
        *,
        request_id: Any,
        receipts: Mapping[str, Any],
        quarantine_id: Optional[str] = None,
        emit_fn: Optional[Callable[[str], None]] = None,
    ) -> List[str]:
        """Emit one INGEST_OP per artifact and a closing INGEST_COMMIT summary."""
        lines: List[str] = []
        for item in receipts.get("op_receipts") or ():
            if not isinstance(item, Mapping):
                continue
            op_line = (
                f"INGEST_OP op={item.get('op')} rel_path={item.get('rel_path')} "
                f"pre_sha8={item.get('pre_sha8', 'none')} "
                f"post_sha8={item.get('post_sha8', 'none')} "
                f"line_delta={cls._formatDelta(int(item.get('line_delta') or 0))}"
            )
            lines.append(cls._emitLine(op_line, emit_fn=emit_fn))
        rec_obj = receipts.get("structured_records_applied") or {}
        rec_n = int(rec_obj.get("total") or 0) if isinstance(rec_obj, Mapping) else 0
        qid_lbl = str(quarantine_id or receipts.get("source_quarantine_id") or "none").strip() or "none"
        commit_line = (
            f"INGEST_COMMIT request_id={request_id} "
            f"total_mutations={int(receipts.get('total_mutations') or 0)} "
            f"direct={len(receipts.get('direct_files_written') or ())} "
            f"promoted={len(receipts.get('quarantine_files_promoted') or ())} "
            f"records={rec_n} noop={len(receipts.get('noop_identical_files') or ())} "
            f"quarantine_id={qid_lbl}"
        )
        lines.append(cls._emitLine(commit_line, emit_fn=emit_fn))
        return lines

    @classmethod
    def emitQuarantineLog(
        cls,
        *,
        request_id: Any,
        quarantine_id: Optional[str] = None,
        staged_count: int = 0,
        error_count: int = 1,
        chat_scope: Optional[str] = None,
        chat_id: Optional[str] = None,
        turn: Optional[Any] = None,
        emit_fn: Optional[Callable[[str], None]] = None,
    ) -> str:
        """Emit single-line INGEST_QUARANTINE audit log on ingest failure."""
        eff_chat = cls.extractChatId(chat_id) or cls.extractChatId(chat_scope) or "none"
        qid_lbl = str(quarantine_id or "none").strip() or "none"
        turn_lbl = int(turn) if isinstance(turn, int) and turn > 0 else 0
        line = (
            f"INGEST_QUARANTINE request_id={request_id} quarantine_id={qid_lbl} "
            f"staged={int(staged_count)} errors={int(error_count)} "
            f"chat_id={eff_chat} turn={turn_lbl}"
        )
        return cls._emitLine(line, emit_fn=emit_fn)

    @classmethod
    def finalizeIngestResponse(
        cls,
        paths: WorkspacePaths,
        payload: Dict[str, Any],
        *,
        request_id: Any,
        pre_state: Mapping[str, Mapping[str, Any]],
        written_rels: Sequence[str],
        channel_by_rel: Optional[Mapping[str, str]] = None,
        todo_res: Optional[Mapping[str, Any]] = None,
        quarantine_id: Optional[str] = None,
        emit_fn: Optional[Callable[[str], None]] = None,
    ) -> Dict[str, Any]:
        """Merge optional todo receipts, attach 4-bucket fields, and emit audit logs."""
        todo_p = (
            todo_res.get("payload")
            if isinstance(todo_res, Mapping) and isinstance(todo_res.get("payload"), Mapping)
            else {}
        )
        receipts = cls.buildReceipts(
            paths,
            pre_state=pre_state,
            written_rels=written_rels,
            channel_by_rel=channel_by_rel,
            todo_payload=todo_p,
            quarantine_id=quarantine_id,
        )
        payload.update(receipts)
        for passthrough in (
            "quarantine_id",
            "promoted_from_quarantine",
            "pending_quarantine",
            "pending_quarantine_warning",
            "merge_quarantine_mode",
        ):
            if passthrough in todo_p and todo_p[passthrough] is not None:
                payload[passthrough] = todo_p[passthrough]
        cls.emitCommitLogs(
            request_id=request_id,
            receipts=receipts,
            quarantine_id=payload.get("quarantine_id") or quarantine_id,
            emit_fn=emit_fn,
        )
        return payload
