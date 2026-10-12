import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchData, fetchNotes, fetchChats, saveChats, fetchCrgRelations, fetchCrgImpact, fetchCrgQuery, fetchGitStatus } from "./api";
import GraphView from "./graph/GraphView";
import {
  buildFlatIndex,
  expandAncestors,
  findNode,
  collectDirPathsUnder,
  collectSiblingDirPaths,
  pathKey,
  parentPath,
  segmentsFromPath,
} from "./graph/layout";
import Inspector from "./components/Inspector";
import TopBar from "./components/TopBar";
import LeftRail from "./components/LeftRail";
import CommandPalette from "./components/CommandPalette";
import FileWorkspace from "./components/FileWorkspace";
import SettingsModal from "./components/SettingsModal";
import { loadBookmarks, saveBookmarks } from "./bookmarks";
import { emptyChats, normalizeChatsDocument, backupAppThreads, mergeHotChatsRefresh } from "./chats";
import { loadUiSettings, saveUiSettings } from "./uiSettings";
import { buildStructuralGraph, toRelPath } from "./structuralGraph";
import { useCrgJob } from "./useCrgJob";
import { useDocumentJob } from "./useDocumentJob";
import { useStartupDigest } from "./useStartupDigest";

export default function App() {
  const [tree, setTree] = useState(null);
  const [rootName, setRootName] = useState("repo");
  const [rootPath, setRootPath] = useState("");
  const [stats, setStats] = useState(null);
  const [generatedAt, setGeneratedAt] = useState("");
  const [notes, setNotes] = useState({});
  const [chats, setChats] = useState(() => emptyChats());
  const [gitRef, setGitRef] = useState({ branch: "", commit: "", short: "" });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(() => new Set([""]));
  const [hidden, setHidden] = useState(() => new Set());
  const [pageByPath, setPageByPath] = useState({});
  const [focusPath, setFocusPath] = useState("");
  const [overrides, setOverrides] = useState({});
  const [uiSettings, setUiSettings] = useState(() => loadUiSettings());
  const [spacingX, setSpacingX] = useState(() => loadUiSettings().layoutPreset?.spacingX ?? 1.2);
  const [spacingY, setSpacingY] = useState(() => loadUiSettings().layoutPreset?.spacingY ?? 1.1);
  const [maxDepthBelow, setMaxDepthBelow] = useState(
    () => loadUiSettings().layoutPreset?.maxDepthBelow ?? 2
  );
  const [fitToWindow, setFitToWindow] = useState(false);
  const [packToFrame, setPackToFrame] = useState(false);
  const [selectedPath, setSelectedPath] = useState("");
  const [selectedSegments, setSelectedSegments] = useState([]);
  const [selectedKind, setSelectedKind] = useState("dir");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [leftRailCollapsed, setLeftRailCollapsed] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [inspectorWidth, setInspectorWidth] = useState(() => {
    const raw = Number(localStorage.getItem("codebase-graph-inspector-width"));
    const fallback = 560;
    if (!Number.isFinite(raw) || raw < 280) return fallback;
    return Math.min(1600, raw);
  });
  const appShellRef = useRef(null);
  const [bookmarks, setBookmarks] = useState([]);
  const [stageMode, setStageMode] = useState("graph"); // 'graph' | 'workspace'
  const [openPanes, setOpenPanes] = useState([]); // { id, kind: 'file'|'graph'|'assistant', path?, spanRow?, subTab? }[]
  const [activePaneId, setActivePaneId] = useState(null);
  const [relationEdges, setRelationEdges] = useState([]);
  const [graphMode, setGraphMode] = useState("files"); // files | impact | relations
  const [structuralGraph, setStructuralGraph] = useState(null);
  const [structuralLoading, setStructuralLoading] = useState(false);
  const [structuralError, setStructuralError] = useState("");
  /** Directory focus when Impact/Relations graph view was first entered. */
  const [structuralOriginFocus, setStructuralOriginFocus] = useState(null);
  /** Symbol to expand/highlight in Overview after palette / trace jump. */
  const [pendingFocusSymbol, setPendingFocusSymbol] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const crgJob = useCrgJob();
  const documentJob = useDocumentJob();
  const prevCrgBusyRef = useRef(false);
  const prevDocBusyRef = useRef(false);

  const upsertNotification = useCallback((entry) => {
    const id = entry.id || `n-${Date.now()}`;
    setNotifications((prev) => {
      const rest = prev.filter((n) => n.id !== id);
      return [{ ...entry, id, ts: entry.ts || Date.now(), read: false }, ...rest].slice(0, 50);
    });
    return id;
  }, []);

  const showToast = useCallback(
    (message) => {
      const text = String(message || "").trim();
      if (!text) return;
      upsertNotification({ message: text, kind: "info", title: "Activity" });
    },
    [upsertNotification]
  );

  useEffect(() => {
    if (crgJob.busy) {
      const label =
        crgJob.job === "embed" ? "Embedding graph" : crgJob.job === "update" ? "Updating graph" : "Building graph";
      upsertNotification({
        id: "crg-job",
        kind: "progress",
        title: label,
        message: crgJob.actionMsg || "Working…",
        progress: true,
      });
    } else if (prevCrgBusyRef.current && crgJob.actionMsg) {
      const isError = /fail|error/i.test(crgJob.actionMsg);
      upsertNotification({
        id: "crg-job",
        kind: isError ? "error" : "success",
        title: "Graph index",
        message: crgJob.actionMsg,
        progress: false,
      });
    }
    prevCrgBusyRef.current = crgJob.busy;
  }, [crgJob.busy, crgJob.job, crgJob.actionMsg, upsertNotification]);

  useEffect(() => {
    if (documentJob.busy) {
      upsertNotification({
        id: "doc-job",
        kind: "progress",
        title: "Documenting files",
        message: documentJob.actionMsg || "Working…",
        progress: true,
      });
    } else if (prevDocBusyRef.current && documentJob.actionMsg) {
      const isError = /fail|error/i.test(documentJob.actionMsg);
      upsertNotification({
        id: "doc-job",
        kind: isError ? "error" : "success",
        title: "Document notes",
        message: documentJob.actionMsg,
        progress: false,
      });
      fetchNotes()
        .then(setNotes)
        .catch(() => {});
    }
    prevDocBusyRef.current = documentJob.busy;
  }, [documentJob.busy, documentJob.actionMsg, upsertNotification]);

  const dismissNotification = useCallback((id) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const clearNotifications = useCallback(() => {
    setNotifications((prev) => prev.filter((n) => n.progress));
  }, []);

  const handleNotifyOpenChange = useCallback((open) => {
    setNotifyOpen(open);
    if (open) {
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    }
  }, []);

  function newPaneId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  }

  const flatIndex = useMemo(() => (tree ? buildFlatIndex(tree) : []), [tree]);

  useEffect(() => {
    const saved = localStorage.getItem("codebase-graph-theme");
    if (saved === "light" || saved === "dark") {
      document.documentElement.setAttribute("data-theme", saved);
    }

    Promise.all([
      fetchData(),
      fetchNotes().catch(() => ({})),
      fetchChats().catch(() => emptyChats()),
      fetchGitStatus().catch(() => null),
    ])
      .then(([data, n, c, git]) => {
        setTree(data.tree);
        setRootName(data.root_name || data.tree?.name || "repo");
        setRootPath(data.root_path || "");
        setStats(data.stats);
        setGeneratedAt(data.generated_at || "");
        setNotes(n);
        setChats(normalizeChatsDocument(c?.byPath ? c : emptyChats(), { mergeBackup: true }));
        if (git?.ok) {
          setGitRef({
            branch: git.branch || "",
            commit: git.commit || "",
            short: git.short || (git.commit || "").slice(0, 7),
          });
        }
        document.title = `${data.root_name || "Repo"} · Codebase Graph`;
        const key = data.root_name || data.tree?.name || "repo";
        setBookmarks(loadBookmarks(key));
      })
      .catch((err) => setError(err.message));
  }, []);

  const reloadGraph = useCallback(async ({ remount = false } = {}) => {
    const [data, git, n, c] = await Promise.all([
      fetchData(),
      fetchGitStatus().catch(() => null),
      remount ? fetchNotes().catch(() => ({})) : Promise.resolve(null),
      remount ? fetchChats().catch(() => emptyChats()) : Promise.resolve(null),
    ]);
    setTree(data.tree);
    setRootName(data.root_name || data.tree?.name || "repo");
    setRootPath(data.root_path || "");
    setStats(data.stats);
    setGeneratedAt(data.generated_at || "");
    if (git?.ok) {
      setGitRef({
        branch: git.branch || "",
        commit: git.commit || "",
        short: git.short || (git.commit || "").slice(0, 7),
      });
    }
    if (remount) {
      setNotes(n || {});
      setChats(normalizeChatsDocument(c?.byPath ? c : emptyChats(), { mergeBackup: false }));
      setSelectedPath("");
      setSelectedSegments([]);
      setSelectedKind("dir");
      setFocusPath("");
      setExpanded(new Set([""]));
      setHidden(new Set());
      setPageByPath({});
      setOverrides({});
      setOpenPanes([]);
      setActivePaneId(null);
      setRelationEdges([]);
      setGraphMode("files");
      setStructuralGraph(null);
      setStructuralError("");
      setStructuralOriginFocus(null);
      setPendingFocusSymbol(null);
      setStageMode("graph");
    }
    document.title = `${data.root_name || "Repo"} · Codebase Graph`;
    const key = data.root_name || data.tree?.name || "repo";
    if (remount) setBookmarks(loadBookmarks(key));
    return data;
  }, []);

  useEffect(() => {
    if (!rootName) return;
    saveBookmarks(rootName, bookmarks);
  }, [bookmarks, rootName]);

  useEffect(() => {
    localStorage.setItem("codebase-graph-inspector-width", String(inspectorWidth));
  }, [inspectorWidth]);

  /** Live drag updates CSS only — avoids re-rendering heavy inspector panes every pointermove. */
  const onInspectorWidthChange = useCallback((w, { commit = false } = {}) => {
    const width = Math.min(1600, Math.max(320, w));
    appShellRef.current?.style.setProperty("--inspector-width", `${width}px`);
    if (commit) setInspectorWidth(width);
  }, []);

  const persistChats = useCallback(async (next) => {
    // Do not merge localStorage backup here — that resurrects threads just deleted.
    const normalized = normalizeChatsDocument(next, { mergeBackup: false });
    setChats(normalized);
    backupAppThreads(normalized);
    try {
      await saveChats(normalized);
    } catch (err) {
      console.error("Failed to save chats", err);
      throw err;
    }
  }, []);

  /** Apply a server chats document locally without PUTing (imports already persisted). */
  const applyServerChats = useCallback((doc) => {
    const normalized = normalizeChatsDocument(doc?.byPath ? doc : emptyChats(), {
      mergeBackup: true,
    });
    setChats(normalized);
    backupAppThreads(normalized);
    return normalized;
  }, []);

  const refreshChats = useCallback(async () => {
    const c = await fetchChats();
    setChats((prev) => {
      const merged = mergeHotChatsRefresh(prev, c?.byPath ? c : emptyChats());
      const normalized = normalizeChatsDocument(merged, { mergeBackup: true });
      backupAppThreads(normalized);
      return normalized;
    });
  }, []);

  useStartupDigest({
    ready: Boolean(tree),
    upsertNotification,
    onNotes: setNotes,
    onChatsRefreshed: refreshChats,
  });

  useEffect(() => {
    const path = selectedKind === "file" ? selectedPath : "";
    const show = uiSettings.showCrgRelationsOverlay !== false;
    if (!show || !path) {
      setRelationEdges([]);
      return;
    }
    let cancelled = false;
    fetchCrgRelations(path)
      .then((res) => {
        if (!cancelled) setRelationEdges(Array.isArray(res.edges) ? res.edges : []);
      })
      .catch(() => {
        if (!cancelled) setRelationEdges([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedPath, selectedKind, uiSettings.showCrgRelationsOverlay]);

  const isBookmarked = useCallback(
    (path) => bookmarks.some((b) => b.path === (path ?? "")),
    [bookmarks]
  );

  const toggleBookmark = useCallback(
    (path, name, kind) => {
      const p = path ?? "";
      setBookmarks((prev) => {
        if (prev.some((b) => b.path === p)) return prev.filter((b) => b.path !== p);
        return [...prev, { path: p, name: name || p || rootName, kind: kind || "dir" }];
      });
    },
    [rootName]
  );

  const addBookmark = useCallback(
    (path, name, kind) => {
      const p = path ?? "";
      setBookmarks((prev) => {
        if (prev.some((b) => b.path === p)) return prev;
        return [...prev, { path: p, name: name || p || rootName, kind: kind || "file" }];
      });
    },
    [rootName]
  );

  const removeBookmark = useCallback((path) => {
    setBookmarks((prev) => prev.filter((b) => b.path !== path));
  }, []);

  const openFilePane = useCallback((path, slotIndex = null, opts = {}) => {
    if (!path) return;
    const stayOnGraph = Boolean(opts?.stayOnGraph);
    setOpenPanes((prev) => {
      const existing = prev.find((p) => p.kind === "file" && p.path === path);
      if (existing) {
        setActivePaneId(existing.id);
        return prev;
      }
      const pane = { id: newPaneId("file"), kind: "file", path, spanRow: false };
      setActivePaneId(pane.id);
      if (slotIndex != null && slotIndex >= 0 && slotIndex < prev.length) {
        const next = [...prev];
        next[slotIndex] = pane;
        return next;
      }
      if (prev.length >= 4) {
        const next = [...prev];
        let idx = next.length - 1;
        for (let i = next.length - 1; i >= 0; i--) {
          if (next[i].kind !== "graph") {
            idx = i;
            break;
          }
        }
        if (slotIndex != null && slotIndex < next.length) idx = slotIndex;
        next[idx] = pane;
        return next;
      }
      return [...prev, pane];
    });
    if (!stayOnGraph && loadUiSettings().switchToWorkspaceOnOpen) {
      setStageMode("workspace");
    }
    const segs = segmentsFromPath(path);
    setSelectedPath(path);
    setSelectedSegments(segs);
    setSelectedKind("file");
    setInspectorCollapsed(false);
  }, []);

  const openPathInInspector = useCallback(
    (path) => {
      const rel = toRelPath(path, rootPath) || path || "";
      const segs = segmentsFromPath(rel);
      setSelectedPath(rel);
      setSelectedSegments(segs);
      setSelectedKind("file");
      setInspectorCollapsed(false);
      requestAnimationFrame(() => {
        window.dispatchEvent(
          new CustomEvent("codebase-graph-fit", { detail: { mode: "center", path: rel } })
        );
      });
    },
    [rootPath]
  );

  const openSymbolPath = useCallback(
    (sym) => {
      const rel = toRelPath(sym?.path || "", rootPath) || sym?.path || "";
      if (!rel) return;
      const segs = segmentsFromPath(rel);
      const focus = pathKey(segs.slice(0, -1));
      setFocusPath(focus);
      setOverrides({});
      setExpanded((prev) => {
        let next = expandAncestors(prev, segmentsFromPath(focus));
        next = new Set(next);
        next.add(focus);
        return next;
      });
      setSelectedPath(rel);
      setSelectedSegments(segs);
      setSelectedKind("file");
      setInspectorCollapsed(false);
      setStageMode("graph");
      setPendingFocusSymbol({
        name: sym?.name || "",
        qualified_name: sym?.qualified_name || "",
        line_start: sym?.line_start || sym?.start_line || null,
        id: sym?.id || "",
      });
      // Recenter after focus/layout updates
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          window.dispatchEvent(
            new CustomEvent("codebase-graph-fit", { detail: { mode: "center", path: rel } })
          );
        });
      });
    },
    [rootPath]
  );

  const showTraceOnGraph = useCallback(
    ({ center, callers = [], callees = [] } = {}) => {
      const centerPath =
        toRelPath(center?.path || "", rootPath) ||
        (selectedKind === "file" ? selectedPath : "") ||
        "";
      if (!centerPath) return;
      setStructuralOriginFocus((prev) => (graphMode === "files" ? focusPath : prev ?? focusPath));
      const graph = buildStructuralGraph(
        "relations",
        {
          callers,
          callees,
          centerSymbol: center,
          summary: center?.qualified_name
            ? `Trace · ${center.qualified_name}`
            : `Trace · ${center?.name || centerPath}`,
        },
        centerPath,
        rootPath
      );
      setStructuralGraph(graph);
      setStructuralLoading(false);
      setStructuralError("");
      setGraphMode("relations");
      setStageMode("graph");
      setFitToWindow(true);
    },
    [selectedPath, selectedKind, rootPath, graphMode, focusPath]
  );

  const showStructuralOnGraph = useCallback(
    (mode, payload) => {
      const centerPath = selectedKind === "file" ? selectedPath : "";
      if (!centerPath || (mode !== "impact" && mode !== "relations")) return;

      // Snapshot the filesystem subroot only when leaving file-graph mode
      setStructuralOriginFocus((prev) => (graphMode === "files" ? focusPath : prev ?? focusPath));

      // Optimistic paint from inspector data when available
      if (payload) {
        const graph = buildStructuralGraph(
          mode,
          {
            impacted_files: payload?.impact?.impacted_files,
            impacted_nodes: payload?.impact?.impacted_nodes,
            summary: payload?.impact?.summary,
            callers: payload?.callers,
            callees: payload?.callees,
            tests: payload?.tests,
          },
          centerPath,
          rootPath
        );
        setStructuralGraph(graph);
        setStructuralLoading(false);
        setStructuralError("");
      } else {
        // Placeholder center-only graph so we don't flash the filesystem tree
        setStructuralGraph(buildStructuralGraph(mode, {}, centerPath, rootPath));
        setStructuralLoading(true);
        setStructuralError("");
      }
      setGraphMode(mode);
      setStageMode("graph");
      setFitToWindow(true);
    },
    [selectedPath, selectedKind, rootPath, graphMode, focusPath]
  );

  const clearStructuralState = useCallback(() => {
    setGraphMode("files");
    setStructuralGraph(null);
    setStructuralLoading(false);
    setStructuralError("");
    setStructuralOriginFocus(null);
    setFitToWindow(true);
  }, []);

  /** Exit structural view and restore the directory focus from when you entered. */
  const exitStructuralToOrigin = useCallback(() => {
    const origin = structuralOriginFocus ?? "";
    clearStructuralState();
    setFocusPath(origin);
    setOverrides({});
    setExpanded((prev) => {
      let next = expandAncestors(prev, segmentsFromPath(origin));
      next = new Set(next);
      next.add(origin);
      return next;
    });
  }, [structuralOriginFocus, clearStructuralState]);

  /** Exit structural view and root the file graph on the currently selected file. */
  const exitStructuralToCurrentFile = useCallback(() => {
    const filePath = selectedKind === "file" ? selectedPath : "";
    const parent = filePath ? parentPath(filePath) ?? "" : focusPath ?? "";
    clearStructuralState();
    setFocusPath(parent);
    setOverrides({});
    setExpanded((prev) => {
      let next = expandAncestors(prev, segmentsFromPath(parent));
      next = new Set(next);
      next.add(parent);
      if (filePath) {
        next = expandAncestors(next, segmentsFromPath(filePath));
      }
      return next;
    });
    if (filePath) {
      setSelectedPath(filePath);
      setSelectedSegments(segmentsFromPath(filePath));
      setSelectedKind("file");
    }
  }, [selectedKind, selectedPath, focusPath, clearStructuralState]);

  // Keep Impact/Relations canvas synced when the inspector selection changes
  useEffect(() => {
    if (graphMode !== "impact" && graphMode !== "relations") return undefined;

    if (selectedKind !== "file" || !selectedPath) {
      clearStructuralState();
      return undefined;
    }

    const center = toRelPath(selectedPath, rootPath) || selectedPath;
    // Skip only when we already show this file and aren't mid-load (placeholder has matching center)
    if (
      !structuralLoading &&
      structuralGraph?.mode === graphMode &&
      structuralGraph?.center === center
    ) {
      return undefined;
    }

    let cancelled = false;
    setStructuralLoading(true);
    setStructuralError("");

    (async () => {
      try {
        let graph;
        if (graphMode === "impact") {
          const impact = await fetchCrgImpact(selectedPath, { depth: 2 });
          if (cancelled) return;
          graph = buildStructuralGraph(
            "impact",
            {
              impacted_files: impact?.impacted_files,
              impacted_nodes: impact?.impacted_nodes,
              summary: impact?.summary,
            },
            selectedPath,
            rootPath
          );
        } else {
          const [importers, imports, tests] = await Promise.all([
            fetchCrgQuery("importers_of", selectedPath),
            fetchCrgQuery("imports_of", selectedPath),
            fetchCrgQuery("tests_for", selectedPath),
          ]);
          if (cancelled) return;
          graph = buildStructuralGraph(
            "relations",
            {
              // Structural layout uses caller/callee buckets
              callers: importers,
              callees: imports,
              tests,
            },
            selectedPath,
            rootPath
          );
        }
        if (cancelled) return;
        setStructuralGraph(graph);
        setStructuralLoading(false);
        setFitToWindow(true);
      } catch (err) {
        if (cancelled) return;
        setStructuralError(err.message || String(err));
        setStructuralLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // structuralGraph intentionally omitted — we only react to selection/mode changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphMode, selectedPath, selectedKind, rootPath]);

  const activatePane = useCallback(
    (id) => {
      setActivePaneId(id);
      const pane = openPanes.find((p) => p.id === id);
      if (pane?.kind === "file" && pane.path) openPathInInspector(pane.path);
    },
    [openPanes, openPathInInspector]
  );

  const closePane = useCallback(
    (id) => {
      setOpenPanes((prev) => {
        const next = prev.filter((p) => p.id !== id);
        const closedWasActive = activePaneId === id;
        const nextActive = closedWasActive ? (next.length ? next[next.length - 1].id : null) : activePaneId;
        setActivePaneId(nextActive);
        if (nextActive && closedWasActive) {
          const pane = next.find((p) => p.id === nextActive);
          if (pane?.kind === "file" && pane.path) openPathInInspector(pane.path);
        }
        return next;
      });
    },
    [activePaneId, openPathInInspector]
  );

  const placeGraphPane = useCallback((slotIndex = null) => {
    setOpenPanes((prev) => {
      if (prev.some((p) => p.kind === "graph")) return prev;
      const pane = { id: newPaneId("graph"), kind: "graph", spanRow: false };
      setActivePaneId(pane.id);
      if (slotIndex != null && slotIndex >= 0 && slotIndex <= prev.length && prev.length < 4) {
        const next = [...prev];
        next.splice(Math.min(slotIndex, next.length), 0, pane);
        return next.slice(0, 4);
      }
      return [...prev, pane].slice(0, 4);
    });
    setStageMode("workspace");
  }, []);

  const placeAssistantPane = useCallback((slotIndex = null, subTab = "ask") => {
    setOpenPanes((prev) => {
      const existing = prev.find((p) => p.kind === "assistant");
      if (existing) {
        setActivePaneId(existing.id);
        return prev.map((p) =>
          p.kind === "assistant" ? { ...p, subTab: subTab === "notes" ? "notes" : "ask" } : p
        );
      }
      const pane = {
        id: newPaneId("assistant"),
        kind: "assistant",
        spanRow: false,
        subTab: subTab === "notes" ? "notes" : "ask",
      };
      setActivePaneId(pane.id);
      if (slotIndex != null && slotIndex >= 0 && slotIndex <= prev.length && prev.length < 4) {
        const next = [...prev];
        next.splice(Math.min(slotIndex, next.length), 0, pane);
        return next.slice(0, 4);
      }
      return [...prev, pane].slice(0, 4);
    });
    setStageMode("workspace");
  }, []);

  const setAssistantSubTab = useCallback((paneId, subTab) => {
    setOpenPanes((prev) =>
      prev.map((p) => (p.id === paneId ? { ...p, subTab } : p))
    );
  }, []);

  const dockGraphToWorkspace = useCallback(() => {
    placeGraphPane(0);
  }, [placeGraphPane]);

  const dropPathIntoSlot = useCallback(
    (path, slotIndex) => {
      openFilePane(path, slotIndex);
    },
    [openFilePane]
  );

  const toggleSpanRow = useCallback((id) => {
    setOpenPanes((prev) =>
      prev.map((p) => (p.id === id ? { ...p, spanRow: !p.spanRow } : p))
    );
  }, []);

  const openBookmark = useCallback(
    (b) => {
      const segs = segmentsFromPath(b.path);
      const focus = b.kind === "dir" ? b.path : pathKey(segs.slice(0, -1));
      setFocusPath(focus);
      setOverrides({});
      setExpanded((prev) => {
        let next = expandAncestors(prev, segmentsFromPath(focus));
        next = new Set(next);
        next.add(focus);
        if (b.kind === "dir") next.add(b.path);
        return next;
      });
      setSelectedPath(b.path);
      setSelectedSegments(segs);
      setSelectedKind(b.kind);
      setInspectorCollapsed(false);
      if (b.kind === "file") openFilePane(b.path);
    },
    [openFilePane]
  );

  const onSelect = useCallback((path, segments, kind) => {
    setSelectedPath(path);
    setSelectedSegments(segments);
    setSelectedKind(kind);
  }, []);

  const onFocus = useCallback((path, { expand = true } = {}) => {
    setFocusPath(path ?? "");
    setOverrides({});
    if (expand) {
      setExpanded((prev) => {
        const next = new Set(prev);
        next.add(path ?? "");
        return next;
      });
    }
  }, []);

  const onFocusRoot = useCallback(() => {
    onFocus("");
    setExpanded(new Set([""]));
    setPageByPath({});
  }, [onFocus]);

  const onToggleExpand = useCallback((path, forceOpen = false) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (forceOpen) next.add(path);
      else if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const onToggleSubtree = useCallback(
    (path) => {
      const segs = segmentsFromPath(path ?? "");
      const node = findNode(tree, segs);
      if (!node || node.kind !== "dir") return;
      const paths = collectDirPathsUnder(node, segs);
      setExpanded((prev) => {
        const next = new Set(prev);
        const fullyExpanded = paths.length > 0 && paths.every((p) => prev.has(p));
        if (fullyExpanded) {
          for (const p of paths) next.delete(p);
        } else {
          next.add("");
          for (const p of paths) next.add(p);
        }
        return next;
      });
    },
    [tree]
  );

  const onToggleSiblingDirs = useCallback(
    (path) => {
      const siblingPaths = collectSiblingDirPaths(tree, path ?? "");
      if (!siblingPaths.length) return;
      setExpanded((prev) => {
        const next = new Set(prev);
        const allOpen = siblingPaths.every((p) => prev.has(p));
        if (allOpen) {
          for (const p of siblingPaths) {
            next.delete(p);
            for (const q of next) {
              if (q.startsWith(p + "/")) next.delete(q);
            }
          }
        } else {
          next.add("");
          for (const p of siblingPaths) next.add(p);
        }
        return next;
      });
    },
    [tree]
  );

  const onHide = useCallback((path) => {
    setHidden((prev) => new Set(prev).add(path));
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const p of next) {
        if (p === path || p.startsWith(path + "/")) next.delete(p);
      }
      return next;
    });
  }, []);

  const onHidePaths = useCallback((paths) => {
    const list = (paths || []).filter((p) => p != null && p !== "");
    if (!list.length) return;
    setHidden((prev) => {
      const next = new Set(prev);
      for (const p of list) next.add(p);
      return next;
    });
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const path of list) {
        for (const p of [...next]) {
          if (p === path || p.startsWith(path + "/")) next.delete(p);
        }
      }
      return next;
    });
  }, []);

  const onUnhide = useCallback((path) => {
    setHidden((prev) => {
      const next = new Set(prev);
      next.delete(path);
      return next;
    });
  }, []);

  const onMore = useCallback((parentPathKey, page) => {
    setPageByPath((prev) => ({ ...prev, [parentPathKey]: page }));
  }, []);

  function revealHit(hit) {
    const focus =
      hit.kind === "dir" ? hit.path : pathKey(hit.segments.slice(0, -1));
    setFocusPath(focus);
    setOverrides({});
    setExpanded((prev) => {
      let next = expandAncestors(prev, segmentsFromPath(focus));
      next = new Set(next);
      next.add(focus);
      if (hit.kind === "dir") next.add(hit.path);
      return next;
    });
    setSelectedPath(hit.path);
    setSelectedSegments(hit.segments);
    setSelectedKind(hit.kind);
    setInspectorCollapsed(false);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.dispatchEvent(
          new CustomEvent("codebase-graph-fit", {
            detail: { mode: "center", path: hit.path ?? "" },
          })
        );
      });
    });
  }

  /** Reveal a path on the graph (from palette or inspector title double-click). */
  const jumpToFile = useCallback((path, name, kind = "file") => {
    if (path == null) return;
    const segs = segmentsFromPath(path);
    revealHit({
      path,
      name: name || segs[segs.length - 1] || path,
      kind: kind === "dir" ? "dir" : "file",
      segments: segs,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- revealHit is stable enough for this UI action
  }, []);

  const openInGraphFromTree = useCallback(
    (path, segments, kind, { notify = true } = {}) => {
      const segs = segments || segmentsFromPath(path ?? "");
      const name = segs[segs.length - 1] || rootName;
      const hitKind = kind === "dir" ? "dir" : "file";
      if (graphMode !== "files") clearStructuralState();
      revealHit({
        path: path ?? "",
        name,
        kind: hitKind,
        segments: segs,
      });
      setStageMode("graph");
      if (notify) {
        showToast(`Opened “${name}” on graph`);
      }
    },
    [rootName, graphMode, clearStructuralState, showToast]
  );

  const addToWorkspaceFromTree = useCallback(
    (path, name, kind = "file", { notify = true } = {}) => {
      if (kind === "dir") {
        openInGraphFromTree(path, segmentsFromPath(path ?? ""), "dir", { notify: false });
        if (notify) showToast(`Focused “${name || path || rootName}” on graph`);
        return;
      }
      if (!path) return;
      openFilePane(path);
      if (notify) showToast(`Added “${name || path.split("/").pop()}” to workspace`);
    },
    [openFilePane, openInGraphFromTree, showToast, rootName]
  );

  function toggleTheme() {
    const root = document.documentElement;
    const current = root.getAttribute("data-theme");
    const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    let next;
    if (!current) next = systemDark ? "light" : "dark";
    else if (current === "light") next = "dark";
    else next = "light";
    root.setAttribute("data-theme", next);
    localStorage.setItem("codebase-graph-theme", next);
  }

  useEffect(() => {
    function onKey(e) {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (e.key === "/" && !mod) {
        const t = e.target;
        const tag = t?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || t?.isContentEditable) return;
        e.preventDefault();
        setPaletteOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const paletteCommands = useMemo(
    () => [
      {
        id: "document-missing",
        label: "Document missing notes (LLM)",
        keywords: "document notes llm granite bulk",
        run: () => {
          documentJob.runDocument({ mode: "missing" }).catch(() => {});
        },
      },
      {
        id: "document-all",
        label: "Document all unlocked (LLM)",
        keywords: "document notes llm all overwrite",
        run: () => {
          documentJob.runDocument({ mode: "all" }).catch(() => {});
        },
      },
      {
        id: "document-update",
        label: "Update existing documentation notes (LLM)",
        keywords: "update notes llm document revise",
        run: () => {
          documentJob.runDocument({ mode: "update" }).catch(() => {});
        },
      },
      {
        id: "document-focus",
        label: focusPath
          ? `Document missing under ${focusPath}`
          : "Document missing under focus folder",
        keywords: "document directory folder focus llm",
        run: () => {
          if (!focusPath) return;
          documentJob.runDocument({ mode: "missing", directory: focusPath }).catch(() => {});
        },
      },
      {
        id: "pack",
        label: "Pack graph into frame",
        keywords: "pack fit layout",
        run: () => {
          setPackToFrame(true);
          setStageMode("graph");
        },
      },
      {
        id: "window",
        label: "Fit graph to window",
        keywords: "window fit zoom",
        run: () => {
          setFitToWindow(false);
          setStageMode("graph");
          requestAnimationFrame(() => {
            window.dispatchEvent(new CustomEvent("codebase-graph-fit", { detail: { mode: "window" } }));
          });
        },
      },
      {
        id: "fit",
        label: "Readable zoom (Fit)",
        keywords: "fit legible zoom",
        run: () => {
          setFitToWindow(false);
          setStageMode("graph");
          requestAnimationFrame(() => {
            window.dispatchEvent(new CustomEvent("codebase-graph-fit", { detail: { mode: "legible" } }));
          });
        },
      },
      {
        id: "reset-layout",
        label: "Reset node positions",
        keywords: "reset layout clear",
        run: () => setOverrides({}),
      },
      {
        id: "focus-root",
        label: "Focus repository root",
        keywords: "root home",
        run: () => onFocusRoot(),
      },
      {
        id: "stage-graph",
        label: "Switch to Graph",
        keywords: "graph view",
        run: () => setStageMode("graph"),
      },
      {
        id: "stage-workspace",
        label: "Switch to Workspace",
        keywords: "workspace panes",
        run: () => setStageMode("workspace"),
      },
      {
        id: "settings",
        label: "Open settings",
        keywords: "settings ai",
        run: () => setSettingsOpen(true),
      },
      {
        id: "theme",
        label: "Toggle theme",
        keywords: "dark light theme",
        run: () => toggleTheme(),
      },
      {
        id: "dock",
        label: "Dock graph into workspace",
        keywords: "dock pane",
        run: () => dockGraphToWorkspace(),
      },
    ],
    [onFocusRoot, dockGraphToWorkspace, documentJob.runDocument, focusPath]
  );

  const focusSegs = segmentsFromPath(focusPath);
  const crumbs = useMemo(() => {
    const parts = [{ label: rootName, path: "", segments: [] }];
    focusSegs.forEach((name, i) => {
      const segs = focusSegs.slice(0, i + 1);
      parts.push({ label: name, path: pathKey(segs), segments: segs });
    });
    return parts;
  }, [rootName, focusPath]);

  if (error) {
    return (
      <div className="boot-error">
        <h1>Failed to load</h1>
        <p>{error}</p>
        <p className="muted">
          Run <code>python generate.py --root &lt;repo&gt;</code> then{" "}
          <code>python server.py</code> (and <code>npm run dev</code> for the UI).
        </p>
      </div>
    );
  }

  if (!tree) {
    return (
      <div className="boot-error">
        <p>Loading graph…</p>
      </div>
    );
  }

  const graphProps = {
    tree,
    expanded,
    hidden,
    pageByPath,
    selectedPath,
    focusPath,
    rootName,
    spacingX,
    spacingY,
    maxDepthBelow,
    overrides,
    onOverridesChange: setOverrides,
    onSelect,
    onToggleExpand,
    onFocus,
    onMore,
    onOpenFile: (path) => openFilePane(path, null, { stayOnGraph: true }),
    onJumpToFile: jumpToFile,
    fitToWindow,
    onFitToWindowChange: setFitToWindow,
    packToFrame,
    onPackToFrameChange: setPackToFrame,
    onSpacingXChange: setSpacingX,
    onSpacingYChange: setSpacingY,
    onMaxDepthChange: setMaxDepthBelow,
    onSaveLayoutPreset: () => {
      const next = saveUiSettings({
        ...uiSettings,
        layoutPreset: { spacingX, spacingY, maxDepthBelow },
      });
      setUiSettings(next);
    },
    onResetLayoutPreset: () => {
      setSpacingX(1.2);
      setSpacingY(1.1);
      setMaxDepthBelow(2);
      setOverrides({});
    },
    onResetOverrides: () => setOverrides({}),
    onDock: dockGraphToWorkspace,
    onFocusRoot,
    onHidePaths,
    onUnhide,
    onUnhideAll: () => setHidden(new Set()),
    inspectorCollapsed,
    searchItems: flatIndex,
    onRevealHit: revealHit,
    relationEdges,
    structuralGraph,
    structuralLoading,
    structuralError,
    structuralPendingPath: graphMode !== "files" && selectedKind === "file" ? selectedPath : "",
    structuralOriginFocus,
    onExitToOrigin: exitStructuralToOrigin,
    onExitToCurrentFile: exitStructuralToCurrentFile,
  };

  return (
    <div
      ref={appShellRef}
      className={`app cg-app${leftRailCollapsed ? " left-collapsed" : ""}${
        inspectorCollapsed ? " inspector-collapsed" : ""
      }`}
      style={{ "--inspector-width": `${inspectorWidth}px` }}
    >
      <TopBar
        rootName={rootName}
        crumbs={crumbs}
        stageMode={stageMode}
        onStageMode={setStageMode}
        stats={stats}
        generatedAt={generatedAt}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleTheme={toggleTheme}
        notifications={notifications}
        notifyOpen={notifyOpen}
        onNotifyOpenChange={handleNotifyOpenChange}
        onNotifyDismiss={dismissNotification}
        onNotifyClear={clearNotifications}
        onCrumb={(c) => {
          onFocus(c.path);
          onSelect(c.path, c.segments, "dir");
        }}
      />

      <div className="cg-body">
        <LeftRail
          tree={tree}
          rootName={rootName}
          expanded={expanded}
          selectedPath={selectedPath}
          bookmarks={bookmarks}
          collapsed={leftRailCollapsed}
          onCollapsedChange={setLeftRailCollapsed}
          onToggleExpand={onToggleExpand}
          onToggleSubtree={onToggleSubtree}
          onToggleSiblingDirs={onToggleSiblingDirs}
          onSelect={onSelect}
          onFocus={onFocus}
          onOpenInGraph={openInGraphFromTree}
          onAddToWorkspace={addToWorkspaceFromTree}
          onOpenBookmark={openBookmark}
          onRemoveBookmark={removeBookmark}
          onAddBookmark={addBookmark}
        />

        <section className="stage cg-stage" aria-label="Stage">
          {stageMode === "workspace" && (
            <div className="cg-workspace-tools" role="group" aria-label="Workspace">
              <button
                type="button"
                className="text-btn"
                onClick={() => placeGraphPane()}
                disabled={openPanes.some((p) => p.kind === "graph") || openPanes.length >= 4}
                title="Add the directory graph as a pane"
              >
                Add graph
              </button>
              <button
                type="button"
                className="text-btn"
                onClick={() => placeAssistantPane()}
                disabled={openPanes.some((p) => p.kind === "assistant") || openPanes.length >= 4}
                title="Add Ask & Notes as a pane"
              >
                Add Ask/Notes
              </button>
              {openPanes.length > 0 && (
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    setOpenPanes([]);
                    setActivePaneId(null);
                  }}
                >
                  Close all
                </button>
              )}
            </div>
          )}

          {stageMode === "graph" ? (
            <GraphView {...graphProps} showDock />
          ) : (
            <FileWorkspace
              panes={openPanes}
              activeId={activePaneId}
              onActivate={activatePane}
              onClose={closePane}
              onOpenInInspector={openPathInInspector}
              onDropPath={dropPathIntoSlot}
              onPlaceGraph={placeGraphPane}
              onPlaceAssistant={placeAssistantPane}
              onToggleSpanRow={toggleSpanRow}
              renderGraph={() => <GraphView {...graphProps} showDock={false} />}
              assistantProps={{
                contextPath: selectedPath ?? "",
                contextKind: selectedKind || "dir",
                displayName:
                  selectedPath === "" || selectedPath == null
                    ? rootName
                    : selectedPath.split("/").pop(),
                fileContent: "",
                notes,
                onNotesChange: setNotes,
                chats,
                onChatsChange: persistChats,
                onRefreshChats: refreshChats,
                onSubTabChange: setAssistantSubTab,
                rootPath,
                rootName,
                gitRef,
                focusPath,
                openFilePaths: openPanes.filter((p) => p.kind === "file" && p.path).map((p) => p.path),
                tree,
              }}
            />
          )}
        </section>

        <Inspector
          tree={tree}
          rootName={rootName}
          selectedPath={selectedPath}
          selectedSegments={selectedSegments}
          selectedKind={selectedKind}
          notes={notes}
          onNotesChange={setNotes}
          chats={chats}
          onChatsChange={persistChats}
          onRefreshChats={refreshChats}
          gitRef={gitRef}
          hidden={hidden}
          onHide={onHide}
          onUnhide={onUnhide}
          onToggleExpand={onToggleExpand}
          expanded={expanded}
          onFocus={onFocus}
          collapsed={inspectorCollapsed}
          onCollapsedChange={setInspectorCollapsed}
          width={inspectorWidth}
          onWidthChange={onInspectorWidthChange}
          isBookmarked={isBookmarked(selectedPath)}
          onToggleBookmark={() => {
            const name =
              selectedPath === "" || selectedPath == null
                ? rootName
                : selectedPath.split("/").pop();
            toggleBookmark(selectedPath, name, selectedKind);
          }}
          onOpenInWorkspace={openFilePane}
          onOpenSettings={() => setSettingsOpen(true)}
          enableFileOutline={Boolean(uiSettings.enableFileOutline && uiSettings.fileOutlineAvailable)}
          onSelectPath={openPathInInspector}
          rootPath={rootPath}
          focusPath={focusPath}
          openFilePaths={openPanes.filter((p) => p.kind === "file" && p.path).map((p) => p.path)}
          graphMode={graphMode}
          structuralOriginFocus={structuralOriginFocus}
          onShowOnGraph={showStructuralOnGraph}
          onExitToOrigin={exitStructuralToOrigin}
          onExitToCurrentFile={exitStructuralToCurrentFile}
          onJumpToFile={jumpToFile}
          onOpenSymbolPath={openSymbolPath}
          onShowTraceOnGraph={showTraceOnGraph}
          pendingFocusSymbol={pendingFocusSymbol}
          onPendingFocusSymbolConsumed={() => setPendingFocusSymbol(null)}
        />
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        flatIndex={flatIndex}
        commands={paletteCommands}
        onRevealPath={(item) => revealHit(item)}
        onOpenFile={(path) => openFilePane(path)}
        onRunCommand={(cmd) => cmd.run?.()}
        onOpenSymbol={openSymbolPath}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        crgJob={crgJob}
        documentJob={documentJob}
        focusPath={focusPath}
        onNotesChange={setNotes}
        onChatsChange={persistChats}
        onRefreshChats={refreshChats}
        onApplyServerChats={applyServerChats}
        onGraphReload={reloadGraph}
        onWorkspaceReload={() => reloadGraph({ remount: true })}
        onSaved={({ ui }) => {
          if (ui) setUiSettings(ui);
        }}
      />

    </div>
  );
}
