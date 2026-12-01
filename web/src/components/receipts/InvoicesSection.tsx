"use client";

// Receipts (task 9, addition 4): invoices you sent and received, scanned on our RPC with progress and a
// Stop button. Nothing is decrypted here: "Open" goes to /pay, which decrypts only that one invoice.
// Cancelling an open invoice you sent needs the confirmation step (addition 1).
import Link from "next/link";
import { useState } from "react";
import type { Address, Hex } from "viem";
import { cancelInvoice } from "@/lib/control/invoices";
import type { ReceiptRow } from "@/lib/control/receipts";
import { formatAmount } from "@/lib/invoice/merchant";
import { appRpc } from "@/lib/network";
import { errorMessage, useAction } from "../useAction";
import { ConfirmPanel } from "./ConfirmPanel";
import { useGuardedSend, type Receipts } from "./useReceipts";

const STATUS: Readonly<Record<number, string>> = { 1: "Open", 2: "Paid", 3: "Cancelled" };
const short = (value: string): string => `${value.slice(0, 6)}…${value.slice(-4)}`;

function ScanStatus({ receipts }: { receipts: Receipts }) {
  const { loading, progress, complete, rows } = receipts;
  if (loading) {
    return (
      <div className="stack-tight" role="status" aria-live="polite">
        <progress max={Number(progress?.total ?? 1n)} value={Number(progress?.done ?? 0n)} aria-label="Blocks scanned" />
        <div className="row-between">
          <span className="fine">
            {progress ? `Scanned ${progress.done.toString()} of ${progress.total.toString()} blocks` : "Starting…"}
          </span>
          <button type="button" className="btn ghost small" onClick={receipts.stop}>
            Stop
          </button>
        </div>
      </div>
    );
  }
  if (rows && !complete) return <p className="fine">Stopped early: this list may be missing older invoices.</p>;
  return null;
}

function Row({ row, account, lacre, onChanged }: { row: ReceiptRow; account: Address; lacre: Address; onChanged: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const action = useAction();
  const send = useGuardedSend();

  const onCancel = () =>
    action.run(async (setWorking) => {
      await cancelInvoice({ send: send(setWorking), rpc: appRpc, lacre, account, invoiceId: row.invoiceId as Hex });
      setConfirming(false);
      onChanged();
    });

  return (
    <>
      <tr>
        <td>{row.role === "merchant" ? "Sent" : "Received"}</td>
        <td className="mono wrap">{row.counterparty}</td>
        <td className="right num">{`${formatAmount(row.amount)} tUSD8`}</td>
        <td>{STATUS[row.status] ?? "Unknown"}</td>
        <td>
          {row.role === "payer" && (
            <Link
              href={`/pay?id=${row.invoiceId}`}
              className="btn ghost small"
              aria-label={`Open the invoice of ${formatAmount(row.amount)} tUSD8 from ${short(row.counterparty)}`}
            >
              Open
            </Link>
          )}
          {row.role === "merchant" && row.status === 1 && !confirming && (
            <button
              type="button"
              className="btn ghost small"
              onClick={() => setConfirming(true)}
              aria-label={`Cancel the invoice of ${formatAmount(row.amount)} tUSD8 to ${short(row.counterparty)}`}
            >
              Cancel
            </button>
          )}
        </td>
      </tr>
      {confirming && (
        <tr>
          <td colSpan={5}>
            <ConfirmPanel
              title={`Cancel the invoice of ${formatAmount(row.amount)} tUSD8 to ${row.counterparty}`}
              consequences={[
                "The payer will not be able to pay this invoice.",
                "Its number stays used: you can't publish another invoice under it.",
                "Your wallet asks you to send one transaction.",
              ]}
              confirmLabel="Cancel the invoice"
              action={action}
              onConfirm={onCancel}
              onBack={() => setConfirming(false)}
            />
          </td>
        </tr>
      )}
    </>
  );
}

export function InvoicesSection({ receipts, account, lacre }: { receipts: Receipts; account: Address; lacre: Address }) {
  const [error, setError] = useState<string>();
  const load = () => {
    setError(undefined);
    receipts.load().catch((caught: unknown) => setError(errorMessage(caught)));
  };

  return (
    <section className="card stack" aria-labelledby="receipts">
      <div className="row-between">
        <div>
          <h2 id="receipts">Invoices</h2>
          <p className="sub">Invoices you sent and received, read from the network. Opening one decrypts only that invoice.</p>
        </div>
        <button type="button" className="btn secondary small" onClick={load} disabled={receipts.loading}>
          {receipts.rows ? "Reload" : "Load invoices"}
        </button>
      </div>
      <ScanStatus receipts={receipts} />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {receipts.rows && receipts.rows.length === 0 && <p className="empty">No invoices yet.</p>}
      {receipts.rows && receipts.rows.length > 0 && (
        <div className="table-wrap">
          <table className="data">
            <caption className="sr-only">Your invoices</caption>
            <thead>
              <tr>
                <th scope="col">Direction</th>
                <th scope="col">With</th>
                <th scope="col" className="right">
                  Amount
                </th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {receipts.rows.map((row) => (
                <Row key={row.invoiceId} row={row} account={account} lacre={lacre} onChanged={load} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
