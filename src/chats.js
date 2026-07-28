import { compareThreadsByDate } from "./chatFormat";

export function emptyChats() {
  return { byPath: {}, cursorTotal: 0, cursorLimit: 40, storage: "sqlite" };
}

const LOCAL_BACKUP_KEY = "codebase-graph-local-chats-v1";

/** Persist app/local threads in localStorage so a failed chats.json PUT cannot wipe them on refresh. */
export function backupAppThreads(chats) {
  try {
    const byPath = chats?.byPath || {};
    const out = {};
    for (const [path, list] of Object.entries(byPath)) {
      if (!Array.isArray(list)) continue;
      const apps = list.filter((t) => t && (t.source || "app") === "app");
      if (apps.length) out[path] = apps;
    }
    localStorage.setItem(
      LOCAL_BACKUP_KEY,
      JSON.stringify({ byPath: out, savedAt: new Date().toISOString() })
    );
  } catch {
    /* quota / private mode */
  }
}

/** Drop one app thread from the localStorage backup (after delete). */
export function removeThreadFromAppBackup(threadId) {
  if (!threadId) return;
  try {
    const raw = localStorage.getItem(LOCAL_BACKUP_KEY);
    if (!raw) return;
    const backup = JSON.parse(raw);
    const byPath = backup?.byPath;
    if (!byPath || typeof byPath !== "object") return;
    const out = {};
    for (const [path, list] of Object.entries(byPath)) {
      if (!Array.isArray(list)) continue;
      const kept = list.filter((t) => t?.id !== threadId);
      if (kept.length) out[path] = kept;
    }
    localStorage.setItem(
      LOCAL_BACKUP_KEY,
      JSON.stringify({ byPath: out, savedAt: new Date().toISOString() })
    );
  } catch {
    /* ignore */
  }
}

/** Merge localStorage app-thread backup into a chats document (newer updatedAt wins). */
export function mergeAppThreadBackup(chats) {
  const base = chats?.byPath ? chats : emptyChats();
  let backup;
  try {
    const raw = localStorage.getItem(LOCAL_BACKUP_KEY);
    if (!raw) return base;
    backup = JSON.parse(raw);
  } catch {
    return base;
  }
  const bak = backup?.byPath;
  if (!bak || typeof bak !== "object") return base;

  const byPath = { ...(base.byPath || {}) };
  for (const [path, list] of Object.entries(bak)) {
    if (!Array.isArray(list) || !list.length) continue;
    const existing = Array.isArray(byPath[path]) ? [...byPath[path]] : [];
    const byId = new Map(
      existing.filter((t) => t?.id).map((t) => [t.id, { ...t, source: t.source || "app" }])
    );
    for (const t of list) {
      if (!t?.id) continue;
      const normalized = { ...t, source: "app" };
      const prev = byId.get(t.id);
      if (!prev) {
        byId.set(t.id, normalized);
        continue;
      }
      const prevTs = Date.parse(prev.updatedAt || prev.createdAt || "") || 0;
      const nextTs = Date.parse(normalized.updatedAt || normalized.createdAt || "") || 0;
      byId.set(t.id, nextTs >= prevTs ? { ...prev, ...normalized } : prev);
    }
    byPath[path] = [...byId.values()];
  }
  return { ...base, byPath };
}

/**
 * Merge a server hot-set refresh into current client state.
 * - App / langsmith from server when present.
 * - Cursor: take the new hot set, but keep any Cursor/LangSmith threads already
 *   open in prev that are not in the incoming document.
 * - If the server returns an empty stub, keep prev entirely.
 */
export function mergeHotChatsRefresh(prev, incoming) {
  const next = incoming?.byPath ? incoming : emptyChats();
  const prevBy = prev?.byPath || {};
  const nextBy = { ...(next.byPath || {}) };

  const incomingCount = Object.values(nextBy).reduce(
    (n, list) => n + (Array.isArray(list) ? list.length : 0),
    0
  );
  const prevCount = Object.values(prevBy).reduce(
    (n, list) => n + (Array.isArray(list) ? list.length : 0),
    0
  );
  // Empty sqlite stub / failed load must not wipe a populated working set.
  if (incomingCount === 0 && prevCount > 0) {
    const stubby =
      next.storage === "sqlite" &&
      (next.cursorTotal == null || Number(next.threadCount) > 0);
    if (stubby || next.cursorTotal == null) {
      return prev?.byPath ? prev : emptyChats();
    }
  }

  const incomingIds = new Set();
  for (const list of Object.values(nextBy)) {
    if (!Array.isArray(list)) continue;
    for (const t of list) {
      if (t?.id) incomingIds.add(t.id);
    }
  }

  for (const [path, list] of Object.entries(prevBy)) {
    if (!Array.isArray(list)) continue;
    const extras = list.filter((t) => {
      if (!t?.id || incomingIds.has(t.id)) return false;
      const src = (t.source || "app").toLowerCase();
      return src === "cursor" || src === "langsmith";
    });
    if (!extras.length) continue;
    const merged = Array.isArray(nextBy[path]) ? [...nextBy[path]] : [];
    const ids = new Set(merged.map((t) => t?.id).filter(Boolean));
    for (const t of extras) {
      if (ids.has(t.id)) continue;
      merged.push(t);
      ids.add(t.id);
    }
    nextBy[path] = merged;
  }

  return {
    ...next,
    byPath: nextBy,
    cursorTotal: next.cursorTotal ?? prev?.cursorTotal ?? 0,
    cursorLimit: next.cursorLimit ?? prev?.cursorLimit,
    cursorOffset: next.cursorOffset ?? 0,
    storage: next.storage || prev?.storage || "sqlite",
  };
}

