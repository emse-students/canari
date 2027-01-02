/**
 * envelope.ts - Unified message envelope for all chat message types.
 *
 * Every message stored in ChatMessage.content is a serialized MessageEnvelope.
 * The `kind` discriminant lets renderers decide how to display a message without
 * relying on heuristics over the raw string.
 *
 * Future combinations (e.g. text caption + media attachment) can be added as new
 * fields on existing variants without breaking old serialized messages.
 */

import type { MediaRef } from '$lib/media';
import { parseLinkPreviewRef, type LinkPreviewRef } from '$lib/linkPreview/linkPreviewRef';
import { stripInvisible } from '$lib/utils/users/visibleText';
import { isReelMessage } from '$lib/reels/chatReel';
import { isMediaLoudness } from '$lib/video/loudnessMeter';
import { isMediaBatch } from '$lib/mediaBatch';
import type { MessageReference } from '$lib/types';
import { formatMentionsForPreview } from '$lib/utils/mentions.parse';
import { extractFirstUrl, gifPreviewUrl, stripInlineFormat } from '$lib/utils/chat/messageDisplay';
import { m } from '$lib/paraglide/messages';
import { noticeDisplayText } from '$lib/utils/chat/noticeText';
import { peekUserDisplayName } from '$lib/utils/users/displayName';
import type { CallEndReason } from '$lib/proto/codec';

// ---------------------------------------------------------------------------
// Variants
// ---------------------------------------------------------------------------

export interface TextEnvelope {
  kind: 'text';
  text: string;
  replyTo?: MessageReference;
  /** True when the author forwarded this message from another conversation (`TextMsg.forwarded`). */
  forwarded?: true;
  /** The preview of the first link, made by the sender's device (`TextMsg.link_preview`). */
  linkPreview?: LinkPreviewRef;
}

export interface MediaEnvelope {
  kind: 'media';
  media: MediaRef;
  /** Optional text caption alongside the attachment. */
  caption?: string;
  replyTo?: MessageReference;
  /** True when the author forwarded this attachment from another conversation (`MediaMsg.forwarded`). */
  forwarded?: true;
}

/**
 * The events a membership or group notice row names people for. The row carries WHO (ids) and the
 * reader draws the names, so a name that arrives after the row was written still reaches it.
 */
export type NoticeEvent =
  | 'memberAdded'
  | 'memberRemoved'
  | 'memberLeft'
  | 'uninvitedEntry'
  | 'unvouchedDeviceEntry'
  | 'groupRenamed'
  | 'groupPhotoChanged'
  | 'groupPhotoRemoved'
  | 'historyGranted'
  /** Never stored in an envelope: derived from a device line's id (`deviceAddedLineUser`). */
  | 'deviceAdded';

/** The structured fact behind a notice row: an event, the people it names and its one argument. */
export interface NoticeSpec {
  event: NoticeEvent;
  /** The acting user (the adder, the remover, the renamer, the leaver). */
  actor: string;
  /** The users acted upon: the added members, or the removed one. */
  targets?: string[];
  /** The new group name, for `groupRenamed`. */
  name?: string;
  /** The start date of a history grant (server-clock ms, `0` = everything), for `historyGranted`. */
  since?: number;
}

const NOTICE_EVENTS: readonly string[] = [
  'memberAdded',
  'memberRemoved',
  'memberLeft',
  'uninvitedEntry',
  'unvouchedDeviceEntry',
  'groupRenamed',
  'groupPhotoChanged',
  'groupPhotoRemoved',
  'historyGranted',
];

