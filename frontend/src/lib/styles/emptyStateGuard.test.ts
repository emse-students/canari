/**
 * THE EMPTY-STATE GUARD: a screen does not draw its own "nothing here".
 *
 * WHY (owner, 2026-12-08, UI homogeneity item 5): every list drew its own empty block, and the
 * payment success and cancel pages reused the 404's red cross, so a successful payment looked like an
 * error. `shared/EmptyState.svelte` is the one component (with a `success`, a `cancelled` and an
 * `error` tone); THIS file is the test, the same ratchet as `controlsGuard.test.ts`.
 *
 * `emptyStateRatchet.json` lists, per file, how many hand-drawn empty blocks it may still hold
 * (see `emptyBlock.ts`). A file not in it can never gain one; a listed file may not exceed its count
 * and fails when it has FEWER until the list is lowered:
 * `CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/emptyStateGuard.test.ts`
 * rewrites it, refusing a number that went up or an entry that is new. The list only shrinks, and
 * the file is deleted when it is empty (docs/wiki/backlog.d/).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sourceFiles } from '../../test/sourceTree';
import { emptyBlocksIn } from './emptyBlock';

const RATCHET_PATH = resolve(import.meta.dirname, 'emptyStateRatchet.json');
/** The component allowed to draw it. */
const COMPONENT = 'src/lib/components/shared/EmptyState.svelte';

type Ratchet = Record<string, number>;

function readRatchet(): Ratchet {
  return JSON.parse(readFileSync(RATCHET_PATH, 'utf8')) as Ratchet;
}

function scan(): Ratchet {
  const found: Ratchet = {};
  for (const file of sourceFiles({ under: 'src', extensions: ['svelte'], tests: 'exclude' })) {
    if (file.path === COMPONENT) continue;
    const n = emptyBlocksIn(file.text);
    if (n > 0) found[file.path] = n;
  }
  return found;
}

describe('emptyBlocksIn', () => {
  it('counts a centred empty message and a dashed card, nothing else', () => {
    expect(emptyBlocksIn('<p class="text-muted py-8 text-center">{m.a_no_items()}</p>')).toBe(1);
    expect(
      emptyBlocksIn('<div class="rounded border-2 border-dashed py-16 text-center">x</div>')
    ).toBe(1);
    expect(emptyBlocksIn('<p class="text-center">{m.a_title()}</p>')).toBe(0);
    expect(emptyBlocksIn('<p class="text-sm">{m.a_empty()}</p>')).toBe(0);
  });

  it('is not tripped by a comment, nor by the component call', () => {
    expect(emptyBlocksIn('<!-- <p class="text-center">{m.a_empty()}</p> -->')).toBe(0);
    expect(emptyBlocksIn('<EmptyState title={m.a_empty()} />')).toBe(0);
  });
});

describe('the empty-state ratchet', () => {
  const found = scan();

  it('rewrites the list downwards only, when asked', () => {
    if (process.env.CANARI_RATCHET_WRITE !== '1') return;
    const ratchet = readRatchet();
    for (const [path, n] of Object.entries(found)) {
      if (ratchet[path] === undefined)
        throw new Error(`${path} is new: it cannot join the ratchet`);
      if (n > ratchet[path]) throw new Error(`${path}: went UP (${ratchet[path]} to ${n})`);
    }
    writeFileSync(RATCHET_PATH, `${JSON.stringify(found, null, 2)}\n`);
  });

  it('lets no file outside the list draw its own empty block', () => {
    const ratchet = readRatchet();
    expect(
      Object.keys(found).filter((path) => ratchet[path] === undefined),
      'Use shared/EmptyState.svelte (docs/wiki/frontend/controls.md). The ratchet is not a place to add a file.'
    ).toEqual([]);
  });

  it('lets no listed file gain a hand-drawn block, and is lowered to what the tree holds', () => {
    const ratchet = readRatchet();
    for (const [path, expected] of Object.entries(ratchet)) {
      expect(found[path] ?? 0, path).toBe(expected);
    }
  });
});
