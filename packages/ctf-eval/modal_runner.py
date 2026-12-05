#!/usr/bin/env python3
"""Modal Cloud Runner for Banner Run v2 — Sparse 2-Stage Bradley-Terry Elo Fan-Out.

Configured with minimal idle reservation (`cpu=(0.25, 2.0)`, `memory=(512, 2048)`),
Node 22 + Python 3.12 container image, persistent Modal Volume for replay & report
artifacts, and 2-stage sparse BT Elo scheduling (`plan_stage_a` -> `plan_stage_b` ->
`fit_bradley_terry` + `cluster_bootstrap_ci`).

Usage (when Modal CLI is authenticated):
    modal run packages/ctf-eval/modal_runner.py --seeds 16 --r-random 4
"""

from __future__ import annotations

import json
from pathlib import Path
import subprocess
from typing import Any

try:
    import modal
except ImportError:  # Allow offline import/lint without modal installed locally
    modal = None  # type: ignore[assignment]

APP_NAME = "banner-run-v2-elo-runner"
VOLUME_NAME = "banner-run-v2-eval-artifacts"
MAP_FAMILIES = ("twin_bridges", "high_ridge", "split_islands")
LADDER_ANCHORS = (
    "random_walk",
    "rush_runners",
    "fortress_turtle",
    "engineer_bridge",
    "relay_pass",
    "adaptive_tactician",
)

REPO_ROOT = Path(__file__).resolve().parents[2]


def _build_image():
    assert modal is not None, "modal package is required to deploy/run on Modal"
    return (
        modal.Image.debian_slim(python_version="3.12")
        .apt_install("curl", "ca-certificates", "gnupg")
        .run_commands(
            "curl -fsSL https://deb.nodesource.com/setup_22.x | bash -",
            "apt-get install -y nodejs",
            "node -v",
        )
        .add_local_dir(REPO_ROOT / "packages" / "ctf-engine", remote_path="/app/packages/ctf-engine")
        .add_local_dir(REPO_ROOT / "packages" / "ctf-eval", remote_path="/app/packages/ctf-eval")
        .add_local_dir(REPO_ROOT / "packages" / "ar-harness", remote_path="/app/packages/ar-harness")
        .env({"PYTHONPATH": "/app/packages/ar-harness"})
    )


if modal is not None:
    app = modal.App(APP_NAME)
    image = _build_image()
    vol = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)

    @app.function(
        image=image,
        cpu=(0.25, 2.0),
        memory=(512, 2048),
        timeout=300,
        volumes={"/artifacts": vol},
    )
    def run_pair_shard(shard: dict[str, Any]) -> dict[str, Any]:
        """Execute a shard of paired matches on a minimal-reservation CPU worker."""
        proc = subprocess.run(
            ["node", "/app/packages/ctf-eval/src/match-batch.ts", "--workers", "2"],
            input=json.dumps(shard),
            text=True,
            capture_output=True,
            check=True,
            timeout=280,
        )
        return json.loads(proc.stdout)

    @app.local_entrypoint()
    def main(
        seeds: int = 16,
        r_random: int = 4,
        k_neighbors: int = 4,
        out_name: str = "modal_elo_report.json",
    ) -> None:
        """Run 2-stage sparse Bradley-Terry Elo fan-out across Modal workers."""
        import sys

        sys.path.insert(0, str(REPO_ROOT / "packages" / "ar-harness"))
        from ar_harness.tournament import (
            cluster_bootstrap_ci,
            fit_bradley_terry,
            plan_stage_a,
            plan_stage_b,
        )

        seed_list = [5001 + i * 19 for i in range(seeds)]
        entrants = list(LADDER_ANCHORS)
        anchors = ["fortress_turtle", "rush_runners", "adaptive_tactician"]

        def build_shards(pairs: list[tuple[str, str]], stage_tag: str) -> list[dict[str, Any]]:
            shards: list[dict[str, Any]] = []
            for a, b in pairs:
                matches = []
                for idx, s in enumerate(seed_list):
                    fam = MAP_FAMILIES[idx % len(MAP_FAMILIES)]
                    matches.append({"id": f"{stage_tag}_{a}_{b}_{s}_e", "ember": a, "tide": b, "seed": s, "family": fam, "recordFrames": False})
                    matches.append({"id": f"{stage_tag}_{a}_{b}_{s}_t", "ember": b, "tide": a, "seed": s, "family": fam, "recordFrames": False})
                shards.append({"mode": "batch", "matches": matches})
            return shards

        # Stage A: sparse anchor + random pairs
        stage_a_pairs = plan_stage_a(entrants, anchors, r_random=r_random, seed=42)
        all_matches: list[dict[str, Any]] = []
        for out in run_pair_shard.map(build_shards(stage_a_pairs, "stage_a")):
            all_matches.extend(out.get("matches", []))

        def aggregate_bt(matches: list[dict[str, Any]]) -> tuple[dict[str, float], dict[str, dict[str, Any]]]:
            pair_agg: dict[tuple[str, str], list[float]] = {}
            units: dict[str, dict[str, list[float]]] = {e: {} for e in entrants}
            for m in matches:
                e, t = m["ember"], m["tide"]
                ep, tp = float(m["emberPoints"]), float(m["tidePoints"])
                a, b = (e, t) if e <= t else (t, e)
                row = pair_agg.setdefault((a, b), [0.0, 0.0])
                row[0] += ep if e == a else tp
                row[1] += 1.0
                uk = f"{m['family']}:{m['seed']}"
                units[e].setdefault(uk, []).append(ep * 100.0)
                units[t].setdefault(uk, []).append(tp * 100.0)
            bt_rows = [{"a": a, "b": b, "a_points": v[0], "games": v[1]} for (a, b), v in pair_agg.items()]
            elos = fit_bradley_terry(bt_rows, anchors=["fortress_turtle"])
            cis = {e: cluster_bootstrap_ci(u, n_boot=2000, seed=42) for e, u in units.items() if u}
            return elos, cis

        prov_elos, _ = aggregate_bt(all_matches)

        # Stage B: nearest-neighbor Elo refinement
        stage_b_pairs = plan_stage_b(prov_elos, k_neighbors=k_neighbors, existing_pairs=stage_a_pairs)
        if stage_b_pairs:
            for out in run_pair_shard.map(build_shards(stage_b_pairs, "stage_b")):
                all_matches.extend(out.get("matches", []))

        final_elos, final_cis = aggregate_bt(all_matches)
        report = {
            "app": APP_NAME,
            "seeds": seed_list,
            "stage_a_pairs": len(stage_a_pairs),
            "stage_b_pairs": len(stage_b_pairs),
            "total_matches": len(all_matches),
            "elos": final_elos,
            "cis": final_cis,
        }
        out_path = REPO_ROOT / "packages" / "ctf-eval" / "sample-replays" / out_name
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        print(json.dumps(report, indent=2, sort_keys=True))
