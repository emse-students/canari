/**
 * AN EVENT CREATE, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`; offline audit row 36).
 *
 * IDEMPOTENCE COMES FROM DURABLE STATE, NEVER FROM A CLOCK. The device mints the event's UUID when
 * the member saves and keeps it in the owed entry; every send carries it as the event's `id`, and the
 * server writes the row under it with a claim in the same transaction (`event-client-id.ts`,
 * migration 265). So a replay after a kill, a lost answer, a second tab or a flapping link is ONE
 * event, and an event the organiser deleted (or moderation refused) meanwhile answers 410 and never
 * comes back. The server's permission, reach, quota and form-link checks answer at replay like
 * any create.
 *
 * One entry per created event (the target is its id, so two events never replace each other). Every
 * refusal ends the entry (terminal, by type) and is TOLD, never settled silently: the form says it for
 * a live tap (it stays open on what was typed), a toast names the event for a replay. A 409 or 410
 * means the id is spoken for or the event went, which no resend changes.
 *
 * Out of this write: the poster (a file, which rides the blob store and needs the event to exist).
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
  createAssociationCalendarEvent,
  type CreateAssociationCalendarEventPayload,
} from '$lib/associations/api';

/** Owed kind of an event create; target is the event id the device minted. */
export const OWED_EVENT_CREATE = 'event-create';
/** Codes of an event deleted, or refused by moderation, after the create was owed. */
const GONE_CODES = new Set(['EVENT_DELETED', 'EVENT_REJECTED_BY_MODERATION']);

interface EventCreatePayload {
  /** The association whose route carries the right to file. */
  associationId: string;
  /** The id the device minted: the event's id on the server. */
  eventId: string;
  /** The form's values as the create request, WITHOUT the id (added at every send). */
  create: CreateAssociationCalendarEventPayload;
  /** The title as typed, for the sentence that tells a refusal. */
  title: string;
}

/** The sentence a toast tells a refusal with, by the server's code (never by its message). */
function refusalToast(error: unknown, title: string): string {
  const code = error instanceof ApiRefusalError ? error.code : null;
  if (code && GONE_CODES.has(code)) return m.event_create_gone({ title });
  return m.event_create_not_applied({ title });
}

/** What a tap came to, and the refusal when the server said no (for the form's own sentence). */
export interface EventCreateTap {
  result: SetWriteResult;
  refusal?: unknown;
}

/** How a tap still waiting ended, for the form that made it, by client id. */
const refusals = new Map<string, unknown>();
/** Taps still waiting for their first attempt: a delivery of any other entry is a REPLAY. */
const waiting = new Set<string>();

/** Handler of {@link OWED_EVENT_CREATE}: sends the create under its id; a refusal of a CURRENT entry is told. */
export async function deliverEventCreate(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as EventCreatePayload;
  const replay = !waiting.has(entry.clientId);
  console.log(`[EVENT-OWED] create of ${p.eventId.slice(0, 8)} (${replay ? 'replay' : 'live'})`);
  try {
    await createAssociationCalendarEvent(p.associationId, { ...p.create, id: p.eventId });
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
 * The member saves a new event: owes it under a freshly minted id and attempts it at once. `sent` and
 * `pending` both mean the event is kept; `dropped` carries the server's refusal.
 */
export async function tapEventCreate(
  userId: string,
  associationId: string,
  create: CreateAssociationCalendarEventPayload,
  title: string
): Promise<EventCreateTap> {
  const clientId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  waiting.add(clientId);
  try {
    const result = await oweAndSend(userId, {
      kind: OWED_EVENT_CREATE,
      target: eventId,
      clientId,
      payload: { associationId, eventId, create, title } satisfies EventCreatePayload,
    });
    return result === 'dropped' ? { result, refusal: refusals.get(clientId) } : { result };
  } finally {
    waiting.delete(clientId);
    refusals.delete(clientId);
  }
}

/**
 * Runs a form's create save. With an account the event is owed (kept on the device until the server
 * answers); with none it goes straight to the server. A refusal is thrown back into the form, which
 * stays open on what was typed; "kept" is said when the event is only owed.
 */
export async function saveEventCreate(
  userId: string | null,
  associationId: string,
  create: CreateAssociationCalendarEventPayload,
  title: string
): Promise<void> {
  if (!userId) {
    console.log('[EVENT-OWED] create sent directly, no account');
    await createAssociationCalendarEvent(associationId, create);
    return;
  }
  const { result, refusal } = await tapEventCreate(userId, associationId, create, title);
  console.log(`[EVENT-OWED] the create ended ${result}`);
  if (result === 'dropped') throw refusal ?? new Error('event create refused');
  if (result === 'pending') showToast(m.event_create_owed(), 'info');
}
