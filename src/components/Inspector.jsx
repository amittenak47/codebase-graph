import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Editor, { DiffEditor } from "@monaco-editor/react";
import { childCounts, findNode } from "../graph/layout";
import { fetchFile, saveFile, saveNotes, fetchFileLog, fetchFileAtCommit } from "../api";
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
import CrgSymbolOverview from "./CrgSymbolOverview";
import FileOutline from "./FileOutline";
import GitHubKnowledgePanel from "./GitHubKnowledgePanel";
import OverviewDashboard from "./OverviewDashboard";
import NotesPanel from "./NotesPanel";

const RESIZE_DRAG_PX = 4;
const INSPECTOR_MIN_W = 320;
const INSPECTOR_MAX_W = 1600;

function clampInspectorWidth(w) {
  const max = Math.min(INSPECTOR_MAX_W, Math.max(420, Math.floor(window.innerWidth * 0.8)));
  return Math.min(max, Math.max(INSPECTOR_MIN_W, Math.round(w)));
}

function IconFocus() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="2.2" fill="currentColor" />
      <circle cx="8" cy="8" r="5.2" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconExpandChildren() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 6h9M8 3.5v5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M4 10.5h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function IconCollapseChildren() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 6h9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M4 10.5h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function IconBookmark({ filled = false }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4.5 3.5h7a1 1 0 0 1 1 1v8.2l-3.5-2.2-3.5 2.2V4.5a1 1 0 0 1 1-1z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconEye() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 8s2.2-3.5 5.5-3.5S13.5 8 13.5 8s-2.2 3.5-5.5 3.5S2.5 8 2.5 8z"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <circle cx="8" cy="8" r="1.6" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

function IconHide() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 8s2.2-3.5 5.5-3.5S13.5 8 13.5 8s-2.2 3.5-5.5 3.5S2.5 8 2.5 8z"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <circle cx="8" cy="8" r="1.6" stroke="currentColor" strokeWidth="1.35" />
      <path d="M4 12 12 4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

function IconOpenWorkspace() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.5" y="4" width="11" height="8.5" rx="1.2" stroke="currentColor" strokeWidth="1.35" />
      <path d="M5.5 4V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1" stroke="currentColor" strokeWidth="1.35" />
      <path d="M6.5 8.5h3M8 7v3" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

function IconCopy() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="5.5" y="5.5" width="7" height="8" rx="1.2" stroke="currentColor" strokeWidth="1.35" />
      <path
        d="M3.5 10.5V3.7A1.2 1.2 0 0 1 4.7 2.5h5.8"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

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
  onRefreshChats,
  gitRef = null,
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
  focusPath = "",
  openFilePaths = [],
  graphMode = "files",
  structuralOriginFocus = null,
  onShowOnGraph,
  onExitToOrigin,
  onExitToCurrentFile,
  onJumpToFile,
  onOpenSymbolPath,
  onShowTraceOnGraph,
  pendingFocusSymbol = null,
  onPendingFocusSymbolConsumed,
}) {
  const node = selectedSegments ? findNode(tree, selectedSegments) : tree;
  const displayName =
    selectedPath === "" || selectedPath == null
      ? rootName
      : node?.name || selectedPath.split("/").pop();
  const kind = selectedKind || node?.kind || "dir";
  const counts = kind === "dir" && node ? childCounts(node) : null;
  const pathParent = useMemo(() => {
    if (!selectedPath || selectedPath === "") return "";
    const slash = selectedPath.lastIndexOf("/");
    if (slash < 0) return "";
    return `${selectedPath.slice(0, slash + 1)}`;
  }, [selectedPath]);
  const isHidden = selectedPath && hidden.has(selectedPath);
  const isDirExpanded = expanded.has(selectedPath ?? "");
  const filePath = kind === "file" ? selectedPath : null;

  const [tab, setTab] = useState("overview");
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
  const [historyCommits, setHistoryCommits] = useState([]);
  const [historyCommit, setHistoryCommit] = useState("");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyView, setHistoryView] = useState(false);
  const [selection, setSelection] = useState(null);
  const [selTitle, setSelTitle] = useState("");
  const [selBody, setSelBody] = useState("");
  const [ctxMenu, setCtxMenu] = useState(null);
  const [pendingAiPin, setPendingAiPin] = useState(null);
  const [pendingAsk, setPendingAsk] = useState(null);
  const [pathCopied, setPathCopied] = useState(false);
  const pathCopyTimerRef = useRef(null);
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const ctxDisposable = useRef(null);
  const selectionRef = useRef(null);
  const selectionBarRef = useRef(null);
  const didDragEdgeRef = useRef(false);
  const edgeListenersRef = useRef(null);
  const inspectorRef = useRef(null);
  const dragWidthRef = useRef(null);
  const [isResizing, setIsResizing] = useState(false);
  /** When true, fileContent changed from the editor itself — skip setValue. */
  const skipEditorSyncRef = useRef(false);

  const endInspectorResize = useCallback(() => {
    setIsResizing(false);
    document.documentElement.classList.remove("is-inspector-resizing");
    inspectorRef.current?.style.removeProperty("--ai-msgs-frozen-w");
  }, []);

  const clearEdgeListeners = useCallback(() => {
    const L = edgeListenersRef.current;
    if (!L) return;
    window.removeEventListener("pointermove", L.onMove);
    window.removeEventListener("pointerup", L.onUp);
    window.removeEventListener("pointercancel", L.onUp);
    edgeListenersRef.current = null;
    if (dragWidthRef.current != null) {
      onWidthChange?.(dragWidthRef.current, { commit: true });
      dragWidthRef.current = null;
    }
    endInspectorResize();
  }, [endInspectorResize, onWidthChange]);

  useEffect(() => () => clearEdgeListeners(), [clearEdgeListeners]);

  useEffect(
    () => () => {
      if (pathCopyTimerRef.current) clearTimeout(pathCopyTimerRef.current);
    },
    []
  );

  const copySelectedPath = useCallback(async () => {
    const text =
      selectedPath != null && selectedPath !== ""
        ? selectedPath
        : rootName || ".";
    try {
      await navigator.clipboard.writeText(text);
      setPathCopied(true);
      if (pathCopyTimerRef.current) clearTimeout(pathCopyTimerRef.current);
      pathCopyTimerRef.current = setTimeout(() => setPathCopied(false), 1400);
    } catch {
      setPathCopied(false);
    }
  }, [selectedPath, rootName]);

  const onEdgePointerDown = useCallback(
    (ev) => {
      if (ev.button !== 0 || collapsed) return;
      didDragEdgeRef.current = false;
      clearEdgeListeners();

      const startX = ev.clientX;
      const startW = width ?? 560;
      const pointerId = ev.pointerId;
      const target = ev.currentTarget;

      try {
        target.setPointerCapture?.(pointerId);
      } catch {
        /* ignore */
      }

      const onMove = (e) => {
        if (e.pointerId !== pointerId) return;
        const dx = startX - e.clientX;
        if (Math.abs(dx) < RESIZE_DRAG_PX && !didDragEdgeRef.current) return;
        const nextW = clampInspectorWidth(startW + dx);
        dragWidthRef.current = nextW;
        if (!didDragEdgeRef.current) {
          didDragEdgeRef.current = true;
          setIsResizing(true);
          document.documentElement.classList.add("is-inspector-resizing");
          const msgs = inspectorRef.current?.querySelector(".ai-messages");
          if (msgs?.clientWidth) {
            inspectorRef.current.style.setProperty("--ai-msgs-frozen-w", `${msgs.clientWidth}px`);
          }
        }
        e.preventDefault();
        onWidthChange?.(nextW, { live: true });
      };

      const onUp = (e) => {
        if (e.pointerId !== pointerId) return;
        try {
          target.releasePointerCapture?.(pointerId);
        } catch {
          /* ignore */
        }
        clearEdgeListeners();
      };

      edgeListenersRef.current = { onMove, onUp };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [collapsed, width, onWidthChange, clearEdgeListeners]
  );

  const onEdgeClick = useCallback((ev) => {
    if (didDragEdgeRef.current) {
      didDragEdgeRef.current = false;
      ev.preventDefault();
      return;
    }
    // Single click does not collapse — use the header control or double-click.
  }, []);

  const onEdgeDoubleClick = useCallback(() => {
    onCollapsedChange?.(true);
  }, [onCollapsedChange]);

  const { pathNote, selections } = useMemo(
    () => notesForPath(notes, selectedPath ?? ""),
    [notes, selectedPath]
  );

  const isDirty = filePath != null && fileContent !== baselineContent;

  useEffect(() => {
    setTab("overview");
    setSelection(null);
    selectionRef.current = null;
    paintSelectionBar(null);
    setCtxMenu(null);
    setPendingAiPin(null);
    setShowDiff(false);
    setHistoryCommit("");
    setHistoryView(false);
    setHistoryCommits([]);
    setHistoryError("");
  }, [selectedPath, kind]);

  useEffect(() => {
    let cancelled = false;
    if (!filePath || isImagePath(filePath)) {
      setHistoryCommits([]);
      return;
    }
    setHistoryLoading(true);
    setHistoryError("");
    fetchFileLog(filePath, 20)
      .then((res) => {
        if (cancelled) return;
        setHistoryCommits(Array.isArray(res.commits) ? res.commits : []);
        if (!res.ok && res.error) setHistoryError(res.error);
      })
      .catch((err) => {
        if (!cancelled) {
          setHistoryCommits([]);
          setHistoryError(err.message || String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filePath]);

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

  // Push external buffer changes (load / restore) into Monaco without a controlled
  // `value` prop — re-applying value on React re-renders freezes mouse selection.
  useEffect(() => {
    if (skipEditorSyncRef.current) {
      skipEditorSyncRef.current = false;
      return;
    }
    if (showDiff || !filePath || isImagePath(filePath)) return;
    const ed = editorRef.current;
    const model = ed?.getModel?.();
    if (!model) return;
    if (model.getValue() === fileContent) return;
    model.setValue(fileContent);
  }, [fileContent, filePath, showDiff]);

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

  function writeEditorValue(text) {
    const ed = editorRef.current;
    const model = ed?.getModel?.();
    if (!model) return;
    if (model.getValue() === text) return;
    // Prefer setValue over controlled `value` prop — re-applying controlled
    // value on React re-renders resets/freezes mouse selection.
    model.setValue(text);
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
    writeEditorValue(baselineContent);
    setHistoryView(false);
    setHistoryCommit("");
    setFileStatus("Restored to last saved");
    setTab("code");
  }

  async function handleHistorySelect(sha) {
    if (!filePath) return;
    if (!sha) {
      setHistoryCommit("");
      setHistoryView(false);
      setFileContent(baselineContent);
      writeEditorValue(baselineContent);
      setReadOnly(false);
      setFileStatus("");
      return;
    }
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const res = await fetchFileAtCommit(filePath, sha);
      if (!res.ok) throw new Error(res.error || "Failed to load revision");
      setHistoryCommit(sha);
      setHistoryView(true);
      setFileContent(res.content || "");
      writeEditorValue(res.content || "");
      setReadOnly(true);
      setShowDiff(false);
      setFileStatus(`Viewing ${res.short || sha.slice(0, 7)} (read-only)`);
    } catch (err) {
      setHistoryError(err.message || String(err));
    } finally {
      setHistoryLoading(false);
    }
  }

  function revealSelection(sel) {
    const ed = editorRef.current;
    if (!ed) {
      setTab("code");
      return;
    }
    setTab("code");
    const model = ed.getModel();
    const endColumn = model ? model.getLineMaxColumn(sel.endLine) : 1;
    ed.revealLineInCenter(sel.startLine);
    ed.setSelection({
      startLineNumber: sel.startLine,
      startColumn: 1,
      endLineNumber: sel.endLine,
      endColumn,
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

  /** Monaco ends a whole-line drag at nextLine:col1 — don't count that empty line. */
  function selectionFromMonaco(sel, model) {
    if (!sel || sel.isEmpty() || !model) return null;
    let startLine = sel.startLineNumber;
    let endLine = sel.endLineNumber;
    if (sel.endColumn <= 1 && endLine > startLine) endLine -= 1;
    return {
      startLine,
      endLine,
      text: model.getValueInRange(sel),
    };
  }

  function captureSelectionFromEditor(editor) {
    if (!editor) return null;
    const model = editor.getModel();
    if (!model) return null;
    return selectionFromMonaco(editor.getSelection(), model);
  }

  /** Update the pin bar without React state — setState mid-drag freezes Monaco selection. */
  function paintSelectionBar(next) {
    selectionRef.current = next;
    const bar = selectionBarRef.current;
    if (!bar) return;
    const label = bar.querySelector("[data-sel-label]");
    const actions = bar.querySelector("[data-sel-actions]");
    if (!next) {
      bar.classList.add("is-empty");
      bar.setAttribute("aria-hidden", "true");
      if (label) {
        label.textContent = "Select code to pin";
        label.classList.add("selection-bar-placeholder");
      }
      if (actions) actions.hidden = true;
    } else {
      bar.classList.remove("is-empty");
      bar.setAttribute("aria-hidden", "false");
      if (label) {
        label.textContent = `Selection L${next.startLine}–${next.endLine}`;
        label.classList.remove("selection-bar-placeholder");
      }
      if (actions) actions.hidden = false;
    }
  }

  function attachEditor(editor, monaco) {
    editorRef.current = editor;
    monacoRef.current = monaco;
    ctxDisposable.current?.dispose?.();

    const disposables = [];

    disposables.push(
      editor.onDidChangeCursorSelection((e) => {
        const model = editor.getModel();
        paintSelectionBar(selectionFromMonaco(e.selection, model));
      })
    );

    const action = editor.addAction({
      id: "codebase-graph-context-pins",
      label: "Pin selection…",
      contextMenuGroupId: "navigation",
      contextMenuOrder: 1.5,
      precondition: "editorHasSelection",
      run: () => {
        const sel = captureSelectionFromEditor(editor);
        if (!sel) return;
        paintSelectionBar(sel);
        setSelection(sel);
        setSelTitle(`Lines ${sel.startLine}–${sel.endLine}`);
        const domNode = editor.getDomNode();
        const rect = domNode?.getBoundingClientRect();
        setCtxMenu({
          x: (rect?.left || 0) + 48,
          y: (rect?.top || 0) + 48,
          selection: sel,
        });
      },
    });
    disposables.push(action);

    const dom = editor.getDomNode();
    const onContextMenu = (ev) => {
      const sel = captureSelectionFromEditor(editor);
      if (!sel) {
        setCtxMenu(null);
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      paintSelectionBar(sel);
      setSelection(sel);
      setSelTitle(`Lines ${sel.startLine}–${sel.endLine}`);
      setCtxMenu({ x: ev.clientX, y: ev.clientY, selection: sel });
    };
    if (dom) {
      dom.addEventListener("contextmenu", onContextMenu);
    }

    ctxDisposable.current = {
      dispose() {
        for (const d of disposables) {
          try {
            d?.dispose?.();
          } catch {
            /* ignore */
          }
        }
        if (dom) dom.removeEventListener("contextmenu", onContextMenu);
      },
    };
  }

  const editorOptions = useMemo(
    () => ({
      readOnly,
      fontSize: 13,
      fontFamily: "IBM Plex Mono, ui-monospace, monospace",
      minimap: { enabled: true, scale: 0.75 },
      scrollBeyondLastLine: false,
      wordWrap: "off",
      automaticLayout: true,
      padding: { top: 8 },
      renderLineHighlight: "line",
      smoothScrolling: true,
      contextmenu: true,
      multiCursorModifier: "alt",
      // Prefer normal text selection over column / drag-and-drop quirks.
      columnSelection: false,
      dragAndDrop: false,
    }),
    [readOnly]
  );

  function currentEditorSelection() {
    return selectionRef.current || captureSelectionFromEditor(editorRef.current);
  }

  function pinSelectionToNotes(sel) {
    const next = sel || currentEditorSelection();
    if (!next) return;
    setCtxMenu(null);
    setSelection(next);
    setSelTitle(`Lines ${next.startLine}–${next.endLine}`);
    setSelBody(next.text);
    setTab("notes");
  }

  function pinSelectionToAi(sel) {
    const next = sel || currentEditorSelection();
    if (!next) return;
    setCtxMenu(null);
    setPendingAiPin(next);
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
    <aside
      ref={inspectorRef}
      className={`inspector is-ide${isResizing ? " is-resizing" : ""}`}
      aria-label="Inspector"
    >
      <button
        type="button"
        className="inspector-collapse-edge"
        onPointerDown={onEdgePointerDown}
        onClick={onEdgeClick}
        onDoubleClick={onEdgeDoubleClick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onCollapsedChange?.(true);
          }
        }}
        title="Drag to resize · double-click to collapse"
        aria-label="Resize inspector"
      >
        <span className="collapse-edge-grip" aria-hidden>
          <span />
          <span />
        </span>
        <span className="collapse-edge-label">Resize</span>
      </button>
      <div className="inspector-panel">
        <div className="inspector-header ide-header">
          <div className="ide-header-top">
            <div className="detail-name-wrap">
              <div className="detail-name-row">
                <h3
                  className="detail-name"
                  aria-label={pathParent ? `${pathParent}${displayName}` : displayName}
                >
                  {pathParent ? (
                    <span className="detail-path-prefix">{pathParent}</span>
                  ) : null}
                  <span
                    className="detail-name-anchor"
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
                    <span className="detail-name-text">{displayName}</span>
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
                  </span>
                </h3>
                <div className="ide-header-quick-actions">
                  <button
                    type="button"
                    className={`ide-header-btn${pathCopied ? " is-active" : ""}`}
                    onClick={copySelectedPath}
                    title={pathCopied ? "Copied path" : "Copy path"}
                    aria-label={pathCopied ? "Copied path" : "Copy path"}
                  >
                    <IconCopy />
                  </button>
                  {kind === "dir" ? (
                    <>
                      <button
                        type="button"
                        className="ide-header-btn"
                        onClick={() => {
                          onFocus?.(selectedPath ?? "");
                          onToggleExpand(selectedPath ?? "", true);
                        }}
                        title="Focus here"
                        aria-label="Focus here"
                      >
                        <IconFocus />
                      </button>
                      <button
                        type="button"
                        className="ide-header-btn"
                        onClick={() => onToggleExpand(selectedPath ?? "")}
                        title={isDirExpanded ? "Collapse children" : "Expand children"}
                        aria-label={isDirExpanded ? "Collapse children" : "Expand children"}
                      >
                        {isDirExpanded ? <IconCollapseChildren /> : <IconExpandChildren />}
                      </button>
                    </>
                  ) : null}
                  {selectedPath !== "" && selectedPath != null ? (
                    <button
                      type="button"
                      className={`ide-header-btn${isHidden ? " is-active" : ""}`}
                      onClick={() => (isHidden ? onUnhide(selectedPath) : onHide(selectedPath))}
                      title={isHidden ? "Unhide" : "Hide"}
                      aria-label={isHidden ? "Unhide" : "Hide"}
                    >
                      {isHidden ? <IconEye /> : <IconHide />}
                    </button>
                  ) : null}
                  {kind === "file" ? (
                    <button
                      type="button"
                      className="ide-header-btn"
                      onClick={() => onOpenInWorkspace?.(selectedPath)}
                      title="Open in workspace"
                      aria-label="Open in workspace"
                    >
                      <IconOpenWorkspace />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={`ide-header-btn ide-bookmark-btn${isBookmarked ? " is-bookmarked" : ""}`}
                    onClick={onToggleBookmark}
                    title={isBookmarked ? "Remove bookmark" : "Bookmark for quick access"}
                    aria-label={isBookmarked ? "Remove bookmark" : "Bookmark for quick access"}
                    aria-pressed={isBookmarked}
                  >
                    <IconBookmark filled={isBookmarked} />
                  </button>
                </div>
              </div>
            </div>
            <div className="ide-header-actions">
              <button
                type="button"
                className="inspector-collapse-btn"
                onClick={() => onCollapsedChange?.(true)}
                title="Collapse inspector"
                aria-label="Collapse inspector"
              >
                »
              </button>
            </div>
          </div>

          <div className="ide-tabs-bar">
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
              aria-selected={tab === "github"}
              className={`ide-tab${tab === "github" ? " is-active" : ""}`}
              onClick={() => setTab("github")}
              title="Imported PRs and issues"
            >
              GitHub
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
        </div>

        <div className="inspector-main">
          {isResizing ? <div className="inspector-resize-shield" aria-hidden="true" /> : null}
          <div className="inspector-body ide-body">
          {tab === "overview" && (
            <div className="ide-pane ide-overview-pane">
              <OverviewDashboard
                tree={tree}
                path={selectedPath ?? ""}
                kind={kind}
                rootName={rootName}
                rootPath={rootPath}
                onAsk={(prompt) => {
                  setPendingAsk({ prompt: typeof prompt === "string" ? prompt : "" });
                  setTab("ai");
                }}
                onOpenPath={(p) => {
                  if (p) onSelectPath?.(p);
                }}
                pathNote={pathNote}
                onOpenNotes={() => setTab("notes")}
              />
              {kind === "file" ? (
                <>
                  {isImagePath(filePath) ? (
                    <div className="media-preview">
                      <img
                        src={mediaUrl(filePath)}
                        alt={displayName || filePath}
                        loading="lazy"
                      />
                      <p className="field-hint">{filePath}</p>
                    </div>
                  ) : (
                    <CrgSymbolOverview
                      path={filePath}
                      graphMode={graphMode}
                      structuralOriginFocus={structuralOriginFocus}
                      rootName={rootName}
                      focusSymbol={pendingFocusSymbol}
                      onFocusSymbolConsumed={onPendingFocusSymbolConsumed}
                      onRevealInCode={(e) => {
                        setTab("code");
                        setTimeout(() => revealSelection(outlineToSelection(e)), 50);
                      }}
                      onPinToNotes={pinOutlineToNotes}
                      onPinToAi={pinOutlineToAi}
                      onOpenSymbol={(sym) => onOpenSymbolPath?.(sym)}
                      onShowTraceOnGraph={onShowTraceOnGraph}
                      onExitToOrigin={onExitToOrigin}
                      onExitToCurrentFile={onExitToCurrentFile}
                    />
                  )}
                  {enableFileOutline && !isImagePath(filePath) ? (
                    <details className="outline-fallback">
                      <summary className="muted">Heuristic outline (legacy)</summary>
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
                    </details>
                  ) : null}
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
              ) : null}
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
              {historyError && <p className="error-msg">{historyError}</p>}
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
                      <label className="code-history-select" title="View this file at a past commit (does not switch the graph)">
                        <span className="sr-only">File history</span>
                        <select
                          className="cg-select"
                          value={historyCommit}
                          disabled={historyLoading || !historyCommits.length}
                          onChange={(e) => handleHistorySelect(e.target.value)}
                          aria-label="File history"
                        >
                          <option value="">History (HEAD)</option>
                          {historyCommits.map((c) => (
                            <option key={c.commit} value={c.commit}>
                              {c.short} · {c.date} · {c.subject?.slice(0, 48) || ""}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="toggle">
                        <input
                          type="checkbox"
                          checked={readOnly || historyView}
                          onChange={(e) => setReadOnly(e.target.checked)}
                          disabled={showDiff || historyView}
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
                  {!showDiff && (
                    <div
                      ref={selectionBarRef}
                      className="selection-bar is-empty"
                      aria-hidden="true"
                    >
                      <span data-sel-label className="selection-bar-placeholder">
                        Select code to pin
                      </span>
                      <div data-sel-actions className="btn-row" hidden>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => pinSelectionToNotes()}
                        >
                          Pin to notes
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => pinSelectionToAi()}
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
                        path={filePath || "untitled"}
                        language={languageFromPath(filePath)}
                        theme={theme}
                        defaultValue={fileContent}
                        onChange={(v) => {
                          if (readOnly) return;
                          skipEditorSyncRef.current = true;
                          setFileContent(v ?? "");
                          setFileStatus("");
                        }}
                        onMount={attachEditor}
                        keepCurrentModel
                        options={editorOptions}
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
              <NotesPanel
                path={selectedPath ?? ""}
                kind={kind}
                displayName={displayName}
                rootName={rootName}
                notes={notes}
                onNotesChange={onNotesChange}
                selection={selection}
                onRevealSelection={revealSelection}
                gitRef={gitRef}
                tree={tree}
              />
            </div>
          )}

          {tab === "github" && (
            <div className="ide-pane ide-github-pane">
              <GitHubKnowledgePanel notes={notes} onNotesChange={onNotesChange} />
            </div>
          )}

          {tab === "ai" && (
            <div className="ide-pane ide-ai-pane">
              <AiChatPanel
                path={filePath || selectedPath || ""}
                fileContent={kind === "file" ? fileContent : ""}
                chats={chats}
                onChatsChange={onChatsChange}
                onRefreshChats={onRefreshChats}
                pendingPin={pendingAiPin}
                onPendingPinConsumed={() => setPendingAiPin(null)}
                pendingAsk={pendingAsk}
                onPendingAskConsumed={() => setPendingAsk(null)}
                rootPath={rootPath}
                rootName={rootName}
                gitRef={gitRef}
                focusPath={focusPath}
                selectedKind={kind}
                openFilePaths={openFilePaths}
              />
            </div>
          )}
        </div>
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
