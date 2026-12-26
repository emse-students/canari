/**
 * AN EVENT EDIT, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`; offline audit row 28).
 *
 * The edit of an event of an association agenda is a SET write on one thing: the fields the form
 * names. One entry per event, LATEST WINS, and a repeat lands on the same fields, so a replay after a
 * kill, a second tab or a flapping link needs no clock and no server column. The server answers the
 * permission, the co-organiser and the reach checks at replay; a refusal ends the entry (terminal, by
 * type) and is TOLD with the event's title, so a refused edit is never silent. An event already gone
 * answers 404, a settled outcome (nothing left to edit).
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
  type UpdateAssociationCalendarEventPayload,
} from '$lib/associations/api';

/** Owed kind of an event edit; target is the event id. */
export const OWED_EVENT_EDIT = 'event-edit';

interface EventEditPayload {
  /** The association whose route carries the right (the owner, or the co-organiser that holds it). */
  associationId: string;
  eventId: string;
  update: UpdateAssociationCalendarEventPayload;
  /** The title as the member typed it, for the sentence that tells a refusal. */
  title: string;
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

/** Handler of {@link OWED_EVENT_EDIT}: sends the edit; a refusal of a CURRENT entry is told. */
export async function deliverEventEdit(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as EventEditPayload;
  const replay = !waiting.has(entry.clientId);
  console.log(`[EVENT-OWED] edit of ${p.eventId.slice(0, 8)} (${replay ? 'replay' : 'live'})`);
  try {
    await updateAssociationCalendarEvent(p.associationId, p.eventId, p.update);
  } catch (error) {
    if (error instanceof ApiRefusalError && error.status === 404) {
      console.log(`[EVENT-OWED] ${entry.key}: the event is gone, nothing to edit - settled`);
      return;
    }
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      console.warn(`[EVENT-OWED] ${entry.key} refused: ${String(error)}`);
      refusals.set(entry.clientId, error);
      // A live form says it itself and stays open on what was typed; only a replay needs the toast.
      if (replay) showToast(m.event_edit_not_applied({ title: p.title }), 'error');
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
 * Runs a form's edit save: owes it, throws the refusal back into the form (which stays open on what
 * was typed), and says "kept" when it is only owed.
 */
export async function saveEventEdit(
  userId: string | null,
  associationId: string,
  eventId: string,
  update: UpdateAssociationCalendarEventPayload,
  title: string
): Promise<void> {
  if (!userId) {
    console.log('[EVENT-OWED] no signed-in account: the edit goes straight to the server');
    await updateAssociationCalendarEvent(associationId, eventId, update);
    return;
  }
  const { result, refusal } = await tapEventEdit(userId, associationId, eventId, update, title);
  console.log(`[EVENT-OWED] the edit ended ${result}`);
  if (result === 'dropped') throw refusal ?? new Error('event edit refused');
  if (result === 'pending') showToast(m.event_edit_owed(), 'info');
}
