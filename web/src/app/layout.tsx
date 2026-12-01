import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Header } from "@/components/Header";
import { NetworkBanner, NetworkStatusProvider } from "@/components/NetworkStatus";
import { VaultProvider } from "@/components/VaultProvider";
import { WalletProvider } from "@/components/WalletProvider";
import "./globals.css";

// No web fonts: system font stacks only (globals.css), so nothing is fetched from a third party.
export const metadata: Metadata = {
  title: { default: "Lacre", template: "%s · Lacre" },
  description: "Post-quantum encrypted and signed invoices, paid in tUSD8 on QDay Aevum testnet.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <NetworkStatusProvider>
          <WalletProvider>
            <VaultProvider>
              <Header />
              <NetworkBanner />
              {children}
            </VaultProvider>
          </WalletProvider>
        </NetworkStatusProvider>
      </body>
    </html>
  );
}
