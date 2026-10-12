export async function fetchData() {
  const r = await fetch("/data.json");
  if (!r.ok) throw new Error(`Failed to load data.json (${r.status})`);
  return r.json();
}

export async function fetchNotes() {
  const r = await fetch("/api/notes");
  if (!r.ok) {
    // Fall back to static notes.json when API is down
    const fallback = await fetch("/notes.json");
    if (!fallback.ok) throw new Error(`Failed to load notes (${r.status})`);
    return fallback.json();
  }
  const payload = await r.json();
  return payload.notes ?? payload;
}

/**
 * Save the keys that differ between `prev` and `next`. The server merges them into the
 * current notes file, so background jobs' writes to other keys survive. Returns
 * `{ notes }` with the merged document.
 */
export async function saveNotes(next, prev = {}) {
  const upsert = {};
  for (const [key, note] of Object.entries(next || {})) {
    if (JSON.stringify(note) !== JSON.stringify(prev?.[key])) upsert[key] = note;
  }
  const remove = Object.keys(prev || {}).filter((key) => !(key in (next || {})));
  const r = await fetch("/api/notes", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ upsert, remove }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Save notes failed (${r.status})`);
  return payload;
}

export async function fetchNoteHistory(key, limit = 50) {
  const q = new URLSearchParams({ key: key ?? "", limit: String(limit) });
  const r = await fetch(`/api/notes/history?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Load note history failed (${r.status})`);
  return payload.history || [];
}

export async function restoreNoteRevision(id) {
  const r = await fetch("/api/notes/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Restore note failed (${r.status})`);
  return payload;
}

export async function deleteNoteRevision(id) {
  const r = await fetch("/api/notes/history/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: Number(id) }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = payload.error || `Delete note revision failed (${r.status})`;
    // Old server processes without this route return plain "not found".
    if (r.status === 404 && /^(not found|revision not found)$/i.test(String(msg).trim())) {
      throw new Error(
        msg === "revision not found"
          ? "Revision already gone — refresh History"
          : "History delete API missing — restart python server.py"
      );
    }
    throw new Error(msg);
  }
  return payload;
}

export async function fetchFile(path) {
  const r = await fetch(`/api/file?path=${encodeURIComponent(path)}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Load file failed (${r.status})`);
  return payload.content;
}

export async function saveFile(path, content) {
  const r = await fetch("/api/file", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, content }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Save file failed (${r.status})`);
  return payload;
}

export const CURSOR_HOT_LIMIT = 40;

function countThreads(chats) {
  let n = 0;
  for (const list of Object.values(chats?.byPath || {})) {
    if (Array.isArray(list)) n += list.length;
  }
  return n;
}

/** True when the payload is the on-disk sqlite pointer, not loaded HEAD rows. */
export function isChatsSqliteStub(chats) {
  if (!chats || chats.storage !== "sqlite") return false;
  if (countThreads(chats) > 0) return false;
  // Real API loads always include cursorTotal; stubs may only have threadCount.
  if (chats.cursorTotal != null) return false;
  return true;
}

export async function fetchChats({ cursorLimit = CURSOR_HOT_LIMIT, cursorOffset = 0 } = {}) {
  const q = new URLSearchParams();
  if (cursorLimit == null || cursorLimit < 0) q.set("cursorLimit", "all");
  else q.set("cursorLimit", String(cursorLimit));
  if (cursorOffset) q.set("cursorOffset", String(cursorOffset));
  const r = await fetch(`/api/chats?${q}`);
  if (!r.ok) {
    // Never treat the sqlite stub (empty byPath) as authoritative — that wipes Cursor imports.
    throw new Error(`Load chats failed (${r.status})`);
  }
  const payload = await r.json();
  const chats = payload.chats ?? payload;
  if (isChatsSqliteStub(chats)) {
    throw new Error(
      "Chat API returned an empty sqlite stub. Restart python server.py so chats load from notes.db."
    );
  }
  return chats;
}

/** Search / paginate Cursor archives that are outside the hot set. */
export async function searchCursorThreads({ query = "", limit = 20, offset = 0 } = {}) {
  const q = new URLSearchParams({
    q: query || "",
    limit: String(limit),
    offset: String(offset),
  });
  const r = await fetch(`/api/chats/cursor?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Search Cursor threads failed (${r.status})`);
  return payload;
}

/** Fetch one thread by id so it can be pinned into the working set. */
export async function fetchChatThread(path = "", threadId) {
  const q = new URLSearchParams({ path: path ?? "", thread: threadId });
  const r = await fetch(`/api/chats/thread?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Load thread failed (${r.status})`);
  return payload;
}

/** Persist chats. Default mode upserts local/app threads only (keeps payloads small). */
export async function saveChats(chats, { mode = "upsert-app" } = {}) {
  let payloadChats = chats;
  if (mode === "upsert-app" || mode === "upsert") {
    const byPath = {};
    const rootApps = [];
    for (const [path, list] of Object.entries(chats?.byPath || {})) {
      if (!Array.isArray(list)) continue;
      const apps = list.filter((t) => t && (t.source || "app") === "app");
      if (path === "") rootApps.push(...apps);
      else if (apps.length) byPath[path] = apps;
    }
    byPath[""] = rootApps;
    payloadChats = { byPath };
  }
  const r = await fetch("/api/chats", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chats: payloadChats, mode }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Save chats failed (${r.status})`);
  return payload;
}

