import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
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
  validateLangsmith,
} from "../api";
import { loadLlmSettings, providerPresets, saveLlmSettings } from "../llmSettings";
import { loadUiSettings, saveUiSettings } from "../uiSettings";
import ModelPicker from "./ModelPicker";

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
 * Label + ? popover. Always portaled to document.body with fixed coords
 * clamped inside the viewport (never clipped by the Settings modal).
 */
function Tip({ text, children }) {
  const tipId = useId();
  const markRef = useRef(null);
  const popRef = useRef(null);
  const closeTimer = useRef(null);
  const stickyRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0, width: 320 });

  function clearClose() {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }

  function closeTip() {
    clearClose();
    stickyRef.current = false;
    setOpen(false);
  }

  function scheduleClose() {
    if (stickyRef.current) return;
    clearClose();
    closeTimer.current = setTimeout(() => {
      if (!stickyRef.current) setOpen(false);
    }, 180);
  }

  function openTip({ sticky = false } = {}) {
    clearClose();
    if (sticky) stickyRef.current = true;
    setOpen(true);
  }

  useLayoutEffect(() => {
    if (!open || !markRef.current) return;

    const place = () => {
      const mark = markRef.current?.getBoundingClientRect();
      const pop = popRef.current;
      if (!mark) return;
      const pad = 12;
      const width = Math.min(360, window.innerWidth - pad * 2);
      // Measure after width applied via state; use estimated height first pass.
      const height = Math.max(pop?.offsetHeight || 0, 72);
      let left = mark.left + mark.width / 2 - width / 2;
      left = Math.max(pad, Math.min(left, window.innerWidth - width - pad));

      const belowTop = mark.bottom + 10;
      const aboveTop = mark.top - 10 - height;
      let top;
      if (belowTop + height <= window.innerHeight - pad) {
        top = belowTop;
      } else if (aboveTop >= pad) {
        top = aboveTop;
      } else {
        top = Math.max(pad, Math.min(belowTop, window.innerHeight - height - pad));
      }
      setCoords({ top, left, width });
    };

    place();
    const raf = requestAnimationFrame(place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, text]);

  useEffect(() => () => clearClose(), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") closeTip();
    };
    const onPtr = (e) => {
      const t = e.target;
      if (markRef.current?.contains(t) || popRef.current?.contains(t)) return;
      closeTip();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPtr, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPtr, true);
    };
  }, [open]);

  const lines = String(text || "")
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  return (
    <span className="settings-tip">
      {children}
      <span className="settings-tip-wrap">
        <button
          ref={markRef}
          type="button"
          className="settings-tip-mark"
          aria-label="More info"
          aria-describedby={open ? tipId : undefined}
          aria-expanded={open}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onMouseEnter={() => openTip()}
          onMouseLeave={scheduleClose}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (stickyRef.current && open) closeTip();
            else openTip({ sticky: true });
          }}
        >
          ?
        </button>
        {open
          ? createPortal(
              <div
                ref={popRef}
                id={tipId}
                role="tooltip"
                className="settings-tip-pop"
                style={{
                  top: coords.top,
                  left: coords.left,
                  width: coords.width,
                }}
                onMouseEnter={() => {
                  clearClose();
                  setOpen(true);
                }}
                onMouseLeave={scheduleClose}
              >
                {lines.map((line, i) => (
                  <p key={i} className="settings-tip-text">
                    {line}
                  </p>
                ))}
              </div>,
              document.body
            )
          : null}
      </span>
    </span>
  );
}

