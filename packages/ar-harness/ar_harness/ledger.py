"""Thread-safe SQLite three-clock compute ledger with upfront reservation and quote-breach protection.

Invariants enforced:
1. Immutable ``budget_mode`` and session budget contract once created.
2. Upfront full-grant reservation before any worker starts (``BEGIN IMMEDIATE``, WAL mode).
3. Distinct reporting of ``spent`` vs ``held`` vs ``held_by_job`` vs ``remaining`` vs ``allocatable``
   plus a plain-English ``reading`` string so researchers do not confuse held grants with spent budget.
4. Provider-authoritative settlement from external timestamps only; queue-abandoned unstarted jobs
   settle as ``never_started`` at 0 cost; unknown post-create endings stay ``uncertain`` holding full
   grant until reconciled; quote breaches (``actual > reserved``) set ``quote_breached = 1`` and block
   all further launches.
5. ``record_submission`` captures crossed budget milestones *before* inserting the new submission
   to prevent retroactive backdating.
"""

from __future__ import annotations

from contextlib import contextmanager
import json
import math
from pathlib import Path
import re
import sqlite3
import threading
import time
from typing import Any, Iterator, Mapping

from ar_harness import budget as budgets

ACTIVE_STATUSES = ("queued", "running", "uncertain")
TERMINAL_STATUSES = ("complete", "stopped", "failed", "never_started", "cancelled")
SETTLE_STATUSES = ("complete", "stopped", "failed")
JOB_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
DEFAULT_MILESTONES = (0.25, 0.50, 0.75, 1.0)


def _finite_number(value: Any, label: str, *, allow_zero: bool = False) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{label} must be a finite number")
    val = float(value)
    if allow_zero:
        if val < 0:
            raise ValueError(f"{label} must be non-negative")
    else:
        if val <= 0:
            raise ValueError(f"{label} must be positive")
    return val


