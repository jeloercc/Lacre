// Shared pieces of the Playwright run (task 10). The test wallet (addition G) holds no private key: it
// answers with anvil's public dev accounts and forwards eth_sendTransaction and eth_signTypedData_v4 to
// anvil on `make fork`, which signs with its unlocked accounts. It lives only here and is injected by the
// test; web/test/csp.test.mjs fails if its marker ever appears in web/out.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";

export const FORK_RPC = "http://127.0.0.1:8555";
export const FORK_CHAIN_ID_HEX = "0x6b6f2"; // 440050
/** anvil's public dev accounts 1 and 2 (well-known keys, only ever used on the local fork). */
export const MERCHANT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
export const PAYER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
export const VAULT_PASSWORD = "e2e vault password, long enough";
export const BACKUP_PASSWORD = "e2e backup password, long enough";

export const state: { lacre: string; deployBlock: string } = JSON.parse(
  readFileSync(join(fileURLToPath(new URL(".", import.meta.url)), ".state.json"), "utf8"),
);

export async function forkRpc(method: string, params: unknown[] = []): Promise<unknown> {
  const response = await fetch(FORK_RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const { result, error } = (await response.json()) as { result?: unknown; error?: { code: number; message: string } };
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return result;
}

/** Injects the test wallet into `page` for `account`, announced over EIP-6963 as "Lacre Test Wallet". */
export async function installTestWallet(page: Page, account: string): Promise<void> {
  await page.exposeFunction("LACRE_E2E_TEST_WALLET", async (method: string, params: unknown[]) => {
    switch (method) {
      case "eth_chainId":
        return FORK_CHAIN_ID_HEX;
      case "eth_accounts":
      case "eth_requestAccounts":
        return [account];
      case "wallet_switchEthereumChain":
        return null;
      case "eth_sendTransaction": {
        const [tx] = params as [{ from?: string }];
        if (tx.from?.toLowerCase() !== account.toLowerCase()) throw new Error("test wallet: wrong sender");
        return forkRpc(method, params);
      }
      case "eth_signTypedData_v4": {
        const [signer] = params as [string];
        if (signer.toLowerCase() !== account.toLowerCase()) throw new Error("test wallet: wrong signer");
        return forkRpc(method, params);
      }
      default:
        return forkRpc(method, params);
    }
  });
  await page.addInitScript(() => {
    const bridge = (window as unknown as { LACRE_E2E_TEST_WALLET: (m: string, p: unknown[]) => Promise<unknown> }).LACRE_E2E_TEST_WALLET;
    const provider = {
      request: ({ method, params }: { method: string; params?: unknown[] }) => bridge(method, params ?? []),
      on: () => undefined,
      removeListener: () => undefined,
    };
    const detail = Object.freeze({
      info: Object.freeze({ uuid: "6b1c8a3e-4f2d-4c1a-9e7b-2d5f8a0c3e11", name: "Lacre Test Wallet", icon: "data:image/svg+xml,", rdns: "dev.lacre.e2e" }),
      provider,
    });
    const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
    window.addEventListener("eip6963:requestProvider", announce);
    announce();
  });
}

/** A CDP virtual authenticator (platform, resident keys, user verification, PRF unless turned off). */
export async function addAuthenticator(page: Page, options: { hasPrf?: boolean } = {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: options.hasPrf ?? true,
    },
  });
  return {
    setUserVerified: (isUserVerified: boolean) => cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified }),
  };
}

/** Collects console errors, page errors and CSP violations; each test asserts the list stays empty. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));
  return errors;
}

export async function connectWallet(page: Page): Promise<void> {
  const connect = page.getByRole("button", { name: "Connect Lacre Test Wallet" });
  // Discovery runs after hydration: wait until the header shows either state.
  await expect(connect.or(page.getByRole("button", { name: "Disconnect" }))).toBeVisible();
  if (await connect.isVisible()) await connect.click();
  await expect(page.getByRole("button", { name: "Disconnect" })).toBeVisible();
}

/** After a full page load: connect the wallet and unlock the vault (passkey or password). */
export async function connectAndUnlock(page: Page, method: "passkey" | "password"): Promise<void> {
  await connectWallet(page);
  if (method === "passkey") {
    const unlock = page.getByRole("button", { name: "Unlock with your passkey" });
    if (await unlock.isVisible()) await unlock.click();
  } else {
    const field = page.getByLabel("Password", { exact: true });
    if (await field.isVisible()) {
      await field.fill(VAULT_PASSWORD);
      await page.getByRole("button", { name: "Unlock", exact: true }).click();
    }
  }
  await expect(page.getByRole("button", { name: /^Unlock/ })).toHaveCount(0);
}

/** The Keys screen from an empty browser to registered keys: vault, keys, backup saved and checked, register. */
export async function setUpKeys(page: Page, method: "passkey" | "password", downloadDir: string): Promise<void> {
  await page.goto("/keys");
  await connectWallet(page);
  if (method === "passkey") {
    await page.getByRole("button", { name: "Use a passkey (recommended)" }).click();
  } else {
    await page.getByRole("button", { name: "Use a password instead" }).click();
    await page.getByLabel("Password (at least 15 characters)").fill(VAULT_PASSWORD);
    await page.getByLabel("Repeat the password").fill(VAULT_PASSWORD);
    await page.getByRole("button", { name: "Protect with this password" }).click();
  }
  await page.getByRole("button", { name: "Create keys" }).click();
  await saveAndCheckBackup(page, downloadDir, method === "passkey" ? "generated" : "custom");
  await page.getByRole("button", { name: /^Register \d+ keys?$/ }).click();
  await expect(page.getByText(/Your keys are registered on/)).toBeVisible({ timeout: 120_000 });
}

/**
 * Saves the backup file (a download), then selects it again and checks it. "generated" uses the default
 * generated password (read from the screen and typed back); "custom" uses the user's own password.
 */
export async function saveAndCheckBackup(page: Page, downloadDir: string, mode: "generated" | "custom" = "custom"): Promise<void> {
  const section = page.locator("section", { has: page.getByRole("heading", { name: "2. Save your backup, then check it" }) });
  let password = BACKUP_PASSWORD;
  const downloadPromise = page.waitForEvent("download");
  if (mode === "generated") {
    password = (await section.locator(".generated-password").innerText()).trim();
    expect(password).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/);
    await section.getByRole("button", { name: "Save backup file" }).click();
  } else {
    await section.getByRole("button", { name: "Use my own password instead" }).click();
    await section.getByLabel("Backup password (at least 15 characters)").fill(password);
    await section.getByLabel("Repeat the backup password").fill(password);
    await section.getByRole("button", { name: "Save backup file" }).click();
  }
  const download = await downloadPromise;
  const file = join(downloadDir, download.suggestedFilename());
  await download.saveAs(file);
  await section.getByLabel("Select the backup file you saved").setInputFiles(file);
  await section.getByLabel("Password of that backup").fill(password);
  await section.getByRole("button", { name: "Check backup" }).click();
  // A passed check moves the screen to the register step (the backup section, and its message, unmount).
  await expect(page.getByRole("button", { name: /^Register \d+ keys?$/ })).toBeVisible({ timeout: 60_000 });
}
