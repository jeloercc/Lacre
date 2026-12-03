// tools/check-live-headers.mjs checks a deployed copy of the app: every path must carry exactly the
// headers in the committed web/vercel.json, and serve exactly the files in web/out (so the inline scripts
// the CSP hashes are the ones served). Here it runs against local servers that serve web/out correctly,
// or with one thing wrong. Run after `next build` (the `test` script does both).
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { after, test } from "node:test";
import { OUT_DIR, VERCEL_JSON } from "../../tools/csp-headers.mjs";
import {
  MISSING_PATH,
  REDIRECT_PATH,
  browserCheck,
  checkSite,
  chromiumAvailable,
  expectedHeaders,
  parseArgs,
  sitePaths,
} from "../../tools/check-live-headers.mjs";

const servers = [];
after(() => Promise.all(servers.map((s) => new Promise((done) => s.close(done)))));

/** The file for a URL path, like Vercel's cleanUrls; undefined if none. */
function fileFor(pathname) {
  const base = normalize(join(OUT_DIR, decodeURIComponent(pathname)));
  if (!base.startsWith(OUT_DIR)) return undefined;
  for (const candidate of [base, `${base}.html`, join(base, "index.html")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

// With X-Content-Type-Options: nosniff the browser refuses a script or stylesheet of the wrong type.
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const contentType = (path) => TYPES[extname(path)] ?? "application/octet-stream";

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, "localhost", done));
  servers.push(server);
  return `http://localhost:${server.address().port}`;
}

/**
 * Serves web/out with the committed headers. `change({ pathname, headers, body })` may return a
 * response with altered headers or body.
 */
function serve(change = (r) => r, redirect = (pathname) => ({ status: 308, location: pathname.slice(0, -".html".length) })) {
  return listen((req, res) => {
    const { pathname } = new URL(req.url ?? "/", "http://localhost");
    // Like Vercel's cleanUrls: /x.html redirects to /x, before (and without) the security headers.
    if (pathname.endsWith(".html")) {
      const { status, location } = redirect(pathname);
      res.statusCode = status;
      if (location) res.setHeader("Location", location);
      res.setHeader("Content-Type", "text/plain");
      res.end("Redirecting...\n");
      return;
    }
    const found = fileFor(pathname);
    const path = found ?? join(OUT_DIR, "404.html");
    const { headers, body } = change({ pathname, headers: [...expectedHeaders(), ["Content-Type", contentType(path)]], body: readFileSync(path) });
    res.statusCode = found ? 200 : 404;
    for (const [name, value] of headers) res.appendHeader(name, value);
    res.end(body);
  });
}

const withHeader = (name, edit) => (r) => ({ ...r, headers: r.headers.map(([k, v]) => [k, k === name ? edit(v, r.pathname) : v]) });
const problemsOf = (report) => report.results.flatMap((r) => r.problems.map((p) => `${r.path}: ${p}`));

test("the expected headers are exactly the ones in the committed vercel.json", () => {
  const committed = JSON.parse(readFileSync(VERCEL_JSON, "utf8")).headers[0].headers.map(({ key, value }) => [key, value]);
  assert.deepEqual(expectedHeaders(), committed);
});

test("it checks every page, a missing path and a static script", () => {
  const paths = sitePaths().map((p) => p.path);
  assert.deepEqual(paths.slice(0, 5), ["/", "/keys", "/merchant", "/pay", "/receipts"]);
  assert.ok(paths.includes(MISSING_PATH));
  assert.ok(paths.includes(REDIRECT_PATH));
  assert.ok(paths.some((p) => /^\/_next\/static\/.+\.js$/.test(p)), "a static script");
});

test("a site that serves web/out with the committed headers passes", async () => {
  const report = await checkSite(await serve());
  assert.deepEqual(problemsOf(report), []);
  assert.equal(report.ok, true);
});

test("a changed header value fails, naming the header and the path", async () => {
  const url = await serve(withHeader("Content-Security-Policy", (v, path) => (path === "/pay" ? v.replace("default-src 'none'", "default-src 'self'") : v)));
  const report = await checkSite(url);
  assert.equal(report.ok, false);
  assert.deepEqual(problemsOf(report), ["/pay: Content-Security-Policy differs from web/vercel.json"]);
});

