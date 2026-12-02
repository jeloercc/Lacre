#!/usr/bin/env node
// lacre-mcp: a stdio MCP server with one tool, lacre_pay_invoice (docs/plans/step-7-agent.md).
// stdout is the MCP channel: nothing else is ever written there. Problems go to stderr, as codes or
// file roles, never secrets or paths. The server refuses to start if any check fails.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createPublicClient, http, type PublicClient } from "viem";
import { loadConfig } from "./config.ts";
import { withXwingSecret } from "./files.ts";
import { createPayHandler } from "./handlers.ts";
import { createCastSigner } from "./signer.ts";
import { createServer } from "./tools.ts";

const USAGE = "usage: lacre-mcp [--config <absolute path>] (default: ~/.lacre/agent.json)";

function configPath(argv: readonly string[]): string {
  if (argv.length === 0) return join(homedir(), ".lacre", "agent.json");
  if (argv.length === 2 && argv[0] === "--config" && argv[1]) return argv[1];
  throw new Error(USAGE);
}

/** Claude Desktop starts servers with a short PATH; prefer Foundry's default install location. */
function castBin(): string {
  const foundry = join(homedir(), ".foundry", "bin", "cast");
  return existsSync(foundry) ? foundry : "cast";
}

async function main(): Promise<void> {
  const config = loadConfig(configPath(process.argv.slice(2)));
  const rpc = createPublicClient({ transport: http(config.rpcUrl, { timeout: 20_000, retryCount: 1 }) }) as PublicClient;
  const chainId = await rpc.getChainId();
  if (chainId !== config.chainId) throw new Error(`the RPC is on chain ${chainId}, expected ${config.chainId}`);
  const pay = createPayHandler({
    config,
    rpc,
    signer: createCastSigner({ address: config.account, keystore: config.evmKeystore, passwordFile: config.evmPasswordFile, castBin: castBin() }),
    withXwingSecret: (use) => withXwingSecret(config.xwingSecretKeyFile, use),
  });
  await createServer(pay).connect(new StdioServerTransport());
  process.stderr.write(`lacre-mcp: ready on ${config.network} for agent ${config.account}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`lacre-mcp: not started: ${error instanceof Error ? error.message : "unexpected error"}\n`);
  process.exit(1);
});
