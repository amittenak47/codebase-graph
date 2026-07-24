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

export async function saveNotes(notes) {
  const r = await fetch("/api/notes", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ notes }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Save notes failed (${r.status})`);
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

export async function fetchChats() {
  const r = await fetch("/api/chats");
  if (!r.ok) {
    const fallback = await fetch("/chats.json");
    if (!fallback.ok) return { byPath: {} };
    return fallback.json();
  }
  const payload = await r.json();
  return payload.chats ?? payload;
}

export async function saveChats(chats) {
  const r = await fetch("/api/chats", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chats }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `Save chats failed (${r.status})`);
  return payload;
}

/** Proxy chat completion through the local server (avoids browser CORS). */
export async function chatCompletion({ provider, baseUrl, apiKey, model, messages }) {
  const r = await fetch("/api/llm/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, baseUrl, apiKey, model, messages }),
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `LLM request failed (${r.status})`);
  return payload;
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

export async function fetchCrgTrace(symbol) {
  const q = new URLSearchParams({ symbol: symbol || "" });
  const r = await fetch(`/api/crg/trace?${q}`);
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(payload.error || `CRG trace failed (${r.status})`);
  return payload;
}
