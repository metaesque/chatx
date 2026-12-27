"""Unit tests for mxy.chatx.server.WorkspacePaths."""

import sys
import tempfile
import unittest
from pathlib import Path

_GEMX_LIB = Path(__file__).resolve().parents[5] / "lib" / "python"
if _GEMX_LIB.is_dir() and str(_GEMX_LIB) not in sys.path:
    sys.path.insert(0, str(_GEMX_LIB))

from mxy.chatx import server  # WorkspacePaths  # noqa: E402


class TestWorkspacePaths(unittest.TestCase):
    """Tests PurePosixPath normalization, containment, and runtime dir layout."""

    def test_normalizeRelPath_export(self) -> None:
        """Repeated package lookups return WorkspacePaths class, not module."""
        first = server.WorkspacePaths
        second = server.WorkspacePaths
        self.assertIs(first, second)
        self.assertIsInstance(first, type)
        norm, err = second.normalizeRelPath("chatx/Makefile")
        self.assertIsNone(err)
        self.assertEqual(norm, "chatx/Makefile")

    def test_normalizeRelPath_posix(self) -> None:
        """Normalizes clean relative POSIX paths and strips redundant dots."""
        norm, err = server.WorkspacePaths.normalizeRelPath("./chatx/bin/chatx_ctl.py")
        self.assertIsNone(err)
        self.assertEqual(norm, "chatx/bin/chatx_ctl.py")

    def test_normalizeRelPath_rejects(self) -> None:
        """Rejects traversal, drive letters, backslashes, absolute, and secrets."""
        bad_inputs = (
            "",
            "../etc/passwd",
            "chatx/../tasks/bin/x.py",
            "/abs/path.py",
            "~/secret.txt",
            "C:/Windows/System32/cmd.exe",
            "gemx\\bin\\win.py",
            "tasks/data/.exec_auth_token",
            "chatx/foo\x00bar.py",
        )
        for bad in bad_inputs:
            norm, err = server.WorkspacePaths.normalizeRelPath(bad)
            self.assertIsNone(norm, f"Expected None for {bad!r}")
            self.assertIsNotNone(err, f"Expected error for {bad!r}")

    def test_resolveSafePath_contained(self) -> None:
        """Resolves POSIX relative path to native Path inside projects_root."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            resolved, err = wp.resolveSafePath("chatx/docs/INSTALL_FRIENDS.md")
            self.assertIsNone(err)
            self.assertEqual(resolved, root / "chatx" / "docs" / "INSTALL_FRIENDS.md")
            self.assertEqual(wp.formatRel(resolved), "chatx/docs/INSTALL_FRIENDS.md")

    def test_resolveSafePath_symlink(self) -> None:
        """Rejects symlinks escaping projects_root."""
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as ext:
            root = Path(tmp).resolve()
            outside = Path(ext).resolve()
            escape_link = root / "chatx" / "escape"
            escape_link.parent.mkdir(parents=True, exist_ok=True)
            escape_link.symlink_to(outside, target_is_directory=True)
            wp = server.WorkspacePaths(projects_root=root)
            resolved, err = wp.resolveSafePath("chatx/escape/leak.txt")
            self.assertIsNone(resolved)
            self.assertIsNotNone(err)

    def test_resolveSafePath_metaxy(self) -> None:
        """Allows metaxy/bin symlink targets while rejecting metaxy/alpha."""
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as ext:
            root = Path(tmp).resolve()
            ext_root = Path(ext).resolve()
            (ext_root / "bin").mkdir(parents=True, exist_ok=True)
            (root / "metaxy").symlink_to(ext_root, target_is_directory=True)
            wp = server.WorkspacePaths(projects_root=root)

            ok_p, ok_err = wp.resolveSafePath("metaxy/bin/stage2_scanner.py")
            self.assertIsNone(ok_err)
            self.assertEqual(ok_p, ext_root / "bin" / "stage2_scanner.py")
            assert ok_p is not None
            self.assertEqual(wp.formatRel(ok_p), "metaxy/bin/stage2_scanner.py")

            bad_p, bad_err = wp.resolveSafePath("metaxy/alpha/leak.py")
            self.assertIsNone(bad_p)
            self.assertIsNotNone(bad_err)

    def test_sanitizeScopeId_clean(self) -> None:
        """Sanitizes session scope IDs and rejects empty or traversal tokens."""
        self.assertEqual(
            server.WorkspacePaths.sanitizeScopeId("gemx:tab/42"),
            "gemx_tab_42",
        )
        self.assertIsNone(server.WorkspacePaths.sanitizeScopeId("..."))
        self.assertIsNone(server.WorkspacePaths.sanitizeScopeId("   "))

    def test_ensureDirs_layout(self) -> None:
        """Anchors server runtime directories under chatx/data/server with scopes."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root).withScope("tab:7")
            wp.ensureDirs()
            self.assertTrue(wp.serverDataDir().is_dir())
            self.assertTrue(wp.partialFilesDir().is_dir())
            self.assertTrue(wp.packsDir().is_dir())
            self.assertTrue(wp.logsDir().is_dir())
            self.assertEqual(wp.partialFilesDir().name, "tab_7")
            self.assertEqual(wp.pidFilePath().parent, wp.serverDataDir())


if __name__ == "__main__":
    unittest.main()