export async function fetchChatHistory(path = "", threadId = null, limit = 50) {
  const q = new URLSearchParams({ path: path ?? "", limit: String(limit) });
  if (threadId) q.set("thread", threadId);
  const r = await fetch(`/api/chats/history?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Load chat history failed (${r.status})`);
  return payload.history || [];
}

export async function restoreChatRevision(id) {
  const r = await fetch("/api/chats/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Restore chat failed (${r.status})`);
  return payload;
}

/** Proxy chat completion through the local server (avoids browser CORS). */
export async function chatCompletion({
  provider,
  baseUrl,
  apiKey,
  model,
  messages,
  reasoningEffort,
} = {}) {
  let r;
  try {
    r = await fetch("/api/llm/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider, baseUrl, apiKey, model, messages, reasoningEffort }),
    });
  } catch (err) {
    throw new Error(formatApiFetchError(err, "LLM chat"));
  }
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `LLM request failed (${r.status})`);
  return payload;
}

/** Send a one-word prompt to verify provider + model + app server. */
export async function testLlmConnection({ provider, baseUrl, apiKey, model }) {
  return chatCompletion({
    provider,
    baseUrl,
    apiKey,
    model,
    reasoningEffort: "off",
    messages: [{ role: "user", content: "test" }],
  });
}

export async function fetchCrgStatus() {
  const r = await fetch("/api/crg/status");
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG status failed (${r.status})`);
  return payload;
}

export async function buildCrg({ skipFlows = true } = {}) {
  const r = await fetch("/api/crg/build", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ skipFlows }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG build failed (${r.status})`);
  return payload;
}

export async function updateCrg({ skipFlows = true } = {}) {
  const r = await fetch("/api/crg/update", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ skipFlows }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG update failed (${r.status})`);
  return payload;
}

export async function embedCrg({ provider = "local", model = null } = {}) {
  const r = await fetch("/api/crg/embed", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, model }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG embed failed (${r.status})`);
  return payload;
}

export async function fetchCrgImpact(path, { depth = 2 } = {}) {
  const q = new URLSearchParams({ path: path || "", depth: String(depth) });
  const r = await fetch(`/api/crg/impact?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG impact failed (${r.status})`);
  return payload;
}

export async function fetchCrgQuery(pattern, symbol) {
  const q = new URLSearchParams({ pattern, symbol: symbol || "" });
  const r = await fetch(`/api/crg/query?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG query failed (${r.status})`);
  return payload;
}

export async function fetchCrgRelations(path) {
  const q = new URLSearchParams({ path: path || "" });
  const r = await fetch(`/api/crg/relations?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG relations failed (${r.status})`);
  return payload;
}

