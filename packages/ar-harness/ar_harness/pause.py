"""Non-finalizing pause and resume protocol with UUID-deduplicated requests and content-addressed seeds."""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
import time
from typing import Any, Iterable, Mapping
import uuid

from ar_harness.policy import digest

PAUSE_REQUEST = "pause.request"
PAUSE_STATE = "pause.json"
PAUSES_DIR = "pauses"


def _write_json_atomic(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(value, fh, indent=2, sort_keys=True, default=str)
        fh.write("\n")
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def _read_pause_state(session_dir: Path) -> dict[str, Any]:
    path = session_dir / PAUSE_STATE
    if not path.is_file():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def request_pause(session_dir: str | Path, note: str | None = None) -> dict[str, Any]:
    """Write a UUID-tagged ``pause.request`` for an active, unfinalized session."""
    root = Path(session_dir).resolve()
    if not root.is_dir():
        raise ValueError(f"Session directory does not exist: {root}")
    session_file = root / "session.json"
    if session_file.is_file():
        state = json.loads(session_file.read_text(encoding="utf-8"))
        if state.get("finalized"):
            raise ValueError("Cannot pause a finalized session")
    pause_state = _read_pause_state(root)
    if pause_state.get("state") == "paused":
        raise ValueError("Session is already paused; resume it before requesting another pause")

    req: dict[str, Any] = {
        "id": uuid.uuid4().hex,
        "requested_at": time.time(),
        "note": note,
    }
    _write_json_atomic(root / PAUSE_REQUEST, req)
    return req


def pending_pause(
    session_dir: str | Path,
    handled_ids: Iterable[str] | None = None,
) -> dict[str, Any] | None:
    """Return an unhandled ``pause.request`` dict, or ``None``.

    Gracefully ignores missing, malformed, or half-written JSON files and any request whose
    UUID is already in ``handled_ids`` or ``pause.json['handled']``.
    """
    root = Path(session_dir)
    req_path = root / PAUSE_REQUEST
    if not req_path.is_file() or req_path.is_symlink():
        return None
    try:
        data = json.loads(req_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("id"), str) or not data["id"].strip():
        return None

    seen = set(handled_ids or ())
    pause_path = root / PAUSE_STATE
    if pause_path.is_file():
        try:
            saved = json.loads(pause_path.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                seen.update(str(x) for x in saved.get("handled", []))
        except (OSError, ValueError):
            pass

    if data["id"] in seen:
        return None
    return data


def record_pause(
    session_dir: str | Path,
    wall_remaining: float,
    workspace_snapshot: Mapping[str, Any],
    budget_state: Mapping[str, Any],
    request_id: str,
    *,
    note: str | None = None,
) -> dict[str, Any]:
    """Record a pause snapshot into ``pauses/NNN/seed.json`` and ``pause.json`` without finalizing."""
    root = Path(session_dir).resolve()
    root.mkdir(parents=True, exist_ok=True)
    if isinstance(wall_remaining, bool) or not isinstance(wall_remaining, (int, float)) or not math.isfinite(wall_remaining):
        raise ValueError("wall_remaining must be a finite number")
    if not isinstance(request_id, str) or not request_id.strip():
        raise ValueError("request_id must be a non-empty string")

    session_file = root / "session.json"
    if session_file.is_file():
        sdata = json.loads(session_file.read_text(encoding="utf-8"))
        if sdata.get("finalized"):
            raise ValueError("Cannot record pause for an already finalized session")

    before = _read_pause_state(root)
    index = int(before.get("index", 0)) + 1
    folder = root / PAUSES_DIR / f"{index:03d}"
    folder.mkdir(parents=True, exist_ok=True)

    snapshot_body = json.loads(json.dumps(dict(workspace_snapshot), sort_keys=True, default=str))
    seed_sha = digest(snapshot_body)
    seed_record = {
        "schema": 1,
        "index": index,
        "seed_sha256": seed_sha,
        "snapshot": snapshot_body,
        "created_at": time.time(),
    }
    seed_path = folder / "seed.json"
    _write_json_atomic(seed_path, seed_record)

    handled = list(before.get("handled", []))
    if request_id not in handled:
        handled.append(request_id)

    record: dict[str, Any] = {
        "schema": 1,
        "state": "paused",
        "index": index,
        "request_id": request_id,
        "note": note,
        "paused_at": time.time(),
        "wall_remaining": max(0.0, float(wall_remaining)),
        "seed_path": str(seed_path.relative_to(root)),
        "seed_sha256": seed_sha,
        "budget": json.loads(json.dumps(dict(budget_state), sort_keys=True, default=str)),
        "handled": handled,
    }
    _write_json_atomic(folder / PAUSE_STATE, record)
    _write_json_atomic(root / PAUSE_STATE, record)

    # Mark pause index in session.json if present, explicitly leaving finalized=False.
    if session_file.is_file():
        sdata = json.loads(session_file.read_text(encoding="utf-8"))
        sdata["paused"] = index
        sdata["finalized"] = False
        _write_json_atomic(session_file, sdata)

    return record


def prepare_resume(
    session_dir: str | Path,
    *,
    wall_seconds: float | None = None,
) -> dict[str, Any]:
    """Validate ``state == 'paused'``, absorb any stale ``pause.request`` ID, and restore ``wall_remaining``."""
    root = Path(session_dir).resolve()
    state = _read_pause_state(root)
    if state.get("state") != "paused":
        raise ValueError(f"Session is not paused (current state: {state.get('state')!r})")

    session_file = root / "session.json"
    if session_file.is_file():
        sdata = json.loads(session_file.read_text(encoding="utf-8"))
        if sdata.get("finalized"):
            raise ValueError("Cannot resume a finalized session")

    seed_rel = state.get("seed_path")
    if not isinstance(seed_rel, str) or not (root / seed_rel).is_file():
        raise ValueError(f"Pause seed file missing: {seed_rel!r}")
    seed = json.loads((root / seed_rel).read_text(encoding="utf-8"))
    if digest(seed.get("snapshot", {})) != state.get("seed_sha256"):
        raise ValueError("Pause seed integrity check failed")

    restored_wall = float(state["wall_remaining"]) if wall_seconds is None else float(wall_seconds)
    if not math.isfinite(restored_wall) or restored_wall <= 0:
        raise ValueError("Restored wall_remaining must be positive")

    handled = list(state.get("handled", []))
    stale = pending_pause(root, handled_ids=handled)
    if stale is not None and stale["id"] not in handled:
        handled.append(stale["id"])

    index = int(state["index"])
    updated = dict(state)
    updated.update(
        {
            "state": "resumed",
            "resumed_at": time.time(),
            "wall_remaining": restored_wall,
            "handled": handled,
        }
    )
    _write_json_atomic(root / PAUSES_DIR / f"{index:03d}" / PAUSE_STATE, updated)
    _write_json_atomic(root / PAUSE_STATE, updated)

    if session_file.is_file():
        sdata = json.loads(session_file.read_text(encoding="utf-8"))
        sdata["paused"] = None
        _write_json_atomic(session_file, sdata)

    return {
        "index": index,
        "state": "resumed",
        "wall_remaining": restored_wall,
        "seed": seed,
        "handled": handled,
        "absorbed_stale_request_id": stale["id"] if stale else None,
    }
