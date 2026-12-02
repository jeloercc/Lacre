// The invoice text schema lives in @lacre/crypto (shared with the agent); re-exported for the web app.
export {
  DESCRIPTION_MAX_CODE_POINTS,
  INVOICE_TEXT_KIND,
  INVOICE_TEXT_VERSION,
  InvoiceTextError,
  decodeInvoiceText,
  encodeInvoiceText,
  type InvoiceText,
  type InvoiceTextErrorCode,
} from "@lacre/crypto";
