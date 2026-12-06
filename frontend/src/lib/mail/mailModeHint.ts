import { MAIL_MODES, type MailMode } from '$lib/utils/appVersion';

/**
 * Where this device keeps the server's Mail switch as it last HEARD it from a LIVE `/api/version`
 * answer: a typed record, `{ v: 1, mode }`. A HINT, never an authority - it only lets the Mail tab
 * and the sealed copy of the mailbox show on a cold start that has no network, where no answer can
 * come (docs/wiki/mail-client.md, "the tab offline"). The first live answer corrects it, and
 * a correction is logged by the caller as an accusation.
 */
export const MAIL_MODE_HINT_KEY = 'canari.mail.mode.hint';

/** Parses the stored record; anything else (absent, torn, another shape or version) is `null`. */
export function parseMailModeHint(raw: string | null): MailMode | null {
  if (!raw) return null;
  try {
    const obj: unknown = JSON.parse(raw);
    if (typeof obj !== 'object' || obj === null) return null;
    const rec = obj as { v?: unknown; mode?: unknown };
    if (rec.v !== 1) return null;
    return MAIL_MODES.find((mode) => mode === rec.mode) ?? null;
  } catch (e) {
    console.warn(`[MAIL] the stored mail-mode hint is unreadable and ignored: ${String(e)}`);
    return null;
  }
}

/** The switch this device last heard live, or `null` when it never did (or the storage fails). */
export function readMailModeHint(storage: Storage = localStorage): MailMode | null {
  try {
    return parseMailModeHint(storage.getItem(MAIL_MODE_HINT_KEY));
  } catch (e) {
    console.warn(`[MAIL] the mail-mode hint could not be read: ${String(e)}`);
    return null;
  }
}

/** Records the switch a live answer gave. A storage failure is logged and costs only the hint. */
export function writeMailModeHint(mode: MailMode, storage: Storage = localStorage): void {
  try {
    storage.setItem(MAIL_MODE_HINT_KEY, JSON.stringify({ v: 1, mode }));
  } catch (e) {
    console.warn(`[MAIL] the mail-mode hint could not be stored: ${String(e)}`);
  }
}
