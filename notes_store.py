"""SQLite-backed local store for notes + AI chat revisions.

Current HEAD stays in notes.json / chats.json. Every PUT diffs against the
previous HEAD and appends revision rows into notes.db (shared SQLite file).

Future: LangChain / Cursor chat integration can store tool calls and reasoning
traces inside each chat thread payload (and optionally the trace_json column).
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOL_DIR = Path(__file__).resolve().parent
# Shared local SQLite store (notes + chats). Kept as notes.db for compatibility.
NOTES_DB_PATH = TOOL_DIR / "notes.db"
APP_DB_PATH = NOTES_DB_PATH


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def connect(db_path: Path | None = None) -> sqlite3.Connection:
    path = db_path or APP_DB_PATH
    conn = sqlite3.connect(str(path), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS note_revisions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          note_key TEXT NOT NULL,
          ts TEXT NOT NULL,
          action TEXT NOT NULL,
          title TEXT,
          body TEXT,
          payload TEXT NOT NULL
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_note_revisions_key_ts ON note_revisions(note_key, id DESC)"
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS chat_revisions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          path_key TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          ts TEXT NOT NULL,
          action TEXT NOT NULL,
          title TEXT,
          message_count INTEGER,
          payload TEXT NOT NULL,
          trace_json TEXT
        )
        """
    )
    conn.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_chat_revisions_path_thread
        ON chat_revisions(path_key, thread_id, id DESC)
        """
    )
    return conn


def _note_payload(value: Any) -> tuple[str | None, str | None, str]:
    if not isinstance(value, dict):
        value = {"title": "", "body": str(value or "")}
    title = value.get("title")
    body = value.get("body")
    return (
        title if isinstance(title, str) else None,
        body if isinstance(body, str) else None,
        json.dumps(value, ensure_ascii=False),
    )


def load_notes_file(notes_path: Path) -> dict[str, Any]:
    if not notes_path.is_file():
        return {}
    try:
        data = json.loads(notes_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def load_chats_file(chats_path: Path) -> dict[str, Any]:
    if not chats_path.is_file():
        return {"byPath": {}}
    try:
        data = json.loads(chats_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"byPath": {}}
    if not isinstance(data, dict):
        return {"byPath": {}}
    if "byPath" not in data or not isinstance(data.get("byPath"), dict):
        data = {
            **data,
            "byPath": data.get("byPath") if isinstance(data.get("byPath"), dict) else {},
        }
    return data


def record_diff(
    prev: dict[str, Any],
    nxt: dict[str, Any],
    *,
    db_path: Path | None = None,
) -> int:
    """Append note revisions for keys that changed. Returns number of rows written."""
    written = 0
    ts = _utc_now()
    with connect(db_path) as conn:
        for key in sorted(set(prev) | set(nxt), key=lambda k: (k == "", k)):
            before = prev.get(key)
            after = nxt.get(key)
            if before == after:
                continue
            if after is None:
                title, body, payload = _note_payload(before if before is not None else {})
                action = "delete"
            else:
                title, body, payload = _note_payload(after)
                action = "set"
            conn.execute(
                """
                INSERT INTO note_revisions (note_key, ts, action, title, body, payload)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (key, ts, action, title, body, payload),
            )
            written += 1
        conn.commit()
    return written


