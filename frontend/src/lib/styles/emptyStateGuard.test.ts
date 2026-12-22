/**
 * THE EMPTY-STATE GUARD: a screen does not draw its own "nothing here". ABSOLUTE since the ratchet
 * was drained (2026-12-22): no list, `shared/EmptyState.svelte` is the only file that may.
 *
 * WHY (owner, 2026-12-08, UI homogeneity item 5): every list drew its own empty block, and the
 * payment success and cancel pages reused the 404's red cross, so a successful payment looked like an
 * error. `shared/EmptyState.svelte` is the one component (with a `success`, a `cancelled` and an
 * `error` tone, each with its own glyph); THIS file is the test. What it counts is `emptyBlock.ts`.
 */
import { describe, expect, it } from 'vitest';
import { sourceFiles } from '../../test/sourceTree';
import { emptyBlocksIn } from './emptyBlock';

/** The component allowed to draw it. */
const COMPONENT = 'src/lib/components/shared/EmptyState.svelte';

describe('emptyBlocksIn', () => {
  it('counts a centred empty message and a dashed card, nothing else', () => {
    expect(emptyBlocksIn('<p class="text-muted py-8 text-center">{m.a_no_items()}</p>')).toBe(1);
    expect(
      emptyBlocksIn('<div class="rounded border-2 border-dashed py-16 text-center">x</div>')
    ).toBe(1);
    expect(emptyBlocksIn('<p class="text-center">{m.a_title()}</p>')).toBe(0);
    expect(emptyBlocksIn('<p class="text-sm">{m.a_empty()}</p>')).toBe(0);
  });

  it('does not take a dashed failure placeholder (role="alert") for an empty list', () => {
    expect(
      emptyBlocksIn(
        '<div class="border-dashed text-center" role="alert"><p>{m.a_failed()}</p></div>'
      )
    ).toBe(0);
  });

  it('is not tripped by a comment, nor by the component call', () => {
    expect(emptyBlocksIn('<!-- <p class="text-center">{m.a_empty()}</p> -->')).toBe(0);
    expect(emptyBlocksIn('<EmptyState title={m.a_empty()} />')).toBe(0);
  });
});

describe('the empty-state guard', () => {
  const files = sourceFiles({ under: 'src', extensions: ['svelte'], tests: 'exclude' });

  it('reads the tree it thinks it is reading', () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files.map((f) => f.path)).toContain(COMPONENT);
  });

  it('lets no screen draw its own empty block', () => {
    const offenders = files
      .filter((file) => file.path !== COMPONENT)
      .map((file) => [file.path, emptyBlocksIn(file.text)] as const)
      .filter(([, n]) => n > 0)
      .map(([path, n]) => `${path}: ${n}`);
    expect(
      offenders,
      'Use shared/EmptyState.svelte (docs/wiki/frontend/controls.md, "One empty state"). There is no list to add a file to.'
    ).toEqual([]);
  });

  it('gives each payment answer its own glyph, never the error cross', () => {
    // The 404's red cross on a successful payment was the defect that started this.
    const source = files.find((f) => f.path === COMPONENT)!.text;
    expect(source).toMatch(/success:\s*CircleCheck/);
    expect(source).toMatch(/cancelled:\s*Ban/);
    expect(source).toMatch(/error:\s*CircleX/);
  });
});
