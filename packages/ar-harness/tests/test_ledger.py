"""Tests for ar_harness.budget and ar_harness.ledger invariants."""

from __future__ import annotations

from pathlib import Path
import tempfile
import threading
import unittest

from ar_harness import budget
from ar_harness.ledger import ComputeLedger


class TestBudget(unittest.TestCase):
    def test_frozen_pricing_and_shape_weights(self) -> None:
        self.assertEqual(
            budget.PRICE,
            {"gpu": 0.000542, "cpu_core": 0.00003942, "memory_gib": 0.00000667},
        )
        train_shape = {"gpu": 1, "cpu_cores": 4, "memory_mib": 16384}
        cpu_shape = {"gpu": 0, "cpu_cores": 4, "memory_mib": 8192}
        expected_train = round(1 * 0.000542 + 4 * 0.00003942 + 16 * 0.00000667, 10)
        self.assertAlmostEqual(budget.rate(train_shape), expected_train, places=10)
        self.assertAlmostEqual(budget.seconds_weight(train_shape, train_shape), 1.0, places=10)
        self.assertAlmostEqual(
            budget.seconds_weight(cpu_shape, train_shape),
            budget.rate(cpu_shape) / budget.rate(train_shape),
            places=10,
        )

    def test_limits_and_wall_seconds_for(self) -> None:
        self.assertEqual(budget.limits(budget.SECONDS)["max_concurrent_jobs"], 1)
        self.assertEqual(budget.limits(budget.SECONDS)["max_concurrent_gpus"], 1)
        self.assertEqual(
            budget.limits(budget.USD),
            {"max_concurrent_jobs": 4, "max_concurrent_gpus": 2, "max_concurrent_cpu_cores": 64},
        )
        self.assertEqual(budget.wall_seconds_for(budget.SECONDS, 7200, 18000), 18000.0)
        self.assertEqual(budget.wall_seconds_for(budget.SECONDS, 14400, 18000), 32400.0)
        self.assertEqual(budget.wall_seconds_for(budget.SECONDS, 50000, 18000), 82800.0)
        self.assertEqual(budget.wall_seconds_for(budget.USD, 7200, 14400), 14400.0)

    def test_choose_mode_conflicts(self) -> None:
        self.assertEqual(budget.choose(budget.SECONDS, research_usd=5.0), budget.USD)
        self.assertEqual(budget.choose(budget.USD, research_seconds=600.0), budget.SECONDS)
        with self.assertRaises(ValueError):
            budget.choose(budget.SECONDS, research_seconds=100, research_usd=1.0)
        with self.assertRaises(ValueError):
            budget.choose(budget.SECONDS, budget_mode=budget.SECONDS, research_usd=1.0)


