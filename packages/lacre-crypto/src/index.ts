export { LacreCryptoError, type LacreCryptoErrorCode } from './errors.ts';
export { bytesToHex, parseAddress, parseBytes32, type Hex } from './hex.ts';
export { invoiceId, keccak256, randomSalt } from './hash.ts';
export { BLOCK_SIZE, MAX_BLOCKS, MAX_PLAINTEXT_BYTES, pad, unpad } from './pad.ts';
export {
  encodeSignedMessage,
  MAX_AMOUNT,
  MESSAGE_LENGTH,
  signatureContext,
  type InvoiceFields,
  type InvoiceFieldsWithoutHash,
} from './message.ts';
export {
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  parseEncryptionPublicKey,
  parseSigningPublicKey,
  registryKeyHash,
  serializePublicKey,
} from './keys.ts';
export type { KeyPair, PublicKey, SecretKey } from '@pqc-sdk/core';
export { seal, type SealedInvoice, type SealInput } from './seal.ts';
export {
  open,
  type KeyRegistryReader,
  type OnChainInvoice,
  type OpenInput,
  type RegistryKeyRecord,
} from './open.ts';
export {
  CIPHERTEXT_OVERHEAD_BYTES,
  MAX_CIPHERTEXT_BYTES,
  MIN_CIPHERTEXT_BYTES,
  SIGNATURE_BYTES,
} from './limits.ts';
export { checkKeyPair, KEYCHECK_CONTEXT } from './keycheck.ts';
export {
  ARGON2ID_CEILING,
  ARGON2ID_FLOOR,
  assertArgon2idParams,
  derivePasswordSecret,
  KDF_OUTPUT_BYTES,
  KDF_SALT_BYTES,
  normalizePassword,
  PASSWORD_MAX_CODE_POINTS,
  PASSWORD_MIN_CODE_POINTS,
  type Argon2idParams,
} from './kdf.ts';
export { verifyInvoiceSignature, type VerifyInvoiceSignatureInput } from './verify.ts';
export {
  DESCRIPTION_MAX_CODE_POINTS,
  INVOICE_TEXT_KIND,
  INVOICE_TEXT_VERSION,
  InvoiceTextError,
  decodeInvoiceText,
  encodeInvoiceText,
  type InvoiceText,
  type InvoiceTextErrorCode,
} from './invoice-text.ts';
