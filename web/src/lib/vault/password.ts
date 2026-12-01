// A generated backup password (security review 2, user decision): the default for the backup file, which
// leaves the device and is only as strong as its password against offline guessing. 24 symbols from
// Crockford's base32 alphabet (no I, L, O or U, so it is easy to copy by hand): 5 bits each, 120 bits,
// from crypto.getRandomValues. Shown in six groups of four. No wordlist, so no extra dependency.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const SYMBOLS = 24;
const GROUP = 4;
export const GENERATED_PASSWORD_BITS = SYMBOLS * Math.log2(ALPHABET.length);

/** `7KQ2-M9XA-…`: 120 random bits. 256 is a multiple of 32, so `byte & 31` is uniform. */
export function generateBackupPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SYMBOLS));
  const symbols = Array.from(bytes, (byte) => ALPHABET[byte & 31]).join("");
  bytes.fill(0);
  return symbols.match(new RegExp(`.{${GROUP}}`, "g"))?.join("-") ?? symbols;
}
