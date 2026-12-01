// The agent's mandate (task 9, addition 3). Caps use the invoice amount parsing (6 decimals, integers);
// agent and merchant addresses use the strict EIP-55 check; expiry is a local date and time in the
// future. The owner can write only after the agent accepted them (acceptOwner). Every write is checked
// against storage on our RPC afterwards.
import { encodeFunctionData, isAddressEqual, type Address, type PublicClient } from "viem";
import { lacreAbi } from "@aevum-kit/aevum";
import { MAX_AMOUNT } from "@lacre/crypto";
import { parseStrictAddress } from "../format.ts";
import { parseAmount } from "../invoice/merchant.ts";
import { ControlError } from "./errors.ts";
import type { Send } from "./keys.ts";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const MAX_UINT64 = 2n ** 64n - 1n;

type Reader = Pick<PublicClient, "readContract" | "getBlock">;

export interface Caps {
  readonly perInvoiceCap: bigint;
  readonly dailyCap: bigint;
}

export function parseCaps(input: { readonly perInvoice: string; readonly daily: string }): Caps {
  const perInvoiceCap = parseAmount(input.perInvoice);
  const dailyCap = parseAmount(input.daily);
  if (perInvoiceCap > dailyCap) throw new ControlError("CAPS_INVALID");
  return { perInvoiceCap, dailyCap };
}

/** An address typed by the user (agent or merchant), in EIP-55 form. */
export function parseAccount(text: string): Address {
  const parsed = parseStrictAddress(text);
  if (!parsed.ok) throw new ControlError(parsed.reason === "checksum" ? "ADDRESS_CHECKSUM" : "ADDRESS_INVALID");
  return parsed.address;
}

/** `YYYY-MM-DDTHH:MM` (a datetime-local input, the user's local time) → unix seconds, after `now`. */
export function parseExpiry(text: string, now: bigint): bigint {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(text);
  if (!match) throw new ControlError("EXPIRY_INVALID");
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  const date = new Date(year, month - 1, day, hour, minute);
  const real =
    date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day && date.getHours() === hour && date.getMinutes() === minute;
  const seconds = BigInt(Math.floor(date.getTime() / 1000));
  if (!real || seconds <= now || seconds > MAX_UINT64) throw new ControlError("EXPIRY_INVALID");
  return seconds;
}

export interface AgentState {
  /** "not-accepted": the agent has not called acceptOwner yet; "other-owner": it accepted someone else. */
  readonly ownership: "not-accepted" | "other-owner" | "owner";
  readonly owner: Address;
  readonly revoked: boolean;
  readonly mandate: { readonly perInvoiceCap: bigint; readonly dailyCap: bigint; readonly expiresAt: bigint } | undefined;
  /** Only when a merchant was asked about. */
  readonly merchantAllowed: boolean | undefined;
}

export async function readAgent(client: Pick<PublicClient, "readContract">, lacre: Address, agent: Address, owner: Address, merchant?: Address): Promise<AgentState> {
  const read = { address: lacre, abi: lacreAbi } as const;
  const record = await client.readContract({ ...read, functionName: "agentOf", args: [agent] });
  const ownership = record.owner === ZERO_ADDRESS ? "not-accepted" : isAddressEqual(record.owner, owner) ? "owner" : "other-owner";
  const mandate = record.hasMandate ? await client.readContract({ ...read, functionName: "mandateOf", args: [agent] }) : undefined;
  const merchantAllowed = merchant ? await client.readContract({ ...read, functionName: "isMerchantAllowed", args: [agent, merchant] }) : undefined;
  return {
    ownership,
    owner: record.owner,
    revoked: record.revoked,
    mandate: mandate && { perInvoiceCap: mandate.perInvoiceCap, dailyCap: mandate.dailyCap, expiresAt: mandate.expiresAt },
    merchantAllowed,
  };
}

interface WriteDeps {
  readonly send: Send;
  readonly rpc: Reader;
  readonly lacre: Address;
  readonly owner: Address;
  readonly agent: Address;
}

async function requireOwner({ rpc, lacre, agent, owner }: WriteDeps): Promise<void> {
  if (isAddressEqual(agent, owner)) throw new ControlError("AGENT_IS_OWNER");
  const state = await readAgent(rpc, lacre, agent, owner);
  if (state.ownership === "not-accepted") throw new ControlError("AGENT_NOT_ACCEPTED");
  if (state.ownership === "other-owner") throw new ControlError("AGENT_OTHER_OWNER");
  if (state.revoked) throw new ControlError("AGENT_REVOKED");
}

export async function setMandate(deps: WriteDeps & Caps & { readonly expiresAt: bigint }): Promise<void> {
  const { send, rpc, lacre, agent, owner, perInvoiceCap, dailyCap, expiresAt } = deps;
  await requireOwner(deps);
  if (perInvoiceCap < 1n || perInvoiceCap > dailyCap || dailyCap > MAX_AMOUNT) throw new ControlError("CAPS_INVALID");
  const { timestamp } = await rpc.getBlock();
  if (expiresAt <= timestamp || expiresAt > MAX_UINT64) throw new ControlError("EXPIRY_INVALID");
  await send({
    to: lacre,
    data: encodeFunctionData({ abi: lacreAbi, functionName: "setMandate", args: [agent, perInvoiceCap, dailyCap, expiresAt] }),
  });
  const after = await readAgent(rpc, lacre, agent, owner);
  const confirmed =
    after.ownership === "owner" &&
    after.mandate?.perInvoiceCap === perInvoiceCap &&
    after.mandate.dailyCap === dailyCap &&
    after.mandate.expiresAt === expiresAt;
  if (!confirmed) throw new ControlError("NOT_CONFIRMED");
}

export async function setMerchantAllowed(deps: WriteDeps & { readonly merchant: Address; readonly allowed: boolean }): Promise<void> {
  const { send, rpc, lacre, agent, owner, merchant, allowed } = deps;
  await requireOwner(deps);
  await send({ to: lacre, data: encodeFunctionData({ abi: lacreAbi, functionName: "setMerchantAllowed", args: [agent, merchant, allowed] }) });
  const after = await readAgent(rpc, lacre, agent, owner, merchant);
  if (after.merchantAllowed !== allowed) throw new ControlError("NOT_CONFIRMED");
}

/** Permanent: a revoked mandate keeps blocking the agent. */
export async function revokeMandate(deps: WriteDeps): Promise<void> {
  const { send, rpc, lacre, agent, owner } = deps;
  await requireOwner(deps);
  await send({ to: lacre, data: encodeFunctionData({ abi: lacreAbi, functionName: "revokeMandate", args: [agent] }) });
  const after = await readAgent(rpc, lacre, agent, owner);
  if (!after.revoked) throw new ControlError("NOT_CONFIRMED");
}
