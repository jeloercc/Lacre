import { isAddress, type Address, type Chain } from "viem";
import { aevumFork, aevumTestnet } from "@aevum-kit/aevum";

export type NetworkKey = "aevum" | "fork";

export interface Network {
  readonly key: NetworkKey;
  /** Short name for the UI. */
  readonly label: string;
  readonly chain: Chain;
  /** The Lacre contract on this network, if one is configured. */
  readonly lacre?: Address;
  /** Only scan events from this block onward. */
  readonly deployBlock?: bigint;
  /** Explorer links only make sense on the real testnet. */
  readonly hasExplorer: boolean;
}

const address = (v: string | undefined): Address | undefined => (v && isAddress(v.trim()) ? (v.trim() as Address) : undefined);
const block = (v: string | undefined): bigint | undefined => (v && /^\d+$/.test(v.trim()) ? BigInt(v.trim()) : undefined);

// NEXT_PUBLIC_* values must be written out in full so Next.js can inline them into the static files.
const all: Readonly<Record<NetworkKey, Network>> = {
  aevum: {
    key: "aevum",
    label: "Aevum testnet",
    chain: aevumTestnet,
    lacre: address(process.env.NEXT_PUBLIC_LACRE_AEVUM),
    deployBlock: block(process.env.NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM),
    hasExplorer: true,
  },
  fork: {
    key: "fork",
    label: "Local fork",
    chain: aevumFork,
    lacre: address(process.env.NEXT_PUBLIC_LACRE_FORK),
    deployBlock: block(process.env.NEXT_PUBLIC_DEPLOY_BLOCK_FORK),
    hasExplorer: false,
  },
};

const requested = (process.env.NEXT_PUBLIC_NETWORKS ?? "aevum")
  .split(",")
  .map((k) => k.trim())
  .filter((k): k is NetworkKey => k in all);

/** The networks the app offers, in the order of NEXT_PUBLIC_NETWORKS. The first one is the default. */
export const networks: readonly [Network, ...Network[]] = (() => {
  const keys = [...new Set(requested)];
  return (keys.length ? keys : (["aevum"] as NetworkKey[])).map((k) => all[k]) as [Network, ...Network[]];
})();

export const defaultNetwork = networks[0];
