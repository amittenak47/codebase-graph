const PAGE_SIZE = 36;
const NODE_W = 168;
const NODE_H = 52;
const RANK_GAP = 88;
const NODE_GAP = 28;

const state = {
  tree: null,
  notes: {},
  stats: null,
  rootName: "repo",
  /** @type {string[]} path segments from root; empty = repo root */
  path: [],
  selectedPath: "",
  page: 0,
  pan: { x: 0, y: 0 },
  zoom: 1,
  dragging: false,
  dragOrigin: null,
  searchHits: [],
  searchIndex: -1,
  flatIndex: [],
};

const els = {
  graph: document.getElementById("graph"),
  viewport: document.getElementById("viewport"),
  wrap: document.getElementById("canvas-wrap"),
  breadcrumb: document.getElementById("breadcrumb"),
  stageMeta: document.getElementById("stage-meta"),
  inspectorBody: document.getElementById("inspector-body"),
  inspectorLede: document.getElementById("inspector-lede"),
  search: document.getElementById("search"),
  searchResults: document.getElementById("search-results"),
  btnUp: document.getElementById("btn-up"),
  btnFit: document.getElementById("btn-fit"),
  pager: document.getElementById("pager"),
  pagePrev: document.getElementById("page-prev"),
  pageNext: document.getElementById("page-next"),
  pageLabel: document.getElementById("page-label"),
  themeToggle: document.getElementById("theme-toggle"),
};

function pathKey(segments) {
  return segments.join("/");
}

function findNode(segments) {
  let node = state.tree;
  for (const part of segments) {
    if (!node || node.kind !== "dir") return null;
    node = (node.children || []).find((c) => c.name === part) || null;
  }
  return node;
}

function childCounts(node) {
  const children = node?.children || [];
  let dirs = 0;
  let files = 0;
  for (const c of children) {
    if (c.kind === "dir") dirs += 1;
    else files += 1;
  }
  return { dirs, files, total: children.length };
}

function buildFlatIndex(node, prefix = []) {
  const out = [];
  const walk = (n, segs) => {
    const key = pathKey(segs);
    out.push({
      path: key,
      segments: segs.slice(),
      name: n.name,
      kind: n.kind,
    });
    if (n.kind === "dir") {
      for (const c of n.children || []) {
        walk(c, segs.concat(c.name));
      }
    }
  };
  walk(node, prefix);
  return out;
}

