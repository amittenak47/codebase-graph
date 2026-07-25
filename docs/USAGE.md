# Usage guide

## Start

```bash
python generate.py --root /path/to/repo   # writes data.json
python server.py                          # http://127.0.0.1:8765
npm run dev                               # or: npm run build, then use :8765
```

Open the UI → **Settings (gear)** → **Structural (CRG)** → **Build** (first time). Later use **Update** after code changes. Optional **Embed** enables CRG vector search.

Repo root comes from `generate.py`, not Settings. Backend details: [`MULTI_BACKEND.md`](MULTI_BACKEND.md).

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

- **Command Palette** — files, symbols, semantic hits.
- **Semantic** — CRG FTS (default) or embeddings after **Embed**; or **claude-context** if that backend + sidecar are configured.
- **Serena refine** (optional) — tighten hit line ranges; start `node scripts/serena_sidecar.mjs`, enable in Settings.

## Notifications

The bell next to Settings collects toasts and CRG Build / Update / Embed progress.

## AI chat

Settings → **AI chat provider**: OpenAI-compatible or Ollama. Keys stay in the browser; requests go through the local Python server.
