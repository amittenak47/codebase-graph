import { useEffect, useState } from "react";
import { fetchCrgImpact, fetchCrgQuery, fetchCrgStatus } from "../api";
import { shortName, toRelPath } from "../structuralGraph";

function resultLabel(item) {
  if (!item) return "";
  if (typeof item === "string") return item;
  return (
    item.name ||
    item.qualified_name ||
    item.relative_path ||
    item.file ||
    item.path ||
    item.id ||
    JSON.stringify(item).slice(0, 80)
  );
}

function resultPath(item) {
  if (!item || typeof item === "string") return null;
  return item.relative_path || item.file || item.path || null;
}

function displayPath(raw, rootPath) {
  const rel = toRelPath(typeof raw === "string" ? raw : resultPath(raw) || resultLabel(raw), rootPath);
  return rel || (typeof raw === "string" ? raw : resultLabel(raw));
}

export default function CrgInsightPanels({
  path,
  active,
  onOpenPath,
  rootPath = "",
  graphMode = "files",
  onShowOnGraph,
  onExitGraphView,
}) {
  const [status, setStatus] = useState(null);
  const [impact, setImpact] = useState(null);
  const [callers, setCallers] = useState(null);
  const [callees, setCallees] = useState(null);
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
          setCallers(null);
          setCallees(null);
          setTests(null);
          return;
        }
        const [imp, ca, ce, te] = await Promise.all([
          fetchCrgImpact(path, { depth: 2 }),
          fetchCrgQuery("callers_of", path),
          fetchCrgQuery("callees_of", path),
          fetchCrgQuery("tests_for", path),
        ]);
        if (cancelled) return;
        setImpact(imp);
        setCallers(ca);
        setCallees(ce);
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
      : Boolean(callers?.results?.length || callees?.results?.length || tests?.results?.length);

  function toggleGraphView() {
    if (viewingThis) {
      onExitGraphView?.();
      return;
    }
    onShowOnGraph?.(active, { impact, callers, callees, tests });
  }

  const graphToggle = (
    <div className="crg-graph-toggle">
      <button
        type="button"
        className={`btn ${viewingThis ? "btn-primary" : "btn-secondary"}`}
        disabled={!canShow && !viewingThis}
        onClick={toggleGraphView}
        title={
          viewingThis
            ? "Return to the filesystem directory graph"
            : "Animate the file graph out and show this structure on the canvas"
        }
      >
        {viewingThis ? "Back to file graph" : "Show on graph"}
      </button>
      {viewingThis ? (
        <p className="field-hint">Graph canvas is in {active} view — switch back anytime.</p>
      ) : (
        <p className="field-hint">
          {active === "impact"
            ? "Impact = blast radius if this file changes (files/symbols within a few hops)."
            : "Relations = who calls this, what it calls, and linked tests."}
        </p>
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
    { title: "Callers", data: callers },
    { title: "Callees", data: callees },
    { title: "Tests", data: tests },
  ];
  return (
    <div className="crg-panel">
      {graphToggle}
      {sections.map(({ title, data }) => (
        <div key={title}>
          <p className="section-label">{title}</p>
          {!data?.results?.length ? (
            <p className="muted">None found (or not indexed for this path).</p>
          ) : (
            <ul className="crg-list">
              {data.results.slice(0, 50).map((item, i) => {
                const label = resultLabel(item);
                const p = resultPath(item);
                const rel = p ? toRelPath(p, rootPath) : null;
                const shown = rel || displayPath(item, rootPath) || label;
                return (
                  <li key={`${title}-${i}`}>
                    {rel || p ? (
                      <button
                        type="button"
                        className="linkish"
                        title={shown}
                        onClick={() => onOpenPath?.(rel || p)}
                      >
                        {shown}
                      </button>
                    ) : (
                      label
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
