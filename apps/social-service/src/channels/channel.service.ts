import {
  Injectable,
  OnApplicationBootstrap,
  NotFoundException,
  ForbiddenException,
  Logger,
  BadRequestException,
  ConflictException,
  GoneException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  CHANNEL_ACCESS_DENIED,
  CHANNEL_MESSAGE_NOT_FOUND,
  CHANNEL_NOT_FOUND,
  COMMUNITY_MEMBER_NOT_FOUND,
  NOT_A_COMMUNITY_MEMBER,
  ROLE_NOT_FOUND,
  TARGET_NOT_A_COMMUNITY_MEMBER,
  WORKSPACE_INVITE_INVALID,
  WORKSPACE_NOT_FOUND,
  communityRefusal,
  permissionMissingRefusal,
} from './community-refusals';
import { isUniqueViolation } from '../common/pg-errors';
import { isUnsafeObjectKey } from '../common/object-keys';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Repository,
  In,
  And,
  LessThan,
  MoreThan,
  MoreThanOrEqual,
  type EntityManager,
} from 'typeorm';
import * as crypto from 'crypto';
import { Workspace } from './entities/workspace.entity';
import { Channel } from './entities/channel.entity';
import { ChannelRole } from './entities/channel-role.entity';
import {
  deleteCommunitySealedStateRecords,
  deleteSalonSealedStateRecords,
} from './sealed-state-deletion';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import { RedisService } from '../common/redis';
import { sanitizeLog } from '../common/log.utils';
import { isBlockedBetween } from '../common/user-blocks';
import { memberCanModerate } from './moderation-grant';
import { journalModerationAct } from '../moderation/moderation-journal';
import { closeNicknameReportsOfLeaving } from './community-nicknames';
import { ReviewCohortBoundaryException, sameSideOfReviewCohort } from '../review-cohort';
import {
  communityCrossesReviewCohortFor,
  communityIsAcrossReviewCohortFor,
} from './review-cohort-community';
import { DELIVERY_TIMEOUT_MS, deliveryUrl } from '../internal/service-urls';
import { fetchUserDeviceCount } from '../internal/delivery.client';
import { queueMediaDeletes } from '../internal/media-delete-outbox';
import { citePublicMediaInTx } from '../internal/public-media-ownership';
import {
  cancelDistributionDeparture,
  channelScope,
  createDistributionGroup,
  deleteDistributionGroup,
  evictFromDistributionGroup,
  publishDistributionGroupInfo,
  readDistributionGroup,
  readRevokedLeavesLists,
  workspaceScope,
  type DistributionGroupRef,
  type DistributionScope,
  type RevokedLeavesListing,
} from './distribution-group.client';
import { holdDepartureIfArmed } from '../dev-fault/dev-fault-hold-departure';
import {
  READ_OUTCOME_SQL,
  COMMUNITY_REMOVAL_LOCK_SQL,
  DELETE_GROUP_DEPARTURES_SQL,
  RECORD_CANCELLED_SQL,
  RECORD_DEPARTED_SQL,
} from './distribution-departures';

import {
  actorMayGrantRole,
  CHANNEL_PERMISSIONS,
  DEFAULT_ADMIN_PERMISSIONS,
  DEFAULT_MODERATOR_PERMISSIONS,
  DEFAULT_MEMBER_PERMISSIONS,
  INVITE_ROLE_NOT_GRANTABLE,
  MEMBER_CHANGED_MEANWHILE,
  permissionsCover,
  PIN_REQUIRES_MODERATION,
  REMOVAL_EXCEEDS_ACTOR,
  ROLE_CHANGE_EXCEEDS_ACTOR,
  ROLE_LABEL_INVALID,
  ROLE_RENAME_REQUIRES_ADMIN,
  roleGrantsChannelManagement,
  roleGrantsModeration,
  roleGrantsRoleManagement,
  rolesQualifyingFor,
  standingOfPermissions,
  writePolicyAllows,
  writeRefusalCode,
  writeVerdicts,
} from './permissions';
import { narrowAdmissionVoucher } from './admission-voucher';
import { ChatReelMediaClient } from './chat-reel-media.client';

import {
  CreateChannelDto,
  CreateWorkspaceDto,
  ChannelLeaveDto,
  ChannelInviteDto,
  ChannelUpdateRoleDto,
  SendChannelMessageDto,
  type ChannelNotificationLevel,
  type ChannelPollMeta,
  type ServedChannelPollMeta,
  type ChannelWritePolicy,
  type HistoryVisibility,
  type WorkspaceInviteDto,
} from './dto/channel.dto';
import { hasInvisibleCharacter } from './visible-text';
import { validateCommunityName, validateCommunitySlug, validateDisplayName } from './display-name';
import { COMMUNITY_CREATIONS_PER_HOUR, communityOwnedMax } from './community-limits';
import {
  CHANNEL_NAME_INVALID,
  ERASURE_WORKSPACE_REPAIR_FAILED,
  channelAreaRefusal,
} from '../common/channel-refusal-codes';
import { refusalBody } from '../common/refusal-body';

/** One person to cut off one key-distribution group, in a departure. */
interface DepartureCut {
  scope: DistributionScope;
  userId: string;
}

/**
 * Why someone leaves a key-distribution group - the `reason` every departure line carries, so a log
 * reader can tell a kick from an access edit. A closed list: a misspelt reason is a compile error,
 * never a line no search finds.
 */
type DepartureReason =
  | 'left'
  | 'kicked'
  | 'account_deleted'
  | 'access_updated'
  | 'left_channel'
  | 'removed_from_channel'
  | 'invite_withdrawn';

/** A cut whose first eviction began a departure on chat-delivery, with the name it answered. */
interface BegunDeparture extends DepartureCut {
  groupId: string;
  departure: number;
}

/** Manages workspaces, channels, roles, members and encrypted messages. */
/**
 * How many session ids one liveness query may carry.
 *
 * A bound rather than a page: a device holding more sessions than this asks in several requests,
 * because a SILENTLY truncated answer would read as "the rest are dead" and delete live seeds.
 */
export const MAX_LIVE_SESSION_QUERY = 500;

/**
 * The largest seed frame a message may carry, in base64 characters.
 *
 * A seed frame is ~280 bytes of MLS private message (~380 in base64), estimated from RFC 9420
 * framing (channel-encryption section 19). The cap is a bound on what one sender can make every
 * recipient's push carry, not a measurement: several times the real size, and far under the 4 KB
 * a push can hold at all.
 */
export const MAX_SEED_FRAME_CHARS = 2048;

/** Standard base64, padded - what `toBase64` on the client writes and nothing else. */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** An Ed25519 signature is 64 bytes, which padded base64 spells in exactly 88 characters. */
const SIGNATURE_BASE64_CHARS = 88;

/**
 * 410 code: a send repeating a message that was deleted after its first send landed (migration 090's
 * tombstone). The client forgets the send instead of offering it again.
 */
export const CHANNEL_MESSAGE_DELETED = 'CHANNEL_MESSAGE_DELETED';

/**
 * The transaction-scoped advisory lock on ONE client id (author, salon, client id), as SQL over the
 * three expressions that spell it - parameters on the send, the row's columns on the delete. Both
 * writers take it, so a delete can never fall between a send's tombstone check and its insert: the
 * send checks and inserts under it, the delete writes its tombstone and drops the row under it, and
 * whichever comes second reads what the first committed. The ONE spelling of the key, so the two
 * sides cannot hash different strings.
 */
export function clientIdLockSql(author: string, channel: string, clientId: string): string {
  return `pg_advisory_xact_lock(hashtextextended(${author}::text || ':' || ${channel}::uuid::text || ':' || ${clientId}::text, 0))`;
}

/** A client message id is what `crypto.randomUUID()` mints: a canonical UUID, either case. */
const CLIENT_MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 400 code: a salon row carrying no Graine v2 signature (channel-encryption section 21.8).
 *
 * Every client `minClientVersion` admits (`1.0.3`, the G2-5 writer) signs every row it posts, so an
 * unsigned one is a modified client minting v1 or a process unlocked before the floor rose. Exported
 * so the tests name the refusal by its code, never by its sentence.
 */
export const CHANNEL_SIGNATURE_REQUIRED = 'CHANNEL_SIGNATURE_REQUIRED';

/**
 * 409 code: an access-list rewrite refused because the salon's access is no longer at the revision
 * it was computed from - the caller's `baseAccessRevision`, or the row read before the lock it is
 * saved under. Nothing was written and nobody was cut off; the body's `current` is the access as it
 * stands, and the edit may be made again against it.
 */
export const CHANNEL_ACCESS_CHANGED = 'CHANNEL_ACCESS_CHANGED';

/**
 * 409 code: an access-list rewrite refused because someone it ADDS is no longer a member of the
 * community - asked under the community's removal lock, so a kick or a departure that committed
 * while the rewrite waited is seen. Nothing was written; the body's `current` is the access as it
 * stands. Not retryable as sent: the same list names the same non-member.
 */
export const CHANNEL_GRANTEE_NOT_MEMBER = 'CHANNEL_GRANTEE_NOT_MEMBER';

/**
 * A salon's access as the settings panel reads and edits it, revision included - the one shape the
 * access read, a successful rewrite and a {@link CHANNEL_ACCESS_CHANGED} refusal all answer with.
 */
export function channelAccessState(channel: Channel) {
  return {
    channelId: channel.id,
    isPrivate: channel.isPrivate,
    allowedUsers: channel.allowedUsers || [],
    writePolicy: channel.writePolicy ?? 'everyone',
    accessRevision: channel.accessRevision,
  };
}

/** A device id as a client spells it: one path-safe token, short. */
const DEVICE_ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The `actorDeviceId` field of a removal event: the device the ACTOR says will commit the key-group
 * Remove, so the receivers leave it to that device instead of electing one (`departureCommitter.ts`
 * on the client). Echoed only in its plain shape; anything else is dropped, and the receivers then
 * elect - the same answer an older client that names no device gets. It vouches for nothing.
 */
export function committingDevice(actorDeviceId?: string): { actorDeviceId?: string } {
  return actorDeviceId && DEVICE_ID_SHAPE.test(actorDeviceId) ? { actorDeviceId } : {};
}

/**
 * 409 code: a departure that could not complete this time - its name was settled `cancelled` by the
 * drain, or a private salon was granted since its first read. The person is still a member and a
 * new departure may simply be tried again.
 */
export const DEPARTURE_SUPERSEDED = 'DEPARTURE_SUPERSEDED';

/** How many departures {@link ChannelService.removeFromWorkspace} tries before surfacing the race. */
const DEPARTURE_ATTEMPTS = 3;

/** Whether `err` is a {@link DEPARTURE_SUPERSEDED} refusal - read from its code, never its prose. */
function isDepartureSuperseded(err: unknown): boolean {
  return (
    err instanceof ConflictException &&
    (err.getResponse() as { code?: unknown }).code === DEPARTURE_SUPERSEDED
  );
}

/**
 * THE one rule for who may READ a channel, with no database in it.
 *
 *  - a public channel is readable by every community member;
 *  - a private one by the users listed in `allowedUsers`. That is the whole rule.
 *
 * It is pure because the same rule has to be evaluated two ways and must not be able to answer
 * differently: once for ONE actor on a guarded route ({@link ChannelService.canAccessChannel}) and
 * once for EVERY member when an audience is being built
 * ({@link ChannelService.channelAudience}).
 *
 * The rule had three separate implementations and the audience was not one of them: every channel
 * event was addressed to the whole community, so a private salon's ciphertext was pushed live to
 * members who could not open the channel. Sharing this function is what makes that unrepeatable -
 * `docs/wiki/protocols/channel-encryption.md` §11.
 *
 * **AN ADMIN NO LONGER READS A PRIVATE SALON THEY HAVE NOT JOINED** - the user's decision of
 * 2026-08-19, and the third argument this function used to take is gone with it. Ambient access
 * cost nothing while the seed was the community's; under a group per private salon it would make
 * every promotion to admin a commit on EVERY private salon. An admin still SEES that such a salon
 * exists and may add themselves to it in one act, which costs one commit at that moment and
 * nothing afterwards - and it means a private salon's members can finally see who reads it, which
 * ambient access made impossible.
 */
export function channelIsReadableBy(
  channel: Pick<Channel, 'isPrivate' | 'allowedUsers'>,
  userId: string
): boolean {
  if (!channel.isPrivate) return true;
  return (channel.allowedUsers || []).includes(userId.trim().toLowerCase());
}

/**
 * Whether the member holding `roleIds` holds MANAGE_WORKSPACE among `roles` (the community's roles).
 * One implementation for the salon listing and the sealed state records served beside it.
 */
export function rolesGrantManageWorkspace(
  roleIds: readonly string[] | null | undefined,
  roles: ReadonlyArray<Pick<ChannelRole, 'id' | 'permissions'>>
): boolean {
  if (!roleIds?.length) return false;
  const held = new Set(roleIds);
  // `standingOfPermissions` is the one place MANAGE_WORKSPACE becomes `canManage`.
  return standingOfPermissions(roles.filter((r) => held.has(r.id)).flatMap((r) => r.permissions))
    .canManage;
}

/**
 * Whether a salon is LISTED to a viewer: they can read it, OR they manage the community (an
 * administrator is shown a private salon they have not joined - its name, and the join button).
 * THE ONE RULE of the salon list and of the sealed state records of a salon (sealed-names, owner
 * 2026-12-16: an unjoined administrator keeps seeing the name), so the two cannot answer differently.
 */
export function channelIsListedFor(
  channel: Pick<Channel, 'isPrivate' | 'allowedUsers'>,
  userId: string,
  viewerCanManage: boolean
): boolean {
  return viewerCanManage || channelIsReadableBy(channel, userId);
}

/**
 * The name of the salon every community is born with. It carries the accent: it is shown as typed,
 * like any other salon name.
 */
export const DEFAULT_CHANNEL_NAME = 'g\u00e9n\u00e9ral';

/** Longest salon name, counted in characters a person sees (code points), not UTF-16 units. */
export const MAX_CHANNEL_NAME_LENGTH = 80;

/**
 * A salon name is a DISPLAY name: stored exactly as typed (case, accents, emoji, spaces), and never
 * an identifier - routing and every reference use the channel id. Only what would break a row of
 * the sidebar is refused: nothing once trimmed, too long, or a control character.
 */
export function validateChannelName(raw: unknown): string {
  return validateDisplayName(raw, MAX_CHANNEL_NAME_LENGTH, 'Channel', CHANNEL_NAME_INVALID);
}

/** Longest role display name, counted in characters a person sees (code points). Mirrored by the client's input. */
export const MAX_ROLE_LABEL_LENGTH = 40;

/**
 * Whether a role name holds a character that must not be in one: anything the shared text rule
 * drops (`hasInvisibleCharacter`, `visible-text.ts`, byte-identical to the client's copy, which
 * `isAcceptableRoleLabel` reads) - a control, invisible-formatting, line or paragraph separator
 * character, except the glue of an emoji and a joiner between two letters of a script that spells
 * with one.
 */
export function roleLabelHasForbiddenCharacter(label: string): boolean {
  return hasInvisibleCharacter(label);
}

/**
 * A role's DISPLAY name, as the community typed it: trimmed and nothing else, stored as typed (case,
 * accents, emoji). `null` for "no name of its own" - an absent or blank value resets the role to the
 * localized default - and a typed 400 `ROLE_LABEL_INVALID` for a value that is not text, a name too
 * long, or one holding a control, invisible-formatting (zero-width, bidi override, BOM, tag), line or
 * paragraph separator character (which could make a name read as
 * another). It is a LABEL: no decision reads it, so no spelling of it can grant or hide anything.
 */
export function validateRoleLabel(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new BadRequestException({
      statusCode: 400,
      code: ROLE_LABEL_INVALID,
      message: 'Role name must be text.',
    });
  }
  const label = raw.trim();
  if (!label) return null;
  if (Array.from(label).length > MAX_ROLE_LABEL_LENGTH) {
    throw new BadRequestException({
      statusCode: 400,
      code: ROLE_LABEL_INVALID,
      message: `Role name too long (max ${MAX_ROLE_LABEL_LENGTH} characters).`,
    });
  }
  if (roleLabelHasForbiddenCharacter(label)) {
    throw new BadRequestException({
      statusCode: 400,
      code: ROLE_LABEL_INVALID,
      message: 'Role name cannot contain control or invisible formatting characters.',
    });
  }
  return label;
}

/**
 * The `label` of a rename request's body. The KEY is required: only an explicit null or a blank
 * string resets a name, so a body that forgot the field (`{}`, a wrong key, no body) is a typed
 * 400 `ROLE_LABEL_INVALID` instead of silently erasing the community's name.
 */
export function roleLabelOfBody(body: unknown): unknown {
  if (typeof body !== 'object' || body === null || !('label' in body)) {
    throw new BadRequestException({
      statusCode: 400,
      code: ROLE_LABEL_INVALID,
      message: 'The request must carry a "label" (null or blank resets it).',
    });
  }
  return (body as { label: unknown }).label;
}

/**
 * The whole top-to-bottom order of one member's communities after they arranged `orderedIds`.
 *
 * The rail's order belongs to the ACCOUNT (it is the member's own row, `channel_members.sortOrder`),
 * and one write must leave it total, whatever the caller sent:
 * - an id the member is not in is ignored (stale, or never theirs), a repeated id counts once;
 * - a community the list does not name (joined meanwhile) goes AFTER the named ones, in the order
 *   it already held, ties broken by id;
 * - positions are rewritten 0..n-1 for every row (dense right after a write; a later join takes max + 1, and ties break by id), so the same list sent twice is the same state.
 */
export function rankMemberCommunities(
  rows: readonly { workspaceId: string; sortOrder: number }[],
  orderedIds: readonly string[]
): { workspaceId: string; sortOrder: number }[] {
  const held = new Set(rows.map((r) => r.workspaceId));
  const named: string[] = [];
  const seen = new Set<string>();
  for (const id of orderedIds) {
    if (!held.has(id) || seen.has(id)) continue;
    seen.add(id);
    named.push(id);
  }
  const rest = rows
    .filter((r) => !seen.has(r.workspaceId))
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.workspaceId < b.workspaceId ? -1 : 1))
    .map((r) => r.workspaceId);
  return [...named, ...rest].map((workspaceId, sortOrder) => ({ workspaceId, sortOrder }));
}

/** Compares two communities of one member's rail: stored position, then id so it is total. */
export function compareRailOrder(
  a: { id: string; position: number },
  b: { id: string; position: number }
): number {
  return a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * True when `normalised` (already trimmed and lowercased) is on a salon's roster. Entries are
 * compared case-blind: one written before the actor id was lowercased may be mixed case, and an
 * exact compare would miss it and leave a departed member on the roster.
 */
export function rosterNames(
  allowedUsers: readonly string[] | null | undefined,
  normalised: string
): boolean {
  return (allowedUsers || []).some((u) => u.trim().toLowerCase() === normalised);
}

/**
 * Indexes membership rows by lowercased user id. Two rows differing only by case MERGE their
 * `roleIds` (the union) instead of the last one winning: a member must never read as holding fewer
 * roles than their rows together grant.
 */
export function indexMembersByLowerId<T extends { userId: string; roleIds?: string[] | null }>(
  rows: readonly T[]
): Map<string, T> {
  const index = new Map<string, T>();
  for (const row of rows) {
    const key = row.userId.trim().toLowerCase();
    const seen = index.get(key);
    index.set(
      key,
      seen
        ? { ...row, roleIds: [...new Set([...(seen.roleIds ?? []), ...(row.roleIds ?? [])])] }
        : row
    );
  }
  return index;
}

/** The community's own order: the arranged position, then age, then id so it is total. */
export function sortChannels<T extends Pick<Channel, 'id' | 'sortOrder' | 'createdAt'>>(
  channels: T[]
): T[] {
  return [...channels].sort(
    (a, b) =>
      (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
      a.id.localeCompare(b.id)
  );
}

/**
 * The instant unread counting starts for a salon the member has no mark in. See
 * {@link ChannelService.listUnreadCounts}. A date, not a flag: it never needs to move again.
 */
export const UNREAD_TRACKED_SINCE_MS = Date.UTC(2026, 9, 8);

/** What the outbox entry of a salon row keeps for its push (migration 093). */
export interface ChannelFanoutPayload {
  mentionedUserIds?: string[];
  seedFrame?: string;
  seedGroupId?: string;
}

/**
 * What the server makes of a sender's `@tous` (`SendChannelMessageDto.mentionsEveryone`): `absent`
 * when none was declared (or the row is silent, which rings nobody anyway), `vouched` when the
 * sender holds the moderation grant here, `unvouched` otherwise. Pure, so the rule is tested alone.
 *
 * @param mayModerate - the sender's moderation grant in this community, read only when a call was
 *   declared on a row that can ring.
 */
export function vouchedEveryoneMention(
  input: Pick<SendChannelMessageDto, 'mentionsEveryone' | 'silent'>,
  mayModerate: boolean
): 'absent' | 'vouched' | 'unvouched' {
  if (input.mentionsEveryone !== true || input.silent === true) return 'absent';
  return mayModerate ? 'vouched' : 'unvouched';
}

/** Whether a stored row carries a vouched `@tous` (`metadata.mentionsEveryone`, see above). */
export function rowMentionsEveryone(row: Pick<ChannelMessage, 'metadata'>): boolean {
  return (row.metadata as { mentionsEveryone?: boolean } | null)?.mentionsEveryone === true;
}

/** The most mentioned ids one send may name: a bound on a client-supplied array. */
const MAX_NAMED_MENTIONS = 500;

/**
 * The sender's cleartext mention list, trimmed, lowercased, de-duplicated and bounded. It is NEVER
 * stored as a list: it feeds the push filter and ONE row per member who can read the salon in
 * `channel_unread_mentions` (migration 203), which lives until that member has read the message -
 * who mentioned whom is not kept for the lifetime of an encrypted salon's message (principle 1).
 */
export function cleanMentionIds(ids: readonly unknown[] | undefined): string[] {
  const out = new Set<string>();
  for (const id of ids ?? []) {
    if (typeof id !== 'string') continue;
    const clean = id.trim().toLowerCase();
    if (clean) out.add(clean);
    if (out.size >= MAX_NAMED_MENTIONS) break;
  }
  return [...out];
}

/**
 * The title of a `channel_read` push (owner, 2026-12-24: no notification names a salon). A read draws
 * nothing, and chat-delivery refuses a push with no title, so it carries the neutral app name instead
 * of the salon's: a device below the wake floor is still sent it as a full push.
 */
export const CHANNEL_READ_PUSH_TITLE = 'Canari';

/** How far past the server's clock a `channel_read` `readAt` may be before it is clamped. */
const READ_AT_SKEW_MS = 60_000;

@Injectable()
export class ChannelService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ChannelService.name);
  private readonly internalSecret = process.env.INTERNAL_SECRET ?? '';

  /** Read once, at construction: a `COMMUNITY_OWNED_MAX` that is not a number stops the boot. */
  private readonly communityOwnedMax = communityOwnedMax();

  /** Normalises a French or English role label to one of three canonical values: admin, moderator, or member. */
  private normalizeRoleLabelToCanonical(name?: string | null): 'admin' | 'moderator' | 'member' {
    const normalized = String(name || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    if (
      normalized === 'administrateur' ||
      normalized === 'administrator' ||
      normalized === 'admin'
    ) {
      return 'admin';
    }
    if (normalized === 'moderateur' || normalized === 'moderator') {
      return 'moderator';
    }
    return 'member';
  }

  /** Maps any role name input to the canonical display name stored in the workspace roles table. */
  private mapRoleInputToWorkspaceRoleName(name?: string | null): string {
    const normalized = String(name || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    if (!normalized || normalized === 'member' || normalized === 'membre') return 'Membre';
    if (
      normalized === 'admin' ||
      normalized === 'administrateur' ||
      normalized === 'administrator'
    ) {
      return 'Administrateur';
    }
    if (normalized === 'moderator' || normalized === 'moderateur' || normalized === 'modérateur') {
      return 'Modérateur';
    }
    return name?.trim() || 'Membre';
  }

  /**
   * Returns true if the calling user holds a specific workspace-level permission
   * (derived from their role memberships). An admin (workspace.manage) implicitly
   * holds every permission, so this returns true for any permission an admin is checked for.
   */
  private async memberHasWorkspacePermission(
    workspaceId: string,
    userId: string,
    permission: string
  ): Promise<boolean> {
    const member = await this.memberRepo.findOne({ where: { workspaceId, userId } });
    if (!member?.roleIds?.length) return false;
    const roles = await this.roleRepo.find({ where: { id: In(member.roleIds) } });
    return roles.some(
      (r) =>
        r.permissions.includes(permission) ||
        r.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE)
    );
  }

  /**
   * Whether ONE actor may read `channel`. {@link channelIsReadableBy}, and nothing else.
   *
   * It used to spend a permission query so an admin could fall through to every private salon.
   * That fallback went with the per-salon distribution group (see the rule's own header), which
   * makes this both stricter and cheaper: no database at all.
   *
   * Reading/joining is independent of who may write (see writeStandingIn).
   */
  private canAccessChannel(channel: Channel, _member: ChannelMember, userId?: string): boolean {
    if (!channel.isPrivate) return true;
    if (!userId) return false;
    return channelIsReadableBy(channel, userId.trim().toLowerCase());
  }

  /**
   * WHO A CHANNEL EVENT MAY BE ADDRESSED TO - the accessible subset of the community, never the
   * community.
   *
   * Every event a channel emits used to go to `getWorkspaceMemberIds`, which answers a question
   * about the CONTAINER. For a private salon that handed its ciphertext, its typing, its pins and
   * its poll tallies to members the server would refuse to serve it over REST - and since the
   * Graine seed travels on the community's distribution group, those members held the key as well.
   * An audience is derived from ACCESS or it is not an access control.
   *
   * One `find` for the roles and one for the members, whatever the size of the roster, so this is
   * usable on the send path. A public channel skips the role load entirely.
   *
   * @returns the user ids that may read `channel`. Never includes a non-member.
   */
  private async channelAudience(channel: Channel): Promise<string[]> {
    const members = await this.memberRepo.find({ where: { workspaceId: channel.workspaceId } });
    if (!channel.isPrivate) return members.map((m) => m.userId);
    // ONE query now, not two: the role load existed only to find the admins who read every private
    // salon ambiently, and there are none. `allowedUsers` is the roster, and it is also exactly the
    // roster of this salon's distribution group - which is what makes the two impossible to drift.
    return members.filter((m) => channelIsReadableBy(channel, m.userId)).map((m) => m.userId);
  }

  /**
   * Whether `member` may post in `channel`, per its writePolicy:
   *  - `everyone` (default) → any member (access is checked separately);
   *  - `admins_moderators` → roles carrying channel.moderate or workspace.manage;
   *  - `admins` → roles carrying workspace.manage.
   *
   * Returns the verdict WITH what it was decided from (the roles held, and whether any of them
   * grants moderation or management), so a refusal can log its cause: until 2026-11-10 a refused
   * post logged nothing, and a moderator whose role had been emptied read a generic 403 that no line
   * on the server explained.
   */
  private async writeStandingIn(
    channel: Channel,
    member: ChannelMember
  ): Promise<{
    allowed: boolean;
    policy: ChannelWritePolicy;
    roleIds: string[];
    canModerate: boolean;
    canManage: boolean;
  }> {
    const policy: ChannelWritePolicy = channel.writePolicy ?? 'everyone';
    if (policy === 'everyone') {
      return { allowed: true, policy, roleIds: [], canModerate: false, canManage: false };
    }
    const roleIds = member.roleIds ?? [];
    if (roleIds.length === 0) {
      return { allowed: false, policy, roleIds, canModerate: false, canManage: false };
    }
    const roles = await this.roleRepo.find({ where: { id: In(roleIds) } });
    // THE RULE IS IN `writePolicyAllows` AND NOWHERE ELSE - the listing decides the same thing for
    // the same viewer and must reach the same answer. What is resolved here is only who the viewer
    // IS, which is the part that costs a query.
    //
    // `standingOfPermissions` (so `roleGrantsModeration`) rather than a second list of keys: this
    // branch used to check `channel.moderate` and `workspace.manage` and to omit `channel.manage`,
    // which the listing's own `viewerCanModerate` has always counted - so a role holding only
    // `channel.manage` was a moderator everywhere except here.
    const standing = standingOfPermissions(roles.flatMap((r) => r.permissions));
    return { allowed: writePolicyAllows(policy, standing), policy, roleIds, ...standing };
  }

  /**
   * THE ONE `channel.member.joined` PUBLISH. A device that hears of a salon live draws its row from
   * this event, so the event carries what the listing would have: the salon's `writePolicy` and the
   * recipient's own `viewerCanWrite` - split by the answer, like `channel.updated`, since one payload
   * cannot carry a per-viewer verdict (one publish under `everyone`, two at most otherwise). Without
   * them a live-added row knew no policy, and a later role change could not judge its composer.
   */
  private async announceSalonJoined(
    channel: Channel,
    data: Record<string, unknown>,
    audience: string[]
  ): Promise<void> {
    const decisions = await this.writeDecisionsFor(channel, audience);
    for (const mayWrite of [true, false]) {
      const half = audience.filter((u) => (decisions.get(u) ?? true) === mayWrite);
      if (half.length === 0) continue;
      await this.redis.publishChannelEvent(
        'channel.member.joined',
        { ...data, writePolicy: channel.writePolicy ?? 'everyone', viewerCanWrite: mayWrite },
        half
      );
    }
  }

  /**
   * Who, among `userIds`, may write in `channel` - the same decision {@link writeStandingIn}
   * enforces and the workspace listing answers, computed for a whole audience at once.
   *
   * TWO QUERIES WHATEVER THE AUDIENCE'S SIZE, because the roles are a property of the workspace and
   * not of the reader: resolving them per user would be one round trip per member of a community
   * every time an administrator saves the access panel.
   *
   * A user the workspace has no member row for gets `false` under a restricted policy - they hold
   * no roles, which is what the policy asks about. Under `everyone` nobody is asked at all.
   */
  private async writeDecisionsFor(
    channel: Channel,
    userIds: string[]
  ): Promise<Map<string, boolean>> {
    const policy: ChannelWritePolicy = channel.writePolicy ?? 'everyone';
    const decisions = new Map<string, boolean>();
    if (policy === 'everyone') {
      for (const id of userIds) decisions.set(id, true);
      return decisions;
    }

    const members = await this.memberRepo.find({ where: { workspaceId: channel.workspaceId } });
    const roles = await this.roleRepo.find({ where: { workspaceId: channel.workspaceId } });
    const manageRoleIds = new Set(
      roles
        .filter((r) => r.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE))
        .map((r) => r.id)
    );
    const moderateRoleIds = new Set(
      roles.filter((r) => roleGrantsModeration(r.permissions)).map((r) => r.id)
    );
    const byUser = indexMembersByLowerId(members);

    for (const id of userIds) {
      const roleIds = byUser.get(id.trim().toLowerCase())?.roleIds ?? [];
      decisions.set(
        id,
        writePolicyAllows(policy, {
          canManage: roleIds.some((r) => manageRoleIds.has(r)),
          canModerate: roleIds.some((r) => moderateRoleIds.has(r)),
        })
      );
    }
    return decisions;
  }

  /**
   * Whether `member` may act on OTHER members' messages in their workspace - the concrete
   * meaning of the `channel.moderate` permission advertised in the role matrix ("pin any message,
   * delete other members' ones"). MANAGE_CHANNEL and MANAGE_WORKSPACE subsume it.
   *
   * Every moderation entry point (pin, delete, close poll) routes through here so the matrix
   * and the enforcement can never drift apart.
   */
  private async memberCanModerateMessages(member: ChannelMember): Promise<boolean> {
    return memberCanModerate(this.roleRepo, member);
  }

  // ================= THE GOVERNANCE POSTCONDITION =================
  //
  // Every community operation used to check what the ACTOR may do, and never what the community
  // would be LEFT AS. That is one absent postcondition seen from five sides - leaving, being
  // kicked, being demoted, joining by link, and having one's account deleted - so guarding any of
  // them alone leaves the hole open. Measured on prod 2026-08-17: 15 of 29 communities had exactly
  // one admin and 5 had no members at all.
  //
  // The invariant, enforced server-side as a REFUSAL wherever a refusal is possible:
  //   a community has at least one admin, or it has no members.
  // No repair route exists to put a broken community back, deliberately: making the state
  // unreachable is strictly better than shipping a destructive button that restores it.

  /**
   * The user ids holding an admin role in this workspace, where "admin" means MANAGE_WORKSPACE -
   * the permission that can grant every other one back, and therefore the only one whose
   * disappearance a community cannot recover from on its own.
   *
   * Reads roles then members rather than joining: `channel_members.roleIds` is a `simple-array`
   * text column, so there is no indexable join to make here anyway.
   */
  private async listWorkspaceAdminIds(workspaceId: string): Promise<string[]> {
    const roles = await this.roleRepo.find({ where: { workspaceId } });
    const adminRoleIds = new Set(
      roles
        .filter((r) => r.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE))
        .map((r) => r.id)
    );
    if (adminRoleIds.size === 0) return [];
    const members = await this.memberRepo.find({ where: { workspaceId } });
    return members
      .filter((m) => (m.roleIds ?? []).some((id) => adminRoleIds.has(id)))
      .map((m) => m.userId);
  }

  /**
   * Refuses to remove `targetUserId` when that would leave the community with members and no
   * admin. Shared by leaving and being kicked, which are the same removal seen from two ends.
   *
   * The LAST member leaving is not this case and is allowed: a community with nobody in it is
   * deleted outright rather than left ungoverned - see {@link hardDeleteWorkspace}.
   */
  private async assertRemovalKeepsAnAdmin(
    workspaceId: string,
    targetUserId: string
  ): Promise<void> {
    const adminIds = await this.listWorkspaceAdminIds(workspaceId);
    if (adminIds.length !== 1 || adminIds[0] !== targetUserId) return;

    const memberIds = await this.getWorkspaceMemberIds(workspaceId);
    if (memberIds.every((id) => id === targetUserId)) return;

    this.logger.warn(
      `[WORKSPACE] refused removal of the last admin workspace=${workspaceId} target=${targetUserId.slice(0, 8)} members=${memberIds.length}`
    );
    throw new BadRequestException({
      statusCode: 400,
      code: 'WORKSPACE_WOULD_HAVE_NO_ADMIN',
      message: 'The community would be left with no administrator.',
    });
  }

  /**
   * THE LAST-ADMIN POSTCONDITION, ASKED WHERE IT HOLDS: inside {@link withCommunityRemovalLock}'s
   * transaction `m`, before the write that would break it. Every exit from the admin set - leaving,
   * being kicked, a role change, a revoke - writes under that lock, so the answer read here is the
   * one that holds when the write commits. The early checks ({@link assertRemovalKeepsAnAdmin}, the
   * demotion's) answer before anything is asked of another service; they cannot see an exit that
   * commits after them, and this one can.
   *
   * A PLAIN READ, NO ROW LOCK. The removal lock serialises every departure, every role change and
   * every edit of what a role grants, and under READ COMMITTED a statement run after taking it sees
   * the previous holder's commit. Run as a departure's guard, it comes after that departure locked
   * its salon rows - the order a salon grant and a community's deletion take them in.
   *
   * A removal that leaves nobody at all is allowed, as above; a demotion always leaves its target a
   * member, so that escape is not its own.
   *
   * @throws ConflictException `WORKSPACE_WOULD_HAVE_NO_ADMIN` (409) when `targetUserId` is now the
   *   only admin and other members would remain
   */
  private async assertExitKeepsAnAdminLocked(
    m: EntityManager,
    workspaceId: string,
    targetUserId: string,
    exit: 'left' | 'kicked' | 'demoted'
  ): Promise<void> {
    const { adminIds, memberIds } = await this.readGovernance(m, workspaceId);
    if (adminIds.length !== 1 || adminIds[0] !== targetUserId) return;
    if (exit !== 'demoted' && memberIds.every((id) => id === targetUserId)) return;

    this.logger.warn(
      `[WORKSPACE] REFUSED under the removal lock - the exit would leave no admin exit=${exit} ` +
        `workspace=${workspaceId} target=${targetUserId.slice(0, 8)} members=${memberIds.length} - ` +
        `the admin set changed after the early check`
    );
    throw new ConflictException({
      statusCode: 409,
      code: 'WORKSPACE_WOULD_HAVE_NO_ADMIN',
      message: 'The community would be left with no administrator.',
    });
  }

  /**
   * Refuses an admission into a community nobody belongs to any more, asked inside the removal
   * lock's transaction `m` so a last member's departure cannot commit between this and the insert.
   * A community with no members is being deleted ({@link hardDeleteWorkspace}); admitting someone
   * would leave members and no admin.
   *
   * @throws NotFoundException `WORKSPACE_HAS_NO_MEMBERS`
   */
  private async assertCommunityHasMembersLocked(
    m: EntityManager,
    workspaceId: string,
    door: 'invite_link' | 'salon_invite'
  ): Promise<void> {
    const members = await m.getRepository(ChannelMember).count({ where: { workspaceId } });
    if (members > 0) return;
    this.logger.warn(
      `[INVITE] REFUSED under the removal lock - workspace=${workspaceId} has no members left door=${door}`
    );
    throw new NotFoundException({
      statusCode: 404,
      code: 'WORKSPACE_HAS_NO_MEMBERS',
      message: 'This community no longer exists.',
    });
  }

  /**
   * The community's admins and members, read through `m` with no row lock (see
   * {@link assertExitKeepsAnAdminLocked} for why). `permissionsOf` substitutes the permissions a
   * role is ABOUT to have, so a role edit can ask what the admin set would become before writing it.
   */
  private async readGovernance(
    m: EntityManager,
    workspaceId: string,
    permissionsOf?: { roleId: string; permissions: readonly string[] }
  ): Promise<{ adminIds: string[]; memberIds: string[] }> {
    const roles = await m.getRepository(ChannelRole).find({ where: { workspaceId } });
    const adminRoleIds = new Set(
      roles
        .filter((r) =>
          (permissionsOf && r.id === permissionsOf.roleId
            ? permissionsOf.permissions
            : r.permissions
          ).includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE)
        )
        .map((r) => r.id)
    );
    const rows = await m.getRepository(ChannelMember).find({ where: { workspaceId } });
    return {
      adminIds: rows
        .filter((r) => (r.roleIds ?? []).some((id) => adminRoleIds.has(id)))
        .map((r) => r.userId),
      memberIds: rows.map((r) => r.userId),
    };
  }

  /**
   * Runs `work` in ONE transaction that first takes the community's removal lock
   * ({@link COMMUNITY_REMOVAL_LOCK_SQL}, transaction-scoped), so every removal and every private
   * creation in one community is serialised, and a permission checked inside `work` against rows
   * read `FOR SHARE` still holds when `work` writes. No call to another service belongs in `work`.
   */
  private withCommunityRemovalLock<T>(
    workspaceId: string,
    work: (m: EntityManager) => Promise<T>
  ): Promise<T> {
    return this.memberRepo.manager.transaction(async (m) => {
      await m.query(COMMUNITY_REMOVAL_LOCK_SQL, [workspaceId]);
      this.logger.debug(`[WORKSPACE] removal lock held workspace=${workspaceId}`);
      return work(m);
    });
  }

  /**
   * THE ONE WAY ANYONE LEAVES A KEY-DISTRIBUTION GROUP - a community's or a private salon's, by
   * leaving, being kicked or removed, losing access, or having their account erased. Every departure
   * in this file comes through here, so the next one cannot forget a step.
   *
   * 1. FIRST EVICTION, BEFORE THE ROSTER WRITE, AND ALLOWED TO ABORT THE DEPARTURE. The two halves
   *    of a departure are not symmetric: this one is immediate and needs nobody online, while
   *    removing their MLS leaf is a commit only a remaining member's device can produce. If this
   *    failed and the roster write went through anyway, the leaver would go on being routed every
   *    seed frame with no row left anywhere to say they should not be. Failing here leaves them a
   *    member and the departure retryable. chat-delivery records the departure as IN PROGRESS
   *    (no seat is written for them meanwhile) and answers its NAME.
   * 2. THE ROSTER WRITE AND THE NAMES, IN ONE TRANSACTION. `rosterWrite` removes the roster rows,
   *    and each departure's name is recorded `departed` beside it (`distribution_departures`) - so
   *    the record exists exactly when the roster write committed. If chat-delivery's drain already
   *    decided that name `cancelled`, the record is refused and the whole departure rolls back:
   *    the person stays a member, and a retry begins a new departure.
   * 3. SECOND EVICTION, AFTER THE COMMIT, naming the departure it settles. Between 1 and 3 the
   *    entitlement still answers `true` (the leaver is on the roster until 2 commits), so the first
   *    eviction alone cannot exclude a seat claimed in that gap; the second one cuts it. It cannot
   *    abort anything - the roster write is done - so a failure is logged at error, and
   *    chat-delivery's hourly drain asks {@link decideDistributionDeparture} how it ended.
   *
   * ABANDONED, IT IS SETTLED AT ONCE. When a later first eviction or the transaction fails, every
   * departure already begun is decided `cancelled` here ({@link decideDistributionDeparture}) and
   * chat-delivery is told, so the person - still a member - is not held seatless until the drain.
   * The original error is rethrown; a step that fails here is logged and left to the drain.
   *
   * AN UNNAMED FIRST EVICTION (a chat-delivery build that does not name departures, during a
   * rolling deploy) is logged and followed, after the roster write, by a plain eviction - the
   * cut-twice shape that build understands.
   *
   * THE COMMUNITY'S REMOVAL LOCK OPENS THE TRANSACTION ({@link COMMUNITY_REMOVAL_LOCK_SQL}), so a
   * caller may re-check a permission inside `rosterWrite` against writes serialised on the same
   * community. A refusal thrown there is an abandoned departure like any other: the transaction
   * rolls back (no `departed` record, no roster change) and the departure is settled `cancelled`.
   * The first evictions stay before the transaction, so no HTTP call runs under the lock.
   *
   * channel-encryption, "WP-21, and the gate it had nowhere to live".
   *
   * @param cuts the groups and people to cut, one entry per person per scope
   * @param workspaceId the community the departure belongs to, whose removal lock the roster write
   *   holds
   * @param rosterWrite the roster change, written through the transaction's manager, under the lock
   */
  private async departDistributionGroups(
    cuts: DepartureCut[],
    reason: DepartureReason,
    workspaceId: string,
    rosterWrite: (m: EntityManager) => Promise<void>
  ): Promise<void> {
    const begun: BegunDeparture[] = [];
    const unnamed: DepartureCut[] = [];
    try {
      for (const cut of cuts) {
        const first = await evictFromDistributionGroup(this.internalSecret, cut.scope, cut.userId);
        if (!first.evicted) {
          // NOT the same line as a cut that found nothing, and the difference is the whole report: a
          // scope with no distribution group has no key distribution to stop, while three zeros
          // under the line below would read as one that was cut clean. A community warns, because on
          // a post-Graine community it means the group is missing and every seed frame is unrouted.
          const line =
            `[KEY_DISTRIBUTION] no distribution group to cut scope=${cut.scope.kind}:${cut.scope.id} ` +
            `user=${cut.userId.slice(0, 8)} reason=${reason}`;
          if (cut.scope.kind === 'workspace')
            this.logger.warn(`${line} - pre-Graine community, or its group is gone`);
          else this.logger.log(line);
          continue;
        }
        // ALL THREE COUNTS, EACH UNDER ITS OWN NAME: rows are what a reconnect reads, the Redis set
        // is what a live fanout reads, and the queue is what an offline device collects next.
        this.logger.log(
          `[KEY_DISTRIBUTION] key distribution cut scope=${cut.scope.kind}:${cut.scope.id} ` +
            `user=${cut.userId.slice(0, 8)} reason=${reason} memberships=${first.memberships} ` +
            `routes=${first.routes} queued=${first.queued} departure=${first.begun?.departure ?? 'none'}`
        );
        if (first.begun) begun.push({ ...cut, ...first.begun });
        else {
          this.logger.warn(
            `[KEY_DISTRIBUTION] first eviction named NO departure scope=${cut.scope.kind}:${cut.scope.id} ` +
              `user=${cut.userId.slice(0, 8)} reason=${reason} - an older chat-delivery; a plain ` +
              `eviction follows the roster write`
          );
          unnamed.push(cut);
        }
      }

      // Dev-only seam: a no-op unless the request armed it (dev-fault/dev-fault-hold-departure.ts).
      if (begun.length > 0) await holdDepartureIfArmed(`reason=${reason} begun=${begun.length}`);
      await this.withCommunityRemovalLock(workspaceId, async (m) => {
        for (const b of begun) {
          const recorded = (await m.query(RECORD_DEPARTED_SQL, [
            b.groupId,
            b.userId,
            b.departure,
          ])) as unknown[];
          if (recorded.length === 0) {
            this.logger.warn(
              `[KEY_DISTRIBUTION] departure CANCELLED before its roster write scope=${b.scope.kind}:${b.scope.id} ` +
                `user=${b.userId.slice(0, 8)} departure=${b.departure} reason=${reason} - rolled back, retryable`
            );
            throw new ConflictException({
              statusCode: 409,
              code: DEPARTURE_SUPERSEDED,
              message: 'The departure could not be completed, retry.',
            });
          }
        }
        await rosterWrite(m);
      });
    } catch (e) {
      this.logger.warn(
        `[KEY_DISTRIBUTION] departure ABANDONED reason=${reason} begun=${begun.length}: ` +
          `${e instanceof Error ? e.message : String(e)} - settling what it began`
      );
      await this.settleAbandonedDepartures(begun, reason);
      throw e;
    }

    for (const cut of unnamed) {
      try {
        const second = await evictFromDistributionGroup(this.internalSecret, cut.scope, cut.userId);
        this.logger.log(
          `[KEY_DISTRIBUTION] second eviction (unnamed) scope=${cut.scope.kind}:${cut.scope.id} ` +
            `user=${cut.userId.slice(0, 8)} reason=${reason} evicted=${second.evicted} ` +
            `departure=${second.begun?.departure ?? 'none'}`
        );
      } catch (e) {
        this.logger.error(
          `[KEY_DISTRIBUTION] second eviction (unnamed) FAILED scope=${cut.scope.kind}:${cut.scope.id} ` +
            `user=${cut.userId.slice(0, 8)} reason=${reason}: ${e instanceof Error ? e.message : String(e)}`
        );
      }
    }

    for (const b of begun) {
      try {
        const second = await evictFromDistributionGroup(
          this.internalSecret,
          b.scope,
          b.userId,
          b.departure
        );
        this.logger.log(
          `[KEY_DISTRIBUTION] second eviction scope=${b.scope.kind}:${b.scope.id} user=${b.userId.slice(0, 8)} ` +
            `reason=${reason} departure=${b.departure} evicted=${second.evicted} ` +
            `memberships=${second.memberships} routes=${second.routes}`
        );
      } catch (e) {
        this.logger.error(
          `[KEY_DISTRIBUTION] second eviction FAILED scope=${b.scope.kind}:${b.scope.id} ` +
            `user=${b.userId.slice(0, 8)} reason=${reason} departure=${b.departure}: ` +
            `${e instanceof Error ? e.message : String(e)} - the departure stays in progress on ` +
            `chat-delivery until its hourly drain asks how it ended`
        );
      }
    }
  }

  /**
   * Settles the departures an abandoned {@link departDistributionGroups} had begun: each is decided
   * ({@link decideDistributionDeparture}) and chat-delivery is told - `cancelled` settles it with
   * nothing evicted, `departed` (a roster write that did commit before the error) gets its second
   * eviction. Each step is caught and logged on its own; one left unsettled is the drain's.
   */
  private async settleAbandonedDepartures(
    begun: BegunDeparture[],
    reason: DepartureReason
  ): Promise<void> {
    for (const b of begun) {
      const where =
        `scope=${b.scope.kind}:${b.scope.id} user=${b.userId.slice(0, 8)} ` +
        `departure=${b.departure} reason=${reason}`;
      try {
        const outcome = await this.decideDistributionDeparture(b.groupId, b.userId, b.departure);
        const settled =
          outcome === 'cancelled'
            ? await cancelDistributionDeparture(this.internalSecret, b.scope, b.userId, b.departure)
            : (
                await evictFromDistributionGroup(
                  this.internalSecret,
                  b.scope,
                  b.userId,
                  b.departure
                )
              ).evicted;
        this.logger.log(
          `[KEY_DISTRIBUTION] abandoned departure settled ${where} outcome=${outcome} settled=${settled}`
        );
      } catch (e) {
        this.logger.error(
          `[KEY_DISTRIBUTION] abandoned departure NOT settled ${where}: ` +
            `${e instanceof Error ? e.message : String(e)} - chat-delivery's hourly drain settles it`
        );
      }
    }
  }

  /**
   * How the departure `departure` of `userId` from chat-delivery's group `groupId` ended - asked by
   * chat-delivery's hourly drain for a departure whose second eviction never arrived, and by an
   * abandoned departure ({@link settleAbandonedDepartures}).
   *
   * IT DECIDES AS IT ANSWERS. When the roster write has not recorded the departure, this records it
   * `cancelled`, and the shared primary key then refuses the roster write's record, rolling the
   * departure back ({@link departDistributionGroups}). So the answer is final, never "not yet". Two
   * statements, not one: the insert waits for a roster write in flight to commit or roll back, and
   * only a statement started AFTER that wait sees its row.
   *
   * A PERSON NO LONGER ENTITLED, WITH NOTHING RECORDED, IS ANSWERED `departed` AND NOTHING IS
   * WRITTEN. Their roster rows are gone - by another departure, by the group's scope ending, or by an
   * account erasure - so no roster write can restore them under this name, and cutting their seats
   * is right whatever ended it. Recording nothing is what keeps an erased account's id out of this
   * table after its erasure deleted its rows. A roster write still in flight leaves the person
   * visible as entitled, so it takes the recording path and waits for it.
   */
  async decideDistributionDeparture(
    groupId: string,
    userId: string,
    departure: number
  ): Promise<'departed' | 'cancelled'> {
    const manager = this.memberRepo.manager;
    if (!(await this.isEntitledToDistributionGroupId(groupId, userId))) {
      const recorded = (await manager.query(READ_OUTCOME_SQL, [
        groupId,
        userId,
        departure,
      ])) as Array<{
        outcome: 'departed' | 'cancelled';
      }>;
      const outcome = recorded[0]?.outcome ?? 'departed';
      this.logger.log(
        `[KEY_DISTRIBUTION] departure outcome group=${groupId} user=${userId.slice(0, 8)} departure=${departure} ` +
          `outcome=${outcome} entitled=false recorded=${recorded.length > 0}`
      );
      return outcome;
    }
    await manager.query(RECORD_CANCELLED_SQL, [groupId, userId, departure]);
    const rows = (await manager.query(READ_OUTCOME_SQL, [groupId, userId, departure])) as Array<{
      outcome: 'departed' | 'cancelled';
    }>;
    const outcome = rows[0]?.outcome;
    if (outcome !== 'departed' && outcome !== 'cancelled') {
      this.logger.error(
        `[KEY_DISTRIBUTION] departure outcome UNREADABLE group=${groupId} user=${userId.slice(0, 8)} departure=${departure}`
      );
      throw new ServiceUnavailableException(channelAreaRefusal('DEPARTURE_OUTCOME_UNREADABLE'));
    }
    this.logger.log(
      `[KEY_DISTRIBUTION] departure outcome group=${groupId} user=${userId.slice(0, 8)} departure=${departure} outcome=${outcome}`
    );
    return outcome;
  }

  /** The cut of a salon's own group: none for a public salon, or one that has no group. */
  private channelCuts(channel: Channel, userIds: readonly string[]): DepartureCut[] {
    if (!channel.isPrivate || !channel.distributionGroupId) return [];
    return userIds.map((userId) => ({ scope: channelScope(channel.id), userId }));
  }

  /**
   * Asks chat-delivery for a salon's own distribution group (idempotent: the same salon gets the
   * same group back) and logs it. The ONE mint call, shared by a salon created private and by a flip
   * to private, which makes it under the salon's row lock.
   */
  private async mintSalonGroup(channelId: string): Promise<string> {
    const groupId = await createDistributionGroup(this.internalSecret, channelScope(channelId));
    this.logger.log(`[CHANNEL_GRAINE] group ready channel=${channelId} group=${groupId}`);
    return groupId;
  }

  /**
   * Gives a PRIVATE salon its own distribution group, or returns the one it already has.
   *
   * FOR A SALON CREATED PRIVATE, AND ALLOWED TO ABORT THE CREATION (`createChannel` is the only
   * caller). A salon marked private whose group could not be created is a salon whose seeds have
   * nowhere to go: the client would fall back to nothing, or worse, to the community's group - which
   * is the sharing this whole scope exists to end. The creation is unwound on failure (the same rule
   * `createWorkspace` and `hardDeleteWorkspace` follow).
   *
   * A flip of an EXISTING salon to private does NOT come through here: it mints inside
   * `updateChannelAccess`'s transaction, under the salon's row lock, so a retirement cannot
   * interleave. `willBePrivate` is the caller's intent, never a row read.
   *
   * Idempotent on the delivery side through a partial unique index, so a retry costs nothing.
   */
  private async ensureChannelDistributionGroup(
    channel: Channel,
    willBePrivate: boolean
  ): Promise<string> {
    if (!willBePrivate) {
      throw new Error(`ensureChannelDistributionGroup called for public channel ${channel.id}`);
    }
    const groupId = await this.mintSalonGroup(channel.id);
    if (channel.distributionGroupId !== groupId) {
      channel.distributionGroupId = groupId;
      // THE ONE COLUMN, never `save(channel)`: the copy was read outside any lock, and a save writes
      // back every column it differs on - a concurrent flip's `isPrivate` and allowlist included.
      await this.channelRepo.update({ id: channel.id }, { distributionGroupId: groupId });
    }
    return groupId;
  }

  /**
   * Tombstones a salon's own distribution group, when it stops being private or stops existing.
   *
   * Best-effort ON PURPOSE, unlike every other call in this file, and the asymmetry is the point: a
   * group left behind distributes seeds to a roster nobody consults any more, which is inert, while
   * refusing the archive over it would leave a salon nobody can delete. The line below is what
   * makes the leftover findable - the standing rule is that a swallowed branch logs.
   */
  private async retireChannelDistributionGroup(channel: Channel, reason: string): Promise<void> {
    if (!channel.distributionGroupId) return;
    const groupId = channel.distributionGroupId;
    this.logger.debug(
      `[CHANNEL_GRAINE] retiring group channel=${channel.id} group=${groupId} reason=${reason}`
    );
    try {
      // ONE ROW LOCK SERIALISES THIS WITH EVERY FLIP TO PRIVATE. This runs after the save's commit,
      // and another admin may make the salon private again meanwhile. That flip mints its group
      // UNDER THE SAME ROW LOCK (`updateChannelAccess`), so the two can never interleave: a flip
      // that locks first commits a private salon and this retirement sees it and keeps the group;
      // a retirement that locks first deletes the group and clears the column before the flip's
      // mint, which then mints a fresh one. The delete is idempotent, and a failure rolls the
      // transaction back with the column still naming the group, so the leftover stays findable.
      const retired = await this.memberRepo.manager.transaction(async (m) => {
        const rows: { isPrivate: boolean; distributionGroupId: string | null }[] = await m.query(
          `SELECT "isPrivate", "distributionGroupId" FROM channels WHERE id = $1 FOR UPDATE`,
          [channel.id]
        );
        const row = rows[0];
        if (!row || row.isPrivate || row.distributionGroupId !== groupId) return false;
        await deleteDistributionGroup(this.internalSecret, channelScope(channel.id));
        await m.query(`UPDATE channels SET "distributionGroupId" = NULL WHERE id = $1`, [
          channel.id,
        ]);
        await m.query(DELETE_GROUP_DEPARTURES_SQL, [[groupId]]);
        return true;
      });
      if (!retired) {
        this.logger.warn(
          `[CHANNEL_GRAINE] group NOT retired channel=${channel.id} group=${groupId} reason=${reason}: ` +
            `the salon is private again or names another group, the group is live`
        );
        return;
      }
      channel.distributionGroupId = null;
      this.logger.log(
        `[CHANNEL_GRAINE] group retired channel=${channel.id} group=${groupId} reason=${reason}`
      );
    } catch (e) {
      this.logger.error(
        `[CHANNEL_GRAINE] could NOT retire channel=${channel.id} group=${groupId} reason=${reason}: ` +
          `${e instanceof Error ? e.message : String(e)} - the group outlives its salon and must be reaped by hand`
      );
    }
  }

  /**
   * Announces a salon to the people a save just let in, so the grant routes them as well as name them.
   *
   * THE COUNTERPART {@link updateChannelAccess} NEVER HAD. That method computes who a save DROPS and
   * cuts them off one line later, and had no symmetric act for the people it ADDS - so entitlement
   * and routing were two events, one of which nobody ever sent. Every other grant in this file
   * publishes exactly this, immediately after the row changes, and for exactly this reason: the
   * client registers the salon on receipt and, when it is private, enters its distribution group
   * there and then. Without it a grant was a database row and nothing else until the recipient's
   * next full load.
   *
   * `invitedBy` and `joinedBy` ARE DELIBERATELY ABSENT. A receiving client writes an "X added Y"
   * system message into the transcript when both are present, and this is a settings-panel roster
   * edit rather than an invitation - carrying them would have written one line per member into the
   * transcript of a salon nobody had joined.
   */
  private async announceChannelAccessGranted(channel: Channel, userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    const workspace = await this.workspaceRepo.findOne({ where: { id: channel.workspaceId } });
    await this.announceSalonJoined(
      channel,
      {
        channelId: channel.id,
        channelName: channel.name,
        workspaceId: channel.workspaceId,
        workspaceSlug: workspace?.slug,
        workspaceName: workspace?.name,
        visibility: channel.isPrivate ? 'private' : 'public',
        // Orders this grant against a removal of the same salon (`announceSalonRemoval`), for the
        // people it names.
        accessRevision: channel.accessRevision,
        grantedUserIds: userIds,
      },
      userIds
    );
    this.logger.log(
      `[CHANNEL] access granted channel=${channel.id} private=${channel.isPrivate} ` +
        `announced=${userIds.length}`
    );
  }

  /**
   * The private salons of a community that name `userId` - what a departure from the community must
   * take them out of, roster and routing both.
   *
   * The community's own cut says nothing about these: each private salon has its own group and its
   * own routing rows, so a departure that only cut the community's would leave the leaver routed
   * every seed of every private salon they were in.
   *
   * THE ROSTER GOES TOO ({@link stripFromChannels}), and that is not tidiness. `allowedUsers` is the
   * authorization, so a leaver still named there would have private access restored the moment they
   * rejoined the community - and `reconcileDistributionGroupRoster` diffs the MLS tree against
   * exactly this list, so their leaf would be re-authorised at every reconciliation. The count is
   * logged even at zero - a sweep that reports nothing is a sweep nobody can tell ran.
   */
  private async heldPrivateChannels(
    workspaceId: string,
    userId: string,
    reason: DepartureReason
  ): Promise<Channel[]> {
    const normalised = userId.trim().toLowerCase();
    const privateChannels = await this.channelRepo.find({
      where: { workspaceId, isPrivate: true },
    });
    const held = privateChannels.filter((c) => rosterNames(c.allowedUsers, normalised));
    this.logger.log(
      `[CHANNEL_GRAINE] private salons to cut workspace=${workspaceId} user=${userId.slice(0, 8)} ` +
        `reason=${reason} salons=${held.length}/${privateChannels.length}`
    );
    return held;
  }

  /**
   * Adds `userId` to a PRIVATE salon's `allowedUsers`, on the row re-read `FOR UPDATE` in its own
   * transaction - never by saving a copy read earlier, which would write back an allowlist a
   * concurrent removal had already changed (the removed member restored with no seat).
   *
   * THE GRANTEE IS RE-CHECKED UNDER THE SAME TRANSACTION: their membership row is read `FOR UPDATE`
   * (and, given `requiredPermission`, the roles it names with a shared row lock), so a kick or a
   * demotion that committed since the caller's reads refuses the grant, and one still in flight waits
   * for it. A kick's roster write re-reads the community's private salons under its lock
   * ({@link removeFromWorkspace}), so a grant committed before it is seen there.
   *
   * A GRANT THAT ADDS THE GRANTEE FLOORS THEIR UNREAD COUNT at that instant
   * ({@link floorUnreadAtGrant}), in the same transaction as the allowlist write.
   *
   * @returns `granted` with the row as written, or why nothing was granted: the salon is `gone`,
   *   is `public` now, or the grantee is `not_member` / `not_allowed` any more
   */
  private async grantPrivateChannelAccess(
    channelId: string,
    userId: string,
    requiredPermission?: string
  ): Promise<
    | { outcome: 'granted'; channel: Channel }
    | { outcome: 'gone' | 'public' | 'not_member' | 'not_allowed' }
  > {
    const normalised = userId.trim().toLowerCase();
    const result = await this.memberRepo.manager.transaction(async (m) => {
      const locked = await m.getRepository(Channel).findOne({
        where: { id: channelId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) return { outcome: 'gone' as const };
      if (!locked.isPrivate) return { outcome: 'public' as const };
      // AN EXCLUSIVE LOCK, not a shared one: a grant that adds the grantee writes their row below
      // (the unread floor), and two grants of different salons to the same member, each holding a
      // shared lock and each upgrading it, are a deadlock Postgres resolves by aborting one.
      const member = await m.getRepository(ChannelMember).findOne({
        where: { workspaceId: locked.workspaceId, userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!member) return { outcome: 'not_member' as const };
      if (
        requiredPermission &&
        !(await this.permissionsOfMember(member, m)).includes(requiredPermission)
      ) {
        return { outcome: 'not_allowed' as const };
      }
      const allowed = locked.allowedUsers || [];
      if (!allowed.includes(normalised)) {
        locked.allowedUsers = [...allowed, normalised];
        // A NEW REVISION: a settings panel holding the list without this grantee must not save it.
        locked.accessRevision += 1;
        await m
          .getRepository(Channel)
          .update(
            { id: channelId },
            { allowedUsers: locked.allowedUsers, accessRevision: locked.accessRevision }
          );
        await this.floorUnreadAtGrant(m, channelId, [member.id], 'grant');
      }
      return { outcome: 'granted' as const, channel: locked };
    });
    if (result.outcome === 'public') {
      // Expected: an invitation asks the locked row what the salon is, and most salons are public.
      this.logger.debug(
        `[CHANNEL] grant skipped channel=${channelId} user=${userId.slice(0, 8)} outcome=public`
      );
    } else if (result.outcome !== 'granted') {
      this.logger.warn(
        `[CHANNEL] grant refused channel=${channelId} user=${userId.slice(0, 8)} outcome=${result.outcome}`
      );
    }
    return result;
  }

  /**
   * Raises each of `memberIds`' private `clearedMarks[channelId]` to NOW, inside the transaction `m`
   * that grants them the salon - so its unread count starts at the grant and its past is history to
   * read, not a backlog to clear (owner, 2026-11-16, principle 3 of `docs/principes.md`; the decision
   * is in `docs/wiki/frontend/modules/chat-unread-counts.md`).
   *
   * THE PRIVATE FLOOR, NEVER THE READ MARK: `readMarks` is the "Lu par" receipt the salon's members
   * see, and being handed a salon is not reading it ({@link clearWorkspaceUnread} raises the same
   * column for the same reason). `listUnreadCounts` already reads it, so no query changes.
   *
   * THE DATABASE'S CLOCK (`clock_timestamp()`), the clock that stamps every row's `createdAt`, so a
   * message posted after the grant can never fall under its floor by a skew between two machines.
   * AND ONE MILLISECOND BELOW IT: the count keeps a row when its WHOLE millisecond is above the
   * floor (`listUnreadCounts`), so a floor on the grant's own millisecond hid a row posted after the
   * grant within that millisecond. Below it, the worst case is a row of the past posted in that same
   * millisecond counted once - a badge too many, never a message hidden (principle 2 before 3).
   * Only ever raised, by the same `GREATEST` merge as {@link clearWorkspaceUnread}: a member who had
   * cleared further keeps it. A revoke leaves the mark; a re-grant raises it again.
   */
  private async floorUnreadAtGrant(
    m: EntityManager,
    channelId: string,
    memberIds: readonly string[],
    reason: 'grant' | 'access_rewrite'
  ): Promise<void> {
    if (memberIds.length === 0) return;
    await m.query(
      `UPDATE channel_members cm
          SET "clearedMarks" = cm."clearedMarks" || jsonb_build_object(
                $1::text,
                GREATEST(
                  floor(extract(epoch from clock_timestamp()) * 1000)::bigint - 1,
                  COALESCE((cm."clearedMarks" ->> $1::text)::bigint, 0)
                )
              )
        WHERE cm.id = ANY($2::uuid[])`,
      [channelId, [...memberIds]]
    );
    this.logger.debug(
      `[UNREAD] floor at grant channel=${channelId} members=${memberIds.length} reason=${reason}`
    );
  }

  /**
   * Deletes the mention entries of `userId` in every salon of the community they leave, through the
   * departure's transaction `m`: nothing about who named them outlives their membership
   * (`channel_unread_mentions`, migration 203). A private salon they lose is handled by
   * {@link stripFromChannels}.
   */
  private async dropMentionsOfLeaver(
    m: EntityManager,
    workspaceId: string,
    userId: string
  ): Promise<void> {
    const dropped: unknown[] = await m.query(
      `DELETE FROM channel_unread_mentions n
        USING channels ch
        WHERE ch.id = n."channelId" AND ch."workspaceId" = $1 AND n."userId" = $2
       RETURNING 1`,
      [workspaceId, userId]
    );
    this.logger.debug(
      `[UNREAD] mentions dropped at departure workspace=${workspaceId} user=${userId.slice(0, 8)} rows=${dropped.length}`
    );
  }

  /**
   * Deletes the mention entries of `userId` whose message the member's read mark or
   * private cleared mark has passed - the moment they stop being needed (migration 203; durable
   * state, no clock). Scoped to `channelIds` when given. BEST EFFORT and never thrown: the count
   * itself ignores a row at or below the mark, so a failed sweep leaves a row that is already inert,
   * and it is swept at the next advance; it is logged because a sweep that never works keeps what it
   * should have dropped.
   */
  private async sweepReadMentions(userId: string, channelIds?: readonly string[]): Promise<void> {
    try {
      const swept: unknown[] = await this.messageRepo.query(
        `DELETE FROM channel_unread_mentions n
          USING channels ch, channel_members cm
          WHERE n."userId" = $1
            AND ($2::uuid[] IS NULL OR n."channelId" = ANY($2::uuid[]))
            AND ch.id = n."channelId"
            AND cm."workspaceId" = ch."workspaceId" AND cm."userId" = n."userId"
            AND floor(extract(epoch from n."createdAt") * 1000)::bigint <= GREATEST(
                  COALESCE((cm."readMarks" ->> ch.id::text)::bigint, 0),
                  COALESCE((cm."clearedMarks" ->> ch.id::text)::bigint, 0)
                )
         RETURNING 1`,
        [userId, channelIds ? [...channelIds] : null]
      );
      this.logger.debug(
        `[UNREAD] mentions swept user=${userId.slice(0, 8)} salons=${channelIds?.length ?? 'all'} rows=${swept.length}`
      );
    } catch (err) {
      this.logger.warn(
        `[UNREAD] mention sweep failed user=${userId.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /**
   * Removes `userId` from each salon's `allowedUsers`, through the departure's transaction `m`.
   *
   * EACH ROW IS RE-READ `FOR UPDATE` before it is written. `channels` was read before the lock, and
   * saving that copy would write back an allowlist another request changed meanwhile - an add
   * granted in between would be lost. The caller's copy is brought up to date, since it goes on to
   * name the salon's audience.
   */
  private async stripFromChannels(
    m: EntityManager,
    channels: Channel[],
    userId: string
  ): Promise<void> {
    const normalised = userId.trim().toLowerCase();
    // The mentions of a salon the account can no longer read go with the access (migration 203).
    if (channels.length > 0) {
      await m.query(
        `DELETE FROM channel_unread_mentions WHERE "userId" = $1 AND "channelId" = ANY($2::uuid[])`,
        [userId, channels.map((c) => c.id)]
      );
    }
    for (const channel of channels) {
      const locked = await m.getRepository(Channel).findOne({
        where: { id: channel.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) {
        this.logger.warn(
          `[CHANNEL] salon gone before its roster write channel=${channel.id} user=${userId.slice(0, 8)}`
        );
        continue;
      }
      const before = locked.allowedUsers || [];
      locked.allowedUsers = before.filter((u) => u.trim().toLowerCase() !== normalised);
      // A NEW REVISION when the list changed: a settings panel still showing this user must not
      // rewrite a list that no longer names them as if nothing had happened. Unchanged, it stays.
      if (locked.allowedUsers.length !== before.length) locked.accessRevision += 1;
      await m.getRepository(Channel).save(locked);
      // THE WHOLE ACCESS FROM THE LOCKED ROW, never half of it: a caller answering this copy (the
      // per-member DELETE) would otherwise pair this revision with a visibility read before the lock.
      channel.isPrivate = locked.isPrivate;
      channel.writePolicy = locked.writePolicy;
      channel.allowedUsers = locked.allowedUsers;
      channel.accessRevision = locked.accessRevision;
    }
  }

  /**
   * Takes `userId` out of a community: its key group, every private salon naming them (roster and
   * group), and their membership row - one departure ({@link departDistributionGroups}). Shared by
   * leaving, being kicked and an account erasure, which are the same removal seen from three ends.
   *
   * A {@link DEPARTURE_SUPERSEDED} race is retried here, up to {@link DEPARTURE_ATTEMPTS} departures,
   * each reading the salons again; only a race that outlasts them reaches the caller.
   *
   * @param guard a check re-run under the community removal lock before the roster write (a kick's
   *   removal bound); a refusal there abandons the departure
   */
  private async removeFromWorkspace(
    workspaceId: string,
    userId: string,
    reason: DepartureReason,
    guard?: (m: EntityManager) => Promise<void>
  ): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.departFromWorkspace(workspaceId, userId, reason, guard);
        return;
      } catch (e) {
        if (!isDepartureSuperseded(e) || attempt >= DEPARTURE_ATTEMPTS) throw e;
        this.logger.warn(
          `[KEY_DISTRIBUTION] departure superseded, retrying workspace=${workspaceId} ` +
            `user=${userId.slice(0, 8)} reason=${reason} attempt=${attempt}/${DEPARTURE_ATTEMPTS}`
        );
      }
    }
  }

  /** One attempt of {@link removeFromWorkspace}: the salons read now, then one departure. */
  private async departFromWorkspace(
    workspaceId: string,
    userId: string,
    reason: DepartureReason,
    guard?: (m: EntityManager) => Promise<void>
  ): Promise<void> {
    const held = await this.heldPrivateChannels(workspaceId, userId, reason);
    const cuts: DepartureCut[] = [
      { scope: workspaceScope(workspaceId), userId },
      ...held.flatMap((c) => this.channelCuts(c, [userId])),
    ];
    await this.departDistributionGroups(cuts, reason, workspaceId, async (m) => {
      // THE PRIVATE SALONS ARE READ AGAIN, ROW-LOCKED, BEFORE THE GUARD. A guard reads member and
      // role rows (share-locked for a kick, updated for an erasure's successor), and a salon grant
      // (`grantPrivateChannelAccess`) locks the salon row before the member row: taking the salons
      // first here keeps one order everywhere - removal lock, salon rows, member rows - so the two
      // cannot each hold what the other waits on.
      //
      // And they are read again because `held` and its cuts came from a read before the lock: a
      // grant committed since names the user on a salon whose group this departure never cut, and
      // the strip below would leave them on its roster with no membership. Refused whole and
      // retryable; a grant still in flight waits for this transaction and then finds no membership.
      const normalised = userId.trim().toLowerCase();
      const heldIds = new Set(held.map((c) => c.id));
      const late = (
        await m.getRepository(Channel).find({
          where: { workspaceId, isPrivate: true },
          // ONE LOCK ORDER for salon rows, by id: a departure locking several must not cross another.
          order: { id: 'ASC' },
          lock: { mode: 'pessimistic_write' },
        })
      ).filter((c) => rosterNames(c.allowedUsers, normalised) && !heldIds.has(c.id));
      if (late.length > 0) {
        this.logger.warn(
          `[KEY_DISTRIBUTION] departure SUPERSEDED - granted a private salon since its read ` +
            `workspace=${workspaceId} user=${userId.slice(0, 8)} reason=${reason} salons=${late.length}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: DEPARTURE_SUPERSEDED,
          message: 'The departure could not be completed, retry.',
        });
      }
      if (guard) await guard(m);
      await this.stripFromChannels(m, held, userId);
      await this.dropMentionsOfLeaver(m, workspaceId, userId);
      await closeNicknameReportsOfLeaving(m, workspaceId, userId);
      await m.getRepository(ChannelMember).delete({ workspaceId, userId });
    });
  }

  /**
   * The precondition a community's deletion is given, asked inside a transaction `m` holding the
   * community removal lock - `before_external`, BEFORE anything outside this service is deleted,
   * and `final`, in the transaction that deletes the rows.
   *
   * `{ deletedBy }`: that member still holds `workspace.manage`, asked `before_external` only. Once
   * the key groups are deleted the decision is taken, and the rows must follow: refusing then would
   * leave a community whose key groups are gone. `nobody`: the last member has left (a community
   * with no members admits nobody, so that holds). `{ only }`: an erasure's account is the last
   * member and its doors were closed first ({@link closeCommunityOfLastMember}). Those two are asked
   * at both points; anyone else found there is a broken premise, logged at error and thrown, and
   * the rows are not deleted.
   */
  private async assertDeletionPremiseLocked(
    m: EntityManager,
    workspaceId: string,
    reason: string,
    premise: DeletionPremise,
    phase: 'before_external' | 'final'
  ): Promise<void> {
    if (typeof premise === 'object' && 'deletedBy' in premise) {
      if (phase === 'final') return;
      const actor = await m.getRepository(ChannelMember).findOne({
        where: { workspaceId, userId: premise.deletedBy },
      });
      const permissions = actor ? await this.permissionsOfMember(actor, m) : [];
      if (permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE)) return;
      this.logger.warn(
        `[WORKSPACE] hard delete REFUSED under the removal lock workspace=${workspaceId} ` +
          `reason=${reason} by=${premise.deletedBy.slice(0, 8)} - the right is no longer held`
      );
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_WORKSPACE,
          'Missing MANAGE_WORKSPACE permission'
        )
      );
    }
    const found = (await m.getRepository(ChannelMember).find({ where: { workspaceId } })).filter(
      (r) => premise === 'nobody' || r.userId !== premise.only
    );
    if (found.length === 0) return;
    this.logger.error(
      `[WORKSPACE] hard delete REFUSED under the removal lock workspace=${workspaceId} ` +
        `reason=${reason} unexpectedMembers=${found.length} - an admission reached a closed community`
    );
    throw new Error(`community ${workspaceId} gained members before its deletion`);
  }

  /**
   * Deletes a community and everything under it, for real, in one transaction.
   *
   * There is not ONE foreign key on `channel_workspaces` or `channels`, so nothing cascades and
   * every dependent table has to be named here in dependency order or it becomes orphan rows -
   * which is exactly what the 2026-08-17 purge had to do by hand.
   *
   * Every way a community ends comes through here: the last member leaving, the last member being
   * kicked, an account deletion that empties it, and - since 2026-08-18 - an admin deleting it
   * outright. One ending, one code path, so a table added to the list below is added for all four.
   * Attached media are left to the retention sweep, which collects them within its window once
   * nothing accesses them again.
   *
   * THE TRANSACTION OPENS WITH THE COMMUNITY REMOVAL LOCK ({@link COMMUNITY_REMOVAL_LOCK_SQL}), then
   * deletes salon rows before member rows - the order a departure and a salon grant take them in.
   * So an admission, a departure or a role change either commits before the deletion and is
   * deleted with the community, or waits and finds it gone; none can deadlock it.
   *
   * @param premise what must hold for the deletion, asked under the lock before the distribution
   *   groups are deleted; the membership half of it is asked again before the rows are
   *   ({@link assertDeletionPremiseLocked})
   */
  private async hardDeleteWorkspace(
    workspaceId: string,
    reason: string,
    premise: DeletionPremise
  ): Promise<void> {
    await this.withCommunityRemovalLock(workspaceId, (m) =>
      this.assertDeletionPremiseLocked(m, workspaceId, reason, premise, 'before_external')
    );

    const channels = await this.channelRepo.find({
      where: { workspaceId },
      select: { id: true, isPrivate: true, distributionGroupId: true },
    });
    const channelIds = channels.map((c) => c.id);

    // BEFORE the transaction, and allowed to abort it. The distribution group lives in another
    // service, so it cannot join the transaction; doing it afterwards as best-effort would turn a
    // failed call into an orphan group nothing names any more - the very shape of row the
    // 2026-08-17 purge had to find by hand. Failing here leaves the community intact and the whole
    // deletion retryable, which is the only outcome that stays reconcilable.
    await deleteDistributionGroup(this.internalSecret, workspaceScope(workspaceId));

    // EVERY PRIVATE SALON HAS ITS OWN, and the community's deletion says nothing about them. The
    // enumeration is here rather than a cascade because there is not one foreign key on `channels`
    // either - the same reason the transaction below names every table by hand.
    const privateGroups = channels.filter((c) => c.isPrivate && c.distributionGroupId);
    for (const channel of privateGroups) {
      await deleteDistributionGroup(this.internalSecret, channelScope(channel.id));
    }

    const workspace = await this.workspaceRepo.findOne({
      where: { id: workspaceId },
      select: { id: true, distributionGroupId: true, imageMediaId: true },
    });
    const groupIds = [
      workspace?.distributionGroupId,
      ...channels.map((c) => c.distributionGroupId),
    ].filter((g): g is string => !!g);

    await this.workspaceRepo.manager.transaction(async (mgr) => {
      await mgr.query(COMMUNITY_REMOVAL_LOCK_SQL, [workspaceId]);
      await this.assertDeletionPremiseLocked(mgr, workspaceId, reason, premise, 'final');
      if (groupIds.length > 0) await mgr.query(DELETE_GROUP_DEPARTURES_SQL, [groupIds]);
      await mgr.delete(ChannelMessage, { workspaceId });
      // The community's sealed state records: plaintext rows first, then the records (one lock order).
      await deleteCommunitySealedStateRecords(mgr, workspaceId);
      // SALON ROWS BEFORE MEMBERSHIP ROWS, the order a private-salon grant locks them in
      // (`grantPrivateChannelAccess`): the reverse is a deadlock cycle, and losing it here would
      // abort a deletion whose distribution groups are already gone.
      await mgr.delete(Channel, { workspaceId });
      await closeNicknameReportsOfLeaving(mgr, workspaceId);
      await mgr.delete(ChannelMember, { workspaceId });
      await mgr.delete(ChannelRole, { workspaceId });
      await mgr.delete(WorkspaceInvite, { workspaceId });
      await mgr.delete(Workspace, { id: workspaceId });
      // The community's image is owed a delete, in the same transaction (the outbox's drain checks
      // that nothing else cites it first).
      await queueMediaDeletes(
        mgr,
        this.logger,
        [workspace?.imageMediaId],
        'a community was deleted'
      );
    });

    this.logger.log(
      `[WORKSPACE] hard delete workspace=${workspaceId} channels=${channelIds.length} ` +
        `privateGroups=${privateGroups.length} reason=${reason}`
    );
  }

  /**
   * Takes an erased account out of every community it is in, repairing each one BEFORE removing it.
   * Called by the internal account-erasure route, which core-service's durable queue retries until
   * it succeeds.
   *
   * THE ORDER IS WHAT MAKES THE RETRY WORK. This used to delete every membership row first and
   * repair afterwards from a list captured in memory, swallowing a failed repair - so a community
   * whose repair failed was left without an admin, or empty, and the retry found no membership left
   * to point at it. Now, per community ({@link removeAccountFromOneWorkspace}), the account's row is
   * the LAST thing to go: the community is repaired, or deleted, under the removal lock in the same
   * transaction that deletes the row, and the account leaves through {@link removeFromWorkspace},
   * the same departure every other path takes, the community's key group and its private salons
   * included. A failure at any step leaves the row, so the next attempt starts that community over;
   * a repair that already happened is a no-op the second time. Failures are collected and THROWN
   * after every community has been tried, so one stuck community neither strands the others nor
   * reports success.
   *
   * This is the one path where the postcondition cannot be a refusal - the account is being
   * deleted and there is nothing left to refuse - so it is the one place a repair exists, and it
   * is deterministic rather than a heuristic:
   *  - the account is the last member: the community is deleted, exactly as if it had left;
   *  - members but no admin: the highest-priority remaining role holder is promoted, ties broken by
   *    the lowest user id. Deleting other people's community because one person deleted their
   *    account would be far worse, and leaving it ungoverned is the state everything else here
   *    exists to prevent.
   *
   * The private salons are cut by name because `allowedUsers` is a separate list from the
   * membership rows, and `reconcileDistributionGroupRoster` reads exactly that list, so a deleted
   * account left in it keeps an MLS leaf authorised forever.
   *
   * @returns the number of communities the account was taken out of.
   * @throws ServiceUnavailableException `ERASURE_WORKSPACE_REPAIR_FAILED` (503) when any failure was
   *   transport, 5xx or database: the queue classes it TRANSIENT and retries quietly.
   * @throws ConflictException `ERASURE_WORKSPACE_REPAIR_FAILED` (409) when every failure was a
   *   logical refusal: the queue classes it PERMANENT, so a human is told at once.
   */
  async removeAccountFromWorkspaces(deletedUserId: string): Promise<number> {
    const workspaceIds = [
      ...new Set(
        (
          await this.memberRepo.find({
            where: { userId: deletedUserId },
            select: { workspaceId: true },
          })
        ).map((m) => m.workspaceId)
      ),
    ];
    const failed: string[] = [];
    let transient = false;
    for (const workspaceId of workspaceIds) {
      try {
        await this.removeAccountFromOneWorkspace(workspaceId, deletedUserId);
      } catch (err) {
        failed.push(workspaceId);
        transient ||= isTransientFailure(err);
        this.logger.error(
          `[WORKSPACE] account removal failed workspace=${workspaceId} ` +
            `user=${deletedUserId.slice(0, 8)} - left for the erasure retry: ` +
            `${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    if (failed.length > 0) {
      const message = `account removal incomplete: ${failed.length}/${workspaceIds.length} communities failed`;
      // 503 when ANY failure was infrastructure (chat-delivery down, a database blip): the queue
      // retries it as transient. 409 only when every failure was a refusal no retry is expected to fix.
      if (transient) {
        throw new ServiceUnavailableException({
          ...refusalBody(503, ERASURE_WORKSPACE_REPAIR_FAILED, message),
          failedWorkspaces: failed,
        });
      }
      throw new ConflictException({
        ...refusalBody(409, ERASURE_WORKSPACE_REPAIR_FAILED, message),
        failedWorkspaces: failed,
      });
    }
    return workspaceIds.length;
  }

  /**
   * Tells each salon that a pin is gone because its message was erased with its author's account.
   * Every member's client keeps the pin set it loaded and updates it only from `channel.pin`, so
   * without this a phantom pin stays in the banner until the salon is reopened.
   *
   * After the erasure's transaction, so a pin is never announced gone while the row could still be
   * rolled back. A live notification, not state: a salon that cannot be told is logged, and its
   * members read the truth at the next open. Each salon in its own `try`.
   */
  async announceErasedPins(pins: Array<{ id: string; channelId: string }>): Promise<number> {
    let announced = 0;
    for (const { id, channelId } of pins) {
      try {
        const channel = await this.channelRepo.findOne({ where: { id: channelId } });
        if (!channel) continue;
        const audience = await this.channelAudience(channel);
        await this.redis.publishChannelEvent(
          'channel.pin',
          { channelId, messageId: id, pinned: false },
          audience
        );
        announced += 1;
      } catch (err) {
        this.logger.warn(
          `[CHANNEL] erased pin not announced channel=${channelId} message=${id} - its members ` +
            `see it gone at the next open: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    return announced;
  }

  /**
   * Takes the erased account `erasedUserId` out of one community, which either survives it - with an
   * admin - or is deleted with it.
   *
   * EVERY DECISION IS TAKEN UNDER THE REMOVAL LOCK, AND THE ACCOUNT'S ROW GOES LAST:
   *  - the account is the community's last member ({@link closeCommunityOfLastMember}, under the
   *    lock): its doors are closed and the community is deleted, the account's row with it. A
   *    deletion that fails leaves the row, so the erasure's retry finds the community again.
   *  - otherwise the account departs ({@link removeFromWorkspace}) with {@link promoteSuccessorAdmin}
   *    as its guard, so the successor is chosen and written in the transaction that deletes the
   *    account's row. When everyone else left meanwhile, the guard refuses the departure - the row
   *    stays - and the community is taken again from the top, now as its last member's.
   *
   * Each pass that starts over was caused by a membership change committed in between; after
   * {@link DEPARTURE_ATTEMPTS} of them the error is thrown, and the erasure queue retries it.
   */
  private async removeAccountFromOneWorkspace(
    workspaceId: string,
    erasedUserId: string
  ): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      if (await this.closeCommunityOfLastMember(workspaceId, erasedUserId)) {
        await this.hardDeleteWorkspace(workspaceId, 'account_deletion_left_no_members', {
          only: erasedUserId,
        });
        return;
      }
      try {
        await this.removeFromWorkspace(workspaceId, erasedUserId, 'account_deleted', async (m) => {
          if ((await this.promoteSuccessorAdmin(m, workspaceId, erasedUserId)) === 'no_members') {
            throw new ErasedAccountLeftAlone(workspaceId);
          }
        });
        return;
      } catch (e) {
        if (!(e instanceof ErasedAccountLeftAlone) || attempt >= DEPARTURE_ATTEMPTS) throw e;
        this.logger.warn(
          `[WORKSPACE] erasure departure refused - everyone else left meanwhile workspace=${workspaceId} ` +
            `user=${erasedUserId.slice(0, 8)} attempt=${attempt}/${DEPARTURE_ATTEMPTS} - taken again`
        );
      }
    }
  }

  /**
   * Under the removal lock: when `erasedUserId` is the community's only member, closes every door a
   * newcomer could come in by before the community is deleted - its invite links are deleted (an
   * accept finds no link) and the account's roles are emptied (a salon invitation is re-checked
   * against the inviter's roles under the same lock). The deletion that follows calls another
   * service first, outside the lock; with the doors closed, nobody can join in that window and be
   * deleted with the community. Idempotent, so a retried erasure passes here again.
   *
   * @returns true when the account is the only member and the doors are closed; false when anyone
   *   else is a member, and nothing was written
   */
  private async closeCommunityOfLastMember(
    workspaceId: string,
    erasedUserId: string
  ): Promise<boolean> {
    return this.withCommunityRemovalLock(workspaceId, async (m) => {
      const rows = await m.getRepository(ChannelMember).find({ where: { workspaceId } });
      if (rows.some((r) => r.userId !== erasedUserId)) return false;
      await m.getRepository(WorkspaceInvite).delete({ workspaceId });
      await m
        .getRepository(ChannelMember)
        .update({ workspaceId, userId: erasedUserId }, { roleIds: [] });
      this.logger.log(
        `[WORKSPACE] erased account is the last member, community closed before its deletion ` +
          `workspace=${workspaceId} user=${erasedUserId.slice(0, 8)} rows=${rows.length}`
      );
      return true;
    });
  }

  /**
   * The promotion half of an erasure's repair, run as its departure guard inside the community
   * removal lock on `m`, after the departure locked its salon rows and before the account's row is
   * deleted in the same transaction. The member and role rows are read with no row lock: the
   * removal lock serialises every departure and role change. The leaving account is excluded, and
   * the successor is written as ONE column update of its row - never a save, which would insert a
   * membership deleted since the read. Nothing here calls another service.
   *
   * `no_admin_role` lets the departure go on: no role carries `workspace.manage`, so the leaving
   * account was no admin and its departure changes nothing about who governs. That community was
   * ungoverned before the erasure, a fault this path reports at error and cannot repair.
   *
   * @returns `no_members` when nobody else is left (the caller refuses the departure and deletes
   *   the community instead), `governed` when another admin exists, `no_admin_role` when no role
   *   can be granted, `promoted` otherwise.
   */
  private async promoteSuccessorAdmin(
    m: EntityManager,
    workspaceId: string,
    leavingUserId: string
  ): Promise<'no_members' | 'governed' | 'no_admin_role' | 'promoted'> {
    const memberRows = m.getRepository(ChannelMember);
    const members = (await memberRows.find({ where: { workspaceId } })).filter(
      (r) => r.userId !== leavingUserId
    );
    if (members.length === 0) {
      this.logger.log(
        `[WORKSPACE] successor search found nobody left workspace=${workspaceId} reason=account_deletion`
      );
      return 'no_members';
    }

    const roles = await m.getRepository(ChannelRole).find({ where: { workspaceId } });
    const adminRoles = roles.filter((r) =>
      r.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE)
    );
    const adminRoleIds = new Set(adminRoles.map((r) => r.id));
    if (members.some((r) => (r.roleIds ?? []).some((id) => adminRoleIds.has(id)))) {
      this.logger.log(
        `[WORKSPACE] successor not needed, an admin remains workspace=${workspaceId} reason=account_deletion`
      );
      return 'governed';
    }
    const adminRole = adminRoles.sort((a, b) => b.priority - a.priority)[0];
    if (!adminRole) {
      // Nothing to promote anyone INTO. Reported rather than swallowed: a community whose roles no
      // longer include MANAGE_WORKSPACE is a data fault this route cannot fix by itself.
      this.logger.error(
        `[WORKSPACE] cannot promote a successor workspace=${workspaceId} - no role carries MANAGE_WORKSPACE`
      );
      return 'no_admin_role';
    }

    // RANK FIRST, then what the roles grant, then the user id. Priority keeps a Moderateur above a
    // custom role; every custom role ranks just above the base role, so among those
    // ties the number of distinct permissions held decides, and the user id leaves nothing to chance.
    const byId = new Map(roles.map((r) => [r.id, r]));
    const powerOf = (row: ChannelMember): number =>
      new Set((row.roleIds ?? []).flatMap((id) => byId.get(id)?.permissions ?? [])).size;
    const rankOf = (row: ChannelMember): number =>
      Math.max(0, ...(row.roleIds ?? []).map((id) => byId.get(id)?.priority ?? 0));
    const successor = members
      .slice()
      .sort(
        (a, b) =>
          rankOf(b) - rankOf(a) || powerOf(b) - powerOf(a) || a.userId.localeCompare(b.userId)
      )[0];

    const updated = await memberRows.update({ id: successor.id }, { roleIds: [adminRole.id] });
    if (updated.affected !== 1) {
      // Every departure, role change and community deletion holds the removal lock this
      // transaction holds, so this is a broken premise: the departure is
      // abandoned, and the erasure's retry takes the community again.
      this.logger.error(
        `[WORKSPACE] successor row NOT updated under the removal lock workspace=${workspaceId} user=${successor.userId.slice(0, 8)} affected=${updated.affected ?? 'unknown'}`
      );
      throw new Error(`successor membership not updated in workspace ${workspaceId}`);
    }
    this.logger.warn(
      `[WORKSPACE] promoted a successor admin workspace=${workspaceId} user=${successor.userId.slice(0, 8)} role=${adminRole.id} members=${members.length} reason=account_deletion`
    );
    return 'promoted';
  }

  constructor(
    @InjectRepository(Workspace) private readonly workspaceRepo: Repository<Workspace>,
    @InjectRepository(Channel) private readonly channelRepo: Repository<Channel>,
    @InjectRepository(ChannelRole) private readonly roleRepo: Repository<ChannelRole>,
    @InjectRepository(ChannelMember) private readonly memberRepo: Repository<ChannelMember>,
    @InjectRepository(ChannelMessage) private readonly messageRepo: Repository<ChannelMessage>,
    @InjectRepository(WorkspaceInvite)
    private readonly inviteRepo: Repository<WorkspaceInvite>,
    private readonly redis: RedisService,
    /**
     * The media service's purge of a moderated salon reel (reels-in-chat 15.4). Injected by Nest in
     * every running service; optional only so a spec that builds this class by hand and never
     * deletes a reel need not pass one - and its absence at a purge is logged at ERROR.
     */
    private readonly chatReelMedia?: ChatReelMediaClient
  ) {}

  // ================= INVITES (shareable community links) =================

  /**
   * True when the actor holds a workspace permission allowing invite-link creation. GIVEN `m`, a
   * transaction holding the community removal lock, the actor's row is read through it and their
   * role rows share-locked, so the answer holds when the link is written.
   */
  private async actorCanInvite(
    workspaceId: string,
    actorUserId: string,
    m?: EntityManager
  ): Promise<boolean> {
    const member = await (m ? m.getRepository(ChannelMember) : this.memberRepo).findOne({
      where: { workspaceId, userId: actorUserId },
    });
    if (!member) return false;
    const permissions = await this.permissionsOfMember(member, m);
    return (
      permissions.includes(CHANNEL_PERMISSIONS.INVITE_MEMBERS) ||
      permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE)
    );
  }

  /** Whether an invite is still usable (not revoked/expired/exhausted). */
  private inviteIsValid(invite: WorkspaceInvite): boolean {
    if (invite.revoked) return false;
    if (invite.expiresAt && invite.expiresAt.getTime() < Date.now()) return false;
    if (invite.maxUses != null && invite.uses >= invite.maxUses) return false;
    return true;
  }

  /**
   * The community's base role - its lowest-priority role, "Membre" - which is what joining grants.
   * THE ONLY definition: an invite link grants it, and an invitation may grant it whoever sent it.
   */
  private baseMemberRole(roles: readonly ChannelRole[]): ChannelRole | null {
    return roles.slice().sort((a, b) => a.priority - b.priority)[0] ?? null;
  }

  /** Revokes a set of invites in one statement through `repo`, saying how many and why. */
  private async revokeInvites(
    repo: Repository<WorkspaceInvite>,
    invites: WorkspaceInvite[],
    reason: string
  ): Promise<void> {
    if (invites.length === 0) return;
    await repo.update({ id: In(invites.map((i) => i.id)) }, { revoked: true });
    this.logger.log(`[INVITE] revoked count=${invites.length} reason=${reason}`);
  }

  /** The shape of an invite the UI needs: the token plus the bounds it was minted with. */
  private toInviteDto(invite: WorkspaceInvite): WorkspaceInviteDto {
    return {
      token: invite.token,
      expiresAt: invite.expiresAt ? invite.expiresAt.toISOString() : null,
      maxUses: invite.maxUses,
      uses: invite.uses,
    };
  }

  /**
   * Returns THE community's invite link, minting one if it has none.
   * Requires the actor to hold INVITE_USERS or MANAGE_WORKSPACE in the workspace.
   *
   * There used to be no "the". This documented itself as "creates (or returns)" and only ever
   * created, while the UI called it on every click - so one member minted 3 valid tokens for the
   * same community in 59 seconds, of which one was ever used. Revoking the link you shared revoked
   * nothing, because the other two still worked and nobody knew they existed. A community now has
   * at most ONE live invite, which makes "the link" an object a human can reason about.
   *
   * `rotate` is the only way to get a new token: it revokes whatever is live and mints its
   * replacement. Without it the existing link is returned unchanged, bounds included, so opening
   * the panel never silently invalidates what somebody already shared.
   *
   * `expiresAt` and `maxUses` were honoured by {@link inviteIsValid} all along and simply never
   * surfaced - all 10 live invites on prod carried NULL for both, so every link ever shared was
   * eternal and unlimited.
   */
  async createWorkspaceInvite(
    workspaceId: string,
    actorUserId: string,
    opts?: { expiresAt?: string | null; maxUses?: number | null; rotate?: boolean }
  ): Promise<WorkspaceInviteDto> {
    const workspace = await this.workspaceRepo.findOne({
      where: { id: workspaceId },
    });
    if (!workspace)
      throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));
    if (!(await this.actorCanInvite(workspaceId, actorUserId))) {
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.INVITE_MEMBERS,
          'Missing INVITE_USERS permission'
        )
      );
    }

    // THE LINK IS READ AND WRITTEN UNDER THE COMMUNITY REMOVAL LOCK, after the actor's right is asked
    // again there: a link is a door, and the read above cannot see a departure or a role change of
    // the actor committing after it. An erasure that closed the community emptied its account's
    // roles under the same lock, so that re-read is what refuses the link then.
    return this.withCommunityRemovalLock(workspaceId, async (m) => {
      if (!(await this.actorCanInvite(workspaceId, actorUserId, m))) {
        this.logger.warn(
          `[INVITE] REFUSED under the removal lock - the actor may no longer invite workspace=${workspaceId} by=${actorUserId.slice(0, 8)}`
        );
        throw new ForbiddenException(
          permissionMissingRefusal(
            CHANNEL_PERMISSIONS.INVITE_MEMBERS,
            'Missing INVITE_USERS permission'
          )
        );
      }
      // Redundant defence: the actor's own row was just found under the lock, so the community has
      // a member. Kept so a link is never written for an empty community whatever the right says.
      await this.assertCommunityHasMembersLocked(m, workspaceId, 'invite_link');
      const invites = m.getRepository(WorkspaceInvite);

      const live = (await invites.find({ where: { workspaceId, revoked: false } }))
        .filter((i) => this.inviteIsValid(i))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

      if (!opts?.rotate && live.length > 0) {
        // Several may still be live from before this rule. The most recent is the one a human most
        // plausibly shared last; the rest are revoked so the singular becomes true again.
        await this.revokeInvites(invites, live.slice(1), 'superseded_by_newest');
        return this.toInviteDto(live[0]);
      }

      const expiresAt = this.parseInviteExpiry(opts?.expiresAt);
      const maxUses = this.parseInviteMaxUses(opts?.maxUses);
      await this.revokeInvites(invites, live, 'rotated');

      const saved = await invites.save(
        invites.create({
          workspaceId,
          token: crypto.randomBytes(18).toString('base64url'),
          createdBy: actorUserId,
          expiresAt,
          maxUses,
          uses: 0,
          revoked: false,
        })
      );
      this.logger.log(
        `[INVITE] created workspace=${workspaceId} by=${actorUserId.slice(0, 8)} expiresAt=${expiresAt?.toISOString() ?? 'never'} maxUses=${maxUses ?? 'unlimited'} replaced=${live.length}`
      );
      return this.toInviteDto(saved);
    });
  }

  /**
   * Validates an expiry sent by a client. A date the server cannot parse, or one already in the
   * past, is refused rather than stored: `inviteIsValid` would treat an unparseable Date as expired
   * and the caller would be handed a token that is dead on arrival, with nothing saying why.
   */
  private parseInviteExpiry(raw?: string | null): Date | null {
    if (!raw) return null;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'INVITE_EXPIRY_INVALID',
        message: 'expiresAt is not a valid date',
      });
    }
    if (parsed.getTime() <= Date.now()) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'INVITE_EXPIRY_IN_THE_PAST',
        message: 'expiresAt is already in the past',
      });
    }
    return parsed;
  }

  /** Validates a use cap. Zero or negative would mint a link nobody can ever use. */
  private parseInviteMaxUses(raw?: number | null): number | null {
    if (raw === undefined || raw === null) return null;
    if (!Number.isInteger(raw) || raw < 1) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'INVITE_MAX_USES_INVALID',
        message: 'maxUses must be a positive integer',
      });
    }
    return raw;
  }

  /** Public-ish preview of an invite (community name/image) shown before the user joins. */
  async getWorkspaceInvitePreview(token: string): Promise<{
    valid: boolean;
    workspaceName: string | null;
    workspaceSlug: string | null;
    imageMediaId: string | null;
  }> {
    const invite = await this.inviteRepo.findOne({ where: { token } });
    if (!invite || !this.inviteIsValid(invite)) {
      return { valid: false, workspaceName: null, workspaceSlug: null, imageMediaId: null };
    }
    const ws = await this.workspaceRepo.findOne({
      where: { id: invite.workspaceId },
    });
    if (!ws) return { valid: false, workspaceName: null, workspaceSlug: null, imageMediaId: null };
    return {
      valid: true,
      workspaceName: ws.name,
      workspaceSlug: ws.slug,
      imageMediaId: ws.imageMediaId,
    };
  }

  /**
   * Joins the caller into the invite's community: adds a workspace member with the base role.
   * The client obtains its seeds from the distribution group and the members who answer, once it
   * loads the workspace (the server holds no channel key).
   *
   * `admissionVoucher` is the proof the joiner built from the link's fragment (channel-encryption
   * section 25): what lets a member hand them the community's past. It is stored on the membership
   * row, and on the row a member ALREADY has when they follow a newer link - that is how somebody
   * who joined through a link without a fragment is given a proof afterwards. A link without one
   * still admits; it just gives no past.
   */
  async acceptWorkspaceInvite(
    token: string,
    userId: string,
    rawVoucher?: unknown
  ): Promise<{ workspaceSlug: string; workspaceId: string; alreadyMember: boolean }> {
    const admissionVoucher = narrowAdmissionVoucher(rawVoucher);
    const invite = await this.inviteRepo.findOne({ where: { token } });
    if (!invite || !this.inviteIsValid(invite)) {
      throw new NotFoundException(
        communityRefusal(WORKSPACE_INVITE_INVALID, 'Invalid or expired invitation.')
      );
    }
    // Links outlive the community they point at: an invite to a deleted community must not
    // resurrect it for the joiner.
    const ws = await this.workspaceRepo.findOne({
      where: { id: invite.workspaceId },
    });
    if (!ws)
      throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));

    // A link outlives the membership that minted it. Joining a community nobody belongs to any more
    // would produce the one state nothing can repair from inside - members, and no admin among
    // them - out of a forwarded URL. Leaving now deletes such a community outright, but account
    // deletion still removes membership rows directly (`internal.controller`), so this is a live
    // guard rather than a leftover.
    const memberIdsBeforeJoin = await this.getWorkspaceMemberIds(ws.id);
    if (memberIdsBeforeJoin.length === 0) {
      this.logger.warn(`[INVITE] refused - workspace=${ws.id} has no members left`);
      throw new NotFoundException({
        statusCode: 404,
        code: 'WORKSPACE_HAS_NO_MEMBERS',
        message: 'This community no longer exists.',
      });
    }

    const existing = await this.memberRepo.findOne({
      where: { workspaceId: ws.id, userId },
    });
    if (existing) {
      // The joiner's OWN proof, so a newer one replaces an older one: it is about nobody else.
      if (admissionVoucher) {
        await this.memberRepo.update({ id: existing.id }, { admissionVoucher });
        this.logger.log(
          `[INVITE] admission voucher stored for an existing member workspace=${ws.id} user=${userId.slice(0, 8)}`
        );
      }
      return { workspaceSlug: ws.slug, workspaceId: ws.id, alreadyMember: true };
    }
    // A link never seats a review account among members, nor a member among review accounts.
    if (await this.communityCrossesCohortLogged(ws.id, userId)) {
      throw new ReviewCohortBoundaryException('This community cannot be joined.');
    }

    const roles = await this.roleRepo.find({ where: { workspaceId: ws.id } });
    const baseRole = this.baseMemberRole(roles);

    // COUNTING THE USE IS WHAT ADMITS, in ONE statement that carries the bound. The read above is a
    // preview only; the bound is decided here. The conditional UPDATE takes the invite's row lock, so a concurrent
    // accept waits for this one and then re-evaluates the WHERE against the committed count - and
    // the member is written in the same transaction, so a refused claim leaves nobody behind.
    //
    // AND THE ADMISSION RUNS UNDER THE COMMUNITY REMOVAL LOCK, asking again that the community still
    // has members: the read above cannot see a last member's departure committing after it.
    const claimed = await this.inviteRepo.manager.transaction(async (tx) => {
      await tx.query(COMMUNITY_REMOVAL_LOCK_SQL, [ws.id]);
      await this.assertCommunityHasMembersLocked(tx, ws.id, 'invite_link');
      const [won]: [{ id: string }[], number] = await tx.query(
        `UPDATE workspace_invites
            SET uses = uses + 1
          WHERE id = $1
            AND revoked = false
            AND ("expiresAt" IS NULL OR "expiresAt" >= now())
            AND ("maxUses" IS NULL OR uses < "maxUses")
      RETURNING id`,
        [invite.id]
      );
      if (won.length === 0) return false;
      const members = tx.getRepository(ChannelMember);
      await members.save(
        members.create({
          workspaceId: ws.id,
          userId,
          roleIds: baseRole ? [baseRole.id] : [],
          admissionVoucher,
        })
      );
      return true;
    });
    if (!claimed) {
      this.logger.warn(
        `[INVITE] refused - claim matched no row (exhausted, revoked or expired meanwhile) workspace=${ws.id} user=${userId.slice(0, 8)}`
      );
      throw new NotFoundException(
        communityRefusal(WORKSPACE_INVITE_INVALID, 'Invalid or expired invitation.')
      );
    }

    // Notify connected clients (the joining user's devices + existing members) to refresh.
    const repChannel = await this.channelRepo.findOne({
      where: { workspaceId: ws.id, isPrivate: false },
    });
    if (repChannel) {
      const memberIds = await this.getWorkspaceMemberIds(ws.id);
      await this.announceSalonJoined(
        repChannel,
        {
          channelId: repChannel.id,
          channelName: repChannel.name,
          workspaceId: ws.id,
          workspaceSlug: ws.slug,
          workspaceName: ws.name,
          visibility: 'public',
          roleName: baseRole?.name ?? 'Membre',
          joinedBy: userId,
        },
        memberIds
      );
    }
    this.logger.log(
      `[INVITE] accepted workspace=${ws.id} user=${userId.slice(0, 8)} voucher=${admissionVoucher ? 'yes' : 'no'}`
    );
    return { workspaceSlug: ws.slug, workspaceId: ws.id, alreadyMember: false };
  }

  /**
   * Get all user IDs in a workspace for event broadcasting.
   */
  private async getWorkspaceMemberIds(workspaceId: string): Promise<string[]> {
    const members = await this.memberRepo.find({ where: { workspaceId } });
    return members.map((m) => m.userId);
  }

  /**
   * Of the Graine sessions a device holds, which ones this server still has messages for.
   *
   * THE SEEDS' RETENTION WINDOW IS THIS ONE, DERIVED - never a second clock on the device. A seed
   * whose messages are gone is the keys to something that no longer exists: unbounded, and pure
   * liability. But a device cannot know when a message was deleted, and giving it its own one-year
   * timer would be a second copy of a number that lives here - which is precisely the shape that
   * drifts, and would strip the seed of a PINNED message the sweep deliberately kept.
   *
   * Answers only about ids the caller submitted, and only from the communities it belongs to. A
   * session id is opaque and unique across senders, so the reply reveals nothing the caller did not
   * already hold: it learns whether ITS OWN seed is still worth keeping, and nothing about anyone
   * else's. An id the caller does not belong to is simply absent from the answer, indistinguishable
   * from one that has expired - there is no membership oracle here.
   *
   * @param userId the asking account, from `x-user-id`
   * @param sessionIds sessions the device holds; anything beyond {@link MAX_LIVE_SESSION_QUERY} is
   *   refused rather than silently truncated, since a truncated answer reads as "these are dead"
   * @returns the subset still named by at least one stored message
   */
  async liveGraineSessions(userId: string, sessionIds: string[]): Promise<string[]> {
    if (sessionIds.length === 0) return [];
    if (sessionIds.length > MAX_LIVE_SESSION_QUERY) {
      throw new BadRequestException(
        channelAreaRefusal(
          'LIVE_SESSION_IDS_TOO_MANY',
          `At most ${MAX_LIVE_SESSION_QUERY} session ids per request, got ${sessionIds.length}`
        )
      );
    }

    const memberships = await this.memberRepo.find({
      where: { userId },
      select: { workspaceId: true },
    });
    if (memberships.length === 0) return [];
    const workspaceIds = [...new Set(memberships.map((m) => m.workspaceId))];

    const rows: { senderSessionId: string }[] = await this.messageRepo
      .createQueryBuilder('m')
      .select('DISTINCT m."senderSessionId"', 'senderSessionId')
      .where('m."senderSessionId" IN (:...sessionIds)', { sessionIds })
      .andWhere('m."workspaceId" IN (:...workspaceIds)', { workspaceIds })
      .getRawMany();

    const live = rows.map((r) => r.senderSessionId);
    this.logger.debug(
      `[GRAINE] liveGraineSessions user=${userId.slice(0, 8)} asked=${sessionIds.length} live=${live.length}`
    );
    return live;
  }

  // ================= WORKSPACES =================

  /** Creates a workspace with default Administrateur/Modérateur/Membre roles, adds the creator as admin, and creates a public default salon (`DEFAULT_CHANNEL_NAME`). */
  /**
   * Returns a workspace slug guaranteed free of collisions with existing communities.
   * Communities may share a display name, but `channel_workspaces.slug`
   * has a unique constraint and is used for URL lookups, so a numeric suffix (`-2`, `-3`, …)
   * is appended when the requested slug is already taken.
   */
  private async ensureUniqueWorkspaceSlug(base: string): Promise<string> {
    let candidate = base;
    for (let suffix = 2; ; suffix++) {
      const existing = await this.workspaceRepo.findOne({ where: { slug: candidate } });
      if (!existing) return candidate;
      candidate = `${base}-${suffix}`;
    }
  }

  /**
   * Refuses a creation past what one account may create in an hour or hold in all. Both are
   * COUNTED FROM THE TABLE, so the answer is the same on every replica and after a deploy.
   *
   * @throws HttpException 429 `COMMUNITY_CREATION_RATE`, or ForbiddenException
   *   `COMMUNITY_OWNED_LIMIT`
   */
  private async assertMayCreateCommunity(userId: string): Promise<void> {
    const by = userId.slice(0, 8);
    const lastHour = await this.workspaceRepo.count({
      where: { createdBy: userId, createdAt: MoreThan(new Date(Date.now() - 60 * 60_000)) },
    });
    if (lastHour >= COMMUNITY_CREATIONS_PER_HOUR) {
      this.logger.warn(
        `[WORKSPACE] create REFUSED by=${by} - ${lastHour} created in the last hour`
      );
      throw new HttpException(
        {
          statusCode: 429,
          code: 'COMMUNITY_CREATION_RATE',
          message: 'Too many communities created in the last hour',
        },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    const owned = await this.workspaceRepo.count({ where: { createdBy: userId } });
    if (owned >= this.communityOwnedMax) {
      this.logger.warn(
        `[WORKSPACE] create REFUSED by=${by} - holds ${owned} of ${this.communityOwnedMax} communities`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: 'COMMUNITY_OWNED_LIMIT',
        message: `An account may hold ${this.communityOwnedMax} communities at most`,
      });
    }
  }

  async createWorkspace(input: CreateWorkspaceDto) {
    // Both are judged before anything is read or written, and it is the judged values that are
    // logged and stored.
    const name = validateCommunityName(input.name);
    const askedSlug = validateCommunitySlug(input.slug);
    await this.assertMayCreateCommunity(input.createdBy);
    const slug = await this.ensureUniqueWorkspaceSlug(askedSlug);
    this.logger.log(
      `[WORKSPACE] create nameChars=${Array.from(name).length} by=${input.createdBy.slice(0, 8)}`
    );
    const ws = this.workspaceRepo.create({
      name,
      slug,
      createdBy: input.createdBy,
    });
    const savedWs = await this.workspaceRepo.save(ws);

    // THE DISTRIBUTION GROUP IS CREATED WITH THE COMMUNITY, NOT ON FIRST USE. A community whose
    // seeds have nowhere to travel is a community whose salons cannot be encrypted, so this is not
    // a decoration that may degrade: it fails the creation. The row is unwound first, because a
    // half-created community would hold its slug hostage while being unusable, and the migration
    // to Graine is a clean cut - there is no population of older communities to be gentle with.
    try {
      savedWs.distributionGroupId = await createDistributionGroup(
        this.internalSecret,
        workspaceScope(savedWs.id)
      );
      await this.workspaceRepo.save(savedWs);
    } catch (e) {
      await this.workspaceRepo.delete({ id: savedWs.id });
      this.logger.error(
        `[WORKSPACE] create ROLLED BACK workspace=${savedWs.id} - no distribution group: ${e instanceof Error ? e.message : String(e)}`
      );
      throw e;
    }
    this.logger.log(
      `[WORKSPACE] distribution group workspace=${savedWs.id} group=${savedWs.distributionGroupId}`
    );

    const adminRole = this.roleRepo.create({
      workspaceId: savedWs.id,
      name: 'Administrateur',
      priority: 100,
      permissions: DEFAULT_ADMIN_PERMISSIONS as string[],
    });
    const savedAdminRole = await this.roleRepo.save(adminRole);

    const moderatorRole = this.roleRepo.create({
      workspaceId: savedWs.id,
      name: 'Modérateur',
      priority: 50,
      permissions: DEFAULT_MODERATOR_PERMISSIONS as string[],
    });
    await this.roleRepo.save(moderatorRole);

    const memberRole = this.roleRepo.create({
      workspaceId: savedWs.id,
      name: 'Membre',
      priority: 10,
      permissions: DEFAULT_MEMBER_PERMISSIONS as string[],
    });
    await this.roleRepo.save(memberRole);

    const adminMember = this.memberRepo.create({
      workspaceId: savedWs.id,
      userId: input.createdBy,
      roleIds: [savedAdminRole.id],
      sortOrder: await this.nextMemberSortOrder(input.createdBy, this.memberRepo),
    });
    await this.memberRepo.save(adminMember);

    const generalChannel = this.channelRepo.create({
      workspaceId: savedWs.id,
      name: DEFAULT_CHANNEL_NAME,
      isPrivate: false,
      sortOrder: 0,
    });
    await this.channelRepo.save(generalChannel);

    // THE CREATOR'S STANDING IS DERIVED FROM THE ROLE JUST SEEDED, through the same predicates the
    // listing uses - never written out as literals. This answer used to name `viewerCanManage` and
    // `viewerCanManageChannels` and omit `viewerCanModerate`, so the client took the creator for a
    // plain member until the next listing: no "Epingler" and no close on another member's poll in
    // the community they had just made, until a reload (Mi 9T reading of `v1.2.6-alpha.1`).
    const creatorPermissions = savedAdminRole.permissions;
    const standing = {
      viewerCanManage: creatorPermissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE),
      viewerCanModerate: roleGrantsModeration(creatorPermissions),
      viewerCanManageChannels: roleGrantsChannelManagement(creatorPermissions),
    };
    this.logger.log(
      `[WORKSPACE] creator standing workspace=${savedWs.id} manage=${standing.viewerCanManage} moderate=${standing.viewerCanModerate} manageChannels=${standing.viewerCanManageChannels}`
    );
    return { ...savedWs, ...standing };
  }

  /**
   * Establishes that `userId` belongs to a live community, and returns it.
   *
   * The single gate in front of everything Graine: the GroupInfo it guards IS the capability to
   * enter the distribution group and read every seed on it, so this decides who may hold one. It
   * lives here because `channel_workspace_members` lives here - chat-delivery cannot answer this
   * question about a table it does not own, and would have had to ask anyway.
   */
  private async assertWorkspaceMember(workspaceId: string, userId: string): Promise<Workspace> {
    const workspace = await this.workspaceRepo.findOne({
      where: { id: workspaceId },
    });
    if (!workspace)
      throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));

    if (!(await this.isWorkspaceMember(workspaceId, userId))) {
      this.logger.warn(
        `[DISTRIBUTION_GROUP] refused workspace=${workspaceId} user=${userId.slice(0, 8)} - not a member`
      );
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    }
    return workspace;
  }

  /**
   * The membership half of {@link assertWorkspaceMember}, shared with {@link isDistributionGroupEntitled}.
   * A row across the review cohort's boundary from the community's creator entitles nothing: a row
   * written before the rule must not open the key group (`review-cohort-community.ts`).
   */
  private async isWorkspaceMember(workspaceId: string, userId: string): Promise<boolean> {
    if (!(await this.memberRepo.findOne({ where: { workspaceId, userId } }))) return false;
    return !(await this.acrossCommunityCreatorLogged(workspaceId, userId));
  }

  /** {@link communityIsAcrossReviewCohortFor}, logged when it refuses. */
  private async acrossCommunityCreatorLogged(
    workspaceId: string,
    userId: string
  ): Promise<boolean> {
    if (!(await communityIsAcrossReviewCohortFor(this.memberRepo.manager, workspaceId, userId))) {
      return false;
    }
    this.logger.warn(
      `[REVIEW_COHORT] workspace=${workspaceId} user=${userId.slice(0, 8)}: a roster row across the review cohort's boundary entitles nothing`
    );
    return true;
  }

  /** {@link communityCrossesReviewCohortFor}, logged when it refuses. */
  private async communityCrossesCohortLogged(
    workspaceId: string,
    userId: string
  ): Promise<boolean> {
    if (!(await communityCrossesReviewCohortFor(this.memberRepo.manager, workspaceId, userId))) {
      return false;
    }
    this.logger.log(
      `[REVIEW_COHORT] workspace=${workspaceId} user=${userId.slice(0, 8)}: across the review cohort's boundary`
    );
    return true;
  }

  /** The access half of {@link assertChannelReader}, shared with {@link isDistributionGroupEntitled}. */
  private async isChannelReader(channel: Channel, userId: string): Promise<boolean> {
    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member || !this.canAccessChannel(channel, member, userId)) return false;
    return !(await this.acrossCommunityCreatorLogged(channel.workspaceId, userId));
  }

  /**
   * Whether `userId` may hold a device in the key-distribution group of a scope - the question
   * chat-delivery asks before it accepts an external commit to that group (WP-KEYGROUP-JOIN-GATE).
   *
   * The SAME predicates as the routes that serve the group's GroupInfo, which IS the capability to
   * external-join: a community's group admits its members ({@link getDistributionGroupForMember}),
   * a private salon's its readers ({@link getChannelDistributionGroupForMember}). So a commit is
   * accepted exactly when the base it was built on could have been served to its author. A scope
   * that no longer exists, or a salon that is no longer private, entitles nobody.
   */
  /**
   * {@link isDistributionGroupEntitled} for chat-delivery's group id: the community or private salon
   * holding that group, and none - so nobody entitled - when no scope holds it any more.
   */
  private async isEntitledToDistributionGroupId(groupId: string, userId: string): Promise<boolean> {
    const normalised = userId.trim().toLowerCase();
    const workspace = await this.workspaceRepo.findOne({
      where: { distributionGroupId: groupId },
      select: { id: true },
    });
    if (workspace) return this.isDistributionGroupEntitled('workspace', workspace.id, normalised);
    const channel = await this.channelRepo.findOne({
      where: { distributionGroupId: groupId },
      select: { id: true },
    });
    if (channel) return this.isDistributionGroupEntitled('channel', channel.id, normalised);
    return false;
  }

  /**
   * Whether `userId` may read the salon `channelId` - {@link isChannelReader} for an id, with no
   * such salon read as `false`. Asked by chat-delivery before it relays a salon reaction's push to
   * the message's author (`mls/notify-reaction`): a salon's roster lives here, not there.
   */
  async isReaderOfChannel(channelId: string, userId: string): Promise<boolean> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel) return false;
    return this.isChannelReader(channel, userId.trim().toLowerCase());
  }

  async isDistributionGroupEntitled(
    kind: 'workspace' | 'channel',
    scopeId: string,
    userId: string
  ): Promise<boolean> {
    return (await this.distributionGroupEntitlement(kind, scopeId, userId)).entitled;
  }

  /**
   * {@link isDistributionGroupEntitled} with the CAUSE of a refusal, so the caller can say why an
   * answer flipped to false rather than only that it did.
   */
  async distributionGroupEntitlement(
    kind: 'workspace' | 'channel',
    scopeId: string,
    userId: string
  ): Promise<{ entitled: true } | { entitled: false; cause: string }> {
    if (kind === 'workspace') {
      const workspace = await this.workspaceRepo.findOne({
        where: { id: scopeId },
        select: { id: true },
      });
      if (!workspace) return { entitled: false, cause: 'no such community' };
      return (await this.isWorkspaceMember(scopeId, userId))
        ? { entitled: true }
        : { entitled: false, cause: 'not a member of the community' };
    }
    const channel = await this.channelRepo.findOne({ where: { id: scopeId } });
    if (!channel) return { entitled: false, cause: 'no such salon' };
    if (!channel.isPrivate) return { entitled: false, cause: 'the salon is not private' };
    return (await this.isChannelReader(channel, userId))
      ? { entitled: true }
      : { entitled: false, cause: 'not a reader of the salon' };
  }

  /**
   * Hands a community member its distribution group and the latest GroupInfo published on it, so
   * the client can external-join and start receiving channel seeds.
   *
   * `groupInfo: null` means nobody has initialised the MLS group yet - the FIRST caller to see it
   * is the one that creates it and publishes back through
   * {@link publishDistributionGroupInfoForMember}. That is a state the client must be able to act
   * on, which is why it is a null field and not an error.
   *
   * `deviceId`, when given, asks chat-delivery for that device's own seat in the same answer
   * ({@link DistributionGroupRef.seat}), read after the base.
   */
  async getDistributionGroupForMember(
    workspaceId: string,
    userId: string,
    deviceId?: string
  ): Promise<DistributionGroupRef> {
    const ref = await this.readMemberDistributionGroup(workspaceId, userId, deviceId);
    if (!ref) {
      // Every community created since WP-21 has one, and the clean cut leaves no older population.
      // So this is not a state to repair silently: it is a community that cannot carry seeds, and
      // saying so is what makes it findable.
      this.logger.error(
        `[DISTRIBUTION_GROUP] workspace=${workspaceId} has NO distribution group - salons in it cannot be encrypted`
      );
      throw new NotFoundException({
        statusCode: 404,
        code: 'WORKSPACE_HAS_NO_DISTRIBUTION_GROUP',
        message: 'This community has no key distribution group.',
      });
    }

    this.logger.log(
      `[DISTRIBUTION_GROUP] served workspace=${workspaceId} user=${userId.slice(0, 8)} group=${ref.groupId} published=${ref.groupInfo !== null} base=${ref.baseEpoch ?? 'none'} active=${ref.activeEpoch} devices=${ref.memberDevices?.length ?? '?'} seat=${ref.seat?.status ?? 'unasked'}`
    );
    return ref;
  }

  /**
   * The community's key-group reference for one of its members, or null when the community has
   * none - the read {@link getDistributionGroupForMember} serves, WITHOUT its lines. The route says
   * what it served (or the missing group, at error); {@link listKeyGroupVersions} reads the same
   * thing for a digest and must not say it a second time - a community with no key group is ONE
   * error, the route's, met by the full pass the client then runs.
   */
  private async readMemberDistributionGroup(
    workspaceId: string,
    userId: string,
    deviceId?: string
  ): Promise<DistributionGroupRef | null> {
    await this.assertWorkspaceMember(workspaceId, userId);
    return readDistributionGroup(
      this.internalSecret,
      workspaceScope(workspaceId),
      userId,
      deviceId
    );
  }

  /**
   * The salon listing ({@link listChannelsForUser}) of SEVERAL communities in ONE answer, the first
   * of the three per-community reads of a boot.
   *
   * ONLY THE SALON LISTING, and that is a decision: it is database reads and nothing else. The key
   * group's reference (`getDistributionGroupForMember`) carries a roster of this user's devices
   * that decides whether the device forgets its tree and external-joins, and it must be read where
   * it always was - after MLS is ready and the startup drain has run - or an owed Welcome landing
   * during boot is forgotten against a stale roster (the GRP-4 duplicate-leaf pattern). The roster
   * of the community is not batched either: it is read after the device's own tree.
   *
   * EACH ITEM IS ITS OWN VERDICT. The answer comes from the very method the per-community route
   * calls, so authorization and shape are its, and a refusal on one community (a 403 on a community
   * just left) is carried as `{ status, code, message }` on that item and never fails the others -
   * the client rethrows it as the refusal the single route would have given. Ids beyond
   * {@link COMMUNITY_BOOT_READS_MAX} are not answered at all (the caller chunks), a repeated id is
   * answered once, and at most {@link COMMUNITY_BOOT_READS_CONCURRENCY} communities are read at a
   * time so one request never holds the whole connection pool.
   */
  async listCommunityBootReads(
    userId: string,
    workspaceIds: readonly string[]
  ): Promise<{ items: CommunityBootReadItem[] }> {
    const ids = [...new Set(workspaceIds)].slice(0, COMMUNITY_BOOT_READS_MAX);
    this.logger.log(
      `[BOOT_READS] user=${userId.slice(0, 8)} communities=${ids.length} (asked ${workspaceIds.length})`
    );
    const items: CommunityBootReadItem[] = [];
    for (let i = 0; i < ids.length; i += COMMUNITY_BOOT_READS_CONCURRENCY) {
      const slice = ids.slice(i, i + COMMUNITY_BOOT_READS_CONCURRENCY);
      items.push(
        ...(await Promise.all(
          slice.map(async (workspaceId): Promise<CommunityBootReadItem> => {
            try {
              const channels = await this.listChannelsForUser(workspaceId, userId);
              return { workspaceId, channels, channelsRefusal: null };
            } catch (e) {
              const refusal = bootReadRefusal(e);
              // The detail stays here: an unclassified failure is a generic 500 to the client.
              this.logger.warn(
                `[BOOT_READS] workspace=${workspaceId} user=${userId.slice(0, 8)} channels=${refusal.status}` +
                  (e instanceof HttpException
                    ? ''
                    : ` ${e instanceof Error ? e.message : String(e)}`)
              );
              return { workspaceId, channels: null, channelsRefusal: refusal };
            }
          })
        ))
      );
    }
    return { items };
  }

  /**
   * THE KEY-GROUP READS of several communities in ONE answer: per community the key group's
   * reference (`groupId` and the two epochs, never the GroupInfo), the roster
   * ({@link listWorkspaceMembers}, no presence) and the group's revocation listing - the three reads
   * a cold roster pass makes in three serial levels (`distribution-group`, `members`,
   * `revoked-leaves`), asked here in one (weak-network audit C5, lead decision 2026-12-29).
   *
   * WHAT IT DOES NOT REPLACE: the join's own read of the reference (it carries this device's seat and
   * must be read after MLS is ready, the GRP-4 order) and the version route (`listKeyGroupVersions`,
   * which lets a converged resume skip the pass altogether). It feeds only the pass a device that
   * holds the group still has to run, and the client takes it ONCE and re-reads live whenever the
   * pass would decide something destructive from it.
   *
   * EACH ITEM IS ITS OWN VERDICT (a refusal, a community with no key group). `revokedLeaves` is null
   * when chat-delivery could not list the group (`revokedLeavesTooLarge` says it was past the row
   * bound); the client then asks the member route as it always did. A transport failure of the
   * delivery listing is NOT "nobody revoked": it leaves `revokedLeaves` null and warns.
   */
  async listKeyGroupReads(
    userId: string,
    workspaceIds: readonly string[]
  ): Promise<{ items: KeyGroupReadItem[] }> {
    const ids = [...new Set(workspaceIds)].slice(0, COMMUNITY_BOOT_READS_MAX);
    this.logger.log(
      `[KEY_GROUP_READS] user=${userId.slice(0, 8)} communities=${ids.length} (asked ${workspaceIds.length})`
    );
    const items: KeyGroupReadItem[] = [];
    for (let i = 0; i < ids.length; i += COMMUNITY_BOOT_READS_CONCURRENCY) {
      const slice = ids.slice(i, i + COMMUNITY_BOOT_READS_CONCURRENCY);
      const partial = await Promise.all(
        slice.map(async (workspaceId): Promise<KeyGroupReadItem> => {
          const empty = {
            workspaceId,
            groupRef: null,
            members: null,
            revokedLeaves: null,
            revokedLeavesTooLarge: false,
            refusal: null,
          } satisfies KeyGroupReadItem;
          try {
            const [ref, members] = await Promise.all([
              this.readMemberDistributionGroup(workspaceId, userId),
              this.listWorkspaceMembers(workspaceId, userId),
            ]);
            if (!ref) {
              // NOT LOGGED HERE: the full pass reads the route, which says it once, at error.
              return {
                ...empty,
                refusal: {
                  status: HttpStatus.NOT_FOUND,
                  code: 'WORKSPACE_HAS_NO_DISTRIBUTION_GROUP',
                  message: 'This community has no key distribution group.',
                },
              };
            }
            return {
              ...empty,
              groupRef: {
                groupId: ref.groupId,
                activeEpoch: ref.activeEpoch,
                baseEpoch: ref.baseEpoch,
              },
              members,
            };
          } catch (e) {
            const refusal = bootReadRefusal(e);
            this.logger.warn(
              `[KEY_GROUP_READS] workspace=${workspaceId} user=${userId.slice(0, 8)} refused=${refusal.status}` +
                (e instanceof HttpException ? '' : ` ${e instanceof Error ? e.message : String(e)}`)
            );
            return { ...empty, refusal };
          }
        })
      );
      const groupIds = partial.flatMap((p) => (p.groupRef ? [p.groupRef.groupId] : []));
      let lists = new Map<string, RevokedLeavesListing | 'too-large'>();
      try {
        lists = await readRevokedLeavesLists(this.internalSecret, groupIds, userId);
      } catch (e) {
        // A listing that could not be read is not "nobody revoked": every item of the slice carries
        // none, and the client asks the member route itself.
        this.logger.warn(
          `[KEY_GROUP_READS] user=${userId.slice(0, 8)} revocation listing of ${groupIds.length} group(s) unavailable: ${e instanceof Error ? e.message : String(e)}`
        );
      }
      for (const item of partial) {
        const listing = item.groupRef ? lists.get(item.groupRef.groupId) : undefined;
        if (listing === 'too-large') item.revokedLeavesTooLarge = true;
        else if (listing) item.revokedLeaves = listing;
        items.push(item);
      }
    }
    return { items };
  }

  /**
   * The KEY-GROUP VERSION of several communities in ONE answer: per community, a digest of the two
   * answers a member's roster pass reads - the key-group reference
   * ({@link getDistributionGroupForMember}, asked without a device, as the pass asks it) and the
   * roster ({@link listWorkspaceMembers}, without presence) - plus the three numbers the client's
   * skip predicate compares with its own tree (`groupId`, `activeEpoch`, `baseEpoch`).
   *
   * WHY IT EXISTS (owner's Android log, 1.7.1, 2026-11-19..22): every return of the live stream
   * re-listed the communities, and every community's pass read both routes to conclude "agrees with
   * its roster, nobody to remove" - 2 325 of 5 050 requests over 131 resumes. A device that holds
   * the version its last CONVERGED pass started from, and finds it unchanged, has nothing to learn
   * from the two reads: the digest is a function of exactly their bodies, through the very methods
   * the routes call, so an unchanged digest is an unchanged pair of answers.
   *
   * A DIGEST, NOT A COUNTER BUMPED AT EACH WRITE. A counter is correct only while every write site
   * remembers it, across two services (the roster here, the epochs and device rows in
   * chat-delivery); the digest is correct by construction. Its one weakness - a value that returns
   * to an earlier one (A-B-A) - cannot reach a decision: the epochs only grow, a device row only
   * comes back through a commit (which moves the epoch), and a membership row is a fresh id per
   * admission. A field that may return (a role) decides nothing in the pass.
   *
   * Each item is its own verdict, as in {@link listCommunityBootReads}: a refusal (a community just
   * left, one with no key group) is carried on its item and the client runs the full pass for it,
   * which meets the same refusal on its own route and handles it as it always did. A community with
   * no key group is not logged here: the route the full pass reads logs it, once, at error.
   *
   * WHAT IT SAVES IS CLIENT ROUND TRIPS, NOT SERVER WORK: the server still reads both answers for
   * every community, once per load, to hash them. Two requests per community become one per load.
   *
   * EACH ITEM CARRIES ITS COMMUNITY'S PRIVATE SALONS TOO ({@link readSalonKeyGroupVersions}, the
   * `salons` field, additive): a salon's pass is the same pass on its own two answers, and it was
   * what a resume still read once the communities skipped (1.8.0-alpha.1 reading, Mi 9T).
   */
  async listKeyGroupVersions(
    userId: string,
    workspaceIds: readonly string[]
  ): Promise<{ items: KeyGroupVersionItem[] }> {
    const ids = [...new Set(workspaceIds)].slice(0, COMMUNITY_BOOT_READS_MAX);
    this.logger.log(
      `[KEY_GROUP_VERSIONS] user=${userId.slice(0, 8)} communities=${ids.length} (asked ${workspaceIds.length})`
    );
    const items: KeyGroupVersionItem[] = [];
    for (let i = 0; i < ids.length; i += COMMUNITY_BOOT_READS_CONCURRENCY) {
      const slice = ids.slice(i, i + COMMUNITY_BOOT_READS_CONCURRENCY);
      items.push(
        ...(await Promise.all(
          slice.map(async (workspaceId): Promise<KeyGroupVersionItem> => {
            try {
              const [ref, roster] = await Promise.all([
                this.readMemberDistributionGroup(workspaceId, userId),
                this.listWorkspaceMembers(workspaceId, userId),
              ]);
              if (!ref) {
                // NOT LOGGED HERE: the client runs the full pass for this community, and the route it
                // reads says it once, at error (see `readMemberDistributionGroup`).
                return {
                  workspaceId,
                  version: null,
                  groupId: null,
                  activeEpoch: null,
                  baseEpoch: null,
                  refusal: {
                    status: HttpStatus.NOT_FOUND,
                    code: 'WORKSPACE_HAS_NO_DISTRIBUTION_GROUP',
                    message: 'This community has no key distribution group.',
                  },
                  salons: [],
                };
              }
              return {
                workspaceId,
                version: keyGroupVersionOf(ref, roster),
                groupId: ref.groupId,
                activeEpoch: ref.activeEpoch,
                baseEpoch: ref.baseEpoch,
                refusal: null,
                salons: await this.readSalonKeyGroupVersions(workspaceId, userId),
              };
            } catch (e) {
              const refusal = bootReadRefusal(e);
              this.logger.warn(
                `[KEY_GROUP_VERSIONS] workspace=${workspaceId} user=${userId.slice(0, 8)} refused=${refusal.status}` +
                  (e instanceof HttpException
                    ? ''
                    : ` ${e instanceof Error ? e.message : String(e)}`)
              );
              return {
                workspaceId,
                version: null,
                groupId: null,
                activeEpoch: null,
                baseEpoch: null,
                refusal,
                salons: [],
              };
            }
          })
        ))
      );
    }
    return { items };
  }

  /**
   * The key-group version of every PRIVATE salon of `workspaceId` that `userId` reads - the salon
   * twin of {@link listKeyGroupVersions}'s community digest, carried on the community's item.
   * Called only AFTER that community's own read answered, which asserted membership.
   *
   * WHY (the 1.8.0-alpha.1 reading on the Mi 9T, 2026-11-23): with every community pass skipped, a
   * resume still read `GET :channelId/distribution-group` and `GET :channelId/members` for each
   * private salon the account reads, every one ending "agrees with its roster". A salon's pass reads
   * exactly those two answers, so its version is the same digest ({@link keyGroupVersionOf}) of the
   * same two bodies: the salon's key-group reference with no device (as the pass asks it) and the
   * channel roster {@link listChannelMembers} serves with no presence, derived by the same
   * {@link channelRosterRows}.
   *
   * ONLY THE SALONS THE ROUTE WOULD SERVE ({@link isChannelReader}): an admin who has not joined is
   * served no GroupInfo, so its client never enters the salon and is owed no version. That predicate
   * is the membership row, the review-cohort side, and {@link channelIsReadableBy}; the first two are
   * the community's and were just asserted by its read (`assertWorkspaceMember`), so per salon only
   * the third remains - a pure check, no query, and no cohort line repeated per salon and resume.
   * `key-group-versions.spec.ts` asserts the selection against the real `isChannelReader`.
   *
   * ON THE FIRST PASS'S CRITICAL PATH (the client awaits the versions before any pass), so the
   * community's members and roles are read ONCE here, not per salon, and the per-salon reads of
   * chat-delivery run {@link SALON_KEY_GROUP_READS_CONCURRENCY} at a time. A salon NOT NAMED runs its
   * full pass on the client, so leaving one out is never wrong, only a pass more: a salon with no
   * key group (its route logs that, once, at error) and a salon whose read failed (said here, at
   * warn).
   */
  private async readSalonKeyGroupVersions(
    workspaceId: string,
    userId: string
  ): Promise<SalonKeyGroupVersionItem[]> {
    let readable: Channel[];
    let members: ChannelMember[];
    let roles: ChannelRole[];
    try {
      const salons = await this.channelRepo.find({ where: { workspaceId, isPrivate: true } });
      readable = salons.filter((channel) => channelIsReadableBy(channel, userId));
      if (readable.length === 0) return [];
      [members, roles] = await Promise.all([
        this.memberRepo.find({ where: { workspaceId } }),
        this.roleRepo.find({ where: { workspaceId } }),
      ]);
    } catch (e) {
      this.logger.warn(
        `[KEY_GROUP_VERSIONS] workspace=${workspaceId} user=${userId.slice(0, 8)} private salons not read - each runs its full pass: ${e instanceof Error ? e.message : String(e)}`
      );
      return [];
    }
    const items: SalonKeyGroupVersionItem[] = [];
    for (let i = 0; i < readable.length; i += SALON_KEY_GROUP_READS_CONCURRENCY) {
      const slice = readable.slice(i, i + SALON_KEY_GROUP_READS_CONCURRENCY);
      const answered = await Promise.all(
        slice.map(async (channel): Promise<SalonKeyGroupVersionItem | null> => {
          try {
            const ref = await this.readSalonDistributionGroup(channel.id, userId);
            // NOT LOGGED HERE: the client runs the full pass, and the route it reads says it once.
            if (!ref) return null;
            return {
              channelId: channel.id,
              version: keyGroupVersionOf(
                ref,
                this.channelRosterRows(channel, members, roles, 'channel')
              ),
              groupId: ref.groupId,
              activeEpoch: ref.activeEpoch,
              baseEpoch: ref.baseEpoch,
            };
          } catch (e) {
            this.logger.warn(
              `[KEY_GROUP_VERSIONS] channel=${channel.id} user=${userId.slice(0, 8)} not versioned - its client runs the full pass: ${e instanceof Error ? e.message : String(e)}`
            );
            return null;
          }
        })
      );
      for (const item of answered) if (item) items.push(item);
    }
    return items;
  }

  /**
   * Publishes a member's freshly committed GroupInfo for the community's distribution group.
   * Monotonic on the delivery side, so a late refresh can never regress the served base epoch.
   */
  async publishDistributionGroupInfoForMember(
    workspaceId: string,
    userId: string,
    groupInfo: string,
    baseEpoch: number,
    deviceId: string
  ): Promise<{ stored: boolean; refused?: 'base_ahead_of_group'; publisherActive: boolean }> {
    await this.assertWorkspaceMember(workspaceId, userId);

    const result = await publishDistributionGroupInfo(
      this.internalSecret,
      workspaceScope(workspaceId),
      groupInfo,
      baseEpoch,
      { userId, deviceId }
    );
    this.logger.log(
      `[DISTRIBUTION_GROUP] published workspace=${workspaceId} user=${userId.slice(0, 8)} epoch=${baseEpoch} stored=${result.stored}${result.refused ? ` refused=${result.refused}` : ''} publisherActive=${result.publisherActive}`
    );
    if (!result.publisherActive) {
      // ACCUSES, because this device may be the only one that can serve this group's first Welcome.
      this.logger.warn(
        `[DISTRIBUTION_GROUP] publisher NOT routable workspace=${workspaceId} user=${userId.slice(0, 8)} device=${deviceId.slice(0, 12)}`
      );
    }
    return result;
  }

  /**
   * The channel a caller may read, or a refusal - the gate in front of every salon-scoped seed
   * route.
   *
   * PRIVATE ONLY, and asking about a public salon is refused rather than answered with the
   * community's group. A public salon's audience IS the community, so it carries no group of its
   * own; answering with the community's would let a client believe a per-salon roster exists where
   * none does, which is precisely the confusion this scope was added to end. The refusal is a 400,
   * not a 403: nothing about the caller is wrong.
   */
  /**
   * The channel, once `userId` has been shown to be allowed to READ it.
   *
   * The question every Graine route asks first, and it is asked of the channel rather than of the
   * community: being in the community is not being in a private salon, and the two used to be the
   * same query.
   */
  private async assertChannelReader(channelId: string, userId: string): Promise<Channel> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    if (!(await this.isChannelReader(channel, userId))) {
      this.logger.warn(
        `[CHANNEL_GRAINE] refused channel=${channelId} user=${userId.slice(0, 8)} - no access`
      );
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'No access to this channel')
      );
    }
    return channel;
  }

  private async assertPrivateChannelReader(channelId: string, userId: string): Promise<Channel> {
    const channel = await this.assertChannelReader(channelId, userId);

    if (!channel.isPrivate) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'CHANNEL_HAS_NO_DISTRIBUTION_GROUP',
        message: 'A public salon uses the community distribution group.',
      });
    }
    return channel;
  }

  /**
   * A private salon's key-group reference for one of its readers, or null when it has none - the
   * read {@link getChannelDistributionGroupForMember} serves, WITHOUT its access check or its lines,
   * which the caller owns. {@link readSalonKeyGroupVersions} reads the same thing for a digest.
   */
  private readSalonDistributionGroup(
    channelId: string,
    userId: string,
    deviceId?: string
  ): Promise<DistributionGroupRef | null> {
    return readDistributionGroup(this.internalSecret, channelScope(channelId), userId, deviceId);
  }

  /**
   * Hands a private salon's reader its OWN distribution group and the latest GroupInfo on it.
   *
   * The salon-scoped twin of {@link getDistributionGroupForMember}, and the reason the roster is
   * finite: only the people in `allowedUsers` - plus the admins who have explicitly joined - ever
   * see this GroupInfo, and the GroupInfo IS the capability to external-join. An admin who has not
   * joined is refused here exactly like anyone else, which is what stops `workspace.manage` from
   * being a standing key to every private salon.
   */
  async getChannelDistributionGroupForMember(
    channelId: string,
    userId: string,
    deviceId?: string
  ): Promise<DistributionGroupRef> {
    await this.assertPrivateChannelReader(channelId, userId);

    const ref = await this.readSalonDistributionGroup(channelId, userId, deviceId);
    if (!ref) {
      // Every private salon is given one at birth and cannot be created without it, so this is not
      // a state to repair silently: it is a salon that cannot carry seeds.
      this.logger.error(
        `[CHANNEL_GRAINE] channel=${channelId} is private with NO distribution group - it cannot be encrypted`
      );
      throw new NotFoundException({
        statusCode: 404,
        code: 'CHANNEL_HAS_NO_DISTRIBUTION_GROUP',
        message: 'This salon has no key distribution group.',
      });
    }

    this.logger.log(
      `[CHANNEL_GRAINE] served channel=${channelId} user=${userId.slice(0, 8)} group=${ref.groupId} published=${ref.groupInfo !== null} base=${ref.baseEpoch ?? 'none'} active=${ref.activeEpoch} devices=${ref.memberDevices?.length ?? '?'} seat=${ref.seat?.status ?? 'unasked'}`
    );
    return ref;
  }

  /**
   * The lowest message index of each named session that `forUserId` arrived in time to read.
   *
   * **THE PART OF `historyVisibility` NO CLIENT CAN COMPUTE.** A community set to `joined` promises
   * that nothing said before a member arrived is readable by them, and the seed layer enforces it
   * where a seed leaves a device. But a Graine session can SPAN an arrival: rotation is decided by
   * the SENDER when it notices the distribution group's epoch has moved, and a join is an external
   * commit, so the sender learns of it late and seals a few more messages under the session it
   * already had. Withholding that whole session costs the newcomer messages sent AFTER they
   * arrived; handing it over whole gives them the ones sent before. Only a floor can express the
   * difference, and `firstIndex` is exactly the field that carries one.
   *
   * **The floor is computed HERE because only here are both halves authoritative.** The arrival is
   * this server's own `channel_members.createdAt` and the message dates are its own `createdAt`, so
   * the comparison is between two values written by ONE clock - where a client comparing a
   * server-stamped arrival with a peer's device-stamped mint time is sharp only to that peer's clock
   * skew. And because the answer is derived from stored rows rather than from any caller's opinion,
   * every device that asks gets the same number for the same state: neither the member answering nor
   * the member asking supplies anything the result depends on.
   *
   * The caller must be able to READ the channel; `forUserId` must be a member of its community. A
   * session with no message at or after the arrival is absent from the result, which means withhold
   * it entirely - the distinction between "nothing to give" and "give from index k" is the whole
   * point, so it is carried as presence rather than as a zero.
   *
   * @param channelId Channel the sessions belong to.
   * @param callerId Who is asking - a reader of the channel, i.e. the member about to hand a seed over.
   * @param forUserId Whose arrival draws the floor.
   * @param sessionIds Sessions the repair request named.
   * @returns `sessionId -> lowest readable index`, omitting sessions with nothing readable.
   */
  async getGraineHistoryFloors(
    channelId: string,
    callerId: string,
    forUserId: string,
    sessionIds: string[]
  ): Promise<Record<string, number>> {
    const channel = await this.assertChannelReader(channelId, callerId);

    const arrival = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId: forUserId },
      select: { createdAt: true },
    });
    if (!arrival) {
      // Not a member, so there is no arrival to measure from and nothing they may be handed. Said
      // as a refusal rather than as an empty result: the caller must fail closed, and an empty
      // object is what a community with no matching messages also looks like.
      throw new ForbiddenException(
        communityRefusal(
          TARGET_NOT_A_COMMUNITY_MEMBER,
          'That user is not a member of this community'
        )
      );
    }
    if (sessionIds.length === 0) return {};

    const rows: { sessionId: string; floor: string }[] = await this.messageRepo
      .createQueryBuilder('m')
      .select('m."senderSessionId"', 'sessionId')
      .addSelect('MIN(m."messageIndex")', 'floor')
      .where('m."channelId" = :channelId', { channelId })
      .andWhere('m."senderSessionId" IN (:...sessionIds)', { sessionIds })
      // A row with no index answers no key derivation, so it can never be the floor of anything.
      .andWhere('m."messageIndex" IS NOT NULL')
      .andWhere('m."createdAt" >= :arrival', { arrival: arrival.createdAt })
      .groupBy('m."senderSessionId"')
      .getRawMany();

    const floors: Record<string, number> = {};
    for (const row of rows) floors[row.sessionId] = Number(row.floor);
    this.logger.log(
      `[CHANNEL_GRAINE] floors channel=${channelId} for=${forUserId.slice(0, 8)} ` +
        `asked=${sessionIds.length} readable=${rows.length}`
    );
    return floors;
  }

  /** Publishes a reader's freshly committed GroupInfo for a private salon's distribution group. */
  async publishChannelDistributionGroupInfoForMember(
    channelId: string,
    userId: string,
    groupInfo: string,
    baseEpoch: number,
    deviceId: string
  ): Promise<{ stored: boolean; refused?: 'base_ahead_of_group'; publisherActive: boolean }> {
    await this.assertPrivateChannelReader(channelId, userId);

    const result = await publishDistributionGroupInfo(
      this.internalSecret,
      channelScope(channelId),
      groupInfo,
      baseEpoch,
      { userId, deviceId }
    );
    this.logger.log(
      `[CHANNEL_GRAINE] published channel=${channelId} user=${userId.slice(0, 8)} epoch=${baseEpoch} stored=${result.stored}${result.refused ? ` refused=${result.refused}` : ''} publisherActive=${result.publisherActive}`
    );
    if (!result.publisherActive) {
      this.logger.warn(
        `[CHANNEL_GRAINE] publisher NOT routable channel=${channelId} user=${userId.slice(0, 8)} device=${deviceId.slice(0, 12)}`
      );
    }
    return result;
  }

  /**
   * Puts an administrator into a private salon they can see but cannot read, ON PURPOSE and BY
   * NAME.
   *
   * WHY THIS EXISTS AT ALL. `workspace.manage` used to be a silent bypass: an admin could read
   * every private salon and appeared in none of their rosters. That made the roster infinite - it
   * was `allowedUsers` plus whoever happened to hold an admin role at the time - and an infinite
   * roster cannot be an MLS group, because every seed would have to be sealed to a set that
   * changes without anyone touching the salon. Making the join EXPLICIT is what makes the set
   * finite and the guarantee cryptographic rather than server-enforced.
   *
   * NO SYSTEM MESSAGE, on the user's decision of 2026-08-19: the admin shows up in the member list
   * and that is the whole disclosure. A message in the transcript would be a permanent record of a
   * moderation act in a conversation the moderator is there to read, which is a different product
   * decision from the one being made here.
   *
   * Idempotent: an admin already in the roster gets the same answer and no second event.
   */
  async joinPrivateChannelAsAdmin(channelId: string, actorUserId: string) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));
    if (!channel.isPrivate) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'CHANNEL_IS_PUBLIC',
        message: 'A public salon is already readable by every member.',
      });
    }

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId: actorUserId },
    });
    if (!member)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    const roles = member.roleIds?.length
      ? await this.roleRepo.find({ where: { id: In(member.roleIds) } })
      : [];
    if (!roles.some((r) => r.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE))) {
      this.logger.warn(
        `[CHANNEL_GRAINE] refused admin join channel=${channelId} user=${actorUserId.slice(0, 8)} - no MANAGE_WORKSPACE`
      );
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_WORKSPACE,
          'Missing MANAGE_WORKSPACE permission'
        )
      );
    }

    const normalized = actorUserId.trim().toLowerCase();
    if ((channel.allowedUsers || []).includes(normalized)) {
      return { success: true, alreadyMember: true };
    }

    // GRANTED BEFORE ANNOUNCED, like every other grant here: the audience is derived from
    // `allowedUsers`, so the joiner would otherwise be the one person the event misses.
    // The membership and MANAGE_WORKSPACE are asked again under the grant's row locks: an admin
    // kicked or demoted since the reads above is refused there.
    const granted = await this.grantPrivateChannelAccess(
      channelId,
      actorUserId,
      CHANNEL_PERMISSIONS.MANAGE_WORKSPACE
    );
    if (granted.outcome === 'gone')
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));
    if (granted.outcome === 'public') {
      throw new BadRequestException({
        statusCode: 400,
        code: 'CHANNEL_IS_PUBLIC',
        message: 'A public salon is already readable by every member.',
      });
    }
    if (granted.outcome === 'not_member') {
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    }
    if (granted.outcome !== 'granted') {
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_WORKSPACE,
          'Missing MANAGE_WORKSPACE permission'
        )
      );
    }
    channel.allowedUsers = granted.channel.allowedUsers;
    channel.accessRevision = granted.channel.accessRevision;

    const audience = await this.channelAudience(channel);
    await this.announceSalonJoined(
      channel,
      {
        channelId,
        channelName: channel.name,
        workspaceId: channel.workspaceId,
        visibility: 'private',
        roleName: 'Administrateur',
        joinedBy: actorUserId,
        invitedBy: actorUserId,
        // Orders this grant against a removal of the same salon (`announceSalonRemoval`).
        accessRevision: channel.accessRevision,
      },
      audience
    );

    this.logger.log(
      `[CHANNEL_GRAINE] admin joined channel=${channelId} user=${actorUserId.slice(0, 8)} roster=${channel.allowedUsers.length}`
    );
    return { success: true, alreadyMember: false };
  }

  /**
   * Loads a workspace by its URL slug together with the channels the caller may read, its
   * members, and its roles. `viewerCanManage` / `viewerCanModerate` are computed server-side so
   * the frontend can gate admin controls without deriving permissions itself.
   *
   * Members only: a slug is public knowledge (every invite link and its preview hands one out),
   * so it must not be enough to read a community's roster or channel list from the outside.
   */
  async getWorkspaceBySlug(slug: string, userId: string) {
    this.logger.debug(`[WORKSPACE] detail by slug user=${(userId ?? '').slice(0, 8)}`);
    // A deleted community is a 404 on its own slug because there is no row, not because a
    // filter hides one. It was the other way round until deletion became real.
    const ws = await this.workspaceRepo.findOne({ where: { slug } });
    if (!ws)
      throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));
    return this.workspaceDetailFor(ws, userId);
  }

  /**
   * The same answer as {@link getWorkspaceBySlug}, looked up by the community's ID (sealed names,
   * slice E2d, principle 1 of docs/principes.md): a client that reaches a community by an id it
   * already holds no longer needs the plaintext slug, which E3 stops serving. The refusals are the
   * slug route's, word for word.
   */
  async getWorkspaceDetailById(workspaceId: string, userId: string) {
    this.logger.debug(`[WORKSPACE] detail by id user=${(userId ?? '').slice(0, 8)}`);
    const ws = await this.workspaceRepo.findOne({ where: { id: workspaceId } });
    if (!ws)
      throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));
    return this.workspaceDetailFor(ws, userId);
  }

  /** The member-only projection both detail routes share: channels, members and roles of `ws`. */
  private async workspaceDetailFor(ws: Workspace, userId: string) {
    const normalizedUserId = (userId ?? '').trim().toLowerCase();
    const members = await this.memberRepo.find({ where: { workspaceId: ws.id } });
    const viewerMember = members.find((m) => m.userId.trim().toLowerCase() === normalizedUserId);
    if (!viewerMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    const roles = await this.roleRepo.find({ where: { workspaceId: ws.id } });

    const allChannels = sortChannels(
      await this.channelRepo.find({ where: { workspaceId: ws.id } })
    );
    // RESOLVED BEFORE THE CHANNEL LOOP, because it now decides what goes IN it. An admin has no
    // access to a private salon they have not joined, so without this they would not see it exists
    // and could never join it - a capability nobody can reach is not a capability.
    let viewerCanManage = false;
    let viewerCanModerate = false;
    let viewerCanManageChannels = false;
    if (viewerMember.roleIds?.length) {
      const moderateRoleIds = new Set(
        roles.filter((r) => roleGrantsModeration(r.permissions)).map((r) => r.id)
      );
      viewerCanManage = rolesGrantManageWorkspace(viewerMember.roleIds, roles);
      viewerCanModerate = viewerMember.roleIds.some((id) => moderateRoleIds.has(id));
      const held = new Set(viewerMember.roleIds);
      viewerCanManageChannels = roles.some(
        (r) => held.has(r.id) && roleGrantsChannelManagement(r.permissions)
      );
    }

    const channels: Array<{
      id: string;
      workspaceId: string;
      name: string;
      visibility: 'public' | 'private';
      writePolicy: ChannelWritePolicy;
      viewerHasAccess: boolean;
      viewerCanWrite: boolean;
    }> = [];
    for (const ch of allChannels) {
      const hasAccess = this.canAccessChannel(ch, viewerMember, normalizedUserId);
      // An admin is shown a private salon they have not joined - its NAME and nothing else. No
      // message, no roster, no seed: every one of those goes through `canAccessChannel`, which
      // still says no. This row exists so the join is reachable, and it is the only thing that
      // leaks - a salon's existence, to someone who could add themselves to it in one click
      // anyway.
      if (!channelIsListedFor(ch, normalizedUserId, viewerCanManage)) continue;
      // Projected field by field, never the entity: a channel row carries columns no caller needs,
      // and serializing the entity handed every one of them to the client.
      channels.push({
        id: ch.id,
        workspaceId: ch.workspaceId,
        name: ch.name,
        visibility: ch.isPrivate ? 'private' : 'public',
        writePolicy: ch.writePolicy ?? 'everyone',
        viewerHasAccess: hasAccess,
        // ANSWERED HERE BECAUSE IT IS ALREADY KNOWN HERE. `writePolicy` alone does not tell a
        // client whether IT may write - that needs the viewer's roles, which this listing has just
        // resolved for the workspace. Sending the policy and letting each client re-derive the rest
        // would be a second copy of the rule, and the client holds no roles to derive it from.
        viewerCanWrite: writePolicyAllows(ch.writePolicy ?? 'everyone', {
          canManage: viewerCanManage,
          canModerate: viewerCanModerate,
        }),
      });
    }

    return {
      workspace: { ...ws, viewerCanManage, viewerCanModerate, viewerCanManageChannels },
      channels,
      members,
      roles,
    };
  }

  /** Returns all workspaces the user belongs to (derived from their ChannelMember records). */
  async listWorkspacesForUser(userId: string) {
    const memberships = await this.memberRepo.find({ where: { userId } });
    if (memberships.length === 0) return [];

    const workspaceIds = [...new Set(memberships.map((m) => m.workspaceId))];
    // A DELETED COMMUNITY LEAVES NO ROW IN ANY OF THESE TABLES, membership included, so an id
    // that resolves to nothing is the ordinary shape of one that is gone rather than a filtered
    // tombstone. This comment said the opposite until 2026-08-20 - it was written for the soft
    // delete and outlived it by two days, which is how a stale comment lies: it named a mechanism
    // (`archived`) that `hardDeleteWorkspace` had already made incapable of removing anything.
    const workspaces = await this.workspaceRepo.find({ where: { id: In(workspaceIds) } });

    // Derive per-workspace management rights server-side so the client can gate admin
    // controls (e.g. "change image", invite) without deriving permissions itself. We
    // batch-load every role referenced across the user's memberships to avoid an N+1
    // query, then flag each workspace where a held role carries MANAGE_WORKSPACE.
    const allRoleIds = [...new Set(memberships.flatMap((m) => m.roleIds ?? []))];
    const roles = allRoleIds.length
      ? await this.roleRepo.find({ where: { id: In(allRoleIds) } })
      : [];
    const manageRoleIds = new Set(
      roles
        .filter((r) => r.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE))
        .map((r) => r.id)
    );
    // Moderation is a separate, weaker grant: it lets the client offer "delete this message"
    // on someone else's message without having to probe the API for a 403.
    const moderateRoleIds = new Set(
      roles.filter((r) => roleGrantsModeration(r.permissions)).map((r) => r.id)
    );
    const manageChannelsRoleIds = new Set(
      roles.filter((r) => roleGrantsChannelManagement(r.permissions)).map((r) => r.id)
    );
    const canManageByWorkspace = new Map<string, boolean>();
    const canModerateByWorkspace = new Map<string, boolean>();
    const canManageChannelsByWorkspace = new Map<string, boolean>();
    for (const membership of memberships) {
      const canManage = (membership.roleIds ?? []).some((id) => manageRoleIds.has(id));
      const canModerate = (membership.roleIds ?? []).some((id) => moderateRoleIds.has(id));
      const canManageChannels = (membership.roleIds ?? []).some((id) =>
        manageChannelsRoleIds.has(id)
      );
      canManageChannelsByWorkspace.set(
        membership.workspaceId,
        (canManageChannelsByWorkspace.get(membership.workspaceId) ?? false) || canManageChannels
      );
      // A user may hold several membership rows for the same workspace; any one row
      // bearing a MANAGE_WORKSPACE role is enough to manage it.
      canManageByWorkspace.set(
        membership.workspaceId,
        (canManageByWorkspace.get(membership.workspaceId) ?? false) || canManage
      );
      canModerateByWorkspace.set(
        membership.workspaceId,
        (canModerateByWorkspace.get(membership.workspaceId) ?? false) || canModerate
      );
    }

    // Personal display order: pick the lowest sortOrder across a user's membership rows
    // for a workspace (normally just one row per workspace, given the unique index).
    const sortOrderByWorkspace = new Map<string, number>();
    for (const membership of memberships) {
      const current = sortOrderByWorkspace.get(membership.workspaceId);
      if (current === undefined || membership.sortOrder < current) {
        sortOrderByWorkspace.set(membership.workspaceId, membership.sortOrder);
      }
    }

    return workspaces
      .map((w) => ({
        ...w,
        id: w.id,
        viewerCanManage: canManageByWorkspace.get(w.id) ?? false,
        viewerCanModerate: canModerateByWorkspace.get(w.id) ?? false,
        viewerCanManageChannels: canManageChannelsByWorkspace.get(w.id) ?? false,
      }))
      .sort((a, b) =>
        compareRailOrder(
          { id: a.id, position: sortOrderByWorkspace.get(a.id) ?? 0 },
          { id: b.id, position: sortOrderByWorkspace.get(b.id) ?? 0 }
        )
      );
  }

  /**
   * Persists the calling user's top-to-bottom order for their communities: the account's order, read
   * back by every device (charter principle 1 - the server already knows the membership, so the
   * order reveals nothing new). ONE idempotent whole-order write in one transaction, merged by
   * {@link rankMemberCommunities}: unknown ids ignored, communities the list omits kept after it.
   */
  async reorderWorkspacesForUser(userId: string, orderedIds: string[]): Promise<void> {
    if (!Array.isArray(orderedIds) || orderedIds.some((id) => typeof id !== 'string')) {
      this.logger.warn(`[RAIL_ORDER] REFUSED malformed order user=${userId.slice(0, 8)}`);
      throw new BadRequestException(channelAreaRefusal('COMMUNITY_ORDER_NOT_AN_ARRAY'));
    }
    this.logger.debug(`reorder ${orderedIds.length} workspaces for user=${userId.slice(0, 8)}`);
    await this.memberRepo.manager.transaction(async (m) => {
      const repo = m.getRepository(ChannelMember);
      // The member's rows are locked in a fixed order first, so two devices reordering at once
      // serialise instead of deadlocking on each other's row order.
      const rows = await repo.find({
        where: { userId },
        order: { workspaceId: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      const ranked = rankMemberCommunities(rows, orderedIds);
      const heldIds = new Set(rows.map((r) => r.workspaceId));
      const ignored = orderedIds.filter((id) => !heldIds.has(id)).length;
      if (ignored > 0) {
        // Expected input (a stale or partial list from an older client), so not a warning.
        this.logger.log(
          `[RAIL_ORDER] ${ignored} id(s) ignored (not a member) user=${userId.slice(0, 8)}`
        );
      }
      for (const { workspaceId, sortOrder } of ranked) {
        await repo.update({ userId, workspaceId }, { sortOrder });
      }
      this.logger.log(`[RAIL_ORDER] wrote ${ranked.length} positions user=${userId.slice(0, 8)}`);
    });
  }

  /**
   * The rail position a community joined now takes: one past this member's last, so a join lands at
   * the END of the account's order instead of tying with the first.
   */
  private async nextMemberSortOrder(
    userId: string,
    repo: Repository<ChannelMember>
  ): Promise<number> {
    const last = await repo.maximum('sortOrder', { userId });
    return last === null || last === undefined ? 0 : last + 1;
  }

  /** The sortOrder a salon created now takes: one past the community's current last. */
  private async nextChannelSortOrder(workspaceId: string): Promise<number> {
    const last = await this.channelRepo.maximum('sortOrder', { workspaceId });
    return last === null ? 0 : last + 1;
  }

  /**
   * Persists the order of a community's salons, SHARED by every member (unlike the personal order of
   * the community rail).
   *
   * PERMISSION: `memberCanManageChannels` - the one that already gates creating, renaming and
   * deleting a salon. Arranging the list is governance of the same object, so it must not be
   * weaker (any member rearranging everyone's sidebar) nor stronger (MANAGE_WORKSPACE alone would
   * lock out a role that may already delete the salons).
   *
   * `orderedIds` is the actor's VISIBLE list in its new order. A private salon the actor cannot see
   * is not in it and must not move relative to the others, so the visible ids are written back into
   * the slots the visible salons occupied and the hidden ones keep theirs. Every id must name a
   * salon of THIS community the actor may see, or the whole request is refused: a partial apply
   * would persist an order nobody drew.
   *
   * Announced as `workspace.updated { channelsReordered }` to the community, with NO ids: each
   * client re-reads its own filtered list, so a private salon's existence leaks to nobody.
   */
  async reorderChannels(
    workspaceId: string,
    actorUserId: string,
    orderedIds: string[]
  ): Promise<{ success: true; workspaceId: string; orderedIds: string[] }> {
    this.logger.debug(
      `[CHANNEL_ORDER] reorder workspace=${workspaceId} count=${orderedIds?.length} by=${actorUserId.slice(0, 8)}`
    );
    if (!Array.isArray(orderedIds) || orderedIds.some((id) => typeof id !== 'string')) {
      throw new BadRequestException(channelAreaRefusal('SALON_ORDER_NOT_A_LIST'));
    }
    if (new Set(orderedIds).size !== orderedIds.length) {
      throw new BadRequestException(channelAreaRefusal('ORDER_HAS_DUPLICATE'));
    }
    const actorMember = await this.memberRepo.findOne({
      where: { workspaceId, userId: actorUserId },
    });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    if (!(await this.memberCanManageChannels(actorMember)))
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_CHANNEL,
          'Missing MANAGE_CHANNEL permission'
        )
      );

    const viewerCanManage = await this.memberHasWorkspaceManage(actorMember);
    const all = sortChannels(await this.channelRepo.find({ where: { workspaceId } }));
    const visible = new Set(
      all.filter((c) => channelIsListedFor(c, actorUserId, viewerCanManage)).map((c) => c.id)
    );
    const unknown = orderedIds.filter((id) => !visible.has(id));
    if (unknown.length > 0) {
      this.logger.warn(
        `[CHANNEL_ORDER] refused workspace=${workspaceId}: ${unknown.length} id(s) not visible salons of it`
      );
      throw new BadRequestException(channelAreaRefusal('ORDER_NAMES_FOREIGN_SALON'));
    }

    const named = new Set(orderedIds);
    const queue = [...orderedIds];
    const final = all.map((c) => (named.has(c.id) ? queue.shift()! : c.id));
    await this.channelRepo.manager.transaction(async (mgr) => {
      // EVERY SALON ROW OF THE COMMUNITY IS LOCKED IN ONE ORDER (`ORDER BY id`) BEFORE THE FIRST
      // WRITE, the order a departure locks its private salons in. The writes below follow the order
      // the client sent, so without this a reorder crossed a departure on two salons and PostgreSQL
      // aborted one side (`40P01`): a departure retried, a reorder answered 5xx.
      const locked: { id: string }[] = await mgr.query(
        `SELECT id FROM channels WHERE "workspaceId" = $1 ORDER BY id FOR UPDATE`,
        [workspaceId]
      );
      this.logger.debug(
        `[CHANNEL_ORDER] salons locked workspace=${workspaceId} count=${locked.length}`
      );
      for (const [index, id] of final.entries()) {
        await mgr.update(Channel, { id, workspaceId }, { sortOrder: index });
      }
    });

    const workspaceMemberIds = await this.getWorkspaceMemberIds(workspaceId);
    await this.redis.publishChannelEvent(
      'workspace.updated',
      { workspaceId, channelsReordered: true },
      workspaceMemberIds
    );
    return { success: true, workspaceId, orderedIds };
  }

  // ================= CHANNELS =================

  /**
   * Creates a channel inside a workspace. A private one is listed to its creator alone, so it is
   * refused (`REMOVAL_EXCEEDS_ACTOR`) when a member it leaves off holds more than the creator.
   */
  async createChannel(input: CreateChannelDto) {
    // Check actor has permission to manage channels in this workspace
    const actorMember = await this.memberRepo.findOne({
      where: { workspaceId: input.workspaceId, userId: input.actorUserId },
    });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    if (!(await this.memberCanManageChannels(actorMember)))
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_CHANNEL,
          'Missing MANAGE_CHANNEL permission'
        )
      );

    const channelName = validateChannelName(input.name);

    const isPrivate = input.visibility === 'private';
    const creator = input.actorUserId.trim().toLowerCase();

    const channel = this.channelRepo.create({
      workspaceId: input.workspaceId,
      name: channelName,
      isPrivate,
      allowedUsers: isPrivate ? [creator] : [],
      // LAST in the community's order: a new salon never lands between two the bureau arranged.
      sortOrder: await this.nextChannelSortOrder(input.workspaceId),
    });
    // A PRIVATE SALON IS HIDDEN FROM EVERY MEMBER BUT ITS CREATOR, the same removal a salon made
    // private is (`updateChannelAccess`), so it faces the same bound under the same lock: nobody it
    // leaves off may hold more than the creator (user, 2026-10-24: only high ranks make a salon
    // private when an admin exists).
    const savedChannel = isPrivate
      ? await this.withCommunityRemovalLock(input.workspaceId, async (m) => {
          const leftOff = (
            await m.getRepository(ChannelMember).find({ where: { workspaceId: input.workspaceId } })
          )
            .map((member) => member.userId)
            .filter((u) => u.trim().toLowerCase() !== creator);
          await this.assertActorMayRemoveMembers(
            input.workspaceId,
            input.actorUserId,
            leftOff,
            'skip',
            m
          );
          return m.getRepository(Channel).save(channel);
        })
      : await this.channelRepo.save(channel);

    if (isPrivate) {
      // UNWOUND ON FAILURE, exactly as `createWorkspace` unwinds a community whose distribution
      // group could not be minted. A salon marked private with no group of its own is a salon whose
      // seeds have nowhere to go, and the row would sit there looking usable.
      try {
        await this.ensureChannelDistributionGroup(savedChannel, true);
      } catch (e) {
        await this.channelRepo.delete({ id: savedChannel.id });
        this.logger.error(
          `[CHANNEL_GRAINE] private salon unwound channel=${savedChannel.id} - no distribution group: ` +
            `${e instanceof Error ? e.message : String(e)}`
        );
        throw e;
      }
    }

    // A CREATION IS A GRANT, AND EVERY OTHER GRANT HERE ANNOUNCES ITSELF. The three paths that put
    // a user into `allowedUsers` - an accepted invite, an admin join, an added member - each publish
    // this event to `channelAudience`, and each does it AFTER the grant so the newly-admitted person
    // is inside the audience rather than the one person it misses. Creation was the only grant that
    // told nobody, including the creator's own other devices.
    //
    // The consequence was not cosmetic. The only ways into a private salon's distribution group are
    // a full workspace load - post-login, the `online` event, or a deep link - and this event, so a
    // second device already running joined nothing and could not decrypt a word of the salon until
    // it was relaunched. COMM-25 measured it on 2026-08-21: the phone joined the group of all three
    // private salons that existed when it loaded its workspaces, and never heard about the one
    // created nine seconds later. A public salon has the same hole with no MLS consequence - it
    // simply did not appear for anybody until their next load.
    //
    // The audience is derived from access, so a private salon reaches its `allowedUsers` (here, the
    // creator alone, on every device they hold) and a public one reaches the whole community.
    const workspace = await this.workspaceRepo.findOne({ where: { id: savedChannel.workspaceId } });
    const audience = await this.channelAudience(savedChannel);
    await this.announceSalonJoined(
      savedChannel,
      {
        channelId: savedChannel.id,
        channelName: savedChannel.name,
        workspaceId: savedChannel.workspaceId,
        workspaceSlug: workspace?.slug,
        workspaceName: workspace?.name,
        visibility: savedChannel.isPrivate ? 'private' : 'public',
        joinedBy: input.actorUserId,
      },
      audience
    );

    // The creator's row carries what a listing would: the policy and their own verdict on it.
    const creatorWrites = await this.writeDecisionsFor(savedChannel, [input.actorUserId]);
    return {
      id: savedChannel.id,
      workspaceId: savedChannel.workspaceId,
      name: savedChannel.name,
      visibility: savedChannel.isPrivate ? 'private' : 'public',
      writePolicy: savedChannel.writePolicy ?? 'everyone',
      viewerCanWrite: creatorWrites.get(input.actorUserId) === true,
    };
  }

  /**
   * Writes `columns` of one community as ONE column-scoped UPDATE, never a save of the row read
   * earlier: a save of a stale entity re-inserts a deleted row and reverts every column a concurrent
   * writer changed. 0 rows updated means the community is gone, answered 404.
   */
  private async updateWorkspaceColumns(
    workspaceId: string,
    columns: Partial<Pick<Workspace, 'imageMediaId' | 'historyVisibility'>>,
    what: string,
    manager?: EntityManager
  ): Promise<void> {
    const updated = await (manager ? manager.getRepository(Workspace) : this.workspaceRepo).update(
      { id: workspaceId },
      columns
    );
    if (updated.affected !== 1) {
      this.logger.warn(
        `[WORKSPACE] ${what} NOT set, community gone since its read workspace=${workspaceId} affected=${updated.affected ?? 'unknown'}`
      );
      throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));
    }
  }

  /** Updates the workspace's cover image and broadcasts a workspace.updated event to all members. */
  async updateWorkspaceImage(workspaceId: string, actorUserId: string, mediaId: string) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(mediaId)) {
      throw new ForbiddenException(channelAreaRefusal('MEDIA_ID_INVALID'));
    }

    const workspace = await this.workspaceRepo.findOne({ where: { id: workspaceId } });
    if (!workspace)
      throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));

    const actorMember = await this.memberRepo.findOne({
      where: { workspaceId, userId: actorUserId },
    });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    let hasPerm = false;
    if (actorMember.roleIds?.length > 0) {
      const roles = await this.roleRepo.find({ where: { id: In(actorMember.roleIds) } });
      hasPerm = roles.some((r) => r.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE));
    }
    if (!hasPerm)
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_WORKSPACE,
          'Missing MANAGE_WORKSPACE permission'
        )
      );

    // A cover image is only ever one THE ACTOR uploaded (or the one the community already shows): an
    // id is not a secret, and replacing a community's image queues the old one for deletion. The
    // workspace row is re-read FOR UPDATE inside the transaction (what is replaced, and whether
    // anything changed, is decided on the row as it is NOW, not on the read above), then the id is
    // cited under the delete drain's lock: a delete in progress on this id finishes first (the
    // ownership check then finds the object gone) and the lock is released only once the new
    // reference is committed, which is what the drain's last re-scan reads.
    let replaced: string | null = null;
    await this.workspaceRepo.manager.transaction(async (m) => {
      const current = await m
        .getRepository(Workspace)
        .findOne({ where: { id: workspaceId }, lock: { mode: 'pessimistic_write' } });
      if (!current) {
        throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));
      }
      if (mediaId !== current.imageMediaId) {
        await citePublicMediaInTx(
          m,
          this.logger,
          [mediaId],
          actorUserId,
          `workspace=${workspaceId}`
        );
        replaced = current.imageMediaId ?? null;
      }
      await this.updateWorkspaceColumns(workspaceId, { imageMediaId: mediaId }, 'image', m);
    });
    // The replaced image is owed a delete (the id is the one THIS row stored, never a client's).
    if (replaced) {
      await queueMediaDeletes(
        this.workspaceRepo.manager,
        this.logger,
        [replaced],
        'a community image was replaced',
        { swallow: true }
      );
    }

    const workspaceMemberIds = await this.getWorkspaceMemberIds(workspaceId);
    await this.redis.publishChannelEvent(
      'workspace.updated',
      { workspaceId, imageMediaId: mediaId },
      workspaceMemberIds
    );

    return { success: true, workspaceId, imageMediaId: mediaId };
  }

  /**
   * Sets what the community lets a newcomer read, and tells every member.
   *
   * **The server cannot enforce this and does not pretend to.** It holds no seed; the rule is
   * applied by whichever member answers a joiner's history request, which is why the value has to
   * be readable by every device rather than kept as one admin's local preference. Broadcasting it
   * is not a nicety either: a member still holding `shared` in memory would keep handing the past
   * over after an admin had closed it.
   */
  async updateWorkspaceHistoryVisibility(
    workspaceId: string,
    actorUserId: string,
    historyVisibility: HistoryVisibility
  ) {
    if (historyVisibility !== 'shared' && historyVisibility !== 'joined') {
      throw new BadRequestException({
        statusCode: 400,
        code: 'HISTORY_VISIBILITY_INVALID',
        message: `historyVisibility must be 'shared' or 'joined'`,
      });
    }

    const workspace = await this.workspaceRepo.findOne({ where: { id: workspaceId } });
    if (!workspace)
      throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));
    if (
      !(await this.memberHasWorkspacePermission(
        workspaceId,
        actorUserId,
        CHANNEL_PERMISSIONS.MANAGE_WORKSPACE
      ))
    ) {
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_WORKSPACE,
          'Missing MANAGE_WORKSPACE permission'
        )
      );
    }

    await this.updateWorkspaceColumns(workspaceId, { historyVisibility }, 'historyVisibility');
    // Logged at info: it changes what every future joiner may read, it is rare, and it is the only
    // trace of who opened or closed a community's past.
    this.logger.log(
      `[WORKSPACE] historyVisibility=${historyVisibility} workspace=${workspaceId} by=${actorUserId.slice(0, 8)}`
    );

    const workspaceMemberIds = await this.getWorkspaceMemberIds(workspaceId);
    await this.redis.publishChannelEvent(
      'workspace.updated',
      { workspaceId, historyVisibility },
      workspaceMemberIds
    );

    return { success: true, workspaceId, historyVisibility };
  }

  /**
   * Removes the user from the workspace and broadcasts a member-kicked event so other clients clean
   * up their UI.
   *
   * Both halves of the governance postcondition apply here: the last admin is refused until they
   * hand the role over, and the last member leaving takes the community with them.
   */
  async leaveWorkspace(workspaceId: string, userId: string) {
    const workspace = await this.workspaceRepo.findOne({ where: { id: workspaceId } });
    if (!workspace)
      throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));

    const member = await this.memberRepo.findOne({ where: { workspaceId, userId } });
    if (!member)
      throw new NotFoundException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    await this.assertRemovalKeepsAnAdmin(workspaceId, userId);

    // Asked again under the removal lock, where the answer still holds when the row is deleted.
    await this.removeFromWorkspace(workspaceId, userId, 'left', (m) =>
      this.assertExitKeepsAnAdminLocked(m, workspaceId, userId, 'left')
    );

    const remainingMemberIds = await this.getWorkspaceMemberIds(workspaceId);
    // Published before any deletion: the event is what tells the leaver's own devices to drop the
    // community, and its audience is passed explicitly rather than resolved from rows that may be
    // about to disappear.
    await this.redis.publishChannelEvent(
      'channel.member.kicked',
      { workspaceId, kickedUserId: userId, kickedBy: userId },
      [...remainingMemberIds, userId]
    );

    if (remainingMemberIds.length === 0) {
      await this.hardDeleteWorkspace(workspaceId, 'last_member_left', 'nobody');
    }

    return { success: true };
  }

  /**
   * Deletes an entire community, for real, and broadcasts `workspace.deleted` so every member's
   * client drops it from the sidebar and purges its channels locally.
   *
   * Admin-only on purpose: unlike a kick or a channel archive, this acts on everyone at once, so
   * MANAGE_CHANNEL is deliberately NOT enough - only MANAGE_WORKSPACE.
   *
   * It used to archive instead, which kept a mistake recoverable "with two UPDATEs". That stopped
   * being true with Graine: an archived community's messages are ciphertext whose seeds no client
   * keeps, so the rows would survive as something nobody can read, invisible to every screen and
   * impossible to delete afterwards - the exact orphan shape the 2026-08-17 purge had to find by
   * hand. Recoverability that only recovers unreadable rows is not recoverability.
   *
   * `confirmationName` MUST equal the community's name, and it is checked HERE rather than only in
   * the dialog. Not defence in depth for its own sake: the fleet still holds clients built when
   * this call archived, whose confirmation was worded for a reversible action. Turning the server
   * irreversible without a new argument would make those clients destroy a community behind a
   * warning that no longer describes what happens. Requiring an argument they do not send makes
   * them fail closed, which is the only safe way for this change to meet an old client.
   */
  async deleteWorkspace(workspaceId: string, actorUserId: string, confirmationName: string) {
    const workspace = await this.workspaceRepo.findOne({
      where: { id: workspaceId },
    });
    if (!workspace)
      throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));

    const actorMember = await this.memberRepo.findOne({
      where: { workspaceId, userId: actorUserId },
    });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    let hasPerm = false;
    if (actorMember.roleIds?.length > 0) {
      const roles = await this.roleRepo.find({ where: { id: In(actorMember.roleIds) } });
      hasPerm = roles.some((r) => r.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE));
    }
    if (!hasPerm)
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_WORKSPACE,
          'Missing MANAGE_WORKSPACE permission'
        )
      );

    // Checked after the permission checks on purpose: a non-admin must not be able to probe
    // whether a name matches. Trimmed on both sides because a copied name carries whitespace;
    // otherwise exact, since the whole point is having read what is about to be destroyed.
    if (confirmationName.trim() !== workspace.name.trim()) {
      this.logger.warn(
        `[WORKSPACE] delete refused, name mismatch workspace=${workspaceId} by=${actorUserId.slice(0, 8)}`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: 'WORKSPACE_CONFIRMATION_MISMATCH',
        message: 'The confirmation does not match the community name.',
      });
    }

    // Snapshot the audience BEFORE deleting: the event has to reach every member, and the
    // membership rows the broadcast resolves against are about to be gone.
    const memberIds = await this.getWorkspaceMemberIds(workspaceId);
    const slug = workspace.slug;

    await this.hardDeleteWorkspace(workspaceId, 'admin_deleted', { deletedBy: actorUserId });

    await this.redis.publishChannelEvent(
      'workspace.deleted',
      { workspaceId, deletedBy: actorUserId },
      memberIds
    );

    this.logger.log(
      `[WORKSPACE] delete workspace=${workspaceId} slug="${slug}" by=${actorUserId.slice(0, 8)} members=${memberIds.length}`
    );
    return { success: true, workspaceId };
  }

  /** Renames a channel (lowercased) and broadcasts a channel.updated event so connected clients update their sidebar. */
  async renameChannel(channelId: string, actorUserId: string, newName: string) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const actorMember = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId: actorUserId },
    });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    if (!(await this.memberCanManageChannels(actorMember)))
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_CHANNEL,
          'Missing MANAGE_CHANNEL permission'
        )
      );

    const trimmedName = validateChannelName(newName);

    channel.name = trimmedName;
    // The one column: a save of this unlocked copy would write back its visibility and allowlist.
    // The salon's plaintext revision moves in the SAME statement (sealed-names E1b): a sealed record
    // of the old name falls behind it, which is how the plaintext stays the authority while newer.
    // RETURNING hands the writer the revision THIS write produced, read atomically with it: a
    // sealed twin is sealed against it, never against a revision read afterwards (which another
    // admin's write may have moved: two writers would then seal against the same number).
    const updated = await this.channelRepo
      .createQueryBuilder()
      .update(Channel)
      .set({ name: trimmedName, plainRev: () => '"plainRev" + 1' })
      .where('id = :id', { id: channelId })
      .returning('"plainRev"')
      .execute();
    const plainRev = Number((updated.raw as { plainRev: string }[])[0]?.plainRev ?? 0);
    this.logger.debug(
      `[STATE] salon ${channelId.slice(0, 8)} renamed at plain revision ${plainRev}`
    );

    // The new NAME of a private salon is not the community's business.
    const audience = await this.channelAudience(channel);
    await this.redis.publishChannelEvent(
      'channel.updated',
      { channelId, name: channel.name, workspaceId: channel.workspaceId },
      audience
    );

    return { success: true, channelId, name: channel.name, plainRev };
  }

  /** Returns the channel's current access settings plus the workspace's available roles. */
  async getChannelAccess(channelId: string, actorUserId: string) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId: actorUserId },
    });
    if (!member)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    // `allowedUsers` IS the private salon's roster. Being in the community was enough to read it,
    // which handed its membership to people who cannot open the salon - the same question
    // `listChannelMembers` already asks one method away.
    //
    // BUT THE READ MUST NOT BE STRICTER THAN THE WRITE IT PRECEDES. `updateChannelAccess` guards on
    // MANAGE_CHANNEL, so a manager may already REWRITE this list and put themselves on it; refusing
    // them the read protects nothing it does not already hand over, and it removed the only recovery
    // the 2026-08-19 decision promised ("an admin sees it exists and may add themselves in one
    // act"). Measured as COMM-23's original failure: flipping a public salon private submits the
    // panel's allowlist, which for a public salon is EMPTY, and from then on `loadChannelAccess`
    // throws, `accessLoaded` stays false and the access tab renders its error box ALONE - no
    // visibility toggle, no allowlist, no add control, so the promised act had no gesture behind it.
    //
    // This does NOT restore the ambient admin fall-through that went with the per-salon distribution
    // group (see `canAccessChannel`). That one answered "may I read this salon" - its messages, its
    // roster on every listing, its seeds - for every private salon in the community. This answers
    // "may I read the SETTINGS I am already allowed to write", on one channel, from the one panel
    // that writes them.
    const readable = this.canAccessChannel(channel, member, actorUserId);
    const mayManage = readable || (await this.memberCanManageChannels(member));
    if (!mayManage) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }
    if (!readable) {
      // The recovery path, and the only line that says it was taken. Rare by construction: a manager
      // who is on the allowlist is `readable` and never spends the permission query.
      this.logger.log(
        `[CHANNEL_ACCESS] settings served to manager ${actorUserId.slice(0, 8)} outside the allowlist of ${channelId}`
      );
    }

    // WHICH ROLES EACH RESTRICTED POLICY LETS WRITE, by what they grant and never by their name: the
    // access panel shows them under its write-policy select. "Admins and moderators" read as if the
    // role CALLED Moderateur counted, and a community whose Moderateur role had been emptied had no
    // way to see that its moderators could no longer write.
    const roles = await this.roleRepo.find({ where: { workspaceId: channel.workspaceId } });
    const named = (r: ChannelRole) => ({
      id: r.id,
      name: r.name,
      displayLabel: r.displayLabel ?? null,
    });
    return {
      ...channelAccessState(channel),
      writerRoles: {
        admins_moderators: rolesQualifyingFor('admins_moderators', roles).map(named),
        admins: rolesQualifyingFor('admins', roles).map(named),
      },
    };
  }

  /**
   * Updates the channel's visibility, allowed-user list, and write policy. Requires MANAGE_CHANNEL
   * permission.
   *
   * @param baseAccessRevision the {@link Channel.accessRevision} the caller's list was read at. A
   *   rewrite of any other revision is refused whole with `409 CHANNEL_ACCESS_CHANGED`, carrying the
   *   current access: the caller's list predates a write it never saw, and diffing it against the row
   *   would read whoever that write granted as a removal. `undefined` is a client older than the
   *   revision (docs/wiki/legacy-compatibility.md): {@link baselessAllowList} reads its request as
   *   the one gesture it can be, so it drops nobody and grants at most the name it appended.
   */
  async updateChannelAccess(
    channelId: string,
    actorUserId: string,
    isPrivate: boolean,
    allowedUserIds: string[],
    writePolicy?: ChannelWritePolicy,
    baseAccessRevision?: number
  ) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const actorMember = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId: actorUserId },
    });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    if (!(await this.memberCanManageChannels(actorMember)))
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_CHANNEL,
          'Missing MANAGE_CHANNEL permission'
        )
      );

    // A STALE BASE IS REFUSED BEFORE ANYTHING IS COMPUTED FROM IT - no group minted, no eviction
    // begun. Asked again under the lock below, where it is authoritative.
    if (baseAccessRevision !== undefined && baseAccessRevision !== channel.accessRevision) {
      this.refuseStaleAccessRewrite(channel, actorUserId, baseAccessRevision);
    }

    // WHO LOSES ACCESS, COMPUTED BEFORE THE ROW CHANGES. After the save the old roster is gone, and
    // a member dropped from a private salon would keep being routed its seeds with nothing left
    // anywhere to say they should not be.
    const wasPrivate = channel.isPrivate;
    const previousAllowed = new Set(channel.allowedUsers || []);
    const requested = isPrivate ? allowedUserIds.map((u) => u.trim().toLowerCase()) : [];
    const nextAllowed =
      baseAccessRevision === undefined
        ? this.baselessAllowList(channel, actorUserId, isPrivate, requested, writePolicy)
        : requested;
    // MAKING A SALON PRIVATE GRANTS WHOEVER DID IT, the rule `createChannel` already applies to a
    // salon created private. The panel offers its allowlist only once the SERVER holds the salon
    // private (members are granted one at a time, at once), so the flip always arrives with an empty
    // list - and an empty private salon is one nobody can open, its maker included, which is the
    // state `chat_no_allowed_members_warning` names. COMM-23 granted the owner by hand for this.
    // The line narrating it is written AFTER the save (`grantedMaker`): the removal bound below may
    // still refuse the flip, and a line stating an outcome before it is decided is false whenever
    // the write is refused (RM-6, 2026-10-26).
    const actorNormalised = actorUserId.trim().toLowerCase();
    const grantedMaker = isPrivate && !wasPrivate && !nextAllowed.includes(actorNormalised);
    if (grantedMaker) nextAllowed.push(actorNormalised);
    // ONLY WHILE IT STAYS PRIVATE. A salon going public loses its group entirely a few lines below,
    // and that retirement supersedes every per-user cut - evicting people who are about to regain
    // access as ordinary community members would be work with no reader.
    const dropped =
      wasPrivate && isPrivate ? [...previousAllowed].filter((u) => !nextAllowed.includes(u)) : [];

    // EVERYONE WHO LOSES SIGHT OF THE SALON IS REMOVED FROM IT, and faces the removal bound - not
    // only a private allowlist's diff. Going private takes the salon from every member left off the
    // list, so the population is the audience before (the allowlist, or the whole community while
    // public) minus the audience after; going public takes it from nobody. So a member holding only
    // `channel.manage` cannot make a salon private while it leaves off someone who outranks them
    // (user, 2026-10-24: only high ranks make a salon private when an admin exists).
    const losingSight = (communityMemberIds: readonly string[]): string[] =>
      isPrivate
        ? (wasPrivate ? [...previousAllowed] : communityMemberIds).filter(
            (u) => !nextAllowed.includes(u.trim().toLowerCase())
          )
        : [];
    // WHO THIS SAVE ADDS: every name of a salon becoming private (`gained` below says why), else the
    // names the row does not hold yet. Only these are judged as grantees - an entry already on the
    // row is not re-judged by an edit that does not add it.
    const addedTo = (current: Channel): string[] => {
      const held = new Set(current.isPrivate ? current.allowedUsers || [] : []);
      return nextAllowed.filter((u) => !held.has(u));
    };
    // Answered BEFORE any call to chat-delivery (the group minted below, the first evictions), so a
    // refused rewrite mints and cuts nothing - the actor first, then whoever it grants. A PREVIEW,
    // read without a lock: asked again under the lock before the save, where it is the authority.
    const earlyMembers = await this.memberRepo.find({
      where: { workspaceId: channel.workspaceId },
    });
    await this.assertActorMayRemoveMembers(
      channel.workspaceId,
      actorUserId,
      losingSight(wasPrivate ? [] : earlyMembers.map((member) => member.userId)),
      'skip',
      undefined,
      earlyMembers
    );
    this.assertGranteesAreMembers(channel, actorUserId, addedTo(channel), earlyMembers, false);

    // MINTED UNDER THE SALON'S ROW LOCK (inside the transaction below), and allowed to abort the
    // save - the same asymmetry as a community departure. Going private without a group would leave
    // the salon's seeds nowhere to go; a failed mint rolls the save back and the salon stays public.
    // Under the lock because a retirement (`retireChannelDistributionGroup`) takes the same lock: a
    // mint outside it could be deleted by a retirement that ran between the mint and the commit,
    // leaving a PRIVATE salon with no group. The people this save drops leave the salon's group as
    // one departure, the save being its roster write; `dropped` is non-empty only while the salon
    // stays private, so its group is the one cut.
    const mintedGroup = isPrivate && !wasPrivate;
    // Set once the mint returned inside the transaction: a refusal before it minted nothing.
    let mintedGroupId: string | null = null;
    try {
      await this.departDistributionGroups(
        this.channelCuts(channel, dropped),
        'access_updated',
        channel.workspaceId,
        async (m) => {
          // THE ROW IS RE-READ `FOR UPDATE` UNDER THE LOCK. `dropped` and the first evictions came
          // from the copy read above, at the caller's base revision; if any access write committed
          // since, they name the wrong people, and saving this list would erase that write. Refused
          // whole and retryable: the departure is abandoned, so nobody is cut off.
          const locked = await m.getRepository(Channel).findOne({
            where: { id: channelId },
            lock: { mode: 'pessimistic_write' },
          });
          if (!locked)
            throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));
          if (locked.accessRevision !== channel.accessRevision) {
            this.refuseStaleAccessRewrite(locked, actorUserId, channel.accessRevision);
          }
          if (mintedGroup) {
            const groupId = await this.mintSalonGroup(channelId);
            mintedGroupId = groupId;
            locked.distributionGroupId = groupId;
            channel.distributionGroupId = groupId;
          }
          // WHO GAINS SIGHT OF THE SALON'S PAST, read from the locked row: a private salon's new
          // names, or, when it goes public, every member it did not name. Their unread count starts
          // at this save (`floorUnreadAtGrant`). Going private gains nobody: they all saw it already.
          // Captured now: the save below overwrites `locked.isPrivate` before the floor is written.
          const lockedWasPrivate = locked.isPrivate;
          const heldBefore = new Set(lockedWasPrivate ? locked.allowedUsers || [] : []);
          const gainsSight = (userId: string): boolean => {
            const u = userId.trim().toLowerCase();
            return (
              lockedWasPrivate && !heldBefore.has(u) && (!isPrivate || nextAllowed.includes(u))
            );
          };
          const anyoneGains =
            lockedWasPrivate && (!isPrivate || nextAllowed.some((u) => !heldBefore.has(u)));
          // THE COMMUNITY'S MEMBERSHIP ROWS, READ ONCE AND LOCKED, for both checks below. A kick that
          // committed while this waited on the removal lock cut no salon when it read none naming
          // its target, so the revision above did not move: only a membership read here sees it. The
          // actor first (a kicked actor is a 403), then whoever this save adds - without that, a
          // non-member would be saved onto the allowlist. SHARE-LOCKED, unless this save writes the
          // gainers' rows: then `FOR UPDATE`, because two writers each upgrading a shared lock on the
          // same row deadlock. In id order, so two such saves meet on their first common row.
          const lockedMembers = await m.getRepository(ChannelMember).find({
            where: { workspaceId: channel.workspaceId },
            order: { id: 'ASC' },
            lock: { mode: anyoneGains ? 'pessimistic_write' : 'pessimistic_read' },
          });
          await this.assertActorMayRemoveMembers(
            channel.workspaceId,
            actorUserId,
            losingSight(wasPrivate ? [] : lockedMembers.map((member) => member.userId)),
            'skip',
            m,
            lockedMembers
          );
          this.assertGranteesAreMembers(locked, actorUserId, addedTo(locked), lockedMembers, true);
          locked.isPrivate = isPrivate;
          locked.allowedUsers = nextAllowed;
          if (writePolicy) {
            locked.writePolicy = writePolicy;
          }
          locked.accessRevision += 1;
          await m.getRepository(Channel).save(locked);
          channel.accessRevision = locked.accessRevision;
          // Whoever no longer reads the salon keeps no "named you" entry in it: the same departure
          // as a removal ({@link stripFromChannels}), in THIS transaction, so the register's "loses
          // the salon" holds. A salon going public takes sight from nobody.
          if (isPrivate) {
            const dropped = await m.query(
              `DELETE FROM channel_unread_mentions
                WHERE "channelId" = $1 AND NOT (lower("userId") = ANY($2::text[]))`,
              [channelId, nextAllowed]
            );
            this.logger.debug(
              `[CHANNEL_MENTIONS] access rewrite channel=${channelId} dropped=${Array.isArray(dropped) ? (dropped[1] ?? 0) : 0}`
            );
          }
          if (anyoneGains) {
            await this.floorUnreadAtGrant(
              m,
              channelId,
              lockedMembers
                .filter((member) => gainsSight(member.userId))
                .map((member) => member.id),
              'access_rewrite'
            );
          }
        }
      );
    } catch (e) {
      // A group minted before the failure is LEFT, never retired from here (inert while the salon
      // is public, and the next flip's idempotent mint returns it). A refusal before the mint made
      // none.
      if (mintedGroupId) {
        this.logger.warn(
          `[CHANNEL_GRAINE] privacy refused, minted group kept channel=${channelId} ` +
            `group=${mintedGroupId} by=${actorUserId.slice(0, 8)}`
        );
      } else if (mintedGroup) {
        this.logger.warn(
          `[CHANNEL_GRAINE] privacy refused before any group was minted channel=${channelId} ` +
            `by=${actorUserId.slice(0, 8)}`
        );
      }
      throw e;
    }
    channel.isPrivate = isPrivate;
    channel.allowedUsers = nextAllowed;
    if (writePolicy) {
      channel.writePolicy = writePolicy;
    }
    if (grantedMaker) {
      this.logger.log(
        `[CHANNEL_ACCESS] made private by ${actorUserId.slice(0, 8)}, granting them channel=${channelId} revision=${channel.accessRevision}`
      );
    }

    // AFTER the save, and best-effort: the salon is public now, so its own group distributes to a
    // roster nothing consults - inert if it survives, and refusing the change over it would be
    // worse. The community's group takes over from here.
    if (!isPrivate && wasPrivate) await this.retireChannelDistributionGroup(channel, 'made_public');

    // WHO THIS SAVE LET IN. Not simply the roster's diff: three populations have to hear about it,
    // for two different reasons, and only the first of them is a diff at all.
    //
    //  - private -> private: the users named now and not before. They gain sight of the salon AND a
    //    group to enter.
    //  - public -> private: EVERY user named now. They could all see the salon already, so in access
    //    terms nothing was gained - but the group is BRAND NEW (`ensureChannelDistributionGroup`
    //    minted it above) and not one of them is on it. `previousAllowed` is evidence about who
    //    could SEE the salon and never about who is on a group that did not exist, so diffing
    //    against it here would answer a question nobody asked. COMM-23 measured the omission: one
    //    delivery row and epoch 0, against two rows and epoch 1 on the create path.
    //  - private -> public: everyone in the community who could not see it before. There is no group
    //    to enter - the community's own carries a public salon's seeds and they are all on that
    //    already - but the salon is absent from their screen entirely, because `channel.updated`
    //    maps over the rows a client already holds and creates none.
    const audience = await this.channelAudience(channel);
    const gained = isPrivate
      ? wasPrivate
        ? nextAllowed.filter((u) => !previousAllowed.has(u))
        : nextAllowed
      : wasPrivate
        ? audience.filter((u) => !previousAllowed.has(u))
        : [];
    await this.announceChannelAccessGranted(channel, gained);

    // THE RULE CHANGED FOR PEOPLE WHO ARE ALREADY LOOKING AT THE SALON, and until 2026-08-20 they
    // learned of it only on their next full load: COMM-7 found a member still holding a composer in
    // a salon that had just been reserved for administrators, typing into it and collecting a 403.
    // The server refusing correctly is half a rule - the other half is the person being told.
    //
    // THE DECISION TRAVELS, NEVER THE POLICY, so the audience is SPLIT BY THE ANSWER and each half
    // is sent its own: one payload cannot carry a per-viewer verdict, and a client holds none of the
    // roles it would need to derive one. Two publishes at most, whatever the community's size.
    const decisions = await this.writeDecisionsFor(channel, audience);
    for (const mayWrite of [true, false]) {
      const half = audience.filter((u) => (decisions.get(u) ?? true) === mayWrite);
      if (half.length === 0) continue;
      await this.redis.publishChannelEvent(
        'channel.updated',
        {
          channelId,
          workspaceId: channel.workspaceId,
          isPrivate: channel.isPrivate,
          // The policy travels WITH the verdict so the client's row keeps it current: a later
          // `workspace.role.changed` redraws the composer from it (`canWriteByPolicy`).
          writePolicy: channel.writePolicy ?? 'everyone',
          viewerCanWrite: mayWrite,
        },
        half
      );
    }
    this.logger.log(
      `[CHANNEL] access updated channel=${channelId} private=${channel.isPrivate} ` +
        `writePolicy=${channel.writePolicy ?? 'everyone'} audience=${audience.length} ` +
        `mayWrite=${[...decisions.values()].filter(Boolean).length} ` +
        `revision=${channel.accessRevision} base=${baseAccessRevision ?? 'none'}`
    );

    return { ok: true, ...channelAccessState(channel) };
  }

  /**
   * What a rewrite with NO base (a client older than the access revision, see
   * docs/wiki/legacy-compatibility.md) may do, read from the only panel such a client can run.
   *
   * Every client the `1.0.3` floor admits runs the panel of 2026-09-28 (`v0.18.29`), whose three
   * gestures are known exactly, and its list is the one it read when the tab opened - so the list is
   * EVIDENCE OF NOTHING but the one name it appended:
   *  - Add: `(isPrivate as read, list + pick)`, no write policy - the pick is the LAST element;
   *  - the visibility toggle: `(!isPrivate as read, list)`, no write policy - going private, the list
   *    of a public salon, which that panel always holds empty;
   *  - the write policy: `(isPrivate as read, list, policy)`.
   *
   * So, refused `409 CHANNEL_ACCESS_CHANGED` when the request flips the visibility in a way no fresh
   * gesture would: with a write policy (a policy save never flips), or going private with a list
   * (the toggle sends none) - both are a panel that read the other visibility. Otherwise a salon that
   * stays private gains at most the appended pick, and nobody is dropped: an absence from a stale
   * list is not a removal (its trash is the per-member DELETE), and a name present in it is not a
   * grant (it may have been revoked since).
   */
  private baselessAllowList(
    channel: Channel,
    actorUserId: string,
    isPrivate: boolean,
    requested: string[],
    writePolicy: ChannelWritePolicy | undefined
  ): string[] {
    const previous = channel.allowedUsers || [];
    if (
      isPrivate !== channel.isPrivate &&
      (writePolicy !== undefined || (isPrivate && requested.length > 0))
    ) {
      this.refuseStaleAccessRewrite(channel, actorUserId, 'none');
    }
    if (!isPrivate) return [];
    if (!channel.isPrivate) return []; // going private, with the empty list the toggle sends
    const pick = writePolicy === undefined ? requested[requested.length - 1] : undefined;
    const next = pick && !previous.includes(pick) ? [...previous, pick] : [...previous];
    const ignored =
      requested.filter((u) => !next.includes(u)).length +
      previous.filter((u) => !requested.includes(u)).length;
    if (ignored > 0) {
      this.logger.warn(
        `[CHANNEL_ACCESS] baseless rewrite (client older than the access revision) - ${ignored} ` +
          `name(s) of its list ignored, granted=${pick && next.length > previous.length ? 1 : 0} ` +
          `channel=${channel.id} by=${actorUserId.slice(0, 8)} revision=${channel.accessRevision}`
      );
    }
    return next;
  }

  /**
   * Refuses an access rewrite computed at `base` while the salon is at another revision: the typed
   * `409 CHANNEL_ACCESS_CHANGED`, carrying the CURRENT access so the caller can show it at once.
   */
  private refuseStaleAccessRewrite(
    current: Channel,
    actorUserId: string,
    base: number | 'none'
  ): never {
    this.logger.warn(
      `[CHANNEL_ACCESS] refused - the salon changed since it was read channel=${current.id} ` +
        `by=${actorUserId.slice(0, 8)} base=${base} current=${current.accessRevision}`
    );
    throw new ConflictException({
      statusCode: 409,
      code: CHANNEL_ACCESS_CHANGED,
      message: 'The salon access changed meanwhile, retry.',
      current: channelAccessState(current),
    });
  }

  /**
   * Refuses an access rewrite that ADDS someone who is not a member of the salon's community: the
   * typed `409 CHANNEL_GRANTEE_NOT_MEMBER`, carrying the access of `channel`.
   *
   * Judged against `members`, the caller's read of the community's membership rows - so the one
   * read serves this and {@link assertActorMayRemoveMembers} alike. `locked` says which read it is:
   * the early PREVIEW, read without a lock so a crafted grant of a non-member is refused before a
   * group is minted or an eviction begins; or the AUTHORITY, rows share-locked inside the community
   * removal lock's transaction, so a kick or departure that committed while the rewrite waited is
   * seen and none can commit before the save does. Matched case-blind, because an allowlist entry
   * is lowercased and a membership row keeps its id as written.
   */
  private assertGranteesAreMembers(
    channel: Channel,
    actorUserId: string,
    granteeIds: readonly string[],
    members: readonly ChannelMember[],
    locked: boolean
  ): void {
    if (granteeIds.length === 0) return;
    const memberIds = new Set(members.map((r) => r.userId.trim().toLowerCase()));
    const absent = granteeIds.filter((u) => !memberIds.has(u.trim().toLowerCase()));
    if (absent.length === 0) return;
    this.logger.warn(
      `[CHANNEL_ACCESS] refused - the rewrite grants ${absent.length} non-member(s) ` +
        `channel=${channel.id} by=${actorUserId.slice(0, 8)} first=${absent[0].slice(0, 8)} ` +
        `revision=${channel.accessRevision} locked=${locked}`
    );
    throw new ConflictException({
      statusCode: 409,
      code: CHANNEL_GRANTEE_NOT_MEMBER,
      message: 'Someone this list grants is not a member of the community.',
      current: channelAccessState(channel),
    });
  }

  /**
   * Deletes a salon, for real - its row, its messages and its key-distribution group.
   *
   * IT USED TO ARCHIVE, which was the community's own defect one scope down. `archived = true` hid
   * the salon from every listing while the same call destroyed the group holding its seeds, so a
   * private salon's messages survived as ciphertext no client on earth could open: invisible to
   * every screen, unreachable by every route, and removable only by deleting the whole community.
   * Nothing could bring it back either - there is no un-archive anywhere in this service, and never
   * was. The reasoning is {@link deleteWorkspace}'s, unchanged one level down: recoverability that
   * only recovers unreadable rows is not recoverability.
   *
   * NO CONFIRMATION ARGUMENT, and the asymmetry with `deleteWorkspace` is a measurement rather than
   * an oversight. That call needed one because the fleet held clients whose dialog described a
   * REVERSIBLE action, and making the server irreversible behind that wording would have destroyed
   * a community behind a warning that no longer described it. This dialog has read "Supprimer
   * definitivement le canal #x ?" since 2026-06-16, which is the first version of the string that
   * ever shipped: every client in the field already promises exactly what this now does, so there
   * is nothing to fail closed against and an argument would only break them for no gain.
   *
   * MANAGE_CHANNEL is enough here where the community demands MANAGE_WORKSPACE. A salon is one room
   * and governing rooms is what that permission IS; deleting a community acts on everyone at once.
   */
  async deleteChannel(channelId: string, actorUserId: string) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const actorMember = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId: actorUserId },
    });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    if (!(await this.memberCanManageChannels(actorMember)))
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_CHANNEL,
          'Missing MANAGE_CHANNEL permission'
        )
      );

    // Snapshot the audience BEFORE anything goes. `channelAudience` reads the salon's own roster off
    // the row this is about to delete, so afterwards there is nobody left to address the event to -
    // the same reason `deleteWorkspace` takes its member ids first.
    const audience = await this.channelAudience(channel);
    const workspaceId = channel.workspaceId;

    // BEFORE the transaction, and allowed to ABORT it - the one line separating this from the
    // archive it replaces. `retireChannelDistributionGroup` swallows its failure deliberately: there
    // the salon survives, so a group outliving its retirement is inert and refusing the change would
    // be worse. Here the row is about to be gone, and a group nothing names any more is exactly the
    // orphan the 2026-08-17 purge had to find by hand. Failing here leaves the salon whole and the
    // deletion retryable, which is the only outcome that stays reconcilable.
    if (channel.distributionGroupId) {
      await deleteDistributionGroup(this.internalSecret, channelScope(channel.id));
    }

    // Named by hand for the reason `hardDeleteWorkspace` gives: there is not one foreign key on
    // `channels`, so nothing cascades and nothing would complain if a table were forgotten.
    // `channel_messages` is the only one keyed by channel - checked, not assumed.
    await this.channelRepo.manager.transaction(async (mgr) => {
      await mgr.delete(ChannelMessage, { channelId });
      // The salon's sealed name record: the salon row locked first (the one lock order).
      await deleteSalonSealedStateRecords(mgr, channelId);
      await mgr.delete(Channel, { id: channelId });
    });

    await this.redis.publishChannelEvent('channel.deleted', { channelId, workspaceId }, audience);

    this.logger.log(
      `[CHANNEL] delete channel=${channelId} workspace=${workspaceId} ` +
        `private=${channel.isPrivate} group=${channel.distributionGroupId ?? 'none'} ` +
        `by=${actorUserId.slice(0, 8)} audience=${audience.length}`
    );

    return { success: true };
  }

  /**
   * Lists the channels a user may see in a workspace.
   *
   * MAY SEE, not may read, and the two stopped being the same thing on 2026-08-19: an
   * administrator is shown a private salon they have not joined - its name, its `viewerHasAccess:
   * false`, and nothing else. Every other route still refuses them its messages, its roster and its
   * seeds, because all of those go through `canAccessChannel`, which says no until they join.
   *
   * The row exists so the join is REACHABLE. Without it, making the admin bypass explicit would
   * have made private salons invisible to the only people who can moderate them - and what leaks
   * is a salon's existence, to someone who can add themselves to it in one click anyway.
   *
   * The same projection as `getWorkspaceBySlug` and deliberately so: two lists of the same channels
   * differing in one field is a client that renders a salon one way through the sidebar and another
   * through the community page.
   */
  async listChannelsForUser(workspaceId: string, userId: string) {
    const member = await this.memberRepo.findOne({ where: { workspaceId, userId } });
    if (!member)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    // THE VIEWER'S STANDING, resolved once for every salon. This is the SIDEBAR's listing, and until
    // 2026-11-10 it carried neither `writePolicy` nor `viewerCanWrite` - only `getWorkspaceBySlug`
    // did - so every load drew a composer in every restricted salon, and only a live
    // `channel.updated` ever took one away (production: a moderator whose role granted nothing typed
    // into an "admins and moderators" salon and collected a 403).
    const heldRoles = member.roleIds?.length
      ? await this.roleRepo.find({ where: { id: In(member.roleIds) } })
      : [];
    const standing = standingOfPermissions(heldRoles.flatMap((r) => r.permissions));
    const viewerCanManage = rolesGrantManageWorkspace(member.roleIds, heldRoles);
    const channels = sortChannels(await this.channelRepo.find({ where: { workspaceId } }));
    const visible: Array<{
      id: string;
      workspaceId: string;
      name: string;
      visibility: 'public' | 'private';
      viewerHasAccess: boolean;
      writePolicy: ChannelWritePolicy;
      viewerCanWrite: boolean;
    }> = [];
    for (const channel of channels) {
      const hasAccess = this.canAccessChannel(channel, member, userId);
      if (!channelIsListedFor(channel, userId, viewerCanManage)) continue;
      const writePolicy: ChannelWritePolicy = channel.writePolicy ?? 'everyone';
      visible.push({
        id: channel.id,
        workspaceId: channel.workspaceId,
        name: channel.name,
        visibility: channel.isPrivate ? 'private' : 'public',
        viewerHasAccess: hasAccess,
        writePolicy,
        viewerCanWrite: writePolicyAllows(writePolicy, standing),
      });
    }
    return visible;
  }

  /** True when the member holds a role carrying MANAGE_WORKSPACE. */
  private async memberHasWorkspaceManage(member: ChannelMember): Promise<boolean> {
    if (!member.roleIds?.length) return false;
    const roles = await this.roleRepo.find({ where: { id: In(member.roleIds) } });
    return rolesGrantManageWorkspace(member.roleIds, roles);
  }

  /**
   * Whether the member may govern the salons of their workspace - {@link roleGrantsChannelManagement}
   * over the roles they hold. Every salon-governing write refuses on it, and the listings send it.
   */
  private async memberCanManageChannels(member: ChannelMember): Promise<boolean> {
    if (!member.roleIds?.length) return false;
    const roles = await this.roleRepo.find({ where: { id: In(member.roleIds) } });
    return roles.some((r) => roleGrantsChannelManagement(r.permissions));
  }

  /**
   * Whether the user has an active MLS device registered in chat-delivery.
   *
   * FAILS CLOSED, since 2026-08-19. It used to answer `true` on a non-2xx AND on any thrown error
   * AND on an unset secret, so the day its URL was missing the `/api` prefix it was a constant
   * `true` - a guard nobody had, for as long as nobody looked. Now it answers only what a genuine
   * 200 said, and anything else throws out of `fetchUserDeviceCount`.
   *
   * @throws ServiceUnavailableException when the question could not be asked
   */
  private async userHasMlsDevices(userId: string): Promise<boolean> {
    return (await fetchUserDeviceCount(this.internalSecret, userId)) > 0;
  }

  /**
   * The role an invitation may grant its invitee, or a refusal - never a silent downgrade, because
   * a member invited as something other than what was asked would be a grant nobody chose.
   *
   * Inviting is `member.invite` (or `channel.manage`); granting a role is role management. So the
   * invitation grants the community's base role - what an invite link grants - unless the request
   * names another role AND `actorMayGrantRole` lets this actor hand it out, the same right the
   * role-management endpoints require, bounded by what the actor holds. No role named means the
   * base role. A named role the community does not have grants nothing, as it always has.
   *
   * @throws ForbiddenException `INVITE_ROLE_NOT_GRANTABLE` when the actor may not grant that role
   */
  private async resolveInviteGrantedRole(
    workspaceId: string,
    actorUserId: string,
    actorRoles: readonly ChannelRole[],
    requestedName: string | undefined
  ): Promise<ChannelRole | null> {
    const roles = await this.roleRepo.find({ where: { workspaceId } });
    const base = this.baseMemberRole(roles);
    if (!requestedName) return base;
    const wanted = this.mapRoleInputToWorkspaceRoleName(requestedName);
    if (wanted === base?.name) return base;
    const role = roles.find((r) => r.name === wanted) ?? null;
    // A role is matched by its own name first, so a community that calls a higher role "Membre"
    // can grant it by invitation. Only where no role carries that name does "Membre" (or "member")
    // mean the base role: no client above the floor sends it for an ordinary invitation (#2277
    // sends no role at all), and a caller naming the generic word still gets the base role.
    if (!role) {
      if (wanted !== 'Membre') return null;
      this.logger.debug(
        `[INVITE] "Membre" read as the base role=${base?.id ?? 'none'} workspace=${workspaceId}`
      );
      return base;
    }
    if (role.id === base?.id) return role;

    const actorPermissions = [...new Set(actorRoles.flatMap((r) => r.permissions))];
    if (actorMayGrantRole(actorPermissions, role.permissions)) {
      this.logger.debug(
        `[INVITE] grant of role=${role.id} allowed workspace=${workspaceId} by=${actorUserId.slice(0, 8)}`
      );
      return role;
    }
    this.logger.warn(
      `[INVITE] refused - role=${role.id} not grantable by actor workspace=${workspaceId} by=${actorUserId.slice(0, 8)}`
    );
    throw new ForbiddenException({
      statusCode: 403,
      code: INVITE_ROLE_NOT_GRANTABLE,
      message: 'This invitation cannot grant that role.',
    });
  }

  /**
   * Invites a user to a channel: makes them a member of the community if they are not one yet, and
   * for a private channel adds them to `allowedUsers`.
   *
   * It hands back NO key material, and cannot: a channel message is sealed under a Graine session
   * whose seed only its sender's devices hold. What the invitee reads of the past is decided by
   * `historyVisibility` and answered by another member over the distribution group, never here.
   */
  async inviteToChannel(channelId: string, input: ChannelInviteDto) {
    const admissionVoucher = narrowAdmissionVoucher(input.admissionVoucher);
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const workspace = await this.workspaceRepo.findOne({ where: { id: channel.workspaceId } });

    // Check if actor has permission to invite
    const actorMember = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId: input.actorUserId },
    });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    const actorRoles =
      actorMember.roleIds?.length > 0
        ? await this.roleRepo.find({ where: { id: In(actorMember.roleIds) } })
        : [];
    const hasPerm = actorRoles.some((r) =>
      r.permissions.some((p) => INVITING_PERMISSIONS.includes(p))
    );
    if (!hasPerm)
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.INVITE_MEMBERS,
          'Missing INVITE_USERS permission'
        )
      );

    // Decided before anything is asked of another service: the role is in the request already.
    const grantedRole = await this.resolveInviteGrantedRole(
      channel.workspaceId,
      input.actorUserId,
      actorRoles,
      input.roleName
    );

    // A block closes this door too, and INSIDE A SHARED COMMUNITY as much as outside it. Almost
    // every salon invitation is issued from a community both people belong to, so exempting that
    // case would have left the block applying to nothing a salon could do.
    //
    // The refusal is neutral on purpose: it says the person cannot be invited, never who blocked
    // whom. It carries a `code` rather than a sentence, like the device refusal below - a client
    // that had to read the wording to tell these two apart would break the day it is reworded.
    if (await isBlockedBetween(this.channelRepo.manager, input.actorUserId, input.targetUserId)) {
      this.logger.log(
        `[INVITE] refused, block between actor=${sanitizeLog(input.actorUserId)} target=${sanitizeLog(input.targetUserId)}`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: 'USER_BLOCKED',
        message: 'This person cannot be added.',
      });
    }

    // Nor across the review cohort's boundary, either way (review-cohort.ts): neither the inviter
    // and the invitee, nor the invitee and anybody already in the community.
    if (
      !sameSideOfReviewCohort(input.actorUserId, input.targetUserId) ||
      (await this.communityCrossesCohortLogged(channel.workspaceId, input.targetUserId))
    ) {
      this.logger.log(`[INVITE] refused across the review cohort's boundary channel=${channelId}`);
      throw new ReviewCohortBoundaryException('This person cannot be added.');
    }

    // Reject early if the invitee has no MLS device - the key DM could never be delivered.
    //
    // TWO OUTCOMES, TWO ANSWERS. This throws `ServiceUnavailableException` when it could not ask,
    // which is deliberately NOT this branch: "this person has not installed Canari" is advice about
    // them, and "the key service cannot be reached" is a retry about us. Rounding the second into
    // the first is what the old fail-open version did in reverse, and it told the inviter their
    // invitation had gone through.
    const hasDevices = await this.userHasMlsDevices(input.targetUserId);
    if (!hasDevices) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'USER_HAS_NO_DEVICE',
        message: `User ${input.targetUserId} has not yet set up Canari on any device.`,
      });
    }

    // Add target user as member if not already
    let targetMember = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId: input.targetUserId },
    });

    const isNewMember = !targetMember;

    if (!targetMember) {
      targetMember = this.memberRepo.create({
        workspaceId: channel.workspaceId,
        userId: input.targetUserId,
        roleIds: grantedRole ? [grantedRole.id] : [],
        // The inviting device's signed admission (channel-encryption section 25). Only on a row
        // this call creates: an existing member's proof is theirs, and a salon invitation of a
        // member already in is not an admission to the community.
        admissionVoucher,
      });
      // Admitted under the removal lock, into a community that still has members, by an inviter who
      // still holds the right to invite there: both read above before any lock, and a departure or a
      // role change of the inviter may have committed since.
      const row = targetMember;
      await this.withCommunityRemovalLock(channel.workspaceId, async (m) => {
        await this.assertCommunityHasMembersLocked(m, channel.workspaceId, 'salon_invite');
        const inviterNow = await m.getRepository(ChannelMember).findOne({
          where: { workspaceId: channel.workspaceId, userId: input.actorUserId },
        });
        const inviterPermissions = inviterNow ? await this.permissionsOfMember(inviterNow, m) : [];
        if (!inviterPermissions.some((p) => INVITING_PERMISSIONS.includes(p))) {
          this.logger.warn(
            `[INVITE] REFUSED under the removal lock - the inviter may no longer invite ` +
              `workspace=${channel.workspaceId} by=${input.actorUserId.slice(0, 8)} member=${inviterNow !== null}`
          );
          throw new ForbiddenException(
            permissionMissingRefusal(
              CHANNEL_PERMISSIONS.INVITE_MEMBERS,
              'Missing INVITE_USERS permission'
            )
          );
        }
        row.sortOrder = await this.nextMemberSortOrder(
          input.targetUserId,
          m.getRepository(ChannelMember)
        );
        await m.getRepository(ChannelMember).save(row);
      });
      this.logger.log(
        `[INVITE] member added workspace=${channel.workspaceId} user=${input.targetUserId.slice(0, 8)} voucher=${admissionVoucher ? 'yes' : 'no'}`
      );
    }

    if (isNewMember) {
      // ACCESS IS GRANTED BEFORE IT IS ANNOUNCED, and the order is the whole point: the audience of
      // the announcement is derived from `allowedUsers`, so granting afterwards would address the
      // invitation to everyone EXCEPT the person invited. THE LOCKED ROW DECIDES, NEVER THE READ AT THE
      // TOP: a salon read public that was made private meanwhile is granted here and announced private.
      const granted = await this.grantPrivateChannelAccess(channelId, input.targetUserId);
      // GONE: no event at all - announcing it would hand the private salon's name to the whole
      // community as a public one. The membership this call created is taken back through the one
      // departure path (its admission voucher goes with the row), so nothing is left half-made.
      if (granted.outcome === 'gone') {
        await this.removeFromWorkspace(channel.workspaceId, input.targetUserId, 'invite_withdrawn');
        throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));
      }
      // Removed since their row was written: nobody to announce to, and nothing granted.
      if (granted.outcome === 'not_member') {
        throw new ConflictException({
          statusCode: 409,
          code: CHANNEL_ACCESS_CHANGED,
          message: 'The salon access changed meanwhile, retry.',
        });
      }
      // Made public meanwhile: the community membership above is the whole grant.
      if (granted.outcome === 'public') channel.isPrivate = false;
      else if (granted.outcome === 'granted') {
        // The row was read public and is private now (a flip after the read): the locked row is
        // the truth, the announcement says what the salon IS.
        channel.isPrivate = true;
        channel.allowedUsers = granted.channel.allowedUsers;
        channel.accessRevision = granted.channel.accessRevision;
      }

      // Publish event to notify the invited user and connected clients
      const audience = await this.channelAudience(channel);
      await this.announceSalonJoined(
        channel,
        {
          channelId,
          channelName: channel.name,
          workspaceId: channel.workspaceId,
          workspaceSlug: workspace?.slug,
          workspaceName: workspace?.name,
          visibility: channel.isPrivate ? 'private' : 'public',
          roleName: grantedRole?.name ?? this.mapRoleInputToWorkspaceRoleName(input.roleName),
          joinedBy: input.targetUserId,
          invitedBy: input.actorUserId,
          // Orders this grant against a removal of the same salon (`announceSalonRemoval`).
          accessRevision: channel.accessRevision,
        },
        audience
      );
    }

    return {
      success: true,
      userId: input.targetUserId,
      alreadyMember: !isNewMember,
    };
  }

  /**
   * Removes the calling user from a PRIVATE channel.
   *
   * Only a private channel can be left, because only a private channel holds per-user access
   * (`allowedUsers`). A public one is readable by every member of the community and has no row
   * naming the leaver, so there is nothing here to remove and the honest answer is a refusal:
   * this used to delete their COMMUNITY membership instead, which put them outside a community
   * their client still displayed - and every workspace-scoped call, "leave the community"
   * included, then answered 404. Leaving a community is `leaveWorkspace`, and a channel-scoped
   * operation may not stand in for it. See `removeMemberFromChannel` for the same rule applied to
   * the admin-side removal.
   */
  async leaveChannel(channelId: string, input: ChannelLeaveDto) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId: input.userId },
    });
    if (!member)
      throw new NotFoundException(communityRefusal(COMMUNITY_MEMBER_NOT_FOUND, 'Member not found'));

    if (!channel.isPrivate) {
      this.logger.debug(
        `[CHANNEL] refused leave of public channel=${channelId} by=${input.userId.slice(0, 8)}`
      );
      throw new BadRequestException(channelAreaRefusal('PUBLIC_CHANNEL_CANNOT_BE_LEFT'));
    }

    // One departure, the same as a community's: once `allowedUsers` no longer names them, nothing
    // left anywhere would ever go looking for their routing rows again.
    //
    // Access is the only thing this revokes. Nothing here rotates a key: a channel message is
    // sealed under a Graine session, and what shuts the leaver out is the senders minting a fresh
    // session on the next send - which they do because a departure is what rotates a Graine.
    await this.departDistributionGroups(
      this.channelCuts(channel, [input.userId]),
      'left_channel',
      channel.workspaceId,
      (m) => this.stripFromChannels(m, [channel], input.userId)
    );

    // ANNOUNCED LIKE A REMOVAL, with the leaver as its own actor (2026-10-27). The leaver cannot
    // commit their own Remove from the salon's key group, and nothing told the members who can: the
    // leave was committed only by a member's next app load. Every remaining member's client elects
    // ONE online device to commit it (`departureCommitter.ts`); the leaver's other devices drop the
    // salon. No committing device: the leaver's own leaf is the one leaving.
    await this.announceSalonRemoval(channel, input.userId, input.userId);

    return { success: true };
  }

  /**
   * Tells the salon's audience AND the removed person that `removedUserId` lost the salon.
   * `allowedUsers` was already stripped, so the removed person is added back by name - losing
   * access is the one event its subject must receive.
   *
   * The payload carries the salon's `accessRevision` as the strip left it, so a client that has
   * already seen a LATER grant of the same salon (a leave and a quick re-invitation) does not purge
   * the salon it is back in; and the actor's committing device when the actor named one, so the
   * receivers leave the key-group Remove to it (`departureCommitter.ts`).
   *
   * **AFTER THE WRITE, AND NEVER ITS FAILURE.** The removal is committed when this runs; a pub/sub
   * failure turning it into a 500 would tell the caller it did not happen, and a retry would answer
   * "not a member". It is logged at error level and the next roster read converges every client.
   */
  private async announceSalonRemoval(
    channel: Channel,
    removedUserId: string,
    actorUserId: string,
    actorDeviceId?: string
  ): Promise<void> {
    try {
      const audience = await this.channelAudience(channel);
      await this.redis.publishChannelEvent(
        'channel.member.removed',
        {
          channelId: channel.id,
          channelName: channel.name,
          workspaceId: channel.workspaceId,
          removedUserId,
          removedBy: actorUserId,
          // Only a private channel is actually lost by the target.
          isPrivate: channel.isPrivate,
          accessRevision: channel.accessRevision,
          ...committingDevice(actorDeviceId),
        },
        [...new Set([...audience, removedUserId])]
      );
    } catch (e) {
      this.logger.error(
        `[CHANNEL] removal of ${removedUserId.slice(0, 8)} from channel=${channel.id} committed but NOT announced: ${String(e)} - clients converge on their next roster read`
      );
    }
  }

  /**
   * THE ACTOR RELEASES A KEY-GROUP REMOVE IT CLAIMED AND KNOWS IT DID NOT COMMIT (channel-encryption
   * section 10, 2026-10-27). A kick or a revoke names the actor's committing device, and every
   * receiver leaves the scope's Remove to it. When that device's roster pass ends with the removed
   * person still holding a leaf and NO commit of its own whose outcome is unknown - nothing staged,
   * or a definite refusal - it says so here, and the scope's remaining members elect a committer on
   * THIS event and on nothing else: a receiver never decides against a claim on a guess that the
   * actor's commit failed.
   *
   * `channelId` null releases the COMMUNITY's key group; a salon's is released by
   * {@link releaseChannelRemoval}. One scope per release, because the actor commits its scopes one
   * after the other and a salon's commit may still be in flight when the community's is released.
   *
   * WHO MAY: the same permission as the removal itself (`assertActorMayRemoveMembers`, no target to
   * compare - the person is no longer a member), and only about somebody the scope no longer holds:
   * a release about a member is refused `409`. A spurious release costs one election for a person
   * the roster already excludes, which the roster diff decides anyway - it can never remove a member.
   *
   * THE RELEASING DEVICE TRAVELS WITH IT (`releasedByDevice`, the same plain shape as
   * {@link committingDevice}), and is required: a receiver re-decides only a scope whose tree holds
   * that device's leaf - the receivers that deferred to it. One whose tree does not hold it already
   * elected on the removal event itself, and a second election there would race the first.
   *
   * The announcement IS the release, so a failure to publish is answered `503`, not swallowed.
   */
  private async releaseRemoval(
    workspaceId: string,
    channel: Channel | null,
    removedUserId: string,
    actorUserId: string,
    actorDevice: string | undefined
  ): Promise<{ success: true }> {
    const releasedByDevice = committingDevice(actorDevice).actorDeviceId;
    if (!releasedByDevice) {
      throw new BadRequestException(channelAreaRefusal('RELEASE_ACTOR_DEVICE_MISSING'));
    }
    await this.assertActorMayRemoveMembers(workspaceId, actorUserId, [], 'skip');
    let audience: string[];
    if (channel) {
      if (channelIsReadableBy(channel, removedUserId)) {
        throw new ConflictException(channelAreaRefusal('RELEASE_PERSON_CAN_STILL_READ'));
      }
      audience = await this.channelAudience(channel);
    } else {
      const workspace = await this.workspaceRepo.findOne({ where: { id: workspaceId } });
      if (!workspace)
        throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));
      audience = await this.getWorkspaceMemberIds(workspaceId);
      if (audience.some((u) => u.trim().toLowerCase() === removedUserId)) {
        throw new ConflictException(channelAreaRefusal('RELEASE_PERSON_STILL_MEMBER'));
      }
    }
    try {
      await this.redis.publishChannelEvent(
        'channel.member.removal-released',
        {
          workspaceId,
          channelId: channel?.id ?? null,
          removedUserId,
          releasedBy: actorUserId,
          releasedByDevice,
        },
        audience.filter((u) => u !== actorUserId)
      );
    } catch (e) {
      this.logger.error(
        `[CHANNEL] release of the removal of ${removedUserId.slice(0, 8)} workspace=${workspaceId} channel=${channel?.id ?? '-'} NOT announced: ${String(e)}`
      );
      throw new ServiceUnavailableException(channelAreaRefusal('RELEASE_NOT_ANNOUNCED'));
    }
    this.logger.log(
      `[CHANNEL] removal of ${removedUserId.slice(0, 8)} released by ${actorUserId.slice(0, 8)} workspace=${workspaceId} channel=${channel?.id ?? '-'} - its remaining members elect a committer`
    );
    return { success: true };
  }

  /** {@link releaseRemoval} for a community's key group. */
  async releaseWorkspaceRemoval(
    workspaceId: string,
    removedUserId: string,
    actorUserId: string,
    actorDevice?: string
  ): Promise<{ success: true }> {
    return this.releaseRemoval(workspaceId, null, removedUserId, actorUserId, actorDevice);
  }

  /** {@link releaseRemoval} for a PRIVATE salon's key group - a public salon has none. */
  async releaseChannelRemoval(
    channelId: string,
    removedUserId: string,
    actorUserId: string,
    actorDevice?: string
  ): Promise<{ success: true }> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));
    if (!channel.isPrivate) {
      throw new BadRequestException(channelAreaRefusal('PUBLIC_SALON_HAS_NO_KEY_GROUP'));
    }
    return this.releaseRemoval(
      channel.workspaceId,
      channel,
      removedUserId,
      actorUserId,
      actorDevice
    );
  }

  /**
   * The actor's right to remove each of `targetUserIds` from this workspace or one of its salons -
   * refused here, never returned. THE ONE GATE of every removal: `kickFromWorkspace`,
   * `removeMemberFromChannel`, every member an access-list rewrite takes the salon from
   * (`updateChannelAccess`), and every member a private salon's creation leaves off
   * (`createChannel`) - so no path can disagree about who may remove whom.
   *
   * The actor holds `member.kick`, `channel.manage` or `workspace.manage`, and each target's roles
   * grant nothing the actor does not hold (`permissionsCover`, the bound every role change asks): an
   * actor may not take away more than they hold. A target who is not a member is refused as not
   * found when `absentTarget` is `'refuse'` (a removal NAMING someone), and has nothing to compare
   * when it is `'skip'` (an allowlist entry that outlived its membership).
   *
   * GIVEN `m`, the transaction of {@link withCommunityRemovalLock}, the actor's and every target's
   * membership and role rows are read with a SHARED ROW LOCK: a role change writing any of them waits
   * for the removal to commit, so what was compared is what holds when the removal is saved. Without
   * `m` it is the early answer a removal gives before it calls chat-delivery, asked again under the
   * lock.
   *
   * GIVEN `communityRows`, the caller's own read of the community's membership rows (share-locked
   * through `m` when given), the actor and every target are found in them and no second read of
   * the community is made - an access-list rewrite reads them once for this and its grantee check.
   *
   * @throws ForbiddenException `REMOVAL_EXCEEDS_ACTOR` when a target holds more than the actor
   */
  private async assertActorMayRemoveMembers(
    workspaceId: string,
    actorUserId: string,
    targetUserIds: readonly string[],
    absentTarget: 'refuse' | 'skip',
    m?: EntityManager,
    communityRows?: readonly ChannelMember[]
  ): Promise<void> {
    const members = m ? m.getRepository(ChannelMember) : this.memberRepo;
    const lock = m ? { lock: { mode: 'pessimistic_read' as const } } : {};
    const actorMember = communityRows
      ? communityRows.find((r) => r.userId === actorUserId)
      : await members.findOne({
          where: { workspaceId, userId: actorUserId },
          ...lock,
        });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    const actorPermissions = await this.permissionsOfMember(actorMember, m);
    const hasPerm =
      actorPermissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE) ||
      actorPermissions.includes(CHANNEL_PERMISSIONS.MANAGE_CHANNEL) ||
      actorPermissions.includes(CHANNEL_PERMISSIONS.KICK_MEMBERS);
    if (!hasPerm)
      throw new ForbiddenException(
        permissionMissingRefusal(
          [CHANNEL_PERMISSIONS.MANAGE_CHANNEL, CHANNEL_PERMISSIONS.KICK_MEMBERS],
          'Missing MANAGE_CHANNEL or KICK_MEMBERS permission'
        )
      );

    if (targetUserIds.length === 0) return;
    // TWO QUERIES WHATEVER THE NUMBER OF TARGETS: the community's membership rows, then the roles
    // they name - a salon made private compares the whole community. Matched case-blind, because an
    // allowlist entry is lowercased and a membership row keeps its id as written.
    const rows = communityRows ?? (await members.find({ where: { workspaceId }, ...lock }));
    const memberOf = indexMembersByLowerId(rows);
    const roleIds = [
      ...new Set(targetUserIds.flatMap((u) => memberOf.get(u.trim().toLowerCase())?.roleIds ?? [])),
    ];
    const roles = roleIds.length
      ? m
        ? await m.getRepository(ChannelRole).find({ where: { id: In(roleIds) }, ...lock })
        : await this.roleRepo.find({ where: { id: In(roleIds) } })
      : [];
    const grantsOf = new Map(roles.map((r) => [r.id, r.permissions]));

    for (const targetUserId of targetUserIds) {
      const targetMember = memberOf.get(targetUserId.trim().toLowerCase());
      if (!targetMember) {
        if (absentTarget === 'refuse') {
          throw new NotFoundException(
            communityRefusal(COMMUNITY_MEMBER_NOT_FOUND, 'Target member not found in workspace')
          );
        }
        this.logger.debug(
          `[WORKSPACE] removal of a non-member, nothing to compare workspace=${workspaceId} target=${targetUserId.slice(0, 8)}`
        );
        continue;
      }
      const targetPermissions = [
        ...new Set((targetMember.roleIds ?? []).flatMap((id) => grantsOf.get(id) ?? [])),
      ];
      if (!permissionsCover(actorPermissions, targetPermissions)) {
        this.logger.warn(
          `[WORKSPACE] refused removal - target holds more than the actor workspace=${workspaceId} target=${targetUserId.slice(0, 8)} by=${actorUserId.slice(0, 8)} locked=${m !== undefined}`
        );
        throw new ForbiddenException({
          statusCode: 403,
          code: REMOVAL_EXCEEDS_ACTOR,
          message: 'This member holds permissions you do not have.',
        });
      }
    }
  }

  /**
   * What a member's roles grant, as one de-duplicated list (empty for a member with no role). Given
   * a transaction, the role rows are read with a shared row lock, held until it ends.
   */
  private async permissionsOfMember(member: ChannelMember, m?: EntityManager): Promise<string[]> {
    if (!member.roleIds?.length) return [];
    const roles = m
      ? await m.getRepository(ChannelRole).find({
          where: { id: In(member.roleIds) },
          lock: { mode: 'pessimistic_read' },
        })
      : await this.roleRepo.find({ where: { id: In(member.roleIds) } });
    return [...new Set(roles.flatMap((r) => r.permissions))];
  }

  /**
   * Kicks a member from the workspace entirely (removes from all channels). Requires
   * MANAGE_WORKSPACE, MANAGE_CHANNEL or KICK_MEMBERS, bounded by `assertActorMayRemoveMembers`.
   */
  async kickFromWorkspace(
    workspaceId: string,
    targetUserId: string,
    actorUserId: string,
    actorDeviceId?: string
  ) {
    const workspace = await this.workspaceRepo.findOne({ where: { id: workspaceId } });
    if (!workspace)
      throw new NotFoundException(communityRefusal(WORKSPACE_NOT_FOUND, 'Workspace not found'));

    // Answered BEFORE the departure calls chat-delivery, so a refused kick cuts nobody off; the
    // bound is asked again under the removal lock, against row-locked roles, before the save.
    await this.assertActorMayRemoveMembers(workspaceId, actorUserId, [targetUserId], 'refuse');

    // The actor's permission was checked; the TARGET's roles never were, so KICK_MEMBERS alone
    // used to remove the sole Administrateur.
    await this.assertRemovalKeepsAnAdmin(workspaceId, targetUserId);

    // Both asked again under the removal lock: the actor's bound, then the last-admin postcondition.
    await this.removeFromWorkspace(workspaceId, targetUserId, 'kicked', async (m) => {
      await this.assertActorMayRemoveMembers(workspaceId, actorUserId, [targetUserId], 'refuse', m);
      await this.assertExitKeepsAnAdminLocked(m, workspaceId, targetUserId, 'kicked');
    });

    // Notify the kicked user and remaining workspace members
    const remainingMemberIds = await this.getWorkspaceMemberIds(workspaceId);
    const notifyIds = [...new Set([...remainingMemberIds, targetUserId])];
    // AFTER THE WRITE, AND NEVER ITS FAILURE - the same rule as `announceSalonRemoval`: the kick is
    // committed, and a 500 here would tell the caller it did not happen.
    try {
      await this.redis.publishChannelEvent(
        'channel.member.kicked',
        {
          workspaceId,
          kickedUserId: targetUserId,
          kickedBy: actorUserId,
          ...committingDevice(actorDeviceId),
        },
        notifyIds
      );
    } catch (e) {
      this.logger.error(
        `[WORKSPACE] kick of ${targetUserId.slice(0, 8)} from workspace=${workspaceId} committed but NOT announced: ${String(e)} - clients converge on their next roster read`
      );
    }

    this.logger.log(
      `[WORKSPACE] kick workspace=${workspaceId} target=${targetUserId.slice(0, 8)} by=${actorUserId.slice(0, 8)}`
    );

    // An admin removing themselves as the last member is the same disappearance as leaving, and
    // gets the same answer rather than a community nobody belongs to.
    if (remainingMemberIds.length === 0) {
      await this.hardDeleteWorkspace(workspaceId, 'last_member_kicked', 'nobody');
    }

    return { success: true };
  }

  /**
   * Replaces a workspace member's roleIds with the single specified role (removes all existing
   * roles). Roles are a workspace-level concept, so this is keyed by workspaceId directly.
   * Requires the actor to manage roles, and bounds them by what they hold (`actorMayGrantRole`):
   * the new role grants nothing they lack, and the target's CURRENT roles do not either - changing
   * a member who holds more than the actor would be taking away what the actor could never give.
   * The actor themselves is a target like any other, so nobody can promote themselves past it.
   */
  async updateWorkspaceMemberRole(
    workspaceId: string,
    targetUserId: string,
    roleName: string,
    actorUserId: string
  ) {
    const actorPermissions = await this.assertActorManagesRoles(workspaceId, actorUserId);

    const targetMember = await this.memberRepo.findOne({
      where: { workspaceId, userId: targetUserId },
    });
    if (!targetMember)
      throw new NotFoundException(
        communityRefusal(COMMUNITY_MEMBER_NOT_FOUND, 'Target member not found')
      );

    const role = await this.roleRepo.findOne({
      where: {
        workspaceId,
        name: this.mapRoleInputToWorkspaceRoleName(roleName),
      },
    });
    if (!role) throw new NotFoundException(communityRefusal(ROLE_NOT_FOUND, 'Role not found'));

    const targetPermissions = await this.permissionsOfMember(targetMember);
    if (
      !actorMayGrantRole(actorPermissions, role.permissions) ||
      !actorMayGrantRole(actorPermissions, targetPermissions)
    ) {
      this.refuseRoleChangeBeyondActor(`assign role=${role.id}`, workspaceId, actorUserId);
    }

    // A demotion is an exit from the admin set, so it faces the same postcondition as a departure.
    // MANAGE_ROLES alone used to be enough to strip the last Administrateur - including oneself -
    // after which nothing inside the community could grant the role back. There is always at least
    // one member here (the target), so the "no members" escape never applies.
    if (!role.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE)) {
      const adminIds = await this.listWorkspaceAdminIds(workspaceId);
      if (adminIds.length === 1 && adminIds[0] === targetUserId) {
        this.logger.warn(
          `[WORKSPACE] refused demotion of the last admin workspace=${workspaceId} target=${targetUserId.slice(0, 8)} by=${actorUserId.slice(0, 8)}`
        );
        throw new BadRequestException({
          statusCode: 400,
          code: 'WORKSPACE_WOULD_HAVE_NO_ADMIN',
          message: 'The community would be left with no administrator.',
        });
      }
    }

    // Replace all existing roles with the single specified role - as ONE column update of the row
    // judged above, never a save of it: a member write must never insert a row, and a save of a
    // stale entity re-inserts a deleted one and reverts what a concurrent writer changed. The
    // UPDATE is CONDITIONED on the roles the bound was judged against (`simple-array` is stored
    // comma-joined), so 0 rows means the row is not the one judged - gone, or re-roled since.
    //
    // EVERY ROLE CHANGE WRITES UNDER THE REMOVAL LOCK, and decides again there from what holds now.
    // The reads above came before any lock: a role may have gained or lost `workspace.manage` since
    // (so whether this change DEMOTES is not known from them), and the actor's own permissions may
    // have shrunk. Under the lock the actor's, the target's and the new role's permissions are read
    // again - the role rows `FOR SHARE`, so no permission edit lands between this decision and the
    // commit - and the bound and the last-admin postcondition are asked of THAT state. Every writer
    // of a member's roles (a role change, an erasure's promotion) and every departure holds the
    // same lock, so the member rows read here are current for that question without a row lock.
    const written = await this.withCommunityRemovalLock(workspaceId, async (m) => {
      const memberRows = m.getRepository(ChannelMember);
      const judged = (targetMember.roleIds ?? []).join(',');
      const targetNow = await memberRows.findOne({ where: { workspaceId, userId: targetUserId } });
      const roleNow = await m.getRepository(ChannelRole).findOne({
        where: { id: role.id },
        lock: { mode: 'pessimistic_read' },
      });
      if (
        !targetNow ||
        targetNow.id !== targetMember.id ||
        (targetNow.roleIds ?? []).join(',') !== judged
      ) {
        this.logger.warn(
          `[WORKSPACE] role NOT set, membership changed or gone since its read workspace=${workspaceId} target=${targetUserId.slice(0, 8)} by=${actorUserId.slice(0, 8)}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: MEMBER_CHANGED_MEANWHILE,
          message: 'This member changed meanwhile, retry.',
        });
      }
      if (!roleNow) throw new NotFoundException(communityRefusal(ROLE_NOT_FOUND, 'Role not found'));
      const actorNowPermissions = await this.assertActorManagesRoles(workspaceId, actorUserId, m);
      const targetNowPermissions = await this.permissionsOfMember(targetNow, m);
      if (
        !actorMayGrantRole(actorNowPermissions, roleNow.permissions) ||
        !actorMayGrantRole(actorNowPermissions, targetNowPermissions)
      ) {
        this.refuseRoleChangeBeyondActor(`assign role=${roleNow.id}`, workspaceId, actorUserId);
      }
      const demotes =
        targetNowPermissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE) &&
        !roleNow.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE);
      if (demotes) {
        await this.assertExitKeepsAnAdminLocked(m, workspaceId, targetUserId, 'demoted');
      }
      const updated = await memberRows
        .createQueryBuilder()
        .update(ChannelMember)
        .set({ roleIds: [roleNow.id] })
        .where('id = :memberId', { memberId: targetMember.id })
        .andWhere('"roleIds" = :judged', { judged })
        .execute();
      if (updated.affected !== 1) {
        // The row was read under the lock every departure and role change holds, so this is a
        // broken premise.
        this.logger.error(
          `[WORKSPACE] role NOT set under the removal lock workspace=${workspaceId} target=${targetUserId.slice(0, 8)} affected=${updated.affected ?? 'unknown'}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: MEMBER_CHANGED_MEANWHILE,
          message: 'This member changed meanwhile, retry.',
        });
      }
      return roleNow;
    });

    this.logger.log(
      `[WORKSPACE] role set workspace=${workspaceId} target=${targetUserId.slice(0, 8)} role=${written.id} by=${actorUserId.slice(0, 8)}`
    );

    // TOLD TO THE PERSON IT IS ABOUT, and only to them.
    //
    // Measured on production 2026-08-20 (COMM-5): a role change reached the other device NEVER -
    // the promoted member could not moderate, and, the direction that matters, a DEMOTED
    // administrator went on being offered every control they had just lost for as long as their tab
    // stayed open. Nothing was breakable, because the server re-checks each of those actions; what
    // the person got was a screen full of buttons that now fail with no explanation.
    //
    // THE PERMISSIONS TRAVEL WITH THE EVENT rather than being fetched back. The client caches three
    // permission-derived flags (`viewerCanManage`, `viewerCanManageChannels`, `viewerCanModerate` -
    // the third was missing until 2026-10-05, so a demoted moderator kept being offered pin and
    // delete on other members' messages), each DERIVED FROM THIS
    // ROLE, which is known here - so handing it over is the discriminator carried to where the
    // decision is made, instead of a round trip that can fail, race a load already in flight, or
    // arrive after the user has clicked. The whole permission list is sent, not just the one flag,
    // so the day the client caches a second one there is nothing to change on this side.
    //
    // Best-effort and logged: a member who misses this is exactly where they were before it
    // existed - correct on their next load - so a failed publish must not undo a role change that
    // has already been written.
    try {
      await this.redis.publishChannelEvent(
        'workspace.role.changed',
        {
          workspaceId,
          userId: targetUserId,
          roleName: written.name,
          permissions: written.permissions,
          canManage: written.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE),
          canManageChannels: roleGrantsChannelManagement(written.permissions),
          canModerate: roleGrantsModeration(written.permissions),
          // The write verdict for EVERY policy, so the client redraws each salon's composer from
          // that salon's policy - the rule stays here, the client only looks the policy up.
          canWriteByPolicy: writeVerdicts(standingOfPermissions(written.permissions)),
          changedBy: actorUserId,
        },
        [targetUserId]
      );
    } catch (e) {
      this.logger.warn(
        `[WORKSPACE] role set but not announced workspace=${workspaceId} target=${targetUserId.slice(0, 8)}: ${e instanceof Error ? e.message : String(e)}`
      );
    }

    return { success: true };
  }

  /** Channel-scoped shim for {@link updateWorkspaceMemberRole}, kept for the legacy channel-members route. */
  async updateMemberRole(channelId: string, input: ChannelUpdateRoleDto) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));
    return this.updateWorkspaceMemberRole(
      channel.workspaceId,
      input.targetUserId,
      input.roleName,
      input.actorUserId
    );
  }

  /** Removes a user from a specific channel without removing them from the workspace.
   *  For a private channel, removes them from allowedUsers and cuts them off from the channel's key
   *  distribution; a public channel has no per-user roster to edit (the user is still a workspace member and can re-join if invited again).
   *  Requires MANAGE_WORKSPACE, MANAGE_CHANNEL or KICK_MEMBERS, bounded by
   *  `assertActorMayRemoveMembers`. */
  async removeMemberFromChannel(
    channelId: string,
    targetUserId: string,
    actorUserId: string,
    actorDeviceId?: string
  ) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    await this.assertActorMayRemoveMembers(
      channel.workspaceId,
      actorUserId,
      [targetUserId],
      'refuse'
    );

    // Remove from private channel's allowedUsers list
    if (channel.isPrivate) {
      // One departure: the cut goes first and may abort the removal, because after the save there
      // is no row left naming this person for the salon. The bound is asked again under the lock.
      await this.departDistributionGroups(
        this.channelCuts(channel, [targetUserId]),
        'removed_from_channel',
        channel.workspaceId,
        async (m) => {
          await this.assertActorMayRemoveMembers(
            channel.workspaceId,
            actorUserId,
            [targetUserId],
            'refuse',
            m
          );
          await this.stripFromChannels(m, [channel], targetUserId);
        }
      );
    }

    // Notify the removed user and everyone who can still see the salon. `allowedUsers` was
    // stripped just above, so the target is no longer in the audience and is added back by name -
    // losing access is the one event its subject must receive.
    await this.announceSalonRemoval(channel, targetUserId, actorUserId, actorDeviceId);

    // No key is rotated here, and none can be: the seed that opens this channel's messages lives on
    // the sending devices. Removing someone from the community makes them ineligible for the
    // distribution group, and every sender mints a fresh session on the next send.
    //
    // THE ACCESS AS THE STRIP LEFT IT, revision included: the settings panel adopts it as its new
    // base only when it is the very next revision after its own (nobody else wrote in between), and
    // reads the access again otherwise.
    return { success: true, ...channelAccessState(channel) };
  }

  // ================= CHANNEL MEMBERS =================

  /**
   * Lists members with their highest-priority role normalized to admin/moderator/member.
   *
   * `scope: 'channel'` (default) answers "who is in THIS channel": for a private channel that is
   * its allowed users plus the workspace admins, not the whole community. `scope: 'workspace'` is
   * the community roster - what the settings panel needs, since the picker that grants access to a
   * private channel must be able to offer people who are not in it yet.
   */
  async listChannelMembers(
    channelId: string,
    actorUserId: string,
    scope: 'channel' | 'workspace' = 'channel',
    withPresence = false
  ) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const actorMember = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId: actorUserId },
    });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    if (scope === 'channel' && !this.canAccessChannel(channel, actorMember, actorUserId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to read this channel')
      );
    }

    const members = await this.memberRepo.find({ where: { workspaceId: channel.workspaceId } });
    const roles = await this.roleRepo.find({ where: { workspaceId: channel.workspaceId } });
    const rows = this.channelRosterRows(channel, members, roles, scope);
    return withPresence ? this.withPresence(rows) : rows;
  }

  /**
   * The rows {@link listChannelMembers} answers, from the community's members and roles already
   * loaded - the ONE derivation, shared with {@link readSalonKeyGroupVersions}, which loads them
   * once per community and must digest exactly what the route serves (`key-group-versions.spec.ts`
   * asserts the two agree).
   *
   * A private channel has its own roster: returning the workspace's listed people who cannot read
   * the channel at all would be wrong. Mirrors canAccessChannel (explicit allowedUsers, plus anyone
   * holding workspace.manage) but resolved from the roles given, so scoping the list costs no
   * query.
   */
  private channelRosterRows(
    channel: Pick<Channel, 'isPrivate' | 'allowedUsers'>,
    members: readonly ChannelMember[],
    roles: readonly ChannelRole[],
    scope: 'channel' | 'workspace'
  ) {
    const roleMap = new Map(roles.map((r) => [r.id, r]));
    const allowedUsers = new Set((channel.allowedUsers || []).map((u) => u.trim().toLowerCase()));
    const belongsToChannel = (member: ChannelMember): boolean => {
      if (scope === 'workspace' || !channel.isPrivate) return true;
      if (allowedUsers.has(member.userId.trim().toLowerCase())) return true;
      return (member.roleIds || []).some((roleId) =>
        roleMap.get(roleId)?.permissions.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE)
      );
    };
    return members.filter(belongsToChannel).map((m) => {
      const memberRoles = (m.roleIds || []).map((rid) => roleMap.get(rid)).filter(Boolean);
      const highestRole = memberRoles.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))[0];
      return {
        id: m.id,
        userId: m.userId,
        role: this.normalizeRoleLabelToCanonical(highestRole?.name),
        joinedAt: m.createdAt,
      };
    });
  }

  /**
   * Marks each roster row with whether that member has a device online RIGHT NOW.
   *
   * Asked for by the Graine repair election and nothing else, hence opt-in: a seed request is a
   * transport frame, dropped for a member with no device online, so electing an offline member is
   * a request nobody ever answers - on production 2026-09-24 every request of a returning member
   * went to one, and the salon stayed blank (`docs/wiki/protocols/channel-encryption.md`, WP-33).
   * The member lists the UI draws do not pay a keyspace scan for a fact they never show.
   */
  private async withPresence<T extends { userId: string }>(
    rows: T[]
  ): Promise<(T & { online: boolean; onlineDevices: string[] })[]> {
    const online = await this.redis.onlineDevicesByUser(rows.map((r) => r.userId));
    this.logger.debug(`[ROSTER] presence read: ${online.size}/${rows.length} member(s) online`);
    // `onlineDevices` since 1.2.5: the requester names ONE answering device of the member it elects
    // (channel-encryption section 23). A client predating it reads `online` only, which is unchanged.
    return rows.map((r) => {
      const devices = online.get(r.userId.trim().toLowerCase()) ?? [];
      return { ...r, online: devices.length > 0, onlineDevices: devices };
    });
  }

  /**
   * The community's roster, keyed by the COMMUNITY.
   *
   * `listChannelMembers(..., 'workspace')` answers the same question through a channel id, which
   * every caller that has one should keep using. This one exists for the caller that has none: a
   * device that has just joined a community's Graine distribution group and needs to name who to
   * ask for history, before any salon has been opened. Reaching for an arbitrary channel to get a
   * community's roster is the kind of indirection that breaks the first time the list is empty.
   */
  /**
   * The community's roster. Beside each member's role and arrival it carries the two facts a
   * member's device needs to decide whether that member's admission is proven (channel-encryption
   * section 25): the signed `admissionVoucher` stored with the membership, and whether they created
   * the community - the one member nobody else admitted.
   */
  async listWorkspaceMembers(workspaceId: string, actorUserId: string, withPresence = false) {
    const workspace = await this.assertWorkspaceMember(workspaceId, actorUserId);
    const creator = String(workspace.createdBy ?? '').toLowerCase();

    const members = await this.memberRepo.find({ where: { workspaceId } });
    const roles = await this.roleRepo.find({ where: { workspaceId } });
    const roleMap = new Map(roles.map((r) => [r.id, r]));

    const rows = members.map((m) => {
      const memberRoles = (m.roleIds || []).map((rid) => roleMap.get(rid)).filter(Boolean);
      const highestRole = memberRoles.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))[0];
      return {
        id: m.id,
        userId: m.userId,
        role: this.normalizeRoleLabelToCanonical(highestRole?.name),
        joinedAt: m.createdAt,
        isCreator: creator !== '' && m.userId.toLowerCase() === creator,
        admissionVoucher: m.admissionVoucher ?? null,
      };
    });
    return withPresence ? this.withPresence(rows) : rows;
  }

  // ================= MESSAGES =================

  /**
   * WHETHER A POLL IS OVER, decided with the clock that wrote the deadline.
   *
   * `endsAt` is an instant on THIS clock, so this is the only side entitled to compare it. Every
   * consumer asks here - the vote refusal, the close refusal, the opportunistic auto-unpin, and what
   * a client is served - so a poll cannot be closed for one of them and open for another.
   */
  private pollIsOver(meta: Pick<ChannelPollMeta, 'endsAt'>): boolean {
    return !!meta.endsAt && new Date(meta.endsAt).getTime() <= Date.now();
  }

  /**
   * A poll as a client is told it: {@link ServedChannelPollMeta}, stamped with {@link pollIsOver}.
   *
   * Every route that hands a poll out goes through here, because the alternative is a client
   * re-deriving closedness from `endsAt` against its own clock - which is the defect this stamp
   * exists to remove (see the DTO for what that cost).
   */
  private servedPoll(meta: ChannelPollMeta | null | undefined): ServedChannelPollMeta | null {
    if (!meta) return null;
    return { ...meta, closed: this.pollIsOver(meta) };
  }

  /**
   * Validates a poll descriptor and returns the initial server-side poll state.
   * Rejects fewer than 2 options, duplicate IDs, or a deadline already in the past.
   */
  private buildPollMeta(input: NonNullable<SendChannelMessageDto['poll']>): ChannelPollMeta {
    const optionIds = Array.isArray(input.optionIds) ? input.optionIds : [];
    if (optionIds.length < 2) {
      throw new BadRequestException(channelAreaRefusal('POLL_OPTIONS_TOO_FEW'));
    }
    if (new Set(optionIds).size !== optionIds.length) {
      throw new BadRequestException(channelAreaRefusal('POLL_OPTION_IDS_DUPLICATE'));
    }
    let endsAt: string | null = null;
    if (input.endsAt) {
      const ts = new Date(input.endsAt).getTime();
      if (Number.isNaN(ts))
        throw new BadRequestException(channelAreaRefusal('POLL_ENDS_AT_INVALID'));
      if (ts <= Date.now()) throw new BadRequestException(channelAreaRefusal('POLL_DEADLINE_PAST'));
      endsAt = new Date(ts).toISOString();
    }
    return {
      optionIds,
      multipleChoice: input.multipleChoice === true,
      endsAt,
      votesByUser: {},
    };
  }

  /**
   * Persists a client-encrypted message, then publishes the ciphertext to every workspace member
   * over Redis. The server validates that the row NAMES a Graine session and an index - never that
   * it can open it, which it cannot.
   */
  async sendMessage(channelId: string, input: SendChannelMessageDto) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId: input.senderId },
    });
    // EVERY REFUSAL BELOW LOGS ITS CAUSE AT WARN. Until 2026-11-10 none did: a moderator refused by
    // the write policy (their role had been emptied of every permission) read a generic 403, and
    // the server had nothing to say about why.
    const sender = input.senderId.slice(0, 8);
    if (!member) {
      this.logger.warn(
        `[SEND] refused channel=${channelId.slice(0, 8)} sender=${sender}: not a member of the community`
      );
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    }
    if (!this.canAccessChannel(channel, member, input.senderId)) {
      this.logger.warn(
        `[SEND] refused channel=${channelId.slice(0, 8)} sender=${sender}: no access to this private salon`
      );
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }
    // Read access is not enough: the channel's writePolicy may restrict posting
    // (e.g. an announcements channel where only admins/moderators can write).
    const write = await this.writeStandingIn(channel, member);
    if (!write.allowed && write.policy !== 'everyone') {
      this.logger.warn(
        `[SEND] refused channel=${channelId.slice(0, 8)} sender=${sender}: write policy ${write.policy} ` +
          `roles=[${write.roleIds.map((id) => id.slice(0, 8)).join(',')}] ` +
          `grantsModeration=${write.canModerate} grantsManage=${write.canManage}`
      );
      // TYPED, so the client says who may write here instead of a generic "no permission".
      throw new ForbiddenException({
        statusCode: 403,
        code: writeRefusalCode(write.policy),
        message: 'Not allowed to post in this channel',
      });
    }
    // A message names the Graine session that opens it, and which key of that session. The server
    // holds no seed and can supply neither, so a message missing one is a message NOBODY can ever
    // read - it is refused here rather than stored as an unreadable row that looks like history.
    //
    // There is no "stale" refusal any more, and that is the point: `STALE_CHANNEL_KEY_VERSION`
    // existed because the server derived the key and knew which epoch was current. It knows
    // nothing about a Graine session but its name, so a sender can never be behind it.
    if (typeof input.senderSessionId !== 'string' || input.senderSessionId.length === 0) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'CHANNEL_SESSION_REQUIRED',
        message: 'senderSessionId is required for channel messages',
      });
    }
    if (!Number.isInteger(input.messageIndex) || input.messageIndex < 0) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'CHANNEL_MESSAGE_INDEX_REQUIRED',
        message: 'messageIndex must be a non-negative integer',
      });
    }

    await this.assertSeedFrame(channel, input);
    this.assertSigned(channel.id, input);

    // A SEND REPEATED AFTER A LOST ANSWER IS ANSWERED WITH THE ROW IT ALREADY MADE (WP-OFF-3). The
    // client's queue re-posts a message whose first POST got no answer, and only this side knows
    // whether that POST landed: the id its author minted (and sealed inside the ciphertext) names the
    // row, so the repeat writes nothing, publishes nothing and pushes nobody. A repeat of a DELETED
    // message is refused at the insert itself, under the client id's lock (`saveUnderUnusedKey`).
    const clientMessageId = this.readClientMessageId(channel.id, input);
    const reelMediaId = this.readDeclaredReelMediaIdOf(channel.id, input);
    if (clientMessageId) {
      const stored = await this.findByClientMessageId(channelId, input.senderId, clientMessageId);
      if (stored) {
        // A repeat drains the row's own outbox entry at once: if the process that wrote it died
        // before handing its broadcast off, this is the first moment anyone can finish the job.
        this.drainFanoutInBackground(stored.id);
        return stored;
      }
    }

    // A poll is just an encrypted message carrying a label-free descriptor: we
    // store its option IDs/deadline server-side (for tallying + auto-pin) while
    // the question and labels stay in the ciphertext. Auto-pinned so it stays
    // reachable via the channel's pin list instead of drowning in the feed - but ONLY when the
    // author may pin: a pin shows on every member's screen, so it is moderation for every message
    // and a member's poll must not reach the pin list by a side door (user, 2026-10-05). The
    // client is never asked: the same grant `setMessagePinned` reads decides here.
    const pollMeta = input.poll ? this.buildPollMeta(input.poll) : null;
    const autoPin = pollMeta !== null && (await this.memberCanModerateMessages(member));
    // A CALL TO EVERY MEMBER IS A MODERATOR'S (owner, 2026-11-25: a member must not wake a whole
    // year group). The server is the one place that knows the role AND decides the push, so the
    // declaration is vouched for here or not at all - never refused, because the text is still a
    // message worth sending.
    const everyone = vouchedEveryoneMention(
      input,
      input.mentionsEveryone === true && input.silent !== true
        ? await this.memberCanModerateMessages(member)
        : false
    );
    // An ordinary event, not a fault: the client declares only for a picked `@[everyone]` token
    // (a hand-typed "@tous" is plain text, declares nothing), so this is a member without the
    // moderation grant picking it anyway - logged at the level of the poll's twin line below.
    if (everyone === 'unvouched') {
      this.logger.log(
        `[MENTION_EVERYONE] not vouched channel=${channelId.slice(0, 8)} sender=${sender}: no moderation grant - the text stays text, nobody extra is pushed`
      );
    }
    if (pollMeta && !autoPin) {
      this.logger.log(
        `[POLL] not auto-pinned channel=${channelId} user=${input.senderId.slice(0, 8)}: no moderation grant`
      );
    }

    const msg = this.messageRepo.create({
      // Never use a client-supplied ID as the DB primary key - the server
      // always generates a fresh UUID to prevent IDOR / row-overwrite attacks.
      workspaceId: channel.workspaceId,
      channelId,
      authorId: input.senderId,
      content: input.ciphertext,
      nonce: input.nonce,
      senderSessionId: input.senderSessionId,
      messageIndex: input.messageIndex,
      signature: input.signature ?? null,
      clientMessageId,
      reelMediaId,
      silent: input.silent === true,
      metadata: {
        ...(pollMeta ? { poll: pollMeta } : {}),
        ...(everyone === 'vouched' ? { mentionsEveryone: true } : {}),
        // A FLAG, NEVER THE LIST: this row was written by code that records whom it names in
        // `channel_unread_mentions`, so a row WITHOUT it predates that and is counted at `mentions`
        // (principle 2) while one with it and no entry for the caller is not (see `listUnreadCounts`).
        mentionsTracked: true,
      },
      pinned: autoPin,
    });

    // WHO THIS ROW NAMES, among the members who can read the salon: the only thing the count of a
    // salon at `mentions` needs, written in the send's transaction and deleted once read. A silent
    // row is never counted, so it names nobody here. The roster is read INSIDE that transaction
    // (the resolver below), with the named members' rows share-locked: a departure that committed
    // first is seen, one that comes after waits for this insert and then deletes it.
    const resolveNamed =
      input.silent === true
        ? undefined
        : (tx: EntityManager) => this.namedReaders(tx, channel, input.senderId, input);
    const saved = await this.saveUnderUnusedKey(
      msg,
      input,
      this.fanoutPayloadOf(input),
      resolveNamed
    );
    // Two repeats racing: the other one wrote the row, this one is answered with it.
    if (saved.replayed) {
      this.drainFanoutInBackground(saved.row.id);
      return saved.row;
    }
    const savedMsg = saved.row;
    if (pollMeta) {
      this.logger.log(
        `[POLL] created channel=${channelId} message=${savedMsg.id} options=${pollMeta.optionIds.length} endsAt=${pollMeta.endsAt ?? 'none'}`
      );
    }

    // The broadcast and the push run after the answer is ready - never block the HTTP response on
    // them - and from the row's OUTBOX entry (migration 093), written in the send's transaction: a
    // process killed from here on leaves the entry behind, and the next boot (or a repeat of this
    // send) finishes the job.
    this.fanoutInBackground(channel, savedMsg, this.fanoutPayloadOf(input));

    return savedMsg;
  }

  /**
   * What a push needs that the stored row does not carry: the sender's cleartext mentions and the
   * seed frame (an MLS private message, opaque here) riding the push. Kept in the outbox entry so a
   * fan-out finished after a crash rings the same phones with the same payload.
   */
  private fanoutPayloadOf(input: SendChannelMessageDto): ChannelFanoutPayload {
    return {
      ...(input.mentionedUserIds?.length ? { mentionedUserIds: input.mentionedUserIds } : {}),
      ...(input.seedFrame && input.seedGroupId
        ? { seedFrame: input.seedFrame, seedGroupId: input.seedGroupId }
        : {}),
    };
  }

  /**
   * The members this send names AND who can read the salon, as their stored user ids, read through
   * the SEND'S transaction `tx`: one `find` of the named members' rows (share-locked, so a departure
   * cannot slip between this read and the insert that uses it), then `channelIsReadableBy`. A name
   * that is no member, a member who cannot read a private salon, and the author themselves are
   * dropped - none of them could ever be counted, so nothing is kept about them.
   */
  private async namedReaders(
    tx: EntityManager,
    channel: Channel,
    senderId: string,
    input: Pick<SendChannelMessageDto, 'mentionedUserIds'>
  ): Promise<string[]> {
    const named = new Set(cleanMentionIds(input.mentionedUserIds));
    named.delete(senderId.trim().toLowerCase());
    if (named.size === 0) return [];
    // THE SALON ROW FIRST, SHARE-LOCKED: the row `updateChannelAccess` locks first, so the two meet
    // here in the same order and cannot deadlock, and an access edit that removes a name either
    // committed before this read (the fresh row below shows it) or waits for this send. The
    // `channel` argument was loaded before the transaction and is never trusted for readability.
    const fresh = await tx.getRepository(Channel).findOne({
      where: { id: channel.id },
      lock: { mode: 'pessimistic_read' },
    });
    if (!fresh) {
      this.logger.debug(`[UNREAD] mentions skipped channel=${channel.id}: the salon is gone`);
      return [];
    }
    // Then the members, in id order after the channel lock (the access edit's order).
    const rows: { userId: string }[] = await tx.query(
      `SELECT "userId" FROM channel_members
        WHERE "workspaceId" = $1 AND lower("userId") = ANY($2::text[])
        ORDER BY id FOR SHARE`,
      [fresh.workspaceId, [...named]]
    );
    const readers = rows
      .map((r) => r.userId)
      .filter((userId) => channelIsReadableBy(fresh, userId));
    this.logger.debug(
      `[UNREAD] mentions resolved channel=${channel.id} named=${named.size} readers=${readers.length}`
    );
    return readers;
  }

  /**
   * Every fan-out running in THIS process, by message id. It answers two questions by proof rather
   * than by a clock: `settleFanouts` (what must finish before a replaced replica exits - a normal
   * deploy is the commonest process death there is) and `drainFanout` (an entry whose fan-out is
   * running here is not drained a second time). It cannot see another replica's fan-outs: a claim
   * across replicas is out of scope, and a duplicate there is settled downstream (see
   * {@link runFanout}). A moderated message's reel purge rides here too, keyed `reel-purge:<id>` so
   * it is never mistaken for that message's fan-out, only so that SIGTERM waits for it.
   */
  private readonly fanoutsInFlight = new Map<string, Promise<void>>();

  /** Starts `work` as THE fan-out of `messageId`, visible to {@link settleFanouts} until it ends. */
  private trackFanout(messageId: string, work: () => Promise<void>): Promise<void> {
    const running = work().finally(() => this.fanoutsInFlight.delete(messageId));
    this.fanoutsInFlight.set(messageId, running);
    return running;
  }

  /**
   * Resolves once every fan-out running in this process has ended, successfully or not. The SIGTERM
   * path awaits it before the process exits (`drainOnSigterm`): a replaced replica's last requests
   * were answered BEFORE their broadcast and push ran, and exiting first would leave their entries
   * for a boot that may be days away. Bounded by nothing of its own: the shutdown mechanism's
   * existing stop timeout is the bound.
   */
  async settleFanouts(): Promise<void> {
    while (this.fanoutsInFlight.size > 0) {
      this.logger.log(
        `[CHANNEL_FANOUT] waiting for ${this.fanoutsInFlight.size} fan-out(s) before exit`
      );
      await Promise.allSettled(this.fanoutsInFlight.values());
    }
  }

  /** Runs {@link runFanout} off the request path; a failure is logged and leaves the entry for the drain. */
  private fanoutInBackground(
    channel: Channel,
    row: ChannelMessage,
    payload: ChannelFanoutPayload
  ): void {
    this.trackFanout(row.id, () => this.runFanout(channel, row, payload)).catch((err) =>
      this.logger.error(
        `[CHANNEL_FANOUT] channel=${channel.id} message=${row.id} failed, the entry stays for the next drain: ${String(err)}`
      )
    );
  }

  /**
   * The two things a stored salon row owes the world - the live `channel.message.created` frame to
   * the people who may READ the salon, and the push to the members who should be rung - then the
   * deletion of its outbox entry, but ONLY when both were handed off. The frame carries the
   * ciphertext inline, so a private channel's audience is not its community's.
   *
   * A SILENT row rings nobody: a reaction that pushed would make every heart a notification, and a
   * community where that happens is a community people mute. The author is still told, by the
   * client, through the same targeted push a DM reaction uses.
   *
   * The two run independently (a refused push never stops the frame) and each failure is logged by
   * branch. A kept entry is drained at the next boot, which can repeat a half that DID succeed:
   * clients settle a duplicate frame by message id and Android settles a duplicate push by its
   * `createdAt`.
   */
  private async runFanout(
    channel: Channel,
    row: ChannelMessage,
    payload: ChannelFanoutPayload
  ): Promise<void> {
    const pollMeta = (row.metadata as { poll?: ChannelPollMeta } | null)?.poll ?? null;
    const everyone = rowMentionsEveryone(row);
    const published = this.channelAudience(channel).then((audience) =>
      this.redis.publishChannelEvent(
        'channel.message.created',
        {
          channelId: channel.id,
          messageId: row.id,
          senderId: row.authorId,
          ciphertext: row.content,
          nonce: row.nonce,
          senderSessionId: row.senderSessionId,
          messageIndex: row.messageIndex,
          signature: row.signature,
          createdAt: row.createdAt,
          silent: row.silent,
          // Poll descriptor (no labels) so peers render the card live without refetch.
          poll: this.servedPoll(pollMeta),
          pinned: row.pinned,
          // The server's word that this `@tous` comes from a moderator: what the client honours.
          ...(everyone ? { mentionsEveryone: true } : {}),
        },
        audience
      )
    );
    const pushed = row.silent
      ? Promise.resolve()
      : this.notifyChannelRecipients(
          channel,
          row,
          {
            senderId: row.authorId,
            ciphertext: row.content,
            nonce: row.nonce,
            senderSessionId: row.senderSessionId ?? '',
            messageIndex: row.messageIndex ?? 0,
            ...(row.signature ? { signature: row.signature } : {}),
            ...payload,
          } as SendChannelMessageDto,
          everyone
        );
    const [frame, push] = await Promise.allSettled([published, pushed]);
    if (frame.status === 'rejected') {
      this.logger.error(
        `Failed to publish channel message event: channel=${channel.id} message=${row.id}: ${frame.reason}`
      );
    }
    if (push.status === 'rejected') {
      this.logger.error(
        `[CHANNEL_PUSH] fan-out failed channel=${channel.id} message=${row.id}: ${push.reason}`
      );
    }
    if (frame.status === 'rejected' || push.status === 'rejected') return;
    try {
      await this.messageRepo.query(`DELETE FROM channel_message_fanout WHERE "messageId" = $1`, [
        row.id,
      ]);
    } catch (err) {
      this.logger.error(
        `[CHANNEL_FANOUT] channel=${channel.id} message=${row.id} handed off but its entry could not be deleted - the next drain repeats it: ${String(err)}`
      );
    }
  }

  /**
   * Finishes the fan-out of ONE stored row whose outbox entry is still there; false when there is
   * none (the ordinary answer to a repeat of a send that completed).
   */
  private async drainFanout(messageId: string): Promise<boolean> {
    if (this.fanoutsInFlight.has(messageId)) {
      this.logger.log(
        `[CHANNEL_FANOUT] message=${messageId.slice(0, 8)} is being fanned out here - not drained`
      );
      return false;
    }
    const entries: { payload: ChannelFanoutPayload }[] = await this.messageRepo.query(
      `SELECT payload FROM channel_message_fanout WHERE "messageId" = $1`,
      [messageId]
    );
    if (entries.length === 0) return false;
    const row = await this.messageRepo.findOne({ where: { id: messageId } });
    const channel = row ? await this.channelRepo.findOne({ where: { id: row.channelId } }) : null;
    if (!row || !channel) {
      // The entry cascades with its message, so this is a race with a delete: nothing to announce.
      this.logger.warn(
        `[CHANNEL_FANOUT] message=${messageId} has an entry but no row or channel - dropped`
      );
      await this.messageRepo.query(`DELETE FROM channel_message_fanout WHERE "messageId" = $1`, [
        messageId,
      ]);
      return false;
    }
    // Checked again here: the awaits above are where a send's own fan-out can have started.
    if (this.fanoutsInFlight.has(messageId)) return false;
    this.logger.log(
      `[CHANNEL_FANOUT] finishing the fan-out of message=${messageId.slice(0, 8)} channel=${channel.id} - its writer never handed it off`
    );
    await this.trackFanout(messageId, () => this.runFanout(channel, row, entries[0].payload ?? {}));
    return true;
  }

  /** A repeat's drain: never blocks the answer, logs what it cannot do. */
  private drainFanoutInBackground(messageId: string): void {
    this.drainFanout(messageId).catch((err) =>
      this.logger.error(`[CHANNEL_FANOUT] drain of message=${messageId} failed: ${String(err)}`)
    );
  }

  /**
   * Every entry still in the outbox, once each, in order. A crash is the only thing that leaves one
   * behind, so at boot the table is ordinarily empty; an entry whose fan-out fails again stays for
   * the next boot rather than being retried in a loop. A rolling deploy can drain an entry its old
   * replica is still handing off: the duplicate frame and push are settled downstream.
   */
  async drainPendingFanouts(): Promise<number> {
    const entries: { messageId: string }[] = await this.messageRepo.query(
      `SELECT "messageId" FROM channel_message_fanout ORDER BY "createdAt"`
    );
    if (entries.length > 0) {
      this.logger.warn(`[CHANNEL_FANOUT] ${entries.length} entries left by a process that died`);
    }
    let finished = 0;
    for (const { messageId } of entries) {
      try {
        if (await this.drainFanout(messageId)) finished += 1;
      } catch (err) {
        this.logger.error(`[CHANNEL_FANOUT] drain of message=${messageId} failed: ${String(err)}`);
      }
    }
    return finished;
  }

  /** Boot: finish the fan-outs a dead process left, without holding the boot. */
  onApplicationBootstrap(): void {
    // Not a precondition of serving, so a failure is said once at ERROR and the next boot repeats it.
    // The table comes from migration 093, applied before any service starts; CI's boot job and local
    // stacks build it from the entity.
    this.drainPendingFanouts().catch((err) =>
      this.logger.error(
        `[CHANNEL_FANOUT] boot drain failed, retried at the next boot: ${String(err)}`
      )
    );
  }

  /**
   * Accepts a salon row ONLY when it carries a well-formed Graine v2 signature (channel-encryption
   * section 21.8). An ALLOWLIST of one shape: a signature of 88 base64 characters. Everything else -
   * absent, null, the wrong length, not base64, not a string - is refused before anything is stored.
   *
   * The server still cannot VERIFY it (it holds no key); that stays the reader's job. What changed
   * is that it may now REQUIRE it: since `minClientVersion` reached `1.0.3` (2026-10-11) every
   * admitted client signs every row it posts - text, poll, reaction, edit, system notice, all through
   * the one `sealChannelMessage`, which throws before the POST when it holds no signing secret. And
   * this route has no other caller: DMs, commits, Welcomes and seed frames are MLS on
   * chat-delivery, and no native path (notification reply, push handler) posts a salon row. So an
   * unsigned row here is never honest, and it is refused at ERROR, a line that accuses.
   *
   * It closes the forgery v1 left open on the write side: a modified client minting an unsigned
   * row under a v1 session another member still holds (21.7, "what it does NOT close").
   */
  private assertSigned(channelId: string, input: SendChannelMessageDto): void {
    const { signature } = input;
    if (signature === undefined || signature === null) {
      this.logger.error(
        `[CHANNEL_SIGNATURE] REFUSED unsigned row channel=${channelId} sender=${input.senderId.slice(0, 8)} ` +
          `session=${input.senderSessionId.slice(0, 8)} index=${input.messageIndex} silent=${input.silent === true} ` +
          `- every client admitted since minClientVersion 1.0.3 signs: a modified client, or a process unlocked before the floor rose`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: CHANNEL_SIGNATURE_REQUIRED,
        message: 'signature is required: every salon row is a Graine v2 row',
      });
    }
    if (
      typeof signature !== 'string' ||
      signature.length !== SIGNATURE_BASE64_CHARS ||
      !BASE64.test(signature)
    ) {
      this.logger.warn(
        `[CHANNEL_SIGNATURE] refused channel=${channelId} sender=${input.senderId.slice(0, 8)} ` +
          `signature=${typeof signature === 'string' ? `${signature.length}ch` : typeof signature}`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: 'CHANNEL_SIGNATURE_INVALID',
        message: `signature is a 64-byte Ed25519 signature, base64 in ${SIGNATURE_BASE64_CHARS} characters`,
      });
    }
  }

  /**
   * Saves a message, refusing a second row under a message key already used (migration 065).
   *
   * Every honest sender makes this impossible by construction - an index is reserved per
   * (channel, sender) under a lock, and a restored session always rotates - so a refusal here names
   * a replay of a stored ciphertext or a sender that sealed twice under one key. It is logged at
   * ERROR for that reason, and answered with a code rather than a 500 so the sender can say which.
   */
  private async saveUnderUnusedKey(
    msg: ChannelMessage,
    input: SendChannelMessageDto,
    fanout: ChannelFanoutPayload,
    resolveNamed?: (tx: EntityManager) => Promise<string[]>
  ): Promise<{ row: ChannelMessage; replayed: boolean }> {
    try {
      const row = await this.saveUnlessDeleted(msg, msg.clientMessageId, fanout, resolveNamed);
      return { row, replayed: false };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // THE OTHER UNIQUE INDEX (migration 090): a repeat of this message landed between the lookup in
      // `sendMessage` and this insert. Read from the ROW, never from the constraint's name in the
      // driver's message: a row under this author's client id IS the answer.
      if (msg.clientMessageId) {
        const stored = await this.findByClientMessageId(
          msg.channelId,
          msg.authorId,
          msg.clientMessageId
        );
        if (stored) return { row: stored, replayed: true };
      }
      this.logger.error(
        `[CHANNEL_KEY_REUSED] refused channel=${msg.channelId} sender=${input.senderId.slice(0, 8)} ` +
          `session=${input.senderSessionId.slice(0, 8)} index=${input.messageIndex} - a replay or a key sealed twice`
      );
      throw new ConflictException({
        statusCode: 409,
        code: 'CHANNEL_MESSAGE_KEY_REUSED',
        message: 'a message under this session and index already exists',
      });
    }
  }

  /**
   * The client id a send carries (`messageId`, the UUID its author sealed inside the ciphertext), or
   * null when it carries none - a silent row, a system notice. Every shipped client mints it with
   * `crypto.randomUUID()`, so anything that is not a UUID is refused rather than stored: a value the
   * idempotence key cannot trust would make two different messages one.
   */
  private readClientMessageId(channelId: string, input: SendChannelMessageDto): string | null {
    const { messageId } = input;
    if (messageId === undefined || messageId === null) return null;
    if (typeof messageId !== 'string' || !CLIENT_MESSAGE_ID.test(messageId)) {
      this.logger.warn(
        `[CHANNEL_SEND] refused channel=${channelId} sender=${input.senderId.slice(0, 8)}: ` +
          `messageId is not a UUID (${typeof messageId === 'string' ? `${messageId.length}ch` : typeof messageId})`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: 'CHANNEL_CLIENT_MESSAGE_ID_INVALID',
        message: 'messageId is the UUID the client minted for this message',
      });
    }
    return messageId.toLowerCase();
  }

  /**
   * The reel file a send DECLARES (`reelMediaId`, migration 122, reels-in-chat 15.4), lower-cased,
   * or null when it declares none. Anything but a UUID is refused rather than stored: the only reader
   * is a moderator's purge, which must never be handed a value the media service would read as
   * anything but an id.
   */
  private readDeclaredReelMediaIdOf(
    channelId: string,
    input: SendChannelMessageDto
  ): string | null {
    const { reelMediaId } = input;
    if (reelMediaId === undefined || reelMediaId === null) return null;
    if (typeof reelMediaId !== 'string' || !CLIENT_MESSAGE_ID.test(reelMediaId)) {
      this.logger.warn(
        `[CHANNEL_SEND] refused channel=${channelId} sender=${input.senderId.slice(0, 8)}: ` +
          `reelMediaId is not a UUID (${typeof reelMediaId === 'string' ? `${reelMediaId.length}ch` : typeof reelMediaId})`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: 'CHANNEL_REEL_MEDIA_ID_INVALID',
        message: 'reelMediaId is the media id of the reel this message carries',
      });
    }
    this.logger.debug(
      `[CHANNEL_SEND] channel=${channelId} sender=${input.senderId.slice(0, 8)} declares reel ${reelMediaId.slice(0, 8)}`
    );
    return reelMediaId.toLowerCase();
  }

  /**
   * The row this author already wrote in this salon under `clientMessageId`, or null. A hit is a
   * repeated send (its first answer was lost), logged because it is the only trace the repeat leaves.
   */
  private async findByClientMessageId(
    channelId: string,
    authorId: string,
    clientMessageId: string
  ): Promise<ChannelMessage | null> {
    const stored = await this.messageRepo.findOne({
      where: { channelId, authorId, clientMessageId },
    });
    if (stored) {
      this.logger.log(
        `[CHANNEL_SEND] repeat of client message ${clientMessageId.slice(0, 8)} channel=${channelId} ` +
          `sender=${authorId.slice(0, 8)} answered with its stored row ${stored.id.slice(0, 8)} - nothing written`
      );
      // The column is `select: false`, so the read did not bring it: the answer carries it anyway,
      // because the ECHO is how a client learns this server answers a repeat with its row.
      stored.clientMessageId = clientMessageId;
    }
    return stored ?? null;
  }

  /**
   * Inserts a message AND its fan-out outbox entry (migration 093) in one transaction. A message
   * that carries a client id is refused first, if that id names a message this author's salon
   * has DELETED (migration 090's tombstone). A delete drops the row, so the lookup in `sendMessage`
   * finds nothing for a repeat that arrives after it - a first POST whose answer was lost, its app
   * killed, the message removed by a moderator or by its author on another device - and without this
   * the repeat would post it again: a moderation removal undone with no one touching anything.
   *
   * The check and the insert run in ONE transaction under {@link clientIdLockSql}, which
   * `deleteChannelMessage` takes too: a check made before the lock could pass, a delete commit, and
   * the insert re-post the row it just removed.
   *
   * @throws GoneException `CHANNEL_MESSAGE_DELETED` (410): the client forgets the send.
   */
  private saveUnlessDeleted(
    msg: ChannelMessage,
    clientMessageId: string | null,
    fanout: ChannelFanoutPayload,
    resolveNamed?: (tx: EntityManager) => Promise<string[]>
  ): Promise<ChannelMessage> {
    return this.messageRepo.manager.transaction(async (tx) => {
      if (clientMessageId) {
        const params = [msg.authorId, msg.channelId, clientMessageId];
        await tx.query(`SELECT ${clientIdLockSql('$1', '$2', '$3')}`, params);
        // A new statement after the lock: READ COMMITTED reads what a delete holding it committed.
        const tombstones: unknown[] = await tx.query(
          `SELECT 1 FROM channel_message_client_tombstones
            WHERE "authorId" = $1 AND "channelId" = $2 AND "clientMessageId" = $3`,
          params
        );
        if (tombstones.length > 0)
          this.refuseDeletedRepeat(msg.channelId, msg.authorId, clientMessageId);
      }
      // The declared reel (migration 122) is a column of this INSERT, so it commits with the row.
      const saved = await tx.getRepository(ChannelMessage).save(msg);
      // THE OUTBOX ENTRY COMMITS WITH THE ROW (migration 093): a process that dies after this
      // transaction leaves both, and the fan-out it never made is found and finished at boot.
      await tx.query(
        `INSERT INTO channel_message_fanout ("messageId", payload) VALUES ($1, $2::jsonb)`,
        [saved.id, JSON.stringify(fanout)]
      );
      // WHO THE ROW NAMES commits with it (migration 203): a mention that was not written is a
      // message the count of a salon at `mentions` would hide.
      const namedMembers = resolveNamed ? await resolveNamed(tx) : [];
      if (namedMembers.length > 0) {
        await tx.query(
          `INSERT INTO channel_unread_mentions ("messageId", "userId", "channelId", "createdAt")
           SELECT $1, u, $2, $3 FROM unnest($4::text[]) AS u
           ON CONFLICT DO NOTHING`,
          [saved.id, saved.channelId, saved.createdAt, [...namedMembers]]
        );
        this.logger.debug(
          `[UNREAD] mentions recorded channel=${saved.channelId} message=${saved.id} members=${namedMembers.length}`
        );
      }
      return saved;
    });
  }

  /** Logs and refuses a repeat whose client id met its tombstone (see `saveUnlessDeleted`). */
  private refuseDeletedRepeat(channelId: string, authorId: string, clientMessageId: string): never {
    this.logger.warn(
      `[CHANNEL_SEND] repeat of DELETED client message ${clientMessageId.slice(0, 8)} channel=${channelId} ` +
        `sender=${authorId.slice(0, 8)} refused - the message was removed after its first send landed`
    );
    throw new GoneException({
      statusCode: 410,
      code: CHANNEL_MESSAGE_DELETED,
      message: 'this message was deleted: a repeat of it is not posted again',
    });
  }

  /**
   * Checks the seed frame a message carries (channel-encryption section 19), which the server
   * passes to the recipients' pushes and NEVER stores.
   *
   * The frame is an MLS private message on a key group, opaque here; what the server CAN check is
   * the one claim it knows the answer to: that `seedGroupId` is this salon's key group - the
   * private salon's own, the community's otherwise, the same rule as the client's
   * `scopeForChannel`. A mismatch is a sender whose idea of the salon is stale (a salon made
   * private since), and its seed went to an audience that is no longer the salon's: refusing is
   * what makes that visible instead of forwarding it.
   *
   * Absent on a silent message and on a sender older than section 19; both halves or neither.
   */
  private async assertSeedFrame(channel: Channel, input: SendChannelMessageDto): Promise<void> {
    const { seedFrame, seedGroupId } = input;
    if (seedFrame === undefined && seedGroupId === undefined) return;
    if (
      typeof seedFrame !== 'string' ||
      typeof seedGroupId !== 'string' ||
      seedFrame.length === 0 ||
      seedFrame.length > MAX_SEED_FRAME_CHARS ||
      !BASE64.test(seedFrame)
    ) {
      this.logger.warn(
        `[CHANNEL_SEED] refused channel=${channel.id} sender=${input.senderId.slice(0, 8)} ` +
          `frame=${typeof seedFrame === 'string' ? `${seedFrame.length}ch` : typeof seedFrame} ` +
          `group=${typeof seedGroupId}`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: 'CHANNEL_SEED_FRAME_INVALID',
        message: `seedFrame and seedGroupId travel together; seedFrame is base64 of at most ${MAX_SEED_FRAME_CHARS} characters`,
      });
    }
    const expected = channel.isPrivate
      ? channel.distributionGroupId
      : ((
          await this.workspaceRepo.findOne({
            where: { id: channel.workspaceId },
            select: { id: true, distributionGroupId: true },
          })
        )?.distributionGroupId ?? null);
    if (seedGroupId !== expected) {
      this.logger.warn(
        `[CHANNEL_SEED] refused channel=${channel.id} sender=${input.senderId.slice(0, 8)} ` +
          `group=${seedGroupId} expected=${expected ?? 'none'} private=${channel.isPrivate}`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: 'CHANNEL_SEED_FRAME_GROUP_MISMATCH',
        message: 'seedGroupId is not the key group of this channel',
      });
    }
  }

  /**
   * Sends a push notification for a new channel message to every workspace member who should
   * receive one, according to their per-channel notification level:
   *  - `none`  -> never;
   *  - `mentions` -> only if the member is in `input.mentionedUserIds`;
   *  - `all` (default) -> always.
   * The sender is always skipped, as are members who cannot access the channel. The server holds
   * no channel key (migration 041 dropped the server-side derivation) and never decrypts here: the ciphertext travels inline so the device decrypts
   * it locally (Google/FCM never sees the plaintext), mirroring the MLS DM push path.
   *
   * `mentioned` is computed per recipient and is the ONE fact only this side knows: the MLS path
   * has to scan the decrypted text for `@[<uuid>]` because the server cannot read it, whereas a
   * channel message carries a cleartext `mentionedUserIds` from the sender. So the device is TOLD
   * rather than left to infer - which is also the only answer that survives a push whose ciphertext
   * was too large to inline, where there is no text to scan.
   */
  private async notifyChannelRecipients(
    channel: Channel,
    message: ChannelMessage,
    input: SendChannelMessageDto,
    everyone: boolean
  ): Promise<void> {
    if (!this.internalSecret) {
      this.logger.warn('[CHANNEL_PUSH] INTERNAL_SECRET not set - channel push disabled');
      return;
    }

    const members = await this.memberRepo.find({ where: { workspaceId: channel.workspaceId } });
    const named = new Set((input.mentionedUserIds ?? []).map((id) => id.trim().toLowerCase()));
    // A VOUCHED `@tous` names every member - read from the ROW (`rowMentionsEveryone`), never the
    // request, so a fan-out finished after a crash rings the same phones.
    const mentioned = {
      size: everyone ? members.length : named.size,
      has: (id: string) => everyone || named.has(id),
    };

    // THE CIPHERTEXT AND ITS SEED FRAME RIDE TOGETHER OR NOT AT ALL, and chat-delivery decides
    // which, per device, on the payload it actually sends (`withInlineGroup`). This used to be a
    // fixed `ciphertext <= 3000` guessed about everything else in the payload. Not inlined, the
    // notification degrades to the generic body until the app fetches the channel.
    const inline: Record<string, string> = {
      ciphertext: input.ciphertext,
      // The v2 signature is part of what opens the row natively (channel-encryption 21.5), so it
      // travels with the ciphertext or not at all - a v2 row inlined without it is refused.
      ...(input.signature ? { signature: input.signature } : {}),
      ...(input.seedFrame && input.seedGroupId
        ? { seedFrame: input.seedFrame, seedGroupId: input.seedGroupId }
        : {}),
    };

    // Same audience as the live event, from the same function - a push that reached somebody the
    // WebSocket frame did not would be the leak this scoping exists to close, arriving by another
    // door. It also replaces one permission query PER MEMBER with the two `channelAudience` does.
    const audience = new Set(await this.channelAudience(channel));

    // WHY EACH MEMBER WAS DROPPED, counted as it happens. The four reasons mean four different
    // things and the totals are the only way to tell them apart from outside - see the log below.
    const dropped = { sender: 0, outsideAudience: 0, levelNone: 0, notMentioned: 0 };
    const recipients: ChannelMember[] = [];
    for (const member of members) {
      if (member.userId === input.senderId) {
        dropped.sender += 1;
        continue;
      }
      if (!audience.has(member.userId)) {
        dropped.outsideAudience += 1;
        continue;
      }
      const level: ChannelNotificationLevel = member.notifLevels?.[channel.id] ?? 'all';
      if (level === 'none') {
        dropped.levelNone += 1;
        continue;
      }
      if (level === 'mentions' && !mentioned.has(member.userId.trim().toLowerCase())) {
        dropped.notMentioned += 1;
        continue;
      }
      recipients.push(member);
    }

    if (recipients.length === 0) {
      // A FAN-OUT THAT CHOSE NOBODY LOOKED EXACTLY LIKE A FAN-OUT THAT NEVER RAN, and from outside
      // this process those are the two halves of every "I was not notified" report. The only line
      // this path could emit was `recipients=N`, printed after this early return, so silence meant
      // both. It cost a campaign row a wrong verdict on 2026-09-05: a mention that named the SENDER
      // was skipped here - correctly - and read as the `mentions` level being broken.
      //
      // The counts are the evidence, because zero recipients is ORDINARY in three of four shapes: a
      // message in a channel one member reads, everyone at `none`, or a mention naming nobody who
      // subscribes that way. `outsideAudience` is the one that is not - a member of the workspace
      // the channel's own audience refuses is a permission or a scoping fault - so it is what a
      // reader looks for first, and it is only visible because it is counted separately.
      this.logger.log(
        `[CHANNEL_PUSH] channel=${channel.id} message=${message.id} recipients=0 of ` +
          `${members.length} member(s) - sender=${dropped.sender} ` +
          `outsideAudience=${dropped.outsideAudience} levelNone=${dropped.levelNone} ` +
          `notMentioned=${dropped.notMentioned} mentioned=${mentioned.size}`
      );
      return;
    }
    this.logger.log(
      `[CHANNEL_PUSH] channel=${channel.id} message=${message.id} recipients=${recipients.length} ` +
        `seedFrame=${input.seedFrame ? `${input.seedFrame.length}ch` : 'none'}`
    );

    // The community NAME, resolved here because nothing downstream can: `workspaceId` is a uuid and
    // no native surface holds a workspace mirror the way `channel_keys.json` mirrors the keys.
    const workspace = await this.workspaceRepo.findOne({ where: { id: channel.workspaceId } });
    if (!workspace) {
      // A channel whose workspace row is gone is a data-integrity fault, not a normal path. The
      // notification degrades to the salon alone rather than being dropped, and this line is the
      // only thing that says the community was lost rather than never asked for.
      this.logger.error(
        `[CHANNEL_PUSH] workspace=${channel.workspaceId} not found for channel=${channel.id} - title degrades to the salon alone`
      );
    }
    const workspaceName = workspace?.name ?? '';

    // EVERY FIELD HERE IS READ BY A CLIENT. Three others used to travel with it and were read by
    // none of the three (measured 2026-08-15), so they were dropped rather than left to look like a
    // contract:
    //  - `workspaceId` was a uuid nobody could render; `workspaceName` replaces it because it is
    //    what the title actually needs.
    //  - `messageId` cannot repeat what the MLS path does with it. That path writes
    //    `fcm_message_cache.ndjson` so a background-decrypted message is already in the local store
    //    at open; a channel message is DELIBERATELY never persisted locally (`useMessaging` skips
    //    the DB save for a `channel_` conversation - channels are server-authoritative and refetched
    //    over HTTP), so the cache has nowhere to inject.
    // Fewer bytes on the wire also buys headroom under the same 4 KB cap the ciphertext competes for.
    //
    // `createdAt` CAME BACK ON 2026-09-22, FOR A READER THAT DID NOT EXIST WHEN IT WAS DROPPED. It
    // was removed with `messageId` above as something no client could use. Since 2026-09-18 Android
    // has ONE notification builder with TWO triggers - this push and the socket frame - and it
    // recognises one message by its instant, so a payload without one made a salon message that
    // arrived BOTH ways show its line twice. The socket half reads
    // `channel.message.created`'s own `createdAt` (`channelEventHandler`), so this is not a second
    // clock: both triggers carry THE SAME STORED COLUMN, to the millisecond, which is why the
    // comparison is exact and needs no tolerance.
    const data: Record<string, string> = {
      type: 'channel',
      channelId: channel.id,
      channelName: channel.name,
      workspaceName,
      createdAt: String(message.createdAt.getTime()),
      // The session and the index, because they are what derives the key now. `keyVersion` used to
      // sit here and named an epoch the server derived; nothing on any device can do anything with
      // it any more, so it is gone rather than left looking like a contract.
      senderSessionId: input.senderSessionId,
      messageIndex: String(input.messageIndex),
      nonce: input.nonce,
      senderId: input.senderId,
    };

    const title = this.buildChannelPushTitle(workspaceName, channel.name);
    await Promise.all(
      recipients.map((member) =>
        this.sendInternalPush(
          member.userId,
          title,
          {
            ...data,
            mentioned: mentioned.has(member.userId.trim().toLowerCase()) ? 'true' : 'false',
          },
          inline
        )
      )
    );
  }

  /**
   * Signals - and stores nothing - that `userId` has read `channelId`, as a silent `channel_read` push to that
   * user's own devices so any device still showing the channel's notification clears it (cross-device
   * read-state sync). The reading device ignores it (foreground guard); sibling devices in the
   * background cancel the notification. Access-controlled: the caller must be able to see the channel.
   *
   * `readAt` is the server `createdAt` (epoch ms) of the newest message the reader saw, carried on
   * the push as `readAt` so the phone can weigh its banner's lines against it and RECORD it: a
   * message whose banner is still being built when this frame lands is then refused instead of
   * posted after the cancel (read on arrival: the frame beats the post by ~35 ms, measured
   * 2026-10-09). Absent or not a positive integer: the push carries none and the phone cancels the
   * whole banner.
   */
  async markChannelRead(channelId: string, userId: string, readAt?: number): Promise<void> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));
    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member || !this.canAccessChannel(channel, member, userId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }
    if (!this.internalSecret) return;
    const carriesMark = Number.isSafeInteger(readAt) && (readAt as number) > 0;
    // A READ CANNOT BE IN THE FUTURE: a far-future mark would make every phone refuse every later
    // banner of this salon (the phone records it and refuses a post at or below it) until its
    // process dies. Bounded by the server's own clock plus a minute of skew, and said.
    const ceiling = Date.now() + READ_AT_SKEW_MS;
    const clamped = carriesMark && (readAt as number) > ceiling;
    const sentReadAt = carriesMark ? Math.min(readAt as number, ceiling) : undefined;
    if (clamped) {
      this.logger.warn(
        `[CHANNEL_READ] readAt from the future clamped channel=${channelId} user=${userId.slice(0, 8)} asked=${readAt} kept=${sentReadAt}`
      );
    }
    this.logger.debug(
      `[CHANNEL_READ] signal channel=${channelId} user=${userId.slice(0, 8)} readAt=${sentReadAt ?? 'none'}`
    );
    // NEUTRAL TITLE: a read draws nothing, so the salon's name has no reason to leave. A device below the
    // wake floor is still sent this as a full push, and the title would reach Google and Apple for
    // nothing (owner, 2026-12-24: every notification carries no name); the device cancels its banner by
    // `channelId`, never by the title.
    await this.sendInternalPush(userId, CHANNEL_READ_PUSH_TITLE, {
      type: 'channel_read',
      channelId: channel.id,
      workspaceId: channel.workspaceId,
      senderId: userId,
      ...(sentReadAt !== undefined ? { readAt: String(sentReadAt) } : {}),
    });
  }

  /**
   * Raises how far `userId` has read `channelId` to `at`, and tells the salon's readers when it moved.
   *
   * THE SALON'S READ RECEIPT, which it never had: a DM's travels over MLS as a watermark, and a salon
   * has no MLS group, so a sender was shown "Envoyé" for ever. Same shape as the DM one - one instant
   * per reader, merged as max - so the client renders both through the same code.
   *
   * `at` is a message's server `createdAt` (a salon message's timestamp on every client IS that), and
   * it is BOUNDED BY THE SALON'S NEWEST MESSAGE rather than trusted: a merge that only rises cannot
   * take back a value in the future, which would show every later message read by this member.
   *
   * ONE STATEMENT, and its `WHERE` carries the comparison: two devices of one member advancing at
   * once cannot lower the mark, and the row count says whether it moved - which decides whether
   * anybody is told. Distinct from {@link markChannelRead}, which dismisses this account's own
   * notifications and answers a different question at a different moment.
   *
   * @returns the stored instant, or `null` when nothing moved.
   */
  async advanceChannelReadMark(
    channelId: string,
    userId: string,
    at: number,
    serverAt?: number
  ): Promise<{ at: number } | null> {
    if (!Number.isSafeInteger(at) || at <= 0) {
      throw new BadRequestException(channelAreaRefusal('READ_AT_INVALID'));
    }
    // THE READER'S INSTANT AND THE SERVER'S CAN BE TWO CLOCKS. A client before 2026-10-12 sent as
    // `at` the AUTHOR's `sentAt` of the newest message read, earlier than the row's `createdAt` when
    // the author's clock lags and LATER when it leads (the bound below then fires); a current client
    // dates every salon row by its `createdAt`, so `at` is on this clock. A mark below the newest
    // `createdAt` leaves that message "newer than the mark" for the server for good, which
    // `listUnreadCounts` would count as unread right after the reader had read it. The client therefore adds the row's own `createdAt`
    // when it knows it, and the mark takes the later of the two. It can only RAISE the mark, and the
    // bound below still caps it at the salon's newest message.
    const wanted =
      Number.isSafeInteger(serverAt) && (serverAt as number) > 0
        ? Math.max(at, serverAt as number)
        : at;
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel) {
      // NAMED, so the client can drop the mark it owes on this answer and only this one: a client
      // keeps a mark durably until the server takes it, and a salon deleted while one was owed was
      // asked again at every load, for ever (`salonReadMarkQueue.ts`).
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));
    }
    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member || !this.canAccessChannel(channel, member, userId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }

    const newest = await this.messageRepo.findOne({
      where: { channelId },
      order: { createdAt: 'DESC' },
    });
    if (!newest) {
      this.logger.debug(`[CHANNEL_READ] nothing to read channel=${channelId}`);
      return null;
    }
    const bounded = Math.min(wanted, newest.createdAt.getTime());
    if (bounded < wanted) {
      this.logger.warn(
        `[CHANNEL_READ] mark past the newest message bounded channel=${channelId} user=${userId.slice(0, 8)} asked=${wanted} kept=${bounded}`
      );
    }

    const result = await this.memberRepo
      .createQueryBuilder()
      .update(ChannelMember)
      .set({
        readMarks: () =>
          `jsonb_set("readMarks", ARRAY[CAST(:channelId AS text)], to_jsonb(CAST(:at AS bigint)), true)`,
      })
      .where('id = :memberId', { memberId: member.id })
      .andWhere(
        `COALESCE(("readMarks" ->> CAST(:channelId AS text))::bigint, 0) < CAST(:at AS bigint)`
      )
      .setParameters({ channelId, at: bounded })
      .execute();
    if (!result.affected) return null;
    await this.sweepReadMentions(userId, [channelId]);

    const audience = await this.channelAudience(channel);
    await this.redis.publishChannelEvent(
      'channel.read',
      { channelId, workspaceId: channel.workspaceId, userId, at: bounded },
      audience
    );
    this.logger.debug(
      `[CHANNEL_READ] advanced channel=${channelId} user=${userId.slice(0, 8)} at=${bounded} audience=${audience.length}`
    );
    return { at: bounded };
  }

  /**
   * Every reader's mark on `channelId`, for the client to hydrate on each history load - the live
   * `channel.read` events only carry what moved while it was connected.
   *
   * Restricted to members who can read the salon NOW: a mark left by someone taken off a private
   * salon's allowlist says nothing about this salon any more, and it is that person's business.
   */
  async listChannelReadMarks(channelId: string, userId: string): Promise<Record<string, number>> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));
    const members = await this.memberRepo.find({ where: { workspaceId: channel.workspaceId } });
    const viewer = members.find((m) => m.userId === userId);
    if (!viewer || !this.canAccessChannel(channel, viewer, userId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }
    const marks: Record<string, number> = {};
    for (const m of members) {
      const at = Number(m.readMarks?.[channelId]);
      if (!Number.isFinite(at) || at <= 0) continue;
      if (!this.canAccessChannel(channel, m, m.userId)) continue;
      marks[m.userId.toLowerCase()] = at;
    }
    return marks;
  }

  /**
   * How many messages each of the caller's salons holds that the caller has not read - the durable
   * answer the client's live counter cannot give.
   *
   * THE CLIENT'S COUNT IS A TALLY OF WHAT ARRIVED WHILE IT WAS LISTENING. A salon's messages are
   * never stored on the device and the count is never persisted, so a reload, a cold start, a phone
   * that was asleep or a socket that was down all left every badge at zero while the server's read
   * mark said otherwise - measured 2026-10-08 with ten communities (docs/wiki/frontend/modules/chat-unread-counts.md,
   * "A salon's badge"). The server holds both halves of the question: the reader's mark per
   * salon (`readMarks`) and the rows.
   *
   * A message counts when it is not silent (reactions, edits and control frames are silent), was not
   * written by the caller, and is newer than the caller's mark - or, with no mark, newer than the
   * caller's membership of the community, so a newcomer is not handed the history as unread. Only
   * salons the caller may read are counted: the same `canAccessChannel` every other read goes through.
   *
   * NOTHING BEFORE {@link UNREAD_TRACKED_SINCE_MS} IS COUNTED. A mark exists only for a salon the
   * member opened since 2026-09-29, so without a floor the first answer would call a salon's whole
   * history unread for every member and every salon read before marks existed. Seeding marks to fix
   * that was refused: a mark is also the "Lu par" receipt other people see, and a baseline would
   * claim the member had read what they had not.
   *
   * A MUTED SALON COUNTS NOTHING (2026-10-18). `notifLevels[channel] = 'none'` is the member's own
   * "do not bother me with this salon", and a badge on it contradicted that. The muted ids are
   * returned beside the counts so a client's LIVE tally can stay silent for them too - the server's
   * zero alone would be re-raised by the next message that arrives while the app is open.
   *
   * A SALON AT `mentions` COUNTS ONLY THE ROWS THAT NAME THE CALLER (2026-12-08). This used to say the
   * server could not tell which rows mention the member, and that was wrong: the sender's cleartext
   * `mentionedUserIds` is what the push filter reads. It is NOT kept on the message: one row per named
   * reader goes into `channel_unread_mentions` (migration 203) and is deleted once the member's mark
   * passes it, and a vouched `@tous` is the per-message flag `metadata.mentionsEveryone` (it names
   * nobody). A row without `metadata.mentionsTracked` predates all this and is counted (principle 2).
   * Those salons are returned as `mentionsOnly`, for the same reason as `muted`: the client's live
   * tally applies the rule too.
   *
   * A MEMBERSHIP NOTICE COUNTS NOTHING because the client now sends it `silent` (the row is opaque
   * here, so the sender must say so). Notices written before that stay counted until the salon is
   * opened, which the read mark now reaches.
   *
   * `lastAt` (2026-12-05) is the time of each countable salon's newest visible row (not silent, own
   * included), keyed by channel id and absent for a salon with none. It is what orders the home
   * "Discussions" card, which lists recent salons beside conversations: a salon's rows are not kept
   * on the device, so the server is the only holder of the fact. A muted salon is not in it, by the
   * same rule that leaves it out of `counts`. The time only - nothing of the row is sent. A row
   * written before membership notices were sent `silent` (2026-10-18) still counts as visible here:
   * rows are opaque to the server, so it cannot tell a notice from a message; the client's own
   * recency (`isNoticeRow`) wins as soon as the salon's rows are loaded.
   *
   * `lastId` (2026-12-08) is the ID of that same newest visible row, nothing else of it (charter,
   * principle 1). It lets a device PROVE a stored copy of the salon's last page still holds the
   * current last message before drawing it as a preview: a hard-deleted row is gone from the server,
   * so the id the next answer names is another one and the copy's stale row is never shown. It is
   * named ONLY when no silent row (an edit or a reaction: the server cannot tell them apart) is
   * newer than that row, so an edited message is never proven current by its pre-edit copy.
   *
   * @param onlyChannelId - restrict the answer to this one salon (`GET /api/channels/:id/unread-count`).
   * @returns `asOf`, the server clock the counts were taken at, `counts` keyed by channel id,
   *          absent when the count is zero, `muted`, the readable salons at level `none`, and
   *          `lastAt` and `lastId`, the newest visible row's time and id per countable salon.
   */
  async listUnreadCounts(
    userId: string,
    onlyChannelId?: string
  ): Promise<{
    asOf: number;
    counts: Record<string, number>;
    muted: string[];
    mentionsOnly: string[];
    lastAt: Record<string, number>;
    lastId: Record<string, string>;
  }> {
    const empty = () => ({
      asOf: Date.now(),
      counts: {},
      muted: [],
      mentionsOnly: [],
      lastAt: {},
      lastId: {},
    });
    this.logger.debug(
      `[UNREAD] listUnreadCounts user=${userId.slice(0, 8)} scope=${onlyChannelId ? `salon ${onlyChannelId.slice(0, 8)}` : 'all'}`
    );
    // ONE SALON (the live frame that raised the re-read names it): the same rules as the batch, the
    // same answer shape, restricted to that salon. A salon the caller may not read, or that does not
    // exist, is simply absent - exactly what the batch says of it, so the route confirms nothing
    // about a salon the caller cannot see.
    const scoped = onlyChannelId
      ? await this.channelRepo.findOne({ where: { id: onlyChannelId } })
      : null;
    if (onlyChannelId && !scoped) {
      this.logger.debug(`[UNREAD] salon ${onlyChannelId.slice(0, 8)} unknown - empty answer`);
      return empty();
    }
    const members = await this.memberRepo.find({
      where: scoped ? { userId, workspaceId: scoped.workspaceId } : { userId },
    });
    if (members.length === 0) return empty();
    const memberOf = new Map(members.map((m) => [m.workspaceId, m]));
    const channels = scoped
      ? [scoped]
      : await this.channelRepo.find({
          where: { workspaceId: In([...memberOf.keys()]) },
        });
    const readable = channels.filter((c) => {
      const member = memberOf.get(c.workspaceId);
      return !!member && this.canAccessChannel(c, member, userId);
    });
    if (readable.length === 0) return empty();
    const muted: string[] = [];
    const countable: string[] = [];
    const mentionsOnly: string[] = [];
    for (const c of readable) {
      const level = memberOf.get(c.workspaceId)?.notifLevels?.[c.id];
      if (level === 'none') muted.push(c.id);
      else {
        countable.push(c.id);
        if (level === 'mentions') mentionsOnly.push(c.id);
      }
    }
    if (countable.length === 0) {
      return { asOf: Date.now(), counts: {}, muted, mentionsOnly: [], lastAt: {}, lastId: {} };
    }

    // asOf is taken HERE, right before the count, not at the top of the method: the client adds
    // every live message newer than it, so each millisecond between the two is a window in which a
    // message is counted by both sides.
    const asOf = Date.now();
    const rows: { channelId: string; n: string }[] = await this.messageRepo.query(
      `SELECT ch.id AS "channelId", u.n AS n
         FROM channel_members cm
         JOIN channels ch ON ch."workspaceId" = cm."workspaceId" AND ch.id = ANY($2::uuid[])
        -- The instant after which a message counts, per salon: the later of the member's mark, the
        -- member's private "cleared" mark (migration 082, "Marquer tout comme lu"), the member's
        -- arrival and the tracking floor.
        CROSS JOIN LATERAL (
          SELECT GREATEST(
                   COALESCE((cm."readMarks" ->> ch.id::text)::bigint, 0),
                   COALESCE((cm."clearedMarks" ->> ch.id::text)::bigint, 0),
                   floor(extract(epoch from cm."createdAt") * 1000)::bigint,
                   $3::bigint
                 ) AS since
        ) b
        CROSS JOIN LATERAL (
          SELECT COUNT(*) AS n
            FROM channel_messages m
           WHERE m."channelId" = ch.id
             AND m.silent = false
             AND m."authorId" <> $1
             -- A salon at 'mentions' counts only the rows that name the member (a
             -- channel_unread_mentions entry) or call everyone (vouched). A row WITHOUT the
             -- 'mentionsTracked' flag predates the table and is counted: unknown is never hidden
             -- (principle 2); only a row that said it names nobody else is left out.
             AND (
               NOT (ch.id = ANY($4::uuid[]))
               OR NOT (m.metadata ? 'mentionsTracked')
               OR m.metadata ->> 'mentionsEveryone' = 'true'
               OR EXISTS (
                 SELECT 1 FROM channel_unread_mentions n
                  WHERE n."messageId" = m.id AND n."userId" = $1
               )
             )
             -- Sargable pre-filter on migration 079's index: without it every row of the salon was
             -- read to be thrown away (300 ms on 1.5M rows, 6 ms with it). A superset of the exact
             -- test below, so it never contradicts it.
             AND m."createdAt" >= (to_timestamp(b.since / 1000.0) AT TIME ZONE 'UTC')
             -- Whole milliseconds on both sides: a mark is a JS instant (truncated), createdAt keeps
             -- microseconds, and comparing them raw counted the very message just read.
             AND floor(extract(epoch from m."createdAt") * 1000) > b.since
        ) u
        WHERE cm."userId" = $1 AND u.n > 0`,
      [userId, countable, UNREAD_TRACKED_SINCE_MS, mentionsOnly]
    );
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.channelId] = Number(r.n);
    // ONE index probe per salon (migration 079's (channelId, createdAt) index, newest first, LIMIT 1):
    // the newest visible row's time, whole milliseconds like the count's own comparison.
    const lastRows: { channelId: string; at: string | number; messageId: string; tipId: string }[] =
      await this.messageRepo.query(
        `SELECT ch.id AS "channelId", floor(extract(epoch from l."createdAt") * 1000)::bigint AS at, l.id AS "messageId",
               -- The newest row of ANY kind: a silent row (an edit, a reaction) is newer than the row it
               -- names, and the server cannot tell an edit from a reaction (opaque frames).
               (SELECT t.id FROM channel_messages t WHERE t."channelId" = ch.id
                 ORDER BY t."createdAt" DESC, t.id DESC LIMIT 1) AS "tipId"
         FROM channel_members cm
         JOIN channels ch ON ch."workspaceId" = cm."workspaceId" AND ch.id = ANY($2::uuid[])
        CROSS JOIN LATERAL (
          SELECT m."createdAt", m.id
            FROM channel_messages m
           WHERE m."channelId" = ch.id AND m.silent = false
           ORDER BY m."createdAt" DESC, m.id DESC
           LIMIT 1
        ) l
        -- The caller's own membership again, as the count does: the property "only a salon of a
        -- community the caller belongs to" must not rest on the id list alone.
        WHERE cm."userId" = $1`,
        [userId, countable]
      );
    const lastAt: Record<string, number> = {};
    const lastId: Record<string, string> = {};
    for (const r of lastRows) {
      const at = Number(r.at);
      if (Number.isFinite(at) && at > 0) {
        lastAt[r.channelId] = at;
        // NAMED ONLY WHEN IT IS ALSO THE NEWEST ROW OF ANY KIND: a silent row after it may be an
        // edit, and the device's stored copy would hold the text from before.
        if (r.messageId && r.messageId === r.tipId) lastId[r.channelId] = r.messageId;
      }
    }
    this.logger.debug(
      `[UNREAD] user=${userId.slice(0, 8)} salons=${countable.length} unread=${Object.keys(counts).length} active=${Object.keys(lastAt).length} muted=${muted.length} mentionsOnly=${mentionsOnly.length}`
    );
    return { asOf, counts, muted, mentionsOnly, lastAt, lastId };
  }

  /**
   * "Marquer tout comme lu" on a community: empties the unread count of every salon of
   * `workspaceId` the caller may read, up to `upTo`, in ONE statement - and tells nobody but the
   * caller's own devices.
   *
   * NOT THE READ MARK. `readMarks` is also the "Lu par" receipt the salon's other members see, and a
   * member who clears a badge from a menu has not read anything; the same reasoning refused seeding
   * marks for {@link listUnreadCounts}. So this raises `clearedMarks` (migration 082), a private
   * floor `listUnreadCounts` adds to what it skips, and `channel.read` is never published.
   *
   * `upTo` is the newest instant the caller's screen had counted (the server clock: a row's
   * `createdAt`, or the `asOf` of the last count it was given). Each salon's mark is BOUNDED by the
   * salon's newest row, so a mark can never cover a message that did not exist yet, and by `upTo`, so
   * a message that landed after the badge the user cleared stays unread. Only ever raised: the merge
   * takes the greater of the stored value and the new one inside the `SET`, against the row as it is
   * when the update applies, so two devices clearing at once cannot lower it.
   *
   * @returns `at` per salon whose mark moved (absent when nothing moved), for the caller's log.
   */
  async clearWorkspaceUnread(
    workspaceId: string,
    userId: string,
    upTo: number
  ): Promise<{ cleared: Record<string, number> }> {
    if (!Number.isSafeInteger(upTo) || upTo <= 0) {
      throw new BadRequestException(channelAreaRefusal('READ_UP_TO_INVALID'));
    }
    const member = await this.memberRepo.findOne({ where: { workspaceId, userId } });
    if (!member)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this community')
      );
    const channels = await this.channelRepo.find({ where: { workspaceId } });
    const readable = channels.filter((c) => this.canAccessChannel(c, member, userId));
    if (readable.length === 0) {
      this.logger.debug(
        `[CHANNEL_CLEAR] nothing to clear workspace=${workspaceId} user=${userId.slice(0, 8)} salons=0`
      );
      return { cleared: {} };
    }

    // `prev` is read in the same statement, before the update, for the answer only: which salons
    // moved decides who is told, never what is stored. The stored value is the GREATEST computed
    // against `cm` - the row being updated - so it cannot fall whatever ran concurrently.
    // TypeORM answers an UPDATE as `[rows, rowCount]`, not as the rows.
    const [rows]: [{ prev: Record<string, number> | null; next: Record<string, number> | null }[]] =
      await this.messageRepo.query(
        `WITH newest AS (
           SELECT c.id::text AS cid,
                  (SELECT floor(extract(epoch from max(m."createdAt")) * 1000)::bigint
                     FROM channel_messages m
                    WHERE m."channelId" = c.id) AS at
             FROM unnest($2::uuid[]) AS c(id)
         ), bound AS (
           -- LEAST ignores a NULL, so an EMPTY salon must be dropped here, not left to LEAST:
           -- otherwise its mark became upTo itself, the client's word, and an upTo in the future hid
           -- every message the salon would receive until then (measured on Postgres, 2026-10-13).
           SELECT cid, LEAST($3::bigint, at) AS at FROM newest WHERE at IS NOT NULL
         ), old AS (
           SELECT "clearedMarks" AS prev FROM channel_members WHERE id = $1
         )
         UPDATE channel_members cm
            SET "clearedMarks" = cm."clearedMarks" || COALESCE((
                  SELECT jsonb_object_agg(
                           b.cid,
                           GREATEST(b.at, COALESCE((cm."clearedMarks" ->> b.cid)::bigint, 0))
                         )
                    FROM bound b
                ), '{}'::jsonb)
           FROM old
          WHERE cm.id = $1
      RETURNING old.prev AS prev, cm."clearedMarks" AS next`,
        [member.id, readable.map((c) => c.id), upTo]
      );
    const prev = rows[0]?.prev ?? {};
    const next = rows[0]?.next ?? {};
    const cleared: Record<string, number> = {};
    for (const c of readable) {
      const at = Number(next[c.id]);
      if (Number.isFinite(at) && at > Number(prev[c.id] ?? 0)) cleared[c.id] = at;
    }
    const moved = Object.keys(cleared);
    this.logger.debug(
      `[CHANNEL_CLEAR] workspace=${workspaceId} user=${userId.slice(0, 8)} upTo=${upTo} salons=${readable.length} moved=${moved.length}`
    );
    if (moved.length === 0) return { cleared };
    await this.sweepReadMentions(userId, moved);

    // THE CALLER'S OWN DEVICES ONLY: the other members learn nothing, which is the point of the
    // separate mark. One event for the whole community; each device re-reads its counts.
    await this.redis.publishChannelEvent(
      'channel.unread.cleared',
      { workspaceId, userId, cleared },
      [userId]
    );
    // The banners those salons left on the caller's phones go with the badge, exactly as opening
    // the salon dismisses them (`markChannelRead`). One silent push per salon that moved, sent by
    // this service rather than asked for by the client salon by salon.
    // `sendInternalPush` never throws: a refusal or a transport failure is its own warning.
    if (this.internalSecret) {
      await Promise.all(
        moved.map((channelId) =>
          this.sendInternalPush(userId, CHANNEL_READ_PUSH_TITLE, {
            type: 'channel_read',
            channelId,
            workspaceId,
            senderId: userId,
          })
        )
      );
    }
    return { cleared };
  }

  /**
   * The title of a salon notification: `<Communaute> - #<salon>`.
   *
   * FOUR SURFACES SPELL THIS FORMAT, one per process that can put the banner on a screen: this one
   * (the APNs alert title, which is what an iPhone shows when the Notification Service Extension
   * cannot run), the Kotlin FCM service, that extension, and the app-alive `canari_push.mm`. No
   * compiler spans them, so `channelPushFields.test.ts` asserts the separator on all four.
   *
   * The community DEGRADES away rather than erroring: an unnamed workspace still yields `#<salon>`,
   * which is exactly what the title was before this field existed.
   */
  private buildChannelPushTitle(workspaceName: string, channelName: string): string {
    return workspaceName ? `${workspaceName} - #${channelName}` : `#${channelName}`;
  }

  /**
   * Posts a single user's push to chat-delivery's internal endpoint (where Firebase Admin lives).
   * Best-effort: a failed push must never surface to the message sender.
   *
   * `inline` is a group chat-delivery inlines whole or not at all, per device.
   */
  private async sendInternalPush(
    userId: string,
    title: string,
    data: Record<string, string>,
    inline?: Record<string, string>
  ): Promise<void> {
    try {
      const res = await fetch(deliveryUrl('internal/push/notify'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Secret': this.internalSecret,
        },
        // body left empty: the device composes the visible text after decrypting the ciphertext.
        body: JSON.stringify({ userId, title, body: '', data, ...(inline ? { inline } : {}) }),
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.warn(`[CHANNEL_PUSH] notify HTTP ${res.status} for user=${userId}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'unknown error';
      this.logger.warn(`[CHANNEL_PUSH] notify failed for user=${userId}: ${msg}`);
    }
  }

  /**
   * Sets the calling member's notification level for one channel. Validates that the user is a
   * workspace member and can access the channel. Storing `all` keeps the map explicit (it is the
   * default when absent, but an explicit entry lets the client show the chosen value).
   *
   * ONE UPDATE OF ONE KEY, NEVER A SAVE OF THE ROW READ. A member write must never insert a row: a
   * save of the entity read above inserts it again when the membership was deleted meanwhile. The
   * key is merged into the stored map by the database, so two devices setting two salons cannot
   * erase each other either. 0 rows updated means the membership is gone, and is refused as such.
   */
  async setNotificationLevel(
    channelId: string,
    userId: string,
    level: ChannelNotificationLevel
  ): Promise<{ channelId: string; level: ChannelNotificationLevel }> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    if (!this.canAccessChannel(channel, member, userId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }

    // Use the DB-canonical `channel.id` (loaded above) rather than the raw request
    // param as the map key, so a remote-controlled value never becomes an object
    // property name (remote property injection, CWE-250/915).
    const result = await this.memberRepo
      .createQueryBuilder()
      .update(ChannelMember)
      .set({
        notifLevels: () =>
          `COALESCE("notifLevels", '{}'::jsonb) || jsonb_build_object(CAST(:channelKey AS text), CAST(:level AS text))`,
      })
      .where('id = :memberId', { memberId: member.id })
      .setParameters({ channelKey: channel.id, level })
      .execute();
    if (result.affected !== 1) {
      this.logger.warn(
        `[CHANNEL_PUSH] level NOT set, membership gone since its read channel=${channelId} user=${userId.slice(0, 8)} affected=${result.affected ?? 'unknown'}`
      );
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    }
    this.logger.log(`[CHANNEL_PUSH] level set channel=${channelId} user=${userId} level=${level}`);
    return { channelId, level };
  }

  /** Returns the calling member's notification level for one channel (`all` when never set). */
  async getNotificationLevel(
    channelId: string,
    userId: string
  ): Promise<{ channelId: string; level: ChannelNotificationLevel }> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    const level: ChannelNotificationLevel = member.notifLevels?.[channel.id] ?? 'all';
    return { channelId, level };
  }

  /**
   * Broadcasts an ephemeral typing signal to the channel's workspace members.
   * Not persisted and best-effort: a failure to publish is non-critical.
   */
  async publishTyping(channelId: string, userId: string, isTyping: boolean): Promise<void> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member || !this.canAccessChannel(channel, member, userId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }

    // THE SENDER IS NOT TOLD ABOUT THEIR OWN TYPING: the client dropped that frame on arrival (115
    // frames back for 112 POSTs in one web console, 2026-10-18), so it was transport and a console
    // line for nothing. The audience is a list of USER ids, so this also spares the sender's other
    // devices - which have no use for it either, a typing indicator names someone ELSE.
    const audience = (await this.channelAudience(channel)).filter((id) => id !== userId);
    await this.redis.publishChannelEvent(
      'channel.typing',
      { channelId, userId, state: isTyping ? 'start' : 'stop' },
      audience
    );
  }

  /** Pins/unpins a channel message and broadcasts a `channel.pin` event to workspace members. */
  async setMessagePinned(
    channelId: string,
    messageId: string,
    userId: string,
    pinned: boolean
  ): Promise<void> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member || !this.canAccessChannel(channel, member, userId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }

    const msg = await this.messageRepo.findOne({ where: { id: messageId, channelId } });
    if (!msg)
      throw new NotFoundException(communityRefusal(CHANNEL_MESSAGE_NOT_FOUND, 'Message not found'));

    // A pin shows on every member's screen, so pinning is moderation for EVERY message, the
    // author's own included (user, 2026-10-05) - otherwise any member could fill the salon's pin
    // list. Unpinning is the same act and the same rule.
    if (!(await this.memberCanModerateMessages(member))) {
      this.logger.warn(
        `[PIN] refused channel=${channelId} message=${messageId} user=${userId.slice(0, 8)} pinned=${pinned} own=${msg.authorId === userId}: no moderation grant`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: PIN_REQUIRES_MODERATION,
        message: 'Missing channel.moderate permission to pin a message',
      });
    }
    this.logger.log(
      `[PIN] channel=${channelId} message=${messageId} user=${userId.slice(0, 8)} pinned=${pinned}`
    );

    if (msg.pinned !== pinned) {
      msg.pinned = pinned;
      await this.messageRepo.save(msg);
    }

    const audience = await this.channelAudience(channel);
    await this.redis.publishChannelEvent('channel.pin', { channelId, messageId, pinned }, audience);
  }

  /**
   * Records a vote on a channel poll. Clears the caller's previous selection then
   * stores the new one in `metadata.poll.votesByUser` (empty array = retract vote).
   * A pessimistic write lock serialises concurrent voters on the same row.
   * Rejects votes on a closed poll or on options outside the poll.
   */
  async votePoll(
    channelId: string,
    messageId: string,
    userId: string,
    optionIds: string[]
  ): Promise<ServedChannelPollMeta> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member || !this.canAccessChannel(channel, member, userId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }

    const selected = Array.isArray(optionIds) ? [...new Set(optionIds)] : [];

    let poll!: ChannelPollMeta;
    await this.messageRepo.manager.transaction(async (manager) => {
      const msg = await manager
        .createQueryBuilder(ChannelMessage, 'm')
        .where('m.id = :messageId AND m.channelId = :channelId', { messageId, channelId })
        .setLock('pessimistic_write')
        .getOne();
      if (!msg)
        throw new NotFoundException(
          communityRefusal(CHANNEL_MESSAGE_NOT_FOUND, 'Message not found')
        );

      const meta = (msg.metadata as { poll?: ChannelPollMeta } | null)?.poll;
      if (!meta) throw new BadRequestException(channelAreaRefusal('MESSAGE_NOT_A_POLL'));

      if (this.pollIsOver(meta)) {
        throw new ForbiddenException(channelAreaRefusal('POLL_VOTE_ON_CLOSED'));
      }
      const unknown = selected.filter((id) => !meta.optionIds.includes(id));
      if (unknown.length > 0) {
        throw new BadRequestException(channelAreaRefusal('POLL_VOTE_OPTION_UNKNOWN'));
      }
      if (!meta.multipleChoice && selected.length > 1) {
        throw new BadRequestException(channelAreaRefusal('POLL_SINGLE_CHOICE'));
      }

      // Null-prototype map prevents prototype pollution via a crafted userId key.
      if (!meta.votesByUser || Object.getPrototypeOf(meta.votesByUser) !== null) {
        meta.votesByUser = Object.assign(Object.create(null), meta.votesByUser);
      }
      // Security: mitigates CodeQL alerts #2477/#2476 - reject dangerous property keys
      if (isUnsafeObjectKey(userId)) {
        throw new BadRequestException(channelAreaRefusal('USER_IDENTIFIER_INVALID'));
      }
      if (selected.length === 0) {
        delete meta.votesByUser[userId];
      } else {
        meta.votesByUser[userId] = selected;
      }

      msg.metadata = { ...msg.metadata, poll: meta };
      await manager.save(msg);
      poll = meta;
    });

    this.logger.log(
      `[POLL] vote channel=${channelId} message=${messageId} user=${userId.slice(0, 8)} options=${selected.length}`
    );

    // Broadcast the updated tally so every member's card refreshes live. The same value the caller
    // gets back, so no member can be told a different poll from the voter.
    const served = this.servedPoll(poll)!;
    const audience = await this.channelAudience(channel);
    await this.redis.publishChannelEvent(
      'channel.poll.vote',
      { channelId, messageId, poll: served },
      audience
    );

    return served;
  }

  /**
   * Closes a poll immediately by forcing its deadline to now, then unpins it.
   * The poll author can always close their own poll; any other member needs a
   * moderation/management permission. Rejects a non-poll message or an already-closed poll.
   */
  async closePoll(
    channelId: string,
    messageId: string,
    userId: string
  ): Promise<ServedChannelPollMeta> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member || !this.canAccessChannel(channel, member, userId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }

    let poll!: ChannelPollMeta;
    await this.messageRepo.manager.transaction(async (manager) => {
      const msg = await manager
        .createQueryBuilder(ChannelMessage, 'm')
        .where('m.id = :messageId AND m.channelId = :channelId', { messageId, channelId })
        .setLock('pessimistic_write')
        .getOne();
      if (!msg)
        throw new NotFoundException(
          communityRefusal(CHANNEL_MESSAGE_NOT_FOUND, 'Message not found')
        );

      const meta = (msg.metadata as { poll?: ChannelPollMeta } | null)?.poll;
      if (!meta) throw new BadRequestException(channelAreaRefusal('MESSAGE_NOT_A_POLL'));

      // Non-authors must hold a moderation permission to close someone else's poll.
      if (msg.authorId !== userId && !(await this.memberCanModerateMessages(member))) {
        throw new ForbiddenException(channelAreaRefusal('POLL_CLOSE_FORBIDDEN'));
      }

      if (this.pollIsOver(meta)) {
        throw new BadRequestException(channelAreaRefusal('POLL_ALREADY_CLOSED'));
      }

      meta.endsAt = new Date().toISOString();
      msg.metadata = { ...msg.metadata, poll: meta };
      msg.pinned = false;
      await manager.save(msg);
      poll = meta;
    });

    this.logger.log(
      `[POLL] closed channel=${channelId} message=${messageId} by=${userId.slice(0, 8)}`
    );

    // Refresh every member's card (now shows as closed) and clear the pinned banner. `closed` is
    // what makes this frame READABLE as a closure: the deadline alone left the peer comparing a
    // server instant to its own clock, and losing.
    const served = this.servedPoll(poll)!;
    const audience = await this.channelAudience(channel);
    await this.redis.publishChannelEvent(
      'channel.poll.vote',
      { channelId, messageId, poll: served },
      audience
    );
    await this.redis.publishChannelEvent(
      'channel.pin',
      { channelId, messageId, pinned: false },
      audience
    );

    return served;
  }

  /**
   * Deletes a message from a channel. The author may always delete their own; deleting someone
   * else's requires `channel.moderate` (or the permissions that subsume it) - this is the
   * "delete other members' messages" half of the moderation permission.
   *
   * The row is dropped outright rather than tombstoned: the content is a ciphertext the server
   * cannot read, so there is nothing to preserve for a "deleted message" placeholder, and DM
   * deletion behaves the same way.
   */
  async deleteChannelMessage(channelId: string, messageId: string, userId: string) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member || !this.canAccessChannel(channel, member, userId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }

    const msg = await this.messageRepo.findOne({ where: { id: messageId, channelId } });
    if (!msg)
      throw new NotFoundException(communityRefusal(CHANNEL_MESSAGE_NOT_FOUND, 'Message not found'));

    const moderation = msg.authorId !== userId;
    if (moderation && !(await this.memberCanModerateMessages(member))) {
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_MESSAGES,
          'Missing channel.moderate permission to delete this message'
        )
      );
    }
    // A MODERATOR'S delete of a message that declares a reel file also purges that file (reels-in-chat
    // 15.4), which one take may share with other conversations and the feed. Taken from the row read
    // above, BEFORE it goes: the declaration lives only in it. The author's own delete purges nothing
    // here - the sender releases their hold themselves (`DELETE /media/chat-reel/:id`, 15.7).
    const declaredReel = moderation ? (msg.reelMediaId ?? null) : null;

    // ITS CLIENT ID OUTLIVES IT (migration 090): the tombstone and the delete commit together, under
    // the client id's lock (`clientIdLockSql`) that a send takes around its tombstone check and its
    // insert - so no instant exists where a repeat of this message finds neither the row nor its
    // tombstone and posts it again. A row with no client id (older than 090, a system notice) has
    // nothing a repeat could name: it takes no lock and writes no tombstone.
    //
    // THE ROW IS LOCKED FIRST, and that is what keeps a tombstone from outliving an account erasure.
    // The erasure deletes the author's messages, then its tombstones, in one transaction that takes
    // no client-id lock. Without the row lock, a delete arriving while that transaction is open read
    // the still-committed row, wrote its tombstone (invisible to the erasure's statement), then
    // waited on the erasure's row lock and committed AFTER it - an erased account's id left behind.
    // `FOR UPDATE` waits for the erasure instead and then finds no row, so the INSERT ... SELECT
    // below writes nothing; and when the delete locks first, the erasure's DELETE waits for it and
    // its tombstone statement, a later snapshot, sees and removes the committed tombstone.
    // LOCK ORDER: the message row, then the client id's advisory lock. A send takes the advisory
    // lock alone and inserts a NEW row (a duplicate is refused at once, never waited on: the unique
    // check does not wait on a row lock), and the erasure takes row locks alone - no cycle.
    const removed = await this.messageRepo.manager.transaction(async (tx) => {
      const locked: unknown[] = await tx.query(
        `SELECT 1 FROM channel_messages WHERE id = $1 AND "channelId" = $2 FOR UPDATE`,
        [messageId, channelId]
      );
      if (locked.length === 0) return false;
      await tx.query(
        `SELECT ${clientIdLockSql('"authorId"', '"channelId"', '"clientMessageId"')}
           FROM channel_messages
          WHERE id = $1 AND "channelId" = $2 AND "clientMessageId" IS NOT NULL`,
        [messageId, channelId]
      );
      await tx.query(
        `INSERT INTO channel_message_client_tombstones ("authorId", "channelId", "clientMessageId")
         SELECT "authorId", "channelId", "clientMessageId" FROM channel_messages
          WHERE id = $1 AND "channelId" = $2 AND "clientMessageId" IS NOT NULL
         ON CONFLICT DO NOTHING`,
        [messageId, channelId]
      );
      await tx.getRepository(ChannelMessage).delete({ id: messageId, channelId });
      // A MODERATOR'S removal of someone else's message is an act the community's moderators read
      // (owner, 2026-12-06), written in the delete's own transaction: no row for a delete that rolls
      // back, none for the author's own. Ids only - the message is a ciphertext and is gone.
      if (moderation) {
        await journalModerationAct(tx, {
          act: 'community_message_removed',
          capacity: 'community',
          communityId: channel.workspaceId,
          actorId: userId,
          target: { kind: 'community_msg', id: messageId, channelId },
        });
      }
      return true;
    });
    if (!removed) {
      // Read above, gone once its lock was granted: an account erasure or another delete removed it
      // meanwhile. Nothing was written; the frame below still tells the salon it is gone.
      this.logger.log(
        `[CHANNEL] message ${messageId} channel=${channelId} was removed concurrently - no tombstone written`
      );
    }

    const audience = await this.channelAudience(channel);
    await this.redis.publishChannelEvent(
      'channel.message.deleted',
      { channelId, messageId, deletedBy: userId },
      audience
    );

    this.logger.log(
      `[CHANNEL] message deleted channel=${channelId} message=${messageId} by=${userId.slice(0, 8)}${
        msg.authorId === userId ? '' : ' (moderation)'
      }`
    );
    // THE FILE'S PURGE NEVER HOLDS THE ANSWER: the message is gone and the salon told, whatever the
    // media service says or how long it takes. It runs as a tracked background job, so a SIGTERM
    // (`settleFanouts`) still waits for it; `purgeModeratedReel` logs every outcome itself.
    if (removed && declaredReel) {
      void this.trackFanout(`reel-purge:${messageId}`, () =>
        this.purgeModeratedReel(channelId, messageId, declaredReel, msg.authorId)
      );
    }
    return { success: true, channelId, messageId };
  }

  /**
   * Purges the reel file a moderated message declared (reels-in-chat 15.4). The caller has proven
   * the two facts this service owns - the moderator holds `channel.moderate` in THIS salon's
   * community and may read the salon, and the row (looked up by id AND salon) declares `mediaId`.
   * The media service proves the other two: the file's uploader is `authorId` - the row's author,
   * authenticated at its send, never anything the moderator supplies - and a conversation holds it.
   *
   * After the delete has committed and never gating it: the message is gone either way. A refusal
   * (a declaration of a file the author did not upload, or one no conversation holds) is logged and
   * left - the file was never this salon's to erase. A failure or an unreachable media service is
   * logged at ERROR: the file then lasts until its chat hold lapses, and the row that named it is gone.
   */
  private async purgeModeratedReel(
    channelId: string,
    messageId: string,
    mediaId: string,
    authorId: string
  ): Promise<void> {
    if (!this.chatReelMedia) {
      this.logger.error(
        `[CHANNEL_REEL_PURGE] no chat-reel purge client wired - reel ${mediaId.slice(0, 8)} of message ${messageId} NOT purged`
      );
      return;
    }
    try {
      const results = await this.chatReelMedia.purge([{ mediaId, ownerId: authorId }]);
      const outcome = results[mediaId] ?? 'failed';
      const line =
        `[CHANNEL_REEL_PURGE] channel=${channelId} message=${messageId} reel=${mediaId.slice(0, 8)} ` +
        `author=${authorId.slice(0, 8)}: ${outcome}`;
      if (outcome === 'deleted' || outcome === 'absent') this.logger.log(line);
      else if (outcome === 'refused')
        this.logger.warn(`${line} - not the author's held reel, left alone`);
      else this.logger.error(`${line} - the file lasts until its chat hold lapses`);
    } catch (err) {
      this.logger.error(
        `[CHANNEL_REEL_PURGE] channel=${channelId} message=${messageId} reel=${mediaId.slice(0, 8)}: ` +
          `the media service was unreachable (${err instanceof Error ? err.message : String(err)}) - ` +
          `the file lasts until its chat hold lapses`
      );
    }
  }

  /** Returns the IDs of the pinned messages in a channel. Access-controlled by canAccessChannel. */
  async listPinnedMessageIds(channelId: string, userId: string): Promise<string[]> {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member || !this.canAccessChannel(channel, member, userId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }

    const rows = await this.messageRepo.find({
      where: { channelId, pinned: true },
      select: { id: true },
      order: { createdAt: 'DESC' },
    });
    return rows.map((r) => r.id);
  }

  /**
   * Returns up to 200 messages from a channel in reverse chronological order (newest first).
   * Access-controlled by canAccessChannel. When `before` (ISO timestamp) is provided, only
   * messages strictly older than it are returned (keyset pagination): callers page back through
   * history by passing the oldest `createdAt` of the previous page, until an empty page is
   * returned. Used for older-message loading and full-text search over the whole channel.
   */
  async listMessages(channelId: string, userId: string, limit = 50, before?: string) {
    const channel = await this.channelRepo.findOne({ where: { id: channelId } });
    if (!channel)
      throw new NotFoundException(communityRefusal(CHANNEL_NOT_FOUND, 'Channel not found'));

    const member = await this.memberRepo.findOne({
      where: { workspaceId: channel.workspaceId, userId },
    });
    if (!member || !this.canAccessChannel(channel, member, userId)) {
      throw new ForbiddenException(
        communityRefusal(CHANNEL_ACCESS_DENIED, 'Not allowed to access this channel')
      );
    }

    const safeLimit = Math.min(Math.max(1, limit), 200);
    const beforeDate = before ? new Date(before) : null;
    const hasValidCursor = beforeDate !== null && !Number.isNaN(beforeDate.getTime());

    // THE PAGE IS FILLED WITH BODIES, AND THE SILENT ROWS INSIDE IT COME ALONG.
    //
    // A reaction is a row now, so a plain `take: limit` would let a burst of them push real
    // messages out of the page - a channel that quietly shows less history the more people react
    // to it, with nothing anywhere saying so. So the limit counts non-silent rows, and every
    // silent row newer than the oldest of them is added: bounded by the same window, and complete
    // for every message the page actually shows.
    const bodies = await this.messageRepo.find({
      where: {
        channelId,
        silent: false,
        ...(hasValidCursor ? { createdAt: LessThan(beforeDate) } : {}),
      },
      order: { createdAt: 'DESC' },
      take: safeLimit,
    });
    const oldestInPage = bodies[bodies.length - 1]?.createdAt ?? null;
    // A SHORT PAGE IS THE END OF THE HISTORY: fewer bodies than asked means no older body exists, so
    // no later page will ever be asked for what lies below the oldest one. A membership notice
    // written before a salon's first body (the join that precedes the first word) would otherwise
    // be in no page at all - so the lower bound goes and only the cursor bounds the silent rows.
    const historyExhausted = bodies.length > 0 && bodies.length < safeLimit;
    if (historyExhausted) {
      this.logger.debug(
        `[HISTORY] channel=${channelId} short page (${bodies.length}/${safeLimit}): silent rows below the oldest body included`
      );
    }
    // NO BODY AT ALL: A salon whose only rows are membership notices (sent silent since 2026-10-18,
    // so they ring and count nothing) would otherwise show an empty history. Bounded by the page
    // limit, and by the cursor like everything else.
    const silentRows =
      bodies.length === 0
        ? await this.messageRepo.find({
            where: {
              channelId,
              silent: true,
              ...(hasValidCursor ? { createdAt: LessThan(beforeDate) } : {}),
            },
            order: { createdAt: 'DESC' },
            take: safeLimit,
          })
        : await this.messageRepo.find({
            where: {
              channelId,
              silent: true,
              ...(historyExhausted
                ? hasValidCursor
                  ? { createdAt: LessThan(beforeDate) }
                  : {}
                : {
                    createdAt: hasValidCursor
                      ? And(MoreThanOrEqual(oldestInPage), LessThan(beforeDate))
                      : MoreThanOrEqual(oldestInPage),
                  }),
            },
            order: { createdAt: 'DESC' },
          });
    const msgs = [...bodies, ...silentRows].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
    );

    // Lazily auto-unpin polls past their deadline so closed polls stop cluttering
    // the pin list (no scheduler: this runs opportunistically on channel open).
    const expiredPollIds = msgs
      .filter((m) => {
        const poll = (m.metadata as { poll?: ChannelPollMeta } | null)?.poll;
        return m.pinned && !!poll && this.pollIsOver(poll);
      })
      .map((m) => m.id);
    if (expiredPollIds.length > 0) {
      await this.messageRepo.update({ id: In(expiredPollIds) }, { pinned: false });
      for (const m of msgs) if (expiredPollIds.includes(m.id)) m.pinned = false;
      this.logger.log(
        `[POLL] auto-unpinned ${expiredPollIds.length} closed poll(s) in channel=${channelId}`
      );
    }

    return msgs.map((m) => ({
      id: m.id,
      channelId: m.channelId,
      senderId: m.authorId,
      ciphertext: m.content,
      nonce: m.nonce ?? null,
      senderSessionId: m.senderSessionId ?? null,
      messageIndex: m.messageIndex ?? null,
      signature: m.signature ?? null,
      replyTo: m.replyTo ?? null,
      createdAt: m.createdAt,
      pinned: m.pinned,
      // Poll state (label-free) so the client can render results on load.
      poll: this.servedPoll((m.metadata as { poll?: ChannelPollMeta } | null)?.poll),
      silent: m.silent,
      // The server's word that this row's `@tous` came from a moderator: the client draws it as a
      // call only then (`everyoneMentionOf`), and plain text otherwise.
      mentionsEveryone: rowMentionsEveryone(m),
    }));
  }

  // ================= ROLE BASE PERMISSIONS =================

  /** Fetches a role's base permissions at the workspace level. */
  async getRoleBasePermissions(roleId: string, actorUserId: string) {
    const role = await this.roleRepo.findOne({ where: { id: roleId } });
    if (!role) throw new NotFoundException(communityRefusal(ROLE_NOT_FOUND, 'Role not found'));

    // Verify the actor has MANAGE_ROLES or MANAGE_WORKSPACE
    const actorMember = await this.memberRepo.findOne({
      where: { workspaceId: role.workspaceId, userId: actorUserId },
    });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    let hasPerm = false;
    if (actorMember.roleIds?.length > 0) {
      const actorRoles = await this.roleRepo.find({ where: { id: In(actorMember.roleIds) } });
      hasPerm = actorRoles.some((r) => roleGrantsRoleManagement(r.permissions));
    }
    if (!hasPerm)
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_ROLES,
          'Missing MANAGE_ROLES permission'
        )
      );

    return {
      roleId: role.id,
      roleName: role.name,
      permissions: role.permissions,
    };
  }

  /**
   * The actor's right to manage this workspace's roles - refused here, never returned - and, when
   * they have it, the permissions they hold (the union over their roles), which is what bounds
   * every role change they make (`actorMayGrantRole`).
   *
   * THE ONE GATE of every role-management write - creating a role, assigning one, editing what one
   * grants - so they can never disagree about who may do it, which is the drift
   * `writePolicyAllows` was extracted to end one feature over.
   *
   * GIVEN `m`, a transaction holding the community removal lock, the answer is asked there: the
   * actor's row through `m` and their role rows share-locked, so the right still holds when the
   * write commits. Without `m` it is the early answer, asked again under the lock by every write.
   */
  private async assertActorManagesRoles(
    workspaceId: string,
    actorUserId: string,
    m?: EntityManager
  ): Promise<string[]> {
    const actorMember = await (m ? m.getRepository(ChannelMember) : this.memberRepo).findOne({
      where: { workspaceId, userId: actorUserId },
    });
    if (!actorMember)
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );

    const permissions = await this.permissionsOfMember(actorMember, m);
    if (!roleGrantsRoleManagement(permissions)) {
      throw new ForbiddenException(
        permissionMissingRefusal(
          CHANNEL_PERMISSIONS.MANAGE_ROLES,
          'Missing MANAGE_ROLES permission'
        )
      );
    }
    return permissions;
  }

  /**
   * Refuses a role change that would grant, or touch, more than the actor holds. Logged at warn
   * with what was attempted, and typed, so a client maps it from the code and never the prose.
   */
  private refuseRoleChangeBeyondActor(
    what: string,
    workspaceId: string,
    actorUserId: string
  ): never {
    this.logger.warn(
      `[ROLE] refused ${what} - beyond the actor's own permissions workspace=${workspaceId} by=${actorUserId.slice(0, 8)}`
    );
    throw new ForbiddenException({
      statusCode: 403,
      code: ROLE_CHANGE_EXCEEDS_ACTOR,
      message: 'This role change goes beyond your own permissions.',
    });
  }

  /**
   * Tells the community what a role now grants, so no open grid keeps showing what it used to.
   *
   * A ROLE'S PERMISSIONS ARE NOT PRIVATE WITHIN THE COMMUNITY - the workspace listing already hands
   * every member the full `roles` array - so the audience is the membership rather than the
   * administrators, and this discloses nothing a member could not already read.
   */
  private async announceRolePermissions(role: ChannelRole): Promise<void> {
    const members = await this.announceRoleToCommunity(role);
    await this.announceStandingToHolders(role, members);
  }

  /**
   * The ONE `workspace.role.permissions` publish, to the whole membership. It carries what the
   * role grants and, ONLY when `withLabel`, the community's own name for it (`label`, null for
   * none). A publish names what ITS write changed and nothing else: a permission toggle omits
   * `label` (absent = unchanged on every client), so a toggle whose publish lands after a
   * concurrent rename cannot put the old name back. Returns the members it was sent to. A rename
   * changes no one's standing, so it sends this and nothing more.
   */
  private async announceRoleToCommunity(
    role: ChannelRole,
    withLabel = false
  ): Promise<ChannelMember[]> {
    const members = await this.memberRepo.find({ where: { workspaceId: role.workspaceId } });
    await this.redis.publishChannelEvent(
      'workspace.role.permissions',
      {
        workspaceId: role.workspaceId,
        roleId: role.id,
        permissions: role.permissions,
        ...(withLabel ? { label: role.displayLabel ?? null } : {}),
      },
      members.map((m) => m.userId)
    );
    return members;
  }

  /**
   * Tells each HOLDER of an edited role what they may now do - the same `workspace.role.changed`
   * an assignment sends, because from where they stand it is the same event.
   *
   * `workspace.role.permissions` redraws the grid and nothing else: the client caches its OWN
   * standing as decisions (`viewerCanManage`, `viewerCanManageChannels`, `viewerCanModerate`), never
   * re-derived from the grid. So granting `channel.manage` to Moderateur left every moderator without
   * the salon controls, and revoking it left them offered controls that now fail, until their next
   * full load.
   *
   * The audience is SPLIT BY THE ANSWER, one publish per distinct verdict (eight at most), because one
   * payload cannot carry a per-viewer answer and a publish per holder would be one per member for
   * Membre. A holder's other roles count, so the verdict is over everything they hold. Best-effort
   * and logged, like the assignment's: the permissions are already written.
   */
  private async announceStandingToHolders(
    role: ChannelRole,
    members: ChannelMember[]
  ): Promise<void> {
    const holders = members.filter((m) => m.roleIds?.includes(role.id));
    if (holders.length === 0) return;
    try {
      const roles = await this.roleRepo.find({ where: { workspaceId: role.workspaceId } });
      const byId = new Map(roles.map((r) => [r.id, r]));
      byId.set(role.id, role);
      const byVerdict = new Map<
        string,
        { canManage: boolean; canManageChannels: boolean; canModerate: boolean; to: string[] }
      >();
      for (const holder of holders) {
        const held = (holder.roleIds ?? []).flatMap((id) => byId.get(id)?.permissions ?? []);
        const canManage = held.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE);
        const canManageChannels = roleGrantsChannelManagement(held);
        const canModerate = roleGrantsModeration(held);
        const key = `${canManage}:${canManageChannels}:${canModerate}`;
        const group = byVerdict.get(key) ?? { canManage, canManageChannels, canModerate, to: [] };
        group.to.push(holder.userId);
        byVerdict.set(key, group);
      }
      for (const { canManage, canManageChannels, canModerate, to } of byVerdict.values()) {
        await this.redis.publishChannelEvent(
          'workspace.role.changed',
          {
            workspaceId: role.workspaceId,
            roleName: role.name,
            permissions: role.permissions,
            canManage,
            canManageChannels,
            canModerate,
            canWriteByPolicy: writeVerdicts({ canManage, canModerate }),
          },
          to
        );
      }
      this.logger.log(
        `[ROLE] standing announced role=${role.id} holders=${holders.length} verdicts=${byVerdict.size}`
      );
    } catch (e) {
      this.logger.warn(
        `[ROLE] permissions saved but holders not told role=${role.id} holders=${holders.length}: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  /**
   * Gives a role the community's own display name, or resets it (`rawLabel` null / blank).
   *
   * LABEL ONLY (owner, 2026-11-08): `name` - the role's identity, which every permission decision
   * and every role lookup reads - is untouched, so no spelling of a label can change what anyone may
   * do. Only an administrator (`workspace.manage`) renames, decided under the community removal lock
   * so a demotion committing meanwhile is honoured; a refusal is a typed 403
   * `ROLE_RENAME_REQUIRES_ADMIN`. The new name is announced to the whole community.
   */
  async setRoleDisplayLabel(roleId: string, actorUserId: string, rawLabel: unknown) {
    const label = validateRoleLabel(rawLabel);
    const role = await this.roleRepo.findOne({ where: { id: roleId } });
    if (!role) throw new NotFoundException(communityRefusal(ROLE_NOT_FOUND, 'Role not found'));
    const workspaceId = role.workspaceId;

    const saved = await this.withCommunityRemovalLock(workspaceId, async (em) => {
      const actor = await em
        .getRepository(ChannelMember)
        .findOne({ where: { workspaceId, userId: actorUserId } });
      const held = actor ? await this.permissionsOfMember(actor, em) : [];
      if (!held.includes(CHANNEL_PERMISSIONS.MANAGE_WORKSPACE)) {
        this.logger.warn(
          `[ROLE] REFUSED rename role=${roleId} - not an administrator workspace=${workspaceId} by=${actorUserId.slice(0, 8)}`
        );
        throw new ForbiddenException({
          statusCode: 403,
          code: ROLE_RENAME_REQUIRES_ADMIN,
          message: 'Only an administrator may rename a role.',
        });
      }
      const roles = em.getRepository(ChannelRole);
      const locked = await roles.findOne({
        where: { id: roleId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new NotFoundException(communityRefusal(ROLE_NOT_FOUND, 'Role not found'));
      locked.displayLabel = label;
      const savedRole = await roles.save(locked);
      // The roles' plaintext revision moves in the same transaction as the label (sealed-names E1b),
      // and is read back, with every custom label, in that SAME transaction: the answer is exactly
      // what this write produced, so a sealed twin cannot carry a label map a later write changed.
      await em.getRepository(Workspace).increment({ id: workspaceId }, 'plainRevRoles', 1);
      const ws = await em.getRepository(Workspace).findOne({ where: { id: workspaceId } });
      const all = await roles.find({ where: { workspaceId } });
      const labels: Record<string, string> = {};
      for (const r of all) {
        if (typeof r.displayLabel === 'string' && r.displayLabel.length > 0) {
          labels[r.id] = r.displayLabel;
        }
      }
      return { role: savedRole, plainRevRoles: Number(ws?.plainRevRoles ?? 0), labels };
    });

    this.logger.log(
      `[ROLE] renamed role=${roleId} workspace=${workspaceId} label=${label === null ? 'default' : `${Array.from(label).length} chars`} by=${actorUserId.slice(0, 8)}`
    );
    try {
      await this.announceRoleToCommunity(saved.role, true);
    } catch (e) {
      this.logger.warn(
        `[ROLE] renamed but the community was not told role=${roleId}: ${e instanceof Error ? e.message : String(e)}`
      );
    }
    return {
      roleId: saved.role.id,
      roleName: saved.role.name,
      label: saved.role.displayLabel ?? null,
      plainRevRoles: saved.plainRevRoles,
      labels: saved.labels,
    };
  }

  /**
   * Grants or revokes ONE permission on a role, applied to the row as it stands.
   *
   * WHY IT IS A DELTA AND NOT A WHOLE LIST (the whole-list PUT is gone since `minClientVersion`
   * 1.2.7). Clicking a cell in the permission grid IS a delta -
   * "grant this one key" - and it was being sent as the role's entire list, computed from whatever
   * the browser happened to be holding. Two administrators toggling two DIFFERENT permissions of one
   * role at the same moment therefore did not race: the second write carried a list built before the
   * first one landed and simply erased it. COMM-20 measured it on production on 2026-08-20 - the
   * second administrator's grid went on showing a permission the server had dropped AND one it had
   * never stored, indefinitely, with nothing to say so.
   *
   * **TWO EDITS THAT COMMUTE MUST BE SENT AS THE OPERATIONS THEY ARE.** Expressed as a delta there
   * is nothing to merge and nothing to lose: each write reads the current row and changes one key.
   * A whole-list write with optimistic concurrency would have been the other answer, and a worse
   * one - it turns two compatible edits into a conflict somebody has to resolve by hand.
   *
   * **AND THE DELTA IS APPLIED UNDER A ROW LOCK, because a delta computed in application memory is
   * the same lost update one layer down.** COMM-20 measured that too, on 2026-08-20, against the
   * first fix: the wire carried one key, both requests still read the same row before either wrote,
   * and the second still erased the first. See the transaction below.
   */
  async setRoleBasePermission(roleId: string, actorUserId: string, key: string, granted: boolean) {
    const role = await this.roleRepo.findOne({ where: { id: roleId } });
    if (!role) throw new NotFoundException(communityRefusal(ROLE_NOT_FOUND, 'Role not found'));
    // The early answer, before the lock; asked again under it below.
    await this.assertActorManagesRoles(role.workspaceId, actorUserId);

    const validPermissions = Object.values(CHANNEL_PERMISSIONS) as string[];
    if (!validPermissions.includes(key)) {
      throw new BadRequestException(
        channelAreaRefusal('PERMISSION_KEY_INVALID', `Invalid permission: ${key}`)
      );
    }

    // THE DELTA IS APPLIED WHERE THE ROW LIVES, NOT WHERE THIS PROCESS HAPPENS TO HOLD A COPY.
    //
    // Sending one key instead of the whole list moved the lost update off the wire; it did not
    // remove it. Read-modify-write in application memory is the same defect one layer down: two
    // requests arriving together each read `["channel.moderate", ...]`, each compute their own next
    // list from it, and each write the whole row - so the second erases the first exactly as the
    // browser used to. MEASURED ON PRODUCTION 2026-08-20, by COMM-20, against the fix for COMM-20.
    //
    // The lock is what serialises them, and it is taken by the DATABASE on the row itself: nothing
    // here waits, retries or compares versions, and two nodes behind the load balancer are as safe
    // as two requests on one. The critical section holds the role row's SELECT and UPDATE and the
    // actor's re-read; the announcement below is deliberately outside it.
    //
    // EVERY EDIT RUNS UNDER THE COMMUNITY REMOVAL LOCK, taken BEFORE the role row: a revoke of
    // `workspace.manage` is an exit from the admin set for every holder of the role at once, and any
    // edit is bounded by what the actor holds, which a role change or a departure of the actor -
    // both under the same lock - can take away after the early read above. So the actor's right
    // and permissions are read again under the lock, and a revoke that would leave a community with
    // members and no admin is refused there.
    const leavesAdminSet = !granted && key === CHANNEL_PERMISSIONS.MANAGE_WORKSPACE;
    const saved = await this.withCommunityRemovalLock(role.workspaceId, async (em) => {
      const roles = em.getRepository(ChannelRole);
      const locked = await roles.findOne({
        where: { id: roleId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new NotFoundException(communityRefusal(ROLE_NOT_FOUND, 'Role not found'));
      const actorNow = await this.assertActorManagesRoles(role.workspaceId, actorUserId, em);

      // BOUNDED BY THE ACTOR, read on the LOCKED row so a concurrent grant cannot slip a role past
      // the check: the role must grant nothing the actor lacks (their own role included), and a
      // granted key must be one the actor holds.
      const current = locked.permissions ?? [];
      if (
        !actorMayGrantRole(actorNow, current) ||
        (granted && !actorMayGrantRole(actorNow, [key]))
      ) {
        this.refuseRoleChangeBeyondActor(
          `${granted ? 'grant' : 'revoke'} ${key} on role=${roleId}`,
          role.workspaceId,
          actorUserId
        );
      }
      const next = granted ? [...new Set([...current, key])] : current.filter((p) => p !== key);
      if (leavesAdminSet && current.includes(key)) {
        const { adminIds, memberIds } = await this.readGovernance(em, role.workspaceId, {
          roleId,
          permissions: next,
        });
        if (adminIds.length === 0 && memberIds.length > 0) {
          this.logger.warn(
            `[ROLE] REFUSED revoke of ${key} on role=${roleId} - the community would have no admin ` +
              `workspace=${role.workspaceId} members=${memberIds.length} by=${actorUserId.slice(0, 8)}`
          );
          throw new ConflictException({
            statusCode: 409,
            code: 'WORKSPACE_WOULD_HAVE_NO_ADMIN',
            message: 'The community would be left with no administrator.',
          });
        }
      }
      locked.permissions = next;
      return roles.save(locked);
    });

    this.logger.log(
      `[ROLE] ${granted ? 'granted' : 'revoked'} ${key} role=${roleId} ` +
        `by=${actorUserId.slice(0, 8)} perms=${saved.permissions.length}`
    );
    await this.announceRolePermissions(saved);

    return { roleId: saved.id, roleName: saved.name, permissions: saved.permissions };
  }
}

/**
 * What a community's deletion requires, asked under the removal lock by
 * `assertDeletionPremiseLocked`: the deleting member holds `workspace.manage`, the last member
 * has left, or an erased account is the only one left.
 */
type DeletionPremise = { deletedBy: string } | 'nobody' | { only: string };

/** The permissions any one of which lets a member invite someone into a salon of the community. */
const INVITING_PERMISSIONS: readonly string[] = [
  CHANNEL_PERMISSIONS.INVITE_MEMBERS,
  CHANNEL_PERMISSIONS.MANAGE_WORKSPACE,
  CHANNEL_PERMISSIONS.MANAGE_CHANNEL,
];

/**
 * An erasure's departure refused under the removal lock because everyone else left the community
 * meanwhile: the account is now its last member, and the community is deleted instead
 * (`removeAccountFromOneWorkspace`). Typed, so the erasure never reads it from a message.
 */
class ErasedAccountLeftAlone extends Error {
  constructor(workspaceId: string) {
    super(`erased account is the last member of workspace ${workspaceId}`);
    this.name = 'ErasedAccountLeftAlone';
  }
}

/** The most communities one {@link ChannelService.listCommunityBootReads} answers; the client chunks. */
export const COMMUNITY_BOOT_READS_MAX = 50;

/** A refusal carried on one item of a batched read, the shape the single route's error body has. */
export interface BootReadRefusal {
  status: number;
  code: string | null;
  message: string;
}

/** How many communities one batched read lists at a time (database reads, so a small bound). */
export const COMMUNITY_BOOT_READS_CONCURRENCY = 10;

/**
 * How many private salons of ONE community have their key group read from chat-delivery at a time
 * (`readSalonKeyGroupVersions`), inside the {@link COMMUNITY_BOOT_READS_CONCURRENCY} communities
 * already read together - so one request holds at most 40 delivery reads in flight.
 */
export const SALON_KEY_GROUP_READS_CONCURRENCY = 4;

/** One community's part of the batched boot read: its salon listing or its refusal. */
export interface CommunityBootReadItem {
  workspaceId: string;
  channels: Awaited<ReturnType<ChannelService['listChannelsForUser']>> | null;
  channelsRefusal: BootReadRefusal | null;
}

/**
 * One community's part of {@link ChannelService.listKeyGroupVersions}: the digest and the three
 * numbers the client compares with its own tree, or the refusal (every other field then null).
 */
export interface KeyGroupVersionItem {
  workspaceId: string;
  version: string | null;
  groupId: string | null;
  activeEpoch: number | null;
  baseEpoch: number | null;
  refusal: BootReadRefusal | null;
  /**
   * The community's private salons this user reads, each with its own version (since the
   * 1.8.0-alpha.1 reading). ADDITIVE: a client older than the field ignores it; empty on a refusal.
   */
  salons: SalonKeyGroupVersionItem[];
}

/**
 * One community's part of {@link ChannelService.listKeyGroupReads}: the key group's reference, the
 * roster and the revocation listing, or the refusal (every other field then null / false).
 */
export interface KeyGroupReadItem {
  workspaceId: string;
  groupRef: { groupId: string; activeEpoch: number; baseEpoch: number | null } | null;
  members: Awaited<ReturnType<ChannelService['listWorkspaceMembers']>> | null;
  revokedLeaves: RevokedLeavesListing | null;
  revokedLeavesTooLarge: boolean;
  refusal: BootReadRefusal | null;
}

/** One private salon's part of a {@link KeyGroupVersionItem}: the salon twin of its fields. */
export interface SalonKeyGroupVersionItem {
  channelId: string;
  version: string;
  groupId: string;
  activeEpoch: number;
  baseEpoch: number | null;
}

/**
 * `value` as JSON with every object's keys sorted, after the JSON conversion a route applies (a
 * `Date` becomes its ISO string) - so two equal answers always give the same text, whatever order a
 * query or a spread produced their keys in.
 */
function canonicalJson(value: unknown): string {
  const plain: unknown = JSON.parse(JSON.stringify(value ?? null));
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(o)
          .sort()
          .map((k) => [k, sortKeys(o[k])])
      );
    }
    return v;
  };
  return JSON.stringify(sortKeys(plain));
}

/**
 * The key-group version: SHA-256 of the two answers a roster pass reads, canonicalised. The roster
 * is ordered by membership id and the device list sorted, because the database returns them in no
 * promised order and an order change is not a change. PURE, so the claim "same answers, same
 * version" is asserted without a database (`key-group-versions.spec.ts`).
 */
export function keyGroupVersionOf(
  ref: DistributionGroupRef,
  roster: readonly { id: string }[]
): string {
  const canonicalRef = {
    ...ref,
    ...(ref.memberDevices ? { memberDevices: [...ref.memberDevices].sort() } : {}),
  };
  const canonicalRoster = [...roster].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return crypto
    .createHash('sha256')
    .update(canonicalJson({ ref: canonicalRef, roster: canonicalRoster }))
    .digest('hex');
}

/**
 * A failure of a batched read, as the refusal the single route would have answered: an HTTP
 * exception keeps its status, `code` and message; anything else is a GENERIC 500 - its message can
 * name a table or a host, so it is logged by the caller and never sent.
 */
export function bootReadRefusal(err: unknown): BootReadRefusal {
  if (err instanceof HttpException) {
    const body = err.getResponse();
    const code =
      body && typeof body === 'object' && typeof (body as { code?: unknown }).code === 'string'
        ? (body as { code: string }).code
        : null;
    return { status: err.getStatus(), code, message: err.message };
  }
  return { status: 500, code: null, message: 'Internal error' };
}

/**
 * Whether a failure is infrastructure (a service down or slow, a database error, a 5xx) rather than
 * a refusal or a defect: an HTTP exception below 500 and a TypeError / RangeError / ReferenceError are
 * logical (the caller logs every failure at error level), everything else may pass by itself.
 */
export function isTransientFailure(err: unknown): boolean {
  // A departure race that outlasted its inline retries is still a race: the next attempt may pass.
  if (isDepartureSuperseded(err)) return true;
  if (err instanceof HttpException) return err.getStatus() >= 500;
  // A programming error is deterministic: no retry fixes it, so it must not hide as a quiet 503.
  if (err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError) {
    return false;
  }
  return true;
}