class TestComputeLedger(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_immutable_budget_mode_lock(self) -> None:
        db = self.root / "ledger.sqlite3"
        with ComputeLedger(db, budget_mode=budget.SECONDS, total_budget=600.0) as led:
            self.assertEqual(led.budget_mode, budget.SECONDS)
        with self.assertRaisesRegex(ValueError, "cannot be reopened"):
            ComputeLedger(db, budget_mode=budget.USD, total_budget=10.0)
        with self.assertRaisesRegex(ValueError, "immutable"):
            ComputeLedger(db, budget_mode=budget.SECONDS, total_budget=900.0)
        with ComputeLedger(db) as reopened:
            self.assertEqual(reopened.budget_mode, budget.SECONDS)
            self.assertEqual(reopened.total_budget, 600.0)

    def test_upfront_reservation_reading_and_settlement(self) -> None:
        db = self.root / "ledger.sqlite3"
        with ComputeLedger(db, budget_mode=budget.SECONDS, total_budget=200.0, min_run_seconds=10.0) as led:
            led.reserve("run1", "train", 100.0)
            b = led.budget()
            self.assertEqual(b["spent"], 0.0)
            self.assertEqual(b["held"], 100.0)
            self.assertEqual(b["held_by_job"], {"run1": 100.0})
            self.assertEqual(b["remaining"], 200.0)
            self.assertEqual(b["allocatable"], 100.0)
            self.assertIn("NOT spent", b["reading"])

            # Serial mode refuses a second concurrent job
            with self.assertRaisesRegex(ValueError, "One active job"):
                led.reserve("run2", "train", 50.0)

            led.mark_started("run1", "prov-1", 1000.0)
            led.settle("run1", 1000.0, 1030.0, "complete", artifacts={"model.bin": "abc"})
            b2 = led.budget()
            self.assertEqual(b2["spent"], 30.0)
            self.assertEqual(b2["held"], 0.0)
            self.assertEqual(b2["held_by_job"], {})
            self.assertEqual(b2["remaining"], 170.0)
            self.assertEqual(b2["allocatable"], 170.0)

            # Non-train CPU shape in seconds mode is charged rate(shape)/rate(train_shape)
            cpu_shape = {"gpu": 0, "cpu_cores": 2, "memory_mib": 4096}
            expected_weight = budget.seconds_weight(cpu_shape, led.train_shape)
            led.reserve("eval1", "eval", 50.0, shape=cpu_shape)
            led.mark_started("eval1", "prov-2", 2000.0)
            settled = led.settle("eval1", 2000.0, 2020.0, "complete")
            self.assertAlmostEqual(settled["actual_cost"], round(20.0 * expected_weight, 10), places=9)

    def test_abandon_unstarted_and_uncertain_holds(self) -> None:
        db = self.root / "ledger.sqlite3"
        with ComputeLedger(db, budget_mode=budget.SECONDS, total_budget=300.0, min_run_seconds=10.0) as led:
            led.reserve("q1", "train", 100.0)
            abandoned = led.abandon_unstarted("q1", provider_id="prov-q1", reason="Queue timeout")
            self.assertEqual(abandoned["status"], "never_started")
            self.assertEqual(abandoned["actual_cost"], 0.0)
            self.assertEqual(led.budget()["spent"], 0.0)
            self.assertEqual(led.budget()["allocatable"], 300.0)

            # Started job CANNOT be abandoned at 0 cost
            led.reserve("r1", "train", 100.0)
            led.mark_started("r1", "prov-r1", 5000.0)
            led.mark_uncertain("r1", "network drop")
            # Uncertain still holds full grant and blocks new serial jobs
            self.assertEqual(led.budget()["held_by_job"], {"r1": 100.0})
            with self.assertRaises(ValueError):
                led.abandon_unstarted("r1")
            with self.assertRaises(ValueError):
                led.reserve("r2", "train", 50.0)

            # Reconcile uncertain from provider timestamps
            led.settle("r1", 5000.0, 5045.0, "stopped", error="reconciled")
            self.assertEqual(led.budget()["spent"], 45.0)
            self.assertEqual(led.budget()["held"], 0.0)

    def test_quote_breach_circuit_breaker(self) -> None:
        db = self.root / "ledger.sqlite3"
        with ComputeLedger(db, budget_mode=budget.SECONDS, total_budget=500.0, min_run_seconds=10.0) as led:
            led.reserve("overrun", "train", 60.0)
            led.mark_started("overrun", "prov-over", 1000.0)
            settled = led.settle("overrun", 1000.0, 1075.0, "complete")
            self.assertTrue(settled["quote_breached"])
            self.assertTrue(led.budget()["quote_breached"])
            with self.assertRaisesRegex(ValueError, "circuit breaker"):
                led.reserve("next_job", "train", 30.0)

    def test_usd_parallel_limits_and_thread_safety(self) -> None:
        db = self.root / "ledger_usd.sqlite3"
        gpu_shape = {"gpu": 1, "cpu_cores": 4, "memory_mib": 16384}
        cpu_shape = {"gpu": 0, "cpu_cores": 32, "memory_mib": 16384}
        with ComputeLedger(db, budget_mode=budget.USD, total_budget=10.0, min_run_seconds=10.0) as led:
            # 2 GPU jobs OK, 3rd GPU job refused by max_concurrent_gpus=2
            led.reserve("g1", "train", 100.0, shape=gpu_shape)
            led.reserve("g2", "train", 100.0, shape=gpu_shape)
            with self.assertRaisesRegex(ValueError, "GPUs"):
                led.reserve("g3", "train", 100.0, shape=gpu_shape)

            # 2 GPU jobs use 8 cores; adding a 32-core CPU job -> 40 cores (OK), another 32 -> 72 (> 64, refused)
            led.reserve("c1", "eval", 100.0, shape=cpu_shape)
            with self.assertRaisesRegex(ValueError, "CPU cores"):
                led.reserve("c2", "eval", 100.0, shape=cpu_shape)

        # Concurrent threads racing to reserve a small budget: at most 2 can fit
        db_race = self.root / "race.sqlite3"
        with ComputeLedger(db_race, budget_mode=budget.USD, total_budget=0.05, min_run_seconds=1.0) as led:
            tiny_cpu = {"gpu": 0, "cpu_cores": 1, "memory_mib": 1024}
            # Each job costs ~0.02 USD (about 434s of tiny_cpu -> ~0.02 USD)
            sec_for_2c = 0.02 / budget.rate(tiny_cpu)
            results: list[str] = []
            errors: list[str] = []
            lock = threading.Lock()

            def worker(idx: int) -> None:
                try:
                    led.reserve(f"t{idx}", "eval", sec_for_2c, shape=tiny_cpu)
                    with lock:
                        results.append(f"t{idx}")
                except ValueError as exc:
                    with lock:
                        errors.append(str(exc))

            threads = [threading.Thread(target=worker, args=(i,)) for i in range(6)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()

            self.assertEqual(len(results), 2)
            self.assertEqual(len(errors), 4)
            self.assertLessEqual(led.budget()["held"], 0.05 + 1e-9)

    def test_record_submission_anti_backdating_milestones(self) -> None:
        db = self.root / "milestones.sqlite3"
        with ComputeLedger(
            db,
            budget_mode=budget.SECONDS,
            total_budget=100.0,
            min_run_seconds=10.0,
            milestones=(0.25, 0.50, 0.75, 1.0),
        ) as led:
            sub1 = led.record_submission("s1", "recipe", "sha-1", {"lr": 1e-3})
            # Spend 30% -> crosses 0.25 milestone while sub1 is active
            led.reserve("r1", "train", 30.0)
            led.mark_started("r1", "p1", 100.0)
            led.settle("r1", 100.0, 130.0, "complete")

            # Spend another 30% -> total 60% crosses 0.50; now submit sub2 AFTER crossing 0.50
            led.reserve("r2", "train", 30.0)
            led.mark_started("r2", "p2", 200.0)
            # Even if r2 is running/settled, submitting sub2 MUST freeze 0.50 to sub1, NOT sub2!
            led.settle("r2", 200.0, 230.0, "complete")
            sub2 = led.record_submission("s2", "recipe", "sha-2", {"lr": 5e-4})

            ms = {m["fraction"]: m["submission_id"] for m in led.list_milestones()}
            self.assertEqual(ms[0.25], sub1["id"])
            self.assertEqual(ms[0.50], sub1["id"])
            self.assertNotIn(0.75, ms)

            # Now spend 20% more (total 80%) -> 0.75 milestone belongs to sub2
            led.reserve("r3", "train", 20.0)
            led.mark_started("r3", "p3", 300.0)
            led.settle("r3", 300.0, 320.0, "complete")
            ms2 = {m["fraction"]: m["submission_id"] for m in led.list_milestones()}
            self.assertEqual(ms2[0.75], sub2["id"])


if __name__ == "__main__":
    unittest.main()
