import { LacreCryptoError } from './errors.ts';

export type Hex = `0x${string}`;

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const BYTES32_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const UINT256_BYTES = 32;
const MAX_UINT256 = 2n ** 256n - 1n;

/** Strict: `0x` followed by exactly 40 hex characters. Case is not checked (no EIP-55). */
export function parseAddress(value: string, field: string): Uint8Array {
  // typeof first: RegExp.test coerces its argument, so ['0x…'] would pass and then slice to nothing.
  if (typeof value !== 'string' || !ADDRESS_PATTERN.test(value)) {
    throw new LacreCryptoError('INVALID_ADDRESS', `${field} must be 0x followed by 40 hex characters`);
  }
  return hexBodyToBytes(value.slice(2));
}

/** Strict: `0x` followed by exactly 64 hex characters. */
export function parseBytes32(value: string, field: string): Uint8Array {
  if (typeof value !== 'string' || !BYTES32_PATTERN.test(value)) {
    throw new LacreCryptoError('INVALID_BYTES32', `${field} must be 0x followed by 64 hex characters`);
  }
  return hexBodyToBytes(value.slice(2));
}

/** Big-endian 32-byte encoding. The caller checks the field's own range first. */
export function uint256(value: bigint): Uint8Array {
  if (value < 0n || value > MAX_UINT256) throw new RangeError('value does not fit in 32 bytes');
  const out = new Uint8Array(UINT256_BYTES);
  let rest = value;
  for (let i = UINT256_BYTES - 1; i >= 0 && rest > 0n; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): Hex {
  let body = '';
  for (const byte of bytes) body += byte.toString(16).padStart(2, '0');
  return `0x${body}`;
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Only called after a pattern check, so every pair is valid hex. */
function hexBodyToBytes(body: string): Uint8Array {
  const out = new Uint8Array(body.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(body.slice(2 * i, 2 * i + 2), 16);
  return out;
}
