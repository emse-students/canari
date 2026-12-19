/**
 * The system event carrying a snapshot of the Calendrier's personal layer on the account's own "Mes
 * notes" thread. A leaf on purpose: the sending side (`utils/chat/messaging.ts`) and the receiving
 * pipeline import the NAME without pulling the store, the sealed copy or the screen in with it.
 * An older client ignores an unknown event and ACKs it (`legacy-compatibility.md`).
 */
export const CALENDAR_PERSONAL_EVENT = 'calendar_personal';
