"""Cross-OS workspace path normalizer and runtime dir anchor for ChelaX server."""

import re
from pathlib import Path, PurePosixPath
from typing import Optional, Tuple


class WorkspacePaths:
    """Normalizes PurePosixPath inputs to native Paths contained in workspace root."""

    DEFAULT_SERVER_SUBDIR = ("chatx", "data", "server")
    FORBIDDEN_BASENAMES = frozenset({".exec_auth_token"})
    _DRIVE_PREFIX_RE = re.compile(r"^[A-Za-z]:")
    _SCOPE_SAFE_RE = re.compile(r"[^A-Za-z0-9_.-]+")

    def __init__(
        self,
        projects_root: Optional[Path | str] = None,
        scope_id: Optional[str] = None,
    ) -> None:
        """Anchor workspace root via __file__ or explicit override."""
        if projects_root is None:
            default_root = Path(__file__).resolve().parents[6]
            self.projects_root: Path = default_root
        else:
            self.projects_root = Path(projects_root).expanduser().resolve()
        self.scope_id: Optional[str] = self.sanitizeScopeId(scope_id)

    @classmethod
    def sanitizeScopeId(cls, raw_scope: Optional[str]) -> Optional[str]:
        """Normalize a session or tab scope ID into a safe shard folder name."""
        if raw_scope is None:
            return None
        cleaned = str(raw_scope).strip()
        if not cleaned:
            return None
        slug = cls._SCOPE_SAFE_RE.sub("_", cleaned).strip("._-")
        if not slug or slug in (".", ".."):
            return None
        return slug[:64]

    def withScope(self, scope_id: Optional[str]) -> "WorkspacePaths":
        """Return a WorkspacePaths view bound to the normalized scope_id."""
        return WorkspacePaths(
            projects_root=self.projects_root,
            scope_id=scope_id,
        )

    @classmethod
    def normalizeRelPath(cls, raw_rel: str) -> Tuple[Optional[str], Optional[str]]:
        """Validate and normalize a workspace-relative POSIX path string."""
        if not isinstance(raw_rel, str):
            return None, "Relative path must be a string."
        raw = raw_rel.strip()
        if not raw or "\x00" in raw:
            return None, "Relative path is empty or contains NUL bytes."
        if raw.startswith(("/", "\\", "~")):
            return None, f"Absolute or home-relative path rejected: {raw}"
        if cls._DRIVE_PREFIX_RE.match(raw):
            return None, f"Drive-prefixed path rejected: {raw}"
        if "\\" in raw:
            return None, f"Backslash path separator rejected: {raw}"

        posix_path = PurePosixPath(raw)
        parts = [p for p in posix_path.parts if p not in ("", ".")]
        if not parts:
            return None, f"Relative path resolves to workspace root: {raw}"
        for part in parts:
            if part == ".." or ":" in part:
                return None, f"Unsafe path segment rejected: {raw}"
            if part.lower() in cls.FORBIDDEN_BASENAMES:
                return None, f"Forbidden secret path rejected: {raw}"
        return PurePosixPath(*parts).as_posix(), None

    def resolveSafePath(self, raw_rel: str) -> Tuple[Optional[Path], Optional[str]]:
        """Resolve a PurePosixPath inside projects_root or metaxy/bin."""
        norm_rel, err = self.normalizeRelPath(raw_rel)
        if err is not None or norm_rel is None:
            return None, err
        root_resolved = self.projects_root.resolve()
        m_link = self.projects_root / "metaxy"
        is_mbin = norm_rel.startswith("metaxy/bin/") and m_link.is_symlink()
        allow_root = (
            (m_link / "bin").resolve(strict=False)
            if is_mbin
            else root_resolved
        )
        native_candidate = root_resolved.joinpath(*PurePosixPath(norm_rel).parts)
        try:
            resolved = native_candidate.resolve(strict=False)
        except OSError as exc:
            return None, f"Unable to resolve path {norm_rel}: {exc}"
        if not resolved.is_relative_to(allow_root):
            return None, f"Path escapes workspace root: {norm_rel}"
        if resolved == allow_root:
            return None, f"Path cannot target workspace root directly: {norm_rel}"
        return resolved, None

    def formatRel(self, path: Path | str) -> str:
        """Return workspace-relative POSIX path inside root or metaxy/bin."""
        target = Path(path).resolve(strict=False)
        root = self.projects_root.resolve()
        if target.is_relative_to(root):
            return target.relative_to(root).as_posix()
        m_link = self.projects_root / "metaxy"
        if m_link.is_symlink():
            m_bin = (m_link / "bin").resolve(strict=False)
            if target != m_bin and target.is_relative_to(m_bin):
                return f"metaxy/bin/{target.relative_to(m_bin).as_posix()}"
        return target.as_posix()

    def serverDataDir(self) -> Path:
        """Return chatx/data/server runtime directory anchored under root."""
        return self.projects_root.joinpath(*self.DEFAULT_SERVER_SUBDIR)

    def partialFilesDir(self) -> Path:
        """Return active partial_files directory for PART=k/N staging."""
        base = self.serverDataDir() / "partial_files"
        if self.scope_id:
            return base / self.scope_id
        return base

    def packsDir(self) -> Path:
        """Return transient pack staging directory under chatx/data/server."""
        return self.serverDataDir() / "packs"

    def logsDir(self) -> Path:
        """Return daemon log directory under chatx/data/server."""
        return self.serverDataDir() / "logs"

    def pidFilePath(self) -> Path:
        """Return ChelaX server PID file path under chatx/data/server."""
        return self.serverDataDir() / "chelax_server.pid"

    def ensureDirs(self) -> None:
        """Create runtime directories under chatx/data/server idempotently."""
        for directory in (
            self.serverDataDir(),
            self.partialFilesDir(),
            self.packsDir(),
            self.logsDir(),
        ):
            directory.mkdir(parents=True, exist_ok=True)
