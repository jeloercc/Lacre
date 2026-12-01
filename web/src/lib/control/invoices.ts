// Cancelling an invoice (task 9): only the merchant's own open invoice, and the cancellation must show
// on our RPC afterwards. A cancelled invoice can never be paid, and its id stays taken.
import { encodeFunctionData, isAddressEqual, type Address, type Hex, type PublicClient } from "viem";
import { LACRE_INVOICE_STATUS, lacreAbi } from "@aevum-kit/aevum";
import { ControlError } from "./errors.ts";
import type { Send } from "./keys.ts";

export async function cancelInvoice(deps: {
  readonly send: Send;
  readonly rpc: Pick<PublicClient, "readContract">;
  readonly lacre: Address;
  readonly account: Address;
  readonly invoiceId: Hex;
}): Promise<void> {
  const { send, rpc, lacre, account, invoiceId } = deps;
  const read = { address: lacre, abi: lacreAbi, functionName: "invoiceOf", args: [invoiceId] } as const;
  const before = await rpc.readContract(read);
  if (before.status !== LACRE_INVOICE_STATUS.open || !isAddressEqual(before.merchant, account)) throw new ControlError("CANNOT_CANCEL");
  await send({ to: lacre, data: encodeFunctionData({ abi: lacreAbi, functionName: "cancelInvoice", args: [invoiceId] }) });
  const after = await rpc.readContract(read);
  if (after.status !== LACRE_INVOICE_STATUS.cancelled) throw new ControlError("NOT_CONFIRMED");
}
