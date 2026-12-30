/**
 * codec.ts - Protobuf encode/decode helpers for the Canari wire protocol.
 *
 * Two codec layers:
 *
 * 1. Transport envelope  (WebSocket binary frames, gateway ↔ client)
 *    WsEnvelope  → binary   encodeEnvelope()
 *    binary      → InboundMsg   decodeInboundMsg()
 *
 * 2. Application payload (MLS plaintext - never seen by the server)
 *    AppMessage  → Uint8Array  encodeAppMessage()
 *    Uint8Array  → AppMessage  decodeAppMessage()
 */

import { canari } from './canari.js';
import type { MediaRef } from '$lib/media';
import { isMediaLoudness, type MediaLoudness } from '$lib/video/loudnessMeter';
import { isMediaBatch, type MediaBatch } from '$lib/mediaBatch';
import { SEGMENTED_MEDIA_ENCODING } from '$lib/mediaSegmented';
import { bytesToHex, fromBase64, fromHex, toBase64 } from '$lib/utils/hex';
import { parseLinkPreviewRef, type LinkPreviewRef } from '$lib/linkPreview/linkPreviewRef';

// ─── Re-export the generated types so callers don't need to import canari.js ──

export type IWsEnvelope = canari.WsEnvelope.$Properties;
export type IInboundMsg = canari.InboundMsg.$Properties;
export type IAppMessage = canari.AppMessage.$Properties;
export type IMlsFrame = canari.MlsFrame.$Properties;
export type IWelcomeFrame = canari.WelcomeFrame.$Properties;
export type IReadAck = canari.ReadAck.$Properties;
export type IRecipient = canari.Recipient.$Properties;
export type ITextMsg = canari.TextMsg.$Properties;
export type IReplyMsg = canari.ReplyMsg.$Properties;
export type IReplyRef = canari.ReplyRef.$Properties;
export type IReactionMsg = canari.ReactionMsg.$Properties;
export type IMediaMsg = canari.MediaMsg.$Properties;
export type ISystemMsg = canari.SystemMsg.$Properties;
export type ICallMsg = canari.CallMsg.$Properties;
export type IPollMsg = canari.PollMsg.$Properties;
export type IPollOption = canari.PollOption.$Properties;

export const MediaKind = canari.MediaKind;

export function mediaKindToType(kind?: number | null): 'image' | 'video' | 'audio' | 'file' {
  switch (kind) {
    case canari.MediaKind.MEDIA_KIND_IMAGE:
      return 'image';
    case canari.MediaKind.MEDIA_KIND_VIDEO:
      return 'video';
    case canari.MediaKind.MEDIA_KIND_AUDIO:
      return 'audio';
    default:
      return 'file';
  }
}

/** How a `MediaRef.encoding` spells a proto value this client has no name for. */
const UNKNOWN_MEDIA_ENCODING_PREFIX = 'proto-';

/**
 * A `MediaMsg.encoding` as the `MediaRef` carries it: absent for the single block (0), the format's
 * name for one this client knows, and `proto-<n>` for one it does not - kept, so the reader REFUSES
 * it by name and a forward relays it unchanged, rather than either taking it for a single block.
 */
export function mediaEncodingFromProto(encoding?: number | null): string | undefined {
  if (!encoding) return undefined;
  if (encoding === canari.MediaEncoding.MEDIA_ENCODING_SEGMENTED_V1) return SEGMENTED_MEDIA_ENCODING;
  return `${UNKNOWN_MEDIA_ENCODING_PREFIX}${encoding}`;
}

/**
 * The `MediaMsg` field for a ref's `encoding`, to spread into `mkMedia` - nothing at all for the
 * single block, so a legacy ref encodes byte for byte as it always has. The inverse of
 * {@link mediaEncodingFromProto}, which is what lets a forward carry a format it cannot read.
 */
export function mediaEncodingProtoField(encoding?: string): { encoding?: number } {
  if (encoding === undefined) return {};
  if (encoding === SEGMENTED_MEDIA_ENCODING) {
    return { encoding: canari.MediaEncoding.MEDIA_ENCODING_SEGMENTED_V1 };
  }
  const n = encoding.startsWith(UNKNOWN_MEDIA_ENCODING_PREFIX)
    ? Number(encoding.slice(UNKNOWN_MEDIA_ENCODING_PREFIX.length))
    : NaN;
  if (Number.isInteger(n) && n > 0) return { encoding: n };
  // A ref names a format no proto value spells: sending it as a single block would be a lie.
  throw new Error(`media encoding "${encoding}" has no proto value`);
}

