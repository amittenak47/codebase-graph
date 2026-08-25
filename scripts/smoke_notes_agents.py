"""Small educational smoke tests for notes-agents phases 1→2→4→3."""

from __future__ import annotations

import json
import os
import shutil
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
os.chdir(ROOT)
import sys
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Point Guardian rubrics at the external stack for this run
GUIDE = Path(r"C:\Users\Amit\Models\granite-doc-stack\guidelines")
if GUIDE.is_dir():
    os.environ["GRANITE_GUIDELINES_DIR"] = str(GUIDE)

import backends_config
import chat_import
import document_notes
import github_notes
import notes_store
import snapshots_store
import workspace


def banner(title: str) -> None:
    print("\n" + "=" * 60)
    print(title.encode("ascii", "replace").decode("ascii"))
    print("=" * 60)


def ws_paths():
    return workspace.get()


def phase1() -> None:
    banner("Phase 1 — Bulk LLM document notes")
    all_files = document_notes.list_file_paths_from_data()[:5000]
    components = [
        p
        for p in all_files
        if p.replace("\\", "/").startswith("components/")
        and not p.endswith("Cargo.toml")
        and "/tests/" not in p.replace("\\", "/")
    ]
    print(f"Files under components/: {len(components)} (of {len(all_files)} scanned)")
    print(f"Guidelines dir: {document_notes.guidelines_dir()}")
    rubric = document_notes.load_rubric()
    print(f"Rubric loaded: {bool(rubric)} ({len(rubric)} chars)")

    calls: list[str] = []

    def fake_llm(payload: dict) -> dict:
        msgs = payload.get("messages") or []
        model = payload.get("model") or "?"
        # Guardian asks for PASS/FAIL
        sys0 = (msgs[0].get("content") if msgs else "") or ""
        if "Guardian" in sys0 or "PASS or FAIL" in sys0:
            calls.append(f"guardian:{model}")
            return {"content": "PASS\nLooks grounded and concise."}
        # Generator
        path = "unknown"
        for m in msgs:
            c = m.get("content") or ""
            if c.startswith("File path:"):
                path = c.split("\n", 1)[0].replace("File path:", "").strip()
                break
        calls.append(f"instruct:{model}")
        name = Path(path).name
        return {
            "content": (
                f"# {name}\n\n"
                f"Purpose: demo note for `{path}`.\n\n"
                f"- Key exports: (mocked)\n"
                f"- Fits the module as a smoke-test artifact.\n"
            )
        }

    # Enable guardian for this demo via env-backed config merge
    cfg = backends_config.load_backends()
    cfg.setdefault("document", {})
    cfg["document"]["guardian_enabled"] = True
    cfg["document"]["generator_model"] = "mock-granite-instruct"
    cfg["document"]["guardian_model"] = "mock-granite-guardian"
    cfg["document"]["guidelines_dir"] = str(GUIDE) if GUIDE.is_dir() else ""
    backends_config.save_backends(cfg)

    # Prefer a couple of small-looking components/*.rs files (not .cargo)
    prefer = [
        p
        for p in components
        if p.endswith((".rs", ".py", ".js", ".jsx", ".ts", ".tsx"))
    ][:2]
    targets = prefer or components[:2]
    if not targets:
        raise SystemExit("No components/ files found in data.json — regenerate against a repo that has components/")
    print(f"Documenting (mocked LLM): {targets}")

    # Drop earlier smoke notes so we can re-document cleanly
    live = ws_paths()
    notes_path = live.notes_path
    notes = notes_store.load_notes_file(notes_path)
    dirty = False
    if ".cargo/config.toml" in notes:
        del notes[".cargo/config.toml"]
        dirty = True
        print("Removed leftover smoke note: .cargo/config.toml")
    for t in targets:
        if t in notes:
            del notes[t]
            dirty = True
    if dirty:
        notes_store.save_notes_with_history(notes_path, notes, db_path=live.notes_db_path)
        print(f"Cleared prior notes for: {targets}")

    repo = live.root
    if not repo.is_dir():
        data = json.loads(live.data_path.read_text(encoding="utf-8")) if live.data_path.is_file() else {}
        repo = Path(data.get("root_path") or ROOT)

    document_notes._set_job(
        running=True,
        total=0,
        done=0,
        written=0,
        skipped=0,
        failed=0,
        message="demo",
        log=[],
        ok=None,
        error=None,
        current_path=None,
        started_at=document_notes._utc_now(),
        finished_at=None,
    )
    document_notes._run_document_job(
        repo=repo,
        mode="selected",
        paths=targets,
        directory=None,
        llm_settings={"provider": "ollama", "baseUrl": "http://127.0.0.1:11434", "model": "mock"},
        llm_chat=fake_llm,
    )
    job = document_notes.job_snapshot()
    print(f"Job result: written={job.get('written')} skipped={job.get('skipped')} failed={job.get('failed')}")
    if job.get("written") != len(targets):
        raise SystemExit(f"Expected written={len(targets)}, got {job.get('written')}")
    print(f"LLM calls: {calls}")
    notes = notes_store.load_notes_file(notes_path)
    for t in targets:
        n = notes.get(t) or {}
        meta = n.get("meta") or {}
        print(
            f"  note[{t}]: title={n.get('title')!r} source={meta.get('source')} "
            f"kind={meta.get('kind')} locked={meta.get('locked')} guardian={meta.get('guardian')}"
        )
        body = (n.get("body") or "")[:120].replace("\n", " ")
        print(f"    body: {body}…")
        if meta.get("kind") != "documentation" or not meta.get("locked"):
            raise SystemExit(f"Expected locked documentation meta on {t}")

    # Locked notes must be skipped on a second "all" pass
    calls.clear()
    document_notes._set_job(
        running=True,
        total=0,
        done=0,
        written=0,
        skipped=0,
        failed=0,
        message="demo-locked",
        log=[],
        ok=None,
        error=None,
        current_path=None,
        started_at=document_notes._utc_now(),
        finished_at=None,
    )
    document_notes._run_document_job(
        repo=repo,
        mode="all",
        paths=targets,
        directory=None,
        llm_settings={"provider": "ollama", "baseUrl": "http://127.0.0.1:11434", "model": "mock"},
        llm_chat=fake_llm,
    )
    job2 = document_notes.job_snapshot()
    print(f"Re-document locked: written={job2.get('written')} skipped={job2.get('skipped')} calls={calls}")
    if job2.get("written"):
        raise SystemExit("Locked notes should not be overwritten")

    # Unlock one note, then update mode should revise it
    unlock = targets[0]
    notes = notes_store.load_notes_file(notes_path)
    notes[unlock]["meta"]["locked"] = False
    notes_store.save_notes_with_history(notes_path, notes, db_path=ws_paths().notes_db_path)
    calls.clear()
    document_notes._set_job(
        running=True,
        total=0,
        done=0,
        written=0,
        skipped=0,
        failed=0,
        message="demo-update",
        log=[],
        ok=None,
        error=None,
        current_path=None,
        started_at=document_notes._utc_now(),
        finished_at=None,
    )
    document_notes._run_document_job(
        repo=repo,
        mode="update",
        paths=[unlock],
        directory=None,
        llm_settings={"provider": "ollama", "baseUrl": "http://127.0.0.1:11434", "model": "mock"},
        llm_chat=fake_llm,
    )
    job3 = document_notes.job_snapshot()
    notes = notes_store.load_notes_file(notes_path)
    meta_u = (notes.get(unlock) or {}).get("meta") or {}
    print(
        f"Update after unlock: written={job3.get('written')} locked_again={meta_u.get('locked')} "
        f"updated={meta_u.get('updated')}"
    )
    if not job3.get("written") or not meta_u.get("locked") or not meta_u.get("updated"):
        raise SystemExit("Update mode should rewrite unlocked note and re-lock it")

    # Directory prefix filter sanity (Servo tree uses components/, not src/)
    under = document_notes.filter_paths_by_directory(all_files, "components/allocator")
    print(f"filter components/allocator -> {len(under)} paths (of {len(all_files)})")
    if not under:
        raise SystemExit("expected files under components/allocator")
    if not all(p.startswith("components/allocator/") or p == "components/allocator" for p in under):
        raise SystemExit("directory filter leaked paths outside prefix")


