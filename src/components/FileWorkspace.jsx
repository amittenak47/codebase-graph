import { useCallback, useEffect, useRef, useState } from "react";
import FilePane from "./FilePane";
import GraphPane from "./GraphPane";
import AssistantPane from "./AssistantPane";

const MIME = "application/x-codebase-path";
const MAX_SLOTS = 4;

/**
 * Multi-pane workspace: files + optional graph, empty drop slots, row expand.
 */
export default function FileWorkspace({
  panes,
  activeId,
  onActivate,
  onClose,
  onOpenInInspector,
  onDropPath,
  onPlaceGraph,
  onPlaceAssistant,
  onToggleSpanRow,
  renderGraph,
  assistantProps = null,
}) {
  const [colSplit, setColSplit] = useState(50);
  const [rowSplit, setRowSplit] = useState(50);
  const [dropOver, setDropOver] = useState(null); // slot index
  const drag = useRef(null);
  const wrapRef = useRef(null);

  const filled = panes.slice(0, MAX_SLOTS);
  const emptyCount = Math.max(0, MAX_SLOTS - filled.length);
  const slots = [
    ...filled.map((pane) => ({ type: "pane", pane })),
    ...Array.from({ length: emptyCount }, (_, i) => ({
      type: "empty",
      index: filled.length + i,
    })),
  ];

  const hasTwoCols = slots.length > 1;
  const hasTwoRows = slots.length > 2;
  const anySpan = filled.some((p) => p.spanRow);

  const onPointerMove = useCallback((ev) => {
    if (!drag.current || !wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    if (drag.current.type === "col") {
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setColSplit(Math.min(80, Math.max(20, pct)));
    } else {
      const pct = ((ev.clientY - rect.top) / rect.height) * 100;
      setRowSplit(Math.min(80, Math.max(20, pct)));
    }
  }, []);

  const endDrag = useCallback(() => {
    drag.current = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", endDrag);
  }, [onPointerMove]);

  function startDrag(type) {
    drag.current = { type };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", endDrag);
  }

  useEffect(() => {
    function onExternalDrop(ev) {
      const path = ev.detail?.path;
      const slotIndex = ev.detail?.slotIndex;
      if (!path || slotIndex == null) return;
      onDropPath?.(path, slotIndex);
    }
    window.addEventListener("codebase-graph-slot-drop", onExternalDrop);
    return () => window.removeEventListener("codebase-graph-slot-drop", onExternalDrop);
  }, [onDropPath]);

  function handleDragOver(ev, slotIndex) {
    if (![...ev.dataTransfer.types].includes(MIME) && !ev.dataTransfer.types.includes("text/plain")) {
      return;
    }
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "copy";
    setDropOver(slotIndex);
  }

  function handleDrop(ev, slotIndex) {
    ev.preventDefault();
    setDropOver(null);
    const path =
      ev.dataTransfer.getData(MIME) ||
      ev.dataTransfer.getData("text/plain") ||
      "";
    if (path.trim()) onDropPath?.(path.trim(), slotIndex);
  }

  const gridStyle = (() => {
    if (slots.length <= 1) {
      return { gridTemplateColumns: "1fr", gridTemplateRows: "1fr" };
    }
    if (slots.length === 2 && !anySpan) {
      return {
        gridTemplateColumns: `${colSplit}% ${100 - colSplit}%`,
        gridTemplateRows: "1fr",
      };
    }
    return {
      gridTemplateColumns: hasTwoCols ? `${colSplit}% ${100 - colSplit}%` : "1fr",
      gridTemplateRows: hasTwoRows || anySpan ? `${rowSplit}% ${100 - rowSplit}%` : "1fr",
    };
  })();

  return (
    <div className="file-workspace" ref={wrapRef}>
      <div className="file-grid" style={gridStyle}>
        {slots.map((slot, i) => {
          if (slot.type === "empty") {
            return (
              <div
                key={`empty-${slot.index}`}
                className={`workspace-slot is-empty${dropOver === slot.index ? " is-drop-target" : ""}`}
                data-drop-slot={slot.index}
                onDragOver={(ev) => handleDragOver(ev, slot.index)}
                onDragLeave={() => setDropOver(null)}
                onDrop={(ev) => handleDrop(ev, slot.index)}
              >
                <p className="workspace-slot-title">Empty pane</p>
                <p className="muted workspace-slot-hint">
                  Drop a file from the graph (Alt-drag), or place the graph here.
                </p>
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onPlaceGraph?.(slot.index)}
                    disabled={panes.some((p) => p.kind === "graph")}
                    title={
                      panes.some((p) => p.kind === "graph")
                        ? "Graph already docked in workspace"
                        : "Show the directory graph in this pane"
                    }
                  >
                    Place graph
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onPlaceAssistant?.(slot.index)}
                    disabled={panes.some((p) => p.kind === "assistant")}
                    title={
                      panes.some((p) => p.kind === "assistant")
                        ? "Ask & Notes already in workspace"
                        : "Place Ask & Notes in this pane"
                    }
                  >
                    Place Ask/Notes
                  </button>
                </div>
              </div>
            );
          }

          const pane = slot.pane;
          const spanStyle = pane.spanRow ? { gridColumn: "1 / -1" } : undefined;

          if (pane.kind === "graph") {
            return (
              <div
                key={pane.id}
                className={`workspace-slot${pane.id === activeId ? " is-active" : ""}${dropOver === i ? " is-drop-target" : ""}`}
                style={spanStyle}
                data-drop-slot={i}
                onDragOver={(ev) => handleDragOver(ev, i)}
                onDragLeave={() => setDropOver(null)}
                onDrop={(ev) => handleDrop(ev, i)}
              >
                <GraphPane
                  active={pane.id === activeId}
                  spanRow={!!pane.spanRow}
                  onActivate={() => onActivate(pane.id)}
                  onClose={() => onClose(pane.id)}
                  onToggleSpanRow={() => onToggleSpanRow?.(pane.id)}
                >
                  {renderGraph?.()}
                </GraphPane>
              </div>
            );
          }

          if (pane.kind === "assistant") {
            return (
              <div
                key={pane.id}
                className={`workspace-slot${pane.id === activeId ? " is-active" : ""}${dropOver === i ? " is-drop-target" : ""}`}
                style={spanStyle}
                data-drop-slot={i}
                onDragOver={(ev) => handleDragOver(ev, i)}
                onDragLeave={() => setDropOver(null)}
                onDrop={(ev) => handleDrop(ev, i)}
              >
                <AssistantPane
                  active={pane.id === activeId}
                  spanRow={!!pane.spanRow}
                  subTab={pane.subTab || "ask"}
                  onActivate={() => onActivate(pane.id)}
                  onClose={() => onClose(pane.id)}
                  onToggleSpanRow={() => onToggleSpanRow?.(pane.id)}
                  {...(assistantProps || {})}
                  onSubTabChange={(t) => assistantProps?.onSubTabChange?.(pane.id, t)}
                />
              </div>
            );
          }

          return (
            <div
              key={pane.id}
              className={`workspace-slot${dropOver === i ? " is-drop-target" : ""}`}
              style={spanStyle}
              data-drop-slot={i}
              onDragOver={(ev) => handleDragOver(ev, i)}
              onDragLeave={() => setDropOver(null)}
              onDrop={(ev) => handleDrop(ev, i)}
            >
              <FilePane
                path={pane.path}
                active={pane.id === activeId}
                spanRow={!!pane.spanRow}
                onActivate={() => onActivate(pane.id)}
                onClose={() => onClose(pane.id)}
                onOpenInInspector={() => onOpenInInspector(pane.path)}
                onToggleSpanRow={() => onToggleSpanRow?.(pane.id)}
              />
            </div>
          );
        })}
      </div>

      {hasTwoCols && !anySpan && slots.length >= 2 && (
        <div
          className="split-handle split-col"
          style={{ left: `calc(${colSplit}% - 3px)` }}
          onPointerDown={(e) => {
            e.preventDefault();
            startDrag("col");
          }}
        />
      )}
      {(hasTwoRows || anySpan) && slots.length > 2 && (
        <div
          className="split-handle split-row"
          style={{ top: `calc(${rowSplit}% - 3px)` }}
          onPointerDown={(e) => {
            e.preventDefault();
            startDrag("row");
          }}
        />
      )}
    </div>
  );
}