/**
 * The `MediaMsg` field for a ref's `placeholder` (base64 ThumbHash), to spread into `mkMedia` -
 * nothing at all when there is none, so a ref without one encodes byte for byte as it always has.
 */
export function mediaPlaceholderProtoField(placeholder?: string): { placeholder?: Uint8Array } {
  return placeholder ? { placeholder: fromBase64(placeholder) } : {};
}

/** A `MediaMsg.placeholder` as the `MediaRef` carries it: base64, or absent for none. */
export function mediaPlaceholderFromProto(placeholder?: Uint8Array | null): string | undefined {
  return placeholder && placeholder.length > 0 ? toBase64(placeholder) : undefined;
}

/** The declaration fields of a `MediaRef` that `MediaMsg` fields 14-16 carry. */
type MediaReelDeclaration = Pick<MediaRef, 'intent' | 'durationMs' | 'expiresAtMs'>;

/**
 * The `MediaMsg` fields (`intent`, `duration_ms`, `expires_at_ms`) for a ref's declaration, to
 * spread into `mkMedia` - each written ONLY when set, so an ordinary attachment encodes byte for
 * byte as it did before the fields existed.
 */
export function mediaReelProtoFields(ref: MediaReelDeclaration): {
  intent?: number;
  durationMs?: number;
  expiresAtMs?: number;
} {
  return {
    ...(ref.intent === 'reel-message'
      ? { intent: canari.MediaIntent.MEDIA_INTENT_REEL_MESSAGE }
      : {}),
    ...(ref.durationMs && ref.durationMs > 0 ? { durationMs: Math.round(ref.durationMs) } : {}),
    ...(ref.expiresAtMs && ref.expiresAtMs > 0 ? { expiresAtMs: Math.round(ref.expiresAtMs) } : {}),
  };
}

/**
 * The declaration of a decoded `MediaMsg`, as the `MediaRef` carries it. A proto3 absent field reads
 * as 0, and 0 is "not declared": only a positive value reaches the ref. **An intent VALUE this
 * client does not know is read as an ordinary attachment**, never as an error - a newer writer's
 * mode must degrade to "a video".
 */
export function mediaReelFromProto(media: IMediaMsg): MediaReelDeclaration {
  const duration = Number(media.durationMs ?? 0);
  const expires = Number(media.expiresAtMs ?? 0);
  return {
    ...(media.intent === canari.MediaIntent.MEDIA_INTENT_REEL_MESSAGE
      ? { intent: 'reel-message' as const }
      : {}),
    ...(duration > 0 ? { durationMs: duration } : {}),
    ...(expires > 0 ? { expiresAtMs: expires } : {}),
  };
}

/**
 * The `MediaMsg.loudness` field for a measured video, to spread into `mkMedia` - written ONLY when
 * there is a measurement, so every other attachment encodes byte for byte as before.
 */
export function mediaLoudnessProtoField(loudness?: MediaLoudness): {
  loudness?: { integratedLufs: number; samplePeakDbfs: number };
} {
  return isMediaLoudness(loudness)
    ? {
        loudness: {
          integratedLufs: loudness.integratedLufs,
          samplePeakDbfs: loudness.samplePeakDbfs,
        },
      }
    : {};
}

/**
 * A decoded `MediaMsg.loudness` as the `MediaRef` carries it, or nothing: absent (every message
 * before it), or values no real signal gives (`isMediaLoudness`) - the video then plays as it is.
 */
export function mediaLoudnessFromProto(media: IMediaMsg): { loudness?: MediaLoudness } {
  const raw = media.loudness;
  if (!raw) return {};
  const loudness = {
    integratedLufs: Number(raw.integratedLufs ?? 0),
    samplePeakDbfs: Number(raw.samplePeakDbfs ?? 0),
  };
  return isMediaLoudness(loudness) ? { loudness } : {};
}

/**
 * The `MediaMsg.batch_id` / `batch_count` fields of a media sent together with others, to spread into
 * `mkMedia` - written ONLY for a batch of at least 2, so a media sent alone encodes byte for byte as
 * before.
 */
export function mediaBatchProtoField(batch?: Partial<MediaBatch>): { batchId?: string; batchCount?: number } {
  return isMediaBatch(batch) ? { batchId: batch.batchId, batchCount: batch.batchCount } : {};
}

