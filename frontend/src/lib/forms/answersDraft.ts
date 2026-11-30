import { currentUserId } from '$lib/stores/userState.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { isDraftRecord } from '$lib/utils/localDraft';
import { sealedDraftStore } from '$lib/utils/sealedDraftStore';
import { Log } from '$lib/utils/Log';
import type { FormItem } from './api';
import type { Selections } from './fillAnswers';
import { commentKey, otherKey } from './answerText';

/**
 * THE ANSWERS A MEMBER TYPED IN A FORM AND NO SEND HAS TAKEN YET (owner, 2026-11-30, offline rule): a
 * failed send, a lost network or an app kill keeps them, and reopening the form puts them back
 * (`docs/wiki/offline.md`). Answers can be personal (a health question, an address), so they are kept
 * SEALED under the device key by the shared store (`$lib/utils/sealedDraftStore`), per account and per
 * form; cleared when the send lands or when the account already answered. Only the typed values -
 * never a file's bytes - and only for questions the form still has, with a choice kept only while the
 * option it names still exists.
 *
 * The key is the session's own, in memory once the device is unlocked: while it is not (a locked
 * session), nothing is kept and nothing is restored - said in the log, never asked of the member.
 */
const KIND = 'form-answers';
const store = sealedDraftStore({ keyOf: ACCOUNT_KEY.sealedLocalDraft, label: 'form answers' });

/**
 * The signed-in account and the device key the CALLER holds (the page reads it off the session; this
 * module never imports the chat singleton, whose composables import this one back through the key
 * change), or `null` while either is missing.
 */
function session(action: string, deviceKey: string | null): { userId: string; key: string } | null {
  const userId = currentUserId();
  const key = deviceKey || null;
  if (!userId || !key) {
    Log.d('FORM-ANSWERS', `${action}: no signed-in unlocked session - the answers are not kept`);
    return null;
  }
  return { userId, key };
}

const slotOf = (formId: string) => `${KIND}:${formId}`;

/** Whether a stored value has the same shape as the empty answer it would replace. */
function sameShape(empty: unknown, stored: unknown): boolean {
  if (Array.isArray(empty)) return Array.isArray(stored);
  if (isDraftRecord(empty)) return isDraftRecord(stored);
  return typeof stored === typeof empty;
}

/** The stored answer of a choice question cut down to the options the form still has. */
function stillOffered(item: FormItem, value: unknown): unknown {
  const ids = new Set((item.options ?? []).map((option) => option.id));
  if (item.type === 'multiple_choice') {
    return Array.isArray(value) ? value.filter((id) => ids.has(id)) : value;
  }
  if (item.type === 'single_choice' || item.type === 'dropdown') {
    return typeof value === 'string' && value !== '' && !ids.has(value) ? '' : value;
  }
  return value;
}

/**
 * `initial` with the stored answers laid over it: a stored value is adopted only for a question the
 * form still has (an id, or its "other" / comment field), only when its shape still fits, and with a
 * choice reduced to the options that still exist.
 */
export function restoreSelections(
  items: FormItem[],
  initial: Selections,
  stored: Record<string, unknown>
): Selections {
  const out: Selections = { ...initial };
  for (const id of Object.keys(initial)) {
    const item = items.find((i) => i.id === id);
    for (const key of [id, otherKey(id), commentKey(id)]) {
      if (!(key in stored)) continue;
      const empty = key in initial ? initial[key] : '';
      if (!sameShape(empty, stored[key])) continue;
      out[key] = key === id && item ? stillOffered(item, stored[key]) : stored[key];
    }
  }
  return out;
}

/** Whether the member typed anything over the empty answers. */
export function selectionsTouched(initial: Selections, current: Selections): boolean {
  return JSON.stringify(current) !== JSON.stringify(initial);
}

/** The stored answers of `formId`, laid over `initial`; `null` when none are kept. */
export async function loadAnswersDraft(
  formId: string,
  items: FormItem[],
  initial: Selections,
  deviceKey: string | null
): Promise<Selections | null> {
  const who = session('load', deviceKey);
  if (!who) return null;
  const stored = await store.load(who.userId, who.key, slotOf(formId), '');
  return isDraftRecord(stored) && isDraftRecord(stored.selections)
    ? restoreSelections(items, initial, stored.selections)
    : null;
}

/** The write waiting behind the one in flight: only the latest typed answers matter. */
let waiting: (() => Promise<void>) | null = null;
let writing = false;

/**
 * Keeps the answers while they differ from the empty ones, forgets the draft otherwise. One write in
 * flight: the next carries whatever was typed since, so an older seal never lands after a newer one.
 */
export async function keepAnswersDraft(
  formId: string,
  initial: Selections,
  current: Selections,
  deviceKey: string | null
): Promise<void> {
  const who = session('keep', deviceKey);
  if (!who) return;
  if (!selectionsTouched(initial, current)) {
    waiting = null;
    store.clear(who.userId, slotOf(formId));
    return;
  }
  waiting = () =>
    store.save(who.userId, who.key, slotOf(formId), '', { selections: current }).then(() => {});
  if (writing) return;
  writing = true;
  try {
    while (waiting) {
      const next = waiting;
      waiting = null;
      await next();
    }
  } finally {
    writing = false;
  }
}

/** Forgets the answers of `formId`: its send landed, or the account already answered. */
export function clearAnswersDraft(formId: string): void {
  waiting = null;
  const userId = currentUserId();
  if (userId) store.clear(userId, slotOf(formId));
}

/** Re-seals the kept answers of `userId` under the new device key - a step of every key change. */
export function resealAnswersDrafts(
  userId: string,
  oldDeviceKeyB64: string,
  newDeviceKeyB64: string,
  log: (msg: string) => void
): Promise<void> {
  return store.reseal(userId, oldDeviceKeyB64, newDeviceKeyB64, log);
}
