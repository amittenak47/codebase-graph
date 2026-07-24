import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Editor, { DiffEditor } from "@monaco-editor/react";
import { childCounts, findNode } from "../graph/layout";
import { fetchFile, saveFile, saveNotes, saveChats } from "../api";
import {
  languageFromPath,
  notesForPath,
  pathNoteKey,
  selectionNoteKey,
  isImagePath,
  mediaUrl,
} from "../notes";
import AiChatPanel from "./AiChatPanel";
import CrgInsightPanels from "./CrgInsightPanels";
import FileOutline from "./FileOutline";

const RESIZE_DRAG_PX = 6;

export default function Inspector({
  tree,
  rootName,
  selectedPath,
  selectedSegments,
  selectedKind,
  notes,
  onNotesChange,
  chats,
  onChatsChange,
  hidden,
  onHide,
  onUnhide,
  onToggleExpand,
  expanded,
  onFocus,
  collapsed,
  onCollapsedChange,
  width,
  onWidthChange,
  isBookmarked,
  onToggleBookmark,
  onOpenInWorkspace,
  onOpenSettings,
  enableFileOutline = false,
  onSelectPath,
  rootPath = "",
  graphMode = "files",
  structuralOriginFocus = null,
  onShowOnGraph,
  onExitToOrigin,
  onExitToCurrentFile,
  onJumpToFile,
}) {
  const node = selectedSegments ? findNode(tree, selectedSegments) : tree;
  const displayName =
    selectedPath === "" || selectedPath == null
      ? rootName
      : node?.name || selectedPath.split("/").pop();
  const kind = selectedKind || node?.kind || "dir";
  const counts = kind === "dir" && node ? childCounts(node) : null;
  const pathLabel = selectedPath === "" || selectedPath == null ? rootName : selectedPath;
  const isHidden = selectedPath && hidden.has(selectedPath);
  const filePath = kind === "file" ? selectedPath : null;

  const [tab, setTab] = useState(kind === "file" ? "code" : "overview");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [noteStatus, setNoteStatus] = useState("");
  const [fileContent, setFileContent] = useState("");
  const [baselineContent, setBaselineContent] = useState("");
  const [fileStatus, setFileStatus] = useState("");
  const [fileError, setFileError] = useState("");
  const [fileLoading, setFileLoading] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const [selection, setSelection] = useState(null);
  const [selTitle, setSelTitle] = useState("");
  const [selBody, setSelBody] = useState("");
  const [ctxMenu, setCtxMenu] = useState(null);
  const [pendingAiPin, setPendingAiPin] = useState(null);
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const ctxDisposable = useRef(null);
  const didDragEdgeRef = useRef(false);
  const edgeListenersRef = useRef(null);

  const clearEdgeListeners = useCallback(() => {
    const L = edgeListenersRef.current;
    if (!L) return;
    window.removeEventListener("pointermove", L.onMove);
    window.removeEventListener("pointerup", L.onUp);
    window.removeEventListener("pointercancel", L.onUp);
    edgeListenersRef.current = null;
  }, []);

  useEffect(() => () => clearEdgeListeners(), [clearEdgeListeners]);

  const onEdgePointerDown = useCallback(
    (ev) => {
      if (ev.button !== 0 || collapsed) return;
      didDragEdgeRef.current = false;
      clearEdgeListeners();

      const startX = ev.clientX;
      const startW = width ?? 440;
      const pointerId = ev.pointerId;

      const onMove = (e) => {
        if (e.pointerId !== pointerId) return;
        const dx = startX - e.clientX;
        if (Math.abs(dx) < RESIZE_DRAG_PX) return;
        didDragEdgeRef.current = true;
        e.preventDefault();
        const max = Math.max(360, Math.floor(window.innerWidth * 0.62));
        onWidthChange?.(Math.min(max, Math.max(280, startW + dx)));
      };

      const onUp = (e) => {
        if (e.pointerId !== pointerId) return;
        clearEdgeListeners();
      };

      edgeListenersRef.current = { onMove, onUp };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [collapsed, width, onWidthChange, clearEdgeListeners]
  );

  const onEdgeClick = useCallback(() => {
    if (didDragEdgeRef.current) {
      didDragEdgeRef.current = false;
      return;
    }
    onCollapsedChange?.(true);
  }, [onCollapsedChange]);

  const { pathNote, selections } = useMemo(
    () => notesForPath(notes, selectedPath ?? ""),
    [notes, selectedPath]
  );

  const isDirty = filePath != null && fileContent !== baselineContent;

  useEffect(() => {
    setTab(kind === "file" ? (isImagePath(selectedPath) ? "overview" : "code") : "overview");
    setSelection(null);
    setCtxMenu(null);
    setPendingAiPin(null);
    setShowDiff(false);
  }, [selectedPath, kind]);

  useEffect(() => {
    const n = notes[pathNoteKey(selectedPath)] || {};
    setTitle(n.title || "");
    setBody(n.body || "");
    setNoteStatus("");
  }, [selectedPath, notes]);

  useEffect(() => {
    let cancelled = false;
    if (!filePath) {
      setFileContent("");
      setBaselineContent("");
      setFileError("");
      return;
    }
    if (isImagePath(filePath)) {
      setFileContent("");
      setBaselineContent("");
      setFileError("");
      setFileLoading(false);
      setFileStatus("");
      return;
    }
    setFileLoading(true);
    setFileError("");
    fetchFile(filePath)
      .then((text) => {
        if (!cancelled) {
          setFileContent(text);
          setBaselineContent(text);
          setFileStatus("");
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setFileContent("");
          setBaselineContent("");
          setFileError(err.message);
        }
      })
      .finally(() => {
        if (!cancelled) setFileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filePath]);

  useEffect(() => {
    return () => {
      ctxDisposable.current?.dispose?.();
    };
  }, []);

  const theme =
    document.documentElement.getAttribute("data-theme") === "light" ||
    (!document.documentElement.getAttribute("data-theme") &&
      !window.matchMedia("(prefers-color-scheme: dark)").matches)
      ? "vs"
      : "vs-dark";

  async function persistNotes(next) {
    await saveNotes(next);
    onNotesChange(next);
  }

  async function persistChats(next) {
    await saveChats(next);
    onChatsChange(next);
  }

  async function handleSavePathNote() {
    const key = pathNoteKey(selectedPath);
    const next = { ...notes };
    if (!title.trim() && !body.trim()) delete next[key];
    else next[key] = { title: title.trim() || displayName, body };
    try {
      await persistNotes(next);
      setNoteStatus("Saved");
    } catch (err) {
      setNoteStatus(err.message);
    }
  }

  async function handleSaveSelectionNote(fromSelection = selection) {
    if (!filePath || !fromSelection) return;
    const key = selectionNoteKey(filePath, fromSelection.startLine, fromSelection.endLine);
    const next = {
      ...notes,
      [key]: {
        title: selTitle.trim() || `Lines ${fromSelection.startLine}–${fromSelection.endLine}`,
        body: selBody,
        selection: {
          startLine: fromSelection.startLine,
          endLine: fromSelection.endLine,
          text: fromSelection.text,
        },
      },
    };
    try {
      await persistNotes(next);
      setNoteStatus("Selection note saved");
      setSelTitle("");
      setSelBody("");
      setTab("notes");
    } catch (err) {
      setNoteStatus(err.message);
    }
  }

  async function handleDeleteNote(key) {
    const next = { ...notes };
    delete next[key];
    try {
      await persistNotes(next);
      setNoteStatus("Deleted");
    } catch (err) {
      setNoteStatus(err.message);
    }
  }

  async function handleSaveFile() {
    try {
      await saveFile(filePath, fileContent);
      setBaselineContent(fileContent);
      setFileStatus("Saved");
      setFileError("");
    } catch (err) {
      setFileStatus("");
      setFileError(err.message);
    }
  }

  function handleRestoreAll() {
    setFileContent(baselineContent);
    setFileStatus("Restored to last saved");
    setTab("code");
  }

  function revealSelection(sel) {
    const ed = editorRef.current;
    if (!ed) {
      setTab("code");
      return;
    }
    setTab("code");
    const endCol = 1;
    ed.revealLineInCenter(sel.startLine);
    ed.setSelection({
      startLineNumber: sel.startLine,
      startColumn: 1,
      endLineNumber: sel.endLine,
      endColumn: endCol,
    });
    ed.focus();
  }

  function outlineToSelection(entry) {
    return {
      startLine: entry.startLine,
      endLine: entry.endLine,
      text: entry.code || entry.doc || entry.name,
    };
  }

  function pinOutlineToNotes(entries) {
    if (!entries?.length) return;
    const first = entries[0];
    const sel = outlineToSelection(first);
    setSelection(sel);
    setSelTitle(entries.length === 1 ? first.name : `${entries.length} symbols`);
    setSelBody(
      entries
        .map((e) => {
          const head = `${e.kind} ${e.name} (L${e.startLine}–${e.endLine})`;
          return e.doc ? `${head}\n${e.doc}\n\n${e.code}` : `${head}\n${e.code}`;
        })
        .join("\n\n---\n\n")
    );
    setTab("notes");
  }

  function pinOutlineToAi(entries) {
    if (!entries?.length) return;
    const first = entries[0];
    const combined = {
      startLine: first.startLine,
      endLine: entries[entries.length - 1].endLine,
      text: entries
        .map((e) => {
          const head = `// ${e.kind} ${e.name} L${e.startLine}–${e.endLine}`;
          return e.doc ? `${head}\n/* ${e.doc} */\n${e.code}` : `${head}\n${e.code}`;
        })
        .join("\n\n"),
    };
    setPendingAiPin(combined);
    setTab("ai");
  }

  function captureSelectionFromEditor(editor) {
    const model = editor.getModel();
    if (!model) return null;
    const sel = editor.getSelection();
    if (!sel || sel.isEmpty()) return null;
    return {
      startLine: sel.startLineNumber,
      endLine: sel.endLineNumber,
      text: model.getValueInRange(sel),
    };
  }

  function attachEditor(editor, monaco) {
    editorRef.current = editor;
    monacoRef.current = monaco;
    ctxDisposable.current?.dispose?.();

    editor.onDidChangeCursorSelection((e) => {
      const model = editor.getModel();
      if (!model) return;
      const sel = e.selection;
      if (sel.startLineNumber === sel.endLineNumber && sel.startColumn === sel.endColumn) {
        setSelection(null);
        return;
      }
      const text = model.getValueInRange(sel);
      setSelection({
        startLine: sel.startLineNumber,
        endLine: sel.endLineNumber,
        text,
      });
      setSelTitle(`Lines ${sel.startLineNumber}–${sel.endLineNumber}`);
    });

    ctxDisposable.current = editor.addAction({
      id: "codebase-graph-context-pins",
      label: "Pin selection…",
      contextMenuGroupId: "navigation",
      contextMenuOrder: 1.5,
      precondition: "editorHasSelection",
      run: () => {
        const sel = captureSelectionFromEditor(editor);
        if (!sel) return;
        setSelection(sel);
        setSelTitle(`Lines ${sel.startLine}–${sel.endLine}`);
        const dom = editor.getDomNode();
        const rect = dom?.getBoundingClientRect();
        setCtxMenu({
          x: (rect?.left || 0) + 48,
          y: (rect?.top || 0) + 48,
          selection: sel,
        });
      },
    });

    const dom = editor.getDomNode();
    if (dom) {
      dom.addEventListener("contextmenu", (ev) => {
        const sel = captureSelectionFromEditor(editor);
        if (!sel) {
          setCtxMenu(null);
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        setSelection(sel);
        setSelTitle(`Lines ${sel.startLine}–${sel.endLine}`);
        setCtxMenu({ x: ev.clientX, y: ev.clientY, selection: sel });
      });
    }
  }

  function pinSelectionToNotes(sel) {
    setCtxMenu(null);
    setSelection(sel);
    setSelTitle(`Lines ${sel.startLine}–${sel.endLine}`);
    setSelBody(sel.text);
    setTab("notes");
  }

  function pinSelectionToAi(sel) {
    setCtxMenu(null);
    setPendingAiPin(sel);
    setTab("ai");
  }

  if (collapsed) {
    return (
      <aside className="inspector is-collapsed" aria-label="Inspector collapsed">
        <button
          type="button"
          className="inspector-rail"
          onClick={() => onCollapsedChange(false)}
          title="Expand inspector"
        >
          <span className="rail-label">Inspector</span>
          <span className="rail-name">{displayName}</span>
        </button>
      </aside>
    );
  }

  return (
    <aside className="inspector is-ide" aria-label="Inspector">
      <button
        type="button"
        className="inspector-collapse-edge"
        onPointerDown={onEdgePointerDown}
        onClick={onEdgeClick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onCollapsedChange?.(true);
          }
        }}
        title="Drag to resize · click to collapse"
        aria-label="Resize or collapse inspector"
      >
        <span className="collapse-edge-label">Collapse</span>
      </button>
      <div className="inspector-panel">
        <div className="inspector-header ide-header">
          <div className="ide-header-top">
            <p className="inspector-lede detail-path">{pathLabel}</p>
          </div>
          <div className="detail-name-wrap">
            <h3
              className="detail-name"
              tabIndex={0}
              title="Double-click to fill Search paths"
              onDoubleClick={() => {
                if (selectedPath == null) return;
                onJumpToFile?.(selectedPath, displayName, kind);
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
                if (selectedPath == null) return;
                onJumpToFile?.(selectedPath, displayName, kind);
              }}
            >
              {displayName}
            </h3>
            <div className="detail-meta-tip" role="tooltip">
              <div className="detail-meta-grid">
                <span className="detail-meta-key">Type</span>
                <span className="detail-meta-val">{kind}</span>
                {counts && (
                  <>
                    <span className="detail-meta-key">Children</span>
                    <span className="detail-meta-val">{counts.total}</span>
                    <span className="detail-meta-key">Dirs</span>
                    <span className="detail-meta-val">{counts.dirs}</span>
                    <span className="detail-meta-key">Files</span>
                    <span className="detail-meta-val">{counts.files}</span>
                  </>
                )}
                {isDirty && (
                  <>
                    <span className="detail-meta-key">Diff</span>
                    <span className="detail-meta-val is-warn">unsaved</span>
                  </>
                )}
                {pathNote && (
                  <>
                    <span className="detail-meta-key">Note</span>
                    <span className="detail-meta-val">yes</span>
                  </>
                )}
                {selections.length > 0 && (
                  <>
                    <span className="detail-meta-key">Line notes</span>
                    <span className="detail-meta-val">{selections.length}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="inspector-actions">
            <div className="btn-row">
              {kind === "dir" && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      onFocus?.(selectedPath ?? "");
                      onToggleExpand(selectedPath ?? "", true);
                    }}
                  >
                    Focus here
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => onToggleExpand(selectedPath ?? "")}
                  >
                    {expanded.has(selectedPath ?? "") ? "Collapse children" : "Expand children"}
                  </button>
                </>
              )}
              {selectedPath !== "" && selectedPath != null && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => (isHidden ? onUnhide(selectedPath) : onHide(selectedPath))}
                >
                  {isHidden ? "Unhide" : "Hide"}
                </button>
              )}
              <button
                type="button"
                className={`btn${isBookmarked ? " btn-primary" : " btn-secondary"}`}
                onClick={onToggleBookmark}
                title={isBookmarked ? "Remove bookmark" : "Bookmark for quick access"}
              >
                {isBookmarked ? "Bookmarked" : "Bookmark"}
              </button>
              {kind === "file" && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => onOpenInWorkspace?.(selectedPath)}
                >
                  Open in workspace
                </button>
              )}
            </div>
          </div>

          <div className="ide-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "overview"}
              className={`ide-tab${tab === "overview" ? " is-active" : ""}`}
              onClick={() => setTab("overview")}
            >
              Overview
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "code"}
              className={`ide-tab${tab === "code" ? " is-active" : ""}`}
              onClick={() => setTab("code")}
              disabled={kind !== "file"}
            >
              Code{isDirty ? " •" : ""}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "insights" || tab === "impact" || tab === "relations"}
              className={`ide-tab${tab === "insights" || tab === "impact" || tab === "relations" ? " is-active" : ""}`}
              onClick={() => setTab("insights")}
              disabled={kind !== "file"}
              title="Impact blast radius and import relations"
            >
              Insights
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "notes"}
              className={`ide-tab${tab === "notes" ? " is-active" : ""}`}
              onClick={() => setTab("notes")}
            >
              Notes{selections.length || pathNote ? ` (${(pathNote ? 1 : 0) + selections.length})` : ""}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "ai"}
              className={`ide-tab${tab === "ai" ? " is-active" : ""}`}
              onClick={() => setTab("ai")}
            >
              AI
            </button>
          </div>
        </div>

        <div className="inspector-body ide-body">
          {tab === "overview" && (
            <div className="ide-pane">
              {kind === "file" ? (
                <>
                  {pathNote?.body && (
                    <div className="note-card">
                      <h3>{pathNote.title || "Note"}</h3>
                      <p>{pathNote.body}</p>
                    </div>
                  )}
                  {isImagePath(filePath) ? (
                    <div className="media-preview">
                      <img
                        src={mediaUrl(filePath)}
                        alt={displayName || filePath}
                        loading="lazy"
                      />
                      <p className="field-hint">{filePath}</p>
                    </div>
                  ) : enableFileOutline ? (
                    <FileOutline
                      path={filePath}
                      content={fileContent}
                      loading={fileLoading}
                      error={fileError}
                      onRevealInCode={(e) => {
                        setTab("code");
                        setTimeout(() => revealSelection(outlineToSelection(e)), 50);
                      }}
                      onPinToNotes={pinOutlineToNotes}
                      onPinToAi={pinOutlineToAi}
                    />
                  ) : (
                    <p className="muted">
                      Structured Overview parsing is off (Settings). Open the{" "}
                      <button type="button" className="linkish" onClick={() => setTab("code")}>
                        Code
                      </button>{" "}
                      tab to read or edit this file.
                      {onOpenSettings ? (
                        <>
                          {" "}
                          <button type="button" className="linkish" onClick={onOpenSettings}>
                            Open settings
                          </button>
                        </>
                      ) : null}
                    </p>
                  )}
                  {selections.length > 0 && (
                    <>
                      <p className="section-label">Line annotations</p>
                      <ul className="sel-note-list">
                        {selections.map((s) => (
                          <li key={s.key}>
                            <button type="button" className="sel-note-item" onClick={() => revealSelection(s)}>
                              <span className="sel-range">
                                L{s.startLine}–{s.endLine}
                              </span>
                              <span className="sel-title">{s.title || "Note"}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </>
              ) : (
                <>
                  <p className="muted">
                    Focus this directory in the graph, or select a file to open it in the Code tab.
                    {!enableFileOutline
                      ? " Structured Overview parsing is disabled in Settings."
                      : " Structured Overview lists functions and comments for supported files."}
                  </p>
                  {pathNote?.body && (
                    <div className="note-card">
                      <h3>{pathNote.title || "Note"}</h3>
                      <p>{pathNote.body}</p>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {tab === "code" && kind === "file" && (
            <div className="ide-pane ide-code-pane">
              {isImagePath(filePath) ? (
                <div className="media-preview">
                  <p className="muted">Images open in Overview. Preview:</p>
                  <img src={mediaUrl(filePath)} alt={displayName || filePath} loading="lazy" />
                </div>
              ) : (
                <>
              {fileLoading && <p className="muted">Loading…</p>}
              {fileError && <p className="error-msg">{fileError}</p>}
              {!fileLoading && !fileError && (
                <>
                  <div className="code-toolbar">
                    <div className="code-toolbar-left">
                      <span className="code-lang">{languageFromPath(filePath)}</span>
                      {isDirty && <span className="dirty-badge">Unsaved</span>}
                      {showDiff && (
                        <span className="muted code-diff-hint">
                          {isDirty
                            ? "Buffer vs last saved"
                            : "No local changes"}
                        </span>
                      )}
                    </div>
                    <div className="btn-row">
                      <label className="toggle">
                        <input
                          type="checkbox"
                          checked={readOnly}
                          onChange={(e) => setReadOnly(e.target.checked)}
                          disabled={showDiff}
                        />
                        <span>Read only</span>
                      </label>
                      <label className="toggle" title="Compare buffer to last saved version">
                        <input
                          type="checkbox"
                          checked={showDiff}
                          onChange={(e) => setShowDiff(e.target.checked)}
                        />
                        <span>Differences{isDirty ? " •" : ""}</span>
                      </label>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={!isDirty || (readOnly && !showDiff)}
                        onClick={handleRestoreAll}
                        title="Restore buffer to last saved version"
                      >
                        Restore
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={readOnly || showDiff || !isDirty}
                        onClick={handleSaveFile}
                      >
                        Save file
                      </button>
                      {fileStatus && <span className="status-msg">{fileStatus}</span>}
                    </div>
                  </div>
                  {!showDiff && selection && (
                    <div className="selection-bar">
                      <span>
                        Selection L{selection.startLine}–{selection.endLine}
                      </span>
                      <div className="btn-row">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => pinSelectionToNotes(selection)}
                        >
                          Pin to notes
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => pinSelectionToAi(selection)}
                        >
                          Pin to AI
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="monaco-wrap">
                    {showDiff ? (
                      <DiffEditor
                        height="100%"
                        language={languageFromPath(filePath)}
                        theme={theme}
                        original={baselineContent}
                        modified={fileContent}
                        options={{
                          readOnly: true,
                          renderSideBySide: true,
                          fontSize: 13,
                          fontFamily: "IBM Plex Mono, ui-monospace, monospace",
                          automaticLayout: true,
                          minimap: { enabled: false },
                          scrollBeyondLastLine: false,
                        }}
                      />
                    ) : (
                      <Editor
                        height="100%"
                        language={languageFromPath(filePath)}
                        theme={theme}
                        value={fileContent}
                        onChange={(v) => {
                          if (readOnly) return;
                          setFileContent(v ?? "");
                          setFileStatus("");
                        }}
                        onMount={attachEditor}
                        options={{
                          readOnly,
                          fontSize: 13,
                          fontFamily: "IBM Plex Mono, ui-monospace, monospace",
                          minimap: { enabled: true, scale: 0.75 },
                          scrollBeyondLastLine: false,
                          wordWrap: "on",
                          automaticLayout: true,
                          padding: { top: 8 },
                          renderLineHighlight: "line",
                          smoothScrolling: true,
                          contextmenu: true,
                        }}
                      />
                    )}
                  </div>
                </>
              )}
                </>
              )}
            </div>
          )}

          {(tab === "insights" || tab === "impact" || tab === "relations") && kind === "file" && (
            <div className="ide-pane">
              <CrgInsightPanels
                path={filePath}
                active
                onOpenPath={(p) => onSelectPath?.(p)}
                rootPath={rootPath}
                rootName={rootName}
                graphMode={graphMode}
                structuralOriginFocus={structuralOriginFocus}
                onShowOnGraph={onShowOnGraph}
                onExitToOrigin={onExitToOrigin}
                onExitToCurrentFile={onExitToCurrentFile}
              />
            </div>
          )}

          {tab === "notes" && (
            <div className="ide-pane">
              <p className="section-label">Path note</p>
              <label className="field">
                <span>Title</span>
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Short title" />
              </label>
              <label className="field">
                <span>Body</span>
                <textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={4}
                  placeholder="Explanation for this path…"
                />
              </label>
              <div className="btn-row">
                <button type="button" className="btn btn-primary" onClick={handleSavePathNote}>
                  Save path note
                </button>
                {noteStatus && <span className="status-msg">{noteStatus}</span>}
              </div>

              {kind === "file" && (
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

                  {selections.length > 0 && (
                    <>
                      <p className="section-label">Saved line notes</p>
                      <ul className="sel-note-list">
                        {selections.map((s) => (
                          <li key={s.key}>
                            <div className="sel-note-row">
                              <button type="button" className="sel-note-item" onClick={() => revealSelection(s)}>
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
                            {s.body && <p className="sel-body">{s.body}</p>}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {tab === "ai" && (
            <div className="ide-pane ide-ai-pane">
              <AiChatPanel
                path={filePath || selectedPath || ""}
                fileContent={kind === "file" ? fileContent : ""}
                chats={chats}
                onChatsChange={persistChats}
                pendingPin={pendingAiPin}
                onPendingPinConsumed={() => setPendingAiPin(null)}
                onOpenSettings={onOpenSettings}
              />
            </div>
          )}
        </div>
      </div>

      {ctxMenu && (
        <div
          className="ctx-menu-backdrop"
          onClick={() => setCtxMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setCtxMenu(null);
          }}
        >
          <ul
            className="ctx-menu"
            style={{ left: ctxMenu.x, top: ctxMenu.y }}
            role="menu"
            onClick={(e) => e.stopPropagation()}
          >
            <li>
              <button type="button" role="menuitem" onClick={() => pinSelectionToNotes(ctxMenu.selection)}>
                Pin to notes
              </button>
            </li>
            <li>
              <button type="button" role="menuitem" onClick={() => pinSelectionToAi(ctxMenu.selection)}>
                Pin selection to AI chat
              </button>
            </li>
          </ul>
        </div>
      )}
    </aside>
  );
}
