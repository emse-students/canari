/**
 * THE BACK-PATTERN GUARD: a screen does not draw its own way back. ABSOLUTE since the ratchet was
 * drained (2026-12-22): no list, no exemption but the two components below.
 *
 * WHY (owner, 2026-12-08, after reviewing every screen on web, Android and iOS): back was a
 * "Retour aux ..." text link here, a breadcrumb there, a hand-drawn arrow elsewhere, each on its own
 * rule. The decision: a SINGLE ARROW at the top left, no text, the page title beside it, everywhere;
 * the system back gesture or button does the same thing. `layout/BackArrow.svelte` is the only thing
 * that draws it: as a link to the parent route (`PageHeader`'s `backHref`, or the parent crumb of
 * `crumbs`), or as a step-back button (`onclick`) in a sheet, a viewer, a wizard step or a chat
 * pane. THIS file is the test, the same mandatory-component-plus-test mechanism as
 * `controlsGuard.test.ts`.
 *
 * WHAT IT COUNTS: see `backPattern.ts` (hand-drawn left arrows beside a back signal,
 * `data-back-link`, back text, a hand-drawn path) in any `.svelte` file outside `BackArrow`,
 * `PageHeader` and `Breadcrumb`. A control that says "go to X" and is not a way BACK (a terminal
 * state's call to action, a wizard's previous step) names its message `..._open_...` or
 * `..._previous_step`, never `..._back`: the key is the declaration.
 */
import { describe, expect, it } from 'vitest';
import { sourceFiles } from '../../test/sourceTree';
import { backControlsIn, isBackKey, totalBackControls } from './backPattern';

/** The components allowed to place the arrow, and the one that draws a path. */
const ALLOWED = new Set([
  'src/lib/components/layout/PageHeader.svelte',
  'src/lib/components/layout/BackArrow.svelte',
  'src/lib/components/navigation/Breadcrumb.svelte',
]);

describe('backControlsIn', () => {
  it('counts a hand-drawn arrow beside a back message, and a back link', () => {
    const counts = backControlsIn(
      '<a href="/x" data-back-link><ArrowLeft size={16} /></a>' +
        '<button aria-label={m.chat_back_label()}><ChevronLeft /></button>'
    );
    expect(counts).toEqual({ arrow: 2, link: 1, text: 0, crumb: 0 });
  });

  it('does not take a previous-day chevron for a back arrow', () => {
    expect(totalBackControls(backControlsIn('<button><ChevronLeft size={20} /></button>'))).toBe(0);
  });

  it('counts back TEXT, a literal "Retour" too, and not an accessible name', () => {
    expect(backControlsIn('<a href="/x">{m.carte_back_to_list()}</a>').text).toBe(1);
    expect(backControlsIn('<a href="/x">\n  {m.common_back()}\n</a>').text).toBe(1);
    expect(backControlsIn('<a href="/x">Retour aux cartes</a>').text).toBe(1);
    expect(backControlsIn('<a aria-label={m.common_back()} href="/x"></a>').text).toBe(0);
  });

  it('counts a hand-drawn path, not the components that draw one', () => {
    expect(backControlsIn('<nav data-breadcrumb><a href="/x">x</a></nav>').crumb).toBe(1);
    expect(backControlsIn('<BackArrow href="/x" data-breadcrumb-back label="x" />').crumb).toBe(0);
    expect(backControlsIn('<Breadcrumb crumbs={trail} />').crumb).toBe(0);
    expect(backControlsIn('<PageHeader crumbs={trail} />').crumb).toBe(0);
  });

  it('counts a hand-made back arrow written as a bare button, and not a BackArrow', () => {
    expect(
      totalBackControls(
        backControlsIn(
          '<Button onclick={back} aria-label={m.chat_back_label()}><ChevronLeft /></Button>'
        )
      )
    ).toBe(1);
    expect(
      totalBackControls(backControlsIn('<BackArrow onclick={back} label={m.chat_back_label()} />'))
    ).toBe(0);
  });

  it('is not tripped by a comment describing the rule', () => {
    expect(
      totalBackControls(
        backControlsIn('<!-- <Breadcrumb data-back-link> -->\n<script>\n// crumbs=\n</script>')
      )
    ).toBe(0);
  });

  it('tells "back" from backup, backlog and follow-back', () => {
    expect(isBackKey('common_back')).toBe(true);
    expect(isBackKey('post_back_to_feed')).toBe(true);
    expect(isBackKey('profile_backup_heading')).toBe(false);
    expect(isBackKey('live_backlog')).toBe(false);
    expect(isBackKey('follow_back_btn')).toBe(false);
  });
});

describe('the back-pattern guard', () => {
  const files = sourceFiles({ under: 'src', extensions: ['svelte'], tests: 'exclude' });

  it('reads the tree it thinks it is reading', () => {
    // A scan that walked nothing would pass the assertion below.
    expect(files.length).toBeGreaterThan(300);
    for (const path of ALLOWED) expect(files.map((f) => f.path)).toContain(path);
  });

  it('lets no screen draw its own way back', () => {
    const offenders = files
      .filter((file) => !ALLOWED.has(file.path))
      .map((file) => ({ path: file.path, counts: backControlsIn(file.text) }))
      .filter(({ counts }) => totalBackControls(counts) > 0)
      .map(({ path, counts }) => `${path}: ${JSON.stringify(counts)}`);
    expect(
      offenders,
      'These files draw a back arrow, a back link, a "Retour" text or a path by hand. Use ' +
        '<PageHeader backHref="<parent route>"> or <BackArrow href|onclick label> ' +
        '(docs/wiki/frontend/design-reference.md, "Back"). There is no list to add a file to.'
    ).toEqual([]);
  });
});
