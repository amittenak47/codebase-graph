# Codebase Graph

Interactive filesystem graph for **any** repository — expand folders in place, hide
nodes, pan/zoom, and edit notes or files in the side panel.

## Stack

- **React + Vite** — app shell and inspector
- **SVG graph** — in-place expand (camera preserved)
- **`generate.py`** — one-shot tree index → `data.json`
- **`server.py`** — static files + sandboxed `GET/PUT` for files and `notes.json`

## Quick start

```bash
# Index a repo (writes data.json)
python generate.py --root /path/to/repo

# API + static (port 8765)
python server.py

# UI (dev) — proxies /api and data.json to the Python server
npm install
npm run dev
```

Open the URL Vite prints (usually http://127.0.0.1:5173).

### Production-style

```bash
npm run build
python server.py
# open http://127.0.0.1:8765
```

## Usage

- **Double-click** a directory to **focus** it — the graph compacts to that subtree (parent stub + children), so deep navigation stays readable.
- **Drag nodes** to rearrange; use **Stretch** / **Depth** sliders to space the layout; **Reset positions** clears manual placement.
- **Drag** the background to pan; **scroll** to zoom; **Fit** recenters; **Up** / **Root** / breadcrumbs change focus.
- Expand/collapse and focus changes **animate** between layouts.
- **Hide** / **Unhide** from the inspector (or Unhide all in the toolbar).
- **Notes** — edit title/body and Save note (writes `notes.json` via the API).
- **Files** — when a file is selected, view/edit contents and Save file (writes into the scanned repo root from `data.json`).

## API

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/meta` | Root path / stats |
| GET/PUT | `/api/notes` | Load/save notes object |
| GET/PUT | `/api/file?path=` / body `{path,content}` | Load/save UTF-8 file under repo root |

Paths are sandboxed to `root_path` in `data.json`.

## Layout modes for the tool itself

See `generate.py --help` for `--root`, embedded `codebase-graph/` parent detection, and `./repo` attach.
