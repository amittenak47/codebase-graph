export default function GraphPane({
  active,
  spanRow,
  onActivate,
  onClose,
  onToggleSpanRow,
  children,
}) {
  return (
    <div
      className={`file-pane graph-pane${active ? " is-active" : ""}`}
      onMouseDown={onActivate}
      role="region"
      aria-label="Directory graph"
    >
      <div className="file-pane-titlebar">
        <button type="button" className="file-pane-title" onClick={onActivate}>
          <span className="file-pane-name">Graph</span>
          <span className="file-pane-path">Directory map · Alt-drag a file into another pane</span>
        </button>
        <div className="file-pane-actions">
          <button
            type="button"
            className={`text-btn${spanRow ? " accent" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSpanRow?.();
            }}
            title={spanRow ? "Restore split row" : "Take over entire row"}
          >
            {spanRow ? "Restore row" : "Full row"}
          </button>
          <button
            type="button"
            className="text-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClose?.();
            }}
            title="Close graph pane"
          >
            ×
          </button>
        </div>
      </div>
      <div className="file-pane-editor graph-pane-body">{children}</div>
    </div>
  );
}
