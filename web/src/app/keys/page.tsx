import type { Metadata } from "next";

export const metadata: Metadata = { title: "Keys" };

export default function KeysPage() {
  return (
    <main className="shell stack">
      <div className="page-head">
        <h1>Keys</h1>
        <p className="lede">Create your keys, save the encrypted backup and register them on-chain. Not available yet.</p>
      </div>
    </main>
  );
}
