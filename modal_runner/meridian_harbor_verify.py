"""Modal End-to-End Verification & 4-Seat Rotating Anchor-Opponent GPT-6-Luna Calibration Runner
for MERIDIAN (`meridian.v1`) Phase 4 (`meridian_harbor_verify.py`).

Entrypoints (`modal run modal_runner/meridian_harbor_verify.py --task <task> ...`):
- verify:    Runs Harbor verifier (`harbor/meridian/tests/test.sh` & `verify.ts`), MCP stdio check,
             Dockerfile path/secret audit, and `anchor.test.ts` + `harness.test.ts` on Node 22 & Bun inside Modal.
- calibrate: Runs a 4-seat rotating 1-vs-3 Anchor-Opponent real `gpt-6-luna` calibration (1 seed x 4 seats
             in parallel on Modal) AND verifies every real LLM trace with Harbor `test.sh` inside the container!
- all:       Runs both `verify` and `calibrate` end-to-end and writes a clean calibration summary JSON.

SECURITY:
  - `~/.codex/auth.json` is NEVER baked into Modal images or committed to git.
  - Auth is injected strictly at runtime via ephemeral `modal.Secret.from_dict({"CODEX_AUTH_JSON_B64": ...})`.
  - Inside containers, auth is materialized with `0600` inside a `0700` temp dir, stripped from child env,
    and wiped on temp dir exit.
"""

from __future__ import annotations

import base64
import json
import math
import os
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import modal

APP_NAME = "meridian-harbor-verify"
LUNA_MODEL_SLUG = "gpt-6-luna"
CODEX_NPM_VERSION = "0.172.0"
REPO_ROOT = Path(__file__).resolve().parent.parent
SECRET_ENV = "CODEX_AUTH_JSON_B64"
FIRM_SEATS = ["NORTHWIND", "IRONWORKS", "TIDEWAY", "HARBORCREST"]

WORKSPACE_IGNORE = [
    ".git",
    ".git/**",
    "**/node_modules",
    "**/node_modules/**",
    "runs",
    "runs/**",
    "replays",
    "replays/**",
    "**/dist",
    "**/dist/**",
    "**/build",
    "**/build/**",
    "**/.venv",
    "**/.venv/**",
    "**/__pycache__",
    "**/__pycache__/**",
    "**/*.log",
    ".env",
    ".env.*",
]

app = modal.App(APP_NAME)

base_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("curl", "ca-certificates", "git", "unzip", "gnupg", "xz-utils", "bash")
    .run_commands(
        "curl -fsSL https://deb.nodesource.com/setup_22.x | bash -",
        "apt-get install -y nodejs",
        "curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash",
        f"npm install -g @openai/codex@{CODEX_NPM_VERSION}",
        "node -v && npm -v && bun -v && codex --version",
    )
)
workspace_image = base_image.add_local_dir(str(REPO_ROOT), remote_path="/app", ignore=WORKSPACE_IGNORE)

_T95 = {
    1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306,
    9: 2.262, 10: 2.228, 11: 2.201, 12: 2.179, 13: 2.160, 14: 2.145, 15: 2.131,
}


def _t95(df: int) -> float:
    if df <= 0:
        return 0.0
    if df <= 15:
        return _T95[df]
    return 1.96


def summarize_series(values: list[float]) -> dict[str, float | int]:
    n = len(values)
    if n == 0:
        return {"n": 0, "mean": 0.0, "std": 0.0, "ci95HalfWidth": 0.0, "ci95Low": 0.0, "ci95High": 0.0}
    s = sorted(values)
    mean = sum(s) / n
    std = math.sqrt(sum((v - mean) ** 2 for v in s) / (n - 1)) if n > 1 else 0.0
    hw = _t95(n - 1) * std / math.sqrt(n) if n > 1 else 0.0
    return {
        "n": n,
        "mean": round(mean, 4),
        "std": round(std, 4),
        "ci95HalfWidth": round(hw, 4),
        "ci95Low": round(mean - hw, 4),
        "ci95High": round(mean + hw, 4),
        "min": round(s[0], 4),
        "max": round(s[-1], 4),
    }


