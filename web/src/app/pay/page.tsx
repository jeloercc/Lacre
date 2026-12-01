import type { Metadata } from "next";

export const metadata: Metadata = { title: "Pay" };

export default function PayPage() {
  return (
    <main className="shell stack">
      <div className="page-head">
        <h1>Pay</h1>
        <p className="lede">Open an invoice, check it, then pay it. Not available yet.</p>
      </div>
    </main>
  );
}
