/**
 * AN EVENT DELETE, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`; offline audit row 28).
 *
 * A delete is idempotent by event id: an event already gone answers 404, which is the state asked
 * for, so a replay after a kill, a second device or a double flush lands once.
 *
 * AN OWED DELETE CARRIES A BASE (charter principle 2: the essential is never lost). The server's delete
 * cascades to the registrations and per-session changes of the event, and an offline tap replays hours
 * or days later, so the delete names the event as the member saw it plus the registration marker the
 * SERVER served with it - never a device time (`event-delete-base.ts` in the social service). The
 * server refuses it with a typed 409 `EVENT_DELETE_STALE` when the event changed or the marker moved;
 * that ends the entry, the agenda reloads (the event is back) and the member is told it changed
 * meanwhile and may delete it again. A direct online delete carries no base (it sees the event now).
 * The server's permission and co-organiser answers also decide at replay; any refusal is told.
 *
 * WHILE OWED the event stays in the agenda, labelled "deletion pending" ({@link markOwedEventDeletes}):
 * hiding it would leave a delete stuck on a down server invisible with no way out. Tapping delete on
 * it again retries the SAME entry (the agenda shows the label in the title, so a new base read from
 * the screen would be wrong: the first confirmation is the truthful one).
 */
import { deleteAssociationCalendarEvent, type EventDeleteBase } from '$lib/associations/api';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import { currentUserId } from '$lib/stores/userState.svelte';
import {
  forgetOwedWrite,
  isOwedEntryCurrent,
  isTerminalRefusal,
  isWriteOwed,
  listOwedWrites,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';

/** Owed kind of an event delete; target is `<association id>:<event id>`. */
export const OWED_EVENT_DELETE = 'event-delete';
/** Owed kind of an event edit (declared by the event-edit write, target is the event id). */
const OWED_EVENT_EDIT_KIND = 'event-edit';
/** The server's code for an owed delete confirmed on a state the event no longer holds. */
export const EVENT_DELETE_STALE = 'EVENT_DELETE_STALE';

interface EventDeletePayload {
  associationId: string;
  eventId: string;
  title: string;
  base: EventDeleteBase;
}

const targetOf = (associationId: string, eventId: string) => `${associationId}:${eventId}`;

/** Taps still waiting for their first attempt, by client id: a delivery of any other entry is a REPLAY. */
const waiting = new Set<string>();

const refusedListeners = new Set<() => void>();

/** Listens for an owed delete the server refused (the event is back): the agenda reloads. Returns the unsubscribe. */
export function onEventDeleteRefused(listener: () => void): () => void {
  refusedListeners.add(listener);
  return () => refusedListeners.delete(listener);
}

/** Handler of {@link OWED_EVENT_DELETE}: an event already gone is the state asked for. */
export async function deliverEventDelete(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as EventDeletePayload;
  // The tap's own first attempt sees the event now and sends no base (as a direct delete); only a
  // REPLAY, hours later, carries what the member confirmed on.
  const replay = !waiting.has(entry.clientId);
  console.log(`[EVENT-OWED] delete of ${p.eventId.slice(0, 8)} (${replay ? 'replay' : 'live'})`);
  try {
    await deleteAssociationCalendarEvent(p.associationId, p.eventId, replay ? p.base : undefined);
  } catch (error) {
    if (error instanceof ApiRefusalError && error.status === 404) {
      console.log(`[EVENT-OWED] ${entry.key}: the event is already gone - settled`);
      return;
    }
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      console.warn(`[EVENT-OWED] ${entry.key} refused, the event stays: ${String(error)}`);
      // The typed code decides the sentence, never the message.
      const stale = error instanceof ApiRefusalError && error.code === EVENT_DELETE_STALE;
      showToast(
        stale
          ? m.asso_calendar_delete_stale({ title: p.title })
          : m.asso_calendar_delete_not_applied({ title: p.title }),
        'error'
      );
      for (const listener of refusedListeners) listener();
    }
    throw error;
  }
}

/**
 * The admin confirmed a delete: what was owed for the event before (an edit) is forgotten, then the
 * delete is owed on the event as the agenda showed it and attempted. `sent` and `pending` both mean it is as good as gone.
 */
export function tapEventDelete(
  userId: string,
  event: {
    associationId: string;
    id: string;
    title: string;
    description?: string | null;
    startsAt: string;
    endsAt?: string | null;
    kind?: string;
    /** The marker the server served with the event; absent = the server refuses the replay. */
    registrationMarker?: string;
  }
): Promise<SetWriteResult> {
  forgetOwedWrite(userId, OWED_EVENT_EDIT_KIND, event.id);
  const target = targetOf(event.associationId, event.id);
  const owed = listOwedWrites(userId).find(
    (e) => e.kind === OWED_EVENT_DELETE && e.target === target
  );
  if (owed) {
    console.log(`[EVENT-OWED] ${owed.key}: already owed - retried as confirmed`);
    return oweAndSend(userId, {
      kind: OWED_EVENT_DELETE,
      target,
      payload: owed.payload,
    });
  }
  const base: EventDeleteBase = {
    title: event.title,
    description: event.description ?? null,
    startsAt: event.startsAt,
    endsAt: event.endsAt ?? null,
    ...(event.kind ? { kind: event.kind } : {}),
    marker: event.registrationMarker ?? '',
  };
  const clientId = crypto.randomUUID();
  waiting.add(clientId);
  return oweAndSend(userId, {
    kind: OWED_EVENT_DELETE,
    target,
    clientId,
    payload: {
      associationId: event.associationId,
      eventId: event.id,
      title: event.title,
      base,
    } satisfies EventDeletePayload,
  }).finally(() => waiting.delete(clientId));
}

/** Whether a delete is still owed for this event. */
export function isEventDeleteOwed(userId: string, associationId: string, eventId: string): boolean {
  return isWriteOwed(userId, OWED_EVENT_DELETE, targetOf(associationId, eventId));
}

/**
 * The events with the title of each one whose delete is still owed by the signed-in account labelled
 * "deletion pending", so an owed delete is SEEN on every surface, survives a reload and a kill, and a
 * delete stuck on a down server is never invisible. Pure but for the account read.
 */
export function markOwedEventDeletes<
  T extends { id: string; associationId: string; title: string },
>(events: T[]): T[] {
  const userId = currentUserId();
  if (!userId) return events;
  let marked = 0;
  const out = events.map((e) => {
    if (!isEventDeleteOwed(userId, e.associationId, e.id)) return e;
    marked += 1;
    return { ...e, title: m.asso_calendar_delete_pending_title({ title: e.title }) };
  });
  if (marked > 0) console.debug(`[EVENT-OWED] ${marked} owed delete(s) labelled in the agenda`);
  return out;
}
