// Startup check (addition B): before the app enables any action, the RPC must answer as the app's chain
// and there must be contract code at the Lacre and tUSD8 addresses. Otherwise every action stays disabled.
import { isAddressEqual, type Address, type Chain, type Hex, type PublicClient } from "viem";
import { lacreAbi } from "@aevum-kit/aevum";

/** The RPC reads the check needs (a viem PublicClient has them all). */
export interface StartupClient {
  getChainId(): Promise<number>;
  getCode(args: { address: Address }): Promise<Hex | undefined>;
  readContract: PublicClient["readContract"];
}

export interface StartupExpectations {
  readonly chain: Chain;
  /** Undefined until Lacre is deployed on this network (web/src/config/network.ts). */
  readonly lacre: Address | undefined;
  readonly token: Address;
}

export interface StartupResult {
  readonly ok: boolean;
  /** Plain-language reasons, empty when `ok`. */
  readonly problems: readonly string[];
}

const hasCode = (code: Hex | undefined): boolean => code !== undefined && code.length > 2;

export async function checkStartup(client: StartupClient, expected: StartupExpectations): Promise<StartupResult> {
  const { chain, lacre, token } = expected;
  try {
    const chainId = await client.getChainId();
    if (chainId !== chain.id) {
      // Code read from another chain proves nothing, so stop here.
      return {
        ok: false,
        problems: [`The network answered as chain ${chainId}, but this app is built for ${chain.name} (chain ${chain.id}).`],
      };
    }
    const [lacreCode, tokenCode] = await Promise.all([
      lacre ? client.getCode({ address: lacre }) : Promise.resolve(undefined),
      client.getCode({ address: token }),
    ]);
    // Security review 8: the deployed Lacre must use the configured tUSD8.
    const lacreToken = lacre && hasCode(lacreCode) ? await client.readContract({ address: lacre, abi: lacreAbi, functionName: "token" }) : undefined;
    const problems = [
      ...(lacre ? [] : [`The Lacre contract address is not configured for ${chain.name}.`]),
      ...(lacre && !hasCode(lacreCode) ? [`No Lacre contract at ${lacre} on ${chain.name}.`] : []),
      ...(lacreToken && !isAddressEqual(lacreToken, token) ? [`The Lacre contract uses a different token (${lacreToken}), not tUSD8 at ${token}.`] : []),
      ...(hasCode(tokenCode) ? [] : [`No tUSD8 contract at ${token} on ${chain.name}.`]),
    ];
    return { ok: problems.length === 0, problems };
  } catch {
    return { ok: false, problems: [`Could not reach the ${chain.name} network. Check your connection and reload.`] };
  }
}
