"""End-to-end tests for Broker, LocalBox transport, and real box/ar.py CLI subprocess."""

from __future__ import annotations

import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest

from ar_harness import budget, transport, workspace
from ar_harness.box import ar as box_ar
from ar_harness.broker import Broker, FakeBackend

PACKAGE_ROOT = Path(__file__).resolve().parents[1]


def _stage_sample_workspace(ws_dir: Path) -> dict:
    return workspace.stage_workspace(
        ws_dir,
        instructions="Optimize team/agent.py.\n",
        game_rules={"README.md": "# Rules\n\nScore higher than baseline.\n"},
        engine_files={"sim.py": "def step(s):\n    return s\n"},
        team_files={"agent.py": "def act(obs):\n    return 1\n"},
        config_files={
            "train.json": json.dumps({"lr": 0.001, "seed": 1}, indent=2) + "\n",
            "smoke.json": json.dumps({"lr": 0.001, "seed": 1}, indent=2) + "\n",
        },
    )


class TestBrokerAndBoxCLI(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.ws_dir = self.root / "workspace"
        self.manifest = _stage_sample_workspace(self.ws_dir)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _run_ar_cli(
        self,
        ar_dir: Path,
        ws_dir: Path,
        *args: str,
        expect_code: int | None = 0,
    ) -> tuple[int, dict]:
        env = dict(os.environ)
        env["AR_ROOT"] = str(ar_dir)
        env["AR_WORKSPACE"] = str(ws_dir)
        env["PYTHONPATH"] = str(PACKAGE_ROOT)
        proc = subprocess.run(
            [sys.executable, "-m", "ar_harness.box.ar", *args],
            capture_output=True,
            text=True,
            env=env,
            timeout=30,
        )
        if expect_code is not None:
            self.assertEqual(
                proc.returncode,
                expect_code,
                f"Expected exit {expect_code}, got {proc.returncode}. stdout={proc.stdout!r} stderr={proc.stderr!r}",
            )
        data = json.loads(proc.stdout)
        return proc.returncode, data

    def test_end_to_end_box_cli_against_local_box_and_broker(self) -> None:
        backend = FakeBackend(
            self.root / "backend",
            budget_mode=budget.SECONDS,
            total_budget=100.0,
            min_run_seconds=10.0,
            auto_complete=True,
            default_actual_ratio=0.5,
        )
        broker = Broker(
            self.root / "session",
            backend,
            self.manifest,
            config={
                "workspace_dir": self.ws_dir,
                "variant": "recipe",
                "deadline": time.time() + 3600.0,
                "use_budget": True,
            },
        )
        ar_dir = self.root / "ar"
        box = transport.LocalBox(
            ar_dir,
            workspace_root=self.ws_dir,
            box_config={"variant": "recipe", "editable": self.manifest["editable"]},
        )
        stop_event = threading.Event()
        server = threading.Thread(target=transport.serve_loop, args=(box, broker, stop_event), daemon=True)
        server.start()
        try:
            _, b = self._run_ar_cli(ar_dir, self.ws_dir, "budget")
            self.assertEqual(b["budget_mode"], "seconds")
            self.assertEqual(b["remaining"], 100.0)

            _, chk = self._run_ar_cli(ar_dir, self.ws_dir, "check", "--config", "configs/train.json")
            self.assertTrue(chk["checked"])

            # Verify AR_WORKSPACE snapshot override works for concurrent editing
            snap_ws = self.root / "snapshot_ws"
            (snap_ws / "team").mkdir(parents=True)
            (snap_ws / "configs").mkdir(parents=True)
            (snap_ws / "team" / "agent.py").write_text("def act(obs):\n    return 42\n", encoding="utf-8")
            (snap_ws / "configs" / "train.json").write_text(json.dumps({"lr": 0.002, "seed": 7}) + "\n", encoding="utf-8")
            (snap_ws / "configs" / "smoke.json").write_text(json.dumps({"lr": 0.002, "seed": 7}) + "\n", encoding="utf-8")

            _, run_res = self._run_ar_cli(ar_dir, snap_ws, "run", "run1", "--seconds", "40", "--seed", "7")
            self.assertEqual(run_res["name"], "run1")
            self.assertEqual(run_res["status"], "complete")
            # Primary workspace still untouched on disk, while host synced snapshot
            self.assertIn("return 42", (self.root / "session" / "sources" / "run1" / "team" / "agent.py").read_text())

            # Eval & watch & log
            _, ev = self._run_ar_cli(ar_dir, snap_ws, "eval", "run1")
            self.assertEqual(ev["status"], "complete")

            _, wt = self._run_ar_cli(ar_dir, snap_ws, "watch", "run1")
            self.assertEqual(wt["job"]["status"], "complete")

            _, lg = self._run_ar_cli(ar_dir, snap_ws, "log", "run1", "--tail", "20")
            self.assertEqual(lg["status"], "complete")
            self.assertTrue(lg["lines"])

            # Submit from snapshot workspace
            _, sub = self._run_ar_cli(ar_dir, snap_ws, "submit", "--note", "first attempt")
            self.assertTrue(sub["final_if_you_finalize_now"])

            # Early finalize MUST be refused while 80% of budget & >10min wall remain
            _, fin_refused = self._run_ar_cli(ar_dir, snap_ws, "finalize", expect_code=1)
            self.assertIn("Early finalize refused", fin_refused["error"])

            # _verify shows resumable=True because usable budget remains
            _, ver = self._run_ar_cli(ar_dir, snap_ws, "_verify")
            self.assertTrue(ver["resume"])
            self.assertFalse(ver["finalized"])

            # Spend remaining budget down below 10% floor (run2 uses 75s -> total spent 95s, 5% left)
            backend.default_actual_ratio = 1.0
            _, run2 = self._run_ar_cli(ar_dir, snap_ws, "run", "run2", "--seconds", "75")
            self.assertEqual(run2["status"], "complete")

            _, fin_ok = self._run_ar_cli(ar_dir, snap_ws, "finalize")
            self.assertTrue(fin_ok["finalized"])

            _, ver2 = self._run_ar_cli(ar_dir, snap_ws, "_verify")
            self.assertTrue(ver2["finalized"])
            self.assertFalse(ver2["resume"])

            # Check reply file permissions are read-only 0o444
            replies = list((ar_dir / "replies").glob("*.json"))
            self.assertTrue(replies)
            self.assertEqual(replies[0].stat().st_mode & 0o777, 0o444)

            # Collect artifact off-clock from FolderVolume
            collected = backend.volume.collect("run1", self.root / "collected")
            self.assertIn("metrics.json", collected)
        finally:
            stop_event.set()
            server.join(timeout=5)
            backend.close()

    def test_deadline_refuses_run_eval_but_allows_submit_and_finalize(self) -> None:
        backend = FakeBackend(self.root / "backend", total_budget=200.0, min_run_seconds=10.0)
        broker = Broker(
            self.root / "session",
            backend,
            self.manifest,
            config={
                "workspace_dir": self.ws_dir,
                "variant": "recipe",
                "deadline": time.time() - 5.0,  # already past deadline
                "use_budget": True,
            },
        )
        try:
            payload = {rel: (self.ws_dir / rel).read_text() for rel in self.manifest["editable"]}
            r_run = broker.handle({"op": "run", "name": "late", "seconds": 30.0, "files": payload})
            self.assertIn("deadline", r_run["error"].lower())

            r_eval = broker.handle({"op": "eval", "name": "late"})
            self.assertIn("deadline", r_eval["error"].lower())

            # Resumable is False past deadline (within wall margin)
            self.assertFalse(broker.resumable())

            # Submit and finalize ARE allowed past deadline
            r_sub = broker.handle({"op": "submit", "files": payload, "note": "final submit"})
            self.assertNotIn("error", r_sub)
            r_fin = broker.handle({"op": "finalize"})
            self.assertNotIn("error", r_fin)
            self.assertTrue(r_fin["finalized"])
        finally:
            backend.close()

    def test_job_error_vs_command_error_on_log_and_stop(self) -> None:
        backend = FakeBackend(
            self.root / "backend",
            total_budget=200.0,
            min_run_seconds=10.0,
            auto_complete=False,
        )
        broker = Broker(
            self.root / "session",
            backend,
            self.manifest,
            config={"workspace_dir": self.ws_dir, "variant": "recipe"},
        )
        ar_dir = self.root / "ar"
        box = transport.LocalBox(
            ar_dir,
            workspace_root=self.ws_dir,
            box_config={"variant": "recipe", "editable": self.manifest["editable"]},
        )
        stop_event = threading.Event()
        server = threading.Thread(target=transport.serve_loop, args=(box, broker, stop_event), daemon=True)
        server.start()
        try:
            _, r = self._run_ar_cli(ar_dir, self.ws_dir, "run", "failrun", "--seconds", "40")
            self.assertEqual(r["status"], "running")

            # Stop returns job_error (NOT top-level error), so CLI exits 0!
            _, stp = self._run_ar_cli(ar_dir, self.ws_dir, "stop", "failrun", expect_code=0)
            self.assertNotIn("error", stp)
            self.assertIn("job_error", stp)
            self.assertEqual(stp["status"], "stopped")

            # Log on stopped/failed job returns job_error (NOT top-level error), CLI exits 0!
            _, lg = self._run_ar_cli(ar_dir, self.ws_dir, "log", "failrun", expect_code=0)
            self.assertNotIn("error", lg)
            self.assertIn("job_error", lg)

            # Command-level error (unknown job) DOES set top-level error and exits 1
            _, bad = self._run_ar_cli(ar_dir, self.ws_dir, "log", "doesnotexist", expect_code=1)
            self.assertIn("error", bad)
        finally:
            stop_event.set()
            server.join(timeout=5)
            backend.close()

    def test_automatic_answer_promotes_clean_complete_and_respects_explicit(self) -> None:
        backend = FakeBackend(self.root / "backend", total_budget=300.0, min_run_seconds=10.0)
        broker = Broker(
            self.root / "session",
            backend,
            self.manifest,
            config={"workspace_dir": self.ws_dir, "variant": "recipe"},
        )
        try:
            payload = {rel: (self.ws_dir / rel).read_text() for rel in self.manifest["editable"]}
            broker.handle({"op": "run", "name": "clean1", "seconds": 30.0, "files": payload})
            time.sleep(0.01)
            payload2 = dict(payload)
            payload2["team/agent.py"] = "def act(obs):\n    return 99\n"
            broker.handle({"op": "run", "name": "clean2", "seconds": 30.0, "files": payload2})

            fin = broker.finalize("host")
            self.assertTrue(fin["finalized"])
            self.assertTrue(fin["submission"]["auto"])
            self.assertEqual(fin["submission"]["name"], "clean2")
        finally:
            backend.close()

        # Explicit submission must NEVER be overwritten by automatic_answer
        backend2 = FakeBackend(self.root / "backend2", total_budget=300.0, min_run_seconds=10.0)
        broker2 = Broker(
            self.root / "session2",
            backend2,
            self.manifest,
            config={"workspace_dir": self.ws_dir, "variant": "recipe"},
        )
        try:
            payload = {rel: (self.ws_dir / rel).read_text() for rel in self.manifest["editable"]}
            broker2.handle({"op": "submit", "files": payload, "note": "explicit choice"})
            payload2 = dict(payload)
            payload2["team/agent.py"] = "def act(obs):\n    return 123\n"
            broker2.handle({"op": "run", "name": "later", "seconds": 30.0, "files": payload2})
            fin2 = broker2.finalize("host")
            self.assertFalse(fin2["submission"]["auto"])
            self.assertEqual(fin2["submission"]["note"], "explicit choice")
        finally:
            backend2.close()

    def test_wait_hard_cap_and_sigint_exit_130(self) -> None:
        self.assertEqual(box_ar.WAIT_SECONDS, 300.0)
        backend = FakeBackend(
            self.root / "backend",
            total_budget=200.0,
            min_run_seconds=10.0,
            auto_complete=False,
        )
        broker = Broker(
            self.root / "session",
            backend,
            self.manifest,
            config={"workspace_dir": self.ws_dir, "variant": "recipe"},
        )
        ar_dir = self.root / "ar"
        box = transport.LocalBox(
            ar_dir,
            workspace_root=self.ws_dir,
            box_config={"variant": "recipe", "editable": self.manifest["editable"]},
        )
        stop_event = threading.Event()
        server = threading.Thread(target=transport.serve_loop, args=(box, broker, stop_event), daemon=True)
        server.start()
        try:
            self._run_ar_cli(ar_dir, self.ws_dir, "run", "longrun", "--seconds", "60")
            # Short wait returns cleanly with waiting note
            _, w = self._run_ar_cli(ar_dir, self.ws_dir, "wait", "longrun", "--timeout", "0.2", "--poll", "0.05")
            self.assertIn("waiting", w)

            # SIGINT during `ar wait` exits 130 with clean JSON!
            env = dict(os.environ, AR_ROOT=str(ar_dir), AR_WORKSPACE=str(self.ws_dir), PYTHONPATH=str(PACKAGE_ROOT))
            proc = subprocess.Popen(
                [sys.executable, "-m", "ar_harness.box.ar", "wait", "longrun", "--timeout", "60", "--poll", "0.5"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                env=env,
            )
            time.sleep(0.4)
            proc.send_signal(signal.SIGINT)
            stdout, stderr = proc.communicate(timeout=10)
            self.assertEqual(proc.returncode, 130, f"stderr={stderr!r} stdout={stdout!r}")
            interrupted = json.loads(stdout)
            self.assertTrue(interrupted["interrupted"])
        finally:
            stop_event.set()
            server.join(timeout=5)
            backend.close()

    def test_broker_handle_never_raises_and_cli_demo(self) -> None:
        backend = FakeBackend(self.root / "backend", total_budget=100.0)
        broker = Broker(self.root / "session", backend, self.manifest)
        try:
            self.assertIn("error", broker.handle(None))
            self.assertIn("error", broker.handle({"op": "nonexistent"}))
            self.assertIn("error", broker.handle("bad"))
        finally:
            backend.close()

        env = dict(os.environ, PYTHONPATH=str(PACKAGE_ROOT))
        proc = subprocess.run(
            [sys.executable, "-m", "ar_harness", "demo"],
            capture_output=True,
            text=True,
            env=env,
            timeout=30,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        demo = json.loads(proc.stdout)
        self.assertTrue(demo["ok"])
        self.assertTrue(demo["finalized"])


if __name__ == "__main__":
    unittest.main()
