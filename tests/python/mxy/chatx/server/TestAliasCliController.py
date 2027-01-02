"""Unit tests for mxy.chatx.server.AliasCliController and chatx_ctl alias CLI."""

from __future__ import annotations

import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[5]
PROJECTS_ROOT = PROJECT_ROOT.parent
for _lib in (
    PROJECT_ROOT / "lib" / "python",
    PROJECTS_ROOT / "core" / "lib" / "python",
):
    if _lib.is_dir() and str(_lib) not in sys.path:
        sys.path.insert(0, str(_lib))

from mxy.chatx import server  # AliasCliController, WorkspacePaths  # noqa: E402


def _loadChatxCtlModule() -> Any:
    """Load chatx/bin/chatx_ctl.py directly for in-process CLI dispatch tests."""
    ctl_path = PROJECT_ROOT / "bin" / "chatx_ctl.py"
    spec = importlib.util.spec_from_file_location("chatx_ctl_mod", ctl_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestAliasCliController(unittest.TestCase):
    """Verify AliasCliController CRUD, validation, formatting, and CLI routing."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        (self.root / "tasks" / "data").mkdir(parents=True, exist_ok=True)
        self.paths = server.WorkspacePaths(projects_root=self.root)
        self.ctrl = server.AliasCliController(self.paths)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_setAlias(self) -> None:
        """Persist bare chat_id, full Gemini URL, @chat:, and tab_id cleanly."""
        r1 = self.ctrl.setAlias("Mods", "mods_chat_1", tab_id=42)
        self.assertTrue(r1["ok"])
        self.assertEqual(r1["alias"], "mods")
        self.assertEqual(r1["entry"]["chat_id"], "mods_chat_1")
        self.assertEqual(r1["entry"]["chat_scope"], "/app/mods_chat_1")
        self.assertEqual(r1["entry"]["tab_id"], 42)
        self.assertTrue(self.ctrl.aliasesPath().is_file())

        r2 = self.ctrl.setAlias(
            "alias:MC", "https://gemini.google.com/u/1/app/mc_99"
        )
        self.assertEqual(r2["alias"], "mc")
        self.assertEqual(r2["entry"]["chat_id"], "mc_99")
        self.assertEqual(r2["entry"]["chat_scope"], "/u/1/app/mc_99")

        r3 = self.ctrl.setAlias("@ops", "@transcript:ops_7")
        self.assertEqual(r3["entry"]["chat_id"], "ops_7")
        self.assertEqual(r3["entry"]["chat_scope"], "/app/ops_7")

        persisted = json.loads(
            self.ctrl.aliasesPath().read_text(encoding="utf-8")
        )
        self.assertEqual(persisted["schema_version"], 1)
        self.assertEqual(sorted(persisted["aliases"].keys()), ["mc", "mods", "ops"])

    def test_normalizeSlug(self) -> None:
        """Reject reserved targets, empty names, and invalid slug syntax."""
        for bad in ("", "current", "new", "window", "9abc", "a..b", "../x"):
            with self.assertRaises(ValueError):
                server.AliasCliController.normalizeSlug(bad)
        self.assertEqual(
            server.AliasCliController.normalizeSlug("alias:Sprint-1"), "sprint-1"
        )

    def test_removeAlias(self) -> None:
        """Remove bound alias and report removed=False when already absent."""
        self.ctrl.setAlias("mods", "mods_1")
        rm1 = self.ctrl.removeAlias("alias:mods")
        self.assertTrue(rm1["ok"])
        self.assertTrue(rm1["removed"])
        self.assertEqual(self.ctrl.listAliases()["count"], 0)

        rm2 = self.ctrl.removeAlias("mods")
        self.assertTrue(rm2["ok"])
        self.assertFalse(rm2["removed"])

    def test_formatTable(self) -> None:
        """Render deterministic fixed-width ASCII table for alias list."""
        empty_txt = server.AliasCliController.formatTable({})
        self.assertTrue("No chat aliases configured." in empty_txt)
        self.ctrl.setAlias("mods", "mods_chat", tab_id=12)
        self.ctrl.setAlias("mc", "/u/1/app/mc_chat")
        tbl = server.AliasCliController.formatTable(self.ctrl.loadAliases())
        lines = tbl.splitlines()
        self.assertTrue(lines[0].startswith("ALIAS"))
        self.assertTrue("mc" in lines[2] and "/u/1/app/mc_chat" in lines[2])
        self.assertTrue("mods" in lines[3] and "12" in lines[3])

    def test_flow_chatxCtlAlias(self) -> None:
        """Dispatch chatx_ctl.py alias set, list, rm with leading/trailing flags."""
        ctl = _loadChatxCtlModule()
        root_arg = ["--projects-root", str(self.root)]

        out_set = io.StringIO()
        rc_set = ctl.main(
            [*root_arg, "alias", "set", "mods", "mods_42", "--tab-id", "77", "--json"],
            stdout=out_set,
        )
        self.assertEqual(rc_set, 0)
        set_pay = json.loads(out_set.getvalue())
        self.assertTrue(set_pay["ok"])
        self.assertEqual(set_pay["entry"]["chat_scope"], "/app/mods_42")
        self.assertEqual(set_pay["entry"]["tab_id"], 77)

        out_list = io.StringIO()
        rc_list = ctl.main(["alias", "list", *root_arg], stdout=out_list)
        self.assertEqual(rc_list, 0)
        list_txt = out_list.getvalue()
        self.assertTrue("ALIAS" in list_txt and "mods_42" in list_txt)

        out_json = io.StringIO()
        rc_json = ctl.main(["--json", *root_arg, "alias", "list"], stdout=out_json)
        self.assertEqual(rc_json, 0)
        self.assertEqual(json.loads(out_json.getvalue())["count"], 1)

        out_bad = io.StringIO()
        rc_bad = ctl.main(
            [*root_arg, "alias", "set", "new", "bad_1", "--json"],
            stdout=out_bad,
        )
        self.assertEqual(rc_bad, 1)
        bad_pay = json.loads(out_bad.getvalue())
        self.assertFalse(bad_pay["ok"])
        self.assertTrue("Reserved target" in bad_pay["error"])

        out_rm = io.StringIO()
        rc_rm = ctl.main([*root_arg, "alias", "rm", "mods"], stdout=out_rm)
        self.assertEqual(rc_rm, 0)
        self.assertTrue("Removed alias:mods" in out_rm.getvalue())

    def test_flow_zeroTasksImport(self) -> None:
        """Ensure AliasCliController has zero mxy.tasks cross-project imports."""
        src_path = (
            PROJECT_ROOT
            / "lib"
            / "python"
            / "mxy"
            / "chatx"
            / "server"
            / "AliasCliController.py"
        )
        src = src_path.read_text(encoding="utf-8")
        self.assertFalse("mxy.tasks" in src)
        self.assertIs(
            getattr(server, "AliasCliController"), server.AliasCliController
        )


if __name__ == "__main__":
    unittest.main()
