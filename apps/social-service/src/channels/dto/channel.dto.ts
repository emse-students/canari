import { IsOptional } from 'class-validator';
import { BoundedArray, NestedIfObject } from '../../common/loose-body';

/*
 * The JSON bodies of the channel routes are CLASSES, not interfaces, so the global `ValidationPipe`
 * and the WAF leaf guard (`request-body-leaves.spec.ts`) can see them: a body typed by an interface
 * erases to `Object` and is neither whitelisted nor measured. The shared host refuses a body of more
 * than 1000 JSON leaves with a 403 (docs/wiki/infrastructure/request-body-ceiling.md).
 *
 * Every field is `@IsOptional()` on purpose: the service already checks each value and answers its
 * own typed 400, so the decorators only (1) bound the arrays the guard counts and (2) keep each
 * property on the `whitelist: true` allowlist, without changing what a handler accepts.
 */

/** Ids one reorder may name (a salon or community order is one leaf an id, so 1000 is the ceiling). */
export const CHANNEL_ORDER_IDS_MAX = 1000;

/** Members one private-salon access list may name: the three scalar leaves beside it fit under 1000. */
export const CHANNEL_ACCESS_USER_IDS_MAX = 997;

/**
 * Mentions one send may carry before the bound bites. The service TRUNCATES a list at 500
 * (`MAX_NAMED_MENTIONS`), so a message is never refused for its mentions below this number; it sits
 * where the leaf budget ends (the poll options and about 15 scalars share the 1000 the shared host
 * allows), and above it the host refuses the body anyway.
 */
export const CHANNEL_MENTION_IDS_MAX = 880;

/** Options of one channel poll: the leaf budget left beside the mentions, not a product rule. */
export const CHANNEL_POLL_OPTIONS_MAX = 100;

/** Options one vote may select: the WAF ceiling, the service decides what a vote means. */
export const CHANNEL_VOTE_OPTIONS_MAX = 1000;

export class CreateWorkspaceDto {
  @IsOptional()
  slug: string;
  @IsOptional()
  name: string;
  @IsOptional()
  createdBy: string;
}

/** Reorders a community's salons for everyone: the actor's visible salons, in the new order. */
export class ReorderChannelsDto {
  @BoundedArray(CHANNEL_ORDER_IDS_MAX)
  orderedIds: string[];
}

/** Reorders the calling user's communities: `orderedIds` in the desired top-to-bottom order. */
export class ReorderWorkspacesDto {
  @BoundedArray(CHANNEL_ORDER_IDS_MAX)
  orderedIds: string[];
}

/**
 * A GroupInfo a member has just committed on the community's Graine distribution group, published
 * so the next device can external-join without anyone being online to Welcome it.
 */
export class PublishDistributionGroupInfoDto {
  /** Serialized MLS GroupInfo, base64. */
  @IsOptional()
  groupInfo: string;
  /** The epoch it was exported at. Monotonic server-side: a lower one is ignored, never an error. */
  @IsOptional()
  baseEpoch: number;
  /**
   * The device publishing it, which is ALSO how the device that CREATED the MLS group enters the
   * group's delivery roster.
   *
   * That roster is written by the commit fan-out, where the activating device is the commit SENDER
   * - and a creator sends no commit, so it was never written into the group it had just made. It
   * therefore received nothing on it: not the next member's external-join commit, so its epoch
   * never moved and every seed it sealed was unreadable to them, and not their request for the
   * missing seed either, so nothing repaired it. A private salon with two members did not work.
   * Found on production 2026-08-20.
   */
  @IsOptional()
  deviceId: string;
}

/**
 * A community's one live invite link. The bounds travel with the token because a link a human can
 * reason about has to show what it is bounded by - a token alone cannot say whether it expires.
 */
