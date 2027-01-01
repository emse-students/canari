import type { GraineHistoryVisibility } from '$lib/crypto/graineConstants';
import type { DistributionScope } from '$lib/mls-client/distributionScope';
import type { DistributionSeat } from '$lib/mls-client/IMlsService';

/**
 * Longest community name the server stores (`MAX_COMMUNITY_NAME_LENGTH`,
 * `apps/social-service/src/channels/display-name.ts`) - the creation form's `maxlength`.
 */
export const COMMUNITY_NAME_MAX_LENGTH = 80;

export interface CreateWorkspaceDto {
  slug: string;
  name: string;
}

export interface WorkspaceDto {
  _id: string;
  id?: string;
  slug: string;
  name: string;
  createdBy: string;
  imageMediaId?: string | null;
  /** Server-authoritative flag: true when the calling user holds MANAGE_WORKSPACE in this workspace. Drives admin-control gating in the UI. */
  viewerCanManage?: boolean;
  /** Server-authoritative flag: true when the calling user holds `channel.moderate` (or a permission that subsumes it), i.e. may delete other members' channel messages. */
  viewerCanModerate?: boolean;
  /** Server-authoritative flag: true when the calling user may govern salons here (`channel.manage` or `workspace.manage`) - create, rename, delete, set access and write policy. */
  viewerCanManageChannels?: boolean;
  /**
   * What this community lets a newcomer read: `shared` (the past) or `joined` (nothing older).
   *
   * Typed as a plain string because it comes off the wire: the client narrows it once, where it is
   * stored, rather than trusting the server to have sent one of two words.
   */
  historyVisibility?: string;
}

/**
 * What `GET /workspaces/:id/detail` actually returns: the workspace plus everything hanging off
 * it. Typed here because the endpoint does NOT return a bare {@link WorkspaceDto}, and the two call
 * sites were each casting it back to a hand-written shape.
 */
export interface WorkspaceDetailDto {
  workspace: WorkspaceDto;
  channels: ChannelDto[];
  members: Array<{ userId: string; roleIds?: string[] }>;
  roles: Array<{
    id: string;
    /** The role's identity ('Administrateur', ...): what logic reads. NEVER the label. */
    name: string;
    /** The community's own display name for it, or null for the localized default. */
    displayLabel?: string | null;
    priority?: number;
    permissions?: string[];
  }>;
}

/**
 * One member's nickname state in a community, as social-service serves it: `nickname` null is a
 * clear, dated like a set. `reportSubject` names this exact version for a report.
 */
export interface CommunityNicknameDto {
  userId: string;
  nickname: string | null;
  setBy: string;
  /** Epoch ms on the server's clock. */
  at: number;
  /**
   * The clear revision of this nickname (every write bumps it): what a sealed record is written
   * against. Absent from a server that predates it, read as unknown and never as 0.
   */
  rev?: number;
  /** The membership row's id (the sealed record's member). Absent from a server that predates it. */
  memberId?: string;
  reportSubject: string;
}

/**
 * One pending report of a community nickname, as the community's moderators read it
 * (`GET /channels/workspaces/:id/nickname-reports`): the person named, the reported version's text
 * while it is still the one shown (null once changed or cleared), the reason. Never the reporter.
 */
export interface ReportedNicknameDto {
  reportId: string;
  userId: string;
  nickname: string | null;
  /**
   * Whose word `nickname` is: `server` (its own text of the version), `reporter` (the text the
   * reporter's device carried, which the server could not check), null with no text. Absent from a
   * server that predates it, read as `server`.
   */
  textSource?: 'server' | 'reporter' | null;
  setBy: string | null;
  reason: string;
  details: string | null;
  createdAt: string;
}

/** How many journal rows one read asks for; a full page means there may be older ones. */
export const COMMUNITY_JOURNAL_PAGE = 50;

/**
 * One line of a community's own moderation journal (`GET /channels/workspaces/:id/moderation-journal`):
 * ids and act kinds only - never a name, never a message's text. `targetId` is the member whose
 * nickname was cleared (`nickname_cleared`), or the removed message (`community_message_removed`).
 */
export interface CommunityJournalRowDto {
  id: string;
  act: 'nickname_cleared' | 'community_message_removed';
  actorId: string;
  targetKind: 'user' | 'community_msg';
  targetId: string;
  parentId: string | null;
  createdAt: string;
}

/**
 * A community's ONE live invite link. The bounds travel with the token because a link a human can
 * reason about has to show what bounds it - a token alone cannot say whether it expires.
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

/**
 * A community's Graine key-distribution group as social-service serves it.
 *
 * `groupInfo` and `baseEpoch` are null together, and only together: the group row exists but no
 * client has initialised the MLS group yet.
 */
export interface DistributionGroupDto {
  /** The MLS group id, in chat-delivery's `dm_groups`. Stable for the life of the community. */
  groupId: string;
  /** Serialized MLS GroupInfo (base64) to external-join from, or null when none is published. */
  groupInfo: string | null;
  /** The epoch `groupInfo` was exported at, or null when `groupInfo` is. */
  baseEpoch: number | null;
  /**
   * The group's REAL epoch server-side, whatever epoch the published base was exported at.
   *
   * **`baseEpoch < activeEpoch` means the published base CANNOT be joined from.** The commit gate
   * accepts a base equal to the active epoch and nothing else, so an external commit built on an
   * older one is refused every time - not raced, refused for good. The two separate whenever the
   * republish that follows an accepted commit is lost, and only a device already HOLDING the tree
   * can mint a fresh base; a device without one has no way back in on its own. So this field tells
   * a joiner not to burn attempts, and tells a holder that the repair is its job.
   */
  activeEpoch: number;
  /**
   * This user's device ids that the group actually holds a membership row for - the SERVER's answer
   * to "would anything be delivered to me here".
   *
   * The only authority on that. A client knows only that it once joined, and the two can disagree
   * for good: an eviction deletes these rows at once while the MLS removal is committed later by a
   * remaining member, so the leaver never receives the commit and keeps a live local group for a
   * group it is no longer in.
   *
   * **Undefined is "the server did not answer", never "no devices".** An absent field must leave the
   * caller's behaviour exactly as it was; only a present-and-missing device id may make it re-join.
   */
  memberDevices?: string[];
  /**
   * The asking device's own seat, read by the server AFTER the base above - present only when the
   * read named a device ({@link ChannelService.getDistributionGroup}'s `deviceId`). See
   * {@link DistributionSeat}.
   */
  seat?: DistributionSeat;
}

export interface CreateChannelDto {
  workspaceId: string;
  name: string;
  visibility?: 'public' | 'private';
}

export interface ChannelDto {
  _id?: string;
  id?: string;
  workspaceId: string;
  name: string;
  visibility?: 'public' | 'private';
  /**
   * Whether the viewer may actually READ this salon, as opposed to merely seeing that it exists.
   *
   * False only ever appears on a private salon an administrator has not joined - the row that makes
   * the join reachable. Optional because the routes that create a channel answer with the row they
   * just wrote, where the question does not arise: absent means "yes", never "unknown".
   */
  viewerHasAccess?: boolean;
  /**
   * Whether the viewer may POST here, as the server decided it - `writePolicy` applied to the
   * viewer's own roles in this community.
   *
   * Optional for the same reason as `viewerHasAccess` - the create routes answer with the row they
   * just wrote - and absent means "yes", which is also the server's default policy.
   */
  viewerCanWrite?: boolean;
  /**
   * The salon's write policy. NEVER applied here - a client holds no roles to apply it to. It is
   * kept on the row for two LOOKUPS: the read-only line says who may write, and a
   * `workspace.role.changed` carries the server's verdict for every policy (`canWriteByPolicy`), in
   * which the row finds its own.
   */
  writePolicy?: ChannelWritePolicy;
}

export type CreateChannelResultDto = ChannelDto;

export interface ChannelInviteDto {
  targetUserId: string;
  roleName?: string;
  /**
   * The admission this device signed for the target (channel-encryption section 25), stored on
   * their membership row so a member can hand them the community's past.
   */
  admissionVoucher?: string;
}

export interface ChannelUpdateRoleDto {
  targetUserId: string;
  roleName: string;
}

/**
 * Label-free poll descriptor sent alongside the encrypted poll message.
 * Only opaque option IDs and timing reach the server; labels stay in `ciphertext`.
 */
export interface ChannelPollInput {
  optionIds: string[];
  multipleChoice?: boolean;
  endsAt?: string | null;
}

export interface SendChannelMessageDto {
  ciphertext: string;
  nonce: string;
  /** The Graine session this message was sealed under, and which of its message keys. */
  senderSessionId: string;
  messageIndex: number;
  /** Graine v2 (channel-encryption section 21): the session key's signature. Absent from v1. */
  signature?: string;
  messageId?: string;
  /** When set, the message is a poll: auto-pinned server-side when its author may pin (moderation grant), and votable. */
  poll?: ChannelPollInput;
  /**
   * Cleartext list of mentioned user ids, attached so the server can route the `mentions`
   * notification level without decrypting. Exposes WHO is mentioned (never the content).
   */
  mentionedUserIds?: string[];
  /**
   * The text calls every member (`@tous`). The server vouches for it - and rings every member at
   * `mentions` - only when the sender holds the moderation grant; otherwise it stays text.
   */
  mentionsEveryone?: boolean;
  /** True for a message that must never notify - a reaction. The server pushes nothing for it. */
  silent?: boolean;
  /**
   * The media id of the CanaReel this message carries (reels-in-chat 15.4): declared in clear beside
   * the ciphertext, which the server cannot read, so a salon moderator's delete purges only a file a
   * message of THEIR salon names. Absent for every other message.
   */
  reelMediaId?: string;
  /**
   * The MLS frame that distributed this session's seed, and the key group it was sealed on. Both
   * or neither. The server passes them into the push and stores neither; a phone opens the seed from
   * the same push as the message (channel-encryption section 19). Absent on a silent message, which
   * raises no push.
   */
  seedFrame?: string;
  seedGroupId?: string;
}

