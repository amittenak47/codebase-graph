import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  chatCompletion,
  fetchChatHistory,
  fetchCrgContext,
  fetchSemanticSearch,
  importChats,
  restoreChatRevision,
} from "../api";
import {
  deleteThread,
  newThread,
  threadsForPath,
  upsertThread,
} from "../chats";
import { loadLlmSettings, saveLlmSettings } from "../llmSettings";
import { loadUiSettings } from "../uiSettings";
import ModelPicker from "./ModelPicker";

function formatTs(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function TraceBlock({ trace }) {
  const [open, setOpen] = useState(false);
  if (!trace || typeof trace !== "object") return null;
  const tools = Array.isArray(trace.tool_calls) ? trace.tool_calls : [];
  const runs = Array.isArray(trace.runs) ? trace.runs : [];
  if (!tools.length && !runs.length && !trace.raw) return null;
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
          {trace.raw ? <pre className="ai-trace-runs">{JSON.stringify(trace.raw, null, 2)}</pre> : null}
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
}) {
  const pathKey = path ?? "";
  const isRepoRoot = pathKey === "";
  const threads = useMemo(() => threadsForPath(chats, pathKey), [chats, pathKey]);
  const [activeId, setActiveId] = useState(threads[0]?.id || null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [settings, setSettings] = useState(() => loadLlmSettings());
  const [history, setHistory] = useState([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const pinHandled = useRef(null);

  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === "codebase-graph-llm" || e.key == null) setSettings(loadLlmSettings());
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("codebase-graph-llm-changed", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("codebase-graph-llm-changed", onStorage);
    };
  }, []);

  function setModel(model) {
    const next = saveLlmSettings({ ...loadLlmSettings(), model });
    setSettings(next);
    window.dispatchEvent(new Event("codebase-graph-llm-changed"));
  }

  useEffect(() => {
    if (!threads.some((t) => t.id === activeId)) {
      setActiveId(threads[0]?.id || null);
    }
  }, [threads, activeId]);

  const loadHistory = useCallback(async () => {
    if (!activeId) {
      setHistory([]);
      return;
    }
    setHistoryLoading(true);
    try {
      const rows = await fetchChatHistory(pathKey, activeId, 30);
      setHistory(rows);
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  }, [pathKey, activeId]);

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
    await persist(deleteThread(chats, pathKey, active.id));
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
    if (!thread) {
      thread = newThread(text.slice(0, 42));
      setActiveId(thread.id);
    }

    const userMsg = { role: "user", content: text, at: new Date().toISOString() };
    const withUser = {
      ...thread,
      title: thread.messages.length ? thread.title : text.slice(0, 42),
      messages: [...thread.messages, userMsg],
      updatedAt: new Date().toISOString(),
    };
    let nextChats = upsertThread(chats, pathKey, withUser);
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
      };
      nextChats = upsertThread(nextChats, pathKey, withAssistant);
      await persist(nextChats);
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
          <button type="button" className="btn btn-primary btn-sm" onClick={handleNewThread}>
            New thread
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy}
            title="Import Cursor agent transcripts into this path (repo root if empty)"
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                const res = await importChats({ source: "cursor", path: pathKey, limit: 15 });
                if (res.chats) onChatsChange?.(res.chats);
                if (!res.ok) setError(res.error || "Import failed");
              } catch (err) {
                setError(err.message || String(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            Import Cursor
          </button>
        </div>
        {isRepoRoot ? (
          <p className="muted ai-root-hint">Repo-root threads (imports land here by default).</p>
        ) : null}
        <ul className="ai-thread-list">
          {threads.length === 0 && (
            <li className="muted">{isRepoRoot ? "No root threads yet." : "No threads for this file yet."}</li>
          )}
          {threads.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                className={`ai-thread-item${t.id === activeId ? " is-active" : ""}`}
                onClick={() => setActiveId(t.id)}
              >
                <span className="ai-thread-title">{t.title || "Thread"}</span>
                <span className="ai-thread-meta">
                  {t.source && t.source !== "app" ? (
                    <span className={`ai-source-badge is-${t.source}`}>{t.source}</span>
                  ) : null}
                  {t.messages?.length || 0} msgs
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="ai-model-picker">
          <span className="ai-model-provider muted">{settings.provider}</span>
          <ModelPicker
            provider={settings.provider}
            value={settings.model || ""}
            onChange={setModel}
            compact
          />
        </div>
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
                          {rev.action === "delete" ? "deleted" : "saved"} · {rev.messageCount} msgs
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
            <div className="ai-messages">
              {!active && <p className="muted">Start a thread or pin a selection from Code.</p>}
              {active?.messages?.map((m, i) => (
                <div key={`${m.at || i}-${i}`} className={`ai-msg is-${m.role}${m.pinned ? " is-pinned" : ""}`}>
                  <div className="ai-msg-role">{m.role === "assistant" ? "Assistant" : m.pinned ? "Pinned" : "You"}</div>
                  <pre className="ai-msg-body">{m.content}</pre>
                  {m.role === "assistant" && i === (active.messages?.length || 0) - 1 && active.trace ? (
                    <TraceBlock trace={active.trace} />
                  ) : null}
                </div>
              ))}
              {active?.trace && !(active.messages || []).some((x) => x.role === "assistant") ? (
                <TraceBlock trace={active.trace} />
              ) : null}
            </div>
            {error && <p className="error-msg">{error}</p>}
            <form className="ai-composer" onSubmit={handleSend}>
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={3}
                placeholder={isRepoRoot ? "Ask about the repository…" : "Ask about this file…"}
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
                  disabled={busy}
                  title="Pull related CRG symbols into this thread (uses semantic search after Embed)"
                >
                  Retrieve
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy || !draft.trim()}>
                  {busy ? "Thinking…" : "Send"}
                </button>
              </div>
            </form>
          </>
      </div>
    </div>
  );
}
