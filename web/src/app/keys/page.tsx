import type { Metadata } from "next";
import { KeysScreen } from "@/components/keys/KeysScreen";

export const metadata: Metadata = { title: "Keys" };

export default function KeysPage() {
  return (
    <main className="shell stack">
      <div className="page-head">
        <div>
          <h1>Keys</h1>
          <p className="lede">
            Create your post-quantum keys in this browser, save the encrypted backup, and register the public keys on-chain. Your secret
            keys never leave this browser unencrypted.
          </p>
        </div>
      </div>
      <KeysScreen />
    </main>
  );
}
