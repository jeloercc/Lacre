// Task 3: the agent signs and sends only through cast (decision A, docs/plans/step-7-agent.md).
// Needs `make fork` (chain 440050 on 127.0.0.1:8555). Keystores are throwaway, with a random password file.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createPublicClient, getAddress, http, recoverTypedDataAddress, type Address, type Hex } from "viem";
import { aevumFork } from "@aevum-kit/aevum";
import { SignerError, createCastSigner } from "../src/signer.ts";

const RPC = "http://127.0.0.1:8555";
const rpc = createPublicClient({ chain: aevumFork, transport: http(RPC) });
const isCode = (code: string) => (error: unknown) => error instanceof SignerError && error.code === code;

let dir: string;
let keystore: string;
let otherKeystore: string;
let passwordFile: string;
let address: Address;

const TYPED_DATA = {
  domain: { name: "Lacre test", version: "1", chainId: 440050, verifyingContract: "0x1111111111111111111111111111111111111111" as Address },
  types: { Ping: [{ name: "value", type: "uint256" }] },
  primaryType: "Ping" as const,
  message: { value: 42n },
};

function newKeystore(name: string): string {
  execFileSync("cast", ["wallet", "new", dir, name, "--unsafe-password", readPassword()], { stdio: "ignore" });
  const path = join(dir, name);
  chmodSync(path, 0o600);
  return path;
}
let password = "";
const readPassword = (): string => password;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "lacre-signer-"));
  chmodSync(dir, 0o700);
  password = randomBytes(16).toString("hex");
  passwordFile = join(dir, "password");
  writeFileSync(passwordFile, password, { mode: 0o600 });
  keystore = newKeystore("agent");
  otherKeystore = newKeystore("other");
  address = getAddress(execFileSync("cast", ["wallet", "address", "--keystore", keystore, "--password-file", passwordFile], { encoding: "utf8" }).trim());
});
after(() => rmSync(dir, { recursive: true, force: true }));

const signer = (overrides: Partial<Parameters<typeof createCastSigner>[0]> = {}) =>
  createCastSigner({ address, keystore, passwordFile, ...overrides });

function fakeCast(script: string): string {
  const path = join(dir, `fake-cast-${randomBytes(4).toString("hex")}`);
  writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  return path;
}

test("signs EIP-712 typed data with the keystore; the signature recovers to the agent", async () => {
  const signature = await signer().signTypedData(TYPED_DATA);
  assert.equal(await recoverTypedDataAddress({ ...TYPED_DATA, signature }), address);
});

test("a wrong password, or a keystore of another address, refuses to sign (cast ignores --from when signing)", async () => {
  const wrong = join(dir, "wrong-password");
  writeFileSync(wrong, "not-the-password", { mode: 0o600 });
  await assert.rejects(signer({ passwordFile: wrong }).signTypedData(TYPED_DATA), isCode("SIGNING_FAILED"));
  await assert.rejects(signer({ keystore: otherKeystore }).signTypedData(TYPED_DATA), isCode("SIGNING_FAILED"));
});

test("sends a legacy transaction from the agent on the fork and returns its hash", async () => {
  await rpc.request({ method: "anvil_setBalance" as never, params: [address, "0xDE0B6B3A7640000"] as never });
  const gasPrice = await rpc.getGasPrice();
  const to = "0x2222222222222222222222222222222222222222" as Address;
  const hash = await signer().sendLegacy({ rpcUrl: RPC, chainId: 440050, to, data: "0x1234", gasLimit: 50_000n, gasPrice });
  const receipt = await rpc.waitForTransactionReceipt({ hash });
  assert.equal(getAddress(receipt.from), address);
  assert.equal(getAddress(receipt.to!), to);
  assert.equal(receipt.type, "legacy");
  const tx = await rpc.getTransaction({ hash });
  assert.equal(tx.input, "0x1234");
  assert.equal(tx.gas, 50_000n);
});

test("a send from a keystore of another address is refused", async () => {
  await assert.rejects(
    signer({ keystore: otherKeystore }).sendLegacy({ rpcUrl: RPC, chainId: 440050, to: address, data: "0x", gasLimit: 21_000n, gasPrice: 1n }),
    isCode("SEND_FAILED"),
  );
});