function layoutNeighborhood() {
  const current = findNode(state.path);
  if (!current) return { nodes: [], edges: [], width: 0, height: 0 };

  const parentSegs = state.path.slice(0, -1);
  const parent = state.path.length ? findNode(parentSegs) : null;
  const allChildren = [...(current.children || [])].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });

  const pageCount = Math.max(1, Math.ceil(allChildren.length / PAGE_SIZE) || 1);
  if (state.page >= pageCount) state.page = pageCount - 1;
  const start = state.page * PAGE_SIZE;
  const pageChildren = allChildren.slice(start, start + PAGE_SIZE);

  const nodes = [];
  const edges = [];

  const currentId = "current";
  const currentPath = pathKey(state.path);
  nodes.push({
    id: currentId,
    label: current.name,
    sub: current.kind === "dir" ? "directory" : "file",
    kind: current.kind,
    path: currentPath,
    segments: state.path.slice(),
    role: "current",
    rank: parent ? 1 : 0,
  });

  if (parent) {
    const parentPath = pathKey(parentSegs);
    nodes.push({
      id: "parent",
      label: parent.name,
      sub: "parent",
      kind: "dir",
      path: parentPath,
      segments: parentSegs.slice(),
      role: "parent",
      rank: 0,
    });
    edges.push({ from: "parent", to: currentId });
  }

  const childRank = parent ? 2 : 1;
  pageChildren.forEach((child, i) => {
    const segs = state.path.concat(child.name);
    const id = `child-${i}`;
    const counts = child.kind === "dir" ? childCounts(child) : null;
    nodes.push({
      id,
      label: child.name,
      sub:
        child.kind === "dir"
          ? `${counts.dirs} dirs · ${counts.files} files`
          : "file",
      kind: child.kind,
      path: pathKey(segs),
      segments: segs,
      role: "child",
      rank: childRank,
      order: i,
    });
    edges.push({ from: currentId, to: id });
  });

  // Hierarchical coordinates
  const ranks = new Map();
  for (const n of nodes) {
    if (!ranks.has(n.rank)) ranks.set(n.rank, []);
    ranks.get(n.rank).push(n);
  }

  let maxWidth = 0;
  let maxBottom = 0;
  const rankList = [...ranks.keys()].sort((a, b) => a - b);

  for (const rank of rankList) {
    const row = ranks.get(rank);
    row.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const rowWidth = row.length * NODE_W + Math.max(0, row.length - 1) * NODE_GAP;
    maxWidth = Math.max(maxWidth, rowWidth);
  }

  for (const rank of rankList) {
    const row = ranks.get(rank);
    const rowWidth = row.length * NODE_W + Math.max(0, row.length - 1) * NODE_GAP;
    const x0 = (maxWidth - rowWidth) / 2;
    const y = 32 + rank * (NODE_H + RANK_GAP);
    row.forEach((n, i) => {
      n.x = x0 + i * (NODE_W + NODE_GAP);
      n.y = y;
      maxBottom = Math.max(maxBottom, y + NODE_H);
    });
  }

  const positioned = new Map(nodes.map((n) => [n.id, n]));
  const laidEdges = edges.map((e) => {
    const a = positioned.get(e.from);
    const b = positioned.get(e.to);
    return {
      ...e,
      x1: a.x + NODE_W / 2,
      y1: a.y + NODE_H,
      x2: b.x + NODE_W / 2,
      y2: b.y,
    };
  });

  return {
    nodes,
    edges: laidEdges,
    width: maxWidth + 64,
    height: maxBottom + 64,
    childTotal: allChildren.length,
    pageCount,
    pageChildren: pageChildren.length,
  };
}

function applyTransform() {
  els.viewport.setAttribute(
    "transform",
    `translate(${state.pan.x} ${state.pan.y}) scale(${state.zoom})`
  );
}

function fitView(layout) {
  const rect = els.wrap.getBoundingClientRect();
  const pad = 48;
  const scaleX = (rect.width - pad * 2) / Math.max(layout.width, 1);
  const scaleY = (rect.height - pad * 2) / Math.max(layout.height, 1);
  state.zoom = Math.min(1.15, Math.max(0.35, Math.min(scaleX, scaleY)));
  state.pan.x = (rect.width - layout.width * state.zoom) / 2;
  state.pan.y = Math.max(24, (rect.height - layout.height * state.zoom) / 2);
  applyTransform();
}

