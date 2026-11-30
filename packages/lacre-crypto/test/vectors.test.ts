import { test } from 'node:test';
import assert from 'node:assert/strict';
import { invoiceId, keccak256, randomSalt } from '../src/index.ts';

// Same vectors as contracts/test/lacre/CrossCheckVectors.t.sol, computed with `cast keccak` and
// `cast abi-encode`. If TypeScript and Solidity ever hash differently, one of the two sides fails.
const CIPHERTEXT_0_TO_255_HASH = '0xdc924469b334aed2a19fac7252e9961aea41f8d91996366029dbe0884229bf36';
const VECTOR_MERCHANT = '0x1111111111111111111111111111111111111111';
const VECTOR_SALT = '0x2222222222222222222222222222222222222222222222222222222222222222';
const VECTOR_INVOICE_ID = '0xf4f69ba108f6504dc58f181a5b843d353a4b9b2ec8149a50e0822656df2c3a8c';
const KECCAK_OF_EMPTY = '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470';

test('keccak256 of bytes 0x00..0xff matches the value Solidity computes', () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  assert.equal(keccak256(bytes), CIPHERTEXT_0_TO_255_HASH);
});

test('keccak256 of empty input matches cast keccak 0x', () => {
  assert.equal(keccak256(new Uint8Array()), KECCAK_OF_EMPTY);
});

test('invoiceId matches Lacre.invoiceId = keccak256(abi.encode(merchant, salt))', () => {
  assert.equal(invoiceId(VECTOR_MERCHANT, VECTOR_SALT), VECTOR_INVOICE_ID);
});

test('invoiceId accepts mixed-case address hex and gives the same id', () => {
  const mixed = '0x' + 'aBcD'.repeat(10);
  assert.equal(invoiceId(mixed, VECTOR_SALT), invoiceId(mixed.toLowerCase(), VECTOR_SALT));
});

test('randomSalt returns a fresh 32-byte value usable as an invoice salt', () => {
  const first = randomSalt();
  const second = randomSalt();
  assert.match(first, /^0x[0-9a-f]{64}$/);
  assert.notEqual(first, second);
  assert.match(invoiceId(VECTOR_MERCHANT, first), /^0x[0-9a-f]{64}$/);
});

// Twin of ONE_BLOCK_PATTERN_HASH in CrossCheckVectors.t.sol: a realistic 1-block ciphertext size.
const ONE_BLOCK_PATTERN_HASH = '0x178a558c177cfd56ba670da712638cda2380ef1960c2e2a774e48d255875c0f0';

test('keccak256 of a 2,174-byte ciphertext (byte i = i % 256) matches the value Solidity stores', () => {
  const bytes = Uint8Array.from({ length: 2174 }, (_, i) => i % 256);
  assert.equal(keccak256(bytes), ONE_BLOCK_PATTERN_HASH);
});
