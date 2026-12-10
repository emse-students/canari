/**
 * The two pieces of the SENT html that the quote (`mailCompose.ts`) and the markdown body
 * (`mailMarkdown.ts`) share. A leaf module, so neither imports the other (an import cycle between
 * mail modules already cost a bug once).
 */

/** Text made safe to place in HTML. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * The left bar of a quote, INLINE: mail clients ignore a stylesheet and classes, and these are the
 * values Gmail itself writes (`margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex`), so
 * Gmail, Apple Mail and Outlook all draw the same bar. The one place a raw colour and unit belong:
 * this string is sent, never rendered by the app's own stylesheet.
 */
export const BAR_STYLE = 'margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex';
