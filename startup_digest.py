"""Startup digest: sync GitHub + Cursor chats, diff against the last launch, report.

Each run compares fresh PR/issue notes, Cursor threads, and upstream commits with a
fingerprint saved in workspaces/<slug>/digest_state.json. Changes become a
``gh:report:<stamp>`` note (shown in Inspector → GitHub) and, when configured, a JSON
POST to an external webhook (e.g. a Cursor Automation that writes a GrokBot report).
"""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import backends_config
import chat_import
import git_ops
import github_notes
import notes_store
import workspace as workspace_mod

_RUN_LOCK = threading.Lock()
MAX_COMMITS = 50
MAX_COMMENT_CHARS = 600
WEBHOOK_TIMEOUT_SEC = 20


def _utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def _iso(dt: datetime) -> str:
    return dt.isoformat().replace("+00:00", "Z")


def _parse_iso(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _state_path(ws: workspace_mod.Workspace) -> Path:
    return ws.dir / "digest_state.json"


def _load_state(ws: workspace_mod.Workspace) -> dict[str, Any] | None:
    path = _state_path(ws)
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return data if isinstance(data, dict) else None


def _save_state(ws: workspace_mod.Workspace, state: dict[str, Any]) -> None:
    ws.dir.mkdir(parents=True, exist_ok=True)
    _state_path(ws).write_text(json.dumps(state, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def config() -> dict[str, Any]:
    cfg = backends_config.load_backends().get("digest") or {}
    return cfg if isinstance(cfg, dict) else {}


# ── Fingerprints ──────────────────────────────────────────────────────────


def _github_fingerprint(notes: dict[str, Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for key, note in notes.items():
        if not (key.startswith("gh:pr:") or key.startswith("gh:issue:")) or not isinstance(note, dict):
            continue
        gh = note.get("github") if isinstance(note.get("github"), dict) else {}
        out[key] = {
            "title": note.get("title") or key,
            "state": gh.get("state") or "",
            "url": gh.get("url") or "",
            "comments": len(gh.get("thread") or []),
            "files": len(gh.get("files") or []),
        }
    return out


def _chat_fingerprint(chats: dict[str, Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    by_path = chats.get("byPath") if isinstance(chats, dict) else None
    if not isinstance(by_path, dict):
        return out
    for threads in by_path.values():
        for t in threads if isinstance(threads, list) else []:
            if not isinstance(t, dict) or t.get("source") != "cursor":
                continue
            eid = t.get("externalId")
            if not isinstance(eid, str) or not eid:
                continue
            out[eid] = {
                "title": t.get("title") or "Cursor thread",
                "updatedAt": t.get("updatedAt") or "",
                "messages": len(t.get("messages") or []),
            }
    return out


# ── Diffing ───────────────────────────────────────────────────────────────


def _github_changes(
    prev: dict[str, dict[str, Any]],
    cur: dict[str, dict[str, Any]],
    notes: dict[str, Any],
) -> list[dict[str, Any]]:
    changes: list[dict[str, Any]] = []
    for key, now in cur.items():
        before = prev.get(key)
        kind = "pr" if key.startswith("gh:pr:") else "issue"
        entry: dict[str, Any] = {"key": key, "kind": kind, "title": now["title"], "url": now["url"], "state": now["state"]}
        if before is None:
            entry["change"] = "new"
        else:
            bits = []
            if before.get("state") != now["state"]:
                bits.append(f"{before.get('state') or '?'} → {now['state'] or '?'}")
            added = now["comments"] - int(before.get("comments") or 0)
            if added > 0:
                bits.append(f"+{added} comment{'s' if added != 1 else ''}")
            if now["files"] != int(before.get("files") or 0):
                bits.append(f"files {before.get('files') or 0} → {now['files']}")
            if not bits:
                continue
            entry["change"] = "; ".join(bits)
            if added > 0:
                thread = ((notes.get(key) or {}).get("github") or {}).get("thread") or []
                entry["newComments"] = [
                    {
                        "author": c.get("author") or "",
                        "at": c.get("at") or "",
                        "body": str(c.get("body") or "")[:MAX_COMMENT_CHARS],
                    }
                    for c in thread[-added:]
                    if isinstance(c, dict)
                ]
        changes.append(entry)
    return changes


def _chat_changes(prev: dict[str, dict[str, Any]], cur: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    changes: list[dict[str, Any]] = []
    for eid, now in cur.items():
        before = prev.get(eid)
        if before is None:
            changes.append({"title": now["title"], "change": "new", "messages": now["messages"], "updatedAt": now["updatedAt"]})
            continue
        added = now["messages"] - int(before.get("messages") or 0)
        if added > 0:
            changes.append(
                {"title": now["title"], "change": f"+{added} messages", "messages": now["messages"], "updatedAt": now["updatedAt"]}
            )
    return changes


def _commit_tip(repo: Path) -> tuple[str, str]:
    """Prefer the upstream tip (what teammates pushed); fall back to HEAD."""
    upstream = git_ops.rev_parse(repo, "@{u}")
    if upstream:
        return "@{u}", upstream
    return "HEAD", git_ops.rev_parse(repo, "HEAD")


def _commits_since(repo: Path, last_sha: str, ref: str, since: str) -> list[dict[str, str]]:
    fmt = "%H%x1f%h%x1f%an%x1f%aI%x1f%s"
    is_ancestor = False
    if last_sha:
        code_anc, _, _ = git_ops._run(repo, ["merge-base", "--is-ancestor", last_sha, ref], timeout=15)
        is_ancestor = code_anc == 0
    if is_ancestor:
        args = ["log", f"--format={fmt}", f"-n{MAX_COMMITS}", f"{last_sha}..{ref}"]
    else:
        args = ["log", f"--format={fmt}", f"-n{MAX_COMMITS}", f"--since={since}", ref]
    code, out, _ = git_ops._run(repo, args, timeout=30)
    if code != 0:
        return []
    commits = []
    for line in out.splitlines():
        parts = line.split("\x1f")
        if len(parts) == 5:
            commits.append({"sha": parts[0], "short": parts[1], "author": parts[2], "at": parts[3], "subject": parts[4]})
    return commits


# ── Report ────────────────────────────────────────────────────────────────


def _report_markdown(repo_name: str, since: str, until: str, delta: dict[str, Any]) -> str:
    lines = [f"# Update report · {repo_name}", "", f"Changes from {since} to {until}.", ""]
    commits = delta["commits"]
    if commits:
        lines += [f"## Commits ({len(commits)})", ""]
        lines += [f"- `{c['short']}` {c['subject']} — {c['author']}" for c in commits]
        lines.append("")
    gh = delta["github"]
    if gh:
        lines += [f"## Pull requests & issues ({len(gh)})", ""]
        for item in gh:
            label = "PR" if item["kind"] == "pr" else "Issue"
            title = item["title"]
            link = f"[{title}]({item['url']})" if item.get("url") else title
            lines.append(f"- **{label}** {link} — {item['change']} ({item['state'] or '?'})")
            for c in item.get("newComments") or []:
                snippet = " ".join(c["body"].split())[:200]
                lines.append(f"  - {c['author'] or 'someone'}: {snippet}")
        lines.append("")
    chats = delta["chats"]
    if chats:
        lines += [f"## Cursor threads ({len(chats)})", ""]
        lines += [f"- {c['title']} — {c['change']}" for c in chats]
        lines.append("")
    if delta.get("errors"):
        lines += ["## Sync warnings", ""]
        lines += [f"- {e}" for e in delta["errors"]]
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def _send_webhook(url: str, token: str, payload: dict[str, Any]) -> dict[str, Any]:
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=WEBHOOK_TIMEOUT_SEC) as resp:
            return {"ok": True, "status": resp.status}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        return {"ok": False, "status": exc.code, "error": detail or str(exc.reason)}
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"ok": False, "error": str(getattr(exc, "reason", exc))}


# ── Entry points ──────────────────────────────────────────────────────────


def is_running() -> bool:
    return _RUN_LOCK.locked()


def run(*, force: bool = False) -> dict[str, Any]:
    cfg = config()
    if not force and cfg.get("startup_sync") is False:
        return {"ok": True, "skipped": "disabled"}
    if not _RUN_LOCK.acquire(blocking=False):
        return {"ok": True, "skipped": "busy"}
    try:
        return _run_locked(cfg, force=force)
    finally:
        _RUN_LOCK.release()


def _run_locked(cfg: dict[str, Any], *, force: bool) -> dict[str, Any]:
    ws = workspace_mod.get()
    repo = ws.root
    now = _utc_now()
    state = _load_state(ws)
    last_run = _parse_iso((state or {}).get("last_run_at"))
    try:
        min_interval = max(0, int(cfg.get("min_interval_min", 10)))
    except (TypeError, ValueError):
        min_interval = 10
    if not force and last_run and now - last_run < timedelta(minutes=min_interval):
        return {"ok": True, "skipped": "recent", "lastRunAt": _iso(last_run)}

    errors: list[str] = []
    fetched = git_ops.fetch(repo, prune=True)
    if not fetched.get("ok"):
        errors.append(f"git fetch: {fetched.get('error') or 'failed'}")

    gh_result = github_notes.sync(repo, types=["pr", "issue"], state="all", limit=30)
    if not gh_result.get("ok"):
        errors.extend(gh_result.get("errors") or [gh_result.get("error") or "GitHub sync failed"])
    chat_result = chat_import.import_cursor(limit=20, path="", root=repo)
    if not chat_result.get("ok"):
        errors.append(chat_result.get("error") or "Cursor import failed")

    notes = notes_store.load_notes_file(ws.notes_path)
    gh_now = _github_fingerprint(notes)
    chats_now = _chat_fingerprint(chat_result.get("chats") or {})
    ref, tip = _commit_tip(repo)

    new_state = {
        "last_run_at": _iso(now),
        "commit_ref": ref,
        "commit_tip": tip,
        # Keep fingerprints for items the latest sync window no longer returns.
        "github": {**((state or {}).get("github") or {}), **gh_now},
        "chats": {**((state or {}).get("chats") or {}), **chats_now},
    }

    base = {
        "ok": True,
        "errors": errors,
        "notes": notes,
        "chats": chat_result.get("chats"),
        "at": _iso(now),
        "llmSummary": cfg.get("llm_summary") is not False,
    }

    if state is None:
        _save_state(ws, new_state)
        return {**base, "baseline": True, "counts": {"commits": 0, "github": 0, "chats": 0}}

    since = state.get("last_run_at") or _iso(now)
    delta = {
        "commits": _commits_since(repo, str(state.get("commit_tip") or ""), ref, since) if tip else [],
        "github": _github_changes(state.get("github") or {}, gh_now, notes),
        "chats": _chat_changes(state.get("chats") or {}, chats_now),
        "errors": errors,
    }
    counts = {k: len(delta[k]) for k in ("commits", "github", "chats")}
    _save_state(ws, new_state)

    if not any(counts.values()):
        return {**base, "counts": counts}

    repo_name = repo.name
    status = github_notes.status(repo)
    if status.get("remote"):
        repo_name = str(status["remote"])
    markdown = _report_markdown(repo_name, since, _iso(now), delta)

    stamp = now.strftime("%Y%m%dT%H%M%SZ")
    report_key = f"gh:report:{stamp}"
    report_note = {
        "title": f"Update report · {now.strftime('%Y-%m-%d %H:%M')} UTC",
        "body": markdown,
        "kind": "github-report",
        "github": {
            "number": 0,
            "state": "report",
            "url": "",
            "thread": [],
            "files": [],
            "synced_at": _iso(now),
            "since": since,
            "counts": counts,
        },
        "meta": {"source": "startup-digest", "at": _iso(now)},
    }
    notes = notes_store.update_notes(ws.notes_path, upsert={report_key: report_note}, db_path=ws.notes_db_path)

    webhook: dict[str, Any] | None = None
    url = str(cfg.get("webhook_url") or "").strip()
    if url:
        webhook = _send_webhook(
            url,
            str(cfg.get("webhook_token") or "").strip(),
            {
                "event": "codebase-graph.cumulative-update",
                "repo": repo_name,
                "since": since,
                "until": _iso(now),
                "counts": counts,
                "commits": delta["commits"],
                "github": delta["github"],
                "chats": [{"title": c["title"], "change": c["change"]} for c in delta["chats"]],
                "reportMarkdown": markdown,
            },
        )

    return {
        **base,
        "notes": notes,
        "counts": counts,
        "reportKey": report_key,
        "reportMarkdown": markdown,
        "webhook": webhook,
    }


def attach_summary(key: str, summary: str) -> dict[str, Any]:
    """Prepend an LLM-written summary (generated client-side) to a report note."""
    if not key.startswith("gh:report:"):
        return {"ok": False, "error": "not a report key"}
    summary = (summary or "").strip()
    if not summary:
        return {"ok": False, "error": "summary required"}
    ws = workspace_mod.get()
    found = {"ok": False}

    def prepend(notes: dict[str, Any]) -> None:
        note = notes.get(key)
        if not isinstance(note, dict):
            return
        found["ok"] = True
        if (note.get("meta") or {}).get("summarized_at"):
            return
        title_line, _, rest = str(note.get("body") or "").partition("\n")
        note["body"] = f"{title_line}\n\n## Summary\n\n{summary}\n\n---\n{rest}"
        note.setdefault("meta", {})["summarized_at"] = _iso(_utc_now())

    notes = notes_store.mutate_notes(ws.notes_path, prepend, db_path=ws.notes_db_path)
    if not found["ok"]:
        return {"ok": False, "error": "report not found"}
    return {"ok": True, "notes": notes}
