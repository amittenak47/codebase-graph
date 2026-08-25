# Status — notes / agents / settings

Branch: `feature/notes-agents`

## Done

### Notes agents (earlier on this branch)
- Bulk **Document files** LLM job → path notes (`meta.source = llm-document`)
- **GitHub** PR/issue sync into notes (`gh:pr:N` / `gh:issue:N`)
- **Chat import** from Cursor transcripts and LangSmith
- **Snapshots** (FS + CRG) capture/compare
- Settings modal viewport fix + smoke script

### Settings IA
- Regrouped Settings: **Workspace** · **Indexing** · **AI** · **GitHub** · **Knowledge**
- Long help → `?` hover tooltips
- Model presets (Frontier / Efficient / Local / Granite) via `ModelPicker` optgroups
- Document **quality gate** (generic Guardian-compatible wording, not Granite-hardcoded)

### Code selection (Inspector)
- Monaco uncontrolled buffer + DOM-only pin bar (no React re-render mid-drag)
- Line range ignores Monaco’s empty next-line `col 1` end
- Rebuild `dist` when testing on `:8765` (`npm run build`)

### Shared AI + LangSmith
- Root **Cursor** threads for the scanned graph repo merge into every AI tab (`visibleThreads` filters by Cursor project slug)
- Import **dedupe** / refresh via `externalId`; USAGE configure/validate guide
- Optional **LangSmith tracing** on `/api/llm/chat`; Settings Validate
- Cursor message formatting: readable text, eye metadata, tool mini-cards, source filters, timestamps
- Chat storage is **git-branch invariant** (tool-dir SQLite / chats stub); threads may carry `git` metadata for filtering

### Locked documentation notes
- Document job writes `meta.kind=documentation`, `meta.locked=true`; Notes panel is read-only until Unlock
- Target: **full workspace** or **directory** prefix; actions: document missing / document all unlocked / **update** existing
- Update mode second-passes existing note + current source; always skips locked notes
- USAGE small-folder test steps; smoke phase 1 asserts lock meta

### Cursor hot set + refresh safety
- Top-K Cursor load + search older imports; refresh no longer wipes imports via stub/app-only PUT

### Git branches (this pass)
- Confirm-gated **Stash** / **Fetch** / **Rebase** + safer **Switch** (optional auto-stash) in Settings → GitHub
- Per-branch graph cache under `workspaces/<slug>/graphs/<branch>/<sha>/` (`data.json` + optional CRG); switch loads cache or regenerates
- Inspector Code **History** dropdown → `git log --follow` / `git show` (read-only, no graph swap)
- Notes/chats stamped with `git: { branch, commit }`; badges; AI/Notes filters for current vs all branches; orphan path notes list

### Per-repo workspaces
- Graph, notes, chats, snapshots, and branch caches live under `workspaces/<slug>/` (tool folder, gitignored)
- First start migrates leftover tool-root `data.json` / `notes.db` / `graphs/` / `snapshots/` into the slug for that `root_path`
- `generate.py --root` and Settings → Workspace → **Scanned repo** → Open share `POST /api/workspaces/open`
- CRG index still lives in each scanned repo’s `.code-review-graph/`

### Reasoning effort (chat + document)
- Chat: composer **Reasoning** + Settings → AI (same store). `Dirk-Qwen3.8-…` matches the Qwen3 heuristic.
- Document job: own **Reasoning** row under Run job — does not inherit chat. Only sent when the generator looks like a reasoning model; quality gate never gets it.
- llama.cpp: `reasoning_effort` + `chat_template_kwargs`; Ollama: `think`; OpenAI: `reasoning_effort` (no temperature). Reply `reasoning_content` / `<think>` shown in chat, stripped from notes.

### CRG CLI on Windows
- Bridge prefers `python -m code_review_graph`. The venv `code-review-graph.exe` trampoline often exits 1 with empty output, which showed as **INDEX Not ready — failed to parse status**.

### Chat repo context
- Send injects `rootName`/`rootPath`/`gitRef` plus CRG compact context and semantic/FTS hit text. Does not send embedding vectors.
- Retrieve pins selection (focus, selected path, open workspace files) and original CRG symbol-search hits. Not a Send alias.

## Next (planned)

_(none — git-branches was the last planned item on this roadmap)_

## Dev reminder

| Surface | URL | Notes |
| --- | --- | --- |
| Vite HMR | http://localhost:5173 | Proxies `/api` to Python |
| API + static | http://127.0.0.1:8765 | Serves **built** `dist/` — run `npm run build` after UI changes |
