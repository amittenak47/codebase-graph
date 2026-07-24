import { useMemo, useState } from "react";
import { parseFileOutline } from "../parseOutline";

const KIND_LABEL = {
  function: "fn",
  class: "class",
  struct: "struct",
  enum: "enum",
  trait: "trait",
  impl: "impl",
  mod: "mod",
  type: "type",
  comment: "doc",
};

export default function FileOutline({
  path,
  content,
  loading,
  error,
  onRevealInCode,
  onPinToNotes,
  onPinToAi,
}) {
  const { entries } = useMemo(() => parseFileOutline(content || "", path || ""), [content, path]);
  const [expanded, setExpanded] = useState(() => new Set());
  const [selected, setSelected] = useState(() => new Set());

  function toggleExpand(id) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelect(id, ev) {
    ev?.stopPropagation();
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectedEntries() {
    return entries.filter((e) => selected.has(e.id));
  }

  function pinSelectedToNotes() {
    const list = selectedEntries();
    if (!list.length) return;
    onPinToNotes?.(list);
  }

  function pinSelectedToAi() {
    const list = selectedEntries();
    if (!list.length) return;
    onPinToAi?.(list);
  }

  if (loading) return <p className="muted">Loading outline…</p>;
  if (error) return <p className="error-msg">{error}</p>;
  if (!content) return <p className="muted">No file content.</p>;

  return (
    <div className="file-outline">
      <div className="file-outline-toolbar">
        <span className="muted">
          {entries.length} symbols · select to pin
        </span>
        <div className="btn-row">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!selected.size}
            onClick={pinSelectedToNotes}
          >
            Pin to notes
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!selected.size}
            onClick={pinSelectedToAi}
          >
            Pin to AI
          </button>
          {selected.size > 0 && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          )}
        </div>
      </div>

      {entries.length === 0 ? (
        <p className="muted">No functions or comment blocks detected in this file.</p>
      ) : (
        <ul className="outline-list">
          {entries.map((e) => {
            const open = expanded.has(e.id);
            const isSel = selected.has(e.id);
            return (
              <li key={e.id} className={`outline-item${isSel ? " is-selected" : ""}${open ? " is-open" : ""}`}>
                <div className="outline-row">
                  <label className="outline-check" title="Select">
                    <input
                      type="checkbox"
                      checked={isSel}
                      onChange={(ev) => toggleSelect(e.id, ev)}
                    />
                  </label>
                  <button
                    type="button"
                    className="outline-main"
                    onClick={() => toggleExpand(e.id)}
                    title="Expand / collapse"
                  >
                    <span className={`outline-kind kind-${e.kind}`}>{KIND_LABEL[e.kind] || e.kind}</span>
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
                    {e.doc ? (
                      <div className="outline-doc">
                        <p className="section-label">Comments</p>
                        <pre>{e.doc}</pre>
                      </div>
                    ) : null}
                    <div className="outline-code">
                      <p className="section-label">{e.kind === "comment" ? "Text" : "Code"}</p>
                      <pre>{e.code}</pre>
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
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