def _make_codex_auth_secret() -> modal.Secret:
    path = Path(os.environ.get("CODEX_AUTH_PATH", Path.home() / ".codex" / "auth.json"))
    if not path.is_file():
        raise FileNotFoundError(f"Codex auth file not found at {path}.")
    raw = path.read_bytes()
    parsed = json.loads(raw.decode("utf-8"))
    if not isinstance(parsed, dict) or ("tokens" not in parsed and "OPENAI_API_KEY" not in parsed):
        raise ValueError("Codex auth.json missing credentials.")
    return modal.Secret.from_dict({SECRET_ENV: base64.b64encode(raw).decode("ascii")})


def _materialize_codex_home(parent: Path, auth_bytes: bytes) -> Path:
    home = parent / "codex_home"
    home.mkdir(parents=True, exist_ok=True)
    os.chmod(home, 0o700)
    auth = home / "auth.json"
    auth.write_bytes(auth_bytes)
    os.chmod(auth, 0o600)
    return home


@app.function(image=workspace_image, timeout=600, cpu=2.0, memory=2048)
def verify_harbor_and_anchor_suite() -> dict[str, Any]:
    """Verifies Harbor test.sh / verify.ts, stdio MCP server, Dockerfile integrity,
    and runs anchor.test.ts + harness.test.ts on both Node 22 and Bun inside Modal."""
    app_dir = Path("/app")
    checks: list[dict[str, Any]] = []

    def run_cmd(name: str, cmd: list[str], env: dict[str, str] | None = None) -> dict[str, Any]:
        t0 = time.monotonic()
        proc = subprocess.run(cmd, cwd=str(app_dir), env=env, capture_output=True, text=True)
        return {
            "name": name,
            "cmd": " ".join(cmd),
            "ok": proc.returncode == 0,
            "returncode": proc.returncode,
            "elapsed_ms": int((time.monotonic() - t0) * 1000),
            "stdout_tail": proc.stdout[-1500:],
            "stderr_tail": proc.stderr[-1000:],
        }

    # 1. Harbor test.sh self-check writing to standard /logs/verifier
    verifier_dir = Path("/logs/verifier")
    verifier_dir.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    env["HARBOR_VERIFIER_OUTPUT_DIR"] = str(verifier_dir)
    sh_res = run_cmd(
        "harbor_test_sh_self_check",
        ["bash", "harbor/meridian/tests/test.sh", "--self-check", "--seed", "1"],
        env=env,
    )
    reward_path = verifier_dir / "reward.txt"
    metrics_path = verifier_dir / "metrics.json"
    harbor_metrics: dict[str, Any] | None = None
    reward_txt = ""
    if reward_path.is_file() and metrics_path.is_file():
        reward_txt = reward_path.read_text(encoding="utf-8").strip()
        harbor_metrics = json.loads(metrics_path.read_text(encoding="utf-8"))
        inv = harbor_metrics.get("invariants") or {}
        sh_res["ok"] = bool(
            sh_res["ok"]
            and harbor_metrics.get("passed") is True
            and inv.get("exactCashConservation") is True
            and inv.get("exactCargoConservation") is True
            and inv.get("zeroLeakCompliance") is True
            and inv.get("bitwiseReplayIntegrity") is True
            and inv.get("scoreIntegrity") is True
        )
        sh_res["reward_txt"] = reward_txt
        sh_res["stateHash"] = inv.get("stateHash")
    else:
        sh_res["ok"] = False
        sh_res["error"] = "Missing reward.txt or metrics.json in /logs/verifier"
    checks.append(sh_res)

    # 2. Harbor Dockerfile COPY source existence & zero-secret audit
    dockerfile_text = (app_dir / "harbor" / "meridian" / "Dockerfile").read_text(encoding="utf-8")
    missing_sources: list[str] = []
    for line in dockerfile_text.splitlines():
        s = line.strip()
        if s.startswith("COPY "):
            parts = s.split()
            for src in parts[1:-1]:
                if not (app_dir / src).exists():
                    missing_sources.append(src)
    secret_hit = any(tok in dockerfile_text for tok in ("OPENAI_API_KEY", "CODEX_AUTH", ".codex/auth", "sk-"))
    checks.append(
        {
            "name": "harbor_dockerfile_audit",
            "ok": len(missing_sources) == 0 and not secret_hit,
            "missing_sources": missing_sources,
            "secret_hit": secret_hit,
        }
    )

    # 3. Node 22 & Bun test suites (anchor.test.ts + harness.test.ts)
    checks.append(
        run_cmd(
            "anchor_test_node22",
            ["node", "--test", "packages/meridian-harness/test/anchor.test.ts"],
        )
    )
    checks.append(
        run_cmd(
            "anchor_test_bun",
            ["bun", "test", "--timeout", "60000", "packages/meridian-harness/test/anchor.test.ts"],
        )
    )
    checks.append(
        run_cmd(
            "harness_test_node22",
            ["node", "--test", "packages/meridian-harness/test/harness.test.ts"],
        )
    )
    checks.append(
        run_cmd(
            "harness_test_bun",
            ["bun", "test", "--timeout", "60000", "packages/meridian-harness/test/harness.test.ts"],
        )
    )

    return {
        "ok": all(c["ok"] for c in checks),
        "harborSelfCheckMetrics": harbor_metrics,
        "checks": checks,
    }


