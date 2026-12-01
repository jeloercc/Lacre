import Link from "next/link";

// Replaces Next.js's default 404 page, whose inline style attributes the strict CSP would block.
export default function NotFound() {
  return (
    <main className="shell stack">
      <div className="page-head">
        <h1>Page not found</h1>
        <p className="lede">
          This page doesn&apos;t exist. <Link href="/">Go to the start page</Link>.
        </p>
      </div>
    </main>
  );
}
