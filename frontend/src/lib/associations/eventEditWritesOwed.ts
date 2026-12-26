/**
 * AN EVENT EDIT, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`; offline audit row 28).
 *
 * WHAT IS OWED IS THE CHANGE, NEVER THE FORM. An edit is owed only when every field the member
 * changed is a plain value of the event (title, description, dates, kind); the owed request carries
 * those fields alone, plus `base`: the value each one had when the form opened. The server refuses an
 * event that no longer holds them with a typed 409 `EVENT_EDIT_STALE` (`event-edit-base.ts`), so an edit
 * replayed days later never overwrites a date, a co-organiser or a recurrence an organiser changed
 * meanwhile, and never touches a field the member did not. A DATE of a recurring event is not owed
 * either (the server ignores a date sent without its rule). An edit that changes anything else
 * (co-organisers, recurrence, registration, reach, form link, presentation) is NOT owed: it is sent
 * directly as before and told when the link is down.
 *
 * One entry per event, LATEST WINS, and a repeat lands on the same fields, so a replay after a kill, a
 * second tab or a flapping link needs no clock and no server column. Every refusal ends the entry
 * (terminal, by type) and is TOLD, never settled silently: the form says it for a live tap (it stays
 * open on what was typed), a toast names the event for a replay - the event changed meanwhile
 * (`EVENT_EDIT_STALE`), the event is gone (`EVENT_NOT_FOUND`), or any other refusal.
 *
 * Out of this write, deliberately: an event CREATE (it needs a client id column on the server to be
 * idempotent) and the poster (a file, which rides the blob store), see the backlog entry.
 */
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import {
  isOwedEntryCurrent,
  isTerminalRefusal,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';
import {
  updateAssociationCalendarEvent,
  type EventEditBase,
  type UpdateAssociationCalendarEventPayload,
} from '$lib/associations/api';

/** Owed kind of an event edit; target is the event id. */
export const OWED_EVENT_EDIT = 'event-edit';
/** The server's code for an owed edit written from a state the event no longer holds. */
export const EVENT_EDIT_STALE = 'EVENT_EDIT_STALE';
/** The server's code for an event that does not exist (for this association). */
export const EVENT_NOT_FOUND = 'EVENT_NOT_FOUND';

/** The plain-value fields an owed edit may change; anything else is sent directly. */
const OWABLE_FIELDS = ['title', 'description', 'startsAt', 'endsAt', 'kind'] as const;
type OwableField = (typeof OWABLE_FIELDS)[number];

interface EventEditPayload {
  /** The association whose route carries the right (the owner, or the co-organiser that holds it). */
  associationId: string;
  eventId: string;
  /** The changed fields alone, with `base`. */
  update: UpdateAssociationCalendarEventPayload;
  /** The title as the member typed it, for the sentence that tells a refusal. */
  title: string;
}

/** What a save came to: nothing to send, an owed change, or an edit the base cannot guard. */
export type EventEditPlan =
  | { kind: 'none' }
  | { kind: 'owed'; update: UpdateAssociationCalendarEventPayload }
  | { kind: 'direct' };

/** Value of a field as the server compares it: an empty text and a missing one are the same. */
function seen(update: UpdateAssociationCalendarEventPayload, key: OwableField): unknown {
  const v = update[key];
  if (key === 'description') return v ?? '';
  if (key === 'endsAt') return v ?? null;
  return v;
}

/**
 * Decides what a save of the form is, by diffing it against the payload the form opened with. Pure.
 * `none`: nothing changed. `owed`: only plain values changed, carried as themselves + `base`.
 * `direct`: something else changed, which a base cannot guard.
 */
export function planEventEdit(
  update: UpdateAssociationCalendarEventPayload,
  original: UpdateAssociationCalendarEventPayload
): EventEditPlan {
  const keys = new Set([...Object.keys(update), ...Object.keys(original)]);
  keys.delete('base');
  const changedPlain: OwableField[] = [];
  for (const key of keys) {
    const a = (update as Record<string, unknown>)[key];
    const b = (original as Record<string, unknown>)[key];
    if (OWABLE_FIELDS.includes(key as OwableField)) {
      if (
        JSON.stringify(seen(update, key as OwableField)) !==
        JSON.stringify(seen(original, key as OwableField))
      ) {
        changedPlain.push(key as OwableField);
      }
    } else if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) {
      console.log(`[EVENT-OWED] "${key}" changed: not an owable edit, sent directly`);
      return { kind: 'direct' };
    }
  }
  if (changedPlain.length === 0) return { kind: 'none' };
  // A STORED SERIES KEEPS ITS DATES AND ITS RULE FOR A PATCH WITHOUT `recurrence` (the server's
  // `seriesDatesLocked`: it answers 200 and changes the text only), so an owed date change would be
  // reported as sent and silently dropped. A date of a series is sent directly, with its rule.
  if (
    original.recurrence != null &&
    (changedPlain.includes('startsAt') || changedPlain.includes('endsAt'))
  ) {
    console.log('[EVENT-OWED] a date of a recurring event is not owable, sent directly');
    return { kind: 'direct' };
  }
  const changed: Record<string, unknown> = {};
  const base: Record<string, unknown> = {};
  for (const key of changedPlain) {
    changed[key] = key === 'description' ? (update.description ?? '') : update[key];
    base[key] = seen(original, key);
  }
  return {
    kind: 'owed',
    update: { ...changed, base: base as EventEditBase } as UpdateAssociationCalendarEventPayload,
  };
}

