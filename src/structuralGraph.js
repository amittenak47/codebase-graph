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
      { key: "callers", role: "caller", results: payload?.callers?.results || [] },
      { key: "callees", role: "callee", results: payload?.callees?.results || [] },
      { key: "tests", role: "test", results: payload?.tests?.results || [] },
    ];
    for (const bucket of buckets) {
      let n = 0;
      for (const item of bucket.results) {
        if (n >= 12) break;
        const raw =
          (typeof item === "string" ? item : null) ||
          item?.relative_path ||
          item?.file ||
          item?.path ||
          "";
        // Symbol-only results: keep as synthetic node under center file
        if (!raw) {
          const name =
            item?.name || item?.qualified_name || item?.id || String(item).slice(0, 40);
          const sid = `${center}::${bucket.role}::${name}`;
          if (!nodes.has(sid)) {
            nodes.set(sid, {
              id: sid,
              path: center,
              name,
              kind: "symbol",
              role: bucket.role,
              depth: 1,
            });
            edges.push({
              from: bucket.role === "caller" || bucket.role === "test" ? sid : center || "__root__",
              to: bucket.role === "caller" || bucket.role === "test" ? center || "__root__" : sid,
              kind: bucket.role,
            });
            n += 1;
          }
          continue;
        }
        const id = addNode(raw, bucket.role);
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
