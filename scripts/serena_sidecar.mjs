#!/usr/bin/env node
/**
 * Minimal Serena refine sidecar (placeholder).
 *
 * Full Serena runs as MCP (`serena start-mcp-server`). This HTTP shim lets
 * codebase-graph call /status and /refine until a richer bridge exists.
 *
 *   node scripts/serena_sidecar.mjs
 *
 * Today /refine returns hits unchanged with refined=false unless SERENA_REFINE_HOOK
 * points at a custom module.
 */
import http from "node:http";

const PORT = Number(process.env.SERENA_PORT || 8778);

function send(res, code, obj) {
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    return res.end();
  }

  const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);

  if (req.method === "GET" && url.pathname === "/status") {
    return send(res, 200, {
      ready: true,
      mode: "passthrough",
      hint:
        "Passthrough refine sidecar. Point agents at Serena MCP for real LSP edits; " +
        "this endpoint keeps codebase-graph refine wiring alive.",
    });
  }

  if (req.method === "POST" && url.pathname === "/refine") {
    try {
      const body = await readJson(req);
      const hits = Array.isArray(body.hits) ? body.hits : [];
      // Passthrough — a future hook can resolve symbol ranges via LSP here.
      return send(res, 200, {
        ok: true,
        refined: false,
        results: hits.map((h) => ({ ...h, serena: { refined: false } })),
      });
    } catch (e) {
      return send(res, 400, { ok: false, error: String(e?.message || e), results: [] });
    }
  }

  send(res, 404, { error: "not found" });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`serena refine sidecar on http://127.0.0.1:${PORT}`);
});
