#!/usr/bin/env node
// Checks a deployed copy of the web app against this build: every path must carry exactly the security
// headers in the committed web/vercel.json (each once, no Report-Only CSP), and serve byte-for-byte the
// files in web/out, so the inline scripts the CSP hashes are the ones actually served. With --browser it
// also loads every page in Playwright's Chromium (Chrome for Testing) and reports any CSP violation or
// failed request. Prints one line per path and exits 1 on any difference.
//
//   node tools/check-live-headers.mjs --url https://<domain> [--browser]
//
// Run it after a production build of the deployed commit (`pnpm --filter web build`), so web/out and
// web/vercel.json are the ones that were deployed.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { OUT_DIR, VERCEL_JSON, htmlFiles } from "./csp-headers.mjs";

/** A path no page uses: Vercel must answer it with 404.html and status 404. */
export const MISSING_PATH = "/lacre-check-missing-path";
/**
 * A cleanUrls redirect. Vercel's generated routes answer these before the route that adds our headers,
 * so the 308 carries none of them; the check requires the status and Location, and reports the headers.
 */
export const REDIRECT_PATH = "/keys.html";
const REDIRECT_TARGET = "/keys";
const USAGE = "Usage: node tools/check-live-headers.mjs --url https://<domain> [--browser]";
const REPORT_ONLY = "content-security-policy-report-only";

/** The security headers of the committed web/vercel.json, as [name, value] pairs. */
export function expectedHeaders() {
  const config = JSON.parse(readFileSync(VERCEL_JSON, "utf8"));
  if (config.headers?.length !== 1 || config.headers[0].source !== "/(.*)") throw new Error("web/vercel.json: expected one header set for /(.*)");
  return config.headers[0].headers.map(({ key, value }) => [key, value]);
}

