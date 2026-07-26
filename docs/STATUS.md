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
- Chat storage is **git-branch invariant** (tool-dir `chats.json`, Cursor transcript files)

### Locked documentation notes
- Document job writes `meta.kind=documentation`, `meta.locked=true`; Notes panel is read-only until Unlock
- Target: **full workspace** or **directory** prefix; actions: document missing / document all unlocked / **update** existing
- Update mode second-passes existing note + current source; always skips locked notes
- USAGE small-folder test steps; smoke phase 1 asserts lock meta

## Next (planned)

1. **Git branches** — confirm-gated stash/fetch/rebase; per-branch graph cache; file history; git badges + orphan/other-branch notes/chats

## Dev reminder

| Surface | URL | Notes |
| --- | --- | --- |
| Vite HMR | http://localhost:5173 | Proxies `/api` to Python |
| API + static | http://127.0.0.1:8765 | Serves **built** `dist/` — run `npm run build` after UI changes |
