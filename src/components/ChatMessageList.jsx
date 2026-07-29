import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  formatTs,
  groupMessagesForDisplay,
  metaEntries,
  prettyJson,
} from "../chatFormat";
import MarkdownBody from "./MarkdownBody";

function previewText(text, max = 160) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max)}…`;
}

/** Whether rendered content exceeds `maxLines` at the current width. */
function useExceedsLines(ref, { maxLines = 1, enabled = true, deps = [] } = {}) {
  const [exceeds, setExceeds] = useState(false);

  useLayoutEffect(() => {
    if (!enabled) return undefined;
    const el = ref.current;
    if (!el) {
      setExceeds(false);
      return undefined;
    }

    const measure = () => {
      if (document.documentElement.classList.contains("is-inspector-resizing")) return;
      const cs = getComputedStyle(el);
      let lineHeight = parseFloat(cs.lineHeight);
      if (!Number.isFinite(lineHeight) || lineHeight <= 0) {
        lineHeight = (parseFloat(cs.fontSize) || 13) * 1.55;
      }
      setExceeds(el.scrollHeight > lineHeight * maxLines + 2);
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps passed explicitly
  }, [enabled, maxLines, ref, ...deps]);

  return exceeds;
}

function CollapseBtn({ open, onToggle, label = "message" }) {
  return (
    <button
      type="button"
      className="ai-collapse-btn"
      onClick={onToggle}
      aria-expanded={open}
      title={open ? `Collapse ${label}` : `Expand ${label}`}
      aria-label={open ? `Collapse ${label}` : `Expand ${label}`}
    >
      <span aria-hidden="true">{open ? "▾" : "▸"}</span>
    </button>
  );
}

function MetaEye({ meta, title = "Message details" }) {
  const [open, setOpen] = useState(false);
  const rows = metaEntries(meta);
  if (!rows.length) return null;
  return (
    <span className="ai-meta-eye">
      <button
        type="button"
        className="ai-meta-eye-btn"
        title={title}
        aria-label={title}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"
            stroke="currentColor"
            strokeWidth="1.6"
          />
          <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      </button>
      {open ? (
        <div className="ai-meta-pop" role="dialog">
          <div className="ai-meta-pop-head">
            <span>{title}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
          <dl className="ai-meta-list">
            {rows.map((r) => (
              <div key={r.key} className="ai-meta-row">
                <dt>{r.key}</dt>
                <dd>
                  <pre>{r.value}</pre>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
    </span>
  );
}

function ToolMini({ block }) {
  const tool = block.tool || {};
  const hasIO = tool.input != null || tool.output != null;
  const [open, setOpen] = useState(false);

  return (
    <div className={`ai-msg is-tool${open ? "" : " is-collapsed"}`}>
      <div className="ai-msg-head">
        <div className="ai-msg-head-left">
          <CollapseBtn open={open} onToggle={() => setOpen((v) => !v)} label="tool" />
          <button
            type="button"
            className="ai-msg-role ai-msg-role-btn"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
          >
            Tool · {tool.name || block.name || "tool"}
            {tool.isResult ? " (result)" : ""}
          </button>
        </div>
        <div className="ai-msg-head-right">
          {block.at ? <span className="ai-msg-ts">{formatTs(block.at)}</span> : null}
          <MetaEye meta={{ id: tool.id, ...tool, ...(block.meta || {}) }} title="Tool details" />
        </div>
      </div>
      {open && hasIO ? (
        <div className="ai-tool-io">
          {tool.input != null ? (
            <div className="ai-tool-io-block">
              <div className="ai-tool-io-label">Input</div>
              <pre>{prettyJson(tool.input)}</pre>
            </div>
          ) : null}
          {tool.output != null ? (
            <div className="ai-tool-io-block">
              <div className="ai-tool-io-label">Output</div>
              <pre>{prettyJson(tool.output)}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ReasoningBlock({ block }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`ai-msg is-reasoning${open ? "" : " is-collapsed"}`}>
      <div className="ai-msg-head">
        <div className="ai-msg-head-left">
          <CollapseBtn open={open} onToggle={() => setOpen((v) => !v)} label="reasoning" />
          <button
            type="button"
            className="ai-msg-role ai-msg-role-btn"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
          >
            Reasoning
          </button>
        </div>
        <div className="ai-msg-head-right">
          {block.at ? <span className="ai-msg-ts">{formatTs(block.at)}</span> : null}
        </div>
      </div>
      {open && block.text ? (
        <div className="ai-msg-body">
          <MarkdownBody source={block.text} className="ai-msg-md" />
        </div>
      ) : !open && block.text ? (
        <p className="ai-msg-preview muted">{previewText(block.text)}</p>
      ) : null}
    </div>
  );
}

function TextBubble({ block, embedded = false }) {
  const roleLabel =
    block.role === "assistant"
      ? "Assistant"
      : block.pinned
        ? "Pinned"
        : block.role === "system"
          ? "System"
          : "You";
  // Nested in an assistant turn: head is hidden — always show full markdown.
  const bodyRef = useRef(null);
  const [open, setOpen] = useState(true);
  const textExceeds = useExceedsLines(bodyRef, {
    maxLines: 3,
    enabled: !embedded && open,
    deps: [block.text],
  });
  const collapsible = !embedded && textExceeds;
  const showBody = embedded || !collapsible || open;
  const toggle = () => {
    if (collapsible) setOpen((v) => !v);
  };

  return (
    <div
      className={`ai-msg is-${block.role}${block.pinned ? " is-pinned" : ""}${
        showBody ? "" : " is-collapsed"
      }${embedded ? " is-embedded" : ""}`}
    >
      {!embedded ? (
        <div className="ai-msg-head">
          <div className="ai-msg-head-left">
            {collapsible ? (
              <CollapseBtn open={open} onToggle={toggle} label={roleLabel} />
            ) : null}
            {collapsible ? (
              <button
                type="button"
                className="ai-msg-role ai-msg-role-btn"
                onClick={toggle}
                aria-expanded={open}
              >
                {roleLabel}
              </button>
            ) : (
              <span className="ai-msg-role">{roleLabel}</span>
            )}
          </div>
          <div className="ai-msg-head-right">
            {block.at ? <span className="ai-msg-ts">{formatTs(block.at)}</span> : null}
            <MetaEye meta={block.meta} />
          </div>
        </div>
      ) : null}
      {block.text?.trim() ? (
        showBody ? (
          <div className="ai-msg-body" ref={bodyRef}>
            <MarkdownBody source={block.text} className="ai-msg-md" />
          </div>
        ) : (
          <p className="ai-msg-preview muted">{previewText(block.text, 220)}</p>
        )
      ) : null}
    </div>
  );
}

function ToolGroup({ tools }) {
  const [open, setOpen] = useState(tools.length <= 8);
  const names = useMemo(() => {
    const counts = new Map();
    for (const b of tools) {
      const n = b.tool?.name || b.name || "tool";
      counts.set(n, (counts.get(n) || 0) + 1);
    }
    return [...counts.entries()]
      .slice(0, 6)
      .map(([n, c]) => (c > 1 ? `${n}×${c}` : n))
      .join(" · ");
  }, [tools]);

  if (!tools.length) return null;
  if (tools.length === 1) return <ToolMini block={tools[0]} />;

  return (
    <div className={`ai-tool-group${open ? "" : " is-collapsed"}`}>
      <div className="ai-tool-group-head">
        <div className="ai-msg-head-left">
          <CollapseBtn open={open} onToggle={() => setOpen((v) => !v)} label="tool group" />
          <button
            type="button"
            className="ai-msg-role ai-msg-role-btn"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
          >
            Tools · {tools.length}
          </button>
        </div>
        {!open && names ? <span className="ai-tool-group-summary muted">{names}</span> : null}
      </div>
      {open ? (
        <div className="ai-tool-group-body">{tools.map((b) => <ToolMini key={b.key} block={b} />)}</div>
      ) : null}
    </div>
  );
}

function renderBlock(b, opts = {}) {
  if (b.kind === "tool") return <ToolMini key={b.key} block={b} />;
  if (b.kind === "reasoning") return <ReasoningBlock key={b.key} block={b} />;
  return <TextBubble key={b.key} block={b} embedded={opts.embedded} />;
}

/** Group consecutive tool blocks so ToolGroup still works, but keep thinking/text interleaved. */
function chunkBlocksChronologically(blocks) {
  const chunks = [];
  let tools = [];
  const flushTools = () => {
    if (!tools.length) return;
    chunks.push({ kind: "tools", tools, key: tools[0]?.key || `tools-${chunks.length}` });
    tools = [];
  };
  for (const b of blocks) {
    if (b.kind === "tool") {
      tools.push(b);
      continue;
    }
    flushTools();
    chunks.push(b);
  }
  flushTools();
  return chunks;
}

function AssistantTurn({ turn, blocks }) {
  const toolCount = useMemo(() => blocks.filter((b) => b.kind === "tool").length, [blocks]);
  const reasoningCount = useMemo(
    () => blocks.filter((b) => b.kind === "reasoning").length,
    [blocks]
  );
  const textBlocks = useMemo(
    () => blocks.filter((b) => b.kind === "text" || (b.kind !== "tool" && b.kind !== "reasoning")),
    [blocks]
  );
  const combinedText = textBlocks.map((b) => b.text).filter(Boolean).join("\n\n");
  const chronoChunks = useMemo(() => chunkBlocksChronologically(blocks), [blocks]);
  // Plain prose replies stay fully open — collapse only helps for tool/reasoning turns.
  const collapsible = toolCount > 0 || reasoningCount > 0;
  const [open, setOpen] = useState(!collapsible || toolCount < 6);
  const showBody = !collapsible || open;
  const toggle = () => {
    if (collapsible) setOpen((v) => !v);
  };

  return (
    <div className={`ai-turn is-assistant${showBody ? "" : " is-collapsed"}`}>
      <div className="ai-turn-head">
        <div className="ai-msg-head-left">
          {collapsible ? (
            <CollapseBtn open={open} onToggle={toggle} label="assistant turn" />
          ) : null}
          {collapsible ? (
            <button
              type="button"
              className="ai-msg-role ai-msg-role-btn"
              onClick={toggle}
              aria-expanded={open}
            >
              Assistant
              {!open && (toolCount || reasoningCount) ? (
                <span className="ai-turn-count muted">
                  {" "}
                  · {[
                    reasoningCount ? `${reasoningCount} reasoning` : null,
                    toolCount ? `${toolCount} tools` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              ) : null}
            </button>
          ) : (
            <span className="ai-msg-role">Assistant</span>
          )}
        </div>
        <div className="ai-msg-head-right">
          {turn.at ? <span className="ai-msg-ts">{formatTs(turn.at)}</span> : null}
        </div>
      </div>
      {showBody ? (
        <div className="ai-turn-blocks">
          {chronoChunks.map((chunk) => {
            if (chunk.kind === "tools") {
              return <ToolGroup key={chunk.key} tools={chunk.tools} />;
            }
            return renderBlock(chunk, { embedded: chunk.kind !== "reasoning" });
          })}
        </div>
      ) : (
        <p className="ai-msg-preview muted">
          {textBlocks.some((b) => b.text?.trim())
            ? previewText(combinedText, 220)
            : toolCount || reasoningCount
              ? [
                  reasoningCount ? `${reasoningCount} reasoning` : null,
                  toolCount
                    ? `${toolCount} tool call${toolCount === 1 ? "" : "s"}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ") + " — expand to view"
              : "Collapsed — expand to view"}
        </p>
      )}
    </div>
  );
}

