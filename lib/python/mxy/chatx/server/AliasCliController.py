"""Zero-tasks-import CLI controller for symbolic Gemini chat aliases."""

from __future__ import annotations

import argparse
import datetime
import json
import re
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Tuple
from urllib.parse import urlparse

from mxy.core import workspace  # AtomicFileWriter

from .WorkspacePaths import WorkspacePaths


class AliasCliController:
    """Manages tasks/data/.composer_queue/chat_aliases.json for chatx_ctl."""

    SCHEMA_VERSION = 1
    ALIAS_SLUG_RE = re.compile(r"^[a-z][a-z0-9_.-]{0,63}$")
    RESERVED_TARGETS = frozenset(
        {"current", "new", "window", "tab", "scope", "latest", "last_focused"}
    )

    def __init__(self, paths: WorkspacePaths) -> None:
        """Bind WorkspacePaths for zero-CWD chat_aliases.json resolution."""
        self.paths = paths

    @staticmethod
    def utcNowIso() -> str:
        """Return current UTC timestamp formatted as YYYY-MM-DDTHH:MM:SSZ."""
        return datetime.datetime.now(datetime.timezone.utc).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        )

    def aliasesPath(self) -> Path:
        """Return canonical JSON path at tasks/data/.composer_queue/chat_aliases.json."""
        return (
            self.paths.projects_root
            / "tasks"
            / "data"
            / ".composer_queue"
            / "chat_aliases.json"
        )

    @classmethod
    def normalizeSlug(cls, raw_alias: Any) -> str:
        """Validate and normalize an alias slug, rejecting reserved targets."""
        clean = str(raw_alias or "").strip()
        if clean.lower().startswith("alias:"):
            clean = clean[6:].strip()
        elif clean.startswith("@"):
            clean = clean[1:].strip()
        slug = clean.lower()
        if not slug or not cls.ALIAS_SLUG_RE.match(slug) or ".." in slug:
            raise ValueError(
                f"Invalid chat alias {raw_alias!r}; "
                "expected [a-z][a-z0-9_.-]{0,63}."
            )
        if slug in cls.RESERVED_TARGETS:
            raise ValueError(
                f"Reserved target {slug!r} cannot be used as a chat alias."
            )
        return slug

    @staticmethod
    def parseTargetSpec(
        raw_target: Any, tab_id: Optional[Any] = None
    ) -> Tuple[Optional[str], Optional[str], Optional[Any]]:
        """Parse a chat_id, /app/ scope, URL, or @chat: token into fields."""
        s_tid = (
            str(tab_id).strip()
            if tab_id is not None and not isinstance(tab_id, bool)
            else ""
        )
        tid: Optional[Any] = (
            int(s_tid) if s_tid.isdigit() else (tab_id if s_tid else None)
        )
        raw = str(raw_target or "").strip()
        cid: Optional[str] = None
        scope: Optional[str] = None
        if raw.lower().startswith(("http://", "https://")):
            raw = urlparse(raw).path.rstrip("/")
        if raw.lower().startswith("tab:") and raw[4:].strip().isdigit():
            if tid is None:
                tid = int(raw[4:].strip())
        elif raw.startswith("/"):
            scope = raw.rstrip("/") or "/"
        elif raw.lower().startswith(("@chat:", "@transcript:")):
            cid = raw.split(":", 1)[1].strip() or None
        elif raw:
            cid = raw
        if cid and not scope:
            scope = f"/app/{cid}"
        if not cid and scope and "/app/" in scope:
            cid = scope.rsplit("/app/", 1)[-1].strip("/") or None
        if not (cid or scope or tid is not None):
            raise ValueError(
                "Alias target requires a chat_id, /app/<id> scope, URL, or --tab-id."
            )
        return cid, scope, tid

    @classmethod
    def _normalizeSavedEntry(
        cls, slug: str, val: Any
    ) -> Optional[Dict[str, Any]]:
        if isinstance(val, str) and val.strip():
            cid, scope, _ = cls.parseTargetSpec(val.strip())
            return {
                "alias": slug,
                "chat_id": cid,
                "chat_scope": scope,
                "tab_id": None,
                "updated_at": "",
            }
        if not isinstance(val, Mapping):
            return None
        cid = str(val["chat_id"]).strip() if val.get("chat_id") else None
        scope = (
            str(val["chat_scope"]).strip()
            if val.get("chat_scope")
            else (f"/app/{cid}" if cid else None)
        )
        if not cid and scope and "/app/" in scope:
            cid = scope.rsplit("/app/", 1)[-1].strip("/") or None
        r_tid = val.get("tab_id")
        tid = (
            int(str(r_tid))
            if r_tid is not None
            and not isinstance(r_tid, bool)
            and str(r_tid).isdigit()
            else r_tid
        )
        if not (cid or scope or tid is not None):
            return None
        return {
            "alias": slug,
            "chat_id": cid,
            "chat_scope": scope,
            "tab_id": tid,
            "updated_at": str(val.get("updated_at") or ""),
        }

    def loadAliases(self) -> Dict[str, Dict[str, Any]]:
        """Load and sanitize persisted symbolic chat aliases from disk."""
        a_path = self.aliasesPath()
        if not a_path.is_file():
            return {}
        try:
            raw = json.loads(a_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        src = (
            raw.get("aliases")
            if isinstance(raw, dict) and isinstance(raw.get("aliases"), dict)
            else raw
        )
        if not isinstance(src, dict):
            return {}
        out: Dict[str, Dict[str, Any]] = {}
        for key, val in src.items():
            slug = str(key or "").strip().lower()
            if (
                not slug
                or not self.ALIAS_SLUG_RE.match(slug)
                or slug in self.RESERVED_TARGETS
            ):
                continue
            entry = self._normalizeSavedEntry(slug, val)
            if entry is not None:
                out[slug] = entry
        return dict(sorted(out.items()))

    def saveAliases(self, aliases: Mapping[str, Dict[str, Any]]) -> None:
        """Atomically persist aliases map to chat_aliases.json."""
        a_path = self.aliasesPath()
        a_path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "schema_version": self.SCHEMA_VERSION,
            "updated_at": self.utcNowIso(),
            "aliases": dict(sorted(aliases.items())),
        }
        workspace.AtomicFileWriter.write_json_atomic(a_path, payload)

    def listAliases(self) -> Dict[str, Any]:
        """Return structured payload listing all persisted symbolic aliases."""
        aliases = self.loadAliases()
        return {
            "ok": True,
            "action": "list",
            "path": str(self.aliasesPath()),
            "count": len(aliases),
            "aliases": aliases,
        }

    def setAlias(
        self,
        alias: str,
        target: str = "",
        tab_id: Optional[Any] = None,
    ) -> Dict[str, Any]:
        """Bind or update a symbolic alias and persist atomically."""
        slug = self.normalizeSlug(alias)
        cid, scope, tid = self.parseTargetSpec(target, tab_id=tab_id)
        entry = {
            "alias": slug,
            "chat_id": cid,
            "chat_scope": scope,
            "tab_id": tid,
            "updated_at": self.utcNowIso(),
        }
        aliases = self.loadAliases()
        aliases[slug] = entry
        self.saveAliases(aliases)
        return {
            "ok": True,
            "action": "set",
            "alias": slug,
            "entry": dict(entry),
            "path": str(self.aliasesPath()),
            "count": len(aliases),
            "aliases": aliases,
        }

    def removeAlias(self, alias: str) -> Dict[str, Any]:
        """Remove a symbolic alias from chat_aliases.json."""
        slug = self.normalizeSlug(alias)
        aliases = self.loadAliases()
        removed = aliases.pop(slug, None) is not None
        if removed:
            self.saveAliases(aliases)
        return {
            "ok": True,
            "action": "rm",
            "alias": slug,
            "removed": removed,
            "path": str(self.aliasesPath()),
            "count": len(aliases),
            "aliases": aliases,
        }

    def dispatch(self, ns: argparse.Namespace) -> Dict[str, Any]:
        """Dispatch parsed chatx_ctl.py alias list|set|rm namespace."""
        sub = str(getattr(ns, "alias_command", "") or "list").strip().lower()
        try:
            if sub == "list":
                return self.listAliases()
            if sub == "set":
                return self.setAlias(
                    alias=str(getattr(ns, "name", "") or ""),
                    target=str(getattr(ns, "target", "") or ""),
                    tab_id=getattr(ns, "tab_id", None),
                )
            if sub in ("rm", "remove", "unalias", "delete"):
                return self.removeAlias(
                    alias=str(getattr(ns, "name", "") or "")
                )
            return {"ok": False, "action": sub, "error": f"Unknown alias action: {sub}"}
        except ValueError as exc:
            return {"ok": False, "action": sub, "error": str(exc)}

    @classmethod
    def formatTable(cls, aliases: Mapping[str, Mapping[str, Any]]) -> str:
        """Render deterministic fixed-width ASCII table for persisted aliases."""
        if not aliases:
            return "No chat aliases configured.\n"
        rows: List[Tuple[str, str, str, str]] = []
        for slug in sorted(aliases.keys()):
            rec = aliases[slug]
            rows.append(
                (
                    slug,
                    str(rec.get("chat_id") or "-"),
                    str(rec.get("chat_scope") or "-"),
                    str(rec.get("tab_id")) if rec.get("tab_id") is not None else "-",
                )
            )
        headers = ("ALIAS", "CHAT_ID", "CHAT_SCOPE", "TAB_ID")
        widths = [
            max(len(headers[i]), max(len(r[i]) for r in rows))
            for i in range(4)
        ]
        fmt_row = lambda cols: "  ".join(
            cols[i].ljust(widths[i]) for i in range(4)
        ).rstrip()
        lines = [
            fmt_row(headers),
            fmt_row(tuple("-" * w for w in widths)),
            *(fmt_row(r) for r in rows),
        ]
        return "\n".join(lines) + "\n"

    @classmethod
    def formatHuman(cls, payload: Mapping[str, Any]) -> str:
        """Render human-readable output for alias list, set, or rm."""
        if not payload.get("ok"):
            return f"chatx_ctl alias error: {payload.get('error')}\n"
        action = str(payload.get("action") or "list")
        if action == "list":
            return cls.formatTable(payload.get("aliases") or {})
        if action == "set":
            entry = payload.get("entry") or {}
            scope = entry.get("chat_scope") or entry.get("chat_id") or "-"
            tab_sfx = (
                f" (tab_id={entry['tab_id']})"
                if entry.get("tab_id") is not None
                else ""
            )
            return f"Bound alias:{payload.get('alias')} -> {scope}{tab_sfx}\n"
        if action == "rm":
            slug = payload.get("alias")
            if payload.get("removed"):
                return f"Removed alias:{slug}\n"
            return f"Alias alias:{slug} was not bound.\n"
        return f"chatx_ctl alias {action}: ok\n"

    @classmethod
    def registerSubparser(
        cls,
        subparsers: Any,
        shared_parent: argparse.ArgumentParser,
    ) -> argparse.ArgumentParser:
        """Register the 'alias list|set|rm' subcommand tree on chatx_ctl.py."""
        ap = subparsers.add_parser(
            "alias",
            parents=[shared_parent],
            help="List, bind, or remove persistent symbolic Gemini chat aliases.",
        )
        asub = ap.add_subparsers(dest="alias_command", required=True)
        asub.add_parser(
            "list",
            parents=[shared_parent],
            help="List all configured symbolic chat aliases.",
        )
        p_set = asub.add_parser(
            "set",
            parents=[shared_parent],
            help="Bind an alias slug to a Gemini chat_id, /app/ scope, or URL.",
        )
        p_set.add_argument("name", help="Alias slug (e.g. mods or mc).")
        p_set.add_argument(
            "target",
            nargs="?",
            default="",
            help="Gemini chat_id, /app/<id> scope, full URL, or @chat:<id>.",
        )
        p_set.add_argument(
            "--tab-id",
            dest="tab_id",
            default=None,
            help="Optional Chrome tab_id to associate with the alias.",
        )
        p_rm = asub.add_parser(
            "rm",
            parents=[shared_parent],
            help="Remove a persisted symbolic chat alias.",
        )
        p_rm.add_argument("name", help="Alias slug to remove.")
        return ap
