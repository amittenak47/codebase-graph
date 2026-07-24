import { useMemo, useState } from "react";
import { childCounts, pathKey } from "../graph/layout";

function TreeNode({
  node,
  segments,
  depth,
  expanded,
  selectedPath,
  filter,
  onToggle,
  onSelect,
  onFocus,
}) {
  const path = pathKey(segments);
  const isDir = node.kind === "dir";
  const open = expanded.has(path);
  const selected = (selectedPath ?? "") === path;
  const counts = isDir ? childCounts(node) : null;
  const kids = (node.children || []).filter((c) => {
    if (!filter) return true;
    const q = filter.toLowerCase();
    const childPath = pathKey([...segments, c.name]);
    if (c.name.toLowerCase().includes(q) || childPath.toLowerCase().includes(q)) return true;
    if (c.kind === "dir") {
      const walk = (n, segs) => {
        for (const ch of n.children || []) {
          const p = pathKey([...segs, ch.name]);
          if (ch.name.toLowerCase().includes(q) || p.toLowerCase().includes(q)) return true;
          if (ch.kind === "dir" && walk(ch, [...segs, ch.name])) return true;
        }
        return false;
      };
      return walk(c, [...segments, c.name]);
    }
    return false;
  });

  if (filter && !node.name.toLowerCase().includes(filter.toLowerCase()) && !(isDir && kids.length)) {
    // still show if ancestor path matches via children
    if (!kids.length && !path.toLowerCase().includes(filter.toLowerCase())) return null;
  }

  return (
    <div className="cg-tree-node" style={{ "--depth": depth }}>
      <div className={`cg-tree-row${selected ? " is-selected" : ""}${isDir ? " is-dir" : " is-file"}`}>
        {isDir ? (
          <button
            type="button"
            className={`cg-tree-twist${open ? " is-open" : ""}`}
            aria-label={open ? "Collapse" : "Expand"}
            onClick={() => onToggle?.(path, !open)}
          >
            ▸
          </button>
        ) : (
          <span className="cg-tree-twist-spacer" />
        )}
        <button
          type="button"
          className="cg-tree-label"
          title={path || node.name}
          onClick={() => {
            onSelect?.(path, segments, node.kind);
            if (isDir) onFocus?.(path);
          }}
          onDoubleClick={() => {
            if (isDir) {
              onToggle?.(path, true);
              onFocus?.(path);
            }
          }}
        >
          <span className="cg-tree-name">{node.name}</span>
          {counts ? (
            <span className="cg-tree-meta">
              {counts.dirs}-{counts.files}
            </span>
          ) : null}
        </button>
      </div>
      {isDir && open
        ? kids.map((c) => (
            <TreeNode
              key={pathKey([...segments, c.name])}
              node={c}
              segments={[...segments, c.name]}
              depth={depth + 1}
              expanded={expanded}
              selectedPath={selectedPath}
              filter={filter}
              onToggle={onToggle}
              onSelect={onSelect}
              onFocus={onFocus}
            />
          ))
        : null}
    </div>
  );
}

export default function LeftRail({
  tree,
  rootName,
  expanded,
  selectedPath,
  bookmarks = [],
  collapsed,
  onCollapsedChange,
  onToggleExpand,
  onSelect,
  onFocus,
  onOpenBookmark,
  onRemoveBookmark,
}) {
  const [filter, setFilter] = useState("");
  const rootSegs = useMemo(() => [], []);

  if (collapsed) {
    return (
      <aside className="cg-left-rail is-collapsed">
        <button
          type="button"
          className="cg-rail-expand"
          title="Expand navigator"
          onClick={() => onCollapsedChange?.(false)}
        >
          ▸
        </button>
      </aside>
    );
  }

  return (
    <aside className="cg-left-rail" aria-label="Navigator">
      <div className="cg-rail-head">
        <label className="cg-rail-filter">
          <input
            type="search"
            placeholder="Filter tree…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <button
          type="button"
          className="cg-icon-btn"
          title="Collapse navigator"
          onClick={() => onCollapsedChange?.(true)}
        >
          ◂
        </button>
      </div>

      <div className="cg-rail-section">
        <p className="cg-rail-label">Structure</p>
        <div className="cg-tree">
          {tree ? (
            <TreeNode
              node={{ ...tree, name: rootName || tree.name }}
              segments={rootSegs}
              depth={0}
              expanded={expanded}
              selectedPath={selectedPath}
              filter={filter.trim()}
              onToggle={onToggleExpand}
              onSelect={onSelect}
              onFocus={onFocus}
            />
          ) : null}
        </div>
      </div>

      <div className="cg-rail-section cg-rail-pins">
        <p className="cg-rail-label">Pinned &amp; bookmarks</p>
        {!bookmarks.length ? (
          <p className="cg-rail-empty">Pin files or folders from the inspector.</p>
        ) : (
          <ul className="cg-pin-list">
            {bookmarks.map((b) => (
              <li key={b.path || "__root__"}>
                <button
                  type="button"
                  className={`cg-pin-item${b.path === selectedPath ? " is-selected" : ""}`}
                  title={b.path || rootName}
                  onClick={() => onOpenBookmark?.(b)}
                >
                  <span className={`cg-pin-kind is-${b.kind}`}>{b.kind === "dir" ? "dir" : "file"}</span>
                  <span className="cg-pin-name">{b.name}</span>
                </button>
                <button
                  type="button"
                  className="cg-pin-remove"
                  title="Remove"
                  onClick={() => onRemoveBookmark?.(b.path)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
