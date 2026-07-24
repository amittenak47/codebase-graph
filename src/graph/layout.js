export const NODE_W = 168;
export const NODE_H = 52;
export const RANK_GAP = 88;
export const NODE_GAP = 28;
export const CHILD_PAGE = 24;

/**
 * Choose Stretch/Depth multipliers so the laid-out nodes fit inside the viewport
 * at zoom ≈ 1 (fixed node size + scalable gaps).
 */
export function computePackSpacing(nodes, wrapW, wrapH, { pad = 64, minS = 0.45, maxS = 6 } = {}) {
  const list = (nodes || []).filter((n) => n && n.role !== "exit" && n.kind !== "more");
  if (!list.length || wrapW < 96 || wrapH < 96) {
    return { spacingX: 1, spacingY: 1 };
  }
  const byDepth = new Map();
  for (const n of list) {
    const d = Number.isFinite(n.depth) ? n.depth : 0;
    if (!byDepth.has(d)) byDepth.set(d, []);
    byDepth.get(d).push(n);
  }
  const depths = [...byDepth.keys()].sort((a, b) => a - b);
  let maxCount = 1;
  for (const d of depths) maxCount = Math.max(maxCount, byDepth.get(d).length);
  const ranks = Math.max(1, depths.length);
  const availW = Math.max(96, wrapW - pad * 2);
  const availH = Math.max(96, wrapH - pad * 2);

  let sx =
    maxCount <= 1 ? 1.2 : (availW - maxCount * NODE_W) / Math.max(1, (maxCount - 1) * NODE_GAP);
  let sy = ranks <= 1 ? 1.1 : (availH - ranks * NODE_H) / Math.max(1, (ranks - 1) * RANK_GAP);

  // If nodes alone overflow (too many in a row), clamp to minimum gap — camera may still need to zoom a bit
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
  return { dirs, files, total: children.length };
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
