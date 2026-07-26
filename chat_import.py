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


def _attach_git(thread: dict[str, Any], root: str | Path | None) -> dict[str, Any]:
    if not root or not isinstance(thread, dict):
        return thread
    try:
        import git_ops

        ref = git_ops.git_ref(Path(root))
        if ref.get("commit") or ref.get("branch"):
            return {
                **thread,
                "git": {"branch": ref.get("branch") or "", "commit": ref.get("commit") or ""},
            }
    except Exception:  # noqa: BLE001
        pass
    return thread


def _load_chats_doc() -> dict:
    """Full HEAD document for import mutate/replace (not the UI hot set)."""
    return notes_store.ensure_chats_db(
        CHATS_PATH, db_path=NOTES_DB_PATH, cursor_limit=None
    )

_TS_RE = re.compile(r"<timestamp>\s*(.*?)\s*</timestamp>", re.I | re.S)
_QUERY_RE = re.compile(r"<user_query>\s*(.*?)\s*</user_query>", re.I | re.S)


def path_to_cursor_slug(path: str | Path) -> str:
    """Encode an absolute path the way Cursor names ~/.cursor/projects/<slug>."""
    raw = str(Path(path).expanduser().resolve()).replace("\\", "/")
    while "//" in raw:
        raw = raw.replace("//", "/")
    if len(raw) >= 2 and raw[1] == ":":
        raw = raw[0].lower() + raw[2:]
    raw = raw.lstrip("/")
    return raw.replace("/", "-")


def cursor_transcript_dirs_for_root(root: str | Path) -> list[Path]:
    """Return agent-transcripts dirs under ~/.cursor/projects that belong to root."""
    slug = path_to_cursor_slug(root)
    if not slug:
        return []
    projects = Path.home() / ".cursor" / "projects"
    if not projects.is_dir():
        return []
    found: list[Path] = []
    exact = projects / slug / "agent-transcripts"
    if exact.is_dir():
        found.append(exact)
    # Also accept an exact slug folder that only differs by case (Windows).
    if not found:
        for proj in projects.iterdir():
            if not proj.is_dir():
                continue
            if proj.name.lower() == slug.lower():
                cand = proj / "agent-transcripts"
                if cand.is_dir():
                    found.append(cand)
                    break
    return found


def _external_id_matches_slug(external_id: str, slug: str) -> bool:
    if not external_id or not slug:
        return False
    norm = external_id.replace("\\", "/")
    marker = f"/projects/{slug}/"
    return marker in norm or norm.rstrip("/").endswith(f"/projects/{slug}")


def _thread_belongs_to_root(thread: dict[str, Any], root: str | Path) -> bool:
    """True if a Cursor thread was imported from this graph repo's project."""
    if not isinstance(thread, dict):
        return False
    if thread.get("source") != "cursor":
        return True
    slug = path_to_cursor_slug(root)
    repo = thread.get("repoRoot")
    if isinstance(repo, str) and repo.strip():
        if path_to_cursor_slug(repo) == slug:
            return True
    proj = thread.get("cursorProject")
    if isinstance(proj, str) and proj.strip() and proj.lower() == slug.lower():
        return True
    eid = thread.get("externalId")
    if isinstance(eid, str) and _external_id_matches_slug(eid, slug):
        return True
    return False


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


