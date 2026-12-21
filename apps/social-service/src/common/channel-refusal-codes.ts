/**
 * THE STABLE `code` OF THE REFUSALS OF THE CHANNELS AREA (COMMUNITIES AND SALONS: ORDERING, POLLS, KEY RELEASE, DISTRIBUTION READS).
 *
 * Each used to be a bare English sentence thrown at one site, so a client could tell it from another
 * only by its prose. A code is a TYPE: the client words it (or ignores it) by the code and never reads
 * the sentence. One code per cause, additive, never renamed. The row is `[status, sentence]`: the
 * status is the one the exception class carries and the sentence is the dev-facing English old
 * clients already read, kept for logs. A site with a dynamic detail passes it as `message`; the code
 * does not move. No code here repeats one of another registry (`refusal-body.spec.ts` checks it).
 */
import { defineRefusals } from './refusal-body';

/**
 * Codes told with `refusalBody` directly because their status is not fixed by the cause: a channel
 * name refused (the same row for a salon and a community, which carries its own code), a send that
 * failed with whatever status the failure had, an erasure repair that is 503 when transient and 409
 * when no retry can fix it.
 */
export const CHANNEL_NAME_INVALID = 'CHANNEL_NAME_INVALID';
export const COMMUNITY_NAME_INVALID = 'COMMUNITY_NAME_INVALID';
export const CHANNEL_SEND_FAILED = 'CHANNEL_SEND_FAILED';
export const ERASURE_WORKSPACE_REPAIR_FAILED = 'ERASURE_WORKSPACE_REPAIR_FAILED';

/** The codes above, as a list the guard checks for uniqueness against every registry. */
export const CHANNEL_DIRECT_CODES = [
  CHANNEL_NAME_INVALID,
  COMMUNITY_NAME_INVALID,
  CHANNEL_SEND_FAILED,
  ERASURE_WORKSPACE_REPAIR_FAILED,
] as const;

export const CHANNEL_REFUSALS = {
  PERMISSION_KEY_INVALID: [400, 'Invalid permission: ...'],
  POLL_ALREADY_CLOSED: [400, 'This poll is already closed'],
  POLL_CLOSE_FORBIDDEN: [403, 'Only the poll author or a moderator can close this poll'],
  MESSAGE_NOT_A_POLL: [400, 'This message is not a poll'],
  USER_IDENTIFIER_INVALID: [400, 'Invalid user identifier'],
  POLL_SINGLE_CHOICE: [400, 'This poll is single-choice'],
  POLL_VOTE_OPTION_UNKNOWN: [400, 'Vote references unknown option(s)'],
  POLL_VOTE_ON_CLOSED: [403, 'This poll is closed'],
  READ_UP_TO_INVALID: [400, 'upTo must be a positive integer (epoch ms)'],
  READ_AT_INVALID: [400, 'at must be a positive integer (epoch ms)'],
  POLL_DEADLINE_PAST: [400, 'Poll deadline must be in the future'],
  POLL_ENDS_AT_INVALID: [400, 'Invalid poll endsAt'],
  POLL_OPTION_IDS_DUPLICATE: [400, 'Poll option IDs must be unique'],
  POLL_OPTIONS_TOO_FEW: [400, 'A poll needs at least 2 options'],
  PUBLIC_SALON_HAS_NO_KEY_GROUP: [400, 'A public salon has no key group of its own'],
  RELEASE_NOT_ANNOUNCED: [503, 'The release could not be announced'],
  RELEASE_PERSON_STILL_MEMBER: [409, 'This person is still a member - nothing to release'],
  RELEASE_PERSON_CAN_STILL_READ: [
    409,
    'This person can still read this salon - nothing to release',
  ],
  RELEASE_ACTOR_DEVICE_MISSING: [400, 'actorDevice must name the releasing device'],
  PUBLIC_CHANNEL_CANNOT_BE_LEFT: [
    400,
    'A public channel is readable by every member of the community and cannot be left on its own. Leave the community instead.',
  ],
  MEDIA_ID_INVALID: [403, 'Invalid mediaId format'],
  ORDER_NAMES_FOREIGN_SALON: [400, 'orderedIds names a salon that is not in this community'],
  ORDER_HAS_DUPLICATE: [400, 'orderedIds contains a duplicate'],
  SALON_ORDER_NOT_A_LIST: [400, 'orderedIds must be a list of channel ids'],
  COMMUNITY_ORDER_NOT_AN_ARRAY: [400, 'orderedIds must be an array of workspace ids'],
  LIVE_SESSION_IDS_TOO_MANY: [400, 'At most ... session ids per request, got ...'],
  DEPARTURE_OUTCOME_UNREADABLE: [503, 'The departure outcome could not be read.'],
  BOOT_READ_IDS_TOO_MANY: [400, 'at most ... ids per request'],
  BOOT_READ_IDS_MISSING: [400, 'ids is required'],
  NOTIFICATION_LEVEL_INVALID: [400, 'Invalid notification level'],
  BASE_ACCESS_REVISION_INVALID: [400, 'Invalid base access revision'],
  WRITE_POLICY_INVALID: [400, 'Invalid write policy'],
  DISTRIBUTION_DEVICE_ID_MISSING: [400, 'deviceId is required'],
  DISTRIBUTION_BASE_EPOCH_INVALID: [400, 'baseEpoch must be a non-negative integer'],
  DISTRIBUTION_GROUP_INFO_MISSING: [400, 'groupInfo (base64) is required'],
  DISTRIBUTION_FOR_USER_MISSING: [400, 'forUser is required'],
  KEY_DISTRIBUTION_UNAVAILABLE: [503, 'Key distribution is unavailable.'],
} as const;

export type ChannelRefusalCode = keyof typeof CHANNEL_REFUSALS;

/**
 * Builds the body of a refusal of the channels area (communities and salons: ordering, polls, key release, distribution reads).
 *
 * @param code A key of `CHANNEL_REFUSALS`; it decides the status and the default sentence.
 * @param message A site's own sentence (a key, a number) for logs, when it must say more.
 */
export const channelAreaRefusal = defineRefusals(CHANNEL_REFUSALS);