/** Every page, the missing path and one static script, each with the web/out file it must serve. */
export function sitePaths(outDir = OUT_DIR) {
  const pages = htmlFiles(outDir)
    .map((file) => relative(outDir, file))
    .filter((name) => !name.includes("/") && name !== "404.html" && !name.startsWith("_"))
    .map((name) => ({ path: name === "index.html" ? "/" : `/${name.slice(0, -".html".length)}`, file: name, status: 200, page: true }));
  const staticDir = join(outDir, "_next", "static", "chunks");
  const script = readdirSync(staticDir).filter((name) => name.endsWith(".js")).sort()[0];
  if (!script) throw new Error(`no script in ${staticDir}`);
  return [
    ...pages,
    { path: MISSING_PATH, file: "404.html", status: 404, page: true },
    { path: `/_next/static/chunks/${script}`, file: `_next/static/chunks/${script}`, status: 200, page: false },
    { path: REDIRECT_PATH, redirect: REDIRECT_TARGET, status: 308, page: false },
  ];
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Fetches every path and compares status, headers and body. Never follows redirects. */
export async function checkSite(baseUrl, outDir = OUT_DIR) {
  const expected = expectedHeaders();
  const results = [];
  for (const { path, file, status, redirect } of sitePaths(outDir)) {
    const problems = [];
    const response = await fetch(new URL(path, baseUrl), { redirect: "manual", cache: "no-store" });
    if (response.status !== status) problems.push(`status ${response.status}, expected ${status}`);
    if (redirect !== undefined) {
      results.push(redirectResult(path, redirect, response, expected, problems));
      continue;
    }
    // fetch joins repeated headers with ", ", so a header sent twice no longer equals the expected value.
    for (const [name, value] of expected) {
      const served = response.headers.get(name);
      if (served === null) problems.push(`${name} is missing`);
      else if (served !== value) problems.push(`${name} differs from web/vercel.json`);
    }
    if (response.headers.has(REPORT_ONLY)) problems.push("unexpected Content-Security-Policy-Report-Only header");
    const body = Buffer.from(await response.arrayBuffer());
    if (sha256(body) !== sha256(readFileSync(join(outDir, file)))) problems.push(`body differs from web/out/${file}`);
    results.push({ path, problems });
  }
  return { ok: results.every((r) => r.problems.length === 0), results };
}

/** A redirect must go to `target` on the same site; which security headers it lacks is reported as notes. */
function redirectResult(path, target, response, expected, problems) {
  const location = response.headers.get("location");
  if (location !== target) problems.push(`Location is ${location}, expected ${target}`);
  const notes = expected
    .filter(([name, value]) => response.headers.get(name) !== value)
    .map(([name]) => `without ${name}${response.headers.has(name) ? " (a different value)" : ""} (Vercel answers cleanUrls redirects before the header route)`);
  return { path, problems, notes, status: response.status, headers: Object.fromEntries(response.headers) };
}

/** Playwright from the web package (the version pinned in its lockfile), not a separate copy. */
function playwright() {
  const require = createRequire(join(OUT_DIR, "..", "package.json"));
  return require("@playwright/test");
}

/** Whether Playwright's Chromium is installed on this machine. */
export function chromiumAvailable() {
  try {
    return existsSync(playwright().chromium.executablePath());
  } catch {
    return false;
  }
}

const SETTLE_MS = 1_500;

/** Loads every page in Chromium and reports CSP violations, console CSP errors and failed requests. */
export async function browserCheck(baseUrl, outDir = OUT_DIR) {
  const browser = await playwright().chromium.launch();
  try {
    const results = [];
    for (const { path } of sitePaths(outDir).filter((p) => p.page)) {
      const page = await browser.newPage();
      const problems = new Set();
      await page.addInitScript(() => {
        window.__lacreCspViolations = [];
        document.addEventListener("securitypolicyviolation", (e) => window.__lacreCspViolations.push(`${e.effectiveDirective} (${e.blockedURI || "inline"})`));
      });
      page.on("console", (msg) => {
        if (msg.type() === "error" && msg.text().includes("Content Security Policy")) problems.add(`console CSP error: ${msg.text().slice(0, 200)}`);
      });
      page.on("requestfailed", (request) => problems.add(`request failed: ${request.url()} (${request.failure()?.errorText})`));
      await page.goto(new URL(path, baseUrl).href, { waitUntil: "load" });
      await page.waitForTimeout(SETTLE_MS);
      for (const v of await page.evaluate(() => window.__lacreCspViolations)) problems.add(`CSP violation: ${v}`);
      await page.close();
      results.push({ path, problems: [...problems].sort() });
    }
    return { ok: results.every((r) => r.problems.length === 0), results };
  } finally {
    await browser.close();
  }
}

/** `--url https://<origin>` (no path, query or credentials) and an optional `--browser`. */
export function parseArgs(argv) {
  let url;
  let browser = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--url" && argv[i + 1] !== undefined) url = argv[(i += 1)];
    else if (argv[i] === "--browser") browser = true;
    else throw new Error(USAGE);
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(USAGE);
  }
  if (parsed.protocol !== "https:" || parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new Error(`${USAGE} (an https origin only)`);
  }
  return { url: parsed.origin, browser };
}

function print(title, report) {
  console.log(title);
  for (const { path, problems, notes = [], status, headers } of report.results) {
    console.log(`  ${problems.length === 0 ? "match   " : "MISMATCH"} ${path}${headers ? ` -> ${status} ${headers.location}` : ""}`);
    for (const p of problems) console.log(`           ${p}`);
    for (const n of notes) console.log(`           note: ${n}`);
    for (const [name, value] of Object.entries(headers ?? {})) console.log(`           ${name}: ${value}`);
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  const site = await checkSite(args.url);
  print(`Headers and files at ${args.url} against web/vercel.json and web/out:`, site);
  let ok = site.ok;
  if (args.browser) {
    const browser = await browserCheck(args.url);
    print("Chromium (CSP violations and failed requests):", browser);
    ok = ok && browser.ok;
  }
  console.log(ok ? "Result: match" : "Result: MISMATCH");
  process.exit(ok ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
