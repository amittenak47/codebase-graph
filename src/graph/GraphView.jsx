import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  NODE_H,
  NODE_W,
  layoutVisible,
  layoutStructuralGraph,
  collectVisible,
  parentPath,
} from "./layout";

const ANIM_MS = 420;
const DBL_MS = 320;
const DBL_MOVE_PX = 6;

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function boundsFromLayout(layout, nodeSubset = null) {
  if (nodeSubset?.length) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodeSubset) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + NODE_W);
      maxY = Math.max(maxY, n.y + NODE_H);
    }
    if (!Number.isFinite(minX)) return null;
    const pad = 56;
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  }
  if (layout?.minX != null && layout?.maxX != null) {
    return {
      minX: layout.minX,
      minY: layout.minY ?? 0,
      maxX: layout.maxX,
      maxY: layout.maxY ?? layout.height,
    };
  }
  return {
    minX: 0,
    minY: 0,
    maxX: layout?.width || 1,
    maxY: layout?.height || 1,
  };
}

/** Frame world-space bounds inside the canvas (correctly handles non-zero minX/minY). */
function fitCamera(layout, wrapEl, nodeSubset = null, opts = {}) {
  const minZoom = opts.minZoom ?? 0.06;
  const maxZoom = opts.maxZoom ?? 1.35;
  if (!wrapEl) return { zoom: 1, pan: { x: 40, y: 40 } };
  const w = wrapEl.clientWidth || wrapEl.getBoundingClientRect().width;
  const h = wrapEl.clientHeight || wrapEl.getBoundingClientRect().height;
  if (w < 48 || h < 48) return { zoom: 1, pan: { x: 40, y: 40 } };
  const b = boundsFromLayout(layout, nodeSubset);
  if (!b) return { zoom: 1, pan: { x: 40, y: 40 } };
  const bw = Math.max(1, b.maxX - b.minX);
  const bh = Math.max(1, b.maxY - b.minY);
  const padX = Math.min(48, Math.max(16, w * 0.03));
  const padY = Math.min(48, Math.max(16, h * 0.03));
  const scaleX = (w - padX * 2) / bw;
  const scaleY = (h - padY * 2) / bh;
  const z = Math.min(maxZoom, Math.max(minZoom, Math.min(scaleX, scaleY)));
  return {
    zoom: z,
    pan: {
      x: (w - bw * z) / 2 - b.minX * z,
      y: (h - bh * z) / 2 - b.minY * z,
    },
  };
}

/** Focus neighborhood at a readable zoom — never shrink labels to fit the whole tree. */
function fitLegible(layout, wrapEl, focusPath = "") {
  const nodes = layout?.nodes || [];
  if (!nodes.length) return fitCamera(layout, wrapEl, null, { minZoom: 0.72, maxZoom: 1.2 });

  const focus =
    nodes.find((n) => n.role === "focus") ||
    nodes.find((n) => (n.path ?? "") === (focusPath ?? "")) ||
    nodes[0];
  const focusDepth = focus?.depth ?? 0;
  const neighborhood = nodes.filter((n) => {
    if (n.role === "focus" || n.role === "parent-stub") return true;
    if (focus && (n.path ?? "") === (focus.path ?? "")) return true;
    if (focus && n.depth != null && Math.abs(n.depth - focusDepth) <= 1) return true;
    return false;
  });
  const subset = neighborhood.length >= 2 ? neighborhood : nodes.slice(0, Math.min(24, nodes.length));
  return fitCamera(layout, wrapEl, subset, { minZoom: 0.72, maxZoom: 1.2 });
}

/** Prefer framing the expanded neighborhood; fall back to the full visible layout. */
function fitAfterStructuralChange(prev, next, wrapEl, { legible = false, focusPath = "" } = {}) {
  if (legible) return fitLegible(next, wrapEl, focusPath);
  if (!prev?.nodes?.length) return fitCamera(next, wrapEl);
  const prevIds = new Set(prev.nodes.map((n) => n.id));
  const newcomers = next.nodes.filter((n) => !prevIds.has(n.id));
  if (!newcomers.length) return fitCamera(next, wrapEl);

  const keep = new Set(newcomers.map((n) => n.id));
  for (const e of next.edges || []) {
    if (keep.has(e.to)) keep.add(e.from);
  }
  for (const n of next.nodes) {
    if (n.role === "focus" || n.role === "parent-stub") keep.add(n.id);
  }
  const subset = next.nodes.filter((n) => keep.has(n.id));
  if (subset.length >= next.nodes.length * 0.85) return fitCamera(next, wrapEl);
  return fitCamera(next, wrapEl, subset);
}

function edgesFor(nodes, edgeDefs) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return edgeDefs
    .map((e) => {
      const a = byId.get(e.from);
      const b = byId.get(e.to);
      if (!a || !b) return null;
      return {
        ...e,
        x1: a.x + NODE_W / 2,
        y1: a.y + NODE_H,
        x2: b.x + NODE_W / 2,
        y2: b.y,
        opacity: Math.min(a.opacity ?? 1, b.opacity ?? 1),
      };
    })
    .filter(Boolean);
}

