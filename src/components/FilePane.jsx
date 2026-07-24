import { useEffect, useState } from "react";
import Editor from "@monaco-editor/react";
import { fetchFile, saveFile } from "../api";
import { languageFromPath } from "../notes";

export default function FilePane({
  path,
  active,
  spanRow,
  onActivate,
  onClose,
  onOpenInInspector,
  onToggleSpanRow,
}) {
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const name = path.split("/").pop() || path;

  const theme =
    document.documentElement.getAttribute("data-theme") === "light" ||
    (!document.documentElement.getAttribute("data-theme") &&
      !window.matchMedia("(prefers-color-scheme: dark)").matches)
      ? "vs"
      : "vs-dark";

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    fetchFile(path)
      .then((text) => {
        if (!cancelled) {
          setContent(text);
          setStatus("");
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setContent("");
          setError(err.message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  async function handleSave() {
    try {
      await saveFile(path, content);
      setStatus("Saved");
      setError("");
    } catch (err) {
      setStatus("");
      setError(err.message);
    }
  }

  return (
    <div
      className={`file-pane${active ? " is-active" : ""}`}
      onMouseDown={onActivate}
      role="region"
      aria-label={path}
    >
      <div className="file-pane-titlebar">
        <button type="button" className="file-pane-title" onClick={onActivate} title={path}>
          <span className="file-pane-name">{name}</span>
          <span className="file-pane-path">{path}</span>
        </button>
        <div className="file-pane-actions">
          <button
            type="button"
            className={`text-btn${spanRow ? " accent" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSpanRow?.();
            }}
            title={spanRow ? "Restore split row" : "Take over entire row"}
          >
            {spanRow ? "Restore row" : "Full row"}
          </button>
          <button
            type="button"
            className="text-btn"
            onClick={(e) => {
              e.stopPropagation();
              handleSave();
            }}
            disabled={loading || !!error}
          >
            Save
          </button>
          <button
            type="button"
            className="text-btn"
            onClick={(e) => {
              e.stopPropagation();
              onOpenInInspector();
            }}
            title="Show in inspector"
          >
            Inspect
          </button>
          <button
            type="button"
            className="text-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            title="Close"
          >
            ×
          </button>
        </div>
      </div>
      {status && <div className="file-pane-status status-msg">{status}</div>}
      {error && <div className="file-pane-status error-msg">{error}</div>}
      <div className="file-pane-editor">
        {loading ? (
          <p className="muted pane-msg">Loading…</p>
        ) : error ? (
          <p className="error-msg pane-msg">{error}</p>
        ) : (
          <Editor
            height="100%"
            language={languageFromPath(path)}
            theme={theme}
            value={content}
            onChange={(v) => {
              setContent(v ?? "");
              setStatus("");
            }}
            onMount={(editor) => {
              editor.onDidFocusEditorText(() => onActivate?.());
              editor.onDidFocusEditorWidget(() => onActivate?.());
            }}
            options={{
              fontSize: 13,
              fontFamily: "IBM Plex Mono, ui-monospace, monospace",
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              wordWrap: "on",
              automaticLayout: true,
              padding: { top: 8 },
            }}
          />
        )}
      </div>
    </div>
  );
}