@app.function(image=workspace_image, timeout=2400, cpu=4.0, memory=4096)
def run_anchor_seat_calibration(job: dict[str, Any]) -> dict[str, Any]:
    """Runs ONE 1-vs-3 Anchor-Opponent seat episode with real GPT-6-Luna and verifies the trace
    with Harbor `test.sh` inside the same Modal container."""
    t0 = time.monotonic()
    b64 = os.environ.get(SECRET_ENV, "")
    if not b64:
        return {"ok": False, "seat": job["seat"], "seed": job["seed"], "error": f"{SECRET_ENV} missing."}
    auth_bytes = base64.b64decode(b64)

    with tempfile.TemporaryDirectory(prefix=f"mer_anchor_{job['seat']}_") as tmp:
        tmp_path = Path(tmp)
        codex_home = _materialize_codex_home(tmp_path, auth_bytes)
        trace_path = tmp_path / "trace.jsonl"
        report_path = tmp_path / "report.json"
        verifier_dir = tmp_path / "verifier_out"
        verifier_dir.mkdir(parents=True, exist_ok=True)

        env = {k: v for k, v in os.environ.items() if k != SECRET_ENV}
        env["CODEX_HOME"] = str(codex_home)

        cmd = [
            "node",
            "packages/meridian-harness/src/cli.ts",
            "anchor",
            "--candidate",
            "luna",
            "--seat",
            str(job["seat"]),
            "--seed",
            str(job["seed"]),
            "--mode",
            str(job.get("study_mode", "market_contracts")),
            "--mix",
            str(job.get("mix", "0.2,0.2,0.6")),
            "--model",
            str(job.get("model", LUNA_MODEL_SLUG)),
            "--reasoning-effort",
            str(job.get("reasoning_effort", "low")),
            "--timeout-ms",
            str(job.get("timeout_ms", 120_000)),
            "--max-retries",
            str(job.get("max_retries", 3)),
            "--trace-out",
            str(trace_path),
            "--report-out",
            str(report_path),
            "--verbose",
        ]
        if job.get("regime"):
            cmd += ["--regime", str(job["regime"])]
        if job.get("total_days"):
            cmd += ["--total-days", str(job["total_days"])]

        proc = subprocess.run(cmd, cwd="/app", env=env, capture_output=True, text=True)
        elapsed_ms = int((time.monotonic() - t0) * 1000)

        report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.is_file() else {}
        trace_jsonl = trace_path.read_text(encoding="utf-8") if trace_path.is_file() else None

        # Run Harbor verifier directly on the real GPT-6-Luna JSONL trace!
        harbor_env = {k: v for k, v in os.environ.items() if k != SECRET_ENV}
        harbor_env["HARBOR_VERIFIER_OUTPUT_DIR"] = str(verifier_dir)
        harbor_ok = False
        harbor_reward = 0.0
        harbor_metrics: dict[str, Any] = {}
        if trace_path.is_file():
            vproc = subprocess.run(
                [
                    "bash",
                    "harbor/meridian/tests/test.sh",
                    "--trace",
                    str(trace_path),
                    "--out-dir",
                    str(verifier_dir),
                ],
                cwd="/app",
                env=harbor_env,
                capture_output=True,
                text=True,
            )
            if (verifier_dir / "metrics.json").is_file():
                harbor_metrics = json.loads((verifier_dir / "metrics.json").read_text(encoding="utf-8"))
            if (verifier_dir / "reward.txt").is_file():
                harbor_reward = float((verifier_dir / "reward.txt").read_text(encoding="utf-8").strip())
            harbor_ok = vproc.returncode == 0 and bool(harbor_metrics.get("passed"))

        ok = proc.returncode == 0 and bool(report) and harbor_ok
        return {
            "ok": ok,
            "seed": int(job["seed"]),
            "seat": str(job["seat"]),
            "model": str(job.get("model", LUNA_MODEL_SLUG)),
            "reasoningEffort": str(job.get("reasoning_effort", "low")),
            "elapsed_ms": elapsed_ms,
            "returncode": proc.returncode,
            "anchors": report.get("anchors"),
            "candidateScore": report.get("candidateScore"),
            "anchorMeanSacPctRef": report.get("anchorMeanSacPctRef"),
            "candidateMarginOverAnchorsPctRef": report.get("candidateMarginOverAnchorsPctRef"),
            "candidateRank": report.get("candidateRank"),
            "invariants": report.get("invariants"),
            "harnessSummary": report.get("harnessSummary"),
            "harborVerifier": {
                "passed": harbor_ok,
                "reward": harbor_reward,
                "invariants": harbor_metrics.get("invariants"),
                "meltdowns": harbor_metrics.get("meltdowns"),
            },
            "trace_jsonl": trace_jsonl,
            "stdout_tail": proc.stdout[-800:] if not ok else "",
            "stderr_tail": proc.stderr[-800:] if not ok else "",
        }


