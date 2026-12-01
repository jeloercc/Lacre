"use client";

// The Keys screen (task 6). Nothing is enabled until the startup check passed (addition B) and a wallet is
// connected: keys belong to the connected account. Then: create the vault, unlock it, or work with keys.
import { useNetworkStatus } from "../NetworkStatus";
import { useVault } from "../VaultProvider";
import { useWallet } from "../WalletProvider";
import { KeysPanel } from "./KeysPanel";
import { CreateVault, UnlockVault } from "./VaultSetup";

function Notice({ children, tone = "warn" }: { children: string; tone?: "warn" | "bad" }) {
  return (
    <p className={`notice ${tone}`} role={tone === "bad" ? "alert" : "status"}>
      {children}
    </p>
  );
}

export function KeysScreen() {
  const network = useNetworkStatus();
  const { connection } = useWallet();
  const { status, error } = useVault();
  const lacre = network.network.lacre;

  if (network.state === "checking") return <Notice>Checking the network…</Notice>;
  if (network.state === "failed" || !lacre) return <Notice tone="bad">Keys are disabled until the network check passes (see above).</Notice>;
  if (!connection) return <Notice>Connect your wallet first: your keys belong to that account.</Notice>;
  if (status === "loading") return <Notice>Reading the keys stored in this browser…</Notice>;
  if (status === "failed") return <Notice tone="bad">{error ?? "Could not read the keys stored in this browser."}</Notice>;
  if (status === "empty") return <CreateVault label={`Lacre ${connection.account.slice(0, 6)}…${connection.account.slice(-4)}`} />;
  if (status === "locked") return <UnlockVault />;
  return <KeysPanel account={connection.account} lacre={lacre} />;
}
