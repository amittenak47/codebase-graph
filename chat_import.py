"""Import Cursor agent transcripts and LangSmith runs into chats.json (byPath).

Cursor JSONL shape (agent transcripts):
  {"role":"user"|"assistant","message":{"content":[{"type":"text","text":"..."},{"type":"tool_use",...}]}}

Storage is path-keyed under chats.json in this tool directory — not tied to the
scanned repo's git branch.
"""

from __future__ import annotations

import json
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import notes_store

TOOL_DIR = Path(__file__).resolve().parent
CHATS_PATH = TOOL_DIR / "chats.json"
NOTES_DB_PATH = notes_store.NOTES_DB_PATH

_TS_RE = re.compile(r"<timestamp>\s*(.*?)\s*</timestamp>", re.I | re.S)
_QUERY_RE = re.compile(r"<user_query>\s*(.*?)\s*</user_query>", re.I | re.S)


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


def _all_external_ids(chats: dict[str, Any]) -> dict[str, tuple[str, int]]:
    """Map externalId -> (path_key, index) for upsert-on-reimport."""
    found: dict[str, tuple[str, int]] = {}
    by_path = chats.get("byPath") or {}
    if not isinstance(by_path, dict):
        return found
    for path_key, lst in by_path.items():
        if not isinstance(lst, list):
            continue
        for i, t in enumerate(lst):
            if isinstance(t, dict):
                eid = t.get("externalId")
                if isinstance(eid, str) and eid and eid not in found:
                    found[eid] = (str(path_key), i)
    return found


def _extract_timestamp(text: str) -> str | None:
    m = _TS_RE.search(text or "")
    return m.group(1).strip() if m else None


def _clean_user_text(text: str) -> str:
    raw = text or ""
    m = _QUERY_RE.search(raw)
    if m:
        return m.group(1).strip()
    cleaned = _TS_RE.sub("", raw).strip()
    return cleaned or raw.strip()


def _title_from_text(text: str, fallback: str) -> str:
    line = (text or "").strip().splitlines()[0] if text else ""
    line = re.sub(r"\s+", " ", line).strip()
    if not line:
        return fallback
    return (line[:72] + ("…" if len(line) > 72 else "")) or fallback


def _parse_content_parts(content: Any) -> tuple[str, list[dict[str, Any]], dict[str, Any]]:
    """Return (text, tools, meta) from Cursor message.content."""
    tools: list[dict[str, Any]] = []
    texts: list[str] = []
    meta: dict[str, Any] = {}

    if content is None:
        return "", tools, meta
    if isinstance(content, str):
        return content, tools, meta
    if isinstance(content, dict):
        # Nested {content: ...} or single part
        if "text" in content or content.get("type") == "text":
            content = [content]
        elif "content" in content:
            return _parse_content_parts(content.get("content"))
        else:
            meta["unparsed"] = content
            return "", tools, meta
    if not isinstance(content, list):
        return str(content), tools, meta

    for part in content:
        if isinstance(part, str):
            if part.strip():
                texts.append(part.strip())
            continue
        if not isinstance(part, dict):
            continue
        ptype = part.get("type")
        if ptype == "text" or (part.get("text") and ptype not in ("tool_use", "tool_result", "thinking")):
            t = part.get("text") or part.get("content")
            if t:
                texts.append(str(t))
        elif ptype == "tool_use" or (part.get("name") and "input" in part):
            tools.append(
                {
                    "id": part.get("id"),
                    "name": part.get("name") or "tool",
                    "input": part.get("input") if "input" in part else part.get("arguments"),
                }
            )
        elif ptype == "tool_result":
            tools.append(
                {
                    "id": part.get("tool_use_id") or part.get("id"),
                    "name": part.get("name") or "tool_result",
                    "output": part.get("content") or part.get("output") or part.get("result"),
                    "isResult": True,
                }
            )
        elif ptype == "thinking":
            think = part.get("thinking") or part.get("text") or part.get("content")
            if think:
                meta.setdefault("thinking", [])
                if isinstance(meta["thinking"], list):
                    meta["thinking"].append(str(think)[:4000])
        else:
            # Preserve unknown part keys for the eye/meta panel
            meta.setdefault("extraParts", []).append(part)
    return "\n\n".join(texts).strip(), tools, meta


def _event_to_messages(ev: dict[str, Any]) -> list[dict[str, Any]]:
    """Expand one JSONL event into one or more stored chat messages."""
    role = ev.get("role") or ev.get("type")
    if role not in ("user", "assistant", "system", "tool"):
        return []

    msg_obj = ev.get("message")
    content = ev.get("content")
    if content is None and isinstance(msg_obj, dict):
        content = msg_obj.get("content")
    elif content is None and isinstance(msg_obj, str):
        content = msg_obj
    elif content is None:
        content = ev.get("text")

    text, tools, meta = _parse_content_parts(content)
    at = _extract_timestamp(text) if isinstance(text, str) else None
    if role == "user":
        text = _clean_user_text(text)

    # Carry leftover event keys (except bulky/message) into meta for the eye icon.
    for k, v in ev.items():
        if k in ("role", "type", "content", "text", "message", "tool_calls"):
            continue
        if v is not None:
            meta.setdefault("event", {})[k] = v

    out: list[dict[str, Any]] = []
    if text or role == "user" or (tools and role == "assistant"):
        out.append(
            {
                "role": str(role),
                "content": text if text or role != "assistant" else "",
                **({"at": at} if at else {}),
                **({"meta": meta} if meta else {}),
                **({"tools": tools} if tools else {}),
            }
        )

    if ev.get("tool_calls") and isinstance(ev["tool_calls"], list):
        # Attach OpenAI-style tool_calls onto the last assistant message when present.
        extra_tools = []
        for tc in ev["tool_calls"]:
            if isinstance(tc, dict):
                extra_tools.append(
                    {
                        "name": tc.get("name") or "tool",
                        "input": tc.get("input") or tc.get("arguments") or tc.get("function"),
                        "id": tc.get("id"),
                    }
                )
        if extra_tools:
            if out and out[-1].get("role") == "assistant":
                merged = list(out[-1].get("tools") or []) + extra_tools
                out[-1]["tools"] = merged
            else:
                out.append({"role": "assistant", "content": "", "tools": extra_tools})
    return out