def _aggregate_calibration(
    seed: int,
    model: str,
    reasoning_effort: str,
    mix: str,
    seat_results: list[dict[str, Any]],
    verification_report: dict[str, Any] | None,
) -> dict[str, Any]:
    ordered = sorted(seat_results, key=lambda r: FIRM_SEATS.index(r["seat"]))
    ok_seats = [r for r in ordered if r.get("ok")]

    pct_refs = [float(r["candidateScore"]["sacPctRef"]) for r in ok_seats]
    sac_cents = [float(r["candidateScore"]["sacCents"]) for r in ok_seats]
    cces = [float(r["candidateScore"]["cce"]) for r in ok_seats]
    margins = [float(r["candidateMarginOverAnchorsPctRef"]) for r in ok_seats]
    ranks = [int(r["candidateRank"]) for r in ok_seats]
    rewards = [float(r["harborVerifier"]["reward"]) for r in ok_seats]

    total_turns = sum(int((r.get("harnessSummary") or {}).get("totalLlmTurns", 0)) for r in ok_seats)
    total_fallbacks = sum(
        int((r.get("harnessSummary") or {}).get("totalFallbackTurns", 0)) for r in ok_seats
    )
    in_tok = sum(int(((r.get("harnessSummary") or {}).get("usage") or {}).get("inputTokens", 0)) for r in ok_seats)
    cached_tok = sum(
        int(((r.get("harnessSummary") or {}).get("usage") or {}).get("cachedInputTokens", 0)) for r in ok_seats
    )
    out_tok = sum(int(((r.get("harnessSummary") or {}).get("usage") or {}).get("outputTokens", 0)) for r in ok_seats)

    realized_tiers = {"weak": 0, "mid": 0, "strong": 0}
    for r in ok_seats:
        for seat_id, assignment in (r.get("anchors") or {}).items():
            if assignment and assignment.get("tier") in realized_tiers:
                realized_tiers[assignment["tier"]] += 1

    compact_seats = []
    for r in ordered:
        cs = r.get("candidateScore") or {}
        hs = r.get("harnessSummary") or {}
        hv = r.get("harborVerifier") or {}
        compact_seats.append(
            {
                "seat": r["seat"],
                "ok": r["ok"],
                "elapsedSec": round(r.get("elapsed_ms", 0) / 1000.0, 2),
                "anchors": {
                    k: ({"tier": v["tier"], "policy": v["policy"]} if v else None)
                    for k, v in (r.get("anchors") or {}).items()
                },
                "sacCents": cs.get("sacCents"),
                "refSacCents": cs.get("refSacCents"),
                "sacPctRef": cs.get("sacPctRef"),
                "cce": cs.get("cce"),
                "bankrupt": cs.get("bankrupt"),
                "creditRating": cs.get("creditRating"),
                "botCrashDays": cs.get("botCrashDays"),
                "meltdowns": cs.get("meltdowns"),
                "anchorMeanSacPctRef": r.get("anchorMeanSacPctRef"),
                "marginOverAnchorsPctRef": r.get("candidateMarginOverAnchorsPctRef"),
                "rank": r.get("candidateRank"),
                "llmTurns": hs.get("totalLlmTurns"),
                "fallbackTurns": hs.get("totalFallbackTurns"),
                "cacheHitRate": hs.get("cacheHitRate"),
                "botDeploys": (hs.get("botDeploysByFirm") or {}).get(r["seat"], 0),
                "memoryUpdates": (hs.get("memoryUpdatesByFirm") or {}).get(r["seat"], 0),
                "invariantsPassed": (r.get("invariants") or {}).get("passed"),
                "zeroLeakChecksPassed": (r.get("invariants") or {}).get("zeroLeakChecksPassed"),
                "blindnessChecksPassed": (r.get("invariants") or {}).get("blindnessChecksPassed"),
                "harborVerifierPassed": hv.get("passed"),
                "harborReward": hv.get("reward"),
                "stateHash": (hv.get("invariants") or {}).get("stateHash"),
            }
        )

    return {
        "benchmark": "meridian.v1",
        "kind": "anchor_opponent_4seat_calibration",
        "timestampUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "seed": seed,
        "model": model,
        "reasoningEffort": reasoning_effort,
        "anchorMixSpec": mix,
        "realizedAnchorTierCounts": realized_tiers,
        "allOk": len(ok_seats) == len(ordered) and len(ordered) == 4,
        "allHarborVerified": all(bool((r.get("harborVerifier") or {}).get("passed")) for r in ok_seats),
        "leaderboard": {
            "sacPctRef": summarize_series(pct_refs),
            "sacCents": summarize_series(sac_cents),
            "cce": summarize_series(cces),
            "marginOverAnchorsPctRef": summarize_series(margins),
            "harborReward": summarize_series(rewards),
            "meanRank": round(sum(ranks) / len(ranks), 3) if ranks else 0.0,
            "winRate": round(sum(1 for rk in ranks if rk == 1) / len(ranks), 4) if ranks else 0.0,
            "survivalRate": (
                round(sum(1 for r in ok_seats if not r["candidateScore"]["bankrupt"]) / len(ok_seats), 4)
                if ok_seats
                else 0.0
            ),
            "bankruptCount": sum(1 for r in ok_seats if r["candidateScore"]["bankrupt"]),
        },
        "telemetry": {
            "totalLlmTurns": total_turns,
            "totalFallbackTurns": total_fallbacks,
            "fallbackRate": round((total_fallbacks / total_turns) * 100, 2) if total_turns > 0 else 0.0,
            "cacheHitRate": round((cached_tok / in_tok) * 100, 2) if in_tok > 0 else 0.0,
            "inputTokens": in_tok,
            "cachedInputTokens": cached_tok,
            "outputTokens": out_tok,
        },
        "seats": compact_seats,
        "modalVerificationSuite": (
            {
                "ok": verification_report["ok"],
                "checks": [
                    {
                        "name": c["name"],
                        "ok": c["ok"],
                        "elapsed_ms": c.get("elapsed_ms"),
                        **({"reward_txt": c["reward_txt"]} if "reward_txt" in c else {}),
                        **({"stateHash": c["stateHash"]} if "stateHash" in c else {}),
                    }
                    for c in verification_report["checks"]
                ],
            }
            if verification_report
            else None
        ),
    }


