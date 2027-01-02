/**
 * WHAT TWO SCREENS SHOW EACH OTHER WHEN A REFERENT IS ADDED, face to face (docs/wiki/protocols/
 * vss-referent-devices.md, "Cooptation is face to face"). The server relays neither, so it can swap neither:
 *
 * - the INVITATION, on the screen of the referent in post: the scheme and the chain head this phone
 *   holds. The newcomer's phone refuses a first chain that does not contain that head;
 * - the CARD, on the newcomer's screen: their account and their device's keys, signed by the device
 *   itself. The referent's phone signs the act from what it scanned.
 *
 * A second phone of the same referent goes through the same two codes.
 */

const INVITE = 'canari-vss-invite';
const CARD = 'canari-vss-card';

const HEX_16 = /^[0-9a-f]{32}$/;
const HEX_32 = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The scheme, and the chain head the inviting phone holds. */
export interface Invitation {
  dispositif: string;
  length: number;
  head: string;
}

/** A newcomer's device card, for one scheme. */
export interface ScannedCard {
  dispositif: string;
  card: string;
}

export const invitationText = (i: Invitation): string =>
  `${INVITE}:${i.dispositif}:${i.length}:${i.head}`;

export const cardText = (c: ScannedCard): string => `${CARD}:${c.dispositif}:${c.card}`;

/** Reads a scanned invitation, or null for any other text. */
export function readInvitation(text: string): Invitation | null {
  const [kind, dispositif, length, head, ...rest] = text.trim().split(':');
  if (kind !== INVITE || rest.length > 0) return null;
  if (!HEX_16.test(dispositif ?? '') || !HEX_32.test(head ?? '')) return null;
  if (!/^[1-9][0-9]{0,8}$/.test(length ?? '')) return null;
  return { dispositif, length: Number(length), head };
}

/** Reads a scanned card, or null for any other text. Its signature is checked natively. */
export function readCardText(text: string): ScannedCard | null {
  const [kind, dispositif, card, ...rest] = text.trim().split(':');
  if (kind !== CARD || rest.length > 0) return null;
  if (!HEX_16.test(dispositif ?? '') || !BASE64.test(card ?? '')) return null;
  return { dispositif, card };
}

/** The prefix of a COMPUTER's code, which `mls-core`'s pairing writes (`canari-vss-pccard`). */
const PC_CARD = 'canari-vss-pccard';

/**
 * Whether a scanned text claims to be a computer's code. Only which screen it belongs to: every field
 * is judged natively (`vss_referent_pc_offer`).
 */
export const isPcCardText = (text: string): boolean => text.startsWith(`${PC_CARD}:`);