/** Reads a stored notice back, or `undefined` for anything that is not one. */
function readNotice(raw: unknown): NoticeSpec | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const n = raw as Record<string, unknown>;
  if (typeof n.event !== 'string' || !NOTICE_EVENTS.includes(n.event)) return undefined;
  if (typeof n.actor !== 'string' || !n.actor) return undefined;
  const targets = Array.isArray(n.targets)
    ? n.targets.filter((t): t is string => typeof t === 'string' && t !== '')
    : undefined;
  // An addition or a removal names who it acted upon; without them the stored `text` is all there is.
  if (
    (n.event === 'memberAdded' || n.event === 'memberRemoved' || n.event === 'historyGranted') &&
    !targets?.length
  ) {
    return undefined;
  }
  return {
    event: n.event as NoticeEvent,
    actor: n.actor,
    ...(targets ? { targets } : {}),
    ...(typeof n.name === 'string' ? { name: n.name } : {}),
    ...(typeof n.since === 'number' && Number.isFinite(n.since) && n.since >= 0
      ? { since: n.since }
      : {}),
  };
}

/** System / group-event notification (never user-authored). */
export interface SystemEnvelope {
  kind: 'system';
  /** The sentence as drawn when the row was written: the fallback when `notice` is absent. */
  text: string;
  /** Present on a membership or group notice: the reader draws `text` from it, names resolved live. */
  notice?: NoticeSpec;
  /** Present when the system event is a channel invitation; renders the invite card in the UI. */
  channelInvite?: {
    channelId: string;
    channelName: string;
    workspaceName?: string;
    /** Community cover image, so the card shows the real logo instead of a generic icon. */
    workspaceImageMediaId?: string;
    inviterName?: string;
    /**
     * Set ONLY on the inviter's own copy of the card, and it is what tells the renderer which
     * side of the invitation it is on: present means "you invited {invitedName}" with no Join
     * button, absent means the invitee's card with the Join CTA. Never set it on the invitee's
     * copy, or their Join button disappears.
     */
    invitedName?: string;
  };
  /** Metadata for call lifecycle messages (start → duration update on hangup). */
  callEvent?: {
    callId: string;
    starterId: string;
    startedAt: number;
    /**
     * Where the call started on the clocks a DURATION may subtract (see `callDurationMs`):
     * `server` the server's acceptance of the invite, when known, and `local` this device's clock when
     * it wrote the row. `startedAt` dates the row and is the INVITER's clock; subtracting this
     * device's end from it measured one phone against another.
     */
    startClocks?: { server?: number; local: number };
    /**
     * Set once the call has ended and its duration has been baked into `text`.
     * Presence of this field (not the display text) is what marks a call message
     * as finalized, so the "ended" state survives translation of `text`.
     */
    endedAt?: number;
    /**
     * How a call that was never answered ended, as a type (absent: it was answered, and `text`
     * carries the duration). Written by the ONE call-record writer, never read back from `text`.
     */
    outcome?: CallEndReason;
    /** A `not-connected` call whose end was a FAILURE on the device that wrote it (not a hangup). */
    failed?: boolean;
  };
}

/**
 * Community poll. Holds only the end-to-end-encrypted definition (question +
 * option labels); the live tally is tracked separately in the poll store, keyed
 * by message id, since it changes after the message is serialized.
 */
export interface PollEnvelope {
  kind: 'poll';
  question: string;
  options: { id: string; label: string }[];
  multipleChoice: boolean;
  /** ISO date or null for no deadline. */
  endsAt: string | null;
}

export type MessageEnvelope = TextEnvelope | MediaEnvelope | SystemEnvelope | PollEnvelope;

// ---------------------------------------------------------------------------
// Serialization helpers
// ---------------------------------------------------------------------------

/** Serialize a MessageEnvelope to a JSON string suitable for storage in StoredMessage.content. */
export function serializeEnvelope(env: MessageEnvelope): string {
  return JSON.stringify(env);
}

/** Longest file name a preview shows, in code points. */
const PREVIEW_FILE_NAME_MAX = 60;

/**
 * A file name as a preview may draw it: a name is SENDER-CHOSEN text, so control, bidi and
 * invisible-format characters are stripped (`stripInvisible`, the nickname rule - an override would
 * let a name reorder the line it sits in), whitespace is collapsed, and it is capped.
 */
