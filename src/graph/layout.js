import { langCounts, langSegments } from "./lang";

export const NODE_W = 168;
export const NODE_H = 52;
export const RANK_GAP = 88;
export const NODE_GAP = 28;
export const CHILD_PAGE = 24;

/**
 * Pack all visible nodes into the current viewport at a fixed zoom.
 *
 * Strategy: walk the visible tree, and for each parent's children assign
 * positions from a flat sibling list with *varying* vertical depths (fan +
 * wrap) so edges differ in length — not one shared Y per tree-depth rank.
 * Finally translate so the packed bbox is centered in the open graph window.
 */
export function computePackedOverrides(
  nodes,
  wrapW,
  wrapH,
  zoom,
  {
    pad = 36,
    chromeTop = 52,
    minGapX = 12,
    minGapY = 22,
    pan = { x: 0, y: 0 },
    edges = [],
  } = {}
) {
  const list = (nodes || []).filter((n) => n && n.role !== "exit");
  if (!list.length || wrapW < 96 || wrapH < 96) return {};

  const z = Math.max(0.2, Number(zoom) || 1);
  const left = pad;
  const right = wrapW - pad;
  const top = pad + chromeTop;
  const bottom = wrapH - pad;
  const availW = Math.max(96, (right - left) / z);
  const availH = Math.max(96, (bottom - top) / z);
  const viewCX = ((left + right) / 2 - (pan?.x || 0)) / z;
  // Prefer top of the clear frame; only mid-pane when the pack is tall.
  const viewTop = (top - (pan?.y || 0)) / z;
  const viewCY = ((top + bottom) / 2 - (pan?.y || 0)) / z;

  const byId = new Map(list.map((n) => [n.id, n]));
  const childrenOf = new Map();
  const parentOf = new Map();
  for (const e of edges || []) {
    if (!e || !byId.has(e.from) || !byId.has(e.to)) continue;
    parentOf.set(e.to, e.from);
    if (!childrenOf.has(e.from)) childrenOf.set(e.from, []);
    childrenOf.get(e.from).push(e.to);
  }
  for (const [, kids] of childrenOf) {
    kids.sort((a, b) => {
      const na = byId.get(a)?.name || "";
      const nb = byId.get(b)?.name || "";
      return String(na).localeCompare(String(nb));
    });
  }

  // Roots = visible nodes with no visible parent (focus / orphans).
  const roots = list.filter((n) => !parentOf.has(n.id));
  roots.sort((a, b) => {
    if (a.role === "focus") return -1;
    if (b.role === "focus") return 1;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });

  const pos = new Map(); // id -> { x, y }
  const colsFit = Math.max(1, Math.floor((availW + minGapX) / (NODE_W + minGapX)));

  /**
   * Place a sibling list under a parent anchor. Depth (Y) varies across the
   * list via wrap-rows + a per-index stagger so edges aren't uniform.
   * Spreads into available width/height instead of clustering tightly.
   */
  function placeSiblingList(childIds, anchorX, anchorY) {
    const n = childIds.length;
    if (!n) return { maxY: anchorY };

    // Prefer wrapping enough to create depth variation when many siblings.
    let cols = Math.max(1, Math.min(colsFit, n));
    if (n >= 6) cols = Math.min(cols, Math.max(3, Math.ceil(Math.sqrt(n * 1.2))));
    const rows = Math.ceil(n / cols);

    // Spread gaps to use most of the open window (not min-tight clustering).
    const gapX =
      cols <= 1
        ? minGapX
        : Math.max(minGapX, Math.min(NODE_W * 1.35, (availW - cols * NODE_W) / (cols - 1)));
    const budgetBelow = Math.max(NODE_H + minGapY, availH * 0.9);
    let rowPitch =
      rows <= 1
        ? NODE_H + Math.max(minGapY, Math.min(72, availH * 0.12))
        : Math.max(NODE_H + minGapY, Math.min(NODE_H + 96, budgetBelow / rows));

    const blockW = cols * NODE_W + (cols - 1) * gapX;
    const blockLeft = anchorX + NODE_W / 2 - blockW / 2;

    let maxY = anchorY;
    for (let i = 0; i < n; i++) {
      const id = childIds[i];
      const col = i % cols;
      const row = Math.floor(i / cols);

      const depthJitter = ((i * 5) % 7) * Math.min(14, rowPitch * 0.14);
      const brick = row % 2 === 1 ? gapX * 0.4 : 0;
      const fromCenter = col - (cols - 1) / 2;
      const fanX = fromCenter * Math.max(6, gapX * 0.08);
      const edgeBoost =
        Math.abs(fromCenter) * Math.min(22, gapX * 0.12) + row * (rowPitch * 0.1);

      const x = blockLeft + col * (NODE_W + gapX) + brick + fanX;
      const y = anchorY + NODE_H + Math.max(minGapY, rowPitch * 0.35) + row * rowPitch + depthJitter + edgeBoost;

      pos.set(id, { x, y });
      maxY = Math.max(maxY, y + NODE_H);
    }
    return { maxY };
  }

  function expand(id) {
    const p = pos.get(id);
    if (!p) return;
    const kids = childrenOf.get(id) || [];
    if (!kids.length) return;
    // Sibling list → each child gets its own depth (Y), then recurse.
    placeSiblingList(kids, p.x, p.y);
    for (const kid of kids) expand(kid);
  }

  if (roots.length === 1) {
    pos.set(roots[0].id, { x: (availW - NODE_W) / 2, y: 0 });
    expand(roots[0].id);
  } else if (roots.length > 1) {
    placeSiblingList(
      roots.map((r) => r.id),
      (availW - NODE_W) / 2,
      -NODE_H - minGapY
    );
    for (const r of roots) expand(r.id);
  }

  // Stragglers not reached via edges — treat as one more varying-depth list.
  const missing = list.filter((n) => !pos.has(n.id));
  if (missing.length) {
    let anchorY = 0;
    for (const p of pos.values()) anchorY = Math.max(anchorY, p.y);
    placeSiblingList(
      missing.map((n) => n.id),
      (availW - NODE_W) / 2,
      anchorY
    );
  }

  if (!pos.size) return {};

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pos.values()) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + NODE_W);
    maxY = Math.max(maxY, p.y + NODE_H);
  }

  let bw = Math.max(1, maxX - minX);
  let bh = Math.max(1, maxY - minY);
  // Expand or shrink so the pack uses most of the open graph window.
  const fill = 0.92;
  let scaleX = (availW * fill) / bw;
  let scaleY = (availH * fill) / bh;
  scaleX = Math.max(0.25, Math.min(4, scaleX));
  scaleY = Math.max(0.25, Math.min(4, scaleY));

  const packed = [];
  for (const [id, p] of pos) {
    packed.push({
      id,
      x: minX + (p.x - minX) * scaleX,
      y: minY + (p.y - minY) * scaleY,
    });
  }

  minX = Infinity;
  minY = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;
  for (const p of packed) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + NODE_W);
    maxY = Math.max(maxY, p.y + NODE_H);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const packedH = Math.max(1, maxY - minY);
  const spareY = availH - packedH;
  const topBias = spareY > Math.max(packedH * 0.75, availH * 0.28);
  const dx = viewCX - cx;
  const topPad = Math.min(56, Math.max(20, availH * 0.035));
  const dy = topBias ? viewTop + topPad - minY : viewCY - cy;

  const overrides = {};
  for (const p of packed) {
    overrides[p.id] = {
      x: Number((p.x + dx).toFixed(2)),
      y: Number((p.y + dy).toFixed(2)),
    };
  }
  return overrides;
}

