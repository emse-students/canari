import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import type { MailFont } from './mailTypes';

/**
 * THE TYPEFACE OF A SENT MAIL, PICKED IN THE COMPOSER (owner, 2026-12-08: "pouvoir choisir la police
 * d'ecriture (celle de base, celle de Canari etc)").
 *
 * Only a `font-family` STACK is ever sent, on the outer wrapper of the HTML half, never a font file:
 * most mail clients do not load web fonts, so "canari" is the app's stack with fallbacks and the
 * composer says so. `default` sets nothing at all, the reader's client draws its own. The choice is
 * kept per account on this device and erased with the mailbox (D8, `mailLocalData.ts`).
 */

/** Every choice, in the order the picker lists them. */
export const MAIL_FONTS: readonly MailFont[] = ['default', 'canari', 'sans', 'serif', 'mono'];

/**
 * The CSS stack of each choice (`default` has none). A raw font list belongs here: it is sent inline,
 * never rendered by the app's stylesheet. `canari` mirrors `--font-body` of `app.css` (a test reads
 * both) with `Arial` added as the last named fallback.
 */
export const MAIL_FONT_STACKS: Record<Exclude<MailFont, 'default'>, string> = {
  canari: "'Nunito Variable', 'Nunito', 'Segoe UI', 'Inter', 'Avenir Next', Arial, sans-serif",
  sans: 'Arial, Helvetica, sans-serif',
  serif: "Georgia, 'Times New Roman', serif",
  mono: "'Courier New', Courier, monospace",
};

/** The `font-family` value of `font`, or `null` when it sets none. */
export function mailFontStack(font: MailFont | undefined): string | null {
  return font && font !== 'default' ? MAIL_FONT_STACKS[font] : null;
}

/** `value` as a choice, `null` when it is none (a stale or hand-edited storage value). */
export function asMailFont(value: unknown): MailFont | null {
  return MAIL_FONTS.includes(value as MailFont) ? (value as MailFont) : null;
}

/** The typeface `userId` picked on this device, `default` when none or unreadable. */
export function readMailFont(userId: string, store: Storage = localStorage): MailFont {
  try {
    const raw = store.getItem(ACCOUNT_KEY.mailComposeFont(userId));
    if (raw === null) return 'default';
    const font = asMailFont(raw);
    if (font) return font;
    Log.w('MAIL-FONT', 'the stored typeface is not a known choice - using the default');
  } catch (err) {
    Log.w(
      'MAIL-FONT',
      `ERROR: the typeface could not be read - using the default (${String(err)})`
    );
  }
  return 'default';
}

/** Keeps `font` as `userId`'s choice; `default` removes the key, so nothing stays for nothing. */
export function writeMailFont(userId: string, font: MailFont, store: Storage = localStorage): void {
  Log.d('MAIL-FONT', `typeface set to ${font}`);
  try {
    if (font === 'default') store.removeItem(ACCOUNT_KEY.mailComposeFont(userId));
    else store.setItem(ACCOUNT_KEY.mailComposeFont(userId), font);
  } catch (err) {
    Log.w('MAIL-FONT', `ERROR: the typeface could not be kept (${String(err)})`);
  }
}
