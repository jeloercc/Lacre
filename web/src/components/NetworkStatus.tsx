"use client";

// Runs the startup check (addition B) once per page load and shares the result. Screens must keep every
// action disabled until `useNetworkStatus().state === "ready"`.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPublicClient, http } from "viem";
import { TUSD8_ADDRESS } from "@aevum-kit/aevum";
import { defaultNetwork, type Network } from "@/lib/env";
import { checkStartup } from "@/lib/startup-check";

export type NetworkState = "checking" | "ready" | "failed";

export interface NetworkStatus {
  readonly network: Network;
  readonly state: NetworkState;
  readonly problems: readonly string[];
}

const initial: NetworkStatus = { network: defaultNetwork, state: "checking", problems: [] };
const NetworkStatusContext = createContext<NetworkStatus>(initial);

export function NetworkStatusProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<NetworkStatus>(initial);

  useEffect(() => {
    let cancelled = false;
    const { chain, lacre } = defaultNetwork;
    const client = createPublicClient({ chain, transport: http() });
    void checkStartup(client, { chain, lacre, token: TUSD8_ADDRESS }).then((result) => {
      if (cancelled) return;
      setStatus({ network: defaultNetwork, state: result.ok ? "ready" : "failed", problems: result.problems });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return <NetworkStatusContext.Provider value={status}>{children}</NetworkStatusContext.Provider>;
}

export function useNetworkStatus(): NetworkStatus {
  return useContext(NetworkStatusContext);
}

/** Shown under the header while the check runs, and as an alert if it fails. Nothing when ready. */
export function NetworkBanner() {
  const { network, state, problems } = useNetworkStatus();
  if (state === "ready") return null;
  if (state === "checking") {
    return (
      <div className="banner info" role="status">
        <div className="shell">Checking the {network.label} network…</div>
      </div>
    );
  }
  return (
    <div className="banner" role="alert">
      <div className="shell stack-tight">
        <strong>Lacre is disabled: the network check failed.</strong>
        <ul className="plain-list">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
