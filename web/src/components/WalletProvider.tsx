"use client";

// Wallet state for the whole app: EIP-6963 discovery (plus the window.ethereum fallback), connect,
// the wallet's current chain, and a `session()` for lib/wallet/guarded.ts, which re-checks the chain and
// account right before every signature and transaction (addition A). Wallet names are untrusted plain
// text and wallet icons are never rendered (addition E).
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Address } from "viem";
import { appNetwork, appRpc } from "@/lib/network";
import { discoverWallets, type DiscoveredWallet } from "@/lib/wallet/eip6963";
import { WalletError, connectWallet, readWalletChainId, switchToChain, type WalletSession } from "@/lib/wallet/guarded";

interface Connection {
  readonly wallet: DiscoveredWallet;
  readonly account: Address;
  /** Undefined until read, or if the wallet's answer was unreadable. */
  readonly chainId: number | undefined;
}

export interface WalletState {
  /** Undefined until discovery has run in the browser. */
  readonly wallets: readonly DiscoveredWallet[] | undefined;
  readonly connection: Connection | undefined;
  readonly onAppChain: boolean;
  readonly busy: boolean;
  readonly error: string | undefined;
  connect(wallet: DiscoveredWallet): Promise<void>;
  disconnect(): void;
  switchChain(): Promise<void>;
  /** The session to pass to signTypedData / sendLegacyTransaction, or undefined if not connected. */
  session(): WalletSession | undefined;
}

const USER_REJECTED = 4001;
const chain = appNetwork.chain;

/** A plain-language message. Wallet error texts are untrusted and can be long, so they are not shown. */
export function walletErrorMessage(error: unknown): string {
  if (error instanceof WalletError) return error.message;
  if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === USER_REJECTED) {
    return "You declined the request in your wallet.";
  }
  return "Your wallet returned an error. Try again.";
}

const WalletContext = createContext<WalletState | undefined>(undefined);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallets, setWallets] = useState<readonly DiscoveredWallet[]>();
  const [connection, setConnection] = useState<Connection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => discoverWallets(window as Window & { ethereum?: unknown }, setWallets), []);

  // Follow the connected wallet: a chain change updates the status, losing the account disconnects.
  useEffect(() => {
    if (!connection) return;
    const { provider } = connection.wallet;
    const onChainChanged = () => {
      readWalletChainId(provider).then(
        (chainId) => setConnection((c) => (c && c.wallet === connection.wallet ? { ...c, chainId } : c)),
        () => setConnection((c) => (c ? { ...c, chainId: undefined } : c)),
      );
    };
    const onAccountsChanged = (accounts: unknown) => {
      const list = Array.isArray(accounts) ? accounts : [];
      if (!list.some((a) => typeof a === "string" && a.toLowerCase() === connection.account.toLowerCase())) {
        setConnection(undefined);
        setError("Your wallet switched accounts. Connect again.");
      }
    };
    provider.on?.("chainChanged", onChainChanged);
    provider.on?.("accountsChanged", onAccountsChanged);
    return () => {
      provider.removeListener?.("chainChanged", onChainChanged);
      provider.removeListener?.("accountsChanged", onAccountsChanged);
    };
  }, [connection]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (caught: unknown) {
      setError(walletErrorMessage(caught));
    } finally {
      setBusy(false);
    }
  }, []);

  const connect = useCallback(
    (wallet: DiscoveredWallet) =>
      run(async () => {
        const account = await connectWallet(wallet.provider);
        const chainId = await readWalletChainId(wallet.provider);
        setConnection({ wallet, account, chainId });
      }),
    [run],
  );

  const switchChain = useCallback(
    () =>
      run(async () => {
        if (!connection) return;
        await switchToChain(connection.wallet.provider, chain);
        setConnection({ ...connection, chainId: chain.id });
      }),
    [connection, run],
  );

  const disconnect = useCallback(() => {
    setConnection(undefined);
    setError(undefined);
  }, []);

  const value = useMemo<WalletState>(
    () => ({
      wallets,
      connection,
      onAppChain: connection?.chainId === chain.id,
      busy,
      error,
      connect,
      disconnect,
      switchChain,
      session: () => (connection ? { provider: connection.wallet.provider, account: connection.account, chain, rpc: appRpc } : undefined),
    }),
    [wallets, connection, busy, error, connect, disconnect, switchChain],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletState {
  const state = useContext(WalletContext);
  if (!state) throw new Error("useWallet must be used inside WalletProvider");
  return state;
}

const short = (account: Address): string => `${account.slice(0, 6)}…${account.slice(-4)}`;

/** Header control: wallet names as plain text (never icons), the connected account and its chain. */
export function WalletMenu() {
  const { wallets, connection, onAppChain, busy, error, connect, disconnect, switchChain } = useWallet();

  return (
    <div className="wallet-menu">
      {connection ? (
        <>
          <span className="pill" title={connection.account}>
            <span className={onAppChain ? "dot" : "dot bad"} aria-hidden="true" />
            <span className="mono">{short(connection.account)}</span>
            <span className="sr-only">{onAppChain ? `connected on ${chain.name}` : "on the wrong network"}</span>
          </span>
          {!onAppChain && (
            <button type="button" className="btn warn small" onClick={switchChain} disabled={busy}>
              Switch to {chain.name}
            </button>
          )}
          <button type="button" className="btn ghost small" onClick={disconnect}>
            Disconnect
          </button>
        </>
      ) : wallets === undefined ? (
        <span className="fine">Looking for wallets…</span>
      ) : wallets.length === 0 ? (
        <span className="fine">No browser wallet found. Open this page in your wallet&apos;s browser.</span>
      ) : (
        wallets.map((wallet) => (
          <button key={wallet.id} type="button" className="btn secondary small" onClick={() => connect(wallet)} disabled={busy}>
            Connect {wallet.name}
          </button>
        ))
      )}
      {error && (
        <p className="wallet-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
