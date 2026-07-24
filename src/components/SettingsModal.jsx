import { useEffect, useState } from "react";
import { buildCrg, fetchCrgStatus, updateCrg } from "../api";
import { loadLlmSettings, providerPresets, saveLlmSettings } from "../llmSettings";
import { loadUiSettings, saveUiSettings } from "../uiSettings";

export default function SettingsModal({ open, onClose, onSaved }) {
  const [form, setForm] = useState(() => loadLlmSettings());
  const [ui, setUi] = useState(() => loadUiSettings());
  const [crg, setCrg] = useState(null);
  const [crgBusy, setCrgBusy] = useState(false);
  const [crgMsg, setCrgMsg] = useState("");

  useEffect(() => {
    if (!open) return;
    setForm(loadLlmSettings());
    setUi(loadUiSettings());
    setCrgMsg("");
    fetchCrgStatus()
      .then((st) => {
        setCrg(st);
        if (st?.job?.running) {
          setCrgBusy(true);
          setCrgMsg(st.job.message || `${st.job.op} in progress…`);
        }
      })
      .catch((err) => setCrg({ ready: false, error: err.message }));
  }, [open]);

  useEffect(() => {
    if (!open || !crgBusy) return undefined;
    const id = setInterval(() => {
      fetchCrgStatus()
        .then((st) => {
          setCrg(st);
          if (st?.job?.running) {
            setCrgMsg(
              `${st.job.message || "Working…"} · ${st.nodes ?? 0} nodes · ${st.files ?? 0} files so far`
            );
          } else {
            setCrgBusy(false);
            setCrgMsg(
              st?.job?.message ||
                (st?.ready
                  ? `Ready · ${st.nodes} nodes · ${st.edges} edges · ${st.files} files`
                  : "Job finished")
            );
          }
        })
        .catch(() => {});
    }, 2500);
    return () => clearInterval(id);
  }, [open, crgBusy]);

  if (!open) return null;

  function setProvider(provider) {
    setForm((prev) => ({ ...prev, ...providerPresets(provider), apiKey: prev.apiKey }));
  }

  function handleSave(e) {
    e.preventDefault();
    const savedLlm = saveLlmSettings(form);
    const savedUi = saveUiSettings({
      ...ui,
      structuralBackend: "crg",
      enableFileOutline: false,
      fileOutlineAvailable: false,
    });
    onSaved?.({ llm: savedLlm, ui: savedUi });
    onClose();
  }

  async function refreshCrg() {
    try {
      setCrg(await fetchCrgStatus());
    } catch (err) {
      setCrg({ ready: false, error: err.message });
    }
  }

  async function runBuild() {
    setCrgBusy(true);
    setCrgMsg("Starting full build (Servo-scale repos can take a long time)…");
    try {
      const result = await buildCrg({ skipFlows: true });
      // Async job API: { ok, started, job }. Legacy sync: { ready, build }.
      const startedOk = result.ok === true || result.started === true || result.build?.ok === true;
      if (!startedOk && result.ok === false) {
        setCrgBusy(false);
        setCrgMsg(result.error || "Failed to start build");
        return;
      }
      if (result.job?.running || result.started) {
        setCrgMsg(result.job?.message || "Build started…");
        const st = await fetchCrgStatus();
        setCrg(st);
        if (!st?.job?.running) setCrgBusy(false);
        return;
      }
      // Sync / already finished
      setCrg(result.nodes != null ? result : await fetchCrgStatus());
      setCrgMsg(
        result.build?.ok === false
          ? result.build?.stderr || result.error || "Build finished with errors"
          : `Ready · ${result.nodes ?? "?"} nodes · ${result.edges ?? "?"} edges · ${result.files ?? "?"} files`
      );
      setCrgBusy(false);
    } catch (err) {
      setCrgMsg(err.message);
      setCrgBusy(false);
    }
  }

  async function runUpdate() {
    setCrgBusy(true);
    setCrgMsg("Starting incremental update…");
    const before = crg;
    try {
      const result = await updateCrg({ skipFlows: true });
      // Async job API: { ok, started, job }. Legacy sync: { ready, update } (no top-level ok).
      const startedOk =
        result.ok === true ||
        result.started === true ||
        result.update?.ok === true ||
        (result.ready === true && result.update && result.update.ok !== false);
      if (!startedOk) {
        setCrgBusy(false);
        setCrgMsg(result.error || result.update?.stderr || "Failed to start update");
        return;
      }
      if (result.job?.running || result.started) {
        setCrgMsg(result.job?.message || (result.started === false ? result.message : "Update started…"));
        const st = await fetchCrgStatus();
        setCrg(st);
        if (!st?.job?.running) setCrgBusy(false);
        return;
      }
      // Sync path finished immediately
      const st = result.nodes != null ? result : await fetchCrgStatus();
      setCrg(st);
      const sameCounts =
        before &&
        before.nodes === st.nodes &&
        before.edges === st.edges &&
        before.files === st.files;
      if (result.update?.ok === false) {
        setCrgMsg(result.update?.stderr || result.error || "Update finished with errors");
      } else if (sameCounts || result.up_to_date) {
        setCrgMsg(
          `Already up to date · ${st.nodes} nodes · ${st.edges} edges · ${st.files} files`
        );
      } else {
        setCrgMsg(`Updated · ${st.nodes} nodes · ${st.edges} edges · ${st.files} files`);
      }
      setCrgBusy(false);
    } catch (err) {
      setCrgMsg(err.message);
      setCrgBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal-panel"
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
        <form className="modal-body" onSubmit={handleSave}>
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
                Switch to Workspace when opening a file
                <span className="field-hint">
                  Off = opening a file from the inspector stays on Graph. Double-click a file on
                  the graph (or graph search) always adds it to Workspace without leaving Graph.
                  The inspector title still fills Search paths on double-click.
                </span>
              </span>
            </label>
            <label
              className="toggle-field is-disabled"
              title="Disabled until a safe, extension-specific outline ships"
            >
              <input type="checkbox" checked={false} disabled readOnly />
              <span>
                Parse file Overview (functions / comments)
                <span className="field-hint">
                  Default off and locked. The current heuristic parser can freeze the app on large
                  files. Will return as an extension-specific option after multi-graph integration
                  (CRG / LSP).
                </span>
              </span>
            </label>
          </fieldset>

          <fieldset className="field-group">
            <legend>Structural backend</legend>
            <p className="field-hint" style={{ marginTop: 0 }}>
              Backend: <strong>code-review-graph (CRG)</strong>. CodeGraph can be added later as an
              alternate — only one indexer at a time.
            </p>
            <label className="toggle-field">
              <input
                type="checkbox"
                checked={ui.showCrgRelationsOverlay !== false}
                onChange={(e) =>
                  setUi((prev) => ({ ...prev, showCrgRelationsOverlay: e.target.checked }))
                }
              />
              <span>
                Show CRG relations overlay on graph
                <span className="field-hint">
                  When a file is selected, draw one-hop import edges between visible file nodes.
                </span>
              </span>
            </label>
            <div className="crg-status-box">
              <p className="muted" style={{ margin: 0 }}>
                {crg == null
                  ? "Loading CRG status…"
                  : crg.job?.running
                    ? `Building/updating… · ${crg.nodes ?? 0} nodes · ${crg.files ?? 0} files indexed so far`
                    : crg.ready
                      ? `Ready · ${crg.nodes} nodes · ${crg.edges} edges · ${crg.files} files`
                      : crg.installed === false
                        ? "CRG CLI not installed (see README for .venv setup)"
                        : `Not ready${crg.error ? ` — ${crg.error}` : " — run Build"}`}
              </p>
              {crg?.repo ? (
                <p className="field-hint" style={{ marginBottom: 0 }}>
                  Repo: {crg.repo}
                </p>
              ) : null}
              {crgMsg ? <p className="status-msg">{crgMsg}</p> : null}
              <div className="btn-row" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={crgBusy}
                  onClick={refreshCrg}
                >
                  Refresh status
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={crgBusy}
                  onClick={runBuild}
                >
                  {crgBusy ? "Working…" : "Build graph"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={crgBusy}
                  onClick={runUpdate}
                >
                  Update
                </button>
              </div>
            </div>
          </fieldset>

          <p className="muted">
            AI: OpenAI-compatible API or local Ollama. Keys stay in this browser; requests are proxied
            through the local server.
          </p>

          <fieldset className="field-group">
            <legend>AI provider</legend>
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
          </fieldset>

          <label className="field">
            <span>Base URL</span>
            <input
              value={form.baseUrl}
              onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
              placeholder={form.provider === "ollama" ? "http://127.0.0.1:11434" : "https://api.openai.com/v1"}
              autoComplete="off"
            />
          </label>

          <label className="field">
            <span>Model</span>
            <input
              value={form.model}
              onChange={(e) => setForm({ ...form, model: e.target.value })}
              placeholder="gpt-4o-mini or llama3.2"
              autoComplete="off"
            />
          </label>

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
    </div>
  );
}
