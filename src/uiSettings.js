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
  /**
   * Structural intelligence backend.
   * "crg" (default) | "codegraph" (alternate — not dual-indexed with CRG).
   */
  structuralBackend: "crg",
  /**
   * Semantic search backend for Command Palette → Semantic / AI Retrieve.
   * "crg" (CRG embed/FTS) | "claude-context" (Zilliz hybrid search sidecar).
   */
  semanticBackend: "crg",
  /** When true, post-process semantic/symbol hits through Serena refine sidecar. */
  serenaRefine: false,
  /** Draw one-hop CRG import edges on the filesystem graph when a file is selected. */
  showCrgRelationsOverlay: true,
  /** Saved graph layout preset. */
  layoutPreset: {
    spacingX: 1.2,
    spacingY: 1.1,
    maxDepthBelow: 2,
  },
};

export function loadUiSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_UI_SETTINGS, layoutPreset: { ...DEFAULT_UI_SETTINGS.layoutPreset } };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_UI_SETTINGS,
      ...parsed,
      layoutPreset: {
        ...DEFAULT_UI_SETTINGS.layoutPreset,
        ...(parsed.layoutPreset || {}),
      },
    };
  } catch {
    return { ...DEFAULT_UI_SETTINGS, layoutPreset: { ...DEFAULT_UI_SETTINGS.layoutPreset } };
  }
}

export function saveUiSettings(settings) {
  const next = { ...DEFAULT_UI_SETTINGS, ...settings };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}
