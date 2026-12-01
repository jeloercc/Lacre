// Every signature and transaction goes through this file (addition A): right before each one it checks
// that the wallet is on the app's chain and still exposes the connected account, and refuses otherwise.
// Transactions are legacy (type 0), the safest choice on Aevum.
import {
  createWalletClient,
  custom,
  getAddress,
  isAddress,
  isAddressEqual,
  numberToHex,
  WaitForTransactionReceiptTimeoutError,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type TypedData,
  type TypedDataDefinition,
} from "viem";

/** The part of EIP-1193 the app uses. Wallet answers are untrusted and checked before use. */
export interface Eip1193Provider {
  request(args: { readonly method: string; readonly params?: unknown }): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  removeListener?(event: string, listener: (...args: unknown[]) => void): void;
}

export interface WalletSession {
  readonly provider: Eip1193Provider;
  readonly account: Address;
  /** The app's chain: every signature and transaction must happen on it. */
  readonly chain: Chain;
  /** The app's own RPC for that chain (not the wallet's): receipts are read here. */
  readonly rpc: Pick<PublicClient, "waitForTransactionReceipt">;
}

export type WalletErrorCode =
  | "WRONG_CHAIN"
  | "ACCOUNT_CHANGED"
  | "NO_ACCOUNT"
  | "BAD_RESPONSE"
  | "NOT_LANDED"
  | "RPC_UNREACHABLE"
  | "REVERTED";

export class WalletError extends Error {
  readonly code: WalletErrorCode;
  readonly expectedChainId: number | undefined;
  readonly actualChainId: number | undefined;
  /** Set once the wallet has returned a hash, so the UI can still link to it. */
  readonly transactionHash: Hex | undefined;

  constructor(code: WalletErrorCode, message: string, chains?: { expected: number; actual: number }, transactionHash?: Hex) {
    super(message);
    this.name = "WalletError";
    this.code = code;
    this.expectedChainId = chains?.expected;
    this.actualChainId = chains?.actual;
    this.transactionHash = transactionHash;
  }
}

/** EIP-3085 / EIP-3326: the wallet does not know this chain yet. */
const UNRECOGNIZED_CHAIN = 4902;
const HEX_QUANTITY = /^0x[0-9a-fA-F]{1,16}$/;

function wrongChain(expected: Chain, actual: number): WalletError {
  return new WalletError(
    "WRONG_CHAIN",
    `Your wallet is on chain ${actual}. Switch it to ${expected.name} (chain ${expected.id}) and try again.`,
    { expected: expected.id, actual },
  );
}

/** The wallet's current chain id, strictly parsed from its `eth_chainId` answer. */
export async function readWalletChainId(provider: Eip1193Provider): Promise<number> {
  const answer = await provider.request({ method: "eth_chainId" });
  if (typeof answer !== "string" || !HEX_QUANTITY.test(answer)) {
    throw new WalletError("BAD_RESPONSE", "Your wallet gave an unreadable chain id.");
  }
  return Number.parseInt(answer, 16);
}

/** Throws unless the wallet is on the app's chain and still exposes the connected account. */
export async function assertWalletReady(session: WalletSession): Promise<void> {
  const chainId = await readWalletChainId(session.provider);
  if (chainId !== session.chain.id) throw wrongChain(session.chain, chainId);
  const accounts = await session.provider.request({ method: "eth_accounts" });
  const stillThere =
    Array.isArray(accounts) && accounts.some((a) => typeof a === "string" && isAddress(a) && getAddress(a) === session.account);
  if (!stillThere) {
    throw new WalletError("ACCOUNT_CHANGED", "Your wallet no longer shows the connected account. Connect again.");
  }
}

/** Asks the wallet for access and returns its first account, checksummed. */
export async function connectWallet(provider: Eip1193Provider): Promise<Address> {
  const accounts = await provider.request({ method: "eth_requestAccounts" });
  const [first] = Array.isArray(accounts) ? accounts : [];
  if (typeof first !== "string" || !isAddress(first)) {
    throw new WalletError("NO_ACCOUNT", "Your wallet did not share an account.");
  }
  return getAddress(first);
}

function walletClient(session: WalletSession) {
  return createWalletClient({ account: session.account, chain: session.chain, transport: custom(session.provider) });
}

/** EIP-712 signature, only on the app's chain and only for a domain on that chain. */
export async function signTypedData<const T extends TypedData | Record<string, unknown>, P extends keyof T | "EIP712Domain">(
  session: WalletSession,
  typedData: TypedDataDefinition<T, P>,
): Promise<Hex> {
  const domainChainId = (typedData.domain as { chainId?: number | bigint } | undefined)?.chainId;
  if (domainChainId !== undefined && Number(domainChainId) !== session.chain.id) {
    throw wrongChain(session.chain, Number(domainChainId));
  }
  await assertWalletReady(session);
  return walletClient(session).signTypedData({ account: session.account, ...typedData } as never);
}

