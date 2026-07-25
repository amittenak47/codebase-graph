import { useEffect, useMemo, useState } from "react";
import { marked } from "marked";
import { fetchCrgImpact, fetchCrgQuery, fetchFile } from "../api";
import { findNode, segmentsFromPath } from "../graph/layout";
import { langCounts, langFromName, langSegments } from "../graph/lang";
import { toRelPath } from "../structuralGraph";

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

export default function OverviewDashboard({
  tree,
  path = "",
  kind = "dir",
  rootName = "repo",
  rootPath = "",
  onAsk,
  onOpenPath,
  lineCountHint = null,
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

  return (
    <div className="ov-dashboard">
      <div className="ov-stats">
        <div className="ov-stat">
          <strong>{stats.files.toLocaleString()}</strong>
          <span>FILES</span>
        </div>
        <div className="ov-stat">
          <strong>{stats.lines != null ? Number(stats.lines).toLocaleString() : "—"}</strong>
          <span>LINES</span>
        </div>
        <div className="ov-stat ov-stat-stub">
          <strong>—</strong>
          <span>COMMITS 30D</span>
        </div>
        <div className="ov-stat ov-stat-stub">
          <strong>—</strong>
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
        <details>
          <summary className="ov-section-label">Activity</summary>
          <div className="ov-activity-bars" aria-hidden>
            {Array.from({ length: 12 }, (_, i) => (
              <span key={i} className="ov-activity-bar is-empty" style={{ height: `${20 + (i % 5) * 8}%` }} />
            ))}
          </div>
          <p className="muted ov-empty">Git activity not indexed yet</p>
        </details>
      </section>

      <section className="ov-summary-card">
        <div className="ov-summary-head">
          <h3>
            <span className="ov-spark" aria-hidden>
              ✦
            </span>{" "}
            Summary
          </h3>
          <span className="ov-muted">{summary ? "CRG" : "—"}</span>
        </div>
        <p className="ov-summary-body">
          {summary ||
            (kind === "dir"
              ? `Directory ${label} — open Ask for a walkthrough of this folder.`
              : `File ${label} — open Ask for context on this file.`)}
        </p>
        <button type="button" className="ov-ask-prompt" onClick={() => onAsk?.(path, kind)}>
          Ask about this {kind === "dir" ? "directory" : "file"}
        </button>
      </section>

      {readme ? (
        <section className="ov-readme">
          <p className="ov-section-label">Preview {readmeName || "README.md"}</p>
          {readmeHtml ? (
            <div
              className="ov-readme-body ov-md"
              dangerouslySetInnerHTML={{ __html: readmeHtml }}
            />
          ) : (
            <pre className="ov-readme-body">{readme}</pre>
          )}
        </section>
      ) : null}
    </div>
  );
}
