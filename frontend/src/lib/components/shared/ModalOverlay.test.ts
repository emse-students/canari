/**
 * NOBODY HAND-ROLLS A MODAL CONTAINER, AND THE COUNT IS WHY.
 *
 * The backlog row that asked for this named THREE duplicates. Converting them found SEVEN, in five
 * files: `AssociationDocumentManager` carries three byte-identical copies in one file, and
 * `ConfirmDialog` - the most complete of them, and the only one with safe-area padding or a working
 * Escape - was not on the list at all. Same shape as the width sweep's "a count of routes is not a
 * count of page columns": a sweep that counts FILES cannot see three copies inside one.
 *
 * **THEY WERE NOT SEVEN COPIES OF ONE DECISION.** Each had independently decided a different subset
 * of what a modal owes, and every gap was invisible on a desktop, where all seven look identical
 * when you open them:
 *
 * - `routes/admin/agenda` used a raw `z-50`, which is not a rung of the ladder in `app.css` - it
 *   lands between `--z-page-overlay` (40) and `--z-toast` (310), so a reject dialog opened
 *   UNDERNEATH a toast.
 * - `PollComposerModal` was not portalled, which is exactly the defect the user reported about the
 *   GIF picker on 2026-09-13. It is opened from the channel composer, near the root, so nobody had
 *   met it - a latent defect, not a working one.
 * - Only `ConfirmDialog` bound Escape, and only it padded for the home indicator.
 *
 * So the assertions below are about the PROPERTY, spread over a tree, not about one component's
 * render. A unit test that mounted `ModalOverlay` would have passed on every day the seven
 * disagreed, which is the same reason `associations/accent.test.ts` walks the tree.
 */
import { classValues } from '$lib/styles/classValues';
import { describe, it, expect } from 'vitest';
import { withoutAnyComments } from '$lib/styles/markupSources';
import { svelteSources } from '$lib/styles/markupTree';
import { readSource, relativeTo } from '../../../test/sourceTree';

const dir = 'src';
const code = (path: string) => withoutAnyComments(readSource(path));
// The tree comes from the run's source snapshot (no disk walk), filtered once here.
const markup = svelteSources(dir).map(({ path, text }) => ({
  file: path,
  body: withoutAnyComments(text),
}));

/** The overlay itself, and the two full-page surfaces that are deliberately NOT modals. */
const OVERLAY = `${dir}/lib/components/shared/ModalOverlay.svelte`;
/**
 * AN ALLOWLIST, NAMED, WITH A REASON EACH - never a denylist.
 *
 * `CallOverlay` is the call itself, opaque and `flex-col`, and it replaces the page rather than
 * sitting over it. `FullScreenViewer` is a media viewer with its own pinch-zoom touch handling.
 * Neither is a panel centred on a scrim, and folding either into `ModalOverlay` would be the
 * call-sites error in CSS: the same markup does not make them the same thing.
 */
const NOT_MODALS = [
  `${dir}/lib/components/chat/CallOverlay.svelte`,
  `${dir}/lib/components/shared/FullScreenViewer.svelte`,
];

/** A panel CENTRED on a full-viewport plate - which is what "a modal" means in markup. */
const centresAPanel = (body: string, file = 'planted') =>
  classValues(body, file).some((value) => /\bfixed inset-0\b.*\bjustify-center\b/.test(value));