/**
 * A decoded media's batch as the `MediaRef` carries it, or nothing: absent (every message before it),
 * an empty id, or a count under 2 all read as a media sent alone.
 */
export function mediaBatchFromProto(media: IMediaMsg): Partial<MediaBatch> {
  const batch = { batchId: media.batchId ?? '', batchCount: Number(media.batchCount ?? 0) };
  return isMediaBatch(batch) ? batch : {};
}

/**
 * Maps an envelope media type to its protobuf `MediaKind`. A file has no dedicated kind, so anything
 * unrecognised falls through to UNSPECIFIED, which is what the renderer treats as "generic
 * attachment".
 */
export function mediaKindFromEnvelope(type: string): number {
  switch (type) {
    case 'image':
      return canari.MediaKind.MEDIA_KIND_IMAGE;
    case 'video':
      return canari.MediaKind.MEDIA_KIND_VIDEO;
    case 'audio':
      return canari.MediaKind.MEDIA_KIND_AUDIO;
    default:
      return canari.MediaKind.MEDIA_KIND_UNSPECIFIED;
  }
}

/**
 * The `MediaMsg` a FORWARD sends for a media it relays: the same blob, so the same key, the way it
 * was sealed (`encoding`), its first-frame placeholder and its measured sound (`loudness`) - the
 * forwarded video plays as the original does. ONE builder for the DM and the salon forward.
 */
export function forwardedMediaMsg(media: MediaRef, caption?: string): canari.MediaMsg.$Properties {
  return {
    kind: mediaKindFromEnvelope(media.type),
    mediaId: media.mediaId,
    key: fromHex(media.key),
    iv: fromHex(media.iv),
    mimeType: media.mimeType,
    size: media.size,
    fileName: media.fileName ?? '',
    caption,
    ...(media.width && media.height ? { width: media.width, height: media.height } : {}),
    ...mediaPlaceholderProtoField(media.placeholder),
    ...mediaEncodingProtoField(media.encoding),
    ...mediaLoudnessProtoField(media.loudness),
    forwarded: true,
  };
}

// ─── Transport layer ──────────────────────────────────────────────────────────

/**
 * Encode a WsEnvelope to binary for sending over WebSocket.
 */
export function encodeEnvelope(envelope: canari.WsEnvelope.$Properties): Uint8Array {
  return canari.WsEnvelope.encode(canari.WsEnvelope.create(envelope)).finish();
}

/**
 * Decode a binary WebSocket frame received from the server into an InboundMsg.
 */
export function decodeInboundMsg(bytes: Uint8Array): canari.InboundMsg {
  return canari.InboundMsg.decode(bytes);
}

// ─── Application payload layer ────────────────────────────────────────────────

/**
 * Encode an AppMessage to raw bytes to be passed to MLS encryption.
 */
export function encodeAppMessage(msg: canari.AppMessage.$Properties): Uint8Array {
  return canari.AppMessage.encode(canari.AppMessage.create(msg)).finish();
}

/**
 * Decode raw bytes (MLS plaintext) back into an AppMessage.
 * Returns null if decoding fails (e.g. legacy plain-text message).
 */
export function decodeAppMessage(bytes: Uint8Array): canari.AppMessage | null {
  try {
    return canari.AppMessage.decode(bytes);
  } catch {
    return null;
  }
}

// ─── Convenience builders (avoid spreading canari.IXxx everywhere) ────────────

/**
 * The `LinkPreviewMsg` for a preview the sender made, to spread into a text or a reply - written
 * ONLY when there is a preview (or its "could not fetch" marker), so every other message encodes byte
 * for byte as before. The cover is an ordinary `MediaMsg`: the key and IV travel as raw bytes.
 */
export function linkPreviewProtoField(preview?: LinkPreviewRef): {
  linkPreview?: canari.LinkPreviewMsg.$Properties;
} {
  if (!preview) return {};
  const image = preview.image;
  return {
    linkPreview: {
      url: preview.url,
      ...(preview.title ? { title: preview.title } : {}),
      ...(preview.description ? { description: preview.description } : {}),
      ...(preview.siteName ? { siteName: preview.siteName } : {}),
      ...(image
        ? {
            image: {
              kind: canari.MediaKind.MEDIA_KIND_IMAGE,
              mediaId: image.mediaId,
              key: fromHex(image.key),
              iv: fromHex(image.iv),
              mimeType: image.mimeType,
              size: image.size,
              ...(image.width ? { width: image.width } : {}),
              ...(image.height ? { height: image.height } : {}),
              ...mediaEncodingProtoField(image.encoding),
            },
          }
        : {}),
    },
  };
}

