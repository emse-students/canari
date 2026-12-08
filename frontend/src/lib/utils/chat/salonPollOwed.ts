/**
 * THE KIND AND PAYLOAD OF A COMMUNITY POLL OWED TO THE DURABLE BASE (`owedWrites.ts`).
 *
 * A poll created while the link is down is drawn at once as a pending row and kept here, on the
 * device, BEFORE its first attempt: the row is memory only (a salon is never persisted locally), the
 * entry is what a kill cannot take. Its `clientId` is the poll's message id - the idempotence key the
 * server answers a repeat with the row it holds (migration 090) - so a retry, a reconnect and a
 * restart can never make two polls. Kept apart from the handler so `messaging.ts` and
 * `owedWriteHandlers.ts` can both name it without importing each other.
 */
import type { ChannelPollDraft } from './channelCrypto';

/** Owed kind of a community poll; target is the poll's message id (one entry per poll). */
export const OWED_SALON_POLL = 'salon-poll';

/** Payload of an owed poll: everything its request is rebuilt from after a kill. */
export interface SalonPollPayload {
  channelId: string;
  /** The salon's name when the poll was made, for the notice if it is dropped later. */
  salonName?: string;
  draft: ChannelPollDraft;
  /** The author's clock, sealed inside: both attempts carry the same poll. */
  sentAt: number;
}
