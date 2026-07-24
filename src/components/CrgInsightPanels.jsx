import { useEffect, useState } from "react";
import { fetchCrgImpact, fetchCrgQuery, fetchCrgStatus } from "../api";
import { shortName, toRelPath } from "../structuralGraph";

function resultLabel(item) {
  if (!item) return "";
  if (typeof item === "string") return item;
  return (
    item.name ||
    item.qualified_name ||
    item.importer ||
    item.import_target ||
    item.relative_path ||
    item.file ||
    item.path ||
    item.id ||
    JSON.stringify(item).slice(0, 80)
  );
}

function resultPath(item) {
  if (!item) return null;
  if (typeof item === "string") {
    // Path-like strings only
    if (item.includes("/") || item.includes("\\") || /\.[a-zA-Z0-9]+$/.test(item)) return item;
    return null;
  }
  const raw =
    item.relative_path ||
    item.file ||
    item.path ||
    item.importer ||
    (typeof item.import_target === "string" &&
    (item.import_target.includes("/") || item.import_target.includes("\\") || item.import_target.includes(":\\"))
      ? item.import_target
      : null);
  return raw || null;
}

function displayPath(raw, rootPath) {
  const rel = toRelPath(typeof raw === "string" ? raw : resultPath(raw) || resultLabel(raw), rootPath);
  return rel || (typeof raw === "string" ? raw : resultLabel(raw));
}

function looksLikeFsPath(value) {
  if (!value || typeof value !== "string") return false;
  return (
    value.includes("/") ||
    value.includes("\\") ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    /\.(rs|ts|tsx|js|jsx|py|go|java|kt)$/i.test(value)
  );
}

export default function CrgInsightPanels({
  path,
  active,
  onOpenPath,
  rootPath = "",
  rootName = "repo",
  graphMode = "files",
  structuralOriginFocus = null,
  onShowOnGraph,
  onExitToOrigin,
  onExitToCurrentFile,
}) {
  const [status, setStatus] = useState(null);
  const [impact, setImpact] = useState(null);
  const [importers, setImporters] = useState(null);
  const [imports, setImports] = useState(null);
  const [tests, setTests] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!active || !path) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    (async () => {
      try {
        const st = await fetchCrgStatus();
        if (cancelled) return;
        setStatus(st);
        if (!st.ready) {
          setImpact(null);
          setImporters(null);
          setImports(null);
          setTests(null);
          return;
        }
        // File-level relations: callers_of/callees_of need function symbols and return empty for paths.
        const [imp, importersRes, importsRes, te] = await Promise.all([
          fetchCrgImpact(path, { depth: 2 }),
          fetchCrgQuery("importers_of", path),
          fetchCrgQuery("imports_of", path),
          fetchCrgQuery("tests_for", path),
        ]);
        if (cancelled) return;
        setImpact(imp);
        setImporters(importersRes);
        setImports(importsRes);
        setTests(te);
      } catch (err) {
        if (!cancelled) setError(err.message || String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, active]);

  if (!path) {
    return <p className="muted">Select a file to see CRG impact and relations.</p>;
  }

  if (loading) return <p className="muted">Loading code-review-graph…</p>;
  if (error) return <p className="error-text">{error}</p>;
  if (status && !status.ready) {
    return (
      <p className="muted">
        CRG graph is not ready for this repo. Open Settings → Structural backend → Build graph.
        {status.error ? ` (${status.error})` : ""}
      </p>
    );
  }

  const viewingThis = graphMode === active;
  const canShow =
    active === "impact"
      ? Boolean(impact?.impacted_files?.length || impact?.impacted_nodes?.length || impact?.summary)
      : Boolean(importers?.results?.length || imports?.results?.length || tests?.results?.length);
  const originLabel =
    structuralOriginFocus === "" || structuralOriginFocus == null
      ? rootName
      : structuralOriginFocus;

  const graphToggle = (
    <div className="crg-graph-toggle">
      {viewingThis ? (
        <>
          <div className="btn-row">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onExitToOrigin?.()}
              title={`Return to the directory focus from when you opened this view (${originLabel})`}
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
          <p className="field-hint">
            Origin = focus when you started ({originLabel}). Here = file graph for the selected file.
          </p>
        </>
      ) : (
        <>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!canShow}
            onClick={() =>
              onShowOnGraph?.(active, {
                impact,
                // Map file-level relations into the structural graph caller/callee buckets
                callers: importers,
                callees: imports,
                tests,
              })
            }
            title="Animate the file graph out and show this structure on the canvas"
          >
            Show on graph
          </button>
          <p className="field-hint">
            {active === "impact"
              ? "Impact = blast radius if this file changes (files/symbols within a few hops)."
              : "Relations = files that import this one, what this file imports, and linked tests."}
          </p>
        </>
      )}
    </div>
  );

  if (active === "impact") {
    const files = impact?.impacted_files || [];
    const nodes = impact?.impacted_nodes || [];
    return (
      <div className="crg-panel">
        {graphToggle}
        <p className="muted">{impact?.summary || "No impact summary."}</p>
        {impact?.context_savings ? (
          <p className="field-hint">
            Est. context savings: {impact.context_savings.saved_tokens} tokens (
            {impact.context_savings.saved_percent}%)
          </p>
        ) : null}
        <p className="section-label">Impacted files</p>
        {files.length === 0 ? (
          <p className="muted">None reported.</p>
        ) : (
          <ul className="crg-list">
            {files.slice(0, 60).map((f, i) => {
              const raw = typeof f === "string" ? f : f.path || resultLabel(f);
              const rel = toRelPath(raw, rootPath);
              const label = rel || raw;
              return (
                <li key={`${label}-${i}`}>
                  <button
                    type="button"
                    className="linkish"
                    title={label}
                    onClick={() => onOpenPath?.(rel || raw)}
                  >
                    {label}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="section-label">Impacted nodes</p>
        {nodes.length === 0 ? (
          <p className="muted">None reported.</p>
        ) : (
          <ul className="crg-list">
            {nodes.slice(0, 40).map((n, i) => (
              <li key={i}>{shortName(resultLabel(n)) || resultLabel(n)}</li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  const sections = [
    { title: "Imported by", data: importers, empty: "No importers indexed for this file." },
    { title: "Imports", data: imports, empty: "No imports indexed for this file." },
    { title: "Tests", data: tests, empty: "No linked tests found (CRG tests_for is often empty for paths)." },
  ];
  return (
    <div className="crg-panel">
      {graphToggle}
      {sections.map(({ title, data, empty }) => (
        <div key={title}>
          <p className="section-label">{title}</p>
          {!data?.results?.length ? (
            <p className="muted">{empty}</p>
          ) : (
            <ul className="crg-list">
              {data.results.slice(0, 50).map((item, i) => {
                const label = resultLabel(item);
                const p = resultPath(item);
                const rel = p && looksLikeFsPath(p) ? toRelPath(p, rootPath) : null;
                const shown = rel || (looksLikeFsPath(label) ? displayPath(label, rootPath) : label);
                return (
                  <li key={`${title}-${i}`}>
                    {rel ? (
                      <button
                        type="button"
                        className="linkish"
                        title={shown}
                        onClick={() => onOpenPath?.(rel)}
                      >
                        {shown}
                      </button>
                    ) : (
                      <span title={label}>{shown}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
