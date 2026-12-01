// The invoice text the merchant writes and only the payer can read (addition F). Exactly two fields:
// a description and a due date. Amount, payer and merchant are on-chain fields, never in here, so the
// pay screen can show them apart from this merchant-written text. Canonical JSON both ways: the payer
// decodes exactly what the merchant confirmed, and anything else is refused.
import { MAX_PLAINTEXT_BYTES } from "@lacre/crypto";

export const INVOICE_TEXT_KIND = "lacre-invoice-text";
export const INVOICE_TEXT_VERSION = 1;
export const DESCRIPTION_MAX_CODE_POINTS = 1000;
const MIN_YEAR = 2020;
const MAX_YEAR = 2100;

export interface InvoiceText {
  readonly description: string;
  /** `YYYY-MM-DD`. */
  readonly dueDate: string;
}

export type InvoiceTextErrorCode = "MALFORMED" | "DESCRIPTION_EMPTY" | "DESCRIPTION_TOO_LONG" | "DESCRIPTION_CHARACTERS" | "DUE_DATE_INVALID";

const MESSAGES: Readonly<Record<InvoiceTextErrorCode, string>> = {
  MALFORMED: "The invoice text is not in Lacre's format.",
  DESCRIPTION_EMPTY: "Write a description.",
  DESCRIPTION_TOO_LONG: `The description can have at most ${DESCRIPTION_MAX_CODE_POINTS} characters.`,
  DESCRIPTION_CHARACTERS: "The description contains invisible or control characters. Remove them and try again.",
  DUE_DATE_INVALID: "Choose a valid due date.",
};

export class InvoiceTextError extends Error {
  readonly code: InvoiceTextErrorCode;

  constructor(code: InvoiceTextErrorCode) {
    super(MESSAGES[code]);
    this.name = "InvoiceTextError";
    this.code = code;
  }
}

// Control characters except the newline, format characters (bidi overrides and isolates, zero-width),
// line and paragraph separators, private-use code points and lone surrogates.
const FORBIDDEN = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/u;

function assertDescription(description: unknown): asserts description is string {
  if (typeof description !== "string") throw new InvoiceTextError("MALFORMED");
  if (FORBIDDEN.test(description) || description.normalize("NFC") !== description) throw new InvoiceTextError("DESCRIPTION_CHARACTERS");
  if (description.trim().length === 0) throw new InvoiceTextError("DESCRIPTION_EMPTY");
  if ([...description].length > DESCRIPTION_MAX_CODE_POINTS) throw new InvoiceTextError("DESCRIPTION_TOO_LONG");
}

function assertDueDate(dueDate: unknown): asserts dueDate is string {
  const match = typeof dueDate === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueDate) : null;
  if (!match) throw new InvoiceTextError("DUE_DATE_INVALID");
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  if (!real || year < MIN_YEAR || year > MAX_YEAR) throw new InvoiceTextError("DUE_DATE_INVALID");
}

function canonical(text: InvoiceText): string {
  return JSON.stringify({ kind: INVOICE_TEXT_KIND, v: INVOICE_TEXT_VERSION, description: text.description, dueDate: text.dueDate });
}

/** The plaintext to seal. The description is NFC-normalized first; the result always fits one invoice. */
export function encodeInvoiceText(input: InvoiceText): Uint8Array {
  const description = typeof input.description === "string" ? input.description.normalize("NFC") : input.description;
  assertDescription(description);
  assertDueDate(input.dueDate);
  const bytes = new TextEncoder().encode(canonical({ description, dueDate: input.dueDate }));
  if (bytes.length > MAX_PLAINTEXT_BYTES) throw new InvoiceTextError("DESCRIPTION_TOO_LONG");
  return bytes;
}

/** The opened plaintext, refused unless it is exactly the canonical form with valid fields. */
export function decodeInvoiceText(bytes: Uint8Array): InvoiceText {
  let text: string;
  let value: unknown;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    value = JSON.parse(text);
  } catch {
    throw new InvoiceTextError("MALFORMED");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new InvoiceTextError("MALFORMED");
  const { kind, v, description, dueDate } = value as Record<string, unknown>;
  if (kind !== INVOICE_TEXT_KIND || v !== INVOICE_TEXT_VERSION) throw new InvoiceTextError("MALFORMED");
  assertDescription(description);
  assertDueDate(dueDate);
  // Byte-for-byte canonical: no extra fields, no other order or spacing, no duplicate keys.
  if (canonical({ description, dueDate }) !== text) throw new InvoiceTextError("MALFORMED");
  return { description, dueDate };
}
