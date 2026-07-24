import { useEffect, useState } from "react";
import { loadLlmSettings, providerPresets, saveLlmSettings } from "../llmSettings";
import { loadUiSettings, saveUiSettings } from "../uiSettings";

export default function SettingsModal({ open, onClose, onSaved }) {
  const [form, setForm] = useState(() => loadLlmSettings());
  const [ui, setUi] = useState(() => loadUiSettings());

  useEffect(() => {
    if (open) {
      setForm(loadLlmSettings());
      setUi(loadUiSettings());
    }
  }, [open]);

  if (!open) return null;

  function setProvider(provider) {
    setForm((prev) => ({ ...prev, ...providerPresets(provider), apiKey: prev.apiKey }));
  }

  function handleSave(e) {
    e.preventDefault();
    const savedLlm = saveLlmSettings(form);
    // Outline stays forced off until fileOutlineAvailable is unlocked in a future release
    const savedUi = saveUiSettings({
      ...ui,
      enableFileOutline: false,
      fileOutlineAvailable: false,
    });
    onSaved?.({ llm: savedLlm, ui: savedUi });
    onClose();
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
                  Off = double-click adds files to Workspace but stays on Graph so you can open several
                  without flipping views.
                </span>
              </span>
            </label>
            <label className="toggle-field is-disabled" title="Disabled until a safe, extension-specific outline ships">
              <input
                type="checkbox"
                checked={false}
                disabled
                readOnly
              />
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
