import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  NODE_H,
  NODE_W,
  layoutVisible,
  layoutStructuralGraph,
  collectVisible,
  parentPath,
  computePackedOverrides,
} from "./layout";
import { langFromName, formatDirStats } from "./lang";

const ANIM_MS = 420;
const DBL_MS = 320;
const DBL_MOVE_PX = 6;
/** Below this canvas width, box-select is hidden (pane too narrow to be useful). */
const GRAPH_SELECT_MIN_WIDTH = 480;
const PACK_ZOOM_MIN = 0.72;
const PACK_ZOOM_MAX = 1.2;

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function clampPackZoom(zoom) {
  const z = Number(zoom);
  if (!Number.isFinite(z)) return 1;
  return Math.min(PACK_ZOOM_MAX, Math.max(PACK_ZOOM_MIN, z));
}

function nodeWidthFor(label, kind, sub = "") {
  const name = String(label || "");
  const stats = String(sub || "");
  if (kind === "dir") {
    const nameW = Math.max(72, name.length * 7.4);
    const statsW = stats ? stats.length * 6.1 : 0;
    return Math.round(Math.min(300, Math.max(176, Math.max(nameW, statsW) + 44)));
  }
  if (kind === "file") {
    return Math.round(Math.min(240, Math.max(128, name.length * 6.8 + 40)));
  }
  const base = 118;
  const extra = Math.min(72, Math.max(0, (name.length - 10) * 6));
  return base + extra;
}

function FolderIcon({ x, y }) {
  return (
    <g className="node-icon is-folder" transform={`translate(${x} ${y})`} aria-hidden="true">
      <path
        d="M1.25 4.1h4.1L6.7 5.85H12.75V12.5H1.25V4.1z"
        fill="none"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </g>
  );
}

function FileIcon({ x, y }) {
  return (
    <g className="node-icon is-file" transform={`translate(${x} ${y})`} aria-hidden="true">
      <path
        d="M3.1 1.4h4.4L11.6 5.5v7.1H3.1V1.4z"
        fill="none"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path d="M7.5 1.4V5.5h4.1" fill="none" strokeWidth="1.25" strokeLinejoin="round" />
    </g>
  );
}

function GvIconUp() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 12.5V4M4.5 7.5 8 4l3.5 3.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function GvIconHome() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 7.5 8 2.5l5.5 5M4 7v5.5h3V10h2v2.5h3V7"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function GvIconSelect() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 5.5V3h2.5M10.5 3H13v2.5M13 10.5V13h-2.5M5.5 13H3v-2.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path
        d="m7 9 1.2 3L9.5 9.5 12.5 8 9.5 6.5 8.2 3.5 7 6.5 4 8z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function GvIconPack() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="4.5" y="4.5" width="7" height="7" rx="0.8" stroke="currentColor" strokeWidth="1.35" />
      <path
        d="M2 5.5V3h2.5M14 5.5V3h-2.5M2 10.5V13h2.5M14 10.5V13h-2.5"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

function GvIconFit() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function GvIconWindow() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.5" y="3.5" width="11" height="9" rx="1.2" stroke="currentColor" strokeWidth="1.35" />
      <path d="M2.5 6.5h11" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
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

/** Reserved overlay space so the graph centers in the clear stage, not under chrome. */
function chromeInsets(wrapEl) {
  const fallback = { left: 28, right: 28, top: 28, bottom: 44 };
  if (!wrapEl) return fallback;
  const wr = wrapEl.getBoundingClientRect();
  if (wr.width < 48 || wr.height < 48) return fallback;
  const stacked = wrapEl.classList.contains("is-chrome-stack");
  let left = 20;
  let right = 20;
  let top = 16;
  let bottom = 40;
  const leftEl = wrapEl.querySelector(".graph-chrome, .gv-tools-tray");
  const centerEl = wrapEl.querySelector(".gv-top-center");
  const minimapEl = wrapEl.querySelector(".gv-minimap");
  const bottomEl = wrapEl.querySelector(".gv-bottom-chrome");
  if (leftEl) {
    const r = leftEl.getBoundingClientRect();
    if (r.width > 0) {
      left = Math.max(left, r.right - wr.left + 14);
      top = Math.max(top, r.bottom - wr.top + 10);
    }
  }
  if (centerEl) {
    const r = centerEl.getBoundingClientRect();
    if (r.height > 0) {
      if (stacked) {
        left = Math.max(left, r.right - wr.left + 14);
        bottom = Math.max(bottom, wr.bottom - r.top + 10);
      } else {
        top = Math.max(top, r.bottom - wr.top + 10);
      }
    }
  }
  if (minimapEl) {
    const r = minimapEl.getBoundingClientRect();
    if (r.width > 0 && getComputedStyle(minimapEl).display !== "none") {
      if (stacked) {
        left = Math.max(left, r.right - wr.left + 14);
        bottom = Math.max(bottom, wr.bottom - r.top + 10);
      } else {
        right = Math.max(right, wr.right - r.left + 14);
        top = Math.max(top, r.bottom - wr.top + 10);
      }
    }
  }
  if (bottomEl) {
    const r = bottomEl.getBoundingClientRect();
    if (r.height > 0) bottom = Math.max(bottom, wr.bottom - r.top + 10);
  }
  // Keep a usable frame if chrome is oversized (narrow stage / tall tools).
  if (left + right > wr.width * 0.55) {
    const maxSide = Math.max(72, wr.width * 0.28);
    left = Math.min(left, maxSide);
    right = Math.min(right, maxSide);
  }
  if (top + bottom > wr.height * 0.55) {
    top = Math.min(top, wr.height * 0.16);
    bottom = Math.min(bottom, wr.height * 0.16);
  }
  return { left, right, top, bottom };
}

