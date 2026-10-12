import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  chatCompletion,
  fetchChatHistory,
  fetchCrgContext,
  fetchFile,
  fetchSemanticSearch,
  restoreChatRevision,
  searchCursorThreads,
} from "../api";
import {
  compareThreadsByDate,
  filterThreads,
  formatTs,
  THREAD_FILTERS,
  threadDisplayTitle,
  threadSourceKey,
  threadTimestamp,
} from "../chatFormat";
import {
  appThreadHomePath,
  deleteThread,
  homePathForThread,
  newThread,
  pinThreadIntoChats,
  removeThreadFromAppBackup,
  upsertThread,
  visibleThreads,
} from "../chats";
import { formatGitBadge, matchesCurrentGit } from "../gitFormat";
import { loadLlmSettings, providerNeedsApiKey, normalizeReasoningEffort, modelSupportsReasoningEffort, saveLlmSettings } from "../llmSettings";
import { loadUiSettings } from "../uiSettings";
import ChatMessageList from "./ChatMessageList";
import ReasoningEffortSelect from "./ReasoningEffortSelect";

/** Turn CRG / semantic search rows into text the chat model can read (not raw vectors). */
function hitsToPromptBlock(res) {
  const hits = Array.isArray(res?.results) ? res.results : [];
  if (!hits.length) return "";
  const lines = hits.map((h, i) => {
    const loc = h.path ? `${h.path}${h.line_start ? `:${h.line_start}` : ""}` : "";
    const sig = h.signature ? ` — ${String(h.signature).slice(0, 240)}` : "";
    return `${i + 1}. ${h.kind || "sym"} ${h.name || h.qualified_name || "?"}${loc ? ` (${loc})` : ""}${sig}`;
  });
  return `Retrieved codebase context (${res.search_mode || "fts"}):\n${lines.join("\n")}`;
}

function TraceBlock({ trace, hideTools = false }) {
  const [open, setOpen] = useState(false);
  if (!trace || typeof trace !== "object") return null;
  // Inline Tool · rows already cover Cursor tool_calls — don't dump them twice.
  const tools = hideTools ? [] : Array.isArray(trace.tool_calls) ? trace.tool_calls : [];
  const runs = Array.isArray(trace.runs) ? trace.runs : [];
  const raw = hideTools ? null : trace.raw;
  if (!tools.length && !runs.length && !raw) return null;
  return (
    <div className="ai-trace">
      <button type="button" className="btn btn-ghost btn-sm ai-trace-toggle" onClick={() => setOpen((v) => !v)}>
        {open ? "Hide trace" : "Trace"}
        {tools.length ? ` · ${tools.length} tools` : ""}
        {runs.length ? ` · ${runs.length} runs` : ""}
      </button>
      {open ? (
        <div className="ai-trace-body">
          {tools.length ? (
            <ul className="ai-trace-tools">
              {tools.map((tc, i) => (
                <li key={tc.id || i}>
                  <strong>{tc.name || "tool"}</strong>
                  <pre>{typeof tc.input === "string" ? tc.input : JSON.stringify(tc.input ?? tc, null, 2)}</pre>
                </li>
              ))}
            </ul>
          ) : null}
          {runs.length ? (
            <pre className="ai-trace-runs">{JSON.stringify(runs, null, 2)}</pre>
          ) : null}
          {raw ? <pre className="ai-trace-runs">{JSON.stringify(raw, null, 2)}</pre> : null}
        </div>
      ) : null}
    </div>
  );
}

