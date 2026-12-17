/**
 * ONE NOTIFICATION PER MESSAGE ON AN IPHONE, WHICHEVER PROCESS DRAWS IT - the page's half of the
 * ledger it shares with the notification extension (Rust `mobile::announced`,
 * `docs/wiki/frontend/ios-notification-ownership.md`).
 *
 * The extension draws every alert push and acknowledges nothing, so the row it announced is
 * redelivered at the app's next connection, and the page used to announce it again: one push, two
 * identical rows after a cold launch, three after a warm resume (iPhone 12, `1.7.3-alpha.6`). The
 * page now ASKS before it raises: the keys of the messages its one banner covers are claimed in the
 * App Group ledger, in one locked step, and a banner none of whose messages is new is not raised.
 */
import { invoke } from '@tauri-apps/api/core';
import { isIosTauriRuntime } from '$lib/utils/appVersion';

/**
 * One message a banner stands for: its sender and its instant - the sender's for an MLS message,
 * the server's `createdAt` for a salon, the instant the push carries too. With the conversation they
 * are its key in the ledger, so two members writing in the same millisecond are two messages.
 */
export type AnnouncedMessage = {
  senderId: string;
  at: number;
  /**
   * The SERVER's acceptance of the message in ms (the queued row's `createdAt`), absent or 0 when
   * the frame carried none. Not part of the iOS key; the Android builder needs it to recognise a
   * message whose push it could not read - that line is recorded by this instant alone (review of
   * #4340, 2026-12-01).
   */
  serverAt?: number;
  /**
   * The queue row the message was decrypted from (`frameId`), absent when no queued frame produced
   * it. The Android builder matches it against the rows a wake push's "could not be loaded" notice
   * alerted for: that notice knows nothing else of the message (2026-12-07).
   */
  frameId?: string;
};

/** What the ledger answered for one banner (`claim_message_announcement`). */
export type AnnouncementClaim = {
  /** Whether to raise: one message of the banner nobody announced is enough. */
  raise: boolean;
  /** Messages nobody had announced. */
  fresh: number;
  /** Messages the notification extension had announced (its push was shown). */
  byExtension: number;
  /** Messages this app had announced (the same frame delivered twice). */
  byPage: number;
  /** Raise without an alert: a wake notice already alerted for every fresh message (its row). */
  quiet?: boolean;
  /** The keys the banner covers - stamped on it so the extension can replace it. */
  keys: string[];
};

/** What the page does with its banner, decided from the claim alone. */
export type AnnouncementDecision =
  | { raise: true; announces: string; line: string; quiet?: boolean }
  | { raise: false; line: string };

/**
 * The decision and its ONE log line, pure so it is asserted beside it. `null` is a ledger that
 * could not answer: the banner is raised (the message must not go unannounced), and the line
 * ACCUSES, since it may be the second announcement of what the extension showed.
 */
export function announcementDecision(
  convKey: string,
  claim: AnnouncementClaim | null,
  failure?: string
): AnnouncementDecision {
  if (claim === null) {
    return {
      raise: true,
      announces: '',
      line: `[NOTIF] ERROR the announced-messages ledger did not answer for ${convKey} (${failure ?? 'no answer'}) - raised, and it may repeat what the extension showed.`,
    };
  }
  if (!claim.raise) {
    return {
      raise: false,
      line: `[NOTIF] Not raised for ${convKey} - every message of it was announced already (by the extension: ${claim.byExtension}, by this app: ${claim.byPage}).`,
    };
  }
  return {
    raise: true,
    announces: claim.keys.join(' '),
    line: claim.quiet
      ? `[NOTIF] Raised quietly for ${convKey} - ${claim.fresh} message(s) a wake notice had alerted for, now with their text.`
      : `[NOTIF] Raised for ${convKey} - ${claim.fresh} message(s) nobody had announced.`,
    ...(claim.quiet ? { quiet: true } : {}),
  };
}

/**
 * Claims `messages` of `conversationId` for ONE banner, on iOS only (no other runtime has an
 * extension drawing the same messages). Answers the claim, or `{ failure }` when the ledger could
 * not answer.
 */
export async function claimMessageAnnouncement(
  conversationId: string,
  messages: readonly AnnouncedMessage[]
): Promise<{ claim: AnnouncementClaim } | { failure: string }> {
  if (!isIosTauriRuntime()) return { failure: 'not an iPhone' };
  try {
    const claim = await invoke<AnnouncementClaim>('claim_message_announcement', {
      conversationId,
      messages: messages
        .filter((m) => m.senderId !== '' && Number.isFinite(m.at) && m.at > 0)
        .map((m) => ({ senderId: m.senderId, at: Math.trunc(m.at), frameId: m.frameId ?? '' })),
    });
    return { claim };
  } catch (e) {
    return { failure: String(e) };
  }
}
