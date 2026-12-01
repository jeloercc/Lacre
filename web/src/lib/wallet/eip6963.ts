// EIP-6963 wallet discovery, with `window.ethereum` as the fallback for in-wallet mobile browsers.
// Announcements come from any extension on the page, so they are untrusted (addition E):
// the name is cleaned and shown as plain text, the icon is never read, malformed ones are dropped.
import type { Eip1193Provider } from "./guarded.ts";

export interface DiscoveredWallet {
  /** The announcement's uuid, or "injected" for the `window.ethereum` fallback. */
  readonly id: string;
  /** Cleaned for display as plain text. Untrusted: any extension can claim any name. */
  readonly name: string;
  /** Reverse-DNS id the wallet announced, or "" if it was missing or malformed. Untrusted too. */
  readonly rdns: string;
  readonly provider: Eip1193Provider;
}

/** Where discovery listens: `window` in the browser, a stand-in in tests. */
export type WalletWindow = EventTarget & { readonly ethereum?: unknown };

const ANNOUNCE = "eip6963:announceProvider";
const REQUEST = "eip6963:requestProvider";
export const MAX_WALLETS = 16;
export const MAX_NAME_CODE_POINTS = 40;
export const FALLBACK_NAME = "Browser wallet";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RDNS = /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63}){1,9}$/i;
// Control, format (zero-width, bidi overrides and isolates), line and paragraph separators.
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** A wallet name safe to show as plain text, or undefined if nothing readable is left. */
export function walletName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.normalize("NFC").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  const capped = Array.from(cleaned).slice(0, MAX_NAME_CODE_POINTS).join("").trim();
  return capped.length > 0 ? capped : undefined;
}

function isProvider(value: unknown): value is Eip1193Provider {
  return typeof value === "object" && value !== null && typeof (value as { request?: unknown }).request === "function";
}

/** Reads one announcement once, defensively: getters may throw and fields may have any type. */
function parseAnnouncement(detail: unknown): DiscoveredWallet | undefined {
  try {
    if (typeof detail !== "object" || detail === null) return undefined;
    const { info, provider } = detail as { info?: unknown; provider?: unknown };
    if (typeof info !== "object" || info === null || !isProvider(provider)) return undefined;
    const { uuid, name, rdns } = info as { uuid?: unknown; name?: unknown; rdns?: unknown };
    const cleanName = walletName(name);
    if (typeof uuid !== "string" || !UUID.test(uuid) || cleanName === undefined) return undefined;
    return { id: uuid.toLowerCase(), name: cleanName, rdns: typeof rdns === "string" && RDNS.test(rdns) ? rdns : "", provider };
  } catch {
    return undefined;
  }
}

function injectedFallback(target: WalletWindow, announced: readonly DiscoveredWallet[]): DiscoveredWallet[] {
  let ethereum: unknown;
  try {
    ethereum = target.ethereum;
  } catch {
    return [];
  }
  if (!isProvider(ethereum) || announced.some((w) => w.provider === ethereum)) return [];
  return [{ id: "injected", name: FALLBACK_NAME, rdns: "", provider: ethereum }];
}

/**
 * Listens for wallet announcements and asks every wallet to announce itself. `onChange` gets the full
 * list each time it changes (announced wallets first, then the fallback). Returns a function that stops listening.
 */
export function discoverWallets(target: WalletWindow, onChange: (wallets: readonly DiscoveredWallet[]) => void): () => void {
  let announced: readonly DiscoveredWallet[] = [];
  const publish = () => onChange([...announced, ...injectedFallback(target, announced)]);
  const onAnnounce = (event: Event) => {
    const wallet = parseAnnouncement((event as CustomEvent<unknown>).detail);
    if (!wallet || announced.length >= MAX_WALLETS || announced.some((w) => w.id === wallet.id)) return;
    announced = [...announced, wallet];
    publish();
  };
  target.addEventListener(ANNOUNCE, onAnnounce);
  target.dispatchEvent(new Event(REQUEST));
  publish();
  return () => target.removeEventListener(ANNOUNCE, onAnnounce);
}
