"""Source-identity hashing and immutable 0o400 release & run bindings."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, Iterable, Mapping

HARNESS_ID = "ar-harness-v2"
CODE_SUFFIXES = frozenset({".py", ".ts", ".js", ".mjs", ".cjs"})
IGNORED_DIR_NAMES = frozenset({"__pycache__", ".git", ".pytest_cache", ".mypy_cache", ".ruff_cache", "node_modules"})
IGNORED_FILE_SUFFIXES = frozenset({".pyc", ".pyo"})


def digest(value: Any) -> str:
    """Canonical SHA-256 hex digest of any JSON-serializable object."""
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def sha256_file(path: str | Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _collect_files(
    paths: Iterable[str | Path],
    *,
    root: str | Path | None = None,
    code_only: bool = False,
) -> dict[str, str]:
    base = Path(root).resolve() if root is not None else None
    hashes: dict[str, str] = {}
    for raw in paths:
        entry = Path(raw)
        if entry.is_symlink():
            raise ValueError(f"Symlink forbidden in identity path: {entry}")
        if not entry.exists():
            raise FileNotFoundError(f"Identity path does not exist: {entry}")
        candidates = [entry] if entry.is_file() else sorted(entry.rglob("*"))
        for candidate in candidates:
            if any(part in IGNORED_DIR_NAMES for part in candidate.parts):
                continue
            if candidate.is_symlink():
                raise ValueError(f"Symlink forbidden in sealed source tree: {candidate}")
            if not candidate.is_file():
                continue
            if candidate.suffix in IGNORED_FILE_SUFFIXES:
                continue
            if code_only and candidate.suffix not in CODE_SUFFIXES:
                continue
            resolved = candidate.resolve()
            key = resolved.relative_to(base).as_posix() if base and resolved.is_relative_to(base) else resolved.as_posix()
            hashes[key] = sha256_file(candidate)
    return dict(sorted(hashes.items()))


def source_identity(paths: Iterable[str | Path], *, root: str | Path | None = None) -> str:
    """Full SHA-256 identity across all source, config, and documentation files."""
    return digest(_collect_files(paths, root=root, code_only=False))


def code_identity(paths: Iterable[str | Path], *, root: str | Path | None = None) -> str:
    """Code-only SHA-256 identity (.py/.ts/.js) so doc-only edits don't invalidate active sessions."""
    return digest(_collect_files(paths, root=root, code_only=True))


def release_file_hashes(release_dir: str | Path, files: Iterable[str | Path] | None = None) -> dict[str, str]:
    """Hash every regular file in ``release_dir`` (or specified relative ``files``); forbids symlinks."""
    root = Path(release_dir).resolve()
    if root.is_symlink() or not root.is_dir():
        raise ValueError(f"Release directory must be a regular directory: {root}")
    out: dict[str, str] = {}
    if files is not None:
        for item in files:
            rel = Path(item)
            target = (root / rel) if not rel.is_absolute() else rel
            if target.is_symlink() or not target.is_file():
                raise ValueError(f"Release file must be a regular non-symlink file: {target}")
            resolved = target.resolve()
            if not resolved.is_relative_to(root):
                raise ValueError(f"Release file escapes release directory: {target}")
            out[resolved.relative_to(root).as_posix()] = sha256_file(target)
        return dict(sorted(out.items()))

    for p in sorted(root.rglob("*")):
        if any(part in IGNORED_DIR_NAMES for part in p.parts):
            continue
        if p.is_symlink():
            raise ValueError(f"Symlinks are forbidden in sealed release: {p}")
        if p.is_file() and p.suffix not in IGNORED_FILE_SUFFIXES:
            out[p.relative_to(root).as_posix()] = sha256_file(p)
    return dict(sorted(out.items()))


def release_sidecar(release_dir: str | Path) -> Path:
    resolved = Path(release_dir).resolve()
    return resolved.with_name(resolved.name + ".harness.json")


def run_sidecar(session_dir: str | Path) -> Path:
    resolved = Path(session_dir).resolve()
    return resolved.with_name(resolved.name + ".harness-run.json")


