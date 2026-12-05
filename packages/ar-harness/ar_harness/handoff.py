"""Atomic MANIFEST.json-last off-clock artifact handoff and WAL-safe SQLite mirroring.

Worker-to-host artifact handoff writes each artifact through a ``.partial`` file with ``fsync``
and ``os.replace``, and writes ``MANIFEST.json`` strictly last. The host verifies every byte
length and SHA-256 on collection, outside the worker's billed wall clock.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
from typing import Any, Iterable, Mapping
import uuid

MANIFEST_NAME = "MANIFEST.json"
MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024  # 2 GiB
SAFE_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
SQLITE_SIDECARS = ("-wal", "-shm")


class NotPublished(RuntimeError):
    """Raised when a job's MANIFEST.json has not yet been published."""


def check_name(name: str, *, allow_manifest: bool = False) -> str:
    if not isinstance(name, str) or not SAFE_NAME_RE.fullmatch(name):
        raise ValueError(f"Invalid handoff name: {name!r}")
    if not allow_manifest and name == MANIFEST_NAME:
        raise ValueError(f"Reserved handoff filename: {name!r}")
    return name


def sha256_file(path: str | Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


class HandoffVolume(ABC):
    """Abstract off-clock artifact handoff interface (local folder or Modal Volume)."""

    @abstractmethod
    def publish(self, job_id: str, files: Mapping[str, str | Path | bytes]) -> dict[str, dict[str, Any]]:
        """Atomically publish files for ``job_id`` and write ``MANIFEST.json`` last."""

    @abstractmethod
    def manifest(self, job_id: str) -> dict[str, dict[str, Any]]:
        """Return ``{name: {'bytes': int, 'sha256': str}}`` or raise ``NotPublished``."""

    @abstractmethod
    def collect(
        self,
        job_id: str,
        dest: str | Path,
        names: Iterable[str] | None = None,
        *,
        max_file_bytes: int = MAX_FILE_BYTES,
    ) -> dict[str, dict[str, Any]]:
        """Fetch published artifacts into ``dest`` and verify every byte length and SHA-256."""


class FolderVolume(HandoffVolume):
    """Local filesystem implementation of ``HandoffVolume`` with atomic fsynced writes."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def _job_dir(self, job_id: str) -> Path:
        check_name(job_id)
        return self.root / job_id

    def publish(self, job_id: str, files: Mapping[str, str | Path | bytes]) -> dict[str, dict[str, Any]]:
        job_dir = self._job_dir(job_id)
        files_dir = job_dir / "files"
        files_dir.mkdir(parents=True, exist_ok=True)

        manifest_data: dict[str, dict[str, Any]] = {}
        for name, source in sorted(files.items()):
            check_name(name)
            partial = files_dir / f".{name}.{uuid.uuid4().hex}.partial"
            h = hashlib.sha256()
            size = 0
            try:
                if isinstance(source, (bytes, bytearray)):
                    raw = bytes(source)
                    h.update(raw)
                    size = len(raw)
                    with open(partial, "wb") as dst:
                        dst.write(raw)
                        dst.flush()
                        os.fsync(dst.fileno())
                else:
                    src_path = Path(source)
                    if src_path.is_symlink() or not src_path.is_file():
                        raise ValueError(f"Handoff source must be a regular non-symlink file: {src_path}")
                    with open(src_path, "rb") as src, open(partial, "wb") as dst:
                        while True:
                            chunk = src.read(1 << 20)
                            if not chunk:
                                break
                            h.update(chunk)
                            size += len(chunk)
                            dst.write(chunk)
                        dst.flush()
                        os.fsync(dst.fileno())
                os.replace(partial, files_dir / name)
            except BaseException:
                partial.unlink(missing_ok=True)
                raise
            manifest_data[name] = {"bytes": size, "sha256": h.hexdigest()}

        # Write MANIFEST.json strictly LAST via .partial + fsync + os.replace.
        manifest_partial = job_dir / f".{MANIFEST_NAME}.{uuid.uuid4().hex}.partial"
        try:
            with open(manifest_partial, "w", encoding="utf-8") as fh:
                json.dump(manifest_data, fh, indent=2, sort_keys=True)
                fh.write("\n")
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(manifest_partial, job_dir / MANIFEST_NAME)
        except BaseException:
            manifest_partial.unlink(missing_ok=True)
            raise
        return manifest_data

    def manifest(self, job_id: str) -> dict[str, dict[str, Any]]:
        manifest_path = self._job_dir(job_id) / MANIFEST_NAME
        if manifest_path.is_symlink() or not manifest_path.is_file():
            raise NotPublished(f"Job {job_id!r} has no published {MANIFEST_NAME}")
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError(f"Malformed manifest for job {job_id!r}")
        return data

    def collect(
        self,
        job_id: str,
        dest: str | Path,
        names: Iterable[str] | None = None,
        *,
        max_file_bytes: int = MAX_FILE_BYTES,
    ) -> dict[str, dict[str, Any]]:
        manifest_data = self.manifest(job_id)
        wanted = sorted(manifest_data.keys()) if names is None else list(names)
        missing = [n for n in wanted if n not in manifest_data]
        if missing:
            raise NotPublished(f"Job {job_id!r} did not publish: {', '.join(missing)}")

        dest_dir = Path(dest)
        dest_dir.mkdir(parents=True, exist_ok=True)
        files_dir = self._job_dir(job_id) / "files"
        collected: dict[str, dict[str, Any]] = {}

        for name in wanted:
            check_name(name)
            entry = manifest_data[name]
            expected_bytes = int(entry["bytes"])
            expected_sha = str(entry["sha256"])
            if expected_bytes < 0 or expected_bytes > max_file_bytes:
                raise ValueError(f"Handoff file {name!r} size {expected_bytes} exceeds limit {max_file_bytes}")

            src_file = files_dir / name
            if src_file.is_symlink() or not src_file.is_file():
                raise ValueError(f"Published handoff file missing or symlinked: {name}")

            target = dest_dir / name
            if target.is_symlink():
                raise ValueError(f"Refusing to overwrite symlinked handoff target: {target}")

            partial = dest_dir / f".{name}.{uuid.uuid4().hex}.handoff-partial"
            h = hashlib.sha256()
            size = 0
            try:
                with open(src_file, "rb") as src, open(partial, "wb") as dst:
                    while True:
                        chunk = src.read(1 << 20)
                        if not chunk:
                            break
                        h.update(chunk)
                        size += len(chunk)
                        if size > max_file_bytes:
                            raise ValueError(f"Handoff file {name!r} exceeded limit during copy")
                        dst.write(chunk)
                    dst.flush()
                    os.fsync(dst.fileno())
                if size != expected_bytes or h.hexdigest() != expected_sha:
                    raise ValueError(
                        f"Handoff integrity mismatch for {name!r}: "
                        f"expected ({expected_bytes} B, {expected_sha}), got ({size} B, {h.hexdigest()})"
                    )
                os.replace(partial, target)
            except BaseException:
                partial.unlink(missing_ok=True)
                raise

            collected[name] = {
                "bytes": expected_bytes,
                "sha256": expected_sha,
                "path": str(target),
            }
        return collected


def mirror_wal_safe(src: str | Path, dst: str | Path) -> dict[str, int]:
    """Mirror files from ``src`` to ``dst`` without leaving stale SQLite WAL/SHM sidecars behind.

    Explicitly deletes ``*.sqlite3-wal`` and ``*.sqlite3-shm`` files in ``dst`` that no longer exist
    in ``src`` (e.g. after SQLite checkpointed and removed them on close), preventing silent WAL
    rollback when the mirrored copy is later opened.
    """
    src_root = Path(src)
    dst_root = Path(dst)
    dst_root.mkdir(parents=True, exist_ok=True)

    removed_sidecars = 0
    for db_file in sorted(dst_root.rglob("*.sqlite3")):
        for suffix in SQLITE_SIDECARS:
            side = Path(str(db_file) + suffix)
            if side.is_file() and not (src_root / side.relative_to(dst_root)).exists():
                side.unlink()
                removed_sidecars += 1

    copied = 0
    for path in sorted(src_root.rglob("*")):
        if path.is_symlink() or not path.is_file():
            continue
        rel = path.relative_to(src_root)
        target = dst_root / rel
        try:
            st = path.stat()
            if target.is_file():
                dst_st = target.stat()
                if dst_st.st_size == st.st_size and dst_st.st_mtime_ns == st.st_mtime_ns:
                    continue
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_name(f".{target.name}.{uuid.uuid4().hex}.mirror-partial")
            shutil.copy2(path, tmp)
            os.replace(tmp, target)
            copied += 1
        except FileNotFoundError:
            # Source temp file vanished during scan; next mirror pass captures final state.
            continue

    return {"copied": copied, "removed_sidecars": removed_sidecars}


def prune_stale_sidecars(root: str | Path) -> list[Path]:
    """Delete ``*.sqlite3-wal`` and ``*.sqlite3-shm`` files strictly older than their ``*.sqlite3`` DB.

    Replaying a sidecar older than a checkpointed DB rolls back newer committed pages;
    pruning on restore prevents silent rollback.
    """
    base = Path(root)
    removed: list[Path] = []
    for db_file in sorted(base.rglob("*.sqlite3")):
        if not db_file.is_file() or db_file.is_symlink():
            continue
        db_mtime = db_file.stat().st_mtime
        for suffix in SQLITE_SIDECARS:
            side = Path(str(db_file) + suffix)
            if side.is_file() and not side.is_symlink() and side.stat().st_mtime < db_mtime:
                side.unlink()
                removed.append(side)
    return removed