function truncateLabel(text, max = 18) {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function renderGraph() {
  const layout = layoutNeighborhood();
  const { nodes, edges, pageCount, childTotal } = layout;

  els.viewport.innerHTML = "";

  const edgeLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  edgeLayer.setAttribute("class", "edges");
  for (const e of edges) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    const midY = (e.y1 + e.y2) / 2;
    path.setAttribute(
      "d",
      `M ${e.x1} ${e.y1} C ${e.x1} ${midY}, ${e.x2} ${midY}, ${e.x2} ${e.y2}`
    );
    path.setAttribute("class", `edge${e.from === "parent" || e.from === "current" ? " is-emphasis" : ""}`);
    edgeLayer.appendChild(path);
  }
  els.viewport.appendChild(edgeLayer);

  const nodeLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  nodeLayer.setAttribute("class", "nodes");

  for (const n of nodes) {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    const classes = ["node", n.kind === "dir" ? "is-dir" : "is-file"];
    if (n.role === "current") classes.push("is-current");
    if (n.role === "parent") classes.push("is-parent");
    if (n.path === state.selectedPath) classes.push("is-selected");
    g.setAttribute("class", classes.join(" "));
    g.setAttribute("transform", `translate(${n.x} ${n.y})`);
    g.setAttribute("tabindex", "0");
    g.setAttribute("role", "button");
    g.setAttribute(
      "aria-label",
      `${n.kind} ${n.label}${n.role === "current" ? " (current)" : ""}`
    );
    g.dataset.path = n.path;
    g.dataset.kind = n.kind;
    g.dataset.role = n.role;

    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("class", "node-rect");
    rect.setAttribute("width", String(NODE_W));
    rect.setAttribute("height", String(NODE_H));
    rect.setAttribute("rx", n.kind === "dir" ? "12" : "8");
    g.appendChild(rect);

    const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
    label.setAttribute("class", "node-label");
    label.setAttribute("x", String(NODE_W / 2));
    label.setAttribute("y", "22");
    label.setAttribute("text-anchor", "middle");
    label.textContent = truncateLabel(n.label, 20);
    g.appendChild(label);

    const sub = document.createElementNS("http://www.w3.org/2000/svg", "text");
    sub.setAttribute("class", "node-sub");
    sub.setAttribute("x", String(NODE_W / 2));
    sub.setAttribute("y", "38");
    sub.setAttribute("text-anchor", "middle");
    sub.textContent = n.sub;
    g.appendChild(sub);

    g.addEventListener("click", (ev) => {
      ev.stopPropagation();
      selectPath(n.path, n.segments, n.kind);
    });
    g.addEventListener("dblclick", (ev) => {
      ev.stopPropagation();
      if (n.kind === "dir") {
        enterDir(n.segments);
      }
    });
    g.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        selectPath(n.path, n.segments, n.kind);
        if (ev.key === "Enter" && n.kind === "dir" && n.role !== "current") {
          enterDir(n.segments);
        }
      }
    });

    nodeLayer.appendChild(g);
  }
  els.viewport.appendChild(nodeLayer);

  // Toolbar / pager
  const counts = childCounts(findNode(state.path));
  const here = pathKey(state.path) || state.rootName;
  els.stageMeta.textContent = `${here}  ·  ${counts.dirs} dirs  ·  ${counts.files} files  ·  page ${state.page + 1}/${pageCount}`;
  els.btnUp.disabled = state.path.length === 0;

  if (childTotal > PAGE_SIZE) {
    els.pager.hidden = false;
    els.pageLabel.textContent = `${state.page + 1} / ${pageCount}`;
    els.pagePrev.disabled = state.page <= 0;
    els.pageNext.disabled = state.page >= pageCount - 1;
  } else {
    els.pager.hidden = true;
  }

  renderBreadcrumb();
  return layout;
}

