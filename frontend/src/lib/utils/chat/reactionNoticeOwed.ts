/**
 * THE PUSH TO A MESSAGE'S AUTHOR, OWED TO THE DURABLE BASE (`owedWrites.ts`; offline audit row 7).
 *
 * `notifyReaction` was fire-and-forget: a reaction made offline was durable (the outbox or the salon
 * owed write) but its push to the author was dropped. It is now its own owed write, one per reaction
 * (`<group>:<message>:<emoji>`), kept until the server answers: no answer keeps it for the reconnect,
 * an answered refusal drops it (a push that is refused again and again is a defect, not a debt). A
 * repeat is harmless: the push of one reaction carries its own instant `at`, which the author's device
 * already reads as one line. Taking the reaction back forgets the notice that was not sent yet.
 */
import { notifyReaction } from '$lib/utils/chat/reactionNotify';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import {
  forgetOwedWrite,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';

/** Owed kind of a reaction notice; target is `<group id>:<message id>:<emoji>`. */
export const OWED_REACTION_NOTICE = 'reaction-notice';

/** What the push needs: the parameters of {@link notifyReaction} plus the emoji, which only keys the owed write. */
export interface ReactionNoticePayload {
  groupId: string;
  targetSenderId: string;
  emoji: string;
  messageId: string;
  at: number;
  /** See {@link notifyReaction}: the frame carries the hint, so capable devices are not served twice. */
  frameRings?: boolean;
}

const targetOf = (groupId: string, messageId: string, emoji: string) =>
  `${groupId}:${messageId}:${emoji}`;

/** Handler of {@link OWED_REACTION_NOTICE}: sends the push; the base classifies what it throws. */
export async function deliverReactionNotice(entry: OwedWrite): Promise<void> {
  // The stored payload keeps the emoji (it keys the owed write, and an entry written by an older build
  // holds it); it is never sent - the server does not read it.
  const { emoji: _keyOnly, ...wire } = entry.payload as ReactionNoticePayload;
  console.log(`[REACTION-NOTICE] push for ${wire.messageId.slice(0, 8)} (${entry.key.length} key)`);
  try {
    await notifyReaction(wire);
  } catch (e) {
    // A SERVER OLDER THAN `frameRings` refuses the key it does not know (a strict body: a rollback, or
    // a deploy still rolling). Sent again ONCE without it - the legacy shape that serves every device of
    // the author - so a rollback window rings the author instead of dropping the owed write as a
    // refused push. Any other failure is the base's to classify, unchanged.
    if (wire.frameRings && e instanceof ApiRefusalError && e.status === 400) {
      console.warn(
        `[REACTION-NOTICE] ${wire.messageId.slice(0, 8)} refused with frameRings (an older server) - sent again without it`
      );
      const { frameRings: _stated, ...legacy } = wire;
      await notifyReaction(legacy);
      return;
    }
    throw e;
  }
}

/** Owes the push of a reaction to its author and attempts it at once. */
export function owePushToAuthor(
  userId: string,
  payload: ReactionNoticePayload
): Promise<SetWriteResult> {
  return oweAndSend(userId, {
    kind: OWED_REACTION_NOTICE,
    target: targetOf(payload.groupId, payload.messageId, payload.emoji),
    payload,
  });
}

/** The reaction was taken back: a push not yet sent would announce something that no longer stands. */
export function forgetPushToAuthor(
  userId: string,
  groupId: string,
  messageId: string,
  emoji: string
): void {
  forgetOwedWrite(userId, OWED_REACTION_NOTICE, targetOf(groupId, messageId, emoji));
}
