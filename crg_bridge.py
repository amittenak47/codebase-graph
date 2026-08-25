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

# Large monorepos can take a long time on first build.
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


def _venv_python() -> Path | None:
    name = "python.exe" if os.name == "nt" else "python"
    cand = _venv_bin() / name
    return cand if cand.is_file() else None


def resolve_crg_cmd() -> list[str] | None:
    """Return argv prefix to invoke code-review-graph, or None if missing.

    Prefer ``<venv>/python -m code_review_graph``. On Windows the venv
    ``code-review-graph.exe`` trampoline often exits 1 with empty
    stdout/stderr (Settings: ``INDEX Not ready — failed to parse status``).
    """
    vpy = _venv_python()
    if vpy is not None:
        return [str(vpy), "-m", "code_review_graph"]
    try:
        import code_review_graph  # noqa: F401

        return [sys.executable, "-m", "code_review_graph"]
    except ImportError:
        pass
    which = shutil.which("code-review-graph")
    if which:
        return [which]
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


def embed(repo: Path, *, provider: str = "local", model: str | None = None) -> dict[str, Any]:
    """Compute vector embeddings for semantic search (`code-review-graph embed`)."""
    args = ["embed", "--provider", provider or "local"]
    if model:
        args.extend(["--model", model])
    code, out, err = _run(args, timeout=BUILD_TIMEOUT_SEC, repo=repo)
    st = status(repo)
    st["embed"] = {
        "ok": code == 0,
        "exit_code": code,
        "stdout": (out or "").strip()[:500],
        "stderr": (err or "").strip()[:800],
        "provider": provider or "local",
        "model": model,
    }
    return st


def job_snapshot() -> dict[str, Any]:
    with _job_lock:
        return dict(_job)


