import { useState } from "react";
import {
  formatTs,
  groupMessagesForDisplay,
  metaEntries,
  prettyJson,
} from "../chatFormat";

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
  const [openIO, setOpenIO] = useState(false);
  const tool = block.tool || {};
  const hasIO = tool.input != null || tool.output != null;
  return (
    <div className="ai-msg is-tool">
      <div className="ai-msg-head">
        <div className="ai-msg-role">
          Tool · {tool.name || block.name || "tool"}
          {tool.isResult ? " (result)" : ""}
        </div>
        <div className="ai-msg-head-right">
          {block.at ? <span className="ai-msg-ts">{formatTs(block.at)}</span> : null}
          <MetaEye meta={{ id: tool.id, ...tool, ...(block.meta || {}) }} title="Tool details" />
        </div>
      </div>
      {hasIO ? (
        <>
          <button
            type="button"
            className="btn btn-ghost btn-sm ai-tool-toggle"
            onClick={() => setOpenIO((v) => !v)}
          >
            {openIO ? "Hide input/output" : "Show input/output"}
          </button>
          {openIO ? (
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
          ) : (
            <p className="ai-tool-summary muted">
              {tool.input != null
                ? `Input · ${
                    typeof tool.input === "string"
                      ? tool.input.slice(0, 80)
                      : Object.keys(tool.input || {}).slice(0, 4).join(", ")
                  }`
                : "Tool call"}
            </p>
          )}
        </>
      ) : (
        <p className="muted ai-tool-summary">No input recorded</p>
      )}
    </div>
  );
}

function ReasoningBlock({ block }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="ai-msg is-reasoning">
      <div className="ai-msg-head">
        <button
          type="button"
          className="ai-reasoning-toggle"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          Reasoning
        </button>
        <div className="ai-msg-head-right">
          {block.at ? <span className="ai-msg-ts">{formatTs(block.at)}</span> : null}
        </div>
      </div>
      {open ? <div className="ai-msg-body ai-reasoning-body">{block.text}</div> : null}
    </div>
  );
}

function TextBubble({ block }) {
  const roleLabel =
    block.role === "assistant"
      ? "Assistant"
      : block.pinned
        ? "Pinned"
        : block.role === "system"
          ? "System"
          : "You";
  return (
    <div className={`ai-msg is-${block.role}${block.pinned ? " is-pinned" : ""}`}>
      <div className="ai-msg-head">
        <div className="ai-msg-role">{roleLabel}</div>
        <div className="ai-msg-head-right">
          {block.at ? <span className="ai-msg-ts">{formatTs(block.at)}</span> : null}
          <MetaEye meta={block.meta} />
        </div>
      </div>
      {block.text ? <div className="ai-msg-body">{block.text}</div> : null}
    </div>
  );
}

function renderBlock(b) {
  if (b.kind === "tool") return <ToolMini key={b.key} block={b} />;
  if (b.kind === "reasoning") return <ReasoningBlock key={b.key} block={b} />;
  return <TextBubble key={b.key} block={b} />;
}

/**
 * Renders a thread's messages as clean text bubbles + tool mini-cards.
 * Cursor JSONL often stores one assistant event per tool batch — those are
 * grouped into a single assistant turn so empty shells disappear.
 */
export default function ChatMessageList({ messages = [], trace = null, TraceBlock }) {
  const turns = groupMessagesForDisplay(messages);

  return (
    <div className="ai-messages">
      {!messages.length ? <p className="muted">Start a thread or pin a selection from Code.</p> : null}
      {turns.map((turn, ti) => {
        const blocks = (turn.blocks || []).map((b, bi) => ({
          ...b,
          key: `${ti}-${bi}-${b.kind}-${b.name || b.role || "x"}`,
        }));
        if (turn.kind === "assistant-turn") {
          return (
            <div key={`turn-${ti}`} className="ai-turn is-assistant">
              <div className="ai-turn-head">
                <div className="ai-msg-role">Assistant</div>
                <div className="ai-msg-head-right">
                  {turn.at ? <span className="ai-msg-ts">{formatTs(turn.at)}</span> : null}
                </div>
              </div>
              <div className="ai-turn-blocks">{blocks.map(renderBlock)}</div>
            </div>
          );
        }
        return (
          <div key={`turn-${ti}`} className="ai-turn is-user">
            {blocks.map(renderBlock)}
          </div>
        );
      })}
      {TraceBlock && trace ? <TraceBlock trace={trace} /> : null}
    </div>
  );
}
