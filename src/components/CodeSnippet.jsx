import Editor from "@monaco-editor/react";
import { languageFromPath } from "../notes";

function editorTheme() {
  return document.documentElement.getAttribute("data-theme") === "light" ||
    (!document.documentElement.getAttribute("data-theme") &&
      !window.matchMedia("(prefers-color-scheme: dark)").matches)
    ? "vs"
    : "vs-dark";
}

/**
 * Read-only Monaco snippet (same stack as the Code tab).
 */
export default function CodeSnippet({
  code = "",
  path = "",
  language,
  maxHeight = 320,
  minHeight = 72,
}) {
  const text = String(code || "");
  const lines = text ? text.split("\n").length : 1;
  const height = Math.min(maxHeight, Math.max(minHeight, lines * 18 + 16));
  const lang = language || languageFromPath(path);

  return (
    <div className="code-snippet-monaco" style={{ height }}>
      <Editor
        height="100%"
        language={lang}
        theme={editorTheme()}
        value={text || " "}
        options={{
          readOnly: true,
          domReadOnly: true,
          fontSize: 12,
          fontFamily: "IBM Plex Mono, ui-monospace, monospace",
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          wordWrap: "on",
          automaticLayout: true,
          lineNumbers: "on",
          folding: false,
          renderLineHighlight: "none",
          overviewRulerLanes: 0,
          hideCursorInOverviewRuler: true,
          scrollbar: {
            vertical: "auto",
            horizontal: "hidden",
            verticalScrollbarSize: 8,
          },
          padding: { top: 6, bottom: 6 },
          contextmenu: false,
          stickyScroll: { enabled: false },
        }}
      />
    </div>
  );
}