function previewFileName(raw: string | undefined): string {
  // Whitespace first: a newline is a control character, and stripping it would glue two words.
  const clean = stripInvisible((raw ?? '').replace(/\s+/g, ' ')).trim();
  const points = Array.from(clean);
  return points.length > PREVIEW_FILE_NAME_MAX
    ? `${points
        .slice(0, PREVIEW_FILE_NAME_MAX - 1)
        .join('')
        .trimEnd()}…`
    : clean;
}

/**
 * What a media message IS, in words: the ONE classification behind the conversation list, a reply
 * quote, a notification body and the share sheet (the Rust push scanner words the same kinds in
 * `mobile/push_text.rs`). A recorded voice note is told from an imported audio file by the
 * sender's declaration, a CanaReel by its declared intent and a GIF by its mime type - none of
 * which the `type` field says. A file is named when it has a name.
 */
export function mediaKindLabel(ref: MediaRef, withFileName = true): string {
  if (isReelMessage(ref)) return m.chat_preview_reel();
  if (ref.type === 'image') {
    return ref.mimeType.toLowerCase() === 'image/gif'
      ? m.chat_preview_gif_media()
      : m.chat_preview_photo();
  }
  if (ref.type === 'video') return m.chat_preview_video();
  if (ref.type === 'audio') {
    return ref.voiceNote ? m.chat_preview_voice_note() : m.chat_preview_audio();
  }
  const name = previewFileName(ref.fileName);
  return withFileName && name ? m.chat_preview_file({ name }) : m.chat_preview_attachment();
}

/**
 * The list/quote/notification line of a media message: what it is, then its caption when it has
 * one (`📷 Photo : coucou`). The CALLER passes the caption as it wants it drawn (mentions resolved for
 * a list, raw for a stored quote). A file is named only when no caption follows, so the line stays short.
 */
export function previewForMedia(ref: MediaRef, caption?: string): string {
  const text = caption ?? '';
  const label = mediaKindLabel(ref, !text);
  return text ? m.chat_preview_captioned({ label, caption: text }) : label;
}

/**
 * Returns a short preview string suitable for lists or reply contexts.
 *
 * A NOTICE ROW (member added, renamed, left...) is drawn in the READER'S language from its ids, as
 * the bubble does: its stored sentence was written in the writer's language and a stored string is
 * never redrawn. It is a PURE draw: names come from the shared display-name cache (`knownName`
 * overrides it in a test), nothing is fetched and nothing is logged, so a search loop over many
 * notices costs no network. A name the cache does not hold yet leaves the stored sentence, and the
 * cache is not reactive: a quote, reply or notification line keeps that sentence until its next
 * draw. Only the conversation list resolves the missing names and redraws (`ConversationTile`).
 */
export function getPreviewText(
  env: MessageEnvelope,
  knownName?: (userId: string) => string | null
): string {
  switch (env.kind) {
    case 'text':
      return previewForTextMessage(env.text);
    case 'media':
      return previewForMedia(
        env.media,
        env.caption ? formatMentionsForPreview(stripInlineFormat(env.caption)) : undefined
      );
    case 'system':
      return formatMentionsForPreview(
        env.notice
          ? noticeDisplayText(env.notice, env.text, knownName ?? peekUserDisplayName)
          : env.text
      );
    case 'poll':
      return `${m.chat_preview_poll()} ${env.question}`;
  }
}

/**
 * Builds the list/reply preview for a text message. A message whose entire body is a single
 * link is shown with a friendly label instead of the raw URL: `[GIF]` for animated GIFs, and
 * `[Lien] <domaine>` for any other recognised link, so the conversation list never shows the
 * beginning of a long URL.
 */
function previewForTextMessage(text: string): string {
  const trimmed = text.trim();
  if (gifPreviewUrl(trimmed)) return m.chat_preview_gif();
  const url = extractFirstUrl(trimmed);
  if (url && trimmed === url) {
    try {
      return `${m.chat_preview_link()} ${new URL(url).hostname.replace(/^www\./, '')}`;
    } catch {
      return m.chat_preview_link();
    }
  }
  return formatMentionsForPreview(stripInlineFormat(text));
}