/** Move path-scoped app threads up to repo root and drop empties without messages.
 * Pass ``mergeBackup: true`` only when hydrating from the server so a local
 * delete is not resurrected from localStorage on the next persist.
 */
export function normalizeChatsDocument(chats, { mergeBackup = false } = {}) {
  const base = mergeBackup
    ? mergeAppThreadBackup(chats?.byPath ? chats : emptyChats())
    : chats?.byPath
      ? chats
      : emptyChats();
  const byPath = { ...(base.byPath || {}) };
  const rootKey = "";
  const root = Array.isArray(byPath[rootKey]) ? [...byPath[rootKey]] : [];
  const rootIds = new Set(root.map((t) => t?.id).filter(Boolean));

  for (const [path, list] of Object.entries(byPath)) {
    if (path === rootKey || !Array.isArray(list)) continue;
    const remain = [];
    for (const t of list) {
      if (!t?.id) continue;
      const src = t.source || "app";
      if (src !== "app") {
        remain.push(t);
        continue;
      }
      const normalized = { ...t, source: "app" };
      if (rootIds.has(normalized.id)) {
        const idx = root.findIndex((x) => x?.id === normalized.id);
        if (idx >= 0) {
          const prev = root[idx];
          const prevTs = Date.parse(prev.updatedAt || prev.createdAt || "") || 0;
          const nextTs = Date.parse(normalized.updatedAt || normalized.createdAt || "") || 0;
          if (nextTs >= prevTs) root[idx] = { ...prev, ...normalized };
        }
      } else {
        root.push(normalized);
        rootIds.add(normalized.id);
      }
    }
    if (remain.length) byPath[path] = remain;
    else delete byPath[path];
  }

  byPath[rootKey] = root.map((t) => ({ ...t, source: t.source || "app" }));
  if (!byPath[rootKey].length) delete byPath[rootKey];
  return {
    ...base,
    byPath,
    cursorTotal: base.cursorTotal ?? chats?.cursorTotal ?? 0,
    cursorLimit: base.cursorLimit ?? chats?.cursorLimit,
    cursorOffset: base.cursorOffset ?? chats?.cursorOffset ?? 0,
    storage: base.storage || chats?.storage || "sqlite",
  };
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
 * root (`""`) Cursor/LangSmith imports and local (app) threads for this repo.
 * Each item has `homePath` — use that for upsert / delete / history.
 */
export function visibleThreads(chats, path, repoRoot = "") {
  const key = path ?? "";
  const local = threadsForPath(chats, key)
    .filter((t) => cursorThreadMatchesRepo(t, repoRoot))
    .map((t) => ({ ...t, homePath: key }));
  if (key === "") {
    // Also surface Cursor/LangSmith threads stored under file paths (legacy imports).
    const seen = new Set(local.map((t) => t.id));
    const extras = [];
    for (const [path, list] of Object.entries(chats?.byPath || {})) {
      if (path === "" || !Array.isArray(list)) continue;
      for (const t of list) {
        if (!t?.id || seen.has(t.id)) continue;
        const src = (t.source || "app").toLowerCase();
        if (src === "cursor") {
          if (!cursorThreadMatchesRepo(t, repoRoot)) continue;
        } else if (src !== "langsmith") {
          continue;
        }
        seen.add(t.id);
        extras.push({ ...t, homePath: path });
      }
    }
    return [...local, ...extras].sort(compareThreadsByDate);
  }

  const seen = new Set(local.map((t) => t.id));
  const shared = [];
  for (const t of threadsForPath(chats, "")) {
    if (!t || !t.id || seen.has(t.id)) continue;
    const src = (t.source || "app").toLowerCase();
    // Shared across file focus: Cursor/LangSmith imports + local app threads.
    if (src === "cursor") {
      if (!cursorThreadMatchesRepo(t, repoRoot)) continue;
    } else if (src !== "app" && src !== "langsmith") {
      continue;
    }
    seen.add(t.id);
    shared.push({ ...t, homePath: "" });
  }

  return [...local, ...shared].sort(compareThreadsByDate);
}

/** Local/app threads are stored at repo root so they survive file focus changes. */
export function appThreadHomePath() {
  return "";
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

/** Pin a single Cursor (or any) thread into the working chats document. */
export function pinThreadIntoChats(chats, path, thread) {
  if (!thread?.id) return chats?.byPath ? chats : emptyChats();
  const key = path ?? thread.homePath ?? "";
  const { homePath: _hp, ...stored } = thread;
  return upsertThread(chats?.byPath ? chats : emptyChats(), key, stored);
}

export function deleteThread(chats, path, threadId) {
  const byPath = { ...(chats?.byPath || {}) };
  for (const key of Object.keys(byPath)) {
    if (!Array.isArray(byPath[key])) continue;
    byPath[key] = byPath[key].filter((t) => t?.id !== threadId);
    if (!byPath[key].length) delete byPath[key];
  }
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
