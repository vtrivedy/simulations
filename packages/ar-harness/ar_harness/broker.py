"""Single-authority Host Broker, Backend interface, and offline FakeBackend.

The Broker is the sole host authority that receives researcher requests:
- Never raises out of ``handle(req)``; writes atomic JSON state.
- Enforces wall-clock deadline (refusing new ``run``/``eval`` while permitting ``submit``/``finalize``).
- Enforces early-finalize refusal (``FINALIZE_FLOOR = 0.10``, ``WALL_MARGIN_SECONDS = 600.0``)
  when ``use_budget=True``.
- Exposes ``resumable()`` for Harbor multi-step auto-restarts.
- Promotes newest clean complete run via ``automatic_answer()`` on host close without overwriting
  explicit researcher submissions.
- Distinguishes command-level ``error`` from job-level ``job_error`` on ``log``/``stop``.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
import json
import math
import os
from pathlib import Path
import re
import time
from typing import Any, Mapping
import uuid

from ar_harness import budget as budgets
from ar_harness import workspace
from ar_harness.handoff import FolderVolume
from ar_harness.ledger import ACTIVE_STATUSES, ComputeLedger
from ar_harness.policy import digest

VARIANTS = ("recipe", "artifact")
NEW_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
JOB_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,79}$")
FINALIZE_FLOOR = 0.10
WALL_MARGIN_SECONDS = 600.0
EARLY_FLAGS = ("stopped_early", "cut_short")


def write_json_atomic(path: str | Path, value: Any) -> None:
    """Atomically write JSON with fsync + ``os.replace``."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.{uuid.uuid4().hex}.tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(value, fh, indent=2, sort_keys=True, default=str)
        fh.write("\n")
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, target)


