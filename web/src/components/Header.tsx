"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { WalletMenu } from "./WalletProvider";

const links = [
  { href: "/keys", label: "Keys" },
  { href: "/merchant", label: "Merchant" },
  { href: "/pay", label: "Pay" },
  { href: "/receipts", label: "Receipts" },
] as const;

export function Header() {
  const pathname = usePathname();
  return (
    <header className="topbar">
      <div className="shell">
        <Link href="/" className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-name">Lacre</span>
        </Link>
        <nav className="nav" aria-label="Main">
          {links.map((l) => (
            <Link key={l.href} href={l.href} aria-current={pathname.startsWith(l.href) ? "page" : undefined}>
              {l.label}
            </Link>
          ))}
        </nav>
        <WalletMenu />
      </div>
    </header>
  );
}