def list_history(note_key: str, *, limit: int = 50, db_path: Path | None = None) -> list[dict[str, Any]]:
    limit = max(1, min(200, int(limit or 50)))
    with connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, note_key, ts, action, title, body, payload
            FROM note_revisions
            WHERE note_key = ?
            ORDER BY id DESC
            LIMIT ?
            """,
            (note_key, limit),
        ).fetchall()
    out: list[dict[str, Any]] = []
    for row in rows:
        try:
            payload = json.loads(row["payload"] or "{}")
        except json.JSONDecodeError:
            payload = {"title": row["title"] or "", "body": row["body"] or ""}
        out.append(
            {
                "id": row["id"],
                "key": row["note_key"],
                "ts": row["ts"],
                "action": row["action"],
                "title": row["title"]
                or (payload.get("title") if isinstance(payload, dict) else "")
                or "",
                "body": row["body"]
                or (payload.get("body") if isinstance(payload, dict) else "")
                or "",
                "note": payload if isinstance(payload, dict) else {"title": "", "body": str(payload)},
            }
        )
    return out


def get_revision(revision_id: int, *, db_path: Path | None = None) -> dict[str, Any] | None:
    with connect(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, note_key, ts, action, title, body, payload
            FROM note_revisions
            WHERE id = ?
            """,
            (int(revision_id),),
        ).fetchone()
    if not row:
        return None
    try:
        payload = json.loads(row["payload"] or "{}")
    except json.JSONDecodeError:
        payload = {"title": row["title"] or "", "body": row["body"] or ""}
    return {
        "id": row["id"],
        "key": row["note_key"],
        "ts": row["ts"],
        "action": row["action"],
        "title": row["title"] or "",
        "body": row["body"] or "",
        "note": payload if isinstance(payload, dict) else {"title": "", "body": str(payload)},
    }


def delete_revision(revision_id: int, *, db_path: Path | None = None) -> bool:
    with connect(db_path) as conn:
        cur = conn.execute(
            "DELETE FROM note_revisions WHERE id = ?",
            (int(revision_id),),
        )
        conn.commit()
        return cur.rowcount > 0


