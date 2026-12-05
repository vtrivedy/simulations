"""Tests for atomic MANIFEST-last handoff, WAL-safe mirroring, and non-finalizing pause/resume."""

from __future__ import annotations

import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest

from ar_harness import budget, handoff, pause
from ar_harness.ledger import ComputeLedger


class TestHandoffAndWalSafety(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_folder_volume_publish_and_verified_collect(self) -> None:
        vol = handoff.FolderVolume(self.root / "vol")
        src_file = self.root / "weights.bin"
        src_file.write_bytes(b"binary-weights-payload" * 100)

        with self.assertRaises(handoff.NotPublished):
            vol.manifest("job1")

        manifest = vol.publish("job1", {"weights.bin": src_file, "metrics.json": b'{"score": 88.5}\n'})
        self.assertEqual(set(manifest.keys()), {"weights.bin", "metrics.json"})
        self.assertEqual(manifest["weights.bin"]["bytes"], src_file.stat().st_size)

        dest = self.root / "collected"
        got = vol.collect("job1", dest)
        self.assertEqual(Path(got["weights.bin"]["path"]).read_bytes(), src_file.read_bytes())
        self.assertEqual(Path(got["metrics.json"]["path"]).read_bytes(), b'{"score": 88.5}\n')

        # Corrupted file in volume MUST fail SHA-256 verification on collect
        corrupted_file = self.root / "vol" / "job1" / "files" / "metrics.json"
        corrupted_file.write_bytes(b'{"score": 99.9}\n')
        with self.assertRaisesRegex(ValueError, "integrity mismatch"):
            vol.collect("job1", self.root / "collected_bad")

        # Symlinked source or reserved filename rejected
        link = self.root / "sym.bin"
        link.symlink_to(src_file)
        with self.assertRaises(ValueError):
            vol.publish("job2", {"sym.bin": link})
        with self.assertRaises(ValueError):
            vol.publish("job3", {"MANIFEST.json": b"{}"})

    def test_mirror_wal_safe_and_prune_stale_sidecars_prevent_rollback(self) -> None:
        src = self.root / "src_session"
        dst = self.root / "dst_mirror"
        src.mkdir()

        # 1. Open ledger in WAL mode, write job1 while connection is open (WAL sidecar exists)
        led = ComputeLedger(src / "ledger.sqlite3", budget_mode=budget.SECONDS, total_budget=200.0)
        led.reserve("job1", "train", 40.0)
        led.mark_started("job1", "p1", 100.0)
        led.settle("job1", 100.0, 120.0, "complete")

        # First mirror captures DB + live -wal/-shm sidecars
        handoff.mirror_wal_safe(src, dst)
        # Ensure sidecar exists in mirror (create synthetic one if OS checkpointed early)
        wal_dst = dst / "ledger.sqlite3-wal"
        if not wal_dst.exists():
            wal_dst.write_bytes(b"old-wal-bytes")

        # 2. Add job2 and cleanly close ledger (checkpoints & deletes -wal/-shm in src)
        led.reserve("job2", "train", 40.0)
        led.mark_started("job2", "p2", 200.0)
        led.settle("job2", 200.0, 230.0, "complete")
        led.close()
        self.assertFalse((src / "ledger.sqlite3-wal").exists())

        # 3. Mirror again: mirror_wal_safe MUST delete stale -wal/-shm in dst
        stats = handoff.mirror_wal_safe(src, dst)
        self.assertFalse((dst / "ledger.sqlite3-wal").exists())
        self.assertGreaterEqual(stats["removed_sidecars"], 1)

        with ComputeLedger(dst / "ledger.sqlite3") as restored:
            self.assertEqual([j["job_id"] for j in restored.list_jobs()], ["job1", "job2"])
            self.assertEqual(restored.budget()["spent"], 50.0)

        # 4. Test prune_stale_sidecars: drops sidecars older than DB, preserves newer live sidecars
        db_path = dst / "ledger.sqlite3"
        stale_wal = dst / "ledger.sqlite3-wal"
        stale_shm = dst / "ledger.sqlite3-shm"
        stale_wal.write_bytes(b"stale")
        stale_shm.write_bytes(b"stale")
        db_mtime = db_path.stat().st_mtime
        os.utime(stale_wal, (db_mtime - 60, db_mtime - 60))
        os.utime(stale_shm, (db_mtime - 60, db_mtime - 60))

        removed = handoff.prune_stale_sidecars(dst)
        self.assertEqual(len(removed), 2)
        self.assertFalse(stale_wal.exists())
        self.assertFalse(stale_shm.exists())

        # Newer sidecar is NOT pruned
        fresh_wal = dst / "ledger.sqlite3-wal"
        fresh_wal.write_bytes(b"fresh")
        os.utime(fresh_wal, (db_mtime + 60, db_mtime + 60))
        self.assertEqual(handoff.prune_stale_sidecars(dst), [])
        self.assertTrue(fresh_wal.exists())


class TestPauseAndResume(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.session = Path(self.tmp.name) / "sess"
        self.session.mkdir()
        (self.session / "session.json").write_text(json.dumps({"finalized": False}) + "\n", encoding="utf-8")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_pause_resume_lifecycle_and_stale_request_absorption(self) -> None:
        # Malformed / half-written pause.request is safely ignored
        (self.session / pause.PAUSE_REQUEST).write_text("{half-written", encoding="utf-8")
        self.assertIsNone(pause.pending_pause(self.session))

        # Request pause writes UUID-tagged pause.request
        req1 = pause.request_pause(self.session, note="operator maintenance")
        self.assertEqual(pause.pending_pause(self.session)["id"], req1["id"])
        self.assertIsNone(pause.pending_pause(self.session, handled_ids=[req1["id"]]))

        # Record pause writes pauses/001/seed.json & pause.json WITHOUT finalizing
        rec1 = pause.record_pause(
            self.session,
            wall_remaining=1234.5,
            workspace_snapshot={"team/agent.py": "def act(o): return 7\n", "NOTES.md": "progress"},
            budget_state={"remaining": 500.0},
            request_id=req1["id"],
            note=req1["note"],
        )
        self.assertEqual(rec1["state"], "paused")
        self.assertEqual(rec1["index"], 1)
        self.assertTrue((self.session / "pauses" / "001" / "seed.json").is_file())
        self.assertFalse(json.loads((self.session / "session.json").read_text())["finalized"])
        self.assertIsNone(pause.pending_pause(self.session))

        # Requesting a second pause while already paused fails
        with self.assertRaisesRegex(ValueError, "already paused"):
            pause.request_pause(self.session)

        # Drop a stale request file manually while paused; prepare_resume absorbs its ID into handled[]
        stale_id = "stale-req-uuid-999"
        (self.session / pause.PAUSE_REQUEST).write_text(json.dumps({"id": stale_id, "requested_at": 1.0}))
        resumed = pause.prepare_resume(self.session)
        self.assertEqual(resumed["state"], "resumed")
        self.assertAlmostEqual(resumed["wall_remaining"], 1234.5)
        self.assertEqual(resumed["absorbed_stale_request_id"], stale_id)
        self.assertIn(stale_id, resumed["handled"])
        self.assertIsNone(pause.pending_pause(self.session))

        # Resuming when not paused fails
        with self.assertRaisesRegex(ValueError, "not paused"):
            pause.prepare_resume(self.session)

        # Second pause increments to pauses/002
        req2 = pause.request_pause(self.session, note="second pause")
        rec2 = pause.record_pause(
            self.session,
            wall_remaining=600.0,
            workspace_snapshot={"team/agent.py": "def act(o): return 8\n"},
            budget_state={"remaining": 200.0},
            request_id=req2["id"],
        )
        self.assertEqual(rec2["index"], 2)
        self.assertTrue((self.session / "pauses" / "002" / "seed.json").is_file())


if __name__ == "__main__":
    unittest.main()
