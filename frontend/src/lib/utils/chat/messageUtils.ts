import { isSystemSender, messageTime } from '$lib/utils/chat/messageOrder';
import { readStoredTimestampMs, toValidDate } from '$lib/utils/dates';
import type { StoredMessage } from '$lib/db/types';
import {
  serializeEnvelope,
  mkTextEnvelope,
  mkMediaEnvelope,
  mkPollEnvelope,
  mkSystemEnvelope,
} from '$lib/envelope';

/** Returns true if the message was sent by the current user (case-insensitive). */
export function isOwnMessage(senderId: string, userId: string): boolean {
  return senderId.toLowerCase() === userId.toLowerCase();
}

// The system-row predicates live in `messageOrder` (this file imports it, so they cannot live here
// and be read by it); re-exported so every existing import keeps one name.
export { SYSTEM_SENDER_ID, isSystemSender } from '$lib/utils/chat/messageOrder';
import {
  mediaEncodingFromProto,
  linkPreviewFromProto,
  mediaReelFromProto,
  mediaLoudnessFromProto,
  mediaBatchFromProto,
  mediaKindToType,
  mediaPlaceholderFromProto,
  type IAppMessage,
} from '$lib/proto/codec';
import { bytesToHex } from '$lib/utils/hex';
import type { AddMessageToChatOptions, ChatMessage, MessageReference } from '$lib/types';

/** Inbound messages older than this are not treated as a live receive (no tone). */
export const STALE_INBOUND_MS = 2 * 60 * 1000;

/**
 * Resolves the timestamp for a message being inserted into a conversation.
 * Prefers explicit options, then an existing in-memory copy, then queue/history fallback.
 */
/** Normalizes a message id for dedup / timestamp reuse (empty strings treated as absent). */
export function normalizeMessageId(messageId: string | undefined | null): string | undefined {
  const id = messageId?.trim();
  return id ? id : undefined;
}

/**
 * Cutoff for "just received" bubble animation: messages at or before this time are static.
 * Uses the newest stored timestamp (or now when empty) so startup catch-up does not re-animate history.
 */
export function computeMessageListSwitchTime(messages: readonly ChatMessage[]): number {
  if (messages.length === 0) return Date.now();
  return messages.reduce((max, m) => Math.max(max, messageTime(m)), 0);
}

/**
 * How the resolver finds a message the conversation may already hold.
 *
 * A LOOKUP rather than the list itself, and that is the whole point: the caller decides what one
 * lookup costs. A single arriving message can afford a scan; a batch of five hundred cannot, and
 * passing the array made that cost invisible at the only call site where it mattered - `n` scans of
 * `m` rendered messages, on the main thread, which is the post-ingest freeze.
 */
export type MessageById = (id: string) => ChatMessage | undefined;

/**
 * Indexes a rendered conversation by message id, for a batch that will look up many times.
 *
 * FIRST wins, because the scan it replaces was `Array.find` and a list holding one id twice must
 * not start answering differently for having become faster. That the list should never hold one
 * twice is a separate matter, and not one to settle silently here.
 */
export function indexMessagesById(messages: readonly ChatMessage[]): Map<string, ChatMessage> {
  const byId = new Map<string, ChatMessage>();
  for (const m of messages) if (!byId.has(m.id)) byId.set(m.id, m);
  return byId;
}

export function resolveMessageTimestamp(
  options: Pick<AddMessageToChatOptions, 'timestamp' | 'messageId'>,
  findExisting: MessageById,
  isOwn: boolean,
  fallbackMs?: number
): Date {
  if (
    options.timestamp instanceof Date &&
    Number.isFinite(options.timestamp.getTime()) &&
    options.timestamp.getTime() > 0
  ) {
    return options.timestamp;
  }
  const messageId = normalizeMessageId(options.messageId);
  if (messageId) {
    const existing = findExisting(messageId);
    if (existing) {
      return existing.timestamp instanceof Date ? existing.timestamp : new Date(existing.timestamp);
    }
  }
  if (fallbackMs !== undefined && Number.isFinite(fallbackMs)) {
    return new Date(fallbackMs);
  }
  return new Date();
}

/** True when an inbound message should not trigger receive tone / "just arrived" UX. */
export function isStaleInboundMessage(timestamp: Date, now = Date.now()): boolean {
  return now - timestamp.getTime() > STALE_INBOUND_MS;
}

