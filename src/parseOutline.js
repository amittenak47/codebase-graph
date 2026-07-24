import { languageFromPath } from "./notes";

/**
 * Lightweight structural outline: comments + defs (functions/classes/etc).
 * Not a full AST — good enough for Overview navigation across common languages.
 */

function lineEnds(content) {
  const lines = content.split(/\r?\n/);
  return lines;
}

function sliceLines(lines, startLine, endLine) {
  return lines.slice(Math.max(0, startLine - 1), Math.max(startLine - 1, endLine)).join("\n");
}

function matchBraceEnd(lines, startIdx) {
  let depth = 0;
  let seen = false;
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    for (const ch of line) {
      if (ch === "{") {
        depth++;
        seen = true;
      } else if (ch === "}") {
        depth--;
        if (seen && depth <= 0) return i;
      }
    }
    // Python-ish: stop at next top-level def if no braces on start line
    if (!seen && i > startIdx) break;
  }
  return seen ? lines.length - 1 : Math.min(lines.length - 1, startIdx + 40);
}

function matchIndentBlockEnd(lines, startIdx) {
  const start = lines[startIdx] || "";
  const indentMatch = start.match(/^(\s*)/);
  const base = indentMatch ? indentMatch[1].length : 0;
  let last = startIdx;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      last = i;
      continue;
    }
    const m = line.match(/^(\s*)/);
    const ind = m ? m[1].length : 0;
    if (ind <= base && !line.trim().startsWith("#") && !line.trim().startsWith("@")) {
      return last;
    }
    last = i;
  }
  return last;
}

function precedingDoc(lines, defIdx, style) {
  let i = defIdx - 1;
  const docLines = [];
  if (style === "python") {
    // skip decorators
    while (i >= 0 && lines[i].trim().startsWith("@")) i--;
    // blank
    while (i >= 0 && !lines[i].trim()) i--;
  }
  if (style === "rust" || style === "c" || style === "js") {
    while (i >= 0) {
      const t = lines[i].trim();
      if (style === "rust" && (t.startsWith("///") || t.startsWith("//!"))) {
        docLines.unshift(lines[i]);
        i--;
        continue;
      }
      if ((style === "c" || style === "js" || style === "rust") && (t.startsWith("/**") || t.startsWith("*") || t.startsWith("*/") || t.startsWith("//"))) {
        if (t.startsWith("//") && !t.startsWith("///") && style === "rust") break;
        docLines.unshift(lines[i]);
        i--;
        if (t.startsWith("/**") || t === "/**") break;
        continue;
      }
      if (!t) {
        i--;
        continue;
      }
      break;
    }
  }
  if (style === "python") {
    // inline docstring is after def — handled separately
    while (i >= 0) {
      const t = lines[i].trim();
      if (t.startsWith("#")) {
        docLines.unshift(lines[i]);
        i--;
        continue;
      }
      if (!t) {
        i--;
        continue;
      }
      break;
    }
  }
  const startLine = docLines.length ? defIdx - docLines.length + 1 : null;
  return {
    doc: docLines.join("\n").trim(),
    docStart: startLine,
    docEnd: docLines.length ? defIdx : null,
  };
}

function pythonDocstringAfter(lines, defIdx) {
  let i = defIdx + 1;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i >= lines.length) return { doc: "", end: defIdx };
  const t = lines[i].trim();
  const fence = t.startsWith('"""') ? '"""' : t.startsWith("'''") ? "'''" : null;
  if (!fence) return { doc: "", end: defIdx };
  if (t.length > 3 && t.endsWith(fence) && t !== fence) {
    return { doc: t.slice(3, -3).trim(), end: i };
  }
  const parts = [t.slice(3)];
  for (let j = i + 1; j < lines.length; j++) {
    const line = lines[j];
    if (line.includes(fence)) {
      parts.push(line.slice(0, line.indexOf(fence)));
      return { doc: parts.join("\n").trim(), end: j };
    }
    parts.push(line);
  }
  return { doc: parts.join("\n").trim(), end: lines.length - 1 };
}

