/**
 * THE SCANNER BEHIND THE BACK-PATTERN GUARD (`backPatternGuard.test.ts`): which hand-made back
 * controls does a Svelte file contain.
 *
 * Back is ONE thing (owner, 2026-12-08): the arrow of `layout/PageHeader.svelte`, at the left of the
 * title, with no text. Everything else that says "go back" is counted here:
 *
 *  - `arrow`: a left arrow or chevron element (`<ArrowLeft`, `<ChevronLeft`) in a file that also
 *    names a back message or a back link, i.e. a hand-drawn back control. A left chevron in a file
 *    that says nothing about "back" (a day strip's previous day, a carousel) is not one;
 *  - `link`: a `data-back-link` attribute written in markup instead of by the header;
 *  - `text`: a back message rendered as TEXT ("Retour aux ..."), or a literal "Retour". The same
 *    message used as an `aria-label` or `title` is the arrow's accessible name and is fine;
 *  - `crumb`: a hand-drawn path (`data-breadcrumb` written in markup). `navigation/Breadcrumb.svelte`
 *    is the one path component and its arrow is `layout/BackArrow.svelte`; `<Breadcrumb>` and the
 *    `crumbs` prop of `PageHeader` are the sanctioned way to give a page its path, not a copy.
 *
 * Test-only: no runtime code reads its own source.
 */
import { withoutAnyComments } from './markupSources';

/** What was found in one file. */
export interface BackPatternCounts {
  arrow: number;
  link: number;
  text: number;
  crumb: number;
}

/** Messages with a `back` segment that are NOT "go back": "follow back", "call back", a background. */
const NOT_A_BACK_KEY = new Set([
  'follow_back_btn',
  'follow_back_named',
  'chat_system_call_back',
  'carte_panel_back',
  'connection_back_label',
]);

/** Whether a Paraglide message key names a "back" (a segment `back`, not `backup` or `backlog`). */
export function isBackKey(key: string): boolean {
  return !NOT_A_BACK_KEY.has(key) && key.split('_').includes('back');
}

/** The left arrows a file draws. */
const LEFT_ARROW = /<(?:ArrowLeft|ChevronLeft|MoveLeft|CircleArrowLeft)(?=[\s/>])/g;

/** How many characters apart a back signal and a left arrow may be to be one control. */
const NEAR = 500;

/** A message call, with what comes right before it (to tell text from an attribute value). */
const MESSAGE_CALL = /(^|[^\w.])(\{)?m\.(\w+)\(/g;

/** Counts the hand-made back controls in one file's text. */
export function backControlsIn(text: string): BackPatternCounts {
  const source = withoutAnyComments(text);
  const counts: BackPatternCounts = { arrow: 0, link: 0, text: 0, crumb: 0 };

  counts.link = (source.match(/\bdata-back-link\b/g) ?? []).length;
  counts.crumb = (source.match(/\bdata-breadcrumb\b(?!-)/g) ?? []).length;

  /** Where the file says "back": a back link, `history.back()`, or a back message. */
  const signals: number[] = [];
  for (const match of source.matchAll(/\bdata-back-link\b|\bhistory\.back\(/g)) {
    signals.push(match.index);
  }
  for (const match of source.matchAll(MESSAGE_CALL)) {
    if (!isBackKey(match[3])) continue;
    signals.push(match.index);
    // `{m.key()}` straight after `>` or a space is text; after `=` it is an attribute value.
    if (match[2] && !match[1].includes('=')) counts.text += 1;
  }
  counts.text += (source.match(/>\s*Retour\b/g) ?? []).length;

  // An arrow is a BACK arrow when the file says "back" right beside it; a previous-month chevron
  // thirty lines away from an unrelated back label is not.
  for (const arrow of source.matchAll(LEFT_ARROW)) {
    if (signals.some((at) => Math.abs(at - arrow.index) <= NEAR)) counts.arrow += 1;
  }
  return counts;
}

/** The total of one file's counts. */
export function totalBackControls(counts: BackPatternCounts): number {
  return counts.arrow + counts.link + counts.text + counts.crumb;
}
