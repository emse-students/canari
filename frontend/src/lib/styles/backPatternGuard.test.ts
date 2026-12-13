/**
 * THE BACK-PATTERN GUARD: a screen does not draw its own way back.
 *
 * WHY (owner, 2026-12-08, after reviewing every screen on web, Android and iOS): back was a
 * "Retour aux ..." text link here, a breadcrumb there, a hand-drawn arrow elsewhere, each on its own
 * rule. The decision: a SINGLE ARROW at the top left, no text, the page title beside it, everywhere;
 * the system back gesture or button does the same thing. `layout/PageHeader.svelte` is the only thing
 * that draws it (`backHref`, or the parent crumb of `crumbs`); THIS file is the test, the same
 * mandatory-component-plus-test mechanism as `controlsGuard.test.ts`.
 *
 * WHAT IT COUNTS: see `backPattern.ts` (hand-drawn left arrows, `data-back-link`, back text,
 * breadcrumbs) in any `.svelte` file outside `layout/PageHeader.svelte`.
 *
 * THE RATCHET, with the same drain plan the controls ratchet lacked (a ratchet with no plan to
 * drain it is not a convention, docs/wiki/decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md):
 * `backPatternRatchet.json` lists, per file, what it may still contain. A file not in it can never
 * gain a hand-made back; a listed one may not exceed its counts, and fails when it has FEWER until
 * the list is lowered:
 * `CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/backPatternGuard.test.ts`
 * rewrites it, refusing a number that went up or an entry that is new. The list only shrinks, and
 * the file is deleted when it is empty (docs/wiki/backlog.d/).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sourceFiles } from '../../test/sourceTree';
import {
  backControlsIn,
  isBackKey,
  totalBackControls,
  type BackPatternCounts,
} from './backPattern';

const RATCHET_PATH = resolve(import.meta.dirname, 'backPatternRatchet.json');

/** The component allowed to place the arrow. */
const HEADER = 'src/lib/components/layout/PageHeader.svelte';
/** The arrow itself, which the header and the search page place. */
const ARROW = 'src/lib/components/layout/BackArrow.svelte';

type Ratchet = Record<string, BackPatternCounts>;

const KINDS: (keyof BackPatternCounts)[] = ['arrow', 'link', 'text', 'crumb'];

function readRatchet(): Ratchet {
  return JSON.parse(readFileSync(RATCHET_PATH, 'utf8')) as Ratchet;
}

/** The hand-made backs of every screen file, by path; files with none are absent. */
function scan(): Ratchet {
  const found: Ratchet = {};
  for (const file of sourceFiles({ under: 'src', extensions: ['svelte'], tests: 'exclude' })) {
    if (file.path === HEADER || file.path === ARROW) continue;
    const counts = backControlsIn(file.text);
    if (totalBackControls(counts) > 0) found[file.path] = counts;
  }
  return found;
}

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

  it('counts a breadcrumb and a path', () => {
    expect(backControlsIn('<Breadcrumb crumbs={trail} />').crumb).toBe(2);
    expect(backControlsIn('<PageHeader crumbs={trail} />').crumb).toBe(1);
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

describe('the back-pattern ratchet', () => {
  const found = scan();

  it('reads the tree it thinks it is reading', () => {
    // A scan that walked nothing would pass every assertion below.
    expect(
      sourceFiles({ under: 'src', extensions: ['svelte'], tests: 'exclude' }).length
    ).toBeGreaterThan(300);
    expect(
      sourceFiles({ under: 'src', extensions: ['svelte'], tests: 'exclude' }).map((f) => f.path)
    ).toContain(HEADER);
  });

  it('rewrites the list downwards only, when asked', () => {
    if (process.env.CANARI_RATCHET_WRITE !== '1') return;
    const ratchet = readRatchet();
    const next: Ratchet = {};
    for (const [path, counts] of Object.entries(found)) {
      const old = ratchet[path];
      if (!old) throw new Error(`${path} is new: a file cannot be added to the ratchet`);
      for (const kind of KINDS) {
        if (counts[kind] > old[kind])
          throw new Error(`${path}: ${kind} went UP (${old[kind]} to ${counts[kind]})`);
      }
      next[path] = counts;
    }
    writeFileSync(RATCHET_PATH, `${JSON.stringify(next, null, 2)}\n`);
  });

  it('lets no file outside the list draw its own way back', () => {
    const ratchet = readRatchet();
    const offenders = Object.keys(found).filter((path) => !ratchet[path]);
    expect(
      offenders,
      'These files draw a back arrow, a back link, a "Retour" text or a breadcrumb by hand. Use ' +
        '<PageHeader backHref="<parent route>"> (docs/wiki/frontend/design-reference.md, "Back"). ' +
        'The ratchet is not a place to add a file.'
    ).toEqual([]);
  });

  it('lets no listed file gain a hand-made back', () => {
    const ratchet = readRatchet();
    const grown = Object.entries(found)
      .filter(([path]) => ratchet[path])
      .flatMap(([path, counts]) =>
        KINDS.filter((kind) => counts[kind] > ratchet[path][kind]).map(
          (kind) => `${path}: ${kind} ${ratchet[path][kind]} -> ${counts[kind]}`
        )
      );
    expect(grown).toEqual([]);
  });

  it('has been lowered to what the tree now holds', () => {
    const ratchet = readRatchet();
    const stale = Object.entries(ratchet)
      .filter(([path, allowed]) => {
        const counts = found[path] ?? { arrow: 0, link: 0, text: 0, crumb: 0 };
        return KINDS.some((kind) => counts[kind] < allowed[kind]);
      })
      .map(([path]) => path);
    expect(
      stale,
      'Fewer hand-made backs than recorded: lower the list with CANARI_RATCHET_WRITE=1 (it only ever goes down).'
    ).toEqual([]);
  });
});
