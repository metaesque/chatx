"""Unit tests for mxy.chatx.server.IngestReceiptBuilder."""

import importlib
import sys
import tempfile
import unittest
from pathlib import Path
from typing import List

_CHATX_LIB = Path(__file__).resolve().parents[5] / "lib" / "python"
if _CHATX_LIB.is_dir() and str(_CHATX_LIB) not in sys.path:
    sys.path.insert(0, str(_CHATX_LIB))

from mxy.chatx import server  # WorkspacePaths  # noqa: E402

_RECEIPT_MOD = importlib.import_module("mxy.chatx.server.IngestReceiptBuilder")
IngestReceiptBuilder = _RECEIPT_MOD.IngestReceiptBuilder


class TestIngestReceiptBuilder(unittest.TestCase):
    """Tests 4-bucket receipts, INGEST_* audit logs, and zero-tasks isolation."""

    def test_parseMergeOptions(self) -> None:
        """Preserves tri-state merge_quarantine, quarantine_id, and turn_number."""
        self.assertEqual(IngestReceiptBuilder.parseMergeOptions({}), (None, None, None))
        self.assertEqual(
            IngestReceiptBuilder.parseMergeOptions(
                {"merge_quarantine": True, "quarantine_id": "gemx_7_t9_abcdef", "turn_number": 11}
            ),
            (True, "gemx_7_t9_abcdef", 11),
        )
        self.assertEqual(
            IngestReceiptBuilder.parseMergeOptions(
                {"mergeQuarantine": False, "quarantineId": "gemx_7_t21_123456", "turn": "22"}
            ),
            (False, "gemx_7_t21_123456", 22),
        )

    def test_buildReceipts_buckets(self) -> None:
        """Separates direct writes, SHA-identical no-ops, and structured records."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "chatx").mkdir(parents=True)
            same_p = root / "chatx" / "same.txt"
            same_p.write_text("unchanged\n", encoding="utf-8")
            mod_p = root / "chatx" / "mod.txt"
            mod_p.write_text("line1\n", encoding="utf-8")
            wp = server.WorkspacePaths(projects_root=root)

            pre = IngestReceiptBuilder.snapshotPreState(
                wp, ["chatx/same.txt", "chatx/mod.txt", "chatx/new.txt"]
            )
            mod_p.write_text("line1\nline2\nline3\n", encoding="utf-8")
            (root / "chatx" / "new.txt").write_text("fresh\n", encoding="utf-8")

            receipts = IngestReceiptBuilder.buildReceipts(
                wp,
                pre_state=pre,
                written_rels=["chatx/same.txt", "chatx/mod.txt", "chatx/new.txt"],
                channel_by_rel={"chatx/mod.txt": "PATCH", "chatx/new.txt": "FILE"},
                todo_payload={
                    "quarantine_files_promoted": ["chatx/staged.py"],
                    "source_quarantine_id": "gemx_9_t9_abcdef",
                    "structured_records_applied": {
                        "total": 1,
                        "counts": {"MEM": 1},
                        "ledger_paths": ["qs/data/memory/memories.jsonl"],
                    },
                    "op_receipts": [
                        {
                            "op": "OVERLAY_PROMOTE",
                            "rel_path": "chatx/staged.py",
                            "pre_sha8": "none",
                            "post_sha8": "11223344",
                            "line_delta": 5,
                            "bucket": "quarantine",
                        },
                        {
                            "op": "MEM",
                            "rel_path": "qs/data/memory/memories.jsonl",
                            "pre_sha8": "none",
                            "post_sha8": "55667788",
                            "line_delta": 1,
                            "bucket": "structured",
                        },
                    ],
                },
            )
            self.assertEqual(receipts["direct_files_written"], ["chatx/mod.txt", "chatx/new.txt"])
            self.assertEqual(receipts["quarantine_files_promoted"], ["chatx/staged.py"])
            self.assertEqual(receipts["noop_identical_files"], ["chatx/same.txt"])
            self.assertEqual(receipts["structured_records_applied"]["total"], 1)
            self.assertEqual(receipts["total_mutations"], 4)

    def test_finalizeIngestResponse_logs(self) -> None:
        """Emits INGEST_START, INGEST_OP, INGEST_COMMIT, and INGEST_QUARANTINE."""
        logs: List[str] = []
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "chatx").mkdir(parents=True)
            wp = server.WorkspacePaths(projects_root=root)
            pre = IngestReceiptBuilder.snapshotPreState(wp, ["chatx/a.py"])
            (root / "chatx" / "a.py").write_text("X = 1\nY = 2\n", encoding="utf-8")

            IngestReceiptBuilder.emitStartLog(
                request_id=7,
                chat_scope="/u/0/app/chat777777",
                turn=11,
                merge_quarantine=True,
                quarantine_id="gemx_7_t9_abcdef",
                emit_fn=logs.append,
            )
            out = IngestReceiptBuilder.finalizeIngestResponse(
                wp,
                {"ok": True},
                request_id=7,
                pre_state=pre,
                written_rels=["chatx/a.py"],
                channel_by_rel={"chatx/a.py": "FILE"},
                todo_res={"payload": {"pending_quarantine_warning": "1 staged file"}},
                quarantine_id="gemx_7_t9_abcdef",
                emit_fn=logs.append,
            )
            IngestReceiptBuilder.emitQuarantineLog(
                request_id=8,
                quarantine_id="gemx_7_t12_deadbe",
                staged_count=2,
                error_count=1,
                chat_scope="/app/chat777777",
                turn=12,
                emit_fn=logs.append,
            )
            joined = "\n".join(logs)
            self.assertEqual(out["total_mutations"], 1)
            self.assertEqual(out["pending_quarantine_warning"], "1 staged file")
            self.assertTrue("INGEST_START request_id=7 chat_id=chat777777 turn=11" in joined)
            self.assertTrue("INGEST_OP op=FILE rel_path=chatx/a.py" in joined and "line_delta=+2" in joined)
            self.assertTrue("INGEST_COMMIT request_id=7 total_mutations=1 direct=1" in joined)
            self.assertTrue("INGEST_QUARANTINE request_id=8 quarantine_id=gemx_7_t12_deadbe" in joined)

    def test_zeroTasksImports(self) -> None:
        """Confirms IngestReceiptBuilder contains zero mxy.tasks imports."""
        src = (_CHATX_LIB / "mxy" / "chatx" / "server" / "IngestReceiptBuilder.py").read_text(
            encoding="utf-8"
        )
        self.assertFalse("mxy.tasks" in src)


if __name__ == "__main__":
    unittest.main()
