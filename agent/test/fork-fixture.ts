// Test fixture on `make fork` (chain 440050): a fresh Lacre, a throwaway agent keystore, and anvil's
// unlocked dev accounts as merchants, the agent's owner and another payer. The agent's one-time setup
// (acceptOwner, publishKey) is impersonated here because it is not what the tests check; every payment
// under test goes through cast with the agent's keystore.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  erc20Abi as standardErc20Abi,
  getAddress,
  http,
  stringToHex,
  toHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { ANVIL_ACCOUNTS, LACRE_KEY_KIND, TUSD8_ADDRESS, aevumFork, erc20Abi, lacreAbi, readLacreKey } from "@aevum-kit/aevum";
import {
  encodeInvoiceText,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  parseEncryptionPublicKey,
  randomSalt,
  seal,
  serializePublicKey,
  type SecretKey,
} from "@lacre/crypto";

export const RPC = "http://127.0.0.1:8555";
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const MERCHANT = ANVIL_ACCOUNTS[1]!;
export const OTHER_PAYER = ANVIL_ACCOUNTS[2]!;
export const OWNER = ANVIL_ACCOUNTS[4]!;
export const OTHER_MERCHANT = ANVIL_ACCOUNTS[5]!;

export const rpc = createPublicClient({ chain: aevumFork, transport: http(RPC) }) as PublicClient;
const wallet = createWalletClient({ chain: aevumFork, transport: http(RPC) });

export interface Fixture {
  readonly dir: string;
  readonly lacre: Address;
  readonly agent: Address;
  readonly configPath: string;
  readonly keystore: string;
  readonly passwordFile: string;
  readonly xwingFile: string;
  readonly merchantKey: SecretKey<"ml-dsa-65">;
  readonly otherMerchantKey: SecretKey<"ml-dsa-65">;
  /** An ML-DSA key that is not in the registry: invoices signed with it must not verify. */
  readonly unregisteredKey: SecretKey<"ml-dsa-65">;
  cleanup(): void;
}

export async function send(from: Address, functionName: string, args: readonly unknown[]): Promise<void> {
  const hash = await wallet.writeContract({
    account: from,
    chain: aevumFork,
    address: currentLacre,
    abi: lacreAbi,
    functionName: functionName as never,
    args: args as never,
    type: "legacy",
  });
  const receipt = await rpc.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`fixture: ${functionName} reverted`);
}

export async function asImpersonated(address: Address, run: () => Promise<void>): Promise<void> {
  await rpc.request({ method: "anvil_impersonateAccount" as never, params: [address] as never });
  try {
    await run();
  } finally {
    await rpc.request({ method: "anvil_stopImpersonatingAccount" as never, params: [address] as never });
  }
}

let currentLacre: Address;

export async function chainNow(): Promise<bigint> {
  return (await rpc.getBlock()).timestamp;
}

