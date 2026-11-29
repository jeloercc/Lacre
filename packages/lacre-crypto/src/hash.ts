import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, concatBytes, parseAddress, parseBytes32, type Hex } from './hex.ts';

const SALT_BYTES = 32;
const ADDRESS_ABI_PADDING = new Uint8Array(12);

/** keccak256, identical to Solidity's `keccak256(bytes)` (cross-checked by test vectors). */
export function keccak256(bytes: Uint8Array): Hex {
  return bytesToHex(keccak_256(bytes));
}

/** Same as `Lacre.invoiceId(merchant, salt)`: keccak256(abi.encode(address, bytes32)). */
export function invoiceId(merchant: string, salt: string): Hex {
  const merchantBytes = parseAddress(merchant, 'merchant');
  const saltBytes = parseBytes32(salt, 'salt');
  return keccak256(concatBytes(ADDRESS_ABI_PADDING, merchantBytes, saltBytes));
}

/** A fresh random 32-byte salt from the platform CSPRNG (Web Crypto). */
export function randomSalt(): Hex {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(SALT_BYTES)));
}
