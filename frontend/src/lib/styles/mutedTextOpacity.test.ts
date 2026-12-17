/**
 * MUTED TEXT IS NEVER FADED FURTHER (the dark-mode pass, owner 2026-12-09).
 *
 * `--text-muted` is already the faintest text the app owns: #63666a on white is 5.8:1 and #b0b3b8
 * on the dark panel is 8.7:1. `text-text-muted/50` takes that to about 2.3:1 (light) and 4.2:1
 * (dark): subtitles, dates and ids that "are almost invisible in dark mode" are exactly this, and
 * nothing reported them because the class compiles and looks deliberate in the diff.
 *
 * So a TEXT element (a lowercase HTML tag; a capitalised component is an icon or a widget that owns
 * its own contrast rule) may not carry `text-text-muted/NN`. `placeholder:text-text-muted/NN` is
 * the one place a field's hint may fade, and `darkContrast.test.ts` holds that against 3:1.
 * A file that must keep one is listed BY COUNT with its reason, and a listed file that no longer
 * has one fails, so the list can only shrink.
 */
import { describe, expect, it } from 'vitest';
import { withoutAnyComments } from './markupSources';
import { shippedSources } from './markupTree';
import { relativeTo } from '../../test/sourceTree';

/** An opening tag of a lowercase HTML element up to the next `<` or `>`: the two alternatives never match the same character (`[^<>{]` vs `{...}`), so no backtracking (CodeQL js/redos). */
const HTML_TAG = /<[a-z][\w-]*\b(?:[^<>{]|\{[^}]*\})*/g;
/** The faded-muted class, not `placeholder:` (nor any variant that already names its own state). */
const FADED_CLASS = /(?<![\w:-])text-text-muted\/\d+/g;

/** How many faded muted classes sit on a lowercase HTML tag (a capitalised component is an icon or a widget). */
function fadedOnHtmlTags(text: string): number {
  let n = 0;
  for (const tag of text.matchAll(HTML_TAG)) n += tag[0].match(FADED_CLASS)?.length ?? 0;
  return n;
}

const ALLOWED: Record<string, { count: number; why: string }> = {
  'lib/components/shared/MentionComposerInput.svelte': {
    count: 1,
    why: 'the composer placeholder span, held at 60% like the textarea one in app.css',
  },
  'lib/components/shared/PermissionGrid.svelte': {
    count: 1,
    why: 'the unset state of a tri-state toggle, a glyph button (3:1 applies), not text',
  },
  'lib/components/bookings/booker/SpaceBanner.svelte': {
    count: 1,
    why: 'the placeholder tile of a space with no picture: a decorative icon, aria-hidden',
  },
  'lib/components/forms/FormBuilder.svelte': {
    count: 3,
    why: 'form builder pages are in a pull request of their own (#5002); migrate with them',
  },
  'lib/components/forms/FormsManagerList.svelte': {
    count: 1,
    why: 'form pages are in a pull request of their own (#5002); migrate with them',
  },
  'lib/components/forms/FormSubmissionsTable.svelte': {
    count: 3,
    why: 'form pages are in a pull request of their own (#5002); migrate with them',
  },
  'routes/admin/moderation/+page.svelte': {
    count: 10,
    why: 'admin pages are in a pull request of their own (#5001); migrate with them',
  },
};

function found(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { path, text } of shippedSources('src')) {
    const n = fadedOnHtmlTags(withoutAnyComments(text));
    if (n > 0) out[relativeTo(path, 'src')] = n;
  }
  return out;
}

describe('muted text is not faded', () => {
  it('matches a faded text element and nothing else', () => {
    const hit = fadedOnHtmlTags;
    expect(hit('<p class="text-text-muted/70 text-xs">x</p>')).toBe(1);
    expect(hit('<span class="a {b ? 1 : 2} text-text-muted/50">x</span>')).toBe(1);
    expect(hit('<ImagePlus class="text-text-muted/60" />')).toBe(0);
    expect(hit('<input class="placeholder:text-text-muted/50" />')).toBe(0);
    expect(hit('<p class="hover:text-text-muted text-text-muted">x</p>')).toBe(0);
  });

  it('appears only where ALLOWED says, by count', () => {
    const expected = Object.fromEntries(Object.entries(ALLOWED).map(([f, e]) => [f, e.count]));
    expect(found()).toEqual(expected);
    for (const entry of Object.values(ALLOWED)) expect(entry.why.length).toBeGreaterThan(20);
  });
});