/**
 * Renders a thread's messages as clean text bubbles + tool mini-cards.
 * Cursor JSONL often stores one assistant event per tool batch — those are
 * grouped into a single assistant turn so empty shells disappear.
 */
export default function ChatMessageList({
  messages = [],
  trace = null,
  TraceBlock,
  thinking = false,
  threadId = null,
}) {
  const turns = useMemo(() => groupMessagesForDisplay(messages), [messages]);
  const hasInlineTools = useMemo(
    () => turns.some((t) => (t.blocks || []).some((b) => b.kind === "tool")),
    [turns]
  );
  const listRef = useRef(null);
  const thinkingRef = useRef(null);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const jump = () => {
      el.scrollTop = el.scrollHeight;
    };
    jump();
    const raf = requestAnimationFrame(jump);
    return () => cancelAnimationFrame(raf);
  }, [threadId, messages.length, turns.length]);

  useEffect(() => {
    if (!thinking) return;
    thinkingRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [thinking, messages.length]);

  return (
    <div className="ai-messages" ref={listRef}>
      {!messages.length && !thinking ? (
        <p className="muted">Start a thread or pin a selection from Code.</p>
      ) : null}
      {turns.map((turn, ti) => {
        const blocks = (turn.blocks || []).map((b, bi) => ({
          ...b,
          key: `${ti}-${bi}-${b.kind}-${b.name || b.role || "x"}`,
        }));
        if (turn.kind === "assistant-turn") {
          return <AssistantTurn key={`turn-${ti}`} turn={turn} blocks={blocks} />;
        }
        return (
          <div key={`turn-${ti}`} className="ai-turn is-user">
            {blocks.map((b) => renderBlock(b))}
          </div>
        );
      })}
      {thinking ? (
        <div
          className="ai-turn is-assistant is-thinking"
          ref={thinkingRef}
          role="status"
          aria-live="polite"
        >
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
      ) : null}
      {TraceBlock && trace ? <TraceBlock trace={trace} hideTools={hasInlineTools} /> : null}
    </div>
  );
}
