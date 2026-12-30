"""Unit tests for mxy.chatx.server.PortableStager."""

import sys
import tempfile
import unittest
from pathlib import Path

_GEMX_LIB = Path(__file__).resolve().parents[5] / "lib" / "python"
if _GEMX_LIB.is_dir() and str(_GEMX_LIB) not in sys.path:
    sys.path.insert(0, str(_GEMX_LIB))

from mxy.chatx import server  # PortableStager, WorkspacePaths  # noqa: E402


class TestPortableStager(unittest.TestCase):
    """Tests UTF-8 LF atomic staging, SHA-12 digests, patching, and PART assembly."""

    def test_normalizeText_crlf(self) -> None:
        """Strips UTF-8 BOM and normalizes CRLF and CR line endings to LF."""
        raw = "\ufeffline1\r\nline2\rline3\n"
        self.assertEqual(
            server.PortableStager.normalizeText(raw),
            "line1\nline2\nline3\n",
        )

    def test_computeSha12_stable(self) -> None:
        """Produces identical SHA-12 digests across CRLF and LF inputs."""
        lf_sha = server.PortableStager.computeSha12("alpha\nbeta\n")
        crlf_sha = server.PortableStager.computeSha12("\ufeffalpha\r\nbeta\r\n")
        self.assertEqual(len(lf_sha), 12)
        self.assertEqual(lf_sha, crlf_sha)

    def test_writeTextAtomic_lf(self) -> None:
        """Writes raw LF bytes on disk and creates .bak backup on overwrite."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            stager = server.PortableStager(wp, backup=True)
            target = root / "chatx" / "sample.txt"
            sha1 = stager.writeTextAtomic(target, "first\r\nline\r\n")
            self.assertEqual(target.read_bytes(), b"first\nline\n")
            self.assertEqual(stager.computeFileSha12(target), sha1)

            sha2 = stager.writeTextAtomic(target, "second\r\nline\r\n")
            self.assertNotEqual(sha1, sha2)
            self.assertEqual(target.read_bytes(), b"second\nline\n")
            bak = target.with_name("sample.txt.bak")
            self.assertTrue(bak.is_file())
            self.assertEqual(bak.read_bytes(), b"first\nline\n")

    def test_writeTextAtomic_prompts(self) -> None:
        """Omits .bak backups and clears stale .bak files under config/prompts."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            stager = server.PortableStager(wp, backup=True)
            prof = root / "config" / "prompts" / "profiles" / "local_farm.md"
            stager.writeTextAtomic(prof, "# v1\n")
            stale_bak = prof.with_name("local_farm.md.bak")
            stale_bak.write_text("# old\n", encoding="utf-8")
            stager.writeTextAtomic(prof, "# v2\n")
            self.assertEqual(prof.read_bytes(), b"# v2\n")
            self.assertFalse(stale_bak.exists())

    def test_stageFiles_atomic(self) -> None:
        """Validates all entries before writing so bad paths write zero files."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            stager = server.PortableStager(wp)
            bad_res = stager.stageFiles(
                [("chatx/ok.txt", "ok\n"), ("../escape.txt", "bad\n")]
            )
            self.assertFalse(bad_res["ok"])
            self.assertFalse((root / "chatx" / "ok.txt").exists())

            ok_res = stager.stageFiles([("chatx/a.txt", "a\r\n"), ("chatx/b.txt", "b\n")])
            self.assertTrue(ok_res["ok"])
            self.assertEqual(ok_res["written"], ["chatx/a.txt", "chatx/b.txt"])
            self.assertEqual((root / "chatx" / "a.txt").read_bytes(), b"a\n")

    def test_applySearchReplacePatch_guard(self) -> None:
        """Applies unique LF patch and rejects stale base SHA-12 conflicts."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root)
            stager = server.PortableStager(wp)
            stage_res = stager.stageFiles([("chatx/mod.py", "def f():\r\n    return 1\r\n")])
            base_sha = stage_res["sha12"]["chatx/mod.py"]

            conflict = stager.applySearchReplacePatch(
                "chatx/mod.py", "return 1", "return 2", expected_sha12="000000000000"
            )
            self.assertFalse(conflict["ok"])
            self.assertTrue(conflict.get("conflict"))

            patched = stager.applySearchReplacePatch(
                "chatx/mod.py", "return 1", "return 2", expected_sha12=base_sha
            )
            self.assertTrue(patched["ok"])
            self.assertEqual(
                (root / "chatx" / "mod.py").read_bytes(),
                b"def f():\n    return 2\n",
            )

    def test_stagePart_assembly(self) -> None:
        """Stages PART=k/N chunks, reports pending parts, and assembles atomically."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root, scope_id="s1")
            stager = server.PortableStager(wp)

            p1 = stager.stagePart("chatx/big.txt", 1, 2, "part1\r\n")
            self.assertTrue(p1["ok"])
            self.assertFalse(p1["assembled"])
            self.assertEqual(p1["missing_parts"], [2])
            pending = stager.inspectPendingParts()
            self.assertEqual(len(pending), 1)
            self.assertEqual(pending[0]["rel_path"], "chatx/big.txt")

            p2 = stager.stagePart("chatx/big.txt", 2, 2, "part2\r\n")
            self.assertTrue(p2["ok"])
            self.assertTrue(p2["assembled"])
            self.assertEqual((root / "chatx" / "big.txt").read_bytes(), b"part1\npart2\n")
            self.assertEqual(stager.inspectPendingParts(), [])

    def test_prunePendingParts_clears(self) -> None:
        """Removes buffered partial files for a single path or entire shard."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wp = server.WorkspacePaths(projects_root=root, scope_id="s2")
            stager = server.PortableStager(wp)
            stager.stagePart("chatx/x.txt", 1, 3, "x\n")
            stager.stagePart("chatx/y.txt", 1, 2, "y\n")
            self.assertEqual(stager.prunePendingParts("chatx/x.txt"), 1)
            self.assertEqual(len(stager.inspectPendingParts()), 1)
            self.assertEqual(stager.prunePendingParts(), 1)
            self.assertEqual(stager.inspectPendingParts(), [])


if __name__ == "__main__":
    unittest.main()
