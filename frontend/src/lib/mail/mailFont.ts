import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import type { MailFont } from './mailTypes';

/**
 * THE TYPEFACE OF A SENT MAIL, PICKED IN THE COMPOSER (owner, 2026-12-08: "pouvoir choisir la police
 * d'ecriture (celle de base, celle de Canari etc)").
 *
 * Only a `font-family` STACK is ever sent, on the outer wrapper of the HTML half, never a font file:
 * most mail clients do not load web fonts, so "canari" is the app's stack with fallbacks and the
 * composer says so. `default` ("System") sets nothing at all, the reader's client draws its own.
 * THE COMPOSER STARTS ON `canari` (owner, 2026-12-16: "par defaut, on peut mettre la police Canari
 * finalement"), but an untouched default sends NO font (`mailFontPicked`): only a choice the reader
 * made reaches the recipient. The choice is kept per account on this device and erased with the
 * mailbox (D8, `mailLocalData.ts`).
 */

/** The font a composer opens on when the account never picked one. */
export const DEFAULT_MAIL_FONT: MailFont = 'canari';

/** What the editing surface draws for `default`, which sends no stack: the system's own face. */
const SYSTEM_EDITOR_STACK = 'system-ui, sans-serif';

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

/**
 * The `font-family` the EDITING SURFACE (textarea, preview) draws: the stack of the choice, the
 * system face for `default`. A textarea draws its own font unless told, so it is set on it directly.
 */
export function mailEditorFontStack(font: MailFont | undefined): string {
  return mailFontStack(font) ?? SYSTEM_EDITOR_STACK;
}

/** `value` as a choice, `null` when it is none (a stale or hand-edited storage value). */
export function asMailFont(value: unknown): MailFont | null {
  return MAIL_FONTS.includes(value as MailFont) ? (value as MailFont) : null;
}

/** The typeface `userId` picked on this device, `canari` when none or unreadable. */
export function readMailFont(userId: string, store: Storage = localStorage): MailFont {
  try {
    const raw = store.getItem(ACCOUNT_KEY.mailComposeFont(userId));
    if (raw === null) return DEFAULT_MAIL_FONT;
    const font = asMailFont(raw);
    if (font) return font;
    Log.w('MAIL-FONT', 'the stored typeface is not a known choice - using the default');
  } catch (err) {
    Log.w(
      'MAIL-FONT',
      `ERROR: the typeface could not be read - using the default (${String(err)})`
    );
  }
  return DEFAULT_MAIL_FONT;
}

/** Whether `userId` made a choice on this device: only then does a plain mail carry a font. */
export function mailFontPicked(userId: string, store: Storage = localStorage): boolean {
  try {
    return asMailFont(store.getItem(ACCOUNT_KEY.mailComposeFont(userId))) !== null;
  } catch (err) {
    Log.w('MAIL-FONT', `ERROR: the typeface choice could not be read (${String(err)})`);
    return false;
  }
}

/** Keeps `font` as `userId`'s choice (every choice, `default` included, is a choice). */
export function writeMailFont(userId: string, font: MailFont, store: Storage = localStorage): void {
  Log.d('MAIL-FONT', `typeface set to ${font}`);
  try {
    store.setItem(ACCOUNT_KEY.mailComposeFont(userId), font);
  } catch (err) {
    Log.w('MAIL-FONT', `ERROR: the typeface could not be kept (${String(err)})`);
  }
}

/** A font stack as compared across serialisers: lower case, no space, one quote style. */
function normalisedStack(stack: string): string {
  return decodeStyleEntities(stack).replace(/"/g, "'").replace(/\s+/g, '').toLowerCase();
}

/** The quote entities a serialiser may write inside a `style` attribute. */
function decodeStyleEntities(value: string): string {
  return value.replace(/&#0*39;|&apos;/gi, "'").replace(/&quot;|&#0*34;/gi, '"');
}

/**
 * The typeface a saved HTML body was written in: the stack `composeSent` puts on the outer wrapper
 * (`<div style="font-family:...">`), read back from the draft so a resumed draft keeps its font.
 * `default` when the body names none or a stack this app did not write (another client's draft).
 */
export function fontOfHtml(html: string | null): MailFont {
  if (!html) return 'default';
  const found = /^\s*<div\s+style=(?:"([^"]*)"|'([^']*)')/i.exec(html);
  // Entities first: an encoded quote (`&#39;`) holds a semicolon that would cut the declaration short.
  const style = decodeStyleEntities(found?.[1] ?? found?.[2] ?? '');
  const family = /font-family\s*:\s*([^;]*)/i.exec(style)?.[1];
  if (!family) return 'default';
  const wanted = normalisedStack(family);
  for (const [font, stack] of Object.entries(MAIL_FONT_STACKS)) {
    if (normalisedStack(stack) === wanted) return font as MailFont;
  }
  Log.d('MAIL-FONT', 'a draft names a typeface stack this app did not write - using the default');
  return 'default';
}
