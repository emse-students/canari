import {
  isDraftRecord,
  loadLocalDraft,
  keepOrClearLocalDraft,
  clearLocalDraft,
} from '$lib/utils/localDraft';
import type { Selections } from './fillAnswers';
import { commentKey, otherKey } from './answerText';

/**
 * THE ANSWERS A MEMBER TYPED IN A FORM AND NO SEND HAS TAKEN YET (owner, 2026-11-30, offline rule): a
 * failed send, a lost network or an app kill keeps them, and reopening the form puts them back
 * (`docs/wiki/offline.md`). Kept per account and per form by `localDraft.ts`; cleared when the send
 * lands. Only the typed values - never a file's bytes - and only for questions the form still has.
 */
const KIND = 'form-answers';

/** Whether a stored value has the same shape as the empty answer it would replace. */
function sameShape(empty: unknown, stored: unknown): boolean {
  if (Array.isArray(empty)) return Array.isArray(stored);
  if (isDraftRecord(empty)) return isDraftRecord(stored);
  return typeof stored === typeof empty;
}

/**
 * `initial` with the stored answers laid over it: a stored value is adopted only for a question the
 * form still has (an id, or its "other" / comment field) and only when its shape still fits.
 */
export function restoreSelections(
  initial: Selections,
  stored: Record<string, unknown>
): Selections {
  const out: Selections = { ...initial };
  for (const id of Object.keys(initial)) {
    for (const key of [id, otherKey(id), commentKey(id)]) {
      if (!(key in stored)) continue;
      const empty = key in initial ? initial[key] : '';
      if (sameShape(empty, stored[key])) out[key] = stored[key];
    }
  }
  return out;
}

/** Whether the member typed anything over the empty answers. */
export function selectionsTouched(initial: Selections, current: Selections): boolean {
  return JSON.stringify(current) !== JSON.stringify(initial);
}

/** The stored answers of `formId`, laid over `initial`; `null` when none are kept. */
export function loadAnswersDraft(formId: string, initial: Selections): Selections | null {
  const stored = loadLocalDraft(KIND, formId, (raw) =>
    isDraftRecord(raw) && isDraftRecord(raw.selections) ? raw.selections : null
  );
  return stored ? restoreSelections(initial, stored) : null;
}

/** Keeps the answers while they differ from the empty ones, forgets the draft otherwise. */
export function keepAnswersDraft(formId: string, initial: Selections, current: Selections): void {
  keepOrClearLocalDraft(KIND, formId, { selections: current }, selectionsTouched(initial, current));
}

/** Forgets the answers of `formId`: its send landed. */
export function clearAnswersDraft(formId: string): void {
  clearLocalDraft(KIND, formId);
}
