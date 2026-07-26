import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  chatCompletion,
  fetchChatHistory,
  fetchCrgContext,
  fetchSemanticSearch,
  restoreChatRevision,
} from "../api";
import {
  filterThreads,
  formatTs,
  THREAD_FILTERS,
  threadDisplayTitle,
  threadSourceKey,
  threadTimestamp,
} from "../chatFormat";
import {
  deleteThread,
  homePathForThread,
  newThread,
  upsertThread,
  visibleThreads,
} from "../chats";
import { loadLlmSettings } from "../llmSettings";
import { loadUiSettings } from "../uiSettings";
import ChatMessageList from "./ChatMessageList";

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
  pendingPin,
  onPendingPinConsumed,
  rootPath = "",
}) {
  const pathKey = path ?? "";
  const isRepoRoot = pathKey === "";
  const threads = useMemo(
    () => visibleThreads(chats, pathKey, rootPath),
    [chats, pathKey, rootPath]
  );
  const [sourceFilter, setSourceFilter] = useState("all");
  const filteredThreads = useMemo(
    () => filterThreads(threads, sourceFilter),
    [threads, sourceFilter]
  );
  const filterCounts = useMemo(() => {
    const counts = { all: threads.length, local: 0, cursor: 0, langsmith: 0 };
    for (const t of threads) {
      const k = threadSourceKey(t);
      if (counts[k] != null) counts[k] += 1;
    }
    return counts;
  }, [threads]);
  const visibleFilters = useMemo(
    () => THREAD_FILTERS.filter((f) => f.id === "all" || filterCounts[f.id] > 0),
    [filterCounts]
  );
  const [activeId, setActiveId] = useState(filteredThreads[0]?.id || threads[0]?.id || null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const pinHandled = useRef(null);

  useEffect(() => {
    if (sourceFilter !== "all" && filterCounts[sourceFilter] === 0) {
      setSourceFilter("all");
    }
  }, [sourceFilter, filterCounts]);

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
      messages: [
        ...thread.messages,
        { role: "user", content: pinBlock, pinned: true, at: new Date().toISOString() },
      ],
      updatedAt: new Date().toISOString(),
      title: thread.messages.length ? thread.title : `Pin L${pendingPin.startLine}–${pendingPin.endLine}`,
    };
    const next = upsertThread(chats, pathKey, nextThread);
    onChatsChange(next);
    setActiveId(nextThread.id);
    onPendingPinConsumed?.();
  }, [pendingPin]); // eslint-disable-line react-hooks/exhaustive-deps

  const active = threads.find((t) => t.id === activeId) || null;
  const activeHome = homePathForThread(active, pathKey);

  async function persist(nextChats) {
    await onChatsChange(nextChats);
    if (historyOpen) loadHistory();
  }

  function handleNewThread() {
    const t = newThread("New thread");
    persist(upsertThread(chats, pathKey, t));
    setActiveId(t.id);
    setError("");
  }

  async function handleDelete() {
    if (!active) return;
    await handleDeleteThread(active);
  }

  async function handleDeleteThread(thread) {
    if (!thread) return;
    const home = homePathForThread(thread, pathKey);
    await persist(deleteThread(chats, home, thread.id));
    if (activeId === thread.id) {
      const remaining = filteredThreads.filter((t) => t.id !== thread.id);
      setActiveId(remaining[0]?.id || null);
    }
    setError("");
  }

  async function handleTogglePin(thread) {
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
    const q = draft.trim() || pathKey.split("/").pop() || pathKey;
    if (!q || busy) return;
    setBusy(true);
    setError("");
    try {
      const ui = loadUiSettings();
      const res = await fetchSemanticSearch(q, {
        backend: ui.semanticBackend || "crg",
        limit: 8,
        refine: Boolean(ui.serenaRefine),
      });
      const hits = res.results || [];
      const lines = hits.length
        ? hits.map((h, i) => {
            const loc = h.path
              ? `${h.path}${h.line_start ? `:${h.line_start}` : ""}`
              : "";
            return `${i + 1}. ${h.kind || "sym"} ${h.name || h.qualified_name || "?"}${
              loc ? ` — ${loc}` : ""
            }`;
          })
        : ["(no CRG hits — try Embed in Settings for semantic mode)"];
      const block = [
        `Retrieved related symbols for “${q}” (${res.search_mode || "fts"}):`,
        ...lines,
      ].join("\n");

      let thread = active;
      if (!thread) {
        thread = newThread(`Retrieve · ${q.slice(0, 32)}`);
        setActiveId(thread.id);
      }
      const nextThread = {
        ...thread,
        messages: [
          ...thread.messages,
          { role: "user", content: block, pinned: true, at: new Date().toISOString() },
        ],
        updatedAt: new Date().toISOString(),
        title: thread.messages.length ? thread.title : `Retrieve · ${q.slice(0, 32)}`,
      };
      await persist(upsertThread(chats, pathKey, nextThread));
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSend(e) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;

    let thread = active;
    let home = activeHome;
    const importedReadonly = thread && (thread.source === "cursor" || thread.source === "langsmith");

    if (!thread) {
      thread = newThread(text.slice(0, 42));
      home = pathKey;
      setActiveId(thread.id);
    } else if (importedReadonly) {
      // Cursor/LangSmith imports are archives — fork a local continuation.
      const fork = newThread(
        `Continue · ${(threadDisplayTitle(thread) || "thread").slice(0, 36)}`
      );
      fork.messages = [...(thread.messages || [])];
      fork.parentExternalId = thread.externalId || thread.id;
      fork.parentSource = thread.source;
      thread = fork;
      home = pathKey;
      setActiveId(fork.id);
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
    await persist(nextChats);
    setDraft("");
    setBusy(true);
    setError("");

    const systemParts = [
      "You are a coding assistant inside Codebase Graph.",
      pathKey ? `Current file: ${pathKey}` : "No file selected.",
      fileContent
        ? `File contents (may be truncated):\n\`\`\`\n${fileContent.slice(0, 12000)}\n\`\`\``
        : "",
    ];

    try {
      if (pathKey) {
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
      }

      const system = {
        role: "system",
        content: systemParts.filter(Boolean).join("\n\n"),
      };

      const cfg = loadLlmSettings();
      if (cfg.provider !== "ollama" && !cfg.apiKey) {
        throw new Error("Add an API key in Settings (top bar gear).");
      }
      const result = await chatCompletion({
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
        messages: [system, ...withUser.messages.map(({ role, content }) => ({ role, content }))],
      });
      const assistantMsg = {
        role: "assistant",
        content: result.content || "(empty response)",
        at: new Date().toISOString(),
      };
      const withAssistant = {
        ...withUser,
        messages: [...withUser.messages, assistantMsg],
        updatedAt: new Date().toISOString(),
        ...(result.trace ? { trace: result.trace } : {}),
      };
      nextChats = upsertThread(nextChats, home, withAssistant);
      await persist(nextChats);
      if (result.trace_error) {
        setError(`Saved reply; LangSmith trace: ${result.trace_error}`);
      }
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ai-panel">
      <div className="ai-sidebar">
        <div className="ai-sidebar-top">
          <button type="button" className="ai-new-thread-btn" onClick={handleNewThread}>
            New thread
          </button>
        </div>
        {visibleFilters.length > 1 ? (
          <label className="ai-filter-select">
            <span className="sr-only">Filter threads by source</span>
            <select
              className="cg-select"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              aria-label="Filter threads by source"
            >
              {visibleFilters.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label} ({filterCounts[f.id] ?? 0})
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <ul className="ai-thread-list">
          {filteredThreads.length === 0 && (
            <li className="muted">
              {threads.length === 0
                ? isRepoRoot
                  ? "No root threads yet."
                  : "No threads for this file yet."
                : "No threads match this filter."}
            </li>
          )}
          {filteredThreads.map((t) => {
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
                      onClick={() => handleTogglePin(t)}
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
                      onClick={() => handleDeleteThread(t)}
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
        </ul>
        <div className="ai-history">
          <button
            type="button"
            className="btn btn-ghost btn-sm ai-history-toggle"
            onClick={() => setHistoryOpen((v) => !v)}
            disabled={!activeId}
            title="Thread revisions stored in notes.db"
          >
            {historyOpen ? "Hide history" : "History"}
          </button>
          {historyOpen ? (
            <div className="ai-history-panel">
              <p className="muted ai-history-hint">
                Snapshots in SQLite · traces stored when present on the thread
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
                messages={active.messages || []}
                trace={active.trace}
                TraceBlock={TraceBlock}
              />
            ) : (
              <div className="ai-messages">
                <p className="muted">Start a thread or pin a selection from Code.</p>
              </div>
            )}
            {error ? (
              <div className="ai-error-banner" role="alert">
                {error}
              </div>
            ) : null}
            {active && (active.source === "cursor" || active.source === "langsmith") ? (
              <p className="ai-import-banner muted">
                Imported {active.source === "cursor" ? "Cursor" : "LangSmith"} archive — Send forks a{" "}
                <strong>local</strong> thread with your configured LLM (does not resume the original agent).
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
                disabled={busy}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handleSend(e);
                }}
              />
              <div className="btn-row">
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
                      ? "Retrieve pins into a local thread — Send first to fork, or start New thread"
                      : "Pull related CRG symbols into this thread (uses semantic search after Embed)"
                  }
                >
                  Retrieve
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy || !draft.trim()}>
                  {busy
                    ? "Thinking…"
                    : active?.source === "cursor" || active?.source === "langsmith"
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
