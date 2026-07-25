#!/usr/bin/env node
/**
 * Optional HTTP sidecar for Zilliz claude-context.
 *
 *   npm i @zilliz/claude-context-core   # once, in this repo or globally
 *   set OPENAI_API_KEY=...
 *   set MILVUS_TOKEN=...                # or MILVUS_ADDRESS for local Milvus
 *   node scripts/claude_context_sidecar.mjs
 *
 * Endpoints:
 *   GET  /status?path=
 *   POST /index   { path, force?, openai_api_key?, milvus_* }
 *   POST /search  { path, query, limit? }
 */
import http from "node:http";
import { pathToFileURL } from "node:url";

const PORT = Number(process.env.CLAUDE_CONTEXT_PORT || 8777);
const state = { indexed: new Map() }; // path -> { at, ok, error }

async function loadCore() {
  try {
    return await import("@zilliz/claude-context-core");
  } catch {
    return null;
  }
}

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8") || "{}";
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const corePromise = loadCore();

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
  const core = await corePromise;

  if (req.method === "GET" && url.pathname === "/status") {
    const path = url.searchParams.get("path") || "";
    const entry = state.indexed.get(path);
    return send(res, 200, {
      ready: Boolean(core && entry?.ok),
      indexed: Boolean(entry?.ok),
      installed: Boolean(core),
      error: core
        ? entry?.error || null
        : "Install @zilliz/claude-context-core (npm i @zilliz/claude-context-core)",
      hint: core
        ? entry?.ok
          ? "Indexed — semantic search ready"
          : "Call POST /index with the repo path"
        : "npm i @zilliz/claude-context-core && restart this sidecar",
    });
  }

  if (req.method === "POST" && url.pathname === "/index") {
    if (!core) {
      return send(res, 503, {
        ok: false,
        error: "Missing @zilliz/claude-context-core",
      });
    }
    try {
      const body = await readJson(req);
      const path = body.path;
      if (!path) return send(res, 400, { ok: false, error: "path required" });
      if (body.openai_api_key) process.env.OPENAI_API_KEY = body.openai_api_key;
      if (body.milvus_token) process.env.MILVUS_TOKEN = body.milvus_token;
      if (body.milvus_address) process.env.MILVUS_ADDRESS = body.milvus_address;

      const ContextClass =
        core.Context || core.ClaudeContext || core.default?.Context || core.default;
      if (!ContextClass) {
        return send(res, 500, {
          ok: false,
          error: "claude-context-core API shape changed — update sidecar",
        });
      }
      const ctx = typeof ContextClass === "function" ? new ContextClass() : ContextClass;
      const indexFn =
        ctx.indexCodebase?.bind(ctx) ||
        ctx.index?.bind(ctx) ||
        core.indexCodebase;
      if (!indexFn) {
        return send(res, 500, { ok: false, error: "No indexCodebase() on core package" });
      }
      const stats = await indexFn(path, () => {});
      state.indexed.set(path, { at: Date.now(), ok: true, stats });
      return send(res, 200, { ok: true, indexed: true, stats: stats || null });
    } catch (e) {
      return send(res, 500, { ok: false, error: String(e?.message || e) });
    }
  }

  if (req.method === "POST" && url.pathname === "/search") {
    if (!core) {
      return send(res, 503, { ok: false, error: "Missing @zilliz/claude-context-core", results: [] });
    }
    try {
      const body = await readJson(req);
      const path = body.path;
      const query = body.query;
      const limit = Math.min(50, Math.max(1, Number(body.limit) || 10));
      if (!path || !query) {
        return send(res, 400, { ok: false, error: "path and query required", results: [] });
      }
      const ContextClass =
        core.Context || core.ClaudeContext || core.default?.Context || core.default;
      const ctx = typeof ContextClass === "function" ? new ContextClass() : ContextClass;
      const searchFn =
        ctx.semanticSearch?.bind(ctx) ||
        ctx.search?.bind(ctx) ||
        core.semanticSearch;
      if (!searchFn) {
        return send(res, 500, { ok: false, error: "No semanticSearch() on core package", results: [] });
      }
      const results = await searchFn(path, query, limit);
      return send(res, 200, {
        ok: true,
        results: Array.isArray(results) ? results : results?.results || [],
      });
    } catch (e) {
      return send(res, 500, { ok: false, error: String(e?.message || e), results: [] });
    }
  }

  send(res, 404, { error: "not found" });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`claude-context sidecar on http://127.0.0.1:${PORT}`);
  console.log(`core module: resolve via dynamic import @zilliz/claude-context-core`);
});