export default function AiChatPanel({
  path,
  fileContent,
  chats,
  onChatsChange,
  onRefreshChats,
  pendingPin,
  onPendingPinConsumed,
  pendingAsk = null,
  onPendingAskConsumed,
  rootPath = "",
  rootName = "",
  gitRef = null,
  focusPath = "",
  selectedKind = "",
  openFilePaths = [],
}) {
  const pathKey = path ?? "";
  const isRepoRoot = pathKey === "";
  const threads = useMemo(
    () => visibleThreads(chats, pathKey, rootPath),
    [chats, pathKey, rootPath]
  );
  const [sourceFilter, setSourceFilter] = useState("all");
  const [gitScope, setGitScope] = useState("current");
  const filteredThreads = useMemo(() => {
    let list = filterThreads(threads, sourceFilter);
    if (gitScope === "current" && gitRef) {
      list = list.filter((t) => matchesCurrentGit(t.git, gitRef));
    }
    return [...list].sort(compareThreadsByDate);
  }, [threads, sourceFilter, gitScope, gitRef]);
  const filterCounts = useMemo(() => {
    const counts = { all: threads.length, local: 0, cursor: 0, langsmith: 0 };
    for (const t of threads) {
      const k = threadSourceKey(t);
      if (counts[k] != null) counts[k] += 1;
    }
    return counts;
  }, [threads]);
  const cursorTotal = Number(chats?.cursorTotal) || 0;
  const hasMoreCursor = cursorTotal > filterCounts.cursor;
  const visibleFilters = useMemo(
    () => THREAD_FILTERS.filter((f) => f.id === "all" || filterCounts[f.id] > 0 || (f.id === "cursor" && cursorTotal > 0)),
    [filterCounts, cursorTotal]
  );
  const [activeId, setActiveId] = useState(filteredThreads[0]?.id || threads[0]?.id || null);
  const [draft, setDraft] = useState("");
  const [threadQuery, setThreadQuery] = useState("");
  const [archiveHits, setArchiveHits] = useState([]);
  const [archiveMeta, setArchiveMeta] = useState({ total: 0, offset: 0, limit: 20 });
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const [loadMoreExhausted, setLoadMoreExhausted] = useState(false);
  const searchTimer = useRef(null);
  const loadMoreLock = useRef(false);
  const loadMoreSentinelRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const pinHandled = useRef(null);
  // Latest chats for code that resumes after an await (LLM replies) — the prop closure is stale.
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const [reasoningEffort, setReasoningEffort] = useState(
    () => normalizeReasoningEffort(loadLlmSettings().reasoningEffort)
  );
  const [chatModel, setChatModel] = useState(() => loadLlmSettings().model || "");

  useEffect(() => {
    function syncLlm() {
      const cfg = loadLlmSettings();
      setReasoningEffort(normalizeReasoningEffort(cfg.reasoningEffort));
      setChatModel(cfg.model || "");
    }
    window.addEventListener("codebase-graph-llm-changed", syncLlm);
    return () => window.removeEventListener("codebase-graph-llm-changed", syncLlm);
  }, []);

  useEffect(() => {
    if (sourceFilter === "cursor" && (filterCounts.cursor > 0 || cursorTotal > 0)) return;
    if (sourceFilter !== "all" && filterCounts[sourceFilter] === 0) {
      setSourceFilter("all");
    }
  }, [sourceFilter, filterCounts, cursorTotal]);

  useEffect(() => {
    if (!filteredThreads.some((t) => t.id === activeId)) {
      setActiveId(filteredThreads[0]?.id || null);
    }
  }, [filteredThreads, activeId]);

  const loadHistory = useCallback(async () => {
    if (!activeId) {
      setHistory([]);
      return;
    }
    setHistoryLoading(true);
    try {
      const thread = threads.find((t) => t.id === activeId);
      const home = homePathForThread(thread, pathKey);
      const rows = await fetchChatHistory(home, activeId, 30);
      setHistory(rows);
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  }, [pathKey, activeId, threads]);

  useEffect(() => {
    if (historyOpen) loadHistory();
  }, [historyOpen, loadHistory]);

  useEffect(() => {
    if (!pendingPin) return;
    const pinId = `${pendingPin.startLine}:${pendingPin.endLine}:${pendingPin.text.slice(0, 40)}`;
    if (pinHandled.current === pinId) return;
    pinHandled.current = pinId;

    let thread = threads.find((t) => t.id === activeId);
    if (!thread) {
      thread = newThread(`Pin · ${pathKey.split("/").pop() || "file"}`);
    }
    const pinBlock = [
      `Pinned selection from \`${pathKey}\` (L${pendingPin.startLine}–${pendingPin.endLine}):`,
      "```",
      pendingPin.text,
      "```",
    ].join("\n");
    const nextThread = {
      ...thread,
      source: "app",
      messages: [
        ...thread.messages,
        { role: "user", content: pinBlock, pinned: true, at: new Date().toISOString() },
      ],
      updatedAt: new Date().toISOString(),
      title: thread.messages.length ? thread.title : `Pin L${pendingPin.startLine}–${pendingPin.endLine}`,
    };
    const home = homePathForThread(thread, appThreadHomePath()) || appThreadHomePath();
    const next = upsertThread(chats, (thread.source || "app") === "app" ? appThreadHomePath() : home, nextThread);
    onChatsChange(next);
    setActiveId(nextThread.id);
    setSourceFilter("all");
    onPendingPinConsumed?.();
  }, [pendingPin]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!pendingAsk) return;
    const prompt = typeof pendingAsk.prompt === "string" ? pendingAsk.prompt.trim() : "";
    onPendingAskConsumed?.();
    if (!prompt) return;
    void handleSend(null, { text: prompt, forceNew: true });
  }, [pendingAsk]); // eslint-disable-line react-hooks/exhaustive-deps

  const active = threads.find((t) => t.id === activeId) || null;
  const activeHome = homePathForThread(active, pathKey);

  async function persist(nextChats, { required = false } = {}) {
    try {
      await onChatsChange(nextChats);
      if (historyOpen) loadHistory();
      return true;
    } catch (err) {
      const msg = err.message || String(err) || "Failed to save chats";
      if (required) {
        setError(msg);
        throw err;
      }
      setError(
        /failed to fetch/i.test(msg)
          ? "Could not save chats to disk (server unreachable or body too large). Reply may still work — restart python server.py if this persists."
          : `Could not save chats: ${msg}`
      );
      return false;
    }
  }

  function handleNewThread() {
    const t = newThread("New thread");
    persist(upsertThread(chats, appThreadHomePath(), t));
    setActiveId(t.id);
    setSourceFilter("all");
    setError("");
  }

  async function handleDelete() {
    if (!active) return;
    await handleDeleteThread(active);
  }

  async function handleDeleteThread(thread, ev) {
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    if (!thread) return;
    const home = homePathForThread(thread, pathKey);
    const next = deleteThread(chats, home, thread.id);
    const ok = await persist(next);
    if (!ok) return;
    removeThreadFromAppBackup(thread.id);
    if (activeId === thread.id) {
      const remaining = filteredThreads.filter((t) => t.id !== thread.id);
      setActiveId(remaining[0]?.id || null);
    }
    setError("");
  }

  async function handleTogglePin(thread, ev) {
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    if (!thread) return;
    const home = homePathForThread(thread, pathKey);
    const { homePath: _hp, ...stored } = thread;
    await persist(
      upsertThread(chats, home, {
        ...stored,
        pinned: !thread.pinned,
      })
    );
  }

  function isThreadManageable(thread) {
    return threadSourceKey(thread) === "local";
  }

  async function handleRestore(revId) {
    setBusy(true);
    setError("");
    try {
      const payload = await restoreChatRevision(revId);
      if (payload.chats) await onChatsChange(payload.chats);
      const tid = payload.restored?.threadId || payload.restored?.thread?.id;
      if (tid) setActiveId(tid);
      await loadHistory();
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRetrieve() {
    if (busy) return;
    if (active?.source === "cursor" || active?.source === "langsmith") {
      setError("Imported archive — Send first to fork a local thread, then Retrieve.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const focus = String(focusPath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      const selected = String(pathKey || "").replace(/\\/g, "/");
      const isFile = selectedKind === "file" || Boolean(fileContent);
      const workspaceFiles = (Array.isArray(openFilePaths) ? openFilePaths : [])
        .map((p) => String(p || "").replace(/\\/g, "/"))
        .filter(Boolean);

      const fileQueue = [];
      const seen = new Set();
      const pushFile = (p) => {
        const rel = String(p || "").replace(/\\/g, "/");
        if (!rel || seen.has(rel)) return;
        seen.add(rel);
        fileQueue.push(rel);
      };
      if (isFile && selected) pushFile(selected);
      for (const p of workspaceFiles) pushFile(p);

      const sections = [];
      const locBits = [];
      if (focus) locBits.push(`Graph focus: ${focus}`);
      if (selected && !isFile) locBits.push(`Selected directory: ${selected}`);
      if (selected && isFile) locBits.push(`Selected file: ${selected}`);
      if (workspaceFiles.length) locBits.push(`Open workspace files: ${workspaceFiles.join(", ")}`);
      if (locBits.length) sections.push(["Selection", ...locBits].join("\n"));

      const loc = selected || focus;
      if (loc) {
        try {
          const ctx = await fetchCrgContext(loc);
          if (ctx?.context) sections.push(`CRG\n${String(ctx.context).slice(0, 3000)}`);
        } catch {
          /* optional */
        }
      }

      for (const rel of fileQueue.slice(0, 4)) {
        let body = rel === selected && fileContent ? fileContent : "";
        if (!body) {
          try {
            body = (await fetchFile(rel)) || "";
          } catch (err) {
            sections.push(`### ${rel}\n(unreadable: ${err.message || err})`);
            continue;
          }
        }
        const clipped = String(body).slice(0, 8000);
        sections.push(
          `### ${rel}\n\`\`\`\n${clipped}${String(body).length > 8000 ? "\n… [truncated]" : ""}\n\`\`\``
        );
      }

      const searchQ = draft.trim() || (isFile ? selected.split("/").pop() : "");
      if (searchQ) {
        try {
          const ui = loadUiSettings();
          const res = await fetchSemanticSearch(searchQ, {
            backend: ui.semanticBackend || "crg",
            limit: 8,
            refine: Boolean(ui.serenaRefine),
          });
          const hits = res.results || [];
          const lines = hits.length
            ? hits.map((h, i) => {
                const hitLoc = h.path
                  ? `${h.path}${h.line_start ? `:${h.line_start}` : ""}`
                  : "";
                return `${i + 1}. ${h.kind || "sym"} ${h.name || h.qualified_name || "?"}${
                  hitLoc ? ` — ${hitLoc}` : ""
                }`;
              })
            : ["(no CRG hits — run Settings → Indexing → Build, then Embed for semantic mode)"];
          sections.push(
            [`Retrieved related symbols for “${searchQ}” (${res.search_mode || "fts"}):`, ...lines].join("\n")
          );
        } catch (err) {
          sections.push(`Symbol search failed: ${err.message || err}`);
        }
      }

      if (!sections.length) {
        setError("Select a file or folder, open workspace files, or type a search query, then Retrieve.");
        return;
      }

      const block = sections.join("\n\n");
      let thread = active;
      let home = activeHome;
      if (!thread) {
        thread = newThread(`Retrieve · ${(searchQ || selected || focus || rootName || "workspace").slice(0, 32)}`);
        home = appThreadHomePath();
        setActiveId(thread.id);
        setSourceFilter("all");
      } else {
        home = homePathForThread(thread, appThreadHomePath());
      }
      const nextThread = {
        ...thread,
        source: "app",
        messages: [
          ...(thread.messages || []),
          { role: "user", content: block, pinned: true, at: new Date().toISOString() },
        ],
        updatedAt: new Date().toISOString(),
        title: thread.messages?.length
          ? thread.title
          : `Retrieve · ${(searchQ || selected || focus || "workspace").slice(0, 32)}`,
      };
      await persist(upsertThread(chatsRef.current, home, nextThread));
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSend(e, opts = {}) {
    e?.preventDefault?.();
    const forceNew = Boolean(opts.forceNew);
    const text = (opts.text != null ? String(opts.text) : draft).trim();
    if (!text || busy) return;
    setBusy(true);
    setError("");
    setDraft("");

    let thread = forceNew ? null : active;
    let home = forceNew ? appThreadHomePath() : activeHome;
    let migrateFrom = null;
    const importedReadonly = thread && (thread.source === "cursor" || thread.source === "langsmith");

    if (!thread) {
      thread = newThread(text.slice(0, 42));
      home = appThreadHomePath();
      setActiveId(thread.id);
      setSourceFilter("all");
    } else if (importedReadonly) {
      // Cursor/LangSmith imports are archives — fork a new LOCAL thread.
      const fork = newThread(
        `Continue · ${(threadDisplayTitle(thread) || "thread").slice(0, 36)}`
      );
      fork.messages = [...(thread.messages || [])];
      fork.parentExternalId = thread.externalId || thread.id;
      fork.parentSource = thread.source;
      thread = fork;
      home = appThreadHomePath();
      setActiveId(fork.id);
      setSourceFilter("all");
    } else {
      home = homePathForThread(thread, appThreadHomePath());
      // Migrate older local threads that were saved under a file path up to root.
      if ((thread.source || "app") === "app" && home !== appThreadHomePath()) {
        migrateFrom = home;
        home = appThreadHomePath();
      }
    }

    const userMsg = { role: "user", content: text, at: new Date().toISOString() };
    const withUser = {
      ...thread,
      source: "app",
      title: thread.messages.length ? thread.title : text.slice(0, 42),
      messages: [...thread.messages, userMsg],
      updatedAt: new Date().toISOString(),
    };
    let nextChats = upsertThread(chats, home, withUser);
    if (migrateFrom != null) {
      nextChats = deleteThread(nextChats, migrateFrom, thread.id);
    }

    const gitBadge = formatGitBadge(gitRef);
    const systemParts = [
      "You are a coding assistant inside Codebase Graph.",
      rootName || rootPath
        ? `Scanned repository: ${rootName || "repo"}${rootPath ? ` (${rootPath})` : ""}.`
        : "Scanned repository: (unknown — workspace not loaded).",
      gitBadge ? `Git HEAD: ${gitBadge}.` : "",
      pathKey ? `Current file: ${pathKey}` : "No file selected (workspace-level chat).",
      fileContent
        ? `File contents (may be truncated):\n\`\`\`\n${fileContent.slice(0, 12000)}\n\`\`\``
        : "",
    ];

    try {
      // Keep UI responsive even if the large chats.json PUT fails.
      await persist(nextChats);
      try {
        const ctx = await fetchCrgContext(pathKey);
        if (ctx?.context) {
          systemParts.push(
            `Structural context from code-review-graph (truncated):\n${String(ctx.context).slice(0, 4000)}`
          );
        }
      } catch {
        /* CRG optional */
      }
      try {
        const ui = loadUiSettings();
        const res = await fetchSemanticSearch(text, {
          backend: ui.semanticBackend || "crg",
          limit: 8,
          refine: Boolean(ui.serenaRefine),
        });
        const block = hitsToPromptBlock(res);
        if (block) systemParts.push(block);
      } catch {
        /* search optional — still answer from workspace identity */
      }

      const system = {
        role: "system",
        content: systemParts.filter(Boolean).join("\n\n"),
      };

      const cfg = loadLlmSettings();
      if (providerNeedsApiKey(cfg.provider) && !cfg.apiKey) {
        throw new Error("Add an API key in Settings (top bar gear), or switch Chat provider to Local / Ollama.");
      }
      const result = await chatCompletion({
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
        reasoningEffort: normalizeReasoningEffort(cfg.reasoningEffort),
        messages: [system, ...withUser.messages.map(({ role, content }) => ({ role, content }))],
      });
      const thinking = Array.isArray(result.reasoning)
        ? result.reasoning.map(String).filter(Boolean)
        : [];
      const assistantMsg = {
        role: "assistant",
        content: result.content || "(empty response)",
        at: new Date().toISOString(),
        ...(thinking.length ? { meta: { thinking } } : {}),
      };
      const withAssistant = {
        ...withUser,
        messages: [...withUser.messages, assistantMsg],
        updatedAt: new Date().toISOString(),
        ...(result.trace ? { trace: result.trace } : {}),
      };
      const saved = await persist(upsertThread(chatsRef.current, home, withAssistant));
      if (result.trace_error) {
        setError(`Saved reply; LangSmith trace: ${result.trace_error}`);
      } else if (!saved) {
        /* persist already set a disk-save warning */
      }
    } catch (err) {
      const msg = err.message || String(err);
      setError(
        /failed to fetch/i.test(msg)
          ? "Could not reach the app server (python server.py). The LLM may still be running — check that the proxy on :8765 is up."
          : msg
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRefreshThreads() {
    if (!onRefreshChats || refreshing) return;
    setRefreshing(true);
    setError("");
    try {
      await onRefreshChats();
    } catch (err) {
      setError(err.message || String(err) || "Failed to refresh threads");
    } finally {
      setRefreshing(false);
    }
  }

  async function runArchiveSearch(query, offset = 0, { append = false, pinIntoSidebar = false } = {}) {
    setArchiveLoading(true);
    setArchiveError("");
    try {
      const result = await searchCursorThreads({ query, limit: 20, offset });
      const hits = Array.isArray(result.threads) ? result.threads : [];
      if (pinIntoSidebar && onChatsChange) {
        let next = chats;
        const loadedIds = new Set(threads.map((t) => t.id));
        let added = 0;
        for (const hit of hits) {
          if (!hit?.id || loadedIds.has(hit.id)) continue;
          const home = typeof hit.homePath === "string" ? hit.homePath : "";
          next = pinThreadIntoChats(next, home, hit);
          loadedIds.add(hit.id);
          added += 1;
        }
        if (next !== chats) await onChatsChange(next);
        if (added === 0 && hits.length === 0) setLoadMoreExhausted(true);
        else if (added === 0 && !query.trim()) setLoadMoreExhausted(true);
      }
      setArchiveHits((prev) => (append && !pinIntoSidebar ? [...prev, ...hits] : pinIntoSidebar ? [] : hits));
      setArchiveMeta({
        total: Number(result.total) || 0,
        offset: Number(result.offset) || 0,
        limit: Number(result.limit) || 20,
      });
    } catch (err) {
      setArchiveError(err.message || String(err) || "Search failed");
      if (!append) setArchiveHits([]);
    } finally {
      setArchiveLoading(false);
    }
  }

  function threadMatchesQuery(t, q) {
    if (!q) return true;
    const needle = q.toLowerCase();
    if (threadDisplayTitle(t).toLowerCase().includes(needle)) return true;
    for (const m of t.messages || []) {
      const text =
        typeof m.content === "string"
          ? m.content
          : typeof m.text === "string"
            ? m.text
            : "";
      if (text.toLowerCase().includes(needle)) return true;
    }
    return false;
  }

  const searchedThreads = useMemo(() => {
    const q = threadQuery.trim();
    return filteredThreads.filter((t) => threadMatchesQuery(t, q));
  }, [filteredThreads, threadQuery]);

  const archiveOnlyHits = useMemo(() => {
    if (!threadQuery.trim()) return [];
    const loaded = new Set(threads.map((t) => t.id));
    return archiveHits
      .filter((h) => h?.id && !loaded.has(h.id))
      .slice()
      .sort(compareThreadsByDate);
  }, [archiveHits, threads, threadQuery]);

  function handleThreadQueryChange(value) {
    setThreadQuery(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      const q = value.trim();
      if (!q) {
        setArchiveHits([]);
        setArchiveMeta({ total: 0, offset: 0, limit: 20 });
        setArchiveError("");
        return;
      }
      // Pull matching Cursor archives into the same list (not a nested hit box).
      runArchiveSearch(q, 0, { append: false, pinIntoSidebar: false });
    }, 280);
  }

  async function handleOpenArchiveHit(hit) {
    if (!hit?.id || !onChatsChange) return;
    const home = typeof hit.homePath === "string" ? hit.homePath : "";
    const next = pinThreadIntoChats(chats, home, hit);
    await onChatsChange(next);
    setActiveId(hit.id);
    setArchiveHits((prev) => prev.filter((h) => h.id !== hit.id));
  }

  async function handleLoadMore() {
    if (loadMoreLock.current || archiveLoading || loadMoreExhausted) return;
    loadMoreLock.current = true;
    try {
      const q = threadQuery.trim();
      if (q) {
        const cursorInView = searchedThreads.filter((t) => threadSourceKey(t) === "cursor").length;
        await runArchiveSearch(q, cursorInView, { append: false, pinIntoSidebar: true });
        await runArchiveSearch(q, 0, { append: false, pinIntoSidebar: false });
      } else {
        await runArchiveSearch("", filterCounts.cursor, { append: false, pinIntoSidebar: true });
      }
    } finally {
      loadMoreLock.current = false;
    }
  }

  const cursorMatchesInView = useMemo(
    () => searchedThreads.filter((t) => threadSourceKey(t) === "cursor").length,
    [searchedThreads]
  );
  const canLoadMore =
    !loadMoreExhausted &&
    (threadQuery.trim()
      ? (archiveMeta.total || 0) > cursorMatchesInView
      : hasMoreCursor);

  useEffect(() => {
    setLoadMoreExhausted(false);
  }, [threadQuery, sourceFilter, gitScope, pathKey]);

  // After a load-more finishes, if nothing new was pinned, stop auto-fetching.
  useEffect(() => {
    if (archiveLoading || !canLoadMore) return;
    // Detect stuck pagination: still "has more" but visible cursor count equals total.
    if (!threadQuery.trim() && filterCounts.cursor >= cursorTotal && cursorTotal > 0) {
      setLoadMoreExhausted(true);
    }
  }, [
    archiveLoading,
    canLoadMore,
    threadQuery,
    filterCounts.cursor,
    cursorTotal,
  ]);

  useEffect(() => {
    const node = loadMoreSentinelRef.current;
    if (!node || !canLoadMore) return undefined;
    const root = node.closest(".ai-thread-list");
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (archiveLoading || loadMoreLock.current || loadMoreExhausted) return;
        handleLoadMore();
      },
      { root: root instanceof Element ? root : null, rootMargin: "48px", threshold: 0 }
    );
    io.observe(node);
    return () => io.disconnect();
    // handleLoadMore closes over latest counts; re-bind when those change.
  }, [
    canLoadMore,
    archiveLoading,
    loadMoreExhausted,
    filterCounts.cursor,
    threadQuery,
    searchedThreads.length,
  ]);

  return (
    <div className="ai-panel">
      <div className="ai-sidebar">
        <div className="ai-sidebar-top">
          <button type="button" className="ai-new-thread-btn" onClick={handleNewThread}>
            New thread
          </button>
        </div>
        {(visibleFilters.length > 1 || gitRef?.branch || gitRef?.commit) ? (
          <div className="ai-filter-stack">
            {visibleFilters.length > 1 ? (
              <label className="ai-filter-select">
                <span className="sr-only">Filter threads by source</span>
                <select
                  className="cg-select ai-filter-control"
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  aria-label="Filter threads by source"
                >
                  {visibleFilters.map((f) => {
                    let label = `${f.label} (${filterCounts[f.id] ?? 0})`;
                    if (f.id === "cursor" && cursorTotal > filterCounts.cursor) {
                      label = `${f.label} (${filterCounts.cursor}/${cursorTotal})`;
                    }
                    return (
                      <option key={f.id} value={f.id}>
                        {label}
                      </option>
                    );
                  })}
                </select>
              </label>
            ) : null}
            {gitRef?.branch || gitRef?.commit ? (
              <label className="ai-filter-select">
                <span className="sr-only">Filter threads by git branch</span>
                <select
                  className="cg-select ai-filter-control"
                  value={gitScope}
                  onChange={(e) => setGitScope(e.target.value)}
                  aria-label="Filter threads by git branch"
                >
                  <option value="current">This branch</option>
                  <option value="all">All branches</option>
                </select>
              </label>
            ) : null}
          </div>
        ) : null}
        <div className="ai-thread-search">
          <label className="ai-thread-search-label">
            <span className="sr-only">Search threads</span>
            <input
              type="search"
              className="cg-input ai-thread-search-input"
              placeholder="Search"
              value={threadQuery}
              onChange={(e) => handleThreadQueryChange(e.target.value)}
            />
          </label>
          {archiveError ? <p className="ai-thread-search-error">{archiveError}</p> : null}
        </div>
        <ul className="ai-thread-list">
          {searchedThreads.length === 0 && archiveOnlyHits.length === 0 && (
            <li className="muted">
              {threadQuery.trim()
                ? archiveLoading
                  ? "Searching…"
                  : "No threads match this search."
                : threads.length === 0
                  ? isRepoRoot
                    ? "No root threads yet."
                    : "No threads for this file yet."
                  : "No threads match this filter."}
            </li>
          )}
          {searchedThreads.map((t) => {
            const ts = threadTimestamp(t);
            const messageCount = t.messages?.length || 0;
            const manageable = isThreadManageable(t);
            const isActive = t.id === activeId;
            return (
              <li
                key={`${t.homePath ?? pathKey}:${t.id}`}
                className={`ai-thread-row${isActive ? " is-active" : ""}${t.pinned ? " is-pinned" : ""}`}
              >
                {manageable ? (
                  <div className="ai-thread-actions">
                    <button
                      type="button"
                      className={`ai-thread-action${t.pinned ? " is-active" : ""}`}
                      title={t.pinned ? "Unpin thread" : "Pin to top"}
                      aria-label={t.pinned ? "Unpin thread" : "Pin thread"}
                      onClick={(e) => handleTogglePin(t, e)}
                    >
                      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <path
                          d="M8 1.75v2M6 4.25h4M6.75 4.25 5.75 9.25h4.5L9.25 4.25M8 9.25V14"
                          stroke="currentColor"
                          strokeWidth="1.3"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="ai-thread-action is-danger"
                      title="Delete thread"
                      aria-label="Delete thread"
                      onClick={(e) => handleDeleteThread(t, e)}
                    >
                      ×
                    </button>
                  </div>
                ) : null}
                <button
                  type="button"
                  className={`ai-thread-item${manageable ? " has-actions" : ""}`}
                  onClick={() => setActiveId(t.id)}
                >
                  <span className="ai-thread-title">{threadDisplayTitle(t)}</span>
                  <span className="ai-thread-meta">
                    <span className="ai-thread-meta-badges">
                      <span className={`ai-source-badge is-${threadSourceKey(t)}`}>
                        {threadSourceKey(t)}
                      </span>
                      {formatGitBadge(t.git) ? (
                        <span
                          className={`ai-source-badge is-git${!matchesCurrentGit(t.git, gitRef) ? " is-other-branch" : ""}`}
                          title="Saved on this git ref"
                        >
                          {formatGitBadge(t.git)}
                        </span>
                      ) : null}
                      {t.pinned ? <span className="ai-source-badge is-pinned">pinned</span> : null}
                      {t.homePath === "" && pathKey !== "" ? (
                        <span className="ai-source-badge is-shared" title="Stored under repo root">
                          shared
                        </span>
                      ) : null}
                    </span>
                    <span className="ai-thread-meta-detail">
                      {ts ? <span className="ai-thread-ts">{formatTs(ts)}</span> : null}
                      <span className="ai-thread-count">
                        {messageCount} {messageCount === 1 ? "message" : "messages"}
                      </span>
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
          {archiveOnlyHits.map((hit) => {
            const messageCount = hit.messages?.length || 0;
            return (
              <li key={`archive:${hit.id}`} className="ai-thread-row is-archive">
                <button
                  type="button"
                  className="ai-thread-item"
                  onClick={() => handleOpenArchiveHit(hit)}
                  title="Open into sidebar"
                >
                  <span className="ai-thread-title">{threadDisplayTitle(hit)}</span>
                  <span className="ai-thread-meta">
                    <span className="ai-thread-meta-badges">
                      <span className={`ai-source-badge is-${threadSourceKey(hit)}`}>
                        {threadSourceKey(hit)}
                      </span>
                      <span className="ai-source-badge is-archive">archive</span>
                    </span>
                    <span className="ai-thread-meta-detail">
                      <span className="ai-thread-count">
                        {messageCount} {messageCount === 1 ? "message" : "messages"}
                      </span>
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
          {canLoadMore ? (
            <li className="ai-thread-load-more" ref={loadMoreSentinelRef}>
              <button
                type="button"
                className="btn btn-ghost btn-sm ai-load-more-btn"
                onClick={handleLoadMore}
                disabled={archiveLoading}
              >
                {archiveLoading ? "Loading…" : "Load more"}
              </button>
            </li>
          ) : (
            <li className="ai-thread-load-more is-sentinel" ref={loadMoreSentinelRef} aria-hidden />
          )}
        </ul>
        <div className="ai-sidebar-footer">
          <button
            type="button"
            className="btn btn-ghost btn-sm ai-refresh-threads-btn"
            onClick={handleRefreshThreads}
            disabled={refreshing || !onRefreshChats}
            title="Reload threads from the database"
          >
            {refreshing ? "Refreshing…" : "Refresh threads"}
          </button>
          <div className="ai-history">
          <button
            type="button"
            className="btn btn-ghost btn-sm ai-history-toggle"
            onClick={() => setHistoryOpen((v) => !v)}
            disabled={!activeId}
            title="Saved versions of this thread in notes.db (undo a bad edit or restore a prior snapshot)"
          >
            {historyOpen ? "Hide revisions" : "Revisions"}
          </button>
          {historyOpen ? (
            <div className="ai-history-panel">
              <p className="muted ai-history-hint">
                Automatic snapshots each time this thread is saved. Restore replaces the
                current messages with that snapshot.
              </p>
              {historyLoading ? <p className="muted">Loading…</p> : null}
              {!historyLoading && !history.length ? (
                <p className="muted">No revisions yet for this thread.</p>
              ) : null}
              <ul className="ai-history-list">
                {history.map((rev) => (
                  <li key={rev.id}>
                    <div className="ai-history-row">
                      <div>
                        <span className="ai-history-ts">{formatTs(rev.ts)}</span>
                        <span className="ai-history-meta">
                          {rev.action === "delete" ? "deleted" : "saved"} · {rev.messageCount} {rev.messageCount === 1 ? "message" : "messages"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleRestore(rev.id)}
                        disabled={busy}
                      >
                        Restore
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        </div>
      </div>

      <div className="ai-main">
          <>
            {active ? (
              <div className="ai-main-head">
                <div className="ai-main-title">{threadDisplayTitle(active)}</div>
                <div className="ai-main-sub muted">
                  <span className={`ai-source-badge is-${threadSourceKey(active)}`}>
                    {threadSourceKey(active)}
                  </span>
                  {threadTimestamp(active) ? (
                    <span>{formatTs(threadTimestamp(active))}</span>
                  ) : null}
                  <span>{active.messages?.length || 0} messages</span>
                </div>
              </div>
            ) : null}
            {active ? (
              <ChatMessageList
                threadId={activeId}
                messages={active.messages || []}
                trace={active.trace}
                TraceBlock={TraceBlock}
                thinking={busy}
              />
            ) : (
              <div className="ai-messages">
                {busy ? (
                  <div className="ai-turn is-assistant is-thinking" role="status" aria-live="polite">
                    <div className="ai-turn-head">
                      <div className="ai-msg-head-left">
                        <span className="ai-msg-role">Assistant</span>
                      </div>
                    </div>
                    <div className="ai-thinking-body">
                      <span className="ai-thinking-spinner" aria-hidden="true" />
                      <span>Thinking…</span>
                    </div>
                  </div>
                ) : (
                  <p className="muted">Start a thread or pin a selection from Code.</p>
                )}
              </div>
            )}
            {error ? (
              <div className="ai-error-banner" role="alert">
                {error}
              </div>
            ) : null}
            {active && (active.source === "cursor" || active.source === "langsmith") ? (
              <p className="ai-import-banner muted">
                Imported {active.source === "cursor" ? "Cursor" : "LangSmith"} archive —{" "}
                <strong>Continue locally</strong> creates a new LOCAL thread with your LLM
                (the archive stays unchanged).
              </p>
            ) : null}
            <form className="ai-composer" onSubmit={handleSend}>
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={3}
                placeholder={
                  active?.source === "cursor" || active?.source === "langsmith"
                    ? "Continue locally with your LLM…"
                    : isRepoRoot
                      ? "Ask about the repository…"
                      : "Ask about this file…"
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handleSend(e);
                }}
              />
              <div className="btn-row">
                <ReasoningEffortSelect
                  compact
                  label="Reasoning"
                  value={reasoningEffort}
                  title={
                    modelSupportsReasoningEffort(chatModel)
                      ? "Thinking budget for this chat (same store as Settings → AI). Document files has its own row."
                      : "Off omits the field. This model id is not on the known reasoning list — llama.cpp usually ignores unknown fields."
                  }
                  onChange={(next) => {
                    const effort = normalizeReasoningEffort(next);
                    setReasoningEffort(effort);
                    saveLlmSettings({ ...loadLlmSettings(), reasoningEffort: effort });
                    window.dispatchEvent(new Event("codebase-graph-llm-changed"));
                  }}
                />
                {active && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={handleDelete} disabled={busy}>
                    Delete thread
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleRetrieve}
                  disabled={busy || active?.source === "cursor" || active?.source === "langsmith"}
                  title={
                    active?.source === "cursor" || active?.source === "langsmith"
                      ? "Imported archive — Send to fork locally, then Retrieve"
                      : "Pin graph/workspace files and CRG symbol hits into this thread (does not call the model)"
                  }
                >
                  Retrieve
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy || !draft.trim()}>
                  {active?.source === "cursor" || active?.source === "langsmith"
                    ? "Continue locally"
                    : "Send"}
                </button>
              </div>
            </form>
          </>
      </div>
    </div>
  );
}
