import { useEffect, useMemo, useState } from "react";
import { DiffEditor } from "@monaco-editor/react";
import { fetchGithubBranches, fetchGithubDiff, fetchGithubStatus, syncGithub } from "../api";
import MarkdownBody from "./MarkdownBody";
import SettingsTip from "./SettingsTip";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "pr", label: "PRs" },
  { id: "issue", label: "Issues" },
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
  { id: "report", label: "Reports" },
];

function githubNotesFrom(notes = {}) {
  return Object.entries(notes)
    .filter(([k, v]) => k.startsWith("gh:") && v && typeof v === "object")
    .map(([key, note]) => ({ key, note }))
    .sort((a, b) => {
      const ra = a.note?.kind === "github-report";
      const rb = b.note?.kind === "github-report";
      if (ra && rb) return b.key.localeCompare(a.key);
      const na = a.note?.github?.number || 0;
      const nb = b.note?.github?.number || 0;
      return nb - na;
    });
}

/** Split a unified patch into approximate before/after for DiffEditor. */
function patchToSides(patch) {
  if (!patch) return { original: "", modified: "" };
  const original = [];
  const modified = [];
  for (const line of String(patch).split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@") || line.startsWith("diff ")) {
      continue;
    }
    if (line.startsWith("-")) original.push(line.slice(1));
    else if (line.startsWith("+")) modified.push(line.slice(1));
    else {
      const body = line.startsWith(" ") ? line.slice(1) : line;
      original.push(body);
      modified.push(body);
    }
  }
  return { original: original.join("\n"), modified: modified.join("\n") };
}

