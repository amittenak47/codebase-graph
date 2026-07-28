import { useEffect, useMemo, useState } from "react";
import { fetchNoteHistory } from "../api";
import { pathNoteKey } from "../notes";
import MarkdownBody from "./MarkdownBody";

const FRONT_KEY = "codebase-graph-note-front";

function loadFrontMap() {
  try {
    return JSON.parse(localStorage.getItem(FRONT_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function saveFrontId(noteKey, frontId) {
  const map = loadFrontMap();
  if (frontId == null || frontId === "current") delete map[noteKey];
  else map[noteKey] = frontId;
  localStorage.setItem(FRONT_KEY, JSON.stringify(map));
}

function formatTs(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Path note as a switchable reference: pick any saved revision (or current HEAD)
 * to show on Overview without changing the latest note.
 */
export default function PathNoteReference({
  path = "",
  pathNote = null,
  onOpenNotes,
  className = "",
  open = false,
  onToggle,
}) {
  const key = pathNoteKey(path);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [frontId, setFrontId] = useState(() => loadFrontMap()[key] ?? "current");
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    setFrontId(loadFrontMap()[key] ?? "current");
    setPickerOpen(false);
  }, [key]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchNoteHistory(key, 40)
      .then((rows) => {
        if (!cancelled) setHistory(Array.isArray(rows) ? rows.filter((r) => r.action !== "delete") : []);
      })
      .catch(() => {
        if (!cancelled) setHistory([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [key, pathNote?.title, pathNote?.body]);

  const currentEntry = useMemo(
    () => ({
      id: "current",
      title: pathNote?.title || "Current note",
      body: pathNote?.body || "",
      ts: null,
      isCurrent: true,
    }),
    [pathNote]
  );

  const entries = useMemo(() => {
    const revs = history.map((h) => ({
      id: h.id,
      title: h.title || "(untitled)",
      body: h.body || h.note?.body || "",
      ts: h.ts,
      isCurrent: false,
    }));
    // Prefer showing current first when it has content; history follows newest-first.
    if (currentEntry.body || currentEntry.title) return [currentEntry, ...revs];
    return revs;
  }, [history, currentEntry]);

  const selected = useMemo(() => {
    if (frontId === "current") {
      return currentEntry.body || currentEntry.title ? currentEntry : entries[0] || null;
    }
    const hit = entries.find((e) => String(e.id) === String(frontId));
    if (hit) return hit;
    if (currentEntry.body) return currentEntry;
    return entries[0] || null;
  }, [entries, frontId, currentEntry]);

  if (!loading && !entries.length && !pathNote?.body) return null;

  function selectFront(id) {
    setFrontId(id);
    saveFrontId(key, id);
    setPickerOpen(false);
  }

  const panelClass = ["note-card", "note-reference", "ov-insight-panel", open ? "is-open" : "", className]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={panelClass}>
      <div className="note-reference-header">
        <button
          type="button"
          className="ov-insight-summary note-reference-summary"
          aria-expanded={open}
          onClick={onToggle}
        >
          <div className="note-reference-titles">
            <p className="note-reference-kicker">Reference note</p>
            <h3>{selected?.title || "Note"}</h3>
          </div>
        </button>
        <div className="note-reference-actions">
          {entries.length > 1 ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setPickerOpen((v) => !v)}
              aria-expanded={pickerOpen}
            >
              {pickerOpen ? "Hide thread" : `Thread (${entries.length})`}
            </button>
          ) : null}
          {onOpenNotes ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenNotes}>
              Edit
            </button>
          ) : null}
        </div>
      </div>

      {open ? (
        <div className="ov-insight-scroll">
          <div className="note-reference-content ov-insight-body">
            {selected?.ts ? (
              <p className="note-reference-meta">{formatTs(selected.ts)} · historical</p>
            ) : selected?.isCurrent ? (
              <p className="note-reference-meta">Current</p>
            ) : null}

            {pickerOpen ? (
              <ul className="note-thread" role="listbox" aria-label="Note history">
                {entries.map((e) => {
                  const active = String(selected?.id) === String(e.id);
                  return (
                    <li key={String(e.id)}>
                      <button
                        type="button"
                        className={`note-thread-item${active ? " is-active" : ""}`}
                        onClick={() => selectFront(e.id)}
                        role="option"
                        aria-selected={active}
                      >
                        <span className="note-thread-title">{e.title}</span>
                        <span className="note-thread-meta">
                          {e.isCurrent ? "current" : formatTs(e.ts)}
                          {active ? " · front" : ""}
                        </span>
                        <span className="note-thread-preview">
                          {String(e.body || "")
                            .replace(/\s+/g, " ")
                            .trim()
                            .slice(0, 100) || "(empty)"}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}

            {loading && !selected?.body ? <p className="muted">Loading note history…</p> : null}
            {selected?.body ? (
              <MarkdownBody source={selected.body} className="note-reference-body" />
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