export interface LegacyTransaction {
  readonly to: Address;
  readonly data: Hex;
  readonly value?: bigint;
}

export interface SendOptions {
  /** Called with the hash as soon as the wallet returns it, so the UI can show "pending". */
  readonly onSubmitted?: (hash: Hex) => void;
  readonly timeoutMs?: number;
}

/** How long the app's RPC gets to see a transaction before we say it did not land. */
export const RECEIPT_TIMEOUT_MS = 120_000;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

async function readGasPrice(provider: Eip1193Provider): Promise<Hex> {
  const gasPrice = await provider.request({ method: "eth_gasPrice" });
  if (typeof gasPrice !== "string" || !HEX_QUANTITY.test(gasPrice)) {
    throw new WalletError("BAD_RESPONSE", "Your wallet gave an unreadable gas price.");
  }
  return gasPrice as Hex;
}

/**
 * A legacy (type 0) transaction from the connected account, only on the app's chain, then its receipt
 * from the app's own RPC (the wallet's RPC could be on another network). Sent to the wallet directly,
 * not through viem, so the request always carries `chainId` and an explicit `gasPrice`: the wallet must
 * refuse it on any other chain, even if the user switched networks while the prompt was open.
 */
export async function sendLegacyTransaction(
  session: WalletSession,
  tx: LegacyTransaction,
  options: SendOptions = {},
): Promise<TransactionReceipt> {
  await assertWalletReady(session);
  const gasPrice = await readGasPrice(session.provider);
  const request = {
    from: session.account,
    to: tx.to,
    data: tx.data,
    ...(tx.value === undefined ? {} : { value: numberToHex(tx.value) }),
    gasPrice,
    chainId: numberToHex(session.chain.id),
    type: "0x0",
  };
  const hash = await session.provider.request({ method: "eth_sendTransaction", params: [request] });
  if (typeof hash !== "string" || !TX_HASH.test(hash)) {
    throw new WalletError("BAD_RESPONSE", "Your wallet gave an unreadable transaction hash.");
  }
  options.onSubmitted?.(hash as Hex);
  return confirmOnAppRpc(session, hash as Hex, tx, options.timeoutMs ?? RECEIPT_TIMEOUT_MS);
}

async function confirmOnAppRpc(session: WalletSession, hash: Hex, tx: LegacyTransaction, timeout: number): Promise<TransactionReceipt> {
  const { chain } = session;
  let receipt: TransactionReceipt;
  try {
    receipt = await session.rpc.waitForTransactionReceipt({ hash, timeout });
  } catch (error: unknown) {
    if (error instanceof WaitForTransactionReceiptTimeoutError) {
      throw new WalletError(
        "NOT_LANDED",
        `The transaction did not land on ${chain.name}: our connection to that network never saw it. ` +
          `Check that your wallet is on ${chain.name}. Transaction hash: ${hash}.`,
        undefined,
        hash,
      );
    }
    throw new WalletError(
      "RPC_UNREACHABLE",
      `Could not check the transaction on ${chain.name}. Transaction hash: ${hash}.`,
      undefined,
      hash,
    );
  }
  const matches =
    receipt.transactionHash.toLowerCase() === hash.toLowerCase() &&
    isAddressEqual(receipt.from, session.account) &&
    receipt.to !== null &&
    isAddressEqual(receipt.to, tx.to);
  if (!matches) throw new WalletError("BAD_RESPONSE", "The network returned a receipt for a different transaction.", undefined, hash);
  if (receipt.status !== "success") {
    throw new WalletError("REVERTED", `The transaction failed on ${chain.name}. Transaction hash: ${hash}.`, undefined, hash);
  }
  return receipt;
}

function errorCode(error: unknown): unknown {
  if (typeof error !== "object" || error === null) return undefined;
  const { code, data } = error as { code?: unknown; data?: { originalError?: { code?: unknown } } };
  return code ?? data?.originalError?.code;
}

/** Asks the wallet to switch to `chain` (adding it first if the wallet does not know it), then checks it did. */
export async function switchToChain(provider: Eip1193Provider, chain: Chain): Promise<void> {
  const chainId = numberToHex(chain.id);
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (error: unknown) {
    if (errorCode(error) !== UNRECOGNIZED_CHAIN) throw error;
    const explorer = chain.blockExplorers?.default.url;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId,
          chainName: chain.name,
          nativeCurrency: chain.nativeCurrency,
          rpcUrls: [...chain.rpcUrls.default.http],
          ...(explorer ? { blockExplorerUrls: [explorer] } : {}),
        },
      ],
    });
  }
  const now = await readWalletChainId(provider);
  if (now !== chain.id) throw wrongChain(chain, now);
}
