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
