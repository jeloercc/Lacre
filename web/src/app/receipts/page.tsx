import type { Metadata } from "next";

export const metadata: Metadata = { title: "Receipts" };

export default function ReceiptsPage() {
  return (
    <main className="shell stack">
      <div className="page-head">
        <h1>Receipts</h1>
        <p className="lede">Payments, key rotation and revocation, and your agent&apos;s mandate. Not available yet.</p>
      </div>
    </main>
  );
}
