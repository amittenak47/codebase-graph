import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  compareSnapshots,
  createSnapshot,
  fetchBackends,
  fetchClaudeContextStatus,
  fetchNotes,
  fetchSerenaStatus,
  fetchSnapshots,
  importChats,
  indexClaudeContext,
  saveBackends,
  syncGithub,
} from "../api";
import { loadLlmSettings, providerPresets, saveLlmSettings } from "../llmSettings";
import { loadUiSettings, saveUiSettings } from "../uiSettings";
import ModelPicker from "./ModelPicker";

function StatusLine({ label, value, metrics = false }) {
  return (
    <div className="settings-status">
      <span className="settings-status-label">{label}</span>
      <span className={`settings-status-value${metrics ? " is-metrics" : ""}`}>{value}</span>
    </div>
  );
}

/** Compact label + hover tooltip (replaces long inline field-hints). */
function Tip({ text, children }) {
  return (
    <span className="settings-tip">
      {children}
      <button
        type="button"
        className="settings-tip-mark"
        title={text}
        aria-label={text}
        tabIndex={-1}
      >
        ?
      </button>
    </span>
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
}) {
  const [form, setForm] = useState(() => loadLlmSettings());
  const [ui, setUi] = useState(() => loadUiSettings());
  const [backends, setBackends] = useState(null);
  const [ccStatus, setCcStatus] = useState(null);
  const [serenaStatus, setSerenaStatus] = useState(null);
  const [sideActionMsg, setSideActionMsg] = useState("");
  const [docMode, setDocMode] = useState("missing");
  const [snapshots, setSnapshots] = useState([]);
  const [snapName, setSnapName] = useState("");
  const [snapA, setSnapA] = useState("");
  const [snapB, setSnapB] = useState("");
  const [snapCompare, setSnapCompare] = useState(null);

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

  useEffect(() => {
    if (!open) return;
    setForm(loadLlmSettings());
    setUi(loadUiSettings());
    setSideActionMsg("");
    setSnapCompare(null);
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
          <div className="modal-body">
            {/* ── Workspace ───────────────────────────────────────── */}
            <fieldset className="field-group">
              <legend>Workspace</legend>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={ui.switchToWorkspaceOnOpen}
                  onChange={(e) =>
                    setUi((prev) => ({ ...prev, switchToWorkspaceOnOpen: e.target.checked }))
                  }
                />
                <span>
                  <Tip text="Off keeps you on Graph; files still open in Workspace. Graph double-click always docks without leaving Graph.">
                    Switch to Workspace when opening a file
                  </Tip>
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
                  <Tip text="When a file is selected on the graph, draw CRG import edges as an overlay.">
                    Show import edges on file graph
                  </Tip>
                </span>
              </label>
            </fieldset>

            {/* ── Indexing ────────────────────────────────────────── */}
            <fieldset className="field-group">
              <legend>Indexing</legend>

              <div className="settings-subhead">
                <Tip text="Indexes calls, imports, and symbols for Impact / Relations / Trace / Overview. CodeGraph is a future alternate (not dual-run). Details in docs/USAGE.md.">
                  Structural
                </Tip>
              </div>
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

              <div className="settings-subhead">
                <Tip text="Used by Command Palette → Semantic and AI Retrieve. CRG needs no sidecar; Embed enables vectors (else FTS). claude-context needs node scripts/claude_context_sidecar.mjs on :8777 plus embedding + vector DB credentials.">
                  Semantic search
                </Tip>
              </div>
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
                    <span>Enable claude-context</span>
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

              <div className="settings-subhead">
                <Tip text="Optional refinement layer — does not discover symbols. Tightens line ranges after CRG or claude-context search. Sidecar: node scripts/serena_sidecar.mjs (:8778). For real LSP edits, run Serena as MCP in Cursor.">
                  Serena (LSP refine)
                </Tip>
              </div>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={Boolean(ui.serenaRefine)}
                  onChange={(e) => setUi((prev) => ({ ...prev, serenaRefine: e.target.checked }))}
                />
                <span>Refine Semantic / Retrieve hits via Serena</span>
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
                  <span>Enable Serena refine</span>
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

            {/* ── AI ──────────────────────────────────────────────── */}
            <fieldset className="field-group">
              <legend>AI</legend>
              <div className="settings-subhead">
                <Tip text="Separate from CRG / claude-context / Serena. Keys stay in this browser; requests proxy through the local Python server.">
                  Chat provider
                </Tip>
              </div>
              <div className="btn-row">
                <button
                  type="button"
                  className={`btn${form.provider === "openai" ? " btn-primary" : " btn-secondary"}`}
                  onClick={() => setProvider("openai")}
                >
                  OpenAI-compatible
                </button>
                <button
                  type="button"
                  className={`btn${form.provider === "ollama" ? " btn-primary" : " btn-secondary"}`}
                  onClick={() => setProvider("ollama")}
                >
                  Ollama (local)
                </button>
              </div>

              <label className="field">
                <span>Base URL</span>
                <input
                  value={form.baseUrl}
                  onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                  placeholder={
                    form.provider === "ollama" ? "http://127.0.0.1:11434" : "https://api.openai.com/v1"
                  }
                  autoComplete="off"
                />
              </label>

              <ModelPicker
                provider={form.provider}
                value={form.model}
                onChange={(model) => setForm({ ...form, model })}
              />

              {form.provider !== "ollama" && (
                <label className="field">
                  <span>API key</span>
                  <input
                    type="password"
                    value={form.apiKey}
                    onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
                    placeholder="sk-…"
                    autoComplete="off"
                  />
                </label>
              )}

              <div className="settings-subhead">
                <Tip text="Bulk-writes path notes via the chat provider (e.g. local Ollama). Optional quality gate can skip writes that FAIL a rubric check. Rubrics load from GRANITE_GUIDELINES_DIR or the guidelines dir below — not shipped in this repo.">
                  Document files
                </Tip>
              </div>
              <ModelPicker
                provider={form.provider}
                value={backends?.document?.generator_model || ""}
                onChange={(model) => patchBackend("document", { generator_model: model })}
                label="Generator model"
                id="doc-generator-model"
              />
              <div className="btn-row" style={{ marginTop: -4 }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => patchBackend("document", { generator_model: "" })}
                  title="Clear override and use the chat model above"
                >
                  Use chat model
                </button>
              </div>
              <label className="field">
                <span>
                  <Tip text="Any judge model that returns PASS/FAIL (Guardian, custom rubric LLM, etc.). Not hard-coded to Granite.">
                    Quality gate
                  </Tip>
                </span>
              </label>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={Boolean(backends?.document?.guardian_enabled)}
                  onChange={(e) => patchBackend("document", { guardian_enabled: e.target.checked })}
                />
                <span>Enable quality gate (skip write on FAIL)</span>
              </label>
              <ModelPicker
                provider={form.provider === "ollama" ? "ollama" : "openai"}
                value={backends?.document?.guardian_model || ""}
                onChange={(model) => patchBackend("document", { guardian_model: model })}
                label="Gate model"
                id="doc-gate-model"
              />
              <label className="field">
                <span>
                  <Tip text="External folder of rubric / guideline files. Example: …/granite-doc-stack/guidelines">
                    Guidelines dir
                  </Tip>
                </span>
                <input
                  value={backends?.document?.guidelines_dir || ""}
                  onChange={(e) => patchBackend("document", { guidelines_dir: e.target.value })}
                  placeholder="C:\\Users\\…\\granite-doc-stack\\guidelines"
                />
              </label>
              <div className="btn-row">
                <select value={docMode} onChange={(e) => setDocMode(e.target.value)} aria-label="Scope">
                  <option value="missing">Missing notes only</option>
                  <option value="all">All files</option>
                </select>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={docBusy}
                  onClick={async () => {
                    await persistBackends();
                    try {
                      await runDocument?.({ mode: docMode });
                      setSideActionMsg("Document job started — watch the notification bell");
                    } catch (err) {
                      setSideActionMsg(err.message || String(err));
                    }
                  }}
                >
                  {docBusy ? "Documenting…" : "Document files…"}
                </button>
                <button type="button" className="btn btn-secondary" onClick={persistBackends}>
                  Save AI config
                </button>
              </div>
              {docMsg ? <p className="settings-action-msg">{docMsg}</p> : null}
            </fieldset>

            {/* ── GitHub ──────────────────────────────────────────── */}
            <fieldset className="field-group">
              <legend>GitHub</legend>
              <p className="field-hint" style={{ marginTop: 0 }}>
                Imports into notes as <code>gh:pr:N</code> / <code>gh:issue:N</code>. Requires{" "}
                <code>gh</code> CLI. View in Inspector → GitHub.
              </p>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={async () => {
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
                    }
                  }}
                >
                  Sync PRs &amp; issues
                </button>
              </div>
            </fieldset>

            {/* ── Knowledge ───────────────────────────────────────── */}
            <fieldset className="field-group">
              <legend>Knowledge</legend>

              <div className="settings-subhead">
                <Tip text="Imports into repo-root threads (path: empty) with optional trace. Open AI tab with no file selected to browse. LangSmith key here is for pull-import, not Cursor→smith push.">
                  Chat import
                </Tip>
              </div>
              <label className="field">
                <span>LangSmith API key</span>
                <input
                  type="password"
                  value={backends?.langsmith?.api_key || ""}
                  onChange={(e) => patchBackend("langsmith", { api_key: e.target.value })}
                  placeholder="lsv2_…"
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <span>LangSmith project</span>
                <input
                  value={backends?.langsmith?.project || ""}
                  onChange={(e) => patchBackend("langsmith", { project: e.target.value })}
                  placeholder="project name"
                />
              </label>
              <div className="btn-row">
                <button type="button" className="btn btn-secondary" onClick={persistBackends}>
                  Save config
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={async () => {
                    await persistBackends();
                    setSideActionMsg("Importing Cursor transcripts…");
                    try {
                      const res = await importChats({ source: "cursor", path: "", limit: 20 });
                      setSideActionMsg(
                        res.ok
                          ? `Imported ${res.imported} Cursor threads`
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
                      setSideActionMsg(
                        res.ok
                          ? `Imported ${res.imported} LangSmith threads`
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

              <div className="settings-subhead">
                <Tip text="Compare-only for now — copies data.json and optional .code-review-graph. Does not restore live indexes.">
                  Snapshots (FS + CRG)
                </Tip>
              </div>
              <div className="btn-row">
                <input
                  value={snapName}
                  onChange={(e) => setSnapName(e.target.value)}
                  placeholder="Snapshot name"
                  style={{ flex: 1, minWidth: 120 }}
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
                <select value={snapA} onChange={(e) => setSnapA(e.target.value)} aria-label="Snapshot A">
                  <option value="">A…</option>
                  {snapshots.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name || s.id}
                    </option>
                  ))}
                </select>
                <select value={snapB} onChange={(e) => setSnapB(e.target.value)} aria-label="Snapshot B">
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