def phase2() -> None:
    banner("Phase 2 — GitHub PR/issue notes")
    st = github_notes.status(ROOT)
    print(f"gh available: {st.get('gh')}  remote={st.get('remote') or st.get('hint') or st.get('error')}")
    if st.get("gh"):
        res = github_notes.sync(ROOT, types=["pr", "issue"], state="all", limit=3)
        print(f"sync ok={res.get('ok')} imported={res.get('imported')} errors={res.get('errors')}")
        notes = notes_store.load_notes_file(notes_path)
        gh_keys = sorted(k for k in notes if k.startswith("gh:"))[:5]
        print(f"GitHub note keys: {gh_keys}")
        if gh_keys:
            sample = notes[gh_keys[0]]
            gh = sample.get("github") or {}
            print(
                f"  sample {gh_keys[0]}: state={gh.get('state')} "
                f"thread={len(gh.get('thread') or [])} files={len(gh.get('files') or [])} "
                f"base={gh.get('base')}←{gh.get('head')}"
            )
    else:
        # Offline demo of payload shape the UI expects
        demo = github_notes._map_issue(
            {
                "number": 1,
                "title": "Demo PR",
                "body": "Summary of the change.",
                "url": "https://example.com/pr/1",
                "state": "OPEN",
                "createdAt": "2026-01-01T00:00:00Z",
                "author": {"login": "you"},
                "labels": [{"name": "docs"}],
                "baseRefName": "main",
                "headRefName": "feature/notes-agents",
                "comments": [
                    {"author": {"login": "reviewer"}, "createdAt": "2026-01-02T00:00:00Z", "body": "LGTM"}
                ],
                "files": [
                    {
                        "path": "server.py",
                        "status": "modified",
                        "additions": 10,
                        "deletions": 2,
                        "patch": "@@\n-old\n+new\n",
                    }
                ],
            },
            kind="pr",
        )
        print("Offline sample payload (what Inspector -> GitHub renders):")
        print(json.dumps({"title": demo["title"], "kind": demo["kind"], "github": {k: demo["github"][k] for k in ("number", "state", "base", "head", "thread", "files")}}, indent=2)[:900])
        br = github_notes.list_branches(ROOT)
        print(f"Local branches (metadata only): {len(br.get('branches') or [])} - sample {(br.get('branches') or [])[:5]}")


