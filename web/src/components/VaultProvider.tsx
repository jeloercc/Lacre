"use client";

// The vault for the whole app (task 5 design): IndexedDB storage, auto-lock (5 idle minutes, pagehide,
// freeze, bfcache restore), and a lock whenever the wallet's account or chain changes or the startup
// check fails. React state holds only public data: the vault's status, its unlock method and KeyInfo.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { installAutoLock } from "@/lib/vault/autolock";
import { VaultError } from "@/lib/vault/errors";
import { IndexedDbVaultStore } from "@/lib/vault/store";
import { Vault, type KeyInfo, type VaultState } from "@/lib/vault/vault";
import { useNetworkStatus } from "./NetworkStatus";
import { useWallet } from "./WalletProvider";

export type VaultStatus = "loading" | "failed" | VaultState;

export interface VaultContextValue {
  readonly vault: Vault | undefined;
  readonly status: VaultStatus;
  readonly method: "passkey" | "password" | undefined;
  readonly keys: readonly KeyInfo[];
  readonly error: string | undefined;
  refresh(): Promise<void>;
  lock(): void;
}

const VaultContext = createContext<VaultContextValue | undefined>(undefined);

export function VaultProvider({ children }: { children: ReactNode }) {
  const [vault, setVault] = useState<Vault>();
  const [status, setStatus] = useState<VaultStatus>("loading");
  const [method, setMethod] = useState<"passkey" | "password">();
  const [keys, setKeys] = useState<readonly KeyInfo[]>([]);
  const [error, setError] = useState<string>();
  const { connection } = useWallet();
  const network = useNetworkStatus();

  // IndexedDB exists only in the browser, so the vault is created after the first render.
  useEffect(() => setVault(new Vault(new IndexedDbVaultStore())), []);

  const refresh = useCallback(async () => {
    if (!vault) return;
    try {
      const state = await vault.state();
      setStatus(state);
      setMethod(state === "empty" ? undefined : (await vault.passkeyCredentialId()) ? "passkey" : "password");
      setKeys(state === "empty" ? [] : await vault.listKeys());
      setError(undefined);
    } catch (caught: unknown) {
      setStatus("failed");
      setError(caught instanceof VaultError ? caught.message : "Could not read the keys stored in this browser.");
    }
  }, [vault]);

  const lock = useCallback(() => {
    vault?.lock();
    void refresh();
  }, [vault, refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!vault) return;
    return installAutoLock(lock, { window, document });
  }, [vault, lock]);

  // A different account or chain must unlock again; so must an app whose network check failed.
  const account = connection?.account;
  const chainId = connection?.chainId;
  const seen = useRef<{ account: string | undefined; chainId: number | undefined } | undefined>(undefined);
  useEffect(() => {
    const previous = seen.current;
    seen.current = { account, chainId };
    if (previous && (previous.account !== account || previous.chainId !== chainId)) lock();
  }, [account, chainId, lock]);
  useEffect(() => {
    if (network.state === "failed") lock();
  }, [network.state, lock]);

  const value = useMemo<VaultContextValue>(
    () => ({ vault, status, method, keys, error, refresh, lock }),
    [vault, status, method, keys, error, refresh, lock],
  );
  return <VaultContext.Provider value={value}>{children}</VaultContext.Provider>;
}

export function useVault(): VaultContextValue {
  const value = useContext(VaultContext);
  if (!value) throw new Error("useVault must be used inside VaultProvider");
  return value;
}
