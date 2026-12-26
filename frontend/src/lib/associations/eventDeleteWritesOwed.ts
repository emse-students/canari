/**
 * AN EVENT DELETE, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`; offline audit row 28).
 *
 * A delete is idempotent by event id: an event already gone answers 404, which is the state asked
 * for, so a replay after a kill, a second device or a double flush lands once. The server's
 * permission and co-organiser checks answer AT REPLAY: a refusal ends the entry (terminal, by type),
 * the event comes back in the agenda at the next reload, and it is TOLD in a toast, never dropped
 * silently. Until then the event is taken off the agenda on this device ({@link withoutOwedEventDeletes}).
 */
import { deleteAssociationCalendarEvent } from '$lib/associations/api';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import { currentUserId } from '$lib/stores/userState.svelte';
import {
  isOwedEntryCurrent,
  isTerminalRefusal,
  isWriteOwed,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';

/** Owed kind of an event delete; target is `<association id>:<event id>`. */
export const OWED_EVENT_DELETE = 'event-delete';

interface EventDeletePayload {
  associationId: string;
  eventId: string;
  title: string;
}

const targetOf = (associationId: string, eventId: string) => `${associationId}:${eventId}`;

/** Handler of {@link OWED_EVENT_DELETE}: an event already gone is the state asked for. */
export async function deliverEventDelete(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as EventDeletePayload;
  console.log(`[EVENT-OWED] delete of ${p.eventId.slice(0, 8)}`);
  try {
    await deleteAssociationCalendarEvent(p.associationId, p.eventId);
  } catch (error) {
    if (error instanceof ApiRefusalError && error.status === 404) {
      console.log(`[EVENT-OWED] ${entry.key}: the event is already gone - settled`);
      return;
    }
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      console.warn(`[EVENT-OWED] ${entry.key} refused, the event stays: ${String(error)}`);
      showToast(m.asso_calendar_delete_not_applied({ title: p.title }), 'error');
    }
    throw error;
  }
}

/** The admin confirmed a delete: owes it and attempts it; `sent` and `pending` both mean it is as good as gone. */
export function tapEventDelete(
  userId: string,
  event: { associationId: string; id: string; title: string }
): Promise<SetWriteResult> {
  return oweAndSend(userId, {
    kind: OWED_EVENT_DELETE,
    target: targetOf(event.associationId, event.id),
    payload: {
      associationId: event.associationId,
      eventId: event.id,
      title: event.title,
    } satisfies EventDeletePayload,
  });
}

/** Whether a delete is still owed for this event. */
export function isEventDeleteOwed(userId: string, associationId: string, eventId: string): boolean {
  return isWriteOwed(userId, OWED_EVENT_DELETE, targetOf(associationId, eventId));
}

/**
 * The events minus those whose delete is still owed by the signed-in account, so a delete taken
 * offline survives a reload and a kill ON SCREEN. Pure but for the account read.
 */
export function withoutOwedEventDeletes<T extends { id: string; associationId: string }>(
  events: T[]
): T[] {
  const userId = currentUserId();
  if (!userId) return events;
  const kept = events.filter((e) => !isEventDeleteOwed(userId, e.associationId, e.id));
  if (kept.length !== events.length) {
    console.debug(
      `[EVENT-OWED] ${events.length - kept.length} owed delete(s) hidden from the agenda`
    );
  }
  return kept;
}
