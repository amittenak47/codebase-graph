"""Import Cursor agent transcripts and LangSmith runs into chats.json (byPath)."""

from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import notes_store

TOOL_DIR = Path(__file__).resolve().parent
CHATS_PATH = TOOL_DIR / "chats.json"
NOTES_DB_PATH = notes_store.NOTES_DB_PATH


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _new_id() -> str:
    return uuid.uuid4().hex[:12]


def _ensure_path_threads(chats: dict[str, Any], path_key: str) -> list[dict[str, Any]]:
    by_path = chats.setdefault("byPath", {})
    if not isinstance(by_path, dict):
        chats["byPath"] = {}
        by_path = chats["byPath"]
    threads = by_path.get(path_key)
    if not isinstance(threads, list):
        threads = []
        by_path[path_key] = threads
    return threads


def _parse_transcript_jsonl(path: Path) -> dict[str, Any] | None:
    messages: list[dict[str, Any]] = []
    tool_calls: list[dict[str, Any]] = []
    runs: list[dict[str, Any]] = []
    title = path.stem[:80]
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(ev, dict):
            continue
        role = ev.get("role") or ev.get("type")
        content = ev.get("content") or ev.get("text") or ev.get("message")
        if isinstance(content, list):
            parts = []
            for part in content:
                if isinstance(part, dict):
                    if part.get("type") == "tool_use" or part.get("name"):
                        tool_calls.append(
                            {
                                "name": part.get("name") or "tool",
                                "input": part.get("input") or part.get("arguments"),
                                "id": part.get("id"),
                            }
                        )
                    t = part.get("text") or part.get("content")
                    if t:
                        parts.append(str(t))
                elif isinstance(part, str):
                    parts.append(part)
            content = "\n".join(parts)
        if role in ("user", "assistant", "system", "tool") and content:
            messages.append({"role": str(role), "content": str(content)})
        if ev.get("tool_calls"):
            for tc in ev["tool_calls"] if isinstance(ev["tool_calls"], list) else []:
                if isinstance(tc, dict):
                    tool_calls.append(tc)
        if ev.get("type") in ("tool_call", "tool_result", "thinking"):
            runs.append({"type": ev.get("type"), "data": ev})
        if isinstance(ev.get("title"), str) and ev["title"].strip():
            title = ev["title"].strip()[:120]
    if not messages and not tool_calls:
        return None
    return {
        "id": _new_id(),
        "title": title or "Imported Cursor thread",
        "source": "cursor",
        "updatedAt": _utc_now(),
        "messages": messages,
        "trace": {"runs": runs, "tool_calls": tool_calls},
    }


def import_cursor(
    *,
    transcripts_dir: str | None = None,
    limit: int = 20,
    path: str = "",
) -> dict[str, Any]:
    """Import Cursor JSONL transcripts into chats byPath[path] (default repo-root "")."""
    roots: list[Path] = []
    if transcripts_dir:
        roots.append(Path(transcripts_dir).expanduser())
    else:
        cursor_projects = Path.home() / ".cursor" / "projects"
        if cursor_projects.is_dir():
            for proj in sorted(cursor_projects.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
                cand = proj / "agent-transcripts"
                if cand.is_dir():
                    roots.append(cand)
                    if len(roots) >= 5:
                        break
    files: list[Path] = []
    for root in roots:
        if not root.is_dir():
            continue
        for p in sorted(root.rglob("*.jsonl"), key=lambda x: x.stat().st_mtime, reverse=True):
            files.append(p)
            if len(files) >= limit:
                break
        if len(files) >= limit:
            break

    chats = notes_store.load_chats_file(CHATS_PATH)
    path_key = path if isinstance(path, str) else ""
    threads = _ensure_path_threads(chats, path_key)
    imported = 0
    for fp in files[:limit]:
        thread = _parse_transcript_jsonl(fp)
        if not thread:
            continue
        threads.insert(0, thread)
        imported += 1

    chats["byPath"][path_key] = threads[:200]
    notes_store.save_chats_with_history(CHATS_PATH, chats, db_path=NOTES_DB_PATH)
    return {"ok": True, "imported": imported, "path": path_key, "chats": chats, "scanned": len(files)}


def import_langsmith(
    *,
    api_key: str | None = None,
    project: str | None = None,
    limit: int = 20,
    path: str = "",
) -> dict[str, Any]:
    key = (api_key or os.environ.get("LANGSMITH_API_KEY") or "").strip()
    project_name = (project or os.environ.get("LANGSMITH_PROJECT") or "").strip()
    if not key:
        return {"ok": False, "error": "LANGSMITH_API_KEY not set"}
    if not project_name:
        return {"ok": False, "error": "LANGSMITH_PROJECT not set"}

    url = "https://api.smith.langchain.com/runs/query"
    body = json.dumps(
        {
            "project_name": project_name,
            "limit": min(limit, 50),
            "select": ["id", "name", "inputs", "outputs", "start_time", "end_time", "error", "extra"],
        }
    ).encode("utf-8")
    req = Request(
        url,
        data=body,
        headers={"Content-Type": "application/json", "x-api-key": key},
        method="POST",
    )
    try:
        with urlopen(req, timeout=60) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as exc:
        return {"ok": False, "error": str(exc)}

    runs = payload.get("runs") if isinstance(payload, dict) else None
    if not isinstance(runs, list):
        runs = payload if isinstance(payload, list) else []

    chats = notes_store.load_chats_file(CHATS_PATH)
    path_key = path if isinstance(path, str) else ""
    threads = _ensure_path_threads(chats, path_key)
    imported = 0
    for run in runs[:limit]:
        if not isinstance(run, dict):
            continue
        rid = str(run.get("id") or _new_id())
        name = str(run.get("name") or "LangSmith run")
        inputs = run.get("inputs") or {}
        outputs = run.get("outputs") or {}
        messages: list[dict[str, Any]] = []
        if isinstance(inputs, dict):
            q = inputs.get("input") or inputs.get("question") or inputs.get("messages")
            if isinstance(q, str) and q.strip():
                messages.append({"role": "user", "content": q})
            elif isinstance(q, list):
                for m in q:
                    if isinstance(m, dict) and m.get("content"):
                        messages.append(
                            {"role": m.get("role") or "user", "content": str(m.get("content"))}
                        )
        if isinstance(outputs, dict):
            a = outputs.get("output") or outputs.get("answer") or outputs.get("content")
            if isinstance(a, str) and a.strip():
                messages.append({"role": "assistant", "content": a})
        if not messages:
            messages = [
                {"role": "user", "content": json.dumps(inputs, ensure_ascii=False)[:4000]},
                {"role": "assistant", "content": json.dumps(outputs, ensure_ascii=False)[:4000]},
            ]
        thread = {
            "id": _new_id(),
            "title": f"LS: {name}"[:120],
            "source": "langsmith",
            "updatedAt": _utc_now(),
            "messages": messages,
            "trace": {
                "runs": [
                    {
                        "id": rid,
                        "name": name,
                        "start_time": run.get("start_time"),
                        "error": run.get("error"),
                    }
                ],
                "tool_calls": [],
                "raw": {"inputs": inputs, "outputs": outputs, "extra": run.get("extra")},
            },
        }
        threads.insert(0, thread)
        imported += 1

    chats["byPath"][path_key] = threads[:200]
    notes_store.save_chats_with_history(CHATS_PATH, chats, db_path=NOTES_DB_PATH)
    return {"ok": True, "imported": imported, "path": path_key, "chats": chats}