/**
 * A decoded `LinkPreviewMsg` as the envelope carries it, or `undefined` when the message has none
 * (an old message, or a build that does not write it): the reader then asks for the preview itself.
 */
export function linkPreviewFromProto(
  msg: canari.LinkPreviewMsg.$Properties | null | undefined
): LinkPreviewRef | undefined {
  if (!msg || !msg.url) return undefined;
  const image = msg.image;
  const hasImage = image && image.mediaId && image.key?.length && image.iv?.length;
  return parseLinkPreviewRef({
    url: msg.url,
    title: msg.title,
    description: msg.description,
    siteName: msg.siteName,
    ...(hasImage
      ? {
          image: {
            type: 'image',
            mediaId: image.mediaId,
            key: bytesToHex(image.key!),
            iv: bytesToHex(image.iv!),
            mimeType: image.mimeType ?? '',
            size: image.size ?? 0,
            ...(image.width && image.width > 0 ? { width: image.width } : {}),
            ...(image.height && image.height > 0 ? { height: image.height } : {}),
            ...(image.encoding ? { encoding: mediaEncodingFromProto(image.encoding) } : {}),
          },
        }
      : {}),
  });
}

export function mkText(
  content: string,
  forwarded = false,
  linkPreview?: LinkPreviewRef
): canari.AppMessage.$Properties {
  // `forwarded` is written ONLY when true, so an ordinary text encodes byte for byte as before.
  return {
    text: {
      content,
      ...(forwarded ? { forwarded: true } : {}),
      ...linkPreviewProtoField(linkPreview),
    },
  };
}

export function mkReply(
  content: string,
  replyTo: { id: string; senderId: string; preview: string },
  linkPreview?: LinkPreviewRef
): canari.AppMessage.$Properties {
  return { reply: { content, replyTo, ...linkPreviewProtoField(linkPreview) } };
}

/**
 * Builds the frame for BOTH legs of a reaction. `removed` says which one, `at` is the sender's
 * clock for this `(user, emoji)` pair - the merge on the far side keeps the larger one, so the two
 * legs need the same shape and neither may be undated.
 *
 * @param targetAuthorId the reacted-to message's author as the reactor holds it - the claim
 *   `notify-reaction` makes to the server - so the author's devices know a reaction is to them
 *   without holding the message (`ReactionMsg.target_author_id`). Omitted on a removal, which is
 *   never news.
 */
export function mkReaction(
  messageId: string,
  emoji: string,
  at: number,
  removed = false,
  targetAuthorId?: string
): canari.AppMessage.$Properties {
  return {
    reaction: { messageId, emoji, at, removed, ...(targetAuthorId ? { targetAuthorId } : {}) },
  };
}

/**
 * Builds a salon edit frame: the author's replacement text for one of their own messages.
 * `messageId` is the SERVER row id, the key a salon message is addressed by everywhere else.
 */
export function mkEdit(
  messageId: string,
  newContent: string,
  editedAt: number
): canari.AppMessage.$Properties {
  return { edit: { messageId, newContent, editedAt } };
}

export function mkMedia(media: canari.MediaMsg.$Properties): canari.AppMessage.$Properties {
  return { media };
}

export function mkSystem(event: string, data?: string): canari.AppMessage.$Properties {
  return { system: { event, data: data ?? '' } };
}

/**
 * Builds a system frame that the members are MEANT TO SEE as a notice in the conversation - a
 * member added or removed, a rename, a new photo, a deleted group - as opposed to the transport
 * and mutation events, which change existing rows and draw no bubble of their own.
 *
 * **THE DIFFERENCE IS THE `message_id`, AND IT IS THE WHOLE POINT.** A notice is written by two
 * paths that never meet - live delivery (`systemMessageHandler`) and the archive replay
 * (`historySystemEvents`) - and it is copied between devices by a third, the `history_bundle`,
 * which carries whatever id the sending peer stored. With no id on the frame every one of them
 * minted its own `crypto.randomUUID()`, so no dedup in the application could ever fire on this row:
 * the bulk-ingest check, the bundle's `existingIds` set and the post-save merge all compare ids.
 * One membership change then produced one bubble PER REPLAY AND PER BUNDLE, durably, on disk.
 * Measured on prod 2026-09-16 on a 31-member group: ONE `memberAdded` frame in the archive, four
 * identical notices on a member's screen, 13 full archive walks and 37 reconciliation answers in
 * the ten minutes that made them.
 *
 * The id is minted HERE, by the sender, once - the same shape `sendMessage` uses for a text
 * message. It is the only identity that converges across devices: MLS re-encrypts per recipient, so
 * an id derived from the ciphertext would agree between the live and replay paths of ONE device and
 * disagree between two, which is exactly the case the bundle needs.
 *
 * `sentAt` rides along for the same reason it does on a text frame: it is the sender's clock, and
 * the two reading paths otherwise date the row from two different arrivals.
 */
