import { useEffect, useRef } from "react";

function IconBell() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 1.75a3.25 3.25 0 0 0-3.25 3.25v2.1c0 .62-.2 1.22-.58 1.72L3.2 10.35A1 1 0 0 0 4 12h8a1 1 0 0 0 .8-1.65l-1-1.53a3 3 0 0 1-.58-1.72V5a3.25 3.25 0 0 0-3.22-3.25Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      <path d="M6.75 12a1.25 1.25 0 0 0 2.5 0" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

function formatWhen(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export default function NotificationBell({
  items = [],
  open = false,
  onOpenChange,
  onDismiss,
  onClear,
}) {
  const rootRef = useRef(null);
  const unread = items.filter((n) => !n.read).length;
  const active = items.some((n) => n.progress);

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) onOpenChange?.(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") onOpenChange?.(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onOpenChange]);

  return (
    <div className="cg-notify" ref={rootRef}>
      <button
        type="button"
        className={`cg-icon-btn cg-notify-btn${open ? " is-open" : ""}${active ? " has-active" : ""}`}
        onClick={() => onOpenChange?.(!open)}
        title="Notifications"
        aria-label="Notifications"
        aria-expanded={open}
        aria-haspopup="true"
      >
        <IconBell />
        {unread > 0 || active ? (
          <span className="cg-notify-badge" aria-hidden="true">
            {active ? "•" : unread > 9 ? "9+" : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="cg-notify-panel" role="dialog" aria-label="Notifications">
          <div className="cg-notify-head">
            <span className="cg-notify-title">Notifications</span>
            {items.length ? (
              <button type="button" className="cg-notify-clear" onClick={onClear}>
                Clear
              </button>
            ) : null}
          </div>
          {!items.length ? (
            <p className="cg-notify-empty">No notifications yet.</p>
          ) : (
            <ul className="cg-notify-list">
              {items.map((n) => (
                <li
                  key={n.id}
                  className={`cg-notify-item is-${n.kind || "info"}${n.read ? " is-read" : ""}${n.progress ? " is-progress" : ""}`}
                >
                  <div className="cg-notify-item-main">
                    {n.title ? <span className="cg-notify-item-title">{n.title}</span> : null}
                    <span className="cg-notify-item-msg">{n.message}</span>
                    <span className="cg-notify-item-time">{formatWhen(n.ts)}</span>
                  </div>
                  {!n.progress ? (
                    <button
                      type="button"
                      className="cg-notify-dismiss"
                      onClick={() => onDismiss?.(n.id)}
                      aria-label="Dismiss"
                    >
                      ×
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