function renderBreadcrumb() {
  els.breadcrumb.innerHTML = "";
  const parts = [{ label: state.rootName, segments: [] }].concat(
    state.path.map((name, i) => ({
      label: name,
      segments: state.path.slice(0, i + 1),
    }))
  );

  parts.forEach((part, i) => {
    if (i > 0) {
      const sep = document.createElement("span");
      sep.className = "crumb-sep";
      sep.textContent = "/";
      els.breadcrumb.appendChild(sep);
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "crumb" + (i === parts.length - 1 ? " is-current" : "");
    btn.textContent = part.label;
    btn.title = pathKey(part.segments) || state.rootName;
    if (i !== parts.length - 1) {
      btn.addEventListener("click", () => enterDir(part.segments));
    }
    els.breadcrumb.appendChild(btn);
  });
}

function selectPath(path, segments, kind) {
  state.selectedPath = path;
  renderGraph();
  renderInspector(path, segments, kind);
}

function enterDir(segments) {
  state.path = segments.slice();
  state.page = 0;
  state.selectedPath = pathKey(segments);
  const layout = renderGraph();
  fitView(layout);
  const node = findNode(segments);
  renderInspector(state.selectedPath, segments, node?.kind || "dir");
}

function renderInspector(path, segments, kind) {
  const node = findNode(segments);
  const note = state.notes[path] || (path === "" ? state.notes[""] : null);
  const displayName = node?.name || (path === "" ? state.rootName : path.split("/").pop());
  const counts = node && node.kind === "dir" ? childCounts(node) : null;

  els.inspectorLede.textContent =
    kind === "dir" ? "Directory in the repository." : "File in the repository.";

  const noteHtml = note
    ? `<div class="note-card"><h3>${escapeHtml(note.title || displayName)}</h3><p>${escapeHtml(note.body || "")}</p></div>`
    : `<p class="note-empty">No note yet. Add one in <span class="detail-path" style="display:inline;margin:0">notes.json</span>.</p>`;

  const pills =
    kind === "dir" && counts
      ? `<div class="pill-row">
          <span class="pill">Type <strong>directory</strong></span>
          <span class="pill">Children <strong>${counts.total}</strong></span>
          <span class="pill">Dirs <strong>${counts.dirs}</strong></span>
          <span class="pill">Files <strong>${counts.files}</strong></span>
        </div>`
      : `<div class="pill-row"><span class="pill">Type <strong>file</strong></span></div>`;

  const openAction =
    kind === "dir"
      ? `<div class="actions"><button type="button" class="text-btn" id="inspector-open">Open directory</button></div>`
      : "";

  els.inspectorBody.innerHTML = `
    <h3 class="detail-name">${escapeHtml(displayName)}</h3>
    <p class="detail-path">${escapeHtml(path || state.rootName)}</p>
    ${pills}
    <p class="section-label">Note</p>
    ${noteHtml}
    ${openAction}
  `;

  const openBtn = document.getElementById("inspector-open");
  if (openBtn) {
    openBtn.addEventListener("click", () => enterDir(segments));
  }
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function runSearch(query) {
  const q = query.trim().toLowerCase();
  if (!q) {
    state.searchHits = [];
    els.searchResults.hidden = true;
    els.searchResults.innerHTML = "";
    return;
  }
  const hits = [];
  for (const item of state.flatIndex) {
    const hay = `${item.name} ${item.path}`.toLowerCase();
    if (hay.includes(q)) hits.push(item);
    if (hits.length >= 40) break;
  }
  state.searchHits = hits;
  state.searchIndex = hits.length ? 0 : -1;
  renderSearchResults();
}

function renderSearchResults() {
  if (!state.searchHits.length) {
    els.searchResults.hidden = true;
    els.searchResults.innerHTML = "";
    return;
  }
  els.searchResults.hidden = false;
  els.searchResults.innerHTML = state.searchHits
    .map(
      (h, i) => `
      <button type="button" class="search-item${i === state.searchIndex ? " is-active" : ""}" data-idx="${i}">
        <span class="search-item-name">${escapeHtml(h.name)} <span class="muted">· ${h.kind}</span></span>
        <span class="search-item-path">${escapeHtml(h.path || state.rootName)}</span>
      </button>`
    )
    .join("");

  els.searchResults.querySelectorAll(".search-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.idx);
      activateSearchHit(idx);
    });
  });
}

function activateSearchHit(idx) {
  const hit = state.searchHits[idx];
  if (!hit) return;
  els.searchResults.hidden = true;
  els.search.value = "";
  if (hit.kind === "dir") {
    enterDir(hit.segments);
  } else {
    const parent = hit.segments.slice(0, -1);
    state.path = parent;
    state.page = 0;
    // Ensure the file is on the visible page
    const parentNode = findNode(parent);
    const children = [...(parentNode?.children || [])].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
    const index = children.findIndex((c) => c.name === hit.name);
    state.page = index >= 0 ? Math.floor(index / PAGE_SIZE) : 0;
    const layout = renderGraph();
    fitView(layout);
    selectPath(hit.path, hit.segments, "file");
  }
}

function bindPanZoom() {
  els.wrap.addEventListener("pointerdown", (ev) => {
    if (ev.target.closest(".node")) return;
    state.dragging = true;
    state.dragOrigin = { x: ev.clientX - state.pan.x, y: ev.clientY - state.pan.y };
    els.wrap.classList.add("is-panning");
    els.wrap.setPointerCapture(ev.pointerId);
  });
  els.wrap.addEventListener("pointermove", (ev) => {
    if (!state.dragging) return;
    state.pan.x = ev.clientX - state.dragOrigin.x;
    state.pan.y = ev.clientY - state.dragOrigin.y;
    applyTransform();
  });
  const endDrag = (ev) => {
    if (!state.dragging) return;
    state.dragging = false;
    els.wrap.classList.remove("is-panning");
    try {
      els.wrap.releasePointerCapture(ev.pointerId);
    } catch {
      /* ignore */
    }
  };
  els.wrap.addEventListener("pointerup", endDrag);
  els.wrap.addEventListener("pointercancel", endDrag);

  els.wrap.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      const rect = els.wrap.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      const prev = state.zoom;
      const next = Math.min(2.5, Math.max(0.25, prev * (ev.deltaY < 0 ? 1.08 : 0.92)));
      const wx = (mx - state.pan.x) / prev;
      const wy = (my - state.pan.y) / prev;
      state.zoom = next;
      state.pan.x = mx - wx * next;
      state.pan.y = my - wy * next;
      applyTransform();
    },
    { passive: false }
  );
}

