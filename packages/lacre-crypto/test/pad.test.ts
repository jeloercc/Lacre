import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK_SIZE, LacreCryptoError, MAX_PLAINTEXT_BYTES, pad, unpad } from '../src/index.ts';

function isCode(code: string) {
  return (error: unknown): boolean => error instanceof LacreCryptoError && error.code === code;
}

test('pad and unpad round-trip, including empty input', () => {
  for (const length of [0, 1, 100, BLOCK_SIZE - 4, BLOCK_SIZE - 3, BLOCK_SIZE * 3]) {
    const plaintext = Uint8Array.from({ length }, (_, i) => (i * 7) % 256);
    assert.deepEqual(unpad(pad(plaintext)), plaintext);
  }
});

test('padded size is always a multiple of 1 KB', () => {
  for (const length of [0, 1, 1019, 1020, 1021, 5000]) {
    assert.equal(pad(new Uint8Array(length)).length % BLOCK_SIZE, 0);
  }
});

test('invoices of different lengths within one block have the same size', () => {
  const sizes = [1, 50, 500, 1020].map((length) => pad(new Uint8Array(length)).length);
  assert.deepEqual(sizes, [BLOCK_SIZE, BLOCK_SIZE, BLOCK_SIZE, BLOCK_SIZE]);
});

test('the 4-byte length prefix moves 1021 bytes into a second block', () => {
  assert.equal(pad(new Uint8Array(1020)).length, BLOCK_SIZE);
  assert.equal(pad(new Uint8Array(1021)).length, 2 * BLOCK_SIZE);
});

test('pad rejects plaintext above the maximum', () => {
  assert.equal(pad(new Uint8Array(MAX_PLAINTEXT_BYTES)).length % BLOCK_SIZE, 0);
  assert.throws(() => pad(new Uint8Array(MAX_PLAINTEXT_BYTES + 1)), isCode('PLAINTEXT_TOO_LARGE'));
});

test('unpad rejects a size that is not a positive multiple of 1 KB', () => {
  assert.throws(() => unpad(new Uint8Array(0)), isCode('INVALID_PADDING'));
  assert.throws(() => unpad(new Uint8Array(BLOCK_SIZE + 1)), isCode('INVALID_PADDING'));
});

test('unpad rejects a length prefix larger than the content', () => {
  const padded = pad(new Uint8Array(10));
  const forged = Uint8Array.from(padded);
  forged.set([0xff, 0xff, 0xff, 0xff], 0);
  assert.throws(() => unpad(forged), isCode('INVALID_PADDING'));
});

test('unpad rejects non-zero bytes after the content', () => {
  const forged = Uint8Array.from(pad(new Uint8Array(10)));
  forged[BLOCK_SIZE - 1] = 1;
  assert.throws(() => unpad(forged), isCode('INVALID_PADDING'));
});

test('unpad rejects extra all-zero blocks (padding must be minimal)', () => {
  const padded = pad(new Uint8Array(10));
  const extended = new Uint8Array(2 * BLOCK_SIZE);
  extended.set(padded, 0);
  assert.throws(() => unpad(extended), isCode('INVALID_PADDING'));
});

test('pad does not modify its input', () => {
  const plaintext = Uint8Array.from([1, 2, 3]);
  pad(plaintext);
  assert.deepEqual(plaintext, Uint8Array.from([1, 2, 3]));
});
