/**
 * Display helpers for AI chat threads (Cursor / LangSmith / local).
 * Tolerates legacy imports that stringified Cursor `{message:{content:[...]}}` blobs.
 */

const TS_RE = /<timestamp>\s*([\s\S]*?)\s*<\/timestamp>/i;
const QUERY_RE = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/i;
const THINK_TAG_RE = /<think\b[^>]*>([\s\S]*?)<\/think>/gi;

export function extractTimestamp(text) {
  if (!text || typeof text !== "string") return null;
  const m = text.match(TS_RE);
  return m ? m[1].trim() : null;
}

export function cleanUserText(text) {
  if (!text || typeof text !== "string") return "";
  const q = text.match(QUERY_RE);
  if (q) return q[1].trim();
  return text.replace(TS_RE, "").trim() || text.trim();
}

function tryParseJson(str) {
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

/** Best-effort parse of Python dict repr used by the old importer (`str(dict)`). */
function tryParsePythonish(str) {
  if (!str || typeof str !== "string") return null;
  const t = str.trim();
  if (!(t.startsWith("{") || t.startsWith("["))) return null;
  // Only attempt when it looks like the old Cursor dump.
  if (!/['"]content['"]\s*:/.test(t) && !/['"]type['"]\s*:/.test(t)) return null;
  try {
    const asJson = t
      .replace(/\bNone\b/g, "null")
      .replace(/\bTrue\b/g, "true")
      .replace(/\bFalse\b/g, "false")
      .replace(/'/g, '"');
    return JSON.parse(asJson);
  } catch {
    return null;
  }
}

/** Recover text/tools from legacy `str(dict)` Cursor dumps (may contain apostrophes). */
function recoverLegacyCursorDump(str) {
  const texts = [];
  const tools = [];
  if (!str || typeof str !== "string") return null;
  if (!str.includes("type") || !str.includes("content")) return null;

  const readQuoted = (s, start) => {
    const q = s[start];
    if (q !== "'" && q !== '"') return null;
    let i = start + 1;
    let out = "";
    while (i < s.length) {
      const ch = s[i];
      if (ch === "\\" && i + 1 < s.length) {
        out += s[i + 1];
        i += 2;
        continue;
      }
      if (ch === q) return { value: out, end: i + 1 };
      out += ch;
      i += 1;
    }
    return null;
  };

  const findKey = (s, from, key) => {
    const a = s.indexOf(`'${key}'`, from);
    const b = s.indexOf(`"${key}"`, from);
    if (a < 0) return b;
    if (b < 0) return a;
    return Math.min(a, b);
  };

  let pos = 0;
  while (pos < str.length) {
    const typeAt = findKey(str, pos, "type");
    if (typeAt < 0) break;
    const colon = str.indexOf(":", typeAt);
    if (colon < 0) break;
    let i = colon + 1;
    while (i < str.length && /\s/.test(str[i])) i += 1;
    const typeVal = readQuoted(str, i);
    if (!typeVal) {
      pos = typeAt + 1;
      continue;
    }
    const ptype = typeVal.value;
    if (ptype === "text") {
      const textKey = findKey(str, typeVal.end, "text");
      if (textKey >= 0) {
        let j = str.indexOf(":", textKey) + 1;
        while (j < str.length && /\s/.test(str[j])) j += 1;
        const textVal = readQuoted(str, j);
        if (textVal?.value) texts.push(textVal.value);
        pos = textVal ? textVal.end : typeVal.end;
        continue;
      }
    } else if (ptype === "tool_use") {
      const nameKey = findKey(str, typeVal.end, "name");
      let name = "tool";
      let next = typeVal.end;
      if (nameKey >= 0) {
        let j = str.indexOf(":", nameKey) + 1;
        while (j < str.length && /\s/.test(str[j])) j += 1;
        const nameVal = readQuoted(str, j);
        if (nameVal) {
          name = nameVal.value;
          next = nameVal.end;
        }
      }
      // Capture a compact input slice if present (object start)
      let input = undefined;
      const inputKey = findKey(str, next, "input");
      if (inputKey >= 0) {
        const brace = str.indexOf("{", inputKey);
        if (brace >= 0) {
          let depth = 0;
          let k = brace;
          for (; k < str.length; k++) {
            if (str[k] === "{") depth += 1;
            else if (str[k] === "}") {
              depth -= 1;
              if (depth === 0) {
                input = str.slice(brace, k + 1);
                next = k + 1;
                break;
              }
            }
          }
        }
      }
      tools.push({ name, input });
      pos = next;
      continue;
    }
    pos = typeVal.end;
  }

  if (!texts.length && !tools.length) return null;
  return { text: texts.join("\n\n").trim(), tools, meta: { recovered: true } };
}

function partsFromContent(content) {
  const texts = [];
  const tools = [];
  const meta = {};

  if (content == null) return { text: "", tools, meta };
  if (typeof content === "string") {
    const parsed = tryParseJson(content) || tryParsePythonish(content);
    if (parsed != null) return partsFromContent(parsed);
    const recovered = recoverLegacyCursorDump(content);
    if (recovered) return recovered;
    return { text: content, tools, meta };
  }
  if (typeof content === "object" && !Array.isArray(content)) {
    if (Array.isArray(content.content) || typeof content.content === "string") {
      return partsFromContent(content.content);
    }
    if (content.type === "text" || content.text) {
      return partsFromContent([content]);
    }
    meta.unparsed = content;
    return { text: "", tools, meta };
  }
  if (!Array.isArray(content)) {
    return { text: String(content), tools, meta };
  }

  for (const part of content) {
    if (typeof part === "string") {
      if (part.trim()) texts.push(part.trim());
      continue;
    }
    if (!part || typeof part !== "object") continue;
    const ptype = part.type;
    if (ptype === "text" || (part.text && ptype !== "tool_use" && ptype !== "tool_result")) {
      if (part.text) texts.push(String(part.text));
      else if (part.content) texts.push(String(part.content));
    } else if (ptype === "tool_use" || (part.name && part.input != null)) {
      tools.push({
        id: part.id,
        name: part.name || "tool",
        input: part.input ?? part.arguments,
      });
    } else if (ptype === "tool_result") {
      tools.push({
        id: part.tool_use_id || part.id,
        name: part.name || "tool_result",
        output: part.content ?? part.output ?? part.result,
        isResult: true,
      });
    } else if (ptype === "thinking") {
      const think = part.thinking || part.text || part.content;
      if (think) {
        if (!Array.isArray(meta.thinking)) meta.thinking = [];
        meta.thinking.push(String(think).slice(0, 4000));
      }
    } else {
      if (!Array.isArray(meta.extraParts)) meta.extraParts = [];
      meta.extraParts.push(part);
    }
  }
  return { text: texts.join("\n\n").trim(), tools, meta };
}

const REDACTED_RE = /^\s*\[REDACTED\]\s*$/i;
const REDACTED_TOKEN_RE = /\[REDACTED\]/gi;

function isDisplayableText(text) {
  if (!text || typeof text !== "string") return false;
  const t = text.trim();
  if (!t) return false;
  if (REDACTED_RE.test(t)) return false;
  return true;
}

/**
 * Cursor agent transcripts often insert literal `[REDACTED]` where content was
 * stripped (secrets / privacy). Drop those placeholders for display.
 */
export function scrubRedacted(text) {
  if (!text || typeof text !== "string") return "";
  return text
    .replace(/^[ \t]*\[REDACTED\][ \t]*$/gim, "")
    .replace(REDACTED_TOKEN_RE, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Normalize a stored message into display blocks.
 * Returns { role, text, at, tools, meta, name, reasoning }
 */
export function normalizeMessage(msg) {
  if (!msg || typeof msg !== "object") {
    return { role: "assistant", text: "", at: null, tools: [], meta: {}, name: "", reasoning: [] };
  }

  if (msg.role === "tool" || msg.tool) {
    const tool = msg.tool || {
      name: msg.name || "tool",
      input: msg.input,
      output: msg.output,
      id: msg.id,
    };
    return {
      role: "tool",
      text: msg.content || "",
      at: msg.at || null,
      tools: [tool],
      meta: msg.meta || {},
      name: tool.name || msg.name || "tool",
      reasoning: [],
    };
  }

  const { text: rawText, tools: parsedTools, meta: parsedMeta } = partsFromContent(msg.content);
  let text = rawText;
  const at = msg.at || extractTimestamp(text);
  if (msg.role === "user") text = cleanUserText(text);
  else text = text.replace(TS_RE, "").trim() || text;

  const tools = Array.isArray(msg.tools) && msg.tools.length ? msg.tools : parsedTools;
  const meta = { ...(parsedMeta || {}), ...(msg.meta || {}) };
  const reasoning = Array.isArray(meta.thinking)
    ? meta.thinking.map(String).filter(Boolean)
    : meta.thinking
      ? [String(meta.thinking)]
      : [];

  text = scrubRedacted(text);
  const peeled = [];
  if (typeof text === "string" && /<think\b/i.test(text)) {
    THINK_TAG_RE.lastIndex = 0;
    text = text
      .replace(THINK_TAG_RE, (_, inner) => {
        const t = String(inner || "").trim();
        if (t) peeled.push(t);
        return "";
      })
      .trim();
  }

  return {
    role: msg.role || "assistant",
    text: isDisplayableText(text) ? text : "",
    at,
    tools: Array.isArray(tools) ? tools : [],
    meta,
    name: msg.name || "",
    pinned: Boolean(msg.pinned),
    reasoning: [...reasoning, ...peeled].map(scrubRedacted).filter(isDisplayableText),
  };
}

/** Expand one stored message into visual bubbles (text + tool minis + reasoning). */
export function expandMessageBlocks(msg) {
  const n = normalizeMessage(msg);
  const blocks = [];

  if (n.role === "tool") {
    blocks.push({
      kind: "tool",
      role: "tool",
      name: n.name || n.tools[0]?.name || "tool",
      tool: n.tools[0] || { name: n.name || "tool" },
      at: n.at,
      meta: n.meta,
    });
    return blocks;
  }

  // Prefer explicit chronological parts when the importer stored them
  // (bubble import: thinking → text → tool as separate messages; or content parts).
  const orderedParts = Array.isArray(msg.parts) ? msg.parts : null;
  if (orderedParts && orderedParts.length) {
    for (const part of orderedParts) {
      if (!part || typeof part !== "object") continue;
      const kind = part.kind || part.type;
      if (kind === "thinking" || kind === "reasoning") {
        const think = scrubRedacted(String(part.text || part.thinking || ""));
        if (!isDisplayableText(think)) continue;
        blocks.push({ kind: "reasoning", role: "assistant", text: think, at: part.at || n.at, meta: {} });
      } else if (kind === "tool") {
        const tool = part.tool || part;
        if (!tool || typeof tool !== "object") continue;
        blocks.push({
          kind: "tool",
          role: "tool",
          name: tool.name || "tool",
          tool,
          at: part.at || n.at,
          meta: {},
        });
      } else if (kind === "text" || part.text) {
        const text = scrubRedacted(String(part.text || ""));
        if (!isDisplayableText(text) && !n.pinned) continue;
        blocks.push({
          kind: "text",
          role: n.role,
          text,
          at: part.at || n.at,
          meta: n.meta,
          pinned: n.pinned,
        });
      }
    }
    if (blocks.length) return blocks;
  }

  // Default: reasoning, then visible text, then tools (JSONL / local chat shape).
  for (const think of n.reasoning || []) {
    if (!isDisplayableText(think)) continue;
    blocks.push({
      kind: "reasoning",
      role: "assistant",
      text: think,
      at: n.at,
      meta: {},
    });
  }

  // Never emit an empty ASSISTANT shell — tool-only turns become tool cards.
  if (isDisplayableText(n.text) || n.pinned) {
    blocks.push({
      kind: "text",
      role: n.role,
      text: n.text || "",
      at: n.at,
      meta: n.meta,
      pinned: n.pinned,
      toolsAttached: n.tools.length,
    });
  }

  for (const tool of n.tools || []) {
    if (!tool || typeof tool !== "object") continue;
    blocks.push({
      kind: "tool",
      role: "tool",
      name: tool.name || "tool",
      tool,
      at: n.at,
      meta: {},
    });
  }

  return blocks;
}

/**
 * Group Cursor-style multi-assistant JSONL events into user turns for display.
 * Consecutive assistant/tool messages after a user message become one turn.
 */
export function groupMessagesForDisplay(messages = []) {
  const turns = [];
  let current = null;

  const pushCurrent = () => {
    if (current) turns.push(current);
    current = null;
  };

  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const role = msg.role || "assistant";

    if (role === "user" || role === "system") {
      pushCurrent();
      const n = normalizeMessage(msg);
      turns.push({
        kind: "user-turn",
        role,
        at: n.at,
        blocks: expandMessageBlocks(msg),
        pinned: n.pinned,
      });
      continue;
    }

    // assistant / tool → fold into an assistant turn
    if (!current || current.kind !== "assistant-turn") {
      pushCurrent();
      current = {
        kind: "assistant-turn",
        role: "assistant",
        at: null,
        blocks: [],
      };
    }
    const n = normalizeMessage(msg);
    if (!current.at && n.at) current.at = n.at;
    const expanded = expandMessageBlocks(msg);
    for (const b of expanded) {
      if (!b.at && current.at) b.at = current.at;
      current.blocks.push(b);
    }
  }
  pushCurrent();

  // Inherit timestamp from previous user turn when assistants lack `at`
  let lastUserAt = null;
  for (const turn of turns) {
    if (turn.kind === "user-turn" && turn.at) lastUserAt = turn.at;
    if (turn.kind === "assistant-turn") {
      if (!turn.at && lastUserAt) turn.at = lastUserAt;
      for (const b of turn.blocks) {
        if (!b.at && turn.at) b.at = turn.at;
      }
    }
  }

  return turns.filter((t) => (t.blocks || []).length > 0);
}

export function formatTs(ts) {
  if (!ts) return "";
  // Already a human Cursor timestamp string
  if (typeof ts === "string" && /[A-Za-z]{3},/.test(ts) && !/^\d{4}-/.test(ts)) {
    return ts.replace(/\s*\(UTC[^)]*\)\s*$/, "").trim();
  }
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function threadSourceKey(thread) {
  const s = (thread?.source || "app").toLowerCase();
  if (s === "cursor") return "cursor";
  if (s === "langsmith") return "langsmith";
  if (s === "app" || !thread?.source) return "local";
  return s;
}

export function threadDisplayTitle(thread) {
  if (!thread) return "Thread";
  const raw = (thread.title || "").trim();
  // UUID-looking titles from old imports → prefer first user message
  const looksLikeId = /^[0-9a-f]{8}-[0-9a-f-]{16,}$/i.test(raw) || /^[0-9a-f]{12}$/i.test(raw);
  if (!looksLikeId && raw && raw !== "Imported Cursor thread" && raw !== "New thread") {
    return raw;
  }
  const msgs = thread.messages || [];
  for (const m of msgs) {
    if (m?.role !== "user") continue;
    const n = normalizeMessage(m);
    if (n.text) {
      const line = n.text.split(/\n/)[0].trim();
      if (line) return line.length > 64 ? `${line.slice(0, 64)}…` : line;
    }
  }
  return raw || "Thread";
}

export function threadTimestamp(thread) {
  if (!thread) return "";
  if (thread.updatedAt) return thread.updatedAt;
  if (thread.createdAt) return thread.createdAt;
  const msgs = thread.messages || [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const n = normalizeMessage(msgs[i]);
    if (n.at) return n.at;
  }
  return "";
}

/** Milliseconds for sorting; tolerates ISO and Cursor human date strings. */
export function threadTimeMs(thread) {
  const ts = threadTimestamp(thread);
  if (!ts) return 0;
  if (typeof ts === "number" && Number.isFinite(ts)) return ts;
  const ms = Date.parse(String(ts).replace(/\s*\(UTC[^)]*\)\s*$/, "").trim());
  return Number.isNaN(ms) ? 0 : ms;
}

/** Newest first; pinned threads stay on top. */
export function compareThreadsByDate(a, b) {
  const pinA = a?.pinned ? 1 : 0;
  const pinB = b?.pinned ? 1 : 0;
  if (pinA !== pinB) return pinB - pinA;
  return threadTimeMs(b) - threadTimeMs(a);
}

export function metaEntries(meta) {
  if (!meta || typeof meta !== "object") return [];
  const rows = [];
  const walk = (obj, prefix = "") => {
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v == null) continue;
      if (typeof v === "object" && !Array.isArray(v)) {
        walk(v, key);
      } else {
        rows.push({
          key,
          value: typeof v === "string" ? v : JSON.stringify(v, null, 2),
        });
      }
    }
  };
  walk(meta);
  return rows;
}

export function prettyJson(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Filter ids shown in the AI sidebar. */
export const THREAD_FILTERS = [
  { id: "all", label: "All" },
  { id: "local", label: "Local" },
  { id: "cursor", label: "Cursor" },
  { id: "langsmith", label: "LangSmith" },
];

export function filterThreads(threads, filterId) {
  if (!filterId || filterId === "all") return threads;
  return threads.filter((t) => threadSourceKey(t) === filterId);
}
