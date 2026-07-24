import { useEffect, useMemo, useState } from "react";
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
    if (item.includes("/") || item.includes("\\") || /\.[a-zA-Z0-9]+$/.test(item)) return item;
    return null;
  }
  const raw =
    item.relative_path ||
    item.file ||
    item.path ||
    item.importer ||
    (typeof item.import_target === "string" &&
    (item.import_target.includes("/") ||
      item.import_target.includes("\\") ||
      item.import_target.includes(":\\"))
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

/** Turn free-text CRG summaries into a lead + bullet rows. */
function parseImpactSummary(summary) {
  const text = (summary || "").trim();
  if (!text) return { lead: "", items: [] };
  const chunks = text
    .split(/\n+|(?=\s+-\s+)/)
    .map((s) => s.replace(/^\s*-\s*/, "").trim())
    .filter(Boolean);
  if (chunks.length <= 1) return { lead: text, items: [] };
  const lead = chunks[0].replace(/:\s*$/, "");
  return { lead, items: chunks.slice(1) };
}

function CrgFold({ title, meta, open, onToggle, children }) {
  return (
    <section className={`crg-fold${open ? " is-open" : ""}`}>
      <button
        type="button"
        className="crg-fold-toggle"
        onClick={onToggle}
        aria-expanded={open}
      >
        <span className="crg-fold-title">{title}</span>
        {meta ? <span className="crg-fold-meta">{meta}</span> : null}
        <svg
          className="crg-fold-chevron"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M2.5 4.5 6 8l3.5-3.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open ? <div className="crg-fold-body">{children}</div> : null}
    </section>
  );
}

function GraphToggle({
  mode,
  graphMode,
  canShow,
  payload,
  originLabel,
  onShowOnGraph,
  onExitToOrigin,
  onExitToCurrentFile,
  hint,
}) {
  const viewingThis = graphMode === mode;
  if (viewingThis) {
    return (
      <div className="crg-graph-toggle">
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
      </div>
    );
  }
  return (
    <div className="crg-graph-toggle">
      <button
        type="button"
        className="btn btn-secondary"
        disabled={!canShow}
        onClick={() => onShowOnGraph?.(mode, payload)}
        title="Animate the file graph out and show this structure on the canvas"
      >
        Show on graph
      </button>
      {hint ? <p className="field-hint">{hint}</p> : null}
    </div>
  );
}