/** Parse a stored content string back into a MessageEnvelope. */
const envelopeCache = new Map<string, MessageEnvelope>();

/**
 * Parse a stored content string back into a typed MessageEnvelope.
 * Strings starting with `{` are treated as JSON and validated against each known variant.
 * Any string that is not valid JSON, or valid JSON that does not match a known envelope shape,
 * is returned as a `TextEnvelope` for backward compatibility with legacy plain-text messages.
 * Results are memoized in a bounded 2 000-entry LRU-style cache to avoid repeated parsing.
 */
export function parseEnvelope(content: string): MessageEnvelope {
  const cached = envelopeCache.get(content);
  if (cached) return cached;

  let result: MessageEnvelope;

  if (content.startsWith('{')) {
    try {
      const obj = JSON.parse(content) as Record<string, unknown>;

      const safeReplyTo = (v: unknown): MessageReference | undefined => {
        if (v && typeof v === 'object') {
          const r = v as Record<string, unknown>;
          if (
            typeof r.id === 'string' &&
            typeof r.senderId === 'string' &&
            typeof r.content === 'string'
          ) {
            return { id: r.id, senderId: r.senderId, content: r.content };
          }
        }
        return undefined;
      };

      if (obj.kind === 'text' && typeof obj.text === 'string') {
        return {
          kind: 'text',
          text: obj.text,
          replyTo: safeReplyTo(obj.replyTo),
          // Only a literal `true` survives: absent means "not said", never "not forwarded".
          ...(obj.forwarded === true ? { forwarded: true as const } : {}),
          ...(parseLinkPreviewRef(obj.linkPreview)
            ? { linkPreview: parseLinkPreviewRef(obj.linkPreview) }
            : {}),
        };
      }

      if (obj.kind === 'system' && typeof obj.text === 'string') {
        const ci = obj.channelInvite as Record<string, unknown> | undefined;
        const channelInvite =
          ci && typeof ci.channelId === 'string' && typeof ci.channelName === 'string'
            ? {
                channelId: ci.channelId,
                channelName: ci.channelName,
                workspaceName: typeof ci.workspaceName === 'string' ? ci.workspaceName : undefined,
                workspaceImageMediaId:
                  typeof ci.workspaceImageMediaId === 'string'
                    ? ci.workspaceImageMediaId
                    : undefined,
                inviterName: typeof ci.inviterName === 'string' ? ci.inviterName : undefined,
                invitedName: typeof ci.invitedName === 'string' ? ci.invitedName : undefined,
              }
            : undefined;
        const ce = obj.callEvent as Record<string, unknown> | undefined;
        const callEvent =
          ce &&
          typeof ce.callId === 'string' &&
          typeof ce.starterId === 'string' &&
          typeof ce.startedAt === 'number'
            ? {
                callId: ce.callId,
                starterId: ce.starterId,
                startedAt: ce.startedAt,
                ...readStartClocks(ce.startClocks),
                ...(typeof ce.endedAt === 'number' ? { endedAt: ce.endedAt } : {}),
                ...(isCallEndReason(ce.outcome) ? { outcome: ce.outcome } : {}),
                ...(ce.failed === true ? { failed: true } : {}),
              }
            : undefined;
        const notice = readNotice(obj.notice);
        return {
          kind: 'system',
          text: obj.text,
          ...(notice ? { notice } : {}),
          ...(channelInvite ? { channelInvite } : {}),
          ...(callEvent ? { callEvent } : {}),
        };
      }

      if (obj.kind === 'media' && typeof obj.media === 'object' && obj.media !== null) {
        const media = obj.media as Record<string, unknown>;
        if (
          (media.type === 'image' ||
            media.type === 'video' ||
            media.type === 'audio' ||
            media.type === 'file') &&
          typeof media.mediaId === 'string' &&
          typeof media.key === 'string' &&
          typeof media.iv === 'string'
        ) {
          return {
            kind: 'media',
            media: {
              type: media.type as MediaRef['type'],
              mediaId: media.mediaId,
              key: media.key,
              iv: media.iv,
              mimeType: typeof media.mimeType === 'string' ? media.mimeType : '',
              size: typeof media.size === 'number' ? media.size : 0,
              fileName: typeof media.fileName === 'string' ? media.fileName : undefined,
              width: typeof media.width === 'number' && media.width > 0 ? media.width : undefined,
              height:
                typeof media.height === 'number' && media.height > 0 ? media.height : undefined,
              // Decoration only: a non-string is dropped, and a bad string is dropped at paint time.
              ...(typeof media.placeholder === 'string' && media.placeholder
                ? { placeholder: media.placeholder }
                : {}),
              // Only a literal `true` survives: an absent flag means UNKNOWN provenance, and
              // writing `false` there would claim the sender said "imported" when it said nothing.
              ...(media.voiceNote === true ? { voiceNote: true } : {}),
              // Kept whatever its value: an encoding this client does not know is refused by the
              // reader by name, and dropping it here would make the blob read as a single block.
              ...(typeof media.encoding === 'string' ? { encoding: media.encoding } : {}),
              // The declaration of a reel message. An intent this client does not know is dropped:
              // it reads as an ordinary attachment, never as an error.
              ...(media.intent === 'reel-message' ? { intent: 'reel-message' as const } : {}),
              ...(typeof media.durationMs === 'number' && media.durationMs > 0
                ? { durationMs: media.durationMs }
                : {}),
              ...(typeof media.expiresAtMs === 'number' && media.expiresAtMs > 0
                ? { expiresAtMs: media.expiresAtMs }
                : {}),
              // A video's or voice note's measured sound: kept only when it is one a player may apply.
              ...(isMediaLoudness(media.loudness) ? { loudness: media.loudness } : {}),
              // The send this media belongs to: kept only as a whole batch (id and a count of 2+).
              ...(isMediaBatch(media)
                ? { batchId: media.batchId, batchCount: media.batchCount }
                : {}),
            },
            caption: typeof obj.caption === 'string' ? obj.caption : undefined,
            replyTo: safeReplyTo(obj.replyTo),
            ...(obj.forwarded === true ? { forwarded: true as const } : {}),
          };
        }
      }

      if (obj.kind === 'poll' && typeof obj.question === 'string' && Array.isArray(obj.options)) {
        const options = (obj.options as unknown[])
          .map((o) => {
            const r = o as Record<string, unknown>;
            return typeof r?.id === 'string' && typeof r?.label === 'string'
              ? { id: r.id, label: r.label }
              : null;
          })
          .filter((o): o is { id: string; label: string } => o !== null);
        if (options.length >= 2) {
          return {
            kind: 'poll',
            question: obj.question,
            options,
            multipleChoice: obj.multipleChoice === true,
            endsAt: typeof obj.endsAt === 'string' ? obj.endsAt : null,
          };
        }
      }

      // Fallthrough to legacy on valid JSON that isn't a known envelope
      result = { kind: 'text', text: content };
    } catch {
      result = { kind: 'text', text: content };
    }
  } else {
    // Legacy plain-text or unknown - treat as text
    result = { kind: 'text', text: content };
  }

  // Cache strict bounds. Use LRU if needed, but for typical session usage,
  // 2000 items is reasonable.
  if (envelopeCache.size > 2000) {
    envelopeCache.clear();
  }
  envelopeCache.set(content, result);
  return result;
}

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

