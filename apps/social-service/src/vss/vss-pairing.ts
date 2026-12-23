/**
 * THE NUMBERS OF THE PAIRING MAILBOX (docs/wiki/protocols/vss-referent-pc.md, "What happens under the QR").
 * The server keeps opaque bytes for a few minutes and can open none of them; every bound is a count or a size,
 * never an observation of the people, and the end of a row is its own `expiresAt`, never a timer.
 */

/** The message of a pairing is `nonce(12) || ciphertext(36 + 16)`: 64 bytes. A margin, not a channel. */
export const PAIRING_MESSAGE_MAX_BYTES = 256;
/** Messages one address holds: the anchor, and room for a retry that differs. Matches the `seq` CHECK of migration 245. */
export const PAIRING_MESSAGES_PER_ADDRESS = 4;
/** Open pairings (live claimed addresses) one account may have at once: a referent has a few PCs. */
export const PAIRING_LIVE_PER_ACCOUNT = 5;
/**
 * How long a claimed address lives, in minutes (the stored date is truncated to the minute, so 9 to 10): a pairing
 * takes seconds, a distracted one a few minutes. The PC polls every 3 seconds, 20 reads a minute against the 60 allowed.
 */
export const PAIRING_TTL_MINUTES = 10;
/** The base64 length of the largest message. */
export const PAIRING_MESSAGE_BASE64_MAX = Math.ceil(PAIRING_MESSAGE_MAX_BYTES / 3) * 4;
