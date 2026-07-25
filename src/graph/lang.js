/** Shared language / filetype buckets for graph bars and Overview legend. */

export const LANG_LABELS = {
  js: "JS",
  ts: "TS",
  py: "Python",
  rs: "Rust",
  go: "Go",
  css: "CSS",
  html: "HTML",
  shell: "Shell",
  data: "JSON",
  doc: "Docs",
  img: "Images",
  other: "Other",
};

/** Hex fills matching `.node-lang.is-*` / Overview legend (mockup palette). */
export const LANG_COLORS = {
  js: "#ca8a04",
  ts: "#4299e1",
  py: "#38b2ac",
  rs: "#ed8936",
  go: "#0e7490",
  css: "#9f7aea",
  html: "#fc8181",
  shell: "#4fd1c5",
  data: "#ecc94b",
  doc: "#a0aec0",
  img: "#ed64a6",
  other: "#718096",
};

export function langFromName(name = "") {
  const ext = String(name).includes(".") ? String(name).split(".").pop().toLowerCase() : "";
  if (["js", "jsx", "mjs", "cjs"].includes(ext)) return "js";
  if (["ts", "tsx"].includes(ext)) return "ts";
  if (["py"].includes(ext)) return "py";
  if (["rs"].includes(ext)) return "rs";
  if (["go"].includes(ext)) return "go";
  if (["css", "scss"].includes(ext)) return "css";
  if (["html", "htm", "svg"].includes(ext)) return "html";
  if (["sh", "bash", "zsh", "ps1", "bat", "cmd"].includes(ext)) return "shell";
  if (["json", "toml", "yaml", "yml"].includes(ext)) return "data";
  if (["md", "mdx", "txt"].includes(ext)) return "doc";
  if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "img";
  return ext ? "other" : "";
}

/**
 * Count files by language bucket under a tree node.
 * Returns { counts: Record<lang, number>, files, dirs, totalFiles }.
 */
export function langCounts(node) {
  const counts = Object.create(null);
  let files = 0;
  let dirs = 0;

  function walk(n) {
    if (!n) return;
    if (n.kind === "file") {
      files += 1;
      const lang = langFromName(n.name) || "other";
      counts[lang] = (counts[lang] || 0) + 1;
      return;
    }
    if (n.kind === "dir") {
      dirs += 1;
      for (const c of n.children || []) walk(c);
    }
  }

  if (node?.kind === "file") {
    walk(node);
  } else if (node?.kind === "dir") {
    for (const c of node.children || []) walk(c);
  }

  return { counts, files, dirs, totalFiles: files };
}

/** Sorted segments with pct for stacked bars / legends (largest first). */
export function langSegments(counts, { minPct = 0 } = {}) {
  const entries = Object.entries(counts || {}).filter(([, n]) => n > 0);
  const total = entries.reduce((s, [, n]) => s + n, 0);
  if (!total) return [];
  const segs = entries
    .map(([lang, n]) => ({
      lang,
      count: n,
      pct: (n / total) * 100,
      label: LANG_LABELS[lang] || lang,
      color: LANG_COLORS[lang] || LANG_COLORS.other,
    }))
    .sort((a, b) => b.count - a.count);
  return segs.filter((s) => s.pct >= minPct || segs.length <= 6);
}

/** Dominant language bucket for a file or directory (largest share). */
export function dominantLang(node) {
  if (!node) return "";
  if (node.kind === "file") return langFromName(node.name) || "other";
  const segs = langSegments(langCounts(node).counts);
  return segs[0]?.lang || "";
}

export function formatDirStats(counts) {
  const d = counts?.dirs ?? 0;
  const f = counts?.files ?? 0;
  const loc = counts?.loc;
  const parts = [
    `${d} dir${d === 1 ? "" : "s"}`,
    `${f} file${f === 1 ? "" : "s"}`,
  ];
  if (loc != null && Number(loc) > 0) {
    parts.push(`${Number(loc).toLocaleString()} loc`);
  }
  return parts.join("  ");
}
