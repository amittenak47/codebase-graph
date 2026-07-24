# Codebase Graph

Standalone filesystem graph explorer for **any** repository. Index a tree into
`data.json`, browse it in a polished static viewer, and attach explanations in
`notes.json`.

## Ways to use it

### 1. Point at any repo

```bash
python generate.py --root /path/to/any/repo
python -m http.server 8765
# open http://localhost:8765
```

### 2. Copy into an existing project

```text
my-project/
  codebase-graph/     ← this tool
  src/
  ...
```

```bash
cd my-project/codebase-graph
python generate.py          # auto-detects parent repo
python -m http.server 8765
```

### 3. Attach a clone beside the tool

```text
codebase-graph/           ← this tool (standalone checkout)
  repo/                   ← git clone of the project you want to explore
  generate.py
  index.html
  ...
```

```bash
git clone <your-repo-url> repo
python generate.py          # auto-detects ./repo
python -m http.server 8765
```

## Notes

Edit `notes.json` (PR-friendly). Keys are repo-relative paths:

```json
{
  "": { "title": "Root", "body": "Overview of the project." },
  "src/main": { "title": "Main", "body": "Application entrypoint." }
}
```

## Exclusions

Always skipped: `.git`, `node_modules`, `target`, `dist`, `build`, caches,
editor dirs, and a nested `codebase-graph` folder (so the tool does not index itself).

Default path prefix skip: `tests/wpt` (huge in some engines; harmless elsewhere).

```bash
python generate.py --root ../servo --no-default-excludes
python generate.py --root ../servo --exclude vendor --exclude third_party/huge
python generate.py --check
```

## Develop

No build step. Viewer is static HTML/CSS/JS. Regenerate after tree changes:

```bash
python generate.py --root <repo>
```

`data.json` is gitignored — generate it locally for the repo you are exploring.
