"""Zero-import offline validator for ``game_rules/**/*.md`` and ``benchmark.json`` contracts."""

from __future__ import annotations

import json
import math
from pathlib import Path
import re
from typing import Any

FORBIDDEN_PATH_TOKENS = ("private", "hidden", "evidence", ".local", "checkpoints")
FENCE_RE = re.compile(r"^\s*(?:```|~~~)", re.MULTILINE)
FORBIDDEN_HTML_RE = re.compile(r"<\s*/?\s*(?:details|script)\b", re.IGNORECASE)
MD_LINK_RE = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
FORBIDDEN_REF_RE = re.compile(
    r"(?:^|[\s(`'\"/\\])(?:" + "|".join(re.escape(tok) for tok in FORBIDDEN_PATH_TOKENS) + r")(?:/|\\|$|[\s)`'\".,;:])",
    re.IGNORECASE,
)


def _is_positive_number(value: Any) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(value)
        and float(value) > 0.0
    )


def check_rulebook(rules_dir: str | Path) -> dict[str, Any]:
    """Validate ``game_rules/**/*.md`` offline.

    Fails on:
    - missing directory or missing ``README.md``
    - symlinks (files or directories)
    - non-``.md`` files
    - empty or whitespace-only files
    - fenced code blocks (```` ``` ```` or ``~~~``)
    - ``<details>`` or ``<script>`` HTML tags
    - escaping or broken relative Markdown links
    - references to forbidden host-only paths (``private``, ``hidden``, ``evidence``, ``.local``, ``checkpoints``)
    """
    root = Path(rules_dir)
    errors: list[str] = []
    checked: list[str] = []

    if root.is_symlink():
        return {"ok": False, "errors": [f"Rulebook root is a symlink: {root}"], "checked_files": []}
    if not root.is_dir():
        return {"ok": False, "errors": [f"Rulebook directory does not exist: {root}"], "checked_files": []}

    resolved_root = root.resolve()
    has_readme = False

    for entry in sorted(root.rglob("*")):
        rel = entry.relative_to(root).as_posix()
        if entry.is_symlink():
            errors.append(f"{rel}: symlinks are forbidden in game_rules")
            continue
        if any(part in FORBIDDEN_PATH_TOKENS for part in entry.relative_to(root).parts):
            errors.append(f"{rel}: forbidden path segment in game_rules")
            continue
        if entry.is_dir():
            continue
        if entry.suffix != ".md":
            errors.append(f"{rel}: non-Markdown file forbidden in game_rules")
            continue

        checked.append(rel)
        if rel == "README.md":
            has_readme = True

        try:
            text = entry.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            errors.append(f"{rel}: unreadable UTF-8 file ({exc})")
            continue

        if not text.strip():
            errors.append(f"{rel}: empty rulebook file")
            continue

        if FENCE_RE.search(text):
            errors.append(f"{rel}: fenced code blocks are forbidden in game_rules")

        if FORBIDDEN_HTML_RE.search(text):
            errors.append(f"{rel}: <details> and <script> HTML tags are forbidden in game_rules")

        if FORBIDDEN_REF_RE.search(text):
            errors.append(f"{rel}: contains forbidden path reference ({', '.join(FORBIDDEN_PATH_TOKENS)})")

        for match in MD_LINK_RE.finditer(text):
            raw_target = match.group(1).strip()
            if raw_target.startswith(("http://", "https://", "mailto:", "#")):
                continue
            target_no_frag = raw_target.split("#", 1)[0].split("?", 1)[0]
            if not target_no_frag:
                continue
            if "\\" in target_no_frag or target_no_frag.startswith("/"):
                errors.append(f"{rel}: absolute or backslash link forbidden: {raw_target!r}")
                continue
            target_path = entry.parent / target_no_frag
            try:
                resolved_target = target_path.resolve()
            except OSError:
                errors.append(f"{rel}: unresolvable link: {raw_target!r}")
                continue
            if not resolved_target.is_relative_to(resolved_root):
                errors.append(f"{rel}: link escapes game_rules root: {raw_target!r}")
                continue
            if any(part in FORBIDDEN_PATH_TOKENS for part in resolved_target.relative_to(resolved_root).parts):
                errors.append(f"{rel}: link references forbidden path: {raw_target!r}")
                continue
            if not resolved_target.exists():
                errors.append(f"{rel}: broken link target: {raw_target!r}")

    if not has_readme:
        errors.append("game_rules/README.md is required")

    return {"ok": len(errors) == 0, "errors": errors, "checked_files": checked}


