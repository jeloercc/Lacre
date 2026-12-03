#!/usr/bin/env node
// Builds the web app's security headers from the static export in web/out and writes web/vercel.json.
// The CSP allows inline scripts and styles only by sha256 hash: Next.js puts its bootstrap and page data
// in inline <script> tags, and a static export can't use nonces. The build is deterministic
// (next.config.ts fixes the build id), so the committed vercel.json matches every clean build.
//
//   node tools/csp-headers.mjs           # regenerate web/vercel.json from web/out (after `next build`)
//   node tools/csp-headers.mjs --check   # exit 1 if web/vercel.json is stale (part of `pnpm build`)
//
// Both refuse an export that references a local RPC: vercel.json is for the production build only,
// and a dev or test build (web/build-env.ts) may point the app at the local fork.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const OUT_DIR = join(root, "web/out");
export const VERCEL_JSON = join(root, "web/vercel.json");

/** The only RPC the production app talks to. web/test/csp.test.mjs checks it equals aevumTestnet's RPC. */
export const AEVUM_RPC = "https://rpc-test.qday.info";

const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
const INLINE_STYLE = /<style[^>]*>([\s\S]*?)<\/style>/g;

/** Every .html file under `dir`, sorted. */
export function htmlFiles(dir) {
  return readdirSync(dir)
    .flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return htmlFiles(path);
      return name.endsWith(".html") ? [path] : [];
    })
    .sort();
}

// A local RPC URL (the fork, anvil, a dev server). Not the bare word: URL-parsing library code says "localhost".
const LOCAL_RPC = /https?:\/\/(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|0\.0\.0\.0|\[::1\])(?![\w.-])/;

/** Files under `dir` (relative paths, sorted) that reference a local RPC URL. */
export function localRpcReferences(dir, prefix = "") {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return localRpcReferences(path, `${prefix}${name}/`);
      return LOCAL_RPC.test(readFileSync(path, "latin1")) ? [`${prefix}${name}`] : [];
    });
}

const sha256 = (text) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

/** Every inline script and style in the export, as CSP hash sources (sorted, no duplicates). */
export function inlineHashes(outDir = OUT_DIR) {
  if (!existsSync(outDir)) throw new Error(`Missing ${outDir}. Run \`pnpm --filter web exec next build\` first.`);
  const scripts = new Set();
  const styles = new Set();
  for (const file of htmlFiles(outDir)) {
    const html = readFileSync(file, "utf8");
    for (const [, body] of html.matchAll(INLINE_SCRIPT)) scripts.add(sha256(body));
    for (const [, body] of html.matchAll(INLINE_STYLE)) styles.add(sha256(body));
  }
  return { scripts: [...scripts].sort(), styles: [...styles].sort() };
}

/**
 * The Content-Security-Policy value. `test` adds a local RPC to connect-src and drops
 * upgrade-insecure-requests, because the Playwright run serves the app and the fork over plain http.
 */
export function contentSecurityPolicy({ scripts, styles }, { test = false, extraConnectSrc = [] } = {}) {
  const directives = [
    ["default-src", "'none'"],
    ["script-src", "'self'", ...scripts],
    ["style-src", "'self'", ...styles],
    ["img-src", "'self'"],
    ["font-src", "'self'"],
    ["connect-src", "'self'", AEVUM_RPC, ...(test ? extraConnectSrc : [])],
    ["manifest-src", "'self'"],
    ["base-uri", "'none'"],
    ["form-action", "'none'"],
    ["frame-ancestors", "'none'"],
    ["object-src", "'none'"],
    // No require-trusted-types-for 'script': tried (security review 7) and removed, because the Next.js
    // runtime assigns script URLs for its chunks without a Trusted Types policy, and the browser blocks them.
    ...(test ? [] : [["upgrade-insecure-requests"]]),
  ];
  return directives.map((d) => d.join(" ")).join("; ");
}

/** Every security header, as [name, value] pairs. HSTS is left out of the plain-http test server. */
export function securityHeaders(hashes, options = {}) {
  return [
    ["Content-Security-Policy", contentSecurityPolicy(hashes, options)],
    [
      "Permissions-Policy",
      "publickey-credentials-create=(self), publickey-credentials-get=(self), camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    ],
    ...(options.test ? [] : [["Strict-Transport-Security", "max-age=63072000; includeSubDomains"]]),
    ["X-Content-Type-Options", "nosniff"],
    ["Referrer-Policy", "no-referrer"],
    ["Cross-Origin-Opener-Policy", "same-origin"],
    ["Cross-Origin-Resource-Policy", "same-origin"],
    ["X-Frame-Options", "DENY"],
  ];
}

/**
 * vercel.json for the static export. One header set for every path: Vercel serves 404.html at any
 * path, so the CSP carries the hashes of every page (all of them our own build's scripts).
 */
export function vercelConfig(outDir = OUT_DIR) {
  const headers = securityHeaders(inlineHashes(outDir)).map(([key, value]) => ({ key, value }));
  // buildCommand: a build on Vercel runs the checked build (stale CSP hashes or a local RPC fail it).
  // git.deploymentEnabled false: deploys are built here and uploaded with `vercel deploy --prebuilt`; if a
  // Git repository is ever connected to the project, a push still deploys nothing (defense in depth).
  const config = {
    buildCommand: "pnpm build",
    cleanUrls: true,
    trailingSlash: false,
    git: { deploymentEnabled: false },
    headers: [{ source: "/(.*)", headers }],
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

function main() {
  const local = localRpcReferences(OUT_DIR);
  if (local.length > 0) {
    console.error(`web/out references a local RPC (${local.join(", ")}): not a production build. Run \`pnpm --filter web build\`.`);
    process.exit(1);
  }
  const generated = vercelConfig();
  if (process.argv.includes("--check")) {
    const committed = existsSync(VERCEL_JSON) ? readFileSync(VERCEL_JSON, "utf8") : "";
    if (committed !== generated) {
      console.error("web/vercel.json does not match this build's inline scripts. Run `node tools/csp-headers.mjs` and commit it.");
      process.exit(1);
    }
    console.log("web/vercel.json matches the build.");
    return;
  }
  writeFileSync(VERCEL_JSON, generated);
  console.log(`Wrote ${VERCEL_JSON}.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