export async function setupFork(): Promise<Fixture> {
  const chainId = await rpc.getChainId();
  if (chainId !== 440050) throw new Error("These tests need `make fork` (chain 440050).");
  const deployed = execFileSync("make", ["deploy-lacre-fork"], { cwd: REPO_ROOT, encoding: "utf8" });
  const lacre = /Lacre\s+(0x[0-9a-fA-F]{40})/.exec(deployed)?.[1];
  if (!lacre) throw new Error("fixture: could not read the Lacre address");
  currentLacre = getAddress(lacre);

  const dir = mkdtempSync(join(tmpdir(), "lacre-agent-fork-"));
  chmodSync(dir, 0o700);
  const passwordFile = join(dir, "agent-evm.password");
  const password = randomBytes(16).toString("hex");
  writeFileSync(passwordFile, password, { mode: 0o600 });
  execFileSync("cast", ["wallet", "new", dir, "agent-evm.keystore", "--unsafe-password", password], { stdio: "ignore" });
  const keystore = join(dir, "agent-evm.keystore");
  chmodSync(keystore, 0o600);
  const agent = getAddress(
    execFileSync("cast", ["wallet", "address", "--keystore", keystore, "--password-file", passwordFile], { encoding: "utf8" }).trim(),
  );

  const agentKeys = await generateEncryptionKeyPair();
  const xwingFile = join(dir, "agent-xwing.key");
  writeFileSync(xwingFile, agentKeys.secretKey.bytes, { mode: 0o600 });
  await rpc.request({ method: "anvil_setBalance" as never, params: [agent, "0x8AC7230489E80000"] as never });
  await asImpersonated(agent, () =>
    send(agent, "publishKey", [LACRE_KEY_KIND.encryption, stringToHex(serializePublicKey(agentKeys.publicKey))]),
  );

  const merchantKeys = await generateSigningKeyPair();
  const otherMerchantKeys = await generateSigningKeyPair();
  const unregistered = await generateSigningKeyPair();
  const otherPayerKeys = await generateEncryptionKeyPair();
  await send(MERCHANT, "publishKey", [LACRE_KEY_KIND.signing, stringToHex(serializePublicKey(merchantKeys.publicKey))]);
  await send(OTHER_MERCHANT, "publishKey", [LACRE_KEY_KIND.signing, stringToHex(serializePublicKey(otherMerchantKeys.publicKey))]);
  await send(OTHER_PAYER, "publishKey", [LACRE_KEY_KIND.encryption, stringToHex(serializePublicKey(otherPayerKeys.publicKey))]);
  execFileSync("make", ["deal", `TO=${agent}`, "AMOUNT=50"], { cwd: REPO_ROOT, stdio: "ignore" });

  const configPath = join(dir, "agent.json");
  writeFileSync(
    configPath,
    JSON.stringify({ network: "fork", account: agent, lacre: currentLacre, evmKeystore: keystore, evmPasswordFile: passwordFile, xwingSecretKeyFile: xwingFile }),
    { mode: 0o600 },
  );

  return {
    dir,
    lacre: currentLacre,
    agent,
    configPath,
    keystore,
    passwordFile,
    xwingFile,
    merchantKey: merchantKeys.secretKey,
    otherMerchantKey: otherMerchantKeys.secretKey,
    unregisteredKey: unregistered.secretKey,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export async function bindAgent(fx: Fixture): Promise<void> {
  await asImpersonated(fx.agent, () => send(fx.agent, "acceptOwner", [OWNER]));
}

export interface InvoiceOptions {
  readonly merchant?: Address;
  readonly signingKey?: SecretKey<"ml-dsa-65">;
  readonly payer?: Address;
  readonly amount: bigint;
  readonly description?: string;
  readonly dueDate?: string;
  readonly tamper?: boolean;
}

export const DESCRIPTION = "Design work for the December release";

/** A merchant seals and publishes an invoice; returns its id. */
export async function createInvoice(fx: Fixture, options: InvoiceOptions): Promise<Hex> {
  const merchant = options.merchant ?? MERCHANT;
  const payer = options.payer ?? fx.agent;
  const payerKey = await readLacreKey(rpc, fx.lacre, payer, LACRE_KEY_KIND.encryption);
  const salt = randomSalt();
  const sealed = await seal({
    plaintext: encodeInvoiceText({ description: options.description ?? DESCRIPTION, dueDate: options.dueDate ?? "2026-12-31" }),
    chainId: 440050n,
    contract: fx.lacre,
    merchant,
    salt,
    payer,
    amount: options.amount,
    payerEncryptionKey: parseEncryptionPublicKey(payerKey.serialized, payerKey.keyHash),
    merchantSigningKey: options.signingKey ?? fx.merchantKey,
  });
  const ciphertext = Uint8Array.from(sealed.ciphertext);
  if (options.tamper) ciphertext[Math.floor(ciphertext.length / 2)]! ^= 0x01;
  await send(merchant, "createInvoice", [salt, payer, options.amount, toHex(ciphertext), toHex(sealed.signature)]);
  return sealed.invoiceId as Hex;
}

/** Moves tUSD8 from an unlocked or impersonated account. */
export async function transferTusd8(from: Address, to: Address, amount: bigint): Promise<void> {
  const hash = await wallet.writeContract({
    account: from,
    chain: aevumFork,
    address: TUSD8_ADDRESS,
    abi: standardErc20Abi,
    functionName: "transfer",
    args: [to, amount],
    type: "legacy",
  });
  const receipt = await rpc.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("fixture: tUSD8 transfer reverted");
}

export async function tusd8Balance(address: Address): Promise<bigint> {
  return rpc.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [address] });
}
