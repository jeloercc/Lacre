// The one network this build talks to, and the app's own RPC client for it.
// Production: exactly web/src/config/network.ts. Dev and test builds only: the local fork, when
// next.config.ts passes LACRE_DEV_FORK_LACRE (see web/build-env.ts). In a production build that value is
// the empty string, so the fork branch is removed from the bundle; web/test/network-config.test.mjs
// checks that no local RPC URL reaches web/out.
import { createPublicClient, defineChain, getAddress, http, isAddress, type Address, type Chain, type PublicClient } from "viem";
import { AEVUM_FORK_CHAIN_ID, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import { PRODUCTION_NETWORK, type NetworkConfig } from "../config/network.ts";

export interface AppNetwork {
  /** Short name for the UI. */
  readonly label: string;
  readonly chain: Chain;
  readonly token: Address;
  /** Undefined until Lacre is deployed on this network: the startup check then keeps the app disabled. */
  readonly lacre: Address | undefined;
  readonly deployBlock: bigint | undefined;
  readonly hasExplorer: boolean;
  /** The only hostname this build runs on (production); undefined for the local fork. */
  readonly canonicalHost: string | undefined;
}

function fromConfig(config: NetworkConfig): AppNetwork {
  const chain = defineChain({
    id: config.chainId,
    name: config.name,
    nativeCurrency: config.nativeCurrency,
    rpcUrls: { default: { http: [config.rpcUrl] } },
    blockExplorers: { default: { name: "Aevum Explorer", url: config.explorerUrl } },
    testnet: true,
  });
  return {
    label: "Aevum testnet",
    chain,
    token: config.tusd8,
    lacre: config.lacre,
    deployBlock: config.lacreDeployBlock,
    hasExplorer: true,
    canonicalHost: config.productionHostname,
  };
}

/**
 * Dev and test builds only. The fork copies Aevum's state, so tUSD8 has the same address. Its RPC URL
 * comes from build-env.ts rather than packages/aevum's aevumFork, so the production bundle never holds it.
 */
export function devFork(lacre: string, deployBlock: string, rpcUrl: string): AppNetwork {
  const production = fromConfig(PRODUCTION_NETWORK).chain;
  return {
    label: "Local fork",
    chain: defineChain({
      ...production,
      id: AEVUM_FORK_CHAIN_ID,
      name: "Aevum fork (local)",
      rpcUrls: { default: { http: [rpcUrl] } },
      blockExplorers: undefined,
    }),
    token: TUSD8_ADDRESS,
    lacre: isAddress(lacre) ? getAddress(lacre) : undefined,
    deployBlock: /^\d+$/.test(deployBlock) ? BigInt(deployBlock) : undefined,
    hasExplorer: false,
    canonicalHost: undefined,
  };
}

// Written out in full so Next.js can inline the value (see `env` in next.config.ts).
const devForkLacre = process.env.LACRE_DEV_FORK_LACRE ?? "";

export const appNetwork: AppNetwork = devForkLacre
  ? devFork(devForkLacre, process.env.LACRE_DEV_FORK_DEPLOY_BLOCK ?? "", process.env.LACRE_DEV_FORK_RPC ?? "")
  : fromConfig(PRODUCTION_NETWORK);

/** Reads, the startup check and transaction receipts all go through this client, never the wallet's RPC. */
export const appRpc: PublicClient = createPublicClient({ chain: appNetwork.chain, transport: http() });
