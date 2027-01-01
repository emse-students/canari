import { BadRequestException } from '@nestjs/common';
import { IsOptional } from 'class-validator';
import {
  BoundedArray,
  BoundedString,
  NestedEach,
  NestedIfObject,
  NoStrayKeys,
  StrictBody,
} from '../common/loose-body';
import { MAX_COMMIT_LIST_ENTRIES } from '../commit-ceiling';
import { CLIENT_SEND_FIELDS } from '../services/messaging.service';

/**
 * The request bodies of `messaging.controller.ts`, each a class so the global `ValidationPipe`
 * whitelists it and the WAF leaf guard measures it (docs/wiki/infrastructure/request-body-ceiling.md).
 *
 * Every field is `@IsOptional()` alone, so each handler keeps its own typed refusal. Opaque MLS
 * payloads (a frame, a commit, a GroupInfo, a Welcome) are strings the server never parses, capped
 * by {@link OPAQUE_BODY_MAX} (the express body parser's own 10 MB). Every class but
 * {@link SendMessageBodyDto} ends with `StrictBody()`: a key it does not declare is a 400, never a
 * silent drop. The fields are the ones the clients send (`mlsDeliveryApi.ts`, `BaseMlsService.ts`,
 * `ackRetry.ts`, `reactionNotify.ts`); no native client calls these routes.
 */

/** The most characters of one identifier (same bound as `push-bodies.dto.ts`). */
const ID_MAX = 1024;

/** The most characters of one opaque payload: the body parser's limit (`main.ts`, 10 MB). */
export const OPAQUE_BODY_MAX = 10 * 1024 * 1024;

/**
 * `POST /mls/send`: one sealed application frame. A key outside {@link CLIENT_SEND_FIELDS} is the
 * handler's typed `send_field_refused` 400, so the stray-key step is the one that answers it (the
 * whitelist would otherwise drop the key before the handler could see it).
 */
export class SendMessageBodyDto {
  @IsOptional()
  @BoundedString(OPAQUE_BODY_MAX)
  @NoStrayKeys([...CLIENT_SEND_FIELDS], () => sendFieldRefused())
  proto?: string;
  @IsOptional()
  groupId?: string;
  @IsOptional()
  senderId?: string;
  @IsOptional()
  senderDeviceId?: string;
  @IsOptional()
  silent?: boolean;
  @IsOptional()
  durable?: boolean;
  @BoundedArray(992)
  @IsOptional()
  recipientDevices?: string[];
  @IsOptional()
  messageId?: string;
  /**
   * Only a reaction placement: the author whose devices the frame rings. It MUST be declared here: the
   * global `ValidationPipe({ whitelist: true })` strips an undeclared key before the handler reads it,
   * and the reaction would then wake nobody.
   */
  @IsOptional()
  @BoundedString(ID_MAX)
  notifyUserId?: string;
}

/** The refusal `clientSendRefusal` answers for a field outside the client's set. */
function sendFieldRefused(): BadRequestException {
  return new BadRequestException({
    error: 'send_field_refused',
    message: 'this send is not accepted',
  });
}

/** One device a commit adds (`admits`). */
export class CommitDeviceDto {
  @IsOptional()
  userId!: string;
  @IsOptional()
  deviceId!: string;
}
StrictBody()(CommitDeviceDto);

/**
 * The Welcome a foreground commit carries (`welcome`): the one device the commit adds, the Welcome
 * and the tree of the epoch the commit creates - the shape of the background re-add's own Welcome
 * (`ValidateCommitBody.welcome`). Opaque payloads are bounded like any other.
 */
export class CommitWelcomeDto {
  @IsOptional()
  userId!: string;
  @IsOptional()
  deviceId!: string;
  @IsOptional()
  @BoundedString(OPAQUE_BODY_MAX)
  payload!: string;
  @IsOptional()
  @BoundedString(OPAQUE_BODY_MAX)
  ratchetTree?: string;
}
StrictBody()(CommitWelcomeDto);

/** One person or device a commit removes (`removes`). */
export class CommitRemovalDto {
  @IsOptional()
  userId!: string;
  @IsOptional()
  deviceId?: string;
}
StrictBody()(CommitRemovalDto);

