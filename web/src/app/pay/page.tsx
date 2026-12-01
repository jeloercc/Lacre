import type { Metadata } from "next";
import { Suspense } from "react";
import { PayScreen } from "@/components/pay/PayScreen";

export const metadata: Metadata = { title: "Pay" };

export default function PayPage() {
  return (
    <main className="shell stack">
      <div className="page-head">
        <div>
          <h1>Pay</h1>
          <p className="lede">Open an invoice sent to you, check who signed it and what it says, then pay it in tUSD8.</p>
        </div>
      </div>
      {/* The invoice id comes from ?id=, which a static page reads in the browser. */}
      <Suspense fallback={<p className="notice warn">Loading…</p>}>
        <PayScreen />
      </Suspense>
    </main>
  );
}
