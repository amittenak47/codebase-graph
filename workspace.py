"""Per-scanned-repo stores under workspaces/<slug>/.

One tool install can index many repos without clobbering data.json / notes.db.
Set CODEBASE_GRAPH_HOME to redirect the store (tests).
"""

from __future__ import annotations

import json
import os
import shutil
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_LOCK = threading.Lock()
_CACHED: Workspace | None = None
_CACHED_MTIME: float | None = None

LEGACY_FILES = (
    "data.json",
    "notes.json",
    "notes.db",
    "notes.db-wal",
    "notes.db-shm",
    "chats.json",
    "chats.json.bak",
)
LEGACY_DIRS = ("graphs", "snapshots")


@dataclass(frozen=True)
class Workspace:
    root: Path
    slug: str
    dir: Path
    data_path: Path
    notes_path: Path
    notes_db_path: Path
    chats_path: Path
    graphs_dir: Path
    snapshots_dir: Path


def tool_dir() -> Path:
    return Path(__file__).resolve().parent


def home_dir() -> Path:
    env = (os.environ.get("CODEBASE_GRAPH_HOME") or "").strip()
    if env:
        return Path(env).expanduser().resolve()
    return tool_dir()


def workspaces_dir() -> Path:
    return home_dir() / "workspaces"


def current_path() -> Path:
    return workspaces_dir() / "current.json"


def slug_for(root: str | Path) -> str:
    """Encode an absolute path the way Cursor names ~/.cursor/projects/<slug>."""
    raw = str(Path(root).expanduser().resolve()).replace("\\", "/")
    while "//" in raw:
        raw = raw.replace("//", "/")
    if len(raw) >= 2 and raw[1] == ":":
        raw = raw[0].lower() + raw[2:]
    raw = raw.lstrip("/")
    return raw.replace("/", "-")


def paths_for(root: str | Path) -> Workspace:
    resolved = Path(root).expanduser().resolve()
    slug = slug_for(resolved)
    dest = workspaces_dir() / slug
    return Workspace(
        root=resolved,
        slug=slug,
        dir=dest,
        data_path=dest / "data.json",
        notes_path=dest / "notes.json",
        notes_db_path=dest / "notes.db",
        chats_path=dest / "chats.json",
        graphs_dir=dest / "graphs",
        snapshots_dir=dest / "snapshots",
    )


def reset_for_tests() -> None:
    global _CACHED, _CACHED_MTIME
    with _LOCK:
        _CACHED = None
        _CACHED_MTIME = None


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _read_current() -> dict[str, Any] | None:
    path = current_path()
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict):
        return None
    return data


def _current_mtime() -> float | None:
    path = current_path()
    try:
        return path.stat().st_mtime
    except OSError:
        return None


def _legacy_sources(home: Path) -> list[Path]:
    out: list[Path] = []
    for name in LEGACY_FILES:
        p = home / name
        if p.exists():
            out.append(p)
    for name in LEGACY_DIRS:
        p = home / name
        if p.is_dir():
            out.append(p)
    return out


def _move_legacy_item(src: Path, dest: Path) -> str | None:
    if dest.exists():
        try:
            if src.is_dir():
                shutil.rmtree(src)
            else:
                src.unlink()
        except OSError as exc:
            return str(exc)
        return None
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        shutil.move(str(src), str(dest))
    except OSError as exc:
        return str(exc)
    return None


def migrate_legacy() -> dict[str, Any]:
    """Move tool-root data.json / notes.db / graphs / snapshots into workspaces/<slug>/."""
    home = home_dir()
    leftovers = _legacy_sources(home)
    if not leftovers:
        return {"ok": True, "moved": False}

    root: Path | None = None
    data_file = home / "data.json"
    if data_file.is_file():
        try:
            payload = json.loads(data_file.read_text(encoding="utf-8"))
            rp = payload.get("root_path")
            if rp:
                cand = Path(rp).expanduser().resolve()
                if cand.is_dir():
                    root = cand
        except (OSError, json.JSONDecodeError, RuntimeError):
            root = None
    if root is None:
        cur = _read_current()
        rp = (cur or {}).get("root_path")
        if rp:
            cand = Path(str(rp)).expanduser().resolve()
            if cand.is_dir():
                root = cand
    if root is None:
        root = home

    ws = paths_for(root)
    ws.dir.mkdir(parents=True, exist_ok=True)
    errors: list[str] = []
    moved: list[str] = []
    for src in leftovers:
        dest = ws.dir / src.name
        err = _move_legacy_item(src, dest)
        if err:
            errors.append(f"{src.name}: {err}")
        elif dest.exists() and not src.exists():
            moved.append(src.name)

    activate(root)
    return {
        "ok": len(errors) == 0,
        "moved": bool(moved),
        "slug": ws.slug,
        "root_path": str(root),
        "items": moved,
        "errors": errors,
    }


