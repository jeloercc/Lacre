// Shared input and display rules: the strict EIP-55 address check (merchant payer, mandate agent and
// merchant) and how addresses and times are shown so users can compare them with their wallet.
import { getAddress, type Address } from "viem";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export type StrictAddress = { readonly ok: true; readonly address: Address } | { readonly ok: false; readonly reason: "invalid" | "checksum" };

/** Exactly 0x + 40 hex in its EIP-55 checksummed form; all-lowercase or a bad mixed case is "checksum". */
export function parseStrictAddress(text: string): StrictAddress {
  const value = text.trim();
  if (!ADDRESS.test(value) || value === ZERO_ADDRESS) return { ok: false, reason: "invalid" };
  if (getAddress(value) !== value) return { ok: false, reason: "checksum" };
  return { ok: true, address: value as Address };
}

/** `0x 3C44 CdDd B6a9 …`: the full address in groups of four, to check it character by character. */
export function groupedAddress(address: Address): string {
  return `0x ${address.slice(2).replace(/(.{4})/g, "$1 ").trim()}`;
}

/** Unix seconds as local time and UTC, so it can be matched with any wallet prompt. */
export function formatTimestamp(seconds: bigint): string {
  const date = new Date(Number(seconds) * 1000);
  return `${date.toLocaleString()} (${date.toISOString().replace("T", " ").slice(0, 19)} UTC)`;
}
