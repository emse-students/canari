/**
 * THE NOTIFICATION PREFERENCES, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`; audit row 41).
 *
 * The server's write is a WHOLE-SET PUT (`saveDisabledCategories`: the categories off, the unknown
 * ones kept, the opt-in pushes on), so the resource is ONE thing per account and the owed write is
 * ONE entry carrying the LATEST WANTED SET: every toggle replaces the entry (latest wins), and the
 * request sent is the set, not a delta. A repeat is harmless (the PUT lands on the same set), so
 * nothing needs a clock and a flush after a kill sends what the member last wanted.
 *
 * The STORE (`notificationPreferences.svelte.ts`) registers a sink when it loads, so this module
 * imports no store: it tells the store when the server holds the set ({@link PreferencesSink.settled})
 * and when it refused it ({@link PreferencesSink.refused}), also in a page life that replays after a
 * kill. Per-conversation levels and call switches are other PATCHes and are not part of this write.
 */
import { saveDisabledCategories } from '$lib/notifications/preferencesApi';
import type { NotificationCategory } from '$lib/notifications/categories';
import {
  isOwedEntryCurrent,
  isTerminalRefusal,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';
import { currentUserId } from '$lib/stores/userState.svelte';

/** Owed kind of the account's category set; there is one per account, its target is {@link PREFERENCES_TARGET}. */
export const OWED_NOTIFICATION_PREFERENCES = 'notification-preferences';
/** The one target of the kind: the account's whole set. */
export const PREFERENCES_TARGET = 'set';

/** The set wanted: what the PUT carries. */
export interface PreferencesPayload {
  disabled: NotificationCategory[];
  pushEnabled: NotificationCategory[];
  /** Ids this build cannot name, as last read: sent back unchanged so the server keeps them. */
  unknownDisabled: string[];
}

/** What the store lets this module tell it. */
export interface PreferencesSink {
  /** The server holds `set` for `userId`. */
  settled(userId: string, set: PreferencesPayload): void;
  /** The server refused the set of `userId`; `current` is whether no later tap replaced it. */
  refused(userId: string, current: boolean): void;
}
let sink: PreferencesSink | null = null;

/** The store registers itself here when it loads; it replaces any earlier sink. */
export function setPreferencesSink(next: PreferencesSink | null): void {
  sink = next;
}

/** Whether the signed-in session is still the account that owes the write. */
function isSessionOf(userId: string): boolean {
  return (currentUserId() ?? '').toLowerCase() === userId.toLowerCase();
}

/** Handler of {@link OWED_NOTIFICATION_PREFERENCES}: sends the whole set wanted. */
export async function deliverPreferences(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as PreferencesPayload;
  console.log(
    `[PREFS-OWED] sending the set: ${p.disabled.length} off, ${p.pushEnabled.length} pushed`
  );
  try {
    await saveDisabledCategories(p.disabled, p.unknownDisabled, p.pushEnabled);
    if (isSessionOf(userId)) sink?.settled(userId, p);
  } catch (error) {
    if (isTerminalRefusal(error)) {
      console.warn(`[PREFS-OWED] ${entry.key} refused: ${String(error)}`);
      if (isSessionOf(userId)) sink?.refused(userId, isOwedEntryCurrent(userId, entry));
    }
    throw error;
  }
}

/** The member wants this whole set: owes it, latest wins, and says how the tap ended. */
export function tapPreferences(userId: string, set: PreferencesPayload): Promise<SetWriteResult> {
  return oweAndSend(userId, {
    kind: OWED_NOTIFICATION_PREFERENCES,
    target: PREFERENCES_TARGET,
    payload: set satisfies PreferencesPayload,
  });
}
