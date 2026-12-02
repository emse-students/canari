/**
 * The epoch a stored `welcome_request` was asked at, and the withdrawal that reads it.
 *
 * A device with no member online has its ask stored: `pending_welcome:{groupId}` (members
 * `<userId>:<deviceId>`) and one frame per member in `pending_welcome_notify:{userId}`. Both are
 * keyed by the device alone, so an ask made AFTER a commit admitted the device is the same set entry
 * and the same frame bytes as the ask that commit answered. The commit's withdrawal runs after its
 * lock is released, and could therefore remove a NEWER ask the device made in between (admitted,
 * then asking again before its Welcome was queued). The hash below is what tells the two apart: the
 * group's epoch when each ask was stored, compared with the base epoch of the commit that admitted
 * the device, in ONE script, so no ask can be stored between the reading and the removal.
 */
import type Redis from 'ioredis';
import type { ChainableCommander } from 'ioredis';

/** Same lifetime as the stored ask it dates (`pending_welcome:` and the notify lists). */
const ASK_TTL_SECONDS = 86400;

/**
 * The hash dating a group's stored asks: field `<userId>:<deviceId>`, value the group's
 * `activeEpoch` read when that ask was stored. NOT under `pending_welcome:` - every reader of
 * `pending_welcome:*` reads a set.
 */
export function pendingWelcomeAtKey(groupId: string): string {
  return `pending_welcome_at:${groupId}`;
}

/**
 * Queues the date of an ask on `batch`, BEFORE its set entry and frames are written: a withdrawal
 * that runs between the two then reads this newer date and keeps everything, and one that runs
 * before it removes only what the older ask had stored.
 */
export function recordAskEpoch(
  batch: ChainableCommander,
  groupId: string,
  senderKey: string,
  askedAtEpoch: number
): void {
  const key = pendingWelcomeAtKey(groupId);
  batch.hset(key, senderKey, String(askedAtEpoch));
  batch.expire(key, ASK_TTL_SECONDS);
}

/**
 * KEYS[1] the date hash, KEYS[2] `pending_welcome:{g}`, KEYS[3..] each member's notify list;
 * ARGV[1] `<userId>:<deviceId>`, ARGV[2] the admitting commit's base epoch, ARGV[3] the frame.
 * Answers `{0, 0}` for an undated ask, `{2, askedAt}` for one asked after that base, and
 * `{1, removed}` (set entry plus frames) once it withdrew one asked at or before it.
 */
const WITHDRAW_ANSWERED_ASK_LUA = `
local at = redis.call('HGET', KEYS[1], ARGV[1])
if not at then return {0, 0} end
if tonumber(at) > tonumber(ARGV[2]) then return {2, tonumber(at)} end
redis.call('HDEL', KEYS[1], ARGV[1])
local removed = redis.call('SREM', KEYS[2], ARGV[1])
for i = 3, #KEYS do removed = removed + redis.call('LREM', KEYS[i], 0, ARGV[3]) end
return {1, removed}
`;

/** What {@link withdrawAnsweredAsk} did with one admitted device's stored ask. */
export type AnsweredAskWithdrawal =
  /** Asked at or before the commit's base: the commit answered it, and `removed` copies are gone. */
  | { kind: 'withdrawn'; removed: number }
  /** Asked after the commit's base - a newer ask the commit did not answer - and kept whole. */
  | { kind: 'newer'; askedAt: number }
  /**
   * No date: nothing is stored for the device, or a server from before the date was written stored
   * it. Kept whole, since nothing says which commit it predates.
   */
  | { kind: 'undated' };

/**
 * Withdraws the stored ask of `senderKey` from `groupId` if, and only if, it was asked at or before
 * `baseEpoch` - the base of the commit that admitted the device, so an ask that commit answered.
 * Atomic: one script reads the date and removes the set entry, the date and the frames.
 *
 * @param memberUserIds - the members whose notify lists may hold the frame (an empty list still
 *   withdraws the set entry).
 */
export async function withdrawAnsweredAsk(
  redis: Redis,
  groupId: string,
  senderKey: string,
  baseEpoch: number,
  frame: string,
  memberUserIds: readonly string[]
): Promise<AnsweredAskWithdrawal> {
  const keys = [
    pendingWelcomeAtKey(groupId),
    `pending_welcome:${groupId}`,
    ...memberUserIds.map((u) => `pending_welcome_notify:${u}`),
  ];
  const [code, value] = (await redis.eval(
    WITHDRAW_ANSWERED_ASK_LUA,
    keys.length,
    ...keys,
    senderKey,
    String(baseEpoch),
    frame
  )) as [number, number];
  if (code === 1) return { kind: 'withdrawn', removed: value };
  if (code === 2) return { kind: 'newer', askedAt: value };
  return { kind: 'undated' };
}
