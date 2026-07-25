import { useEffect, useState } from "react";
import { fetchCrgSymbols, fetchCrgTrace } from "../api";
import CodeSnippet from "./CodeSnippet";

const KIND_LABEL = {
  Function: "fn",
  function: "fn",
  Class: "class",
  class: "class",
  Struct: "struct",
  struct: "struct",
  Enum: "enum",
  enum: "enum",
  Trait: "trait",
  trait: "trait",
  Type: "type",
  type: "type",
  Test: "test",
  Module: "mod",
  mod: "mod",
};

function TraceList({ title, items, onOpen, empty }) {
  return (
    <div className="crg-trace-col">
      <p className="section-label">
        {title} <span className="muted">({items.length})</span>
      </p>
      {!items.length ? (
        <p className="muted crg-trace-empty">{empty}</p>
      ) : (
        <ul className="crg-trace-list">
          {items.map((item) => (
            <li key={item.id || item.qualified_name}>
              <button type="button" className="crg-trace-item" onClick={() => onOpen?.(item)}>
                <span className="crg-trace-kind">{KIND_LABEL[item.kind] || item.kind}</span>
                <span className="crg-trace-name">{item.name}</span>
                <span className="crg-trace-path">{item.path || ""}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * CRG-backed Overview: function/class blocks + call Trace (Phase 1–3 MVP).
 */
export default function CrgSymbolOverview({
  path,
  graphMode = "files",
  structuralOriginFocus = null,
  rootName = "repo",
  focusSymbol = null,
  onFocusSymbolConsumed,
  onRevealInCode,
  onPinToNotes,
  onPinToAi,
  onOpenSymbol,
  onShowTraceOnGraph,
  onExitToOrigin,
  onExitToCurrentFile,
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [payload, setPayload] = useState(null);
  const [expanded, setExpanded] = useState(() => new Set());
  const [activeId, setActiveId] = useState(null);
  const [trace, setTrace] = useState(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState("");

  useEffect(() => {
    if (!path) {
      setPayload(null);
      setError("");
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    setActiveId(null);
    setTrace(null);
    setExpanded(new Set());
    fetchCrgSymbols(path, { body: true })
      .then((res) => {
        if (cancelled) return;
        setPayload(res);
        if (!res.ok) setError(res.error || "Failed to load symbols");
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  const blocks = payload?.blocks || [];

  useEffect(() => {
    if (!focusSymbol || !blocks.length) return;
    const name = (focusSymbol.name || "").toLowerCase();
    const qn = (focusSymbol.qualified_name || "").toLowerCase();
    const line = focusSymbol.line_start;
    const match =
      blocks.find(
        (b) =>
          (qn && (b.qualified_name || "").toLowerCase() === qn) ||
          (focusSymbol.id && b.id === focusSymbol.id)
      ) ||
      blocks.find((b) => name && (b.name || "").toLowerCase() === name) ||
      (line
        ? blocks.find(
            (b) =>
              Number(b.start_line || b.line_start) <= Number(line) &&
              Number(b.end_line || b.line_end || b.start_line) >= Number(line)
          )
        : null);
    if (match) {
      selectForTrace(match);
    }
    onFocusSymbolConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSymbol, blocks]);

  const viewingTrace = graphMode === "relations" || graphMode === "impact";
  const originLabel =
    structuralOriginFocus === "" || structuralOriginFocus == null
      ? rootName
      : structuralOriginFocus;

  function toggleExpand(id) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function selectForTrace(block) {
    setActiveId(block.id);
    if (!expanded.has(block.id)) {
      setExpanded((prev) => new Set(prev).add(block.id));
    }
    setTraceLoading(true);
    setTraceError("");
    try {
      const res = await fetchCrgTrace(block.qualified_name || block.name);
      setTrace(res);
      if (!res.ok) setTraceError(res.error || "Trace failed");
    } catch (err) {
      setTrace(null);
      setTraceError(err.message || String(err));
    } finally {
      setTraceLoading(false);
    }
  }

  if (!path) return <p className="muted">Select a file to load Overview.</p>;
  if (loading) return <p className="muted">Loading CRG symbols…</p>;
  if (error) {
    return (
      <div className="crg-overview">
        <p className="error-msg">{error}</p>
        <p className="muted">
          Build the code-review-graph in Settings if this repo has not been indexed yet.
        </p>
      </div>
    );
  }

  return (
    <div className="crg-overview">
      <div className="file-outline-toolbar">
        <span className="muted">
          {blocks.length} symbols
          {payload?.omitted ? ` · ${payload.omitted} more in index` : ""}
          {payload?.resolved_path && payload.resolved_path !== path
            ? ` · via ${payload.resolved_path}`
            : ""}
          {" · CRG (not Serena)"}
        </span>
      </div>

      {!blocks.length ? (
        <p className="muted">
          No function/class symbols indexed for this file. Try another path, or rebuild the CRG
          graph.
        </p>
      ) : (
        <ul className="outline-list">
          {blocks.map((e) => {
            const open = expanded.has(e.id);
            const active = activeId === e.id;
            return (
              <li
                key={e.id}
                className={`outline-item${open ? " is-open" : ""}${active ? " is-selected" : ""}`}
              >
                <div className="outline-row">
                  <button
                    type="button"
                    className="outline-main"
                    onClick={() => {
                      toggleExpand(e.id);
                      selectForTrace(e);
                    }}
                    title="Expand and trace"
                  >
                    <span className={`outline-kind kind-${String(e.kind).toLowerCase()}`}>
                      {KIND_LABEL[e.kind] || e.kind}
                    </span>
                    <span className="outline-name">{e.name}</span>
                    <span className="outline-range">
                      L{e.startLine}–{e.endLine}
                    </span>
                    <span className="outline-chevron" aria-hidden="true">
                      {open ? "▾" : "▸"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    title="Show in Code tab"
                    onClick={() => onRevealInCode?.(e)}
                  >
                    Code
                  </button>
                </div>
                {open && (
                  <div className="outline-body">
                    <div className="outline-code">
                      <p className="section-label">
                        Code <span className="muted">· CRG snippet · comments included</span>
                      </p>
                      <CodeSnippet
                        code={e.snippet || [e.doc, e.code].filter(Boolean).join("\n") || e.signature || ""}
                        path={path}
                      />
                    </div>
                    <div className="btn-row outline-item-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onPinToNotes?.([e])}
                      >
                        Pin to notes
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onPinToAi?.([e])}
                      >
                        Pin to AI
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => selectForTrace(e)}
                      >
                        Trace
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {activeId ? (
        <div className="crg-trace-panel">
          <div className="crg-trace-head">
            <h4>Trace</h4>
            {traceLoading ? <span className="muted">Loading…</span> : null}
          </div>
          {viewingTrace ? (
            <div className="crg-graph-toggle">
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => onExitToOrigin?.()}
                  title={`Return to the directory focus from when you opened this view (${originLabel})`}
                >
                  Origin graph
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onExitToCurrentFile?.()}
                  title="Exit and show the filesystem graph rooted at this file’s folder"
                >
                  Here in files
                </button>
              </div>
              <p className="field-hint">
                Origin = focus when you started ({originLabel}). Here = file graph for the selected
                file.
              </p>
            </div>
          ) : trace && !traceLoading ? (
            <div className="crg-graph-toggle">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={!trace.callers?.length && !trace.callees?.length}
                onClick={() => {
                  const block = blocks.find((b) => b.id === activeId);
                  onShowTraceOnGraph?.({
                    center: block,
                    callers: trace.callers || [],
                    callees: trace.callees || [],
                  });
                }}
                title="Show callers and callees as a neighborhood on the canvas"
              >
                Show on graph
              </button>
              <p className="field-hint">
                Animate out the folder graph and show this call neighborhood. Use Origin graph to
                return.
              </p>
            </div>
          ) : null}
          {traceError ? <p className="error-msg">{traceError}</p> : null}
          {trace && !traceLoading ? (
            <div className="crg-trace-grid">
              <TraceList
                title="Callers"
                items={trace.callers || []}
                empty="No callers found"
                onOpen={onOpenSymbol}
              />
              <div className="crg-trace-self muted">→ this →</div>
              <TraceList
                title="Callees"
                items={trace.callees || []}
                empty="No callees found"
                onOpen={onOpenSymbol}
              />
            </div>
          ) : null}
        </div>
      ) : blocks.length ? (
        <p className="muted crg-trace-hint">Expand a symbol to load callers → this → callees.</p>
      ) : null}
    </div>
  );
}
