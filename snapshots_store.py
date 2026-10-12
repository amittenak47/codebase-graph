"""Named filesystem + CRG snapshots for compare (restore deferred)."""

from __future__ import annotations

import json
import re
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import workspace as workspace_mod

TOOL_DIR = Path(__file__).resolve().parent


def _data_path() -> Path:
    return workspace_mod.get().data_path


def _snapshots_dir() -> Path:
    return workspace_mod.get().snapshots_dir


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _new_id() -> str:
    return uuid.uuid4().hex[:10]


_SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _snapshot_dir(sid: str) -> Path | None:
    """Resolve a snapshot id to its folder; None for anything that is not a single safe segment."""
    if not isinstance(sid, str) or not _SAFE_ID.match(sid):
        return None
    base = _snapshots_dir().resolve()
    dest = (base / sid).resolve()
    if dest.parent != base:
        return None
    return dest


def _ensure_dir() -> Path:
    dest = _snapshots_dir()
    dest.mkdir(parents=True, exist_ok=True)
    return dest


def _crg_dir_for_root(root: Path) -> Path:
    return root / ".code-review-graph"


def list_snapshots() -> dict[str, Any]:
    root = _ensure_dir()
    items = []
    for d in sorted(root.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        if not d.is_dir():
            continue
        man = d / "manifest.json"
        if not man.is_file():
            continue
        try:
            meta = json.loads(man.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        items.append(meta)
    return {"ok": True, "snapshots": items}


def create_snapshot(name: str, *, root: Path, crg_status: dict[str, Any] | None = None) -> dict[str, Any]:
    data_path = _data_path()
    if not data_path.is_file():
        return {"ok": False, "error": "data.json missing — generate the graph first"}
    sid = _new_id()
    dest = _ensure_dir() / sid
    dest.mkdir(parents=True, exist_ok=False)
    fs_dest = dest / "filesystem.json"
    shutil.copy2(data_path, fs_dest)

    crg_src = _crg_dir_for_root(root)
    crg_copied = False
    if crg_src.is_dir():
        try:
            shutil.copytree(crg_src, dest / "code-review-graph", dirs_exist_ok=True)
            crg_copied = True
        except OSError as exc:
            # Large indexes may fail; still keep FS snapshot
            crg_copied = False
            crg_error = str(exc)
        else:
            crg_error = None
    else:
        crg_error = "no .code-review-graph at root"

    try:
        fs_data = json.loads(fs_dest.read_text(encoding="utf-8"))
        nodes = len(fs_data.get("nodes") or [])
        edges = len(fs_data.get("edges") or [])
    except (OSError, json.JSONDecodeError):
        nodes = 0
        edges = 0

    st = crg_status or {}
    manifest = {
        "id": sid,
        "name": (name or sid).strip()[:120],
        "created_at": _utc_now(),
        "filesystem": {"nodes": nodes, "edges": edges, "file": "filesystem.json"},
        "crg": {
            "copied": crg_copied,
            "built_at_commit": st.get("built_at_commit") or st.get("commit"),
            "node_count": st.get("node_count") or st.get("nodes"),
            "edge_count": st.get("edge_count") or st.get("edges"),
            "error": crg_error,
        },
        "root": str(root),
    }
    (dest / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return {"ok": True, "snapshot": manifest}


def _load_fs(sid: str) -> dict[str, Any] | None:
    folder = _snapshot_dir(sid)
    if folder is None:
        return None
    path = folder / "filesystem.json"
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def _path_set(data: dict[str, Any]) -> dict[str, int]:
    """Map relative path -> loc or size if present."""
    out: dict[str, int] = {}
    for n in data.get("nodes") or []:
        if not isinstance(n, dict):
            continue
        if n.get("kind") not in (None, "file") and n.get("type") not in (None, "file"):
            # tolerate either schema
            if n.get("kind") == "dir" or n.get("type") == "dir":
                continue
        path = n.get("path") or n.get("id") or n.get("name")
        if not path or not isinstance(path, str):
            continue
        if path.endswith("/") or n.get("kind") == "dir":
            continue
        loc = n.get("loc") or n.get("lines") or n.get("size") or 0
        try:
            loc = int(loc)
        except (TypeError, ValueError):
            loc = 0
        out[path.replace("\\", "/")] = loc
    # Fallback: walk tree
    if not out and isinstance(data.get("tree"), dict):

        def walk(node: dict[str, Any], prefix: str) -> None:
            kind = node.get("kind")
            name = str(node.get("name") or "")
            if kind == "file":
                p = f"{prefix}/{name}".strip("/") if prefix else name
                out[p.replace("\\", "/")] = int(node.get("loc") or node.get("lines") or 0)
                return
            if kind == "dir":
                base = f"{prefix}/{name}".strip("/") if prefix and name else (prefix or name)
                for ch in node.get("children") or []:
                    cname = str(ch.get("name") or "")
                    child = f"{base}/{cname}".strip("/") if base else cname
                    if ch.get("kind") == "file":
                        out[child.replace("\\", "/")] = int(ch.get("loc") or ch.get("lines") or 0)
                    elif ch.get("kind") == "dir":
                        walk(ch, child if base else cname)

        tree = data["tree"]
        for ch in tree.get("children") or []:
            walk(ch, "")
    return out


def compare(a: str, b: str) -> dict[str, Any]:
    fa = _load_fs(a)
    fb = _load_fs(b)
    if fa is None or fb is None:
        return {"ok": False, "error": "snapshot not found"}
    pa = _path_set(fa)
    pb = _path_set(fb)
    sa, sb = set(pa), set(pb)
    added = sorted(sb - sa)
    removed = sorted(sa - sb)
    changed = sorted(p for p in (sa & sb) if pa.get(p) != pb.get(p))
    man_a = _snapshot_dir(a) / "manifest.json"
    man_b = _snapshot_dir(b) / "manifest.json"
    ma = json.loads(man_a.read_text(encoding="utf-8")) if man_a.is_file() else {}
    mb = json.loads(man_b.read_text(encoding="utf-8")) if man_b.is_file() else {}
    return {
        "ok": True,
        "a": ma,
        "b": mb,
        "fs": {
            "added": added,
            "removed": removed,
            "changed": changed,
            "added_count": len(added),
            "removed_count": len(removed),
            "changed_count": len(changed),
        },
        "crg": {
            "a": ma.get("crg"),
            "b": mb.get("crg"),
        },
    }


def delete_snapshot(sid: str) -> dict[str, Any]:
    dest = _snapshot_dir(sid)
    if dest is None or not dest.is_dir():
        return {"ok": False, "error": "not found"}
    shutil.rmtree(dest, ignore_errors=True)
    return {"ok": True, "id": sid}