/** @deprecated Prefer computePackedOverrides. */
export function computePackSpacing(
  nodes,
  wrapW,
  wrapH,
  { pad = 56, minS = 0.35, maxS = 6, zoom = 1 } = {}
) {
  const list = (nodes || []).filter((n) => n && n.role !== "exit" && n.kind !== "more");
  if (!list.length || wrapW < 96 || wrapH < 96) {
    return { spacingX: 1, spacingY: 1 };
  }
  const z = Math.max(0.2, Number(zoom) || 1);
  const byDepth = new Map();
  for (const n of list) {
    const d = Number.isFinite(n.depth) ? n.depth : 0;
    if (!byDepth.has(d)) byDepth.set(d, []);
    byDepth.get(d).push(n);
  }
  const depths = [...byDepth.keys()].sort((a, b) => a - b);
  let maxCount = 1;
  for (const d of depths) maxCount = Math.max(maxCount, byDepth.get(d).length);
  const minD = depths[0];
  const maxD = depths[depths.length - 1];
  const rankSteps = Math.max(1, maxD - minD);
  const availW = Math.max(96, (wrapW - pad * 2) / z);
  const availH = Math.max(96, (wrapH - pad * 2) / z);

  let sx =
    maxCount <= 1
      ? 1.15
      : (availW - maxCount * NODE_W) / Math.max(1, (maxCount - 1) * NODE_GAP);
  let sy =
    rankSteps <= 0
      ? 1.1
      : (availH - NODE_H * (rankSteps + 1)) / Math.max(1, rankSteps * RANK_GAP);

  sx = Math.min(maxS, Math.max(minS, sx));
  sy = Math.min(maxS, Math.max(minS, sy));
  return { spacingX: Number(sx.toFixed(2)), spacingY: Number(sy.toFixed(2)) };
}

