import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deleteNoteRevision, fetchNoteHistory, restoreNoteRevision, saveNotes } from "../api";
import { formatGitBadge, isOtherBranchGit, matchesCurrentGit } from "../gitFormat";
import {
  defaultNotePlaceholders,
  noteScopeDescription,
  notesForPath,
  pathNoteKey,
  selectionNoteKey,
} from "../notes";
import { buildFlatIndex } from "../graph/layout";
import MarkdownBody from "./MarkdownBody";
import SettingsTip from "./SettingsTip";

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
 * Bodies are Markdown (GFM); edit as text, preview renders as Markdown.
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
  gitRef = null,
  tree = null,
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
  const [showPreview, setShowPreview] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState(null);
  const [pendingDeletePath, setPendingDeletePath] = useState(false);
  const [gitScope, setGitScope] = useState("current"); // current | all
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
  const hasCurrentNote = Boolean(pathNote) || Boolean(title.trim() || body.trim());
  const noteMeta = pathNote?.meta || notes[key]?.meta || {};
  const isDocNote =
    noteMeta.source === "llm-document" || noteMeta.kind === "documentation";
  const isLocked = Boolean(noteMeta.locked);
  const gitBadge = formatGitBadge(pathNote?.git || notes[key]?.git);
  const noteOnOtherBranch = isOtherBranchGit(pathNote?.git || notes[key]?.git, gitRef);

  const orphanNotes = useMemo(() => {
    if (!notes || typeof notes !== "object") return [];
    // Without a graph tree we cannot tell orphans from live paths — avoid listing everything.
    if (!tree) return [];
    // data.json tree nodes only have name/kind — reconstruct repo-relative paths
    // the same way the graph does (buildFlatIndex), not node.path (which is absent).
    const pathsInTree = new Set();
    for (const entry of buildFlatIndex(tree)) {
      if (entry.path) pathsInTree.add(entry.path);
    }
    const items = [];
    for (const [k, note] of Object.entries(notes)) {
      if (!note || typeof note !== "object") continue;
      if (k.startsWith("gh:") || k.startsWith("sel:")) continue;
      if (pathsInTree.has(k) || k === "") continue;
      items.push({ key: k, note, gitBadge: formatGitBadge(note.git) });
    }
    items.sort((a, b) => String(a.key).localeCompare(String(b.key)));
    return items;
  }, [notes, tree]);

  const visibleOrphans = useMemo(() => {
    const filtered = orphanNotes.filter((item) => {
      if (gitScope === "all") return true;
      // "Current + unscoped": keep current-branch stamps and unscoped notes.
      return matchesCurrentGit(item.note?.git, gitRef);
    });
    return filtered;
  }, [orphanNotes, gitScope, gitRef]);

  const orphanPreview = useMemo(() => visibleOrphans.slice(0, 40), [visibleOrphans]);

  const otherBranchNotes = useMemo(() => {
    if (!notes || typeof notes !== "object" || !gitRef) return [];
    const items = [];
    for (const [k, note] of Object.entries(notes)) {
      if (!note || typeof note !== "object") continue;
      if (k.startsWith("gh:") || k.startsWith("sel:")) continue;
      if (!isOtherBranchGit(note.git, gitRef)) continue;
      items.push({ key: k, note, gitBadge: formatGitBadge(note.git) });
    }
    return items.slice(0, 40);
  }, [notes, gitRef]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const rows = await fetchNoteHistory(key, 40);
      setHistory(Array.isArray(rows) ? rows : []);
    } catch (err) {
      setHistory([]);
      setHistoryError(err.message || String(err));
    } finally {
      setHistoryLoading(false);
    }
  }, [key]);

  useEffect(() => {
    dirtyRef.current = false;
    const n = notes[key] || {};
    setTitle(n.title || "");
    setBody(n.body || "");
    setNoteStatus("");
    setExpandedId(null);
    setShowPreview(false);
    setPendingDeleteId(null);
    setPendingDeletePath(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only reset on path key change
  }, [key]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    if (dirtyRef.current) return;
    const n = notes[key] || {};
    setTitle(n.title || "");
    setBody(n.body || "");
  }, [notes, key]);

  async function persistNotes(next) {
    const res = await saveNotes(next, notes);
    onNotesChange?.(res.notes || next);
  }

  async function handleToggleLock() {
    const prev = notes[key];
    if (!prev) return;
    const nextMeta = { ...(prev.meta || {}), locked: !isLocked };
    if (isDocNote) nextMeta.kind = nextMeta.kind || "documentation";
    const next = {
      ...notes,
      [key]: { ...prev, meta: nextMeta },
    };
    setSaving(true);
    setNoteStatus(isLocked ? "Unlocking…" : "Locking…");
    try {
      await persistNotes(next);
      dirtyRef.current = false;
      setNoteStatus(isLocked ? "Unlocked — you can edit" : "Locked — read-only until unlock");
    } catch (err) {
      setNoteStatus(err.message || String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleSavePathNote() {
    if (isLocked) {
      setNoteStatus("Unlock the note before editing");
      return;
    }
    const next = { ...notes };
    if (!title.trim() && !body.trim()) delete next[key];
    else {
      const prev = notes[key] || {};
      next[key] = {
        ...prev,
        title: title.trim() || displayName || path || "Note",
        body,
      };
    }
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

  async function handleDeletePathNote() {
    if (!hasCurrentNote || isLocked) return;
    if (!pendingDeletePath) {
      setPendingDeletePath(true);
      setNoteStatus("Confirm delete — current note (history keeps a copy)");
      return;
    }
    setPendingDeletePath(false);
    const next = { ...notes };
    delete next[key];
    setSaving(true);
    setNoteStatus("Deleting…");
    try {
      await persistNotes(next);
      dirtyRef.current = false;
      setTitle("");
      setBody("");
      setNoteStatus("Deleted — previous version kept in history");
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
      setSelTitle("");
      setSelBody("");
      await loadHistory();
    } catch (err) {
      setNoteStatus(err.message || String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleRestore(revId) {
    if (isLocked) {
      setNoteStatus("Unlock the note before restoring history");
      return;
    }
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

  async function handleDuplicate(rev) {
    if (isLocked) {
      setNoteStatus("Unlock the note before duplicating into the editor");
      return;
    }
    const note = rev?.note || {};
    const baseTitle = (note.title || rev.title || "").trim();
    const nextTitle = baseTitle.endsWith(" (copy)")
      ? baseTitle
      : `${baseTitle || placeholders.title} (copy)`;
    const nextBody = note.body || rev.body || "";
    dirtyRef.current = true;
    setTitle(nextTitle);
    setBody(nextBody);
    setExpandedId(rev.id);
    setShowPreview(false);
    setSaving(true);
    setNoteStatus("Duplicating…");
    try {
      const next = {
        ...notes,
        [key]: { title: nextTitle || "Note", body: nextBody },
      };
      await persistNotes(next);
      dirtyRef.current = false;
      setNoteStatus("Duplicated and saved — new history entry");
      await loadHistory();
    } catch (err) {
      setNoteStatus(err.message || String(err));
    } finally {
      setSaving(false);
    }
  }

  function loadIntoEditor(rev) {
    if (isLocked) {
      setNoteStatus("Unlock the note before loading history into the editor");
      return;
    }
    const note = rev?.note || {};
    const baseTitle = (note.title || rev.title || "").trim();
    dirtyRef.current = true;
    setTitle(baseTitle);
    setBody(note.body || rev.body || "");
    setExpandedId(rev.id);
    setShowPreview(false);
    setNoteStatus("Loaded into editor — Save to keep as current");
  }

  async function handleRemoveRevision(revId) {
    const id = Number(revId);
    if (!Number.isFinite(id)) {
      setNoteStatus("Invalid revision id");
      return;
    }
    setPendingDeleteId(null);
    setSaving(true);
    setNoteStatus("Removing…");
    setHistory((prev) => prev.filter((r) => Number(r.id) !== id));
    if (expandedId === revId || Number(expandedId) === id) setExpandedId(null);
    try {
      await deleteNoteRevision(id);
      setNoteStatus("Revision removed from history");
      await loadHistory();
    } catch (err) {
      setNoteStatus(err.message || String(err));
      await loadHistory();
    } finally {
      setSaving(false);
    }
  }

  const pathNoteTip =
    `${scopeDescription}\n\n` +
    "One note per path — there is no separate New note button. " +
    "On an empty path, fill Title/Body and Create. " +
    "Locked documentation notes: Unlock to edit, or Delete then create again. " +
    "Body supports Markdown.";

  return (
    <div className="notes-panel">
      <p className="section-label">
        <SettingsTip text={pathNoteTip}>Path note</SettingsTip>
      </p>
      {(isDocNote || isLocked) ? (
        <p
          className={`notes-source-badge${isLocked ? " is-locked" : ""}`}
          title={noteMeta.model || ""}
        >
          {isDocNote ? "Documentation" : "Note"}
          {isLocked ? " · Locked" : ""}
          {noteMeta.guardian === "pass" ? " · Guardian pass" : ""}
          {noteMeta.updated ? " · Updated" : ""}
        </p>
      ) : null}
      {gitBadge ? (
        <p
          className={`notes-git-badge${noteOnOtherBranch ? " is-other-branch" : ""}`}
          title="Git ref when this note was last saved"
        >
          {gitBadge}
          {noteOnOtherBranch ? " · other branch" : ""}
        </p>
      ) : null}
      {(orphanNotes.length > 0 || otherBranchNotes.length > 0) ? (
        <div className="notes-git-scope">
          <label className="field notes-git-scope-filter">
            <span className="sr-only">Notes git scope</span>
            <select
              className="cg-select"
              value={gitScope}
              onChange={(e) => setGitScope(e.target.value)}
              aria-label="Notes git scope"
              title="Filters by the git stamp on each note (when it was saved). Bulk document notes are often unscoped, so they appear under both options. Orphans mean the path is missing from data.json — not necessarily from git."
            >
              <option value="current">Current branch + unscoped</option>
              <option value="all">All branches</option>
            </select>
          </label>
          {gitScope === "all" && otherBranchNotes.length > 0 ? (
            <div className="notes-orphan-block">
              <p className="section-label">Other branch notes</p>
              <ul className="notes-orphan-list">
                {otherBranchNotes.map((item) => (
                  <li key={item.key}>
                    <span className="notes-orphan-path">{item.key || "(root)"}</span>
                    {item.gitBadge ? <span className="notes-git-badge is-inline">{item.gitBadge}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {visibleOrphans.length > 0 ? (
            <div className="notes-orphan-block">
              <p className="section-label">
                Orphan notes — not in current graph
                {visibleOrphans.length > orphanPreview.length
                  ? ` (showing ${orphanPreview.length} of ${visibleOrphans.length})`
                  : ` (${visibleOrphans.length})`}
              </p>
              <p className="muted notes-orphan-hint">
                Path notes whose file is missing from <code>data.json</code>. The branch
                filter only applies when a note has a git stamp — LLM document notes are
                usually unscoped.
              </p>
              <ul className="notes-orphan-list">
                {orphanPreview.map((item) => (
                  <li key={item.key}>
                    <span className="notes-orphan-path">{item.key}</span>
                    {item.gitBadge ? <span className="notes-git-badge is-inline">{item.gitBadge}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
      <label className="field">
        <span>Title</span>
        <input
          value={title}
          onChange={(e) => {
            if (isLocked) return;
            dirtyRef.current = true;
            setTitle(e.target.value);
            setNoteStatus("");
          }}
          placeholder={placeholders.title}
          readOnly={isLocked}
          disabled={isLocked}
        />
      </label>
      <div className="notes-body-tools">
        <span className="muted">Body</span>
        {!isLocked ? (
          <button
            type="button"
            className={`btn btn-ghost btn-sm${showPreview ? " is-active" : ""}`}
            onClick={() => setShowPreview((v) => !v)}
          >
            {showPreview ? "Edit" : "Preview"}
          </button>
        ) : (
          <span className="muted" style={{ fontSize: 11 }}>
            Locked · preview only
          </span>
        )}
      </div>
      {showPreview || isLocked ? (
        <MarkdownBody source={body} className="notes-md-preview" />
      ) : (
        <label className="field">
          <span className="sr-only">Body</span>
          <textarea
            value={body}
            onChange={(e) => {
              dirtyRef.current = true;
              setBody(e.target.value);
              setNoteStatus("");
            }}
            rows={14}
            placeholder={placeholders.body}
            className="notes-body-textarea"
          />
        </label>
      )}
      <div className="btn-row">
        {!isLocked ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleSavePathNote}
            disabled={saving}
          >
            {saving ? "Saving…" : pathNote ? "Save path note" : "Create path note"}
          </button>
        ) : null}
        {hasCurrentNote ? (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleToggleLock}
            disabled={saving}
            title={
              isLocked
                ? "Allow editing this documentation note"
                : "Lock so Document/Update jobs and edits cannot overwrite"
            }
          >
            {isLocked ? "Unlock" : "Lock"}
          </button>
        ) : null}
        <button
          type="button"
          className={`btn btn-secondary${pendingDeletePath ? " is-confirm-delete" : ""}`}
          onClick={handleDeletePathNote}
          disabled={saving || !hasCurrentNote || isLocked}
          title={
            isLocked
              ? "Unlock before deleting"
              : pendingDeletePath
                ? "Click again to confirm delete"
                : "Delete current path note (keeps history)"
          }
        >
          {pendingDeletePath ? "Confirm delete" : "Delete"}
        </button>
        {pendingDeletePath ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setPendingDeletePath(false);
              setNoteStatus("");
            }}
            disabled={saving}
          >
            Cancel
          </button>
        ) : null}
        {noteStatus ? (
          <span className={`status-msg${/fail|error|invalid|404|not found/i.test(noteStatus) ? " is-error" : ""}`}>
            {noteStatus}
          </span>
        ) : null}
      </div>

      <div className="notes-history">
        <div className="notes-history-head">
          <p className="section-label">
            <SettingsTip text="Every save appends a revision to notes.db. Restore, duplicate, or remove past versions here.">
              History
            </SettingsTip>
          </p>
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
                <li
                  key={rev.id}
                  className={`notes-history-item${open ? " is-open" : ""}${
                    pendingDeleteId === rev.id ? " is-pending-delete" : ""
                  }`}
                >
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
                      {pendingDeleteId === rev.id ? (
                        <>
                          <button
                            type="button"
                            className="notes-history-action-btn is-confirm"
                            title="Confirm remove"
                            aria-label="Confirm remove from history"
                            disabled={saving}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              handleRemoveRevision(rev.id);
                            }}
                          >
                            ✓
                          </button>
                          <button
                            type="button"
                            className="notes-history-action-btn"
                            title="Cancel"
                            aria-label="Cancel remove"
                            disabled={saving}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setPendingDeleteId(null);
                            }}
                          >
                            ✕
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="notes-history-action-btn"
                            title="Duplicate and save as current"
                            aria-label="Duplicate and save as current"
                            disabled={saving}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setPendingDeleteId(null);
                              handleDuplicate(rev);
                            }}
                          >
                            ⧉
                          </button>
                          <button
                            type="button"
                            className="notes-history-action-btn is-danger"
                            title="Remove from history"
                            aria-label="Remove from history"
                            disabled={saving}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setPendingDeletePath(false);
                              setPendingDeleteId(rev.id);
                            }}
                          >
                            ×
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {open ? (
                    <div className="notes-history-detail">
                      <MarkdownBody source={rev.body || ""} className="notes-history-md" />
                      <div className="btn-row">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => loadIntoEditor(rev)}
                          disabled={saving || isLocked}
                          title={isLocked ? "Unlock before loading into editor" : undefined}
                        >
                          Load into editor
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => handleDuplicate(rev)}
                          disabled={saving || isLocked}
                          title={isLocked ? "Unlock before duplicating" : undefined}
                        >
                          Duplicate
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => handleRestore(rev.id)}
                          disabled={saving || isLocked}
                          title={isLocked ? "Unlock before restoring" : undefined}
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
          <p className="section-label">
            <SettingsTip text="Annotate a highlighted range in this file. Select text in Code or right-click → Pin to notes.">
              Selection note
            </SettingsTip>
          </p>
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
                <span>Body (Markdown)</span>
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
            <p className="muted">No selection pinned.</p>
          )}

          {selections.length > 0 ? (
            <>
              <p className="section-label">
                <SettingsTip text="Click a saved line note to jump back to that range in Code.">
                  Saved line notes
                </SettingsTip>
              </p>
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
                    {s.body ? <MarkdownBody source={s.body} className="sel-body-md" /> : null}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
