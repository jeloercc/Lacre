// The public network config lives in one committed file (web/src/config/network.ts). The production
// build reads only that file; only dev and test builds may take the fork's addresses from the environment.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getAddress } from "viem";
import { aevumFork, aevumTestnet, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import { AEVUM_RPC, OUT_DIR, localRpcReferences } from "../../tools/csp-headers.mjs";
import { PRODUCTION_NETWORK } from "../src/config/network.ts";
import { FORK_RPC, buildMode, devForkEnv } from "../build-env.ts";
import { appNetwork } from "../src/lib/network.ts";

test("the committed config matches the chain package and the CSP's RPC", () => {
  assert.equal(PRODUCTION_NETWORK.chainId, aevumTestnet.id);
  assert.equal(PRODUCTION_NETWORK.name, aevumTestnet.name);
  assert.deepEqual(PRODUCTION_NETWORK.nativeCurrency, aevumTestnet.nativeCurrency);
  assert.equal(PRODUCTION_NETWORK.rpcUrl, aevumTestnet.rpcUrls.default.http[0]);
  assert.equal(PRODUCTION_NETWORK.rpcUrl, AEVUM_RPC);
  assert.equal(PRODUCTION_NETWORK.explorerUrl, aevumTestnet.blockExplorers.default.url);
  assert.equal(PRODUCTION_NETWORK.tusd8, TUSD8_ADDRESS);
});

test("the committed addresses are checksummed, and the deploy block comes with the Lacre address", () => {
  const { lacre, lacreDeployBlock, tusd8, rpcUrl, explorerUrl } = PRODUCTION_NETWORK;
  assert.equal(getAddress(tusd8), tusd8);
  if (lacre === undefined) {
    assert.equal(lacreDeployBlock, undefined, "no deploy block without a Lacre address");
  } else {
    assert.equal(getAddress(lacre), lacre);
    assert.equal(typeof lacreDeployBlock, "bigint");
    assert.ok(lacreDeployBlock > 0n);
  }
  assert.match(rpcUrl, /^https:\/\//);
  assert.match(explorerUrl, /^https:\/\//);
});

test("outside a dev or test build, the app network is exactly the committed config", () => {
  assert.equal(appNetwork.chain.id, PRODUCTION_NETWORK.chainId);
  assert.deepEqual(appNetwork.chain.rpcUrls.default.http, [PRODUCTION_NETWORK.rpcUrl]);
  assert.equal(appNetwork.chain.blockExplorers?.default.url, PRODUCTION_NETWORK.explorerUrl);
  assert.equal(appNetwork.token, PRODUCTION_NETWORK.tusd8);
  assert.equal(appNetwork.lacre, PRODUCTION_NETWORK.lacre);
  assert.equal(appNetwork.deployBlock, PRODUCTION_NETWORK.lacreDeployBlock);
});

const FORK_LACRE = "0xb7Ba066121506659413584e81364BAE7644efFB7";
const hostile = {
  LACRE_FORK_LACRE: FORK_LACRE,
  LACRE_FORK_DEPLOY_BLOCK: "12",
  NEXT_PUBLIC_LACRE_AEVUM: FORK_LACRE,
  NEXT_PUBLIC_NETWORKS: "fork",
};
const empty = { LACRE_DEV_FORK_LACRE: "", LACRE_DEV_FORK_DEPLOY_BLOCK: "", LACRE_DEV_FORK_RPC: "" };

test("a production build passes no fork values to the app, whatever the environment says", () => {
  assert.equal(buildMode({ NODE_ENV: "production", LACRE_BUILD: "production", ...hostile }), "production");
  assert.equal(buildMode({ NODE_ENV: "production", ...hostile }), "production");
  assert.equal(buildMode({ NODE_ENV: "production", LACRE_BUILD: "anything" }), "production");
  assert.deepEqual(devForkEnv({ NODE_ENV: "production", LACRE_BUILD: "production", ...hostile }), empty);
  assert.deepEqual(devForkEnv({ NODE_ENV: "production", ...hostile }), empty);
});

test("a dev or test build may take the fork's Lacre address and deploy block from the environment", () => {
  const values = { LACRE_DEV_FORK_LACRE: FORK_LACRE, LACRE_DEV_FORK_DEPLOY_BLOCK: "12", LACRE_DEV_FORK_RPC: FORK_RPC };
  assert.deepEqual([FORK_RPC], aevumFork.rpcUrls.default.http, "the fork RPC is make fork's");
  assert.equal(buildMode({ NODE_ENV: "development" }), "development");
  assert.equal(buildMode({ NODE_ENV: "production", LACRE_BUILD: "test" }), "test");
  assert.deepEqual(devForkEnv({ NODE_ENV: "development", ...hostile }), values);
  assert.deepEqual(devForkEnv({ NODE_ENV: "production", LACRE_BUILD: "test", ...hostile }), values);
  assert.deepEqual(devForkEnv({ NODE_ENV: "development" }), empty, "no fork address: the committed config");
});

test("the production export references no local RPC", () => {
  assert.deepEqual(localRpcReferences(OUT_DIR), []);
});

test("localRpcReferences finds local RPC URLs but not the word localhost in library code", () => {
  const dir = mkdtempSync(join(tmpdir(), "lacre-local-rpc-"));
  try {
    writeFileSync(join(dir, "ok.js"), 'if("localhost"===s.host)s.host="";');
    writeFileSync(join(dir, "fork.js"), 'rpcUrls:{default:{http:["http://127.0.0.1:8555"]}}');
    writeFileSync(join(dir, "dev.html"), '<a href="http://localhost:3000">x</a>');
    writeFileSync(join(dir, "v6.txt"), "https://[::1]:8545");
    assert.deepEqual(localRpcReferences(dir), ["dev.html", "fork.js", "v6.txt"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
