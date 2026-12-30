"""Cross-OS UTF-8 LF atomic file stager, patcher, and PART=k/N assembler."""

import hashlib
import json
import os
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .WorkspacePaths import WorkspacePaths


class PortableStager:
    """Stages workspace files atomically with explicit UTF-8 and LF endings."""

    def __init__(self, paths: WorkspacePaths, backup: bool = True) -> None:
        """Bind WorkspacePaths and optional .bak backup creation."""
        self.paths: WorkspacePaths = paths
        self.backup: bool = bool(backup)

    @classmethod
    def normalizeText(cls, raw_text: str) -> str:
        """Strip UTF-8 BOM and normalize CRLF and CR line endings to LF."""
        text = str(raw_text)
        if text.startswith("\ufeff"):
            text = text[1:]
        return text.replace("\r\n", "\n").replace("\r", "\n")

    @classmethod
    def computeSha12(cls, text: str) -> str:
        """Return 12-char lowercase hex SHA-256 of LF-normalized UTF-8 text."""
        norm = cls.normalizeText(text)
        return hashlib.sha256(norm.encode("utf-8")).hexdigest()[:12]

    @classmethod
    def computeFileSha12(cls, path: Path) -> Optional[str]:
        """Return 12-char LF-normalized SHA-256 of an on-disk file, or None."""
        if not path.is_file():
            return None
        raw = path.read_text(encoding="utf-8", errors="replace")
        return cls.computeSha12(raw)

    def _writeAtomicRaw(self, target: Path, norm_text: str) -> None:
        """Write LF-normalized UTF-8 text via temp file and os.replace."""
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: Optional[Path] = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                newline="\n",
                dir=str(target.parent),
                prefix=f".{target.name}.",
                suffix=".tmp",
                delete=False,
            ) as handle:
                handle.write(norm_text)
                handle.flush()
                os.fsync(handle.fileno())
                tmp_path = Path(handle.name)
            os.replace(tmp_path, target)
            tmp_path = None
        finally:
            if tmp_path is not None and tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass

    def writeTextAtomic(
        self,
        target: Path,
        content: str,
        create_backup: Optional[bool] = None,
    ) -> str:
        """Write UTF-8 LF text atomically with optional .bak and return SHA-12."""
        norm_text = self.normalizeText(content)
        prompts_root = (self.paths.projects_root / "config" / "prompts").resolve()
        in_prompts = target.resolve().is_relative_to(prompts_root)
        do_backup = (
            False
            if in_prompts
            else (self.backup if create_backup is None else bool(create_backup))
        )
        bak_path = target.with_name(f"{target.name}.bak")
        if in_prompts and bak_path.is_file():
            bak_path.unlink(missing_ok=True)
        elif do_backup and target.is_file():
            prior = self.normalizeText(
                target.read_text(encoding="utf-8", errors="replace")
            )
            self._writeAtomicRaw(bak_path, prior)
        self._writeAtomicRaw(target, norm_text)
        return self.computeSha12(norm_text)

    def stageFiles(self, entries: Sequence[Tuple[str, str]]) -> Dict[str, Any]:
        """Validate all paths first, then atomically write UTF-8 LF files."""
        resolved_items: List[Tuple[str, Path, str]] = []
        for raw_rel, content in entries:
            norm_rel, err = self.paths.normalizeRelPath(raw_rel)
            if err is not None or norm_rel is None:
                return {"ok": False, "error": err or "Invalid path", "written": []}
            target, res_err = self.paths.resolveSafePath(norm_rel)
            if res_err is not None or target is None:
                return {"ok": False, "error": res_err or "Unsafe path", "written": []}
            resolved_items.append((norm_rel, target, content))

        written: List[str] = []
        sha12_map: Dict[str, str] = {}
        for norm_rel, target, content in resolved_items:
            digest = self.writeTextAtomic(target, content)
            written.append(norm_rel)
            sha12_map[norm_rel] = digest
        return {"ok": True, "written": written, "sha12": sha12_map}

    def applySearchReplacePatch(
        self,
        rel_path: str,
        old_text: str,
        new_text: str,
        expected_sha12: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Apply a unique LF-normalized search-and-replace patch atomically."""
        norm_rel, err = self.paths.normalizeRelPath(rel_path)
        if err is not None or norm_rel is None:
            return {"ok": False, "error": err or "Invalid path"}
        target, res_err = self.paths.resolveSafePath(norm_rel)
        if res_err is not None or target is None:
            return {"ok": False, "error": res_err or "Unsafe path"}
        if not target.is_file():
            return {"ok": False, "error": f"Target file does not exist: {norm_rel}"}

        current = self.normalizeText(
            target.read_text(encoding="utf-8", errors="replace")
        )
        cur_sha = self.computeSha12(current)
        if expected_sha12 and cur_sha != expected_sha12.strip().lower()[:12]:
            return {
                "ok": False,
                "conflict": True,
                "error": f"Base SHA-12 mismatch for {norm_rel}",
                "disk_sha12": cur_sha,
            }

        needle = self.normalizeText(old_text)
        replacement = self.normalizeText(new_text)
        occurrences = current.count(needle)
        if occurrences != 1:
            return {
                "ok": False,
                "error": f"Patch target matched {occurrences} times in {norm_rel}",
            }
        updated = current.replace(needle, replacement, 1)
        new_sha = self.writeTextAtomic(target, updated)
        return {"ok": True, "rel_path": norm_rel, "sha12": new_sha}

    def _partFilePath(self, norm_rel: str) -> Path:
        """Return deterministic .part.json buffer path for norm_rel."""
        key = hashlib.sha256(norm_rel.encode("utf-8")).hexdigest()[:16]
        return self.paths.partialFilesDir() / f"{key}.part.json"

    def stagePart(
        self,
        rel_path: str,
        part_index: int,
        total_parts: int,
        body: str,
    ) -> Dict[str, Any]:
        """Stage a 1-based PART=k/N chunk and assemble atomically once complete."""
        if total_parts < 2 or part_index < 1 or part_index > total_parts:
            return {
                "ok": False,
                "error": f"Invalid PART={part_index}/{total_parts} bounds.",
            }
        norm_rel, err = self.paths.normalizeRelPath(rel_path)
        if err is not None or norm_rel is None:
            return {"ok": False, "error": err or "Invalid path"}
        target, res_err = self.paths.resolveSafePath(norm_rel)
        if res_err is not None or target is None:
            return {"ok": False, "error": res_err or "Unsafe path"}

        buf_path = self._partFilePath(norm_rel)
        record: Dict[str, Any] = {
            "rel_path": norm_rel,
            "total_parts": int(total_parts),
            "parts": {},
        }
        if buf_path.is_file():
            try:
                loaded = json.loads(buf_path.read_text(encoding="utf-8"))
                if (
                    isinstance(loaded, dict)
                    and loaded.get("rel_path") == norm_rel
                    and int(loaded.get("total_parts", 0)) == int(total_parts)
                    and isinstance(loaded.get("parts"), dict)
                ):
                    record = loaded
            except (OSError, ValueError):
                pass

        record["parts"][str(int(part_index))] = self.normalizeText(body)
        received = sorted(int(k) for k in record["parts"].keys())
        if len(received) == int(total_parts):
            assembled = "".join(
                record["parts"][str(idx)] for idx in range(1, int(total_parts) + 1)
            )
            sha12 = self.writeTextAtomic(target, assembled)
            if buf_path.is_file():
                buf_path.unlink()
            return {
                "ok": True,
                "assembled": True,
                "rel_path": norm_rel,
                "sha12": sha12,
                "total_parts": int(total_parts),
            }

        self._writeAtomicRaw(
            buf_path,
            json.dumps(record, indent=2, ensure_ascii=False) + "\n",
        )
        missing = [i for i in range(1, int(total_parts) + 1) if i not in received]
        return {
            "ok": True,
            "assembled": False,
            "rel_path": norm_rel,
            "received_parts": received,
            "missing_parts": missing,
            "total_parts": int(total_parts),
        }

    def inspectPendingParts(self) -> List[Dict[str, Any]]:
        """Return sorted metadata for incomplete PART=k/N buffers in shard."""
        part_dir = self.paths.partialFilesDir()
        if not part_dir.is_dir():
            return []
        pending: List[Dict[str, Any]] = []
        for entry in sorted(part_dir.glob("*.part.json")):
            try:
                data = json.loads(entry.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(data, dict) or not isinstance(data.get("parts"), dict):
                continue
            total = int(data.get("total_parts") or 0)
            received = sorted(int(k) for k in data["parts"].keys())
            missing = [i for i in range(1, total + 1) if i not in received]
            pending.append(
                {
                    "rel_path": str(data.get("rel_path") or ""),
                    "total_parts": total,
                    "received_parts": received,
                    "missing_parts": missing,
                }
            )
        return sorted(pending, key=lambda item: item["rel_path"])

    def prunePendingParts(self, rel_path: Optional[str] = None) -> int:
        """Remove staged partial buffers for one rel_path or the active shard."""
        if rel_path is not None:
            norm_rel, err = self.paths.normalizeRelPath(rel_path)
            if err is not None or norm_rel is None:
                return 0
            buf_path = self._partFilePath(norm_rel)
            if buf_path.is_file():
                buf_path.unlink()
                return 1
            return 0
        part_dir = self.paths.partialFilesDir()
        if not part_dir.is_dir():
            return 0
        removed = 0
        for entry in part_dir.glob("*.part.json"):
            entry.unlink()
            removed += 1
        return removed