def phase4() -> None:
    banner("Phase 4 — Cursor / LangSmith → chats + traces + dedupe")
    # Tiny synthetic Cursor JSONL
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "demo-transcript.jsonl"
        lines = [
            {"role": "user", "content": "Explain server.py routes"},
            {
                "role": "assistant",
                "content": [
                    {"type": "thinking", "thinking": "I should open server.py first."},
                    {"type": "tool_use", "name": "Read", "input": {"path": "server.py"}, "id": "t1"},
                    {"type": "text", "text": "Here is a short overview of the API routes."},
                ],
            },
        ]
        p.write_text("\n".join(json.dumps(x) for x in lines) + "\n", encoding="utf-8")
        res = chat_import.import_cursor(transcripts_dir=td, limit=5, path="", root=None)
        print(f"Cursor import: ok={res.get('ok')} imported={res.get('imported')} skipped={res.get('skipped')} path={res.get('path')!r}")
        chats = notes_store.load_chats_from_db()
        threads = (chats.get("byPath") or {}).get("") or []
        if threads:
            t = threads[0]
            print(f"  root thread: title={t.get('title')!r} source={t.get('source')} externalId={t.get('externalId')!r}")
            print(f"  msgs={len(t.get('messages') or [])}")
            trace = t.get("trace") or {}
            print(f"  trace tool_calls={len(trace.get('tool_calls') or [])} runs={len(trace.get('runs') or [])}")
            print(f"  first tool: {(trace.get('tool_calls') or [{}])[0].get('name')}")
            think_msgs = [
                m
                for m in (t.get("messages") or [])
                if isinstance((m.get("meta") or {}).get("thinking"), list)
                and (m.get("meta") or {}).get("thinking")
            ]
            print(f"  thinking messages={len(think_msgs)}")
        again = chat_import.import_cursor(transcripts_dir=td, limit=5, path="")
        print(
            f"Cursor re-import: imported={again.get('imported')} skipped={again.get('skipped')} "
            f"updated={again.get('updated')} (expect imported=0 updated>=1)"
        )

    # Live bubble DB (thinking) when this machine has Cursor history for the repo
    import cursor_bubbles

    bubble = cursor_bubbles.list_threads_for_root(ROOT, limit=2)
    print(
        f"Bubble DB: ok={bubble.get('ok')} scanned={bubble.get('scanned')} "
        f"workspaceIds={bubble.get('workspaceIds')} db={bubble.get('dbPath')}"
    )
    if bubble.get("threads"):
        bt = bubble["threads"][0]
        think_n = sum(
            1
            for m in (bt.get("messages") or [])
            if isinstance((m.get("meta") or {}).get("thinking"), list)
            and (m.get("meta") or {}).get("thinking")
        )
        tool_n = sum(1 for m in (bt.get("messages") or []) if m.get("role") == "tool" or m.get("tool"))
        print(
            f"  sample bubble thread: title={bt.get('title')!r} "
            f"msgs={len(bt.get('messages') or [])} thinking={think_n} tools={tool_n} "
            f"externalId={bt.get('externalId')!r}"
        )

    slug = chat_import.path_to_cursor_slug(r"C:\Users\Amit\Documents\servo")
    print(f"Cursor slug(servo)={slug!r} (expect c-Users-Amit-Documents-servo)")
    dirs = chat_import.cursor_transcript_dirs_for_root(r"C:\Users\Amit\Documents\servo")
    print(f"Cursor dirs for servo: {[str(d) for d in dirs]}")

    # LangSmith without key → expected soft failure
    ls = chat_import.import_langsmith(limit=1, path="")
    print(f"LangSmith without key: ok={ls.get('ok')} error={ls.get('error')}")

    # Tracing off → wrap returns call result with no trace
    import langsmith_bridge

    wrapped = langsmith_bridge.wrap_llm_call(
        cfg={"tracing": False},
        model="test",
        messages=[{"role": "user", "content": "hi"}],
        call=lambda: {"content": "ok", "raw": {}},
    )
    print(f"LangSmith wrap (tracing off): content={wrapped.get('content')!r} has_trace={bool(wrapped.get('trace'))}")

    # Validate without key
    val = langsmith_bridge.validate_langsmith(api_key="", project="")
    print(f"LangSmith validate empty: ok={val.get('ok')} error={val.get('error')}")


