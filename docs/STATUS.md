# Status — notes / agents / settings

Branch: `feature/notes-agents`

## Done

### Notes agents (earlier on this branch)
- Bulk **Document files** LLM job → path notes (`meta.source = llm-document`)
- **GitHub** PR/issue sync into notes (`gh:pr:N` / `gh:issue:N`)
- **Chat import** from Cursor transcripts and LangSmith
- **Snapshots** (FS + CRG) capture/compare
- Settings modal viewport fix + smoke script

### Settings IA (this pass)
- Regrouped Settings: **Workspace** · **Indexing** · **AI** · **GitHub** · **Knowledge**
- Long help → `?` hover tooltips
- Model presets (Frontier / Efficient / Local / Granite) via `ModelPicker` optgroups
- Document **quality gate** (generic Guardian-compatible wording, not Granite-hardcoded)
- `docs/USAGE.md` paths updated to the new sections

### Code selection (Inspector)
- Monaco no longer uses a controlled `value` prop (re-apply was freezing drag-select)
- Selection pin bar updates via DOM only (no React re-render mid-drag)
- Line range ignores Monaco’s empty next-line `col 1` end
- Rebuild `dist` when testing on `:8765` (`npm run build`) — Vite `:5173` alone is not what the API serves

## Next (planned, not started)

1. **Shared AI Cursor threads** — merge root Cursor imports into every AI tab; import dedupe; USAGE configure/validate guide for Cursor + LangSmith
2. **LangSmith on in-app chat** — optional wrap of `/api/llm/chat`; persist span/trace on threads; validate send+save
3. **Locked documentation notes** — mark LLM/docs notes; selected-folder document job test + USAGE steps
4. **Git branches** — confirm-gated stash/fetch/rebase; per-branch graph cache; file history; git badges + orphan/other-branch notes/chats

## Dev reminder

| Surface | URL | Notes |
| --- | --- | --- |
| Vite HMR | http://localhost:5173 | Proxies `/api` to Python |
| API + static | http://127.0.0.1:8765 | Serves **built** `dist/` — run `npm run build` after UI changes |