export async function fetchCrgContext(path) {
  const q = new URLSearchParams({ path: path || "" });
  const r = await fetch(`/api/crg/context?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG context failed (${r.status})`);
  return payload;
}

export async function fetchCrgSymbols(path, { body = true } = {}) {
  const q = new URLSearchParams({ path: path || "", body: body ? "1" : "0" });
  const r = await fetch(`/api/crg/symbols?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG symbols failed (${r.status})`);
  return payload;
}

export async function fetchCrgSearch(query, { kind = "", limit = 30 } = {}) {
  const q = new URLSearchParams({ q: query || "", limit: String(limit) });
  if (kind) q.set("kind", kind);
  const r = await fetch(`/api/crg/search?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG search failed (${r.status})`);
  return payload;
}

/** Route semantic/symbol search by Settings backend (CRG or claude-context). */
export async function fetchSemanticSearch(
  query,
  { backend = "crg", limit = 24, refine = false } = {}
) {
  const q = new URLSearchParams({
    q: query || "",
    backend: backend || "crg",
    limit: String(limit),
    refine: refine ? "1" : "0",
  });
  const r = await fetch(`/api/semantic/search?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Semantic search failed (${r.status})`);
  return payload;
}

export async function fetchBackends() {
  const r = await fetch("/api/backends");
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Backends failed (${r.status})`);
  return payload.backends || {};
}

export async function saveBackends(backends) {
  const r = await fetch("/api/backends", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ backends }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Save backends failed (${r.status})`);
  return payload.backends || {};
}

export async function fetchClaudeContextStatus() {
  const r = await fetch("/api/claude-context/status");
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `claude-context status failed (${r.status})`);
  return payload;
}

export async function indexClaudeContext({ force = false } = {}) {
  const r = await fetch("/api/claude-context/index", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ force }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `claude-context index failed (${r.status})`);
  return payload;
}

export async function fetchSerenaStatus() {
  const r = await fetch("/api/serena/status");
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Serena status failed (${r.status})`);
  return payload;
}

export async function fetchCrgTrace(symbol) {
  const q = new URLSearchParams({ symbol: symbol || "" });
  const r = await fetch(`/api/crg/trace?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG trace failed (${r.status})`);
  return payload;
}

export async function startDocumentNotes({
  mode = "missing",
  paths = null,
  directory = null,
  llm = null,
} = {}) {
  let r;
  try {
    r = await fetch("/api/notes/document", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode, paths, directory, llm }),
    });
  } catch (err) {
    throw new Error(formatApiFetchError(err, "Document job"));
  }
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Document notes failed (${r.status})`);
  return payload;
}

export async function fetchDocumentNotesStatus() {
  let r;
  try {
    r = await fetch("/api/notes/document/status");
  } catch (err) {
    throw new Error(formatApiFetchError(err, "Document status"));
  }
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Document status failed (${r.status})`);
  return payload.job || payload;
}

/** Turn browser "Failed to fetch" into a actionable server-vs-LLM hint. */
export function formatApiFetchError(err, context = "Request") {
  const msg = err?.message || String(err) || "Failed to fetch";
  if (/failed to fetch|networkerror|connection closed|load failed|fetch failed/i.test(msg)) {
    return (
      `${context}: cannot reach python server.py (:8765). ` +
      "Start it with `python server.py` (or `npm run serve`). " +
      "Your chat LLM Base URL is separate — a running local model does not replace the app server."
    );
  }
  return msg;
}

export async function fetchGithubStatus() {
  const r = await fetch("/api/github/status");
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `GitHub status failed (${r.status})`);
  return payload;
}

export async function syncGithub({ types = ["pr", "issue"], state = "all", limit = 30 } = {}) {
  const r = await fetch("/api/github/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ types, state, limit }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `GitHub sync failed (${r.status})`);
  return payload;
}

export async function runStartupDigest({ force = false } = {}) {
  const r = await fetch("/api/digest/startup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ force }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Startup sync failed (${r.status})`);
  return payload;
}

