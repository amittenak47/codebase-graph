const STORAGE_KEY = "codebase-graph-ui";

export const DEFAULT_UI_SETTINGS = {
  /** When true, opening a file switches the stage to Workspace. When false, files queue in Workspace but Graph stays visible. */
  switchToWorkspaceOnOpen: true,
  /**
   * Parse file Overview into comments/functions.
   * Default off — the heuristic parser is unsafe on large files and is locked until
   * a file-extension-specific / CRG-backed outline replaces it.
   */
  enableFileOutline: false,
  /** When true, the Overview outline toggle may be enabled. Kept false while parsing is disabled. */
  fileOutlineAvailable: false,
  /** Structural intelligence backend (v1: code-review-graph only). */
  structuralBackend: "crg",
  /** Draw one-hop CRG import edges on the filesystem graph when a file is selected. */
  showCrgRelationsOverlay: true,
};

export function loadUiSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_UI_SETTINGS };
    return { ...DEFAULT_UI_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_UI_SETTINGS };
  }
}

export function saveUiSettings(settings) {
  const next = { ...DEFAULT_UI_SETTINGS, ...settings };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}