test("cast never gets the server's stdin (the MCP channel) or its environment", async () => {
  process.env.LACRE_TEST_MARKER = "must-not-reach-cast";
  try {
    const cast = fakeCast('printf "stdin=%s env=%s" "$(cat)" "$(env | grep -c LACRE_TEST_MARKER)" >&2; exit 1');
    // The fake cast reports to stderr, which the signer must never surface; so check its effect directly.
    await assert.rejects(signer({ castBin: cast }).signTypedData(TYPED_DATA), isCode("SIGNING_FAILED"));
    // The probe signs with the real keystore only if it saw no stdin and no marker, so success proves both.
    const real = await signer().signTypedData(TYPED_DATA);
    const gated = fakeCast(`IN=$(cat); M=$(env | grep -c LACRE_TEST_MARKER); [ -z "$IN" ] && [ "$M" = 0 ] && printf '%s' '${"$"}{SIG}' && exit 0; exit 1`.replace("${SIG}", real));
    assert.equal(await signer({ castBin: gated }).signTypedData(TYPED_DATA), real);
  } finally {
    delete process.env.LACRE_TEST_MARKER;
  }
});

test("cast's own output never reaches the error, and malformed output is refused", async () => {
  const noisy = fakeCast('echo "secret-looking cast output" >&2; echo "more" ; exit 1');
  await assert.rejects(signer({ castBin: noisy }).signTypedData(TYPED_DATA), (error: unknown) =>
    error instanceof SignerError && !/secret-looking|more/.test(error.message),
  );
  const garbage = fakeCast("echo 0x1234; exit 0");
  const wellFormedButNotTheAgent = fakeCast(`printf '0x%0130d' 0; exit 0`);
  await assert.rejects(signer({ castBin: wellFormedButNotTheAgent }).signTypedData(TYPED_DATA), isCode("SIGNING_FAILED"));
  await assert.rejects(signer({ castBin: garbage }).signTypedData(TYPED_DATA), isCode("SIGNING_FAILED"));
  await assert.rejects(
    signer({ castBin: garbage }).sendLegacy({ rpcUrl: RPC, chainId: 440050, to: address, data: "0x", gasLimit: 21_000n, gasPrice: 1n }),
    isCode("SEND_FAILED"),
  );
});

test("a cast that hangs is stopped after the timeout", async () => {
  const slow = fakeCast("sleep 30");
  const started = Date.now();
  await assert.rejects(signer({ castBin: slow, timeoutMs: 500 }).signTypedData(TYPED_DATA), isCode("SIGNING_FAILED"));
  assert.ok(Date.now() - started < 5_000);
});

test("bad inputs are refused before cast runs", async () => {
  const never = fakeCast("exit 99");
  await assert.rejects(
    signer({ castBin: never }).sendLegacy({ rpcUrl: RPC, chainId: 440050, to: "0xnope" as Address, data: "0x", gasLimit: 21_000n, gasPrice: 1n }),
    isCode("SEND_FAILED"),
  );
  await assert.rejects(
    signer({ castBin: never }).sendLegacy({ rpcUrl: RPC, chainId: 440050, to: address, data: "zz" as Hex, gasLimit: 21_000n, gasPrice: 1n }),
    isCode("SEND_FAILED"),
  );
});

test("the key files are checked again before every use: a password file loosened after start stops signing and sending", async () => {
  const s = signer();
  chmodSync(passwordFile, 0o644);
  try {
    await assert.rejects(s.signTypedData(TYPED_DATA), isCode("SIGNING_FAILED"));
    await assert.rejects(s.sendLegacy({ rpcUrl: RPC, chainId: 440050, to: address, data: "0x", gasLimit: 21_000n, gasPrice: 1n }), isCode("SEND_FAILED"));
  } finally {
    chmodSync(passwordFile, 0o600);
  }
  assert.match(await s.signTypedData(TYPED_DATA), /^0x[0-9a-f]{130}$/i);
});
