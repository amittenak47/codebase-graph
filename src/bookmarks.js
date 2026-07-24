export function loadBookmarks(rootKey) {
  try {
    const raw = localStorage.getItem(`codebase-graph-bookmarks:${rootKey || "default"}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveBookmarks(rootKey, bookmarks) {
  localStorage.setItem(
    `codebase-graph-bookmarks:${rootKey || "default"}`,
    JSON.stringify(bookmarks)
  );
}

/**
 * @typedef {{ path: string, name: string, kind: 'file' | 'dir' }} Bookmark
 */
