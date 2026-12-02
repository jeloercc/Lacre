import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeInvoiceText, encodeInvoiceText, InvoiceTextError, MAX_PLAINTEXT_BYTES } from '../src/index.ts';

const isCode = (code: string) => (error: unknown) => error instanceof InvoiceTextError && error.code === code;
const enc = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

test('canonical JSON round trip with only the description and the due date', () => {
  const bytes = encodeInvoiceText({ description: 'Design work\nThanks', dueDate: '2026-12-31' });
  assert.equal(new TextDecoder().decode(bytes), '{"kind":"lacre-invoice-text","v":1,"description":"Design work\\nThanks","dueDate":"2026-12-31"}');
  assert.deepEqual(decodeInvoiceText(bytes), { description: 'Design work\nThanks', dueDate: '2026-12-31' });
});

test('NFC on encode, required on decode; control, bidi, zero-width and private-use characters refused', () => {
  assert.equal(decodeInvoiceText(encodeInvoiceText({ description: 'Café', dueDate: '2026-12-31' })).description, 'Café');
  assert.throws(() => decodeInvoiceText(enc({ kind: 'lacre-invoice-text', v: 1, description: 'Café', dueDate: '2026-12-31' })), isCode('DESCRIPTION_CHARACTERS'));
  for (const bad of ['a‮b', 'a​b', 'a\u0007b', 'a\tb', 'a b', 'ab']) {
    assert.throws(() => encodeInvoiceText({ description: bad, dueDate: '2026-12-31' }), isCode('DESCRIPTION_CHARACTERS'));
  }
  assert.throws(() => encodeInvoiceText({ description: ' \n', dueDate: '2026-12-31' }), isCode('DESCRIPTION_EMPTY'));
  assert.throws(() => encodeInvoiceText({ description: 'x'.repeat(1001), dueDate: '2026-12-31' }), isCode('DESCRIPTION_TOO_LONG'));
});

test('the due date is a real calendar date between 2020 and 2100', () => {
  for (const bad of ['2026-02-30', '2026-13-01', '2019-12-31', '2101-01-01', '26-12-01', '']) {
    assert.throws(() => encodeInvoiceText({ description: 'x', dueDate: bad }), isCode('DUE_DATE_INVALID'), bad);
  }
  encodeInvoiceText({ description: 'x', dueDate: '2028-02-29' });
});

test('decode refuses anything but the exact canonical form', () => {
  const ok = { kind: 'lacre-invoice-text', v: 1, description: 'x', dueDate: '2026-12-31' };
  for (const bad of ['not json', '[]', 'null', JSON.stringify(ok, null, 1), { ...ok, v: 2 }, { ...ok, extra: 1 }, { ...ok, description: 5 }]) {
    assert.throws(() => decodeInvoiceText(enc(bad)), (e: unknown) => e instanceof InvoiceTextError);
  }
  assert.throws(() => decodeInvoiceText(new Uint8Array([0xff])), isCode('MALFORMED'));
});

test('the widest 1,000-character text still fits one invoice', () => {
  assert.ok(encodeInvoiceText({ description: '😀'.repeat(1000), dueDate: '2099-12-31' }).length <= MAX_PLAINTEXT_BYTES);
});
