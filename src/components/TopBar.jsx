export default function TopBar({
  rootName,
  crumbs = [],
  stageMode,
  onStageMode,
  stats,
  generatedAt,
  onOpenPalette,
  onOpenSettings,
  onToggleTheme,
  onCrumb,
}) {
  return (
    <header className="cg-topbar">
      <div className="cg-topbar-left">
        <div className="cg-brand" title={rootName}>
          <span className="cg-brand-mark" aria-hidden="true" />
          <nav className="cg-crumbs" aria-label="Focus path">
            {crumbs.map((c, i) => (
              <span key={`${c.path}-${i}`} className="cg-crumb-wrap">
                {i > 0 && <span className="cg-crumb-sep">/</span>}
                <button
                  type="button"
                  className={`cg-crumb${i === crumbs.length - 1 ? " is-current" : ""}`}
                  onClick={() => onCrumb?.(c)}
                >
                  {c.label}
                </button>
              </span>
            ))}
          </nav>
        </div>

        <div className="cg-mode-seg" role="group" aria-label="Stage view">
          <button
            type="button"
            className={stageMode === "graph" ? "is-active" : ""}
            onClick={() => onStageMode?.("graph")}
          >
            Graph
          </button>
          <button
            type="button"
            className={stageMode === "workspace" ? "is-active" : ""}
            onClick={() => onStageMode?.("workspace")}
          >
            Workspace
          </button>
        </div>
      </div>

      <div className="cg-topbar-right">
        <p className="cg-stats" title={stats ? `generated ${generatedAt || "—"}` : ""}>
          {stats ? `${stats.dirs} dirs · ${stats.files} files` : "—"}
        </p>
        <button type="button" className="cg-palette-trigger" onClick={() => onOpenPalette?.()}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <span>Paths, symbols, actions…</span>
          <kbd>⌘K</kbd>
        </button>
        <button type="button" className="cg-icon-btn" onClick={() => onOpenSettings?.()} title="Settings" aria-label="Settings">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"
              stroke="currentColor"
              strokeWidth="1.75"
            />
            <path
              d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9c.1.7.6 1.2 1.3 1.4H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1.1Z"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <button type="button" className="cg-icon-btn" onClick={() => onToggleTheme?.()} title="Toggle theme" aria-label="Toggle theme">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M21 14.3A9 9 0 1 1 9.7 3 7.2 7.2 0 0 0 21 14.3Z"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
    </header>
  );
}