/** Build a text message envelope, optionally quoting another message as a reply. */
export function mkTextEnvelope(
  text: string,
  replyTo?: MessageReference,
  forwarded = false,
  linkPreview?: LinkPreviewRef
): MessageEnvelope {
  return {
    kind: 'text',
    text,
    replyTo,
    ...(forwarded ? { forwarded: true as const } : {}),
    ...(linkPreview ? { linkPreview } : {}),
  };
}

/** Build a media message envelope wrapping an encrypted attachment reference and an optional caption. */
export function mkMediaEnvelope(
  media: MediaRef,
  caption?: string,
  replyTo?: MessageReference,
  forwarded = false
): MessageEnvelope {
  return {
    kind: 'media',
    media,
    caption,
    replyTo,
    ...(forwarded ? { forwarded: true as const } : {}),
  };
}

/**
 * The body an edit replaces: a text message's own text, a media message's caption, a system line's
 * text, a poll's question. A legacy plain-text row parses as a text envelope, so it lands in the
 * first case and comes back unchanged.
 *
 * It exists so the edit-precedence rule compares two REPLACEMENT BODIES rather than two storage
 * representations - see `editSupersedes`, where a raw body measured against a serialized envelope
 * would answer differently on the two devices holding the pair, which is the divergence that rule
 * was written to prevent.
 */
