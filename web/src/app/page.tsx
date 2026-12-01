import Link from "next/link";

export default function HomePage() {
  return (
    <main className="shell stack">
      <div className="page-head">
        <h1>Lacre</h1>
        <p className="lede">
          Invoices encrypted to the payer with X-Wing and signed by the merchant with ML-DSA-65, paid in tUSD8 on QDay Aevum testnet.
          Your secret keys are created in this browser and never leave it unencrypted.
        </p>
      </div>
      <ol className="steps">
        <li><Link href="/keys">Keys</Link>: create your keys, save the encrypted backup, register them on-chain.</li>
        <li><Link href="/merchant">Merchant</Link>: write, encrypt, sign and publish an invoice.</li>
        <li><Link href="/pay">Pay</Link>: open an invoice, check it, then pay it.</li>
        <li><Link href="/receipts">Receipts</Link>: payments, key rotation and revocation, and your agent&apos;s mandate.</li>
      </ol>
    </main>
  );
}