def _parse_transcript_jsonl(
    path: Path,
    *,
    external_id: str,
    repo_root: str | None = None,
    cursor_project: str | None = None,
) -> dict[str, Any] | None:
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

    out = {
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
    if repo_root:
        out["repoRoot"] = repo_root
    if cursor_project:
        out["cursorProject"] = cursor_project
    return out


def import_cursor(
    *,
    transcripts_dir: str | None = None,
    limit: int = 20,
    path: str = "",
    root: str | Path | None = None,
) -> dict[str, Any]:
    """Import Cursor JSONL transcripts for the graph repo into chats byPath[path].

    When ``root`` is set (the scanned graph root), only ~/.cursor/projects/<slug>/
    agent-transcripts for that path are scanned — not other Cursor workspaces.
    """
    repo_root_str: str | None = None
    cursor_project: str | None = None
    if root:
        try:
            repo_root_str = str(Path(root).expanduser().resolve())
        except OSError:
            repo_root_str = str(root)
        cursor_project = path_to_cursor_slug(repo_root_str)

    roots: list[Path] = []
    if transcripts_dir:
        roots.append(Path(transcripts_dir).expanduser())
    elif root:
        roots = cursor_transcript_dirs_for_root(root)
        if not roots:
            return {
                "ok": False,
                "error": (
                    f"No Cursor agent-transcripts found for this repo "
                    f"({cursor_project or repo_root_str}). Open the folder in Cursor first."
                ),
                "imported": 0,
                "updated": 0,
                "skipped": 0,
                "removed": 0,
                "path": path if isinstance(path, str) else "",
                "root": repo_root_str,
                "cursorProject": cursor_project,
                "scanned": 0,
            }
    else:
        # Legacy fallback: newest projects (avoid when a graph root is known).
        cursor_projects = Path.home() / ".cursor" / "projects"
        if cursor_projects.is_dir():
            for proj in sorted(cursor_projects.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
                cand = proj / "agent-transcripts"
                if cand.is_dir():
                    roots.append(cand)
                    if len(roots) >= 5:
                        break

    files: list[Path] = []
    for root_dir in roots:
        if not root_dir.is_dir():
            continue
        for p in sorted(root_dir.rglob("*.jsonl"), key=lambda x: x.stat().st_mtime, reverse=True):
            files.append(p)
            if len(files) >= limit:
                break
        if len(files) >= limit:
            break

    chats = _load_chats_doc()
    path_key = path if isinstance(path, str) else ""
    threads = _ensure_path_threads(chats, path_key)
    known = _all_external_ids(chats)
    imported = 0
    skipped = 0
    updated = 0
    removed = 0

    # Drop previously imported Cursor threads that belong to other repos.
    if repo_root_str:
        kept: list[dict[str, Any]] = []
        for t in threads:
            if not isinstance(t, dict):
                continue
            if t.get("source") == "cursor" and not _thread_belongs_to_root(t, repo_root_str):
                removed += 1
                continue
            kept.append(t)
        threads = kept
        chats["byPath"][path_key] = threads
        known = _all_external_ids(chats)

    for fp in files[:limit]:
        try:
            eid = f"cursor:{fp.resolve().as_posix()}"
        except OSError:
            eid = f"cursor:{fp.as_posix()}"
        thread = _parse_transcript_jsonl(
            fp,
            external_id=eid,
            repo_root=repo_root_str,
            cursor_project=cursor_project,
        )
        if not thread:
            continue
        thread = _attach_git(thread, repo_root_str)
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
    notes_store.save_chats_with_history(CHATS_PATH, chats, db_path=NOTES_DB_PATH, mode="replace")
    # Return the UI hot set so the client does not need a second PUT.
    chats = notes_store.load_chats_from_db(
        db_path=NOTES_DB_PATH, cursor_limit=notes_store.CURSOR_HOT_LIMIT
    )
    return {
        "ok": True,
        "imported": imported,
        "updated": updated,
        "skipped": skipped,
        "removed": removed,
        "path": path_key,
        "root": repo_root_str,
        "cursorProject": cursor_project,
        "chats": chats,
        "scanned": len(files),
    }


def import_langsmith(
    *,
    api_key: str | None = None,
    project: str | None = None,
    limit: int = 20,
    path: str = "",
    root: str | Path | None = None,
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

    chats = _load_chats_doc()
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
        thread = _attach_git(thread, root)
        threads.insert(0, thread)
        known[eid] = (path_key, 0)
        imported += 1

    chats["byPath"][path_key] = threads[:200]
    notes_store.save_chats_with_history(CHATS_PATH, chats, db_path=NOTES_DB_PATH, mode="replace")
    chats = notes_store.load_chats_from_db(
        db_path=NOTES_DB_PATH, cursor_limit=notes_store.CURSOR_HOT_LIMIT
    )
    return {
        "ok": True,
        "imported": imported,
        "skipped": skipped,
        "path": path_key,
        "chats": chats,
        "project": queried.get("project") or project_name,
    }