export function envelopeBodyText(content: string): string {
  const env = parseEnvelope(content);
  switch (env.kind) {
    case 'text':
      return env.text;
    case 'media':
      return env.caption ?? '';
    case 'system':
      return env.text;
    case 'poll':
      return env.question;
  }
}

/**
 * The `linkPreview` field of a text after an edit. The sender's preview is OF one link: kept while the
 * first link of the new text is still that one; an edit that moves to another link carries the bare
 * marker for it ("none made") - NOT nothing, which would send the reader to fetch the preview itself,
 * the very thing the sealed preview exists to prevent. An edit with no link left drops the field.
 */
function editedLinkPreview(env: TextEnvelope, newText: string): { linkPreview?: LinkPreviewRef } {
  if (!env.linkPreview) return {};
  const first = extractFirstUrl(newText);
  if (first === null) return { linkPreview: undefined };
  return { linkPreview: first === env.linkPreview.url ? env.linkPreview : { url: first } };
}

/**
 * Apply an edit's replacement text to a stored body, keeping every field the edit does not carry.
 *
 * WHY THIS EXISTS. `edit_message` carries the replacement TEXT and nothing else, and the reply
 * reference lives INSIDE the envelope held in `content` - nowhere else, since `toMessagePayload`
 * has no `replyTo` key. So writing the bare text into `content`, which all four appliers did,
 * DELETED the quote from the row. The editing tab went on showing it because the in-memory
 * `ChatMessage.replyTo` set at send time outlives the write; any device that re-read the row from
 * disk showed the message bare, and one reload lost it on the editing device too. Reported
 * 2026-09-21 as one message quoted on its author's PC and bare on the peer's.
 *
 * A MEDIA MESSAGE'S EDIT IS A CAPTION EDIT (owner, 2026-11-11): the wire carries only the text, so
 * the attachment reference, its key and its reply quote stay exactly as the row holds them. This
 * branch has been in every client since `v0.18.18` (#903), so a client at the `1.6.6` floor already
 * replaces the caption and keeps the photo - the reason the edit needs no new wire shape. An empty
 * caption is stored as NO caption, the shape a photo sent without one has, so the bubble draws it bare.
 */
export function applyEditToBody(content: string, newText: string): string {
  const env = parseEnvelope(content);
  switch (env.kind) {
    case 'text':
      return serializeEnvelope({ ...env, text: newText, ...editedLinkPreview(env, newText) });
    case 'media':
      return serializeEnvelope({ ...env, caption: newText === '' ? undefined : newText });
    default:
      return serializeEnvelope(mkTextEnvelope(newText));
  }
}

/**
 * Whether an edit's replacement text may be applied to this stored body: any text to a media
 * message's caption, the EMPTY one included (a caption may be removed and the photo stays), and a
 * non-empty one to everything else - a text message emptied would be a message with nothing in it.
 *
 * Every applier asks this before `applyEditToBody`, so the rule is the same on the live path, a
 * replay, a parked edit and the sender's own write. A client older than this rule drops an empty
 * edit at its own `newContent` truthiness check and keeps the old caption (legacy-compatibility).
 */
