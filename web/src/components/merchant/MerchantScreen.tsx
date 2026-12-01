"use client";

// The Merchant screen (task 7): write the invoice, review exactly what the payer will see (addition 4),
// then seal, sign and publish it. The /pay link appears only after the invoice read back on our RPC
// matches what was sent (addition 5); it holds only the public invoice id.
import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { Address } from "viem";
import { createInvoice, formatAmount, prepareDraft, type CreatedInvoice, type InvoiceDraft } from "@/lib/invoice/merchant";
import { DESCRIPTION_MAX_CODE_POINTS } from "@/lib/invoice/text";
import { appNetwork, appRpc } from "@/lib/network";
import { sendLegacyTransaction } from "@/lib/wallet/guarded";
import { UnlockVault } from "../keys/VaultSetup";
import { useNetworkStatus } from "../NetworkStatus";
import { ActionStatus, errorMessage, useAction } from "../useAction";
import { useVault } from "../VaultProvider";
import { useWallet } from "../WalletProvider";

/** `0x 3C44 CdDd B6a9 …`: the full address in groups of four, to check it character by character. */
function grouped(address: Address): string {
  return `0x ${address.slice(2).replace(/(.{4})/g, "$1 ").trim()}`;
}

function DraftForm({ merchant, onReview }: { merchant: Address; onReview: (draft: InvoiceDraft) => void }) {
  const [error, setError] = useState<string>();

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      onReview(
        prepareDraft(
          {
            payer: String(data.get("payer") ?? ""),
            amount: String(data.get("amount") ?? ""),
            description: String(data.get("description") ?? ""),
            dueDate: String(data.get("dueDate") ?? ""),
          },
          merchant,
        ),
      );
      setError(undefined);
    } catch (caught: unknown) {
      setError(errorMessage(caught));
    }
  };

  return (
    <form className="card stack" onSubmit={onSubmit} aria-labelledby="new-invoice">
      <h2 id="new-invoice">New invoice</h2>
      <label className="field-label">
        Payer&apos;s wallet address (with its original upper and lower case)
        <input className="field" name="payer" autoComplete="off" spellCheck={false} required />
      </label>
      <label className="field-label">
        Amount in tUSD8 (up to 6 decimals)
        <input className="field" name="amount" inputMode="decimal" autoComplete="off" placeholder="12.50" required />
      </label>
      <label className="field-label">
        Due date
        <input className="field" name="dueDate" type="date" required />
      </label>
      <label className="field-label">
        Description (up to {DESCRIPTION_MAX_CODE_POINTS} characters; only the payer can read it)
        <textarea className="field" name="description" rows={5} required />
      </label>
      <button type="submit" className="btn">
        Review invoice
      </button>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

interface ReviewProps {
  readonly draft: InvoiceDraft;
  readonly merchant: Address;
  readonly lacre: Address;
  readonly onEdit: () => void;
  readonly onCreated: (created: CreatedInvoice) => void;
}

function Review({ draft, merchant, lacre, onEdit, onCreated }: ReviewProps) {
  const { vault } = useVault();
  const wallet = useWallet();
  const action = useAction();

  const onCreate = () =>
    action.run(async (setWorking) => {
      const session = wallet.session();
      if (!vault || !session) return;
      setWorking("Encrypting and signing the invoice…");
      const created = await createInvoice({
        vault,
        rpc: appRpc,
        lacre,
        chainId: BigInt(appNetwork.chain.id),
        merchant,
        draft,
        send: (tx) => {
          setWorking("Confirm the invoice in your wallet…");
          return sendLegacyTransaction(session, tx, {
            onSubmitted: (hash) => setWorking(`Publishing the invoice: waiting for the network (${hash.slice(0, 10)}…).`),
          });
        },
      });
      onCreated(created);
    });

  return (
    <section className="card stack" aria-labelledby="review-invoice">
      <div>
        <h2 id="review-invoice">Check before you send</h2>
        <p className="sub">
          This is exactly what the payer will see. Check the address character by character: look-alike addresses are a common scam.
        </p>
      </div>
      <dl className="kv">
        <dt>Payer</dt>
        <dd>
          <span className="mono">{draft.payer}</span>
          <br />
          <span className="mono fine">{grouped(draft.payer)}</span>
        </dd>
        <dt>Amount</dt>
        <dd>{`${formatAmount(draft.amount)} tUSD8`}</dd>
        <dt>Due date</dt>
        <dd>{draft.text.dueDate}</dd>
      </dl>
      <div className="stack-tight">
        <p className="fine">Written by you (merchant-written text). The payer sees it exactly like this:</p>
        <p className="merchant-text">{draft.text.description}</p>
      </div>
      {!wallet.onAppChain && <p className="form-error">Switch your wallet to {appNetwork.chain.name} first.</p>}
      <div className="row">
        <button type="button" className="btn ghost" onClick={onEdit} disabled={action.busy}>
          Edit
        </button>
        <button type="button" className="btn" onClick={onCreate} disabled={action.busy || !wallet.onAppChain}>
          Create invoice
        </button>
      </div>
      <ActionStatus action={action} />
    </section>
  );
}

function Created({ created, onNew }: { created: CreatedInvoice; onNew: () => void }) {
  const url = `${window.location.origin}${created.path}`;
  return (
    <section className="card stack" aria-labelledby="invoice-created">
      <h2 id="invoice-created">Invoice published</h2>
      <p className="sub">Send this link to the payer. It contains only the invoice number; the content is readable only with the payer&apos;s key.</p>
      <p className="mono merchant-link">{url}</p>
      <div className="row">
        <Link className="btn secondary" href={created.path}>
          Open the payment page
        </Link>
        <button type="button" className="btn ghost" onClick={onNew}>
          New invoice
        </button>
      </div>
    </section>
  );
}

export function MerchantScreen() {
  const network = useNetworkStatus();
  const { connection } = useWallet();
  const { status } = useVault();
  const [draft, setDraft] = useState<InvoiceDraft>();
  const [created, setCreated] = useState<CreatedInvoice>();
  const lacre = network.network.lacre;

  const startOver = () => {
    setCreated(undefined);
    setDraft(undefined);
  };

  if (network.state === "checking") {
    return (
      <p className="notice warn" role="status">
        Checking the network…
      </p>
    );
  }
  if (network.state === "failed" || !lacre) {
    return (
      <p className="notice bad" role="alert">
        Invoices are disabled until the network check passes (see above).
      </p>
    );
  }
  if (!connection) {
    return (
      <p className="notice warn" role="status">
        Connect your wallet first: invoices are sent from that account.
      </p>
    );
  }
  if (status === "loading") {
    return (
      <p className="notice warn" role="status">
        Reading the keys stored in this browser…
      </p>
    );
  }
  if (status === "empty" || status === "failed") {
    return (
      <p className="notice warn" role="status">
        You need registered keys to send invoices. <Link href="/keys">Set them up on the Keys page.</Link>
      </p>
    );
  }
  if (status === "locked") return <UnlockVault />;
  if (created) return <Created created={created} onNew={startOver} />;
  if (draft) return <Review draft={draft} merchant={connection.account} lacre={lacre} onEdit={() => setDraft(undefined)} onCreated={setCreated} />;
  return <DraftForm merchant={connection.account} onReview={setDraft} />;
}
