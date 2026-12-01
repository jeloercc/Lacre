// The Playwright run on `make fork` (task 10): the full flow in a real browser under the real CSP, the
// tampered-invoice case, and the browser-only parts listed in docs/plans/step-6-web.md (task 10): passkey
// prompts with a virtual authenticator, IndexedDB across a reload, a stale second tab, the
// back/forward-cache restore, idle lock, and tab switches. Every test fails on any console error, page
// error or CSP violation.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { encodeFunctionData, keccak256, toHex } from "viem";
import { lacreAbi } from "@aevum-kit/aevum";
import {
  MERCHANT,
  PAYER,
  VAULT_PASSWORD,
  addAuthenticator,
  connectAndUnlock,
  connectWallet,
  forkRpc,
  installTestWallet,
  saveAndCheckBackup,
  setUpKeys,
  state,
  watchErrors,
} from "./fixtures";

const downloads = mkdtempSync(join(tmpdir(), "lacre-e2e-"));
const OTHER = "0x90F79bf6EB2c4f870365E785982E1f101E93b906"; // anvil's public dev account 3
const OTHER_UV = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65"; // anvil's public dev account 4

test.describe.serial("Lacre on the fork", () => {
  let merchantContext: BrowserContext;
  let payerContext: BrowserContext;
  let merchant: Page;
  let payer: Page;
  const errors: string[][] = [];

  test.beforeAll(async ({ browser }) => {
    merchantContext = await browser.newContext({ acceptDownloads: true });
    payerContext = await browser.newContext({ acceptDownloads: true });
    merchant = await merchantContext.newPage();
    payer = await payerContext.newPage();
    await installTestWallet(merchant, MERCHANT);
    await installTestWallet(payer, PAYER);
    await addAuthenticator(payer);
    errors.push(watchErrors(merchant), watchErrors(payer));
  });

  test.afterEach(() => {
    for (const list of errors) expect(list, "no console error, page error or CSP violation").toEqual([]);
  });

  test.afterAll(async () => {
    await merchantContext.close();
    await payerContext.close();
  });

  test("keys: the payer with a passkey (PRF), the merchant with a password, both backed up and registered", async () => {
    await setUpKeys(payer, "passkey", downloads);
    await setUpKeys(merchant, "password", downloads);
  });

  test("the merchant sends an invoice; the payer opens, reviews and pays it; receipts show it", async () => {
    await merchant.goto("/merchant");
    await connectAndUnlock(merchant, "password");
    await merchant.getByLabel("Payer's wallet address (with its original upper and lower case)").fill(PAYER);
    await merchant.getByLabel("Amount in tUSD8 (up to 6 decimals)").fill("2.5");
    await merchant.getByLabel("Due date").fill("2026-12-31");
    await merchant.getByLabel(/^Description/).fill("E2E: design work\nThank you");
    await merchant.getByRole("button", { name: "Review invoice" }).click();
    await expect(merchant.getByText("Written by you (merchant-written text)", { exact: false })).toBeVisible();
    await merchant.getByRole("button", { name: "Create invoice" }).click();
    await expect(merchant.getByRole("heading", { name: "Invoice published" })).toBeVisible({ timeout: 120_000 });
    const link = new URL(await merchant.locator(".merchant-link").innerText());
    const invoicePath = `${link.pathname}${link.search}`;
    expect(invoicePath).toMatch(/^\/pay\?id=0x[0-9a-f]{64}$/);

    await payer.goto(invoicePath);
    await connectAndUnlock(payer, "passkey");
    await expect(payer.getByRole("heading", { name: "Verified on the network" })).toBeVisible({ timeout: 60_000 });
    await expect(payer.getByText("2.5 tUSD8").first()).toBeVisible();
    await expect(payer.getByText(MERCHANT).first()).toBeVisible();
    await expect(payer.getByRole("heading", { name: "Written by the merchant (not verified)" })).toBeVisible();
    await expect(payer.getByText("E2E: design work", { exact: false })).toBeVisible();
    await payer.getByRole("button", { name: "Review payment" }).click();
    await expect(payer.getByRole("heading", { name: "Your wallet will ask you to sign this" })).toBeVisible();
    await expect(payer.getByText(state.lacre).first()).toBeVisible();
    await expect(payer.getByText("Invoice number", { exact: true })).toBeVisible();
    await payer.getByRole("button", { name: "Pay 2.5 tUSD8" }).click();
    await expect(payer.getByText(/^Paid\./)).toBeVisible({ timeout: 120_000 });

    await payer.goto("/receipts");
    await connectWallet(payer);
    await payer.getByRole("button", { name: "Load invoices" }).click();
    await expect(payer.getByRole("row", { name: /Received.*2\.5 tUSD8.*Paid/ })).toBeVisible({ timeout: 60_000 });
    await expect(payer.getByRole("link", { name: /^Open the invoice of 2\.5 tUSD8 from 0x/ })).toBeVisible();
  });

  test("a tampered invoice is refused and offers no payment", async () => {
    // Published straight to the contract with bytes of the right sizes that are not a real sealed invoice.
    const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const ciphertext = toHex(crypto.getRandomValues(new Uint8Array(2174)));
    const signature = toHex(crypto.getRandomValues(new Uint8Array(3309)));
    const data = encodeFunctionData({ abi: lacreAbi, functionName: "createInvoice", args: [salt, PAYER, 1_000_000n, ciphertext, signature] });
    await forkRpc("eth_sendTransaction", [{ from: MERCHANT, to: state.lacre, data, type: "0x0" }]);
    const id = keccak256(`0x${"0".repeat(24)}${MERCHANT.slice(2).toLowerCase()}${salt.slice(2)}`);
    await payer.goto(`/pay?id=${id}`);
    await connectAndUnlock(payer, "passkey");
    await expect(payer.getByText(/This invoice failed verification/)).toBeVisible({ timeout: 60_000 });
    await expect(payer.getByRole("button", { name: "Review payment" })).toHaveCount(0);
  });

  test("keys survive a reload (IndexedDB) and unlock again with the passkey", async () => {
    await payer.goto("/keys");
    await payer.reload();
    await connectWallet(payer);
    await payer.getByRole("button", { name: "Unlock with your passkey" }).click();
    await expect(payer.getByRole("button", { name: "Lock now" })).toBeVisible();
    await expect(payer.getByRole("cell", { name: /^Version \d+$/ })).toHaveCount(2);
  });

  test("an assertion without user verification does not unlock", async ({ browser }) => {
    // Its own context and authenticator: Chrome's virtual authenticator keeps refusing after its
    // user-verification setting is switched off and on again, so the shared one is never toggled.
    const context = await browser.newContext();
    const page = await context.newPage();
    await installTestWallet(page, OTHER_UV);
    const own = await addAuthenticator(page);
    const pageErrors = watchErrors(page);
    await page.goto("/keys");
    await connectWallet(page);
    await page.getByRole("button", { name: "Use a passkey (recommended)" }).click();
    await page.getByRole("button", { name: "Lock now" }).click();
    await own.setUserVerified(false);
    await page.getByRole("button", { name: "Unlock with your passkey" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Lock now" })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test("switching tabs does not lock; leaving and coming back (back/forward cache) does", async () => {
    const other = await payerContext.newPage();
    await other.goto("/");
    await other.bringToFront();
    await payer.bringToFront();
    await expect(payer.getByRole("button", { name: "Lock now" })).toBeVisible();
    await other.close();
    await payer.goto("about:blank");
    await payer.goBack();
    // Headless Chromium may reload the page instead of restoring it from the back/forward cache: either
    // way the keys must come back locked.
    await connectWallet(payer);
    await expect(payer.getByRole("button", { name: "Unlock with your passkey" })).toBeVisible();
    // The restore path itself: a pageshow with persisted = true (what a bfcache restore delivers) locks.
    await payer.getByRole("button", { name: "Unlock with your passkey" }).click();
    await expect(payer.getByRole("button", { name: "Lock now" })).toBeVisible();
    await payer.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await expect(payer.getByRole("button", { name: "Unlock with your passkey" })).toBeVisible();
  });

  test("five minutes without input lock the keys", async () => {
    await payer.clock.install();
    await payer.goto("/keys");
    await connectWallet(payer);
    await payer.getByRole("button", { name: "Unlock with your passkey" }).click();
    await expect(payer.getByRole("button", { name: "Lock now" })).toBeVisible();
    await payer.clock.fastForward("05:01");
    await expect(payer.getByRole("button", { name: "Unlock with your passkey" })).toBeVisible();
  });

  test("an authenticator without PRF falls back to the password path", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await installTestWallet(page, OTHER);
    await addAuthenticator(page, { hasPrf: false });
    const pageErrors = watchErrors(page);
    await page.goto("/keys");
    await connectWallet(page);
    await page.getByRole("button", { name: "Use a passkey (recommended)" }).click();
    await expect(page.getByText(/can't protect keys here\. Use a password instead\./)).toBeVisible();
    await expect(page.getByLabel("Password (at least 15 characters)")).toBeVisible();
    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test("a stale second tab can't register a key again", async () => {
    const tabA = merchant;
    const tabB = await merchantContext.newPage();
    await installTestWallet(tabB, MERCHANT);
    const tabErrors = watchErrors(tabB);
    const unlock = async (tab: Page) => {
      if (await tab.getByLabel("Password", { exact: true }).isVisible()) {
        await tab.getByLabel("Password", { exact: true }).fill(VAULT_PASSWORD);
        await tab.getByRole("button", { name: "Unlock" }).click();
        await expect(tab.getByRole("button", { name: "Lock now" })).toBeVisible();
      }
    };
    // Rotation in tab A creates one new signing key at version 0; then both tabs reach the register step.
    await tabA.goto("/keys");
    await connectWallet(tabA);
    await unlock(tabA);
    await tabA.getByRole("link", { name: "Receipts" }).click();
    await tabA.getByRole("button", { name: "Rotate: create a new signing key" }).click();
    await expect(tabA.getByText(/New key created/)).toBeVisible();
    await tabA.getByRole("link", { name: "Go to the Keys page" }).click();
    await saveAndCheckBackup(tabA, downloads);
    await tabB.goto("/keys");
    await connectWallet(tabB);
    await unlock(tabB);
    await saveAndCheckBackup(tabB, downloads);

    const activeVersion = async () => {
      const data = encodeFunctionData({ abi: lacreAbi, functionName: "activeKey", args: [MERCHANT, 1] });
      const result = (await forkRpc("eth_call", [{ to: state.lacre, data }, "latest"])) as string;
      return BigInt(result.slice(0, 66));
    };
    const before = await activeVersion();
    await tabB.getByRole("button", { name: /^Register \d+ keys?$/ }).click();
    await expect(tabB.getByText(/Your keys are registered on/)).toBeVisible({ timeout: 120_000 });
    // Tab A still shows the key as unregistered. Registering from it must not publish the key again.
    await tabA.getByRole("button", { name: /^Register \d+ keys?$/ }).click();
    await expect(tabA.getByRole("alert")).toBeVisible({ timeout: 60_000 });
    expect(await activeVersion()).toBe(before + 1n);
    expect(tabErrors).toEqual([]);
    await tabB.close();
  });
});