export function pathKey(segments) {
  return segments.join("/");
}

export function segmentsFromPath(path) {
  if (!path) return [];
  return path.split("/").filter(Boolean);
}

export function findNode(tree, segments) {
  let node = tree;
  for (const part of segments) {
    if (!node || node.kind !== "dir") return null;
    node = (node.children || []).find((c) => c.name === part) || null;
  }
  return node;
}

export function childCounts(node) {
  const children = node?.children || [];
  let dirs = 0;
  let files = 0;
  for (const c of children) {
    if (c.kind === "dir") dirs += 1;
    else files += 1;
  }
  const loc = node?.loc != null ? Number(node.loc) : null;
  return {
    dirs,
    files,
    total: children.length,
    loc: Number.isFinite(loc) ? loc : null,
  };
}

export function sortChildren(children) {
  return [...(children || [])].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
}

/**
 * Visible subgraph rooted at focusPath.
 * - Shows an optional parent stub above focus (to navigate up)
 * - Only expands descendants of focus within maxDepthBelow
 * - Sibling branches outside the focus lineage are omitted
 */
export function collectVisible(tree, expanded, hidden, pageByPath = {}, options = {}) {
  const {
    focusPath = "",
    maxDepthBelow = 2,
    showParentStub = true,
  } = options;

  const nodes = [];
  const edges = [];
  const focusSegs = segmentsFromPath(focusPath);
  const focusNode = findNode(tree, focusSegs);
  if (!focusNode) {
    return { nodes, edges, focusPath: "" };
  }

  // Parent stub (compact: one node to go up)
  if (showParentStub && focusSegs.length > 0) {
    const parentSegs = focusSegs.slice(0, -1);
    const parent = findNode(tree, parentSegs);
    if (parent) {
      const parentPath = pathKey(parentSegs);
      nodes.push({
        id: parentPath || "__root__",
        path: parentPath,
        segments: parentSegs.slice(),
        name: parentSegs.length ? parent.name : tree.name,
        kind: "dir",
        depth: 0,
        role: "parent-stub",
        expanded: false,
        counts: childCounts(parent),
        langs: langSegments(langCounts(parent).counts),
      });
      edges.push({
        from: parentPath || "__root__",
        to: focusPath || "__root__",
      });
    }
  }

  const focusDepthOffset = showParentStub && focusSegs.length > 0 ? 1 : 0;

  function walk(node, segments, depthFromFocus) {
    const path = pathKey(segments);
    if (path !== focusPath && path !== "" && hidden.has(path)) return;
    if (focusPath && path !== focusPath && hidden.has(path)) return;

    const absDepth = focusDepthOffset + depthFromFocus;
    const counts = node.kind === "dir" ? childCounts(node) : null;
    const langs =
      node.kind === "dir"
        ? langSegments(langCounts(node).counts)
        : null;
    // Under focus: only treat as expanded if in expanded set AND within depth budget
    // Focus itself is always "open" for showing children when expanded.has(focus) or we auto-expand focus
    const canExpand =
      node.kind === "dir" &&
      depthFromFocus < maxDepthBelow &&
      (expanded.has(path) || path === focusPath);
    const isExpanded = Boolean(canExpand && (expanded.has(path) || path === focusPath));

    nodes.push({
      id: path || "__root__",
      path,
      segments: segments.slice(),
      name: node.name,
      kind: node.kind,
      depth: absDepth,
      depthFromFocus,
      role: path === focusPath ? "focus" : "node",
      expanded: isExpanded,
      counts,
      langs,
    });

    if (!isExpanded) return;

    const kids = sortChildren(node.children);
    const page = pageByPath[path] || 0;
    const start = page * CHILD_PAGE;
    const slice = kids.slice(start, start + CHILD_PAGE);
    const hasMore = kids.length > start + CHILD_PAGE;
    const hasPrev = page > 0;

    for (const child of slice) {
      const childSegs = segments.concat(child.name);
      const childPath = pathKey(childSegs);
      if (hidden.has(childPath)) continue;
      edges.push({ from: path || "__root__", to: childPath });
      walk(child, childSegs, depthFromFocus + 1);
    }

    if (hasMore || hasPrev) {
      const moreId = `${path || "__root__"}::__more__`;
      nodes.push({
        id: moreId,
        path,
        segments: segments.slice(),
        name: hasMore
          ? `More (${start + slice.length + 1}–${kids.length})`
          : "Previous",
        kind: "more",
        depth: absDepth + 1,
        depthFromFocus: depthFromFocus + 1,
        role: "more",
        page,
        parentPath: path,
        hasMore,
        hasPrev,
      });
      edges.push({ from: path || "__root__", to: moreId });
    }
  }

  // Ensure focus is expanded so its children show
  walk(focusNode, focusSegs, 0);

  return { nodes, edges, focusPath };
}