const DEF_PATTERNS = {
  rust: [
    { kind: "function", re: /^(\s*)(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)/ },
    { kind: "struct", re: /^(\s*)(?:pub(?:\([^)]*\))?\s+)?struct\s+(\w+)/ },
    { kind: "enum", re: /^(\s*)(?:pub(?:\([^)]*\))?\s+)?enum\s+(\w+)/ },
    { kind: "trait", re: /^(\s*)(?:pub(?:\([^)]*\))?\s+)?trait\s+(\w+)/ },
    { kind: "impl", re: /^(\s*)impl(?:<[^>]*>)?\s+(?:(\w+)\s+for\s+)?(\w+)/ },
    { kind: "mod", re: /^(\s*)(?:pub\s+)?mod\s+(\w+)/ },
  ],
  python: [
    { kind: "class", re: /^(\s*)class\s+(\w+)/ },
    { kind: "function", re: /^(\s*)(?:async\s+)?def\s+(\w+)/ },
  ],
  javascript: [
    { kind: "class", re: /^(\s*)(?:export\s+)?(?:default\s+)?class\s+(\w+)/ },
    { kind: "function", re: /^(\s*)(?:export\s+)?(?:async\s+)?function\s*\*?\s+(\w+)/ },
    { kind: "function", re: /^(\s*)(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_]\w*)\s*=>/ },
    { kind: "function", re: /^(\s*)(?:async\s+)?(\w+)\s*\([^)]*\)\s*\{/ }, // method-ish
  ],
  go: [
    { kind: "function", re: /^func\s+(?:\([^)]+\)\s+)?(\w+)/ },
    { kind: "type", re: /^type\s+(\w+)/ },
  ],
  c: [
    { kind: "function", re: /^(?:[A-Za-z_][\w:\s\*&<>]*\s+)?([A-Za-z_]\w*)\s*\([^;]*\)\s*\{?\s*$/ },
    { kind: "class", re: /^(?:class|struct)\s+(\w+)/ },
  ],
  java: [
    { kind: "class", re: /^(\s*)(?:public\s+|private\s+|protected\s+)?(?:static\s+)?(?:final\s+)?(?:class|interface|enum)\s+(\w+)/ },
    { kind: "function", re: /^(\s*)(?:public\s+|private\s+|protected\s+)?(?:static\s+)?(?:final\s+)?[\w<>\[\]]+\s+(\w+)\s*\(/ },
  ],
};

function langFamily(lang) {
  if (lang === "rust") return "rust";
  if (lang === "python") return "python";
  if (lang === "javascript" || lang === "typescript") return "javascript";
  if (lang === "go") return "go";
  if (lang === "java" || lang === "kotlin") return "java";
  if (lang === "c" || lang === "cpp" || lang === "csharp") return "c";
  return "javascript";
}

function collectStandaloneComments(lines, defLineSet, family) {
  const entries = [];
  let i = 0;
  while (i < lines.length) {
    if (defLineSet.has(i + 1)) {
      i++;
      continue;
    }
    const t = lines[i].trim();
    let block = null;
    if (family === "python" && (t.startsWith('"""') || t.startsWith("'''"))) {
      const fence = t.startsWith('"""') ? '"""' : "'''";
      const start = i;
      if (t.length > 3 && t.endsWith(fence) && t !== fence) {
        block = { start: start + 1, end: start + 1, text: t.slice(3, -3).trim() };
        i++;
      } else {
        const parts = [t.slice(3)];
        i++;
        while (i < lines.length && !lines[i].includes(fence)) {
          parts.push(lines[i]);
          i++;
        }
        if (i < lines.length) {
          parts.push(lines[i].slice(0, lines[i].indexOf(fence)));
          block = { start: start + 1, end: i + 1, text: parts.join("\n").trim() };
          i++;
        }
      }
    } else if (t.startsWith("/*") || t.startsWith("/**")) {
      const start = i;
      const parts = [lines[i]];
      if (!t.includes("*/") || t === "/*" || t.startsWith("/**")) {
        i++;
        while (i < lines.length && !lines[i].includes("*/")) {
          parts.push(lines[i]);
          i++;
        }
        if (i < lines.length) parts.push(lines[i]);
      }
      block = {
        start: start + 1,
        end: i + 1,
        text: parts.join("\n").replace(/^\/\*\*?/, "").replace(/\*\/$/, "").replace(/^\s*\*/gm, "").trim(),
      };
      i++;
    } else if (
      (family === "rust" && (t.startsWith("///") || t.startsWith("//!"))) ||
      (t.startsWith("//") && t.length > 3)
    ) {
      const start = i;
      const parts = [];
      while (i < lines.length) {
        const tt = lines[i].trim();
        const ok =
          family === "rust"
            ? tt.startsWith("///") || tt.startsWith("//!")
            : tt.startsWith("//") && !tt.startsWith("///");
        if (!ok) break;
        parts.push(lines[i]);
        i++;
      }
      if (parts.length >= 2 || (family === "rust" && parts.length >= 1)) {
        block = {
          start: start + 1,
          end: start + parts.length,
          text: parts
            .map((l) => l.trim().replace(/^\/\/\/?!?\s?/, ""))
            .join("\n")
            .trim(),
        };
      }
      continue;
    } else if (family === "python" && t.startsWith("#") && t.length > 2) {
      const start = i;
      const parts = [];
      while (i < lines.length && lines[i].trim().startsWith("#")) {
        parts.push(lines[i]);
        i++;
      }
      if (parts.length >= 2) {
        block = {
          start: start + 1,
          end: start + parts.length,
          text: parts.map((l) => l.trim().replace(/^#\s?/, "")).join("\n").trim(),
        };
      }
      continue;
    } else {
      i++;
      continue;
    }
    if (block && block.text && block.text.length > 8) {
      entries.push({
        id: `comment-${block.start}`,
        kind: "comment",
        name: block.text.split("\n")[0].slice(0, 72) || "Comment",
        startLine: block.start,
        endLine: block.end,
        doc: block.text,
        code: sliceLines(lines, block.start, block.end),
      });
    }
  }
  return entries;
}

/**
 * @returns {{ entries: Array<{id, kind, name, startLine, endLine, doc, code}> }}
 */
export function parseFileOutline(content, path) {
  if (!content) return { entries: [] };
  const lang = languageFromPath(path);
  const family = langFamily(lang);
  const lines = lineEnds(content);
  const patterns = DEF_PATTERNS[family] || DEF_PATTERNS.javascript;
  const defs = [];
  const defLineSet = new Set();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const pat of patterns) {
      const m = line.match(pat.re);
      if (!m) continue;
      let name = m[2] || m[1] || m[3];
      if (pat.kind === "impl") name = m[2] && m[3] ? `${m[3]} for ${m[2]}` : m[3] || m[2] || m[1];
      if (!name || name === "if" || name === "for" || name === "while" || name === "switch") continue;

      let endIdx;
      if (family === "python") endIdx = matchIndentBlockEnd(lines, i);
      else endIdx = matchBraceEnd(lines, i);
      if (family === "python" && endIdx === i) endIdx = Math.min(lines.length - 1, i + 25);

      const { doc: preDoc } = precedingDoc(lines, i, family === "javascript" ? "js" : family);
      let doc = preDoc;
      if (family === "python") {
        const ds = pythonDocstringAfter(lines, i);
        if (ds.doc) doc = doc ? `${doc}\n\n${ds.doc}` : ds.doc;
      }

      const startLine = i + 1;
      const endLine = endIdx + 1;
      defLineSet.add(startLine);
      defs.push({
        id: `${pat.kind}-${startLine}-${name}`,
        kind: pat.kind,
        name,
        startLine,
        endLine,
        doc,
        code: sliceLines(lines, startLine, endLine),
      });
      break;
    }
  }

  const comments = collectStandaloneComments(lines, defLineSet, family);
  // Merge: comments that sit immediately above a def are already in doc — drop near-duplicates
  const defStarts = new Set(defs.map((d) => d.startLine));
  const filteredComments = comments.filter((c) => {
    for (let s = c.endLine + 1; s <= c.endLine + 2; s++) {
      if (defStarts.has(s)) return false;
    }
    return true;
  });

  const entries = [...filteredComments, ...defs].sort((a, b) => a.startLine - b.startLine);
  return { entries, language: lang, family };
}