def _parse_transcript_jsonl(path: Path, *, external_id: str) -> dict[str, Any] | None:
    messages: list[dict[str, Any]] = []
    title = path.stem[:80]
    first_user = ""
    first_at = ""
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None

    mtime = None
    try:
        mtime = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc).replace(microsecond=0)
        mtime = mtime.isoformat().replace("+00:00", "Z")
    except OSError:
        mtime = _utc_now()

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
        if isinstance(ev.get("title"), str) and ev["title"].strip():
            title = ev["title"].strip()[:120]
        for msg in _event_to_messages(ev):
            messages.append(msg)
            if not first_user and msg.get("role") == "user" and msg.get("content"):
                first_user = str(msg["content"])
                first_at = msg.get("at") or ""

    if not messages:
        return None

    if first_user:
        title = _title_from_text(first_user, title)

    updated = first_at or mtime or _utc_now()
    display_title = title
    if first_at:
        # Keep title readable; timestamp shown separately in the UI.
        display_title = title

    return {
        "id": _new_id(),
        "title": display_title or "Imported Cursor thread",
        "source": "cursor",
        "externalId": external_id,
        "createdAt": first_at or mtime or _utc_now(),
        "updatedAt": updated,
        "messages": messages,
        "trace": {
            "runs": [],
            "tool_calls": [
                tc
                for m in messages
                for tc in (m.get("tools") or [])
                if isinstance(tc, dict)
            ],
        },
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
    known = _all_external_ids(chats)
    imported = 0
    skipped = 0
    updated = 0
    for fp in files[:limit]:
        try:
            eid = f"cursor:{fp.resolve().as_posix()}"
        except OSError:
            eid = f"cursor:{fp.as_posix()}"
        thread = _parse_transcript_jsonl(fp, external_id=eid)
        if not thread:
            continue
        if eid in known:
            # Refresh content in place so format fixes apply on re-import.
            home, idx = known[eid]
            home_list = _ensure_path_threads(chats, home)
            if 0 <= idx < len(home_list):
                prev = home_list[idx] if isinstance(home_list[idx], dict) else {}
                thread["id"] = prev.get("id") or thread["id"]
                home_list[idx] = thread
                updated += 1
            else:
                skipped += 1
            continue
        threads.insert(0, thread)
        known[eid] = (path_key, 0)
        # Shift indices for this path after insert
        for k, (pk, i) in list(known.items()):
            if pk == path_key and k != eid:
                known[k] = (pk, i + 1)
        imported += 1

    chats["byPath"][path_key] = threads[:200]
    notes_store.save_chats_with_history(CHATS_PATH, chats, db_path=NOTES_DB_PATH)
    return {
        "ok": True,
        "imported": imported,
        "updated": updated,
        "skipped": skipped,
        "path": path_key,
        "chats": chats,
        "scanned": len(files),
    }


def import_langsmith(
    *,
    api_key: str | None = None,
    project: str | None = None,
    limit: int = 20,
    path: str = "",
) -> dict[str, Any]:
    import langsmith_bridge

    key = (api_key or os.environ.get("LANGSMITH_API_KEY") or "").strip()
    project_name = (project or os.environ.get("LANGSMITH_PROJECT") or "").strip()
    if not key:
        return {"ok": False, "error": "LANGSMITH_API_KEY not set"}
    if not project_name:
        return {"ok": False, "error": "LANGSMITH_PROJECT not set"}

    queried = langsmith_bridge.query_runs(api_key=key, project_name=project_name, limit=limit)
    if not queried.get("ok"):
        return {"ok": False, "error": queried.get("error") or "LangSmith query failed"}
    runs = queried.get("runs") or []

    chats = notes_store.load_chats_file(CHATS_PATH)
    path_key = path if isinstance(path, str) else ""
    threads = _ensure_path_threads(chats, path_key)
    known = _all_external_ids(chats)
    imported = 0
    skipped = 0
    for run in runs[:limit]:
        if not isinstance(run, dict):
            continue
        rid = str(run.get("id") or "")
        if not rid:
            rid = _new_id()
        eid = f"langsmith:{rid}"
        if eid in known:
            skipped += 1
            continue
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
        start = run.get("start_time")
        thread = {
            "id": _new_id(),
            "title": _title_from_text(messages[0].get("content") if messages else "", f"LS: {name}")[:120],
            "source": "langsmith",
            "externalId": eid,
            "createdAt": start or _utc_now(),
            "updatedAt": start or _utc_now(),
            "messages": [
                {**m, **({"at": start} if start and "at" not in m else {})} for m in messages
            ],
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
        known[eid] = (path_key, 0)
        imported += 1

    chats["byPath"][path_key] = threads[:200]
    notes_store.save_chats_with_history(CHATS_PATH, chats, db_path=NOTES_DB_PATH)
    return {
        "ok": True,
        "imported": imported,
        "skipped": skipped,
        "path": path_key,
        "chats": chats,
        "project": queried.get("project") or project_name,
    }
