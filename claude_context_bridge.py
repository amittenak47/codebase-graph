"""Bridge to Zilliz claude-context (semantic hybrid search).

Primary integration path: optional HTTP sidecar (see scripts/claude_context_sidecar.mjs).
Falls back to clear not-ready status when the sidecar / credentials are missing.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import backends_config

QUERY_TIMEOUT_SEC = int(os.environ.get("CC_QUERY_TIMEOUT", "60"))


def _cfg() -> dict[str, Any]:
    return (backends_config.load_backends().get("claude_context") or {})


def _sidecar_url() -> str:
    cfg = _cfg()
    return (
        os.environ.get("CLAUDE_CONTEXT_URL")
        or cfg.get("sidecar_url")
        or "http://127.0.0.1:8777"
    ).rstrip("/")


def _http_json(method: str, url: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    blocked = backends_config.check_outbound_url(url, kind="sidecar")
    if blocked:
        raise RuntimeError(blocked)
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=QUERY_TIMEOUT_SEC) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        try:
            err_body = exc.read().decode("utf-8")
            payload = json.loads(err_body) if err_body else {}
        except Exception:  # noqa: BLE001
            payload = {"error": str(exc)}
        raise RuntimeError(payload.get("error") or str(exc)) from exc
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError) as exc:
        raise RuntimeError(str(exc)) from exc


def status(repo: Path) -> dict[str, Any]:
    cfg = _cfg()
    enabled = bool(cfg.get("enabled"))
    has_key = bool(cfg.get("openai_api_key") or os.environ.get("OPENAI_API_KEY"))
    has_milvus = bool(
        cfg.get("milvus_token")
        or os.environ.get("MILVUS_TOKEN")
        or cfg.get("milvus_address")
        or os.environ.get("MILVUS_ADDRESS")
    )
    base = {
        "backend": "claude-context",
        "enabled": enabled,
        "configured": has_key,
        "milvus_configured": has_milvus,
        "sidecar_url": _sidecar_url(),
        "repo": str(repo),
        "ready": False,
        "indexed": False,
        "installed": False,
        "error": None,
        "hint": (
            "Enable in Settings, set OpenAI + Milvus/Zilliz credentials, then run "
            "`node scripts/claude_context_sidecar.mjs` and Index."
        ),
    }
    if not enabled:
        base["error"] = "disabled"
        return base
    try:
        remote = _http_json("GET", f"{_sidecar_url()}/status?{urlencode({'path': str(repo)})}")
        base["installed"] = True
        base["ready"] = bool(remote.get("ready") or remote.get("indexed"))
        base["indexed"] = bool(remote.get("indexed"))
        base["error"] = remote.get("error")
        if remote.get("hint"):
            base["hint"] = remote["hint"]
        return {**base, **{k: remote[k] for k in ("files", "chunks", "message") if k in remote}}
    except RuntimeError as exc:
        base["error"] = str(exc)
        base["hint"] = (
            f"Sidecar not reachable at {_sidecar_url()}. "
            "Start: node scripts/claude_context_sidecar.mjs"
        )
        return base


def index(repo: Path, *, force: bool = False) -> dict[str, Any]:
    cfg = _cfg()
    if not cfg.get("enabled"):
        return {"ok": False, "error": "claude-context disabled in backends.json / Settings"}
    try:
        remote = _http_json(
            "POST",
            f"{_sidecar_url()}/index",
            {
                "path": str(repo),
                "force": force,
                "openai_api_key": cfg.get("openai_api_key") or os.environ.get("OPENAI_API_KEY") or "",
                "milvus_address": cfg.get("milvus_address") or os.environ.get("MILVUS_ADDRESS") or "",
                "milvus_token": cfg.get("milvus_token") or os.environ.get("MILVUS_TOKEN") or "",
                "embedding_provider": cfg.get("embedding_provider") or "openai",
            },
        )
        return {"ok": True, **remote}
    except RuntimeError as exc:
        return {"ok": False, "error": str(exc)}


def search(repo: Path, query: str, *, limit: int = 20) -> dict[str, Any]:
    q = (query or "").strip()
    if not q:
        return {"ok": True, "search_mode": "claude-context", "results": []}
    cfg = _cfg()
    if not cfg.get("enabled"):
        return {
            "ok": False,
            "error": "claude-context disabled — enable in Settings → Semantic backend",
            "search_mode": "claude-context",
            "results": [],
        }
    try:
        remote = _http_json(
            "POST",
            f"{_sidecar_url()}/search",
            {"path": str(repo), "query": q, "limit": max(1, min(50, int(limit)))},
        )
        results = _normalize_results(remote.get("results") or [])
        return {
            "ok": True,
            "search_mode": "claude-context",
            "backend": "claude-context",
            "results": results,
        }
    except RuntimeError as exc:
        return {
            "ok": False,
            "error": str(exc),
            "search_mode": "claude-context",
            "results": [],
        }


def _normalize_results(rows: list[Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for i, row in enumerate(rows):
        if not isinstance(row, dict):
            continue
        path = row.get("relativePath") or row.get("path") or row.get("file") or ""
        name = row.get("name") or row.get("symbol") or Path(str(path)).name
        start = row.get("startLine") or row.get("line_start") or row.get("line") or 0
        end = row.get("endLine") or row.get("line_end") or start
        out.append(
            {
                "id": row.get("id") or f"cc:{path}:{start}:{i}",
                "kind": row.get("kind") or row.get("type") or "chunk",
                "name": name,
                "qualified_name": row.get("qualified_name") or name,
                "path": str(path).replace("\\", "/"),
                "line_start": int(start) if start else None,
                "line_end": int(end) if end else None,
                "score": row.get("score") or row.get("distance"),
                "snippet": row.get("content") or row.get("snippet") or row.get("code"),
                "search_mode": "claude-context",
            }
        )
    return out