function SectionHead({ tip, children, desc }) {
  return (
    <>
      <div className="settings-subhead">
        {tip ? <Tip text={tip}>{children}</Tip> : children}
      </div>
      {desc ? <p className="settings-subhead-desc">{desc}</p> : null}
    </>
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
  const [tab, setTab] = useState("workspace");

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
            <fieldset className="field-group">
              <legend>Workspace</legend>
              <p className="settings-box-lede">
                UI behavior only — how files open and whether CRG edges draw on the graph. Does not
                build indexes or call LLMs.
              </p>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={ui.switchToWorkspaceOnOpen}
                  onChange={(e) =>
                    setUi((prev) => ({ ...prev, switchToWorkspaceOnOpen: e.target.checked }))
                  }
                />
                <span>
                  <Tip text="On: open a file and jump to the Files workspace. Off: stay on Graph (file still opens in panes/Inspector). Graph double-click always docks without leaving Graph.">
                    Switch to Workspace when opening a file
                  </Tip>
                  <span className="settings-option-hint">
                    Controls the Graph ↔ Files stage toggle when a file is selected.
                  </span>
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
                  <Tip text="Draw CRG import/dependency edges on the file graph when a node is selected. Needs Indexing → CRG Build. Turn off on huge graphs if it feels noisy.">
                    Show import edges on file graph
                  </Tip>
                  <span className="settings-option-hint">
                    Needs a ready CRG index (see Indexing).
                  </span>
                </span>
              </label>
            </fieldset>

            <fieldset className="field-group">
              <legend>GitHub</legend>
              <p className="settings-box-lede">
                Pull PRs and issues into Notes via the <code>gh</code> CLI (must be installed and
                authenticated). Does not replace git branch workflows — branch names appear as
                badges only.
              </p>
              <p className="field-hint" style={{ marginTop: 0 }}>
                Each import becomes a note keyed <code>gh:pr:N</code> / <code>gh:issue:N</code> with
                comment threads and file patches. Open Inspector → <strong>GitHub</strong> to read
                them.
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
              <legend>Indexing</legend>
              <p className="settings-box-lede">
                Structural + semantic search for Impact, Relations, Trace, Overview, Palette
                Semantic, and AI Retrieve. Sidecars are optional; CRG runs locally via{" "}
                <code>.venv</code>.
              </p>

              <SectionHead
                tip="CRG indexes calls, imports, and symbols for Impact, Relations, Trace, and Overview. CodeGraph is a planned alternate — do not run both. See docs/USAGE.md."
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
                <ul className="settings-action-list">
                  <li>
                    <strong>Build</strong> — full structural index (slow on huge repos)
                  </li>
                  <li>
                    <strong>Update</strong> — incremental re-index after changes
                  </li>
                  <li>
                    <strong>Embed</strong> — local vectors for Palette → Semantic (else FTS only)
                  </li>
                </ul>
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
                      Enable claude-context
                      <span className="settings-option-hint">
                        Writes to backends.json; app talks HTTP to the sidecar (not the chat LLM).
                      </span>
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
                  Refine Semantic / Retrieve hits via Serena
                  <span className="settings-option-hint">
                    UI preference — also enable the sidecar below and Save indexing config.
                  </span>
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
              <legend>AI</legend>
              <p className="settings-box-lede">
                Chat completions for the Inspector / Assistant AI tabs, plus bulk “Document files”
                note generation. Provider keys stay in this browser; requests proxy through the local
                Python server (<code>/api/llm/chat</code>). Separate from Indexing sidecars.
              </p>

              <SectionHead
                tip="OpenAI-compatible = any /v1/chat/completions host. Ollama = local at :11434. Switching provider resets Base URL and model presets; your API key is kept."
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
                <span>
                  <Tip text={"Chat API root URL.\nOpenAI: https://api.openai.com/v1\nOllama: http://127.0.0.1:11434 (server adds /api/chat or /v1 as needed)."}>
                    Base URL
                  </Tip>
                </span>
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
                  <span>
                    <Tip text={"Kept only in this browser (localStorage).\nThe local Python server sends it to your Base URL when you chat.\nIt is never uploaded to a codebase-graph cloud."}>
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
              <SectionHead
                tip={"Optional second LLM pass that scores the draft (PASS/FAIL).\nFAIL means the note is not written.\nAny judge model works — not locked to Granite."}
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
                  Enable quality gate (skip write on FAIL)
                  <span className="settings-option-hint">
                    Requires a gate model and guidelines dir (or GRANITE_GUIDELINES_DIR).
                  </span>
                </span>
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
              <div className="btn-row">
                <select
                  className="cg-select"
                  value={docMode}
                  onChange={(e) => setDocMode(e.target.value)}
                  aria-label="Scope"
                >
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
              <legend>Knowledge</legend>
              <p className="settings-box-lede">
                Import external conversations into AI threads and capture FS+CRG snapshots for
                compare-only diffs. Independent of the scanned repo’s git branch — chats live in
                this tool’s <code>chats.json</code>.
              </p>

              <SectionHead
                tip="Cursor: import only ~/.cursor/projects/<slug> agent-transcripts for the scanned graph root. LangSmith: pull project runs for browse/Trace. Re-import refreshes Cursor by id and drops threads from other repos; LangSmith skips duplicates. Validate checks key + project."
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
                  <Tip text="Each AI Send creates a LangSmith run around /api/llm/chat and stores the run id on the thread (Trace + History). If credentials fail, the chat reply still saves.">
                    Trace in-app chat to LangSmith
                  </Tip>
                  <span className="settings-option-hint">
                    Push tracing for in-app sends — not Cursor→LangSmith export.
                  </span>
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
                      if (res.chats) onChatsChange?.(res.chats);
                      setSideActionMsg(
                        res.ok
                          ? `Imported ${res.imported} Cursor threads` +
                              (res.updated ? ` · refreshed ${res.updated}` : "") +
                              (res.removed ? ` · removed ${res.removed} other-repo` : "") +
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
                      if (res.chats) onChatsChange?.(res.chats);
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
