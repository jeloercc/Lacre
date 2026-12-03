// Lacre's public network config: the only source of network values for the production build.
// These are public values, not secrets. They live in git so every change is reviewed, they are covered
// by the build id (web/build-id.ts hashes web/src), and every machine builds the same files.
// Environment variables cannot override them in a production build (see web/build-env.ts).
// web/test/network-config.test.mjs checks them against packages/aevum and the CSP's connect-src.

export interface NetworkConfig {
  readonly name: string;
  readonly chainId: number;
  readonly nativeCurrency: { readonly name: string; readonly symbol: string; readonly decimals: number };
  readonly rpcUrl: string;
  readonly explorerUrl: string;
  /** tUSD8, the payment token. */
  readonly tusd8: `0x${string}`;
  /** The Lacre contract. Undefined until it is deployed to Aevum; the startup check keeps the app disabled until then. */
  readonly lacre: `0x${string}` | undefined;
  /** The block Lacre was deployed in: event scans start here. Set together with `lacre`. */
  readonly lacreDeployBlock: bigint | undefined;
  /**
   * The only hostname the production app runs on. Passkeys are bound to the exact hostname they are
   * created on, so on any other one (another Vercel alias, a deployment URL) the app stays disabled.
   */
  readonly productionHostname: string;
}

export const PRODUCTION_NETWORK: NetworkConfig = {
  name: "QDay Aevum Testnet",
  chainId: 44005,
  nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrl: "https://rpc-test.qday.info",
  explorerUrl: "https://explorer-test.qday.info",
  tusd8: "0x456569838f1d43009A91ebA4263147Afd7233483",
  lacre: undefined,
  lacreDeployBlock: undefined,
  productionHostname: "lacre-psi.vercel.app",
};
