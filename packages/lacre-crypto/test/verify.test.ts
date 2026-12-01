import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { LacreCryptoError, verifyInvoiceSignature } from '../src/index.ts';
import { AMOUNT, CHAIN_ID, CONTRACT, PAYER, makeFixture, type Fixture } from './fixtures.ts';

let f: Fixture;
before(async () => {
  f = await makeFixture();
});

const input = (change: Partial<Parameters<typeof verifyInvoiceSignature>[0]> = {}) => ({
  chainId: CHAIN_ID,
  contract: CONTRACT,
  invoiceId: f.sealed.invoiceId,
  payer: PAYER,
  amount: AMOUNT,
  ciphertextHash: f.sealed.ciphertextHash,
  signature: f.sealed.signature,
  merchantSigningKey: f.merchantKeys.publicKey,
  ...change,
});
const invalid = (error: unknown) => error instanceof LacreCryptoError && error.code === 'INVALID_SIGNATURE';

test("the merchant's own signature verifies with the merchant's public key", async () => {
  await verifyInvoiceSignature(input());
});

test('a signature from another key, a zeroed signature or a changed field fails', async () => {
  await assert.rejects(verifyInvoiceSignature(input({ merchantSigningKey: f.otherMerchantKeys.publicKey })), invalid);
  await assert.rejects(verifyInvoiceSignature(input({ signature: new Uint8Array(f.sealed.signature.length) })), invalid);
  await assert.rejects(verifyInvoiceSignature(input({ amount: AMOUNT + 1n })), invalid);
});

test('a signature of the wrong length is refused before verification', async () => {
  await assert.rejects(
    verifyInvoiceSignature(input({ signature: f.sealed.signature.slice(1) })),
    (error: unknown) => error instanceof LacreCryptoError && error.code === 'INVALID_SIGNATURE_LENGTH',
  );
});