export function mkVisibleSystem(
  event: string,
  data?: string
): canari.AppMessage.$Properties & { messageId: string; sentAt: number } {
  return { ...mkSystem(event, data), messageId: crypto.randomUUID(), sentAt: Date.now() };
}

/**
 * Builds a community poll message. The question and option labels are carried
 * here (end-to-end encrypted); only the option ids are also sent in clear to the
 * server so it can tally votes without seeing the labels.
 */
export function mkPoll(poll: canari.PollMsg.$Properties): canari.AppMessage.$Properties {
  return { poll };
}

/**
 * Builds a Graine seed frame - one sender's session for one channel.
 *
 * These NEVER travel in a conversation. They are carried by a community's distribution group,
 * which holds key material and no message body, which is what keeps one distribution O(1) instead
 * of one sealed copy per member.
 */
export function mkGraine(seed: canari.GraineMsg.$Properties): canari.AppMessage.$Properties {
  return { graine: seed };
}

/** Asks ONE named member for seeds - never all of them, so N members do not all answer at once. */
export function mkGraineRequest(
  request: canari.GraineRequestMsg.$Properties
): canari.AppMessage.$Properties {
  return { graineRequest: request };
}

/** Answers a {@link mkGraineRequest} with seeds, for one channel or for a whole community. */
export function mkGraineBundle(
  bundle: canari.GraineBundleMsg.$Properties
): canari.AppMessage.$Properties {
  return { graineBundle: bundle };
}

/**
 * Builds an MLS call invitation (ring) message. `ringTimeoutMs` is the server's answer window,
 * relayed verbatim so the callee stops ringing when the caller does.
 */
export function mkCallInvite(
  callId: string,
  hasVideo: boolean,
  deviceId: string | undefined,
  ringTimeoutMs: number
): canari.AppMessage.$Properties {
  return {
    call: {
      callId,
      hasVideo,
      deviceId: deviceId ?? '',
      ringTimeoutMs,
      offerSdp: 'START',
    },
  };
}

/**
 * Why a call ended WITHOUT having been answered - or, `not-connected`, answered with its media never
 * connected (1:1 only: a call that did not happen) - as a type. The side that ends the call knows
 * which of these it is and says so on the wire; no reader infers it from a message or a clock.
 * Absent means an ordinary end after the media connected.
 */
export type CallEndReason = 'cancelled' | 'declined' | 'not-answered' | 'busy' | 'not-connected';

const END_REASON_TO_WIRE: Record<CallEndReason, canari.CallEndReason> = {
  cancelled: canari.CallEndReason.CALL_END_REASON_CANCELLED,
  declined: canari.CallEndReason.CALL_END_REASON_DECLINED,
  'not-answered': canari.CallEndReason.CALL_END_REASON_NOT_ANSWERED,
  busy: canari.CallEndReason.CALL_END_REASON_BUSY,
  'not-connected': canari.CallEndReason.CALL_END_REASON_NOT_CONNECTED,
};

/** The reason a hangup carries, or undefined for an unspecified one (an ordinary end, or an old build). */
export function callEndReasonFromWire(wire: number | null | undefined): CallEndReason | undefined {
  for (const [reason, value] of Object.entries(END_REASON_TO_WIRE)) {
    if (value === wire) return reason as CallEndReason;
  }
  return undefined;
}

/**
 * Whether a REMOTE hangup of a GROUP call (WP-GC2) finalises this device's record. One member's
 * hangup does not end a group call (WP-C11): a member who LEFT an answered call (no outcome) or
 * DECLINED says so for themselves, and the call goes on for the others - this device's own record
 * is written by its own end (`CallService.endCall`). Only an unanswered outcome closes it here, and
 * only the CALLER's end carries one (cancelled, not answered): the call rang nobody into it.
 */
