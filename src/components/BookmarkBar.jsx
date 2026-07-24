export default function BookmarkBar({ bookmarks, selectedPath, onOpen, onRemove }) {
  if (!bookmarks.length) {
    return (
      <div className="bookmark-bar is-empty" aria-label="Bookmarks">
        <span className="bookmark-empty">
          Pin files or folders from the inspector for quick access here.
        </span>
      </div>
    );
  }

  return (
    <div className="bookmark-bar" aria-label="Bookmarks">
      <span className="bookmark-label">Bookmarks</span>
      <div className="bookmark-chips">
        {bookmarks.map((b) => {
          const active = b.path === selectedPath || (b.path === "" && selectedPath === "");
          return (
            <div key={b.path || "__root__"} className={`bookmark-chip${active ? " is-active" : ""}`}>
              <button
                type="button"
                className="bookmark-open"
                title={b.path || "repository root"}
                onClick={() => onOpen(b)}
              >
                <span className={`bookmark-kind is-${b.kind}`}>{b.kind === "dir" ? "dir" : "file"}</span>
                <span className="bookmark-name">{b.name}</span>
              </button>
              <button
                type="button"
                className="bookmark-remove"
                title="Remove bookmark"
                aria-label={`Remove bookmark ${b.name}`}
                onClick={() => onRemove(b.path)}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
