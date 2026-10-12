import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  compareSnapshots,
  createSnapshot,
  fetchBackends,
  fetchClaudeContextStatus,
  fetchGithubBranches,
  fetchGithubDiff,
  fetchGithubStatus,
  fetchGitStatus,
  fetchNotes,
  fetchSerenaStatus,
  fetchSnapshots,
  gitFetch,
  gitRebase,
  gitStash,
  importChats,
  indexClaudeContext,
  openWorkspace,
  fetchWorkspaces,
  runStartupDigest,
  saveBackends,
  saveGraphCache,
  switchGitBranch,
  syncGithub,
  testLlmConnection,
  validateLangsmith,
} from "../api";
import { loadLlmSettings, modelSupportsReasoningEffort, normalizeReasoningEffort, providerPresets, saveLlmSettings } from "../llmSettings";
import { loadUiSettings, saveUiSettings } from "../uiSettings";
import ModelPicker from "./ModelPicker";
import ReasoningEffortSelect from "./ReasoningEffortSelect";
import SettingsTip from "./SettingsTip";

const Tip = SettingsTip;

const SETTINGS_TABS = [
  { id: "workspace", label: "Workspace" },
  { id: "indexing", label: "Indexing" },
  { id: "ai", label: "AI" },
  { id: "knowledge", label: "Knowledge" },
];

function StatusLine({ label, value, metrics = false }) {
  return (
    <div className="settings-status">
      <span className="settings-status-label">{label}</span>
      <span className={`settings-status-value${metrics ? " is-metrics" : ""}`}>{value}</span>
    </div>
  );
}

/**
 * Label + ? popover — shared SettingsTip component.
 */
function SectionHead({ tip, children, desc }) {
  const text = [desc, tip].filter(Boolean).join("\n");
  return (
    <div className="settings-subhead">
      <Tip text={text}>{children}</Tip>
    </div>
  );
}

function metricToken(count, unit) {
  return `${count ?? 0}\u00a0${unit}`;
}

function formatCrgIndexStatus(crg) {
  if (crg == null) return "Loading…";
  if (crg.job?.running) {
    const op = crg.job.op || "job";
    return `Running ${op} · ${metricToken(crg.nodes, "nodes")} · ${metricToken(crg.files, "files")}`;
  }
  if (crg.ready) {
    return `Ready · ${metricToken(crg.nodes, "nodes")} · ${metricToken(crg.edges, "edges")} · ${metricToken(crg.files, "files")}`;
  }
  if (crg.installed === false) return "CRG CLI not installed (.venv)";
  return `Not ready${crg.error ? ` — ${crg.error}` : " — run Build"}`;
}

function formatSidecarStatus(ready, error, { startCmd }) {
  if (ready) return "Ready";
  if (!error) return "Not ready";
  if (/10061|ECONNREFUSED|refused|unreachable/i.test(String(error))) {
    return `Not running — start: ${startCmd}`;
  }
  const msg = String(error).replace(/^<urlopen error\s+|\s*>$/g, "").trim();
  return `Not ready — ${msg}`;
}

