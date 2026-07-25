import { useMemo } from "react";
import { marked } from "marked";

marked.setOptions({
  gfm: true,
  breaks: true,
});

/**
 * Render note / overview markdown to HTML (GFM + soft line breaks).
 */
export default function MarkdownBody({ source = "", className = "" }) {
  const html = useMemo(() => {
    const text = String(source || "");
    if (!text.trim()) return "";
    try {
      return marked.parse(text, { async: false });
    } catch {
      return "";
    }
  }, [source]);

  if (!html) {
    return <p className={`markdown-body is-empty ${className}`.trim()}>(empty)</p>;
  }

  return (
    <div
      className={`markdown-body ${className}`.trim()}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
