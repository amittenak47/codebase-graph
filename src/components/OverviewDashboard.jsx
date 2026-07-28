import { useEffect, useMemo, useState } from "react";
import { marked } from "marked";
import { fetchCrgImpact, fetchCrgQuery, fetchFile, fetchGitActivity } from "../api";
import { findNode, segmentsFromPath } from "../graph/layout";
import { langCounts, langFromName, langSegments } from "../graph/lang";
import { toRelPath } from "../structuralGraph";

import PathNoteReference from "./PathNoteReference";

marked.setOptions({
  gfm: true,
  breaks: false,
});

function resultPath(item) {
  if (!item) return null;
  if (typeof item === "string") {
    if (item.includes("/") || item.includes("\\") || /\.[a-zA-Z0-9]+$/.test(item)) return item;
    return null;
  }
  return (
    item.relative_path ||
    item.file ||
    item.path ||
    item.importer ||
    (typeof item.import_target === "string" ? item.import_target : null) ||
    null
  );
}

function resultLabel(item) {
  if (!item) return "";
  if (typeof item === "string") return item;
  return (
    item.name ||
    item.qualified_name ||
    item.relative_path ||
    item.file ||
    item.path ||
    JSON.stringify(item).slice(0, 80)
  );
}

function displayPath(raw, rootPath) {
  const rel = toRelPath(typeof raw === "string" ? raw : resultPath(raw) || resultLabel(raw), rootPath);
  return rel || (typeof raw === "string" ? raw : resultLabel(raw));
}

function DepList({ title, items, rootPath, limit = 4, onOpen }) {
  const [showAll, setShowAll] = useState(false);
  const rows = (items || [])
    .map((item) => {
      const path = displayPath(item, rootPath);
      const lang = langFromName(path.split("/").pop() || path) || "other";
      return { path, lang, raw: item };
    })
    .filter((r) => r.path);
  const visible = showAll ? rows : rows.slice(0, limit);
  if (!rows.length) {
    return (
      <details className="ov-deps">
        <summary className="ov-section-label">
          {title} <span className="ov-muted">0</span>
        </summary>
        <p className="muted ov-empty">None found</p>
      </details>
    );
  }
  return (
    <details className="ov-deps">
      <summary className="ov-section-label">
        {title} <span className="ov-muted">{rows.length}</span>
      </summary>
      <ul className="ov-dep-list">
        {visible.map((r) => (
          <li key={r.path}>
            <button
              type="button"
              className="ov-dep-item"
              onClick={() => onOpen?.(r.path)}
              title={r.path}
            >
              <span className={`ov-lang-dot is-${r.lang}`} aria-hidden />
              <span className="ov-dep-path">{r.path}</span>
            </button>
          </li>
        ))}
      </ul>
      {rows.length > limit ? (
        <button type="button" className="ov-link" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show less" : `Show all ${rows.length}`}
        </button>
      ) : null}
    </details>
  );
}

function OvInsightPanel({ id, title, open, onToggle, meta = null, bodyClassName = "", children }) {
  return (
    <div className={`ov-insight-panel${open ? " is-open" : ""}`}>
      <button
        type="button"
        className="ov-insight-summary"
        aria-expanded={open}
        onClick={() => onToggle(id)}
      >
        <span className="ov-insight-title">{title}</span>
        {meta}
      </button>
      {open ? (
        <div className="ov-insight-scroll">
          <div className={`ov-insight-body${bodyClassName ? ` ${bodyClassName}` : ""}`}>{children}</div>
        </div>
      ) : null}
    </div>
  );
}

