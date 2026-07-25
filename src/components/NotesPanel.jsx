import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deleteNoteRevision, fetchNoteHistory, restoreNoteRevision, saveNotes } from "../api";
import {
  defaultNotePlaceholders,
  noteScopeDescription,
  notesForPath,
  pathNoteKey,
  selectionNoteKey,
} from "../notes";

function formatTs(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function previewBody(text, max = 120) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (!s) return "(empty)";
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/**
 * Path + selection notes editor. Shared by Inspector Notes tab and workspace Assistant pane.
 * Current note stays in notes.json; each save appends a revision to notes.db.
 */
export default function NotesPanel({
  path = "",
  kind = "dir",
  displayName = "",
  rootName = "Repository",
  notes = {},
  onNotesChange,
  selection = null,
  onRevealSelection,
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [selTitle, setSelTitle] = useState("");
  const [selBody, setSelBody] = useState("");
  const [noteStatus, setNoteStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [expandedId, setExpandedId] = useState(null);
  const dirtyRef = useRef(false);
  const key = pathNoteKey(path);

  const { pathNote, selections } = useMemo(() => notesForPath(notes, path), [notes, path]);
  const placeholders = useMemo(
    () => defaultNotePlaceholders(path, kind, displayName, rootName),
    [path, kind, displayName, rootName]
  );
  const scopeDescription = useMemo(
    () => noteScopeDescription(path, kind, displayName, rootName),
    [path, kind, displayName, rootName]
  );
  const filePath = kind === "file" ? path : null;

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const rows = await fetchNoteHistory(key, 40);
      setHistory(rows);
    } catch (err) {
      setHistory([]);
      setHistoryError(err.message || String(err));
    } finally {
      setHistoryLoading(false);
    }
  }, [key]);

  // Load fields when navigating to a different path (not on every notes write — that
  // was wiping the "Saved" status and racing local edits).
  useEffect(() => {
    dirtyRef.current = false;
    const n = notes[key] || {};
    setTitle(n.title || "");
    setBody(n.body || "");
    setNoteStatus("");
    setExpandedId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only reset on path key change
  }, [key]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  // If notes for this path change externally while the field isn't dirty, sync in.
  useEffect(() => {
    if (dirtyRef.current) return;
    const n = notes[key] || {};
    setTitle(n.title || "");
    setBody(n.body || "");
  }, [notes, key]);

  async function persistNotes(next) {
    await saveNotes(next);
    onNotesChange?.(next);
  }

  async function handleSavePathNote() {
    const next = { ...notes };
    if (!title.trim() && !body.trim()) delete next[key];
    else next[key] = { title: title.trim() || displayName || path || "Note", body };
    setSaving(true);
    setNoteStatus("Saving…");
    try {
      await persistNotes(next);
      dirtyRef.current = false;
      setNoteStatus("Saved — added to history");
      await loadHistory();
    } catch (err) {
      setNoteStatus(err.message || String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveSelectionNote(fromSelection = selection) {
    if (!filePath || !fromSelection) return;
    const selKey = selectionNoteKey(filePath, fromSelection.startLine, fromSelection.endLine);
    const next = {
      ...notes,
      [selKey]: {
        title: selTitle.trim() || `Lines ${fromSelection.startLine}–${fromSelection.endLine}`,
        body: selBody,
        selection: {
          startLine: fromSelection.startLine,
          endLine: fromSelection.endLine,
          text: fromSelection.text,
        },
      },
    };
    setSaving(true);
    setNoteStatus("Saving…");
    try {
      await persistNotes(next);
      setNoteStatus("Selection note saved — revision kept");
      setSelTitle("");
      setSelBody("");
      await loadHistory();
    } catch (err) {
      setNoteStatus(err.message || String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteNote(delKey) {
    const next = { ...notes };
    delete next[delKey];
    setSaving(true);
    try {
      await persistNotes(next);
      setNoteStatus("Deleted — previous version kept in history");
      await loadHistory();
    } catch (err) {
      setNoteStatus(err.message || String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleRestore(revId) {
    setSaving(true);
    setNoteStatus("Restoring…");
    try {
      const payload = await restoreNoteRevision(revId);
      if (payload.notes) onNotesChange?.(payload.notes);
      dirtyRef.current = false;
      const n = payload.notes?.[key] || {};
      setTitle(n.title || "");
      setBody(n.body || "");
      setNoteStatus("Restored from history");
      await loadHistory();
    } catch (err) {
      setNoteStatus(err.message || String(err));
    } finally {
      setSaving(false);
    }
  }

  function loadIntoEditor(rev, { duplicate = false } = {}) {
    const note = rev?.note || {};
    const baseTitle = (note.title || rev.title || "").trim();
    dirtyRef.current = true;
    setTitle(
      duplicate
        ? baseTitle.endsWith(" (copy)")
          ? baseTitle
          : `${baseTitle || placeholders.title} (copy)`
        : baseTitle
    );
    setBody(note.body || rev.body || "");
    setExpandedId(rev.id);
    setNoteStatus(
      duplicate
        ? "Duplicated into editor — Save to keep as a new version"
        : "Loaded into editor — Save to keep as current"
    );
  }

  async function handleRemoveRevision(revId) {
    if (!window.confirm("Remove this revision from history? The current note is unchanged.")) return;
    setSaving(true);
    setNoteStatus("Removing…");
    try {
      await deleteNoteRevision(revId);
      if (expandedId === revId) setExpandedId(null);
      setNoteStatus("Revision removed from history");
      await loadHistory();
    } catch (err) {
      setNoteStatus(err.message || String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="notes-panel">
      <p className="section-label">Path note</p>
      <p className="notes-panel-lede muted">{scopeDescription}</p>
      <label className="field">
        <span>Title</span>
        <input
          value={title}
          onChange={(e) => {
            dirtyRef.current = true;
            setTitle(e.target.value);
            setNoteStatus("");
          }}
          placeholder={placeholders.title}
        />
      </label>
      <label className="field">
        <span>Body</span>
        <textarea
          value={body}
          onChange={(e) => {
            dirtyRef.current = true;
            setBody(e.target.value);
            setNoteStatus("");
          }}
          rows={6}
          placeholder={placeholders.body}
        />
      </label>
      <div className="btn-row">
        <button
          type="button"
          className="btn btn-primary"
          onClick={handleSavePathNote}
          disabled={saving}
        >
          {saving ? "Saving…" : "Save path note"}
        </button>
        {noteStatus ? (
          <span className={`status-msg${/fail|error|invalid/i.test(noteStatus) ? " is-error" : ""}`}>
            {noteStatus}
          </span>
        ) : null}
      </div>

      <div className="notes-history">
        <div className="notes-history-head">
          <p className="section-label">History</p>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={loadHistory}
            disabled={historyLoading}
          >
            {historyLoading ? "Loading…" : "Refresh"}
          </button>
        </div>
        {historyError ? <p className="muted is-error">{historyError}</p> : null}
        {!historyLoading && !history.length && !historyError ? (
          <p className="muted">No revisions yet — save a note to start the history.</p>
        ) : null}
        {history.length ? (
          <ul className="notes-history-list">
            {history.map((rev) => {
              const open = expandedId === rev.id;
              return (
                <li key={rev.id} className={`notes-history-item${open ? " is-open" : ""}`}>
                  <div className="notes-history-row">
                    <button
                      type="button"
                      className="notes-history-toggle"
                      onClick={() => setExpandedId(open ? null : rev.id)}
                    >
                      <span className="notes-history-meta">
                        <span className="notes-history-ts">{formatTs(rev.ts)}</span>
                        <span className={`notes-history-action is-${rev.action}`}>
                          {rev.action === "delete" ? "deleted" : "saved"}
                        </span>
                      </span>
                      <span className="notes-history-title">{rev.title || "(untitled)"}</span>
                      <span className="notes-history-preview">{previewBody(rev.body)}</span>
                    </button>
                    <div className="notes-history-item-actions">
                      <button
                        type="button"
                        className="notes-history-action-btn"
                        title="Duplicate into editor"
                        aria-label="Duplicate into editor"
                        disabled={saving}
                        onClick={() => loadIntoEditor(rev, { duplicate: true })}
                      >
                        ⧉
                      </button>
                      <button
                        type="button"
                        className="notes-history-action-btn is-danger"
                        title="Remove from history"
                        aria-label="Remove from history"
                        disabled={saving}
                        onClick={() => handleRemoveRevision(rev.id)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  {open ? (
                    <div className="notes-history-detail">
                      <pre className="notes-history-body">{rev.body || "(empty)"}</pre>
                      <div className="btn-row">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => loadIntoEditor(rev)}
                          disabled={saving}
                        >
                          Load into editor
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => handleRestore(rev.id)}
                          disabled={saving}
                        >
                          Restore as current
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>

      {kind === "file" ? (
        <>
          <p className="section-label">Selection note</p>
          {selection ? (
            <>
              <p className="muted">
                L{selection.startLine}–{selection.endLine}
                {selection.text
                  ? ` · “${selection.text.slice(0, 80)}${selection.text.length > 80 ? "…" : ""}”`
                  : ""}
              </p>
              <label className="field">
                <span>Title</span>
                <input value={selTitle} onChange={(e) => setSelTitle(e.target.value)} />
              </label>
              <label className="field">
                <span>Body</span>
                <textarea value={selBody} onChange={(e) => setSelBody(e.target.value)} rows={3} />
              </label>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => handleSaveSelectionNote()}
                >
                  Save selection note
                </button>
              </div>
            </>
          ) : (
            <p className="muted">Select text in the Code tab (or right-click → Pin to notes).</p>
          )}

          {selections.length > 0 ? (
            <>
              <p className="section-label">Saved line notes</p>
              <ul className="sel-note-list">
                {selections.map((s) => (
                  <li key={s.key}>
                    <div className="sel-note-row">
                      <button
                        type="button"
                        className="sel-note-item"
                        onClick={() => onRevealSelection?.(s)}
                      >
                        <span className="sel-range">
                          L{s.startLine}–{s.endLine}
                        </span>
                        <span className="sel-title">{s.title || "Note"}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleDeleteNote(s.key)}
                      >
                        Delete
                      </button>
                    </div>
                    {s.body ? <p className="sel-body">{s.body}</p> : null}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : null}

      {pathNote?.body && !title && !body ? (
        <div className="note-card" style={{ marginTop: 12 }}>
          <h3>{pathNote.title || "Note"}</h3>
          <p>{pathNote.body}</p>
        </div>
      ) : null}
    </div>
  );
}
