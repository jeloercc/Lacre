// Errors of the Receipts and control screen: a code and a fixed plain-language message.

export type ControlErrorCode =
  | "NO_DEPLOY_BLOCK"
  | "UNKNOWN_VERSION"
  | "ALREADY_REVOKED"
  | "NOT_CONFIRMED"
  | "ROTATION_PENDING"
  | "CANNOT_CANCEL"
  | "CAPS_INVALID"
  | "EXPIRY_INVALID"
  | "ADDRESS_INVALID"
  | "ADDRESS_CHECKSUM"
  | "AGENT_IS_OWNER"
  | "AGENT_NOT_ACCEPTED"
  | "AGENT_OTHER_OWNER"
  | "AGENT_REVOKED";

const MESSAGES: Readonly<Record<ControlErrorCode, string>> = {
  NO_DEPLOY_BLOCK: "Receipts need the Lacre deploy block in the network config.",
  UNKNOWN_VERSION: "That key version does not exist.",
  ALREADY_REVOKED: "That key version is already revoked. Nothing was sent.",
  NOT_CONFIRMED: "The transaction landed, but the network does not show the change. Check it before trying again.",
  ROTATION_PENDING: "A new key of this kind is already waiting for its backup and registration. Finish that on the Keys page first.",
  CANNOT_CANCEL: "Only the merchant can cancel an invoice, and only while it is open. Nothing was sent.",
  CAPS_INVALID: "The per-invoice cap must be at least 0.000001 tUSD8 and not larger than the daily cap.",
  EXPIRY_INVALID: "Choose an expiry date and time in the future.",
  ADDRESS_INVALID: "Enter a wallet address: 0x followed by 40 hexadecimal characters.",
  ADDRESS_CHECKSUM: "Paste the address with its original upper and lower case (EIP-55 checksum). This one does not match its checksum.",
  AGENT_IS_OWNER: "The agent must be a different account from yours.",
  AGENT_NOT_ACCEPTED: "The agent has not accepted you as its owner yet. The agent must call acceptOwner with your address first.",
  AGENT_OTHER_OWNER: "This agent accepted a different owner. Only that owner can change its mandate.",
  AGENT_REVOKED: "This agent's mandate is revoked for good. Nothing was sent.",
};

export class ControlError extends Error {
  readonly code: ControlErrorCode;

  constructor(code: ControlErrorCode) {
    super(MESSAGES[code]);
    this.name = "ControlError";
    this.code = code;
  }
}