export default function OverviewDashboard({
  tree,
  path = "",
  kind = "dir",
  rootName = "repo",
  rootPath = "",
  onAsk,
  onOpenPath,
  lineCountHint = null,
  pathNote = null,
  onOpenNotes,
}) {
  const node = useMemo(() => findNode(tree, segmentsFromPath(path ?? "")), [tree, path]);
  const stats = useMemo(() => {
    if (kind === "file") {
      const lang = langFromName(node?.name || path) || "other";
      return {
        files: 1,
        dirs: 0,
        lines: lineCountHint,
        langs: langSegments({ [lang]: 1 }),
        counts: { [lang]: 1 },
      };
    }
    const lc = langCounts(node || tree);
    const loc = node?.loc != null ? Number(node.loc) : null;
    return {
      files: lc.files,
      dirs: Math.max(0, lc.dirs - (node ? 1 : 0)),
      lines: Number.isFinite(loc) ? loc : null,
      langs: langSegments(lc.counts),
      counts: lc.counts,
    };
  }, [kind, node, tree, path, lineCountHint]);

  const [imports, setImports] = useState([]);
  const [importers, setImporters] = useState([]);
  const [summary, setSummary] = useState("");
  const [depsLoading, setDepsLoading] = useState(false);
  const [readme, setReadme] = useState(null);
  const [readmeName, setReadmeName] = useState("");
  const [activity, setActivity] = useState(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState("");
  const [openPanels, setOpenPanels] = useState(() => new Set(["summary", "readme"]));

  useEffect(() => {
    const next = new Set(["summary"]);
    if (readme) next.add("readme");
    if (pathNote?.body) next.add("reference");
    setOpenPanels(next);
  }, [path, readme, pathNote?.body]);

  function toggleInsightPanel(id) {
    setOpenPanels((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  useEffect(() => {
    if (!path && path !== "") return;
    let cancelled = false;
    setDepsLoading(true);
    (async () => {
      try {
        const [imp, importersRes, impact] = await Promise.all([
          fetchCrgQuery("imports_of", path || ".").catch(() => null),
          fetchCrgQuery("importers_of", path || ".").catch(() => null),
          fetchCrgImpact(path || ".", { depth: 2 }).catch(() => null),
        ]);
        if (cancelled) return;
        setImports(imp?.results || []);
        setImporters(importersRes?.results || []);
        setSummary((impact?.summary || "").trim());
      } finally {
        if (!cancelled) setDepsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path]);

  useEffect(() => {
    if (!path && path !== "") return;
    let cancelled = false;
    setActivityLoading(true);
    setActivityError("");
    fetchGitActivity(path || "", { days: 30, buckets: 12 })
      .then((res) => {
        if (cancelled) return;
        setActivity(res?.ok ? res : null);
        if (!res?.ok && res?.error) setActivityError(res.error);
      })
      .catch((err) => {
        if (!cancelled) {
          setActivity(null);
          setActivityError(err.message || String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setActivityLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  useEffect(() => {
    if (kind !== "dir") {
      setReadme(null);
      setReadmeName("");
      return;
    }
    let cancelled = false;
    const base = path ? `${path}/` : "";
    const candidates = [`${base}README.md`, `${base}readme.md`, `${base}Readme.md`];
    (async () => {
      for (const cand of candidates) {
        try {
          const content = await fetchFile(cand);
          if (cancelled) return;
          if (typeof content === "string" && content.trim()) {
            setReadme(content.slice(0, 8000));
            setReadmeName(cand.split("/").pop());
            return;
          }
        } catch {
          /* try next */
        }
      }
      if (!cancelled) {
        setReadme(null);
        setReadmeName("");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kind, path]);

  const label = path === "" || path == null ? rootName : path.split("/").pop() || path;

  const readmeHtml = useMemo(() => {
    if (!readme) return "";
    try {
      return marked.parse(readme, { async: false });
    } catch {
      return "";
    }
  }, [readme]);

  const activityBuckets = useMemo(() => {
    const rows = activity?.buckets;
    if (Array.isArray(rows) && rows.length) return rows;
    return Array.from({ length: 12 }, () => ({ count: 0 }));
  }, [activity]);

  const activityMax = useMemo(
    () => Math.max(1, ...activityBuckets.map((b) => Number(b.count) || 0)),
    [activityBuckets],
  );

  const commits30d = activity?.commits;
  const authors30d = activity?.authors;
  const hasActivity = Number(commits30d) > 0;

  return (
    <div className="ov-dashboard">
      <div className="ov-dashboard-metrics">
      <div className="ov-stats">
        <div className="ov-stat">
          <strong>{stats.files.toLocaleString()}</strong>
          <span>FILES</span>
        </div>
        <div className="ov-stat">
          <strong>{stats.lines != null ? Number(stats.lines).toLocaleString() : "—"}</strong>
          <span>LINES</span>
        </div>
        <div className={`ov-stat${commits30d == null && !activityLoading ? " ov-stat-stub" : ""}`}>
          <strong>
            {activityLoading && commits30d == null
              ? "…"
              : commits30d != null
                ? Number(commits30d).toLocaleString()
                : "—"}
          </strong>
          <span>COMMITS 30D</span>
        </div>
        <div className={`ov-stat${authors30d == null && !activityLoading ? " ov-stat-stub" : ""}`}>
          <strong>
            {activityLoading && authors30d == null
              ? "…"
              : authors30d != null
                ? Number(authors30d).toLocaleString()
                : "—"}
          </strong>
          <span>AUTHORS</span>
        </div>
      </div>

      {stats.langs.length ? (
        <section className="ov-langs">
          <div className="ov-lang-bar" aria-hidden>
            {stats.langs.map((seg) => (
              <span
                key={seg.lang}
                className={`ov-lang-seg is-${seg.lang}`}
                style={{ flexGrow: Math.max(seg.pct, 2), flexBasis: 0 }}
                title={`${seg.label} ${Math.round(seg.pct)}%`}
              />
            ))}
          </div>
          <ul className="ov-lang-legend">
            {stats.langs.slice(0, 6).map((seg) => (
              <li key={seg.lang}>
                <span className={`ov-lang-dot is-${seg.lang}`} />
                {seg.label} {Math.round(seg.pct)}%
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {depsLoading ? (
        <p className="muted">Loading relations…</p>
      ) : (
        <div className="ov-deps-grid">
          <DepList
            title="Depends on"
            items={imports}
            rootPath={rootPath}
            onOpen={onOpenPath}
          />
          <DepList
            title="Depended on by"
            items={importers}
            rootPath={rootPath}
            onOpen={onOpenPath}
          />
        </div>
      )}

      <section className="ov-activity">
        <details open>
          <summary className="ov-section-label">Activity</summary>
          <div className="ov-activity-bars" aria-hidden={!hasActivity}>
            {activityBuckets.map((b, i) => {
              const count = Number(b.count) || 0;
              const empty = count <= 0;
              const height = empty ? 18 : Math.max(18, Math.round((count / activityMax) * 100));
              return (
                <span
                  key={i}
                  className={`ov-activity-bar${empty ? " is-empty" : ""}`}
                  style={{ height: `${height}%` }}
                  title={empty ? "No commits" : `${count} commit${count === 1 ? "" : "s"}`}
                />
              );
            })}
          </div>
          {activityLoading ? (
            <p className="muted ov-empty">Loading git activity…</p>
          ) : activityError ? (
            <p className="muted ov-empty is-error">{activityError}</p>
          ) : hasActivity ? (
            <p className="muted ov-empty">
              {Number(commits30d).toLocaleString()} commit
              {commits30d === 1 ? "" : "s"} in the last 30 days
              {authors30d != null
                ? ` · ${Number(authors30d).toLocaleString()} author${authors30d === 1 ? "" : "s"}`
                : ""}
            </p>
          ) : (
            <p className="muted ov-empty">No commits in the last 30 days for this path</p>
          )}
        </details>
      </section>
      </div>

      <div className="ov-insights-stack">
        <OvInsightPanel
          id="summary"
          title={
            <>
              <span className="ov-spark" aria-hidden>
                ✦
              </span>{" "}
              Summary
            </>
          }
          open={openPanels.has("summary")}
          onToggle={toggleInsightPanel}
          meta={<span className="ov-muted">{summary ? "CRG" : "—"}</span>}
          bodyClassName="ov-summary-body-wrap"
        >
          <p className="ov-summary-body">
            {summary ||
              (kind === "dir"
                ? `Directory ${label} — ask below for a walkthrough of this folder.`
                : `File ${label} — ask below for context on this file.`)}
          </p>
          <form
            className="ov-ask-form"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              const prompt = String(fd.get("ask") || "").trim();
              onAsk?.(prompt, path, kind);
              e.currentTarget.reset();
            }}
          >
            <input
              name="ask"
              type="text"
              className="ov-ask-prompt"
              placeholder={`Ask about this ${kind === "dir" ? "directory" : "file"}…`}
              aria-label={`Ask about this ${kind === "dir" ? "directory" : "file"}`}
              autoComplete="off"
            />
            <p className="ov-ask-hint">Enter opens the AI tab in a new local thread</p>
          </form>
        </OvInsightPanel>

        {readme ? (
          <OvInsightPanel
            id="readme"
            title={`Preview ${readmeName || "README.md"}`}
            open={openPanels.has("readme")}
            onToggle={toggleInsightPanel}
          >
            {readmeHtml ? (
              <div className="ov-readme-body ov-md" dangerouslySetInnerHTML={{ __html: readmeHtml }} />
            ) : (
              <pre className="ov-readme-body">{readme}</pre>
            )}
          </OvInsightPanel>
        ) : null}

        <PathNoteReference
          path={path}
          pathNote={pathNote}
          onOpenNotes={onOpenNotes}
          open={openPanels.has("reference")}
          onToggle={() => toggleInsightPanel("reference")}
        />
      </div>
    </div>
  );
}