export interface WorkspaceInviteDto {
  token: string;
  /** ISO-8601, or null for a link that never expires. */
  expiresAt: string | null;
  /** Cap on accepted joins, or null for unlimited. */
  maxUses: number | null;
  /** Joins already accepted through this token. */
  uses: number;
}

/** Body of the invite-link endpoint. `rotate` is the only way to replace the live token. */
export class CreateWorkspaceInviteDto {
  @IsOptional()
  expiresAt?: string | null;
  @IsOptional()
  maxUses?: number | null;
  @IsOptional()
  rotate?: boolean;
}

export class CreateChannelDto {
  @IsOptional()
  workspaceId: string;
  @IsOptional()
  name: string;
  @IsOptional()
  visibility?: 'public' | 'private';
  @IsOptional()
  actorUserId: string;
}

export class RenameChannelDto {
  @IsOptional()
  name: string;
}

/** A community's new name; validated by the service (`validateCommunityName`). */
export class RenameWorkspaceDto {
  @IsOptional()
  name: string;
}

/**
 * Who may post in a channel:
 * - `everyone`: any member with access (default).
 * - `admins_moderators`: only roles carrying channel.moderate or workspace.manage.
 * - `admins`: only roles carrying workspace.manage.
 */
export type ChannelWritePolicy = 'everyone' | 'admins_moderators' | 'admins';

/** The three valid write policies, for runtime validation. */
export const CHANNEL_WRITE_POLICIES: ChannelWritePolicy[] = [
  'everyone',
  'admins_moderators',
  'admins',
];

/** Body of the update-channel-access endpoint (the actor is taken from the auth header). */
export class UpdateChannelAccessDto {
  @IsOptional()
  isPrivate: boolean;
  @BoundedArray(CHANNEL_ACCESS_USER_IDS_MAX)
  allowedUserIds: string[];
  @IsOptional()
  writePolicy?: ChannelWritePolicy;
  /**
   * The `accessRevision` the caller's list was read at (the access read and every successful rewrite
   * answer it). A stale one is refused `409 CHANNEL_ACCESS_CHANGED`; absent is a client older than the
   * revision, whose list may grant but never drop (docs/wiki/legacy-compatibility.md).
   */
  @IsOptional()
  baseAccessRevision?: number;
}

/** Body of the update-workspace-member-role endpoint (the actor is taken from the auth header). */
export class UpdateWorkspaceMemberRoleDto {
  @IsOptional()
  roleName: string;
}

export class ChannelLeaveDto {
  @IsOptional()
  userId: string;
}

export class ChannelInviteDto {
  @IsOptional()
  targetUserId: string;
  @IsOptional()
  actorUserId: string;
  @IsOptional()
  roleName?: string;
  /**
   * The admission the inviting device signed for the target (channel-encryption section 25),
   * stored on the target's membership row. Opaque here: members verify it, the server cannot.
   */
  @IsOptional()
  admissionVoucher?: string;
}

/** Body of the accept-invite endpoint (the caller is taken from the auth header). */
export class AcceptWorkspaceInviteDto {
  /**
   * The admission the joiner built from the link's fragment (channel-encryption section 25),
   * stored on the joiner's membership row. Absent for a link that carried none.
   */
  @IsOptional()
  admissionVoucher?: string;
}

export class ChannelUpdateRoleDto {
  @IsOptional()
  targetUserId: string;
  @IsOptional()
  actorUserId: string;
  @IsOptional()
  roleName: string;
}

/**
 * Label-free poll descriptor sent alongside an encrypted poll message.
 * Only opaque option IDs (and timing) reach the server; the matching question
 * and option labels live encrypted in the message `ciphertext`, so the server
 * can tally votes and enforce the deadline without ever seeing the plaintext.
 */
export class ChannelPollInputDto {
  /** Opaque IDs (>= 2, unique) mirroring the encrypted option labels. */
  @BoundedArray(CHANNEL_POLL_OPTIONS_MAX)
  optionIds: string[];
  @IsOptional()
  multipleChoice?: boolean;
  /** ISO date; omitted/null = no deadline. */
  @IsOptional()
  endsAt?: string | null;
}

