// @vitest-environment happy-dom
/**
 * A group drawn while this device did not hold it, then installed by a path that told the page
 * nothing (a background join, an idempotent re-Welcome, a re-add), kept the generic "Groupe" title
 * until a reload (owner log 1.12.4, 2026-12-31). The next draw now finds it held and reads its tree.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';

vi.mock('$lib/utils/users/displayName', () => ({
  resolveUserDisplayName: vi.fn(async () => null),
  getUserDisplayNameSync: (id: string) => id,
  getUserFirstNameSync: (_id: string, fallback: string) => fallback,
}));

import { bindGroupTreeReader, unnamedGroupLabelOf } from './groupTreeMembers';

afterEach(() => bindGroupTreeReader(null));

const settle = async () => {
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
};

describe('a label drawn before the group was held', () => {
  it('is completed by the next draw once the group is held, with no tree-change note', async () => {
    let held = false;
    const read = vi.fn(async () => ['me:d1', 'alice:d1']);
    bindGroupTreeReader({ holds: () => held, read });
    const tick = $state({ n: 0 });
    let label: string | null = 'unset';
    const stop = $effect.root(() => {
      const l = $derived((void tick.n, unnamedGroupLabelOf('g-late', 'me')));
      $effect(() => {
        label = l;
      });
    });
    flushSync();
    await settle();
    expect(label).toBeNull();
    expect(read).not.toHaveBeenCalled();

    held = true; // installed by a path that never called noteGroupTreeChanged
    tick.n++; // the row written by that path redraws the title
    flushSync();
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    expect(label).toBe('alice');
    stop();
  });

  it('does not read a group that stays unheld, however often it is drawn', async () => {
    const read = vi.fn(async () => ['me:d1']);
    bindGroupTreeReader({ holds: () => false, read });
    const tick = $state({ n: 0 });
    const stop = $effect.root(() => {
      const l = $derived((void tick.n, unnamedGroupLabelOf('g-never', 'me')));
      $effect(() => void l);
    });
    for (let i = 0; i < 3; i++) {
      tick.n++;
      flushSync();
      await settle();
    }
    expect(read).not.toHaveBeenCalled();
    stop();
  });
});

describe('a group installed by a background join, end to end', () => {
  it('is titled by its members once its row is written, with no reload', async () => {
    const { SvelteMap } = await import('svelte/reactivity');
    const { resolveConversationListPresentation } = await import('./conversations');
    const { noteGroupTreeChanged } = await import('./groupTreeMembers');
    let held = false;
    bindGroupTreeReader({ holds: () => held, read: async () => ['me:d1', 'alice:d1'] });
    const rows = new SvelteMap<string, { id: string; name: string }>([
      ['g-bg', { id: 'g-bg', name: '' }],
    ]);
    let title = 'unset';
    const stop = $effect.root(() => {
      const t = $derived(
        resolveConversationListPresentation(
          { id: 'g-bg', name: rows.get('g-bg')!.name, contactName: 'g-bg', nameAt: null },
          'me'
        ).displayName
      );
      $effect(() => {
        title = t;
      });
    });
    flushSync();
    await settle();
    const generic = title;
    held = true;
    rows.set('g-bg', { id: 'g-bg', name: '' }); // the background join writes its row...
    noteGroupTreeChanged('g-bg', 'a background join'); // ...and notes the tree
    flushSync();
    await settle();
    expect(title).not.toBe(generic);
    expect(title).toBe('alice');
    stop();
  });
});