class ComputeLedger:
    """Host-authoritative SQLite ledger for one autoresearch session."""

    def __init__(
        self,
        db_path: str | Path,
        *,
        budget_mode: str | None = None,
        total_budget: float | None = None,
        train_shape: Mapping[str, Any] | None = None,
        min_run_seconds: float = 1.0,
        teardown_reserve_seconds: float = 0.0,
        milestones: tuple[float, ...] = DEFAULT_MILESTONES,
        limits_override: Mapping[str, int | None] | None = None,
    ) -> None:
        self.path = Path(db_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._closed = False

        self.db = sqlite3.connect(
            str(self.path),
            timeout=30.0,
            isolation_level=None,
            check_same_thread=False,
        )
        self.db.row_factory = sqlite3.Row
        self._init_schema()

        with self.transaction():
            row = self.db.execute("SELECT * FROM session_meta WHERE id = 1").fetchone()
            if row is None:
                if budget_mode is None or total_budget is None:
                    raise ValueError("New ledger requires explicit budget_mode and total_budget")
                if budget_mode not in budgets.MODES:
                    raise ValueError(f"Unsupported budget_mode: {budget_mode!r}")
                total = _finite_number(total_budget, "total_budget")
                min_run = _finite_number(min_run_seconds, "min_run_seconds", allow_zero=True)
                teardown = _finite_number(teardown_reserve_seconds, "teardown_reserve_seconds", allow_zero=True)
                norm_train = budgets.normalize_shape(train_shape)
                lim = budgets.limits(budget_mode)
                if limits_override:
                    for key in ("max_concurrent_jobs", "max_concurrent_gpus", "max_concurrent_cpu_cores"):
                        if key in limits_override:
                            lim[key] = limits_override[key]
                clean_milestones = sorted(
                    {_finite_number(m, "milestone") for m in milestones if 0.0 < float(m) <= 1.0}
                )
                self.db.execute(
                    """
                    INSERT INTO session_meta (
                        id, budget_mode, total_budget, train_shape_json, limits_json,
                        min_run_seconds, teardown_reserve_seconds, milestones_json,
                        quote_breached, created_at
                    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, 0, ?)
                    """,
                    (
                        budget_mode,
                        total,
                        json.dumps(norm_train, sort_keys=True),
                        json.dumps(lim, sort_keys=True),
                        min_run,
                        teardown,
                        json.dumps(clean_milestones),
                        time.time(),
                    ),
                )
                self._event("ledger_created", {"budget_mode": budget_mode, "total_budget": total})
                row = self.db.execute("SELECT * FROM session_meta WHERE id = 1").fetchone()
            else:
                existing_mode = row["budget_mode"]
                if budget_mode is not None and budget_mode != existing_mode:
                    raise ValueError(
                        f"Ledger was created in {existing_mode!r} mode and cannot be reopened in {budget_mode!r} mode"
                    )
                if total_budget is not None and not math.isclose(
                    float(total_budget), float(row["total_budget"]), rel_tol=0.0, abs_tol=1e-9
                ):
                    raise ValueError("Existing session total_budget is immutable")

            self.budget_mode: str = row["budget_mode"]
            self.unit: str = "usd" if self.budget_mode == budgets.USD else "seconds"
            self.total_budget: float = float(row["total_budget"])
            self.train_shape: dict[str, float] = json.loads(row["train_shape_json"])
            self.limits: dict[str, int | None] = json.loads(row["limits_json"])
            self.min_run_seconds: float = float(row["min_run_seconds"])
            self.teardown_reserve_seconds: float = float(row["teardown_reserve_seconds"])
            self.milestones: list[float] = list(json.loads(row["milestones_json"]))

    def _init_schema(self) -> None:
        self.db.executescript(
            """
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=NORMAL;
            CREATE TABLE IF NOT EXISTS session_meta (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                budget_mode TEXT NOT NULL,
                total_budget REAL NOT NULL,
                train_shape_json TEXT NOT NULL,
                limits_json TEXT NOT NULL,
                min_run_seconds REAL NOT NULL DEFAULT 1.0,
                teardown_reserve_seconds REAL NOT NULL DEFAULT 0.0,
                milestones_json TEXT NOT NULL,
                quote_breached INTEGER NOT NULL DEFAULT 0,
                created_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS jobs (
                job_id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                status TEXT NOT NULL,
                grant_seconds REAL NOT NULL,
                rate REAL NOT NULL,
                reserved_cost REAL NOT NULL,
                shape_json TEXT NOT NULL,
                provider_id TEXT,
                created_at REAL NOT NULL,
                started_at REAL,
                finished_at REAL,
                actual_seconds REAL,
                actual_cost REAL NOT NULL DEFAULT 0.0,
                quote_breached INTEGER NOT NULL DEFAULT 0,
                artifacts_json TEXT,
                metadata_json TEXT,
                error TEXT
            );
            CREATE TABLE IF NOT EXISTS submissions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                kind TEXT NOT NULL,
                bundle_sha TEXT NOT NULL,
                config_json TEXT NOT NULL,
                at_spent REAL NOT NULL,
                at_progress REAL NOT NULL,
                created_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS milestones (
                fraction REAL PRIMARY KEY,
                submission_id INTEGER,
                progress REAL NOT NULL,
                spent REAL NOT NULL,
                captured_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                at REAL NOT NULL,
                kind TEXT NOT NULL,
                data_json TEXT NOT NULL
            );
            """
        )

    @contextmanager
    def transaction(self) -> Iterator[None]:
        with self._lock:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                yield
                self.db.execute("COMMIT")
            except BaseException:
                if self.db.in_transaction:
                    self.db.execute("ROLLBACK")
                raise

    def close(self) -> None:
        with self._lock:
            if not self._closed:
                try:
                    self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                except sqlite3.Error:
                    pass
                self.db.close()
                self._closed = True

    def __enter__(self) -> ComputeLedger:
        return self

    def __exit__(self, *exc: Any) -> bool:
        self.close()
        return False

    def _event(self, kind: str, data: Mapping[str, Any]) -> None:
        self.db.execute(
            "INSERT INTO events (at, kind, data_json) VALUES (?, ?, ?)",
            (time.time(), kind, json.dumps(dict(data), sort_keys=True, default=str)),
        )

    def _quote_breached(self) -> bool:
        row = self.db.execute("SELECT quote_breached FROM session_meta WHERE id = 1").fetchone()
        return bool(row and row["quote_breached"])

    def _teardown_reserve_cost(self) -> float:
        return self.teardown_reserve_seconds * budgets.charge_rate(
            self.budget_mode, self.train_shape, self.train_shape
        )

    def _rows(self) -> list[dict[str, Any]]:
        return [dict(r) for r in self.db.execute("SELECT * FROM jobs ORDER BY rowid")]

    def _accounting(self, now: float | None = None) -> dict[str, Any]:
        rows = self._rows()
        spent = 0.0
        held = 0.0
        held_by_job: dict[str, float] = {}
        progress = 0.0
        now_ts = time.time() if now is None else float(now)

        for r in rows:
            status = r["status"]
            if status in ACTIVE_STATUSES:
                cost = float(r["reserved_cost"])
                held += cost
                held_by_job[r["job_id"]] = round(cost, 10)
                if status == "running" and r["started_at"] is not None:
                    elapsed = max(0.0, now_ts - float(r["started_at"]))
                    progress += min(float(r["grant_seconds"]), elapsed) * float(r["rate"])
                else:
                    progress += cost
            else:
                cost = float(r["actual_cost"])
                spent += cost
                progress += cost

        teardown = self._teardown_reserve_cost()
        remaining = max(0.0, self.total_budget - spent)
        allocatable = max(0.0, self.total_budget - spent - held - teardown)
        return {
            "spent": round(spent, 10),
            "held": round(held, 10),
            "held_by_job": held_by_job,
            "remaining": round(remaining, 10),
            "allocatable": round(allocatable, 10),
            "progress": round(progress, 10),
            "teardown_reserve": round(teardown, 10),
            "rows": rows,
        }

    def _capture_milestones(self, now: float | None = None, *, final: bool = False) -> None:
        acc = self._accounting(now=now)
        progress = acc["progress"]
        spent = acc["spent"]
        latest = self.db.execute("SELECT id FROM submissions ORDER BY id DESC LIMIT 1").fetchone()
        sub_id = int(latest["id"]) if latest else None
        for frac in self.milestones:
            if math.isclose(frac, 1.0) and not final:
                continue
            if final and math.isclose(frac, 1.0):
                self.db.execute(
                    """
                    INSERT OR REPLACE INTO milestones (fraction, submission_id, progress, spent, captured_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (frac, sub_id, progress, spent, time.time()),
                )
            elif progress + 1e-9 >= frac * self.total_budget:
                self.db.execute(
                    """
                    INSERT OR IGNORE INTO milestones (fraction, submission_id, progress, spent, captured_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (frac, sub_id, progress, spent, time.time()),
                )

    def _reading(self, spent: float, held: float, remaining: float, allocatable: float, held_by_job: dict[str, float]) -> str:
        if self.budget_mode == budgets.USD:
            fmt = lambda v: f"${v:.4f}"
        else:
            fmt = lambda v: f"{v:.1f}s"
        if held_by_job:
            active_list = ", ".join(f"{jid}={fmt(val)}" for jid, val in sorted(held_by_job.items()))
            return (
                f"Spent {fmt(spent)} of {fmt(self.total_budget)}; {fmt(held)} is temporarily HELD "
                f"(NOT spent yet) for active jobs [{active_list}] and unused hold returns on settlement; "
                f"{fmt(remaining)} total unspent, {fmt(allocatable)} currently allocatable for new jobs."
            )
        return (
            f"Spent {fmt(spent)} of {fmt(self.total_budget)}; {fmt(0.0)} held; "
            f"{fmt(remaining)} remaining, {fmt(allocatable)} allocatable for new jobs."
        )

    def reserve(
        self,
        job_id: str,
        kind: str,
        grant_seconds: float,
        shape: Mapping[str, Any] | None = None,
        *,
        metadata: Mapping[str, Any] | None = None,
        min_seconds_override: float | None = None,
    ) -> dict[str, Any]:
        """Reserve a job's full grant upfront before any worker launches."""
        if not isinstance(job_id, str) or not JOB_ID_RE.fullmatch(job_id):
            raise ValueError(f"Invalid job_id: {job_id!r}")
        if not isinstance(kind, str) or not kind.strip():
            raise ValueError("Job kind must be a non-empty string")
        grant = _finite_number(grant_seconds, "grant_seconds")
        minimum = self.min_run_seconds if min_seconds_override is None else _finite_number(
            min_seconds_override, "min_seconds_override", allow_zero=True
        )
        if grant < minimum:
            raise ValueError(f"grant_seconds ({grant}) is below minimum ({minimum})")

        norm_shape = budgets.normalize_shape(self.train_shape if shape is None else shape)
        job_rate = budgets.charge_rate(self.budget_mode, norm_shape, self.train_shape)
        reserved_cost = round(grant * job_rate, 10)

        with self.transaction():
            if self._quote_breached():
                raise ValueError("Quote breach circuit breaker tripped: no further launches allowed in this session")
            if self.db.execute("SELECT 1 FROM jobs WHERE job_id = ?", (job_id,)).fetchone():
                raise ValueError(f"Job id {job_id!r} already exists; job ids are never reused")

            acc = self._accounting()
            active_rows = [r for r in acc["rows"] if r["status"] in ACTIVE_STATUSES]
            max_jobs = self.limits["max_concurrent_jobs"]
            if max_jobs is not None and len(active_rows) >= max_jobs:
                if max_jobs == 1:
                    raise ValueError(
                        "One active job at a time in seconds mode; wait for or stop the current job "
                        "(uncertain jobs still hold their slot until reconciled)"
                    )
                raise ValueError(
                    f"Concurrency limit reached: at most {max_jobs} active jobs at once"
                )

            active_shapes = [json.loads(r["shape_json"]) for r in active_rows]
            for limit_key, field, label in (
                ("max_concurrent_gpus", "gpu", "GPUs"),
                ("max_concurrent_cpu_cores", "cpu_cores", "CPU cores"),
            ):
                cap = self.limits.get(limit_key)
                if cap is not None:
                    in_use = sum(float(s[field]) for s in active_shapes)
                    if in_use + norm_shape[field] > cap + 1e-9:
                        raise ValueError(
                            f"Concurrency limit reached: {in_use + norm_shape[field]:g} {label} exceeds max {cap}"
                        )

            if reserved_cost > acc["allocatable"] + 1e-9:
                raise ValueError(
                    f"Reservation ({reserved_cost:.6g} {self.unit}) exceeds allocatable budget "
                    f"({acc['allocatable']:.6g} {self.unit})"
                )

            now = time.time()
            self.db.execute(
                """
                INSERT INTO jobs (
                    job_id, kind, status, grant_seconds, rate, reserved_cost,
                    shape_json, created_at, metadata_json
                ) VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?)
                """,
                (
                    job_id,
                    kind,
                    grant,
                    job_rate,
                    reserved_cost,
                    json.dumps(norm_shape, sort_keys=True),
                    now,
                    json.dumps(dict(metadata or {}), sort_keys=True, default=str),
                ),
            )
            self._event(
                "reserved",
                {
                    "job_id": job_id,
                    "kind": kind,
                    "grant_seconds": grant,
                    "rate": job_rate,
                    "reserved_cost": reserved_cost,
                    "shape": norm_shape,
                },
            )
            return self._job_dict(job_id)

    def mark_started(self, job_id: str, provider_id: str, started_at: float) -> dict[str, Any]:
        """Record provider-authoritative start timestamp for a queued job."""
        if not isinstance(provider_id, str) or not provider_id.strip():
            raise ValueError("provider_id is required")
        start_ts = _finite_number(started_at, "started_at")
        with self.transaction():
            row = self.db.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
            if row is None:
                raise ValueError(f"Unknown job_id: {job_id!r}")
            if row["status"] != "queued":
                raise ValueError(f"Cannot mark job {job_id!r} started from status {row['status']!r}")
            self.db.execute(
                "UPDATE jobs SET status = 'running', provider_id = ?, started_at = ? WHERE job_id = ?",
                (provider_id, start_ts, job_id),
            )
            self._event("started", {"job_id": job_id, "provider_id": provider_id, "started_at": start_ts})
            return self._job_dict(job_id)

    def mark_uncertain(self, job_id: str, error: str, *, provider_id: str | None = None) -> dict[str, Any]:
        """Keep a post-create unknown job holding its full grant until externally reconciled."""
        with self.transaction():
            row = self.db.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
            if row is None:
                raise ValueError(f"Unknown job_id: {job_id!r}")
            if row["status"] not in ACTIVE_STATUSES:
                raise ValueError(f"Cannot mark terminal job {job_id!r} uncertain")
            pid = provider_id or row["provider_id"]
            self.db.execute(
                "UPDATE jobs SET status = 'uncertain', provider_id = ?, error = ? WHERE job_id = ?",
                (pid, str(error), job_id),
            )
            self._event("uncertain", {"job_id": job_id, "provider_id": pid, "error": str(error)})
            return self._job_dict(job_id)

    def settle(
        self,
        job_id: str,
        started_at: float,
        finished_at: float,
        status: str,
        artifacts: Mapping[str, Any] | None = None,
        *,
        error: str | None = None,
        provider_id: str | None = None,
    ) -> dict[str, Any]:
        """Settle a job solely from provider-authoritative start/finish timestamps.

        If actual charged duration/cost exceeds the upfront reservation, trips the
        ``quote_breached = 1`` circuit breaker to block all further launches.
        """
        if status not in SETTLE_STATUSES:
            raise ValueError(f"Settlement status must be one of {SETTLE_STATUSES}, got {status!r}")
        start_ts = _finite_number(started_at, "started_at")
        end_ts = _finite_number(finished_at, "finished_at")
        if end_ts < start_ts:
            raise ValueError("Provider finished_at precedes started_at")

        with self.transaction():
            row = self.db.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
            if row is None:
                raise ValueError(f"Unknown job_id: {job_id!r}")
            if row["status"] not in ACTIVE_STATUSES:
                raise ValueError(f"Job {job_id!r} is already settled with status {row['status']!r}")
            if row["provider_id"] and provider_id and row["provider_id"] != provider_id:
                raise ValueError("Provider receipt id does not match attached worker")

            actual_seconds = round(end_ts - start_ts, 10)
            actual_cost = round(actual_seconds * float(row["rate"]), 10)
            reserved_cost = float(row["reserved_cost"])
            grant_seconds = float(row["grant_seconds"])
            breached = int(actual_cost > reserved_cost + 1e-9 or actual_seconds > grant_seconds + 1e-9)

            pid = provider_id or row["provider_id"]
            self.db.execute(
                """
                UPDATE jobs
                SET status = ?, provider_id = ?, started_at = ?, finished_at = ?,
                    actual_seconds = ?, actual_cost = ?, quote_breached = ?,
                    artifacts_json = ?, error = ?
                WHERE job_id = ?
                """,
                (
                    status,
                    pid,
                    start_ts,
                    end_ts,
                    actual_seconds,
                    actual_cost,
                    breached,
                    json.dumps(dict(artifacts), sort_keys=True, default=str) if artifacts is not None else None,
                    error,
                    job_id,
                ),
            )
            if breached:
                self.db.execute("UPDATE session_meta SET quote_breached = 1 WHERE id = 1")
                self._event(
                    "quote_breached",
                    {
                        "job_id": job_id,
                        "actual_seconds": actual_seconds,
                        "grant_seconds": grant_seconds,
                        "actual_cost": actual_cost,
                        "reserved_cost": reserved_cost,
                    },
                )
            self._capture_milestones(now=end_ts)
            self._event(
                "settled",
                {
                    "job_id": job_id,
                    "status": status,
                    "actual_seconds": actual_seconds,
                    "actual_cost": actual_cost,
                    "quote_breached": bool(breached),
                },
            )
            return self._job_dict(job_id)

    def abandon_unstarted(
        self,
        job_id: str,
        *,
        reason: str = "Worker never started; abandoned at 0 cost",
        provider_id: str | None = None,
    ) -> dict[str, Any]:
        """Settle a queue-abandoned or never-started job as ``never_started`` at 0 cost."""
        with self.transaction():
            row = self.db.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
            if row is None:
                raise ValueError(f"Unknown job_id: {job_id!r}")
            if row["status"] not in ("queued", "uncertain") or row["started_at"] is not None:
                raise ValueError(
                    f"Only an unstarted queued/uncertain job can be abandoned at 0 cost (job {job_id!r} is {row['status']!r})"
                )
            if row["provider_id"] and provider_id and row["provider_id"] != provider_id:
                raise ValueError("Provider id mismatch when abandoning unstarted job")
            pid = provider_id or row["provider_id"]
            self.db.execute(
                """
                UPDATE jobs
                SET status = 'never_started', provider_id = ?, finished_at = ?,
                    actual_seconds = 0.0, actual_cost = 0.0, error = ?
                WHERE job_id = ?
                """,
                (pid, time.time(), str(reason), job_id),
            )
            self._capture_milestones()
            self._event(
                "abandoned_unstarted",
                {"job_id": job_id, "provider_id": pid, "reason": str(reason), "actual_cost": 0.0},
            )
            return self._job_dict(job_id)

    def record_submission(
        self,
        name: str,
        kind: str,
        bundle_sha: str,
        config_json: str | Mapping[str, Any],
    ) -> dict[str, Any]:
        """Capture crossed milestones *before* inserting a new submission (anti-backdating)."""
        if not isinstance(name, str) or not name.strip():
            raise ValueError("Submission name is required")
        if not isinstance(bundle_sha, str) or not bundle_sha.strip():
            raise ValueError("Submission bundle_sha is required")
        cfg_str = (
            config_json
            if isinstance(config_json, str)
            else json.dumps(dict(config_json), sort_keys=True, default=str)
        )
        # Validate JSON
        json.loads(cfg_str)

        with self.transaction():
            # Critical invariant: freeze any crossed milestones with the PREVIOUS submission
            # before accepting this later submission.
            self._capture_milestones()
            acc = self._accounting()
            now = time.time()
            cur = self.db.execute(
                """
                INSERT INTO submissions (name, kind, bundle_sha, config_json, at_spent, at_progress, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (name, kind, bundle_sha, cfg_str, acc["spent"], acc["progress"], now),
            )
            sub_id = int(cur.lastrowid)
            self._event(
                "submission",
                {"id": sub_id, "name": name, "kind": kind, "bundle_sha": bundle_sha, "at_spent": acc["spent"]},
            )
            row = self.db.execute("SELECT * FROM submissions WHERE id = ?", (sub_id,)).fetchone()
            return dict(row)

    def finalize_milestones(self) -> list[dict[str, Any]]:
        """Capture final milestone (1.0) once no active jobs remain."""
        with self.transaction():
            active = [r["job_id"] for r in self._rows() if r["status"] in ACTIVE_STATUSES]
            if active:
                raise ValueError(f"Cannot finalize ledger while active jobs remain: {', '.join(active)}")
            self._capture_milestones(final=True)
            self._event("ledger_finalized", {})
            return [dict(r) for r in self.db.execute("SELECT * FROM milestones ORDER BY fraction")]

    def _job_dict(self, job_id: str) -> dict[str, Any]:
        row = self.db.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
        if row is None:
            raise ValueError(f"Unknown job_id: {job_id!r}")
        return self._format_job(dict(row))

    @staticmethod
    def _format_job(raw: dict[str, Any]) -> dict[str, Any]:
        out = {
            "job_id": raw["job_id"],
            "name": raw["job_id"],
            "kind": raw["kind"],
            "status": raw["status"],
            "grant_seconds": float(raw["grant_seconds"]),
            "rate": float(raw["rate"]),
            "reserved_cost": float(raw["reserved_cost"]),
            "shape": json.loads(raw["shape_json"]),
            "provider_id": raw["provider_id"],
            "created_at": raw["created_at"],
            "started_at": raw["started_at"],
            "finished_at": raw["finished_at"],
            "actual_seconds": raw["actual_seconds"],
            "actual_cost": float(raw["actual_cost"]),
            "quote_breached": bool(raw["quote_breached"]),
            "artifacts": json.loads(raw["artifacts_json"]) if raw["artifacts_json"] else None,
            "metadata": json.loads(raw["metadata_json"]) if raw["metadata_json"] else {},
            "error": raw["error"],
        }
        return out

    def get_job(self, job_id: str) -> dict[str, Any]:
        with self._lock:
            return self._job_dict(job_id)

    def list_jobs(self) -> list[dict[str, Any]]:
        with self._lock:
            return [self._format_job(r) for r in self._rows()]

    def active_jobs(self) -> list[str]:
        with self._lock:
            return [r["job_id"] for r in self._rows() if r["status"] in ACTIVE_STATUSES]

    def list_submissions(self) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(r) for r in self.db.execute("SELECT * FROM submissions ORDER BY id")]

    def list_milestones(self) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(r) for r in self.db.execute("SELECT * FROM milestones ORDER BY fraction")]

    def budget(self) -> dict[str, Any]:
        """Return full budget snapshot with spent/held/remaining/allocatable and plain-English reading."""
        with self._lock:
            acc = self._accounting()
            spent = acc["spent"]
            held = acc["held"]
            remaining = acc["remaining"]
            allocatable = acc["allocatable"]
            held_by_job = acc["held_by_job"]
            breached = self._quote_breached()
            u = self.unit

            out: dict[str, Any] = {
                "budget_mode": self.budget_mode,
                "unit": u,
                "total": self.total_budget,
                "spent": spent,
                "held": held,
                "held_by_job": held_by_job,
                "remaining": remaining,
                "allocatable": allocatable,
                "teardown_reserve": acc["teardown_reserve"],
                "min_run_seconds": self.min_run_seconds,
                "quote_breached": breached,
                "limits": dict(self.limits),
                "concurrency": self.limits["max_concurrent_jobs"],
                "reading": self._reading(spent, held, remaining, allocatable, held_by_job),
                f"budget_{u}": self.total_budget,
                f"spent_{u}": spent,
                f"held_{u}": held,
                f"remaining_{u}": remaining,
                f"allocatable_{u}": allocatable,
            }
            if self.budget_mode == budgets.USD:
                train_rate = budgets.rate(self.train_shape)
                out["affordable_seconds"] = {
                    "train": round(allocatable / train_rate, 3) if train_rate > 0 else 0.0
                }
            return out
