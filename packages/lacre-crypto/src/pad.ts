import { LacreCryptoError } from './errors.ts';

/**
 * Padding to 1 KB blocks (decision 1), so the ciphertext size only reveals how many blocks the
 * invoice uses. No compression: it could leak information through size.
 *
 * Layout: 4-byte big-endian plaintext length | plaintext | zero bytes up to a multiple of 1 KB.
 * Padding is minimal: the smallest number of blocks that fits, never extra all-zero blocks.
 */
export const BLOCK_SIZE = 1024;
export const MAX_BLOCKS = 16;
const LENGTH_PREFIX_BYTES = 4;
export const MAX_PLAINTEXT_BYTES = MAX_BLOCKS * BLOCK_SIZE - LENGTH_PREFIX_BYTES;

function paddedSize(plaintextLength: number): number {
  return Math.ceil((plaintextLength + LENGTH_PREFIX_BYTES) / BLOCK_SIZE) * BLOCK_SIZE;
}

/** Returns a new padded array; the input is not modified. */
export function pad(plaintext: Uint8Array): Uint8Array {
  if (plaintext.length > MAX_PLAINTEXT_BYTES) {
    throw new LacreCryptoError('PLAINTEXT_TOO_LARGE', `invoice is larger than ${MAX_PLAINTEXT_BYTES} bytes`);
  }
  const out = new Uint8Array(paddedSize(plaintext.length));
  new DataView(out.buffer).setUint32(0, plaintext.length, false);
  out.set(plaintext, LENGTH_PREFIX_BYTES);
  return out;
}

/** Strict inverse of `pad`: rejects any layout `pad` could not have produced. Returns a copy. */
export function unpad(padded: Uint8Array): Uint8Array {
  const total = padded.length;
  if (total === 0 || total % BLOCK_SIZE !== 0 || total > MAX_BLOCKS * BLOCK_SIZE) {
    throw new LacreCryptoError('INVALID_PADDING', 'padded size is not a valid number of 1 KB blocks');
  }
  const length = new DataView(padded.buffer, padded.byteOffset, total).getUint32(0, false);
  if (length > total - LENGTH_PREFIX_BYTES || paddedSize(length) !== total) {
    throw new LacreCryptoError('INVALID_PADDING', 'length prefix does not match the padded size');
  }
  const end = LENGTH_PREFIX_BYTES + length;
  for (let i = end; i < total; i++) {
    if (padded[i] !== 0) throw new LacreCryptoError('INVALID_PADDING', 'padding bytes are not zero');
  }
  return padded.slice(LENGTH_PREFIX_BYTES, end);
}
