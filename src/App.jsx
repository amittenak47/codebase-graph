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
import BookmarkBar from "./components/BookmarkBar";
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
  const [autoFit, setAutoFit] = useState(true);
  const [fitToWindow, setFitToWindow] = useState(false);
  const [packToFrame, setPackToFrame] = useState(false);
  const [selectedPath, setSelectedPath] = useState("");
  const [selectedSegments, setSelectedSegments] = useState([]);
  const [selectedKind, setSelectedKind] = useState("dir");
  const [query, setQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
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

  const searchHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits = [];
    for (const item of flatIndex) {
      if (`${item.name} ${item.path}`.toLowerCase().includes(q)) hits.push(item);
      if (hits.length >= 40) break;
    }
    return hits;
  }, [flatIndex, query]);

  useEffect(() => {
    setSearchIndex(0);
  }, [query]);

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
      setAutoFit(true);
    },
    [selectedPath, selectedKind, rootPath, graphMode, focusPath]
  );

  const clearStructuralState = useCallback(() => {
    setGraphMode("files");
    setStructuralGraph(null);
    setStructuralLoading(false);
    setStructuralError("");
    setStructuralOriginFocus(null);
    setAutoFit(true);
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
        setAutoFit(true);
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

  function revealHit(hit, { keepQuery = false, queryText = "" } = {}) {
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
    if (keepQuery) {
      setQuery(queryText || hit.name || hit.path || "");
      setSearchIndex(0);
    } else {
      setQuery("");
    }
  }

  /** Double-click a file: fill path search and jump to it. */
  const jumpToFile = useCallback((path, name, kind = "file") => {
    if (path == null) return;
    const segs = segmentsFromPath(path);
    revealHit(
      {
        path,
        name: name || segs[segs.length - 1] || path,
        kind: kind === "dir" ? "dir" : "file",
        segments: segs,
      },
      { keepQuery: true, queryText: name || segs[segs.length - 1] || path }
    );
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

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <div className="brand-text">
            <span className="brand-title">{rootName}</span>
            <span className="brand-subtitle">Codebase Graph</span>
          </div>
        </div>

        <nav className="breadcrumb" aria-label="Focus path">
          {crumbs.map((c, i) => (
            <span key={c.path + i} className="crumb-wrap">
              {i > 0 && <span className="crumb-sep">/</span>}
              <button
                type="button"
                className={`crumb${i === crumbs.length - 1 ? " is-current" : ""}`}
                onClick={() => {
                  onFocus(c.path);
                  onSelect(c.path, c.segments, "dir");
                }}
              >
                {c.label}
              </button>
            </span>
          ))}
        </nav>

        <div className="topbar-actions">
          <label className="search">
            <span className="search-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
                <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </span>
            <input
              type="search"
              placeholder="Search paths…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSearchIndex((i) => Math.min(searchHits.length - 1, i + 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSearchIndex((i) => Math.max(0, i - 1));
                } else if (e.key === "Enter" && searchHits[searchIndex]) {
                  revealHit(searchHits[searchIndex]);
                } else if (e.key === "Escape") {
                  setQuery("");
                }
              }}
              autoComplete="off"
              spellCheck={false}
            />
            <kbd className="search-kbd">/</kbd>
          </label>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setSettingsOpen(true)}
            title="AI settings"
            aria-label="AI settings"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
          <button
            type="button"
            className="icon-btn theme-toggle"
            onClick={toggleTheme}
            title="Toggle theme"
            aria-label="Toggle theme"
          >
            <svg className="icon-moon" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M21 14.3A9 9 0 1 1 9.7 3 7.2 7.2 0 0 0 21 14.3Z"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <svg className="icon-sun" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="1.75" />
              <path
                d="M12 2v2.5M12 19.5V22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M2 12h2.5M19.5 12H22M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </header>

      <div className={`main${inspectorCollapsed ? " inspector-collapsed" : ""}`}>
        <section className="stage" aria-label="Graph">
          <div className="stage-toolbar">
            <div className="stage-toolbar-left">
              <div className="view-toggle" role="group" aria-label="Stage view">
                <button
                  type="button"
                  className={`text-btn${stageMode === "graph" ? " accent" : ""}`}
                  onClick={() => setStageMode("graph")}
                >
                  Graph
                </button>
                <button
                  type="button"
                  className={`text-btn${stageMode === "workspace" ? " accent" : ""}`}
                  onClick={() => setStageMode("workspace")}
                  title="Multi-pane workspace (files + docked graph)"
                >
                  Workspace{openPanes.length ? ` (${openPanes.length})` : ""}
                </button>
              </div>
              <p className="stage-meta" title={stats ? `generated ${generatedAt || "—"}` : ""}>
                {stats ? `${stats.dirs} dirs · ${stats.files} files` : "—"}
                {hidden.size > 0 ? ` · ${hidden.size} hidden` : ""}
              </p>
            </div>

            <div className="stage-toolbar-tools">
              {stageMode === "workspace" && (
                <div className="tool-cluster" role="group" aria-label="Workspace">
                  <span className="tool-cluster-label">Panes</span>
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
            </div>
          </div>

          <BookmarkBar
            bookmarks={bookmarks}
            selectedPath={selectedPath}
            onOpen={openBookmark}
            onRemove={removeBookmark}
          />

          {stageMode === "graph" ? (
            <GraphView
              tree={tree}
              expanded={expanded}
              hidden={hidden}
              pageByPath={pageByPath}
              selectedPath={selectedPath}
              focusPath={focusPath}
              rootName={rootName}
              spacingX={spacingX}
              spacingY={spacingY}
              maxDepthBelow={maxDepthBelow}
              overrides={overrides}
              onOverridesChange={setOverrides}
              onSelect={onSelect}
              onToggleExpand={onToggleExpand}
              onFocus={onFocus}
              onMore={onMore}
            onOpenFile={(path) => openFilePane(path, null, { stayOnGraph: true })}
            onJumpToFile={jumpToFile}
            autoFit={autoFit}
            onAutoFitChange={setAutoFit}
            fitToWindow={fitToWindow}
            onFitToWindowChange={setFitToWindow}
            packToFrame={packToFrame}
            onPackToFrameChange={setPackToFrame}
            onSpacingXChange={setSpacingX}
            onSpacingYChange={setSpacingY}
            onMaxDepthChange={setMaxDepthBelow}
            onResetOverrides={() => setOverrides({})}
            onDock={dockGraphToWorkspace}
            showDock={stageMode === "graph"}
            onFocusRoot={onFocusRoot}
            onHidePaths={onHidePaths}
            onUnhide={onUnhide}
            onUnhideAll={() => setHidden(new Set())}
            inspectorCollapsed={inspectorCollapsed}
            searchItems={flatIndex}
            onRevealHit={revealHit}
            relationEdges={relationEdges}
            structuralGraph={structuralGraph}
            structuralLoading={structuralLoading}
            structuralError={structuralError}
            structuralPendingPath={
              graphMode !== "files" && selectedKind === "file" ? selectedPath : ""
            }
            structuralOriginFocus={structuralOriginFocus}
            onExitToOrigin={exitStructuralToOrigin}
            onExitToCurrentFile={exitStructuralToCurrentFile}
          />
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
              renderGraph={() => (
                <GraphView
                  tree={tree}
                  expanded={expanded}
                  hidden={hidden}
                  pageByPath={pageByPath}
                  selectedPath={selectedPath}
                  focusPath={focusPath}
                  rootName={rootName}
                  spacingX={spacingX}
                  spacingY={spacingY}
                  maxDepthBelow={maxDepthBelow}
                  overrides={overrides}
                  onOverridesChange={setOverrides}
                  onSelect={onSelect}
                  onToggleExpand={onToggleExpand}
                  onFocus={onFocus}
                  onMore={onMore}
                  onOpenFile={(path) => openFilePane(path, null, { stayOnGraph: true })}
                  onJumpToFile={jumpToFile}
                  autoFit={autoFit}
                  onAutoFitChange={setAutoFit}
                  fitToWindow={fitToWindow}
                  onFitToWindowChange={setFitToWindow}
                  packToFrame={packToFrame}
                  onPackToFrameChange={setPackToFrame}
                  onSpacingXChange={setSpacingX}
                  onSpacingYChange={setSpacingY}
                  onMaxDepthChange={setMaxDepthBelow}
                  onResetOverrides={() => setOverrides({})}
                  onDock={dockGraphToWorkspace}
                  showDock={false}
                  onFocusRoot={onFocusRoot}
                  onHidePaths={onHidePaths}
                  onUnhide={onUnhide}
                  onUnhideAll={() => setHidden(new Set())}
                  inspectorCollapsed={inspectorCollapsed}
                  searchItems={flatIndex}
                  onRevealHit={revealHit}
                  relationEdges={relationEdges}
                  structuralGraph={structuralGraph}
                  structuralLoading={structuralLoading}
                  structuralError={structuralError}
                  structuralPendingPath={
                    graphMode !== "files" && selectedKind === "file" ? selectedPath : ""
                  }
                  structuralOriginFocus={structuralOriginFocus}
                  onExitToOrigin={exitStructuralToOrigin}
                  onExitToCurrentFile={exitStructuralToCurrentFile}
                />
              )}
            />
          )}

          {query.trim() && searchHits.length > 0 && (
            <div className="search-results">
              {searchHits.map((h, i) => (
                <button
                  key={h.path + h.name}
                  type="button"
                  className={`search-item${i === searchIndex ? " is-active" : ""}`}
                  onClick={() => revealHit(h)}
                >
                  <span className="search-item-name">
                    {h.name} <span className="muted">· {h.kind}</span>
                  </span>
                  <span className="search-item-path">{h.path || rootName}</span>
                </button>
              ))}
            </div>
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
        />
      </div>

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