function GhInsightPanel({ id, title, open, onToggle, meta = null, bodyClassName = "", children }) {
  return (
    <div className={`gh-insight-panel${open ? " is-open" : ""}`}>
      <button
        type="button"
        className="gh-insight-summary"
        aria-expanded={open}
        onClick={() => onToggle(id)}
      >
        <span className="gh-insight-title">{title}</span>
        {meta}
      </button>
      {open ? (
        <div className="gh-insight-scroll">
          <div className={`gh-insight-body${bodyClassName ? ` ${bodyClassName}` : ""}`}>{children}</div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * GitHub PR / issue knowledge view: list, thread, read-only file diffs.
 * Branch tips are metadata / optional patch compare only — no graph swap.
 */
export default function GitHubKnowledgePanel({ notes = {}, onNotesChange, theme = "vs-dark" }) {
  const items = useMemo(() => githubNotesFrom(notes), [notes]);
  const [filter, setFilter] = useState("all");
  const [selectedKey, setSelectedKey] = useState(null);
  const [fileIdx, setFileIdx] = useState(0);
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [branches, setBranches] = useState([]);
  const [branchRef, setBranchRef] = useState("");
  const [branchDiff, setBranchDiff] = useState(null);

  const filtered = useMemo(() => {
    return items.filter(({ note }) => {
      const kind = note.kind || "";
      const state = (note.github?.state || "").toLowerCase();
      if (filter === "report") return kind === "github-report";
      if (kind === "github-report") return false;
      if (filter === "pr") return kind === "github-pr";
      if (filter === "issue") return kind === "github-issue";
      if (filter === "open") return state === "open";
      if (filter === "closed") return state === "closed" || state === "merged";
      return true;
    });
  }, [items, filter]);

  const selected = useMemo(() => {
    const hit = filtered.find((x) => x.key === selectedKey) || filtered[0] || null;
    return hit;
  }, [filtered, selectedKey]);

  useEffect(() => {
    fetchGithubStatus()
      .then(setStatus)
      .catch((err) => setStatus({ ok: false, error: err.message }));
    fetchGithubBranches()
      .then((r) => setBranches(r.branches || []))
      .catch(() => setBranches([]));
  }, []);

  useEffect(() => {
    setFileIdx(0);
  }, [selected?.key]);

  const files = selected?.note?.github?.files || [];
  const activeFile = files[fileIdx] || null;
  const sides = useMemo(() => patchToSides(activeFile?.patch), [activeFile?.patch]);
  const [openPanels, setOpenPanels] = useState(() => new Set(["summary"]));

  useEffect(() => {
    setOpenPanels(new Set(["summary", ...(files.length > 0 ? ["files"] : [])]));
  }, [selected?.key, files.length]);

  function toggleInsightPanel(id) {
    setOpenPanels((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const threadComments = useMemo(() => {
    const raw = selected?.note?.github?.thread || [];
    const body = String(selected?.note?.body || "").trim();
    if (!body) return raw;
    // PR/issue body is often duplicated as the first timeline comment — skip that clone.
    return raw.filter((c, i) => {
      if (i !== 0) return true;
      return String(c?.body || "").trim() !== body;
    });
  }, [selected?.note?.github?.thread, selected?.note?.body]);

  function formatCommentAt(at) {
    if (!at) return "";
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return String(at);
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  async function handleSync() {
    setBusy(true);
    setMsg("Syncing PRs and issues…");
    try {
      const result = await syncGithub({ types: ["pr", "issue"], state: "all", limit: 40 });
      if (result.notes) onNotesChange?.(result.notes);
      setMsg(result.ok ? `Imported ${result.imported} notes` : result.error || "Sync finished with errors");
    } catch (err) {
      setMsg(err.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleBranchDiff() {
    if (!branchRef) return;
    setBusy(true);
    try {
      const diff = await fetchGithubDiff(branchRef, "HEAD");
      setBranchDiff(diff);
      setMsg(diff.ok ? `${diff.files?.length || 0} files vs HEAD` : diff.error || "Diff failed");
    } catch (err) {
      setMsg(err.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  const statusText = status?.remote || (status?.ok ? "gh ready" : status?.hint || status?.error || "");

  return (
    <div className="gh-panel">
      <fieldset className="field-group gh-sync-group">
        <legend>
          <SettingsTip
            text={
              "Pull open PRs and issues into knowledge notes via GitHub CLI.\nDiffs stay read-only.\n\nRequires GitHub CLI (gh) and authentication (gh auth login)."
            }
          >
            Sync
          </SettingsTip>
        </legend>
        <div className="btn-row gh-toolbar">
          <button type="button" className="btn btn-primary" onClick={handleSync} disabled={busy}>
            {busy ? "Working…" : "Sync GitHub"}
          </button>
          {status?.ok && statusText ? <span className="muted gh-status">{statusText}</span> : null}
          {!status?.ok && status ? (
            <span className="gh-status is-warn muted" title={status.hint || status.error || ""}>
              {status.hint || status.error || "gh not ready"}
            </span>
          ) : null}
        </div>
        {msg ? <p className="field-hint field-hint-tight">{msg}</p> : null}
      </fieldset>

      <fieldset className="field-group gh-browse-group">
        <legend>
          <SettingsTip
            text={
              "Filter imported PR and issue notes.\nSelect an item to read the summary, thread, and read-only file patches."
            }
          >
            PRs &amp; issues
          </SettingsTip>
        </legend>
        <div className="gh-browse-body">
        <div className="gh-filter-row" role="toolbar" aria-label="Filter GitHub notes">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`ai-filter-chip${filter === f.id ? " is-active" : ""}`}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="gh-layout">
          <div className="gh-list-wrap">
            <ul className="gh-list">
              {!filtered.length ? (
                <li className="gh-empty muted">No GitHub notes yet — Sync to import.</li>
              ) : null}
              {filtered.map(({ key, note }) => (
                <li key={key}>
                  <button
                    type="button"
                    className={`gh-list-item${selected?.key === key ? " is-active" : ""}`}
                    onClick={() => setSelectedKey(key)}
                  >
                    <span className="gh-list-title">{note.title || key}</span>
                    <span className="gh-list-meta">
                      {note.kind !== "github-report" ? (
                        <span className={`gh-badge is-${note.github?.state || "unknown"}`}>
                          {note.github?.state || "?"}
                        </span>
                      ) : null}
                      {note.kind === "github-pr" ? <span className="gh-badge">PR</span> : null}
                      {note.kind === "github-issue" ? <span className="gh-badge">Issue</span> : null}
                      {note.kind === "github-report" ? <span className="gh-badge">Report</span> : null}
                      {note.github?.base || note.github?.head ? (
                        <span className="gh-branch-badges">
                          {note.github.base ? <span className="gh-badge">{note.github.base}</span> : null}
                          {note.github.head ? (
                            <span className="gh-badge is-head">← {note.github.head}</span>
                          ) : null}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="gh-detail">
            {!selected ? (
              <div className="gh-empty-detail muted">
                <strong>Select a PR or issue</strong>
              </div>
            ) : (
              <>
                <div className="gh-detail-head">
                  <h3>{selected.note.title}</h3>
                  {selected.note.github?.url ? (
                    <a className="gh-ext-link" href={selected.note.github.url} target="_blank" rel="noreferrer">
                      Open on GitHub
                    </a>
                  ) : null}
                </div>

                <div className="gh-insights-stack">
                  <GhInsightPanel
                    id="summary"
                    title="Summary"
                    open={openPanels.has("summary")}
                    onToggle={toggleInsightPanel}
                  >
                    <div className="gh-summary">
                      <MarkdownBody source={selected.note.body || ""} />
                    </div>
                  </GhInsightPanel>

                  <GhInsightPanel
                    id="thread"
                    title="Thread"
                    open={openPanels.has("thread")}
                    onToggle={toggleInsightPanel}
                    meta={
                      threadComments.length ? (
                        <span className="gh-section-count">{threadComments.length}</span>
                      ) : null
                    }
                  >
                    <ul className="gh-thread">
                      {threadComments.map((c, i) => (
                        <li key={i} className="gh-thread-item">
                          <div className="gh-thread-meta">
                            <strong>{c.author || "unknown"}</strong>
                            <span className="muted">{formatCommentAt(c.at)}</span>
                          </div>
                          <div className="gh-thread-body">
                            <MarkdownBody source={c.body || ""} />
                          </div>
                        </li>
                      ))}
                      {!threadComments.length ? <li className="gh-empty muted">No comments.</li> : null}
                    </ul>
                  </GhInsightPanel>

                  <GhInsightPanel
                    id="files"
                    title="Files"
                    open={openPanels.has("files")}
                    onToggle={toggleInsightPanel}
                    meta={
                      <>
                        {files.length ? <span className="gh-section-count">{files.length}</span> : null}
                        <span className="gh-section-note">read-only</span>
                      </>
                    }
                  >
                    <ul className="gh-files">
                      {files.map((f, i) => (
                        <li key={`${f.path}-${i}`}>
                          <button
                            type="button"
                            className={i === fileIdx ? "is-active" : ""}
                            onClick={() => setFileIdx(i)}
                          >
                            <span className="gh-file-path">{f.path || "(file)"}</span>
                            <span className="muted gh-file-stat">
                              {f.status} +{f.additions ?? "?"} −{f.deletions ?? "?"}
                            </span>
                          </button>
                        </li>
                      ))}
                      {!files.length ? <li className="gh-empty muted">No file patches on this note.</li> : null}
                    </ul>
                  </GhInsightPanel>

                  {activeFile?.patch ? (
                    <GhInsightPanel
                      id="patch"
                      title="Patch"
                      open={openPanels.has("patch")}
                      onToggle={toggleInsightPanel}
                      bodyClassName="gh-diff-panel"
                      meta={<span className="gh-section-note">{activeFile.path || "(file)"}</span>}
                    >
                      <div className="monaco-wrap gh-diff">
                        <DiffEditor
                          height="100%"
                          theme={theme}
                          language="plaintext"
                          original={sides.original}
                          modified={sides.modified}
                          options={{
                            readOnly: true,
                            renderSideBySide: false,
                            renderOverviewRuler: false,
                            minimap: { enabled: false },
                            scrollBeyondLastLine: false,
                            fontSize: 12,
                            lineNumbersMinChars: 3,
                            glyphMargin: false,
                            folding: false,
                            automaticLayout: true,
                          }}
                        />
                      </div>
                    </GhInsightPanel>
                  ) : activeFile ? (
                    <p className="muted gh-diff-empty">No patch text for this file.</p>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
        </div>
      </fieldset>

      <fieldset className="field-group gh-branch-compare">
        <legend>
          <SettingsTip text="Compare a remote branch tip to HEAD (patch metadata only — does not swap the graph).">
            Branch tip vs HEAD
          </SettingsTip>
        </legend>
        <div className="btn-row">
          <label className="field gh-branch-field">
            <span>Branch</span>
            <select
              className="cg-select"
              value={branchRef}
              onChange={(e) => setBranchRef(e.target.value)}
              aria-label="Branch"
            >
              <option value="">Select branch…</option>
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleBranchDiff}
            disabled={!branchRef || busy}
          >
            Diff
          </button>
        </div>
        {branchDiff?.files?.length ? (
          <ul className="gh-files gh-files-compact">
            {branchDiff.files.slice(0, 40).map((f, i) => (
              <li key={`${f.path}-${i}`}>
                <span className="muted">{f.status}</span> {f.path}
              </li>
            ))}
          </ul>
        ) : null}
      </fieldset>
    </div>
  );
}
