// Canonical host: passkeys are bound to the exact hostname they were created on, so the production build
// works only at web/src/config/network.ts's productionHostname. On any other hostname (another Vercel alias,
// a deployment URL) the app stays disabled, before any RPC call, and links to the canonical URL.
// Dev and test builds (the local fork) have no canonical host.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { aevumTestnet } from "@aevum-kit/aevum";
import { OUT_DIR } from "../../tools/csp-headers.mjs";
import { PRODUCTION_NETWORK } from "../src/config/network.ts";
import { appNetwork, devFork } from "../src/lib/network.ts";
import { checkAppStartup, hostProblem } from "../src/lib/startup-check.ts";

const CANONICAL = "lacre-psi.vercel.app";
const OTHER_HOSTS = [
  "lacre-jeloerccs-projects.vercel.app",
  "lacre-7m5h0uqbw-jeloerccs-projects.vercel.app",
  "lacre.vercel.app",
  "evil-lacre-psi.vercel.app",
  "lacre-psi.vercel.app.evil.example",
  "lacre-psi.vercel.app.",
  "localhost",
  "127.0.0.1",
  "",
];

test("the production hostname is committed in the network config, and the production app uses it", () => {
  assert.equal(PRODUCTION_NETWORK.productionHostname, CANONICAL);
  assert.equal(appNetwork.canonicalHost, CANONICAL);
});

test("the local fork (dev and test builds) has no canonical host", () => {
  const fork = devFork("0xb7Ba066121506659413584e81364BAE7644efFB7", "12", "http://127.0.0.1:8555");
  assert.equal(fork.canonicalHost, undefined);
});

test("only the exact canonical hostname passes", () => {
  assert.equal(hostProblem(CANONICAL, CANONICAL), undefined);
  for (const host of OTHER_HOSTS) {
    assert.equal(
      hostProblem(host, CANONICAL),
      `Lacre runs only at https://${CANONICAL}. Passkeys and keys are bound to the address they are created on, so everything is disabled here.`,
      host,
    );
  }
  for (const host of [CANONICAL, ...OTHER_HOSTS]) assert.equal(hostProblem(host, undefined), undefined, "no canonical host: any host");
});

const expected = { chain: aevumTestnet, lacre: undefined, token: "0x456569838f1d43009A91ebA4263147Afd7233483", canonicalHost: CANONICAL };
const untouchable = new Proxy({}, { get: () => () => assert.fail("the RPC must not be called on a wrong host") });

test("on another hostname the app is disabled before any RPC call, with a link to the canonical URL", async () => {
  for (const host of OTHER_HOSTS) {
    const result = await checkAppStartup(host, untouchable, expected);
    assert.equal(result.ok, false);
    assert.equal(result.canonicalUrl, `https://${CANONICAL}`);
    assert.deepEqual(result.problems, [hostProblem(host, CANONICAL)]);
  }
});

test("on the canonical hostname the usual startup check runs", async () => {
  const wrongChain = { getChainId: async () => 1, getCode: async () => assert.fail(), readContract: async () => assert.fail() };
  const result = await checkAppStartup(CANONICAL, wrongChain, expected);
  assert.equal(result.ok, false);
  assert.equal(result.canonicalUrl, undefined);
  assert.deepEqual(result.problems, [`The network answered as chain 1, but this app is built for ${aevumTestnet.name} (chain 44005).`]);
});

test("the production export ships the guard with the canonical hostname", () => {
  const scripts = (dir) =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? scripts(path) : name.endsWith(".js") ? [path] : [];
    });
  const withHost = scripts(join(OUT_DIR, "_next")).filter((file) => readFileSync(file, "utf8").includes(`"${CANONICAL}"`));
  assert.ok(withHost.length > 0, "a shipped script holds the canonical hostname");
});
