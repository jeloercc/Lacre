// Security checks on the static export and its headers. Run after `next build` (the `test` script does both).
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  AEVUM_RPC,
  contentSecurityPolicy,
  htmlFiles,
  inlineHashes,
  OUT_DIR,
  securityHeaders,
  VERCEL_JSON,
  vercelConfig,
} from "../../tools/csp-headers.mjs";

/** Marker string that the Playwright test wallet (web/e2e) carries; it must never reach the shipped files. */
const TEST_WALLET_MARKER = "LACRE_E2E_TEST_WALLET";

const committed = JSON.parse(readFileSync(VERCEL_JSON, "utf8"));
const committedHeaders = new Map(committed.headers[0].headers.map(({ key, value }) => [key, value]));
const csp = committedHeaders.get("Content-Security-Policy");
const directive = (name) => csp.split("; ").find((d) => d === name || d.startsWith(`${name} `));

function allFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? allFiles(path) : [path];
  });
}

test("the committed vercel.json matches this build (deterministic build, no stale hashes)", () => {
  assert.equal(readFileSync(VERCEL_JSON, "utf8"), vercelConfig());
});

test("one header set covers every path", () => {
  assert.equal(committed.headers.length, 1);
  assert.equal(committed.headers[0].source, "/(.*)");
});

test("every inline script and style in the export is allowed by hash", () => {
  const { scripts, styles } = inlineHashes();
  assert.ok(scripts.length > 0, "the export should have Next.js inline scripts");
  for (const hash of scripts) assert.ok(directive("script-src").includes(hash), `script-src lacks ${hash}`);
  for (const hash of styles) assert.ok(directive("style-src").includes(hash), `style-src lacks ${hash}`);
});

test("the CSP starts from default-src 'none' and has no unsafe sources", () => {
  assert.equal(directive("default-src"), "default-src 'none'");
  assert.doesNotMatch(csp, /unsafe-|wasm-unsafe-eval|\*|data:|blob:|http:/);
  for (const [name, value] of [
    ["base-uri", "'none'"],
    ["form-action", "'none'"],
    ["frame-ancestors", "'none'"],
    ["object-src", "'none'"],
    ["img-src", "'self'"],
    ["font-src", "'self'"],
  ]) {
    assert.equal(directive(name), `${name} ${value}`);
  }
  assert.ok(directive("upgrade-insecure-requests"));
});

test("connect-src is only 'self' and the Aevum RPC, which is the RPC the app is configured with", () => {
  assert.equal(directive("connect-src"), `connect-src 'self' ${AEVUM_RPC}`);
  // @aevum-kit/aevum ships bundler-style TypeScript that plain Node can't import, so read the source.
  const chainSource = readFileSync(new URL("../../packages/aevum/src/chain.ts", import.meta.url), "utf8");
  const aevumBlock = chainSource.slice(chainSource.indexOf("export const aevumTestnet"));
  assert.equal(/http: \["([^"]+)"\]/.exec(aevumBlock)?.[1], AEVUM_RPC);
});

test("production headers never mention localhost", () => {
  const all = JSON.stringify(committed);
  assert.doesNotMatch(all, /localhost|127\.0\.0\.1|\[::1\]/);
});

test("the test-only CSP adds the local RPC without touching production", () => {
  const hashes = inlineHashes();
  const testCsp = contentSecurityPolicy(hashes, { test: true, extraConnectSrc: ["http://127.0.0.1:8555"] });
  assert.match(testCsp, /connect-src 'self' https:\/\/rpc-test\.qday\.info http:\/\/127\.0\.0\.1:8555/);
  assert.doesNotMatch(contentSecurityPolicy(hashes, { extraConnectSrc: ["http://127.0.0.1:8555"] }), /127\.0\.0\.1/);
});

test("hardening headers are present, and Permissions-Policy allows WebAuthn for this site only", () => {
  assert.equal(committedHeaders.get("X-Content-Type-Options"), "nosniff");
  assert.equal(committedHeaders.get("Referrer-Policy"), "no-referrer");
  assert.equal(committedHeaders.get("Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(committedHeaders.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(committedHeaders.get("X-Frame-Options"), "DENY");
  assert.match(committedHeaders.get("Strict-Transport-Security"), /^max-age=\d+; includeSubDomains$/);
  const permissions = committedHeaders.get("Permissions-Policy");
  assert.match(permissions, /publickey-credentials-create=\(self\)/);
  assert.match(permissions, /publickey-credentials-get=\(self\)/);
  assert.doesNotMatch(permissions, /interest-cohort/);
  assert.deepEqual(securityHeaders(inlineHashes()).map(([k]) => k), [...committedHeaders.keys()]);
});

test("the HTML has no style attributes, inline event handlers or third-party scripts", () => {
  for (const file of htmlFiles(OUT_DIR)) {
    const html = readFileSync(file, "utf8");
    assert.doesNotMatch(html, /\sstyle="/, `${file} has a style attribute`);
    assert.doesNotMatch(html, /\son[a-z]+="/, `${file} has an inline event handler`);
    for (const [, src] of html.matchAll(/<(?:script|link)[^>]*\b(?:src|href)="([^"]+)"/g)) {
      assert.ok(src.startsWith("/") && !src.startsWith("//"), `${file} loads ${src} from another origin`);
    }
  }
});

test("the export has no server routes", () => {
  assert.equal(existsSync(join(OUT_DIR, "api")), false);
});

test("nothing from the Playwright test wallet is in the shipped files", () => {
  for (const file of allFiles(OUT_DIR)) {
    assert.ok(!readFileSync(file).includes(TEST_WALLET_MARKER), `${file} contains test wallet code`);
  }
});

test("a build on Vercel runs the checked build", () => {
  const committed = JSON.parse(readFileSync(VERCEL_JSON, "utf8"));
  assert.equal(committed.buildCommand, "pnpm build");
});

test("a connected Git repository never deploys by itself (deploys are prebuilt, from the CLI)", () => {
  const committed = JSON.parse(readFileSync(VERCEL_JSON, "utf8"));
  assert.deepEqual(committed.git, { deploymentEnabled: false });
});
