"""Pull-based filesystem mailbox transport between an offline researcher box and the Host Broker."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import threading
import time
from typing import Any, Iterable, Mapping
import uuid

from ar_harness.broker import Broker

REQUEST_NAME_RE = re.compile(r"^[0-9a-f]{32}\.json$")
MAX_REQUEST_BYTES = 6 * 1024 * 1024
SNAPSHOT_MAX_BYTES = 1024 * 1024


class LocalBox:
    """Local filesystem mailbox standing in for ``/ar`` inside a researcher box."""

    def __init__(
        self,
        root: str | Path,
        *,
        workspace_root: str | Path | None = None,
        box_config: Mapping[str, Any] | None = None,
    ) -> None:
        self.root = Path(root).resolve()
        self.requests_dir = self.root / "requests"
        self.replies_dir = self.root / "replies"
        self.requests_dir.mkdir(parents=True, exist_ok=True)
        self.replies_dir.mkdir(parents=True, exist_ok=True)
        self.workspace_root = (
            Path(workspace_root).resolve() if workspace_root is not None else (self.root.parent / "workspace")
        )
        if box_config is not None:
            self.write_box_config(box_config)

    def write_box_config(self, config: Mapping[str, Any]) -> Path:
        target = self.root / "box.json"
        tmp = target.with_name(f".box.json.{uuid.uuid4().hex}.tmp")
        tmp.write_text(json.dumps(dict(config), indent=2, sort_keys=True) + "\n", encoding="utf-8")
        tmp.chmod(0o444)
        os.replace(tmp, target)
        return target

    def pending(self) -> dict[str, str]:
        """Return ``{filename: text}`` for pending request files (empty string if oversized)."""
        out: dict[str, str] = {}
        for path in sorted(self.requests_dir.glob("*.json"))[:32]:
            if path.is_symlink() or not path.is_file():
                continue
            try:
                if path.stat().st_size > MAX_REQUEST_BYTES:
                    out[path.name] = ""
                else:
                    out[path.name] = path.read_text(encoding="utf-8")
            except OSError:
                continue
        return out

    def reply(self, name: str, value: Mapping[str, Any]) -> Path:
        """Atomically write ``/ar/replies/<name>`` (chmod 0o444) and unlink the handled request."""
        if not REQUEST_NAME_RE.fullmatch(name):
            raise ValueError(f"Invalid mailbox request name: {name!r}")
        target = self.replies_dir / name
        tmp = self.replies_dir / f".{name}.{uuid.uuid4().hex}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(dict(value), fh, indent=2, sort_keys=True, default=str)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())
        tmp.chmod(0o444)
        os.replace(tmp, target)
        (self.requests_dir / name).unlink(missing_ok=True)
        return target

    def alive(self) -> bool:
        return self.root.is_dir()

    def snapshot(self, names: Iterable[str]) -> dict[str, str]:
        """Read current text files from the box workspace (up to SNAPSHOT_MAX_BYTES each)."""
        out: dict[str, str] = {}
        for name in names:
            path = self.workspace_root / name
            if path.is_file() and not path.is_symlink() and path.stat().st_size <= SNAPSHOT_MAX_BYTES:
                try:
                    out[name] = path.read_text(encoding="utf-8")
                except (OSError, UnicodeDecodeError):
                    pass
        return out


def serve_once(box: LocalBox, broker: Broker) -> int:
    """Drain and answer all currently pending mailbox requests once. Returns count handled."""
    handled = 0
    for name, text in box.pending().items():
        if not REQUEST_NAME_RE.fullmatch(name):
            continue
        try:
            if not text:
                raise ValueError("Request exceeds maximum size limit")
            req = json.loads(text)
        except ValueError as exc:
            reply: dict[str, Any] = {"error": f"Malformed request: {str(exc)[:200]}"}
        else:
            reply = broker.handle(req)
        box.reply(name, reply)
        handled += 1
    return handled


def serve_loop(
    box: LocalBox,
    broker: Broker,
    stop_event: threading.Event,
    *,
    poll_interval: float = 0.05,
) -> None:
    """Continuously serve mailbox requests until ``stop_event`` is set."""
    while not stop_event.is_set():
        if box.alive():
            serve_once(box, broker)
        broker.backend.tick()
        stop_event.wait(poll_interval)