test("a missing header fails", async () => {
  const report = await checkSite(await serve((r) => ({ ...r, headers: r.headers.filter(([k]) => k !== "X-Frame-Options") })));
  assert.equal(report.ok, false);
  assert.ok(report.results.filter((r) => r.path !== REDIRECT_PATH).every((r) => r.problems.includes("X-Frame-Options is missing")));
});

test("a second CSP header, or a Report-Only one, fails", async () => {
  const twice = await checkSite(await serve((r) => ({ ...r, headers: [...r.headers, ["Content-Security-Policy", "default-src *"]] })));
  assert.equal(twice.ok, false);
  assert.ok(twice.results.filter((r) => r.path !== REDIRECT_PATH).every((r) => r.problems.includes("Content-Security-Policy differs from web/vercel.json")));
  const reportOnly = await checkSite(
    await serve((r) => ({ ...r, headers: [...r.headers, ["Content-Security-Policy-Report-Only", "default-src *"]] })),
  );
  assert.equal(reportOnly.ok, false);
  assert.ok(reportOnly.results.filter((r) => r.path !== REDIRECT_PATH).every((r) => r.problems.includes("unexpected Content-Security-Policy-Report-Only header")));
});

test("a served file that differs from web/out fails", async () => {
  const url = await serve((r) => (r.pathname === "/keys" ? { ...r, body: Buffer.concat([r.body, Buffer.from("<!-- -->")]) } : r));
  assert.deepEqual(problemsOf(await checkSite(url)), ["/keys: body differs from web/out/keys.html"]);
});

test("a missing path that is not a 404 fails", async () => {
  const url = await listen((req, res) => {
    for (const [name, value] of expectedHeaders()) res.setHeader(name, value);
    res.end(readFileSync(join(OUT_DIR, "404.html")));
  });
  const missing = (await checkSite(url)).results.find((r) => r.path === MISSING_PATH);
  assert.ok(missing.problems.includes("status 200, expected 404"));
});

test("a cleanUrls redirect must be a 308 to the clean path; the headers it carries are reported, not required", async () => {
  const report = await checkSite(await serve());
  const redirect = report.results.find((r) => r.path === REDIRECT_PATH);
  assert.deepEqual(redirect.problems, []);
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.location, "/keys");
  assert.ok(redirect.notes.includes("without Content-Security-Policy (Vercel answers cleanUrls redirects before the header route)"));

  const elsewhere = await checkSite(await serve(undefined, () => ({ status: 308, location: "https://example.com/keys" })));
  assert.deepEqual(problemsOf(elsewhere), [`${REDIRECT_PATH}: Location is https://example.com/keys, expected /keys`]);
  const notRedirected = await checkSite(await serve(undefined, () => ({ status: 200 })));
  assert.ok(problemsOf(notRedirected).includes(`${REDIRECT_PATH}: status 200, expected 308`));
});

test("the command line takes only an https origin, and an optional --browser", () => {
  assert.deepEqual(parseArgs(["--url", "https://lacre.vercel.app"]), { url: "https://lacre.vercel.app", browser: false });
  assert.deepEqual(parseArgs(["--url", "https://lacre.vercel.app/", "--browser"]), { url: "https://lacre.vercel.app", browser: true });
  for (const bad of [[], ["--url"], ["--url", "http://lacre.vercel.app"], ["--url", "https://lacre.vercel.app/pay"], ["--url", "https://a.example", "--x"]]) {
    assert.throws(() => parseArgs(bad), /Usage/, JSON.stringify(bad));
  }
});

test("in Chrome for Testing, the served pages raise no CSP violation; a missing hash does", async (t) => {
  if (!chromiumAvailable()) {
    t.skip("Playwright's Chromium is not installed here (`pnpm --filter web exec playwright install chromium`)");
    return;
  }
  // Over plain http, upgrade-insecure-requests would move every request to https. The live site is
  // https, so only this local server leaves that directive out.
  const plain = withHeader("Content-Security-Policy", (v) => v.replace("; upgrade-insecure-requests", ""));
  const clean = await browserCheck(await serve(plain));
  assert.deepEqual(problemsOf(clean), []);
  assert.equal(clean.ok, true);

  const noHashes = await browserCheck(await serve((r) => withHeader("Content-Security-Policy", (v) => v.replace(/ 'sha256-[^']+'/g, ""))(plain(r))));
  assert.equal(noHashes.ok, false);
  assert.ok(noHashes.results.every((r) => r.problems.some((p) => p.startsWith("CSP violation: script-src"))), JSON.stringify(problemsOf(noHashes)));
});