def _positive_finite(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
        raise ValueError(f"{label} must be a positive finite number")
    return float(value)


class Backend(ABC):
    """Game/simulation backend contract invoked exclusively by ``Broker``."""

    @abstractmethod
    def budget(self) -> dict[str, Any]:
        """Return ledger budget snapshot."""

    @abstractmethod
    def status(self) -> dict[str, Any]:
        """Return ``{'jobs': [...], 'active': [...]}``."""

    @abstractmethod
    def check(self, config: str) -> dict[str, Any]:
        """Free semantic check of synced editable files."""

    @abstractmethod
    def run(self, name: str, seconds: float, config: str, seed: int = 1) -> dict[str, Any]:
        """Start/queue a training or simulation run."""

    @abstractmethod
    def evaluate(self, name: str, seconds: float | None = None) -> dict[str, Any]:
        """Run public evaluation against a completed run."""

    @abstractmethod
    def log(self, name: str, tail: int = 80) -> dict[str, Any]:
        """Return logs/metrics for ``name`` (use ``job_error`` for the job's own error)."""

    @abstractmethod
    def stop(self, name: str) -> dict[str, Any]:
        """Stop an active job (use ``job_error`` for the job's own error)."""

    def watch(self, name: str | None = None) -> dict[str, Any]:
        """Snapshot status of one job or all jobs for polling."""
        st = self.status()
        if name is None:
            return st
        for job in st.get("jobs", []):
            if job.get("name") == name or job.get("job_id") == name:
                return {"job": job, "active": name in st.get("active", [])}
        raise ValueError(f"Unknown job name: {name!r}")

    def submit_artifact(self, name: str) -> dict[str, Any]:
        """Validate and return artifact metadata for an ``artifact``-variant submission."""
        st = self.status()
        for job in st.get("jobs", []):
            if job.get("name") == name or job.get("job_id") == name:
                if job.get("status") not in ("complete", "stopped"):
                    raise ValueError(f"Job {name!r} is not complete (status={job.get('status')!r})")
                return {"name": name, "artifacts": job.get("artifacts") or {}, "status": job.get("status")}
        raise ValueError(f"Unknown job name: {name!r}")

    def record_submission(self, name: str, kind: str, bundle_sha: str, config_json: Any) -> dict[str, Any] | None:
        """Optional hook to mirror broker submissions into the compute ledger."""
        return None

    def finalize(self) -> dict[str, Any]:
        """Optional backend finalization hook."""
        return {"finalized": True}

    def tick(self) -> None:
        """Advance background state; called periodically by host loop."""


class FakeBackend(Backend):
    """Deterministic offline backend backed by real ``ComputeLedger`` and ``FolderVolume``."""

    def __init__(
        self,
        root: str | Path,
        *,
        budget_mode: str = budgets.SECONDS,
        total_budget: float = 1000.0,
        min_run_seconds: float = 10.0,
        auto_complete: bool = True,
        default_actual_ratio: float = 0.5,
        train_shape: Mapping[str, Any] | None = None,
    ) -> None:
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.ledger = ComputeLedger(
            self.root / "ledger.sqlite3",
            budget_mode=budget_mode,
            total_budget=total_budget,
            min_run_seconds=min_run_seconds,
            train_shape=train_shape,
        )
        self.volume = FolderVolume(self.root / "handoff")
        self.auto_complete = auto_complete
        self.default_actual_ratio = float(default_actual_ratio)
        self._logs: dict[str, list[str]] = {}
        self._evals: dict[str, dict[str, Any]] = {}
        self._clock = 1_700_000_000.0

    def _next_time(self, delta: float = 1.0) -> float:
        self._clock += delta
        return self._clock

    def close(self) -> None:
        self.ledger.close()

    def budget(self) -> dict[str, Any]:
        return self.ledger.budget()

    def status(self) -> dict[str, Any]:
        jobs = self.ledger.list_jobs()
        sanitized = []
        for j in jobs:
            item = dict(j)
            if item.get("error") is not None:
                item["job_error"] = item.pop("error")
            else:
                item.pop("error", None)
            sanitized.append(item)
        return {"jobs": sanitized, "active": self.ledger.active_jobs()}

    def check(self, config: str) -> dict[str, Any]:
        return {"checked": True, "config": config}

    def run(self, name: str, seconds: float, config: str, seed: int = 1) -> dict[str, Any]:
        self.ledger.reserve(name, "train", seconds, metadata={"config": config, "seed": seed})
        started = self._next_time(1.0)
        self.ledger.mark_started(name, provider_id=f"fake-{name}", started_at=started)
        self._logs[name] = [f"[start] name={name} config={config} seed={seed} grant={seconds}"]
        if self.auto_complete:
            return self.complete_job(name, duration=seconds * self.default_actual_ratio)
        return self.ledger.get_job(name)

    def complete_job(
        self,
        name: str,
        *,
        duration: float | None = None,
        status: str = "complete",
        job_error: str | None = None,
        score: float = 75.0,
    ) -> dict[str, Any]:
        job = self.ledger.get_job(name)
        started = job["started_at"] or self._next_time(1.0)
        dur = (job["grant_seconds"] * self.default_actual_ratio) if duration is None else float(duration)
        finished = started + dur
        artifacts = None
        if status == "complete":
            payload = json.dumps({"name": name, "score": score, "duration": dur}, sort_keys=True).encode("utf-8")
            manifest = self.volume.publish(name, {"metrics.json": payload})
            artifacts = manifest
            self._logs.setdefault(name, []).append(f"[done] score={score:.2f} duration={dur:.2f}s")
        else:
            self._logs.setdefault(name, []).append(f"[{status}] {job_error or 'ended'}")
        settled = self.ledger.settle(
            name,
            started_at=started,
            finished_at=finished,
            status=status,
            artifacts=artifacts,
            error=job_error,
        )
        return settled

    def evaluate(self, name: str, seconds: float | None = None) -> dict[str, Any]:
        job = self.ledger.get_job(name)
        if job["status"] != "complete":
            raise ValueError(f"Cannot evaluate job {name!r} with status {job['status']!r}")
        eval_id = f"eval-{name}-{len(self._evals) + 1}"
        if seconds is not None:
            self.ledger.reserve(
                eval_id,
                "eval",
                seconds,
                shape={"gpu": 0, "cpu_cores": 2, "memory_mib": 4096},
                min_seconds_override=0.0,
            )
            st = self._next_time(1.0)
            self.ledger.mark_started(eval_id, f"fake-{eval_id}", st)
            self.ledger.settle(eval_id, st, st + min(seconds, 1.0), "complete")
        result = {"eval_job": eval_id, "target": name, "score_0_100": 75.0, "status": "complete"}
        self._evals[eval_id] = result
        return result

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
            started = job["started_at"] or self._next_time(1.0)
            settled = self.ledger.settle(
                name,
                started_at=started,
                finished_at=started + min(1.0, job["grant_seconds"]),
                status="stopped",
                error="Stopped by researcher",
            )
        else:
            settled = job
        out: dict[str, Any] = {
            "name": name,
            "status": settled["status"],
            "stopped_early": True,
        }
        if settled.get("error"):
            out["job_error"] = settled["error"]
        return out

    def record_submission(self, name: str, kind: str, bundle_sha: str, config_json: Any) -> dict[str, Any]:
        return self.ledger.record_submission(name, kind, bundle_sha, config_json)

    def finalize(self) -> dict[str, Any]:
        return {"milestones": self.ledger.finalize_milestones()}


class Broker:
    """Single-authority host request handler for an autoresearch session."""

    def __init__(
        self,
        session_dir: str | Path,
        backend: Backend,
        manifest: Mapping[str, Any],
        config: Mapping[str, Any] | None = None,
    ) -> None:
        self.root = Path(session_dir).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.backend = backend
        self.manifest = dict(manifest)
        cfg = dict(config or {})

        self.workspace_dir = Path(cfg.get("workspace_dir", self.root / "workspace")).resolve()
        variant = str(cfg.get("variant", "recipe"))
        if variant not in VARIANTS:
            raise ValueError(f"variant must be one of {VARIANTS}, got {variant!r}")
        self.variant = variant
        self.default_config = str(cfg.get("default_config", "configs/train.json"))
        self.allowed_configs = tuple(cfg.get("allowed_configs", ("configs/train.json", "configs/smoke.json")))
        self.state_path = self.root / "session.json"

        if self.state_path.is_file():
            self.state: dict[str, Any] = json.loads(self.state_path.read_text(encoding="utf-8"))
            if self.state.get("variant") != variant:
                raise ValueError("Session was created for a different variant")
        else:
            self.state = {
                "schema": 1,
                "variant": variant,
                "finalized": False,
                "closed_by": None,
                "finalized_at": None,
                "deadline": cfg.get("deadline"),
                "use_budget": bool(cfg.get("use_budget", False)),
                "restarts": int(cfg.get("restarts", 3 if cfg.get("use_budget", False) else 0)),
                "submissions": [],
                "paused": None,
            }
            self.save()

    def save(self) -> None:
        write_json_atomic(self.state_path, self.state)

    @property
    def submission(self) -> dict[str, Any] | None:
        subs = self.state.get("submissions", [])
        return subs[-1] if subs else None

    def handle(self, req: Any) -> dict[str, Any]:
        """Process one request; NEVER raises out of ``handle``."""
        started = time.time()
        op = req.get("op") if isinstance(req, Mapping) else None
        try:
            if not isinstance(op, str):
                raise ValueError("Request missing string 'op'")
            method_name = "op_" + op.lstrip("_")
            handler = getattr(self, method_name, None)
            if handler is None or not callable(handler):
                raise ValueError(f"Unknown command: {op!r}")
            reply = handler(req)
            if not isinstance(reply, dict):
                reply = {"result": reply}
        except ValueError as exc:
            reply = {"error": str(exc)}
        except Exception as exc:
            reply = {"error": f"Host fault: {type(exc).__name__}: {str(exc)[:500]}"}

        logged_req = (
            {k: v for k, v in req.items() if k != "files"}
            if isinstance(req, Mapping)
            else {"raw": str(req)[:200]}
        )
        log_entry = {
            "time": started,
            "request": logged_req,
            "error": reply.get("error"),
            "seconds": round(time.time() - started, 4),
        }
        try:
            with open(self.root / "requests.jsonl", "a", encoding="utf-8") as fh:
                fh.write(json.dumps(log_entry, sort_keys=True, default=str) + "\n")
        except OSError:
            pass
        return reply

    def _require_open(self) -> None:
        if self.state.get("finalized"):
            raise ValueError("Session is finalized; no further work is accepted")

    def _in_time(self) -> None:
        deadline = self.state.get("deadline")
        if deadline is not None and time.time() > float(deadline):
            raise ValueError(
                "Wall-clock deadline has passed: no new run/eval work is accepted. "
                "You may still submit your best work and finalize."
            )

    def _name(self, req: Mapping[str, Any], *, new: bool = False) -> str:
        name = req.get("name")
        pattern = NEW_NAME_RE if new else JOB_NAME_RE
        if not isinstance(name, str) or not pattern.fullmatch(name):
            raise ValueError(
                "New run name must match [a-z0-9][a-z0-9_-]{0,39}" if new else f"Invalid job name: {name!r}"
            )
        return name

    def _config_name(self, req: Mapping[str, Any]) -> str:
        cfg = req.get("config") or self.default_config
        if cfg not in self.allowed_configs:
            raise ValueError(f"config must be one of {', '.join(self.allowed_configs)}")
        return str(cfg)

    def _sync_files(self, req: Mapping[str, Any]) -> dict[str, str]:
        files = req.get("files")
        if self.workspace_dir.is_dir():
            return workspace.sync_to_host(self.workspace_dir, files, self.manifest)
        return workspace.validate_payload(files, self.manifest)

    def _sanitize_job_reply(self, reply: Mapping[str, Any]) -> dict[str, Any]:
        """Ensure job failures surface as ``job_error`` rather than command-level ``error``."""
        out = dict(reply)
        if "error" in out:
            err = out.pop("error")
            if err is not None and "job_error" not in out:
                out["job_error"] = err
        return out

    def usable_budget_ratio(self) -> tuple[float, float, float, str]:
        """Return (allocatable, total, ratio, unit) from backend budget."""
        b = self.backend.budget()
        if "budget_usd" in b or b.get("budget_mode") == budgets.USD:
            total = float(b.get("budget_usd", b.get("total", 0.0)) or 0.0)
            alloc = float(b.get("allocatable_usd", b.get("allocatable", b.get("remaining_usd", 0.0))) or 0.0)
            unit = "usd"
        else:
            total = float(b.get("budget_seconds", b.get("total", 0.0)) or 0.0)
            alloc = float(b.get("allocatable_seconds", b.get("allocatable", b.get("remaining_seconds", 0.0))) or 0.0)
            unit = "seconds"
        ratio = (alloc / total) if total > 0 else 0.0
        return alloc, total, ratio, unit

    def usable_seconds(self) -> float:
        """Usable allocation remaining when both budget floor and wall margin still permit work."""
        b = self.backend.budget()
        min_run = float(b.get("min_run_seconds") or 0.0)
        alloc, total, ratio, unit = self.usable_budget_ratio()
        if total <= 0 or ratio < FINALIZE_FLOOR:
            return 0.0
        if unit == "usd":
            affordable = max((b.get("affordable_seconds") or {}).values(), default=0.0)
            left_sec = float(affordable)
        else:
            left_sec = alloc
        if left_sec < max(min_run, 1.0):
            return 0.0
        deadline = self.state.get("deadline")
        if deadline is not None:
            wall_left = float(deadline) - time.time()
            if wall_left < max(WALL_MARGIN_SECONDS, min_run):
                return 0.0
        return left_sec

    def resumable(self) -> bool:
        """True if Harbor multi-step restarts should continue this session."""
        if self.state.get("finalized") or not self.state.get("use_budget"):
            return False
        if self.backend.budget().get("quote_breached"):
            return False
        if self.backend.status().get("active"):
            return True
        return self.usable_seconds() > 0.0

    # ---- Operations ----

    def op_budget(self, req: Mapping[str, Any]) -> dict[str, Any]:
        reply = dict(self.backend.budget())
        reply.update(
            {
                "variant": self.variant,
                "finalized": bool(self.state["finalized"]),
                "submissions": len(self.state["submissions"]),
                "use_budget": bool(self.state["use_budget"]),
            }
        )
        if self.state.get("deadline") is not None:
            reply["wall_seconds_remaining"] = max(0.0, round(float(self.state["deadline"]) - time.time(), 1))
        return reply

    def op_status(self, req: Mapping[str, Any]) -> dict[str, Any]:
        reply = dict(self.backend.status())
        reply.update(
            {
                "editable": list(self.manifest.get("editable", [])),
                "finalized": bool(self.state["finalized"]),
                "submission": self.submission,
            }
        )
        return reply

    def op_check(self, req: Mapping[str, Any]) -> dict[str, Any]:
        hashes = self._sync_files(req)
        cfg = self._config_name(req)
        res = dict(self.backend.check(cfg))
        res.update({"files": hashes, "config": cfg})
        return res

    def op_run(self, req: Mapping[str, Any]) -> dict[str, Any]:
        self._require_open()
        self._in_time()
        name = self._name(req, new=True)
        seconds = _positive_finite(req.get("seconds"), "seconds")
        seed = req.get("seed", 1)
        if isinstance(seed, bool) or not isinstance(seed, int):
            raise ValueError("seed must be an integer")
        cfg = self._config_name(req)
        source_dir = self.root / "sources" / name
        if source_dir.exists():
            raise ValueError(f"Run name {name!r} already used; run names are never reused")

        hashes = self._sync_files(req)
        backend_reply = self._sanitize_job_reply(self.backend.run(name, seconds, cfg, seed))

        for rel, text in req["files"].items():
            target = source_dir / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text, encoding="utf-8")
        write_json_atomic(
            source_dir / "run.json",
            {
                "name": name,
                "seconds": seconds,
                "config": cfg,
                "seed": seed,
                "files": hashes,
                "requested_at": time.time(),
            },
        )
        return dict(backend_reply, name=name, config=cfg, files=hashes)

    def op_eval(self, req: Mapping[str, Any]) -> dict[str, Any]:
        self._require_open()
        self._in_time()
        name = self._name(req)
        seconds = req.get("seconds")
        sec_val = None if seconds is None else _positive_finite(seconds, "seconds")
        return self._sanitize_job_reply(self.backend.evaluate(name, sec_val))

    def op_watch(self, req: Mapping[str, Any]) -> dict[str, Any]:
        name = req.get("name")
        if name is not None:
            name = self._name(req)
        return self._sanitize_job_reply(self.backend.watch(name))

    def op_log(self, req: Mapping[str, Any]) -> dict[str, Any]:
        name = self._name(req)
        tail = req.get("tail", 80)
        if isinstance(tail, bool) or not isinstance(tail, int) or not (1 <= tail <= 2000):
            raise ValueError("tail must be an integer between 1 and 2000")
        return self._sanitize_job_reply(self.backend.log(name, tail))

    def op_stop(self, req: Mapping[str, Any]) -> dict[str, Any]:
        name = self._name(req)
        return self._sanitize_job_reply(self.backend.stop(name))

    def _register_submission(
        self,
        note: str,
        *,
        files: Mapping[str, str] | None = None,
        name: str | None = None,
        auto: bool = False,
        run_name: str | None = None,
    ) -> dict[str, Any]:
        index = len(self.state["submissions"]) + 1
        if self.variant == "recipe":
            hashes = workspace.validate_payload(files, self.manifest)
            folder = self.root / "submissions" / f"{index:03d}"
            for rel, text in files.items():
                target = folder / "files" / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text, encoding="utf-8")
            bundle_sha = digest(hashes)
            entry: dict[str, Any] = {
                "index": index,
                "kind": "recipe",
                "name": run_name or f"recipe-{index:03d}",
                "files": hashes,
                "bundle_sha": bundle_sha,
                "path": str(folder.relative_to(self.root)),
                "note": note,
                "auto": bool(auto),
                "time": time.time(),
            }
            write_json_atomic(folder / "submission.json", entry)
            self.backend.record_submission(entry["name"], "recipe", bundle_sha, hashes)
        else:
            assert name is not None
            artifact_info = self.backend.submit_artifact(name)
            bundle_sha = digest(artifact_info)
            entry = {
                "index": index,
                "kind": "artifact",
                "name": name,
                "artifact": artifact_info,
                "bundle_sha": bundle_sha,
                "note": note,
                "auto": bool(auto),
                "time": time.time(),
            }
            self.backend.record_submission(name, "artifact", bundle_sha, artifact_info)

        self.state["submissions"].append(entry)
        self.save()
        return entry

    def op_submit(self, req: Mapping[str, Any]) -> dict[str, Any]:
        self._require_open()
        note = str(req.get("note", ""))[:2000]
        if self.variant == "recipe":
            entry = self._register_submission(note, files=req.get("files"))
        else:
            entry = self._register_submission(note, name=self._name(req))
        return {"submitted": entry, "final_if_you_finalize_now": True}

    def op_finalize(self, req: Mapping[str, Any]) -> dict[str, Any]:
        self._require_open()
        if self.state.get("use_budget") and self.usable_seconds() > 0.0:
            alloc, total, ratio, unit = self.usable_budget_ratio()
            unspent = f"${alloc:.2f} / ${total:.2f}" if unit == "usd" else f"{alloc:.1f}s / {total:.1f}s"
            raise ValueError(
                f"Early finalize refused: {unspent} ({ratio:.1%}) of your research allocation is still usable. "
                f"Keep experimenting and submitting improvements; finalize is accepted once less than "
                f"{FINALIZE_FLOOR:.0%} of budget remains or within {WALL_MARGIN_SECONDS / 60:g} minutes of the wall deadline."
            )
        return self.finalize("researcher")

    def op_verify(self, req: Mapping[str, Any]) -> dict[str, Any]:
        return {
            "finalized": bool(self.state["finalized"]),
            "submitted": bool(self.state["submissions"]),
            "resume": self.resumable(),
        }

    def automatic_answer(self, *, preferred_config: str | None = None) -> dict[str, Any] | None:
        """On host close with no explicit submission, promote the newest clean complete run.

        Never overwrites an explicit submission. Prefers runs that finished cleanly (not stopped_early
        or cut_short) over early-stopped runs, breaking ties by newest ``requested_at``.
        """
        if self.state.get("submissions"):
            return self.submission

        target_config = preferred_config or self.default_config
        complete_jobs = {
            (j.get("name") or j.get("job_id")): j
            for j in self.backend.status().get("jobs", [])
            if j.get("kind", "train") == "train" and j.get("status") == "complete"
        }
        candidates: list[tuple[bool, float, dict[str, Any]]] = []
        sources_root = self.root / "sources"
        if sources_root.is_dir():
            for run_file in sorted(sources_root.glob("*/run.json")):
                run = json.loads(run_file.read_text(encoding="utf-8"))
                job = complete_jobs.get(run["name"])
                if job is None:
                    continue
                if target_config and run.get("config") != target_config:
                    continue
                is_clean = not any(bool(job.get(flag)) for flag in EARLY_FLAGS)
                candidates.append((is_clean, float(run.get("requested_at", 0.0)), run))

        if not candidates:
            return None

        best_run = max(candidates, key=lambda item: (item[0], item[1]))[2]
        note = f"Auto-promoted at host close: newest clean complete run {best_run['name']!r}"
        if self.variant == "recipe":
            files = {
                rel: (sources_root / best_run["name"] / rel).read_text(encoding="utf-8")
                for rel in best_run["files"]
            }
            return self._register_submission(note, files=files, auto=True, run_name=best_run["name"])
        return self._register_submission(note, name=best_run["name"], auto=True)

    def finalize(self, closed_by: str) -> dict[str, Any]:
        """Close the session cleanly once all active jobs have settled."""
        active = self.backend.status().get("active", [])
        if active:
            msg = f"Resolve active work before finalizing: {', '.join(active)}"
            if closed_by == "researcher":
                raise ValueError(msg)
            raise RuntimeError(msg)

        if closed_by == "researcher" and not self.state["submissions"]:
            raise ValueError("Nothing submitted yet; submit before finalizing")

        if closed_by == "host" and not self.state["submissions"]:
            try:
                self.automatic_answer()
            except Exception as exc:
                self.state["automatic_answer_error"] = f"{type(exc).__name__}: {str(exc)[:300]}"

        backend_final = self.backend.finalize()
        self.state.update(
            {
                "finalized": True,
                "closed_by": closed_by,
                "finalized_at": time.time(),
            }
        )
        self.save()
        write_json_atomic(
            self.root / "final.json",
            {
                "variant": self.variant,
                "closed_by": closed_by,
                "submission": self.submission,
                "backend": backend_final,
            },
        )
        return {"finalized": True, "closed_by": closed_by, "submission": self.submission}
