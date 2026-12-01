// Every signature and transaction goes through this file (addition A): right before each one it checks
// that the wallet is on the app's chain and still exposes the connected account, and refuses otherwise.
// Transactions are legacy (type 0), the safest choice on Aevum.
import {
  createWalletClient,
  custom,
  getAddress,
  isAddress,
  numberToHex,
  type Address,
  type Chain,
  type Hex,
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
}

export type WalletErrorCode = "WRONG_CHAIN" | "ACCOUNT_CHANGED" | "NO_ACCOUNT" | "BAD_RESPONSE";

export class WalletError extends Error {
  readonly code: WalletErrorCode;
  readonly expectedChainId: number | undefined;
  readonly actualChainId: number | undefined;

  constructor(code: WalletErrorCode, message: string, chains?: { expected: number; actual: number }) {
    super(message);
    this.name = "WalletError";
    this.code = code;
    this.expectedChainId = chains?.expected;
    this.actualChainId = chains?.actual;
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

/** A legacy (type 0) transaction from the connected account, only on the app's chain. Returns its hash. */
export async function sendLegacyTransaction(session: WalletSession, tx: LegacyTransaction): Promise<Hex> {
  await assertWalletReady(session);
  // viem leaves fees to the wallet for wallet-held accounts; an explicit gasPrice keeps the wallet from
  // switching to EIP-1559 fees.
  const gasPrice = await session.provider.request({ method: "eth_gasPrice" });
  if (typeof gasPrice !== "string" || !HEX_QUANTITY.test(gasPrice)) {
    throw new WalletError("BAD_RESPONSE", "Your wallet gave an unreadable gas price.");
  }
  return walletClient(session).sendTransaction({
    account: session.account,
    chain: session.chain,
    to: tx.to,
    data: tx.data,
    value: tx.value,
    gasPrice: BigInt(gasPrice),
    type: "legacy",
  });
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
