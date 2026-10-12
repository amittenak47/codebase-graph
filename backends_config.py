"""Load/save optional sidecar credentials for claude-context + Serena.

Stored in backends.json (gitignored). UI may PUT updates; secrets are masked on GET.
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from copy import deepcopy
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

TOOL_DIR = Path(__file__).resolve().parent
BACKENDS_PATH = TOOL_DIR / "backends.json"

DEFAULTS: dict[str, Any] = {
    "claude_context": {
        "enabled": False,
        "sidecar_url": "http://127.0.0.1:8777",
        "openai_api_key": "",
        "embedding_provider": "openai",
        "milvus_address": "",
        "milvus_token": "",
    },
    "serena": {
        "enabled": False,
        "sidecar_url": "http://127.0.0.1:8778",
        "project_path": "",
    },
    "codegraph": {
        "enabled": False,
        "note": "Alternate structural indexer — not dual-run with CRG.",
    },
    "document": {
        "generator_model": "",
        "guardian_enabled": False,
        "guardian_model": "",
        "guardian_url": "",
        "guardian_provider": "",
        "guidelines_dir": "",  # or set GRANITE_GUIDELINES_DIR / absolute path to external guidelines/
        "reasoning_effort": "off",  # off | low | medium | high — independent of chat
    },
    "github": {
        "token": "",
    },
    "langsmith": {
        "api_key": "",
        "project": "",
        # When true, /api/llm/chat creates a LangSmith run and returns trace for the thread.
        "tracing": False,
    },
    "digest": {
        # On app load: git fetch + GitHub PR/issue sync + Cursor chat import, then a report note.
        "startup_sync": True,
        "min_interval_min": 10,
        # Optional: POST the change set here (e.g. a Cursor Automation webhook for GrokBot).
        "webhook_url": "",
        "webhook_token": "",
        # Ask the configured chat model to write a summary on top of the report.
        "llm_summary": True,
    },
    "security": {
        # Extra hostnames the server may send LLM requests / sidecar traffic to
        # (e.g. a LAN llama.cpp box). "*.example.com" matches subdomains.
        "allowed_hosts": [],
    },
}

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
KNOWN_LLM_HOSTS = frozenset(
    {
        "api.openai.com",
        "api.x.ai",
        "openrouter.ai",
        "api.anthropic.com",
        "generativelanguage.googleapis.com",
        "api.groq.com",
        "api.together.xyz",
        "api.mistral.ai",
        "api.deepseek.com",
        "api.fireworks.ai",
        "api.perplexity.ai",
        "api.cerebras.ai",
        "*.openai.azure.com",
    }
)


def _deep_merge(base: dict[str, Any], overlay: dict[str, Any]) -> dict[str, Any]:
    out = deepcopy(base)
    for key, val in (overlay or {}).items():
        if isinstance(val, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge(out[key], val)
        else:
            out[key] = val
    return out


def load_backends() -> dict[str, Any]:
    if not BACKENDS_PATH.is_file():
        return deepcopy(DEFAULTS)
    try:
        raw = json.loads(BACKENDS_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return deepcopy(DEFAULTS)
    if not isinstance(raw, dict):
        return deepcopy(DEFAULTS)
    return _deep_merge(DEFAULTS, raw)


def save_backends(data: dict[str, Any]) -> dict[str, Any]:
    merged = _deep_merge(DEFAULTS, data if isinstance(data, dict) else {})
    BACKENDS_PATH.write_text(json.dumps(merged, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return merged


def public_backends(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Mask secrets for API responses."""
    cfg = deepcopy(cfg or load_backends())
    cc = cfg.get("claude_context") or {}
    if isinstance(cc.get("openai_api_key"), str) and cc["openai_api_key"]:
        cc["openai_api_key"] = "••••" + cc["openai_api_key"][-4:]
    if isinstance(cc.get("milvus_token"), str) and cc["milvus_token"]:
        cc["milvus_token"] = "••••" + cc["milvus_token"][-4:]
    cfg["claude_context"] = cc
    gh = cfg.get("github") or {}
    if isinstance(gh.get("token"), str) and gh["token"]:
        gh["token"] = "••••" + gh["token"][-4:]
    cfg["github"] = gh
    ls = cfg.get("langsmith") or {}
    if isinstance(ls.get("api_key"), str) and ls["api_key"]:
        ls["api_key"] = "••••" + ls["api_key"][-4:]
    cfg["langsmith"] = ls
    dg = cfg.get("digest") or {}
    if isinstance(dg.get("webhook_token"), str) and dg["webhook_token"]:
        dg["webhook_token"] = "••••" + dg["webhook_token"][-4:]
    cfg["digest"] = dg
    return cfg


def merge_backends_update(incoming: dict[str, Any]) -> dict[str, Any]:
    """Apply a partial update without wiping masked secrets."""
    current = load_backends()
    incoming = incoming if isinstance(incoming, dict) else {}

    def merge_section(name: str, secret_keys: tuple[str, ...]) -> None:
        patch = incoming.get(name)
        if not isinstance(patch, dict):
            return
        cur = current.setdefault(name, {})
        for k, v in patch.items():
            if k in secret_keys and isinstance(v, str) and v.startswith("••••"):
                continue
            cur[k] = v

    merge_section("claude_context", ("openai_api_key", "milvus_token"))
    merge_section("serena", ())
    merge_section("codegraph", ())
    merge_section("document", ())
    merge_section("github", ("token",))
    merge_section("langsmith", ("api_key",))
    merge_section("digest", ("webhook_token",))
    merge_section("security", ())
    return save_backends(current)


def _host_matches(host: str, patterns: Iterable[str]) -> bool:
    for pat in patterns:
        pat = str(pat or "").strip().lower()
        if not pat:
            continue
        if pat.startswith("*."):
            if host.endswith(pat[1:]):
                return True
        elif host == pat:
            return True
    return False


def check_outbound_url(url: str, *, kind: str) -> str | None:
    """Return an error when ``url`` points somewhere the server must not send data.

    ``kind`` is "llm" (known providers + loopback + allowlist) or "sidecar"
    (loopback + allowlist only — sidecars receive API keys).
    """
    try:
        parsed = urlparse(str(url or ""))
    except ValueError:
        return f"Invalid {kind} URL: {url}"
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return f"Invalid {kind} URL (need http:// or https://): {url}"
    host = parsed.hostname.lower()
    extra = (load_backends().get("security") or {}).get("allowed_hosts") or []
    if isinstance(extra, str):
        extra = extra.split(",")
    patterns = [*LOOPBACK_HOSTS, *extra]
    if kind == "llm":
        patterns += list(KNOWN_LLM_HOSTS)
    if _host_matches(host, patterns):
        return None
    label = "LLM" if kind == "llm" else "Sidecar"
    return (
        f"{label} host “{host}” is not allowed. Add it under Settings → AI → Allowed hosts "
        "(stored in backends.json security.allowed_hosts)."
    )
