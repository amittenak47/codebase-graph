import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Label + ? popover. Always portaled to document.body with fixed coords
 * clamped inside the viewport (never clipped by parent overflow).
 */
export default function SettingsTip({ text, children }) {
  const tipId = useId();
  const markRef = useRef(null);
  const popRef = useRef(null);
  const closeTimer = useRef(null);
  const stickyRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0, width: 320 });

  function clearClose() {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }

  function closeTip() {
    clearClose();
    stickyRef.current = false;
    setOpen(false);
  }

  function scheduleClose() {
    if (stickyRef.current) return;
    clearClose();
    closeTimer.current = setTimeout(() => {
      if (!stickyRef.current) setOpen(false);
    }, 180);
  }

  function openTip({ sticky = false } = {}) {
    clearClose();
    if (sticky) stickyRef.current = true;
    setOpen(true);
  }

  useLayoutEffect(() => {
    if (!open || !markRef.current) return;

    const place = () => {
      const mark = markRef.current?.getBoundingClientRect();
      const pop = popRef.current;
      if (!mark) return;
      const pad = 12;
      const width = Math.min(360, window.innerWidth - pad * 2);
      const height = Math.max(pop?.offsetHeight || 0, 72);
      let left = mark.left + mark.width / 2 - width / 2;
      left = Math.max(pad, Math.min(left, window.innerWidth - width - pad));

      const belowTop = mark.bottom + 10;
      const aboveTop = mark.top - 10 - height;
      let top;
      if (belowTop + height <= window.innerHeight - pad) {
        top = belowTop;
      } else if (aboveTop >= pad) {
        top = aboveTop;
      } else {
        top = Math.max(pad, Math.min(belowTop, window.innerHeight - height - pad));
      }
      setCoords({ top, left, width });
    };

    place();
    const raf = requestAnimationFrame(place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, text]);

  useEffect(() => () => clearClose(), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") closeTip();
    };
    const onPtr = (e) => {
      const t = e.target;
      if (markRef.current?.contains(t) || popRef.current?.contains(t)) return;
      closeTip();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPtr, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPtr, true);
    };
  }, [open]);

  const lines = String(text || "")
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  return (
    <span className="settings-tip">
      <span
        ref={markRef}
        className="settings-tip-trigger"
        role="button"
        tabIndex={0}
        aria-label="More info"
        aria-describedby={open ? tipId : undefined}
        aria-expanded={open}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onMouseEnter={() => openTip()}
        onMouseLeave={scheduleClose}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (stickyRef.current && open) closeTip();
          else openTip({ sticky: true });
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            if (stickyRef.current && open) closeTip();
            else openTip({ sticky: true });
          }
        }}
      >
        <span className="settings-tip-label">{children}</span>
        <sup className="settings-tip-mark" aria-hidden="true">
          ?
        </sup>
      </span>
      {open
        ? createPortal(
            <div
              ref={popRef}
              id={tipId}
              role="tooltip"
              className="settings-tip-pop"
              style={{
                top: coords.top,
                left: coords.left,
                width: coords.width,
              }}
              onMouseEnter={() => {
                clearClose();
                setOpen(true);
              }}
              onMouseLeave={scheduleClose}
            >
              {lines.map((line, i) => (
                <p key={i} className="settings-tip-text">
                  {line}
                </p>
              ))}
            </div>,
            document.body
          )
        : null}
    </span>
  );
}
