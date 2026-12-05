#!/usr/bin/env python3
"""Stdlib-only researcher-side CLI for communicating with the Host Broker over the filesystem mailbox.

Holds zero authority: writes a JSON request into ``$AR_ROOT/requests/`` and awaits the broker's
read-only reply in ``$AR_ROOT/replies/``. Respects ``AR_WORKSPACE`` for concurrent snapshot editing.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import time
from typing import Any
import uuid

WAIT_SECONDS = 300.0
DEFAULT_REQUEST_WAIT = 180.0
DEFAULT_CONFIGS = ("configs/train.json", "configs/smoke.json")


def ar_root() -> Path:
    return Path(os.environ.get("AR_ROOT", "/ar"))


def workspace_root() -> Path:
    return Path(os.environ.get("AR_WORKSPACE", "/workspace"))


def read_box_config() -> dict[str, Any]:
    path = ar_root() / "box.json"
    if not path.is_file():
        return {"variant": "recipe", "editable": [], "configs": list(DEFAULT_CONFIGS)}
    return json.loads(path.read_text(encoding="utf-8"))


def collect_editable_files(box_cfg: dict[str, Any]) -> dict[str, str]:
    ws = workspace_root()
    editable = box_cfg.get("editable") or box_cfg.get("writable") or []
    out: dict[str, str] = {}
    for rel in editable:
        p = ws / rel
        if p.is_symlink() or not p.is_file():
            raise ValueError(f"Missing editable workspace file: {rel}")
        out[rel] = p.read_text(encoding="utf-8")
    return out


def send_request(payload: dict[str, Any], *, wait: float = DEFAULT_REQUEST_WAIT) -> dict[str, Any]:
    root = ar_root()
    req_dir = root / "requests"
    rep_dir = root / "replies"
    req_dir.mkdir(parents=True, exist_ok=True)
    rep_dir.mkdir(parents=True, exist_ok=True)

    req_id = uuid.uuid4().hex
    tmp = req_dir / f".{req_id}.tmp"
    final_req = req_dir / f"{req_id}.json"
    tmp.write_text(json.dumps(payload, sort_keys=True), encoding="utf-8")
    os.replace(tmp, final_req)

    reply_path = rep_dir / f"{req_id}.json"
    deadline = time.monotonic() + wait
    while time.monotonic() < deadline:
        if reply_path.is_file():
            try:
                return json.loads(reply_path.read_text(encoding="utf-8"))
            except ValueError:
                pass
        time.sleep(0.05)
    return {
        "error": (
            "The host broker has not answered yet. Nothing is known about this command: "
            "check `ar status` before repeating it."
        )
    }


def _is_active(status_reply: dict[str, Any], name: str | None = None) -> bool:
    active = status_reply.get("active", [])
    return (name in active) if name else bool(active)


def build_parser(variant: str, box_cfg: dict[str, Any]) -> argparse.ArgumentParser:
    allowed_configs = tuple(box_cfg.get("configs") or DEFAULT_CONFIGS)
    default_cfg = allowed_configs[0]

    p = argparse.ArgumentParser(prog="ar", description="Autoresearch box CLI (host-broker mailbox client).")
    sub = p.add_subparsers(dest="op", required=True)

    sub.add_parser("budget", help="Show remaining budget, holds, and deadline")
    sub.add_parser("status", help="Show runs, active jobs, and latest submission")

    c = sub.add_parser("check", help="Validate editable files without spending budget")
    c.add_argument("--config", default=default_cfg)

    c = sub.add_parser("run", help="Launch a training/simulation run with current editable files")
    c.add_argument("name")
    c.add_argument("--seconds", type=float, required=True)
    c.add_argument("--config", default=default_cfg)
    c.add_argument("--seed", type=int, default=1)

    c = sub.add_parser("eval", help="Evaluate a completed run on public practice seeds")
    c.add_argument("name")
    c.add_argument("--seconds", type=float, default=None)

    c = sub.add_parser("watch", help="Inspect current status of a specific job or all jobs")
    c.add_argument("name", nargs="?", default=None)

    c = sub.add_parser("wait", help="Wait until active job(s) finish (hard-capped at 300s)")
    c.add_argument("name", nargs="?", default=None)
    c.add_argument("--timeout", type=float, default=WAIT_SECONDS)
    c.add_argument("--poll", type=float, default=2.0)

    c = sub.add_parser("log", help="Fetch log output for a job")
    c.add_argument("name")
    c.add_argument("--tail", type=int, default=80)

    c = sub.add_parser("stop", help="Stop an active job")
    c.add_argument("name")

    c = sub.add_parser("submit", help="Register a submission")
    if variant != "recipe":
        c.add_argument("name")
    c.add_argument("--note", default="")

    sub.add_parser("finalize", help="Close the research session")
    sub.add_parser("_verify", help="Check session finalization and resumability")
    return p


def _run_cli(argv: list[str] | None = None) -> int:
    box_cfg = read_box_config()
    variant = str(box_cfg.get("variant", "recipe"))
    parser = build_parser(variant, box_cfg)
    args = parser.parse_args(argv)

    if args.op == "wait":
        capped_timeout = min(max(0.0, float(args.timeout)), WAIT_SECONDS)
        poll_interval = max(0.05, min(float(args.poll), 10.0))
        deadline = time.monotonic() + capped_timeout
        result: dict[str, Any] = {}
        while True:
            result = send_request({"op": "status"})
            if "error" in result or not _is_active(result, args.name):
                break
            if time.monotonic() >= deadline:
                stuck = [
                    j.get("name")
                    for j in result.get("jobs", [])
                    if j.get("status") == "uncertain" and (args.name is None or j.get("name") == args.name)
                ]
                note = (
                    f"Still active after {capped_timeout:g}s (hard cap {WAIT_SECONDS:g}s); work continues on host. "
                    "Run `ar wait` again."
                    if not stuck
                    else f"Still unresolved after {capped_timeout:g}s: {', '.join(map(str, stuck))}. "
                    "Use `ar stop NAME` or wait for provider reconciliation."
                )
                result = dict(result, waiting=note, wait_capped_seconds=capped_timeout)
                break
            time.sleep(min(poll_interval, max(0.05, deadline - time.monotonic())))
    else:
        payload = {k: v for k, v in vars(args).items() if v is not None}
        if args.op in ("check", "run") or (args.op == "submit" and variant == "recipe"):
            try:
                payload["files"] = collect_editable_files(box_cfg)
            except ValueError as exc:
                print(json.dumps({"error": str(exc)}, indent=2))
                return 1
        result = send_request(payload)

    print(json.dumps(result, indent=2, sort_keys=True))
    return 1 if "error" in result else 0


def main(argv: list[str] | None = None) -> int:
    try:
        return _run_cli(argv)
    except KeyboardInterrupt:
        print(
            json.dumps(
                {
                    "interrupted": True,
                    "note": (
                        "Only this ar client stopped; any request or job already sent continues on the host. "
                        "Run `ar status` to inspect."
                    ),
                },
                indent=2,
            )
        )
        return 130


if __name__ == "__main__":
    sys.exit(main())