export default function SettingsModal({
  open,
  onClose,
  onSaved,
  crgJob,
  documentJob,
  onNotesChange,
  onChatsChange,
  onRefreshChats,
  onApplyServerChats,
  onGraphReload,
  onWorkspaceReload,
  focusPath = "",
}) {
  const [form, setForm] = useState(() => loadLlmSettings());
  const [ui, setUi] = useState(() => loadUiSettings());
  const [backends, setBackends] = useState(null);
  const [ccStatus, setCcStatus] = useState(null);
  const [serenaStatus, setSerenaStatus] = useState(null);
  const [sideActionMsg, setSideActionMsg] = useState("");
  const [docLocalMsg, setDocLocalMsg] = useState("");
  const [llmTestBusy, setLlmTestBusy] = useState(false);
  const [llmTestMsg, setLlmTestMsg] = useState("");
  const [llmTestIsError, setLlmTestIsError] = useState(false);
  const [docMode, setDocMode] = useState("missing");
  const [docTarget, setDocTarget] = useState("workspace");
  const [docDirectory, setDocDirectory] = useState("");
  const [snapshots, setSnapshots] = useState([]);
  const [snapName, setSnapName] = useState("");
  const [snapA, setSnapA] = useState("");
  const [snapB, setSnapB] = useState("");
  const [snapCompare, setSnapCompare] = useState(null);
  const [tab, setTab] = useState("workspace");
  const [ghStatus, setGhStatus] = useState(null);
  const [gitStatus, setGitStatus] = useState(null);
  const [ghBranches, setGhBranches] = useState([]);
  const [ghBranchRef, setGhBranchRef] = useState("");
  const [ghBusy, setGhBusy] = useState(false);
  const [workspaces, setWorkspaces] = useState({ current: null, workspaces: [] });
  const [repoPath, setRepoPath] = useState("");
  const [repoKnown, setRepoKnown] = useState("");
  const [repoReindex, setRepoReindex] = useState(false);
  const [repoBusy, setRepoBusy] = useState(false);

  const crg = crgJob?.crg ?? null;
  const crgBusy = crgJob?.busy ?? false;
  const crgJobName = crgJob?.job ?? "";
  const crgActionMsg = crgJob?.actionMsg ?? "";
  const refreshCrg = crgJob?.refreshCrg;
  const runBuild = crgJob?.runBuild;
  const runUpdate = crgJob?.runUpdate;
  const runEmbed = crgJob?.runEmbed;
  const docBusy = documentJob?.busy ?? false;
  const docMsg = documentJob?.actionMsg ?? "";
  const runDocument = documentJob?.runDocument;
  const chatModel = (form.model || "").trim();
  const docGenOverride = (backends?.document?.generator_model || "").trim();
  const docUsesChatModel = !docGenOverride || docGenOverride === chatModel;
  const docModel = docUsesChatModel ? chatModel : docGenOverride;
  const docReasoningSupported = modelSupportsReasoningEffort(docModel);
  const docReasoningEffort = normalizeReasoningEffort(backends?.document?.reasoning_effort);

  const docScopeLabel =
    docTarget === "directory"
      ? docDirectory.trim()
        ? `Directory: ${docDirectory.trim().replace(/\\/g, "/")}`
        : "Directory (pick a path below)"
      : "Full workspace";

  const docActionMeta = useMemo(() => {
    switch (docMode) {
      case "all":
        return {
          title: "Document · all unlocked",
          summary: "Write or overwrite documentation notes for every file in scope that is not locked.",
          skips: "Skips locked notes and leaves them unchanged.",
          button: "Document files…",
          busy: "Documenting…",
        };
      case "update":
        return {
          title: "Update · existing notes",
          summary:
            "Re-read each unlocked note plus the current source file, then ask the LLM to revise the note.",
          skips: "Skips locked notes and paths with no note yet.",
          button: "Update notes…",
          busy: "Updating…",
        };
      default:
        return {
          title: "Document · missing only",
          summary: "Create documentation notes only for paths in scope that do not have a note yet.",
          skips: "Skips paths that already have a note (locked or not).",
          button: "Document files…",
          busy: "Documenting…",
        };
    }
  }, [docMode]);

  const docStatusMsg = docMsg || docLocalMsg;
  const docStatusIsError = (() => {
    const m = (docStatusMsg || "").trim();
    if (!m) return false;
    if (/cannot reach|failed to fetch|LLM unreachable/i.test(m)) return true;
    // "Done · wrote 6 · skipped 0 · failed 0" — only error if failed > 0
    if (/^Done\b/i.test(m)) {
      const n = Number((m.match(/\bfailed\s+(\d+)\b/i) || [])[1] || 0);
      return n > 0;
    }
    if (/\berror\b|^Fail\b|failed to start/i.test(m)) return true;
    return false;
  })();
  const docStatusIsOk =
    Boolean(docStatusMsg) &&
    !docStatusIsError &&
    (/^Done\b/i.test(docStatusMsg.trim()) || /job started/i.test(docStatusMsg));

  useEffect(() => {
    if (!open) return;
    setForm(loadLlmSettings());
    setUi(loadUiSettings());
    setSideActionMsg("");
    setDocLocalMsg("");
    setLlmTestMsg("");
    setLlmTestIsError(false);
    setSnapCompare(null);
    if (focusPath) {
      setDocDirectory((prev) => prev || focusPath);
    }
    refreshCrg?.().catch(() => {});
    fetchBackends()
      .then(setBackends)
      .catch(() => setBackends(null));
    fetchClaudeContextStatus()
      .then(setCcStatus)
      .catch((err) => setCcStatus({ ready: false, error: err.message }));
    fetchSerenaStatus()
      .then(setSerenaStatus)
      .catch((err) => setSerenaStatus({ ready: false, error: err.message }));
    fetchSnapshots()
      .then(setSnapshots)
      .catch(() => setSnapshots([]));
    fetchGithubStatus()
      .then(setGhStatus)
      .catch((err) => setGhStatus({ ok: false, error: err.message }));
    fetchGitStatus()
      .then((st) => {
        setGitStatus(st);
        if (st?.branch) setGhBranchRef((prev) => prev || st.branch);
      })
      .catch((err) => setGitStatus({ ok: false, error: err.message }));
    fetchGithubBranches()
      .then((r) => setGhBranches(r.branches || []))
      .catch(() => setGhBranches([]));
    fetchWorkspaces()
      .then((w) => {
        setWorkspaces(w);
        const currentRoot = w.current?.root_path || "";
        setRepoPath(currentRoot);
        setRepoKnown(currentRoot);
      })
      .catch(() => setWorkspaces({ current: null, workspaces: [] }));
  }, [open, refreshCrg]);

  if (!open) return null;

  const crgIndexStatus = formatCrgIndexStatus(crg);

  function setProvider(provider) {
    setForm((prev) => ({ ...prev, ...providerPresets(provider), apiKey: prev.apiKey }));
  }

  function handleSave(e) {
    e.preventDefault();
    const savedLlm = saveLlmSettings(form);
    const savedUi = saveUiSettings({
      ...ui,
      enableFileOutline: false,
      fileOutlineAvailable: false,
    });
    window.dispatchEvent(new Event("codebase-graph-llm-changed"));
    if (backends) {
      saveBackends(backends).then(setBackends).catch(() => {});
    }
    onSaved?.({ llm: savedLlm, ui: savedUi });
    onClose();
  }

  function patchBackend(section, patch) {
    setBackends((prev) => ({
      ...(prev || {}),
      [section]: { ...((prev && prev[section]) || {}), ...patch },
    }));
  }

  async function persistBackends() {
    if (!backends) return;
    setSideActionMsg("Saving…");
    try {
      const saved = await saveBackends(backends);
      setBackends(saved);
      setSideActionMsg("Saved backends.json");
      setCcStatus(await fetchClaudeContextStatus().catch(() => null));
      setSerenaStatus(await fetchSerenaStatus().catch(() => null));
    } catch (err) {
      setSideActionMsg(err.message || String(err));
    }
  }

  async function runCcIndex() {
    setSideActionMsg("Indexing via claude-context sidecar…");
    try {
      await persistBackends();
      const res = await indexClaudeContext({ force: false });
      setSideActionMsg(res.ok ? "Index request sent" : res.error || "Index failed");
      setCcStatus(await fetchClaudeContextStatus());
    } catch (err) {
      setSideActionMsg(err.message || String(err));
    }
  }

  async function refreshGitHubPanel() {
    const [gh, git, br] = await Promise.all([
      fetchGithubStatus().catch((err) => ({ ok: false, error: err.message })),
      fetchGitStatus().catch((err) => ({ ok: false, error: err.message })),
      fetchGithubBranches().catch(() => ({ branches: [] })),
    ]);
    setGhStatus(gh);
    setGitStatus(git);
    setGhBranches(br.branches || []);
    if (git?.branch) setGhBranchRef(git.branch);
    return { gh, git };
  }

  async function handleOpenRepo() {
    const fromList = repoKnown && workspaces.workspaces?.some((w) => w.root_path === repoKnown);
    const path = (fromList ? repoKnown : repoPath).trim();
    if (!path) return;
    const current = workspaces.current?.root_path || "";
    if (!repoReindex && current && path.replace(/\\/g, "/").toLowerCase() === current.replace(/\\/g, "/").toLowerCase()) {
      setSideActionMsg("Already on this repo");
      return;
    }
    setRepoBusy(true);
    setSideActionMsg(repoReindex ? `Indexing ${path}…` : `Opening ${path}…`);
    try {
      const res = await openWorkspace(path, { regenerate: repoReindex });
      if (onWorkspaceReload) {
        await onWorkspaceReload();
      } else if (onGraphReload) {
        await onGraphReload();
      }
      const next = await fetchWorkspaces().catch(() => null);
      if (next) {
        setWorkspaces(next);
        const currentRoot = next.current?.root_path || path;
        setRepoPath(currentRoot);
        setRepoKnown(currentRoot);
      }
      await refreshGitHubPanel().catch(() => {});
      setSideActionMsg(
        res.generated
          ? `Indexed ${res.root_name || path}`
          : `Opened ${res.root_name || path}`
      );
    } catch (err) {
      setSideActionMsg(err.message || String(err));
    } finally {
      setRepoBusy(false);
    }
  }

  async function handleGhSwitchBranch() {
    if (!ghBranchRef) return;
    const dirty = Boolean(gitStatus?.dirty);
    let stashIfDirty = false;
    if (dirty) {
      const stashFirst = window.confirm(
        `Working tree is dirty.\n\nOK = stash (-u) then switch to ${ghBranchRef}\nCancel = try switch without stashing (may fail)\n\nAfter switch, the graph reloads for that commit (cache hit or regenerate). Files only on the other branch disappear from the graph.`
      );
      if (stashFirst) stashIfDirty = true;
      else if (
        !window.confirm(
          `Switch to ${ghBranchRef} without stashing? Uncommitted changes may block the switch or carry over.\n\nThe graph will reload for the new commit.`
        )
      ) {
        return;
      }
    } else if (
      !window.confirm(
        `Switch to ${ghBranchRef}?\n\nThis caches the current graph, checks out the branch, then restores a cached graph for that commit or regenerates data.json. Files that exist only on the other branch leave the graph (notes for them show as orphans).`
      )
    ) {
      return;
    }
    setGhBusy(true);
    setSideActionMsg(
      `Switching to ${ghBranchRef}… caching current graph, then checkout + restore/regenerate`
    );
    try {
      const res = await switchGitBranch(ghBranchRef, { stashIfDirty, refreshGraph: true });
      const { git } = await refreshGitHubPanel();
      if (!res.ok) {
        setSideActionMsg(res.error || "Switch failed");
        return;
      }
      const branchLabel = `${git?.branch || ghBranchRef}${git?.short ? `@${git.short}` : ""}`;
      const stashed = res.stashed ? " · stashed first" : "";
      const graph = res.graph || {};
      let graphStep = "graph unchanged";
      if (graph.source === "cache") {
        graphStep = "restored graph from cache for this commit";
      } else if (graph.source === "generate") {
        graphStep = "regenerated graph for this commit (tree may differ)";
      } else if (graph.error) {
        graphStep = `graph refresh failed: ${graph.error}`;
      } else if (graph.source) {
        graphStep = `graph ${graph.source}`;
      }
      if (onGraphReload) {
        setSideActionMsg(`On ${branchLabel}${stashed} · ${graphStep} · reloading UI…`);
        try {
          await onGraphReload();
        } catch (err) {
          console.error(err);
          setSideActionMsg(`On ${branchLabel}${stashed} · ${graphStep} · UI reload failed`);
          return;
        }
      }
      setSideActionMsg(`On ${branchLabel}${stashed} · ${graphStep}`);
    } catch (err) {
      setSideActionMsg(err.message || String(err));
    } finally {
      setGhBusy(false);
    }
  }

  async function handleGitStash() {
    if (!window.confirm("Stash working tree changes (including untracked)?")) return;
    setGhBusy(true);
    setSideActionMsg("Stashing…");
    try {
      const res = await gitStash({ message: "codebase-graph stash" });
      await refreshGitHubPanel();
      setSideActionMsg(res.ok ? res.stdout || "Stashed" : res.error || "Stash failed");
    } catch (err) {
      setSideActionMsg(err.message || String(err));
    } finally {
      setGhBusy(false);
    }
  }

  async function handleGitFetch() {
    if (!window.confirm("Fetch all remotes (`git fetch --all --prune`)?")) return;
    setGhBusy(true);
    setSideActionMsg("Fetching…");
    try {
      const res = await gitFetch();
      await refreshGitHubPanel();
      setSideActionMsg(res.ok ? res.stdout || "Fetch ok" : res.error || "Fetch failed");
    } catch (err) {
      setSideActionMsg(err.message || String(err));
    } finally {
      setGhBusy(false);
    }
  }

  async function handleGitRebase() {
    const onto = gitStatus?.upstream
      ? `upstream (${gitStatus.upstream})`
      : "@{upstream}";
    if (!window.confirm(`Rebase current branch onto ${onto}?\nNever force-pushes. Abort locally if conflicts.`)) {
      return;
    }
    setGhBusy(true);
    setSideActionMsg("Rebasing…");
    try {
      const res = await gitRebase();
      await refreshGitHubPanel();
      if (res.ok && onGraphReload) {
        try {
          await onGraphReload();
        } catch {
          /* ignore */
        }
      }
      setSideActionMsg(
        res.ok
          ? res.stdout || "Rebase ok"
          : `${res.error || "Rebase failed"}${res.hint ? ` — ${res.hint}` : ""}`
      );
    } catch (err) {
      setSideActionMsg(err.message || String(err));
    } finally {
      setGhBusy(false);
    }
  }

  async function handleSaveGraphCache() {
    setGhBusy(true);
    setSideActionMsg("Caching graph for this branch…");
    try {
      const res = await saveGraphCache();
      setSideActionMsg(
        res.ok
          ? `Cached ${res.cache?.branch || "HEAD"}@${res.cache?.short || "?"} → ${res.cache?.path || "graphs/"}`
          : res.error || "Cache failed"
      );
    } catch (err) {
      setSideActionMsg(err.message || String(err));
    } finally {
      setGhBusy(false);
    }
  }

  async function handleGhBranchDiff() {    if (!ghBranchRef) return;
    setGhBusy(true);
    setSideActionMsg(`Comparing ${ghBranchRef} vs HEAD…`);
    try {
      const diff = await fetchGithubDiff(ghBranchRef, "HEAD");
      setSideActionMsg(
        diff.ok
          ? `${diff.files?.length || 0} files differ vs HEAD`
          : diff.error || "Diff failed"
      );
    } catch (err) {
      setSideActionMsg(err.message || String(err));
    } finally {
      setGhBusy(false);
    }
  }

  const ghRemote = ghStatus?.remote || "";
  const ghReady = ghStatus?.ok;
  const currentBranch = gitStatus?.branch || "";
  const branchOptions = (() => {
    const seen = new Set();
    const out = [];
    for (const b of [currentBranch, ghBranchRef, ...ghBranches]) {
      const name = String(b || "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
    }
    return out;
  })();

  return createPortal(
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal-panel modal-panel-settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="settings-title">Settings</h2>
          <button type="button" className="btn btn-ghost" onClick={onClose} aria-label="Close">
            Close
          </button>
        </div>
        <form className="modal-form" onSubmit={handleSave}>
          <div className="settings-tabs" role="tablist" aria-label="Settings sections">
            {SETTINGS_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`settings-tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`settings-panel-${t.id}`}
                className={`settings-tab${tab === t.id ? " is-active" : ""}`}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="modal-body">
            {/* ── Workspace + GitHub ──────────────────────────────── */}
            {tab === "workspace" ? (
            <div
              id="settings-panel-workspace"
              role="tabpanel"
              aria-labelledby="settings-tab-workspace"
              className="settings-tab-panel is-split"
            >
            <fieldset className="field-group settings-split-card is-span-2">
              <legend>
                <Tip
                  text={
                    "Each scanned repo keeps its own graph, notes, chats, and branch caches under workspaces/<slug>/ in this tool folder.\nOpen a known repo to switch without reindexing. Reindex rebuilds data.json for that root. CRG indexes stay inside each repo (.code-review-graph)."
                  }
                >
                  Scanned repo
                </Tip>
              </legend>
              <div className="settings-split-body">
                {workspaces.current?.root_path ? (
                  <StatusLine label="Current" value={workspaces.current.root_path} />
                ) : (
                  <p className="settings-option-hint">No repo open — paste a path and Open.</p>
                )}
                <label className="field settings-github-branch">
                  <span>
                    <Tip text="Repos this tool has already indexed. Switching loads that workspace's data.json and notes.db. Does not check out git branches.">
                      Known
                    </Tip>
                  </span>
                  <select
                    className="cg-select"
                    value={repoKnown}
                    onChange={(e) => {
                      const value = e.target.value;
                      setRepoKnown(value);
                      if (value) setRepoPath(value);
                    }}
                    aria-label="Known scanned repos"
                    disabled={repoBusy}
                  >
                    <option value="">Select a known repo…</option>
                    {(workspaces.workspaces || [])
                      .filter((w) => w.root_path)
                      .map((w) => (
                        <option key={w.slug} value={w.root_path}>
                          {w.root_name || w.slug}
                          {w.current ? " (current)" : ""}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="field">
                  <span>
                    <Tip text="Absolute path to the repository to scan. Same as python generate.py --root. First open indexes the tree; later opens reuse the saved graph unless Reindex is checked.">
                      Path
                    </Tip>
                  </span>
                  <input
                    value={repoPath}
                    onChange={(e) => {
                      setRepoPath(e.target.value);
                      setRepoKnown(e.target.value);
                    }}
                    placeholder="C:\\Users\\…\\my-repo"
                    disabled={repoBusy}
                    spellCheck={false}
                  />
                </label>
                <label className="toggle-field">
                  <input
                    type="checkbox"
                    checked={repoReindex}
                    onChange={(e) => setRepoReindex(e.target.checked)}
                    disabled={repoBusy}
                  />
                  <span>
                    <Tip text="Rebuild data.json for this path (same as generate.py --root). Leave off to switch using the saved graph.">
                      Reindex
                    </Tip>
                    <span className="settings-option-hint">Rebuild the filesystem graph</span>
                  </span>
                </label>
                <div className="btn-row settings-github-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleOpenRepo}
                    disabled={!repoPath.trim() || repoBusy || crgBusy}
                  >
                    {repoBusy ? "Opening…" : "Open"}
                  </button>
                </div>
              </div>
            </fieldset>
            <fieldset className="field-group settings-split-card">
              <legend>
                <Tip
                  text={
                    "Choose where files open and whether import edges draw on the file graph.\nUI preferences only — does not build indexes or run LLM calls."
                  }
                >
                  Workspace
                </Tip>
              </legend>
              <div className="settings-split-body">
                <label className="toggle-field">
                  <input
                    type="checkbox"
                    checked={ui.switchToWorkspaceOnOpen}
                    onChange={(e) =>
                      setUi((prev) => ({ ...prev, switchToWorkspaceOnOpen: e.target.checked }))
                    }
                  />
                  <span>
                    <Tip
                      text={
                        "On: jump to the Files workspace when you open a file.\nOff: stay on the graph — the inspector still opens the file.\nGraph double-click always docks without leaving Graph."
                      }
                    >
                      Open in Workspace
                    </Tip>
                    <span className="settings-option-hint">Graph ↔ Workspace stage toggle</span>
                  </span>
                </label>
                <label className="toggle-field">
                  <input
                    type="checkbox"
                    checked={ui.showCrgRelationsOverlay !== false}
                    onChange={(e) =>
                      setUi((prev) => ({ ...prev, showCrgRelationsOverlay: e.target.checked }))
                    }
                  />
                  <span>
                    <Tip
                      text={
                        "Draw CRG import edges on the file graph when a node is selected.\nTurn off on very large graphs if it feels noisy."
                      }
                    >
                      Show import edges
                    </Tip>
                    <span className="settings-option-hint">Requires a CRG index (Indexing tab)</span>
                  </span>
                </label>
              </div>
            </fieldset>

            <fieldset className="field-group settings-split-card">
              <legend>
                <Tip
                  text={
                    "Import pull requests and issues as structured notes.\nEach item is keyed gh:pr:N or gh:issue:N with comment threads and file patches. Read them in Inspector → GitHub.\nRequires gh installed and authenticated (gh auth login). Does not replace branch workflows."
                  }
                >
                  GitHub
                </Tip>
              </legend>
              <div className="settings-split-body">
                {ghRemote ? (
                  <p className="settings-option-hint settings-github-remote">{ghRemote}</p>
                ) : null}
                {currentBranch ? (
                  <StatusLine
                    label="Checked out"
                    value={`${currentBranch}${gitStatus?.short ? `@${gitStatus.short}` : ""}${gitStatus?.dirty ? " · dirty" : ""}${gitStatus?.upstream ? ` · ${gitStatus.upstream}` : ""}`}
                  />
                ) : gitStatus?.error ? (
                  <p className="settings-option-hint is-warn">{gitStatus.error}</p>
                ) : null}
                {!ghReady && ghStatus ? (
                  <p className="settings-option-hint is-warn">
                    {ghStatus.hint || ghStatus.error || "gh not ready"}
                  </p>
                ) : null}
                <label className="field settings-github-branch">
                  <span>
                    <Tip text="Local and remote branch refs. Switch: confirm-gated; optional stash if dirty; saves current data.json, then restores graphs/<branch>/<sha>/ or runs generate.py. Status line reports cache vs regenerate. Files only on the other branch leave the graph.">
                      Branch
                    </Tip>
                  </span>
                  <select
                    className="cg-select"
                    value={ghBranchRef}
                    onChange={(e) => setGhBranchRef(e.target.value)}
                    aria-label="Branch"
                    disabled={ghBusy}
                  >
                    <option value="">Select branch…</option>
                    {branchOptions.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="btn-row settings-github-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleGhSwitchBranch}
                    disabled={!ghBranchRef || ghBusy || ghBranchRef === currentBranch}
                  >
                    Switch branch
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleGhBranchDiff}
                    disabled={!ghBranchRef || ghBusy}
                  >
                    Compare vs HEAD
                  </button>
                </div>
                <div className="btn-row settings-github-actions">
                  <button type="button" className="btn btn-ghost" onClick={handleGitStash} disabled={ghBusy || !gitStatus?.dirty}>
                    Stash
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={handleGitFetch} disabled={ghBusy}>
                    Fetch
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={handleGitRebase} disabled={ghBusy}>
                    Rebase
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={handleSaveGraphCache} disabled={ghBusy}>
                    Cache graph
                  </button>
                </div>
              </div>
              <div className="btn-row settings-split-footer">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={ghBusy}
                  onClick={async () => {
                    setGhBusy(true);
                    setSideActionMsg("Syncing GitHub…");
                    try {
                      const res = await syncGithub({
                        types: ["pr", "issue"],
                        state: "all",
                        limit: 40,
                      });
                      if (res.notes) onNotesChange?.(res.notes);
                      else onNotesChange?.(await fetchNotes());
                      setSideActionMsg(
                        res.ok
                          ? `Imported ${res.imported} notes`
                          : res.error || (res.errors || []).join("; ") || "Sync finished"
                      );
                    } catch (err) {
                      setSideActionMsg(err.message || String(err));
                    } finally {
                      setGhBusy(false);
                    }
                  }}
                >
                  Sync PRs &amp; issues
                </button>
              </div>
            </fieldset>
            </div>
            ) : null}

            {/* ── Indexing ────────────────────────────────────────── */}
            {tab === "indexing" ? (
            <div
              id="settings-panel-indexing"
              role="tabpanel"
              aria-labelledby="settings-tab-indexing"
              className="settings-tab-panel"
            >
            <fieldset className="field-group">
              <legend>
                <Tip text="Structural + semantic search for Impact, Relations, Trace, Overview, Palette Semantic, and AI Retrieve. Sidecars are optional; CRG runs locally via .venv.">
                  Indexing
                </Tip>
              </legend>

              <SectionHead
                tip="CRG indexes calls, imports, and symbols for Impact, Relations, Trace, and Overview. CodeGraph is a planned alternate — do not run both. See docs/USAGE.md.\nBuild — full structural index (slow on huge repos).\nUpdate — incremental re-index after changes.\nEmbed — local vectors for Palette → Semantic (else FTS only)."
                desc="Pick the structural backend, then Build (full) or Update (incremental)."
              >
                Structural
              </SectionHead>
              <div className="btn-row">
                <button
                  type="button"
                  className={`btn${ui.structuralBackend === "crg" ? " btn-primary" : " btn-secondary"}`}
                  onClick={() => setUi((prev) => ({ ...prev, structuralBackend: "crg" }))}
                >
                  CRG
                </button>
                <button
                  type="button"
                  className={`btn${ui.structuralBackend === "codegraph" ? " btn-primary" : " btn-secondary"}`}
                  onClick={() => setUi((prev) => ({ ...prev, structuralBackend: "codegraph" }))}
                  title="Alternate structural indexer — bridge not shipped yet"
                >
                  CodeGraph (soon)
                </button>
              </div>
              {ui.structuralBackend === "codegraph" ? (
                <p className="settings-action-msg">
                  CodeGraph isn’t wired yet — structural features still use CRG.
                </p>
              ) : null}

              <div className="settings-block">
                <StatusLine label="Index" value={crgIndexStatus} metrics />
                {crg?.repo ? <StatusLine label="Repo" value={crg.repo} /> : null}
                {crgActionMsg ? (
                  <p className="settings-action-msg" role="status">
                    {crgActionMsg}
                  </p>
                ) : null}
                <div className="btn-row" style={{ marginTop: 10 }}>
                  <button type="button" className="btn btn-secondary" disabled={crgBusy} onClick={refreshCrg}>
                    Refresh
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={crgBusy || ui.structuralBackend !== "crg"}
                    onClick={runBuild}
                    title="Full rebuild of the structural graph (first time / after major changes)"
                  >
                    {crgJobName === "build" && crgBusy ? "Building…" : "Build"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={crgBusy || ui.structuralBackend !== "crg"}
                    onClick={runUpdate}
                    title="Incremental refresh after git pulls / local edits"
                  >
                    {crgJobName === "update" && crgBusy ? "Updating…" : "Update"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={crgBusy || !crg?.ready || ui.structuralBackend !== "crg"}
                    onClick={runEmbed}
                    title="Build local vector embeddings for CRG semantic search"
                  >
                    {crgJobName === "embed" && crgBusy ? "Embedding…" : "Embed"}
                  </button>
                </div>
              </div>

              <SectionHead
                tip="Powers Palette → Semantic and AI → Retrieve. CRG: Embed for vectors, else full-text. claude-context: run node scripts/claude_context_sidecar.mjs on :8777 with embedding + Milvus/Zilliz credentials."
                desc="Choose where semantic hits come from."
              >
                Semantic search
              </SectionHead>
              <div className="btn-row">
                <button
                  type="button"
                  className={`btn${ui.semanticBackend === "crg" ? " btn-primary" : " btn-secondary"}`}
                  onClick={() => setUi((prev) => ({ ...prev, semanticBackend: "crg" }))}
                >
                  CRG (FTS / Embed)
                </button>
                <button
                  type="button"
                  className={`btn${
                    ui.semanticBackend === "claude-context" ? " btn-primary" : " btn-secondary"
                  }`}
                  onClick={() => setUi((prev) => ({ ...prev, semanticBackend: "claude-context" }))}
                >
                  claude-context
                </button>
              </div>

              {ui.semanticBackend === "claude-context" ? (
                <div className="settings-block">
                  <StatusLine
                    label="Sidecar"
                    value={
                      ccStatus == null
                        ? "Loading…"
                        : ccStatus.ready
                          ? `Ready${ccStatus.indexed ? " · indexed" : ""}`
                          : formatSidecarStatus(ccStatus.ready, ccStatus.error, {
                              startCmd: "node scripts/claude_context_sidecar.mjs",
                            })
                    }
                  />
                  <label className="toggle-field">
                    <input
                      type="checkbox"
                      checked={Boolean(backends?.claude_context?.enabled)}
                      onChange={(e) => patchBackend("claude_context", { enabled: e.target.checked })}
                    />
                    <span>
                      <Tip text="Writes to backends.json; app talks HTTP to the sidecar (not the chat LLM).">
                        Enable claude-context
                      </Tip>
                    </span>
                  </label>
                  <label className="field">
                    <span>Sidecar URL</span>
                    <input
                      value={backends?.claude_context?.sidecar_url || ""}
                      onChange={(e) => patchBackend("claude_context", { sidecar_url: e.target.value })}
                      placeholder="http://127.0.0.1:8777"
                    />
                  </label>
                  <label className="field">
                    <span>OpenAI API key (embeddings)</span>
                    <input
                      type="password"
                      value={backends?.claude_context?.openai_api_key || ""}
                      onChange={(e) =>
                        patchBackend("claude_context", { openai_api_key: e.target.value })
                      }
                      placeholder="or OPENAI_API_KEY env"
                      autoComplete="off"
                    />
                  </label>
                  <label className="field">
                    <span>Milvus / Zilliz address</span>
                    <input
                      value={backends?.claude_context?.milvus_address || ""}
                      onChange={(e) =>
                        patchBackend("claude_context", { milvus_address: e.target.value })
                      }
                      placeholder="optional"
                    />
                  </label>
                  <label className="field">
                    <span>Milvus / Zilliz token</span>
                    <input
                      type="password"
                      value={backends?.claude_context?.milvus_token || ""}
                      onChange={(e) =>
                        patchBackend("claude_context", { milvus_token: e.target.value })
                      }
                      placeholder="optional"
                      autoComplete="off"
                    />
                  </label>
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={runCcIndex}
                      disabled={!backends?.claude_context?.enabled}
                    >
                      Index
                    </button>
                  </div>
                </div>
              ) : null}

              <SectionHead
                tip="Optional post-search refine (does not discover symbols). Tightens line ranges for Semantic/Retrieve. Sidecar: node scripts/serena_sidecar.mjs (:8778). Full LSP edits: Serena MCP in Cursor."
                desc="Refine hit ranges after CRG or claude-context search."
              >
                Serena (LSP refine)
              </SectionHead>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={Boolean(ui.serenaRefine)}
                  onChange={(e) => setUi((prev) => ({ ...prev, serenaRefine: e.target.checked }))}
                />
                <span>
                  <Tip text="UI preference — also enable the sidecar below and Save indexing config.">
                    Refine Semantic / Retrieve hits via Serena
                  </Tip>
                </span>
              </label>
              <div className="settings-block">
                <StatusLine
                  label="Sidecar"
                  value={
                    serenaStatus == null
                      ? "Loading…"
                      : formatSidecarStatus(serenaStatus.ready, serenaStatus.error, {
                          startCmd: "node scripts/serena_sidecar.mjs",
                        })
                  }
                />
                <label className="toggle-field">
                  <input
                    type="checkbox"
                    checked={Boolean(backends?.serena?.enabled)}
                    onChange={(e) => patchBackend("serena", { enabled: e.target.checked })}
                  />
                  <span>
                    <Tip text="Sidecar must be running and saved in backends.json.">
                      Enable Serena refine
                    </Tip>
                  </span>
                </label>
                <label className="field">
                  <span>Sidecar URL</span>
                  <input
                    value={backends?.serena?.sidecar_url || ""}
                    onChange={(e) => patchBackend("serena", { sidecar_url: e.target.value })}
                    placeholder="http://127.0.0.1:8778"
                  />
                </label>
              </div>

              <div className="btn-row" style={{ marginTop: 8 }}>
                <button type="button" className="btn btn-secondary" onClick={persistBackends}>
                  Save indexing config
                </button>
              </div>
            </fieldset>
            </div>
            ) : null}

            {/* ── AI ──────────────────────────────────────────────── */}
            {tab === "ai" ? (
            <div
              id="settings-panel-ai"
              role="tabpanel"
              aria-labelledby="settings-tab-ai"
              className="settings-tab-panel"
            >
            <fieldset className="field-group">
              <legend>
                <Tip text="Chat completions for the Inspector / Assistant AI tabs, plus bulk Document files note generation. Provider keys stay in this browser; requests proxy through the local Python server (/api/llm/chat). Separate from Indexing sidecars.">
                  AI
                </Tip>
              </legend>

              <SectionHead
                tip="OpenAI = cloud /v1 hosts that need an API key. Local = llama.cpp and other OpenAI-compatible servers with no key (default :8080/v1). Ollama = local server at :11434. Switching provider resets Base URL and model presets; your API key is kept when switching back to OpenAI."
                desc="Used for AI chat Send and as the default Document generator unless overridden."
              >
                Chat provider
              </SectionHead>
              <div className="btn-row">
                <button
                  type="button"
                  className={`btn${form.provider === "openai" ? " btn-primary" : " btn-secondary"}`}
                  onClick={() => setProvider("openai")}
                >
                  OpenAI
                </button>
                <button
                  type="button"
                  className={`btn${form.provider === "local" ? " btn-primary" : " btn-secondary"}`}
                  onClick={() => setProvider("local")}
                >
                  Local
                </button>
                <button
                  type="button"
                  className={`btn${form.provider === "ollama" ? " btn-primary" : " btn-secondary"}`}
                  onClick={() => setProvider("ollama")}
                >
                  Ollama
                </button>
              </div>

              <label className="field">
                <span>
                  <Tip text={"Chat API root URL.\nOpenAI: https://api.openai.com/v1\nLocal (llama.cpp): http://127.0.0.1:8080/v1\nOllama: http://127.0.0.1:11434"}>
                    Base URL
                  </Tip>
                </span>
                <input
                  value={form.baseUrl}
                  onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                  placeholder={
                    form.provider === "ollama"
                      ? "http://127.0.0.1:11434"
                      : form.provider === "local"
                        ? "http://127.0.0.1:8080/v1"
                        : "https://api.openai.com/v1"
                  }
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <span>
                  <Tip text={"Extra hosts the local server may send chat / Document requests and sidecar traffic to, comma-separated.\nAlready allowed: localhost and major cloud LLM APIs (OpenAI, xAI, OpenRouter, Anthropic, Google, Groq, Together, Mistral, DeepSeek, Azure OpenAI…).\nSidecars (claude-context, Serena) only reach localhost unless listed here.\n\"*.example.com\" matches subdomains."}>
                    Allowed hosts
                  </Tip>
                </span>
                <input
                  value={
                    Array.isArray(backends?.security?.allowed_hosts)
                      ? backends.security.allowed_hosts.join(", ")
                      : backends?.security?.allowed_hosts || ""
                  }
                  onChange={(e) => patchBackend("security", { allowed_hosts: e.target.value })}
                  placeholder="192.168.1.20, llm.mycorp.dev"
                  autoComplete="off"
                />
              </label>

              <ModelPicker
                provider={form.provider}
                value={form.model}
                onChange={(model) => setForm({ ...form, model })}
              />

              <ReasoningEffortSelect
                id="chat-reasoning-effort"
                value={normalizeReasoningEffort(form.reasoningEffort)}
                labelNode={
                  <span>
                    <Tip
                        text={
                        "Thinking budget for Inspector / Assistant chat only.\n" +
                        "Document files has its own Reasoning row under Run job.\n" +
                        "Local llama.cpp / Qwen3.8: reasoning_effort + chat_template_kwargs.enable_thinking.\n" +
                        "OpenAI o-series / GPT-5: reasoning_effort.\n" +
                        "Ollama: think.\n" +
                        "Off omits the field (server default). Test LLM always sends Off."
                      }
                    >
                      Reasoning effort
                    </Tip>
                  </span>
                }
                title={
                  modelSupportsReasoningEffort(form.model)
                    ? "Dirk-Qwen3.8 and other Qwen3 / o-series models use this."
                    : "This model id is not on the known reasoning list. Off is safest for gpt-4o-mini-style instruct models."
                }
                onChange={(reasoningEffort) => {
                  const next = { ...form, reasoningEffort: normalizeReasoningEffort(reasoningEffort) };
                  setForm(next);
                  saveLlmSettings(next);
                  window.dispatchEvent(new Event("codebase-graph-llm-changed"));
                }}
              />

              <div className="settings-llm-test">
                <div className="btn-row settings-llm-test-row">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={llmTestBusy || !(form.model || "").trim()}
                    onClick={async () => {
                      setLlmTestMsg("");
                      setLlmTestIsError(false);
                      setLlmTestBusy(true);
                      const started = performance.now();
                      try {
                        if (backends) setBackends(await saveBackends(backends));
                        const result = await testLlmConnection({
                          provider: form.provider,
                          baseUrl: form.baseUrl,
                          apiKey: form.apiKey,
                          model: form.model,
                        });
                        const ms = Math.round(performance.now() - started);
                        const text = (result.content || "").trim() || "(empty response)";
                        const preview =
                          text.length > 140 ? `${text.slice(0, 140).trimEnd()}…` : text;
                        setLlmTestMsg(`OK (${ms} ms) — ${preview}`);
                        setLlmTestIsError(false);
                      } catch (err) {
                        setLlmTestMsg(err.message || String(err));
                        setLlmTestIsError(true);
                      } finally {
                        setLlmTestBusy(false);
                      }
                    }}
                  >
                    {llmTestBusy ? "Testing…" : "Test LLM"}
                  </button>
                  <span className="settings-llm-test-hint muted">
                    Sends &quot;test&quot; via <code>python server.py</code> → your Base URL
                  </span>
                </div>
                {llmTestMsg ? (
                  <p
                    className={`settings-action-msg${llmTestIsError ? " is-error" : " is-ok"}`}
                    role={llmTestIsError ? "alert" : "status"}
                  >
                    {llmTestMsg}
                  </p>
                ) : null}
              </div>

              {form.provider === "openai" && (
                <label className="field">
                  <span>
                    <Tip text={"Kept only in this browser (localStorage).\nThe local Python server sends it to your Base URL when you chat.\nIt is never uploaded to a codebase-graph cloud.\nNot required for Local or Ollama."}>
                      API key
                    </Tip>
                  </span>
                  <input
                    type="password"
                    value={form.apiKey}
                    onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
                    placeholder="sk-…"
                    autoComplete="off"
                  />
                </label>
              )}

              <SectionHead
                tip="Walks the scanned tree and writes path notes (source: llm-document). Uses the chat provider unless Generator model is set. Progress shows in the notification bell. Quality gate can skip FAIL drafts."
                desc="Bulk LLM documentation into Notes — not the same as CRG Build."
              >
                Document files
              </SectionHead>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={docUsesChatModel}
                  onChange={(e) => {
                    if (e.target.checked) {
                      patchBackend("document", { generator_model: "" });
                    } else {
                      patchBackend("document", { generator_model: chatModel });
                    }
                  }}
                />
                <span>
                  <Tip
                    text={
                      docUsesChatModel
                        ? `Document files uses the chat model (${chatModel || "set Model above"}). Uncheck to pick a separate generator.`
                        : "Check to clear the override and use the Chat provider model above."
                    }
                  >
                    Use chat model
                    {docUsesChatModel && chatModel ? (
                      <span className="settings-synced-model"> ({chatModel})</span>
                    ) : null}
                  </Tip>
                </span>
              </label>
              {!docUsesChatModel ? (
                <ModelPicker
                  provider={form.provider}
                  value={backends?.document?.generator_model || ""}
                  onChange={(model) => patchBackend("document", { generator_model: model })}
                  label="Generator model"
                  id="doc-generator-model"
                />
              ) : null}
              <SectionHead
                tip={
                  "Optional second LLM pass that scores the draft (PASS/FAIL).\nFAIL means the note is not written.\nAny judge model works — not locked to Granite.\nRequires a gate model and guidelines dir (or GRANITE_GUIDELINES_DIR)."
                }
                desc="Skip low-quality document writes."
              >
                Quality gate
              </SectionHead>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={Boolean(backends?.document?.guardian_enabled)}
                  onChange={(e) => patchBackend("document", { guardian_enabled: e.target.checked })}
                />
                <span>
                  <Tip text="Requires a gate model and guidelines dir (or GRANITE_GUIDELINES_DIR).">
                    Enable quality gate (skip write on FAIL)
                  </Tip>
                </span>
              </label>
              <ModelPicker
                provider={form.provider === "ollama" ? "ollama" : form.provider === "local" ? "local" : "openai"}
                value={backends?.document?.guardian_model || ""}
                onChange={(model) => patchBackend("document", { guardian_model: model })}
                label="Gate model"
                id="doc-gate-model"
              />
              <label className="field">
                <span>
                  <Tip text={"Folder of rubric/guideline files for the quality gate.\nNot shipped in this repo.\nExample: C:\\Users\\…\\granite-doc-stack\\guidelines\nOr set env GRANITE_GUIDELINES_DIR."}>
                    Guidelines dir
                  </Tip>
                </span>
                <input
                  value={backends?.document?.guidelines_dir || ""}
                  onChange={(e) => patchBackend("document", { guidelines_dir: e.target.value })}
                  placeholder="C:\\Users\\…\\granite-doc-stack\\guidelines"
                />
              </label>
              <div className="btn-row settings-save-row">
                <button type="button" className="btn btn-secondary" onClick={persistBackends}>
                  Save AI config
                </button>
              </div>

              <div className="settings-doc-action">
                <p className="settings-subhead">Run job</p>
                <div className="settings-doc-plan">
                  <div className="settings-doc-plan-row">
                    <span className="settings-doc-plan-label">Scope</span>
                    <select
                      className="cg-select"
                      value={docTarget}
                      onChange={(e) => setDocTarget(e.target.value)}
                      aria-label="Document scope"
                    >
                      <option value="workspace">Full workspace — entire scanned tree</option>
                      <option value="directory">Directory — one folder prefix</option>
                    </select>
                  </div>
                  {docTarget === "directory" ? (
                    <label className="field settings-doc-plan-row">
                      <span className="settings-doc-plan-label">
                        <Tip text="Relative path under the scanned repo (e.g. src/components). Seeded from graph focus when Settings opens.">
                          Folder path
                        </Tip>
                      </span>
                      <input
                        className="cg-input"
                        value={docDirectory}
                        onChange={(e) => setDocDirectory(e.target.value)}
                        placeholder={focusPath || "src/components"}
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </label>
                  ) : null}
                  <div className="settings-doc-plan-row">
                    <span className="settings-doc-plan-label">Action</span>
                    <select
                      className="cg-select"
                      value={docMode}
                      onChange={(e) => setDocMode(e.target.value)}
                      aria-label="Document action"
                    >
                      <option value="missing">Document · missing only</option>
                      <option value="all">Document · all unlocked</option>
                      <option value="update">Update · existing notes</option>
                    </select>
                  </div>
                  {docReasoningSupported ? (
                    <div className="settings-doc-plan-row">
                      <span className="settings-doc-plan-label">
                        <Tip text="Thinking budget for this document job only — not the Inspector / Assistant chat setting. Off omits the field. Quality gate never gets it.">
                          Reasoning
                        </Tip>
                      </span>
                      <select
                        id="doc-reasoning-effort"
                        className="cg-select"
                        value={docReasoningEffort}
                        aria-label="Document reasoning effort"
                        onChange={(e) =>
                          patchBackend("document", {
                            reasoning_effort: normalizeReasoningEffort(e.target.value),
                          })
                        }
                      >
                        <option value="off">Off</option>
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                      </select>
                    </div>
                  ) : (
                    <p className="muted settings-doc-footnote">
                      Document job omits reasoning effort — generator is not a known thinking model
                      (Qwen3 / o-series / GPT-OSS).
                    </p>
                  )}
                  <div className="settings-doc-plan-summary">
                    <p className="settings-doc-plan-title">{docActionMeta.title}</p>
                    <p>{docActionMeta.summary}</p>
                    <p className="settings-doc-plan-skips">{docActionMeta.skips}</p>
                    <p className="settings-doc-plan-meta">
                      Scope: <strong>{docScopeLabel}</strong>
                      {" · "}
                      Model:{" "}
                      <strong>{docUsesChatModel ? chatModel || "set Model above" : docGenOverride}</strong>
                      {" · "}
                      Reasoning:{" "}
                      <strong>{docReasoningSupported ? docReasoningEffort : "omitted"}</strong>
                      {" · "}
                      Notes saved <strong>locked</strong> (read-only until Unlock in Notes)
                    </p>
                  </div>
                </div>
                <div className="btn-row settings-doc-action-row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={
                      docBusy || (docTarget === "directory" && !docDirectory.trim())
                    }
                    onClick={async () => {
                      setDocLocalMsg("");
                      saveLlmSettings(form);
                      window.dispatchEvent(new Event("codebase-graph-llm-changed"));
                      await persistBackends();
                      const directory =
                        docTarget === "directory" ? docDirectory.trim().replace(/\\/g, "/") : null;
                      try {
                        await runDocument?.({ mode: docMode, directory });
                        setDocLocalMsg(
                          docMode === "update"
                            ? "Update job started — watch the notification bell"
                            : "Document job started — watch the notification bell"
                        );
                      } catch (err) {
                        setDocLocalMsg(err.message || String(err));
                      }
                    }}
                  >
                    {docBusy ? docActionMeta.busy : docActionMeta.button}
                  </button>
                </div>
                {docStatusMsg ? (
                  <p
                    className={`settings-action-msg${
                      docStatusIsError ? " is-error" : docStatusIsOk ? " is-ok" : ""
                    }`}
                    role={docStatusIsError ? "alert" : "status"}
                  >
                    {docStatusMsg}
                  </p>
                ) : null}
                <p className="settings-doc-footnote muted">
                  Requires <code>python server.py</code> on :8765 (proxied from Vite in dev). Quality
                  gate guidelines dir applies only when the gate is enabled above.
                </p>
              </div>
            </fieldset>
            </div>
            ) : null}

            {/* ── Knowledge ───────────────────────────────────────── */}
            {tab === "knowledge" ? (
            <div
              id="settings-panel-knowledge"
              role="tabpanel"
              aria-labelledby="settings-tab-knowledge"
              className="settings-tab-panel"
            >
            <fieldset className="field-group">
              <legend>
                <Tip text="Import external conversations into AI threads and capture FS+CRG snapshots for compare-only diffs. Independent of the scanned repo's git branch — chats live in that repo's workspaces/<slug>/notes.db.">
                  Knowledge
                </Tip>
              </legend>

              <SectionHead
                tip="Cursor: prefer state.vscdb bubbles (thinking + tools) for the scanned graph root; fall back to agent-transcripts JSONL. LangSmith: pull project runs for browse/Trace. Re-import refreshes Cursor by id and drops threads from other repos; LangSmith skips duplicates. Validate checks key + project."
                desc="Bring Cursor / LangSmith history for this graph repo into the AI tab."
              >
                Chat import
              </SectionHead>
              <label className="field">
                <span>
                  <Tip text="LangSmith API key (lsv2_…). Used for Import, Validate, and optional chat tracing. Stored in backends.json (gitignored).">
                    LangSmith API key
                  </Tip>
                </span>
                <input
                  type="password"
                  value={backends?.langsmith?.api_key || ""}
                  onChange={(e) => patchBackend("langsmith", { api_key: e.target.value })}
                  placeholder="lsv2_…"
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <span>
                  <Tip text="Exact LangSmith project/session name (must match your workspace list). Used for import, validate, and tracing.">
                    LangSmith project
                  </Tip>
                </span>
                <input
                  value={backends?.langsmith?.project || ""}
                  onChange={(e) => patchBackend("langsmith", { project: e.target.value })}
                  placeholder="project name"
                />
              </label>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={Boolean(backends?.langsmith?.tracing)}
                  onChange={(e) => patchBackend("langsmith", { tracing: e.target.checked })}
                />
                <span>
                  <Tip text="Each AI Send creates a LangSmith run around /api/llm/chat and stores the run id on the thread (Trace + History). If credentials fail, the chat reply still saves.\nPush tracing for in-app sends — not Cursor→LangSmith export.">
                    Trace in-app chat to LangSmith
                  </Tip>
                </span>
              </label>
              <div className="btn-row">
                <button type="button" className="btn btn-secondary" onClick={persistBackends}>
                  Save config
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={async () => {
                    await persistBackends();
                    setSideActionMsg("Validating LangSmith…");
                    try {
                      const res = await validateLangsmith({});
                      setSideActionMsg(
                        res.ok
                          ? `LangSmith OK · project ${res.project}${
                              res.sample_name ? ` · sample “${res.sample_name}”` : ""
                            }`
                          : res.error || "Validate failed"
                      );
                    } catch (err) {
                      setSideActionMsg(err.message || String(err));
                    }
                  }}
                >
                  Validate
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={async () => {
                    await persistBackends();
                    setSideActionMsg("Importing Cursor transcripts…");
                    try {
                      const res = await importChats({ source: "cursor", path: "", limit: 20 });
                      // Import already wrote SQLite — do not PUT app-only chats (that wiped imports).
                      if (onRefreshChats) await onRefreshChats();
                      else if (res.chats) (onApplyServerChats || onChatsChange)?.(res.chats);
                      setSideActionMsg(
                        res.ok
                          ? `Imported ${res.imported} Cursor threads` +
                              (res.updated ? ` · refreshed ${res.updated}` : "") +
                              (res.skipped ? ` · skipped ${res.skipped}` : "") +
                              (res.cursorProject ? ` · ${res.cursorProject}` : "")
                          : res.error || "Import failed"
                      );
                    } catch (err) {
                      setSideActionMsg(err.message || String(err));
                    }
                  }}
                >
                  Import Cursor
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={async () => {
                    await persistBackends();
                    setSideActionMsg("Importing LangSmith…");
                    try {
                      const res = await importChats({ source: "langsmith", path: "", limit: 20 });
                      if (onRefreshChats) await onRefreshChats();
                      else if (res.chats) (onApplyServerChats || onChatsChange)?.(res.chats);
                      setSideActionMsg(
                        res.ok
                          ? `Imported ${res.imported} LangSmith threads` +
                              (res.skipped ? ` · skipped ${res.skipped} dupes` : "")
                          : res.error || "Import failed"
                      );
                    } catch (err) {
                      setSideActionMsg(err.message || String(err));
                    }
                  }}
                >
                  Import LangSmith
                </button>
              </div>

              <SectionHead
                tip="On each app load: git fetch, sync GitHub PRs + issues, import Cursor threads, then diff against the previous launch. Changes become a report note (Inspector → GitHub → Reports). The first run only records a baseline. Runs at most once per interval so page reloads don't re-sync."
                desc="Pull the latest threads, PRs, and issues when the app starts and write a cumulative-update report."
              >
                Startup sync &amp; reports
              </SectionHead>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={backends?.digest?.startup_sync !== false}
                  onChange={(e) => patchBackend("digest", { startup_sync: e.target.checked })}
                />
                <span>Sync on app start</span>
              </label>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={backends?.digest?.llm_summary !== false}
                  onChange={(e) => patchBackend("digest", { llm_summary: e.target.checked })}
                />
                <span>
                  <Tip text="Uses the AI tab's chat provider + model to prepend a short summary to each report. Skipped when no model is configured.">
                    Summarize reports with the chat model
                  </Tip>
                </span>
              </label>
              <label className="field">
                <span>
                  <Tip text="Minimum minutes between startup syncs (reloads inside this window are skipped).">
                    Min interval (minutes)
                  </Tip>
                </span>
                <input
                  type="number"
                  min={0}
                  value={backends?.digest?.min_interval_min ?? 10}
                  onChange={(e) => patchBackend("digest", { min_interval_min: Number(e.target.value) || 0 })}
                />
              </label>
              <label className="field">
                <span>
                  <Tip text="Optional. When a report has changes, POST the change set as JSON here — e.g. a Cursor Automation webhook so GrokBot writes a cloud report. Leave blank to keep reports local.">
                    Report webhook URL
                  </Tip>
                </span>
                <input
                  value={backends?.digest?.webhook_url || ""}
                  onChange={(e) => patchBackend("digest", { webhook_url: e.target.value })}
                  placeholder="https://…"
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <span>
                  <Tip text="Sent as Authorization: Bearer <token>. Stored in backends.json (gitignored).">
                    Webhook token
                  </Tip>
                </span>
                <input
                  type="password"
                  value={backends?.digest?.webhook_token || ""}
                  onChange={(e) => patchBackend("digest", { webhook_token: e.target.value })}
                  autoComplete="off"
                />
              </label>
              <div className="btn-row">
                <button type="button" className="btn btn-secondary" onClick={persistBackends}>
                  Save config
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={async () => {
                    await persistBackends();
                    setSideActionMsg("Running startup sync…");
                    try {
                      const res = await runStartupDigest({ force: true });
                      if (res.notes) onNotesChange?.(res.notes);
                      if (onRefreshChats) await onRefreshChats();
                      const c = res.counts || {};
                      setSideActionMsg(
                        res.baseline
                          ? "Baseline recorded"
                          : res.reportKey
                            ? `Report saved · ${c.commits || 0} commits · ${c.github || 0} PR/issue · ${c.chats || 0} threads` +
                              (res.webhook ? (res.webhook.ok ? " · webhook ok" : ` · webhook failed: ${res.webhook.error || res.webhook.status}`) : "")
                            : res.skipped
                              ? `Skipped (${res.skipped})`
                              : "No changes since last run"
                      );
                    } catch (err) {
                      setSideActionMsg(err.message || String(err));
                    }
                  }}
                >
                  Run now
                </button>
              </div>

              <SectionHead
                tip="Compare-only snapshots of data.json (+ optional .code-review-graph). Compare shows path add/remove/change and CRG count delta. Does not restore live indexes."
                desc="Point-in-time FS + CRG snapshots for diffing."
              >
                Snapshots (FS + CRG)
              </SectionHead>
              <div className="btn-row">
                <input
                  className="cg-input"
                  value={snapName}
                  onChange={(e) => setSnapName(e.target.value)}
                  placeholder="Snapshot name"
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={async () => {
                    setSideActionMsg("Creating snapshot…");
                    try {
                      const res = await createSnapshot(snapName || "Snapshot");
                      setSnapshots(await fetchSnapshots());
                      setSideActionMsg(res.ok ? `Saved ${res.snapshot?.id}` : res.error || "Failed");
                    } catch (err) {
                      setSideActionMsg(err.message || String(err));
                    }
                  }}
                >
                  Capture
                </button>
              </div>
              <div className="btn-row" style={{ marginTop: 8 }}>
                <select
                  className="cg-select"
                  value={snapA}
                  onChange={(e) => setSnapA(e.target.value)}
                  aria-label="Snapshot A"
                >
                  <option value="">A…</option>
                  {snapshots.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name || s.id}
                    </option>
                  ))}
                </select>
                <select
                  className="cg-select"
                  value={snapB}
                  onChange={(e) => setSnapB(e.target.value)}
                  aria-label="Snapshot B"
                >
                  <option value="">B…</option>
                  {snapshots.map((s) => (
                    <option key={`b-${s.id}`} value={s.id}>
                      {s.name || s.id}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!snapA || !snapB}
                  onClick={async () => {
                    try {
                      setSnapCompare(await compareSnapshots(snapA, snapB));
                    } catch (err) {
                      setSideActionMsg(err.message || String(err));
                    }
                  }}
                >
                  Compare
                </button>
              </div>
              {snapCompare?.ok ? (
                <p className="settings-action-msg">
                  +{snapCompare.fs?.added_count || 0} −{snapCompare.fs?.removed_count || 0} ~{" "}
                  {snapCompare.fs?.changed_count || 0} files · CRG{" "}
                  {snapCompare.crg?.a?.node_count ?? "?"} → {snapCompare.crg?.b?.node_count ?? "?"}{" "}
                  nodes
                </p>
              ) : null}
              {snapshots.length ? (
                <ul className="settings-action-list">
                  {snapshots.slice(0, 8).map((s) => (
                    <li key={s.id}>
                      <strong>{s.name || s.id}</strong> — {s.created_at || ""} ·{" "}
                      {s.filesystem?.nodes ?? "?"} nodes
                    </li>
                  ))}
                </ul>
              ) : null}
            </fieldset>
            </div>
            ) : null}
            {sideActionMsg ? (
              <p className="settings-action-msg" role="status">
                {sideActionMsg}
              </p>
            ) : null}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Save settings
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