def activate(root: str | Path) -> Workspace:
    global _CACHED, _CACHED_MTIME
    resolved = Path(root).expanduser().resolve()
    if not resolved.is_dir():
        raise ValueError(f"not a directory: {resolved}")
    ws = paths_for(resolved)
    ws.dir.mkdir(parents=True, exist_ok=True)
    current_path().parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "root_path": str(resolved),
        "slug": ws.slug,
        "activated_at": _utc_now(),
    }
    current_path().write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    with _LOCK:
        _CACHED = ws
        _CACHED_MTIME = _current_mtime()
    return ws


def _workspace_from_data_file(data_file: Path) -> Workspace | None:
    try:
        payload = json.loads(data_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    rp = payload.get("root_path")
    if not rp:
        return None
    cand = Path(str(rp)).expanduser().resolve()
    if not cand.is_dir():
        return None
    return paths_for(cand)


def _fallback_workspace() -> Workspace:
    cur = _read_current()
    if cur:
        rp = cur.get("root_path")
        if rp:
            cand = Path(str(rp)).expanduser().resolve()
            if cand.is_dir():
                return paths_for(cand)
        slug = str(cur.get("slug") or "").strip()
        if slug:
            data_file = workspaces_dir() / slug / "data.json"
            ws = _workspace_from_data_file(data_file) if data_file.is_file() else None
            if ws:
                return ws

    wdir = workspaces_dir()
    if wdir.is_dir():
        newest: tuple[float, Workspace] | None = None
        for child in wdir.iterdir():
            data_file = child / "data.json"
            if not data_file.is_file():
                continue
            ws = _workspace_from_data_file(data_file)
            if not ws:
                continue
            mtime = data_file.stat().st_mtime
            if newest is None or mtime > newest[0]:
                newest = (mtime, ws)
        if newest:
            return newest[1]

    return paths_for(home_dir())


def get() -> Workspace:
    global _CACHED, _CACHED_MTIME
    migrate_legacy()
    mtime = _current_mtime()
    with _LOCK:
        if _CACHED is not None and _CACHED_MTIME == mtime:
            return _CACHED
    ws = _fallback_workspace()
    with _LOCK:
        _CACHED = ws
        _CACHED_MTIME = mtime
    return ws


def _read_data_meta(data_file: Path) -> dict[str, Any]:
    if not data_file.is_file():
        return {}
    try:
        payload = json.loads(data_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(payload, dict):
        return {}
    return {
        "root_path": payload.get("root_path"),
        "root_name": payload.get("root_name"),
        "generated_at": payload.get("generated_at"),
        "stats": payload.get("stats"),
    }


def summary(ws: Workspace | None = None) -> dict[str, Any]:
    w = ws or get()
    meta = _read_data_meta(w.data_path)
    return {
        "root_path": str(w.root),
        "slug": w.slug,
        "root_name": meta.get("root_name") or w.root.name,
        "generated_at": meta.get("generated_at"),
        "stats": meta.get("stats"),
        "dir": str(w.dir),
        "has_graph": w.data_path.is_file(),
    }


def list_known() -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    wdir = workspaces_dir()
    current = get()
    if not wdir.is_dir():
        return items
    for child in sorted(wdir.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        if not child.is_dir():
            continue
        meta = _read_data_meta(child / "data.json")
        root_path = meta.get("root_path")
        slug = child.name
        root_name = meta.get("root_name")
        if not root_name:
            if root_path:
                root_name = Path(str(root_path)).name
            else:
                root_name = slug
        items.append(
            {
                "slug": slug,
                "root_path": root_path,
                "root_name": root_name,
                "generated_at": meta.get("generated_at"),
                "stats": meta.get("stats"),
                "current": slug == current.slug,
                "has_graph": (child / "data.json").is_file(),
            }
        )
    return items


def write_graph(root: str | Path, payload: dict[str, Any]) -> Workspace:
    ws = activate(root)
    text = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    ws.data_path.write_text(text, encoding="utf-8")
    return ws


def open_root(root: str | Path, *, regenerate: bool = False) -> dict[str, Any]:
    """Activate a scanned repo. Index the tree when missing or regenerate=True."""
    resolved = Path(root).expanduser().resolve()
    if not resolved.is_dir():
        return {"ok": False, "error": f"not a directory: {resolved}"}
    ws = paths_for(resolved)
    generated = False
    if regenerate or not ws.data_path.is_file():
        import generate as generate_mod

        payload = generate_mod.build_payload(resolved, generate_mod.DEFAULT_EXCLUDE_PREFIXES)
        write_graph(resolved, payload)
        generated = True
    else:
        activate(resolved)
    out = summary(get())
    return {"ok": True, "generated": generated, **out}
