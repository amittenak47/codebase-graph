"""Two-repo workspace isolation. Uses CODEBASE_GRAPH_HOME so live servo data is untouched."""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def run() -> None:
    home = Path(tempfile.mkdtemp(prefix="cg-ws-home-"))
    repo_a = Path(tempfile.mkdtemp(prefix="cg-ws-a-"))
    repo_b = Path(tempfile.mkdtemp(prefix="cg-ws-b-"))
    prev_home = os.environ.get("CODEBASE_GRAPH_HOME")
    os.environ["CODEBASE_GRAPH_HOME"] = str(home)
    try:
        import notes_store
        import workspace

        workspace.reset_for_tests()

        (repo_a / "hello.txt").write_text("alpha\n", encoding="utf-8")
        (repo_b / "other.txt").write_text("beta\n", encoding="utf-8")

        r1 = workspace.open_root(repo_a, regenerate=True)
        if not r1.get("ok") or not r1.get("generated"):
            raise SystemExit(f"open A failed: {r1}")
        ws_a = workspace.paths_for(repo_a)
        notes_store.save_notes_with_history(
            ws_a.notes_path,
            {"hello.txt": {"title": "A", "body": "from A"}},
            db_path=ws_a.notes_db_path,
        )
        a_body = (notes_store.load_notes_file(ws_a.notes_path).get("hello.txt") or {}).get("body")
        if a_body != "from A":
            raise SystemExit(f"note A missing after save: {a_body!r}")

        r2 = workspace.open_root(repo_b, regenerate=True)
        if not r2.get("ok"):
            raise SystemExit(f"open B failed: {r2}")
        if workspace.get().root.resolve() != repo_b.resolve():
            raise SystemExit(f"current root not B: {workspace.get().root}")
        notes_b = notes_store.load_notes_file(workspace.get().notes_path)
        if "hello.txt" in notes_b:
            raise SystemExit("B workspace inherited A's notes")
        still_a = notes_store.load_notes_file(ws_a.notes_path)
        if (still_a.get("hello.txt") or {}).get("body") != "from A":
            raise SystemExit("A notes.db clobbered when opening B")

        r3 = workspace.open_root(repo_a, regenerate=False)
        if not r3.get("ok"):
            raise SystemExit(f"switch back to A failed: {r3}")
        if r3.get("generated"):
            raise SystemExit("switch back to A regenerated (should reuse data.json)")
        again = notes_store.load_notes_file(workspace.get().notes_path)
        if (again.get("hello.txt") or {}).get("body") != "from A":
            raise SystemExit(f"A note missing after switch-back: {again}")
        data = json.loads(workspace.get().data_path.read_text(encoding="utf-8"))
        if Path(data.get("root_path") or "").resolve() != repo_a.resolve():
            raise SystemExit(f"data.json root_path mismatch: {data.get('root_path')}")

        known = workspace.list_known()
        slugs = {k["slug"] for k in known}
        if ws_a.slug not in slugs or workspace.paths_for(repo_b).slug not in slugs:
            raise SystemExit(f"list_known missing A/B: {known}")

        # Legacy tool-root files move into workspaces/<slug>/
        workspace.reset_for_tests()
        leftover = Path(tempfile.mkdtemp(prefix="cg-ws-legacy-"))
        os.environ["CODEBASE_GRAPH_HOME"] = str(leftover)
        workspace.reset_for_tests()
        (leftover / "data.json").write_text(
            json.dumps(
                {
                    "root_path": str(repo_a),
                    "root_name": "legacy-a",
                    "stats": {"dirs": 1, "files": 1},
                    "tree": {"name": "legacy-a", "kind": "dir", "children": []},
                }
            ),
            encoding="utf-8",
        )
        (leftover / "notes.json").write_text(
            json.dumps({"hello.txt": {"title": "legacy", "body": "moved"}}),
            encoding="utf-8",
        )
        mig = workspace.migrate_legacy()
        if not mig.get("ok"):
            raise SystemExit(f"migrate_legacy failed: {mig}")
        if (leftover / "data.json").exists() or (leftover / "notes.json").exists():
            raise SystemExit("legacy files still at home after migrate")
        dest = leftover / "workspaces" / workspace.slug_for(repo_a)
        if not (dest / "data.json").is_file() or not (dest / "notes.json").is_file():
            raise SystemExit(f"legacy files not in workspace dir: {dest}")
        shutil.rmtree(leftover, ignore_errors=True)

        print(f"OK two-repo isolation (home={home})")
        print(f"  A slug={ws_a.slug} note kept")
        print(f"  B slug={workspace.paths_for(repo_b).slug} empty notes")
        print("  switch-back A without regenerate restored note")
        print("  migrate_legacy moved leftover data.json + notes.json")
    finally:
        if prev_home is None:
            os.environ.pop("CODEBASE_GRAPH_HOME", None)
        else:
            os.environ["CODEBASE_GRAPH_HOME"] = prev_home
        import workspace as workspace_mod

        workspace_mod.reset_for_tests()
        shutil.rmtree(home, ignore_errors=True)
        shutil.rmtree(repo_a, ignore_errors=True)
        shutil.rmtree(repo_b, ignore_errors=True)


if __name__ == "__main__":
    run()