export function editFitsBody(content: string, newText: string): boolean {
  return newText !== '' || parseEnvelope(content).kind === 'media';
}

/** Build a system / group-event envelope (e.g. "Alice renamed the group"). These are never user-authored. */
export function mkSystemEnvelope(text: string): MessageEnvelope {
  return { kind: 'system', text };
}

/** A notice row: the sentence as a fallback, and the ids the reader resolves live. */
export function mkNoticeEnvelope(text: string, notice: NoticeSpec): SystemEnvelope {
  return { kind: 'system', text, notice };
}

/** Build a poll envelope from a decoded PollMsg (the live tally is stored separately). */
export function mkPollEnvelope(
  question: string,
  options: { id: string; label: string }[],
  multipleChoice: boolean,
  endsAt: string | null
): PollEnvelope {
  return { kind: 'poll', question, options, multipleChoice, endsAt };
}

/**
 * Stable id for a channel-invitation card.
 *
 * The same invitation is written by three independent producers - the inviter's local insert, the
 * live `channel_invitation` event on every other device, and the history replay of that same MLS
 * frame - and each one would otherwise mint a random id and stack a duplicate card. Deriving the
 * id from the invitation itself makes all three converge on one bubble.
 */
export function channelInviteMessageId(channelId: string, inviteeId: string): string {
  return `channel-invite:${channelId}:${inviteeId.toLowerCase()}`;
}

/**
 * Stable id for the notice a SILENT `groupNamed` statement draws when it changes the name shown.
 *
 * A statement is sent with `mkSystem`, which carries no id (it draws no bubble in the ordinary case),
 * yet the day it changes the name every device writes a notice, and so does every replay and every
 * peer's `history_bundle`: with no shared id each minted its own and stacked a duplicate. The id is
 * derived from what EVERY device holds identically about the frame - the group, its MLS sender, the
 * name stated and the instant (the frame's own signed `sentAt`, the same on the live path and
 * on the replay; a name statement without one is refused upstream, `readRenameFrame`) - so two devices and a replay compute the same string.
 *
 * Returns undefined when no instant is known: such a notice is refused for want of a date anyway.
 */
export function groupNameNoticeId(
  groupId: string,
  senderNorm: string,
  name: string,
  instantMs: number | undefined
): string | undefined {
  if (instantMs === undefined || !Number.isFinite(instantMs)) return undefined;
  return `group-named:${groupId}:${senderNorm}:${Math.trunc(instantMs)}:${name}`;
}

/** Build a channel-invite system envelope that the UI renders as an actionable Join card. */
export function mkChannelInviteEnvelope(
  channelId: string,
  channelName: string,
  workspaceName?: string,
  inviterName?: string,
  workspaceImageMediaId?: string
): SystemEnvelope {
  return {
    kind: 'system',
    text: inviterName
      ? m.chat_system_channel_invite_by({ inviter: inviterName, community: channelName })
      : m.chat_system_channel_invite({ community: channelName }),
    channelInvite: { channelId, channelName, workspaceName, workspaceImageMediaId, inviterName },
  };
}

/**
 * Build the INVITER's copy of the channel-invite card: same visual card, "you invited X" wording,
 * no Join button (they are already a member).
 *
 * MLS never hands a device back its own application message, so the inviter's own copy has to be
 * inserted locally at send time; their other devices build the same envelope from the incoming
 * `channel_invitation` event.
 */
export function mkChannelInviteSentEnvelope(
  channelId: string,
  channelName: string,
  workspaceName: string | undefined,
  invitedName: string,
  workspaceImageMediaId?: string
): SystemEnvelope {
  return {
    kind: 'system',
    text: m.chat_system_channel_invite_sent({
      member: invitedName,
      community: workspaceName ?? channelName,
    }),
    channelInvite: { channelId, channelName, workspaceName, workspaceImageMediaId, invitedName },
  };
}