def start_job(
    repo: Path,
    op: str,
    *,
    skip_flows: bool = True,
    provider: str = "local",
    model: str | None = None,
) -> dict[str, Any]:
    """Start build/update/embed in a background thread; returns immediately."""
    if op not in ("build", "update", "embed"):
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
            elif op == "update":
                result = update(repo, skip_flows=skip_flows)
                detail = result.get("update") or {}
            else:
                result = embed(repo, provider=provider, model=model)
                detail = result.get("embed") or {}
            ok = bool(detail.get("ok"))
            if ok and result.get("up_to_date"):
                msg = (
                    f"Already up to date · {result.get('nodes', 0)} nodes · "
                    f"{result.get('edges', 0)} edges · {result.get('files', 0)} files"
                )
            elif ok and op == "embed":
                msg = (
                    f"Embed done ({provider or 'local'}) · "
                    f"{result.get('nodes', 0)} nodes — search may use semantic mode"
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

    threading.Thread(target=worker, daemon=True).start()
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


def _rel_from_abs(repo: Path, path_str: str | None) -> str:
    if not path_str:
        return ""
    raw = str(path_str).replace("\\", "/")
    repo_s = str(repo.resolve()).replace("\\", "/")
    if raw.lower().startswith(repo_s.lower() + "/"):
        return raw[len(repo_s) + 1 :]
    # Already relative-ish
    if ":/" not in raw[:4] and not raw.startswith("/"):
        return raw.lstrip("/")
    return Path(path_str).name


def _normalize_node(repo: Path, item: dict[str, Any]) -> dict[str, Any]:
    kind = str(item.get("kind") or "Symbol")
    name = item.get("name") or item.get("qualified_name") or ""
    if isinstance(name, str) and ("/" in name or "\\" in name) and kind == "File":
        name = Path(name).name
    qn = item.get("qualified_name") or ""
    file_path = item.get("file_path") or item.get("file") or item.get("path") or ""
    rel = _rel_from_abs(repo, str(file_path) if file_path else None)
    try:
        start = int(item.get("line_start") or item.get("start_line") or 0)
    except (TypeError, ValueError):
        start = 0
    try:
        end = int(item.get("line_end") or item.get("end_line") or start)
    except (TypeError, ValueError):
        end = start
    return {
        "id": item.get("id") or qn or f"{rel}:{name}:{start}",
        "kind": kind,
        "name": str(name),
        "qualified_name": str(qn) if qn else str(name),
        "path": rel,
        "line_start": start,
        "line_end": max(start, end),
        "language": item.get("language") or "",
        "signature": item.get("signature") or "",
        "score": item.get("score"),
    }


def _candidate_paths(rel_path: str) -> list[str]:
    rel = (rel_path or "").replace("\\", "/").lstrip("/")
    if not rel:
        return []
    out = [rel]
    # components/foo/bar.rs may be indexed as components/foo/bar/bar.rs
    p = Path(rel)
    if p.suffix and p.stem:
        alt = str(p.parent / p.stem / p.name).replace("\\", "/")
        if alt != rel:
            out.append(alt)
    return out


def symbols_for_file(repo: Path, rel_path: str, *, max_symbols: int = 120) -> dict[str, Any]:
    """Return CRG symbols for a file (functions/classes), with line ranges."""
    tried: list[str] = []
    chosen = ""
    nodes: list[dict[str, Any]] = []
    omitted = 0
    for cand in _candidate_paths(rel_path):
        tried.append(cand)
        res = query(repo, "file_summary", cand)
        if not res.get("ok"):
            continue
        raw = [r for r in (res.get("results") or []) if isinstance(r, dict)]
        symbols = [_normalize_node(repo, r) for r in raw if str(r.get("kind") or "") not in ("", "File")]
        if symbols:
            chosen = cand
            omitted = int(res.get("results_omitted") or 0)
            nodes = symbols
            break
    # Cap for UI
    truncated = max(0, len(nodes) - max_symbols)
    nodes = nodes[:max_symbols]
    return {
        "ok": True,
        "path": (rel_path or "").replace("\\", "/").lstrip("/"),
        "resolved_path": chosen or (tried[0] if tried else ""),
        "tried": tried,
        "symbols": nodes,
        "omitted": omitted + truncated,
        "count": len(nodes),
    }


def _extract_comment_and_body(lines: list[str], start: int, end: int) -> tuple[str, str]:
    """1-based inclusive line range → preceding comment window + body text."""
    n = len(lines)
    if start < 1:
        start = 1
    if end < start:
        end = start
    start = min(start, n) if n else 1
    end = min(end, n) if n else 1

    # Walk up for comments / docstrings / attrs / blank separators
    comment_lines: list[str] = []
    i = start - 2  # 0-based index above start
    while i >= 0:
        raw = lines[i]
        stripped = raw.strip()
        if not stripped:
            if comment_lines:
                break
            i -= 1
            continue
        is_attr = stripped.startswith("#[") or stripped.startswith("#![")
        is_cmt = (
            stripped.startswith("//")
            or stripped.startswith("#")
            or stripped.startswith("*")
            or stripped.startswith("/*")
            or stripped.startswith("'''")
            or stripped.startswith('"""')
            or stripped.startswith("///")
            or stripped.startswith("//!")
        )
        # Keep rust/python attrs glued to the symbol so doc comments above them stay attached
        if is_attr or is_cmt or (comment_lines and stripped.endswith(('"""', "'''", "*/"))):
            comment_lines.append(raw.rstrip("\n"))
            i -= 1
            continue
        break
    comment_lines.reverse()
    # Bound comment window
    if len(comment_lines) > 40:
        comment_lines = comment_lines[-40:]

    body = [lines[j].rstrip("\n") for j in range(start - 1, end)]
    # Soft-cap huge bodies for Overview cards
    if len(body) > 160:
        body = body[:160] + [f"… [{end - start + 1 - 160} more lines]"]
    doc = "\n".join(comment_lines).strip()
    code = "\n".join(body)
    return doc, code


def blocks_for_file(repo: Path, rel_path: str, *, max_blocks: int = 80) -> dict[str, Any]:
    """Symbols + sliced comment/code for Overview cards (never full-file regex)."""
    meta = symbols_for_file(repo, rel_path, max_symbols=max_blocks)
    resolved = meta.get("resolved_path") or meta.get("path") or ""
    abs_path = (repo / resolved).resolve() if resolved else None
    lines: list[str] = []
    if abs_path and abs_path.is_file():
        try:
            # Cap read size for pathological files
            text = abs_path.read_text(encoding="utf-8", errors="replace")
            if len(text) > 4_000_000:
                text = text[:4_000_000]
            lines = text.splitlines()
        except OSError as exc:
            return {**meta, "ok": False, "error": str(exc), "blocks": []}

    blocks = []
    for sym in meta.get("symbols") or []:
        doc, code = _extract_comment_and_body(lines, int(sym["line_start"]), int(sym["line_end"]))
        snippet = "\n".join(p for p in (doc, code) if p)
        blocks.append(
            {
                **sym,
                "doc": doc,
                "code": code,
                "snippet": snippet or code or sym.get("signature") or "",
                "startLine": sym["line_start"],
                "endLine": sym["line_end"],
            }
        )
    return {
        **meta,
        "ok": True,
        "blocks": blocks,
        "line_count": len(lines),
    }


def search_symbols(
    repo: Path,
    query_text: str,
    *,
    kind: str | None = None,
    limit: int = 30,
) -> dict[str, Any]:
    """FTS / semantic search over CRG nodes (`code-review-graph search`)."""
    q = (query_text or "").strip()
    if not q:
        return {"ok": False, "error": "query required", "results": []}
    args = ["search", q, "--limit", str(max(1, min(int(limit), 80)))]
    if kind:
        args.extend(["--kind", kind])
    code, out, err = _run(args, timeout=QUERY_TIMEOUT_SEC, repo=repo)
    data = _parse_json_payload(out)
    if not isinstance(data, dict):
        return {
            "ok": False,
            "exit_code": code,
            "error": "unparseable search output",
            "stderr": (err or "")[:400],
            "results": [],
        }
    results = []
    for item in data.get("results") or []:
        if isinstance(item, dict):
            results.append(_normalize_node(repo, item))
    return {
        "ok": data.get("status", "ok") == "ok" and code == 0,
        "exit_code": code,
        "query": q,
        "search_mode": data.get("search_mode") or "fts",
        "summary": data.get("summary") or "",
        "results": results,
        "count": len(results),
    }


def trace_symbol(repo: Path, symbol: str, *, max_each: int = 40) -> dict[str, Any]:
    """Callers → self → callees for a qualified name or symbol string."""
    target = (symbol or "").strip()
    if not target:
        return {"ok": False, "error": "symbol required", "callers": [], "callees": []}
    callers_raw = query(repo, "callers_of", target)
    callees_raw = query(repo, "callees_of", target)

    def take(res: dict[str, Any]) -> list[dict[str, Any]]:
        out = []
        for item in res.get("results") or []:
            if isinstance(item, dict):
                out.append(_normalize_node(repo, item))
            if len(out) >= max_each:
                break
        return out

    callers = take(callers_raw) if callers_raw.get("ok") else []
    callees = take(callees_raw) if callees_raw.get("ok") else []
    return {
        "ok": True,
        "symbol": target,
        "callers": callers,
        "callees": callees,
        "caller_count": len(callers),
        "callee_count": len(callees),
        "callers_ok": bool(callers_raw.get("ok")),
        "callees_ok": bool(callees_raw.get("ok")),
    }
