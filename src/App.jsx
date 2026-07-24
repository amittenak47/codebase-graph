import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchData, fetchNotes, fetchChats, fetchCrgRelations, fetchCrgImpact, fetchCrgQuery } from "./api";
import GraphView from "./graph/GraphView";
import {
  buildFlatIndex,
  expandAncestors,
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
import { emptyChats } from "./chats";
import { loadUiSettings } from "./uiSettings";
import { buildStructuralGraph, toRelPath } from "./structuralGraph";

export default function App() {
  const [tree, setTree] = useState(null);
  const [rootName, setRootName] = useState("repo");
  const [rootPath, setRootPath] = useState("");
  const [stats, setStats] = useState(null);
  const [generatedAt, setGeneratedAt] = useState("");
  const [notes, setNotes] = useState({});
  const [chats, setChats] = useState(() => emptyChats());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(() => new Set([""]));
  const [hidden, setHidden] = useState(() => new Set());
  const [pageByPath, setPageByPath] = useState({});
  const [focusPath, setFocusPath] = useState("");
  const [overrides, setOverrides] = useState({});
  const [spacingX, setSpacingX] = useState(1.2);
  const [spacingY, setSpacingY] = useState(1.1);
  const [maxDepthBelow, setMaxDepthBelow] = useState(2);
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
    return Number.isFinite(raw) && raw >= 280 ? Math.min(900, raw) : 440;
  });
  const [bookmarks, setBookmarks] = useState([]);
  const [stageMode, setStageMode] = useState("graph"); // 'graph' | 'workspace'
  const [openPanes, setOpenPanes] = useState([]); // { id, kind: 'file'|'graph', path?, spanRow? }[]
  const [activePaneId, setActivePaneId] = useState(null);
  const [uiSettings, setUiSettings] = useState(() => loadUiSettings());
  const [relationEdges, setRelationEdges] = useState([]);
  const [graphMode, setGraphMode] = useState("files"); // files | impact | relations
  const [structuralGraph, setStructuralGraph] = useState(null);
  const [structuralLoading, setStructuralLoading] = useState(false);
  const [structuralError, setStructuralError] = useState("");
  /** Directory focus when Impact/Relations graph view was first entered. */
  const [structuralOriginFocus, setStructuralOriginFocus] = useState(null);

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
    ])
      .then(([data, n, c]) => {
        setTree(data.tree);
        setRootName(data.root_name || data.tree?.name || "repo");
        setRootPath(data.root_path || "");
        setStats(data.stats);
        setGeneratedAt(data.generated_at || "");
        setNotes(n);
        setChats(c?.byPath ? c : emptyChats());
        document.title = `${data.root_name || "Repo"} · Codebase Graph`;
        const key = data.root_name || data.tree?.name || "repo";
        setBookmarks(loadBookmarks(key));
      })
      .catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    if (!rootName) return;
    saveBookmarks(rootName, bookmarks);
  }, [bookmarks, rootName]);

  useEffect(() => {
    localStorage.setItem("codebase-graph-inspector-width", String(inspectorWidth));
  }, [inspectorWidth]);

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
          callers: { results: callers },
          callees: { results: callees },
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

  const onFocus = useCallback((path) => {
    setFocusPath(path ?? "");
    setOverrides({});
    setExpanded((prev) => {
      const next = new Set(prev);
      next.add(path ?? "");
      return next;
    });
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
    [onFocusRoot, dockGraphToWorkspace]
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
          onSelect={onSelect}
          onFocus={onFocus}
          onOpenBookmark={openBookmark}
          onRemoveBookmark={removeBookmark}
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
              onToggleSpanRow={toggleSpanRow}
              renderGraph={() => <GraphView {...graphProps} showDock={false} />}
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
          onChatsChange={setChats}
          hidden={hidden}
          onHide={onHide}
          onUnhide={onUnhide}
          onToggleExpand={onToggleExpand}
          expanded={expanded}
          onFocus={onFocus}
          collapsed={inspectorCollapsed}
          onCollapsedChange={setInspectorCollapsed}
          width={inspectorWidth}
          onWidthChange={setInspectorWidth}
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
          graphMode={graphMode}
          structuralOriginFocus={structuralOriginFocus}
          onShowOnGraph={showStructuralOnGraph}
          onExitToOrigin={exitStructuralToOrigin}
          onExitToCurrentFile={exitStructuralToCurrentFile}
          onJumpToFile={jumpToFile}
          onOpenSymbolPath={openSymbolPath}
          onShowTraceOnGraph={showTraceOnGraph}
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
        onSaved={({ ui }) => {
          if (ui) setUiSettings(ui);
        }}
      />
    </div>
  );
}