/** Per-channel push notification level a member can set for themselves. */
export type ChannelNotificationLevel = 'all' | 'mentions' | 'none';

/** Who may post in a channel: everyone, admins + moderators, or admins only. */
export type ChannelWritePolicy = 'everyone' | 'admins_moderators' | 'admins';

/**
 * A salon's access as the settings panel edits it. `accessRevision` is the server's count of
 * access writes: the panel sends the one it holds with every rewrite, so a list read before
 * somebody else's grant cannot be saved over it.
 */
export interface ChannelAccessState {
  channelId: string;
  isPrivate: boolean;
  allowedUsers: string[];
  writePolicy: ChannelWritePolicy;
  accessRevision: number;
  /**
   * The community's roles each restricted policy lets write, as the SERVER decided from what each
   * role grants (never its name). Sent by the access read only; absent on a write's answer and from
   * an older server.
   */
  writerRoles?: Record<Exclude<ChannelWritePolicy, 'everyone'>, ChannelWriterRole[]>;
}

/** A role named by {@link ChannelAccessState.writerRoles}: its identity and the community's label. */
export interface ChannelWriterRole {
  id: string;
  name: string;
  displayLabel: string | null;
}

/**
 * The server's write verdict for EVERY policy, for one member - what `workspace.role.changed`
 * carries as `canWriteByPolicy`, so a salon row looks its own policy up instead of re-deriving it.
 */
export type WriteVerdicts = Record<ChannelWritePolicy, boolean>;

/**
 * The 403 codes of a salon post the salon's `writePolicy` refused - one per restricted policy, so the
 * client says WHO may write from the type and never from prose.
 */
export const CHANNEL_WRITE_REQUIRES_MODERATION = 'CHANNEL_WRITE_REQUIRES_MODERATION';
/** See {@link CHANNEL_WRITE_REQUIRES_MODERATION}: the `admins` policy's refusal. */
export const CHANNEL_WRITE_REQUIRES_ADMIN = 'CHANNEL_WRITE_REQUIRES_ADMIN';

/** The policy a write-policy refusal code names, or null for any other code. */
export function writePolicyOfRefusal(
  code: string | null | undefined
): Exclude<ChannelWritePolicy, 'everyone'> | null {
  if (code === CHANNEL_WRITE_REQUIRES_ADMIN) return 'admins';
  if (code === CHANNEL_WRITE_REQUIRES_MODERATION) return 'admins_moderators';
  return null;
}

/** Server-visible poll state (no labels) carried on a channel message. */
export interface ChannelPollMeta {
  optionIds: string[];
  multipleChoice: boolean;
  endsAt: string | null;
  /** userId -> selected optionIds. */
  votesByUser: Record<string, string[]>;
  /**
   * WHETHER THE POLL IS OVER, AS THE SERVER STATES IT - never re-derived here.
   *
   * `endsAt` is an instant on the server's clock, and this side's clock is not it. A poll closed
   * *now* carries a deadline stamped with the server's now and reaches us a few hundred milliseconds
   * later against a clock that is behind it, so `endsAt <= Date.now()` comes out FALSE - and since
   * nothing re-evaluates a wall clock, the card stays open for ever. That is what COMM-15 measured
   * on 2026-08-25: both clients showed "0 min restante(s)" on a poll the server was already
   * answering 403 to.
   */
  closed: boolean;
}

/**
 * Decrypted poll definition embedded in the message plaintext. The labels never
 * leave the client unencrypted; only the matching {@link ChannelPollMeta.optionIds}
 * are visible to the server.
 */
export interface ChannelPollSpec {
  kind: 'poll';
  question: string;
  options: { id: string; label: string }[];
  multipleChoice?: boolean;
  endsAt?: string | null;
}

export interface ChannelMemberDto {
  id: string;
  userId: string;
  role: string;
  joinedAt: string;
  /**
   * Whether the member has a device online right now. Present only when the roster was read with
   * `presence: true` - the Graine repair election, which must not address an offline member.
   */
  online?: boolean;
  /**
   * The member's devices online right now, sorted. Present only with `presence: true`, and only from
   * a social service of 1.2.5 or later: a seed request names ONE of them as the device that answers
   * (channel-encryption section 23). Absent is "not answered", never "none".
   */
  onlineDevices?: string[];
  /**
   * Whether this member created the community - the one member nobody else admitted. Absent from a
   * social service older than the admission proof (channel-encryption section 25).
   */
  isCreator?: boolean;
  /**
   * The signed admission stored with this membership (channel-encryption section 25), or null when
   * the member was admitted without one. Absent from an older social service.
   */
  admissionVoucher?: string | null;
}

/**
 * A channel message row as returned by the messages API (newest-first). The payload stays
 * encrypted: `ciphertext`/`nonce` are opened client-side with the Graine seed named by
 * `senderSessionId` at `messageIndex` - the server holds neither. `poll` carries the label-free
 * tally so results render without opening anything.
 */
export interface ChannelMessageRow {
  id: string;
  channelId: string;
  senderId: string;
  ciphertext: string;
  nonce: string | null;
  /** The sender's Graine session, and which of its message keys. Null only on a pre-Graine row. */
  senderSessionId: string | null;
  messageIndex: number | null;
  /**
   * Graine v2: the session key's signature over the header, nonce and ciphertext; null on a v1 row.
   * Optional because the field is newer than the route - the reader treats absent as null.
   */
  signature?: string | null;
  replyTo: string | null;
  createdAt: string;
  pinned: boolean;
  poll: ChannelPollMeta | null;
  /**
   * True for a row that must never notify - a reaction (WP-40).
   *
   * The only thing the server knows about a body it cannot read. It does NOT say what the row is:
   * the client decodes it like any other, and a reaction frame is routed to the reaction store.
   */
  silent?: boolean;
  /**
   * The server vouched for this row's `@tous` (the sender held the moderation grant when it was
   * sent). Optional because the field is newer than the route; absent is not vouched.
   */
  mentionsEveryone?: boolean;
}

import { apiFetch } from '$lib/utils/apiFetch';
import { ApiRefusalError } from '$lib/utils/apiRefusal';
import { readApiJson } from '$lib/utils/apiJson';
import { Log } from '$lib/utils/Log';
import { readBaseStoreAnswer, type BaseStoreAnswer } from '$lib/mls-client/baseStoreAnswer';
import { ReadMarkTargetGoneError } from '$lib/utils/chat/salonReadMarkQueue';

/**
 * A refusal answered by the channels API.
 *
 * What it adds to {@link ApiRefusalError} is its NAME: the status and the code are the base's, and
 * a caller that only wants the number reads `refusalStatus(e)` without importing this module at
 * all. `message` stays the raw response body, so the consumers that parse a Nest envelope out of
 * it - `readErrorDetail` in `useChannelWorkspaces` - are unchanged. The `code` half is the same
 * contract `DEVICE_REVOKED` uses on the delivery service.
 */
/**
 * The 410 code a salon send gets when it repeats a message deleted since its first send landed
 * (social-service migration 090's tombstone): nothing is left to send or to offer again.
 */
export const CHANNEL_MESSAGE_DELETED = 'CHANNEL_MESSAGE_DELETED';

/** The 404 code a salon read mark gets when the salon no longer exists (deleted while it was owed). */
export const CHANNEL_NOT_FOUND = 'CHANNEL_NOT_FOUND';

/** The kinds of a sealed state record (`utils/graine/stateScope.ts`). */
export type StateRecordKind = 'community' | 'salon' | 'roles';

/** A current record as the server serves it (ciphertext and clear columns only). */
export interface StateRecordRowDto {
  id: string;
  kind: StateRecordKind;
  workspaceId: string;
  channelId: string | null;
  counter: number;
  sessionId: string;
  minterUserId: string;
  basedOnPlainRev: number;
  originHint: 'authored' | 'mirrored';
  nonce: string;
  ciphertext: string;
  signature: string;
  updatedAt: string;
}

/** `GET workspace/:id/state-records`: the writer switch, the records and the plaintext revisions. */
export interface StateRecordsAnswer {
  writerEnabled: boolean;
  records: StateRecordRowDto[];
  plainRevs: { community: number; roles: number; salons: Record<string, number> };
  /**
   * Scopes whose record was erased with its minter and that hold none since (counter only, no
   * body): an honestly empty scope, which the heal may seal, as opposed to a row the server hides.
   * Absent on an older server; an older client never reads it.
   */
  erasedScopes?: { kind: StateRecordKind; channelId: string | null; counter: number }[];
  /** The caller's OWN pending rows (no ciphertext): what a resumed write checks it still has a row for. */
  myPending?: {
    kind: StateRecordKind;
    channelId: string | null;
    counter: number;
    sessionId: string;
  }[];
}

/** The body of a state record write (base64 parts). */
export interface StateRecordPutBody {
  kind: StateRecordKind;
  channelId?: string;
  counter: number;
  sessionId: string;
  basedOnPlainRev: number;
  originHint: 'authored' | 'mirrored';
  nonce: string;
  ciphertext: string;
  signature: string;
}

/** The server's typed refusals of a state record write, by `code`. */
export const STATE_COUNTER_STALE = 'sealed_state_counter_stale';
export const STATE_NOT_PENDING = 'sealed_state_not_pending';
/** The PUT lost the race of two renames: a pending row at a NEWER plaintext revision holds the scope. */
export const STATE_SUPERSEDED_PENDING = 'sealed_state_superseded_pending';
export const STATE_PLAIN_MOVED = 'sealed_state_plain_moved';

/**
 * A community nickname record as `GET workspaces/:id/nickname-records` serves it (sealed nicknames,
 * N2): ciphertext and the clear columns only, one per member row.
 */
