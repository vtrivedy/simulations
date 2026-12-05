"""Tests for rulebook_check, policy bindings/identities, and workspace staging/sync."""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from ar_harness import budget, policy, rulebook_check, workspace
from ar_harness.ledger import ComputeLedger

PACKAGE_ROOT = Path(__file__).resolve().parents[1]


class TestPolicyAndWorkspace(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_source_vs_code_identity_and_release_binding(self) -> None:
        rel = self.root / "release-1"
        rel.mkdir()
        (rel / "engine.py").write_text("def step(x):\n    return x + 1\n", encoding="utf-8")
        (rel / "agent.ts").write_text("export const x = 1;\n", encoding="utf-8")
        (rel / "README.md").write_text("# Original Docs\n", encoding="utf-8")

        rec = policy.bind_release(rel)
        sidecar = policy.release_sidecar(rel)
        self.assertEqual(sidecar.stat().st_mode & 0o777, 0o400)
        policy.verify_release(rel, code_only=False)
        policy.verify_release(rel, code_only=True)

        # Refuses rebinding
        with self.assertRaises(FileExistsError):
            policy.bind_release(rel)

        # Edit .md doc -> full verify_release fails, code_only verify_release STILL passes!
        (rel / "README.md").write_text("# Updated Docs\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Source identity"):
            policy.verify_release(rel, code_only=False)
        policy.verify_release(rel, code_only=True)

        # Edit .py -> code_only verify_release fails too
        (rel / "engine.py").write_text("def step(x):\n    return x + 2\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Code identity"):
            policy.verify_release(rel, code_only=True)

        # Symlink in release is rejected
        rel2 = self.root / "release-sym"
        rel2.mkdir()
        (rel2 / "a.py").write_text("x = 1\n", encoding="utf-8")
        (rel2 / "link.py").symlink_to(rel2 / "a.py")
        with self.assertRaisesRegex(ValueError, "Symlink"):
            policy.bind_release(rel2)

        # bind_run writes 0o400 sidecar and refuses reusing existing directory
        sess = self.root / "session-1"
        run_rec = policy.bind_run(sess, rec["sha256"], {"budget_mode": "seconds"})
        self.assertEqual(policy.run_sidecar(sess).stat().st_mode & 0o777, 0o400)
        self.assertEqual(policy.run_binding(sess)["sha256"], run_rec["sha256"])
        with self.assertRaises(FileExistsError):
            policy.bind_run(sess, rec["sha256"], {"budget_mode": "seconds"})

    def test_workspace_safe_relpath_validation_and_verified_sync(self) -> None:
        ws = self.root / "ws"
        manifest = workspace.stage_workspace(
            ws,
            instructions="Read game_rules/README.md.\n",
            game_rules={"README.md": "# Rules\n\nNo cheating.\n"},
            engine_files={"sim.py": "CONST = 1\n"},
            team_files={
                "policy.py": "def act(obs):\n    return 0\n",
                "helper.ts": "export function f(x: number) { return (x + 1); }\n",
            },
            config_files={"train.json": '{"lr": 0.001}\n'},
        )

        # safe_relpath rejects dangerous paths & symlinks
        for bad in ("../escape.py", "/abs/path.py", "a\\b.py", "a\x00b.py", "", "team/../engine/sim.py"):
            with self.assertRaises(ValueError, msg=f"Should reject {bad!r}"):
                workspace.safe_relpath(ws, bad)

        (ws / "team" / "sym.py").symlink_to(ws / "engine" / "sim.py")
        with self.assertRaisesRegex(ValueError, "Symlink"):
            workspace.safe_relpath(ws, "team/sym.py")
        (ws / "team" / "sym.py").unlink()

        valid_payload = {
            "team/policy.py": "def act(obs):\n    return 1\n",
            "team/helper.ts": "export function f(x: number) { return (x + 2); }\n",
            "configs/train.json": '{"lr": 0.002}\n',
        }
        hashes = workspace.validate_payload(valid_payload, manifest)
        self.assertEqual(set(hashes.keys()), set(valid_payload.keys()))

        # Syntax error in .py rejected
        bad_py = dict(valid_payload, **{"team/policy.py": "def act(:\n"})
        with self.assertRaisesRegex(ValueError, "policy.py"):
            workspace.validate_payload(bad_py, manifest)

        # Unbalanced or empty .ts rejected
        bad_ts = dict(valid_payload, **{"team/helper.ts": "export function f() { return (1; }\n"})
        with self.assertRaisesRegex(ValueError, "unbalanced"):
            workspace.validate_payload(bad_ts, manifest)
        empty_ts = dict(valid_payload, **{"team/helper.ts": "   \n"})
        with self.assertRaisesRegex(ValueError, "empty"):
            workspace.validate_payload(empty_ts, manifest)

        # Non-finite JSON (NaN/Infinity) rejected
        nan_json = dict(valid_payload, **{"configs/train.json": '{"lr": NaN}\n'})
        with self.assertRaisesRegex(ValueError, "JSON"):
            workspace.validate_payload(nan_json, manifest)

        # Extra/missing file rejected
        extra = dict(valid_payload, **{"engine/sim.py": "CONST = 999\n"})
        with self.assertRaisesRegex(ValueError, "whitelist"):
            workspace.validate_payload(extra, manifest)

        # sync_to_host succeeds when read-only files intact
        workspace.sync_to_host(ws, valid_payload, manifest)
        self.assertIn("return 1", (ws / "team" / "policy.py").read_text())

        # Tampering with a read-only file causes sync_to_host to fail BEFORE writing editable files
        (ws / "engine" / "sim.py").write_text("CONST = 999\n", encoding="utf-8")
        new_payload = dict(valid_payload, **{"team/policy.py": "def act(obs):\n    return 777\n"})
        with self.assertRaisesRegex(ValueError, "tampered"):
            workspace.sync_to_host(ws, new_payload, manifest)
        self.assertNotIn("777", (ws / "team" / "policy.py").read_text())


class TestRulebookCheck(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _valid_benchmark(self) -> dict:
        return {
            "schema_version": 1,
            "game": "ctf-v2",
            "benchmark_id": "ctf-v2-2026",
            "budget": {
                "accounting": "allocated_worker_wall_time",
                "default_mode": "seconds",
                "seconds_mode": {"research_seconds": 7200, "smoke_research_seconds": 300},
                "usd_mode": {
                    "research_usd": 4.0,
                    "smoke_research_usd": 0.25,
                    "wall_seconds": 18000,
                    "smoke_wall_seconds": 1800,
                },
            },
            "evaluation": {
                "primary_metric": "elo_win_rate",
                "score_scale": [0, 100],
            },
        }

    def test_valid_rulebook_and_benchmark_pass(self) -> None:
        rules = self.root / "game_rules"
        rules.mkdir()
        (rules / "README.md").write_text("# Game Rules\n\nSee [scoring](scoring.md).\n", encoding="utf-8")
        (rules / "scoring.md").write_text("# Scoring\n\nCapture flags to win.\n", encoding="utf-8")
        bench = self.root / "benchmark.json"
        bench.write_text(json.dumps(self._valid_benchmark(), indent=2), encoding="utf-8")

        res = rulebook_check.validate_contract(rules, bench)
        self.assertTrue(res["ok"], res["errors"])

    def test_rulebook_violations_caught(self) -> None:
        rules = self.root / "bad_rules"
        rules.mkdir()
        (rules / "README.md").write_text(
            "# Rules\n\n```python\nprint(1)\n```\n<details>hide</details>\n"
            "See [escape](../secret.md) and checkpoints/best.pt.\n",
            encoding="utf-8",
        )
        (rules / "empty.md").write_text("   \n", encoding="utf-8")
        (rules / "extra.txt").write_text("not markdown\n", encoding="utf-8")
        (rules / "link.md").symlink_to(rules / "README.md")

        res = rulebook_check.check_rulebook(rules)
        self.assertFalse(res["ok"])
        joined = "\n".join(res["errors"])
        self.assertIn("fenced code blocks", joined)
        self.assertIn("<details>", joined)
        self.assertIn("escapes", joined)
        self.assertIn("forbidden path reference", joined)
        self.assertIn("empty rulebook file", joined)
        self.assertIn("non-Markdown", joined)
        self.assertIn("symlinks", joined)

    def test_benchmark_schema_violations_caught(self) -> None:
        bad = self._valid_benchmark()
        bad["budget"]["accounting"] = "self_reported"
        del bad["budget"]["usd_mode"]
        bad["evaluation"]["score_scale"] = [0, 1]
        bad["extra"] = "private/seeds.json"
        bench = self.root / "bad_benchmark.json"
        bench.write_text(json.dumps(bad), encoding="utf-8")

        res = rulebook_check.check_benchmark_json(bench)
        self.assertFalse(res["ok"])
        joined = "\n".join(res["errors"])
        self.assertIn("allocated_worker_wall_time", joined)
        self.assertIn("usd_mode", joined)
        self.assertIn("[0, 100]", joined)
        self.assertIn("forbidden path token", joined)


class TestCLISubcommands(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _run_cli(self, *args: str, expect_code: int = 0) -> dict:
        env = dict(os.environ, PYTHONPATH=str(PACKAGE_ROOT))
        proc = subprocess.run(
            [sys.executable, "-m", "ar_harness", *args],
            capture_output=True,
            text=True,
            env=env,
            timeout=30,
        )
        self.assertEqual(proc.returncode, expect_code, f"stdout={proc.stdout!r} stderr={proc.stderr!r}")
        return json.loads(proc.stdout)

    def test_status_check_rulebook_verify_release_and_tournament_cli(self) -> None:
        # status
        sess = self.root / "sess"
        sess.mkdir()
        (sess / "session.json").write_text(json.dumps({"finalized": False, "variant": "recipe"}), encoding="utf-8")
        with ComputeLedger(sess / "ledger.sqlite3", budget_mode=budget.SECONDS, total_budget=100.0):
            pass
        st = self._run_cli("status", str(sess))
        self.assertEqual(st["budget"]["budget_mode"], "seconds")

        # check-rulebook
        rules = self.root / "game_rules"
        rules.mkdir()
        (rules / "README.md").write_text("# Clean Rules\n\nAll good.\n", encoding="utf-8")
        chk = self._run_cli("check-rulebook", str(rules))
        self.assertTrue(chk["ok"])

        # verify-release
        rel = self.root / "rel"
        rel.mkdir()
        (rel / "mod.py").write_text("X = 1\n", encoding="utf-8")
        policy.bind_release(rel)
        ver = self._run_cli("verify-release", str(rel))
        self.assertTrue(ver["ok"])

        # tournament
        res_file = self.root / "results.json"
        res_file.write_text(
            json.dumps([["a", "b", 8.0, 10.0], ["b", "c", 7.0, 10.0], ["a", "c", 9.0, 10.0]]),
            encoding="utf-8",
        )
        tour = self._run_cli("tournament", str(res_file), "--anchor", "b", "--plan-stage-b", "--k-neighbors", "2")
        self.assertAlmostEqual(tour["elos"]["b"], 0.0, places=5)
        self.assertEqual(tour["leaderboard"][0]["entrant"], "a")


if __name__ == "__main__":
    unittest.main()
