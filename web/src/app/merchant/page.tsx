import type { Metadata } from "next";
import { MerchantScreen } from "@/components/merchant/MerchantScreen";

export const metadata: Metadata = { title: "Merchant" };

export default function MerchantPage() {
  return (
    <main className="shell stack">
      <div className="page-head">
        <div>
          <h1>Merchant</h1>
          <p className="lede">
            Write an invoice, check it, then publish it encrypted to the payer and signed with your post-quantum key. Only the payer can
            read it.
          </p>
        </div>
      </div>
      <MerchantScreen />
    </main>
  );
}
