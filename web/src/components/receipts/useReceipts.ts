"use client";

// Shared by the invoices and keys sections of the Receipts screen: the account's receipts (scanned on
// our RPC, stoppable, with progress) and a guarded send for every write (addition 5).
import { useCallback, useRef, useState } from "react";
import type { Address, Hex } from "viem";
import { loadReceipts, type ReceiptRow } from "@/lib/control/receipts";
import type { Send } from "@/lib/control/keys";
import { appNetwork, appRpc } from "@/lib/network";
import { WalletError, sendLegacyTransaction } from "@/lib/wallet/guarded";
import { useWallet } from "../WalletProvider";

export interface Receipts {
  readonly rows: readonly ReceiptRow[] | undefined;
  readonly complete: boolean;
  readonly loading: boolean;
  /** Blocks scanned so far, out of the total (two scans: sent and received). */
  readonly progress: { readonly done: bigint; readonly total: bigint } | undefined;
  load(): Promise<{ rows: readonly ReceiptRow[]; complete: boolean }>;
  stop(): void;
}

export function useReceipts(account: Address, lacre: Address): Receipts {
  const [rows, setRows] = useState<readonly ReceiptRow[]>();
  const [complete, setComplete] = useState(false);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<{ done: bigint; total: bigint }>();
  const controller = useRef<AbortController | undefined>(undefined);

  const load = useCallback(async () => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setLoading(true);
    setProgress(undefined);
    try {
      const result = await loadReceipts({
        client: appRpc,
        lacre,
        account,
        deployBlock: appNetwork.deployBlock,
        signal: current.signal,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      setRows(result.rows);
      setComplete(result.complete);
      return result;
    } finally {
      setLoading(false);
    }
  }, [account, lacre]);

  const stop = useCallback(() => controller.current?.abort(), []);
  return { rows, complete, loading, progress, load, stop };
}

/** A send through the guarded wallet (chain and account checked, legacy, receipt from our RPC). */
export function useGuardedSend(): (setWorking: (message: string) => void) => Send {
  const wallet = useWallet();
  return (setWorking) => {
    const session = wallet.session();
    if (!session) throw new WalletError("NO_ACCOUNT", "Connect your wallet first.");
    return (tx) => {
      setWorking("Confirm the transaction in your wallet…");
      return sendLegacyTransaction(session, tx, {
        onSubmitted: (hash: Hex) => setWorking(`Waiting for the network (${hash.slice(0, 10)}…).`),
      });
    };
  };
}
