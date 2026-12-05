"""Canonical workspace staging, path safety, editable payload validation, and verified host sync.

Canonical researcher workspace layout:
    workspace/
      instructions.md   (read-only)
      game_rules/       (read-only)
      engine/           (read-only)
      team/             (editable)
      configs/          (editable)
      NOTES.md          (researcher scratchpad; excluded from editable sync)
"""

from __future__ import annotations

import ast
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
from typing import Any, Mapping
import uuid

from ar_harness.policy import digest, sha256_file

MANIFEST_NAME = "manifest.json"
CANONICAL_TOP = ("instructions.md", "game_rules", "engine", "team", "configs", "NOTES.md")
DEFAULT_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024
JS_TS_SUFFIXES = frozenset({".js", ".ts", ".mjs", ".cjs"})


def safe_relpath(root: str | Path, relpath: str) -> Path:
    """Resolve ``relpath`` safely inside ``root``.

    Rejects backslashes, NUL bytes, empty paths, absolute paths, ``..`` segments,
    escapes outside ``root``, and symlinks at every component between ``root`` and target.
    """
    if not isinstance(relpath, str) or not relpath or "\\" in relpath or "\x00" in relpath:
        raise ValueError(f"Invalid workspace relative path: {relpath!r}")
    posix = PurePosixPath(relpath)
    if posix.is_absolute() or ".." in posix.parts or any(part in ("", ".") for part in posix.parts):
        raise ValueError(f"Path outside or invalid in workspace: {relpath!r}")

    root_path = Path(root)
    root_resolved = root_path.resolve()
    target = root_path.joinpath(*posix.parts)

    # Walk every component from root down to target and forbid symlinks before resolve() masks them.
    probe = root_path
    if probe.is_symlink():
        raise ValueError("Workspace root cannot be a symlink")
    for part in posix.parts:
        probe = probe / part
        if probe.is_symlink():
            raise ValueError(f"Symlinked workspace path rejected: {relpath!r}")

    resolved = target.resolve()
    if not resolved.is_relative_to(root_resolved):
        raise ValueError(f"Path escapes workspace root: {relpath!r}")
    return target


def _write_text_atomic(target: Path, text: str) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.{uuid.uuid4().hex}.tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(text)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, target)


def _check_js_ts_balanced(name: str, text: str) -> None:
    """Basic non-empty and delimiter-balance validation for JS/TS editable files."""
    if not text.strip():
        raise ValueError(f"{name}: file must not be empty")
    stack: list[str] = []
    pairs = {")": "(", "]": "[", "}": "{"}
    openers = set(pairs.values())
    i = 0
    n = len(text)
    state = "code"  # code | sq | dq | tpl | line_comment | block_comment
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if state == "line_comment":
            if ch == "\n":
                state = "code"
            i += 1
            continue
        if state == "block_comment":
            if ch == "*" and nxt == "/":
                state = "code"
                i += 2
            else:
                i += 1
            continue
        if state == "sq":
            if ch == "\\":
                i += 2
            elif ch == "'":
                state = "code"
                i += 1
            else:
                i += 1
            continue
        if state == "dq":
            if ch == "\\":
                i += 2
            elif ch == '"':
                state = "code"
                i += 1
            else:
                i += 1
            continue
        if state == "tpl":
            if ch == "\\":
                i += 2
            elif ch == "`":
                state = "code"
                i += 1
            else:
                i += 1
            continue

        # In code state
        if ch == "/" and nxt == "/":
            state = "line_comment"
            i += 2
            continue
        if ch == "/" and nxt == "*":
            state = "block_comment"
            i += 2
            continue
        if ch == "'":
            state = "sq"
            i += 1
            continue
        if ch == '"':
            state = "dq"
            i += 1
            continue
        if ch == "`":
            state = "tpl"
            i += 1
            continue
        if ch in openers:
            stack.append(ch)
        elif ch in pairs:
            if not stack or stack[-1] != pairs[ch]:
                raise ValueError(f"{name}: unbalanced delimiter {ch!r}")
            stack.pop()
        i += 1

    if state in ("sq", "dq", "tpl", "block_comment"):
        raise ValueError(f"{name}: unterminated string or comment ({state})")
    if stack:
        raise ValueError(f"{name}: unclosed delimiter {stack[-1]!r}")


