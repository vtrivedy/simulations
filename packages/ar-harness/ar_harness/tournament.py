"""Post-freeze disjoint private seed bank, 2-stage sparse Bradley-Terry Elo, cluster bootstrap, and hierarchical variance analysis.

Zero external dependencies (pure Python 3.12 stdlib).
"""

from __future__ import annotations

from collections import defaultdict
import json
import math
from pathlib import Path
import random
import secrets
from statistics import mean
import time
from typing import Any, Iterable, Mapping, Sequence

from ar_harness.policy import digest


def _quantile(sorted_vals: Sequence[float], p: float) -> float:
    if not sorted_vals:
        raise ValueError("Cannot compute quantile of empty sequence")
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    pos = (len(sorted_vals) - 1) * p
    lo = math.floor(pos)
    hi = math.ceil(pos)
    return float(sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo))


def generate_private_bank(
    count: int,
    exclude_seeds: Iterable[int],
    lock_path: str | Path,
    *,
    meta: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Draw ``count`` unique 64-bit private seeds disjoint from ``exclude_seeds`` and seal ``0o400`` commitment JSON."""
    if isinstance(count, bool) or not isinstance(count, int) or count <= 0:
        raise ValueError("count must be a positive integer")
    path = Path(lock_path).resolve()
    if path.exists() or path.is_symlink():
        raise FileExistsError(f"Private seed bank lock already exists: {path}")

    excluded = {int(s) for s in exclude_seeds}
    drawn: list[int] = []
    seen = set(excluded)
    while len(drawn) < count:
        candidate = secrets.randbits(64)
        if candidate in seen:
            continue
        seen.add(candidate)
        drawn.append(candidate)

    if set(drawn) & excluded:
        raise ValueError("Private seed bank collided with excluded practice/train seeds")

    record: dict[str, Any] = {
        "schema": 1,
        "count": count,
        "seeds": drawn,
        "excluded_count": len(excluded),
        "excluded_sha256": digest(sorted(excluded)),
        "bank_sha256": digest(drawn),
        "created_at": time.time(),
        "meta": dict(meta or {}),
    }
    record["sha256"] = digest(record)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    path.chmod(0o400)
    return record


def verify_private_bank(
    lock_path: str | Path,
    exclude_seeds: Iterable[int] | None = None,
) -> dict[str, Any]:
    """Verify integrity and disjointness of a sealed private seed bank."""
    path = Path(lock_path).resolve()
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Missing or symlinked private seed bank: {path}")
    record = json.loads(path.read_text(encoding="utf-8"))
    body = {k: v for k, v in record.items() if k != "sha256"}
    if digest(body) != record.get("sha256"):
        raise ValueError("Private seed bank commitment digest mismatch")
    seeds = record.get("seeds", [])
    if len(seeds) != record.get("count") or len(set(seeds)) != len(seeds):
        raise ValueError("Private seed bank contains duplicate or mismatched seed count")
    if digest(seeds) != record.get("bank_sha256"):
        raise ValueError("Private seed bank seeds digest mismatch")
    if exclude_seeds is not None:
        excluded = {int(s) for s in exclude_seeds}
        overlap = set(seeds) & excluded
        if overlap:
            raise ValueError(f"Private seed bank overlaps excluded seeds: {sorted(overlap)[:5]}")
    return record


def _canonical_pair(a: str, b: str) -> tuple[str, str]:
    return (a, b) if a <= b else (b, a)


def fit_bradley_terry(
    results: Iterable[Any],
    anchors: Iterable[str] | None = None,
    *,
    iterations: int = 5000,
    tol: float = 1e-10,
) -> dict[str, float]:
    """Fit Bradley-Terry Elo via Minorization-Maximization with tiny uniform prior.

    ``results`` accepts either:
    - 4-tuples ``(a, b, a_points, games)``
    - dicts ``{'a': ..., 'b': ..., 'a_points': ..., 'games': ...}`` (``games`` defaults to 1.0)

    Prior: ``+0.5`` wins per entrant and ``+1/(k-1)`` games per opponent pair, ensuring 0-win
    entrants remain strictly finite. Converted via ``Elo = 400 * log10(p)`` and shifted so
    ``mean(anchors) == 0.0`` when ``anchors`` are given (otherwise mean of all entrants == 0.0).
    """
    agg: dict[tuple[str, str], list[float]] = {}
    name_set: set[str] = set()
    anchor_list = list(anchors) if anchors is not None else []
    name_set.update(anchor_list)

    for row in results:
        if isinstance(row, Mapping):
            a = str(row["a"])
            b = str(row["b"])
            pts = float(row["a_points"])
            n = float(row.get("games", 1.0))
        else:
            a, b, pts, n = row
            a, b, pts, n = str(a), str(b), float(pts), float(n)
        if a == b:
            raise ValueError(f"Self-play match not allowed in Bradley-Terry fit: {a!r}")
        if n <= 0 or pts < -1e-9 or pts > n + 1e-9:
            raise ValueError(f"Invalid match score for ({a}, {b}): points={pts}, games={n}")
        name_set.add(a)
        name_set.add(b)
        key = _canonical_pair(a, b)
        a_pts = pts if key[0] == a else (n - pts)
        entry = agg.setdefault(key, [0.0, 0.0])
        entry[0] += a_pts
        entry[1] += n

    names = sorted(name_set)
    k = len(names)
    if k == 0:
        return {}
    if k == 1:
        return {names[0]: 0.0}

    idx = {name: i for i, name in enumerate(names)}
    wins = [0.5] * k  # tiny prior keeps 0-win entrants finite
    prior_g = 1.0 / max(k - 1, 1)
    games: list[list[float]] = [[0.0 if i == j else prior_g for j in range(k)] for i in range(k)]

    for (a, b), (pts_a, n) in agg.items():
        i, j = idx[a], idx[b]
        wins[i] += pts_a
        wins[j] += n - pts_a
        games[i][j] += n
        games[j][i] += n

    p = [1.0] * k
    for _ in range(iterations):
        new_p = [0.0] * k
        for i in range(k):
            pi = p[i]
            g_row = games[i]
            denom = 0.0
            for j in range(k):
                if i != j:
                    denom += g_row[j] / (pi + p[j])
            new_p[i] = wins[i] / denom if denom > 0.0 else pi

        log_mean = sum(math.log(x) for x in new_p) / k
        scale = math.exp(log_mean)
        new_p = [x / scale for x in new_p]

        max_diff = max(abs(new_p[i] - p[i]) for i in range(k))
        p = new_p
        if max_diff < tol:
            break

    elos = {names[i]: 400.0 * math.log10(p[i]) for i in range(k)}
    if anchor_list:
        missing = [a for a in anchor_list if a not in elos]
        if missing:
            raise ValueError(f"Unknown anchors: {', '.join(missing)}")
        shift = sum(elos[a] for a in anchor_list) / len(anchor_list)
    else:
        shift = sum(elos.values()) / k

    return {name: round(val - shift, 6) for name, val in elos.items()}


def plan_stage_a(
    entrants: Sequence[str],
    anchors: Sequence[str],
    r_random: int = 4,
    seed: int = 0,
    *,
    references: Sequence[str] = (),
) -> list[tuple[str, str]]:
    """Plan Stage A sparse pairs: every non-reference entrant vs every anchor/reference + ``r_random`` random others."""
    all_names = list(dict.fromkeys([*entrants, *anchors, *references]))
    anchor_set = set(anchors)
    ref_set = set(references)
    fixed = [n for n in all_names if n in anchor_set or n in ref_set]
    others = [n for n in all_names if n not in anchor_set and n not in ref_set]

    rng = random.Random(seed)
    pairs: set[tuple[str, str]] = set()
    for n in all_names:
        if n in ref_set:
            continue
        for f in fixed:
            if f != n:
                pairs.add(_canonical_pair(n, f))
        pool = [m for m in others if m != n]
        for m in rng.sample(pool, min(max(0, int(r_random)), len(pool))):
            pairs.add(_canonical_pair(n, m))
    return sorted(pairs)


def plan_stage_b(
    provisional_elos: Mapping[str, float],
    k_neighbors: int = 24,
    existing_pairs: Iterable[tuple[str, str]] = (),
    *,
    references: Sequence[str] = (),
) -> list[tuple[str, str]]:
    """Plan Stage B refinement pairs: each non-reference entrant vs its ``k_neighbors`` nearest provisional Elo neighbors.

    Pairs already present in ``existing_pairs`` are omitted so Stage B returns newly added matchups.
    """
    ref_set = set(references)
    existing = {_canonical_pair(str(a), str(b)) for a, b in existing_pairs}
    names = sorted(provisional_elos.keys())
    out: set[tuple[str, str]] = set()
    k = max(0, int(k_neighbors))

    for n in names:
        if n in ref_set:
            continue
        near = sorted(
            (m for m in names if m != n),
            key=lambda m: (abs(float(provisional_elos[m]) - float(provisional_elos[n])), m),
        )[:k]
        for m in near:
            pair = _canonical_pair(n, m)
            if pair not in existing:
                out.add(pair)
    return sorted(out)


def cluster_bootstrap_ci(
    unit_scores: Mapping[Any, Sequence[float] | float] | Sequence[Sequence[float] | float],
    n_boot: int = 2000,
    seed: int = 0,
    *,
    alpha: float = 0.05,
) -> dict[str, Any]:
    """Cluster bootstrap CI resampling whole map/seed units (preserving paired side-swaps)."""
    if n_boot < 100:
        raise ValueError("n_boot must be at least 100")
    if not (0.0 < alpha < 1.0):
        raise ValueError("alpha must be between 0 and 1")

    unit_means: list[float] = []
    if isinstance(unit_scores, Mapping):
        items = [unit_scores[k] for k in sorted(unit_scores.keys(), key=str)]
    else:
        items = list(unit_scores)

    for entry in items:
        if isinstance(entry, (int, float)) and not isinstance(entry, bool):
            val = float(entry)
            if not math.isfinite(val):
                raise ValueError("Non-finite score in cluster_bootstrap_ci")
            unit_means.append(val)
        else:
            vals = [float(x) for x in entry]
            if not vals:
                continue
            if any(not math.isfinite(v) for v in vals):
                raise ValueError("Non-finite score in cluster_bootstrap_ci")
            unit_means.append(sum(vals) / len(vals))

    n_units = len(unit_means)
    if n_units == 0:
        raise ValueError("unit_scores must contain at least one non-empty unit")

    rng = random.Random(seed)
    boot_means: list[float] = []
    for _ in range(n_boot):
        total = 0.0
        for _ in range(n_units):
            total += unit_means[rng.randrange(n_units)]
        boot_means.append(total / n_units)

    boot_means.sort()
    obs_mean = sum(unit_means) / n_units
    return {
        "mean": round(obs_mean, 6),
        "ci_low": round(_quantile(boot_means, alpha / 2.0), 6),
        "ci_high": round(_quantile(boot_means, 1.0 - alpha / 2.0), 6),
        "alpha": alpha,
        "n_units": n_units,
        "n_boot": n_boot,
    }


def _sample_var(values: Sequence[float]) -> float:
    n = len(values)
    if n < 2:
        return 0.0
    m = sum(values) / n
    return sum((x - m) ** 2 for x in values) / (n - 1)


def hierarchical_analyze(
    records: Iterable[Mapping[str, Any]],
    forfeits: Iterable[str] = (),
) -> dict[str, Any]:
    """Analyze nested evaluation records keeping crashed/forfeit entrants at 0.0 points.

    Each record supports ``entrant``, ``seed``, ``attempt`` (default 0), ``eval_unit``,
    ``score``, and optional ``forfeit``/``crashed`` bool flag.

    Computes per-entrant means (with forfeited entrants explicitly retained at 0.0) and
    hierarchical variance decomposition into ``seed_sd``, ``attempt_sd``, and ``eval_sd``.
    """
    forfeit_set = {str(f) for f in forfeits}
    # entrant -> seed -> attempt -> list[score]
    tree: dict[str, dict[str, dict[str, list[float]]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(list))
    )

    for rec in records:
        entrant = str(rec.get("entrant", "default"))
        seed_key = str(rec.get("seed", 0))
        attempt_key = str(rec.get("attempt", 0))
        is_forfeit = bool(rec.get("forfeit") or rec.get("crashed"))
        if is_forfeit:
            forfeit_set.add(entrant)
            score = 0.0
        else:
            raw_score = rec.get("score")
            if raw_score is None:
                forfeit_set.add(entrant)
                score = 0.0
            else:
                score = float(raw_score)
                if not math.isfinite(score):
                    raise ValueError(f"Non-finite score for entrant {entrant!r}")
        tree[entrant][seed_key][attempt_key].append(score)

    for f_entrant in sorted(forfeit_set):
        if f_entrant not in tree:
            tree[f_entrant]["forfeit"]["0"].append(0.0)

    entrant_summary: dict[str, dict[str, Any]] = {}
    all_seed_vars: list[float] = []
    all_attempt_vars: list[float] = []
    all_eval_vars: list[float] = []

    for entrant in sorted(tree.keys()):
        seeds_map = tree[entrant]
        is_forfeit = entrant in forfeit_set
        seed_means: list[float] = []
        attempt_within_vars: list[float] = []
        eval_within_vars: list[float] = []
        n_obs = 0

        for seed_key, attempts_map in sorted(seeds_map.items()):
            attempt_means: list[float] = []
            for attempt_key, scores in sorted(attempts_map.items()):
                n_obs += len(scores)
                attempt_means.append(mean(scores))
                if len(scores) >= 2:
                    eval_within_vars.append(_sample_var(scores))
            seed_means.append(mean(attempt_means))
            if len(attempt_means) >= 2:
                attempt_within_vars.append(_sample_var(attempt_means))

        e_mean = 0.0 if is_forfeit else (mean(seed_means) if seed_means else 0.0)
        entrant_summary[entrant] = {
            "mean": round(e_mean, 6),
            "forfeit": is_forfeit,
            "n_seeds": len(seeds_map),
            "n_observations": n_obs,
        }

        if not is_forfeit:
            # ANOVA-style variance component estimation per entrant:
            # var_eval = mean within-attempt variance
            # var_attempt = max(0, mean within-seed attempt variance - var_eval / avg_evals_per_attempt)
            # var_seed = max(0, between-seed variance - within-seed contribution)
            eval_var = mean(eval_within_vars) if eval_within_vars else 0.0
            attempt_counts = [len(s) for am in seeds_map.values() for s in am.values()]
            n_eval_avg = mean(attempt_counts) if attempt_counts else 1.0
            raw_attempt_var = mean(attempt_within_vars) if attempt_within_vars else 0.0
            attempt_var = max(0.0, raw_attempt_var - (eval_var / max(1.0, n_eval_avg)))

            n_att_avg = mean([len(am) for am in seeds_map.values()]) if seeds_map else 1.0
            raw_seed_var = _sample_var(seed_means) if len(seed_means) >= 2 else 0.0
            seed_var = max(
                0.0,
                raw_seed_var - (attempt_var / max(1.0, n_att_avg)) - (eval_var / max(1.0, n_att_avg * n_eval_avg)),
            )
            all_eval_vars.append(eval_var)
            all_attempt_vars.append(attempt_var)
            all_seed_vars.append(seed_var)

    eval_sd = math.sqrt(mean(all_eval_vars)) if all_eval_vars else 0.0
    attempt_sd = math.sqrt(mean(all_attempt_vars)) if all_attempt_vars else 0.0
    seed_sd = math.sqrt(mean(all_seed_vars)) if all_seed_vars else 0.0

    overall_mean = mean([v["mean"] for v in entrant_summary.values()]) if entrant_summary else 0.0
    return {
        "entrants": entrant_summary,
        "forfeits": sorted(forfeit_set),
        "n_entrants": len(entrant_summary),
        "overall_mean": round(overall_mean, 6),
        "seed_sd": round(seed_sd, 6),
        "attempt_sd": round(attempt_sd, 6),
        "eval_sd": round(eval_sd, 6),
    }
