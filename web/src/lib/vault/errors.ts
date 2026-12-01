// Vault errors carry a code and a fixed message, never a cause: nothing secret (and nothing from WebCrypto
// or the PQ library) can reach a log, an error page or the UI through them (design, section 6).

export type VaultErrorCode =
  | "NO_VAULT"
  | "ALREADY_EXISTS"
  | "LOCKED"
  | "WRONG_METHOD"
  | "WRONG_SECRET"
  | "TAMPERED"
  | "UNSUPPORTED_FORMAT"
  | "KDF_OUT_OF_BOUNDS"
  | "INVALID_PASSWORD"
  | "PASSWORD_TOO_SHORT"
  | "PASSWORD_TOO_LONG"
  | "PASSWORD_MISMATCH"
  | "UV_MISSING"
  | "CREDENTIAL_MISMATCH"
  | "PRF_UNAVAILABLE"
  | "PRF_UNSTABLE"
  | "NOT_FOUND"
  | "CONFLICT"
  | "WRONG_USE"
  | "NOT_ACTIVE"
  | "REGISTRATION_MISMATCH"
  | "REGISTRATION_NOT_FOUND"
  | "BACKUP_REQUIRED"
  | "BACKUP_INVALID"
  | "BACKUP_MISMATCH";

const MESSAGES: Readonly<Record<VaultErrorCode, string>> = {
  NO_VAULT: "There are no keys in this browser yet.",
  ALREADY_EXISTS: "This browser already has a Lacre vault.",
  LOCKED: "Your keys are locked. Unlock them first.",
  WRONG_METHOD: "This vault is unlocked a different way (passkey or password).",
  WRONG_SECRET: "Could not unlock: wrong password, wrong passkey or damaged data.",
  TAMPERED: "The stored key data is damaged or was changed.",
  UNSUPPORTED_FORMAT: "This key data is in a format this version of Lacre does not read.",
  KDF_OUT_OF_BOUNDS: "The stored password settings are outside the allowed range.",
  INVALID_PASSWORD: "The password contains characters that can't be used.",
  PASSWORD_TOO_SHORT: "The password needs at least 15 characters.",
  PASSWORD_TOO_LONG: "The password can have at most 256 characters.",
  PASSWORD_MISMATCH: "The two passwords don't match. Nothing was saved.",
  UV_MISSING: "The passkey did not verify you (PIN or biometrics). Try again.",
  CREDENTIAL_MISMATCH: "That passkey is not the one these keys were locked with.",
  PRF_UNAVAILABLE: "This passkey can't protect keys here. Use a password instead.",
  PRF_UNSTABLE: "This passkey gave inconsistent results. Use a password instead.",
  NOT_FOUND: "That key is not in this browser.",
  CONFLICT: "The keys changed in another tab. Reload the page and try again.",
  WRONG_USE: "That key can't be used for this.",
  NOT_ACTIVE: "That key version is not the active, registered one.",
  REGISTRATION_MISMATCH: "The on-chain registration does not match this key.",
  REGISTRATION_NOT_FOUND: "The key registration was not found on the network.",
  BACKUP_REQUIRED: "Save your backup file and check it before registering these keys.",
  BACKUP_INVALID: "This is not a valid Lacre backup file.",
  BACKUP_MISMATCH: "This backup does not contain the keys in this browser.",
};

export class VaultError extends Error {
  readonly code: VaultErrorCode;

  constructor(code: VaultErrorCode) {
    super(MESSAGES[code]);
    this.name = "VaultError";
    this.code = code;
  }
}