/**
 * Server-visible poll state persisted on a channel message's `metadata.poll`.
 * Holds no labels - only opaque option IDs and per-user selections - so it is
 * safe to expose to clients while keeping the poll's text end-to-end encrypted.
 */
export interface ChannelPollMeta {
  optionIds: string[];
  multipleChoice: boolean;
  endsAt: string | null;
  /** userId -> selected optionIds. The tally is derived from this client-side. */
  votesByUser: Record<string, string[]>;
}

/**
 * A poll as a client is TOLD it: the persisted state plus the one fact only this side can state.
 *
 * `endsAt` is an instant on the SERVER's clock, so a client comparing it to its own decides the
 * question with the wrong clock - and the margin is zero exactly when it matters. A poll closed
 * *now* is stamped with the server's now and read a few hundred milliseconds later against a client
 * clock that is behind it, so the comparison comes out FALSE; nothing re-runs it, and the card stays
 * open for ever. Measured on production 2026-08-25 (COMM-15): both clients rendered the freshly
 * closed poll as "0 min restante(s)" while the server refused every vote into it with a 403.
 *
 * The server already decides this to refuse those votes, with the clock that wrote the field.
 * `closed` is that same decision, carried to where it is rendered instead of re-derived from its
 * input. NEVER persisted: it is true of an instant, not of the row.
 */
export interface ServedChannelPollMeta extends ChannelPollMeta {
  /** Whether the poll is over. The server's statement, never a client's comparison. */
  closed: boolean;
}

/**
 * Per-channel push notification level a member can set for themselves.
 * - `all`: notify on every message (default when unset).
 * - `mentions`: notify only when the member is in a message's `mentionedUserIds`.
 * - `none`: never notify.
 */
export type ChannelNotificationLevel = 'all' | 'mentions' | 'none';

/** The three valid notification levels, for runtime validation. */
export const CHANNEL_NOTIFICATION_LEVELS: ChannelNotificationLevel[] = ['all', 'mentions', 'none'];

/** Body of the set-notification-level endpoint (the user is taken from the auth header). */
export class SetChannelNotificationLevelDto {
  @IsOptional()
  level: ChannelNotificationLevel;
}