export function groupHangupEndsRecord(outcome: CallEndReason | undefined): boolean {
  // `not-connected` is a 1:1 outcome; a member's own leg that never connected ends nothing here.
  return outcome !== undefined && outcome !== 'declined' && outcome !== 'not-connected';
}

/**
 * Why a REMOTE hangup of a GROUP call stops a ring still sounding on this device, or `null` when it
 * does not (WP-C11). Two facts end a ring, and nothing else does - one member's decline or one
 * participant leaving leaves a room the rung member may still join:
 * - `caller-ended`: the CALLER's unanswered end (cancelled, not answered) - nobody was ever in the
 *   room, and the hangup's outcome closes the record ({@link groupHangupEndsRecord});
 * - `room-empty`: the hangup of the LAST participant to leave an answered call (`roomEmpty`) - it
 *   carries no outcome, so the rung member writes its own missed record.
 */
export function groupHangupStopsRing(
  callMsg: canari.ICallMsg,
  fromCaller: boolean
): 'caller-ended' | 'room-empty' | null {
  if (fromCaller && groupHangupEndsRecord(callEndReasonFromWire(callMsg.endReason))) {
    return 'caller-ended';
  }
  return callMsg.roomEmpty ? 'room-empty' : null;
}

/**
 * Builds an MLS call hangup message; `reason` is set when the call ended unanswered. `roomEmpty`
 * (a GROUP call's hangup only): this device leaves no other participant in the room, so the call is
 * over and a member still ringing for it stops ({@link groupHangupStopsRing}).
 */
export function mkCallHangup(
  callId: string,
  deviceId?: string,
  reason?: CallEndReason,
  roomEmpty = false
): canari.AppMessage.$Properties {
  return {
    call: {
      callId,
      deviceId: deviceId ?? '',
      hangup: true,
      ...(reason ? { endReason: END_REASON_TO_WIRE[reason] } : {}),
      ...(roomEmpty ? { roomEmpty: true } : {}),
    },
  };
}

/**
 * Builds the typed BUSY answer to an invite: this device is in another call. The caller's device
 * ends its ring on it, so the caller learns at once instead of ringing out the server's window.
 */
export function mkCallBusy(callId: string, deviceId: string): canari.AppMessage.$Properties {
  return {
    call: {
      callId,
      deviceId,
      busy: true,
    },
  };
}

/** Notifies other devices of the same user that this device picked up the call. */
export function mkCallAnswered(callId: string, deviceId: string): canari.AppMessage.$Properties {
  return {
    call: {
      callId,
      deviceId,
      answered: true,
    },
  };
}

/**
 * The same call signal, as a GROUP call's (WP-GC2): its `CallMsg` moved from `call` to
 * `group_call`, the AppMessage kind a build older than group calls does not know and drops - so no
 * old build ever rings, or writes a record, for a group call it could not join. Every signal of a
 * group call travels this way (invite, hangup, answered); a message with no call signal is returned
 * as it is.
 */
export function asGroupCallSignal(msg: canari.AppMessage.$Properties): canari.AppMessage.$Properties {
  if (!msg.call) return msg;
  const { call, ...rest } = msg;
  return { ...rest, groupCall: call };
}

// ─── Envelope builders ────────────────────────────────────────────────────────

export interface RecipientSpec {
  userId: string;
  /** Empty string = fan-out to all devices. */
  deviceId?: string;
}

export function mkMlsEnvelope(
  ciphertext: Uint8Array,
  groupId: string,
  recipients: RecipientSpec[] = []
): canari.WsEnvelope.$Properties {
  return {
    mls: {
      ciphertext,
      groupId,
      recipients: recipients.map((r) => ({ userId: r.userId, deviceId: r.deviceId ?? '' })),
    },
  };
}

export function mkWelcomeEnvelope(
  ciphertext: Uint8Array,
  groupId: string,
  recipients: RecipientSpec[]
): canari.WsEnvelope.$Properties {
  return {
    welcome: {
      ciphertext,
      groupId,
      recipients: recipients.map((r) => ({ userId: r.userId, deviceId: r.deviceId ?? '' })),
    },
  };
}

export function mkReadEnvelope(messageId: string): canari.WsEnvelope.$Properties {
  return { read: { messageId } };
}
