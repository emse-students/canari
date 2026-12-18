import { SvelteMap } from 'svelte/reactivity';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';

/**
 * HOW MANY LINES A MAIL ROW'S PREVIEW TAKES - ONE SETTING PER ACCOUNT, PER DEVICE (Apple Mail's 1-5
 * lines and Outlook's "compact", docs/wiki/decisions/2026-12-17/mail-list-density-and-day-groups.md).
 *
 * The preview is the subject then the start of the body. One line is the row as it always was and the
 * default; two and three give it room. Kept in `localStorage` like the other mail preferences (none of
 * them sync). Absent, unreadable or unknown storage reads as the DEFAULT, never as an error the row
 * would show. Reactive: the settings row and the list read the same value.
 */

/** The choices, in the order the settings row lists them. */
export const MAIL_PREVIEW_LINES = [1, 2, 3] as const;
export type MailPreviewLines = (typeof MAIL_PREVIEW_LINES)[number];

/** The row as it was before the setting. */
export const DEFAULT_MAIL_PREVIEW_LINES: MailPreviewLines = 1;

/** `value` as a choice, or `null` when it is not one (the caller says so and uses the default). */
export function parseMailPreviewLines(value: unknown): MailPreviewLines | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return MAIL_PREVIEW_LINES.find((lines) => lines === n) ?? null;
}

const values = new SvelteMap<string, MailPreviewLines>();

function readStored(userId: string, store: Storage): MailPreviewLines {
  try {
    const raw = store.getItem(ACCOUNT_KEY.mailPreviewLines(userId));
    if (raw === null) return DEFAULT_MAIL_PREVIEW_LINES;
    const parsed = parseMailPreviewLines(raw);
    if (parsed === null) {
      Log.w('MAIL-UI', 'ERROR: the stored preview length is unknown - the default is used');
      return DEFAULT_MAIL_PREVIEW_LINES;
    }
    return parsed;
  } catch (err) {
    Log.w('MAIL-UI', `ERROR: the preview length could not be read - default used (${String(err)})`);
    return DEFAULT_MAIL_PREVIEW_LINES;
  }
}

/** The preview length of `userId` on this device. A pure read. */
export function mailPreviewLines(userId: string, store: Storage = localStorage): MailPreviewLines {
  return values.get(userId) ?? readStored(userId, store);
}

/** Sets the preview length of `userId` on this device. */
export function setMailPreviewLines(
  userId: string,
  lines: MailPreviewLines,
  store: Storage = localStorage
): void {
  Log.i('MAIL-UI', `the row preview is now ${lines} line(s)`);
  values.set(userId, lines);
  try {
    store.setItem(ACCOUNT_KEY.mailPreviewLines(userId), String(lines));
  } catch (err) {
    Log.w('MAIL-UI', `ERROR: the preview length could not be saved (${String(err)})`);
  }
}

/** Drops the in-memory value of `userId` (the account was erased): the next read finds the default. */
export function forgetMailPreviewLines(userId: string): void {
  Log.d('MAIL-UI', 'the in-memory preview length is forgotten');
  values.delete(userId);
}

/** Another tab wrote (or cleared) the storage: this document's copy is read again. */
function onStorageEvent(event: Pick<StorageEvent, 'key'>, store: Storage = localStorage): void {
  const prefix = ACCOUNT_KEY.mailPreviewLines('');
  if (event.key === null) {
    Log.d('MAIL-UI', 'the storage was cleared - the preview lengths are forgotten');
    values.clear();
    return;
  }
  if (!event.key.startsWith(prefix)) return;
  Log.d('MAIL-UI', 'the preview length changed in another tab - it is read again');
  const userId = event.key.slice(prefix.length);
  values.set(userId, readStored(userId, store));
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => onStorageEvent(event));
}
