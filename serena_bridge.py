"""Bridge to Serena (LSP-backed symbol precision).

Serena typically runs as an MCP server. This bridge talks to an optional HTTP
sidecar (scripts/serena_sidecar stub) for refine/status. When unavailable,
refine is a no-op that returns hits unchanged.
"""

from __future__ import annotations

import json
import os
import shutil
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import backends_config

QUERY_TIMEOUT_SEC = int(os.environ.get("SERENA_QUERY_TIMEOUT", "30"))


def _cfg() -> dict[str, Any]:
    return (backends_config.load_backends().get("serena") or {})


def _sidecar_url() -> str:
    cfg = _cfg()
    return (
        os.environ.get("SERENA_URL") or cfg.get("sidecar_url") or "http://127.0.0.1:8778"
    ).rstrip("/")


def resolve_serena_cmd() -> list[str] | None:
    """Detect a local Serena CLI if installed (optional)."""
    for name in ("serena", "serena.exe"):
        path = shutil.which(name)
        if path:
            return [path]
    return None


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
    cli = resolve_serena_cmd()
    base = {
        "backend": "serena",
        "enabled": enabled,
        "cli_installed": bool(cli),
        "cli": cli[0] if cli else None,
        "sidecar_url": _sidecar_url(),
        "repo": str(repo),
        "ready": False,
        "error": None,
        "hint": (
            "Enable in Settings, install Serena (uv tool install serena-agent), "
            "and run an HTTP refine sidecar or use Serena as MCP alongside this app."
        ),
    }
    if not enabled:
        base["error"] = "disabled"
        return base
    try:
        remote = _http_json(
            "GET",
            f"{_sidecar_url()}/status?{urlencode({'path': str(repo)})}",
        )
        base["ready"] = bool(remote.get("ready"))
        base["error"] = remote.get("error")
        if remote.get("hint"):
            base["hint"] = remote["hint"]
        base["languages"] = remote.get("languages")
        return base
    except RuntimeError as exc:
        # CLI present but no sidecar — still useful as "installed, MCP-only"
        if cli:
            base["error"] = f"sidecar unreachable ({exc}); CLI found — use MCP or start sidecar"
            base["ready"] = False
            return base
        base["error"] = str(exc)
        return base


def refine_hits(repo: Path, hits: list[dict[str, Any]]) -> dict[str, Any]:
    """Improve line ranges / names for search hits via Serena when available."""
    cfg = _cfg()
    if not cfg.get("enabled"):
        return {
            "ok": True,
            "refined": False,
            "reason": "serena disabled",
            "results": hits,
        }
    if not hits:
        return {"ok": True, "refined": False, "results": []}
    try:
        remote = _http_json(
            "POST",
            f"{_sidecar_url()}/refine",
            {"path": str(repo), "hits": hits},
        )
        results = remote.get("results")
        if not isinstance(results, list):
            results = hits
        return {
            "ok": True,
            "refined": True,
            "backend": "serena",
            "results": results,
        }
    except RuntimeError as exc:
        return {
            "ok": True,
            "refined": False,
            "reason": str(exc),
            "results": hits,
        }
