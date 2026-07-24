#!/usr/bin/env python3
"""Local server for Codebase Graph: static files + sandboxed file/notes/chats/LLM API.

Usage:
  python generate.py --root /path/to/repo
  python server.py                 # http://127.0.0.1:8765
  python server.py --port 8765

Serves:
  GET/PUT  /api/file?path=rel/path
  GET      /api/media?path=rel/path   # binary images for Overview preview
  GET/PUT  /api/notes
  GET/PUT  /api/chats
  POST     /api/llm/chat
  GET      /api/meta
  GET      /api/crg/status
  POST     /api/crg/build
  POST     /api/crg/update
  GET      /api/crg/impact?path=
  GET      /api/crg/query?pattern=&symbol=
  GET      /api/crg/relations?path=
  GET      /api/crg/context?path=
  GET      /api/crg/symbols?path=          # Overview function/class blocks
  GET      /api/crg/search?q=&kind=&limit= # Symbol FTS (Phase 2)
  GET      /api/crg/trace?symbol=          # Callers/callees (Phase 3)
  Static:  ./dist if present, else project root (and Vite proxies /api in dev)
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import subprocess
import sys
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

import crg_bridge

TOOL_DIR = Path(__file__).resolve().parent
MAX_FILE_BYTES = 2_000_000
MAX_MEDIA_BYTES = 25_000_000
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
LLM_TIMEOUT_SEC = 120


def load_root() -> Path:
    data_path = TOOL_DIR / "data.json"
    if data_path.is_file():
        try:
            payload = json.loads(data_path.read_text(encoding="utf-8"))
            rp = payload.get("root_path")
            if rp:
                root = Path(rp).resolve()
                if root.is_dir():
                    return root
        except (OSError, json.JSONDecodeError):
            pass
    return TOOL_DIR.resolve()


ROOT = load_root()
NOTES_PATH = TOOL_DIR / "notes.json"
CHATS_PATH = TOOL_DIR / "chats.json"


def safe_resolve(rel: str) -> Path | None:
    rel = (rel or "").replace("\\", "/").lstrip("/")
    if rel in ("", "."):
        return ROOT
    if ".." in rel.split("/"):
        return None
    candidate = (ROOT / rel).resolve()
    try:
        candidate.relative_to(ROOT)
    except ValueError:
        return None
    return candidate


def json_response(handler: BaseHTTPRequestHandler, status: int, payload: dict) -> None:
    body = json.dumps(payload).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    handler.wfile.write(body)


def read_body(handler: BaseHTTPRequestHandler) -> bytes:
    length = int(handler.headers.get("Content-Length") or 0)
    if length <= 0:
        return b""
    if length > MAX_FILE_BYTES * 2:
        raise ValueError("body too large")
    return handler.rfile.read(length)


def proxy_llm_chat(payload: dict) -> dict:
    provider = (payload.get("provider") or "openai").strip().lower()
    base = (payload.get("baseUrl") or "").rstrip("/")
    api_key = payload.get("apiKey") or ""
    model = payload.get("model") or ""
    messages = payload.get("messages")
    if not isinstance(messages, list) or not messages:
        raise ValueError("messages required")
    if not model:
        raise ValueError("model required")
    if not base:
        raise ValueError("baseUrl required")

    if provider == "ollama":
        url = f"{base}/api/chat"
        body = json.dumps(
            {
                "model": model,
                "messages": messages,
                "stream": False,
            }
        ).encode("utf-8")
        headers = {"Content-Type": "application/json"}
    else:
        # OpenAI-compatible chat completions
        url = f"{base}/chat/completions" if base.endswith("/v1") else f"{base}/v1/chat/completions"
        if base.endswith("/chat/completions"):
            url = base
        body = json.dumps(
            {
                "model": model,
                "messages": messages,
                "temperature": 0.3,
            }
        ).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=LLM_TIMEOUT_SEC) as resp:
            raw = resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:800]
        raise RuntimeError(f"LLM HTTP {exc.code}: {detail or exc.reason}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"LLM unreachable: {exc.reason}") from exc

    data = json.loads(raw)
    if provider == "ollama":
        msg = (data.get("message") or {}).get("content") or ""
        return {"content": msg, "raw": data}
    choices = data.get("choices") or []
    if not choices:
        raise RuntimeError("LLM returned no choices")
    content = ((choices[0].get("message") or {}).get("content")) or ""
    return {"content": content, "raw": data}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/meta":
            data = {}
            dp = TOOL_DIR / "data.json"
            if dp.is_file():
                try:
                    data = json.loads(dp.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    pass
            return json_response(
                self,
                200,
                {
                    "root_path": str(ROOT),
                    "root_name": data.get("root_name") or ROOT.name,
                    "stats": data.get("stats"),
                    "generated_at": data.get("generated_at"),
                },
            )

        if parsed.path == "/api/notes":
            if NOTES_PATH.is_file():
                try:
                    notes = json.loads(NOTES_PATH.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError) as exc:
                    return json_response(self, 500, {"error": str(exc)})
            else:
                notes = {}
            return json_response(self, 200, {"notes": notes})

        if parsed.path == "/api/chats":
            if CHATS_PATH.is_file():
                try:
                    chats = json.loads(CHATS_PATH.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError) as exc:
                    return json_response(self, 500, {"error": str(exc)})
            else:
                chats = {"byPath": {}}
            return json_response(self, 200, {"chats": chats})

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
                raw = path.read_bytes()
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            if len(raw) > MAX_MEDIA_BYTES:
                return json_response(self, 413, {"error": "image too large to preview"})
            ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
            if path.suffix.lower() == ".svg":
                ctype = "image/svg+xml"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "private, max-age=60")
            self.end_headers()
            self.wfile.write(raw)
            return

        if parsed.path == "/api/crg/status":
            try:
                payload = crg_bridge.status(ROOT)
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
                return json_response(self, 200, crg_bridge.impact(ROOT, rel, depth=depth))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/crg/query":
            qs = parse_qs(parsed.query)
            pattern = unquote((qs.get("pattern") or [""])[0])
            symbol = unquote((qs.get("symbol") or qs.get("target") or [""])[0])
            try:
                return json_response(self, 200, crg_bridge.query(ROOT, pattern, symbol))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/crg/relations":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            try:
                return json_response(self, 200, crg_bridge.one_hop_file_edges(ROOT, rel))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/crg/context":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            try:
                text = crg_bridge.compact_context_for_ai(ROOT, rel)
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200, {"ok": True, "path": rel, "context": text})

        if parsed.path == "/api/crg/symbols":
            qs = parse_qs(parsed.query)
            rel = unquote((qs.get("path") or [""])[0])
            with_body = (qs.get("body") or ["1"])[0] not in ("0", "false", "no")
            try:
                if with_body:
                    payload = crg_bridge.blocks_for_file(ROOT, rel)
                else:
                    payload = crg_bridge.symbols_for_file(ROOT, rel)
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
                    self, 200, crg_bridge.search_symbols(ROOT, q, kind=kind, limit=limit)
                )
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        if parsed.path == "/api/crg/trace":
            qs = parse_qs(parsed.query)
            symbol = unquote((qs.get("symbol") or qs.get("target") or [""])[0])
            try:
                return json_response(self, 200, crg_bridge.trace_symbol(ROOT, symbol))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})

        return self.serve_static(parsed.path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        try:
            raw = read_body(self)
            payload = json.loads(raw.decode("utf-8") or "{}")
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            return json_response(self, 400, {"error": f"bad json: {exc}"})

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
                result = crg_bridge.start_job(ROOT, "build", skip_flows=bool(skip_flows))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200, result)

        if parsed.path == "/api/crg/update":
            skip_flows = payload.get("skipFlows", True)
            try:
                result = crg_bridge.start_job(ROOT, "update", skip_flows=bool(skip_flows))
            except FileNotFoundError as exc:
                return json_response(self, 503, {"ok": False, "error": str(exc)})
            except Exception as exc:  # noqa: BLE001
                return json_response(self, 500, {"ok": False, "error": str(exc)})
            return json_response(self, 200, result)

        json_response(self, 404, {"error": "not found"})

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        try:
            raw = read_body(self)
            payload = json.loads(raw.decode("utf-8") or "{}")
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            return json_response(self, 400, {"error": f"bad json: {exc}"})

        if parsed.path == "/api/notes":
            notes = payload.get("notes")
            if not isinstance(notes, dict):
                return json_response(self, 400, {"error": "notes must be an object"})
            try:
                NOTES_PATH.write_text(json.dumps(notes, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return json_response(self, 200, {"ok": True})

        if parsed.path == "/api/chats":
            chats = payload.get("chats")
            if not isinstance(chats, dict):
                return json_response(self, 400, {"error": "chats must be an object"})
            try:
                CHATS_PATH.write_text(json.dumps(chats, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            except OSError as exc:
                return json_response(self, 500, {"error": str(exc)})
            return json_response(self, 200, {"ok": True})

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
        rel = unquote(url_path.lstrip("/"))
        if ".." in rel.split("/"):
            self.send_error(400)
            return

        dist = TOOL_DIR / "dist"
        candidates = []
        if dist.is_dir():
            candidates.append(dist / rel)
        candidates.append(TOOL_DIR / rel)

        file_path = next((p for p in candidates if p.is_file()), None)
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


def main() -> int:
    global ROOT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--root", type=Path, default=None, help="Override scanned repo root")
    args = parser.parse_args()
    if args.root:
        ROOT = args.root.resolve()
    else:
        ROOT = load_root()

    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Codebase Graph server on http://{args.host}:{args.port}")
    print(f"Repo root: {ROOT}")
    print(f"Notes: {NOTES_PATH}")
    print(f"Chats: {CHATS_PATH}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
