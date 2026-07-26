export function emptyChats() {
  return { byPath: {} };
}

export function threadsForPath(chats, path) {
  const key = path ?? "";
  const list = chats?.byPath?.[key];
  return Array.isArray(list) ? list : [];
}

/** Encode an absolute path the way Cursor names ~/.cursor/projects/<slug>. */
export function cursorSlugFromPath(absPath) {
  if (!absPath) return "";
  let s = String(absPath).replace(/\\/g, "/").replace(/\/+/g, "/");
  if (s.length >= 2 && s[1] === ":") s = s[0].toLowerCase() + s.slice(2);
  s = s.replace(/^\/+/, "");
  return s.replace(/\//g, "-");
}

/** Whether a Cursor thread belongs to the scanned graph repo. */
export function cursorThreadMatchesRepo(thread, repoRoot) {
  if (!thread || thread.source !== "cursor") return true;
  if (!repoRoot) return true;
  const slug = cursorSlugFromPath(repoRoot);
  if (!slug) return true;
  if (thread.repoRoot && cursorSlugFromPath(thread.repoRoot) === slug) return true;
  if (thread.cursorProject && String(thread.cursorProject).toLowerCase() === slug.toLowerCase()) {
    return true;
  }
  const eid = String(thread.externalId || "").replace(/\\/g, "/");
  return eid.includes(`/projects/${slug}/`);
}

/**
 * Threads shown in the AI tab for `path`.
 * Always includes path-local threads; when path is not repo root, also merges
 * root (`""`) Cursor threads that belong to `repoRoot`.
 * Each item has `homePath` — use that for upsert / delete / history.
 */
export function visibleThreads(chats, path, repoRoot = "") {
  const key = path ?? "";
  const local = threadsForPath(chats, key)
    .filter((t) => cursorThreadMatchesRepo(t, repoRoot))
    .map((t) => ({ ...t, homePath: key }));
  if (key === "") return local;

  const seen = new Set(local.map((t) => t.id));
  const shared = [];
  for (const t of threadsForPath(chats, "")) {
    if (!t || t.source !== "cursor" || !t.id || seen.has(t.id)) continue;
    if (!cursorThreadMatchesRepo(t, repoRoot)) continue;
    seen.add(t.id);
    shared.push({ ...t, homePath: "" });
  }

  const merged = [...local, ...shared];
  merged.sort((a, b) => {
    const pinA = a.pinned ? 1 : 0;
    const pinB = b.pinned ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;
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
