"use client";

// The Customer pay screen (task 8). The invoice is read and verified on our RPC and opened with one use of
// the payer's key. Verified on-chain fields are shown apart from the merchant-written text, which is
// labelled as unverified. Paying takes two explicit clicks: "Review payment" shows what the wallet will
// ask; "Pay" runs the last checks and asks the wallet. Nothing is stored, so a reload never pays.
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { formatAmount } from "@/lib/invoice/merchant";
import { openInvoice, parseInvoiceIdParam, payInvoice, preparePayment, type OpenedInvoice, type PaymentPlan } from "@/lib/invoice/pay";
import { formatTimestamp, groupedAddress } from "@/lib/format";
import { appNetwork, appRpc } from "@/lib/network";
import { UnlockVault } from "../keys/VaultSetup";
import { useFocusOnMount } from "../focus";
import { useNetworkStatus } from "../NetworkStatus";
import { ActionStatus, errorMessage, useAction } from "../useAction";
import { useVault } from "../VaultProvider";
import { useWallet } from "../WalletProvider";

const STATUS_LABEL: Readonly<Record<number, string>> = { 1: "Open", 2: "Paid", 3: "Cancelled" };



function Notice({ tone = "warn", children }: { tone?: "warn" | "bad" | "good"; children: ReactNode }) {
  return (
    <div className={`notice ${tone}`} role={tone === "bad" ? "alert" : "status"}>
      {children}
    </div>
  );
}

function InvoiceDetails({ opened }: { opened: OpenedInvoice }) {
  const { record, text } = opened;
  return (
    <>
      <section className="card stack" aria-labelledby="verified">
        <div className="row-between">
          <h2 id="verified">Verified on the network</h2>
          <span className={`status-pill ${record.status === 1 ? "warn" : "good"}`}>{STATUS_LABEL[record.status] ?? "Unknown"}</span>
        </div>
        <dl className="kv">
          <dt>Amount</dt>
          <dd>{`${formatAmount(record.amount)} tUSD8`}</dd>
          <dt>Payer (you)</dt>
          <dd className="mono">{record.payer}</dd>
          <dt>Signed by</dt>
          <dd>
            <span className="mono">{record.merchant}</span>
            <br />
            <span className="mono fine">{groupedAddress(record.merchant)}</span>
          </dd>
        </dl>
        <p className="fine">
          Lacre proves that this invoice was signed by the post-quantum key registered to the address above, and that nothing in it changed
          since. It does not prove who the merchant is: any name in the text below is written by the merchant and is not verified.
        </p>
      </section>
      <section className="card stack" aria-labelledby="merchant-written">
        <h2 id="merchant-written">Written by the merchant (not verified)</h2>
        <dl className="kv">
          <dt>Due date</dt>
          <dd>{text.dueDate}</dd>
        </dl>
        <p className="merchant-text">{text.description}</p>
      </section>
    </>
  );
}

function PaySection({ opened, lacre, onPaid }: { opened: OpenedInvoice; lacre: Address; onPaid: (hash: Hex) => void }) {
  const wallet = useWallet();
  const [plan, setPlan] = useState<PaymentPlan>();
  const explorer = appNetwork.hasExplorer ? appNetwork.chain.blockExplorers?.default.url : undefined;
  const review = useAction();
  const pay = useAction();

  const onReview = () =>
    review.run(async () => {
      setPlan(await preparePayment({ rpc: appRpc, lacre, token: appNetwork.token, chainId: BigInt(appNetwork.chain.id), record: opened.record }));
    });

  const onPay = () =>
    pay.run(async (setWorking) => {
      const session = wallet.session();
      if (!session || !plan) return;
      setWorking("Checking the invoice and your balances…");
      const receipt = await payInvoice({
        session,
        rpc: appRpc,
        lacre,
        token: appNetwork.token,
        plan,
        onSubmitted: (hash) => setWorking(`Paying: waiting for the network (${hash.slice(0, 10)}…).`),
      });
      setPlan(undefined);
      onPaid(receipt.transactionHash);
    });

  if (!plan) {
    return (
      <section className="card stack" aria-labelledby="pay">
        <h2 id="pay">Pay this invoice</h2>
        <p className="sub">First see exactly what your wallet will ask you to sign. Nothing is signed or sent yet.</p>
        <button type="button" className="btn" onClick={onReview} disabled={review.busy}>
          Review payment
        </button>
        <ActionStatus action={review} />
      </section>
    );
  }

  return <PlanView plan={plan} explorer={explorer} busy={pay.busy} onAppChain={wallet.onAppChain} onCancel={() => setPlan(undefined)} onPay={onPay} action={pay} />;
}

interface PlanViewProps {
  readonly plan: PaymentPlan;
  readonly explorer: string | undefined;
  readonly busy: boolean;
  readonly onAppChain: boolean;
  readonly onCancel: () => void;
  readonly onPay: () => void;
  readonly action: Parameters<typeof ActionStatus>[0]["action"];
}

