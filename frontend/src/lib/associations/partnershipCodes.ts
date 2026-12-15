/**
 * The most codes one bulk-add request may carry. Mirrors `PARTNERSHIP_CODES_MAX` of social-service,
 * both pinned to `libs/contracts/partnership-codes.json` by their specs: a paste of more is sent in
 * chunks of at most this size, never as one body the server refuses with a 400.
 */
export const PARTNERSHIP_CODES_MAX_PER_REQUEST = 500;

/**
 * Raised when a chunk of a bulk add failed after earlier chunks were written: `added` is what the
 * server confirmed so far, so the screen can say how far it got. The failure itself is the `cause`.
 */
export class PartnershipCodesPartialError extends Error {
  constructor(
    readonly added: number,
    readonly cause: unknown
  ) {
    super('partnership codes: a chunk failed after earlier ones were written');
    this.name = 'PartnershipCodesPartialError';
  }
}

/** Splits a pasted list into chunks of at most the server cap, order kept. */
export function chunkPartnershipCodes(codes: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < codes.length; i += PARTNERSHIP_CODES_MAX_PER_REQUEST) {
    chunks.push(codes.slice(i, i + PARTNERSHIP_CODES_MAX_PER_REQUEST));
  }
  return chunks;
}
