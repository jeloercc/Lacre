"use client";

// Runs the startup check (addition B) once per page load and shares the result. Screens must keep every
// action disabled until `useNetworkStatus().state === "ready"`.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { appNetwork, appRpc, type AppNetwork } from "@/lib/network";
import { checkAppStartup } from "@/lib/startup-check";

export type NetworkState = "checking" | "ready" | "failed";

export interface NetworkStatus {
  readonly network: AppNetwork;
  readonly state: NetworkState;
  readonly problems: readonly string[];
  /** Set when the page is on another hostname than the production one: where Lacre runs. */
  readonly canonicalUrl?: string;
}

const initial: NetworkStatus = { network: appNetwork, state: "checking", problems: [] };
const NetworkStatusContext = createContext<NetworkStatus>(initial);

export function NetworkStatusProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<NetworkStatus>(initial);

  useEffect(() => {
    let cancelled = false;
    const { chain, lacre, token, canonicalHost } = appNetwork;
    // The hostname comes first: on any other than the production one, nothing is enabled and no RPC call is made.
    void checkAppStartup(window.location.hostname, appRpc, { chain, lacre, token, canonicalHost }).then((result) => {
      if (cancelled) return;
      setStatus({ network: appNetwork, state: result.ok ? "ready" : "failed", problems: result.problems, canonicalUrl: result.canonicalUrl });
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
  const { network, state, problems, canonicalUrl } = useNetworkStatus();
  if (state === "ready") return null;
  if (canonicalUrl) {
    return (
      <div className="banner" role="alert">
        <div className="shell stack-tight">
          <strong>This is not Lacre&apos;s address.</strong>
          <p>
            Open Lacre at <a href={canonicalUrl}>{canonicalUrl}</a>. Passkeys and keys are bound to the address they are
            created on, so nothing can be created or used here.
          </p>
        </div>
      </div>
    );
  }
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
