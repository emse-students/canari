import { Log } from '$lib/utils/Log';

/**
 * THE FORMATTING BAR OF THE MAIL COMPOSER, AS PURE TEXT EDITS (owner, 2026-12-08). Each button writes
 * the app's markdown into the textarea around the selection and returns the new text and selection;
 * the component only applies them. Nothing here knows the DOM, so every edit is a table row in the test.
 */

/** The buttons of the bar. */
export type MailFormat = 'bold' | 'italic' | 'list' | 'link' | 'quote' | 'code';

/** The text after an edit, and the selection to restore in it. */
export interface FormatEdit {
  text: string;
  start: number;
  end: number;
}

/** The address a new link starts with: selected after the edit, so typing replaces it. */
const LINK_PLACEHOLDER = 'https://';

/** `text` with `marker` around `[start, end)`, the selection kept on what was wrapped. */
function wrap(text: string, start: number, end: number, marker: string): FormatEdit {
  const out = `${text.slice(0, start)}${marker}${text.slice(start, end)}${marker}${text.slice(end)}`;
  return { text: out, start: start + marker.length, end: end + marker.length };
}

/**
 * Prefixes every line touched by the selection with `prefix`, or removes it when they all carry it
 * already (a second press undoes the first). The selection grows to the changed lines.
 */
function prefixLines(text: string, start: number, end: number, prefix: string): FormatEdit {
  const from = text.lastIndexOf('\n', start - 1) + 1;
  const nl = text.indexOf('\n', end);
  const to = nl === -1 ? text.length : nl;
  const lines = text.slice(from, to).split('\n');
  const all = lines.every((line) => line.startsWith(prefix));
  const changed = lines.map((line) => (all ? line.slice(prefix.length) : `${prefix}${line}`));
  const block = changed.join('\n');
  return {
    text: `${text.slice(0, from)}${block}${text.slice(to)}`,
    start: from,
    end: from + block.length,
  };
}

/**
 * The edit `format` makes to `text` for the selection `[start, end)` (an empty one is the cursor).
 * Inline marks wrap the selection, or sit around the cursor; a list and a quote prefix whole lines;
 * a link keeps the selection as its label and selects the address to type; code is inline, or a
 * fence when the selection spans lines.
 */
export function applyMailFormat(
  text: string,
  start: number,
  end: number,
  format: MailFormat
): FormatEdit {
  Log.d('MAIL-FORMAT-BAR', `applying ${format} to a selection of ${end - start} characters`);
  switch (format) {
    case 'bold':
      return wrap(text, start, end, '**');
    case 'italic':
      return wrap(text, start, end, '*');
    case 'list':
      return prefixLines(text, start, end, '- ');
    case 'quote':
      return prefixLines(text, start, end, '> ');
    case 'code': {
      if (!text.slice(start, end).includes('\n')) return wrap(text, start, end, '`');
      const out = `${text.slice(0, start)}\`\`\`\n${text.slice(start, end)}\n\`\`\`${text.slice(end)}`;
      return { text: out, start: start + 4, end: end + 4 };
    }
    case 'link': {
      const label = text.slice(start, end);
      const out = `${text.slice(0, start)}[${label}](${LINK_PLACEHOLDER})${text.slice(end)}`;
      const urlStart = start + label.length + 3;
      return { text: out, start: urlStart, end: urlStart + LINK_PLACEHOLDER.length };
    }
  }
}
