// The agent's signer (decision A, docs/plans/step-7-agent.md): every EIP-712 signature and every
// transaction goes through Foundry's cast, with the keystore and its password file. The raw private key
// and the password never enter this process or its environment; Node only passes the two paths.
//
// Under MCP stdio, this server's stdin is the model's channel, so cast never inherits it. cast gets only
// PATH and HOME, a timeout, and its output is parsed strictly; cast's messages never leave this module
// (they could echo inputs back), so callers get only a fixed error code.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkPrivateFile } from "./files.ts";
import { isAddress, isAddressEqual, isHex, recoverTypedDataAddress, type Address, type Hex, type TypedDataDefinition } from "viem";

export type SignerErrorCode = "SIGNING_FAILED" | "SEND_FAILED";

export class SignerError extends Error {
  readonly code: SignerErrorCode;
  constructor(code: SignerErrorCode) {
    super(code === "SIGNING_FAILED" ? "cast could not sign as the agent" : "cast could not send the transaction as the agent");
    this.name = "SignerError";
    this.code = code;
  }
}

export interface CastSignerOptions {
  /** The agent's address: cast refuses to sign if the keystore holds another key (`--from`). */
  readonly address: Address;
  readonly keystore: string;
  readonly passwordFile: string;
  /** The cast executable; an absolute path is best when the agent runs under Claude Desktop. */
  readonly castBin?: string;
  readonly timeoutMs?: number;
}

export interface LegacySend {
  readonly rpcUrl: string;
  readonly chainId: number;
  readonly to: Address;
  readonly data: Hex;
  readonly gasLimit: bigint;
  readonly gasPrice: bigint;
}

export interface AgentSigner {
  readonly address: Address;
  /**
   * Returns the 65-byte signature, only if it recovers to the agent's address. `cast wallet sign`
   * ignores `--from` (checked with cast 1.10.1: it signs with whatever key the keystore holds), so the
   * recovery check here is what binds the signature to the agent.
   */
  signTypedData(typedData: TypedDataDefinition): Promise<Hex>;
  /** Sends without waiting; the caller confirms the receipt on its own RPC. Returns the hash. */
  sendLegacy(send: LegacySend): Promise<Hex>;
}

export const CAST_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
const SIGNATURE = /^0x[0-9a-fA-F]{130}$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

const bigintJson = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? v.toString() : v));

/**
 * Runs cast with no stdin, a minimal environment, a fixed working folder (the keystore's own 0700
 * folder, so no foundry.toml or .env from elsewhere is read: security review L3) and a timeout.
 * Resolves stdout, or null on any failure.
 */
function runCast(castBin: string, args: readonly string[], timeoutMs: number, cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    let stdout = "";
    let settled = false;
    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const child = spawn(castBin, args, {
      stdio: ["ignore", "pipe", "ignore"],
      cwd,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "" },
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(null);
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        finish(null);
      }
    });
    child.on("error", () => finish(null));
    child.on("close", (status) => finish(status === 0 ? stdout.trim() : null));
  });
}

export function createCastSigner(options: CastSignerOptions): AgentSigner {
  const castBin = options.castBin ?? "cast";
  const timeoutMs = options.timeoutMs ?? CAST_TIMEOUT_MS;
  const wallet = ["--from", options.address, "--keystore", options.keystore, "--password-file", options.passwordFile];
  const cwd = dirname(options.keystore);
  /** Security review L2: the key files are checked again before every use, not only at startup. */
  const filesStillPrivate = (): boolean => {
    try {
      checkPrivateFile(options.keystore, "EVM keystore");
      checkPrivateFile(options.passwordFile, "EVM password file");
      return true;
    } catch {
      return false;
    }
  };

  return Object.freeze({
    address: options.address,

    async signTypedData(typedData: TypedDataDefinition): Promise<Hex> {
      const dir = mkdtempSync(join(tmpdir(), "lacre-agent-typed-"));
      try {
        const file = join(dir, "typed-data.json");
        writeFileSync(file, bigintJson(typedData), { mode: 0o600 });
        if (!filesStillPrivate()) throw new SignerError("SIGNING_FAILED");
        const out = await runCast(castBin, ["wallet", "sign", "--data", "--from-file", file, ...wallet], timeoutMs, cwd);
        if (out === null || !SIGNATURE.test(out)) throw new SignerError("SIGNING_FAILED");
        const signature = out as Hex;
        let signer: Address;
        try {
          signer = await recoverTypedDataAddress({ ...typedData, signature } as Parameters<typeof recoverTypedDataAddress>[0]);
        } catch {
          throw new SignerError("SIGNING_FAILED");
        }
        if (!isAddressEqual(signer, options.address)) throw new SignerError("SIGNING_FAILED");
        return signature;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },

    async sendLegacy(send: LegacySend): Promise<Hex> {
      if (!isAddress(send.to, { strict: false }) || !isHex(send.data) || send.gasLimit <= 0n || send.gasPrice <= 0n) {
        throw new SignerError("SEND_FAILED");
      }
      if (!filesStillPrivate()) throw new SignerError("SEND_FAILED");
      const out = await runCast(
        castBin,
        [
          "send", send.to,
          "--data", send.data,
          "--legacy",
          "--async",
          "--chain", String(send.chainId),
          "--gas-limit", send.gasLimit.toString(),
          "--gas-price", send.gasPrice.toString(),
          "--rpc-url", send.rpcUrl,
          ...wallet,
        ],
        timeoutMs,
        cwd,
      );
      if (out === null || !TX_HASH.test(out)) throw new SignerError("SEND_FAILED");
      return out as Hex;
    },
  });
}
