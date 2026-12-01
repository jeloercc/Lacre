#!/usr/bin/env node
// Serves web/out for the Playwright run with the generated security headers in test mode (addition H):
// the fork's RPC is added to connect-src, and HSTS and upgrade-insecure-requests are left out because
// everything runs over plain http on this machine. No new dependency: node:http only.
//
//   node e2e/serve.mjs 4519
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { OUT_DIR, inlineHashes, securityHeaders } from "../../tools/csp-headers.mjs";

const FORK_RPC = "http://127.0.0.1:8555";
const port = Number(process.argv[2] ?? 4519);
const headers = securityHeaders(inlineHashes(OUT_DIR), { test: true, extraConnectSrc: [FORK_RPC] });
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

/** The file for a URL path, like Vercel's cleanUrls; undefined if none. Never leaves web/out. */
function resolve(pathname) {
  const base = normalize(join(OUT_DIR, decodeURIComponent(pathname)));
  if (!base.startsWith(OUT_DIR)) return undefined;
  for (const candidate of [base, `${base}.html`, join(base, "index.html")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

createServer((req, res) => {
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  const found = resolve(pathname);
  const file = found ?? join(OUT_DIR, "404.html");
  res.statusCode = found ? 200 : 404;
  for (const [name, value] of headers) res.setHeader(name, value);
  res.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
  res.end(readFileSync(file));
}).listen(port, "localhost", () => console.log(`Serving web/out on http://localhost:${port}`));
