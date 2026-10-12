"""SQLite-backed local store for notes + AI chats.

Notes HEAD stays in notes.json; note revisions append to notes.db.

Chat HEAD lives in the chat_threads table (notes.db). chat_revisions keeps
history. chats.json is only a tiny pointer after migration so Cursor imports
and local threads no longer rewrite a multi‑MB JSON blob on every save.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from collections.abc import Callable, Iterable
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOL_DIR = Path(__file__).resolve().parent
_NOTES_LOCK = threading.RLock()
# Legacy tool-root path (pre-workspace). Live DB is workspace.get().notes_db_path.
NOTES_DB_PATH = TOOL_DIR / "notes.db"
APP_DB_PATH = NOTES_DB_PATH


def _default_db_path() -> Path:
    import workspace as workspace_mod

    return workspace_mod.get().notes_db_path
CHATS_STUB = {
    "storage": "sqlite",
    "byPath": {},
}


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def connect(db_path: Path | None = None) -> sqlite3.Connection:
    path = db_path or _default_db_path()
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
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS chat_threads (
          path_key TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          source TEXT,
          title TEXT,
          updated_at TEXT,
          message_count INTEGER DEFAULT 0,
          payload TEXT NOT NULL,
          PRIMARY KEY (path_key, thread_id)
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_chat_threads_updated ON chat_threads(updated_at DESC)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_chat_threads_source ON chat_threads(source)"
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
    """Read a chats.json document (legacy full dump or sqlite stub)."""
    if not chats_path.is_file():
        return {"byPath": {}}
    try:
        data = json.loads(chats_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"byPath": {}}
    if not isinstance(data, dict):
        return {"byPath": {}}
    if data.get("storage") == "sqlite":
        return {"byPath": {}, "storage": "sqlite"}
    if "byPath" not in data or not isinstance(data.get("byPath"), dict):
        data = {
            **data,
            "byPath": data.get("byPath") if isinstance(data.get("byPath"), dict) else {},
        }
    return data


def _thread_meta(thread: dict[str, Any]) -> tuple[str, str, str, int]:
    source = thread.get("source")
    if not isinstance(source, str) or not source:
        source = "app"
    title = thread.get("title") if isinstance(thread.get("title"), str) else ""
    updated = thread.get("updatedAt") or thread.get("createdAt") or ""
    if not isinstance(updated, str):
        updated = ""
    messages = thread.get("messages") if isinstance(thread.get("messages"), list) else []
    return source, title, updated, len(messages)


def _write_chats_stub(chats_path: Path, *, thread_count: int) -> None:
    stub = {
        **CHATS_STUB,
        "migratedAt": _utc_now(),
        "threadCount": thread_count,
    }
    chats_path.write_text(json.dumps(stub, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def chat_thread_count(*, db_path: Path | None = None, source: str | None = None) -> int:
    with connect(db_path) as conn:
        if source:
            row = conn.execute(
                "SELECT COUNT(*) AS n FROM chat_threads WHERE lower(COALESCE(source, 'app')) = lower(?)",
                (source,),
            ).fetchone()
        else:
            row = conn.execute("SELECT COUNT(*) AS n FROM chat_threads").fetchone()
    return int(row["n"] if row else 0)


# Default hot set for imported Cursor archives (full corpus stays in SQLite).
CURSOR_HOT_LIMIT = 40


def cursor_slug_from_path(path: str | Path) -> str:
    """Encode an absolute path the way Cursor names ~/.cursor/projects/<slug>."""
    import workspace as workspace_mod

    return workspace_mod.slug_for(path)


def thread_matches_cursor_project(thread: dict[str, Any], project_slug: str | None) -> bool:
    """Whether a Cursor thread belongs to the scanned graph repo (mirrors UI filter)."""
    if not project_slug:
        return True
    if not isinstance(thread, dict):
        return False
    slug = str(project_slug).strip()
    if not slug:
        return True
    slug_l = slug.lower()
    repo_root = thread.get("repoRoot")
    if repo_root and cursor_slug_from_path(str(repo_root)).lower() == slug_l:
        return True
    cursor_project = thread.get("cursorProject")
    if cursor_project and str(cursor_project).lower() == slug_l:
        return True
    eid = str(thread.get("externalId") or "").replace("\\", "/")
    needle = f"/projects/{slug}/"
    if needle in eid or needle.lower() in eid.lower():
        return True
    return False


def _decode_thread_row(row: sqlite3.Row) -> tuple[str, dict[str, Any]] | None:
    path_key = row["path_key"] if isinstance(row["path_key"], str) else ""
    try:
        thread = json.loads(row["payload"] or "{}")
    except json.JSONDecodeError:
        return None
    if not isinstance(thread, dict) or not thread.get("id"):
        return None
    if not thread.get("source") and row["source"]:
        thread = {**thread, "source": row["source"]}
    return path_key, thread


def load_chats_from_db(
    *,
    db_path: Path | None = None,
    cursor_limit: int | None = CURSOR_HOT_LIMIT,
    cursor_offset: int = 0,
    cursor_project: str | None = None,
) -> dict[str, Any]:
    """Build chats document: all local/app (+ langsmith) threads, top-K Cursor hot set.

    Cursor archives stay in SQLite in full; only ``cursor_limit`` newest are included
    in the default document so startup / refresh stay light. Pass ``cursor_limit=None``
    to include every Cursor thread (imports / admin).

    When ``cursor_project`` is set (Cursor projects slug for the scanned repo),
    ``cursorTotal`` and the hot set only include threads for that project — so the
    AI sidebar label is not inflated by other-repo imports still stored in SQLite.
    """
    by_path: dict[str, list[dict[str, Any]]] = {}
    project_slug = (cursor_project or "").strip() or None
    with connect(db_path) as conn:
        # Non-cursor threads: always fully loaded (local app + langsmith).
        rows = conn.execute(
            """
            SELECT path_key, source, payload
            FROM chat_threads
            WHERE lower(COALESCE(source, 'app')) != 'cursor'
            ORDER BY COALESCE(updated_at, '') DESC, thread_id ASC
            """
        ).fetchall()
        for row in rows:
            decoded = _decode_thread_row(row)
            if not decoded:
                continue
            path_key, thread = decoded
            by_path.setdefault(path_key, []).append(thread)

        # Load Cursor rows (newest first), then project-filter before applying limit.
        c_rows = conn.execute(
            """
            SELECT path_key, source, payload
            FROM chat_threads
            WHERE lower(COALESCE(source, 'app')) = 'cursor'
            ORDER BY COALESCE(updated_at, '') DESC, thread_id ASC
            """
        ).fetchall()

    matched: list[tuple[str, dict[str, Any]]] = []
    for row in c_rows:
        decoded = _decode_thread_row(row)
        if not decoded:
            continue
        path_key, thread = decoded
        if not thread_matches_cursor_project(thread, project_slug):
            continue
        matched.append((path_key, thread))

    cursor_total = len(matched)
    offset = max(0, int(cursor_offset or 0))
    if cursor_limit is None:
        selected = matched[offset:]
    else:
        limit = max(0, int(cursor_limit))
        selected = matched[offset : offset + limit]

    for path_key, thread in selected:
        by_path.setdefault(path_key, []).append(thread)

    return {
        "byPath": by_path,
        "storage": "sqlite",
        "cursorTotal": cursor_total,
        "cursorLimit": cursor_limit,
        "cursorOffset": offset,
        "cursorProject": project_slug,
    }


def search_cursor_threads(
    *,
    query: str = "",
    limit: int = 20,
    offset: int = 0,
    db_path: Path | None = None,
    cursor_project: str | None = None,
) -> dict[str, Any]:
    """Paginate / search Cursor imports without loading the full corpus into the client."""
    limit = max(1, min(100, int(limit or 20)))
    offset = max(0, int(offset or 0))
    q = (query or "").strip().lower()
    project_slug = (cursor_project or "").strip() or None
    with connect(db_path) as conn:
        if q:
            like = f"%{q}%"
            rows = conn.execute(
                """
                SELECT path_key, source, payload
                FROM chat_threads
                WHERE lower(COALESCE(source, 'app')) = 'cursor'
                  AND (
                    lower(COALESCE(title, '')) LIKE ?
                    OR lower(payload) LIKE ?
                  )
                ORDER BY COALESCE(updated_at, '') DESC, thread_id ASC
                """,
                (like, like),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT path_key, source, payload
                FROM chat_threads
                WHERE lower(COALESCE(source, 'app')) = 'cursor'
                ORDER BY COALESCE(updated_at, '') DESC, thread_id ASC
                """
            ).fetchall()
    matched: list[dict[str, Any]] = []
    for row in rows:
        decoded = _decode_thread_row(row)
        if not decoded:
            continue
        path_key, thread = decoded
        if not thread_matches_cursor_project(thread, project_slug):
            continue
        matched.append({**thread, "homePath": path_key})
    total = len(matched)
    page = matched[offset : offset + limit]
    return {
        "threads": page,
        "total": total,
        "limit": limit,
        "offset": offset,
        "query": query or "",
        "cursorProject": project_slug,
    }