export class SendChannelMessageDto {
  @IsOptional()
  senderId: string;
  @IsOptional()
  ciphertext: string;
  @IsOptional()
  nonce: string;
  /**
   * The Graine session the sender sealed this message under, and which key of it.
   *
   * Both required, and required together: the key is HKDF(seed, sessionId, index), so a message
   * missing either is one nobody can ever open - including its author. The server holds no seed
   * and cannot supply a default for either.
   */
  @IsOptional()
  senderSessionId: string;
  @IsOptional()
  messageIndex: number;
  /**
   * Graine v2 (channel-encryption section 21): the session key's Ed25519 signature over the
   * message's header, nonce and ciphertext - 64 bytes, base64.
   *
   * REQUIRED since 2026-10-13 (channel-encryption section 21.8): a row without one is refused with
   * `CHANNEL_SIGNATURE_REQUIRED`. The server still cannot VERIFY it (it holds no key) nor tell a v2
   * session from a v1 one; it requires it because every client `minClientVersion` admits (`1.0.3`,
   * the G2-5 writer) signs every row, so an unsigned one is never honest. Typed optional because it
   * is untrusted input, checked at runtime by `assertSigned`. The READER still refuses a row under a
   * v2 session that carries none, which is what keeps a downgrade impossible whatever the server does.
   */
  @IsOptional()
  signature?: string;
  /**
   * The UUID the client minted for this message - the same one sealed inside the ciphertext
   * (`AppMessage.message_id`). Never the primary key (`sendMessage` mints that, so a client cannot
   * choose one): it is the IDEMPOTENCE key. A repeat from the same author in the same salon with the
   * same id is answered with the row already stored (migration 090, WP-OFF-3), and a repeat of one
   * since deleted is refused (`CHANNEL_MESSAGE_DELETED`, 410). An edit and a reaction carry their own
   * row id (WP-OFF-4); a system notice carries none. Anything that is not a UUID is refused
   * (`CHANNEL_CLIENT_MESSAGE_ID_INVALID`).
   */
  @IsOptional()
  messageId?: string;
  /** When present, this message is a poll: it is auto-pinned when its author may pin, and accepts votes. */
  @IsOptional()
  @NestedIfObject(ChannelPollInputDto)
  poll?: ChannelPollInputDto;
  /**
   * The reel file this message carries, DECLARED in clear beside the ciphertext (migration 122,
   * reels-in-chat 15.4): the one thing that lets a moderator of THIS salon purge that file, which
   * one take may share with other conversations. The server cannot check it against the sealed
   * body; it needs not to - the purge also requires the file's uploader to be this row's author, so
   * a false declaration can only offer up a file of the author's own. A UUID, or absent; anything
   * else is refused (`CHANNEL_REEL_MEDIA_ID_INVALID`).
   */
  @IsOptional()
  reelMediaId?: string;
  /**
   * Cleartext list of mentioned user ids, attached by the sender so the server can route
   * the `mentions` notification level without decrypting the message. This intentionally
   * exposes WHO is mentioned (never the content) to the server.
   */
  @BoundedArray(CHANNEL_MENTION_IDS_MAX)
  mentionedUserIds?: string[];
  /**
   * The sender's text carries a PICKED `@[everyone]` token (drawn `@tous` / `@everyone`; a typed
   * word is plain text and declares nothing). DECLARED, never trusted: the
   * server vouches for it only when the sender holds the moderation grant in this community
   * ({@link vouchedEveryoneMention}), and only a vouched call reaches anyone - every member at
   * `mentions` is then pushed, and the row says so (`mentionsEveryone`) so a client deciding from
   * the socket frame honours it. An unvouched one is logged and stays text. See
   * docs/wiki/services/chat-delivery-notification-preferences.md, "@tous".
   */
  @IsOptional()
  mentionsEveryone?: boolean;
  /**
   * True for a message that must never notify - a reaction (WP-40).
   *
   * Told rather than inferred: the server cannot read the body and must not have to guess whether
   * it is worth a push. Whether to ring a phone is the ONLY thing this flag says.
   */
  @IsOptional()
  silent?: boolean;
  /**
   * The MLS frame that carries this message's Graine seed (base64), and the key group it was
   * sealed on (channel-encryption section 19).
   *
   * Passed to the recipients' pushes so a phone opens the seed from the message itself rather than
   * racing a second push; never stored and never in the WebSocket event. Both or neither, and
   * `seedGroupId` must be the salon's own key group. Absent from a silent message and from a
   * sender older than the rule.
   */
  @IsOptional()
  seedFrame?: string;
  @IsOptional()
  seedGroupId?: string;
}

export interface GetChannelMessagesQuery {
  userId: string;
  limit?: number;
  /**
   * Keyset cursor: when set, only messages strictly older than this ISO timestamp are
   * returned (newest-first). Enables paging back through channel history for older-message
   * loading and full-text search over the whole channel.
   */
  before?: string;
}

export class UpdateChannelImageDto {
  @IsOptional()
  mediaId: string;
}

/**
 * What a community lets a newcomer read. The two values are the whole vocabulary: anything else is
 * refused rather than coerced, because a value nobody recognises would silently become the default
 * on the very devices that decide what history to hand over.
 */
export type HistoryVisibility = 'shared' | 'joined';

export class UpdateWorkspaceHistoryVisibilityDto {
  @IsOptional()
  historyVisibility: HistoryVisibility;
}
