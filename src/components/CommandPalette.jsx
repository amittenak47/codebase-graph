import { useEffect, useMemo, useRef, useState } from "react";
import { fetchCrgSearch } from "../api";

/**
 * Unified palette: paths + CRG symbols + commands.
 */
export default function CommandPalette({
  open,
  onClose,
  flatIndex = [],
  commands = [],
  onRevealPath,
  onOpenFile,
  onRunCommand,
  onOpenSymbol,
}) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("all"); // all | paths | symbols | commands
  const [index, setIndex] = useState(0);
  const [symbolHits, setSymbolHits] = useState([]);
  const [symbolLoading, setSymbolLoading] = useState(false);
  const [symbolError, setSymbolError] = useState("");
  const inputRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setScope("all");
    setIndex(0);
    setSymbolHits([]);
    setSymbolError("");
    const t = setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(t);
  }, [open]);

  const pathHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return flatIndex.slice(0, 12);
    const hits = [];
    for (const item of flatIndex) {
      if (`${item.name} ${item.path}`.toLowerCase().includes(q)) hits.push(item);
      if (hits.length >= 30) break;
    }
    return hits;
  }, [flatIndex, query]);

  const commandHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    return commands.filter(
      (c) => !q || c.label.toLowerCase().includes(q) || (c.keywords || "").includes(q)
    );
  }, [commands, query]);

  useEffect(() => {
    if (!open) return undefined;
    const q = query.trim();
    const wantSymbols = scope === "symbols" || (scope === "all" && q.length >= 2);
    if (!wantSymbols || q.length < 2) {
      setSymbolHits([]);
      setSymbolError("");
      setSymbolLoading(false);
      return undefined;
    }
    let cancelled = false;
    setSymbolLoading(true);
    const t = setTimeout(() => {
      fetchCrgSearch(q, { limit: 20 })
        .then((res) => {
          if (cancelled) return;
          setSymbolHits(res.results || []);
          setSymbolError(res.ok ? "" : res.error || "Search failed");
        })
        .catch((err) => {
          if (cancelled) return;
          setSymbolHits([]);
          setSymbolError(err.message || String(err));
        })
        .finally(() => {
          if (!cancelled) setSymbolLoading(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [open, query, scope]);

  const rows = useMemo(() => {
    const out = [];
    if (scope === "all" || scope === "paths") {
      for (const p of pathHits) out.push({ type: "path", item: p });
    }
    if (scope === "all" || scope === "symbols") {
      if (symbolLoading && query.trim().length >= 2) {
        out.push({ type: "hint", item: { label: "Searching symbols…" } });
      } else if (symbolError && (scope === "symbols" || query.trim().length >= 2)) {
        out.push({ type: "hint", item: { label: symbolError } });
      } else {
        for (const s of symbolHits) out.push({ type: "symbol", item: s });
        if (scope === "symbols" && query.trim().length >= 2 && !symbolHits.length && !symbolLoading) {
          out.push({ type: "hint", item: { label: "No symbol matches." } });
        }
      }
    }
    if (scope === "all" || scope === "commands") {
      for (const c of commandHits) out.push({ type: "command", item: c });
    }
    return out;
  }, [scope, pathHits, commandHits, symbolHits, symbolLoading, symbolError, query]);

  useEffect(() => {
    setIndex(0);
  }, [query, scope, symbolHits]);

  if (!open) return null;

  function activate(row, { openWorkspace = false } = {}) {
    if (!row || row.type === "hint") return;
    if (row.type === "path") {
      if (openWorkspace && row.item.kind === "file") onOpenFile?.(row.item.path);
      else onRevealPath?.(row.item);
      onClose?.();
      return;
    }
    if (row.type === "symbol") {
      onOpenSymbol?.(row.item);
      onClose?.();
      return;
    }
    if (row.type === "command") {
      onRunCommand?.(row.item);
      onClose?.();
    }
  }

  return (
    <div className="cg-palette-backdrop" onMouseDown={() => onClose?.()}>
      <div
        className="cg-palette"
        role="dialog"
        aria-label="Command palette"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="cg-palette-input-row">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            type="search"
            placeholder="Paths, symbols, actions…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose?.();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(rows.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                activate(rows[index], { openWorkspace: e.shiftKey });
              }
            }}
            autoComplete="off"
            spellCheck={false}
          />
          <span className="cg-palette-count">{rows.length} results</span>
        </div>

        <div className="cg-palette-scopes" role="tablist">
          {[
            ["all", "All"],
            ["paths", "Paths"],
            ["symbols", "Symbols"],
            ["commands", "Commands"],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              className={scope === id ? "is-active" : ""}
              aria-selected={scope === id}
              onClick={() => setScope(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <ul className="cg-palette-list">
          {rows.map((row, i) => (
            <li key={`${row.type}-${row.item?.id || row.item?.path || row.item?.label || i}-${i}`}>
              <button
                type="button"
                className={`cg-palette-row${i === index ? " is-active" : ""}`}
                onMouseEnter={() => setIndex(i)}
                onClick={() => activate(row)}
                onDoubleClick={() => activate(row, { openWorkspace: true })}
              >
                {row.type === "path" ? (
                  <>
                    <span className="cg-palette-kind">{row.item.kind}</span>
                    <span className="cg-palette-title">{row.item.name}</span>
                    <span className="cg-palette-sub">{row.item.path || "/"}</span>
                  </>
                ) : row.type === "symbol" ? (
                  <>
                    <span className="cg-palette-kind">{row.item.kind}</span>
                    <span className="cg-palette-title">{row.item.name}</span>
                    <span className="cg-palette-sub">
                      {row.item.path}
                      {row.item.line_start ? `:${row.item.line_start}` : ""}
                    </span>
                  </>
                ) : row.type === "command" ? (
                  <>
                    <span className="cg-palette-kind">cmd</span>
                    <span className="cg-palette-title">{row.item.label}</span>
                    {row.item.hint ? <span className="cg-palette-sub">{row.item.hint}</span> : null}
                  </>
                ) : (
                  <span className="cg-palette-sub">{row.item.label}</span>
                )}
              </button>
            </li>
          ))}
        </ul>

        <p className="cg-palette-footer">
          Enter reveal · Shift+Enter open file · Esc close · Symbols via CRG search
        </p>
      </div>
    </div>
  );
}
