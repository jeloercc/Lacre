import { LacreCryptoError } from './errors.ts';
import { BLOCK_SIZE, MAX_BLOCKS } from './pad.ts';

/**
 * Size limits (decision 1). The same values are constants in `Lacre.sol`; both sides' tests pin them.
 * Measured on 2026-11-29 with @pqc-sdk/core 0.12.0. Re-measure before upgrading the SDK.
 */
export const SIGNATURE_BYTES = 3309; // ML-DSA-65
/** The X-Wing envelope adds this many bytes to the padded plaintext. */
export const CIPHERTEXT_OVERHEAD_BYTES = 1150;
export const MIN_CIPHERTEXT_BYTES = CIPHERTEXT_OVERHEAD_BYTES + BLOCK_SIZE; // 2,174 (1 block)
export const MAX_CIPHERTEXT_BYTES = CIPHERTEXT_OVERHEAD_BYTES + MAX_BLOCKS * BLOCK_SIZE; // 17,534 (16 blocks)

export function assertSignatureLength(signature: Uint8Array): void {
  if (!(signature instanceof Uint8Array) || signature.length !== SIGNATURE_BYTES) {
    throw new LacreCryptoError('INVALID_SIGNATURE_LENGTH', `signature must be exactly ${SIGNATURE_BYTES} bytes`);
  }
}

/** Between the limits, and exactly the envelope overhead plus a whole number of 1 KB blocks. */
export function assertCiphertextLength(ciphertext: Uint8Array): void {
  const length = ciphertext instanceof Uint8Array ? ciphertext.length : -1;
  const aligned = (length - CIPHERTEXT_OVERHEAD_BYTES) % BLOCK_SIZE === 0;
  if (length < MIN_CIPHERTEXT_BYTES || length > MAX_CIPHERTEXT_BYTES || !aligned) {
    throw new LacreCryptoError(
      'INVALID_CIPHERTEXT_LENGTH',
      `ciphertext must be ${CIPHERTEXT_OVERHEAD_BYTES} + 1,024 × (1 to ${MAX_BLOCKS}) bytes`,
    );
  }
}
