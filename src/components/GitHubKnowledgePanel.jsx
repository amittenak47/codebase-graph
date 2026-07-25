import { useEffect, useMemo, useState } from "react";
import { DiffEditor } from "@monaco-editor/react";
import { fetchGithubBranches, fetchGithubDiff, fetchGithubStatus, syncGithub } from "../api";
import MarkdownBody from "./MarkdownBody";

function githubNotesFrom(notes = {}) {
  return Object.entries(notes)
    .filter(([k, v]) => k.startsWith("gh:") && v && typeof v === "object")
    .map(([key, note]) => ({ key, note }))
    .sort((a, b) => {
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

  return (
    <div className="gh-panel">
      <div className="gh-toolbar">
        <button type="button" className="btn btn-primary btn-sm" onClick={handleSync} disabled={busy}>
          Sync GitHub
        </button>
        <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter">
          <option value="all">All</option>
          <option value="pr">PRs</option>
          <option value="issue">Issues</option>
          <option value="open">Open</option>
          <option value="closed">Closed</option>
        </select>
        <span className="muted gh-status">
          {status?.remote || (status?.ok ? "gh ready" : status?.hint || status?.error || "…")}
        </span>
      </div>
      {msg ? <p className="field-hint">{msg}</p> : null}

      <div className="gh-layout">
        <ul className="gh-list">
          {!filtered.length ? <li className="muted">No GitHub notes yet — Sync.</li> : null}
          {filtered.map(({ key, note }) => (
            <li key={key}>
              <button
                type="button"
                className={`gh-list-item${selected?.key === key ? " is-active" : ""}`}
                onClick={() => setSelectedKey(key)}
              >
                <span className="gh-list-title">{note.title || key}</span>
                <span className="gh-list-meta">
                  <span className={`gh-badge is-${note.github?.state || "unknown"}`}>
                    {note.github?.state || "?"}
                  </span>
                  {note.github?.base || note.github?.head ? (
                    <span className="gh-branch-badges">
                      {note.github.base ? <span className="gh-badge">{note.github.base}</span> : null}
                      {note.github.head ? <span className="gh-badge is-head">← {note.github.head}</span> : null}
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          ))}
        </ul>

        <div className="gh-detail">
          {!selected ? (
            <p className="muted">Select a PR or issue.</p>
          ) : (
            <>
              <div className="gh-detail-head">
                <h3>{selected.note.title}</h3>
                {selected.note.github?.url ? (
                  <a href={selected.note.github.url} target="_blank" rel="noreferrer">
                    Open on GitHub
                  </a>
                ) : null}
              </div>
              <div className="gh-summary">
                <MarkdownBody source={selected.note.body || ""} />
              </div>
              <h4 className="gh-section-title">Thread</h4>
              <ul className="gh-thread">
                {(selected.note.github?.thread || []).map((c, i) => (
                  <li key={i} className="gh-thread-item">
                    <div className="gh-thread-meta">
                      <strong>{c.author || "unknown"}</strong>
                      <span className="muted">{c.at || ""}</span>
                    </div>
                    <MarkdownBody source={c.body || ""} />
                  </li>
                ))}
                {!(selected.note.github?.thread || []).length ? (
                  <li className="muted">No comments.</li>
                ) : null}
              </ul>
              <h4 className="gh-section-title">Files (read-only)</h4>
              <ul className="gh-files">
                {files.map((f, i) => (
                  <li key={`${f.path}-${i}`}>
                    <button
                      type="button"
                      className={i === fileIdx ? "is-active" : ""}
                      onClick={() => setFileIdx(i)}
                    >
                      {f.path || "(file)"}{" "}
                      <span className="muted">
                        {f.status} +{f.additions ?? "?"} −{f.deletions ?? "?"}
                      </span>
                    </button>
                  </li>
                ))}
                {!files.length ? <li className="muted">No file patches on this note.</li> : null}
              </ul>
              {activeFile?.patch ? (
                <div className="monaco-wrap gh-diff">
                  <DiffEditor
                    height="280px"
                    theme={theme}
                    language="plaintext"
                    original={sides.original}
                    modified={sides.modified}
                    options={{
                      readOnly: true,
                      renderSideBySide: true,
                      minimap: { enabled: false },
                      scrollBeyondLastLine: false,
                    }}
                  />
                </div>
              ) : activeFile ? (
                <p className="muted">No patch text for this file.</p>
              ) : null}
            </>
          )}
        </div>
      </div>

      <div className="gh-branch-compare">
        <h4 className="gh-section-title">Branch tip vs HEAD (patch only)</h4>
        <div className="btn-row">
          <select value={branchRef} onChange={(e) => setBranchRef(e.target.value)} aria-label="Branch">
            <option value="">Select branch…</option>
            {branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
          <button type="button" className="btn btn-ghost btn-sm" onClick={handleBranchDiff} disabled={!branchRef || busy}>
            Diff
          </button>
        </div>
        {branchDiff?.files?.length ? (
          <ul className="gh-files">
            {branchDiff.files.slice(0, 40).map((f, i) => (
              <li key={`${f.path}-${i}`}>
                <span className="muted">{f.status}</span> {f.path}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