function PlanView({ plan, explorer, busy, onAppChain, onCancel, onPay, action }: PlanViewProps) {
  const heading = useFocusOnMount<HTMLHeadingElement>();
  const reasonId = useId();
  return (
    <section className="card stack" aria-labelledby="pay">
      <h2 id="pay" ref={heading} tabIndex={-1}>
        Your wallet will ask you to sign this
      </h2>
      <p className="sub">
        Compare it with the wallet&apos;s prompt. If anything differs, reject it in the wallet. The invoice number and block let you check
        the invoice on the explorer, independently of this app.
      </p>
      <dl className="kv">
        <dt>Invoice number</dt>
        <dd className="mono">{plan.invoiceId}</dd>
        <dt>Created in block</dt>
        <dd>
          {plan.createdBlock.toString()}
          {explorer && (
            <>
              {" "}
              <a href={`${explorer}/block/${plan.createdBlock.toString()}`} rel="noreferrer noopener" target="_blank">
                Check it on the explorer
              </a>
            </>
          )}
        </dd>
        <dt>Type</dt>
        <dd>tUSD8 ReceiveWithAuthorization (EIP-3009)</dd>
        <dt>Amount</dt>
        <dd>{`${formatAmount(plan.amount)} tUSD8 (value ${plan.amount.toString()})`}</dd>
        <dt>Recipient contract (to)</dt>
        <dd>
          <span className="mono">{plan.recipient}</span>
          <br />
          <span className="mono fine">{groupedAddress(plan.recipient)}</span>
        </dd>
        <dt>Valid until</dt>
        <dd>{formatTimestamp(plan.validBefore)}</dd>
        <dt>Token contract</dt>
        <dd className="mono">{plan.token}</dd>
      </dl>
      <p className="fine">Then your wallet asks you to send one transaction to the same Lacre contract, which pays the merchant.</p>
      {!onAppChain && (
        <p className="form-error" id={reasonId}>
          Switch your wallet to {appNetwork.chain.name} first.
        </p>
      )}
      <div className="row">
        <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="btn big"
          onClick={onPay}
          disabled={busy || !onAppChain}
          aria-describedby={onAppChain ? undefined : reasonId}
        >
          {`Pay ${formatAmount(plan.amount)} tUSD8`}
        </button>
      </div>
      <ActionStatus action={action} />
    </section>
  );
}

function OpenedView({ invoiceId, account, lacre }: { invoiceId: Hex; account: Address; lacre: Address }) {
  const { vault } = useVault();
  const [opened, setOpened] = useState<OpenedInvoice>();
  const [error, setError] = useState<string>();
  const [paidHash, setPaidHash] = useState<Hex>();

  // Reading and verifying is read-only: it runs once the keys are unlocked. Paying never runs by itself.
  useEffect(() => {
    if (!vault) return;
    let cancelled = false;
    setOpened(undefined);
    setError(undefined);
    openInvoice({ vault, rpc: appRpc, lacre, chainId: BigInt(appNetwork.chain.id), account, invoiceId }).then(
      (result) => {
        if (!cancelled) setOpened(result);
      },
      (caught: unknown) => {
        if (!cancelled) setError(errorMessage(caught));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [vault, lacre, account, invoiceId, paidHash]);

  if (error) return <Notice tone="bad">{error}</Notice>;
  if (!opened) return <Notice>Reading and verifying the invoice…</Notice>;
  const explorer = appNetwork.hasExplorer ? appNetwork.chain.blockExplorers?.default.url : undefined;
  return (
    <div className="stack">
      <InvoiceDetails opened={opened} />
      {paidHash && (
        <Notice tone="good">
          Paid. Transaction <span className="mono">{paidHash}</span>
          {explorer && (
            <>
              {" "}
              <a href={`${explorer}/tx/${paidHash}`} rel="noreferrer noopener" target="_blank">
                View on the explorer
              </a>
            </>
          )}
        </Notice>
      )}
      {!paidHash && opened.record.status === 1 && <PaySection opened={opened} lacre={lacre} onPaid={setPaidHash} />}
    </div>
  );
}

export function PayScreen() {
  const params = useSearchParams();
  const network = useNetworkStatus();
  const { connection } = useWallet();
  const { status } = useVault();
  const lacre = network.network.lacre;

  let invoiceId: Hex;
  try {
    invoiceId = parseInvoiceIdParam(params.get("id"));
  } catch (caught: unknown) {
    return <Notice tone="bad">{errorMessage(caught)}</Notice>;
  }
  if (network.state === "checking") return <Notice>Checking the network…</Notice>;
  if (network.state === "failed" || !lacre) return <Notice tone="bad">Payments are disabled until the network check passes (see above).</Notice>;
  if (!connection) return <Notice>Connect the wallet account this invoice was sent to.</Notice>;
  if (status === "loading") return <Notice>Reading the keys stored in this browser…</Notice>;
  if (status === "empty" || status === "failed") {
    return (
      <Notice>
        Your keys are needed to open this invoice. <Link href="/keys">Set them up or restore your backup on the Keys page.</Link>
      </Notice>
    );
  }
  if (status === "locked") return <UnlockVault />;
  return <OpenedView invoiceId={invoiceId} account={connection.account} lacre={lacre} />;
}
