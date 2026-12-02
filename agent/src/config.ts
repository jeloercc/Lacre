// The agent's config: a small JSON file in ~/.lacre/ (not secret, but checked like the key files so nobody
// else can point the agent at other keys). Fork values come from @aevum-kit/aevum; Aevum values come only
// from the committed web/src/config/network.ts, so a config file can never change Aevum's Lacre address.
import { getAddress, type Address } from "viem";
import { AEVUM_FORK_CHAIN_ID, TUSD8_ADDRESS, aevumFork } from "@aevum-kit/aevum";
import { PRODUCTION_NETWORK } from "../../web/src/config/network.ts";
import { AgentSetupError, checkPrivateFile } from "./files.ts";
import { readFileSync } from "node:fs";

export type AgentNetwork = "fork" | "aevum";

export interface AgentConfig {
  readonly network: AgentNetwork;
  readonly chainId: number;
  readonly rpcUrl: string;
  /** Explorer base URL, or undefined on the fork. */
  readonly explorerUrl: string | undefined;
  readonly account: Address;
  readonly lacre: Address;
  readonly tusd8: Address;
  readonly evmKeystore: string;
  readonly evmPasswordFile: string;
  readonly xwingSecretKeyFile: string;
}

const ROLE = "agent config";
const FILE_FIELDS = {
  evmKeystore: "EVM keystore",
  evmPasswordFile: "EVM password file",
  xwingSecretKeyFile: "X-Wing secret key file",
} as const;

const invalid = (detail: string): AgentSetupError => new AgentSetupError("CONFIG_INVALID", ROLE, detail);

function checksummed(value: unknown, field: string): Address {
  if (typeof value !== "string") throw invalid(`${field} must be an address`);
  try {
    if (getAddress(value) === value) return value as Address;
  } catch {
    // fall through to the error below
  }
  throw invalid(`${field} must be a checksummed (EIP-55) address`);
}

function parse(path: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw invalid("must be a JSON object");
    return value as Record<string, unknown>;
  } catch (error: unknown) {
    if (error instanceof AgentSetupError) throw error;
    throw invalid("must be valid JSON");
  }
}

/** Loads and checks the config and every file it names. Any problem stops the server from starting. */
export function loadConfig(path: string): AgentConfig {
  checkPrivateFile(path, ROLE);
  const raw = parse(path);
  const network = raw.network;
  if (network !== "fork" && network !== "aevum") throw invalid('network must be "fork" or "aevum"');
  const allowed = new Set(["network", "account", ...Object.keys(FILE_FIELDS), ...(network === "fork" ? ["lacre"] : [])]);
  const unexpected = Object.keys(raw).find((key) => !allowed.has(key));
  if (unexpected !== undefined) throw invalid(`unexpected field ${JSON.stringify(unexpected)}`);

  const account = checksummed(raw.account, "account");
  const files = Object.fromEntries(
    Object.entries(FILE_FIELDS).map(([field, role]) => {
      const value = raw[field];
      if (typeof value !== "string") throw invalid(`${field} must be a path`);
      checkPrivateFile(value, role);
      return [field, value];
    }),
  ) as Record<keyof typeof FILE_FIELDS, string>;

  if (network === "fork") {
    return Object.freeze({
      network,
      chainId: AEVUM_FORK_CHAIN_ID,
      rpcUrl: aevumFork.rpcUrls.default.http[0],
      explorerUrl: undefined,
      account,
      lacre: checksummed(raw.lacre, "lacre"),
      tusd8: TUSD8_ADDRESS,
      ...files,
    });
  }
  if (PRODUCTION_NETWORK.lacre === undefined) throw new AgentSetupError("NOT_DEPLOYED", ROLE);
  return Object.freeze({
    network,
    chainId: PRODUCTION_NETWORK.chainId,
    rpcUrl: PRODUCTION_NETWORK.rpcUrl,
    explorerUrl: PRODUCTION_NETWORK.explorerUrl,
    account,
    lacre: getAddress(PRODUCTION_NETWORK.lacre),
    tusd8: getAddress(PRODUCTION_NETWORK.tusd8),
    ...files,
  });
}
