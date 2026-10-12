#!/usr/bin/env python3
"""Local server for Codebase Graph: static files + sandboxed file/notes/chats/LLM API.

Usage:
  python generate.py --root /path/to/repo
  python server.py                 # http://127.0.0.1:8765
  python server.py --port 8765

Serves:
  GET/PUT  /api/file?path=rel/path
  GET      /api/media?path=rel/path   # binary images for Overview preview
  GET      /api/project-icon          # favicon/logo if present under repo root
  GET/PUT  /api/notes
  GET      /api/notes/history?key=&limit=
  POST     /api/notes/restore          # { id: revisionId }
  POST     /api/notes/history/delete   # { id: revisionId }
  POST     /api/notes/document         # bulk LLM document files → path notes
  GET      /api/notes/document/status
  GET/PUT  /api/chats                  # GET ?cursorLimit=&cursorOffset= (top-K Cursor hot set)
  GET      /api/chats/cursor?q=&limit=&offset=   # search / paginate Cursor imports
  GET      /api/chats/thread?path=&thread=       # fetch one thread into working set
  GET      /api/chats/history?path=&thread=&limit=
  POST     /api/chats/restore          # { id: revisionId }
  POST     /api/chats/import           # cursor | langsmith → threads + trace
  POST     /api/langsmith/validate     # check api key + project
  POST     /api/llm/chat               # optional LangSmith wrap when backends.langsmith.tracing
  GET      /api/workspaces             # current + known scanned repos
  POST     /api/workspaces/open        # { root, regenerate? }
  GET      /api/meta
  GET      /api/crg/status
  POST     /api/crg/build
  POST     /api/crg/update
  GET      /api/crg/impact?path=
  GET      /api/crg/query?pattern=&symbol=
  GET      /api/crg/relations?path=
  GET      /api/crg/context?path=
  GET      /api/crg/symbols?path=          # Overview function/class blocks
  GET      /api/crg/search?q=&kind=&limit= # Symbol FTS / semantic (Phase 2)
  GET      /api/crg/trace?symbol=          # Callers/callees (Phase 3)
  POST     /api/crg/embed                  # Vector embeddings for semantic search
  GET      /api/github/status
  POST     /api/github/sync
  POST     /api/digest/startup            # fetch + GitHub sync + Cursor import → report note (+ webhook)
  POST     /api/digest/summary            # attach client-generated LLM summary to a report
  GET      /api/github/branches
  GET      /api/github/diff?ref=&base=
  GET      /api/git/status
  POST     /api/git/switch             # { branch, stashIfDirty?, refreshGraph? }
  POST     /api/git/stash              # confirm-gated from UI
  POST     /api/git/fetch
  POST     /api/git/rebase             # { onto? } default @{upstream}
  GET      /api/git/file-log?path=&limit=
  GET      /api/git/file-show?path=&commit=
  GET      /api/git/activity?path=&days=&buckets=  # Overview commit bars / 30d stats
  GET      /api/graphs/caches
  POST     /api/graphs/cache           # save current branch graph
  POST     /api/graphs/restore         # load cache or regenerate for HEAD
  GET/POST /api/snapshots
  GET      /api/snapshots/compare?a=&b=
  POST     /api/snapshots/delete
  GET/PUT  /api/backends                   # claude-context + Serena + CodeGraph + document/github/langsmith
  GET      /api/claude-context/status
  POST     /api/claude-context/index
  GET      /api/serena/status
  POST     /api/serena/refine
  GET      /api/semantic/search?q=&backend=&limit=  # routes CRG vs claude-context (+ optional Serena refine)
  GET      /data.json                  # active workspace graph
  Static:  ./dist if present, else project root (and Vite proxies /api in dev)
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import subprocess
import sys
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

import backends_config
import chat_import
import claude_context_bridge
import crg_bridge
import document_notes
import github_notes
import git_ops
import branch_cache
import llm_chat
import langsmith_bridge
import notes_store
import serena_bridge
import snapshots_store
import startup_digest
import workspace as workspace_mod

TOOL_DIR = Path(__file__).resolve().parent
MAX_FILE_BYTES = 2_000_000
MAX_MEDIA_BYTES = 25_000_000
# Cursor imports make chats.json large; allow big JSON API bodies (chats PUT).
MAX_JSON_BODY_BYTES = 64_000_000
IMAGE_EXTS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".bmp",
    ".ico",
    ".svg",
    ".avif",
}
PROJECT_ICON_CANDIDATES = (
    "favicon.ico",
    "favicon.png",
    "favicon.svg",
    "apple-touch-icon.png",
    "logo.svg",
    "logo.png",
    "icon.png",
    "icon.svg",
    "assets/favicon.ico",
    "assets/logo.svg",
    "assets/logo.png",
    "docs/favicon.ico",
    "public/favicon.ico",
)
LLM_TIMEOUT_SEC = 300


def stamp_git_metadata(obj: dict, *, repo: Path | None = None) -> dict:
    """Attach git.branch/commit to a note or thread if missing."""
    if not isinstance(obj, dict):
        return obj
    existing = obj.get("git")
    if isinstance(existing, dict) and (existing.get("branch") or existing.get("commit")):
        return obj
    try:
        ref = git_ops.git_ref(repo or root())
    except Exception:  # noqa: BLE001
        return obj
    if not ref.get("commit") and not ref.get("branch"):
        return obj
    return {**obj, "git": {"branch": ref.get("branch") or "", "commit": ref.get("commit") or ""}}


def stamp_notes_document(notes: dict) -> dict:
    if not isinstance(notes, dict):
        return notes
    out = {}
    for key, note in notes.items():
        if isinstance(note, dict):
            out[key] = stamp_git_metadata(note)
        else:
            out[key] = note
    return out


def stamp_chats_document(chats: dict) -> dict:
    if not isinstance(chats, dict):
        return chats
    by_path = chats.get("byPath")
    if not isinstance(by_path, dict):
        return chats
    next_by = {}
    for path, threads in by_path.items():
        if not isinstance(threads, list):
            next_by[path] = threads
            continue
        next_by[path] = [
            stamp_git_metadata(t) if isinstance(t, dict) else t for t in threads
        ]
    return {**chats, "byPath": next_by}


def send_image_bytes(handler: BaseHTTPRequestHandler, path: Path) -> bool:
    """Write an image file response. Returns False if too large."""
    raw = path.read_bytes()
    if len(raw) > MAX_MEDIA_BYTES:
        return False
    ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
    if path.suffix.lower() == ".svg":
        ctype = "image/svg+xml"
    handler.send_response(200)
    handler.send_header("Content-Type", ctype)
    handler.send_header("Content-Length", str(len(raw)))
    handler.send_header("Cache-Control", "private, max-age=60")
    handler.end_headers()
    handler.wfile.write(raw)
    return True


def root() -> Path:
    return workspace_mod.get().root


def notes_path() -> Path:
    return workspace_mod.get().notes_path


def notes_db_path() -> Path:
    return workspace_mod.get().notes_db_path


def chats_path() -> Path:
    return workspace_mod.get().chats_path


def data_path() -> Path:
    return workspace_mod.get().data_path


def cursor_project_slug() -> str:
    """Cursor ~/.cursor/projects/<slug> for the scanned repo."""
    return notes_store.cursor_slug_from_path(root())


def safe_resolve(rel: str) -> Path | None:
    rel = (rel or "").replace("\\", "/").lstrip("/")
    base = root()
    if rel in ("", "."):
        return base
    if ".." in rel.split("/"):
        return None
    candidate = (base / rel).resolve()
    try:
        candidate.relative_to(base)
    except ValueError:
        return None
    return candidate


def send_workspace_json(handler: BaseHTTPRequestHandler, path: Path, *, missing: str) -> None:
    if not path.is_file():
        json_response(handler, 404, {"error": missing})
        return
    raw = path.read_bytes()
    handler.send_response(200)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(raw)))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    handler.wfile.write(raw)


def _job_blocks_switch() -> str | None:
    crg = crg_bridge.job_snapshot()
    if crg.get("running"):
        return f"CRG job running ({crg.get('op') or 'job'}) — wait or cancel before switching repos"
    doc = document_notes.job_snapshot()
    if doc.get("running"):
        return "document job running — wait before switching repos"
    if startup_digest.is_running():
        return "startup sync running (GitHub + Cursor import) — wait before switching repos"
    if github_notes.is_syncing():
        return "GitHub sync running — wait before switching repos"
    return None


LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
# Extra hostnames accepted in Host/Origin (filled from --host and CODEBASE_GRAPH_ALLOWED_HOSTS).
EXTRA_ALLOWED_HOSTS: set[str] = set()


def _hostname(value: str) -> str:
    try:
        return (urlparse(value if "//" in value else f"//{value}").hostname or "").lower()
    except ValueError:
        return ""


def request_is_local(headers) -> bool:
    """Reject cross-site browser requests and DNS-rebinding Hosts; the API has no auth."""
    allowed = LOOPBACK_HOSTS | EXTRA_ALLOWED_HOSTS
    if _hostname(headers.get("Host") or "") not in allowed:
        return False
    origin = headers.get("Origin")
    if origin is not None and _hostname(origin) not in allowed:
        return False
    return (headers.get("Sec-Fetch-Site") or "").lower() != "cross-site"


def json_response(handler: BaseHTTPRequestHandler, status: int, payload: dict) -> None:
    body = json.dumps(payload).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    handler.wfile.write(body)


def read_body(handler: BaseHTTPRequestHandler, *, max_bytes: int | None = None) -> bytes:
    length = int(handler.headers.get("Content-Length") or 0)
    if length <= 0:
        return b""
    limit = MAX_JSON_BODY_BYTES if max_bytes is None else max_bytes
    if length > limit:
        # Drain so the client still receives a clean HTTP error instead of a reset.
        remaining = length
        while remaining > 0:
            chunk = handler.rfile.read(min(65_536, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
        raise ValueError(f"body too large ({length} bytes; limit {limit})")
    return handler.rfile.read(length)


def _format_llm_http_error(
    code: int, detail: str, *, provider: str, model: str, url: str
) -> str:
    msg = detail
    try:
        parsed = json.loads(detail)
        err = parsed.get("error")
        if isinstance(err, dict):
            msg = err.get("message") or msg
        elif isinstance(err, str):
            msg = err
    except (json.JSONDecodeError, TypeError):
        pass

    text = str(msg or detail or "").strip()
    lower = text.lower()

    if code == 404:
        # llama.cpp returns {"message":"File Not Found","type":"not_found_error"} for bad paths.
        if "file not found" in lower or "not_found_error" in lower:
            return (
                f"LLM endpoint not found (HTTP 404) at {url}. "
                "For llama.cpp use Chat provider Local with base URL http://127.0.0.1:8080/v1. "
                "Ollama uses provider Ollama and http://127.0.0.1:11434."
            )
        if provider == "ollama":
            pull_name = model.split(":")[0] if model else "your-model"
            return (
                f"Ollama model not found: {model or '(none)'}. "
                f"Pull it with: ollama pull {pull_name}"
            )
        return (
            f"LLM endpoint not found (HTTP 404). "
            f"Check Settings → AI base URL. Tried: {url}"
        )

    if code == 401:
        return "LLM authentication failed (HTTP 401). Check your API key in Settings → AI."

    return f"LLM HTTP {code}: {text or detail}"


def proxy_llm_chat(payload: dict) -> dict:
    provider = (payload.get("provider") or "openai").strip().lower()
    base = (payload.get("baseUrl") or "").rstrip("/")
    model = payload.get("model") or ""
    messages = payload.get("messages")
    if not isinstance(messages, list) or not messages:
        raise ValueError("messages required")
    if not model:
        raise ValueError("model required")
    if not base:
        raise ValueError("baseUrl required")
    blocked = backends_config.check_outbound_url(base, kind="llm")
    if blocked:
        raise ValueError(blocked)

    def _call() -> dict:
        built = llm_chat.build_chat_request(payload)
        url = built["url"]
        headers = built["headers"]
        body = json.dumps(built["body"]).encode("utf-8")

        req = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=LLM_TIMEOUT_SEC) as resp:
                raw = resp.read().decode("utf-8")
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:800]
            raise RuntimeError(
                _format_llm_http_error(
                    exc.code,
                    detail or exc.reason,
                    provider=provider,
                    model=model,
                    url=url,
                )
            ) from exc
        except urllib.error.URLError as exc:
            raise RuntimeError(f"LLM unreachable: {exc.reason}") from exc

        data = json.loads(raw)
        if provider == "ollama":
            msg = data.get("message") or {}
            content, reasoning = llm_chat.split_reasoning_from_message(msg, msg.get("content") or "")
            out = {"content": content, "raw": data}
            if reasoning:
                out["reasoning"] = reasoning
            return out
        choices = data.get("choices") or []
        if not choices:
            raise RuntimeError("LLM returned no choices")
        message = choices[0].get("message") or {}
        content, reasoning = llm_chat.split_reasoning_from_message(message, message.get("content") or "")
        out = {"content": content, "raw": data}
        if reasoning:
            out["reasoning"] = reasoning
        return out

    ls_cfg = backends_config.load_backends().get("langsmith") or {}
    return langsmith_bridge.wrap_llm_call(
        cfg=ls_cfg if isinstance(ls_cfg, dict) else {},
        model=model,
        messages=messages,
        call=_call,
    )


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _reject_foreign(self) -> bool:
        if request_is_local(self.headers):
            return False
        json_response(self, 403, {"error": "cross-site request refused"})
        return True

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.end_headers()

    def do_GET(self) -> None:
        if self._reject_foreign():
            return
        parsed = urlparse(self.path)
        if parsed.path == "/api/meta":
            data = {}
            dp = data_path()
            if dp.is_file():
                try:
                    data = json.loads(dp.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    pass
            return json_response(
                self,
                200,
                {
                    "root_path": str(root()),
                    "root_name": data.get("root_name") or root().name,
                    "stats": data.get("stats"),
                    "generated_at": data.get("generated_at"),
                    "git": git_ops.status(root()),
                    "workspace": workspace_mod.summary(),
                },
            )

        if parsed.path == "/api/workspaces":
            return json_response(
                self,
                200,
                {
                    "ok": True,
                    "current": workspace_mod.summary(),
                    "workspaces": workspace_mod.list_known(),
                },
            )

        if parsed.path == "/api/notes":
            if notes_path().is_file():
                try:
                    notes = json.loads(notes_path().read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError) as exc:
                    return json_response(self, 500, {"error": str(exc)})
            else:
                notes = {}
            return json_response(self, 200, {"notes": notes})

        if parsed.path == "/api/notes/history":
            qs = parse_qs(parsed.query)
            key = unquote((qs.get("key") or [""])[0])
            try:
                limit = int((qs.get("limit") or ["50"])[0])
            except ValueError:
                limit = 50
            try:
                history = notes_store.list_history(key, limit=limit, db_path=notes_db_path())
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return json_response(self, 200, {"key": key, "history": history})

        if parsed.path == "/api/notes/document/status":
            return json_response(self, 200, {"job": document_notes.job_snapshot()})

        if parsed.path == "/api/github/status":
            return json_response(self, 200, github_notes.status(root()))

        if parsed.path == "/api/github/branches":
            return json_response(self, 200, github_notes.list_branches(root()))

        if parsed.path == "/api/git/status":
            return json_response(self, 200, github_notes.git_status(root()))

        if parsed.path == "/api/git/file-log":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            try:
                limit = int((qs.get("limit") or ["20"])[0])
            except ValueError:
                limit = 20
            return json_response(self, 200, git_ops.file_log(root(), rel, limit=limit))

        if parsed.path == "/api/git/activity":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            try:
                days = int((qs.get("days") or ["30"])[0])
            except ValueError:
                days = 30
            try:
                buckets = int((qs.get("buckets") or ["12"])[0])
            except ValueError:
                buckets = 12
            result = git_ops.activity(root(), rel, days=days, buckets=buckets)
            return json_response(self, 200 if result.get("ok") else 400, result)

        if parsed.path == "/api/git/file-show":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            commit = unquote((qs.get("commit") or [""])[0])
            result = git_ops.file_show(root(), rel, commit)
            return json_response(self, 200 if result.get("ok") else 404, result)

        if parsed.path == "/api/graphs/caches":
            return json_response(self, 200, branch_cache.list_caches())

        if parsed.path == "/api/github/diff":
            qs = parse_qs(parsed.query)
            ref = unquote((qs.get("ref") or [""])[0])
            base = unquote((qs.get("base") or ["HEAD"])[0]) or "HEAD"
            if not ref:
                return json_response(self, 400, {"error": "ref required"})
            return json_response(self, 200, github_notes.diff_branch(root(), ref, base=base))

        if parsed.path == "/api/snapshots":
            return json_response(self, 200, snapshots_store.list_snapshots())

        if parsed.path == "/api/snapshots/compare":
            qs = parse_qs(parsed.query)
            a = unquote((qs.get("a") or [""])[0])
            b = unquote((qs.get("b") or [""])[0])
            if not a or not b:
                return json_response(self, 400, {"error": "a and b snapshot ids required"})
            return json_response(self, 200, snapshots_store.compare(a, b))

        if parsed.path == "/api/chats":
            qs = parse_qs(parsed.query)
            cursor_limit = notes_store.CURSOR_HOT_LIMIT
            cursor_offset = 0
            raw_limit = (qs.get("cursorLimit") or qs.get("cursor_limit") or [None])[0]
            raw_offset = (qs.get("cursorOffset") or qs.get("cursor_offset") or ["0"])[0]
            if raw_limit is not None and str(raw_limit).strip().lower() in ("all", "none", "-1"):
                cursor_limit = None
            elif raw_limit is not None:
                try:
                    cursor_limit = max(0, int(raw_limit))
                except ValueError:
                    cursor_limit = notes_store.CURSOR_HOT_LIMIT
            try:
                cursor_offset = max(0, int(raw_offset))
            except ValueError:
                cursor_offset = 0
            try:
                chats = notes_store.ensure_chats_db(
                    chats_path(),
                    db_path=notes_db_path(),
                    cursor_limit=cursor_limit,
                    cursor_offset=cursor_offset,
                    cursor_project=cursor_project_slug(),
                )
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return json_response(self, 200, {"chats": chats})

        if parsed.path == "/api/chats/cursor":
            qs = parse_qs(parsed.query)
            q = unquote((qs.get("q") or qs.get("query") or [""])[0])
            try:
                limit = int((qs.get("limit") or ["20"])[0])
            except ValueError:
                limit = 20
            try:
                offset = int((qs.get("offset") or ["0"])[0])
            except ValueError:
                offset = 0
            try:
                notes_store.ensure_chats_db(chats_path(), db_path=notes_db_path())
                result = notes_store.search_cursor_threads(
                    query=q,
                    limit=limit,
                    offset=offset,
                    db_path=notes_db_path(),
                    cursor_project=cursor_project_slug(),
                )
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return json_response(self, 200, result)

        if parsed.path == "/api/chats/thread":
            qs = parse_qs(parsed.query)
            path_key = unquote((qs.get("path") or [""])[0])
            thread_id = unquote((qs.get("thread") or [""])[0])
            if not thread_id:
                return json_response(self, 400, {"error": "thread required"})
            try:
                notes_store.ensure_chats_db(chats_path(), db_path=notes_db_path())
                found = notes_store.get_chat_thread(
                    path_key, thread_id, db_path=notes_db_path()
                )
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            if not found:
                return json_response(self, 404, {"error": "thread not found"})
            return json_response(self, 200, found)

        if parsed.path == "/api/chats/history":
            qs = parse_qs(parsed.query)
            path_key = unquote((qs.get("path") or [""])[0])
            thread_id = unquote((qs.get("thread") or [""])[0]) or None
            try:
                limit = int((qs.get("limit") or ["50"])[0])
            except ValueError:
                limit = 50
            try:
                history = notes_store.list_chat_history(
                    path_key,
                    thread_id=thread_id,
                    limit=limit,
                    db_path=notes_db_path(),
                )
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return json_response(
                self,
                200,
                {"path": path_key, "thread": thread_id, "history": history},
            )

        if parsed.path == "/api/file":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            path = safe_resolve(rel)
            if path is None:
                return json_response(self, 400, {"error": "invalid path"})
            if not path.is_file():
                return json_response(self, 404, {"error": "not a file"})
            try:
                raw = path.read_bytes()
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            if len(raw) > MAX_FILE_BYTES:
                return json_response(self, 413, {"error": "file too large to edit in panel"})
            try:
                text = raw.decode("utf-8")
            except UnicodeDecodeError:
                return json_response(self, 415, {"error": "binary or non-UTF-8 file"})
            return json_response(self, 200, {"path": rel, "content": text})

        if parsed.path == "/api/media":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            path = safe_resolve(rel)
            if path is None:
                return json_response(self, 400, {"error": "invalid path"})
            if not path.is_file():
                return json_response(self, 404, {"error": "not a file"})
            if path.suffix.lower() not in IMAGE_EXTS:
                return json_response(self, 415, {"error": "not a supported image type"})
            try:
                if not send_image_bytes(self, path):
                    return json_response(self, 413, {"error": "image too large to preview"})
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return

        if parsed.path == "/api/project-icon":
            for rel in PROJECT_ICON_CANDIDATES:
                path = safe_resolve(rel)
                if path is None or not path.is_file():
                    continue
                if path.suffix.lower() not in IMAGE_EXTS:
                    continue
                try:
                    if send_image_bytes(self, path):
                        return
                except OSError:
                    continue
            return json_response(self, 404, {"error": "no project icon"})

        if parsed.path == "/api/crg/status":
            try:
                payload = crg_bridge.status(root())
                # Ensure job is always present for Settings polling
                if "job" not in payload:
                    payload["job"] = crg_bridge.job_snapshot()
                payload["bridge"] = "async-job-v1"
                return json_response(self, 200, payload)
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ready": False, "error": str(exc)})

        if parsed.path == "/api/crg/impact":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            try:
                depth = int((qs.get("depth") or ["2"])[0])
            except ValueError:
                depth = 2
            try:
                return json_response(self, 200, crg_bridge.impact(root(), rel, depth=depth))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/crg/query":
            qs = parse_qs(parsed.query)
            pattern = unquote((qs.get("pattern") or [""])[0])
            symbol = unquote((qs.get("symbol") or qs.get("target") or [""])[0])
            try:
                return json_response(self, 200, crg_bridge.query(root(), pattern, symbol))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/crg/relations":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            try:
                return json_response(self, 200, crg_bridge.one_hop_file_edges(root(), rel))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/crg/context":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            try:
                text = crg_bridge.compact_context_for_ai(root(), rel)
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200, {"ok": True, "path": rel, "context": text})

        if parsed.path == "/api/crg/symbols":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            with_body = (qs.get("body") or ["1"])[0] not in ("0", "false", "no")
            try:
                if with_body:
                    payload = crg_bridge.blocks_for_file(root(), rel)
                else:
                    payload = crg_bridge.symbols_for_file(root(), rel)
                return json_response(self, 200, payload)
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/crg/search":
            qs = parse_qs(parsed.query)
            q = unquote((qs.get("q") or qs.get("query") or [""])[0])
            kind = unquote((qs.get("kind") or [""])[0]) or None
            try:
                limit = int((qs.get("limit") or ["30"])[0])
            except ValueError:
                limit = 30
            try:
                return json_response(
                    self, 200, crg_bridge.search_symbols(root(), q, kind=kind, limit=limit)
                )
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/crg/trace":
            qs = parse_qs(parsed.query)
            symbol = unquote((qs.get("symbol") or qs.get("target") or [""])[0])
            try:
                return json_response(self, 200, crg_bridge.trace_symbol(root(), symbol))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/backends":
            return json_response(self, 200, {"backends": backends_config.public_backends()})

        if parsed.path == "/api/claude-context/status":
            try:
                return json_response(self, 200, claude_context_bridge.status(root()))
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/serena/status":
            try:
                return json_response(self, 200, serena_bridge.status(root()))
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/semantic/search":
            qs = parse_qs(parsed.query)
            q = unquote((qs.get("q") or qs.get("query") or [""])[0])
            backend = unquote((qs.get("backend") or ["crg"])[0]).strip().lower() or "crg"
            refine = (qs.get("refine") or ["0"])[0] not in ("0", "false", "no")
            try:
                limit = int((qs.get("limit") or ["24"])[0])
            except ValueError:
                limit = 24
            try:
                if backend in ("claude-context", "claude_context", "cc"):
                    payload = claude_context_bridge.search(root(), q, limit=limit)
                else:
                    payload = crg_bridge.search_symbols(root(), q, limit=limit)
                results = payload.get("results") if isinstance(payload, dict) else []
                if refine and isinstance(results, list) and results:
                    refined = serena_bridge.refine_hits(root(), results)
                    payload = {
                        **(payload if isinstance(payload, dict) else {}),
                        "results": refined.get("results") or results,
                        "serena": {
                            "refined": bool(refined.get("refined")),
                            "reason": refined.get("reason"),
                        },
                    }
                return json_response(self, 200, payload)
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/data.json":
            return send_workspace_json(self, data_path(), missing="data.json missing — generate.py --root or Settings → Open")
        if parsed.path == "/notes.json":
            np = notes_path()
            if not np.is_file():
                body = b"{}\n"
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
                return
            return send_workspace_json(self, np, missing="notes.json missing")

        return self.serve_static(parsed.path)

    def do_POST(self) -> None:
        if self._reject_foreign():
            return
        parsed = urlparse(self.path)
        try:
            raw = read_body(self)
            payload = json.loads(raw.decode("utf-8") or "{}")
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            return json_response(self, 400, {"error": f"bad json: {exc}"})

        if parsed.path == "/api/workspaces/open":
            blocked = _job_blocks_switch()
            if blocked:
                return json_response(self, 409, {"ok": False, "error": blocked})
            raw_root = payload.get("root") or payload.get("path")
            if not isinstance(raw_root, str) or not raw_root.strip():
                return json_response(self, 400, {"ok": False, "error": "root required"})
            regenerate = bool(payload.get("regenerate"))
            result = workspace_mod.open_root(raw_root.strip(), regenerate=regenerate)
            return json_response(self, 200 if result.get("ok") else 400, result)

        if parsed.path == "/api/llm/chat":
            try:
                result = proxy_llm_chat(payload)
            except ValueError as exc:
                return json_response(self, 400, {"error": str(exc)})
            except RuntimeError as exc:
                return json_response(self, 502, {"error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"error": str(exc)})
            return json_response(self, 200, result)

        if parsed.path == "/api/crg/build":
            skip_flows = payload.get("skipFlows", True)
            try:
                result = crg_bridge.start_job(root(), "build", skip_flows=bool(skip_flows))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200, result)

        if parsed.path == "/api/crg/update":
            skip_flows = payload.get("skipFlows", True)
            try:
                result = crg_bridge.start_job(root(), "update", skip_flows=bool(skip_flows))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200, result)

        if parsed.path == "/api/crg/embed":
            provider = str(payload.get("provider") or "local")
            model = payload.get("model")
            try:
                result = crg_bridge.start_job(
                    root(),
                    "embed",
                    provider=provider,
                    model=str(model) if model else None,
                )
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200, result)

        if parsed.path == "/api/claude-context/index":
            force = bool(payload.get("force"))
            try:
                return json_response(self, 200, claude_context_bridge.index(root(), force=force))
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/serena/refine":
            hits = payload.get("hits")
            if not isinstance(hits, list):
                return json_response(self, 400, {"error": "hits must be an array"})
            try:
                return json_response(self, 200, serena_bridge.refine_hits(root(), hits))
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/notes/document":
            mode = str(payload.get("mode") or "missing")
            paths = payload.get("paths")
            if paths is not None and not isinstance(paths, list):
                return json_response(self, 400, {"error": "paths must be an array"})
            directory = payload.get("directory")
            if directory is not None and not isinstance(directory, str):
                return json_response(self, 400, {"error": "directory must be a string"})
            llm = payload.get("llm") if isinstance(payload.get("llm"), dict) else {}
            # Prefer client LLM settings; fill model from backends.document if empty.
            # Document reasoning is its own backends field — never inherit chat effort.
            doc_cfg = backends_config.load_backends().get("document") or {}
            llm = {k: v for k, v in llm.items() if k not in ("reasoningEffort", "reasoning_effort")}
            if doc_cfg.get("generator_model") and not llm.get("model"):
                llm = {**llm, "model": doc_cfg["generator_model"]}
            doc_effort = str(doc_cfg.get("reasoning_effort") or "").strip().lower()
            if doc_effort in ("low", "medium", "high"):
                llm = {**llm, "reasoningEffort": doc_effort}
            try:
                result = document_notes.start_document_job(
                    root(),
                    mode=mode,
                    paths=[str(p) for p in paths] if paths else None,
                    directory=directory.strip() if isinstance(directory, str) and directory.strip() else None,
                    llm_settings=llm,
                    llm_chat=proxy_llm_chat,
                )
            except ValueError as exc:
                return json_response(self, 400, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            status = 200 if result.get("ok") else 409
            return json_response(self, status, result)

        if parsed.path == "/api/github/sync":
            types = payload.get("types")
            if types is not None and not isinstance(types, list):
                return json_response(self, 400, {"error": "types must be an array"})
            state = str(payload.get("state") or "all")
            try:
                limit = int(payload.get("limit") or 30)
            except (TypeError, ValueError):
                limit = 30
            try:
                result = github_notes.sync(
                    root(),
                    types=[str(t) for t in types] if types else None,
                    state=state,
                    limit=limit,
                )
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200 if result.get("ok") else 502, result)

        if parsed.path == "/api/digest/startup":
            try:
                result = startup_digest.run(force=bool(payload.get("force")))
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200, result)

        if parsed.path == "/api/digest/summary":
            key = str(payload.get("key") or "")
            summary = payload.get("summary")
            result = startup_digest.attach_summary(key, summary if isinstance(summary, str) else "")
            return json_response(self, 200 if result.get("ok") else 400, result)

        if parsed.path == "/api/git/switch":
            branch = str(payload.get("branch") or "").strip()
            if not branch:
                return json_response(self, 400, {"error": "branch required"})
            stash_if_dirty = bool(payload.get("stashIfDirty") or payload.get("stash_if_dirty"))
            refresh_graph = payload.get("refreshGraph")
            if refresh_graph is None:
                refresh_graph = True
            try:
                # Cache outgoing HEAD graph before leaving the branch.
                cached_before = None
                try:
                    cached_before = branch_cache.save_current(root=root())
                except Exception:  # noqa: BLE001
                    cached_before = None
                result = github_notes.git_switch(root(), branch, stash_if_dirty=stash_if_dirty)
                if result.get("ok") and refresh_graph:
                    graph = branch_cache.after_switch(root=root(), prefer_cache=True)
                    result = {**result, "graph": graph, "cachedBefore": cached_before}
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200 if result.get("ok") else 409, result)

        if parsed.path == "/api/git/stash":
            message = payload.get("message") if isinstance(payload.get("message"), str) else None
            include_untracked = payload.get("includeUntracked")
            if include_untracked is None:
                include_untracked = True
            try:
                result = git_ops.stash(
                    root(),
                    message=message,
                    include_untracked=bool(include_untracked),
                )
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200 if result.get("ok") else 409, result)

        if parsed.path == "/api/git/fetch":
            prune = payload.get("prune")
            if prune is None:
                prune = True
            try:
                result = git_ops.fetch(root(), prune=bool(prune))
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200 if result.get("ok") else 409, result)

        if parsed.path == "/api/git/rebase":
            onto = payload.get("onto") if isinstance(payload.get("onto"), str) else None
            try:
                result = git_ops.rebase(root(), onto=onto)
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200 if result.get("ok") else 409, result)

        if parsed.path == "/api/graphs/cache":
            try:
                result = branch_cache.save_current(root=root())
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200 if result.get("ok") else 400, result)

        if parsed.path == "/api/graphs/restore":
            prefer_cache = payload.get("preferCache")
            if prefer_cache is None:
                prefer_cache = True
            try:
                result = branch_cache.after_switch(root=root(), prefer_cache=bool(prefer_cache))
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200 if result.get("ok") else 400, result)

        if parsed.path == "/api/chats/import":
            source = str(payload.get("source") or "").strip().lower()
            path_key = payload.get("path")
            if path_key is None:
                path_key = ""
            path_key = str(path_key)
            try:
                limit = int(payload.get("limit") or 20)
            except (TypeError, ValueError):
                limit = 20
            try:
                if source == "cursor":
                    result = chat_import.import_cursor(
                        transcripts_dir=payload.get("transcriptsDir") or payload.get("transcripts_dir"),
                        limit=limit,
                        path=path_key,
                        root=root(),
                    )
                elif source == "langsmith":
                    ls = backends_config.load_backends().get("langsmith") or {}
                    api_key = payload.get("apiKey") or payload.get("api_key") or ls.get("api_key")
                    project = payload.get("project") or ls.get("project")
                    result = chat_import.import_langsmith(
                        api_key=api_key if isinstance(api_key, str) else None,
                        project=project if isinstance(project, str) else None,
                        limit=limit,
                        path=path_key,
                        root=root(),
                    )
                else:
                    return json_response(self, 400, {"error": "source must be cursor or langsmith"})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200 if result.get("ok") else 502, result)

        if parsed.path == "/api/langsmith/validate":
            ls = backends_config.load_backends().get("langsmith") or {}
            api_key = payload.get("apiKey") or payload.get("api_key") or ls.get("api_key")
            project = payload.get("project") or ls.get("project")
            try:
                result = langsmith_bridge.validate_langsmith(
                    api_key=api_key if isinstance(api_key, str) else None,
                    project=project if isinstance(project, str) else None,
                )
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200 if result.get("ok") else 502, result)

        if parsed.path == "/api/snapshots":
            name = str(payload.get("name") or "").strip() or "Snapshot"
            crg_st = None
            try:
                crg_st = crg_bridge.status(root())
            except Exception:  # noqa: BLE001
                crg_st = None
            try:
                result = snapshots_store.create_snapshot(name, root=root(), crg_status=crg_st)
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200 if result.get("ok") else 400, result)

        if parsed.path == "/api/snapshots/delete":
            sid = str(payload.get("id") or "").strip()
            if not sid:
                return json_response(self, 400, {"error": "id required"})
            return json_response(self, 200, snapshots_store.delete_snapshot(sid))

        if parsed.path == "/api/notes/restore":
            rev_id = payload.get("id")
            try:
                rev_id = int(rev_id)
            except (TypeError, ValueError):
                return json_response(self, 400, {"error": "id must be an integer"})
            try:
                rev = notes_store.get_revision(rev_id, db_path=notes_db_path())
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            if not rev:
                return json_response(self, 404, {"error": "revision not found"})
            key = rev["key"]
            note = rev.get("note") if isinstance(rev.get("note"), dict) else {}
            # Delete revisions store the pre-delete payload — restore that content.
            restored = {
                "title": note.get("title") or "",
                "body": note.get("body") or "",
            }
            if isinstance(note.get("selection"), dict):
                restored["selection"] = note["selection"]
            if isinstance(note.get("meta"), dict):
                restored["meta"] = note["meta"]
            if isinstance(note.get("github"), dict):
                restored["github"] = note["github"]
            if note.get("kind"):
                restored["kind"] = note["kind"]
            try:
                notes = notes_store.update_notes(
                    notes_path(), upsert={key: restored}, db_path=notes_db_path()
                )
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return json_response(self, 200, {"ok": True, "notes": notes, "restored": rev})

        if parsed.path == "/api/notes/history/delete":
            rev_id = payload.get("id")
            try:
                rev_id = int(rev_id)
            except (TypeError, ValueError):
                return json_response(self, 400, {"error": "id must be an integer"})
            try:
                deleted = notes_store.delete_revision(rev_id, db_path=notes_db_path())
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            if not deleted:
                return json_response(self, 404, {"error": "revision not found"})
            return json_response(self, 200, {"ok": True, "id": rev_id})

        if parsed.path == "/api/chats/restore":
            rev_id = payload.get("id")
            try:
                rev_id = int(rev_id)
            except (TypeError, ValueError):
                return json_response(self, 400, {"error": "id must be an integer"})
            try:
                rev = notes_store.get_chat_revision(rev_id, db_path=notes_db_path())
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            if not rev:
                return json_response(self, 404, {"error": "revision not found"})
            chats = notes_store.ensure_chats_db(chats_path(), db_path=notes_db_path())
            chats = notes_store.restore_chat_revision_into(chats, rev)
            try:
                revisions = notes_store.save_chats_with_history(
                    chats_path(), chats, db_path=notes_db_path(), mode="replace"
                )
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            chats = notes_store.load_chats_from_db(
                db_path=notes_db_path(),
                cursor_limit=notes_store.CURSOR_HOT_LIMIT,
                cursor_project=cursor_project_slug(),
            )
            return json_response(
                self,
                200,
                {"ok": True, "chats": chats, "restored": rev, "revisions": revisions},
            )

        json_response(self, 404, {"error": "not found"})

    def do_PUT(self) -> None:
        if self._reject_foreign():
            return
        parsed = urlparse(self.path)
        try:
            raw = read_body(self)
            payload = json.loads(raw.decode("utf-8") or "{}")
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            return json_response(self, 400, {"error": f"bad json: {exc}"})

        if parsed.path == "/api/notes":
            upsert = payload.get("upsert")
            remove = payload.get("remove")
            if upsert is not None or remove is not None:
                if not isinstance(upsert or {}, dict) or not isinstance(remove or [], list):
                    return json_response(self, 400, {"error": "upsert must be an object, remove an array"})
                try:
                    notes = notes_store.update_notes(
                        notes_path(),
                        upsert=stamp_notes_document(upsert or {}),
                        remove=[str(k) for k in remove or []],
                        db_path=notes_db_path(),
                    )
                except OSError as exc:
                    return json_response(self, 500, {"error": str(exc)})
                return json_response(self, 200, {"ok": True, "notes": notes})
            notes = payload.get("notes")
            if not isinstance(notes, dict):
                return json_response(self, 400, {"error": "notes must be an object"})
            notes = stamp_notes_document(notes)
            try:
                revisions = notes_store.save_notes_with_history(
                    notes_path(), notes, db_path=notes_db_path()
                )
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return json_response(self, 200, {"ok": True, "revisions": revisions, "notes": notes})

        if parsed.path == "/api/backends":
            backends = payload.get("backends")
            if not isinstance(backends, dict):
                return json_response(self, 400, {"error": "backends must be an object"})
            try:
                saved = backends_config.merge_backends_update(backends)
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return json_response(self, 200, {"ok": True, "backends": backends_config.public_backends(saved)})

        if parsed.path == "/api/chats":
            chats = payload.get("chats")
            if not isinstance(chats, dict):
                return json_response(self, 400, {"error": "chats must be an object"})
            chats = stamp_chats_document(chats)
            mode = str(payload.get("mode") or "upsert-app").strip().lower()
            try:
                revisions = notes_store.save_chats_with_history(
                    chats_path(), chats, db_path=notes_db_path(), mode=mode
                )
                saved = notes_store.load_chats_from_db(
                    db_path=notes_db_path(),
                    cursor_limit=notes_store.CURSOR_HOT_LIMIT,
                    cursor_project=cursor_project_slug(),
                )
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return json_response(
                self,
                200,
                {"ok": True, "revisions": revisions, "chats": saved, "storage": "sqlite"},
            )

        if parsed.path == "/api/file":
            rel = payload.get("path")
            content = payload.get("content")
            if not isinstance(rel, str) or not isinstance(content, str):
                return json_response(self, 400, {"error": "path and content required"})
            if len(content.encode("utf-8")) > MAX_FILE_BYTES:
                return json_response(self, 413, {"error": "content too large"})
            path = safe_resolve(rel)
            if path is None:
                return json_response(self, 400, {"error": "invalid path"})
            if any(part.lower() == ".git" for part in path.relative_to(root()).parts):
                return json_response(self, 403, {"error": "writes under .git are not allowed"})
            if path.exists() and not path.is_file():
                return json_response(self, 400, {"error": "not a file"})
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content, encoding="utf-8", newline="\n")
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return json_response(self, 200, {"ok": True, "path": rel})

        json_response(self, 404, {"error": "not found"})

    def serve_static(self, url_path: str) -> None:
        if url_path in ("", "/"):
            url_path = "/index.html"
        rel = unquote(url_path.lstrip("/")).replace("\\", "/")
        if ".." in rel.split("/") or ":" in rel or rel.startswith("/"):
            self.send_error(400)
            return

        # Only the built app is public: the tool dir holds backends.json (secrets) and workspaces/.
        candidates = []
        dist = (TOOL_DIR / "dist").resolve()
        if dist.is_dir():
            candidates.append((dist, dist / rel))
        if rel == "index.html":
            candidates.append((TOOL_DIR, TOOL_DIR / rel))

        file_path = None
        for base, cand in candidates:
            resolved = cand.resolve()
            try:
                resolved.relative_to(base)
            except ValueError:
                continue
            if resolved.is_file():
                file_path = resolved
                break
        if file_path is None and rel == "index.html":
            # Prefer built app; fall back to Vite index is not runnable from server alone
            self.send_error(404, "Run npm run build, or use npm run dev with python server.py")
            return
        if file_path is None:
            self.send_error(404)
            return

        ctype = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def _free_listen_port(port: int) -> int:
    """Stop anything already listening on `port`. Returns how many PIDs we tried to kill."""
    before = _pids_on_port(port)
    if not before:
        return 0
    for pid in before:
        _kill_pid(pid)
    return len(before)


def _pids_on_port(port: int) -> set[int]:
    if os.name == "nt":
        try:
            out = subprocess.check_output(["netstat", "-ano"], text=True, errors="replace")
        except (OSError, subprocess.CalledProcessError):
            return set()
        needle = f":{port}"
        pids: set[int] = set()
        for line in out.splitlines():
            if "LISTENING" not in line.upper() or needle not in line:
                continue
            parts = line.split()
            addr = next((p for p in parts if needle in p), "")
            if not (addr.endswith(needle) or addr.rstrip("]").endswith(needle)):
                continue
            try:
                pids.add(int(parts[-1]))
            except (ValueError, IndexError):
                continue
        return {p for p in pids if p > 0}
    pids: set[int] = set()
    try:
        out = subprocess.check_output(
            ["lsof", f"-tiTCP:{port}", "-sTCP:LISTEN"],
            text=True,
            errors="replace",
            stderr=subprocess.DEVNULL,
        )
        for tok in out.split():
            try:
                pids.add(int(tok))
            except ValueError:
                continue
    except (OSError, subprocess.CalledProcessError):
        pass
    return pids


def _kill_pid(pid: int) -> None:
    if pid <= 0 or pid == os.getpid():
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                check=False,
                capture_output=True,
            )
        else:
            os.kill(pid, 15)
    except OSError:
        pass


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--root", type=Path, default=None, help="Override scanned repo root")
    parser.add_argument(
        "--replace",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Kill any existing listener on --port before binding (default: on)",
    )
    args = parser.parse_args()
    if args.host not in ("0.0.0.0", "::", ""):
        EXTRA_ALLOWED_HOSTS.add(_hostname(args.host))
    for extra in (os.environ.get("CODEBASE_GRAPH_ALLOWED_HOSTS") or "").split(","):
        if extra.strip():
            EXTRA_ALLOWED_HOSTS.add(_hostname(extra.strip()))
    if args.replace:
        freed = _free_listen_port(args.port)
        if freed:
            print(f"Replaced {freed} existing listener(s) on port {args.port}")
    legacy = workspace_mod.migrate_legacy()
    if legacy.get("moved"):
        print(f"Migrated tool-root store -> workspaces/{legacy.get('slug')}")
    if legacy.get("errors"):
        print(f"warning: migrate leftover: {legacy['errors']}", file=sys.stderr)
    if args.root:
        try:
            workspace_mod.activate(args.root.resolve())
        except ValueError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1

    class ExclusiveHTTPServer(ThreadingHTTPServer):
        # Windows SO_REUSEADDR otherwise lets multiple servers "listen" on the same port.
        allow_reuse_address = False

    try:
        httpd = ExclusiveHTTPServer((args.host, args.port), Handler)
    except OSError as exc:
        print(
            f"error: cannot bind {args.host}:{args.port} — {exc}\n"
            f"  Tip: python scripts/stop_servers.py --api   # or: npm run stop",
            file=sys.stderr,
        )
        return 1
    print(f"Codebase Graph server on http://{args.host}:{args.port}")
    print(f"Repo root: {root()}")
    print(f"Workspace: {workspace_mod.get().dir}")
    print(f"Notes: {notes_path()}")
    print(f"SQLite: {notes_db_path()} (notes + chats)")
    try:
        mig = notes_store.migrate_chats_json_to_db(chats_path(), db_path=notes_db_path())
        print(
            f"Chats: sqlite ({mig.get('threadCount', 0)} threads"
            + (f", migrated {mig.get('migrated', 0)}" if mig.get("migrated") else "")
            + ")"
        )
    except OSError as exc:
        print(f"Chats: migrate failed ({exc}) — {chats_path()}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
