/** Stable error codes, so callers can handle failures without parsing messages. */
export type LacreCryptoErrorCode =
  | 'INVALID_ADDRESS'
  | 'INVALID_BYTES32'
  | 'INVALID_AMOUNT'
  | 'INVALID_CHAIN_ID'
  | 'PLAINTEXT_TOO_LARGE'
  | 'INVALID_PADDING'
  | 'CIPHERTEXT_HASH_MISMATCH'
  | 'INVALID_SIGNATURE'
  | 'DECRYPTION_FAILED'
  | 'WRONG_KEY'
  | 'REGISTRY_KEY_MISMATCH';

/**
 * Every expected failure in this package. Messages name the field that failed and never include
 * plaintext or secret key material.
 */
export class LacreCryptoError extends Error {
  readonly code: LacreCryptoErrorCode;

  constructor(code: LacreCryptoErrorCode, message: string) {
    super(message);
    this.name = 'LacreCryptoError';
    this.code = code;
  }
}