/** Layered layout with spacing multipliers and optional position overrides. */
export function layoutVisible(nodes, edges, options = {}) {
  const {
    spacingX = 1,
    spacingY = 1,
    overrides = {},
  } = options;

  const gapX = NODE_GAP * spacingX;
  const gapY = RANK_GAP * spacingY;

  const byDepth = new Map();
  for (const n of nodes) {
    if (!byDepth.has(n.depth)) byDepth.set(n.depth, []);
    byDepth.get(n.depth).push(n);
  }

  const depths = [...byDepth.keys()].sort((a, b) => a - b);
  let maxWidth = 0;
  for (const d of depths) {
    const row = byDepth.get(d);
    const w = row.length * NODE_W + Math.max(0, row.length - 1) * gapX;
    maxWidth = Math.max(maxWidth, w);
  }

  const positioned = new Map();
  let maxBottom = 0;
  let minX = Infinity;
  let maxX = -Infinity;

  for (const d of depths) {
    const row = byDepth.get(d);
    const rowWidth = row.length * NODE_W + Math.max(0, row.length - 1) * gapX;
    const x0 = (maxWidth - rowWidth) / 2 + 32;
    const y = 32 + d * (NODE_H + gapY);
    row.forEach((n, i) => {
      const baseX = x0 + i * (NODE_W + gapX);
      const ov = overrides[n.id];
      const x = ov?.x ?? baseX;
      const yy = ov?.y ?? y;
      positioned.set(n.id, { ...n, x, y: yy, layoutX: baseX, layoutY: y });
      maxBottom = Math.max(maxBottom, yy + NODE_H);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x + NODE_W);
    });
  }

  const laidEdges = edges
    .map((e) => {
      const a = positioned.get(e.from);
      const b = positioned.get(e.to);
      if (!a || !b) return null;
      return {
        ...e,
        x1: a.x + NODE_W / 2,
        y1: a.y + NODE_H,
        x2: b.x + NODE_W / 2,
        y2: b.y,
      };
    })
    .filter(Boolean);

  const pad = 48;
  const bMinX = Number.isFinite(minX) ? minX - pad : 0;
  const bMinY = 0;
  const bMaxX = Number.isFinite(maxX) ? maxX + pad : maxWidth + pad * 2;
  const bMaxY = maxBottom + pad;
  return {
    nodes: [...positioned.values()],
    edges: laidEdges,
    minX: bMinX,
    minY: bMinY,
    maxX: bMaxX,
    maxY: bMaxY,
    width: Math.max(bMaxX - bMinX, maxWidth + pad * 2),
    height: Math.max(bMaxY - bMinY, NODE_H + pad * 2),
  };
}

export function buildFlatIndex(tree) {
  const out = [];
  const walk = (n, segs) => {
    const path = pathKey(segs);
    out.push({ path, segments: segs.slice(), name: n.name, kind: n.kind });
    if (n.kind === "dir") {
      for (const c of n.children || []) walk(c, segs.concat(c.name));
    }
  };
  walk(tree, []);
  if (out[0]) out[0].path = "";
  return out;
}

export function expandAncestors(expanded, segments) {
  const next = new Set(expanded);
  next.add("");
  for (let i = 1; i <= segments.length; i++) {
    next.add(pathKey(segments.slice(0, i)));
  }
  return next;
}

/** All directory paths under a node (inclusive), for shift-expand in the tree. */
export function collectDirPathsUnder(node, segments = []) {
  const out = [];
  if (!node || node.kind !== "dir") return out;
  const path = pathKey(segments);
  out.push(path);
  for (const c of node.children || []) {
    if (c.kind === "dir") {
      out.push(...collectDirPathsUnder(c, [...segments, c.name]));
    }
  }
  return out;
}

