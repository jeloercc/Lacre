"use client";

// Receipts and control (task 9): invoices sent and received, key versions (revoke, rotate), and the
// agent's mandate. Reading needs only the network check and a connected wallet; rotating keys needs the
// vault unlocked; every write goes through the guarded wallet and is confirmed on our RPC.
import type { Address } from "viem";
import { useNetworkStatus } from "../NetworkStatus";
import { useWallet } from "../WalletProvider";
import { InvoicesSection } from "./InvoicesSection";
import { KeysSection } from "./KeysSection";
import { MandateSection } from "./MandateSection";
import { useReceipts } from "./useReceipts";

function Sections({ account, lacre }: { account: Address; lacre: Address }) {
  const receipts = useReceipts(account, lacre);
  return (
    <div className="stack">
      <InvoicesSection receipts={receipts} account={account} lacre={lacre} />
      <KeysSection receipts={receipts} account={account} lacre={lacre} />
      <MandateSection owner={account} lacre={lacre} />
    </div>
  );
}

export function ReceiptsScreen() {
  const network = useNetworkStatus();
  const { connection } = useWallet();
  const lacre = network.network.lacre;

  if (network.state === "checking") {
    return (
      <p className="notice warn" role="status">
        Checking the network…
      </p>
    );
  }
  if (network.state === "failed" || !lacre) {
    return (
      <p className="notice bad" role="alert">
        Receipts and controls are disabled until the network check passes (see above).
      </p>
    );
  }
  if (!connection) {
    return (
      <p className="notice warn" role="status">
        Connect your wallet to see your invoices, keys and agent.
      </p>
    );
  }
  return <Sections key={connection.account} account={connection.account} lacre={lacre} />;
}
