"""Bridge to the local `code-review-graph` CLI.

Prefers the project virtualenv (``.venv``) so tree-sitter probes work under
CRG's isolated ``python -I`` loader. Falls back to PATH / ``python -m``.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

TOOL_DIR = Path(__file__).resolve().parent

# Large monorepos (e.g. Servo) can take a long time on first build.
BUILD_TIMEOUT_SEC = int(os.environ.get("CRG_BUILD_TIMEOUT", "3600"))
QUERY_TIMEOUT_SEC = int(os.environ.get("CRG_QUERY_TIMEOUT", "120"))

_QUERY_PATTERNS = frozenset(
    {
        "callers_of",
        "callees_of",
        "imports_of",
        "importers_of",
        "children_of",
        "tests_for",
        "inheritors_of",
        "file_summary",
    }
)

_job_lock = threading.Lock()
_job: dict[str, Any] = {
    "running": False,
    "op": None,
    "started_at": None,
    "finished_at": None,
    "ok": None,
    "error": None,
    "message": None,
}

def _venv_bin() -> Path:
    if os.name == "nt":
        return TOOL_DIR / ".venv" / "Scripts"
    return TOOL_DIR / ".venv" / "bin"


def resolve_crg_cmd() -> list[str] | None:
    """Return argv prefix to invoke code-review-graph, or None if missing."""
    vbin = _venv_bin()
    for name in ("code-review-graph.exe", "code-review-graph"):
        cand = vbin / name
        if cand.is_file():
            return [str(cand)]
    which = shutil.which("code-review-graph")
    if which:
        return [which]
    # Last resort: same interpreter (may fail tree-sitter probes on Windows user-site)
    try:
        import code_review_graph  # noqa: F401

        return [sys.executable, "-m", "code_review_graph"]
    except ImportError:
        return None


def crg_available() -> bool:
    return resolve_crg_cmd() is not None


def _run(
    args: list[str],
    *,
    timeout: int,
    repo: Path,
) -> tuple[int, str, str]:
    cmd = resolve_crg_cmd()
    if not cmd:
        raise FileNotFoundError(
            "code-review-graph not found. Create .venv and pip install "
            "code-review-graph tree-sitter-language-pack"
        )
    full = cmd + args + ["--repo", str(repo)]
    env = os.environ.copy()
    # Prefer venv Scripts on PATH for any nested tools
    vbin = _venv_bin()
    if vbin.is_dir():
        env["PATH"] = str(vbin) + os.pathsep + env.get("PATH", "")
    completed = subprocess.run(
        full,
        cwd=str(repo),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        env=env,
        check=False,
    )
    return completed.returncode, completed.stdout or "", completed.stderr or ""


def _parse_json_payload(stdout: str) -> Any:
    text = (stdout or "").strip()
    if not text:
        return None
    # Status/query often print a single JSON object; tolerate leading log noise
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    # Find last JSON object/array in output
    for opener, closer in (("{", "}"), ("[", "]")):
        start = text.find(opener)
        end = text.rfind(closer)
        if start >= 0 and end > start:
            try:
                return json.loads(text[start : end + 1])
            except json.JSONDecodeError:
                continue
    return None


def status(repo: Path) -> dict[str, Any]:
    if not crg_available():
        return {
            "ready": False,
            "installed": False,
            "error": "code-review-graph CLI not installed",
            "hint": "python -m venv .venv && .venv/Scripts/pip install code-review-graph tree-sitter-language-pack",
        }
    code, out, err = _run(["status", "--json", "-q"], timeout=QUERY_TIMEOUT_SEC, repo=repo)
    data = _parse_json_payload(out)
    if not isinstance(data, dict):
        return {
            "ready": False,
            "installed": True,
            "error": (err or out or "failed to parse status").strip()[:800],
            "exit_code": code,
        }
    nodes = int(data.get("nodes") or 0)
    with _job_lock:
        job = dict(_job)
    return {
        "ready": nodes > 0,
        "installed": True,
        "repo": str(repo),
        "nodes": nodes,
        "edges": int(data.get("edges") or 0),
        "files": int(data.get("files") or 0),
        "languages": data.get("languages") or [],
        "last_updated": data.get("last_updated"),
        "built_on_branch": data.get("built_on_branch"),
        "built_at_commit": data.get("built_at_commit"),
        "exit_code": code,
        "stderr": (err or "").strip()[:400] if code != 0 else "",
        "job": job,
    }


def build(repo: Path, *, skip_flows: bool = True) -> dict[str, Any]:
    args = ["build", "-q"]
    if skip_flows:
        args.append("--skip-flows")
    code, out, err = _run(args, timeout=BUILD_TIMEOUT_SEC, repo=repo)
    st = status(repo)
    st["build"] = {
        "ok": code == 0,
        "exit_code": code,
        "stdout": (out or "").strip()[:500],
        "stderr": (err or "").strip()[:800],
        "skip_flows": skip_flows,
    }
    return st


def update(repo: Path, *, skip_flows: bool = True) -> dict[str, Any]:
    before = status(repo)
    args = ["update", "-q"]
    if skip_flows:
        args.append("--skip-flows")
    code, out, err = _run(args, timeout=BUILD_TIMEOUT_SEC, repo=repo)
    st = status(repo)
    same = (
        before.get("nodes") == st.get("nodes")
        and before.get("edges") == st.get("edges")
        and before.get("files") == st.get("files")
    )
    st["up_to_date"] = bool(code == 0 and same)
    st["update"] = {
        "ok": code == 0,
        "exit_code": code,
        "stdout": (out or "").strip()[:500],
        "stderr": (err or "").strip()[:800],
        "up_to_date": st["up_to_date"],
    }
    return st


def job_snapshot() -> dict[str, Any]:
    with _job_lock:
        return dict(_job)


def start_job(repo: Path, op: str, *, skip_flows: bool = True) -> dict[str, Any]:
    """Start build/update in a background thread; returns immediately."""
    if op not in ("build", "update"):
        return {"ok": False, "error": f"unsupported op: {op}"}
    if not crg_available():
        return {
            "ok": False,
            "error": "code-review-graph CLI not installed",
            "hint": "python -m venv .venv && .venv/Scripts/pip install -r requirements-crg.txt",
        }

    with _job_lock:
        if _job["running"]:
            return {
                "ok": True,
                "started": False,
                "message": f"Already running {_job.get('op')}",
                "job": dict(_job),
            }
        _job.update(
            {
                "running": True,
                "op": op,
                "started_at": time.time(),
                "finished_at": None,
                "ok": None,
                "error": None,
                "message": f"{op} started — large repos can take many minutes",
            }
        )

    def worker() -> None:
        try:
            if op == "build":
                result = build(repo, skip_flows=skip_flows)
                detail = result.get("build") or {}
            else:
                result = update(repo, skip_flows=skip_flows)
                detail = result.get("update") or {}
            ok = bool(detail.get("ok"))
            if ok and result.get("up_to_date"):
                msg = (
                    f"Already up to date · {result.get('nodes', 0)} nodes · "
                    f"{result.get('edges', 0)} edges · {result.get('files', 0)} files"
                )
            elif ok:
                msg = (
                    f"{op} done · {result.get('nodes', 0)} nodes · "
                    f"{result.get('edges', 0)} edges · {result.get('files', 0)} files"
                )
            else:
                msg = detail.get("stderr") or result.get("error") or f"{op} finished with errors"
            with _job_lock:
                _job.update(
                    {
                        "running": False,
                        "finished_at": time.time(),
                        "ok": ok,
                        "error": None if ok else msg,
                        "message": msg,
                    }
                )
        except Exception as exc:  # noqa: BLE001
            with _job_lock:
                _job.update(
                    {
                        "running": False,
                        "finished_at": time.time(),
                        "ok": False,
                        "error": str(exc),
                        "message": str(exc),
                    }
                )

    threading.Thread(target=worker, name=f"crg-{op}", daemon=True).start()
    with _job_lock:
        return {"ok": True, "started": True, "job": dict(_job)}


def query(repo: Path, pattern: str, target: str) -> dict[str, Any]:
    if pattern not in _QUERY_PATTERNS:
        return {"ok": False, "error": f"unsupported pattern: {pattern}", "patterns": sorted(_QUERY_PATTERNS)}
    if not (target or "").strip():
        return {"ok": False, "error": "target required"}
    code, out, err = _run(
        ["query", pattern, target.strip()],
        timeout=QUERY_TIMEOUT_SEC,
        repo=repo,
    )
    data = _parse_json_payload(out)
    if isinstance(data, dict):
        data["ok"] = data.get("status", "ok") == "ok" and code == 0
        data["exit_code"] = code
        if err and code != 0:
            data["stderr"] = err.strip()[:400]
        return data
    return {
        "ok": False,
        "exit_code": code,
        "error": "unparseable query output",
        "stdout": (out or "")[:600],
        "stderr": (err or "")[:400],
    }


def impact(repo: Path, rel_path: str, *, depth: int = 2, max_results: int = 80) -> dict[str, Any]:
    rel = (rel_path or "").replace("\\", "/").lstrip("/")
    if not rel:
        return {"ok": False, "error": "path required"}
    code, out, err = _run(
        [
            "impact",
            "--files",
            rel,
            "--depth",
            str(max(1, min(depth, 5))),
            "--max-results",
            str(max(10, min(max_results, 200))),
        ],
        timeout=QUERY_TIMEOUT_SEC,
        repo=repo,
    )
    data = _parse_json_payload(out)
    if isinstance(data, dict):
        data["ok"] = data.get("status", "ok") == "ok" and code == 0
        data["exit_code"] = code
        if err and code != 0:
            data["stderr"] = err.strip()[:400]
        return data
    return {
        "ok": False,
        "exit_code": code,
        "error": "unparseable impact output",
        "stdout": (out or "")[:600],
        "stderr": (err or "")[:400],
    }


def compact_context_for_ai(repo: Path, rel_path: str, *, max_chars: int = 3500) -> str:
    """Build a short structural blurb for the AI tab."""
    parts: list[str] = []
    st = status(repo)
    if not st.get("ready"):
        return ""
    rel = (rel_path or "").replace("\\", "/").lstrip("/")
    if not rel:
        return f"[CRG] Graph ready: {st.get('nodes')} nodes, {st.get('edges')} edges."

    summ = query(repo, "file_summary", rel)
    if summ.get("ok") and summ.get("results"):
        names = []
        for r in summ["results"][:24]:
            if isinstance(r, dict):
                n = r.get("name") or r.get("qualified_name") or r.get("id")
                k = r.get("kind") or ""
                if n:
                    names.append(f"{k}:{n}" if k else str(n))
            elif isinstance(r, str):
                names.append(r)
        if names:
            parts.append(f"[CRG file_summary {rel}] " + ", ".join(names))

    imp = impact(repo, rel, depth=2, max_results=40)
    if imp.get("ok"):
        summary = (imp.get("summary") or "").strip()
        if summary:
            parts.append("[CRG impact]\n" + summary)
        files = imp.get("impacted_files") or []
        if files:
            fl = [f if isinstance(f, str) else str(f.get("path") or f) for f in files[:20]]
            parts.append("[CRG impacted files] " + ", ".join(fl))

    text = "\n\n".join(parts).strip()
    if len(text) > max_chars:
        text = text[: max_chars - 20] + "\n…[truncated]"
    return text


def one_hop_file_edges(repo: Path, rel_path: str) -> dict[str, Any]:
    """Return import/call related file paths for Relations overlay."""
    rel = (rel_path or "").replace("\\", "/").lstrip("/")
    if not rel:
        return {"ok": False, "error": "path required", "files": [], "edges": []}

    related: set[str] = set()
    edges: list[dict[str, str]] = []

    for pattern, direction in (
        ("imports_of", "out"),
        ("importers_of", "in"),
    ):
        res = query(repo, pattern, rel)
        if not res.get("ok"):
            continue
        for item in res.get("results") or []:
            path = None
            if isinstance(item, dict):
                path = item.get("relative_path") or item.get("file") or item.get("path")
            elif isinstance(item, str) and ("/" in item or "\\" in item):
                path = item
            if not path:
                continue
            path = str(path).replace("\\", "/")
            related.add(path)
            if direction == "out":
                edges.append({"from": rel, "to": path, "kind": pattern})
            else:
                edges.append({"from": path, "to": rel, "kind": pattern})

    # Also scrape impact file list
    imp = impact(repo, rel, depth=1, max_results=40)
    for f in imp.get("impacted_files") or []:
        path = f if isinstance(f, str) else (f.get("path") if isinstance(f, dict) else None)
        if path:
            related.add(str(path).replace("\\", "/"))

    related.discard(rel)
    return {"ok": True, "path": rel, "files": sorted(related), "edges": edges}