def bind_release(
    release_dir: str | Path,
    files: Iterable[str | Path] | None = None,
    *,
    source_paths: Iterable[str | Path] | None = None,
    source_root: str | Path | None = None,
    meta: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Seal ``release_dir`` by writing a read-only (0o400) ``<release>.harness.json`` sidecar."""
    root = Path(release_dir).resolve()
    sidecar = release_sidecar(root)
    if sidecar.exists() or sidecar.is_symlink():
        raise FileExistsError(f"Release binding already exists: {sidecar}")

    rel_hashes = release_file_hashes(root, files=files)
    if not rel_hashes:
        raise ValueError("Cannot bind an empty release directory")

    id_paths = list(source_paths) if source_paths is not None else [root]
    id_root = source_root if source_root is not None else (root if source_paths is None else None)
    record: dict[str, Any] = {
        "schema": 1,
        "harness": HARNESS_ID,
        "release": str(root),
        "source_identity": source_identity(id_paths, root=id_root),
        "code_identity": code_identity(id_paths, root=id_root),
        "release_files": rel_hashes,
        "meta": dict(meta or {}),
    }
    record["sha256"] = digest(record)
    sidecar.write_text(json.dumps(record, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    sidecar.chmod(0o400)
    return record


def verify_release(
    release_dir: str | Path,
    *,
    source_paths: Iterable[str | Path] | None = None,
    source_root: str | Path | None = None,
    code_only: bool = False,
) -> dict[str, Any]:
    """Verify a sealed release and its sidecar binding.

    When ``code_only=True``, only ``code_identity`` (.py/.ts/.js) is verified against
    ``source_paths`` (and release bytes are checked for code files if ``source_paths`` is None),
    allowing documentation edits without invalidating in-flight sessions.
    """
    root = Path(release_dir).resolve()
    sidecar = release_sidecar(root)
    if sidecar.is_symlink() or not sidecar.is_file():
        raise ValueError(f"Missing or symlinked release binding: {sidecar}")
    record = json.loads(sidecar.read_text(encoding="utf-8"))
    body = {k: v for k, v in record.items() if k != "sha256"}
    if digest(body) != record.get("sha256") or record.get("harness") != HARNESS_ID:
        raise ValueError("Release binding integrity check failed")

    id_paths = list(source_paths) if source_paths is not None else [root]
    id_root = source_root if source_root is not None else (root if source_paths is None else None)
    if code_only:
        actual_code = code_identity(id_paths, root=id_root)
        if record.get("code_identity") != actual_code:
            raise ValueError("Code identity changed since release was sealed")
    else:
        actual_source = source_identity(id_paths, root=id_root)
        if record.get("source_identity") != actual_source:
            raise ValueError("Source identity changed since release was sealed")

    actual_files = release_file_hashes(root)
    recorded_files = record.get("release_files", {})
    if code_only:
        actual_code_files = {k: v for k, v in actual_files.items() if Path(k).suffix in CODE_SUFFIXES}
        recorded_code_files = {k: v for k, v in recorded_files.items() if Path(k).suffix in CODE_SUFFIXES}
        if actual_code_files != recorded_code_files:
            raise ValueError("Release code bytes changed since release was sealed")
    else:
        if actual_files != recorded_files:
            raise ValueError("Release bytes changed since release was sealed")
    return record


def bind_run(
    session_dir: str | Path,
    release_sha: str,
    meta: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Bind a fresh session directory via 0o400 ``<session>.harness-run.json``.

    Refuses existing session directories or bindings so budgets and runs are never reset.
    """
    if not isinstance(release_sha, str) or not release_sha.strip():
        raise ValueError("release_sha must be a non-empty string")
    out = Path(session_dir).resolve()
    sidecar = run_sidecar(out)
    if sidecar.exists() or sidecar.is_symlink() or out.exists() or out.is_symlink():
        raise FileExistsError(
            f"Refusing to reuse existing session directory or binding: {out}; choose a fresh directory"
        )
    record: dict[str, Any] = {
        "schema": 1,
        "harness": HARNESS_ID,
        "release_sha256": release_sha,
        "session": str(out),
        "meta": json.loads(json.dumps(dict(meta or {}), sort_keys=True, default=str)),
    }
    record["sha256"] = digest(record)
    sidecar.parent.mkdir(parents=True, exist_ok=True)
    sidecar.write_text(json.dumps(record, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    sidecar.chmod(0o400)
    return record


def run_binding(session_dir: str | Path) -> dict[str, Any]:
    """Read and verify an existing session's ``.harness-run.json`` binding."""
    out = Path(session_dir).resolve()
    sidecar = run_sidecar(out)
    if sidecar.is_symlink() or not sidecar.is_file():
        raise ValueError(f"Not a bound harness session directory: {out}")
    record = json.loads(sidecar.read_text(encoding="utf-8"))
    body = {k: v for k, v in record.items() if k != "sha256"}
    if digest(body) != record.get("sha256") or record.get("harness") != HARNESS_ID:
        raise ValueError("Session run binding integrity check failed")
    return record