def save_notes_with_history(
    notes_path: Path, notes: dict[str, Any], *, db_path: Path | None = None
) -> int:
    """Diff + write notes.json. Returns revision rows appended."""
    prev = load_notes_file(notes_path)
    written = record_diff(prev, notes, db_path=db_path)
    notes_path.write_text(json.dumps(notes, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return written


def _thread_index(chats: dict[str, Any]) -> dict[tuple[str, str], dict[str, Any]]:
    out: dict[tuple[str, str], dict[str, Any]] = {}
    by_path = chats.get("byPath") if isinstance(chats, dict) else None
    if not isinstance(by_path, dict):
        return out
    for path, threads in by_path.items():
        if not isinstance(threads, list):
            continue
        path_key = path if isinstance(path, str) else str(path)
        for thread in threads:
            if not isinstance(thread, dict):
                continue
            tid = thread.get("id")
            if not isinstance(tid, str) or not tid:
                continue
            out[(path_key, tid)] = thread
    return out


def _thread_trace(thread: dict[str, Any]) -> str | None:
    """Optional future hook for LangChain / Cursor tool+reasoning traces."""
    trace = thread.get("trace") or thread.get("traces") or thread.get("tool_calls")
    if trace is None:
        return None
    try:
        return json.dumps(trace, ensure_ascii=False)
    except (TypeError, ValueError):
        return str(trace)


def record_chat_diff(
    prev: dict[str, Any],
    nxt: dict[str, Any],
    *,
    db_path: Path | None = None,
) -> int:
    """Append chat thread revisions for threads that changed."""
    before = _thread_index(prev)
    after = _thread_index(nxt)
    written = 0
    ts = _utc_now()
    with connect(db_path) as conn:
        for key in sorted(set(before) | set(after), key=lambda k: (k[0] == "", k[0], k[1])):
            old = before.get(key)
            new = after.get(key)
            if old == new:
                continue
            path_key, thread_id = key
            if new is None:
                thread = old or {}
                action = "delete"
            else:
                thread = new
                action = "set"
            title = thread.get("title") if isinstance(thread.get("title"), str) else ""
            messages = thread.get("messages") if isinstance(thread.get("messages"), list) else []
            payload = json.dumps(thread, ensure_ascii=False)
            conn.execute(
                """
                INSERT INTO chat_revisions
                  (path_key, thread_id, ts, action, title, message_count, payload, trace_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    path_key,
                    thread_id,
                    ts,
                    action,
                    title,
                    len(messages),
                    payload,
                    _thread_trace(thread),
                ),
            )
            written += 1
        conn.commit()
    return written


def list_chat_history(
    path_key: str,
    *,
    thread_id: str | None = None,
    limit: int = 50,
    db_path: Path | None = None,
) -> list[dict[str, Any]]:
    limit = max(1, min(200, int(limit or 50)))
    with connect(db_path) as conn:
        if thread_id:
            rows = conn.execute(
                """
                SELECT id, path_key, thread_id, ts, action, title, message_count, payload, trace_json
                FROM chat_revisions
                WHERE path_key = ? AND thread_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (path_key, thread_id, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT id, path_key, thread_id, ts, action, title, message_count, payload, trace_json
                FROM chat_revisions
                WHERE path_key = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (path_key, limit),
            ).fetchall()
    out: list[dict[str, Any]] = []
    for row in rows:
        try:
            payload = json.loads(row["payload"] or "{}")
        except json.JSONDecodeError:
            payload = {"id": row["thread_id"], "title": row["title"] or "", "messages": []}
        trace = None
        if row["trace_json"]:
            try:
                trace = json.loads(row["trace_json"])
            except json.JSONDecodeError:
                trace = row["trace_json"]
        out.append(
            {
                "id": row["id"],
                "path": row["path_key"],
                "threadId": row["thread_id"],
                "ts": row["ts"],
                "action": row["action"],
                "title": row["title"]
                or (payload.get("title") if isinstance(payload, dict) else "")
                or "",
                "messageCount": row["message_count"] or 0,
                "thread": payload
                if isinstance(payload, dict)
                else {"id": row["thread_id"], "messages": []},
                "trace": trace,
            }
        )
    return out


def get_chat_revision(revision_id: int, *, db_path: Path | None = None) -> dict[str, Any] | None:
    with connect(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, path_key, thread_id, ts, action, title, message_count, payload, trace_json
            FROM chat_revisions
            WHERE id = ?
            """,
            (int(revision_id),),
        ).fetchone()
    if not row:
        return None
    try:
        payload = json.loads(row["payload"] or "{}")
    except json.JSONDecodeError:
        payload = {"id": row["thread_id"], "title": row["title"] or "", "messages": []}
    return {
        "id": row["id"],
        "path": row["path_key"],
        "threadId": row["thread_id"],
        "ts": row["ts"],
        "action": row["action"],
        "title": row["title"] or "",
        "messageCount": row["message_count"] or 0,
        "thread": payload if isinstance(payload, dict) else {"id": row["thread_id"], "messages": []},
    }


def save_chats_with_history(
    chats_path: Path, chats: dict[str, Any], *, db_path: Path | None = None
) -> int:
    """Diff + write chats.json. Returns revision rows appended."""
    if not isinstance(chats, dict):
        chats = {"byPath": {}}
    if "byPath" not in chats or not isinstance(chats.get("byPath"), dict):
        chats = {
            "byPath": chats.get("byPath") if isinstance(chats.get("byPath"), dict) else {}
        }
    prev = load_chats_file(chats_path)
    written = record_chat_diff(prev, chats, db_path=db_path)
    chats_path.write_text(json.dumps(chats, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return written


def restore_chat_revision_into(
    chats: dict[str, Any],
    rev: dict[str, Any],
) -> dict[str, Any]:
    """Apply a chat revision snapshot into a chats document (upsert thread)."""
    path_key = rev.get("path") if isinstance(rev.get("path"), str) else ""
    thread = rev.get("thread") if isinstance(rev.get("thread"), dict) else {}
    thread_id = thread.get("id") or rev.get("threadId")
    if not isinstance(thread_id, str) or not thread_id:
        return chats
    thread = {**thread, "id": thread_id}
    by_path = {**(chats.get("byPath") if isinstance(chats.get("byPath"), dict) else {})}
    existing = list(by_path.get(path_key) or [])
    idx = next(
        (i for i, t in enumerate(existing) if isinstance(t, dict) and t.get("id") == thread_id),
        -1,
    )
    if idx >= 0:
        existing[idx] = thread
    else:
        existing.insert(0, thread)
    by_path[path_key] = existing
    return {**chats, "byPath": by_path}