def check_benchmark_json(benchmark_path: str | Path) -> dict[str, Any]:
    """Validate public ``benchmark.json`` contract offline without importing any game code."""
    path = Path(benchmark_path)
    errors: list[str] = []

    if path.is_symlink() or not path.is_file():
        return {"ok": False, "errors": [f"Missing or symlinked benchmark.json: {path}"]}

    try:
        raw_text = path.read_text(encoding="utf-8")
        spec = json.loads(raw_text)
    except (OSError, ValueError) as exc:
        return {"ok": False, "errors": [f"Invalid benchmark.json: {exc}"]}

    if not isinstance(spec, dict):
        return {"ok": False, "errors": ["benchmark.json root must be a JSON object"]}

    def require(cond: bool, msg: str) -> None:
        if not cond:
            errors.append(msg)

    require(spec.get("schema_version") == 1, "schema_version must be 1")
    require(isinstance(spec.get("game"), str) and bool(spec["game"].strip()), "game must be a non-empty string")
    require(
        isinstance(spec.get("benchmark_id"), str) and bool(spec["benchmark_id"].strip()),
        "benchmark_id must be a non-empty string",
    )

    budget = spec.get("budget")
    require(isinstance(budget, dict), "budget object is required")
    if isinstance(budget, dict):
        require(
            budget.get("accounting") == "allocated_worker_wall_time",
            "budget.accounting must be 'allocated_worker_wall_time'",
        )
        require(
            budget.get("default_mode") in ("seconds", "usd"),
            "budget.default_mode must be 'seconds' or 'usd'",
        )
        sec_mode = budget.get("seconds_mode")
        require(isinstance(sec_mode, dict), "budget.seconds_mode is required")
        if isinstance(sec_mode, dict):
            for field in ("research_seconds", "smoke_research_seconds"):
                require(
                    _is_positive_number(sec_mode.get(field)),
                    f"budget.seconds_mode.{field} must be a positive finite number",
                )

        usd_mode = budget.get("usd_mode")
        require(isinstance(usd_mode, dict), "budget.usd_mode is required")
        if isinstance(usd_mode, dict):
            for field in ("research_usd", "smoke_research_usd", "wall_seconds", "smoke_wall_seconds"):
                require(
                    _is_positive_number(usd_mode.get(field)),
                    f"budget.usd_mode.{field} must be a positive finite number",
                )

    evaluation = spec.get("evaluation")
    require(isinstance(evaluation, dict), "evaluation object is required")
    if isinstance(evaluation, dict):
        require(
            isinstance(evaluation.get("primary_metric"), str) and bool(evaluation["primary_metric"].strip()),
            "evaluation.primary_metric is required",
        )
        scale = evaluation.get("score_scale")
        require(
            isinstance(scale, list)
            and len(scale) == 2
            and not isinstance(scale[0], bool)
            and not isinstance(scale[1], bool)
            and scale[0] == 0
            and scale[1] == 100,
            "evaluation.score_scale must be [0, 100]",
        )

    # Scan string values for forbidden path references
    def _scan(obj: Any, loc: str) -> None:
        if isinstance(obj, str):
            parts = re.split(r"[/\\]", obj)
            if any(p in FORBIDDEN_PATH_TOKENS for p in parts):
                errors.append(f"{loc}: references forbidden path token ({obj!r})")
        elif isinstance(obj, dict):
            for k, v in obj.items():
                _scan(v, f"{loc}.{k}")
        elif isinstance(obj, list):
            for idx, v in enumerate(obj):
                _scan(v, f"{loc}[{idx}]")

    _scan(spec, "benchmark")
    return {"ok": len(errors) == 0, "errors": errors, "benchmark_id": spec.get("benchmark_id")}


def validate_contract(rules_dir: str | Path, benchmark_path: str | Path | None = None) -> dict[str, Any]:
    """Run both rulebook and optional benchmark.json validation offline."""
    rule_res = check_rulebook(rules_dir)
    errors = list(rule_res["errors"])
    bench_res = None
    if benchmark_path is not None:
        bench_res = check_benchmark_json(benchmark_path)
        errors.extend(bench_res["errors"])
    return {
        "ok": len(errors) == 0,
        "errors": errors,
        "rulebook": rule_res,
        "benchmark": bench_res,
    }