/**
 * Build a system envelope for a call that just started, at `startedAt` - the instant its invite frame
 * dates (never this device's clock) - with the clocks its duration will be measured on.
 */
export function mkCallStartedEnvelope(
  starterName: string,
  callId: string,
  starterId: string,
  startedAt: number,
  startClocks?: { server?: number; local: number }
): SystemEnvelope {
  return {
    kind: 'system',
    text: m.chat_system_call_started({ starter: starterName }),
    callEvent: { callId, starterId, startedAt, ...(startClocks ? { startClocks } : {}) },
  };
}

/**
 * Reads a stored `startClocks`, or `null` when the row carries none - a build before `1.6.2` wrote such
 * a row, and the duration that would read it accuses it (`callDurationMs`).
 */
function readStartClocks(v: unknown): { startClocks: { server?: number; local: number } } | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.local !== 'number') return null;
  return {
    startClocks: { local: o.local, ...(typeof o.server === 'number' ? { server: o.server } : {}) },
  };
}

const CALL_END_REASONS: readonly string[] = [
  'cancelled',
  'declined',
  'not-answered',
  'busy',
  'not-connected',
];

function isCallEndReason(v: unknown): v is CallEndReason {
  return typeof v === 'string' && CALL_END_REASONS.includes(v);
}

/**
 * The system text of a call that was never answered, read from THIS device's side of it.
 * The caller reads what became of its call; the callee reads a missed call (a call that was
 * cancelled, unanswered or met a busy line is the same thing to the person who did not pick up),
 * except a ring it refused itself.
 */
export function buildCallOutcomeText(
  outcome: CallEndReason,
  isCaller: boolean,
  callerName: string,
  failed: boolean = false
): string {
  if (outcome === 'declined') return m.chat_system_call_declined();
  // Both sides answered it: neither missed a call, both had one that did not go through. Only a
  // FAILURE says the connection could not be made; a quick deliberate hangup is neutral.
  if (outcome === 'not-connected') {
    return failed ? m.chat_system_call_connection_failed() : m.chat_system_call_not_connected();
  }
  if (!isCaller) return m.chat_system_call_missed({ caller: callerName });
  switch (outcome) {
    case 'cancelled':
      return m.chat_system_call_cancelled();
    case 'busy':
      return m.chat_system_call_busy();
    case 'not-answered':
      return m.chat_system_call_not_answered();
  }
}

/**
 * THE TEXT A CALL ROW DRAWS: an outcome record is worded again from its typed `callEvent` in the
 * ACTIVE locale, so a language switch re-words it. The text baked at write time stays the fallback
 * for an answered call (its duration is measured on the write-time clocks and is not stored), for a
 * row written before `outcome` existed, and for a missed call whose starter's name is not known yet.
 */
export function callRecordDisplayText(
  callEvent: { starterId: string; outcome?: CallEndReason; failed?: boolean },
  storedText: string,
  currentUserId: string,
  starterName: string | null
): string {
  const { outcome } = callEvent;
  if (!outcome) return storedText;
  const isCaller = callEvent.starterId.toLowerCase() === currentUserId.toLowerCase();
  const needsName = !isCaller && outcome !== 'declined' && outcome !== 'not-connected';
  if (needsName && !starterName) return storedText;
  return buildCallOutcomeText(
    outcome,
    isCaller,
    starterName ?? '',
    outcome === 'not-connected' && callEvent.failed === true
  );
}

/** Returns the system text after a call ends, including its duration. */
export function buildCallEndedText(starterName: string, durationMs: number): string {
  return m.chat_system_call_ended({
    starter: starterName,
    duration: formatCallDuration(durationMs),
  });
}

/** Formats a call duration for display, localized to the active locale. */
export function formatCallDuration(durationMs: number): string {
  const minutes = Math.floor(Math.max(0, durationMs) / 60_000);
  if (minutes < 1) return m.chat_system_call_duration_under_minute();
  if (minutes === 1) return m.chat_system_call_duration_one_minute();
  return m.chat_system_call_duration_minutes({ count: minutes });
}
