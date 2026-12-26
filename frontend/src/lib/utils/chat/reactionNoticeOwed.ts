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
import {
  forgetOwedWrite,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';

/** Owed kind of a reaction notice; target is `<group id>:<message id>:<emoji>`. */
export const OWED_REACTION_NOTICE = 'reaction-notice';

/** What the push needs: exactly the parameters of {@link notifyReaction}. */
export interface ReactionNoticePayload {
  groupId: string;
  targetSenderId: string;
  emoji: string;
  messageId: string;
  at: number;
}

const targetOf = (groupId: string, messageId: string, emoji: string) =>
  `${groupId}:${messageId}:${emoji}`;

/** Handler of {@link OWED_REACTION_NOTICE}: sends the push; the base classifies what it throws. */
export async function deliverReactionNotice(entry: OwedWrite): Promise<void> {
  const p = entry.payload as ReactionNoticePayload;
  console.log(`[REACTION-NOTICE] push for ${p.messageId.slice(0, 8)} (${entry.key.length} key)`);
  await notifyReaction(p);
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
