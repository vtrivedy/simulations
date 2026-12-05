"""Dual-mode research compute pricing, concurrency limits, and wall-clock derivation.

Two budget modes are supported per session:
- ``seconds``: serial execution (1 job at a time); non-training worker shapes are charged
  ``rate(shape) / rate(train_shape)`` allocation seconds per wall second.
- ``usd``: parallel execution (up to ``PARALLEL`` limits); every worker second is charged
  at its shape's frozen list price in USD.
"""

from __future__ import annotations

import math
from typing import Any, Mapping

SECONDS = "seconds"
USD = "usd"
MODES = (SECONDS, USD)

# Frozen list pricing in USD per wall second.
PRICE: dict[str, float] = {
    "gpu": 0.000542,
    "cpu_core": 0.00003942,
    "memory_gib": 0.00000667,
}

LINEAR: dict[str, int | None] = {
    "max_concurrent_jobs": 1,
    "max_concurrent_gpus": 1,
    "max_concurrent_cpu_cores": None,
}

PARALLEL: dict[str, int | None] = {
    "max_concurrent_jobs": 4,
    "max_concurrent_gpus": 2,
    "max_concurrent_cpu_cores": 64,
}

MAX_WALL_SECONDS = 82800.0
DEFAULT_TRAIN_SHAPE: dict[str, int | float] = {
    "gpu": 1,
    "cpu_cores": 4,
    "memory_mib": 16384,
}


def normalize_shape(shape: Mapping[str, Any] | None) -> dict[str, float]:
    """Validate and normalize a worker resource shape dict."""
    raw = dict(DEFAULT_TRAIN_SHAPE if shape is None else shape)
    gpu = raw.get("gpu", 0)
    cpu_cores = raw.get("cpu_cores", raw.get("cpu", 0))
    if "memory_mib" in raw:
        memory_mib = raw["memory_mib"]
    elif "memory_gib" in raw:
        memory_mib = raw["memory_gib"] * 1024.0
    elif "memory" in raw:
        memory_mib = raw["memory"] * 1024.0
    else:
        memory_mib = 0.0

    for label, val in (("gpu", gpu), ("cpu_cores", cpu_cores), ("memory_mib", memory_mib)):
        if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(val) or val < 0:
            raise ValueError(f"Worker shape {label} must be a non-negative finite number")

    return {
        "gpu": float(gpu),
        "cpu_cores": float(cpu_cores),
        "memory_mib": float(memory_mib),
    }


def rate(shape: Mapping[str, Any]) -> float:
    """US dollars per wall second for a worker of ``shape``."""
    norm = normalize_shape(shape)
    usd_per_sec = (
        norm["gpu"] * PRICE["gpu"]
        + norm["cpu_cores"] * PRICE["cpu_core"]
        + (norm["memory_mib"] / 1024.0) * PRICE["memory_gib"]
    )
    return round(usd_per_sec, 10)


def seconds_weight(shape: Mapping[str, Any], train_shape: Mapping[str, Any] | None = None) -> float:
    """Allocation seconds charged per wall second of ``shape`` in seconds mode (1.0 for train_shape)."""
    train_rate = rate(DEFAULT_TRAIN_SHAPE if train_shape is None else train_shape)
    if train_rate <= 0:
        raise ValueError("Training worker shape must have a positive price rate")
    return rate(shape) / train_rate


def charge_rate(
    mode: str,
    shape: Mapping[str, Any],
    train_shape: Mapping[str, Any] | None = None,
) -> float:
    """Session-unit cost per wall second of ``shape`` (training-worker seconds or USD)."""
    if mode not in MODES:
        raise ValueError(f"Unsupported budget mode: {mode!r}; expected one of {MODES}")
    if mode == SECONDS:
        return seconds_weight(shape, train_shape)
    return rate(shape)


def limits(mode: str) -> dict[str, int | None]:
    """Concurrency limits for ``mode``."""
    if mode not in MODES:
        raise ValueError(f"Unsupported budget mode: {mode!r}; expected one of {MODES}")
    return dict(PARALLEL if mode == USD else LINEAR)


def choose(
    default_mode: str = SECONDS,
    budget_mode: str | None = None,
    research_seconds: float | None = None,
    research_usd: float | None = None,
) -> str:
    """Resolve session budget mode from explicit flag, amount flag, or game default."""
    if default_mode not in MODES:
        raise ValueError(f"Default budget mode must be one of {MODES}")
    if budget_mode is not None and budget_mode not in MODES:
        raise ValueError(f"budget_mode must be one of {', '.join(MODES)}")
    if research_seconds is not None and research_usd is not None:
        raise ValueError("Specify research_seconds (seconds mode) or research_usd (usd mode), not both")
    implied = SECONDS if research_seconds is not None else USD if research_usd is not None else None
    if budget_mode and implied and budget_mode != implied:
        raise ValueError(
            f"budget_mode={budget_mode!r} conflicts with research_{'seconds' if implied == SECONDS else 'usd'}"
        )
    return budget_mode or implied or default_mode


def wall_seconds_for(
    mode: str,
    research_seconds: float | None = None,
    default_wall: float = 18000.0,
) -> float:
    """Compute wall-clock session limit for ``mode``.

    In ``seconds`` mode, derives ``min(82800.0, 2 * research_seconds + 3600)`` when
    ``research_seconds`` is provided; otherwise falls back to ``default_wall``.
    """
    if mode not in MODES:
        raise ValueError(f"Unsupported budget mode: {mode!r}")
    if mode == SECONDS and research_seconds is not None:
        if isinstance(research_seconds, bool) or not math.isfinite(research_seconds) or research_seconds < 0:
            raise ValueError("research_seconds must be a non-negative finite number")
        return float(min(MAX_WALL_SECONDS, 2.0 * float(research_seconds) + 3600.0))
    if isinstance(default_wall, bool) or not math.isfinite(default_wall) or default_wall <= 0:
        raise ValueError("default_wall must be a positive finite number")
    return float(min(MAX_WALL_SECONDS, float(default_wall)))


def describe(mode: str) -> str:
    """Human-readable summary of how compute jobs are scheduled and billed in ``mode``."""
    if mode == USD:
        return (
            f"Parallel USD mode: up to {PARALLEL['max_concurrent_jobs']} concurrent jobs "
            f"(at most {PARALLEL['max_concurrent_gpus']} GPUs, {PARALLEL['max_concurrent_cpu_cores']} CPU cores); "
            "each worker second is billed at its shape's frozen list price, and active jobs hold their full grant "
            "until settled."
        )
    if mode == SECONDS:
        return (
            "Serial seconds mode: one job at a time; training-shape workers are charged 1.0x wall seconds and "
            "alternate shapes are charged rate(shape)/rate(train_shape) allocation seconds per wall second."
        )
    raise ValueError(f"Unsupported budget mode: {mode!r}")
