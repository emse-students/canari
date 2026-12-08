import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';

/**
 * ONE DECLINE POLICY FOR EVERY PROMPT THAT ASKS THE PERSON TO TURN SOMETHING ON.
 *
 * The rule (owner, 2026-12-08: "au bout de deux fois, on peut considerer que la personne ne veut
 * pas de notifications"): two "later" answers are an answer. After the second, the prompt never
 * auto-shows again for that account on that device; the matching Settings switch stays the way in.
 * Acting on the prompt ("Activer", whatever the OS then says) ends it at once.
 *
 * IDEMPOTENT FROM DURABLE STATE, NEVER FROM A CLOCK: a count per account, written to localStorage
 * and erased with the account's local data (`ACCOUNT_KEY.promptDeclines`). There is no "ask again
 * after N days" - that would be a clock deciding whether someone is bothered.
 */

/** How many "later" answers end a prompt. */
export const PROMPT_DECLINE_LIMIT = 2;

/** The prompts that use this policy; the id is part of the storage key. */
export type PromptId = 'push';

function read(userId: string, prompt: PromptId): number {
  try {
    const n = Number(localStorage.getItem(ACCOUNT_KEY.promptDeclines(userId, prompt)));
    return Number.isInteger(n) && n > 0 ? n : 0;
  } catch (err) {
    Log.i('promptPolicy', `${prompt}: decline count unreadable - treated as none: ${String(err)}`);
    return 0;
  }
}

function write(userId: string, prompt: PromptId, count: number): void {
  try {
    localStorage.setItem(ACCOUNT_KEY.promptDeclines(userId, prompt), String(count));
  } catch (err) {
    Log.i('promptPolicy', `${prompt}: decline count not written (${count}): ${String(err)}`);
  }
}

/** Whether `prompt` may show itself unasked to `userId` on this device. */
export function mayAutoPrompt(userId: string, prompt: PromptId): boolean {
  const count = read(userId, prompt);
  const may = count < PROMPT_DECLINE_LIMIT;
  Log.d(
    'promptPolicy',
    `${prompt}: ${count} decline(s) of ${PROMPT_DECLINE_LIMIT} - auto-show ${may}`
  );
  return may;
}

/** Records one "later" answer. */
export function recordDecline(userId: string, prompt: PromptId): void {
  const next = Math.min(read(userId, prompt) + 1, PROMPT_DECLINE_LIMIT);
  Log.d('promptPolicy', `${prompt}: declined (${next}/${PROMPT_DECLINE_LIMIT})`);
  write(userId, prompt, next);
}

/** Ends the prompt for good: the person acted on it, or the OS already answered. */
export function endPrompt(userId: string, prompt: PromptId): void {
  Log.d('promptPolicy', `${prompt}: ended for good`);
  write(userId, prompt, PROMPT_DECLINE_LIMIT);
}
