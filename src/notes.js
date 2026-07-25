/** @param {string} path */
export function languageFromPath(path) {
  const ext = (path.split(".").pop() || "").toLowerCase();
  const map = {
    rs: "rust",
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    py: "python",
    json: "json",
    md: "markdown",
    html: "html",
    htm: "html",
    css: "css",
    scss: "scss",
    less: "less",
    toml: "ini",
    yml: "yaml",
    yaml: "yaml",
    sh: "shell",
    bash: "shell",
    zsh: "shell",
    ps1: "powershell",
    go: "go",
    java: "java",
    kt: "kotlin",
    c: "c",
    h: "c",
    cpp: "cpp",
    cc: "cpp",
    hpp: "cpp",
    cs: "csharp",
    rb: "ruby",
    php: "php",
    sql: "sql",
    xml: "xml",
    svg: "xml",
    dockerfile: "dockerfile",
    makefile: "plaintext",
  };
  return map[ext] || "plaintext";
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg", "avif"]);

/** True for common image extensions that Overview can preview. */
export function isImagePath(path) {
  if (!path || typeof path !== "string") return false;
  const ext = (path.split(".").pop() || "").toLowerCase();
  return IMAGE_EXTS.has(ext);
}

/** Sandboxed media URL for Overview image preview. */
export function mediaUrl(path) {
  return `/api/media?path=${encodeURIComponent(path || "")}`;
}

/** Path-level note key (empty string = repo root). */
export function pathNoteKey(path) {
  return path ?? "";
}

/** Selection note key: path#L12-L40 */
export function selectionNoteKey(path, startLine, endLine) {
  const a = Math.min(startLine, endLine);
  const b = Math.max(startLine, endLine);
  return `${path}#L${a}-L${b}`;
}

export function parseSelectionKey(key) {
  const m = /^(.*)#L(\d+)-L(\d+)$/.exec(key);
  if (!m) return null;
  return {
    path: m[1],
    startLine: Number(m[2]),
    endLine: Number(m[3]),
  };
}

/** Notes that belong to a file path (path-level + selections). */
export function notesForPath(notes, path) {
  const pathKey = path ?? "";
  const pathNote = notes[pathKey] || null;
  const selections = [];
  const prefix = `${pathKey}#L`;
  for (const [key, value] of Object.entries(notes || {})) {
    if (key.startsWith(prefix)) {
      const parsed = parseSelectionKey(key);
      if (parsed) selections.push({ key, ...parsed, ...value });
    }
  }
  selections.sort((a, b) => a.startLine - b.startLine);
  return { pathNote, selections };
}

/** Human-readable target for the path-note editor. */
export function noteScopeLabel(path, displayName, rootName = "Repository") {
  if (!path) return rootName || "Repository root";
  return displayName || path.split("/").pop() || path;
}

/** Short helper line under the Path note heading. */
export function noteScopeDescription(path, kind, displayName, rootName = "Repository") {
  const label = noteScopeLabel(path, displayName, rootName);
  if (!path) {
    return `Document ${label}. Saving updates Overview; History keeps every past version.`;
  }
  const kindWord = kind === "file" ? "file" : "folder";
  return `Document this ${kindWord} (${label}). Saving updates Overview; History keeps every past version.`;
}

/** Default placeholder copy when the note fields are empty. */
export function defaultNotePlaceholders(path, kind, displayName, rootName = "Repository") {
  const title = noteScopeLabel(path, displayName, rootName);
  const noun = !path ? "repository" : kind === "file" ? "file" : "folder";
  const body = `Purpose — what this ${noun} is for

Contents — key modules or entry points

Related — paths, docs, or tickets`;
  return { title, body };
}
