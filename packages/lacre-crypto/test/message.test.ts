import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeSignedMessage,
  LacreCryptoError,
  MAX_AMOUNT,
  MESSAGE_LENGTH,
  type InvoiceFields,
} from '../src/index.ts';

const FIELDS: InvoiceFields = {
  chainId: 44005n,
  contract: '0x3333333333333333333333333333333333333333',
  invoiceId: '0x4444444444444444444444444444444444444444444444444444444444444444',
  payer: '0x5555555555555555555555555555555555555555',
  amount: 10_000n, // 0.01 tUSD8
  ciphertextHash: '0x6666666666666666666666666666666666666666666666666666666666666666',
};

// Documented layout, field by field: version tag | chainId | contract | invoiceId | payer | amount | hash.
const EXPECTED_HEX =
  '6c616372652d696e766f6963652d7631' + // "lacre-invoice-v1" (16 bytes)
  '000000000000000000000000000000000000000000000000000000000000abe5' + // chainId 44005 (32)
  '3333333333333333333333333333333333333333' + // contract (20)
  '4444444444444444444444444444444444444444444444444444444444444444' + // invoiceId (32)
  '5555555555555555555555555555555555555555' + // payer (20)
  '0000000000000000000000000000000000000000000000000000000000002710' + // amount 10000 (32)
  '6666666666666666666666666666666666666666666666666666666666666666'; // ciphertextHash (32)

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

function rejectsWith(code: string, fields: InvoiceFields): void {
  assert.throws(
    () => encodeSignedMessage(fields),
    (error: unknown) => error instanceof LacreCryptoError && error.code === code,
  );
}

test('message has the documented fixed layout and length', () => {
  const message = encodeSignedMessage(FIELDS);
  assert.equal(MESSAGE_LENGTH, 184);
  assert.equal(message.length, MESSAGE_LENGTH);
  assert.equal(hex(message), EXPECTED_HEX);
});

test('every field changes the message', () => {
  const base = hex(encodeSignedMessage(FIELDS));
  const variants: InvoiceFields[] = [
    { ...FIELDS, chainId: 440050n },
    { ...FIELDS, contract: '0x3333333333333333333333333333333333333334' },
    { ...FIELDS, invoiceId: '0x4444444444444444444444444444444444444444444444444444444444444445' },
    { ...FIELDS, payer: '0x5555555555555555555555555555555555555556' },
    { ...FIELDS, amount: 10_001n },
    { ...FIELDS, ciphertextHash: '0x6666666666666666666666666666666666666666666666666666666666666667' },
  ];
  for (const variant of variants) {
    assert.notEqual(hex(encodeSignedMessage(variant)), base);
  }
});

test('addresses are validated strictly: 0x plus exactly 40 hex characters', () => {
  const bad = [
    '3333333333333333333333333333333333333333', // no 0x
    '0X3333333333333333333333333333333333333333', // uppercase prefix
    '0x333333333333333333333333333333333333333', // 39 chars
    '0x33333333333333333333333333333333333333333', // 41 chars
    '0x333333333333333333333333333333333333333g', // non-hex
    ' 0x3333333333333333333333333333333333333333', // whitespace
    '',
  ];
  for (const contract of bad) rejectsWith('INVALID_ADDRESS', { ...FIELDS, contract });
  for (const payer of bad) rejectsWith('INVALID_ADDRESS', { ...FIELDS, payer });
});

test('32-byte values are validated strictly: 0x plus exactly 64 hex characters', () => {
  const short = '0x' + '44'.repeat(31);
  const long = '0x' + '44'.repeat(33);
  const nonHex = '0x' + '44'.repeat(31) + 'zz';
  for (const invoiceId of [short, long, nonHex, '44'.repeat(32)]) {
    rejectsWith('INVALID_BYTES32', { ...FIELDS, invoiceId });
  }
  rejectsWith('INVALID_BYTES32', { ...FIELDS, ciphertextHash: short });
});

test('amount must be between 1 and the contract maximum (uint96)', () => {
  assert.equal(MAX_AMOUNT, 2n ** 96n - 1n);
  rejectsWith('INVALID_AMOUNT', { ...FIELDS, amount: 0n });
  rejectsWith('INVALID_AMOUNT', { ...FIELDS, amount: -1n });
  rejectsWith('INVALID_AMOUNT', { ...FIELDS, amount: MAX_AMOUNT + 1n });
  assert.equal(encodeSignedMessage({ ...FIELDS, amount: MAX_AMOUNT }).length, MESSAGE_LENGTH);
});

test('chain id must be positive and fit in 32 bytes', () => {
  rejectsWith('INVALID_CHAIN_ID', { ...FIELDS, chainId: 0n });
  rejectsWith('INVALID_CHAIN_ID', { ...FIELDS, chainId: -1n });
  rejectsWith('INVALID_CHAIN_ID', { ...FIELDS, chainId: 2n ** 256n });
});

// ---------- runtime type guards (TypeScript types can be bypassed, e.g. by unvalidated JSON) ----------

test('non-string hex fields are rejected instead of shrinking the message', () => {
  const asArray = (value: string) => [value] as never;
  rejectsWith('INVALID_ADDRESS', { ...FIELDS, contract: asArray(FIELDS.contract) });
  rejectsWith('INVALID_ADDRESS', { ...FIELDS, payer: asArray(FIELDS.payer) });
  rejectsWith('INVALID_BYTES32', { ...FIELDS, invoiceId: asArray(FIELDS.invoiceId) });
  rejectsWith('INVALID_BYTES32', { ...FIELDS, ciphertextHash: asArray(FIELDS.ciphertextHash) });
  rejectsWith('INVALID_ADDRESS', { ...FIELDS, payer: { toString: () => FIELDS.payer } as never });
});

test('a number where a bigint is expected gets a stable error code, not a TypeError', () => {
  rejectsWith('INVALID_AMOUNT', { ...FIELDS, amount: 10_000 as never });
  rejectsWith('INVALID_CHAIN_ID', { ...FIELDS, chainId: 44005 as never });
  rejectsWith('INVALID_AMOUNT', { ...FIELDS, amount: '10000' as never });
});