def get_chat_thread(
    path_key: str,
    thread_id: str,
    *,
    db_path: Path | None = None,
) -> dict[str, Any] | None:
    with connect(db_path) as conn:
        row = conn.execute(
            """
            SELECT path_key, source, payload
            FROM chat_threads
            WHERE path_key = ? AND thread_id = ?
            """,
            (path_key if isinstance(path_key, str) else "", thread_id),
        ).fetchone()
    if not row:
        return None
    decoded = _decode_thread_row(row)
    if not decoded:
        return None
    path, thread = decoded
    return {"path": path, "thread": thread}


def migrate_chats_json_to_db(
    chats_path: Path, *, db_path: Path | None = None, force: bool = False
) -> dict[str, Any]:
    """One-time import of a legacy full chats.json into chat_threads."""
    with connect(db_path) as conn:
        existing = conn.execute("SELECT COUNT(*) AS n FROM chat_threads").fetchone()
        n = int(existing["n"] if existing else 0)
        if n > 0 and not force:
            if chats_path.is_file():
                try:
                    raw = json.loads(chats_path.read_text(encoding="utf-8"))
                    if isinstance(raw, dict) and raw.get("storage") != "sqlite":
                        _write_chats_stub(chats_path, thread_count=n)
                except (OSError, json.JSONDecodeError):
                    pass
            return {"migrated": 0, "skipped": True, "threadCount": n}

    if not chats_path.is_file():
        _write_chats_stub(chats_path, thread_count=0)
        return {"migrated": 0, "skipped": False, "threadCount": 0}

    try:
        raw = json.loads(chats_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        raw = {}
    if isinstance(raw, dict) and raw.get("storage") == "sqlite":
        return {"migrated": 0, "skipped": True, "threadCount": chat_thread_count(db_path=db_path)}

    data = load_chats_file(chats_path) if not isinstance(raw, dict) else raw
    if not isinstance(data, dict):
        data = {"byPath": {}}
    by_path = data.get("byPath") if isinstance(data.get("byPath"), dict) else {}

    # Archive bulky legacy dump before writing the stub.
    try:
        size = chats_path.stat().st_size
        if size > 100_000:
            bak = chats_path.with_name(chats_path.name + ".bak")
            if bak.exists():
                bak.unlink()
            chats_path.replace(bak)
    except OSError:
        pass

    written = replace_chats_document({"byPath": by_path}, db_path=db_path, chats_path=chats_path)
    return {
        "migrated": written,
        "skipped": False,
        "threadCount": chat_thread_count(db_path=db_path),
    }


def ensure_chats_db(
    chats_path: Path,
    *,
    db_path: Path | None = None,
    cursor_limit: int | None = CURSOR_HOT_LIMIT,
    cursor_offset: int = 0,
    cursor_project: str | None = None,
) -> dict[str, Any]:
    """Ensure DB HEAD exists (migrate legacy JSON if needed) and return chats."""
    migrate_chats_json_to_db(chats_path, db_path=db_path)
    return load_chats_from_db(
        db_path=db_path,
        cursor_limit=cursor_limit,
        cursor_offset=cursor_offset,
        cursor_project=cursor_project,
    )


def _upsert_thread_row(
    conn: sqlite3.Connection, path_key: str, thread: dict[str, Any]
) -> None:
    tid = thread.get("id")
    if not isinstance(tid, str) or not tid:
        return
    source, title, updated, message_count = _thread_meta(thread)
    payload = json.dumps(thread, ensure_ascii=False)
    conn.execute(
        """
        INSERT INTO chat_threads
          (path_key, thread_id, source, title, updated_at, message_count, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(path_key, thread_id) DO UPDATE SET
          source = excluded.source,
          title = excluded.title,
          updated_at = excluded.updated_at,
          message_count = excluded.message_count,
          payload = excluded.payload
        """,
        (path_key, tid, source, title, updated, message_count, payload),
    )


def replace_chats_document(
    chats: dict[str, Any],
    *,
    db_path: Path | None = None,
    chats_path: Path | None = None,
) -> int:
    """Replace all chat_threads with the given document; append revisions."""
    if not isinstance(chats, dict):
        chats = {"byPath": {}}
    if "byPath" not in chats or not isinstance(chats.get("byPath"), dict):
        chats = {
            "byPath": chats.get("byPath") if isinstance(chats.get("byPath"), dict) else {}
        }
    prev = load_chats_from_db(db_path=db_path, cursor_limit=None)
    written = record_chat_diff(prev, chats, db_path=db_path)
    with connect(db_path) as conn:
        conn.execute("DELETE FROM chat_threads")
        for path, threads in (chats.get("byPath") or {}).items():
            if not isinstance(threads, list):
                continue
            path_key = path if isinstance(path, str) else str(path)
            for thread in threads:
                if isinstance(thread, dict):
                    _upsert_thread_row(conn, path_key, thread)
        conn.commit()
        count = conn.execute("SELECT COUNT(*) AS n FROM chat_threads").fetchone()["n"]
    if chats_path is not None:
        _write_chats_stub(chats_path, thread_count=int(count))
    return written


def upsert_app_chats_document(
    chats: dict[str, Any],
    *,
    db_path: Path | None = None,
    chats_path: Path | None = None,
) -> int:
    """Upsert app/local threads from payload; leave cursor/langsmith rows alone.

    For each path present in the payload, app-sourced threads missing from that
    path list are deleted (so local deletes sync). Non-app threads in the
    payload are upserted as well (imports).
    """
    if not isinstance(chats, dict):
        chats = {"byPath": {}}
    by_path = chats.get("byPath") if isinstance(chats.get("byPath"), dict) else {}
    # Full corpus for diff/merge — never the UI hot set (would drop older Cursor rows).
    prev = load_chats_from_db(db_path=db_path, cursor_limit=None)

    next_doc = {"byPath": {k: list(v) for k, v in (prev.get("byPath") or {}).items() if isinstance(v, list)}}

    for path, threads in by_path.items():
        if not isinstance(threads, list):
            continue
        path_key = path if isinstance(path, str) else str(path)
        incoming = [t for t in threads if isinstance(t, dict) and isinstance(t.get("id"), str)]
        incoming_ids = {t["id"] for t in incoming}
        existing = list(next_doc["byPath"].get(path_key) or [])
        kept: list[dict[str, Any]] = []
        for t in existing:
            if not isinstance(t, dict) or not isinstance(t.get("id"), str):
                continue
            src = (t.get("source") or "app").lower()
            if src == "app" and t["id"] not in incoming_ids:
                continue  # deleted local thread
            if t["id"] in incoming_ids:
                continue  # replaced below
            kept.append(t)
        # Prefer incoming order for upserted ids
        by_id = {t["id"]: t for t in kept}
        for t in incoming:
            by_id[t["id"]] = {**t, "source": t.get("source") or "app"}
        next_doc["byPath"][path_key] = list(by_id.values())

    written = record_chat_diff(prev, next_doc, db_path=db_path)

    # Collect every app thread the client wants to keep (may be hoisted to root).
    incoming_apps: dict[str, tuple[str, dict[str, Any]]] = {}
    for path, threads in by_path.items():
        if not isinstance(threads, list):
            continue
        path_key = path if isinstance(path, str) else str(path)
        for thread in threads:
            if not isinstance(thread, dict) or not isinstance(thread.get("id"), str):
                continue
            src = (thread.get("source") or "app").lower()
            if src != "app":
                continue
            incoming_apps[thread["id"]] = (
                path_key,
                {**thread, "source": "app"},
            )

    with connect(db_path) as conn:
        # Drop app threads removed from the client document (any path_key).
        rows = conn.execute(
            """
            SELECT path_key, thread_id
            FROM chat_threads
            WHERE lower(COALESCE(source, 'app')) = 'app'
            """
        ).fetchall()
        for row in rows:
            tid = row["thread_id"]
            if tid not in incoming_apps:
                conn.execute(
                    "DELETE FROM chat_threads WHERE path_key = ? AND thread_id = ?",
                    (row["path_key"], tid),
                )

        # Upsert incoming app threads and dedupe stale copies on other paths.
        for tid, (path_key, thread) in incoming_apps.items():
            _upsert_thread_row(conn, path_key, thread)
            conn.execute(
                """
                DELETE FROM chat_threads
                WHERE thread_id = ?
                  AND path_key != ?
                  AND lower(COALESCE(source, 'app')) = 'app'
                """,
                (tid, path_key),
            )

        # Non-app threads explicitly included in the payload (imports).
        for path, threads in by_path.items():
            if not isinstance(threads, list):
                continue
            path_key = path if isinstance(path, str) else str(path)
            for thread in threads:
                if not isinstance(thread, dict) or not isinstance(thread.get("id"), str):
                    continue
                src = (thread.get("source") or "app").lower()
                if src == "app":
                    continue
                _upsert_thread_row(conn, path_key, thread)

        conn.commit()
        count = conn.execute("SELECT COUNT(*) AS n FROM chat_threads").fetchone()["n"]

    if chats_path is not None:
        _write_chats_stub(chats_path, thread_count=int(count))
    return written


def save_chats_with_history(
    chats_path: Path,
    chats: dict[str, Any],
    *,
    db_path: Path | None = None,
    mode: str = "replace",
) -> int:
    """Persist chats to SQLite HEAD (+ revisions). chats.json becomes a tiny stub."""
    ensure_chats_db(chats_path, db_path=db_path)
    mode_l = (mode or "replace").strip().lower()
    if mode_l in ("upsert", "upsert-app", "app"):
        return upsert_app_chats_document(chats, db_path=db_path, chats_path=chats_path)

    # Guard: an app-only "replace" payload must not wipe Cursor/LangSmith imports.
    by_path = chats.get("byPath") if isinstance(chats, dict) else None
    if isinstance(by_path, dict):
        has_import = any(
            isinstance(t, dict)
            and str(t.get("source") or "").lower() in ("cursor", "langsmith")
            for threads in by_path.values()
            if isinstance(threads, list)
            for t in threads
        )
        db_imports = chat_thread_count(db_path=db_path, source="cursor") + chat_thread_count(
            db_path=db_path, source="langsmith"
        )
        if db_imports > 0 and not has_import:
            return upsert_app_chats_document(chats, db_path=db_path, chats_path=chats_path)

    return replace_chats_document(chats, db_path=db_path, chats_path=chats_path)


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
    return {**chats, "byPath": by_path, "storage": "sqlite"}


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
    with _NOTES_LOCK:
        prev = load_notes_file(notes_path)
        written = record_diff(prev, notes, db_path=db_path)
        notes_path.write_text(json.dumps(notes, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        return written


def mutate_notes(
    notes_path: Path,
    fn: Callable[[dict[str, Any]], None],
    *,
    db_path: Path | None = None,
) -> dict[str, Any]:
    """Apply ``fn`` to the on-disk notes under a lock and save. Returns the merged notes.

    Background jobs and the UI must use this (not a whole-dict save from an older copy)
    so concurrent writers only touch the keys they changed.
    """
    with _NOTES_LOCK:
        notes = load_notes_file(notes_path)
        fn(notes)
        save_notes_with_history(notes_path, notes, db_path=db_path)
        return notes


def update_notes(
    notes_path: Path,
    *,
    upsert: dict[str, Any] | None = None,
    remove: Iterable[str] = (),
    db_path: Path | None = None,
) -> dict[str, Any]:
    def apply(notes: dict[str, Any]) -> None:
        for key in remove:
            notes.pop(key, None)
        notes.update(upsert or {})

    return mutate_notes(notes_path, apply, db_path=db_path)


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