export default function GraphView({
  tree,
  expanded,
  hidden,
  pageByPath,
  selectedPath,
  focusPath,
  rootName,
  spacingX,
  spacingY,
  overrides,
  onOverridesChange,
  onSelect,
  onToggleExpand,
  onFocus,
  onMore,
  onOpenFile,
  autoFit = true,
  onAutoFitChange,
  fitToWindow = false,
  onFitToWindowChange,
  onSpacingXChange,
  onSpacingYChange,
  onResetOverrides,
  onDock,
  showDock = false,
  onFocusRoot,
  onHidePaths,
  onUnhide,
  onUnhideAll,
  inspectorCollapsed = false,
  searchItems = [],
  onRevealHit,
  relationEdges = [],
  structuralGraph = null,
  structuralLoading = false,
  structuralError = "",
  structuralPendingPath = "",
  onExitStructuralView,
}) {
  const wrapRef = useRef(null);
  const [pan, setPan] = useState({ x: 40, y: 40 });
  const [zoom, setZoom] = useState(1);
  const panRef = useRef(pan);
  const zoomRef = useRef(zoom);
  const canvasDrag = useRef(null);
  const nodeDrag = useRef(null);
  const lastTap = useRef({ id: null, t: 0, x: 0, y: 0 });
  const didInitialFit = useRef(false);
  const autoFitRef = useRef(autoFit);
  const onAutoFitChangeRef = useRef(onAutoFitChange);
  const fitToWindowRef = useRef(fitToWindow);
  const onFitToWindowChangeRef = useRef(onFitToWindowChange);
  const workspaceDrag = useRef(null);
  const [wsDragLabel, setWsDragLabel] = useState(null);
  const [selectMode, setSelectMode] = useState(false);
  const [multiSelected, setMultiSelected] = useState(() => new Set());
  const [marquee, setMarquee] = useState(null); // { x1,y1,x2,y2 } in client coords relative to wrap
  const [graphQuery, setGraphQuery] = useState("");
  const [graphHitIdx, setGraphHitIdx] = useState(0);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const graphSearchRef = useRef(null);
  const marqueeRef = useRef(null);
  const selectModeRef = useRef(false);
  const displayNodesRef = useRef([]);
  const ignoreReleaseUntil = useRef(0);
  const nodePointerActive = useRef(false);
  const [displayNodes, setDisplayNodes] = useState([]);
  const [displayEdges, setDisplayEdges] = useState([]);
  const prevLayoutRef = useRef(null);
  const animRef = useRef(null);
  const cameraAnimRef = useRef(null);
  const focusRef = useRef(focusPath);

  useEffect(() => {
    autoFitRef.current = autoFit;
  }, [autoFit]);
  useEffect(() => {
    onAutoFitChangeRef.current = onAutoFitChange;
  }, [onAutoFitChange]);
  useEffect(() => {
    fitToWindowRef.current = fitToWindow;
  }, [fitToWindow]);
  useEffect(() => {
    onFitToWindowChangeRef.current = onFitToWindowChange;
  }, [onFitToWindowChange]);
  useEffect(() => {
    selectModeRef.current = selectMode;
  }, [selectMode]);
  useEffect(() => {
    displayNodesRef.current = displayNodes;
  }, [displayNodes]);

  useEffect(() => {
    panRef.current = pan;
  }, [pan]);
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    setMultiSelected(new Set());
  }, [focusPath]);

  const graphHits = useMemo(() => {
    const q = graphQuery.trim().toLowerCase();
    if (!q) return [];
    const hits = [];
    const visiblePaths = new Set(
      displayNodes
        .filter((n) => n.kind !== "more" && n.role !== "exit")
        .map((n) => n.path ?? "")
    );
    // Prefer currently visible nodes, then the rest of the tree
    const ranked = [...searchItems].sort((a, b) => {
      const av = visiblePaths.has(a.path ?? "") ? 0 : 1;
      const bv = visiblePaths.has(b.path ?? "") ? 0 : 1;
      return av - bv;
    });
    for (const item of ranked) {
      if (`${item.name} ${item.path}`.toLowerCase().includes(q)) {
        hits.push(item);
        if (hits.length >= 50) break;
      }
    }
    return hits;
  }, [graphQuery, searchItems, displayNodes]);

  useEffect(() => {
    setGraphHitIdx(0);
  }, [graphQuery]);

  const graphHitPaths = useMemo(() => new Set(graphHits.map((h) => h.path ?? "")), [graphHits]);

  function revealGraphHitAt(idx) {
    if (!graphHits.length) return;
    const i = ((idx % graphHits.length) + graphHits.length) % graphHits.length;
    setGraphHitIdx(i);
    onRevealHit?.(graphHits[i]);
  }

  function onGraphSearchKeyDown(e) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (!graphHits.length) return;
      const i = e.shiftKey
        ? (graphHitIdx - 1 + graphHits.length) % graphHits.length
        : graphHitIdx;
      onRevealHit?.(graphHits[i]);
      setGraphHitIdx(e.shiftKey ? i : (i + 1) % graphHits.length);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      revealGraphHitAt(graphHitIdx + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      revealGraphHitAt(graphHitIdx - 1);
    } else if (e.key === "Escape") {
      setGraphQuery("");
      graphSearchRef.current?.blur();
    }
  }

  const hiddenList = useMemo(() => {
    const paths = [...(hidden || [])].filter(Boolean).sort((a, b) => a.localeCompare(b));
    return paths.map((path) => ({
      path,
      name: path.split("/").pop() || path,
    }));
  }, [hidden]);

  useEffect(() => {
    if (!hiddenList.length) setHiddenOpen(false);
  }, [hiddenList.length]);

  function releaseCameraLocks() {
    if (performance.now() < ignoreReleaseUntil.current) return;
    if (nodePointerActive.current) return;
    if (autoFitRef.current && onAutoFitChangeRef.current) onAutoFitChangeRef.current(false);
    if (fitToWindowRef.current && onFitToWindowChangeRef.current) onFitToWindowChangeRef.current(false);
  }

  function cameraForLayout(layout, { focusChanged = false, prev = null } = {}) {
    if (autoFitRef.current) {
      return focusChanged || !prev
        ? fitLegible(layout, wrapRef.current, focusPath)
        : fitAfterStructuralChange(prev, layout, wrapRef.current, {
            legible: true,
            focusPath,
          });
    }
    if (fitToWindowRef.current) {
      return focusChanged || !prev
        ? fitCamera(layout, wrapRef.current)
        : fitAfterStructuralChange(prev, layout, wrapRef.current);
    }
    return null;
  }

  function clientToWorld(clientX, clientY) {
    const el = wrapRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const p = panRef.current;
    const z = zoomRef.current;
    return {
      x: (clientX - rect.left - p.x) / z,
      y: (clientY - rect.top - p.y) / z,
    };
  }

  function pathsInMarquee(box) {
    if (!box) return [];
    const x1 = Math.min(box.x1, box.x2);
    const y1 = Math.min(box.y1, box.y2);
    const x2 = Math.max(box.x1, box.x2);
    const y2 = Math.max(box.y1, box.y2);
    const a = clientToWorld(x1, y1);
    const b = clientToWorld(x2, y2);
    const left = Math.min(a.x, b.x);
    const top = Math.min(a.y, b.y);
    const right = Math.max(a.x, b.x);
    const bottom = Math.max(a.y, b.y);
    const out = [];
    for (const n of displayNodesRef.current) {
      if (n.kind === "more" || n.role === "exit" || n.role === "parent-stub") continue;
      if (n.path == null || n.path === "") continue;
      const nx2 = n.x + NODE_W;
      const ny2 = n.y + NODE_H;
      if (n.x < right && nx2 > left && n.y < bottom && ny2 > top) out.push(n.path);
    }
    return out;
  }

  function toggleMultiPath(path, additive) {
    if (path == null || path === "") return;
    setMultiSelected((prev) => {
      const next = new Set(additive ? prev : []);
      if (additive && prev.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function hideMultiSelected() {
    const paths = [...multiSelected];
    if (!paths.length) return;
    onHidePaths?.(paths);
    setMultiSelected(new Set());
  }

  const targetLayout = useMemo(() => {
    if (structuralGraph?.nodes?.length) {
      return layoutStructuralGraph(structuralGraph, { spacingX, spacingY });
    }
    const { nodes, edges } = collectVisible(tree, expanded, hidden, pageByPath, {
      focusPath,
      maxDepthBelow: 2,
      showParentStub: true,
    });
    return layoutVisible(nodes, edges, {
      spacingX,
      spacingY,
      overrides: {},
    });
  }, [structuralGraph, tree, expanded, hidden, pageByPath, focusPath, spacingX, spacingY]);

  const structuralKey = useMemo(
    () =>
      JSON.stringify({
        focusPath,
        spacingX,
        spacingY,
        expanded: [...expanded].sort(),
        hidden: [...hidden].sort(),
        pageByPath,
        structuralMode: structuralGraph?.mode || null,
        structuralIds: structuralGraph?.nodes?.map((n) => n.id) || null,
        ids: targetLayout.nodes.map((n) => n.id),
      }),
    [
      focusPath,
      spacingX,
      spacingY,
      expanded,
      hidden,
      pageByPath,
      structuralGraph,
      targetLayout.nodes,
    ]
  );

  const animateCameraTo = useCallback((to, duration = ANIM_MS) => {
    if (cameraAnimRef.current) cancelAnimationFrame(cameraAnimRef.current);
    const fromPan = { ...panRef.current };
    const fromZoom = zoomRef.current;
    const start = performance.now();
    const tick = (now) => {
      const t = easeInOutCubic(Math.min(1, (now - start) / duration));
      setZoom(lerp(fromZoom, to.zoom, t));
      setPan({
        x: lerp(fromPan.x, to.pan.x, t),
        y: lerp(fromPan.y, to.pan.y, t),
      });
      if (t < 1) cameraAnimRef.current = requestAnimationFrame(tick);
    };
    cameraAnimRef.current = requestAnimationFrame(tick);
  }, []);

  const applyFit = useCallback(
    (animate = false, mode = "auto") => {
      const run = () => {
        let cam;
        if (mode === "window") {
          cam = fitCamera(targetLayout, wrapRef.current);
        } else if (mode === "legible") {
          cam = fitLegible(targetLayout, wrapRef.current, focusPath);
        } else {
          cam =
            cameraForLayout(targetLayout, { focusChanged: true }) ||
            fitLegible(targetLayout, wrapRef.current, focusPath);
        }
        if (animate) animateCameraTo(cam);
        else {
          setZoom(cam.zoom);
          setPan(cam.pan);
        }
      };
      requestAnimationFrame(() => requestAnimationFrame(run));
    },
    [targetLayout, animateCameraTo, focusPath]
  );

  // Structural transition: fly-out exits, morph/keep survivors, appear entrants + camera fit
  useEffect(() => {
    const next = targetLayout;
    const prev = prevLayoutRef.current;
    if (animRef.current) cancelAnimationFrame(animRef.current);

    const focusChanged = focusRef.current !== focusPath;
    focusRef.current = focusPath;

    const applyOverrides = (nodes) =>
      nodes.map((n) => {
        const ov = overrides[n.id];
        return ov ? { ...n, x: ov.x, y: ov.y, opacity: n.opacity ?? 1, scale: n.scale ?? 1 } : n;
      });

    if (!prev || !prev.nodes?.length) {
      const nodes = applyOverrides(next.nodes.map((n) => ({ ...n, opacity: 1, scale: 1 })));
      setDisplayNodes(nodes);
      setDisplayEdges(edgesFor(nodes, next.edges));
      prevLayoutRef.current = next;
      const cam =
        cameraForLayout(next, { focusChanged: true }) ||
        fitLegible(next, wrapRef.current, focusPath);
      setZoom(cam.zoom);
      setPan(cam.pan);
      didInitialFit.current = true;
      return;
    }

    const prevMap = new Map(prev.nodes.map((n) => [n.id, n]));
    const nextMap = new Map(next.nodes.map((n) => [n.id, n]));
    const focusNode = next.nodes.find((n) => n.role === "focus") || next.nodes[0];
    const cx = focusNode ? focusNode.x + NODE_W / 2 : next.width / 2;
    const cy = focusNode ? focusNode.y + NODE_H / 2 : next.height / 2;

    // Exit targets: push away from focus center off-screen
    const exiting = prev.nodes
      .filter((n) => !nextMap.has(n.id))
      .map((n) => {
        const mx = n.x + NODE_W / 2 - cx;
        const my = n.y + NODE_H / 2 - cy;
        const len = Math.hypot(mx, my) || 1;
        const dist = Math.max(next.width, next.height) * 0.85;
        return {
          ...n,
          exitX: n.x + (mx / len) * dist,
          exitY: n.y + (my / len) * dist,
        };
      });

    const duration = focusChanged ? ANIM_MS + 80 : ANIM_MS;
    if (autoFitRef.current || fitToWindowRef.current) {
      ignoreReleaseUntil.current = performance.now() + duration + 120;
      const fitNow = () => {
        if (!autoFitRef.current && !fitToWindowRef.current) return;
        const cam = cameraForLayout(next, { focusChanged, prev });
        if (cam) animateCameraTo(cam, duration);
      };
      requestAnimationFrame(() => requestAnimationFrame(fitNow));
    }

    const start = performance.now();

    const tick = (now) => {
      const t = easeInOutCubic(Math.min(1, (now - start) / duration));

      const surviving = next.nodes.map((n) => {
        const p = prevMap.get(n.id);
        let x = n.x;
        let y = n.y;
        let opacity = 1;
        let scale = 1;
        if (!p) {
          // Appear from near focus / parent
          const fromX = cx - NODE_W / 2;
          const fromY = cy - NODE_H / 2;
          x = lerp(fromX, n.x, t);
          y = lerp(fromY, n.y, t);
          opacity = t;
          scale = 0.75 + 0.25 * t;
        } else {
          x = lerp(p.x, n.x, t);
          y = lerp(p.y, n.y, t);
        }
        const ov = overrides[n.id];
        if (ov) {
          x = ov.x;
          y = ov.y;
        }
        return { ...n, x, y, opacity, scale };
      });

      const flying = exiting.map((n) => ({
        ...n,
        x: lerp(n.x, n.exitX, t),
        y: lerp(n.y, n.exitY, t),
        opacity: 1 - t,
        scale: 1 - 0.25 * t,
        role: n.role || "exit",
      }));

      const mixed = [...surviving, ...flying];
      setDisplayNodes(mixed);
      // Only draw edges for surviving graph
      setDisplayEdges(edgesFor(surviving, next.edges));

      if (t < 1) {
        animRef.current = requestAnimationFrame(tick);
      } else {
        prevLayoutRef.current = next;
        setDisplayNodes(applyOverrides(next.nodes.map((n) => ({ ...n, opacity: 1, scale: 1 }))));
        setDisplayEdges(edgesFor(next.nodes, next.edges));
      }
    };

    animRef.current = requestAnimationFrame(tick);
    return () => {
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structuralKey]);

  useEffect(() => {
    if (!Object.keys(overrides).length) return;
    setDisplayNodes((nodes) =>
      nodes.map((n) => {
        const ov = overrides[n.id];
        return ov ? { ...n, x: ov.x, y: ov.y } : n;
      })
    );
  }, [overrides]);

  useEffect(() => {
    setDisplayEdges(edgesFor(displayNodes.filter((n) => (n.opacity ?? 1) > 0.05 && n.role !== "exit"), targetLayout.edges));
  }, [displayNodes, targetLayout.edges]);

  useEffect(() => {
    if (!didInitialFit.current && targetLayout.nodes.length) {
      didInitialFit.current = true;
      applyFit(false);
    }
  }, [targetLayout.nodes.length, applyFit]);

  const prevAutoFit = useRef(autoFit);
  useEffect(() => {
    const wasOn = prevAutoFit.current;
    prevAutoFit.current = autoFit;
    if (autoFit && !wasOn && didInitialFit.current) {
      if (fitToWindow) onFitToWindowChange?.(false);
      ignoreReleaseUntil.current = performance.now() + 200;
      applyFit(true, "legible");
    }
  }, [autoFit, fitToWindow, onFitToWindowChange, applyFit]);

  const prevFitToWindow = useRef(fitToWindow);
  useEffect(() => {
    const wasOn = prevFitToWindow.current;
    prevFitToWindow.current = fitToWindow;
    if (fitToWindow && !wasOn && didInitialFit.current) {
      if (autoFit) onAutoFitChange?.(false);
      ignoreReleaseUntil.current = performance.now() + 200;
      applyFit(true, "window");
    }
  }, [fitToWindow, autoFit, onAutoFitChange, applyFit]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    const onPointerDown = (ev) => {
      if (ev.target.closest(".node") || ev.target.closest(".graph-chrome")) return;
      if (nodePointerActive.current) return;

      if (selectModeRef.current || ev.shiftKey) {
        const box = { x1: ev.clientX, y1: ev.clientY, x2: ev.clientX, y2: ev.clientY, additive: ev.shiftKey };
        marqueeRef.current = box;
        setMarquee(box);
        el.setPointerCapture(ev.pointerId);
        return;
      }

      const p = panRef.current;
      canvasDrag.current = {
        id: ev.pointerId,
        ox: ev.clientX - p.x,
        oy: ev.clientY - p.y,
        startX: ev.clientX,
        startY: ev.clientY,
        moved: false,
      };
      el.classList.add("is-panning");
      el.setPointerCapture(ev.pointerId);
    };
    const onPointerMove = (ev) => {
      if (marqueeRef.current) {
        const box = {
          ...marqueeRef.current,
          x2: ev.clientX,
          y2: ev.clientY,
        };
        marqueeRef.current = box;
        setMarquee(box);
        return;
      }
      if (nodeDrag.current && nodeDrag.current.pointerId === ev.pointerId) {
        const z = zoomRef.current;
        const p = panRef.current;
        const rect = el.getBoundingClientRect();
        const x = (ev.clientX - rect.left - p.x) / z - nodeDrag.current.ox;
        const y = (ev.clientY - rect.top - p.y) / z - nodeDrag.current.oy;
        const dx = ev.clientX - nodeDrag.current.startX;
        const dy = ev.clientY - nodeDrag.current.startY;
        if (Math.hypot(dx, dy) > DBL_MOVE_PX) nodeDrag.current.moved = true;
        onOverridesChange({
          ...overrides,
          [nodeDrag.current.id]: { x, y },
        });
        return;
      }
      if (!canvasDrag.current || canvasDrag.current.id !== ev.pointerId) return;
      if (nodePointerActive.current) return;
      const dist = Math.hypot(
        ev.clientX - canvasDrag.current.startX,
        ev.clientY - canvasDrag.current.startY
      );
      // Only unlock Auto-fit on a real background pan, not click jitter
      if (!canvasDrag.current.moved && dist > 10) {
        canvasDrag.current.moved = true;
        releaseCameraLocks();
      }
      if (!canvasDrag.current.moved) return;
      setPan({
        x: ev.clientX - canvasDrag.current.ox,
        y: ev.clientY - canvasDrag.current.oy,
      });
    };
    const end = (ev) => {
      if (marqueeRef.current) {
        const box = marqueeRef.current;
        marqueeRef.current = null;
        setMarquee(null);
        const paths = pathsInMarquee(box);
        const additive = box.additive || ev.shiftKey;
        if (paths.length) {
          setMultiSelected((prev) => {
            const next = new Set(additive ? prev : []);
            for (const p of paths) next.add(p);
            return next;
          });
        } else if (!additive) {
          setMultiSelected(new Set());
        }
        try {
          el.releasePointerCapture(ev.pointerId);
        } catch {
          /* ignore */
        }
        return;
      }
      if (nodeDrag.current && nodeDrag.current.pointerId === ev.pointerId) {
        const meta = nodeDrag.current;
        nodeDrag.current = null;
        nodePointerActive.current = false;
        if (!meta.moved) {
          const now = performance.now();
          const same =
            lastTap.current.id === meta.nodeId &&
            now - lastTap.current.t < DBL_MS &&
            Math.hypot(ev.clientX - lastTap.current.x, ev.clientY - lastTap.current.y) < 16;
          if (same) {
            lastTap.current = { id: null, t: 0, x: 0, y: 0 };
            meta.onDoubleClick?.();
          } else {
            lastTap.current = { id: meta.nodeId, t: now, x: ev.clientX, y: ev.clientY };
            meta.onClick?.();
          }
        }
        return;
      }
      nodePointerActive.current = false;
      if (!canvasDrag.current || canvasDrag.current.id !== ev.pointerId) return;
      canvasDrag.current = null;
      el.classList.remove("is-panning");
      try {
        el.releasePointerCapture(ev.pointerId);
      } catch {
        /* ignore */
      }
    };
    const onWheel = (ev) => {
      ev.preventDefault();
      releaseCameraLocks();
      const rect = el.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      const prev = zoomRef.current;
      const next = Math.min(2.5, Math.max(0.15, prev * (ev.deltaY < 0 ? 1.08 : 0.92)));
      const p = panRef.current;
      const wx = (mx - p.x) / prev;
      const wy = (my - p.y) / prev;
      setZoom(next);
      setPan({ x: mx - wx * next, y: my - wy * next });
    };
    const onKeyDown = (ev) => {
      if (ev.key === "Escape") {
        setMultiSelected(new Set());
        setSelectMode(false);
      }
      if ((ev.key === "Delete" || ev.key === "Backspace") && multiSelected.size) {
        // handled via button; avoid accidental browser back
      }
      if (ev.key === "h" && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        const tag = document.activeElement?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        hideMultiSelected();
      }
    };

    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    el.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      el.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [overrides, onOverridesChange, multiSelected.size]);

  useEffect(() => {
    const handler = () => applyFit(true);
    window.addEventListener("codebase-graph-fit", handler);
    return () => window.removeEventListener("codebase-graph-fit", handler);
  }, [applyFit]);

  useEffect(() => {
    if (!didInitialFit.current) return;
    if (!autoFit && !fitToWindow) return;
    ignoreReleaseUntil.current = performance.now() + 200;
    applyFit(true, autoFit ? "legible" : "window");
  }, [inspectorCollapsed, autoFit, fitToWindow, applyFit]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let timer = null;
    let lastW = el.clientWidth;
    let lastH = el.clientHeight;
    const ro = new ResizeObserver(() => {
      if (!autoFitRef.current && !fitToWindowRef.current) return;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (Math.abs(w - lastW) < 2 && Math.abs(h - lastH) < 2) return;
      lastW = w;
      lastH = h;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!autoFitRef.current && !fitToWindowRef.current) return;
        ignoreReleaseUntil.current = performance.now() + 150;
        applyFit(false, autoFitRef.current ? "legible" : "window");
      }, 60);
    });
    ro.observe(el);
    const stage = el.closest(".stage");
    if (stage) ro.observe(stage);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
    };
  }, [applyFit]);

  const truncate = (t, max = 18) => (t.length <= max ? t : `${t.slice(0, max - 1)}…`);

  function enterDirectory(n) {
    onSelect(n.path, n.segments, "dir");
    onToggleExpand(n.path, true);
    onFocus(n.path);
  }

  function startNodeDrag(ev, n, handlers) {
    ev.stopPropagation();
    ev.preventDefault();
    nodePointerActive.current = true;
    // Cancel any accidental background pan started before React handled the node
    canvasDrag.current = null;
    wrapRef.current?.classList.remove("is-panning");

    // Shift-click: toggle multi-select (no drag)
    if (ev.shiftKey && n.kind !== "more" && n.role !== "exit" && n.role !== "parent-stub") {
      toggleMultiPath(n.path, true);
      onSelect(n.path, n.segments, n.kind);
      nodePointerActive.current = false;
      return;
    }

    // Alt-drag a file into a workspace slot
    if (ev.altKey && n.kind === "file" && n.path) {
      workspaceDrag.current = {
        pointerId: ev.pointerId,
        path: n.path,
        name: n.name,
      };
      setWsDragLabel({ x: ev.clientX, y: ev.clientY, name: n.name });
      wrapRef.current?.setPointerCapture(ev.pointerId);

      const onMove = (e) => {
        if (!workspaceDrag.current || workspaceDrag.current.pointerId !== e.pointerId) return;
        setWsDragLabel({ x: e.clientX, y: e.clientY, name: n.name });
        const under = document.elementFromPoint(e.clientX, e.clientY);
        document.querySelectorAll(".workspace-slot.is-drop-target").forEach((el) => {
          el.classList.remove("is-drop-target");
        });
        under?.closest?.("[data-drop-slot]")?.classList.add("is-drop-target");
      };
      const onUp = (e) => {
        if (!workspaceDrag.current || workspaceDrag.current.pointerId !== e.pointerId) return;
        const under = document.elementFromPoint(e.clientX, e.clientY);
        const slot = under?.closest?.("[data-drop-slot]");
        const slotIndex = slot ? Number(slot.getAttribute("data-drop-slot")) : NaN;
        if (Number.isFinite(slotIndex)) {
          window.dispatchEvent(
            new CustomEvent("codebase-graph-slot-drop", {
              detail: { path: n.path, slotIndex },
            })
          );
        }
        document.querySelectorAll(".workspace-slot.is-drop-target").forEach((el) => {
          el.classList.remove("is-drop-target");
        });
        workspaceDrag.current = null;
        nodePointerActive.current = false;
        setWsDragLabel(null);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        try {
          wrapRef.current?.releasePointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      return;
    }

    const z = zoomRef.current;
    const p = panRef.current;
    const rect = wrapRef.current.getBoundingClientRect();
    const ox = (ev.clientX - rect.left - p.x) / z - n.x;
    const oy = (ev.clientY - rect.top - p.y) / z - n.y;
    nodeDrag.current = {
      pointerId: ev.pointerId,
      id: n.id,
      nodeId: n.id,
      ox,
      oy,
      startX: ev.clientX,
      startY: ev.clientY,
      moved: false,
      onClick: handlers.onClick,
      onDoubleClick: handlers.onDoubleClick,
    };
    wrapRef.current.setPointerCapture(ev.pointerId);
  }

  const inStructuralMode = Boolean(structuralGraph) || structuralLoading || Boolean(structuralError);

  return (
    <div
      className={`canvas-wrap${selectMode ? " is-selecting" : ""}${inStructuralMode ? " is-structural" : ""}${structuralLoading ? " is-structural-loading" : ""}`}
      ref={wrapRef}
    >
      {inStructuralMode ? (
        <div className="structural-banner">
          <span>
            {structuralLoading
              ? `Loading ${structuralGraph?.mode || "impact"} · ${structuralPendingPath || "…"}`
              : structuralError
                ? `Failed · ${structuralError}`
                : `${structuralGraph?.mode === "relations" ? "Relations view" : "Impact view"}${
                    structuralGraph?.center ? ` · ${structuralGraph.center}` : ""
                  }`}
          </span>
          <button type="button" className="btn btn-secondary" onClick={() => onExitStructuralView?.()}>
            Back to file graph
          </button>
        </div>
      ) : null}
      {structuralLoading ? (
        <div className="structural-loading" aria-live="polite">
          <div className="structural-spinner" aria-hidden="true" />
          <p>Updating graph for selected file…</p>
          {structuralPendingPath ? <p className="muted">{structuralPendingPath}</p> : null}
        </div>
      ) : null}
      <div className="graph-chrome">
        <label className="graph-search">
          <span className="graph-search-icon" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </span>
          <input
            ref={graphSearchRef}
            type="search"
            placeholder="Search graph…"
            value={graphQuery}
            onChange={(e) => setGraphQuery(e.target.value)}
            onKeyDown={onGraphSearchKeyDown}
            autoComplete="off"
            spellCheck={false}
          />
          {graphQuery.trim() && (
            <span className="graph-search-meta">
              {graphHits.length ? `${Math.min(graphHitIdx + 1, graphHits.length)}/${graphHits.length}` : "0"}
            </span>
          )}
        </label>
        {hiddenOpen && hiddenList.length > 0 && (
          <div className="graph-hidden-panel">
            <div className="graph-hidden-toolbar">
              <span className="muted">{hiddenList.length} hidden</span>
              <button type="button" className="text-btn" onClick={() => onUnhideAll?.()}>
                Unhide all
              </button>
            </div>
            <ul className="graph-hidden-list">
              {hiddenList.map((item) => (
                <li key={item.path}>
                  <div className="graph-hidden-row">
                    <button
                      type="button"
                      className="graph-hidden-main"
                      title={item.path}
                      onClick={() => {
                        onUnhide?.(item.path);
                        const known = searchItems.find((s) => s.path === item.path);
                        onRevealHit?.(
                          known || {
                            path: item.path,
                            name: item.name,
                            kind: "dir",
                            segments: item.path.split("/").filter(Boolean),
                          }
                        );
                      }}
                    >
                      <span className="graph-hidden-name">{item.name}</span>
                      <span className="graph-hidden-path">{item.path}</span>
                    </button>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => onUnhide?.(item.path)}
                      title="Unhide"
                    >
                      Unhide
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
        {graphQuery.trim() && graphHits.length > 0 && (
          <ul className="graph-search-hits">
            {graphHits.slice(0, 12).map((h, i) => (
              <li key={h.path + h.name}>
                <button
                  type="button"
                  className={`graph-search-hit${i === graphHitIdx % Math.min(12, graphHits.length) ? " is-active" : ""}`}
                  onClick={() => revealGraphHitAt(i)}
                >
                  <span className="graph-search-hit-name">
                    {h.name} <span className="muted">· {h.kind}</span>
                  </span>
                  <span className="graph-search-hit-path">{h.path || rootName}</span>
                </button>
              </li>
            ))}
            {graphHits.length > 12 && (
              <li className="muted graph-search-more">{graphHits.length - 12} more — Enter to cycle</li>
            )}
          </ul>
        )}
      </div>

      <div className="graph-view-chrome" aria-label="View controls">
        <div className="graph-view-panel">
          <p className="graph-view-label">View</p>
          <label className="spacing-control spacing-control-stack" title="Horizontal spacing between nodes">
            <span>Stretch {spacingX.toFixed(1)}</span>
            <input
              type="range"
              min="0.5"
              max="6"
              step="0.1"
              value={spacingX}
              onChange={(e) => onSpacingXChange?.(Number(e.target.value))}
            />
          </label>
          <label className="spacing-control spacing-control-stack" title="Vertical spacing between ranks">
            <span>Depth {spacingY.toFixed(1)}</span>
            <input
              type="range"
              min="0.5"
              max="5"
              step="0.1"
              value={spacingY}
              onChange={(e) => onSpacingYChange?.(Number(e.target.value))}
            />
          </label>
          <div className="graph-view-actions">
            <button
              type="button"
              className={`text-btn${autoFit ? " accent" : ""}`}
              onClick={() => onAutoFitChange?.(!autoFit)}
              title="Keep the focus neighborhood readable (min zoom). Pan/zoom turns this off."
              aria-pressed={autoFit}
            >
              Auto-fit
            </button>
            <button
              type="button"
              className={`text-btn${fitToWindow ? " accent" : ""}`}
              onClick={() => onFitToWindowChange?.(!fitToWindow)}
              title="Shrink/grow the camera so the entire visible graph fits in the window. Pan/zoom turns this off."
              aria-pressed={fitToWindow}
            >
              Fit to window
            </button>
            <button
              type="button"
              className="text-btn"
              onClick={() => onResetOverrides?.()}
              title="Clear dragged node positions"
            >
              Reset
            </button>
            {showDock ? (
              <button
                type="button"
                className="text-btn"
                onClick={() => onDock?.()}
                title="Put this graph into a workspace pane"
              >
                Dock
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <div className="graph-nav-chrome" aria-label="Navigate and select">
        <div className="graph-select-bar">
          <button
            type="button"
            className="text-btn"
            disabled={!focusPath}
            onClick={() => onFocus(parentPath(focusPath) ?? "")}
            title="Focus parent directory"
          >
            Up
          </button>
          <button
            type="button"
            className="text-btn"
            onClick={() => onFocusRoot?.()}
            title="Focus repository root"
          >
            Root
          </button>
          <span className="graph-nav-sep" aria-hidden="true" />
          <button
            type="button"
            className={`text-btn${selectMode ? " accent" : ""}`}
            onClick={() => setSelectMode((v) => !v)}
            title="Drag a box to select nodes (or hold Shift while dragging)"
            aria-pressed={selectMode}
          >
            Select
          </button>
          {multiSelected.size > 0 && (
            <>
              <span className="graph-select-count">{multiSelected.size} selected</span>
              <button type="button" className="text-btn accent" onClick={hideMultiSelected} title="Hide selected (H)">
                Hide
              </button>
              <button type="button" className="text-btn" onClick={() => setMultiSelected(new Set())}>
                Clear
              </button>
            </>
          )}
          {hiddenList.length > 0 && (
            <button
              type="button"
              className={`text-btn${hiddenOpen ? " accent" : ""}`}
              onClick={() => setHiddenOpen((v) => !v)}
              aria-expanded={hiddenOpen}
              title="Show hidden nodes"
            >
              Hidden ({hiddenList.length}) {hiddenOpen ? "▾" : "▸"}
            </button>
          )}
        </div>
      </div>
      <svg id="graph" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Directory graph">
        <g transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>
          {displayEdges.map((e) => {
            if (e.structural || targetLayout.structural) {
              const mx = (e.x1 + e.x2) / 2;
              const my = (e.y1 + e.y2) / 2;
              const dx = e.x2 - e.x1;
              const dy = e.y2 - e.y1;
              const len = Math.hypot(dx, dy) || 1;
              const ox = (-dy / len) * Math.min(48, len * 0.12);
              const oy = (dx / len) * Math.min(48, len * 0.12);
              return (
                <path
                  key={`${e.from}->${e.to}-${e.kind || "e"}`}
                  className={`edge edge-structural edge-${e.kind || "link"}`}
                  d={`M ${e.x1} ${e.y1} Q ${mx + ox} ${my + oy} ${e.x2} ${e.y2}`}
                  fill="none"
                  opacity={e.opacity ?? 1}
                />
              );
            }
            const midY = (e.y1 + e.y2) / 2;
            return (
              <path
                key={`${e.from}->${e.to}`}
                className="edge is-emphasis"
                d={`M ${e.x1} ${e.y1} C ${e.x1} ${midY}, ${e.x2} ${midY}, ${e.x2} ${e.y2}`}
                fill="none"
                opacity={e.opacity ?? 1}
              />
            );
          })}
          {!structuralGraph &&
            relationEdges
              .map((e, i) => {
                const a = displayNodes.find((n) => n.path === e.from || (e.from === "" && n.path === ""));
                const b = displayNodes.find((n) => n.path === e.to || (e.to === "" && n.path === ""));
                if (!a || !b) return null;
                const x1 = a.x + NODE_W / 2;
                const y1 = a.y + NODE_H / 2;
                const x2 = b.x + NODE_W / 2;
                const y2 = b.y + NODE_H / 2;
                return (
                  <line
                    key={`rel-${e.kind || "e"}-${i}-${e.from}-${e.to}`}
                    className="edge-relation"
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                  />
                );
              })
              .filter(Boolean)}
          {displayNodes.map((n) => {
            const selected =
              n.kind !== "more" &&
              n.role !== "exit" &&
              (n.path === selectedPath || (n.path === "" && selectedPath === ""));
            const multi = n.path != null && n.path !== "" && multiSelected.has(n.path);
            const searchHit = graphQuery.trim() && graphHitPaths.has(n.path ?? "");
            const classes = [
              "node",
              n.kind === "dir" ? "is-dir" : n.kind === "more" ? "is-more" : "is-file",
              n.role === "focus" ? "is-focus" : "",
              n.role === "parent-stub" ? "is-parent" : "",
              n.role === "exit" ? "is-exit" : "",
              n.expanded ? "is-expanded" : "",
              n.structRole ? `is-struct-${n.structRole}` : "",
              selected ? "is-selected" : "",
              multi ? "is-multi-selected" : "",
              searchHit ? "is-search-hit" : "",
            ]
              .filter(Boolean)
              .join(" ");

            let sub = "file";
            if (n.structRole === "center") sub = structuralGraph?.mode === "relations" ? "selected file" : "changed file";
            else if (n.structRole === "impact") sub = "impacted";
            else if (n.structRole === "caller") sub = "caller";
            else if (n.structRole === "callee") sub = "callee";
            else if (n.structRole === "test") sub = "test";
            else if (n.kind === "dir") {
              if (n.role === "parent-stub") sub = "click to go up";
              else if (n.role === "focus")
                sub = `${n.counts?.dirs ?? 0} dirs · ${n.counts?.files ?? 0} files`;
              else if (n.expanded)
                sub = `${n.counts?.dirs ?? 0} dirs · ${n.counts?.files ?? 0} files`;
              else sub = "double-click to enter";
            } else if (n.kind === "more") sub = "pagination";

            const scale = n.scale ?? 1;
            const opacity = n.opacity ?? 1;
            const label = n.path === "" ? rootName : n.name;

            return (
              <g
                key={n.id + (n.role === "exit" ? "-exit" : "")}
                className={classes}
                transform={`translate(${n.x + NODE_W / 2} ${n.y + NODE_H / 2}) scale(${scale}) translate(${-NODE_W / 2} ${-NODE_H / 2})`}
                opacity={opacity}
                style={{ pointerEvents: n.role === "exit" ? "none" : undefined }}
                tabIndex={n.role === "exit" ? -1 : 0}
                role="button"
                aria-label={`${n.kind} ${n.name}`}
                onPointerDown={(ev) => {
                  if (n.kind === "more" || n.role === "exit") {
                    ev.stopPropagation();
                    return;
                  }
                  startNodeDrag(ev, n, {
                    onClick: () => {
                      if (structuralGraph) {
                        const segs = (n.path || "").split("/").filter(Boolean);
                        onSelect(n.path ?? "", segs, "file");
                        return;
                      }
                      if (n.role === "parent-stub") {
                        onFocus(parentPath(focusPath) ?? "");
                        onSelect(n.path, n.segments, "dir");
                        return;
                      }
                      onSelect(n.path, n.segments, n.kind);
                    },
                    onDoubleClick: () => {
                      if (structuralGraph) {
                        if (n.path) {
                          const segs = n.path.split("/").filter(Boolean);
                          onSelect(n.path, segs, "file");
                          onOpenFile?.(n.path);
                        }
                        return;
                      }
                      if (n.kind === "dir" && n.role !== "parent-stub") {
                        enterDirectory(n);
                      } else if (n.kind === "file") {
                        onSelect(n.path, n.segments, "file");
                        onOpenFile?.(n.path);
                      }
                    },
                  });
                }}
                onClick={(ev) => {
                  if (n.kind === "more") {
                    ev.stopPropagation();
                    onMore(n.parentPath, n.hasMore ? n.page + 1 : Math.max(0, n.page - 1));
                  }
                }}
              >
                <rect
                  className="node-rect"
                  width={NODE_W}
                  height={NODE_H}
                  rx={n.kind === "dir" ? 12 : n.kind === "more" ? 10 : 8}
                />
                <text className="node-label" x={NODE_W / 2} y={22} textAnchor="middle">
                  {truncate(label, 20)}
                </text>
                <text className="node-sub" x={NODE_W / 2} y={38} textAnchor="middle">
                  {sub}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
      <div className="hint">
        {structuralGraph
          ? "Impact / Relations structural view · click a node to inspect · Back to file graph to exit"
          : "Double-click a folder to zoom in · search above to jump · Shift-click / Select to multi-hide · Alt-drag file to workspace"}
      </div>
      <div className="stage-meta-float">
        {structuralGraph
          ? `${structuralGraph.mode} · ${displayNodes.filter((n) => n.role !== "exit").length} nodes`
          : `focus: ${focusPath || rootName} · ${displayNodes.filter((n) => n.kind !== "more" && n.role !== "exit").length} nodes`}
      </div>
      {marquee && (() => {
        const rect = wrapRef.current?.getBoundingClientRect();
        if (!rect) return null;
        const left = Math.min(marquee.x1, marquee.x2) - rect.left;
        const top = Math.min(marquee.y1, marquee.y2) - rect.top;
        const width = Math.abs(marquee.x2 - marquee.x1);
        const height = Math.abs(marquee.y2 - marquee.y1);
        return <div className="marquee-rect" style={{ left, top, width, height }} />;
      })()}
      {wsDragLabel && (
        <div
          className="ws-drag-chip"
          style={{ left: wsDragLabel.x + 12, top: wsDragLabel.y + 12 }}
        >
          {wsDragLabel.name}
        </div>
      )}
    </div>
  );
}