/** The sentence a toast tells a refusal with, by the server's code (never by its message). */
function refusalToast(error: unknown, title: string): string {
  const code = error instanceof ApiRefusalError ? error.code : null;
  if (code === EVENT_EDIT_STALE) return m.event_edit_stale({ title });
  if (code === EVENT_NOT_FOUND) return m.event_edit_gone({ title });
  return m.event_edit_not_applied({ title });
}

/** What a tap came to, and the refusal when the server said no (for the form's own sentence). */
export interface EventEditTap {
  result: SetWriteResult;
  refusal?: unknown;
}

/** How a tap still waiting ended, for the form that made it, by client id. */
const refusals = new Map<string, unknown>();
/** Taps still waiting for their first attempt: a delivery of any other entry is a REPLAY. */
const waiting = new Set<string>();

/** Handler of {@link OWED_EVENT_EDIT}: sends the change; a refusal of a CURRENT entry is told. */
export async function deliverEventEdit(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as EventEditPayload;
  const replay = !waiting.has(entry.clientId);
  console.log(`[EVENT-OWED] edit of ${p.eventId.slice(0, 8)} (${replay ? 'replay' : 'live'})`);
  try {
    await updateAssociationCalendarEvent(p.associationId, p.eventId, p.update);
  } catch (error) {
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      const code = error instanceof ApiRefusalError ? error.code : null;
      console.warn(`[EVENT-OWED] ${entry.key} refused (${code ?? 'no code'}): ${String(error)}`);
      refusals.set(entry.clientId, error);
      // A live form says it itself and stays open on what was typed; only a replay needs the toast.
      if (replay) showToast(refusalToast(error, p.title), 'error');
    }
    throw error;
  }
}

/**
 * The member saves an edit of an event: owes it (latest wins per event) and attempts it at once.
 * `sent` and `pending` both mean the edit is kept; `dropped` carries the server's refusal.
 */
export async function tapEventEdit(
  userId: string,
  associationId: string,
  eventId: string,
  update: UpdateAssociationCalendarEventPayload,
  title: string
): Promise<EventEditTap> {
  const clientId = crypto.randomUUID();
  waiting.add(clientId);
  try {
    const result = await oweAndSend(userId, {
      kind: OWED_EVENT_EDIT,
      target: eventId,
      clientId,
      payload: { associationId, eventId, update, title } satisfies EventEditPayload,
    });
    return result === 'dropped' ? { result, refusal: refusals.get(clientId) } : { result };
  } finally {
    waiting.delete(clientId);
    refusals.delete(clientId);
  }
}

/**
 * Runs a form's edit save. Only a change to plain values is owed (with its base); anything else, and a
 * save with no account, goes straight to the server. A refusal is thrown back into the form, which
 * stays open on what was typed; "kept" is said when the edit is only owed.
 */
export async function saveEventEdit(
  userId: string | null,
  associationId: string,
  eventId: string,
  update: UpdateAssociationCalendarEventPayload,
  original: UpdateAssociationCalendarEventPayload,
  title: string
): Promise<void> {
  const plan = userId ? planEventEdit(update, original) : ({ kind: 'direct' } as const);
  if (plan.kind === 'none') {
    console.log(`[EVENT-OWED] ${eventId.slice(0, 8)}: nothing changed, nothing sent`);
    return;
  }
  if (plan.kind === 'direct' || !userId) {
    console.log(`[EVENT-OWED] ${eventId.slice(0, 8)}: sent directly, not owed`);
    await updateAssociationCalendarEvent(associationId, eventId, update);
    return;
  }
  const { result, refusal } = await tapEventEdit(
    userId,
    associationId,
    eventId,
    plan.update,
    title
  );
  console.log(`[EVENT-OWED] the edit ended ${result}`);
  if (result === 'dropped') throw refusal ?? new Error('event edit refused');
  if (result === 'pending') showToast(m.event_edit_owed(), 'info');
}