/** Sibling directory paths under the same parent (excludes `path`). */
export function collectSiblingDirPaths(tree, path) {
  const segs = segmentsFromPath(path ?? "");
  if (!segs.length) return [];
  const parentSegs = segs.slice(0, -1);
  const parent = findNode(tree, parentSegs);
  if (!parent || parent.kind !== "dir") return [];
  const selfName = segs[segs.length - 1];
  const out = [];
  for (const c of parent.children || []) {
    if (c.kind === "dir" && c.name !== selfName) {
      out.push(pathKey([...parentSegs, c.name]));
    }
  }
  return out;
}

export function parentPath(path) {
  if (!path) return null;
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

/**
 * Radial / column layout for Impact & Relations structural views.
 * Center file is focus; neighbors fan by role.
 */
export function layoutStructuralGraph(structural, { spacingX = 1, spacingY = 1 } = {}) {
  const nodesIn = structural?.nodes || [];
  const edgeDefs = structural?.edges || [];
  if (!nodesIn.length) {
    return {
      nodes: [],
      edges: [],
      minX: 0,
      minY: 0,
      maxX: NODE_W,
      maxY: NODE_H,
      width: NODE_W + 96,
      height: NODE_H + 96,
      structural: true,
    };
  }

  const gapX = (NODE_W + 56) * spacingX;
  const gapY = (NODE_H + 22) * spacingY;
  const center = nodesIn.find((n) => n.role === "center" || n.role === "focus") || nodesIn[0];
  const others = nodesIn.filter((n) => n.id !== center.id);

  const byRole = {
    impact: [],
    caller: [],
    callee: [],
    test: [],
    other: [],
  };
  for (const n of others) {
    const key = byRole[n.role] ? n.role : "other";
    byRole[key].push(n);
  }

  const positioned = new Map();
  const cx = 0;
  const cy = 0;
  positioned.set(center.id, {
    ...center,
    role: "focus",
    structRole: "center",
    kind: center.kind === "symbol" ? "file" : center.kind || "file",
    x: cx - NODE_W / 2,
    y: cy - NODE_H / 2,
    path: center.path ?? "",
  });

  function placeColumn(list, baseX, startY) {
    const h = Math.max(0, list.length - 1) * gapY;
    let y = startY - h / 2;
    for (const n of list) {
      positioned.set(n.id, {
        ...n,
        structRole: n.role,
        kind: n.kind === "symbol" ? "file" : n.kind || "file",
        x: baseX - NODE_W / 2,
        y,
        path: n.path ?? "",
      });
      y += gapY;
    }
  }

  function placeRing(list, radius) {
    const n = list.length;
    if (!n) return;
    const start = -Math.PI / 2;
    for (let i = 0; i < n; i++) {
      const a = start + (i / n) * Math.PI * 2;
      const x = cx + Math.cos(a) * radius - NODE_W / 2;
      const y = cy + Math.sin(a) * radius - NODE_H / 2;
      positioned.set(list[i].id, {
        ...list[i],
        structRole: list[i].role || "impact",
        kind: list[i].kind === "symbol" ? "file" : list[i].kind || "file",
        x,
        y,
        path: list[i].path ?? "",
      });
    }
  }

  const mode = structural.mode || "impact";
  if (mode === "relations") {
    placeColumn(byRole.caller, cx - gapX * 2.1, cy);
    placeColumn(byRole.callee, cx + gapX * 2.1, cy);
    placeColumn(byRole.test, cx, cy + Math.max(gapY * 2.2, (Math.max(byRole.caller.length, byRole.callee.length) * gapY) / 2 + gapY * 1.4));
    placeColumn(byRole.other, cx, cy - gapY * 2.4);
  } else {
    const ring = [...byRole.impact, ...byRole.other, ...byRole.caller, ...byRole.callee, ...byRole.test];
    const radius = Math.max(gapX * 1.65, 220 + Math.min(ring.length, 24) * 6);
    placeRing(ring, radius);
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of positioned.values()) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + NODE_W);
    maxY = Math.max(maxY, n.y + NODE_H);
  }

  const laidEdges = edgeDefs
    .map((e) => {
      const a = positioned.get(e.from);
      const b = positioned.get(e.to);
      if (!a || !b) return null;
      return {
        ...e,
        x1: a.x + NODE_W / 2,
        y1: a.y + NODE_H / 2,
        x2: b.x + NODE_W / 2,
        y2: b.y + NODE_H / 2,
        structural: true,
      };
    })
    .filter(Boolean);

  const pad = 64;
  return {
    nodes: [...positioned.values()],
    edges: laidEdges,
    minX: minX - pad,
    minY: minY - pad,
    maxX: maxX + pad,
    maxY: maxY + pad,
    width: maxX - minX + pad * 2,
    height: maxY - minY + pad * 2,
    structural: true,
    mode,
  };
}