/**
 * `POST /mls/commit` (also through the packed envelope, unpacked before the pipe): the fields
 * `submitCommit` sends. `welcome` is the Add's own Welcome for the ONE device it adds
 * ({@link CommitWelcomeDto}); the route holds its target to the commit's `admits`
 * (`foregroundCommitBody`). The lists are capped at the gate's own ceiling
 * (`MAX_COMMIT_LIST_ENTRIES`), so `assertCommitListCeiling` stays the answer a caller reads.
 */
export class ForegroundCommitBodyDto {
  @IsOptional()
  groupId!: string;
  @IsOptional()
  deviceId!: string;
  @IsOptional()
  baseEpoch!: number;
  @IsOptional()
  @BoundedString(OPAQUE_BODY_MAX)
  proto?: string;
  @IsOptional()
  senderId?: string;
  @IsOptional()
  @BoundedArray(MAX_COMMIT_LIST_ENTRIES)
  excludeDeviceIds?: string[];
  @IsOptional()
  @BoundedString(OPAQUE_BODY_MAX)
  groupInfo?: string;
  @IsOptional()
  @NestedEach(CommitDeviceDto, MAX_COMMIT_LIST_ENTRIES)
  admits?: CommitDeviceDto[];
  @IsOptional()
  invitationSeatGeneration?: number;
  @IsOptional()
  @NestedEach(CommitRemovalDto, MAX_COMMIT_LIST_ENTRIES)
  removes?: CommitRemovalDto[];
  @IsOptional()
  afterDrain?: boolean;
  @IsOptional()
  @NestedIfObject(CommitWelcomeDto)
  welcome?: CommitWelcomeDto;
}
StrictBody()(ForegroundCommitBodyDto);

/** `POST /mls/group-info/:groupId`: the republished external-join base. */
export class StoreGroupInfoBodyDto {
  @IsOptional()
  @BoundedString(OPAQUE_BODY_MAX)
  groupInfo!: string;
  @IsOptional()
  baseEpoch!: number;
}
StrictBody()(StoreGroupInfoBodyDto);

/** `POST /mls/welcome`: a Welcome (and optionally its ratchet tree) for one target device. */
export class SendWelcomeBodyDto {
  @IsOptional()
  targetDeviceId!: string;
  @IsOptional()
  targetUserId?: string;
  @IsOptional()
  senderUserId?: string;
  @IsOptional()
  @BoundedString(OPAQUE_BODY_MAX)
  welcomePayload!: string;
  @IsOptional()
  @BoundedString(OPAQUE_BODY_MAX)
  ratchetTreePayload?: string;
  @IsOptional()
  groupId!: string;
}
StrictBody()(SendWelcomeBodyDto);

/** `POST /mls/welcome-request`: a device asking a member for a Welcome. */
export class WelcomeRequestBodyDto {
  @IsOptional()
  groupId!: string;
  @IsOptional()
  requesterUserId!: string;
  @IsOptional()
  requesterDeviceId!: string;
  @IsOptional()
  selfJoinIfNobody?: boolean;
  @IsOptional()
  asANewPerson?: boolean;
  @IsOptional()
  spentWelcomeId?: string;
  @IsOptional()
  seatAnswers?: boolean;
}
StrictBody()(WelcomeRequestBodyDto);

/** `POST /mls/base-refresh-request`: a device asking a member to republish the group's base. */
export class BaseRefreshRequestBodyDto {
  @IsOptional()
  groupId!: string;
  @IsOptional()
  requesterUserId!: string;
  @IsOptional()
  requesterDeviceId!: string;
}
StrictBody()(BaseRefreshRequestBodyDto);

/** `POST /mls/history-request`: a welcome-request shape plus the members already heard from. */
export class HistoryRequestBodyDto {
  @IsOptional()
  groupId!: string;
  @IsOptional()
  requesterUserId!: string;
  @IsOptional()
  requesterDeviceId!: string;
  @IsOptional()
  selfJoinIfNobody?: boolean;
  @IsOptional()
  asANewPerson?: boolean;
  @IsOptional()
  spentWelcomeId?: string;
  @IsOptional()
  seatAnswers?: boolean;
  @BoundedArray(990)
  @IsOptional()
  exclude?: string[];
}
StrictBody()(HistoryRequestBodyDto);