function bindChrome() {
  els.btnUp.addEventListener("click", () => {
    if (!state.path.length) return;
    enterDir(state.path.slice(0, -1));
  });
  els.btnFit.addEventListener("click", () => fitView(layoutNeighborhood()));
  els.pagePrev.addEventListener("click", () => {
    if (state.page > 0) {
      state.page -= 1;
      renderGraph();
    }
  });
  els.pageNext.addEventListener("click", () => {
    state.page += 1;
    renderGraph();
  });

  els.search.addEventListener("input", () => runSearch(els.search.value));
  els.search.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      els.search.value = "";
      runSearch("");
      els.search.blur();
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      if (!state.searchHits.length) return;
      state.searchIndex = Math.min(state.searchHits.length - 1, state.searchIndex + 1);
      renderSearchResults();
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!state.searchHits.length) return;
      state.searchIndex = Math.max(0, state.searchIndex - 1);
      renderSearchResults();
    } else if (ev.key === "Enter") {
      if (state.searchIndex >= 0) activateSearchHit(state.searchIndex);
    }
  });

  document.addEventListener("keydown", (ev) => {
    const tag = document.activeElement?.tagName;
    if (ev.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA") {
      ev.preventDefault();
      els.search.focus();
      els.search.select();
    } else if (ev.key === "Backspace" && tag !== "INPUT" && tag !== "TEXTAREA") {
      if (state.path.length) enterDir(state.path.slice(0, -1));
    } else if (ev.key === "Escape") {
      els.searchResults.hidden = true;
    }
  });

  els.themeToggle.addEventListener("click", () => {
    const root = document.documentElement;
    const current = root.getAttribute("data-theme");
    const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    let next;
    if (!current) next = systemDark ? "light" : "dark";
    else if (current === "light") next = "dark";
    else next = "light";
    root.setAttribute("data-theme", next);
    localStorage.setItem("codebase-graph-theme", next);
  });

  window.addEventListener("resize", () => fitView(layoutNeighborhood()));
}

async function boot() {
  const saved = localStorage.getItem("codebase-graph-theme");
  if (saved === "light" || saved === "dark") {
    document.documentElement.setAttribute("data-theme", saved);
  }

  const [data, notes] = await Promise.all([
    fetch("data.json").then((r) => {
      if (!r.ok) throw new Error(`Failed to load data.json (${r.status})`);
      return r.json();
    }),
    fetch("notes.json").then((r) => {
      if (!r.ok) throw new Error(`Failed to load notes.json (${r.status})`);
      return r.json();
    }),
  ]);

  state.tree = data.tree;
  state.rootName = data.root_name || data.tree?.name || "repo";
  const brand = document.getElementById("brand-title");
  if (brand) brand.textContent = state.rootName;
  document.title = state.rootName + " · Codebase Graph";
  state.notes = notes;
  state.stats = data.stats;
  state.flatIndex = buildFlatIndex(state.tree, []);
  // Root entry uses empty path key for notes
  state.flatIndex[0].path = "";

  bindPanZoom();
  bindChrome();

  state.selectedPath = "";
  const layout = renderGraph();
  fitView(layout);
  renderInspector("", [], "dir");

  els.stageMeta.title = `Generated ${data.generated_at || "unknown"} · ${data.stats.dirs} dirs · ${data.stats.files} files`;
}

boot().catch((err) => {
  els.stageMeta.textContent = "Failed to load graph data";
  els.inspectorBody.innerHTML = `<p class="note-empty">${escapeHtml(err.message)}. Serve this folder over HTTP (opening index.html as a file URL blocks fetch).</p>`;
  console.error(err);
});