/**
 * Place layout bounds in the clear frame. Center horizontally; when the pane is
 * much taller than the graph, top-anchor under chrome instead of floating mid-pane.
 */
function panForFrame(b, inset, frameW, frameH, z) {
  const bw = Math.max(1, b.maxX - b.minX);
  const bh = Math.max(1, b.maxY - b.minY);
  const contentW = bw * z;
  const contentH = bh * z;
  const x = inset.left + (frameW - contentW) / 2 - b.minX * z;
  const spareY = frameH - contentH;
  const topBias = spareY > Math.max(contentH * 0.75, frameH * 0.28);
  const y = topBias
    ? inset.top + Math.min(56, Math.max(20, frameH * 0.035)) - b.minY * z
    : inset.top + spareY / 2 - b.minY * z;
  return { x, y };
}

/** Frame world-space bounds inside the canvas (correctly handles non-zero minX/minY). */
function fitCamera(layout, wrapEl, nodeSubset = null, opts = {}) {
  const minZoom = opts.minZoom ?? 0.06;
  const maxZoom = opts.maxZoom ?? 1.35;
  if (!wrapEl) return { zoom: 1, pan: { x: 40, y: 40 } };
  const w = wrapEl.clientWidth || wrapEl.getBoundingClientRect().width;
  const h = wrapEl.clientHeight || wrapEl.getBoundingClientRect().height;
  if (w < 48 || h < 48) return { zoom: 1, pan: { x: 40, y: 40 }, _tiny: true };
  const b = boundsFromLayout(layout, nodeSubset);
  if (!b) return { zoom: 1, pan: { x: 40, y: 40 } };
  const inset = opts.insets || chromeInsets(wrapEl);
  const frameW = Math.max(48, w - inset.left - inset.right);
  const frameH = Math.max(48, h - inset.top - inset.bottom);
  const bw = Math.max(1, b.maxX - b.minX);
  const bh = Math.max(1, b.maxY - b.minY);
  const padX = Math.min(36, Math.max(12, frameW * 0.03));
  const padY = Math.min(36, Math.max(12, frameH * 0.03));
  const scaleX = (frameW - padX * 2) / bw;
  const scaleY = (frameH - padY * 2) / bh;
  const z = Math.min(maxZoom, Math.max(minZoom, Math.min(scaleX, scaleY)));
  return {
    zoom: z,
    pan: panForFrame(b, inset, frameW, frameH, z),
  };
}

/** Keep zoom fixed; only pan so the layout is framed in the viewport. */
function centerAtZoom(layout, wrapEl, zoom) {
  if (!wrapEl) return { zoom: clampPackZoom(zoom), pan: { x: 40, y: 40 } };
  const w = wrapEl.clientWidth || wrapEl.getBoundingClientRect().width;
  const h = wrapEl.clientHeight || wrapEl.getBoundingClientRect().height;
  const z = clampPackZoom(zoom);
  if (w < 48 || h < 48) return { zoom: z, pan: { x: 40, y: 40 }, _tiny: true };
  const b = boundsFromLayout(layout);
  if (!b) return { zoom: z, pan: { x: 40, y: 40 } };
  const inset = chromeInsets(wrapEl);
  const frameW = Math.max(48, w - inset.left - inset.right);
  const frameH = Math.max(48, h - inset.top - inset.bottom);
  return {
    zoom: z,
    pan: panForFrame(b, inset, frameW, frameH, z),
  };
}

