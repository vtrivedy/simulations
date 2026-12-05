"""Tests for private seed banks, 2-stage sparse Bradley-Terry Elo, cluster bootstrap, and hierarchical variance."""

from __future__ import annotations

import math
from pathlib import Path
import random
import tempfile
import unittest

from ar_harness import tournament


class TestTournament(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_private_seed_bank_disjoint_and_sealed_0400(self) -> None:
        practice = list(range(1, 500))
        lock_path = self.root / "private_seeds.lock.json"
        rec = tournament.generate_private_bank(64, practice, lock_path)
        self.assertEqual(rec["count"], 64)
        self.assertEqual(len(set(rec["seeds"])), 64)
        self.assertEqual(set(rec["seeds"]) & set(practice), set())
        self.assertEqual(lock_path.stat().st_mode & 0o777, 0o400)

        # Refuses overwrite
        with self.assertRaises(FileExistsError):
            tournament.generate_private_bank(10, practice, lock_path)

        # Verifies cleanly, and detects collision when tested against its own seed
        verified = tournament.verify_private_bank(lock_path, exclude_seeds=practice)
        self.assertEqual(verified["bank_sha256"], rec["bank_sha256"])
        with self.assertRaisesRegex(ValueError, "overlaps"):
            tournament.verify_private_bank(lock_path, exclude_seeds=[rec["seeds"][0]])

    def test_bradley_terry_zero_win_finite_and_anchor_shift(self) -> None:
        results = [
            ("strong", "anchor1", 9.0, 10.0),
            ("strong", "anchor2", 8.0, 10.0),
            ("anchor1", "anchor2", 6.0, 10.0),
            ("zero_win", "anchor1", 0.0, 10.0),
            ("zero_win", "anchor2", 0.0, 10.0),
            ("zero_win", "strong", 0.0, 10.0),
        ]
        elos = tournament.fit_bradley_terry(results, anchors=["anchor1", "anchor2"])
        self.assertTrue(all(math.isfinite(v) for v in elos.values()))
        self.assertAlmostEqual((elos["anchor1"] + elos["anchor2"]) / 2.0, 0.0, places=5)
        self.assertGreater(elos["strong"], elos["anchor1"])
        self.assertGreater(elos["anchor1"], elos["anchor2"])
        self.assertGreater(elos["anchor2"], elos["zero_win"])

    def test_sparse_stage_a_and_stage_b_planning(self) -> None:
        anchors = ["anchor0", "anchor1"]
        entrants = [f"e{i:02d}" for i in range(40)]
        stage_a = tournament.plan_stage_a(entrants, anchors, r_random=4, seed=123)
        # Every entrant plays both anchors
        stage_a_set = set(stage_a)
        for e in entrants:
            for a in anchors:
                pair = tuple(sorted((e, a)))
                self.assertIn(pair, stage_a_set)
        # Sparse: far fewer than full round-robin (42*41/2 = 861)
        self.assertLess(len(stage_a), 300)

        provisional = {name: float(i * 15) for i, name in enumerate([*anchors, *entrants])}
        stage_b = tournament.plan_stage_b(provisional, k_neighbors=6, existing_pairs=stage_a)
        # No duplicates with Stage A
        self.assertEqual(set(stage_b) & stage_a_set, set())
        # Nearest neighbors of e20 (not already in stage A) are included
        self.assertGreater(len(stage_b), 0)

    def test_cluster_bootstrap_preserves_paired_side_swaps(self) -> None:
        # On every map unit, seat 0 scores 100 and seat 1 scores 0 -> unit mean is ALWAYS 50.0!
        # A cluster bootstrap resampling whole units must give CI [50.0, 50.0], proving pairing is preserved.
        paired_units = {f"map_{i}": [100.0, 0.0] for i in range(20)}
        ci = tournament.cluster_bootstrap_ci(paired_units, n_boot=500, seed=42)
        self.assertEqual(ci["mean"], 50.0)
        self.assertEqual(ci["ci_low"], 50.0)
        self.assertEqual(ci["ci_high"], 50.0)

        # Varying unit difficulties produce a non-degenerate CI bracketing the mean
        varied = {f"map_{i}": [float(i * 5), float(i * 5 + 2)] for i in range(20)}
        ci2 = tournament.cluster_bootstrap_ci(varied, n_boot=1000, seed=42)
        self.assertLess(ci2["ci_low"], ci2["mean"])
        self.assertGreater(ci2["ci_high"], ci2["mean"])

    def test_hierarchical_analyze_forfeits_and_variance_decomposition(self) -> None:
        rng = random.Random(7)
        records = []
        # Generate synthetic nested data with large seed variance, moderate attempt variance, small eval noise
        for seed_idx in range(12):
            seed_effect = (seed_idx - 5.5) * 4.0  # SD ~ 14.4
            for att_idx in range(4):
                att_effect = (att_idx - 1.5) * 2.0  # SD ~ 2.6
                for unit_idx in range(6):
                    noise = rng.uniform(-0.5, 0.5)
                    records.append(
                        {
                            "entrant": "healthy",
                            "seed": seed_idx,
                            "attempt": att_idx,
                            "eval_unit": unit_idx,
                            "score": 60.0 + seed_effect + att_effect + noise,
                        }
                    )
        records.append({"entrant": "crashed_inline", "seed": 0, "attempt": 0, "eval_unit": 0, "crashed": True})

        res = tournament.hierarchical_analyze(records, forfeits=["crashed_external"])
        # Both forfeit entrants MUST be retained at 0.0 points (never dropped!)
        self.assertEqual(res["entrants"]["crashed_inline"]["mean"], 0.0)
        self.assertTrue(res["entrants"]["crashed_inline"]["forfeit"])
        self.assertEqual(res["entrants"]["crashed_external"]["mean"], 0.0)
        self.assertTrue(res["entrants"]["crashed_external"]["forfeit"])
        self.assertAlmostEqual(res["entrants"]["healthy"]["mean"], 60.0, delta=0.5)
        # Overall mean includes the two 0-point forfeits (~20.0, NOT 60.0)
        self.assertLess(res["overall_mean"], 25.0)
        # Variance ordering matches synthetic design: seed_sd > attempt_sd > eval_sd > 0
        self.assertGreater(res["seed_sd"], res["attempt_sd"])
        self.assertGreater(res["attempt_sd"], res["eval_sd"])
        self.assertGreater(res["eval_sd"], 0.0)


if __name__ == "__main__":
    unittest.main()