function PathList({ items, rootPath, onOpenPath, empty, limit = 60 }) {
  if (!items?.length) return <p className="muted">{empty}</p>;
  return (
    <ul className="crg-list">
      {items.slice(0, limit).map((item, i) => {
        const label = resultLabel(item);
        const p = typeof item === "string" ? item : resultPath(item);
        const raw = p || (typeof item === "string" ? item : item?.path) || label;
        const rel = looksLikeFsPath(raw) ? toRelPath(raw, rootPath) : null;
        const shown = rel || (looksLikeFsPath(label) ? displayPath(label, rootPath) : label);
        return (
          <li key={`${shown}-${i}`}>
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
  const [open, setOpen] = useState({
    impact: true,
    relations: true,
    impactDetails: false,
    importedBy: true,
    imports: true,
    tests: false,
  });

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

  const summary = useMemo(() => parseImpactSummary(impact?.summary), [impact?.summary]);
  const impactFiles = impact?.impacted_files || [];
  const impactNodes = impact?.impacted_nodes || [];
  const importerCount = importers?.results?.length || 0;
  const importCount = imports?.results?.length || 0;
  const testCount = tests?.results?.length || 0;

  const toggle = (key) => setOpen((prev) => ({ ...prev, [key]: !prev[key] }));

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

  const originLabel =
    structuralOriginFocus === "" || structuralOriginFocus == null
      ? rootName
      : structuralOriginFocus;

  const canShowImpact = Boolean(
    impact?.impacted_files?.length || impact?.impacted_nodes?.length || impact?.summary
  );
  const canShowRelations = Boolean(importerCount || importCount || testCount);
  const detailCount = impactFiles.length + impactNodes.length;

  return (
    <div className="crg-panel">
      <CrgFold
        title="Impact"
        meta={impactFiles.length ? `${impactFiles.length} files` : null}
        open={open.impact}
        onToggle={() => toggle("impact")}
      >
        <GraphToggle
          mode="impact"
          graphMode={graphMode}
          canShow={canShowImpact}
          payload={{ impact }}
          originLabel={originLabel}
          onShowOnGraph={onShowOnGraph}
          onExitToOrigin={onExitToOrigin}
          onExitToCurrentFile={onExitToCurrentFile}
          hint="Blast radius if this file changes (files/symbols within a few hops)."
        />

        {summary.lead || summary.items.length ? (
          <div className="crg-summary">
            {summary.lead ? <p className="crg-summary-lead">{summary.lead}</p> : null}
            {summary.items.length ? (
              <ul className="crg-stat-list">
                {summary.items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          <p className="muted">No impact summary.</p>
        )}

        {impact?.context_savings ? (
          <p className="field-hint">
            Est. context savings: {impact.context_savings.saved_tokens} tokens (
            {impact.context_savings.saved_percent}%)
          </p>
        ) : null}

        <CrgFold
          title="Details"
          meta={detailCount ? `${impactFiles.length} files · ${impactNodes.length} nodes` : "empty"}
          open={open.impactDetails}
          onToggle={() => toggle("impactDetails")}
        >
          <p className="section-label">Impacted files</p>
          <PathList
            items={impactFiles}
            rootPath={rootPath}
            onOpenPath={onOpenPath}
            empty="None reported."
            limit={60}
          />
          <p className="section-label">Impacted nodes</p>
          {impactNodes.length === 0 ? (
            <p className="muted">None reported.</p>
          ) : (
            <ul className="crg-list crg-node-list">
              {impactNodes.slice(0, 40).map((n, i) => {
                const full = resultLabel(n);
                const name = shortName(full) || full;
                return (
                  <li key={i}>
                    <code className="crg-node-name" title={full}>
                      {name}
                    </code>
                  </li>
                );
              })}
            </ul>
          )}
        </CrgFold>
      </CrgFold>

      <CrgFold
        title="Relations"
        meta={`${importerCount + importCount + testCount} links`}
        open={open.relations}
        onToggle={() => toggle("relations")}
      >
        <GraphToggle
          mode="relations"
          graphMode={graphMode}
          canShow={canShowRelations}
          payload={{
            callers: importers,
            callees: imports,
            tests,
          }}
          originLabel={originLabel}
          onShowOnGraph={onShowOnGraph}
          onExitToOrigin={onExitToOrigin}
          onExitToCurrentFile={onExitToCurrentFile}
          hint="Files that import this one, what this file imports, and linked tests."
        />

        <CrgFold
          title="Imported by"
          meta={String(importerCount)}
          open={open.importedBy}
          onToggle={() => toggle("importedBy")}
        >
          <PathList
            items={importers?.results}
            rootPath={rootPath}
            onOpenPath={onOpenPath}
            empty="No importers indexed for this file."
            limit={50}
          />
        </CrgFold>

        <CrgFold
          title="Imports"
          meta={String(importCount)}
          open={open.imports}
          onToggle={() => toggle("imports")}
        >
          <PathList
            items={imports?.results}
            rootPath={rootPath}
            onOpenPath={onOpenPath}
            empty="No imports indexed for this file."
            limit={50}
          />
        </CrgFold>

        <CrgFold
          title="Tests"
          meta={String(testCount)}
          open={open.tests}
          onToggle={() => toggle("tests")}
        >
          <PathList
            items={tests?.results}
            rootPath={rootPath}
            onOpenPath={onOpenPath}
            empty="No linked tests found (CRG tests_for is often empty for paths)."
            limit={50}
          />
        </CrgFold>
      </CrgFold>
    </div>
  );
}
