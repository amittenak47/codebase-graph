# Usage guide

## Start

```bash
python generate.py --root /path/to/repo   # once (writes data.json + root_path)
python server.py                          # http://127.0.0.1:8765 — reuses root from data.json
npm run dev                               # http://localhost:5173
```

Open the UI at **http://localhost:5173/**. Repo root comes from `data.json` after generate — you do **not** pass `--root` to `server.py` each time.

If the UI shows empty / proxy errors, you likely have duplicate servers. Clean both API (:8765) and Vite (:5173):

```bash
npm run stop          # kill both
python server.py      # replaces any leftover API listener by default
npm run dev
```

Or one-shot: `npm run serve:clean` / `npm run dev:clean`.

## Graph

| Action | Result |
| --- | --- |
| Click node | Select / inspect |
| Double-click folder | Focus that subtree |
| Drag node / background | Reposition / pan |
| Scroll | Zoom |
| Pack / Stretch / Depth | Layout density |
| Up / Root | Leave focus |

Hide nodes from the inspector; unhide from the toolbar.

## Inspector

- **Insights / Impact / Relations** — CRG blast radius, callers, imports (needs Build).
- **Overview / Trace** — symbols and call paths from the CRG index.
- **Notes** — path-scoped notes (saved via API).
- **AI** — chat with optional structural context + Retrieve.
- **Workspace** — open/edit files from the left rail or inspector.

## Search

- **Command Palette** (`Ctrl/Cmd+K` or the magnifying glass) — tabs:
  - **Paths** — filesystem names from `data.json` (instant).
  - **Symbols** — CRG symbol FTS (needs Build).
  - **Semantic** — meaning search via Settings backend (CRG Embed and/or FTS → often **hybrid**; or claude-context). Not Paths.
  - **Commands** — app actions.
  - **All** — mix of the above.
- Results for **Symbols** and **Semantic** are cached while the palette stays open, so switching tabs for the same query does not re-fetch.
- **Hybrid** — CRG combined full-text + vector embeddings (after **Embed**). Shown in the palette footer as the search mode.
- **Serena** — optional refine of hit line ranges after Semantic/Retrieve; does **not** discover or list results by itself. Start `node scripts/serena_sidecar.mjs` and enable refine in Settings.
- Semantic queries can take a few seconds on large repos; the palette shows a spinner while waiting.

## Notes

- Path and selection note bodies are **Markdown** (GFM). Use Preview in the Notes tab; Overview renders Markdown too.
- **Delete** removes the current note (history keeps a copy). History **×** removes only that revision. **⧉** duplicates a revision and saves it as the current note.

## Notifications

The bell next to Settings collects toasts and CRG Build / Update / Embed progress.

## AI chat

Settings → **AI chat provider**: OpenAI-compatible or Ollama. Keys stay in the browser; requests go through the local Python server.
