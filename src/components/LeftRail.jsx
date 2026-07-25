import { useEffect, useMemo, useRef, useState } from "react";
import { childCounts, pathKey } from "../graph/layout";
import { dominantLang } from "../graph/lang";

const PIN_MIME = "application/x-codebase-graph-pin";
const CLICK_DELAY_MS = 240;

function TreeNode({
  node,
  segments,
  depth,
  expanded,
  selectedPath,
  filter,
  onToggle,
  onToggleSubtree,
  onToggleSiblingDirs,
  onSelect,
  onFocus,
  onOpenInGraph,
  onAddToWorkspace,
  onAddBookmark,
  onContextMenu,
}) {
  const path = pathKey(segments);
  const isDir = node.kind === "dir";
  const open = expanded.has(path);
  const modifierHandledRef = useRef(false);
  const clickTimerRef = useRef(null);
  const selected = (selectedPath ?? "") === path;
  const counts = isDir ? childCounts(node) : null;
  const bulletLang = dominantLang(node);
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

  useEffect(() => () => {
    if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
  }, []);

  if (filter && !node.name.toLowerCase().includes(filter.toLowerCase()) && !(isDir && kids.length)) {
    if (!kids.length && !path.toLowerCase().includes(filter.toLowerCase())) return null;
  }

  function handleDirModifierClick(ev) {
    if (!isDir) return false;
    if (ev.shiftKey) {
      ev.preventDefault();
      onToggleSubtree?.(path);
      onFocus?.(path, { expand: false });
      onSelect?.(path, segments, node.kind);
      modifierHandledRef.current = true;
      return true;
    }
    if (ev.altKey) {
      ev.preventDefault();
      onToggleSiblingDirs?.(path);
      onFocus?.(path, { expand: false });
      onSelect?.(path, segments, node.kind);
      modifierHandledRef.current = true;
      return true;
    }
    return false;
  }

  function consumeModifierClick(ev) {
    if (modifierHandledRef.current) {
      modifierHandledRef.current = false;
      ev.preventDefault();
      return true;
    }
    if (ev.shiftKey || ev.altKey) {
      ev.preventDefault();
      return true;
    }
    return false;
  }

  function onDragStart(ev) {
    const payload = JSON.stringify({
      path,
      name: node.name,
      kind: node.kind === "dir" ? "dir" : "file",
    });
    ev.dataTransfer.setData(PIN_MIME, payload);
    ev.dataTransfer.setData("text/plain", path || node.name);
    ev.dataTransfer.effectAllowed = "copy";
  }

  function openOnGraph() {
    onOpenInGraph?.(path, segments, node.kind);
  }

  function addToWorkspace() {
    onAddToWorkspace?.(path, node.name, node.kind);
  }

  return (
    <div className="cg-tree-node" style={{ "--depth": depth }}>
      <div className={`cg-tree-row${selected ? " is-selected" : ""}${isDir ? " is-dir" : " is-file"}`}>
        {isDir ? (
          <button
            type="button"
            className={`cg-tree-twist${open ? " is-open" : ""}`}
            aria-label={open ? "Collapse" : "Expand"}
            title={`${open ? "Collapse" : "Expand"} · Shift+click toggle all nested · Alt+click toggle siblings`}
            onMouseDown={(ev) => {
              if (ev.button === 0) handleDirModifierClick(ev);
            }}
            onClick={(ev) => {
              if (consumeModifierClick(ev)) return;
              onToggle?.(path, !open);
            }}
          >
            ▸
          </button>
        ) : (
          <span className="cg-tree-twist-spacer" />
        )}
        <button
          type="button"
          className="cg-tree-label"
          title={
            isDir
              ? `${path || node.name} · click open on graph · double-click expand · right-click for more`
              : `${path || node.name} · click open on graph · double-click add to workspace · right-click for more`
          }
          draggable
          onDragStart={onDragStart}
          onMouseDown={(ev) => {
            if (ev.button === 0 && isDir) handleDirModifierClick(ev);
          }}
          onClick={(ev) => {
            if (consumeModifierClick(ev)) return;
            if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
            clickTimerRef.current = window.setTimeout(() => {
              clickTimerRef.current = null;
              openOnGraph();
            }, CLICK_DELAY_MS);
          }}
          onDoubleClick={(ev) => {
            ev.preventDefault();
            if (clickTimerRef.current) {
              window.clearTimeout(clickTimerRef.current);
              clickTimerRef.current = null;
            }
            if (isDir) {
              onToggle?.(path, true);
              openOnGraph();
            } else {
              addToWorkspace();
            }
          }}
          onContextMenu={(ev) => {
            ev.preventDefault();
            onContextMenu?.({
              x: ev.clientX,
              y: ev.clientY,
              path,
              name: node.name,
              kind: node.kind === "dir" ? "dir" : "file",
              segments,
            });
          }}
        >
          <span
            className={`cg-tree-bullet${bulletLang ? ` is-${bulletLang}` : ""}`}
            aria-hidden="true"
          />
          <span className="cg-tree-name">{node.name}</span>
          {counts ? (
            <span
              className="cg-tree-meta"
              title={`${counts.dirs} director${counts.dirs === 1 ? "y" : "ies"}, ${counts.files} file${counts.files === 1 ? "" : "s"} (immediate children)`}
            >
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
              onToggleSubtree={onToggleSubtree}
              onToggleSiblingDirs={onToggleSiblingDirs}
              onSelect={onSelect}
              onFocus={onFocus}
              onOpenInGraph={onOpenInGraph}
              onAddToWorkspace={onAddToWorkspace}
              onAddBookmark={onAddBookmark}
              onContextMenu={onContextMenu}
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
  onToggleSubtree,
  onToggleSiblingDirs,
  onSelect,
  onFocus,
  onOpenInGraph,
  onAddToWorkspace,
  onOpenBookmark,
  onRemoveBookmark,
  onAddBookmark,
}) {
  const [filter, setFilter] = useState("");
  const [pinDropActive, setPinDropActive] = useState(false);
  const [menu, setMenu] = useState(null);
  const menuRef = useRef(null);
  const rootSegs = useMemo(() => [], []);

  useEffect(() => {
    if (!menu) return undefined;
    function onKey(ev) {
      if (ev.key === "Escape") setMenu(null);
    }
    function onPointer(ev) {
      if (menuRef.current?.contains(ev.target)) return;
      setMenu(null);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [menu]);

  function parsePinPayload(ev) {
    const raw = ev.dataTransfer.getData(PIN_MIME) || ev.dataTransfer.getData("text/plain");
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && "path" in parsed) {
        return {
          path: parsed.path ?? "",
          name: parsed.name || String(parsed.path || "").split("/").pop() || rootName,
          kind: parsed.kind === "dir" ? "dir" : "file",
        };
      }
    } catch {
      /* plain path */
    }
    const path = String(raw).replace(/\\/g, "/");
    const name = path.split("/").filter(Boolean).pop() || rootName;
    return { path, name, kind: "file" };
  }

  function onPinsDragOver(ev) {
    if (![...ev.dataTransfer.types].some((t) => t === PIN_MIME || t === "text/plain")) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "copy";
    setPinDropActive(true);
  }

  function onPinsDragLeave(ev) {
    if (ev.currentTarget.contains(ev.relatedTarget)) return;
    setPinDropActive(false);
  }

  function onPinsDrop(ev) {
    ev.preventDefault();
    setPinDropActive(false);
    const pin = parsePinPayload(ev);
    if (pin) onAddBookmark?.(pin.path, pin.name, pin.kind);
  }

  function runMenu(action) {
    if (!menu) return;
    const { path, name, kind, segments } = menu;
    setMenu(null);
    if (action === "graph") onOpenInGraph?.(path, segments, kind);
    else if (action === "workspace") onAddToWorkspace?.(path, name, kind);
    else if (action === "pin") onAddBookmark?.(path, name, kind);
    else if (action === "expand" && kind === "dir") {
      onToggleExpand?.(path, true);
      onOpenInGraph?.(path, segments, kind);
    }
  }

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
        <p className="cg-rail-label">
          Structure
          <span className="cg-rail-hint" title="Folder counts are immediate children: dirs–files">
            dirs–files
          </span>
        </p>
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
              onToggleSubtree={onToggleSubtree}
              onToggleSiblingDirs={onToggleSiblingDirs}
              onSelect={onSelect}
              onFocus={onFocus}
              onOpenInGraph={onOpenInGraph}
              onAddToWorkspace={onAddToWorkspace}
              onAddBookmark={onAddBookmark}
              onContextMenu={setMenu}
            />
          ) : null}
        </div>
      </div>

      <div
        className={`cg-rail-section cg-rail-pins${pinDropActive ? " is-drop-target" : ""}`}
        onDragOver={onPinsDragOver}
        onDragLeave={onPinsDragLeave}
        onDrop={onPinsDrop}
      >
        <p className="cg-rail-label">Pinned &amp; bookmarks</p>
        {!bookmarks.length ? (
          <p className="cg-rail-empty">
            {pinDropActive
              ? "Drop to pin…"
              : "Drag files or folders here, or pin from the inspector."}
          </p>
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

      {menu ? (
        <div
          ref={menuRef}
          className="cg-ctx-menu"
          style={{ left: menu.x, top: menu.y }}
          role="menu"
        >
          <button type="button" role="menuitem" onClick={() => runMenu("graph")}>
            Open on graph
          </button>
          {menu.kind === "file" ? (
            <button type="button" role="menuitem" onClick={() => runMenu("workspace")}>
              Add to workspace
            </button>
          ) : (
            <button type="button" role="menuitem" onClick={() => runMenu("expand")}>
              Expand &amp; open on graph
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => runMenu("pin")}>
            Pin / bookmark
          </button>
        </div>
      ) : null}
    </aside>
  );
}
