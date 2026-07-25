/** Normalize CRG paths to repo-relative posix paths. */
export function toRelPath(path, rootPath = "") {
  if (!path || typeof path !== "string") return "";
  let p = path.replace(/\\/g, "/");
  const root = (rootPath || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (root && p.toLowerCase().startsWith(root.toLowerCase() + "/")) {
    p = p.slice(root.length + 1);
  } else if (root && p.toLowerCase() === root.toLowerCase()) {
    p = "";
  }
  // Strip drive-absolute leftovers if root didn't match
  p = p.replace(/^[A-Za-z]:\//, "");
  return p.replace(/^\/+/, "");
}

export function shortName(path) {
  if (!path) return "";
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || path;
}

/**
 * Build a capped structural graph for Impact or Relations visualization.
 * @param {"impact"|"relations"} mode
 * @param {object} payload — impact API and/or callers/callees/tests results
 * @param {string} centerPath — selected file (relative)
 * @param {string} rootPath
 */
export function buildStructuralGraph(mode, payload, centerPath, rootPath = "") {
  const center = toRelPath(centerPath, rootPath);
  const nodes = new Map();
  const edges = [];

  function addNode(path, role, label) {
    const rel = toRelPath(path, rootPath);
    const id = rel || "__root__";
    if (!nodes.has(id)) {
      nodes.set(id, {
        id,
        path: rel,
        name: label || shortName(rel) || "root",
        kind: "file",
        role,
        depth: role === "center" ? 0 : 1,
      });
    } else if (role === "center") {
      nodes.get(id).role = "center";
    }
    return id;
  }

  addNode(center, "center", shortName(center));

  if (mode === "impact") {
    const files = payload?.impacted_files || [];
    let n = 0;
    for (const f of files) {
      if (n >= 28) break;
      const raw = typeof f === "string" ? f : f?.path || f?.relative_path || "";
      const id = addNode(raw, "impact");
      if (id && id !== (center || "__root__")) {
        edges.push({ from: center || "__root__", to: id, kind: "impact" });
        n += 1;
      }
    }
  } else {
    const buckets = [
      { key: "callers", role: "caller", results: payload?.callers?.results || payload?.callers || [] },
      { key: "callees", role: "callee", results: payload?.callees?.results || payload?.callees || [] },
      { key: "tests", role: "test", results: payload?.tests?.results || payload?.tests || [] },
    ];

    function addSymbolOrFile(item, role) {
      if (!item) return null;
      if (typeof item === "string") {
        if (!item.includes("/") && !item.includes("\\") && !/\.[a-zA-Z0-9]+$/.test(item)) {
          const id = `sym:${item}`;
          if (!nodes.has(id)) {
            nodes.set(id, {
              id,
              path: "",
              name: item,
              kind: "file",
              role,
              structRole: role,
              depth: 1,
            });
          }
          return id;
        }
        return addNode(item, role);
      }
      const pathRaw =
        item.relative_path ||
        item.file ||
        item.path ||
        item.importer ||
        "";
      const name =
        item.name ||
        item.qualified_name ||
        shortName(toRelPath(pathRaw, rootPath)) ||
        "symbol";
      const qn = item.qualified_name || item.id || "";
      const rel = toRelPath(pathRaw, rootPath);
      // Prefer unique symbol id when we have a name (function neighborhood)
      const id = qn
        ? `sym:${qn}`
        : rel
          ? `${rel}::${name}`
          : `sym:${name}`;
      if (!nodes.has(id)) {
        nodes.set(id, {
          id,
          path: rel || center,
          name,
          kind: "file",
          role,
          structRole: role,
          depth: 1,
          symbolKind: item.kind || "",
        });
      } else if (role === "center") {
        nodes.get(id).role = "center";
      }
      return id;
    }

    // Relabel center with traced symbol when provided
    if (payload?.centerSymbol?.name || payload?.centerSymbol?.qualified_name) {
      const c = nodes.get(center || "__root__");
      if (c) {
        c.name = payload.centerSymbol.name || payload.centerSymbol.qualified_name;
        c.structRole = "center";
      }
    }

    for (const bucket of buckets) {
      let n = 0;
      const list = Array.isArray(bucket.results) ? bucket.results : [];
      for (const item of list) {
        if (n >= 14) break;
        const id = addSymbolOrFile(item, bucket.role);
        if (!id || id === (center || "__root__")) continue;
        if (bucket.role === "caller" || bucket.role === "test") {
          edges.push({ from: id, to: center || "__root__", kind: bucket.role });
        } else {
          edges.push({ from: center || "__root__", to: id, kind: bucket.role });
        }
        n += 1;
      }
    }
  }

  return {
    mode,
    center,
    nodes: [...nodes.values()],
    edges,
    summary: payload?.impact?.summary || payload?.summary || "",
  };
}
