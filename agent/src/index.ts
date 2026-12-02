#!/usr/bin/env node
// lacre-mcp: a stdio MCP server with one tool, lacre_pay_invoice (docs/plans/step-7-agent.md).
// stdout is the MCP channel: nothing else is ever written there. Problems go to stderr, as codes or
// file roles, never secrets or paths. The server refuses to start if any check fails.
import { accessSync, constants, statSync } from "node:fs";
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

/**
 * cast only from Foundry's default install location, never from PATH (security review L3): a PATH
 * entry could swap in another program that receives the keystore and password-file paths.
 */
export const CAST_PATH = join(homedir(), ".foundry", "bin", "cast");

function castBin(): string {
  try {
    if (!statSync(CAST_PATH).isFile()) throw new Error();
    accessSync(CAST_PATH, constants.X_OK);
  } catch {
    throw new Error("Foundry's cast was not found at ~/.foundry/bin/cast (install Foundry with foundryup)");
  }
  return CAST_PATH;
}

async function main(): Promise<void> {
  const config = loadConfig(configPath(process.argv.slice(2)));
  const cast = castBin();
  const rpc = createPublicClient({ transport: http(config.rpcUrl, { timeout: 20_000, retryCount: 1 }) }) as PublicClient;
  const chainId = await rpc.getChainId();
  if (chainId !== config.chainId) throw new Error(`the RPC is on chain ${chainId}, expected ${config.chainId}`);
  const pay = createPayHandler({
    config,
    rpc,
    signer: createCastSigner({ address: config.account, keystore: config.evmKeystore, passwordFile: config.evmPasswordFile, castBin: cast }),
    withXwingSecret: (use) => withXwingSecret(config.xwingSecretKeyFile, use),
  });
  await createServer(pay).connect(new StdioServerTransport());
  process.stderr.write(`lacre-mcp: ready on ${config.network} for agent ${config.account}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`lacre-mcp: not started: ${error instanceof Error ? error.message : "unexpected error"}\n`);
  process.exit(1);
});