export async function saveDigestSummary(key, summary) {
  const r = await fetch("/api/digest/summary", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, summary }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Save report summary failed (${r.status})`);
  return payload;
}

export async function fetchGithubBranches() {
  const r = await fetch("/api/github/branches");
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Branches failed (${r.status})`);
  return payload;
}

export async function fetchGithubDiff(ref, base = "HEAD") {
  const q = new URLSearchParams({ ref: ref || "", base: base || "HEAD" });
  const r = await fetch(`/api/github/diff?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Diff failed (${r.status})`);
  return payload;
}

export async function fetchGitStatus() {
  const r = await fetch("/api/git/status");
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Git status failed (${r.status})`);
  return payload;
}

export async function switchGitBranch(branch, { stashIfDirty = false, refreshGraph = true } = {}) {
  const r = await fetch("/api/git/switch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      branch: branch || "",
      stashIfDirty: Boolean(stashIfDirty),
      refreshGraph: Boolean(refreshGraph),
    }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Switch branch failed (${r.status})`);
  return payload;
}

export async function gitStash({ message, includeUntracked = true } = {}) {
  const r = await fetch("/api/git/stash", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, includeUntracked }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Stash failed (${r.status})`);
  return payload;
}

export async function gitFetch({ prune = true } = {}) {
  const r = await fetch("/api/git/fetch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prune }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Fetch failed (${r.status})`);
  return payload;
}

export async function gitRebase({ onto } = {}) {
  const r = await fetch("/api/git/rebase", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ onto: onto || undefined }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || payload.hint || `Rebase failed (${r.status})`);
  return payload;
}

export async function fetchFileLog(path, limit = 20) {
  const q = new URLSearchParams({ path: path || "", limit: String(limit) });
  const r = await fetch(`/api/git/file-log?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `File log failed (${r.status})`);
  return payload;
}

export async function fetchGitActivity(path = "", { days = 30, buckets = 12 } = {}) {
  const q = new URLSearchParams({
    path: path || "",
    days: String(days),
    buckets: String(buckets),
  });
  const r = await fetch(`/api/git/activity?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Git activity failed (${r.status})`);
  return payload;
}

export async function fetchFileAtCommit(path, commit) {
  const q = new URLSearchParams({ path: path || "", commit: commit || "" });
  const r = await fetch(`/api/git/file-show?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `File show failed (${r.status})`);
  return payload;
}

export async function saveGraphCache() {
  const r = await fetch("/api/graphs/cache", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Cache graph failed (${r.status})`);
  return payload;
}

export async function restoreGraphCache({ preferCache = true } = {}) {
  const r = await fetch("/api/graphs/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ preferCache }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Restore graph failed (${r.status})`);
  return payload;
}

export async function importChats({ source, path = "", limit = 20, transcriptsDir, apiKey, project } = {}) {
  const r = await fetch("/api/chats/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source, path, limit, transcriptsDir, apiKey, project }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Chat import failed (${r.status})`);
  return payload;
}

export async function validateLangsmith({ apiKey, project } = {}) {
  const r = await fetch("/api/langsmith/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey, project }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `LangSmith validate failed (${r.status})`);
  return payload;
}

export async function fetchSnapshots() {
  const r = await fetch("/api/snapshots");
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Snapshots failed (${r.status})`);
  return payload.snapshots || [];
}

export async function createSnapshot(name) {
  const r = await fetch("/api/snapshots", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Create snapshot failed (${r.status})`);
  return payload;
}

export async function compareSnapshots(a, b) {
  const q = new URLSearchParams({ a: a || "", b: b || "" });
  const r = await fetch(`/api/snapshots/compare?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Compare failed (${r.status})`);
  return payload;
}

export async function deleteSnapshot(id) {
  const r = await fetch("/api/snapshots/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Delete snapshot failed (${r.status})`);
  return payload;
}

export async function fetchWorkspaces() {
  const r = await fetch("/api/workspaces");
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Workspaces failed (${r.status})`);
  return payload;
}

export async function openWorkspace(root, { regenerate = false } = {}) {
  const r = await fetch("/api/workspaces/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ root, regenerate }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Open repo failed (${r.status})`);
  return payload;
}