/** Focus neighborhood at a readable zoom — never shrink labels to fit the whole tree. */
function fitLegible(layout, wrapEl, focusPath = "") {
  const nodes = layout?.nodes || [];
  if (!nodes.length) return fitCamera(layout, wrapEl, null, { minZoom: PACK_ZOOM_MIN, maxZoom: PACK_ZOOM_MAX });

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
  return fitCamera(layout, wrapEl, subset, { minZoom: PACK_ZOOM_MIN, maxZoom: PACK_ZOOM_MAX });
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
  maxDepthBelow = 2,
  overrides,
  onOverridesChange,
  onSelect,
  onToggleExpand,
  onFocus,
  onMore,
  onOpenFile,
  onJumpToFile,
  fitToWindow = false,
  onFitToWindowChange,
  packToFrame = false,
  onPackToFrameChange,
  onSpacingXChange,
  onSpacingYChange,
  onMaxDepthChange,
  onSaveLayoutPreset,
  onResetLayoutPreset,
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
  structuralOriginFocus = null,
  onExitToOrigin,
  onExitToCurrentFile,
}) {
  const wrapRef = useRef(null);
  const targetLayoutRef = useRef(null);
  const needsSizeFitRef = useRef(false);
  const [pan, setPan] = useState({ x: 40, y: 40 });
  const [zoom, setZoom] = useState(1);
  const panRef = useRef(pan);
  const zoomRef = useRef(zoom);
  const canvasDrag = useRef(null);
  const nodeDrag = useRef(null);
  const lastTap = useRef({ id: null, t: 0, x: 0, y: 0 });
  const didInitialFit = useRef(false);
  const fitToWindowRef = useRef(fitToWindow);
  const onFitToWindowChangeRef = useRef(onFitToWindowChange);
  const packToFrameRef = useRef(packToFrame);
  const onPackToFrameChangeRef = useRef(onPackToFrameChange);
  const workspaceDrag = useRef(null);
  const [wsDragLabel, setWsDragLabel] = useState(null);
  const [selectMode, setSelectMode] = useState(false);
  const [multiSelected, setMultiSelected] = useState(() => new Set());
  const [marquee, setMarquee] = useState(null); // { x1,y1,x2,y2 } in client coords relative to wrap
  const [graphQuery, setGraphQuery] = useState("");
  const [graphHitIdx, setGraphHitIdx] = useState(0);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [toolsExpanded, setToolsExpanded] = useState(true);
  const [chromeStack, setChromeStack] = useState(false);
  const chromeStackRef = useRef(false);
  const [hoveredPath, setHoveredPath] = useState(null);
  const graphSearchRef = useRef(null);
  const marqueeRef = useRef(null);
  const selectModeRef = useRef(false);
  const displayNodesRef = useRef([]);
  const ignoreReleaseUntil = useRef(0);
  const nodePointerActive = useRef(false);
  const pendingResetFit = useRef(false);
  const [displayNodes, setDisplayNodes] = useState([]);
  const [displayEdges, setDisplayEdges] = useState([]);
  const prevLayoutRef = useRef(null);
  const animRef = useRef(null);
  const cameraAnimRef = useRef(null);
  const focusRef = useRef(focusPath);

  useEffect(() => {
    fitToWindowRef.current = fitToWindow;
  }, [fitToWindow]);
  useEffect(() => {
    onFitToWindowChangeRef.current = onFitToWindowChange;
  }, [onFitToWindowChange]);
  useEffect(() => {
    packToFrameRef.current = packToFrame;
  }, [packToFrame]);
  useEffect(() => {
    onPackToFrameChangeRef.current = onPackToFrameChange;
  }, [onPackToFrameChange]);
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

  function openGraphHitAt(idx) {
    if (!graphHits.length) return;
    const i = ((idx % graphHits.length) + graphHits.length) % graphHits.length;
    const hit = graphHits[i];
    setGraphHitIdx(i);
    onRevealHit?.(hit);
    if (hit.kind === "file" && hit.path) onOpenFile?.(hit.path);
    else if (hit.kind === "dir") {
      onFocus?.(hit.path);
      onToggleExpand?.(hit.path, true);
    }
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
    // Window/Fit sticky fit exits on pan/zoom; Pack stays on until toggled off.
    if (fitToWindowRef.current && onFitToWindowChangeRef.current) onFitToWindowChangeRef.current(false);
  }

  function cameraForLayout(layout, { focusChanged = false, prev = null, structureChanged = false } = {}) {
    if (fitToWindowRef.current) {
      return focusChanged || structureChanged || !prev
        ? fitCamera(layout, wrapRef.current)
        : fitAfterStructuralChange(prev, layout, wrapRef.current);
    }
    if (packToFrameRef.current) {
      // Pack keeps zoom in the pack band; on focus/structure change still re-center the nodes.
      if (focusChanged || structureChanged) {
        return centerAtZoom(layout, wrapRef.current, zoomRef.current);
      }
      return { zoom: zoomRef.current, pan: { ...panRef.current } };
    }
    // Free camera: always frame the visible nodes when focus or graph membership changes.
    if (focusChanged || structureChanged) {
      return fitLegible(layout, wrapRef.current, focusRef.current);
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

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return undefined;

    let raf = 0;
    const LANE_STACK_AT = 240;
    const STACK_HYSTERESIS = 56;

    const syncChromeStack = () => {
      const left = wrap.querySelector(".graph-chrome");
      const miniEl = wrap.querySelector(".gv-minimap");
      const bottomEl = wrap.querySelector(".gv-bottom-chrome");
      const wr = wrap.getBoundingClientRect();
      if (!left || wr.width < 40) return;

      const pad = 12;
      const gap = 10;
      const leftW = Math.ceil(left.getBoundingClientRect().width) || 230;
      const miniW = miniEl ? Math.ceil(miniEl.getBoundingClientRect().width) : 220;
      const middleW = wr.width - pad * 2 - leftW - miniW - gap * 2;

      const stack = chromeStackRef.current
        ? middleW < LANE_STACK_AT + STACK_HYSTERESIS
        : middleW < LANE_STACK_AT;

      if (stack === chromeStackRef.current) {
        if (stack) {
          const bottomPad = bottomEl
            ? Math.round(bottomEl.getBoundingClientRect().height + 16)
            : 48;
          const miniH = 100 + 20;
          wrap.style.setProperty("--gv-minimap-stack-bottom", `${bottomPad}px`);
          wrap.style.setProperty("--gv-focus-stack-bottom", `${bottomPad + miniH + 8}px`);
        }
        return;
      }

      chromeStackRef.current = stack;
      setChromeStack(stack);
      if (stack) {
        const bottomPad = bottomEl
          ? Math.round(bottomEl.getBoundingClientRect().height + 16)
          : 48;
        const miniH = 100 + 20;
        wrap.style.setProperty("--gv-minimap-stack-bottom", `${bottomPad}px`);
        wrap.style.setProperty("--gv-focus-stack-bottom", `${bottomPad + miniH + 8}px`);
        wrap.style.removeProperty("--gv-chrome-stack-bottom");
        wrap.style.removeProperty("--gv-chrome-stack-top");
        wrap.style.removeProperty("--gv-minimap-stack-top");
      } else {
        wrap.style.removeProperty("--gv-chrome-stack-bottom");
        wrap.style.removeProperty("--gv-focus-stack-bottom");
        wrap.style.removeProperty("--gv-minimap-stack-bottom");
        wrap.style.removeProperty("--gv-chrome-stack-top");
        wrap.style.removeProperty("--gv-minimap-stack-top");
      }
    };

    const scheduleSync = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(syncChromeStack);
    };

    scheduleSync();
    const ro = new ResizeObserver(scheduleSync);
    ro.observe(wrap);
    const left = wrap.querySelector(".graph-chrome");
    const miniEl = wrap.querySelector(".gv-minimap");
    if (left) ro.observe(left);
    if (miniEl) ro.observe(miniEl);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [toolsExpanded, layoutOpen, focusPath, maxDepthBelow, displayNodes.length]);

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
      maxDepthBelow,
      showParentStub: true,
    });
    return layoutVisible(nodes, edges, {
      spacingX,
      spacingY,
      overrides: {},
    });
  }, [structuralGraph, tree, expanded, hidden, pageByPath, focusPath, maxDepthBelow, spacingX, spacingY]);

  targetLayoutRef.current = targetLayout;

  const structuralKey = useMemo(
    () =>
      JSON.stringify({
        focusPath,
        spacingX,
        spacingY,
        maxDepthBelow,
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
      maxDepthBelow,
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

  /** Pan so a node path sits in the clear viewport center (keeps current zoom). */
  const centerOnPath = useCallback(
    (path, { animate = true } = {}) => {
      const el = wrapRef.current;
      if (!el) return;
      const layoutNodes = targetLayoutRef.current?.nodes || displayNodesRef.current || [];
      const target =
        layoutNodes.find((n) => n.role !== "exit" && (n.path ?? "") === (path ?? "")) ||
        layoutNodes.find((n) => n.role === "focus");
      if (!target) return;
      const w = el.clientWidth || el.getBoundingClientRect().width;
      const h = el.clientHeight || el.getBoundingClientRect().height;
      if (w < 48 || h < 48) {
        needsSizeFitRef.current = true;
        return;
      }
      const z = zoomRef.current;
      const inset = chromeInsets(el);
      const frameW = Math.max(48, w - inset.left - inset.right);
      const frameH = Math.max(48, h - inset.top - inset.bottom);
      const cam = {
        zoom: z,
        pan: {
          x: inset.left + frameW / 2 - (target.x + NODE_W / 2) * z,
          y: inset.top + frameH / 2 - (target.y + NODE_H / 2) * z,
        },
      };
      ignoreReleaseUntil.current = performance.now() + 220;
      if (animate) animateCameraTo(cam, 280);
      else {
        setZoom(cam.zoom);
        setPan(cam.pan);
      }
    },
    [animateCameraTo]
  );

  const applyFit = useCallback(
    (animate = false, mode = "auto", { forceLayout = false } = {}) => {
      const run = () => {
        const useOverrides = !forceLayout && overrides && Object.keys(overrides).length;
        const layoutNodes = useOverrides
          ? targetLayout.nodes.map((n) => {
              const o = overrides[n.id];
              return o ? { ...n, x: o.x, y: o.y } : n;
            })
          : targetLayout.nodes;
        const layoutForCam =
          layoutNodes === targetLayout.nodes
            ? targetLayout
            : { ...targetLayout, nodes: layoutNodes };

        let cam;
        if (mode === "window") {
          cam = fitCamera(layoutForCam, wrapRef.current, layoutNodes);
        } else if (mode === "pack") {
          // Keep current pan/zoom — packed overrides are already viewport-centered.
          cam = { zoom: zoomRef.current, pan: { ...panRef.current } };
        } else if (mode === "legible") {
          cam = fitLegible(layoutForCam, wrapRef.current, focusPath);
        } else {
          cam =
            cameraForLayout(layoutForCam, { focusChanged: true, structureChanged: true }) ||
            fitLegible(layoutForCam, wrapRef.current, focusPath);
        }
        if (cam?._tiny) needsSizeFitRef.current = true;
        if (animate) animateCameraTo(cam);
        else {
          setZoom(cam.zoom);
          setPan(cam.pan);
        }
      };
      requestAnimationFrame(() => requestAnimationFrame(run));
    },
    [targetLayout, animateCameraTo, focusPath, overrides]
  );

  // Structural transition: fly-out exits, morph/keep survivors, appear entrants + camera fit
  useEffect(() => {
    const next = targetLayout;
    const prev = prevLayoutRef.current;
    if (animRef.current) cancelAnimationFrame(animRef.current);

    const focusChanged = focusRef.current !== focusPath;
    focusRef.current = focusPath;
    const prevIds = new Set((prev?.nodes || []).map((n) => n.id));
    const nextIds = next.nodes.map((n) => n.id);
    const structureChanged =
      !prev ||
      prevIds.size !== nextIds.length ||
      nextIds.some((id) => !prevIds.has(id));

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
        cameraForLayout(next, { focusChanged: true, structureChanged: true }) ||
        fitLegible(next, wrapRef.current, focusPath);
      if (cam?._tiny) needsSizeFitRef.current = true;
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
    // Always reframe when focus or visible membership changes. Pack / Fit / Window
    // only change *how* we fit — they must not gate whether enter-directory recenters.
    if (focusChanged || structureChanged || fitToWindowRef.current || packToFrameRef.current) {
      ignoreReleaseUntil.current = performance.now() + duration + 120;
      const fitNow = () => {
        if (
          !focusChanged &&
          !structureChanged &&
          !fitToWindowRef.current &&
          !packToFrameRef.current
        ) {
          return;
        }
        const cam = cameraForLayout(next, { focusChanged, prev, structureChanged });
        if (cam?._tiny) needsSizeFitRef.current = true;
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
    if (!Object.keys(overrides).length) {
      // Reset / Pack-off: snap back to layout positions (overrides alone used to no-op here).
      setDisplayNodes(targetLayout.nodes.map((n) => ({ ...n, opacity: 1, scale: 1 })));
      if (pendingResetFit.current) {
        pendingResetFit.current = false;
        ignoreReleaseUntil.current = performance.now() + 220;
        applyFit(true, "legible", { forceLayout: true });
      }
      return;
    }
    setDisplayNodes((nodes) =>
      nodes.map((n) => {
        const ov = overrides[n.id];
        return ov ? { ...n, x: ov.x, y: ov.y } : n;
      })
    );
    // Intentionally only react to overrides — layout transitions own displayNodes otherwise.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const prevFitToWindow = useRef(fitToWindow);
  useEffect(() => {
    const wasOn = prevFitToWindow.current;
    prevFitToWindow.current = fitToWindow;
    if (fitToWindow && !wasOn && didInitialFit.current) {
      if (packToFrame) onPackToFrameChange?.(false);
      ignoreReleaseUntil.current = performance.now() + 200;
      applyFit(true, "window");
    }
  }, [fitToWindow, packToFrame, onPackToFrameChange, applyFit]);

  const prevPack = useRef(packToFrame);
  const packStructureKey = useMemo(
    () =>
      JSON.stringify({
        focusPath,
        maxDepthBelow,
        ids: targetLayout.nodes.map((n) => n.id),
      }),
    [focusPath, maxDepthBelow, targetLayout.nodes]
  );

  useEffect(() => {
    const wasOn = prevPack.current;
    prevPack.current = packToFrame;
    if (!packToFrame) {
      if (wasOn) onOverridesChange?.({});
      return;
    }
    if (!didInitialFit.current) return;
    if (fitToWindow) onFitToWindowChange?.(false);

    const el = wrapRef.current;
    if (!el || !targetLayout.nodes.length) return;
    const z = zoomRef.current;
    // Compact tree pack + center on the current viewport (varying edge lengths).
    const packed = computePackedOverrides(
      targetLayout.nodes,
      el.clientWidth,
      el.clientHeight,
      z,
      {
        pan: panRef.current,
        edges: targetLayout.edges,
      }
    );
    onOverridesChange?.(packed);
    ignoreReleaseUntil.current = performance.now() + 280;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packToFrame, packStructureKey, spacingX, spacingY]);

  // Pack positions are already framed on the open viewport — do not re-fit from
  // the un-packed layout bounds (that was shifting the camera away).
  useEffect(() => {
    if (!packToFrame || !didInitialFit.current) return;
    ignoreReleaseUntil.current = performance.now() + 200;
  }, [packToFrame, overrides]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    const onPointerDown = (ev) => {
      // Don't steal clicks from overlay UI (banner Back button, view panel, nav, search…)
      if (
        ev.target.closest(
          ".node, .graph-chrome, .gv-top-center, .gv-minimap, .gv-tools-tray, .structural-banner, .structural-loading, .hint, .stage-meta-float, button, input, a, label, select"
        )
      ) {
        return;
      }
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
      // Only unlock Pack/Window on a real background pan, not click jitter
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
    const handler = (ev) => {
      const mode = ev?.detail?.mode || "auto";
      const path = ev?.detail?.path;
      if (mode === "center" || (path != null && mode === "node")) {
        // Wait for layout to settle, then frame the neighborhood (not a stale display node).
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            applyFit(true, "legible");
            if (path != null && path !== "") {
              // Fine-tune pan onto the selected path after legible zoom.
              requestAnimationFrame(() => centerOnPath(path, { animate: true }));
            }
          });
        });
        return;
      }
      applyFit(true, mode);
    };
    window.addEventListener("codebase-graph-fit", handler);
    return () => window.removeEventListener("codebase-graph-fit", handler);
  }, [applyFit, centerOnPath]);

  useEffect(() => {
    if (!didInitialFit.current) return;
    if (!fitToWindow && !packToFrame) return;
    ignoreReleaseUntil.current = performance.now() + 200;
    applyFit(true, packToFrame ? "pack" : "window");
  }, [inspectorCollapsed, fitToWindow, packToFrame, applyFit]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let timer = null;
    let lastW = el.clientWidth;
    let lastH = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (Math.abs(w - lastW) < 2 && Math.abs(h - lastH) < 2) return;
      const prevW = lastW;
      const prevH = lastH;
      const wasTiny = prevW < 48 || prevH < 48;
      lastW = w;
      lastH = h;
      if (w < GRAPH_SELECT_MIN_WIDTH && selectModeRef.current) {
        setSelectMode(false);
        setMarquee(null);
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (w < 48 || h < 48) return;
        // Recover from fits that ran before the canvas had a real size.
        if (needsSizeFitRef.current || wasTiny) {
          needsSizeFitRef.current = false;
          ignoreReleaseUntil.current = performance.now() + 150;
          applyFit(false, "legible");
          return;
        }
        if (packToFrameRef.current) {
          const z = zoomRef.current;
          const packed = computePackedOverrides(targetLayout.nodes, w, h, z, {
            pan: panRef.current,
            edges: targetLayout.edges,
          });
          onOverridesChange?.(packed);
          ignoreReleaseUntil.current = performance.now() + 150;
          return;
        }
        if (fitToWindowRef.current) {
          ignoreReleaseUntil.current = performance.now() + 150;
          applyFit(false, "window");
          return;
        }
        // Default: keep the graph top-anchored when the pane grows/shrinks.
        // Horizontal: preserve the world point under the previous center.
        // Vertical: keep screen Y stable so spare height piles below, not above.
        ignoreReleaseUntil.current = performance.now() + 150;
        const p = panRef.current;
        setPan({
          x: p.x + (w - prevW) / 2,
          y: p.y,
        });
      }, 60);
    });
    ro.observe(el);
    const stage = el.closest(".stage");
    if (stage) ro.observe(stage);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
    };
  }, [applyFit, targetLayout.nodes, targetLayout.edges, onOverridesChange]);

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
      className={`canvas-wrap${selectMode ? " is-selecting" : ""}${inStructuralMode ? " is-structural" : ""}${structuralLoading ? " is-structural-loading" : ""}${chromeStack ? " is-chrome-stack" : ""}`}
      ref={wrapRef}
    >
      {inStructuralMode ? (
        <div className="structural-banner">
          <span>
            {structuralLoading
              ? `Loading ${structuralGraph?.mode || "impact"} · ${structuralPendingPath || "…"}`
              : structuralError
                ? `Failed · ${structuralError}`
                : `${
                    structuralGraph?.summary?.startsWith("Trace")
                      ? "Trace view"
                      : structuralGraph?.mode === "relations"
                        ? "Relations view"
                        : "Impact view"
                  }${structuralGraph?.center ? ` · ${structuralGraph.center}` : ""}`}
          </span>
          <div className="structural-banner-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onExitToOrigin?.()}
              title={`Return to the directory focus you had when opening this view${
                structuralOriginFocus != null
                  ? ` (${structuralOriginFocus || rootName})`
                  : ""
              }`}
            >
              Origin graph
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onExitToCurrentFile?.()}
              title="Exit and show the filesystem graph rooted at this file’s folder"
            >
              Here in files
            </button>
          </div>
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
        <div className={`gv-tools-tray${toolsExpanded ? " is-expanded" : ""}`}>
          <div className="gv-tools-tray-head">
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
                placeholder="Add files to graph…"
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
            <button
              type="button"
              className="gv-tools-fold"
              onClick={() => setToolsExpanded((v) => !v)}
              aria-expanded={toolsExpanded}
              title={toolsExpanded ? "Fold graph tools" : "Expand graph tools"}
            >
              <span aria-hidden="true">{toolsExpanded ? "▾" : "▸"}</span>
              Tools
            </button>
          </div>
          {toolsExpanded ? (
            <div className="gv-tools-tray-body">
              <div className="gv-toolbar gv-toolbar-main" role="toolbar" aria-label="Graph tools">
                <div className="gv-tool-group gv-tool-group-main">
                  <button
                    type="button"
                    className={`gv-tool-btn gv-tool-btn--icon gv-nav-select${selectMode ? " is-active" : ""}`}
                    onClick={() => setSelectMode((v) => !v)}
                    title="Drag a box to select nodes (or hold Shift while dragging)"
                    aria-pressed={selectMode}
                    aria-label="Select"
                  >
                    <GvIconSelect />
                  </button>
                  <span className="graph-nav-sep graph-nav-sep--select" aria-hidden="true" />
                  <button
                    type="button"
                    className="gv-tool-btn gv-tool-btn--icon"
                    disabled={!focusPath}
                    onClick={() => onFocus(parentPath(focusPath) ?? "")}
                    title="Focus parent directory"
                    aria-label="Up"
                  >
                    <GvIconUp />
                  </button>
                  <button
                    type="button"
                    className="gv-tool-btn gv-tool-btn--icon"
                    onClick={() => onFocusRoot?.()}
                    title="Focus repository root"
                    aria-label="Root"
                  >
                    <GvIconHome />
                  </button>
                  <span className="graph-nav-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className={`gv-tool-btn gv-tool-btn--icon${packToFrame ? " is-active" : ""}`}
                    onClick={() => onPackToFrameChange?.(!packToFrame)}
                    title="Pack layout into the frame (stays on until toggled off)"
                    aria-label="Pack"
                    aria-pressed={packToFrame}
                  >
                    <GvIconPack />
                  </button>
                  <button
                    type="button"
                    className="gv-tool-btn gv-tool-btn--icon"
                    onClick={() => {
                      if (fitToWindow) onFitToWindowChange?.(false);
                      ignoreReleaseUntil.current = performance.now() + 220;
                      applyFit(true, "legible");
                    }}
                    title="One-shot: readable zoom"
                    aria-label="Fit"
                  >
                    <GvIconFit />
                  </button>
                  <button
                    type="button"
                    className="gv-tool-btn gv-tool-btn--icon"
                    onClick={() => {
                      if (fitToWindow) onFitToWindowChange?.(false);
                      ignoreReleaseUntil.current = performance.now() + 220;
                      applyFit(true, "window");
                    }}
                    title="One-shot: fit entire graph in the window"
                    aria-label="Window"
                  >
                    <GvIconWindow />
                  </button>
                </div>
                {multiSelected.size > 0 && (
                  <div className="gv-tool-group gv-tool-group-selection">
                    <span className="graph-select-count">{multiSelected.size}</span>
                    <button type="button" className="gv-tool-btn is-active" onClick={hideMultiSelected} title="Hide selected (H)">
                      Hide
                    </button>
                    <button type="button" className="gv-tool-btn" onClick={() => setMultiSelected(new Set())}>
                      Clear
                    </button>
                  </div>
                )}
                {hiddenList.length > 0 && (
                  <button
                    type="button"
                    className={`gv-tool-btn${hiddenOpen ? " is-active" : ""}`}
                    onClick={() => setHiddenOpen((v) => !v)}
                    aria-expanded={hiddenOpen}
                    title="Show hidden nodes"
                  >
                    Hidden ({hiddenList.length})
                  </button>
                )}
              </div>
              <div className="gv-tools-row gv-tools-row-layout">
                <button
                  type="button"
                  className={`gv-layout-fold${layoutOpen ? " is-active" : ""}`}
                  onClick={() => setLayoutOpen((v) => !v)}
                  aria-expanded={layoutOpen}
                  title={layoutOpen ? "Fold layout controls" : "Expand layout controls"}
                >
                  <span aria-hidden="true">{layoutOpen ? "▾" : "▸"}</span>
                  Layout
                </button>
              </div>
              {layoutOpen ? (
                <div className="gv-layout-panel" role="region" aria-label="Layout">
                  <div className="gv-layout-panel-head">
                    <strong>Layout</strong>
                  </div>
                  <label className="gv-inline" title="Horizontal spacing">
                    <span>Stretch</span>
                    <input
                      type="range"
                      min="0.5"
                      max="6"
                      step="0.1"
                      value={spacingX}
                      onChange={(e) => onSpacingXChange?.(Number(e.target.value))}
                    />
                    <span className="gv-field-val">{spacingX.toFixed(1)}</span>
                  </label>
                  <label className="gv-inline" title="Vertical spacing">
                    <span>Rank gap</span>
                    <input
                      type="range"
                      min="0.5"
                      max="5"
                      step="0.1"
                      value={spacingY}
                      onChange={(e) => onSpacingYChange?.(Number(e.target.value))}
                    />
                    <span className="gv-field-val">{spacingY.toFixed(1)}</span>
                  </label>
                  <label className="gv-inline" title="Depth rows">
                    <span>Rows</span>
                    <input
                      type="range"
                      min="1"
                      max="6"
                      step="1"
                      value={maxDepthBelow}
                      onChange={(e) => onMaxDepthChange?.(Number(e.target.value))}
                    />
                    <span className="gv-field-val">{maxDepthBelow}</span>
                  </label>
                  <div className="gv-tool-group gv-zoom-group gv-layout-panel-zoom">
                    <button
                      type="button"
                      className="gv-tool-btn gv-tool-btn--icon"
                      aria-label="Zoom out"
                      onClick={() => {
                        const next = Math.max(0.15, Math.round((zoomRef.current - 0.01) * 100) / 100);
                        setZoom(next);
                      }}
                    >
                      −
                    </button>
                    <span className="gv-zoom-label">{Math.round(zoom * 100)}%</span>
                    <button
                      type="button"
                      className="gv-tool-btn gv-tool-btn--icon"
                      aria-label="Zoom in"
                      onClick={() => {
                        const next = Math.min(2.5, Math.round((zoomRef.current + 0.01) * 100) / 100);
                        setZoom(next);
                      }}
                    >
                      +
                    </button>
                  </div>
                  <div className="gv-layout-panel-foot">
                    <button
                      type="button"
                      className="gv-tool-btn"
                      onClick={() => onSaveLayoutPreset?.()}
                      title="Save spacing as default"
                    >
                      Save preset
                    </button>
                    <button
                      type="button"
                      className="gv-tool-btn"
                      onClick={() => {
                        if (packToFrame) onPackToFrameChange?.(false);
                        if (fitToWindow) onFitToWindowChange?.(false);
                        onResetLayoutPreset?.();
                        pendingResetFit.current = true;
                        ignoreReleaseUntil.current = performance.now() + 220;
                        onResetOverrides?.();
                        if (!overrides || !Object.keys(overrides).length) {
                          pendingResetFit.current = false;
                          applyFit(true, "legible", { forceLayout: true });
                        }
                      }}
                      title="Reset layout spacing and camera"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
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
                  onDoubleClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openGraphHitAt(i);
                  }}
                  title={
                    h.kind === "file"
                      ? "Double-click to open in Workspace"
                      : "Double-click to open folder"
                  }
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
            const hovered =
              hoveredPath != null && (n.path === hoveredPath || (n.path === "" && hoveredPath === ""));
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
              hovered ? "is-hovered" : "",
            ]
              .filter(Boolean)
              .join(" ");

            let sub = "";
            if (n.structRole === "center") sub = structuralGraph?.mode === "relations" ? "selected" : "changed";
            else if (n.structRole === "impact") sub = "impacted";
            else if (n.structRole === "caller") sub = "caller";
            else if (n.structRole === "callee") sub = "callee";
            else if (n.structRole === "test") sub = "test";
            else if (n.kind === "dir") {
              if (n.role === "parent-stub") sub = "up";
              else sub = formatDirStats(n.counts);
            } else if (n.kind === "more") sub = "more";

            const scale = n.scale ?? 1;
            const opacity = n.opacity ?? 1;
            const label = n.path === "" ? rootName : n.name;
            const nw = nodeWidthFor(label, n.kind, sub);
            const nh = n.kind === "file" ? 36 : NODE_H;
            const rx = n.kind === "dir" ? 10 : n.kind === "more" ? 8 : 6;
            const fileLang = n.kind === "file" ? langFromName(n.name) : "";
            const dirLangs = n.kind === "dir" && Array.isArray(n.langs) ? n.langs : null;
            const hasLangBar = Boolean(fileLang || (dirLangs && dirLangs.length));
            const barW = 6;
            const contentX = hasLangBar ? 14 : 10;
            const clipId = `node-clip-${String(n.id).replace(/[^a-zA-Z0-9_-]/g) || "x"}${n.role === "exit" ? "-e" : ""}`;
            const showFolderIcon = n.kind === "dir" && n.role !== "exit";
            const showFileIcon = n.kind === "file";
            const iconSize = 14;
            const labelMax = Math.max(8, Math.floor((nw - contentX - iconSize - 16) / (n.kind === "file" ? 6.4 : 7)));

            return (
              <g
                key={n.id + (n.role === "exit" ? "-exit" : "")}
                className={classes}
                transform={`translate(${n.x + NODE_W / 2} ${n.y + NODE_H / 2}) scale(${scale}) translate(${-nw / 2} ${-nh / 2})`}
                opacity={opacity}
                style={{ pointerEvents: n.role === "exit" ? "none" : undefined }}
                tabIndex={n.role === "exit" ? -1 : 0}
                role="button"
                aria-label={`${n.kind} ${n.name}`}
                onPointerEnter={() => {
                  if (n.role !== "exit" && n.kind !== "more") setHoveredPath(n.path ?? "");
                }}
                onPointerLeave={() => setHoveredPath(null)}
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
                        centerOnPath(n.path ?? "");
                        return;
                      }
                      if (n.role === "parent-stub") {
                        onFocus(parentPath(focusPath) ?? "");
                        onSelect(n.path, n.segments, "dir");
                        return;
                      }
                      onSelect(n.path, n.segments, n.kind);
                      centerOnPath(n.path ?? "");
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
                <defs>
                  <clipPath id={clipId}>
                    <rect width={nw} height={nh} rx={rx} ry={rx} />
                  </clipPath>
                </defs>
                <rect className="node-rect" width={nw} height={nh} rx={rx} ry={rx} />
                {hasLangBar ? (
                  <g className="node-lang-stack" clipPath={`url(#${clipId})`}>
                    {fileLang ? (
                      <rect className={`node-lang is-${fileLang}`} x={0} y={0} width={barW} height={nh} />
                    ) : null}
                    {dirLangs?.length
                      ? (() => {
                          let y = 0;
                          return dirLangs.map((seg) => {
                            const h = Math.max(1, (seg.pct / 100) * nh);
                            const el = (
                              <rect
                                key={seg.lang}
                                className={`node-lang is-${seg.lang}`}
                                x={0}
                                y={y}
                                width={barW}
                                height={h}
                              />
                            );
                            y += h;
                            return el;
                          });
                        })()
                      : null}
                  </g>
                ) : null}
                {showFolderIcon ? <FolderIcon x={contentX} y={sub ? 9 : (nh - iconSize) / 2} /> : null}
                {showFileIcon ? <FileIcon x={contentX} y={(nh - iconSize) / 2} /> : null}
                <text
                  className="node-label"
                  x={contentX + (showFolderIcon || showFileIcon ? iconSize + 6 : 0)}
                  y={n.kind === "file" || !sub ? nh / 2 + 4 : 22}
                  textAnchor="start"
                >
                  {truncate(label, labelMax)}
                </text>
                {sub && n.kind !== "file" ? (
                  <text className="node-sub" x={contentX} y={38} textAnchor="start">
                    {sub}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
      </svg>

      <div className="gv-top-center">
        <div className="gv-focus-chip" title={focusPath || rootName}>
          <span className="gv-focus-chip-icon" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="2.2" fill="currentColor" />
              <circle cx="8" cy="8" r="5.2" stroke="currentColor" strokeWidth="1.4" />
              <path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </span>
          <span className="gv-focus-chip-text">
            <strong className="gv-focus-chip-name">
              {focusPath ? focusPath.split("/").filter(Boolean).pop() : rootName}
            </strong>
            <span className="gv-focus-chip-meta">
              {displayNodes.filter((n) => n.role !== "exit").length} nodes · depth {maxDepthBelow}
            </span>
          </span>
        </div>
        <div className="gv-legend" aria-hidden="true">
          <span className="gv-legend-item">
            <span className="gv-legend-swatch gv-legend-width" />
            width = contents
          </span>
          <span className="gv-legend-sep" />
          <span className="gv-legend-item">
            <span className="gv-legend-swatch gv-legend-lang" />
            language
          </span>
        </div>
      </div>

      <div className="gv-minimap" aria-hidden="true">
          <svg viewBox="0 0 120 80" preserveAspectRatio="xMidYMid meet">
            {(() => {
              const nodes = displayNodes.filter((n) => n.role !== "exit");
              if (!nodes.length) return null;
              let minX = Infinity;
              let minY = Infinity;
              let maxX = -Infinity;
              let maxY = -Infinity;
              for (const n of nodes) {
                minX = Math.min(minX, n.x);
                minY = Math.min(minY, n.y);
                maxX = Math.max(maxX, n.x + NODE_W);
                maxY = Math.max(maxY, n.y + NODE_H);
              }
              const bw = Math.max(1, maxX - minX);
              const bh = Math.max(1, maxY - minY);
              const pad = 10;
              const sx = (120 - pad * 2) / bw;
              const sy = (80 - pad * 2) / bh;
              const s = Math.min(sx, sy);
              return nodes.map((n) => {
                const selected =
                  n.path === selectedPath || (n.path === "" && selectedPath === "");
                return (
                  <rect
                    key={`mm-${n.id}`}
                    className={`gv-minimap-node${n.kind === "dir" ? " is-dir" : ""}${selected ? " is-selected" : ""}`}
                    x={pad + (n.x - minX) * s}
                    y={pad + (n.y - minY) * s}
                    width={Math.max(2, NODE_W * s * 0.85)}
                    height={Math.max(2, NODE_H * s * 0.7)}
                    rx={1}
                  />
                );
              });
            })()}
          </svg>
        </div>

      <div className="gv-bottom-chrome">
        <div className="gv-status">
          <span>
            {structuralGraph
              ? `${structuralGraph.mode} · ${displayNodes.filter((n) => n.role !== "exit").length} nodes`
              : chromeStack
                ? `${displayNodes.filter((n) => n.kind !== "more" && n.role !== "exit").length} nodes`
                : `focus: ${focusPath || rootName} · ${
                    displayNodes.filter((n) => n.kind !== "more" && n.role !== "exit").length
                  } nodes`}
          </span>
          {!chromeStack ? (
            <span className="gv-status-hint">
              {hoveredPath != null
                ? hoveredPath || rootName
                : structuralGraph
                  ? "Origin restores starting focus · Here in files roots on selection"
                  : "Double-click folder to enter · file to open in workspace"}
            </span>
          ) : null}
        </div>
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
