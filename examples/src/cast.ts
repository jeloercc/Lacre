/**
 * Every signature and transaction in the Lacre end-to-end script goes through Foundry's `cast`, with a
 * keystore. Private keys never enter this Node process or its environment: cast decrypts the keystore
 * itself and asks for the password on the terminal.
 *
 * `--from` is always passed. `cast send` refuses if the keystore doesn't belong to that address (checked
 * on `make fork`: "The specified sender ... does not match"), but `cast wallet sign` ignores it (cast
 * 1.10.1), so every typed-data signature is also checked by recovery (lacre-e2e.ts does this).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isHex, type Address, type Hex } from "viem";

const ACCOUNT_NAME = /^[A-Za-z0-9._-]{1,64}$/;
const SIGNATURE = /^0x[0-9a-fA-F]{130}$/;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** A wallet that only cast can use. `walletArgs` names a keystore, never a key. */
export interface CastSigner {
  readonly label: string;
  readonly address: Address;
  readonly walletArgs: readonly string[];
}

export interface CastReceipt {
  readonly hash: Hex;
  readonly from: string;
  readonly gasUsed: bigint;
  readonly blockNumber: bigint;
  readonly success: boolean;
}

/** A named keystore in Foundry's keystore folder (`cast wallet import <name>`). cast prompts for its password. */
export function accountSigner(label: string, address: Address, account: string): CastSigner {
  if (!ACCOUNT_NAME.test(account)) throw new Error(`${label}: keystore name must be letters, digits, '.', '_' or '-'`);
  return { label, address, walletArgs: ["--account", account] };
}

/** A keystore file with a password file. Only for throwaway keystores on `make fork`. */
export function keystoreFileSigner(label: string, address: Address, keystore: string, passwordFile: string): CastSigner {
  return { label, address, walletArgs: ["--keystore", keystore, "--password-file", passwordFile] };
}

/** Sends a legacy transaction with `data` to `to` and waits for its receipt. */
export function castSend(rpcUrl: string, signer: CastSigner, to: Address, data: Hex): CastReceipt {
  const out = runCast([
    "send", to,
    "--data", data,
    "--legacy",
    "--rpc-url", rpcUrl,
    "--from", signer.address,
    ...signer.walletArgs,
    "--json",
  ], `${signer.label}: cast send`);
  return parseReceipt(out, signer);
}

/** Signs EIP-712 typed data (cast hashes it per EIP-712). Returns the 65-byte signature. */
export function castSignTypedData(signer: CastSigner, typedData: unknown): Hex {
  const dir = mkdtempSync(join(tmpdir(), "lacre-typed-"));
  try {
    const file = join(dir, "typed-data.json");
    writeFileSync(file, JSON.stringify(typedData, (_key, value) => (typeof value === "bigint" ? value.toString() : value)), {
      mode: 0o600,
    });
    const out = runCast(
      ["wallet", "sign", "--data", "--from-file", file, "--from", signer.address, ...signer.walletArgs],
      `${signer.label}: cast wallet sign`,
    ).trim();
    if (!SIGNATURE.test(out)) throw new Error(`${signer.label}: cast wallet sign did not return a 65-byte signature`);
    return out as Hex;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** stdin and stderr stay on the terminal so cast can prompt for the keystore password. */
function runCast(args: readonly string[], what: string): string {
  const result = spawnSync("cast", args, {
    stdio: ["inherit", "pipe", "inherit"],
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  if (result.error) throw new Error(`${what}: could not run cast (${result.error.message})`);
  if (result.status !== 0) throw new Error(`${what} failed: ${castErrorMessage(result.stdout)}`);
  return result.stdout;
}

/** With --json, cast reports errors as { success: false, errors: [{ message }] } on stdout. */
function castErrorMessage(stdout: string): string {
  try {
    const parsed = JSON.parse(stdout) as { errors?: { message?: string }[] };
    const messages = (parsed.errors ?? []).map((error) => error.message).filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  } catch {
    // Not JSON: fall through to the generic message.
  }
  return "see the cast output above";
}

function parseReceipt(stdout: string, signer: CastSigner): CastReceipt {
  let parsed: Record<string, unknown>;
  try {
    const json = JSON.parse(stdout) as Record<string, unknown>;
    // Some cast versions wrap results in { success, data }.
    parsed = (json.data && typeof json.data === "object" ? json.data : json) as Record<string, unknown>;
  } catch {
    throw new Error(`${signer.label}: cast send did not return a JSON receipt`);
  }
  const { transactionHash, from, gasUsed, blockNumber, status } = parsed;
  if (typeof transactionHash !== "string" || !isHex(transactionHash) || typeof from !== "string") {
    throw new Error(`${signer.label}: cast send returned an incomplete receipt`);
  }
  if (from.toLowerCase() !== signer.address.toLowerCase()) {
    throw new Error(`${signer.label}: transaction was sent from ${from}, expected ${signer.address}`);
  }
  return {
    hash: transactionHash,
    from,
    gasUsed: BigInt(String(gasUsed)),
    blockNumber: BigInt(String(blockNumber)),
    success: status === "0x1" || status === 1 || status === "success",
  };
}