export interface NicknameRecordRowDto {
  memberId: string;
  counter: number;
  sessionId: string;
  minterUserId: string;
  basedOnPlainRev: number;
  isReset: boolean;
  nonce: string;
  ciphertext: string;
  signature: string;
}

/** The nickname table's answer: the writer switch, the current records, the caller's own pending rows. */
export interface NicknameRecordsAnswer {
  writerEnabled: boolean;
  records: NicknameRecordRowDto[];
  /** The caller's OWN pending rows (no ciphertext): what a resumed write checks it still has a row for. */
  myPending?: { memberId: string; counter: number; sessionId: string }[];
}

/** The body of a nickname record write (base64 parts); the minter is never named, the server takes the caller. */
export interface NicknameRecordPutBody {
  memberId: string;
  counter: number;
  sessionId: string;
  basedOnPlainRev: number;
  isReset: boolean;
  nonce: string;
  ciphertext: string;
  signature: string;
}

/** The nickname writer's typed refusals, by `code` (the names' three, in the nickname table's words). */
export const NICKNAME_COUNTER_STALE = 'sealed_nickname_counter_stale';
export const NICKNAME_NOT_PENDING = 'sealed_nickname_not_pending';
export const NICKNAME_PLAIN_MOVED = 'sealed_nickname_plain_moved';

export class ChannelApiError extends ApiRefusalError {
  constructor(status: number, code: string | null, message: string) {
    super(status, code, message);
    this.name = 'ChannelApiError';
  }
}

/**
 * A refused state record write, classified AT THE THROW: the `code` is on the base, and the session
 * id the server named as the current record's (a lost response is recognised by it) is parsed here
 * once, never from the message by a caller.
 */
export class StateRecordRefusal extends ChannelApiError {
  constructor(
    status: number,
    code: string | null,
    message: string,
    readonly currentSessionId: string | null,
    /** The counter the server names as the record's floor (its current row's, or an erased tombstone's). */
    readonly currentCounter: number | null = null
  ) {
    super(status, code, message);
    this.name = 'StateRecordRefusal';
  }
}

/**
 * Reads the stable `code` a Nest exception body carries.
 * Returns null when the body is not JSON, or is JSON without a `code` - both meaning "this refusal
 * has no machine-readable name", which callers must treat as unclassified rather than as a match.
 */
function readErrorCode(body: string): string | null {
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object') return null;
    const code = (parsed as { code?: unknown }).code;
    return typeof code === 'string' && code ? code : null;
  } catch {
    return null;
  }
}

/** The `?actorDevice=` of a removal request, or nothing when no committing device is named. */
function actorDeviceQuery(actorDeviceId?: string): string {
  return actorDeviceId ? `?actorDevice=${encodeURIComponent(actorDeviceId)}` : '';
}

/** One refusal carried on a batched boot read (the shape of the single route's error body). */
interface BootReadRefusalDto {
  status: number;
  code: string | null;
  message: string;
}

/** One community's part of `GET /api/channels/workspaces/boot-reads`. */
interface CommunityBootReadDto {
  workspaceId: string;
  channels: ChannelDto[] | null;
  channelsRefusal: BootReadRefusalDto | null;
}

/**
 * The most communities one batched boot read asks for. MUST equal the server's
 * `COMMUNITY_BOOT_READS_MAX` (`apps/social-service/src/channels/channel.service.ts`);
 * `ChannelService.bootReads.test.ts` reads that file and fails when the two disagree.
 */
export const COMMUNITY_BOOT_READS_MAX = 50;

/**
 * The salon listings ONE load asked in a batch, and what that load may take from them
 * ({@link ChannelService.readCommunityBootReads}). It is a value the load holds and passes down - not
 * a state of the shared service - so no other caller (a gesture, a leader-tab executor, a creation,
 * `refreshChannelOrder`) can ever take a boot-time answer, and a newer load's handle is never touched
 * by an older one's release.
 */
export interface CommunityBootReads {
  /** `workspaceId`'s salons: the answer this load held, handed out once; else the single route. */
  listChannels(workspaceId: string): Promise<ChannelDto[]>;
  /**
   * `workspaceId`'s key-group version ({@link KeyGroupVersion}), or null when none is known - an older
   * server, a refused item, a failed request, a handle already released. Every community of the
   * load is asked in one request (per {@link COMMUNITY_BOOT_READS_MAX}) the moment the load starts,
   * beside the salon listings, so no pass waits a round trip for it - and a version read that early
   * is still read before any roster pass of the load reads, which is all the record needs. Never
   * throws.
   */
  keyGroupVersion(workspaceId: string): Promise<KeyGroupVersion | null>;
  /**
   * The key-group version of the PRIVATE salon `channelId`, carried in the same answer as its
   * community's (`salons`, since the 1.8.0-alpha.1 reading); null when none is known - a server
   * that predates the field, a salon it did not name (one this user does not read, one with no key
   * group, one whose read failed), anything {@link keyGroupVersion} answers null for. Never throws.
   */
  salonKeyGroupVersion(channelId: string): Promise<KeyGroupVersion | null>;
  /**
   * What the bulk key-group read of THIS load carried for `workspaceId`, handed out once, or null
   * (read live). The walk passes it into its own roster pass and nowhere else: the entry lives in
   * this handle, never in a service-wide slot a removal or a departure pass could reach.
   * See {@link ChannelService.startCommunityBootReads}.
   */
  takeKeyGroupRead(workspaceId: string, groupId: string): Promise<PrefetchedKeyGroupRead | null>;
  /** Forgets what THIS load held and no read took. Touches nothing else. */
  release(): void;
}

/** One community's part of `GET /api/channels/workspaces/key-group-reads`, as the server sends it. */
interface KeyGroupReadDto {
  workspaceId: string;
  groupRef: { groupId: string; activeEpoch: number; baseEpoch: number | null } | null;
  members: ChannelMemberDto[] | null;
  revokedLeaves: { revoked?: unknown; held?: unknown } | null;
  revokedLeavesTooLarge?: boolean;
  refusal: BootReadRefusalDto | null;
}

/**
 * What the bulk key-group read carried for ONE community, taken once by the roster pass that runs
 * first on that community ({@link CommunityBootReads.takeKeyGroupRead}).
 */
export interface PrefetchedKeyGroupRead {
  /** The community's roster, as `listWorkspaceMembers` would have answered. */
  members: ChannelMemberDto[];
  /** The `GET .../revoked-leaves` answer of the group; null when it was not listed (asked live). */
  revokedLeaves: { revoked?: unknown; held?: unknown } | null;
}

/** The load's bulk key-group read: which communities it covers, and its one request once asked. */
interface KeyGroupReadPlan {
  ids: string[];
  log: (message: string) => void;
  /** Set by the first pass that wants an entry; every later pass awaits the same promise. */
  started: Promise<void> | null;
  entries: Map<string, KeyGroupReadDto>;
}

/**
 * One community's key-group version (`GET /api/channels/workspaces/key-group-versions`): a digest of
 * the key-group reference and the roster a roster pass reads, and the three numbers the skip compares
 * with this device's own tree (`utils/graine/keyGroupConvergence.ts`).
 */
export interface KeyGroupVersion {
  version: string;
  groupId: string;
  activeEpoch: number;
  baseEpoch: number | null;
}

/** One item of the key-group versions answer, as the server sends it (refused: version null). */
interface KeyGroupVersionDto {
  workspaceId: string;
  version: string | null;
  groupId: string | null;
  activeEpoch: number | null;
  baseEpoch: number | null;
  /** The community's private salons this user reads, each with its own version. Absent on a server older than the field. */
  salons?: SalonKeyGroupVersionDto[];
}

/** One private salon's key-group version, inside its community's item. */
interface SalonKeyGroupVersionDto {
  channelId: string;
  version: string | null;
  groupId: string | null;
  activeEpoch: number | null;
  baseEpoch: number | null;
}

/** The key-group versions one load read: communities by workspace id, private salons by channel id. */
export interface KeyGroupVersions {
  communities: Map<string, KeyGroupVersion>;
  salons: Map<string, KeyGroupVersion>;
}

/** `item` as a {@link KeyGroupVersion}, or null when the server did not answer one (a refusal). */
function keyGroupVersionOfDto(item: {
  version: string | null;
  groupId: string | null;
  activeEpoch: number | null;
  baseEpoch: number | null;
}): KeyGroupVersion | null {
  if (
    typeof item.version !== 'string' ||
    typeof item.groupId !== 'string' ||
    typeof item.activeEpoch !== 'number'
  ) {
    return null;
  }
  return {
    version: item.version,
    groupId: item.groupId,
    activeEpoch: item.activeEpoch,
    baseEpoch: typeof item.baseEpoch === 'number' ? item.baseEpoch : null,
  };
}

export class ChannelService {
  private baseUrl: string;

  constructor() {
    // In browser, API routes are proxied by Vite/nginx.
    const env = typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_SOCIAL_URL;
    if (env) {
      this.baseUrl = env;
    } else {
      this.baseUrl = ''; // Use relative path by default to hit the gateway
    }
  }

  // Normalize channel IDs coming from the UI (`channel_<id>`) to the raw
  // backend channel id. Centralizing this avoids repeating `.replace` across
  // callers and makes the client tolerant to UI conversation keys.
  private normalizeChannelId(id: string): string {
    if (id === undefined || id === null) return '';
    return String(id).replace(/^channel_/, '');
  }

  private fetchWithAuth(url: string, init: RequestInit = {}): Promise<Response> {
    return apiFetch(url, init as any);
  }

