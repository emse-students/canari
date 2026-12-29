import { sha256HexOfText } from '$lib/utils/sha256Hex';

/**
 * A message id DERIVED from a seed, the same on every device and every replay, shaped as a UUID
 * (version 8, "custom", RFC 9562) so it travels where a minted id does. The notepad's move and an
 * anonymous form's copy both post into "Mes notes" under such an id: a replay, here or on another
 * device of the account, names the SAME message instead of posting a second one.
 */
export async function derivedMessageId(seed: string): Promise<string> {
  const hex = await sha256HexOfText(seed);
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
