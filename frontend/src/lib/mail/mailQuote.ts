/**
 * THE QUOTED HISTORY OF A MAIL, FOUND (owner, 2026-12-10, docs/wiki/mail-thread-layout.md).
 *
 * An opened message keeps what it answers behind a "..." toggle. This is the ONE detector, for plain
 * text (`> ` lines, "----- Mail original -----" blocks, the "On ... wrote:" line above them) and for
 * HTML (`gmail_quote`, `blockquote`, Outlook's reply header). It only HIDES: the toggle shows it all,
 * and a message that is nothing but a quote is shown whole, so nothing is ever lost to it.
 */
import { Log } from '$lib/utils/Log';

/** A line that opens a quoted block by itself: Zimbra, Outlook and Thunderbird separators. */
const SEPARATOR =
  /^\s*-{2,}\s*(mail original|message d'origine|original message|forwarded message|message transf[ée]r[ée]|message original)\s*-{2,}\s*$/i;

/** "Le ... a écrit :" / "On ... wrote:" - the attribution line above a quote. */
const ATTRIBUTION = /^\s*(le\b.{3,200}a\s+[ée]crit\s*:|on\b.{3,200}wrote\s*:)\s*$/i;

const isQuoteLine = (line: string) => /^\s*>/.test(line);

/**
 * `text` split into what the author wrote and the quoted history after it. `quoted` is empty when
 * there is none, when the text is ALL quote, or when the author answered between the quoted lines
 * (an interleaved reply is never folded away).
 */
export function splitQuotedText(text: string): { visible: string; quoted: string } {
  const lines = text.split('\n');
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (SEPARATOR.test(lines[i])) {
      start = i;
      break;
    }
    if (isQuoteLine(lines[i])) {
      start = i;
      break;
    }
  }
  if (start < 0) return { visible: text, quoted: '' };

  if (isQuoteLine(lines[start])) {
    // An interleaved answer: some written line follows a blank line that follows a quote line.
    let sawQuote = false;
    let sawBlankAfterQuote = false;
    for (let i = start; i < lines.length; i++) {
      const line = lines[i];
      if (isQuoteLine(line)) {
        sawQuote = true;
        sawBlankAfterQuote = false;
      } else if (line.trim() === '') {
        if (sawQuote) sawBlankAfterQuote = true;
      } else if (sawQuote && sawBlankAfterQuote) {
        Log.d('MAIL-UI', 'quote kept open: the author answered between the quoted lines');
        return { visible: text, quoted: '' };
      }
    }
  }

  // The attribution line (and the blank lines) just above the quote belong to it.
  let from = start;
  while (from > 0 && lines[from - 1].trim() === '') from--;
  if (from > 0 && ATTRIBUTION.test(lines[from - 1])) from--;
  else from = start;

  const visible = lines.slice(0, from).join('\n').trimEnd();
  if (visible.trim() === '') {
    Log.d('MAIL-UI', 'quote kept open: the message is nothing but a quote');
    return { visible: text, quoted: '' };
  }
  return { visible, quoted: lines.slice(from).join('\n').trim() };
}

/** Elements that are a quote by themselves, outermost first in document order. */
const QUOTE_SELECTOR =
  '.gmail_quote, blockquote[type="cite"], blockquote, #divRplyFwdMsg, #appendonsend';
/** Outlook puts the quote AFTER its marker, as siblings. */
const OUTLOOK_MARKERS = new Set(['divRplyFwdMsg', 'appendonsend']);

/**
 * `html` without its quoted history. `quoted` tells whether something was removed; when the author's
 * part would be empty (no text, no image) the html is returned whole and `quoted` is false.
 */
export function splitQuotedHtml(html: string): { visible: string; quoted: boolean } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const found = [...doc.querySelectorAll(QUOTE_SELECTOR)];
  // Only the outermost: a blockquote inside a gmail_quote goes with it.
  const outer = found.filter((el) => !found.some((other) => other !== el && other.contains(el)));
  if (outer.length === 0) return { visible: html, quoted: false };
  for (const el of outer) {
    if (OUTLOOK_MARKERS.has(el.id)) {
      while (el.nextSibling) el.nextSibling.remove();
      // Outlook's rule above the header.
      if (el.previousElementSibling?.tagName === 'HR') el.previousElementSibling.remove();
    }
    el.remove();
  }
  const body = doc.body;
  const hasContent = (body.textContent ?? '').trim() !== '' || body.querySelector('img') !== null;
  if (!hasContent) {
    Log.d('MAIL-UI', 'html quote kept open: the message is nothing but a quote');
    return { visible: html, quoted: false };
  }
  return { visible: doc.documentElement.outerHTML, quoted: true };
}