@app.local_entrypoint()
def main(
    task: str = "all",
    seed: int = 1,
    model: str = LUNA_MODEL_SLUG,
    reasoning_effort: str = "low",
    mix: str = "0.2,0.2,0.6",
    study_mode: str = "market_contracts",
    regime: str = "",
    total_days: int = 168,
    timeout_ms: int = 120_000,
    max_retries: int = 3,
    summary_out: str = "harbor/meridian/calibration-summary.json",
) -> None:
    if task not in ("all", "verify", "calibrate"):
        raise SystemExit(f"Unknown --task '{task}'. Expected one of: all, verify, calibrate")

    verification_report: dict[str, Any] | None = None
    if task in ("all", "verify"):
        print("[modal] Running Harbor verifier + Node 22 / Bun anchor & harness test suites...", flush=True)
        verification_report = verify_harbor_and_anchor_suite.remote()
        for c in verification_report["checks"]:
            status = "PASS" if c["ok"] else "FAIL"
            ms = f" ({c['elapsed_ms']}ms)" if "elapsed_ms" in c else ""
            print(f"  [{status}] {c['name']}{ms}", flush=True)
            if not c["ok"]:
                print(c.get("stdout_tail", ""), flush=True)
                print(c.get("stderr_tail", ""), flush=True)
        if not verification_report["ok"]:
            raise SystemExit("Modal Harbor/test verification failed!")
        if task == "verify":
            return

    # 4-seat rotating Anchor-Opponent real gpt-6-luna calibration in parallel on Modal
    secret = _make_codex_auth_secret()
    jobs = [
        {
            "seed": seed,
            "seat": seat,
            "model": model,
            "reasoning_effort": reasoning_effort,
            "mix": mix,
            "study_mode": study_mode,
            "regime": regime or None,
            "total_days": total_days,
            "timeout_ms": timeout_ms,
            "max_retries": max_retries,
        }
        for seat in FIRM_SEATS
    ]

    print(
        f"[modal] Launching 4-seat rotating Anchor-Opponent calibration for {model} "
        f"(seed={seed}, mix={mix}, seats={','.join(FIRM_SEATS)})...",
        flush=True,
    )
    t_wall = time.monotonic()
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    raw_trace_dir = REPO_ROOT / "runs" / "meridian" / f"anchor_cal_s{seed}_{stamp}"
    raw_trace_dir.mkdir(parents=True, exist_ok=True)

    seat_results: list[dict[str, Any]] = []
    for res in run_anchor_seat_calibration.with_options(secrets=[secret], max_containers=4).map(
        jobs, order_outputs=False
    ):
        trace = res.pop("trace_jsonl", None)
        if isinstance(trace, str) and trace.strip():
            (raw_trace_dir / f"anchor_s{seed}_{res['seat']}.jsonl").write_text(trace, encoding="utf-8")
        seat_results.append(res)
        cs = res.get("candidateScore") or {}
        hs = res.get("harnessSummary") or {}
        hv = res.get("harborVerifier") or {}
        print(
            f"  [seat:{res['seat']}] ok={res['ok']} sacPctRef={cs.get('sacPctRef')}% "
            f"cce={cs.get('cce')} rank={res.get('candidateRank')}/4 "
            f"margin={res.get('candidateMarginOverAnchorsPctRef')}% "
            f"harbor={hv.get('passed')}({hv.get('reward')}) "
            f"cache={hs.get('cacheHitRate')}% fb={hs.get('totalFallbackTurns')} "
            f"elapsed={res.get('elapsed_ms', 0)/1000:.1f}s",
            flush=True,
        )
        if not res["ok"]:
            print("    stderr_tail:", res.get("stderr_tail", ""), flush=True)

    wall_sec = round(time.monotonic() - t_wall, 2)
    summary = _aggregate_calibration(seed, model, reasoning_effort, mix, seat_results, verification_report)
    summary["calibrationWallClockSec"] = wall_sec

    out_path = REPO_ROOT / summary_out
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(f"[modal] Saved clean calibration summary to {out_path} (wall={wall_sec}s)", flush=True)
    print(json.dumps(summary["leaderboard"], indent=2), flush=True)

    if not summary["allOk"] or not summary["allHarborVerified"]:
        raise SystemExit("4-seat Anchor-Opponent calibration or Harbor verification had failures!")