/** One group of a `POST /mls/history/batch` (four leaves). */
export class HistoryBatchItemDto {
  @IsOptional()
  groupId!: string;
  @IsOptional()
  after?: string;
  @IsOptional()
  limit?: number;
  @IsOptional()
  until?: string;
}
StrictBody()(HistoryBatchItemDto);

/**
 * `POST /mls/history/batch`. The service refuses more than 50 groups with its own typed 400; the
 * cap here sits at the leaf budget (250 x 4 = 1000) so that answer stays the one a caller reads.
 */
export class HistoryBatchBodyDto {
  @IsOptional()
  @NestedEach(HistoryBatchItemDto, 250)
  groups?: HistoryBatchItemDto[];
}
StrictBody()(HistoryBatchBodyDto);

/** `POST /mls/messages/ack`: the queue rows a device has processed (3 + ids <= 1000 leaves). */
export class AckMessagesBodyDto {
  @IsOptional()
  userId!: string;
  @IsOptional()
  deviceId!: string;
  @BoundedArray(997)
  @IsOptional()
  messageIds!: string[];
}
StrictBody()(AckMessagesBodyDto);

/** `POST /mls/notify-reaction`: who reacted to what. Never the message content. */
export class NotifyReactionBodyDto {
  @IsOptional()
  groupId!: string;
  @IsOptional()
  targetSenderId!: string;
  /** Ignored by the server (it never reads a reaction's emoji), still sent by builds up to `1.12.4`. */
  @IsOptional()
  // 64 UTF-16 units: the cap counts code points (validator isLength); a long tag or ZWJ sequence must not be refused.
  @BoundedString(64)
  emoji?: string;
  @IsOptional()
  messageId?: string;
  /** Ignored by the server (it names the actor itself), still sent by older clients. */
  @IsOptional()
  actorName?: string;
  @IsOptional()
  at?: number;
  /**
   * The reactor states that its reaction FRAME carries the `notifyUserId` hint, so the author's devices
   * that compose the notice themselves (wake version 3) are rung by it. Only then does this route skip
   * them. A reactor that does not say (a build up to `1.12.4`) sends a frame that wakes nobody, so
   * every device of the author is served here.
   */
  @IsOptional()
  frameRings?: boolean;
}
StrictBody()(NotifyReactionBodyDto);

/** `POST /mls/sender-mismatch`: a measurement, every field printed through the log sanitizer. */
export class SenderMismatchBodyDto {
  @IsOptional()
  groupId?: unknown;
  @IsOptional()
  path?: unknown;
  @IsOptional()
  kind?: unknown;
  @IsOptional()
  envelopeUserId?: unknown;
  @IsOptional()
  envelopeDeviceId?: unknown;
  @IsOptional()
  verifiedIdentity?: unknown;
}
StrictBody()(SenderMismatchBodyDto);

/** `POST /mls/uninvited-entry`: a measurement of an entry no member made. */
export class UninvitedEntryBodyDto {
  @IsOptional()
  groupId?: unknown;
  @IsOptional()
  entrant?: unknown;
  @IsOptional()
  epoch?: unknown;
  @IsOptional()
  keyFingerprint?: unknown;
  @IsOptional()
  kind?: unknown;
  @IsOptional()
  watchedFromEpoch?: unknown;
}
StrictBody()(UninvitedEntryBodyDto);

/** `POST /mls/row-health`: a measurement of withheld acks and poison rows. */
export class RowHealthBodyDto {
  @IsOptional()
  kind?: unknown;
  @IsOptional()
  phase?: unknown;
  @IsOptional()
  count?: unknown;
  @IsOptional()
  errorName?: unknown;
  @IsOptional()
  platform?: unknown;
}
StrictBody()(RowHealthBodyDto);

/** `POST /mls/integrity-finding`: a fork or forged history a device saw. */
export class IntegrityFindingBodyDto {
  @IsOptional()
  kind?: unknown;
  @IsOptional()
  groupId?: unknown;
  @IsOptional()
  epoch?: unknown;
  @IsOptional()
  peer?: unknown;
  @IsOptional()
  detail?: unknown;
  @IsOptional()
  proven?: unknown;
}
StrictBody()(IntegrityFindingBodyDto);
