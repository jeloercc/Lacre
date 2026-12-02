// The Node half of agent/scripts/setup.sh. Node never sees the EVM keystore password: the shell script
// creates the password file and the keystore with cast. Here: check the arguments, create the X-Wing
// key (raw 32 bytes, create-only, 0600) and the config (create-only, 0600), and print the next steps.
import { closeSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { getAddress, stringToHex, type Address } from "viem";
import { AEVUM_FORK_CHAIN_ID, aevumFork } from "@aevum-kit/aevum";
import { generateEncryptionKeyPair, serializePublicKey } from "@lacre/crypto";
import { PRODUCTION_NETWORK } from "../../web/src/config/network.ts";
import { XWING_SECRET_KEY_BYTES } from "./files.ts";

export interface SetupTarget {
  readonly network: "fork" | "aevum";
  readonly lacre: Address;
  readonly rpcUrl: string;
  readonly chainId: number;
}

const usage = "usage: setup.ts preflight|finish --network fork|aevum --owner 0x... [--lacre 0x...] [--account 0x... --dir <path>]";

function options(argv: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith("--") || value === undefined || map.has(key)) throw new Error(usage);
    map.set(key, value);
  }
  return map;
}

function checksummed(value: string | undefined, what: string): Address {
  try {
    if (value !== undefined && getAddress(value) === value) return value as Address;
  } catch {
    // fall through
  }
  throw new Error(`${what} must be a checksummed (EIP-55) address`);
}

/** Where the agent will run. Aevum's Lacre address comes only from the committed network config. */
export function resolveTarget(network: string | undefined, lacre: string | undefined): SetupTarget {
  if (network === "fork") {
    return { network, lacre: checksummed(lacre, "--lacre"), rpcUrl: aevumFork.rpcUrls.default.http[0], chainId: AEVUM_FORK_CHAIN_ID };
  }
  if (network === "aevum") {
    if (lacre !== undefined) throw new Error("--lacre is only for the fork: on Aevum the address comes from web/src/config/network.ts");
    if (PRODUCTION_NETWORK.lacre === undefined) throw new Error("Lacre is not deployed on Aevum yet (web/src/config/network.ts has no address)");
    return { network, lacre: getAddress(PRODUCTION_NETWORK.lacre), rpcUrl: PRODUCTION_NETWORK.rpcUrl, chainId: PRODUCTION_NETWORK.chainId };
  }
  throw new Error('--network must be "fork" or "aevum"');
}

/** Writes `data` to a new file with mode 0600; fails if the file exists. */
function writeNew(path: string, data: Uint8Array | string): void {
  const fd = openSync(path, "wx", 0o600);
  try {
    if (typeof data === "string") writeSync(fd, data);
    else writeSync(fd, data);
  } finally {
    closeSync(fd);
  }
}

/** Creates the X-Wing key file and returns the public key as the hex `publishKey` expects. */
export async function createXwingKey(path: string): Promise<string> {
  const pair = await generateEncryptionKeyPair();
  try {
    if (pair.secretKey.bytes.length !== XWING_SECRET_KEY_BYTES) throw new Error("unexpected X-Wing secret key length");
    writeNew(path, pair.secretKey.bytes);
  } finally {
    pair.secretKey.bytes.fill(0);
  }
  return stringToHex(serializePublicKey(pair.publicKey));
}

/** Single-quotes a path for the printed shell commands. */
const quote = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;

function nextSteps(target: SetupTarget, account: Address, owner: Address, dir: string, publicKeyHex: string): string {
  const wallet = `--legacy --rpc-url ${target.rpcUrl} --from ${account} --keystore ${quote(join(dir, "agent-evm.keystore"))} --password-file ${quote(join(dir, "agent-evm.password"))}`;
  const fund =
    target.network === "fork"
      ? `make deal TO=${account} AMOUNT=20`
      : "Send the agent a little tQDAY for gas and only the tUSD8 it may spend (its balance is the real cap outside Lacre).";
  return [
    `Agent address: ${account}`,
    `Network: ${target.network} (chain ${target.chainId}), Lacre ${target.lacre}`,
    "",
    "Next steps (nothing has been sent yet):",
    `1. Fund the agent: ${fund}`,
    "2. Publish the agent's X-Wing key (kind 0 = encryption):",
    `   cast send ${target.lacre} "publishKey(uint8,bytes)" 0 ${publicKeyHex} ${wallet}`,
    `3. Accept ${owner} as the owner who sets the mandate. One time and permanent: check the address first.`,
    `   cast send ${target.lacre} "acceptOwner(address)" ${owner} ${wallet}`,
    "4. The owner sets the mandate and the allowed merchants on the Receipts screen.",
    "5. Add the server to Claude Desktop (see agent/README.md).",
  ].join("\n");
}

async function main(argv: readonly string[]): Promise<void> {
  const [command, ...rest] = argv;
  const opts = options(rest);
  const target = resolveTarget(opts.get("--network"), opts.get("--lacre"));
  const owner = checksummed(opts.get("--owner"), "--owner");
  if (command === "preflight") return;
  if (command !== "finish") throw new Error(usage);
  const account = checksummed(opts.get("--account"), "--account");
  if (account === owner) throw new Error("--owner must be another address than the agent's");
  const dir = opts.get("--dir");
  if (!dir) throw new Error(usage);
  const xwingPath = join(dir, "agent-xwing.key");
  const publicKeyHex = await createXwingKey(xwingPath);
  const config = {
    network: target.network,
    account,
    ...(target.network === "fork" ? { lacre: target.lacre } : {}),
    evmKeystore: join(dir, "agent-evm.keystore"),
    evmPasswordFile: join(dir, "agent-evm.password"),
    xwingSecretKeyFile: xwingPath,
  };
  writeNew(join(dir, "agent.json"), `${JSON.stringify(config, null, 2)}\n`);
  process.stdout.write(`${nextSteps(target, account, owner, dir, publicKeyHex)}\n`);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`setup: ${error instanceof Error ? error.message : "unexpected error"}\n`);
  process.exit(1);
});