  private async handleError(res: Response) {
    if (!res.ok) {
      const text = await res.text();
      if (text.trim().startsWith('<!DOCTYPE') || text.trim().startsWith('<html')) {
        // An HTML body is nginx answering, not the service: there is no `code` to read.
        throw new ChannelApiError(
          res.status,
          null,
          `API Error ${res.status}: nginx answered HTML, so the service itself is unreachable`
        );
      }
      throw new ChannelApiError(res.status, readErrorCode(text), text || `API Error ${res.status}`);
    }
  }

  async healthCheck() {
    const res = await fetch(`${this.baseUrl}/api/channels/health`);
    return res.json();
  }

  async createWorkspace(dto: CreateWorkspaceDto) {
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/workspaces`, {
      method: 'POST',
      body: JSON.stringify(dto),
    });
    await this.handleError(res);
    return res.json() as Promise<WorkspaceDto>;
  }

  /**
   * Full detail for one community, by its ID (sealed names, slice E2d: the slug is plaintext the
   * server stops serving at E3, an id the device already holds is not). Note the shape is NOT a
   * bare {@link WorkspaceDto}: the endpoint nests the workspace alongside its channels, members
   * and roles. The slug route stays on the server for clients that predate this one.
   */
  async getWorkspaceDetailById(workspaceId: string): Promise<WorkspaceDetailDto> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/detail`
    );
    await this.handleError(res);
    return res.json() as Promise<WorkspaceDetailDto>;
  }

  /**
   * The base URL of one scope's distribution-group routes.
   *
   * TWO ROUTES, ONE SPELLING. A community's group hangs off the community and a private salon's off
   * the salon, and the two are authorized by different facts - community membership on one side,
   * `canAccessChannel` on the other. Built here so a caller cannot pick the wrong one by
   * concatenating a path, which is the mistake that would hand a salon's caller the community's
   * group and undo the whole point of the salon scope.
   */
  private distributionGroupUrl(scope: DistributionScope): string {
    return scope.kind === 'workspace'
      ? `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(scope.workspaceId)}/distribution-group`
      : `${this.baseUrl}/api/channels/${encodeURIComponent(scope.channelId)}/distribution-group`;
  }

  /**
   * Where each named Graine session becomes readable for ONE member of the channel's community.
   *
   * Asked by the device about to HAND A SEED OVER, under a community that closes its past, and
   * answered from two columns only the server holds: that member's arrival row and the message
   * dates. A session absent from the answer has nothing that member may read and must be withheld
   * whole - which is why absence, not a zero, is what carries it.
   *
   * The reason this is a server call rather than a comparison: a Graine session can SPAN an
   * arrival, so neither withholding it nor handing it over is right, and only the message rows say
   * where the line falls. See `docs/wiki/protocols/channel-encryption.md`.
   *
   * @param channelId Channel the sessions belong to.
   * @param forUserId Whose arrival draws the floor.
   * @param sessionIds Sessions the repair request named.
   * @returns `sessionId -> lowest readable index`, omitting sessions with nothing readable.
   */
  async graineHistoryFloor(
    channelId: string,
    forUserId: string,
    sessionIds: string[]
  ): Promise<Record<string, number>> {
    const query = new URLSearchParams({ forUser: forUserId, sessions: sessionIds.join(',') });
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/${encodeURIComponent(channelId)}/graine/history-floor?${query}`
    );
    await this.handleError(res);
    return res.json() as Promise<Record<string, number>>;
  }

  /**
   * A scope's Graine key-distribution group, and the latest GroupInfo published on it.
   *
   * Served by social-service rather than chat-delivery, and that is not an arbitrary placement: the
   * GroupInfo IS the capability to enter this group and read every seed on it, so the answer is
   * authorized by membership of the scope - a fact only social-service holds. See
   * `docs/wiki/protocols/channel-encryption.md`.
   *
   * `groupInfo: null` means the MLS group has not been initialised yet. The caller seeing it is the
   * first member in and is the one that creates it - a state to act on, never an error. A scope
   * with no group at all is a `ChannelApiError` carrying `WORKSPACE_HAS_NO_DISTRIBUTION_GROUP` or
   * `CHANNEL_HAS_NO_DISTRIBUTION_GROUP`, because those need a different response again.
   *
   * `deviceId` asks for that device's own seat in the same answer (`seat`), read after the base -
   * what an external join on a key group judges its door by (channel-encryption section 20).
   */
  async getDistributionGroup(
    scope: DistributionScope,
    deviceId?: string
  ): Promise<DistributionGroupDto> {
    const query = deviceId ? `?${new URLSearchParams({ deviceId })}` : '';
    const res = await this.fetchWithAuth(`${this.distributionGroupUrl(scope)}${query}`);
    await this.handleError(res);
    // A 2xx that is not the API's JSON is no answer (`NotFromApiError`, a transport failure).
    const dto = (await readApiJson(res, 'GET distribution group')) as DistributionGroupDto;
    // Defaulted to the base, not to 0: a server build that predates the field must read as "nothing
    // known to be stale", where 0 would declare every published base ahead of its group.
    return {
      ...dto,
      activeEpoch: typeof dto.activeEpoch === 'number' ? dto.activeEpoch : (dto.baseEpoch ?? 0),
    };
  }

  /**
   * Publishes a GroupInfo this device just committed on a scope's distribution group.
   *
   * Monotonic server-side: `{ stored: false }` means a newer base epoch is already published and
   * this one was declined, which is the mechanism working, not a failure. `refused` names the one
   * cause the server types: a base ahead of the group ({@link readBaseStoreAnswer}).
   *
   * `deviceId` is not bookkeeping: publishing is how the device that CREATED the MLS group gets
   * into the group's delivery roster. Nothing else ever would - the roster is written by the commit
   * fan-out and a creator sends no commit - so without it the creator receives nothing on its own
   * distribution group. See the transport contract in `IMlsService.ts`.
   */
  async publishDistributionGroupInfo(
    scope: DistributionScope,
    groupInfoBase64: string,
    baseEpoch: number,
    deviceId: string
  ): Promise<BaseStoreAnswer> {
    const res = await this.fetchWithAuth(`${this.distributionGroupUrl(scope)}/group-info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupInfo: groupInfoBase64, baseEpoch, deviceId }),
    });
    await this.handleError(res);
    // A portal's 2xx published nothing: `NotFromApiError`, never a `{ stored }` verdict.
    return readBaseStoreAnswer(await readApiJson(res, 'POST distribution group-info'));
  }

  /**
   * Puts the calling administrator into a private salon they can see but cannot read.
   *
   * The capability an admin has instead of a bypass: `workspace.manage` shows them the salon
   * EXISTS, and this is how they enter it - visibly, in its member list, and with no system message
   * in the transcript. Until they call it, no route hands them the salon's GroupInfo, which is what
   * keeps the salon's MLS roster finite.
   */
  async joinPrivateChannelAsAdmin(
    channelId: string
  ): Promise<{ success: boolean; alreadyMember: boolean }> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/join-as-admin`, {
      method: 'POST',
    });
    await this.handleError(res);
    return res.json() as Promise<{ success: boolean; alreadyMember: boolean }>;
  }

  async listUserWorkspaces() {
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/workspaces/user/me`);
    await this.handleError(res);
    return res.json() as Promise<WorkspaceDto[]>;
  }

  /** Persists the caller's personal top-to-bottom order for their communities. */
  async reorderWorkspaces(orderedIds: string[]): Promise<void> {
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/workspaces/reorder`, {
      method: 'PATCH',
      body: JSON.stringify({ orderedIds }),
    });
    await this.handleError(res);
  }

  /**
   * Persists the order of a community's salons for EVERY member (needs the channel-management
   * permission). `orderedIds` is the caller's visible list in its new order.
   */
  async reorderChannels(workspaceId: string, orderedIds: string[]): Promise<void> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${workspaceId}/channels/reorder`,
      {
        method: 'PATCH',
        body: JSON.stringify({ orderedIds: orderedIds.map((id) => this.normalizeChannelId(id)) }),
      }
    );
    await this.handleError(res);
  }

  /**
   * Returns the community's one live invite link, minting it if there is none.
   *
   * `rotate` is the only way to get a new token: it revokes the live one and mints its
   * replacement. Without it the existing link comes back unchanged, so opening the panel can never
   * silently invalidate a link somebody has already shared.
   */
  async createWorkspaceInvite(
    workspaceId: string,
    opts?: { expiresAt?: string | null; maxUses?: number | null; rotate?: boolean }
  ): Promise<WorkspaceInviteDto> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/invites`,
      { method: 'POST', body: JSON.stringify(opts ?? {}) }
    );
    await this.handleError(res);
    return res.json() as Promise<WorkspaceInviteDto>;
  }

  /** Previews an invite link (community name/image) before joining. */
  async getInvitePreview(token: string): Promise<{
    valid: boolean;
    workspaceName: string | null;
    workspaceSlug: string | null;
    imageMediaId: string | null;
  }> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/invites/${encodeURIComponent(token)}`
    );
    await this.handleError(res);
    return res.json();
  }

  /**
   * Joins the calling user into the community behind an invite link. `admissionVoucher` is the
   * proof built from the link's fragment (channel-encryption section 25), when it carried one.
   */
  async acceptInvite(
    token: string,
    admissionVoucher?: string
  ): Promise<{ workspaceSlug: string; workspaceId?: string; alreadyMember: boolean }> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/invites/${encodeURIComponent(token)}/accept`,
      { method: 'POST', body: JSON.stringify(admissionVoucher ? { admissionVoucher } : {}) }
    );
    await this.handleError(res);
    return res.json() as Promise<{
      workspaceSlug: string;
      workspaceId?: string;
      alreadyMember: boolean;
    }>;
  }

  async createChannel(dto: CreateChannelDto): Promise<CreateChannelResultDto> {
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/`, {
      method: 'POST',
      body: JSON.stringify(dto),
    });
    await this.handleError(res);
    return res.json() as Promise<CreateChannelResultDto>;
  }

  /**
   * Asks the salon listing of every community a load walks in ONE request per
   * {@link COMMUNITY_BOOT_READS_MAX} communities, and returns the handle that load reads its
   * listings through ({@link CommunityBootReads}). Replaces one request per community (9 of the 27
   * for nine communities).
   *
   * ONLY THE SALON LISTING: database reads on the server, so the salon rows never wait on
   * chat-delivery. The key-group reference and the roster stay per community, read where they always
   * were - the reference carries a roster of this user's devices that decides whether the device
   * forgets its tree, and read before MLS is ready it can be stale against an owed Welcome.
   *
   * STARTS THE REQUESTS AND RETURNS AT ONCE: the batched listings and the key-group versions
   * ({@link readKeyGroupVersions}) leave together; the handle's `listChannels` and `keyGroupVersion`
   * wait for their own answer, so the caller's other chains (the key-group join among them) start
   * without waiting a round trip for either.
   *
   * NEVER THROWS, and the pending batch never rejects. A batch that fails (an older server answers
   * 404, the link drops) leaves the handle empty, every listing then reads its own route as it
   * always did, and `log` says so at warn - a batch that never works is the visible end of a server
   * this client outran.
   *
   * @param log The load's own log (`ctx.log`), so the line reaches a phone's in-app log.
   */
  startCommunityBootReads(
    workspaceIds: readonly string[],
    log: (message: string) => void
  ): CommunityBootReads {
    const held = new Map<string, CommunityBootReadDto>();
    const ids = [...new Set(workspaceIds)];
    // THE BULK KEY-GROUP READ IS PLANNED, NOT STARTED: only a roster pass that actually runs asks it
    // (a converged community skips its pass on an unchanged version and needs none), and then ONE
    // request covers every community of the load. The plan belongs to this handle alone.
    const plan: KeyGroupReadPlan | null =
      ids.length >= 1 ? { ids, log, started: null, entries: new Map() } : null;
    let released = false;
    // READ THROUGH A CALL, not the variable: `released` flips while a handle awaits `versions`, and a
    // direct read after the early return above it is narrowed to `false` by the compiler.
    const isReleased = () => released;
    const chunks: string[][] = [];
    // One community: the batch would replace nothing.
    if (ids.length >= 2) {
      for (let i = 0; i < ids.length; i += COMMUNITY_BOOT_READS_MAX) {
        chunks.push(ids.slice(i, i + COMMUNITY_BOOT_READS_MAX));
      }
      Log.d('BOOT_READS', `asking ${ids.length} communities in ${chunks.length} request(s)`);
    }
    const pending = Promise.all(
      chunks.map(async (chunk) => {
        try {
          const res = await this.fetchWithAuth(
            `${this.baseUrl}/api/channels/workspaces/boot-reads?ids=${chunk.map(encodeURIComponent).join(',')}`
          );
          await this.handleError(res);
          const body = (await readApiJson(res, 'GET boot reads')) as {
            items?: CommunityBootReadDto[];
          };
          // A load that has ended holds nothing more.
          if (released) return;
          for (const item of body.items ?? []) held.set(item.workspaceId, item);
        } catch (e) {
          log(
            `[BOOT_READS] warn: batched listing of ${chunk.length} communities failed - each community is read on its own route: ${String(e)}`
          );
        }
      })
    );
    // ASKED NOW, BESIDE THE LISTINGS (review of #3960): asked on the first pass's demand, it put a
    // round trip in front of every key-group pass of a cold start. Read this early it is still read
    // before any pass of the load reads, which is what the record needs (`keyGroupConvergence.ts`).
    // Never rejects. Asked for one community too: one request against that community's two.
    const versions: Promise<KeyGroupVersions> =
      ids.length > 0
        ? this.readKeyGroupVersions(ids, log)
        : Promise.resolve({ communities: new Map(), salons: new Map() });
    return {
      keyGroupVersion: async (workspaceId) => {
        // A released handle answers nothing more: its load has ended, and no request starts here.
        if (released) return null;
        const known = await versions;
        return isReleased() ? null : (known.communities.get(workspaceId) ?? null);
      },
      salonKeyGroupVersion: async (channelId) => {
        if (released) return null;
        const known = await versions;
        return isReleased() ? null : (known.salons.get(channelId) ?? null);
      },
      listChannels: async (workspaceId) => {
        await pending;
        const item = held.get(workspaceId);
        // Handed out once: a second read of the same community is a new question for the route.
        held.delete(workspaceId);
        if (item?.channelsRefusal) {
          const refusal = item.channelsRefusal;
          throw new ChannelApiError(refusal.status, refusal.code, refusal.message);
        }
        if (item?.channels) return item.channels;
        return this.listChannels(workspaceId);
      },
      release: () => {
        released = true;
        for (const id of ids) held.delete(id);
        // The plan belongs to this handle alone: nothing else holds it, so nothing else to clear.
        plan?.entries.clear();
      },
      takeKeyGroupRead: async (workspaceId, groupId) => {
        if (!plan || released) return null;
        return this.takePlannedKeyGroupRead(plan, isReleased, workspaceId, groupId);
      },
    };
  }

  /** Set once an older server answered the bulk route 404: no later load asks it this session. */
  private keyGroupReadsUnsupported = false;

  /**
   * What `plan` (one load's bulk key-group read) carried for `workspaceId`, handed out ONCE, or null
   * when the pass must read live (weak-network audit C5, lead decision 2026-12-29).
   *
   * Reached only through the load's {@link CommunityBootReads} handle, which the walk hands to its
   * own roster pass: there is no service-wide slot, so a removal or departure pass can never take a
   * stale entry. The first call sends ONE request for every community of the load
   * (`GET /api/channels/workspaces/key-group-reads`, per {@link COMMUNITY_BOOT_READS_MAX}); every
   * walk pass shares it. It is asked here, by the pass, and not when the load starts, so a resume
   * whose communities all skip their pass sends none. Null for: a community outside the plan, a
   * released load, a request that failed (an older server's 404 included, said once at warn and
   * remembered for the session - the pass then reads its own routes as it always did), a refused
   * item, and a key group whose id is not the one this device holds (`groupId`).
   *
   * NEVER THROWS. THE CALLER DECIDES NOTHING DESTRUCTIVE FROM THE ANSWER: it was read before the
   * pass's own tree read, so it can only be older than a live read. See `rosterReconcile.ts`.
   */
  private async takePlannedKeyGroupRead(
    plan: KeyGroupReadPlan,
    isReleased: () => boolean,
    workspaceId: string,
    groupId: string
  ): Promise<PrefetchedKeyGroupRead | null> {
    if (!plan.ids.includes(workspaceId)) return null;
    if (this.keyGroupReadsUnsupported) {
      Log.d('KEY_GROUP_READS', `${workspaceId}: the server has no bulk route - read live`);
      return null;
    }
    plan.started ??= this.readKeyGroupReads(plan);
    await plan.started;
    if (isReleased()) return null;
    const item = plan.entries.get(workspaceId);
    // Handed out once: a second pass on the community is a new question for the routes.
    plan.entries.delete(workspaceId);
    if (!item || item.refusal || !item.members || !item.groupRef) return null;
    if (item.groupRef.groupId !== groupId) {
      plan.log(
        `[KEY_GROUP_READS] ${workspaceId}: the bulk read names key group ${item.groupRef.groupId.slice(0, 8)}, this device holds ${groupId.slice(0, 8)} - read live`
      );
      return null;
    }
    return {
      members: item.members,
      revokedLeaves: item.revokedLeavesTooLarge ? null : item.revokedLeaves,
    };
  }

  /**
   * The one request(s) of a plan: every community of the load, {@link COMMUNITY_BOOT_READS_MAX} per
   * request. NEVER THROWS: a failed request leaves its communities out and each pass reads its own
   * routes, said once per request at warn - a route that never answers is the visible end of a
   * server this client outran (LEGACY: docs/wiki/legacy-compatibility.md, the bulk key-group read).
   */
  private async readKeyGroupReads(plan: KeyGroupReadPlan): Promise<void> {
    Log.d('KEY_GROUP_READS', `asking ${plan.ids.length} communities`);
    for (let i = 0; i < plan.ids.length; i += COMMUNITY_BOOT_READS_MAX) {
      const chunk = plan.ids.slice(i, i + COMMUNITY_BOOT_READS_MAX);
      try {
        const res = await this.fetchWithAuth(
          `${this.baseUrl}/api/channels/workspaces/key-group-reads?ids=${chunk.map(encodeURIComponent).join(',')}`
        );
        await this.handleError(res);
        const body = (await readApiJson(res, 'GET key-group reads')) as {
          items?: KeyGroupReadDto[];
        };
        for (const item of body.items ?? []) plan.entries.set(item.workspaceId, item);
      } catch (e) {
        // A 404 is an older server answering: remembered, so it costs one round trip a session and
        // not one per load. Any other failure (a dropped link) is asked again by the next load.
        if (e instanceof ChannelApiError && e.status === 404) this.keyGroupReadsUnsupported = true;
        plan.log(
          `[KEY_GROUP_READS] warn: the key-group reads of ${chunk.length} communities could not be read - each pass reads its own routes${this.keyGroupReadsUnsupported ? ' (the server has no such route; not asked again this session)' : ''}: ${String(e)}`
        );
        if (this.keyGroupReadsUnsupported) return;
      }
    }
  }

  /**
   * The key-group versions of `workspaceIds`, one request per {@link COMMUNITY_BOOT_READS_MAX}.
   *
   * NEVER THROWS: a request that fails - an older server answering 404, a dropped link - leaves its
   * communities out of the map, and each of them then runs its full roster pass, which is what every
   * pass did before the route existed. Said once per failed request through `log`, at warn: a route
   * that never answers is the visible end of a server this client outran. A refused item (a
   * community just left, one with no key group) is left out too; its full pass meets the refusal on
   * its own route and handles it there.
   *
   * THE PRIVATE SALONS RIDE IN THE SAME ANSWER (`salons` on each community's item): the salon
   * passes of a resume were the reads left after the community skip (1.8.0-alpha.1 reading, Mi 9T).
   * A salon the answer does not name runs its full pass.
   */
  async readKeyGroupVersions(
    workspaceIds: readonly string[],
    log: (message: string) => void
  ): Promise<KeyGroupVersions> {
    const ids = [...new Set(workspaceIds)];
    const known = new Map<string, KeyGroupVersion>();
    const salons = new Map<string, KeyGroupVersion>();
    for (let i = 0; i < ids.length; i += COMMUNITY_BOOT_READS_MAX) {
      const chunk = ids.slice(i, i + COMMUNITY_BOOT_READS_MAX);
      try {
        const res = await this.fetchWithAuth(
          `${this.baseUrl}/api/channels/workspaces/key-group-versions?ids=${chunk.map(encodeURIComponent).join(',')}`
        );
        await this.handleError(res);
        const body = (await readApiJson(res, 'GET key-group versions')) as {
          items?: KeyGroupVersionDto[];
        };
        for (const item of body.items ?? []) {
          const version = keyGroupVersionOfDto(item);
          if (version) known.set(item.workspaceId, version);
          // A server older than `salons` names none: every salon then runs its full pass.
          for (const salon of item.salons ?? []) {
            const salonVersion = keyGroupVersionOfDto(salon);
            if (salonVersion) salons.set(salon.channelId, salonVersion);
          }
        }
      } catch (e) {
        log(
          `[KEY_GROUP_VERSIONS] warn: the versions of ${chunk.length} communities could not be read - each runs its full roster pass: ${String(e)}`
        );
      }
    }
    Log.d(
      'KEY_GROUP_VERSIONS',
      `${known.size}/${ids.length} community version(s) known, ${salons.size} private salon version(s)`
    );
    return { communities: known, salons };
  }

  async listChannels(workspaceId: string) {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspace/${workspaceId}/user/me`
    );
    await this.handleError(res);
    return res.json() as Promise<ChannelDto[]>;
  }

  /**
   * Leaves a PRIVATE channel. A public channel is readable by every member of the community and
   * holds no per-member access, so the server refuses it with a 400 - leaving is `leaveWorkspace`
   * there, and the settings panel only offers this on a private channel.
   */
  async leaveChannel(channelId: string) {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/members/leave`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    await this.handleError(res);
    return res.json();
  }

  async leaveWorkspace(workspaceId: string) {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${workspaceId}/leave`,
      { method: 'POST' }
    );
    await this.handleError(res);
    return res.json();
  }

  /**
   * Deletes a whole community for every member, irreversibly (admin-only, MANAGE_WORKSPACE).
   * The server broadcasts `workspace.deleted`, so other connected members clean up
   * without polling.
   *
   * `confirmationName` must be the community's name, and the server refuses the call when it does
   * not match. Passing it is not optional politeness: the check exists precisely so that a client
   * which does not send it cannot destroy anything.
   */
  async deleteWorkspace(workspaceId: string, confirmationName: string) {
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/workspaces/${workspaceId}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirmationName }),
    });
    await this.handleError(res);
    return res.json();
  }

  /**
   * @param actorDeviceId this device, when it will commit the key-group Remove itself
   *   (`committingDeviceId`); the receivers then leave it to this device instead of electing one.
   */
  async kickFromWorkspace(workspaceId: string, targetUserId: string, actorDeviceId?: string) {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(targetUserId)}${actorDeviceQuery(actorDeviceId)}`,
      { method: 'DELETE' }
    );
    await this.handleError(res);
    return res.json();
  }

  /**
   * Releases the key-group Remove of `userId` this device claimed in `scope` and knows it did not
   * commit (`commitRemoval.ts`): the scope's remaining members elect a committer on the event the
   * server publishes. Throws on any answer but a 2xx - the caller logs it.
   */
  async releaseRemoval(
    scope: DistributionScope,
    userId: string,
    releasingDeviceId: string
  ): Promise<void> {
    const path =
      scope.kind === 'workspace'
        ? `workspaces/${encodeURIComponent(scope.workspaceId)}/members/${encodeURIComponent(userId)}/removal-released`
        : `${this.normalizeChannelId(scope.channelId)}/members/${encodeURIComponent(userId)}/removal-released`;
    // The releasing device: receivers re-decide only where they deferred to THAT device's leaf.
    const query = `?actorDevice=${encodeURIComponent(releasingDeviceId)}`;
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${path}${query}`, {
      method: 'POST',
    });
    await this.handleError(res);
  }

  /**
   * Renames a community (its administrators; the slug stays). The answer carries the name, the slug
   * and the community's plaintext revision THIS write produced: the sealed record is written
   * against them (sealed-names, slice E1b).
   */
  async renameWorkspace(
    workspaceId: string,
    name: string
  ): Promise<{
    success: boolean;
    workspaceId: string;
    name: string;
    slug: string;
    plainRev: number;
  }> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/name`,
      { method: 'PATCH', body: JSON.stringify({ name }) }
    );
    await this.handleError(res);
    return res.json();
  }

  async renameChannel(
    channelId: string,
    newName: string
  ): Promise<{ success: boolean; channelId: string; name: string; plainRev: number }> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: newName }),
    });
    await this.handleError(res);
    return res.json();
  }

  /**
   * The sealed state records of a community with the writer switch and the plaintext revisions
   * (sealed-names, slice E1b). `writerEnabled` is the server's switch: a writer asks it first, so no
   * client learns that writing is off by being refused.
   */
  async getStateRecords(workspaceId: string): Promise<StateRecordsAnswer> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspace/${encodeURIComponent(workspaceId)}/state-records`
    );
    await this.handleError(res);
    return res.json() as Promise<StateRecordsAnswer>;
  }

  /** Records a sealed state record as `pending` (never served until confirmed). */
  async putStateRecord(workspaceId: string, body: StateRecordPutBody): Promise<void> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspace/${encodeURIComponent(workspaceId)}/state-records`,
      { method: 'PUT', body: JSON.stringify(body) }
    );
    await this.handleStateWriteError(res);
  }

  /** Promotes the writer's `pending` record to `current`, once its seed is distributed. */
  async confirmStateRecord(
    workspaceId: string,
    body: { kind: StateRecordKind; channelId?: string; sessionId: string }
  ): Promise<void> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspace/${encodeURIComponent(workspaceId)}/state-records/confirm`,
      { method: 'POST', body: JSON.stringify(body) }
    );
    await this.handleStateWriteError(res);
  }

  /** The sealed nickname records of a community with the writer switch (sealed nicknames, N2). */
  async getNicknameRecords(workspaceId: string, memberId?: string): Promise<NicknameRecordsAnswer> {
    // A `memberId` asks for that member's record only (the record-written signal names one).
    const query = memberId ? `?memberId=${encodeURIComponent(memberId)}` : '';
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/nickname-records${query}`
    );
    await this.handleError(res);
    return res.json() as Promise<NicknameRecordsAnswer>;
  }

  /** Records a sealed nickname record as `pending` (never served until confirmed). */
  async putNicknameRecord(workspaceId: string, body: NicknameRecordPutBody): Promise<void> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/nickname-records`,
      { method: 'PUT', body: JSON.stringify(body) }
    );
    await this.handleStateWriteError(res);
  }

  /** Promotes the writer's `pending` nickname record to `current`, once its seed is distributed. */
  async confirmNicknameRecord(
    workspaceId: string,
    body: { memberId: string; sessionId: string }
  ): Promise<void> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/nickname-records/confirm`,
      { method: 'POST', body: JSON.stringify(body) }
    );
    await this.handleStateWriteError(res);
  }

  /** `handleError` for a state write: a refusal carries the session id the server named, classified here. */
  private async handleStateWriteError(res: Response): Promise<void> {
    if (res.ok) return;
    const text = await res.text();
    let currentSessionId: string | null = null;
    let currentCounter: number | null = null;
    try {
      const parsed: unknown = JSON.parse(text);
      const named = (parsed as { currentSessionId?: unknown } | null)?.currentSessionId;
      if (typeof named === 'string') currentSessionId = named;
      const floor = (parsed as { currentCounter?: unknown } | null)?.currentCounter;
      if (
        typeof floor === 'number' &&
        Number.isSafeInteger(floor) &&
        floor >= 0 &&
        floor <= 0xffffffff
      )
        currentCounter = floor;
    } catch {
      // Not JSON (an edge page): no code and no session id, which is a valid answer.
      console.debug(`[STATE] refusal ${res.status} with a body that is not JSON`);
    }
    throw new StateRecordRefusal(
      res.status,
      readErrorCode(text),
      text || `API Error ${res.status}`,
      currentSessionId,
      currentCounter
    );
  }

  async deleteChannel(channelId: string) {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}`, {
      method: 'DELETE',
    });
    await this.handleError(res);
    return res.json();
  }

  /**
   * Deletes a channel message. The server allows the author unconditionally and anyone holding
   * `channel.moderate` for someone else's message, then broadcasts `channel.message.deleted`.
   */
  async deleteChannelMessage(channelId: string, messageId: string) {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/${cid}/messages/${messageId}`,
      { method: 'DELETE' }
    );
    await this.handleError(res);
    return res.json();
  }

  /**
   * Adds a user to the channel's community (and to a private salon's roster, for a new member).
   *
   * `alreadyMember` is the server saying the user was ALREADY in the community, so nothing was
   * granted - the fact the caller needs to decide whether it owes the newcomer an admission into the
   * key groups (channel-encryption section 20).
   */
  async inviteToChannel(
    channelId: string,
    dto: ChannelInviteDto
  ): Promise<{ success: boolean; userId: string; alreadyMember?: boolean }> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/members/invite`, {
      method: 'POST',
      body: JSON.stringify(dto),
    });
    await this.handleError(res);
    return res.json();
  }

  /** Takes one member off a private salon; answers the salon's access as the removal left it. */
  /** @param actorDeviceId as {@link kickFromWorkspace}'s. */
  async removeMemberFromChannel(
    channelId: string,
    userId: string,
    actorDeviceId?: string
  ): Promise<ChannelAccessState & { success: boolean }> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/${cid}/members/${encodeURIComponent(userId)}${actorDeviceQuery(actorDeviceId)}`,
      {
        method: 'DELETE',
      }
    );
    await this.handleError(res);
    return res.json();
  }

  async updateMemberRole(channelId: string, dto: ChannelUpdateRoleDto) {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/members/role`, {
      method: 'POST',
      body: JSON.stringify(dto),
    });
    await this.handleError(res);
    return res.json();
  }

  /**
   * POSTs one sealed salon row. Since migration 090 the answer carries back the `clientMessageId` it
   * was posted under, and a repeat of that id is answered with the stored row (`channelCrypto.ts`
   * accuses an answer that does not echo it).
   */
  async sendMessage(
    channelId: string,
    dto: SendChannelMessageDto
  ): Promise<{ id?: string; createdAt?: unknown; clientMessageId?: string | null }> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/messages`, {
      method: 'POST',
      body: JSON.stringify(dto),
    });
    await this.handleError(res);
    return res.json();
  }

  /**
   * Broadcasts an ephemeral typing signal to channel members. Fire-and-forget:
   * typing is non-critical, so failures are swallowed rather than surfaced.
   */
  async sendTyping(channelId: string, isTyping: boolean): Promise<void> {
    try {
      const cid = this.normalizeChannelId(channelId);
      await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/typing`, {
        method: 'POST',
        body: JSON.stringify({ typing: isTyping }),
      });
      this.typingFailing = false;
    } catch (e) {
      // Non-critical, but never silent: ONE line per failing streak, not per keystroke - a dead
      // network would otherwise print on every throttled signal. The next success re-arms it.
      if (!this.typingFailing) {
        this.typingFailing = true;
        Log.i('TYPING', `channel typing signal not delivered (further failures not logged): ${e}`);
      }
    }
  }

  /** True while the typing POST is failing, so a streak logs once ({@link sendTyping}). */
  private typingFailing = false;

  /** Returns the caller's push notification level for a channel (`all` when never set). */
  async getNotificationLevel(channelId: string): Promise<ChannelNotificationLevel> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/notification-level`);
    await this.handleError(res);
    const body = (await res.json()) as { level: ChannelNotificationLevel };
    return body.level;
  }

  /** Sets the caller's push notification level for a channel (`all` | `mentions` | `none`). */
  async setNotificationLevel(
    channelId: string,
    level: ChannelNotificationLevel
  ): Promise<ChannelNotificationLevel> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/notification-level`, {
      method: 'PATCH',
      body: JSON.stringify({ level }),
    });
    await this.handleError(res);
    const body = (await res.json()) as { level: ChannelNotificationLevel };
    return body.level;
  }

  /** Pins or unpins a channel message (broadcasts a channel.pin event server-side). */
  async setMessagePinned(channelId: string, messageId: string, pinned: boolean): Promise<void> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/${cid}/messages/${encodeURIComponent(messageId)}/pin`,
      { method: 'POST', body: JSON.stringify({ pinned }) }
    );
    await this.handleError(res);
  }

  /** Records the caller's vote on a poll message (empty optionIds retracts). Returns the updated tally. */
  async votePoll(
    channelId: string,
    messageId: string,
    optionIds: string[]
  ): Promise<ChannelPollMeta> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/${cid}/messages/${encodeURIComponent(messageId)}/poll/vote`,
      { method: 'POST', body: JSON.stringify({ optionIds }) }
    );
    await this.handleError(res);
    return res.json() as Promise<ChannelPollMeta>;
  }

  /** Closes a poll now (author or moderator only). Returns the poll tally with its forced deadline. */
  async closePoll(channelId: string, messageId: string): Promise<ChannelPollMeta> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/${cid}/messages/${encodeURIComponent(messageId)}/poll/close`,
      { method: 'PATCH' }
    );
    await this.handleError(res);
    return res.json() as Promise<ChannelPollMeta>;
  }

  /** Returns the IDs of the pinned messages in a channel. */
  async listPinnedMessageIds(channelId: string): Promise<string[]> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/pins`);
    await this.handleError(res);
    return res.json() as Promise<string[]>;
  }

  /**
   * Signals that the caller has read this channel, so the server pushes a silent `channel_read`
   * to the caller's other devices to clear the channel's notification (cross-device read-state
   * sync). Best-effort and fire-and-forget: read state is not critical enough to surface errors.
   *
   * `readAt` is the instant (a salon row's server `createdAt`) of the newest message read: the
   * server carries it on the push so a phone whose banner for that message is still being built
   * refuses the post, and keeps a banner holding a NEWER line (a read of a middle message).
   */
  async markChannelRead(channelId: string, readAt?: number): Promise<void> {
    const cid = this.normalizeChannelId(channelId);
    try {
      await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/read`, {
        method: 'POST',
        ...(readAt && Number.isFinite(readAt)
          ? { body: JSON.stringify({ at: Math.trunc(readAt) }) }
          : {}),
      });
      Log.d(
        'CHANNEL_READ',
        `signalled ${cid.slice(0, 8)} to this account's other devices (readAt=${readAt ?? 'none'})`
      );
    } catch (e) {
      // Best-effort, and said out loud anyway - at a level that ACCUSES. The only symptom of a loss
      // here is a notification still sitting on a phone in somebody's pocket, and nothing else in
      // the system will ever report that.
      console.warn(
        `[CHANNEL_READ] could not signal ${cid.slice(0, 8)} - a stale notification may linger on ` +
          `another device: ${String(e)}`
      );
    }
  }

  /**
   * The salon's read receipt: raises how far the caller has read `channelId` to `at` (the newest
   * read message's timestamp, which for a salon message IS its server `createdAt`). The server
   * bounds it, stores it and tells the salon's readers with `channel.read`.
   *
   * Throws on a refusal - the caller owns the one line a lost receipt leaves - and
   * `ReadMarkTargetGoneError` when the server answered that the salon no longer exists.
   *
   * @returns the stored instant, or `null` when the server already held as much.
   */
  async advanceReadMark(channelId: string, at: number, serverAt?: number): Promise<number | null> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/read-mark`, {
      method: 'POST',
      body: JSON.stringify({ at, ...(serverAt ? { serverAt } : {}) }),
    });
    try {
      await this.handleError(res);
    } catch (e) {
      // Classified HERE, at the throw, from the status and the server's code: the owed queue drops
      // the mark on this answer and keeps it on every other one.
      if (e instanceof ChannelApiError && e.status === 404 && e.code === CHANNEL_NOT_FOUND) {
        throw new ReadMarkTargetGoneError(channelId);
      }
      throw e;
    }
    const body = (await res.json()) as { at: number | null };
    Log.d('CHANNEL_READ', `mark ${cid.slice(0, 8)} asked=${at} stored=${body.at}`);
    return body.at;
  }

  /**
   * "Marquer tout comme lu" on a community: ONE request that empties the caller's unread count of
   * every salon of `workspaceDbId` they may read, up to `upTo` (server clock, epoch ms). The server
   * moves a private mark, never the read receipt other members see. Throws on a refusal - the caller
   * owns the toast and the line.
   *
   * @returns the salons whose mark moved, `{ [channelId]: at }`.
   */
  async clearWorkspaceUnread(workspaceDbId: string, upTo: number): Promise<Record<string, number>> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceDbId)}/unread/clear`,
      { method: 'POST', body: JSON.stringify({ upTo }) }
    );
    await this.handleError(res);
    const body = (await res.json()) as { cleared?: Record<string, number> };
    const cleared = body.cleared ?? {};
    Log.d(
      'CHANNEL_CLEAR',
      `community ${workspaceDbId.slice(0, 8)} upTo=${upTo} moved=${Object.keys(cleared).length}`
    );
    return cleared;
  }

  /**
   * How many unread messages each of the caller's salons holds, counted by the server against the
   * caller's read marks - the durable answer a reload or an offline stretch cannot erase. Raw off the
   * wire; `parseSalonUnreadAnswer` decides whether it is a shape worth applying.
   */
  async listUnreadCounts(): Promise<unknown> {
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/unread-counts`);
    await this.handleError(res);
    return res.json();
  }

  /**
   * ONE salon's unread count, in the batch's answer shape restricted to that salon: what a live
   * frame naming the salon re-reads (`GET /api/channels/:id/unread-count`). Raw off the wire.
   */
  async getSalonUnreadCount(channelId: string): Promise<unknown> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/unread-count`);
    await this.handleError(res);
    return res.json();
  }

  /** Every current reader's read mark on `channelId`, `{ [userId]: epochMs }`, raw off the wire. */
  async listReadMarks(channelId: string): Promise<unknown> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/read-marks`);
    await this.handleError(res);
    return res.json();
  }

  /**
   * Fetches a single page of channel messages (newest-first). When `before` (ISO timestamp) is
   * set, only messages strictly older than it are returned - the keyset cursor used to page back
   * through history.
   */
  async listMessages(
    channelId: string,
    limit = 100,
    before?: string
  ): Promise<ChannelMessageRow[]> {
    const cid = this.normalizeChannelId(channelId);
    const params = new URLSearchParams({ limit: String(limit) });
    if (before) params.set('before', before);
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/${cid}/messages?${params.toString()}`
    );
    await this.handleError(res);
    return res.json();
  }

  /**
   * Pages back through a channel's entire history (newest-first), following the `createdAt` keyset
   * cursor until the server returns an empty page or `cap` messages have been collected. Used by
   * full-text channel search, which must look beyond the most recent page. The cap bounds memory
   * and request count on very large channels; `capped` signals the history was truncated.
   */
  async fetchAllChannelMessages(
    channelId: string,
    opts: { cap?: number; pageSize?: number } = {}
  ): Promise<{ rows: ChannelMessageRow[]; capped: boolean }> {
    const cap = opts.cap ?? 2000;
    const pageSize = Math.min(opts.pageSize ?? 200, 200);
    const rows: ChannelMessageRow[] = [];
    let before: string | undefined;

    while (rows.length < cap) {
      const page = await this.listMessages(channelId, pageSize, before);
      if (!Array.isArray(page) || page.length === 0) break;
      rows.push(...page);
      const oldest = page[page.length - 1]?.createdAt;
      // Server returns strictly-older messages, so passing the oldest createdAt never re-fetches
      // the same row; a short final page means history is exhausted.
      if (!oldest || page.length < pageSize) break;
      before = typeof oldest === 'string' ? oldest : new Date(oldest).toISOString();
    }

    return { rows: rows.slice(0, cap), capped: rows.length >= cap };
  }

  /**
   * Lists the channel's own members. Pass `scope: 'workspace'` for the whole community roster -
   * a private channel otherwise answers only the people who may actually read it. `presence: true`
   * adds each member's `online` flag.
   */
  async listMembers(
    channelId: string,
    scope: 'channel' | 'workspace' = 'channel',
    { presence = false }: { presence?: boolean } = {}
  ): Promise<ChannelMemberDto[]> {
    const cid = this.normalizeChannelId(channelId);
    const params = new URLSearchParams();
    if (scope === 'workspace') params.set('scope', 'workspace');
    if (presence) params.set('presence', '1');
    const query = params.size > 0 ? `?${params}` : '';
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/members${query}`);
    await this.handleError(res);
    return res.json();
  }

  /**
   * The whole community roster, for a caller that holds no channel id.
   *
   * Used by the Graine layer at join time, when no salon has been opened yet and the device still
   * has to name the one member it will ask for history.
   */
  async listWorkspaceMembers(
    workspaceId: string,
    { presence = false }: { presence?: boolean } = {}
  ): Promise<ChannelMemberDto[]> {
    const query = presence ? '?presence=1' : '';
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/members${query}`
    );
    await this.handleError(res);
    return res.json();
  }

  /**
   * Every nickname state of a community, set and cleared alike ("Modifier les pseudos"): the server's
   * whole register, read into the client's by `loadCommunityNicknames` (which drops who it omits).
   */
  async listCommunityNicknames(workspaceId: string): Promise<CommunityNicknameDto[]> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/nicknames`
    );
    await this.handleError(res);
    return res.json();
  }

  /** The pending nickname reports of a community, for its moderators (a 403 for anyone else). */
  async listReportedNicknames(workspaceId: string): Promise<ReportedNicknameDto[]> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/nickname-reports`
    );
    await this.handleError(res);
    return res.json();
  }

  /**
   * One page of a community's own moderation journal, newest first, for its CURRENT moderators (a 403
   * `JOURNAL_REQUIRES_MODERATION` for anyone else, a former moderator included). Ids and kinds only.
   */
  async listCommunityJournal(workspaceId: string, offset = 0): Promise<CommunityJournalRowDto[]> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/moderation-journal?limit=${COMMUNITY_JOURNAL_PAGE}&offset=${offset}`
    );
    await this.handleError(res);
    return res.json();
  }

  /** A community moderator dismisses one pending nickname report of that community. */
  async dismissReportedNickname(workspaceId: string, reportId: string): Promise<void> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/nickname-reports/${encodeURIComponent(reportId)}/dismiss`,
      { method: 'POST' }
    );
    await this.handleError(res);
  }

  /**
   * Sets (or, with `null`, clears) `userId`'s nickname in a community. The server re-checks the
   * moderation grant and answers typed refusals (`NICKNAME_REQUIRES_MODERATION`, `NICKNAME_ACTOR_MUTED`, `USER_BLOCKED`,
   * `nickname_too_long`, `NICKNAME_TARGET_NOT_MEMBER`), read through `refusalCode`.
   */
  async setCommunityNickname(
    workspaceId: string,
    userId: string,
    nickname: string | null
  ): Promise<CommunityNicknameDto> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/nicknames/${encodeURIComponent(userId)}`,
      { method: 'PUT', body: JSON.stringify({ nickname }) }
    );
    await this.handleError(res);
    return res.json();
  }

  async getChannelAccess(channelId: string): Promise<ChannelAccessState> {
    const cid = this.normalizeChannelId(channelId);
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/access`);
    await this.handleError(res);
    return res.json();
  }

  /**
   * Rewrites a salon's access AT `baseAccessRevision`, the revision the caller's list was read at.
   * A salon that moved since answers `409 CHANNEL_ACCESS_CHANGED` and nothing is saved: the list
   * sent would otherwise drop whoever was granted after it was read.
   */
  async updateChannelAccess(
    channelId: string,
    baseAccessRevision: number,
    isPrivate: boolean,
    allowedUserIds: string[],
    writePolicy?: ChannelWritePolicy
  ): Promise<ChannelAccessState & { ok: boolean }> {
    const cid = this.normalizeChannelId(channelId);
    const body: Record<string, unknown> = { isPrivate, allowedUserIds, baseAccessRevision };
    if (writePolicy) {
      body.writePolicy = writePolicy;
    }
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/${cid}/access`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    await this.handleError(res);
    return res.json();
  }

  /** Sets a workspace member's role (workspace-level; requires MANAGE_WORKSPACE or MANAGE_ROLES). */
  async updateWorkspaceMemberRole(
    workspaceId: string,
    userId: string,
    roleName: string
  ): Promise<{ success: boolean }> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}/role`,
      {
        method: 'PATCH',
        body: JSON.stringify({ roleName }),
      }
    );
    await this.handleError(res);
    return res.json();
  }

  /**
   * Grants or revokes ONE permission on a role, and returns the role's whole list as the server
   * holds it AFTERWARDS.
   *
   * SENT AS THE DELTA IT IS. The whole-list PUT it replaced sent the list this browser computed, so two
   * administrators toggling two different cells of one role at the same moment lose one of the two
   * edits - measured on production by COMM-20 on 2026-08-20. The answer is authoritative and must be
   * applied as such: it already carries anything somebody else changed in the meantime.
   */
  async setRolePermission(
    roleId: string,
    key: string,
    granted: boolean
  ): Promise<{
    roleId: string;
    roleName: string;
    permissions: string[];
  }> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/roles/${encodeURIComponent(roleId)}/permissions`,
      {
        method: 'PATCH',
        body: JSON.stringify({ key, granted }),
      }
    );
    await this.handleError(res);
    return res.json();
  }

  /**
   * Gives a role the community's own display name, or resets it (`label` null). Administrators
   * only: anybody else is refused 403 `ROLE_RENAME_REQUIRES_ADMIN`. A LABEL - the role's identity and
   * permissions are untouched. The answer is an acknowledgement; every member (this device
   * included) learns the name from the server's `workspace.role.permissions` announcement.
   */
  async setRoleLabel(
    roleId: string,
    label: string | null
  ): Promise<{
    roleId: string;
    roleName: string;
    label: string | null;
    /** The roles' plaintext revision THIS write produced, and the labels it produced (sealed as is). */
    plainRevRoles: number;
    labels: Record<string, string>;
  }> {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/roles/${encodeURIComponent(roleId)}/label`,
      {
        method: 'PATCH',
        body: JSON.stringify({ label }),
      }
    );
    await this.handleError(res);
    return res.json();
  }

  async updateWorkspaceImage(workspaceId: string, mediaId: string) {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/image`,
      {
        method: 'PATCH',
        body: JSON.stringify({ mediaId }),
      }
    );
    await this.handleError(res);
    return res.json() as Promise<{ success: boolean; workspaceId: string; imageMediaId: string }>;
  }

  /**
   * Sets what the community lets a newcomer read.
   *
   * The server stores and broadcasts the value; it cannot enforce it and holds no seed. The rule is
   * applied by whichever member answers a joiner's history request - see
   * `docs/wiki/protocols/channel-encryption.md`.
   */
  async updateWorkspaceHistoryVisibility(
    workspaceId: string,
    historyVisibility: GraineHistoryVisibility
  ) {
    const res = await this.fetchWithAuth(
      `${this.baseUrl}/api/channels/workspaces/${encodeURIComponent(workspaceId)}/history-visibility`,
      {
        method: 'PATCH',
        body: JSON.stringify({ historyVisibility }),
      }
    );
    await this.handleError(res);
    return res.json() as Promise<{
      success: boolean;
      workspaceId: string;
      historyVisibility: GraineHistoryVisibility;
    }>;
  }

  /**
   * Of the Graine sessions this device holds, which ones the server still has messages for.
   *
   * The retention sweep's one question. `retentionDays` comes back with the answer because the
   * server owns that number, and the device needs it only to refuse dropping a session too young to
   * have lost anything. The sweep bounds it from below (`GRAINE_RETENTION_FLOOR_DAYS`): a remote
   * number may lengthen a local deletion's delay, never shorten it under the product window.
   *
   * @param sessionIds At most 500; the server REFUSES a longer list rather than truncating it,
   *   because a truncated answer would read as "the rest are dead" and cost live seeds.
   */
  async liveGraineSessions(
    sessionIds: string[]
  ): Promise<{ live: string[]; retentionDays: number }> {
    const res = await this.fetchWithAuth(`${this.baseUrl}/api/channels/graine/live-sessions`, {
      method: 'POST',
      body: JSON.stringify({ sessionIds }),
    });
    await this.handleError(res);
    return res.json() as Promise<{ live: string[]; retentionDays: number }>;
  }
}

export const channelService = new ChannelService();