def stage_workspace(
    dest_dir: str | Path,
    *,
    instructions: str,
    game_rules: Mapping[str, str],
    engine_files: Mapping[str, str],
    team_files: Mapping[str, str],
    config_files: Mapping[str, str],
    notes: str = "",
    manifest_dir: str | Path | None = None,
) -> dict[str, Any]:
    """Stage a canonical workspace tree and emit sealed ``manifest.json`` SHA-256 hashes.

    ``game_rules``, ``engine_files``, ``team_files``, and ``config_files`` map relative paths
    (under their respective section directories, or already prefixed with e.g. ``team/``) to text.
    """
    base = Path(dest_dir)
    if base.exists() and any(base.iterdir()):
        raise FileExistsError(f"Refusing to stage into non-empty workspace directory: {base}")
    base.mkdir(parents=True, exist_ok=True)
    for subdir in ("game_rules", "engine", "team", "configs"):
        (base / subdir).mkdir(parents=True, exist_ok=True)

    def _prefix(section: str, rel: str) -> str:
        clean = rel.lstrip("/")
        return clean if clean.startswith(section + "/") else f"{section}/{clean}"

    readonly_paths: list[str] = []
    editable_paths: list[str] = []

    def _write_entry(rel: str, text: str, *, editable: bool) -> None:
        target = safe_relpath(base, rel)
        _write_text_atomic(target, text)
        if editable:
            editable_paths.append(rel)
        else:
            readonly_paths.append(rel)

    _write_entry("instructions.md", instructions, editable=False)
    for rel, text in sorted(game_rules.items()):
        _write_entry(_prefix("game_rules", rel), text, editable=False)
    for rel, text in sorted(engine_files.items()):
        _write_entry(_prefix("engine", rel), text, editable=False)
    for rel, text in sorted(team_files.items()):
        _write_entry(_prefix("team", rel), text, editable=True)
    for rel, text in sorted(config_files.items()):
        _write_entry(_prefix("configs", rel), text, editable=True)
    _write_text_atomic(safe_relpath(base, "NOTES.md"), notes)

    files_hashes = {
        p.relative_to(base).as_posix(): sha256_file(p)
        for p in sorted(base.rglob("*"))
        if p.is_file() and p.name != MANIFEST_NAME
    }
    manifest: dict[str, Any] = {
        "schema": 1,
        "files": files_hashes,
        "editable": sorted(editable_paths),
        "readonly": sorted(readonly_paths),
        "notes": "NOTES.md",
    }
    manifest["sha256"] = digest(manifest)

    manifest_target = (Path(manifest_dir) / MANIFEST_NAME) if manifest_dir is not None else (base / MANIFEST_NAME)
    _write_text_atomic(manifest_target, json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    return manifest


def load_manifest(path: str | Path) -> dict[str, Any]:
    """Load and verify the self-digest of a ``manifest.json`` file."""
    p = Path(path)
    if p.is_symlink() or not p.is_file():
        raise ValueError(f"Missing or symlinked workspace manifest: {p}")
    data = json.loads(p.read_text(encoding="utf-8"))
    body = {k: v for k, v in data.items() if k != "sha256"}
    if digest(body) != data.get("sha256"):
        raise ValueError("Workspace manifest integrity check failed")
    return data


def validate_payload(
    files: Mapping[str, str],
    manifest: Mapping[str, Any],
    max_bytes: int = DEFAULT_MAX_PAYLOAD_BYTES,
) -> dict[str, str]:
    """Validate an editable payload against ``manifest`` without touching disk.

    Enforces exact editable whitelist match, size limit, Python AST syntax for ``.py``,
    non-empty balanced delimiters for ``.js``/``.ts``, and finite JSON for ``.json``.
    Returns ``{path: sha256}``.
    """
    editable = list(manifest.get("editable", []))
    if not isinstance(files, Mapping) or set(files.keys()) != set(editable):
        raise ValueError(f"Exact editable whitelist required: {', '.join(sorted(editable))}")

    total_bytes = 0
    hashes: dict[str, str] = {}
    for name in sorted(editable):
        text = files[name]
        if not isinstance(text, str):
            raise ValueError(f"Editable file {name!r} must have string text content")
        raw = text.encode("utf-8")
        total_bytes += len(raw)
        if total_bytes > max_bytes:
            raise ValueError(f"Editable payload exceeds limit of {max_bytes} bytes")

        suffix = PurePosixPath(name).suffix.lower()
        if suffix == ".py":
            try:
                ast.parse(text, filename=name)
            except SyntaxError as exc:
                raise ValueError(f"{name}: line {exc.lineno}: {exc.msg}") from None
        elif suffix in JS_TS_SUFFIXES:
            _check_js_ts_balanced(name, text)
        elif suffix == ".json":
            try:
                parsed = json.loads(text)
                json.dumps(parsed, allow_nan=False)
            except (ValueError, TypeError) as exc:
                raise ValueError(f"{name}: invalid or non-finite JSON: {exc}") from None
        hashes[name] = hashlib.sha256(raw).hexdigest()

    return hashes


def verify_readonly_files(workspace_dir: str | Path, manifest: Mapping[str, Any]) -> None:
    """Re-hash every read-only file in ``workspace_dir`` against ``manifest``."""
    base = Path(workspace_dir)
    expected_files: Mapping[str, str] = manifest["files"]
    readonly = manifest.get("readonly")
    if readonly is None:
        editable_set = set(manifest.get("editable", []))
        notes_name = manifest.get("notes", "NOTES.md")
        readonly = [name for name in expected_files if name not in editable_set and name != notes_name]

    for rel in sorted(readonly):
        target = safe_relpath(base, rel)
        if not target.is_file():
            raise ValueError(f"Read-only file missing from host workspace: {rel}")
        actual = sha256_file(target)
        if actual != expected_files[rel]:
            raise ValueError(f"Read-only file tampered in host workspace: {rel}")


def sync_to_host(
    session_dir: str | Path,
    payload: Mapping[str, str],
    manifest: Mapping[str, Any],
    *,
    max_bytes: int = DEFAULT_MAX_PAYLOAD_BYTES,
) -> dict[str, str]:
    """Validate ``payload``, verify all read-only files against sealed ``manifest``, then write editable files atomically."""
    base = Path(session_dir)
    hashes = validate_payload(payload, manifest, max_bytes=max_bytes)
    verify_readonly_files(base, manifest)
    for rel in sorted(payload.keys()):
        target = safe_relpath(base, rel)
        _write_text_atomic(target, payload[rel])
    return hashes
