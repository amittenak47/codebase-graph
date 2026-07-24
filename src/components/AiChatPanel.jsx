import { useEffect, useMemo, useRef, useState } from "react";
import { chatCompletion, fetchCrgContext } from "../api";
import {
  deleteThread,
  newThread,
  threadsForPath,
  upsertThread,
} from "../chats";
import { loadLlmSettings } from "../llmSettings";

export default function AiChatPanel({
  path,
  fileContent,
  chats,
  onChatsChange,
  pendingPin,
  onPendingPinConsumed,
  onOpenSettings,
}) {
  const pathKey = path ?? "";
  const threads = useMemo(() => threadsForPath(chats, pathKey), [chats, pathKey]);
  const [activeId, setActiveId] = useState(threads[0]?.id || null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const settings = loadLlmSettings();
  const pinHandled = useRef(null);

  useEffect(() => {
    if (!threads.some((t) => t.id === activeId)) {
      setActiveId(threads[0]?.id || null);
    }
  }, [threads, activeId]);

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
    onChatsChange(nextChats);
  }

  function handleNewThread() {
    const t = newThread("New thread");
    persist(upsertThread(chats, pathKey, t));
    setActiveId(t.id);
    setError("");
  }

  async function handleDelete() {
    if (!active) return;
    persist(deleteThread(chats, pathKey, active.id));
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
        throw new Error("Add an API key in AI settings (top bar).");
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
          <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenSettings} title="AI settings">
            Settings
          </button>
        </div>
        <ul className="ai-thread-list">
          {threads.length === 0 && <li className="muted">No threads for this file yet.</li>}
          {threads.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                className={`ai-thread-item${t.id === activeId ? " is-active" : ""}`}
                onClick={() => setActiveId(t.id)}
              >
                <span className="ai-thread-title">{t.title || "Thread"}</span>
                <span className="ai-thread-meta">{t.messages?.length || 0} msgs</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="ai-model-hint muted">
          {settings.provider} · {settings.model || "no model"}
        </p>
      </div>

      <div className="ai-main">
        {!pathKey ? (
          <p className="muted">Select a file to chat in a path-scoped thread.</p>
        ) : (
          <>
            <div className="ai-messages">
              {!active && <p className="muted">Start a thread or pin a selection from Code.</p>}
              {active?.messages?.map((m, i) => (
                <div key={`${m.at || i}-${i}`} className={`ai-msg is-${m.role}${m.pinned ? " is-pinned" : ""}`}>
                  <div className="ai-msg-role">{m.role === "assistant" ? "Assistant" : m.pinned ? "Pinned" : "You"}</div>
                  <pre className="ai-msg-body">{m.content}</pre>
                </div>
              ))}
            </div>
            {error && <p className="error-msg">{error}</p>}
            <form className="ai-composer" onSubmit={handleSend}>
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={3}
                placeholder="Ask about this file…"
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
                <button type="submit" className="btn btn-primary" disabled={busy || !draft.trim()}>
                  {busy ? "Thinking…" : "Send"}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