/** Extracts `AppMessage.sentAt` as Unix ms (handles protobufjs `Long` and plain numbers). */
export function appMessageSentAtMs(sentAt: unknown): number | undefined {
  if (sentAt == null) return undefined;
  let n: number;
  if (typeof sentAt === 'number') {
    n = sentAt;
  } else if (typeof sentAt === 'object' && sentAt !== null && 'toNumber' in sentAt) {
    const converted = (sentAt as { toNumber: () => number }).toNumber();
    if (!Number.isFinite(converted)) return undefined;
    n = converted;
  } else {
    n = Number(sentAt);
  }
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Resolves display/storage time for a decrypted AppMessage.
 * Prefers client `sentAt` from the MLS plaintext; otherwise uses server time (ms).
 */
export function resolveAppMessageTimestampMs(
  msg: IAppMessage,
  serverFallbackMs?: number
): number | undefined {
  const sentMs = appMessageSentAtMs(msg.sentAt);
  if (sentMs !== undefined) return sentMs;
  if (serverFallbackMs !== undefined && Number.isFinite(serverFallbackMs) && serverFallbackMs > 0) {
    return serverFallbackMs;
  }
  return undefined;
}

/**
 * Convert a decoded AppMessage to { content, options } ready for addMessageToChat.
 * Returns null for non-displayable types (reaction, system, call) which require
 * special handling at the call site - a channel notice goes through
 * {@link appMsgToChannelSystemEnvelope}, a DM/group control event through `handleSystemEvent`.
 *
 * @param serverFallbackMs Server queue/history time (ms) when `sentAt` is absent in the payload.
 */
export function appMsgToEnvelope(
  msg: IAppMessage,
  serverFallbackMs?: number
): {
  content: string;
  options: Pick<AddMessageToChatOptions, 'messageId' | 'replyTo' | 'timestamp'>;
} | null {
  const ms = resolveAppMessageTimestampMs(msg, serverFallbackMs);
  const timestamp = ms !== undefined ? new Date(ms) : undefined;

  if (msg.text) {
    return {
      content: serializeEnvelope(
        mkTextEnvelope(
          msg.text.content ?? '',
          undefined,
          msg.text.forwarded === true,
          linkPreviewFromProto(msg.text.linkPreview)
        )
      ),
      options: { messageId: msg.messageId || undefined, timestamp },
    };
  }

  if (msg.reply) {
    const replyTo: MessageReference | undefined = msg.reply.replyTo
      ? {
          id: msg.reply.replyTo.id ?? '',
          senderId: msg.reply.replyTo.senderId ?? '',
          content: msg.reply.replyTo.preview ?? '',
        }
      : undefined;
    return {
      content: serializeEnvelope(
        mkTextEnvelope(
          msg.reply.content ?? '',
          replyTo,
          false,
          linkPreviewFromProto(msg.reply.linkPreview)
        )
      ),
      options: { messageId: msg.messageId || undefined, replyTo, timestamp },
    };
  }

  if (msg.media) {
    // A file sent as a reply carries the reference a text reply does (`MediaMsg.reply_to`).
    const mediaReplyTo: MessageReference | undefined = msg.media.replyTo
      ? {
          id: msg.media.replyTo.id ?? '',
          senderId: msg.media.replyTo.senderId ?? '',
          content: msg.media.replyTo.preview ?? '',
        }
      : undefined;
    return {
      content: serializeEnvelope(
        mkMediaEnvelope(
          {
            type: mediaKindToType(msg.media.kind),
            mediaId: msg.media.mediaId ?? '',
            key: bytesToHex(msg.media.key),
            iv: bytesToHex(msg.media.iv),
            mimeType: msg.media.mimeType ?? '',
            size: msg.media.size ?? 0,
            fileName: msg.media.fileName ?? undefined,
            width: msg.media.width && msg.media.width > 0 ? msg.media.width : undefined,
            height: msg.media.height && msg.media.height > 0 ? msg.media.height : undefined,
            ...(mediaPlaceholderFromProto(msg.media.placeholder)
              ? { placeholder: mediaPlaceholderFromProto(msg.media.placeholder) }
              : {}),
            // protobuf gives an absent bool as `false`, and `false` here would be a claim the
            // sender never made - so only a true reaches the envelope.
            ...(msg.media.voiceNote ? { voiceNote: true } : {}),
            // Absent for the single block, so a legacy message stays the envelope it always was.
            ...(msg.media.encoding ? { encoding: mediaEncodingFromProto(msg.media.encoding) } : {}),
            // A reel message's declaration (intent, length, expiry hint); empty for anything else.
            ...mediaReelFromProto(msg.media),
            // The measured sound of a video; absent before 2026-11-11, and played as it is then.
            ...mediaLoudnessFromProto(msg.media),
            // The send this media belongs to; absent for a media sent alone and before the field.
            ...mediaBatchFromProto(msg.media),
          },
          msg.media.caption || undefined,
          mediaReplyTo,
          msg.media.forwarded === true
        )
      ),
      options: { messageId: msg.messageId || undefined, replyTo: mediaReplyTo, timestamp },
    };
  }

  if (msg.poll) {
    const options = (msg.poll.options ?? [])
      .map((o) => ({ id: o.id ?? '', label: o.label ?? '' }))
      .filter((o) => o.id);
    const endsAtMs = typeof msg.poll.endsAt === 'number' ? msg.poll.endsAt : 0;
    return {
      content: serializeEnvelope(
        mkPollEnvelope(
          msg.poll.question ?? '',
          options,
          msg.poll.multipleChoice === true,
          endsAtMs > 0 ? new Date(endsAtMs).toISOString() : null
        )
      ),
      options: { messageId: msg.messageId || undefined, timestamp },
    };
  }

  return null;
}

/**
 * Convert a decoded CHANNEL AppMessage carrying a `system` event into a neutral notice.
 *
 * A channel transports its membership notices as an ALREADY-LOCALIZED sentence in `system.data`
 * (see `inviteMemberToChannel`), so the only thing left to do is wrap it in a system envelope.
 * A DM/group system event is the opposite: `data` is a JSON control payload that only
 * `handleSystemEvent` / `applyReplaySystemEvent` know how to interpret.
 *
 * Kept OUT of {@link appMsgToEnvelope} deliberately: both DM replay paths branch on that function
 * returning null to route a system event to its handler, so a system envelope coming back from it
 * makes the handler branch dead code - the event is never applied and its raw JSON is rendered as
 * an ordinary message attributed to the sender.
 *
 * @param serverFallbackMs Server queue/history time (ms) when `sentAt` is absent in the payload.
 */
export function appMsgToChannelSystemEnvelope(
  msg: IAppMessage,
  serverFallbackMs?: number
): {
  content: string;
  options: Pick<AddMessageToChatOptions, 'messageId' | 'timestamp'>;
} | null {
  if (!msg.system) return null;
  const text = msg.system.data || msg.system.event || '';
  if (!text) return null;
  const ms = resolveAppMessageTimestampMs(msg, serverFallbackMs);
  return {
    content: serializeEnvelope(mkSystemEnvelope(text)),
    options: {
      messageId: msg.messageId || undefined,
      timestamp: ms !== undefined ? new Date(ms) : undefined,
    },
  };
}

/**
 * Converts raw StoredMessage rows (from IndexedDB, or out of a peer's history bundle) to ChatMessage
 * objects, deriving BOTH sender-relative flags - `isOwn` and `isSystem` - from `senderId`.
 *
 * `isSystem` is derived here and not read, because there is nothing to read: `StoredMessage` has no
 * such column and neither does the encrypted payload. A group notice is recognised by its sentinel
 * sender and by nothing else, so a read path that waited to be told would render every restored
 * notice as an ordinary bubble from an unresolvable author.
 */
export function mapStoredMessagesToChatMessages(storedMessages: StoredMessage[], userId: string) {
  return storedMessages.map((m) => {
    return {
      id: m.id,
      senderId: m.senderId,
      content: m.content,
      timestamp: toValidDate(readStoredTimestampMs(m.timestamp)),
      isOwn: isOwnMessage(m.senderId, userId),
      isSystem: isSystemSender(m.senderId),
      reactions: m.reactions,
      serverTimestamp: m.serverTimestamp,
      ...(m.isDeleted ? { isDeleted: true } : {}),
      ...(m.isEdited ? { isEdited: true } : {}),
      ...(m.editedAt ? { editedAt: toValidDate(m.editedAt) } : {}),
      ...(m.isFcmPreview ? { isFcmPreview: true } : {}),
      ...(m.restoredUnverified ? { restoredUnverified: true } : {}),
      ...(m.mediaPurgedAt ? { mediaPurgedAt: m.mediaPurgedAt } : {}),
      ...(m.everyoneVouched ? { everyoneVouched: true } : {}),
      ...(m.pageKey ? { pageKey: m.pageKey } : {}),
    } satisfies ChatMessage;
  });
}