describe('one overlay for every modal', () => {
  it('reads the tree it thinks it does: the overlay and both non-modals are in the scan', () => {
    const files = markup.map(({ file }) => file);
    expect(files).toContain(OVERLAY);
    for (const notModal of NOT_MODALS) expect(files).toContain(notModal);
  });

  it('is the only thing that centres a panel on a full-viewport plate', () => {
    const offenders = markup
      .filter(({ file }) => file !== OVERLAY && !NOT_MODALS.includes(file))
      .filter(({ file, body }) => centresAPanel(body, file))
      .map(({ file }) => relativeTo(file, dir));

    expect(
      offenders,
      'These hand-roll a modal container. Seven did, and no two agreed on the layer, the portal, ' +
        'Escape or the safe area - use <ModalOverlay>: ' +
        offenders.join(', ')
    ).toEqual([]);
  });

  it('sees the shape it forbids, so it is not a pattern that matches nothing', () => {
    // A predicate never shown a positive is a predicate nobody has tested. This is `admin/agenda`'s
    // old root, character for character.
    expect(
      centresAPanel(
        '<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">'
      )
    ).toBe(true);
    // The same root written as an array, which the `class="..."` reader could not see.
    expect(
      centresAPanel("<div class={['fixed inset-0 z-50 flex', { 'justify-center': open }]}>")
    ).toBe(true);
    // And a scrim behind a drawer is NOT a modal container - it centres nothing. Five of those stay
    // hand-written on purpose; merging them would be the call-sites error in CSS.
    expect(centresAPanel('<div class="fixed inset-0 z-(--z-nav-scrim) bg-black/10">')).toBe(false);
  });

  it('names no rung: its z-index comes from the overlay stack, never a class', () => {
    const overlay = code(OVERLAY);

    // REGISTERED, NOT RUNG-NAMED (2026-11-13): the modal takes its depth from the open order.
    expect(overlay).toContain('useOverlayLayer');
    expect(overlay).toContain('style:z-index={layer.z}');
    expect(overlay).not.toMatch(/z-\(--z-/);
    // AND NO RAW NUMBER. `z-50` is how the agenda's dialog ended up under a toast.
    expect(classValues(overlay, OVERLAY).filter((value) => /\bz-\d+\b/.test(value))).toEqual([]);
  });

  it('keeps the click-to-close plate even when the scrim is not tinted', () => {
    // The user asked for the GIF picker's dark backdrop to go (2026-09-13, *"pas besoin de fond
    // fonce"*). `scrim={false}` drops the COLOUR; dropping the ELEMENT would take the only way to
    // dismiss a modal on a phone, where there is no Escape key. So the tint is conditional and the
    // plate is not.
    const overlay = code(OVERLAY);
    const plate = overlay.slice(overlay.indexOf('role="presentation"'));

    expect(plate).toContain('onclick=');
    // The tint is the only thing the flag may reach.
    expect(overlay).toMatch(/scrim[\s\S]{0,80}bg-black\/40/);
  });

  it('gives every modal an accessible name, because an unnamed dialog is announced as "dialog"', () => {
    const callers = markup.filter(({ body }) => /<ModalOverlay\b/.test(body));
    // The fusion is the point: if this ever reads a small number again, sites have been written by
    // hand instead.
    expect(callers.length).toBeGreaterThanOrEqual(5);

    // TWO THINGS THIS SPELLING HAD TO GET RIGHT, AND THE FIRST DRAFT MISSED BOTH.
    //
    // NOT `<ModalOverlay[^>]*label=`: a prop like `onClose={() => ...}` contains a `>`, which ends
    // that character class early and reports a labelled modal as unnamed.
    //
    // NOT `\blabel=` either: `\b` matches between the `-` and the `l` of `aria-label=`, so a panel
    // with any labelled input inside it satisfied the check. Deleting the real `label` left this
    // GREEN - caught by planting exactly that, which is the only way a vacuous predicate is ever
    // found. `(?<![\w-])` is what makes `aria-label` stop counting.
    const unnamed = callers
      .filter(({ body }) => {
        const tags = body.match(/<ModalOverlay\b/g)?.length ?? 0;
        const labelled = body.match(/<ModalOverlay\b[\s\S]{0,800}?(?<![\w-])label=/g)?.length ?? 0;
        return labelled < tags;
      })
      .map(({ file }) => relativeTo(file, dir));
    expect(unnamed, `these open a dialog with no accessible name: ${unnamed.join(', ')}`).toEqual(
      []
    );
  });
});

/**
 * A PANEL INSIDE `ModalOverlay` IS BOUND BY THE OVERLAY'S BOX, NEVER BY A RAW VIEWPORT FRACTION
 * (review of #3556, F5). The overlay pads its bottom by what the keyboard covers of the window
 * (`--keyboard-occlusion-bottom`, the Android app, whose WebView keeps its full height), so `vh` no
 * longer means "the room there is": the poll composer's `max-h-[85vh]` was 803 px in the 555 px left
 * above a Mi 9T keyboard and ran off the top. `min(85vh,100%)` keeps the fraction and adds the bound
 * - `100%` is the overlay's content box, keyboard and safe area already taken out.
 */
describe('a panel inside the overlay', () => {
  /** A height or max-height in a raw viewport unit, not bounded by `min(...,100%)`. */
  const rawViewportHeight = /\b(?:max-)?h-\[\d+(?:\.\d+)?(?:vh|dvh|svh|lvh)\]/;

  it('caps its height by the room the overlay leaves, not by the viewport', () => {
    const offenders = markup
      .filter(({ body }) => body.includes('<ModalOverlay'))
      .flatMap(({ file, body }) =>
        [...body.matchAll(/panelClass="([^"]*)"/g)]
          .filter((m) => rawViewportHeight.test(m[1]))
          .map(() => relativeTo(file, dir))
      );
    expect(offenders, `bound these by min(<n>vh,100%): ${offenders.join(', ')}`).toEqual([]);
  });

  it('sees the shape it forbids', () => {
    expect(rawViewportHeight.test('flex max-h-[85vh] w-full')).toBe(true);
    expect(rawViewportHeight.test('flex h-[70vh] w-full')).toBe(true);
    expect(rawViewportHeight.test('flex max-h-[min(85vh,100%)] w-full')).toBe(false);
  });
});
