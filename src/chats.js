export function emptyChats() {
  return { byPath: {} };
}

export function threadsForPath(chats, path) {
  const key = path ?? "";
  const list = chats?.byPath?.[key];
  return Array.isArray(list) ? list : [];
}

export function upsertThread(chats, path, thread) {
  const key = path ?? "";
  const byPath = { ...(chats?.byPath || {}) };
  const list = [...(byPath[key] || [])];
  const idx = list.findIndex((t) => t.id === thread.id);
  if (idx >= 0) list[idx] = thread;
  else list.unshift(thread);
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
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}
