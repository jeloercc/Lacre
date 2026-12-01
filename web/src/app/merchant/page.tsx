import type { Metadata } from "next";

export const metadata: Metadata = { title: "Merchant" };

export default function MerchantPage() {
  return (
    <main className="shell stack">
      <div className="page-head">
        <h1>Merchant</h1>
        <p className="lede">Write, encrypt, sign and publish an invoice. Not available yet.</p>
      </div>
    </main>
  );
}
