export function emptyChats() {
  return { byPath: {} };
}

export function threadsForPath(chats, path) {
  const key = path ?? "";
  const list = chats?.byPath?.[key];
  return Array.isArray(list) ? list : [];
}

/**
 * Threads shown in the AI tab for `path`.
 * Always includes path-local threads; when path is not repo root, also merges
 * root (`""`) threads with source === "cursor" (shared Cursor imports).
 * Each item has `homePath` — use that for upsert / delete / history.
 */
export function visibleThreads(chats, path) {
  const key = path ?? "";
  const local = threadsForPath(chats, key).map((t) => ({ ...t, homePath: key }));
  if (key === "") return local;

  const seen = new Set(local.map((t) => t.id));
  const shared = [];
  for (const t of threadsForPath(chats, "")) {
    if (!t || t.source !== "cursor" || !t.id || seen.has(t.id)) continue;
    seen.add(t.id);
    shared.push({ ...t, homePath: "" });
  }

  const merged = [...local, ...shared];
  merged.sort((a, b) => {
    const ta = Date.parse(a.updatedAt || a.createdAt || "") || 0;
    const tb = Date.parse(b.updatedAt || b.createdAt || "") || 0;
    return tb - ta;
  });
  return merged;
}

/** Storage path for a thread (shared Cursor imports live under ""). */
export function homePathForThread(thread, fallbackPath = "") {
  if (thread && typeof thread.homePath === "string") return thread.homePath;
  return fallbackPath ?? "";
}

export function upsertThread(chats, path, thread) {
  const key = path ?? "";
  const byPath = { ...(chats?.byPath || {}) };
  const list = [...(byPath[key] || [])];
  const { homePath: _hp, ...stored } = thread || {};
  const idx = list.findIndex((t) => t.id === stored.id);
  if (idx >= 0) list[idx] = stored;
  else list.unshift(stored);
  byPath[key] = list;
  return { ...chats, byPath };
}

export function deleteThread(chats, path, threadId) {
  const key = path ?? "";
  const byPath = { ...(chats?.byPath || {}) };
  byPath[key] = (byPath[key] || []).filter((t) => t.id !== threadId);
  if (!byPath[key].length) delete byPath[key];
  return { ...chats, byPath };
}

export function newThread(title = "New thread") {
  const id =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `t-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date().toISOString();
  return {
    id,
    title,
    source: "app",
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}
