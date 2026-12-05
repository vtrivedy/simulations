"""Concrete Mode A Autoresearch Backend for Banner Run v2.

Subclasses ``ar_harness.broker.Backend`` and executes real Banner Run v2
matches through ``packages/ctf-eval/src/match-batch.ts`` (Node 22 subprocess),
accounting compute in ``ComputeLedger``, publishing verified off-clock
artifacts to ``FolderVolume``, and performing post-freeze disjoint private
grading with Bradley-Terry Elo and cluster-bootstrapped 95% CIs.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import time
from typing import Any, Iterable, Mapping

from ar_harness import budget as budgets
from ar_harness.broker import Backend
from ar_harness.handoff import FolderVolume
from ar_harness.ledger import ComputeLedger
from ar_harness.tournament import (
    cluster_bootstrap_ci,
    fit_bradley_terry,
    generate_private_bank,
    verify_private_bank,
)

VALID_KITS = frozenset({"runner", "engineer", "interceptor"})
MAP_FAMILIES = ("twin_bridges", "high_ridge", "split_islands")
PRACTICE_ANCHORS = ("rush_runners", "fortress_turtle", "engineer_bridge", "relay_pass")
FULL_LADDER = (
    "random_walk",
    "rush_runners",
    "fortress_turtle",
    "engineer_bridge",
    "relay_pass",
    "adaptive_tactician",
)

# Public practice seed bank (explicitly excluded from post-freeze private grading)
PUBLIC_EVAL_SEEDS = (4101, 4102, 4103)

HERE = Path(__file__).resolve().parent
EVAL_PKG_ROOT = HERE.parent
MATCH_BATCH_TS = EVAL_PKG_ROOT / "src" / "match-batch.ts"


def _validate_kits(raw: Any) -> list[str]:
    if not isinstance(raw, list) or len(raw) != 6:
        raise ValueError("Config 'kits' must be a list of exactly 6 kit names")
    out: list[str] = []
    for k in raw:
        if not isinstance(k, str) or k not in VALID_KITS:
            raise ValueError(f"Invalid kit {k!r}; must be one of {sorted(VALID_KITS)}")
        out.append(k)
    return out


def _aggregate_candidate_verbs(matches: list[dict[str, Any]], candidate_id: str) -> dict[str, int]:
    keys = (
        "captures",
        "steals",
        "returns",
        "tagsLanded",
        "handoffs",
        "throwsLaunched",
        "throwsCaught",
        "throwsIntercepted",
        "beaconsPlaced",
        "beaconsSmashed",
        "smokesThrown",
        "bolasLanded",
        "planksPlaced",
        "planksDemoed",
        "dirtDug",
        "radioSent",
        "faults",
        "illegalCommands",
    )
    totals = {k: 0 for k in keys}
    for m in matches:
        idx = 0 if m["ember"] == candidate_id else 1
        vt = m.get("verbTelemetry") or {}
        for k in keys:
            pair = vt.get(k)
            if isinstance(pair, list) and len(pair) == 2:
                totals[k] += int(pair[idx])
    return totals


def _build_diagnostics(
    score_0_100: float,
    per_opponent: dict[str, dict[str, Any]],
    verbs: dict[str, int],
    matches: list[dict[str, Any]],
    candidate_id: str,
) -> list[str]:
    notes: list[str] = []
    if verbs.get("faults", 0) > 0 or verbs.get("illegalCommands", 0) > 0:
        notes.append(
            f"FAULT ALERT: {verbs['faults']} faults and {verbs['illegalCommands']} illegal commands degraded seats to wait."
        )
    if verbs.get("captures", 0) == 0:
        notes.append("Zero flag captures scored: check chasm bridge routing, dirt wall digging, and carrier evasion.")
    elif verbs.get("steals", 0) > 0 and verbs.get("captures", 0) / max(1, verbs["steals"]) < 0.15:
        notes.append(
            f"Low steal-to-capture conversion ({verbs['captures']}/{verbs['steals']}): carriers are getting tagged before reaching home; add smoke cover or 6-7 tile relay throws."
        )
    if verbs.get("throwsLaunched", 0) == 0:
        notes.append("Zero relay throws used: carriers slog home at carrySpeed 3 instead of throwing 6-7 tiles ahead.")
    if verbs.get("beaconsPlaced", 0) == 0:
        notes.append("Zero vision beacons placed: team is fighting blind across midfield ridges.")
    if verbs.get("planksPlaced", 0) == 0:
        notes.append("Zero shortcut planks placed: 1-plank express river gaps were never repaired.")
    if verbs.get("bolasLanded", 0) == 0:
        notes.append("Zero bolas landed: Interceptors are not slowing enemy runners/carriers before tagging.")
    if verbs.get("smokesThrown", 0) == 0:
        notes.append("Zero smokes deployed: flag pickups and escapes lack line-of-sight denial.")

    weakest = sorted(per_opponent.items(), key=lambda kv: kv[1].get("win_rate_pct", 0.0))
    if weakest:
        opp, st = weakest[0]
        notes.append(
            f"Hardest matchup: vs {opp} ({st['win_rate_pct']:.1f}% score, GF={st['goals_for']} GA={st['goals_against']})."
        )
    if not notes:
        notes.append(f"Clean run with {score_0_100:.1f}/100 paired win score and active multi-verb execution.")
    return notes


def _run_node_batch(spec: Mapping[str, Any], *, timeout: float = 180.0) -> dict[str, Any]:
    proc = subprocess.run(
        ["node", str(MATCH_BATCH_TS)],
        input=json.dumps(spec),
        text=True,
        capture_output=True,
        timeout=timeout,
        check=False,
    )
    if proc.returncode != 0:
        err_text = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(f"match-batch.ts failed (rc={proc.returncode}): {err_text[:600]}")
    try:
        return json.loads(proc.stdout)
    except ValueError as exc:
        raise RuntimeError(f"Invalid JSON from match-batch.ts: {exc}") from exc


class BannerRunBackend(Backend):
    """Mode A GAR backend for Banner Run v2 wired to Node 22 ``match-batch.ts``."""

    def __init__(
        self,
        root: str | Path,
        workspace_dir: str | Path,
        *,
        budget_mode: str = budgets.SECONDS,
        total_budget: float = 120.0,
        min_run_seconds: float = 5.0,
        practice_anchors: tuple[str, ...] = PRACTICE_ANCHORS,
        node_workers: int = 4,
    ) -> None:
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.workspace_dir = Path(workspace_dir).resolve()
        self.practice_anchors = tuple(practice_anchors)
        self.node_workers = max(1, int(node_workers))

        self.ledger = ComputeLedger(
            self.root / "ledger.sqlite3",
            budget_mode=budget_mode,
            total_budget=total_budget,
            min_run_seconds=min_run_seconds,
            train_shape={"gpu": 0, "cpu_cores": 2, "memory_mib": 2048},
        )
        self.volume = FolderVolume(self.root / "handoff")
        self._logs: dict[str, list[str]] = {}
        self._run_records: dict[str, dict[str, Any]] = {}
        self._eval_records: dict[str, dict[str, Any]] = {}
        self._used_practice_seeds: set[int] = set(PUBLIC_EVAL_SEEDS)

    def close(self) -> None:
        self.ledger.close()

    @property
    def used_practice_seeds(self) -> set[int]:
        return set(self._used_practice_seeds)

    def _read_workspace_submission(self, config_rel: str) -> tuple[str, dict[str, Any], list[str]]:
        ctrl_path = self.workspace_dir / "team" / "controller.js"
        cfg_path = self.workspace_dir / config_rel
        if not ctrl_path.is_file():
            raise ValueError("Missing editable file: team/controller.js")
        if not cfg_path.is_file():
            raise ValueError(f"Missing config file: {config_rel}")
        code = ctrl_path.read_text(encoding="utf-8")
        try:
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        except ValueError as exc:
            raise ValueError(f"Invalid JSON in {config_rel}: {exc}") from exc
        if not isinstance(cfg, dict):
            raise ValueError(f"{config_rel} must be a JSON object")
        kits = _validate_kits(cfg.get("kits"))
        return code, cfg, kits

    def budget(self) -> dict[str, Any]:
        return self.ledger.budget()

    def status(self) -> dict[str, Any]:
        jobs = self.ledger.list_jobs()
        sanitized: list[dict[str, Any]] = []
        for j in jobs:
            item = dict(j)
            if item.get("error") is not None:
                item["job_error"] = item.pop("error")
            else:
                item.pop("error", None)
            sanitized.append(item)
        return {"jobs": sanitized, "active": self.ledger.active_jobs()}

    def check(self, config: str) -> dict[str, Any]:
        """Free static screen + 1-match dry-run checking 0 faults and op-cap compliance."""
        code, cfg, kits = self._read_workspace_submission(config)
        check_seed = 901
        self._used_practice_seeds.add(check_seed)
        res = _run_node_batch(
            {
                "mode": "check",
                "code": code,
                "kits": kits,
                "seed": check_seed,
                "family": "twin_bridges",
                "opponent": "rush_runners",
            }
        )
        ok = bool(res.get("ok"))
        if not ok:
            reason = res.get("screenReason") or res.get("compileError") or (
                f"Dry-run failed with faults={res.get('faults')} illegalCommands={res.get('illegalCommands')}"
            )
            raise ValueError(f"Check failed: {reason}")
        return {
            "checked": True,
            "ok": True,
            "config": config,
            "kits": kits,
            "code_hash": res.get("codeHash"),
            "dry_run_score": res.get("dryRunScore"),
            "faults": res.get("faults", 0),
            "illegal_commands": res.get("illegalCommands", 0),
            "verb_summary": res.get("verbSummary"),
            "elapsed_ms": res.get("elapsedMs"),
        }

    def _run_paired_panel(
        self,
        candidate_id: str,
        code: str,
        kits: list[str],
        opponents: Iterable[str],
        seeds: Iterable[int],
        *,
        record_frames: bool = True,
    ) -> dict[str, Any]:
        opp_list = list(opponents)
        seed_list = [int(s) for s in seeds]
        match_specs: list[dict[str, Any]] = []
        idx = 0
        for s_idx, s in enumerate(seed_list):
            fam = MAP_FAMILIES[s_idx % len(MAP_FAMILIES)]
            for opp in opp_list:
                idx += 1
                match_specs.append(
                    {
                        "id": f"m{idx}_e",
                        "ember": candidate_id,
                        "tide": opp,
                        "seed": s,
                        "family": fam,
                        "recordFrames": record_frames,
                    }
                )
                idx += 1
                match_specs.append(
                    {
                        "id": f"m{idx}_t",
                        "ember": opp,
                        "tide": candidate_id,
                        "seed": s,
                        "family": fam,
                        "recordFrames": record_frames,
                    }
                )

        raw = _run_node_batch(
            {
                "mode": "batch",
                "entrants": {
                    candidate_id: {
                        "code": code,
                        "kits": kits,
                    }
                },
                "matches": match_specs,
            }
        )
        matches = raw.get("matches", [])
        per_opp: dict[str, dict[str, Any]] = {
            o: {"wins": 0, "draws": 0, "losses": 0, "points": 0.0, "games": 0, "goals_for": 0, "goals_against": 0}
            for o in opp_list
        }
        unit_scores: dict[str, list[float]] = {}
        total_pts = 0.0
        total_games = 0
        highlights_sample: list[dict[str, Any]] = []

        for m in matches:
            is_ember = m["ember"] == candidate_id
            opp = m["tide"] if is_ember else m["ember"]
            pts = float(m["emberPoints"] if is_ember else m["tidePoints"])
            gf = int(m["score"][0] if is_ember else m["score"][1])
            ga = int(m["score"][1] if is_ember else m["score"][0])

            st = per_opp[opp]
            st["games"] += 1
            st["points"] += pts
            st["goals_for"] += gf
            st["goals_against"] += ga
            if pts == 1.0:
                st["wins"] += 1
            elif pts == 0.5:
                st["draws"] += 1
            else:
                st["losses"] += 1

            total_pts += pts
            total_games += 1
            unit_key = f"{m['family']}:{m['seed']}"
            unit_scores.setdefault(unit_key, []).append(pts * 100.0)

            if len(highlights_sample) < 6 and m.get("highlights"):
                highlights_sample.append(
                    {
                        "match_id": m["id"],
                        "opponent": opp,
                        "seat": "ember" if is_ember else "tide",
                        "seed": m["seed"],
                        "family": m["family"],
                        "score": m["score"],
                        "candidate_points": pts,
                        "events": m["highlights"][:20],
                    }
                )

        for o, st in per_opp.items():
            st["win_rate_pct"] = round(100.0 * st["points"] / max(1, st["games"]), 2)

        score_0_100 = round(100.0 * total_pts / max(1, total_games), 2)
        verbs = _aggregate_candidate_verbs(matches, candidate_id)
        diagnostics = _build_diagnostics(score_0_100, per_opp, verbs, matches, candidate_id)
        return {
            "score_0_100": score_0_100,
            "total_matches": total_games,
            "per_opponent": per_opp,
            "unit_scores": unit_scores,
            "verb_telemetry": verbs,
            "diagnostics": diagnostics,
            "highlights": highlights_sample,
            "matches": matches,
            "elapsed_ms": raw.get("elapsedMs", 0.0),
        }

    def run(self, name: str, seconds: float, config: str, seed: int = 1) -> dict[str, Any]:
        """Execute paired practice matches, settle ComputeLedger, and publish atomic FolderVolume artifacts."""
        code, cfg, kits = self._read_workspace_submission(config)
        self.ledger.reserve(name, "train", seconds, metadata={"config": config, "seed": seed, "kits": kits})
        started = time.time()
        self.ledger.mark_started(name, provider_id=f"ctf-local-{name}", started_at=started)
        self._logs[name] = [f"[start] run={name} config={config} seed={seed} kits={kits}"]

        # Determine practice seed count from config (smoke=1, train=2, capped for fast interactive runs)
        n_seeds = int(cfg.get("practice_seeds_per_opponent", 1 if "smoke" in config else 2))
        n_seeds = max(1, min(6, n_seeds))
        run_seeds = [int(seed) * 100 + 10 + i for i in range(n_seeds)]
        self._used_practice_seeds.update(run_seeds)

        try:
            panel = self._run_paired_panel(
                candidate_id=name,
                code=code,
                kits=kits,
                opponents=self.practice_anchors,
                seeds=run_seeds,
                record_frames=True,
            )
            metrics_payload = {
                "name": name,
                "config": config,
                "seed": seed,
                "practice_seeds": run_seeds,
                "kits": kits,
                "score_0_100": panel["score_0_100"],
                "total_matches": panel["total_matches"],
                "per_opponent": panel["per_opponent"],
                "verb_telemetry": panel["verb_telemetry"],
                "diagnostics": panel["diagnostics"],
                "elapsed_ms": panel["elapsed_ms"],
            }
            artifacts = self.volume.publish(
                name,
                {
                    "metrics.json": json.dumps(metrics_payload, indent=2, sort_keys=True).encode("utf-8"),
                    "highlights.json": json.dumps(panel["highlights"], indent=2, sort_keys=True).encode("utf-8"),
                    "controller.js": code.encode("utf-8"),
                    "config.json": json.dumps(cfg, indent=2, sort_keys=True).encode("utf-8"),
                },
            )
            finished = max(started + 0.05, min(time.time(), started + float(seconds)))
            settled = self.ledger.settle(
                name,
                started_at=started,
                finished_at=finished,
                status="complete",
                artifacts=artifacts,
            )
            self._run_records[name] = {
                "metrics": metrics_payload,
                "highlights": panel["highlights"],
                "code": code,
                "kits": kits,
                "config": cfg,
            }
            self._logs[name].append(
                f"[done] score_0_100={panel['score_0_100']:.2f} matches={panel['total_matches']} "
                f"caps={panel['verb_telemetry']['captures']} throws={panel['verb_telemetry']['throwsLaunched']}"
                f"({panel['verb_telemetry']['throwsCaught']}) faults={panel['verb_telemetry']['faults']}"
            )
            for opp, st in panel["per_opponent"].items():
                self._logs[name].append(
                    f"  vs {opp}: {st['win_rate_pct']:.1f}% (W{st['wins']}-D{st['draws']}-L{st['losses']} GF={st['goals_for']} GA={st['goals_against']})"
                )
            for diag in panel["diagnostics"]:
                self._logs[name].append(f"  [diag] {diag}")

            return {
                "name": name,
                "status": settled["status"],
                "score_0_100": panel["score_0_100"],
                "per_opponent": panel["per_opponent"],
                "verb_telemetry": panel["verb_telemetry"],
                "diagnostics": panel["diagnostics"],
                "artifacts": artifacts,
                "actual_seconds": settled["actual_seconds"],
                "actual_cost": settled["actual_cost"],
            }
        except Exception as exc:
            finished = max(started + 0.05, min(time.time(), started + float(seconds)))
            self._logs[name].append(f"[failed] {type(exc).__name__}: {exc}")
            settled = self.ledger.settle(
                name,
                started_at=started,
                finished_at=finished,
                status="failed",
                error=str(exc)[:400],
            )
            return {
                "name": name,
                "status": settled["status"],
                "job_error": settled.get("error"),
            }

    def evaluate(self, name: str, seconds: float | None = None) -> dict[str, Any]:
        """Run paired public evaluation against all 4 practice anchors for a completed run."""
        job = self.ledger.get_job(name)
        if job["status"] != "complete":
            raise ValueError(f"Cannot evaluate job {name!r} with status {job['status']!r}")

        rec = self._run_records.get(name)
        if rec is None:
            # Recover from handoff volume if restarted
            collect_dir = self.root / "eval_cache" / name
            self.volume.collect(name, collect_dir, names=["controller.js", "config.json"])
            code = (collect_dir / "controller.js").read_text(encoding="utf-8")
            cfg = json.loads((collect_dir / "config.json").read_text(encoding="utf-8"))
            kits = _validate_kits(cfg.get("kits"))
        else:
            code = rec["code"]
            kits = rec["kits"]

        eval_id = f"eval-{name}-{len(self._eval_records) + 1}"
        eval_grant = float(seconds) if seconds is not None else 20.0
        self.ledger.reserve(
            eval_id,
            "eval",
            eval_grant,
            shape={"gpu": 0, "cpu_cores": 2, "memory_mib": 2048},
            min_seconds_override=0.0,
            metadata={"target": name},
        )
        started = time.time()
        self.ledger.mark_started(eval_id, provider_id=f"ctf-eval-{eval_id}", started_at=started)
        self._logs[eval_id] = [f"[eval start] target={name} seeds={list(PUBLIC_EVAL_SEEDS)}"]

        try:
            panel = self._run_paired_panel(
                candidate_id=eval_id,
                code=code,
                kits=kits,
                opponents=self.practice_anchors,
                seeds=PUBLIC_EVAL_SEEDS,
                record_frames=True,
            )
            ci = cluster_bootstrap_ci(panel["unit_scores"], n_boot=1000, seed=7)
            payload = {
                "eval_job": eval_id,
                "target": name,
                "score_0_100": panel["score_0_100"],
                "ci_95": [ci["ci_low"], ci["ci_high"]],
                "per_opponent": panel["per_opponent"],
                "verb_telemetry": panel["verb_telemetry"],
                "diagnostics": panel["diagnostics"],
                "total_matches": panel["total_matches"],
                "elapsed_ms": panel["elapsed_ms"],
            }
            artifacts = self.volume.publish(
                eval_id,
                {
                    "eval_metrics.json": json.dumps(payload, indent=2, sort_keys=True).encode("utf-8"),
                    "highlights.json": json.dumps(panel["highlights"], indent=2, sort_keys=True).encode("utf-8"),
                },
            )
            finished = max(started + 0.05, min(time.time(), started + eval_grant))
            settled = self.ledger.settle(
                eval_id,
                started_at=started,
                finished_at=finished,
                status="complete",
                artifacts=artifacts,
            )
            self._eval_records[eval_id] = {
                "metrics": payload,
                "highlights": panel["highlights"],
            }
            self._logs[eval_id].append(
                f"[eval done] score_0_100={panel['score_0_100']:.2f} CI95=[{ci['ci_low']:.1f}, {ci['ci_high']:.1f}]"
            )
            return {
                **payload,
                "status": settled["status"],
                "artifacts": artifacts,
            }
        except Exception as exc:
            finished = max(started + 0.05, min(time.time(), started + eval_grant))
            settled = self.ledger.settle(
                eval_id,
                started_at=started,
                finished_at=finished,
                status="failed",
                error=str(exc)[:400],
            )
            return {"eval_job": eval_id, "target": name, "status": settled["status"], "job_error": settled.get("error")}

    def watch(self, name: str | None = None) -> dict[str, Any]:
        """Return play-by-play highlights, verb breakdown, and failure diagnostics for a run/eval."""
        if name is None:
            return self.status()

        if name in self._run_records:
            rec = self._run_records[name]
            return {
                "name": name,
                "kind": "train",
                "status": self.ledger.get_job(name)["status"],
                "score_0_100": rec["metrics"]["score_0_100"],
                "per_opponent": rec["metrics"]["per_opponent"],
                "verb_telemetry": rec["metrics"]["verb_telemetry"],
                "diagnostics": rec["metrics"]["diagnostics"],
                "highlights": rec["highlights"],
            }
        if name in self._eval_records:
            rec = self._eval_records[name]
            return {
                "name": name,
                "kind": "eval",
                "status": self.ledger.get_job(name)["status"],
                "score_0_100": rec["metrics"]["score_0_100"],
                "per_opponent": rec["metrics"]["per_opponent"],
                "verb_telemetry": rec["metrics"]["verb_telemetry"],
                "diagnostics": rec["metrics"]["diagnostics"],
                "highlights": rec["highlights"],
            }
        return super().watch(name)

    def log(self, name: str, tail: int = 80) -> dict[str, Any]:
        job = self.ledger.get_job(name)
        lines = self._logs.get(name, [])[-tail:]
        out: dict[str, Any] = {
            "name": name,
            "status": job["status"],
            "lines": lines,
        }
        if job.get("error"):
            out["job_error"] = job["error"]
        return out

    def stop(self, name: str) -> dict[str, Any]:
        job = self.ledger.get_job(name)
        if job["status"] == "queued":
            settled = self.ledger.abandon_unstarted(name, reason="Stopped while queued")
        elif job["status"] in ("running", "uncertain"):
            started = job["started_at"] or time.time()
            settled = self.ledger.settle(
                name,
                started_at=started,
                finished_at=started + min(1.0, job["grant_seconds"]),
                status="stopped",
                error="Stopped by researcher",
            )
        else:
            settled = job
        out: dict[str, Any] = {"name": name, "status": settled["status"], "stopped_early": True}
        if settled.get("error"):
            out["job_error"] = settled["error"]
        return out

    def record_submission(self, name: str, kind: str, bundle_sha: str, config_json: Any) -> dict[str, Any]:
        return self.ledger.record_submission(name, kind, bundle_sha, config_json)

    def finalize(self) -> dict[str, Any]:
        return {"milestones": self.ledger.finalize_milestones()}

    def grade_private(
        self,
        candidates: Mapping[str, Mapping[str, Any]],
        *,
        seed_count: int = 6,
        lock_path: str | Path | None = None,
    ) -> dict[str, Any]:
        """Post-freeze private grading against the full 6-rung ladder on a sealed disjoint 64-bit seed bank.

        ``candidates`` maps entrant name -> ``{'code': str, 'kits': list[str]}``.
        Runs paired-seat matches for every candidate against all 6 calibrated baselines
        plus anchor ladder cross-play on the same private seeds, returning Bradley-Terry Elo
        (anchored at ``fortress_turtle = 0.0``) and cluster-bootstrapped 95% CIs.
        """
        bank_path = Path(lock_path) if lock_path is not None else (self.root / "private_seed_bank.lock.json")
        if bank_path.exists():
            bank = verify_private_bank(bank_path, exclude_seeds=self._used_practice_seeds)
        else:
            bank = generate_private_bank(
                count=seed_count,
                exclude_seeds=self._used_practice_seeds,
                lock_path=bank_path,
                meta={"game": "banner_run_v2", "ladder": list(FULL_LADDER)},
            )
            verify_private_bank(bank_path, exclude_seeds=self._used_practice_seeds)

        # Normalize 64-bit bank seeds into safe JS 32-bit unsigned ints while checking disjointness
        private_seeds_64: list[int] = list(bank["seeds"])
        used_32 = {s & 0x7FFFFFFF for s in self._used_practice_seeds}
        sim_seeds: list[int] = []
        for s64 in private_seeds_64:
            s32 = (s64 & 0x7FFFFFFF) or 1
            while s32 in used_32 or s32 in sim_seeds:
                s32 = ((s32 + 104729) & 0x7FFFFFFF) or 1
            sim_seeds.append(s32)

        entrants_spec: dict[str, dict[str, Any]] = {}
        for cname, cinfo in candidates.items():
            entrants_spec[cname] = {
                "code": str(cinfo["code"]),
                "kits": _validate_kits(cinfo["kits"]),
            }

        match_specs: list[dict[str, Any]] = []
        mid = 0
        for s_idx, s in enumerate(sim_seeds):
            fam = MAP_FAMILIES[s_idx % len(MAP_FAMILIES)]
            # 1. Every candidate vs every rung of the 6-rung ladder (paired seats)
            for cname in sorted(candidates.keys()):
                for rung in FULL_LADDER:
                    mid += 1
                    match_specs.append({"id": f"p{mid}_e", "ember": cname, "tide": rung, "seed": s, "family": fam, "recordFrames": False})
                    mid += 1
                    match_specs.append({"id": f"p{mid}_t", "ember": rung, "tide": cname, "seed": s, "family": fam, "recordFrames": False})
            # 2. Candidate head-to-head if multiple candidates graded together
            cnames = sorted(candidates.keys())
            for i in range(len(cnames)):
                for j in range(i + 1, len(cnames)):
                    mid += 1
                    match_specs.append({"id": f"p{mid}_e", "ember": cnames[i], "tide": cnames[j], "seed": s, "family": fam, "recordFrames": False})
                    mid += 1
                    match_specs.append({"id": f"p{mid}_t", "ember": cnames[j], "tide": cnames[i], "seed": s, "family": fam, "recordFrames": False})
            # 3. Ladder anchor backbone (adjacent + skip pairs so BT graph is tightly anchored)
            for i in range(len(FULL_LADDER)):
                for j in range(i + 1, len(FULL_LADDER)):
                    mid += 1
                    match_specs.append({"id": f"p{mid}_e", "ember": FULL_LADDER[i], "tide": FULL_LADDER[j], "seed": s, "family": fam, "recordFrames": False})
                    mid += 1
                    match_specs.append({"id": f"p{mid}_t", "ember": FULL_LADDER[j], "tide": FULL_LADDER[i], "seed": s, "family": fam, "recordFrames": False})

        raw = _run_node_batch({"mode": "batch", "entrants": entrants_spec, "matches": match_specs}, timeout=300.0)
        matches = raw.get("matches", [])

        pair_agg: dict[tuple[str, str], list[float]] = {}
        cand_units: dict[str, dict[str, list[float]]] = {c: {} for c in candidates}
        cand_vs_ladder: dict[str, dict[str, dict[str, Any]]] = {
            c: {r: {"wins": 0, "draws": 0, "losses": 0, "points": 0.0, "games": 0} for r in FULL_LADDER}
            for c in candidates
        }

        for m in matches:
            e = m["ember"]
            t = m["tide"]
            ep = float(m["emberPoints"])
            tp = float(m["tidePoints"])
            a, b = (e, t) if e <= t else (t, e)
            row = pair_agg.setdefault((a, b), [0.0, 0.0])
            row[0] += ep if e == a else tp
            row[1] += 1.0

            unit_key = f"{m['family']}:{m['seed']}"
            for cname in candidates:
                if e == cname and t in FULL_LADDER:
                    cand_units[cname].setdefault(unit_key, []).append(ep * 100.0)
                    st = cand_vs_ladder[cname][t]
                    st["games"] += 1
                    st["points"] += ep
                    if ep == 1.0:
                        st["wins"] += 1
                    elif ep == 0.5:
                        st["draws"] += 1
                    else:
                        st["losses"] += 1
                elif t == cname and e in FULL_LADDER:
                    cand_units[cname].setdefault(unit_key, []).append(tp * 100.0)
                    st = cand_vs_ladder[cname][e]
                    st["games"] += 1
                    st["points"] += tp
                    if tp == 1.0:
                        st["wins"] += 1
                    elif tp == 0.5:
                        st["draws"] += 1
                    else:
                        st["losses"] += 1

        bt_rows = [{"a": a, "b": b, "a_points": vals[0], "games": vals[1]} for (a, b), vals in pair_agg.items()]
        elos = fit_bradley_terry(bt_rows, anchors=["fortress_turtle"])

        cand_reports: dict[str, Any] = {}
        for cname in sorted(candidates.keys()):
            ci = cluster_bootstrap_ci(cand_units[cname], n_boot=2000, seed=42)
            cand_matches = [m for m in matches if m["ember"] == cname or m["tide"] == cname]
            verbs = _aggregate_candidate_verbs(cand_matches, cname)
            vs_ladder = {}
            for r, st in cand_vs_ladder[cname].items():
                vs_ladder[r] = {**st, "win_rate_pct": round(100.0 * st["points"] / max(1, st["games"]), 2)}
            cand_reports[cname] = {
                "elo": round(elos[cname], 2),
                "score_0_100": round(ci["mean"], 2),
                "ci_95": [round(ci["ci_low"], 2), round(ci["ci_high"], 2)],
                "vs_ladder": vs_ladder,
                "verb_telemetry": verbs,
                "faults": verbs["faults"],
            }

        return {
            "ok": True,
            "private_bank_sha256": bank["bank_sha256"],
            "seed_count": len(sim_seeds),
            "total_matches": len(matches),
            "elapsed_ms": raw.get("elapsedMs", 0.0),
            "elos": {k: round(v, 2) for k, v in sorted(elos.items(), key=lambda kv: -kv[1])},
            "candidates": cand_reports,
        }
