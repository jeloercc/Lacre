import type { Metadata } from "next";
import { ReceiptsScreen } from "@/components/receipts/ReceiptsScreen";

export const metadata: Metadata = { title: "Receipts" };

export default function ReceiptsPage() {
  return (
    <main className="shell stack">
      <div className="page-head">
        <div>
          <h1>Receipts and control</h1>
          <p className="lede">Your invoices, your registered keys, and the limits on your payment agent, all read from the network.</p>
        </div>
      </div>
      <ReceiptsScreen />
    </main>
  );
}
