// Passkey with the WebAuthn PRF extension (design, section 3). Only the credential ID is stored; the PRF
// output goes straight into HKDF (vault.ts) and is zeroed. The real protection is that PRF output: only
// the authenticator can produce it, and only the right output decrypts the vault's verifier. The UV flag
// and credential ID checks read what the browser reports (no assertion signature is verified, since no
// public key is stored), so they are defence in depth, not the boundary. The browser calls are covered by the Playwright
// test with a virtual authenticator (task 10); the checks the vault relies on are unit-tested.

export interface PasskeyAssertion {
  readonly rawId: Uint8Array;
  readonly authenticatorData: Uint8Array;
  /** 32 bytes. The vault zeroes it after use. */
  readonly prfOutput: Uint8Array;
}

export interface PasskeySetup {
  readonly credentialId: Uint8Array;
  /** Two get() calls at setup; the vault requires them to be identical. */
  readonly prfOutputs: readonly [Uint8Array, Uint8Array];
}

/** Fixed and app-specific. The browser also prefixes it with "WebAuthn PRF\0" before the authenticator sees it. */
export const PRF_INPUT_LABEL = "lacre/vault/prf-input/v1";
const FLAGS_OFFSET = 32;
const FLAG_UV = 0x04;
const PRF_BYTES = 32;

/** The UV bit of authenticatorData's flags byte (after the 32-byte rpIdHash). */
export function userVerified(authenticatorData: Uint8Array): boolean {
  return authenticatorData.length > FLAGS_OFFSET + 4 && ((authenticatorData[FLAGS_OFFSET] ?? 0) & FLAG_UV) !== 0;
}

async function prfInput(): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(PRF_INPUT_LABEL));
}

type PrfResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer | ArrayBufferView } } };

/** A copy of exactly the PRF output's bytes (an ArrayBuffer or a view: its byteOffset and byteLength), or undefined. */
export function prfOutputBytes(first: ArrayBuffer | ArrayBufferView | undefined): Uint8Array | undefined {
  if (!first) return undefined;
  const bytes = first instanceof ArrayBuffer ? new Uint8Array(first.slice(0)) : new Uint8Array(first.buffer, first.byteOffset, first.byteLength).slice();
  return bytes.length === PRF_BYTES ? bytes : undefined;
}

function prfBytes(credential: PublicKeyCredential): Uint8Array | undefined {
  return prfOutputBytes((credential.getClientExtensionResults() as PrfResults).prf?.results?.first);
}

/** One assertion with the PRF extension and user verification required. Returns undefined if PRF gave nothing. */
export async function getPasskeyAssertion(credentialId: Uint8Array): Promise<PasskeyAssertion | undefined> {
  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: "public-key", id: credentialId as Uint8Array<ArrayBuffer> }],
      userVerification: "required",
      extensions: { prf: { eval: { first: await prfInput() } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!credential) return undefined;
  const prfOutput = prfBytes(credential);
  if (!prfOutput) return undefined;
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    rawId: new Uint8Array(credential.rawId),
    authenticatorData: new Uint8Array(response.authenticatorData),
    prfOutput,
  };
}

/**
 * Creates a discoverable passkey with PRF, then evaluates PRF twice. Returns undefined when the
 * authenticator has no PRF (the app then offers the password path).
 */
export async function setupPasskey(userName: string): Promise<PasskeySetup | undefined> {
  const created = (await navigator.credentials.create({
    publicKey: {
      rp: { name: "Lacre" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: userName, displayName: userName },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!created || (created.getClientExtensionResults() as PrfResults).prf?.enabled !== true) return undefined;
  const credentialId = new Uint8Array(created.rawId);
  const first = await getPasskeyAssertion(credentialId);
  const second = await getPasskeyAssertion(credentialId);
  if (!first || !second || !userVerified(first.authenticatorData) || !userVerified(second.authenticatorData)) {
    first?.prfOutput.fill(0);
    second?.prfOutput.fill(0);
    return undefined;
  }
  return { credentialId, prfOutputs: [first.prfOutput, second.prfOutput] };
}
