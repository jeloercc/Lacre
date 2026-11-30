import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CIPHERTEXT_OVERHEAD_BYTES,
  MAX_CIPHERTEXT_BYTES,
  MIN_CIPHERTEXT_BYTES,
  open,
  SIGNATURE_BYTES,
} from '../src/index.ts';
import { makeFixture, openInput, registryOf, rejectsWith, type Fixture } from './fixtures.ts';

let f: Fixture;
before(async () => {
  f = await makeFixture();
});

test('size limits are the measured values shared with Lacre.sol (decision 1)', () => {
  // Same literals as contracts/test/lacre/Invoices.t.sol (test_sizeLimits_matchTheMeasuredValues...).
  assert.equal(SIGNATURE_BYTES, 3309);
  assert.equal(MIN_CIPHERTEXT_BYTES, 2174);
  assert.equal(MAX_CIPHERTEXT_BYTES, 17534);
  assert.equal(CIPHERTEXT_OVERHEAD_BYTES, 1150);
});

test('a sealed 1-block invoice has exactly the minimum ciphertext and signature sizes', () => {
  assert.equal(f.sealed.ciphertext.length, MIN_CIPHERTEXT_BYTES);
  assert.equal(f.sealed.signature.length, SIGNATURE_BYTES);
});

async function rejectedBeforeLookup(code: string, overrides: Parameters<typeof openInput>[1]): Promise<void> {
  const registry = registryOf([]);
  await rejectsWith(code, open(openInput(f, { registry, ...overrides })));
  assert.deepEqual(registry.calls, [], 'size checks must run before any registry lookup');
}

test('empty, truncated and oversized signatures are rejected before anything else', async () => {
  for (const length of [0, SIGNATURE_BYTES - 1, SIGNATURE_BYTES + 1]) {
    await rejectedBeforeLookup('INVALID_SIGNATURE_LENGTH', { signature: new Uint8Array(length) });
  }
});

test('empty, truncated, oversized and misaligned ciphertexts are rejected before anything else', async () => {
  for (const length of [0, MIN_CIPHERTEXT_BYTES - 1, MAX_CIPHERTEXT_BYTES + 1, MIN_CIPHERTEXT_BYTES + 1]) {
    await rejectedBeforeLookup('INVALID_CIPHERTEXT_LENGTH', { ciphertext: new Uint8Array(length) });
  }
});
