#!/usr/bin/env node
// Prepares the Playwright run on `make fork` (local copy of Aevum, chain 440050): deploys a fresh Lacre,
// gives the test payer tUSD8, and makes a test build pointed at the fork (LACRE_BUILD=test). Nothing here
// touches the real Aevum testnet. Run `make fork` in another terminal first.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const FORK_RPC = "http://127.0.0.1:8555";
const FORK_CHAIN_ID = "0x6b6f2"; // 440050
/** anvil's public dev account 2: the test payer. Its key is public; it only ever signs on the local fork. */
const PAYER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const webDir = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = join(webDir, "..");

async function rpc(method, params = []) {
  const response = await fetch(FORK_RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const { result, error } = await response.json();
  if (error) throw new Error(`${method}: ${error.message}`);
  return result;
}

const chainId = await rpc("eth_chainId").catch(() => undefined);
if (chainId !== FORK_CHAIN_ID) {
  console.error(`No fork on ${FORK_RPC} (chain 440050). Start it with \`make fork\` and try again.`);
  process.exit(1);
}

const deployBlock = BigInt(await rpc("eth_blockNumber")) + 1n;
const deployed = execFileSync("make", ["deploy-lacre-fork"], { cwd: repoRoot, encoding: "utf8" });
const lacre = /Lacre\s+(0x[0-9a-fA-F]{40})/.exec(deployed)?.[1];
if (!lacre) {
  console.error("Could not read the Lacre address from `make deploy-lacre-fork`.");
  process.exit(1);
}
execFileSync("make", ["deal", `TO=${PAYER}`, "AMOUNT=50"], { cwd: repoRoot, stdio: "inherit" });

execFileSync("pnpm", ["exec", "next", "build"], {
  cwd: webDir,
  stdio: "inherit",
  env: {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: "1",
    LACRE_BUILD: "test",
    LACRE_FORK_LACRE: lacre,
    LACRE_FORK_DEPLOY_BLOCK: deployBlock.toString(),
  },
});
writeFileSync(join(webDir, "e2e/.state.json"), `${JSON.stringify({ lacre, deployBlock: deployBlock.toString() }, null, 2)}\n`);
console.log(`Lacre on the fork: ${lacre} (from block ${deployBlock}). Test build ready in web/out.`);
