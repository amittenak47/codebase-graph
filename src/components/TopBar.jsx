import { useState } from "react";
import NotificationBell from "./NotificationBell";

function DefaultBrandMark() {
  return (
    <span className="cg-brand-mark" aria-hidden="true">
      <svg className="cg-brand-mark-svg" viewBox="0 0 24 24" fill="none">
        <circle cx="7.5" cy="8" r="2.4" fill="currentColor" />
        <circle cx="16.5" cy="8" r="2.4" fill="currentColor" />
        <circle cx="12" cy="16.5" r="2.4" fill="currentColor" />
        <path
          d="M9.6 8.9 14.4 8.9M8.4 9.8 10.9 14.4M15.6 9.8 13.1 14.4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          opacity="0.85"
        />
      </svg>
    </span>
  );
}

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
  notifications = [],
  notifyOpen = false,
  onNotifyOpenChange,
  onNotifyDismiss,
  onNotifyClear,
}) {
  const [useProjectIcon, setUseProjectIcon] = useState(true);

  return (
    <header className="cg-topbar">
      <div className="cg-topbar-left">
        <div className="cg-brand" title={rootName}>
          {useProjectIcon ? (
            <img
              className="cg-brand-icon"
              src="/api/project-icon"
              alt=""
              width={24}
              height={24}
              onError={() => setUseProjectIcon(false)}
            />
          ) : (
            <DefaultBrandMark />
          )}
          <nav className="cg-crumbs" aria-label="Focus path">
            {crumbs.map((c, i) => (
              <span key={`${c.path}-${i}`} className="cg-crumb-wrap">
                {i > 0 && <span className="cg-crumb-sep">›</span>}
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
          {stats ? (
            <p className="cg-stats" title={generatedAt ? `generated ${generatedAt}` : ""}>
              {stats.dirs} dirs · {stats.files} files
            </p>
          ) : null}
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
        <button
          type="button"
          className="cg-icon-btn"
          onClick={() => onOpenPalette?.()}
          title="Command palette (⌘K / Ctrl+K)"
          aria-label="Open command palette"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
        <NotificationBell
          items={notifications}
          open={notifyOpen}
          onOpenChange={onNotifyOpenChange}
          onDismiss={onNotifyDismiss}
          onClear={onNotifyClear}
        />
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