def phase3() -> None:
    banner("Phase 3 — FS + CRG snapshots (compare-only)")
    if not ws_paths().data_path.is_file():
        print("SKIP: no data.json")
        return
    a = snapshots_store.create_snapshot("demo-before", root=ROOT, crg_status={"node_count": 10, "edge_count": 5, "built_at_commit": "aaa"})
    print(f"Snapshot A: ok={a.get('ok')} id={a.get('snapshot', {}).get('id')} nodes={a.get('snapshot', {}).get('filesystem', {}).get('nodes')}")
    # Tweak a copy to create a diff: temporarily write a second snapshot from same file (identical)
    # then mutate filesystem.json of B for demo
    b = snapshots_store.create_snapshot("demo-after", root=ROOT, crg_status={"node_count": 12, "edge_count": 6, "built_at_commit": "bbb"})
    bid = b.get("snapshot", {}).get("id")
    if bid:
        fs_path = ws_paths().snapshots_dir / bid / "filesystem.json"
        data = json.loads(fs_path.read_text(encoding="utf-8"))
        # ensure tree has a fake extra file entry for path-set walk
        tree = data.get("tree")
        if isinstance(tree, dict):
            children = list(tree.get("children") or [])
            children.append({"kind": "file", "name": "__snapshot_demo_new__.txt", "loc": 3})
            tree["children"] = children
            fs_path.write_text(json.dumps(data), encoding="utf-8")
        aid = a.get("snapshot", {}).get("id")
        cmp = snapshots_store.compare(aid, bid)
        print(
            f"Compare A→B: added={cmp.get('fs', {}).get('added_count')} "
            f"removed={cmp.get('fs', {}).get('removed_count')} "
            f"changed={cmp.get('fs', {}).get('changed_count')}"
        )
        print(f"  added sample: {(cmp.get('fs', {}).get('added') or [])[:3]}")
        print(f"  CRG nodes: {cmp.get('crg', {}).get('a', {}).get('node_count')} → {cmp.get('crg', {}).get('b', {}).get('node_count')}")
        # cleanup demo snapshots
        snapshots_store.delete_snapshot(aid)
        snapshots_store.delete_snapshot(bid)
        print("Cleaned up demo snapshots.")


def main() -> None:
    print("Notes-agents smoke demos (educational)")
    print(f"Repo tool dir: {ROOT}")
    print(f"gh on PATH: {bool(shutil.which('gh'))}")
    phase1()
    phase2()
    phase4()
    phase3()
    banner("Phase workspaces — two-repo isolation")
    import subprocess

    ws_script = ROOT / "scripts" / "smoke_workspaces.py"
    subprocess.check_call([sys.executable, str(ws_script)], cwd=str(ROOT))
    banner("Done — how to try in the UI")
    print(
        """
1) Document files: Settings → Document files… (needs Ollama/OpenAI in AI chat provider)
2) GitHub: Inspector → GitHub → Sync (needs `gh auth login`)
3) Chat import: Settings → Import Cursor / AI tab → Import Cursor
4) Snapshots: Settings → Snapshots → Capture / Compare
"""
    )


if __name__ == "__main__":
    main()
