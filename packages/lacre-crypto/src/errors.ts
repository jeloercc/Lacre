/** Stable error codes, so callers can handle failures without parsing messages. */
export type LacreCryptoErrorCode =
  | 'INVALID_ADDRESS'
  | 'INVALID_BYTES32'
  | 'INVALID_AMOUNT'
  | 'INVALID_CHAIN_ID'
  | 'INVALID_KEY_VERSION'
  | 'PLAINTEXT_TOO_LARGE'
  | 'INVALID_PADDING'
  | 'INVALID_CIPHERTEXT_LENGTH'
  | 'INVALID_SIGNATURE_LENGTH'
  | 'CIPHERTEXT_HASH_MISMATCH'
  | 'INVALID_SIGNATURE'
  | 'ENCRYPTION_FAILED'
  | 'SIGNING_FAILED'
  | 'DECRYPTION_FAILED'
  | 'WRONG_KEY'
  | 'REGISTRY_KEY_MISMATCH'
  | 'INVALID_REGISTRY_RECORD'
  | 'KEY_REVOKED'
  | 'KEY_PAIR_MISMATCH'
  | 'INVALID_PASSWORD'
  | 'PASSWORD_TOO_SHORT'
  | 'PASSWORD_TOO_LONG'
  | 'KDF_OUT_OF_BOUNDS'
  | 'INVALID_SALT';

/**
 * Every expected failure in this package. Messages name the field that failed and never include
 * plaintext or secret key material. When an SDK error is wrapped, it is kept as `cause`.
 */
export class LacreCryptoError extends Error {
  readonly code: LacreCryptoErrorCode;

  constructor(code: LacreCryptoErrorCode, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = 'LacreCryptoError';
    this.code = code;
  }
}
