// @vitest-environment happy-dom
/**
 * A list drawn from the local store before the session bound its tree reader (the read-only draw of
 * a cold start) asked for nothing and subscribed to nothing that the binding changes, so its titles
 * stayed the generic word until some unrelated write redrew them - or a reload. The binding itself
 * now reads every group drawn before it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';

vi.mock('$lib/utils/users/displayName', () => ({
  resolveUserDisplayName: vi.fn(async () => null),
  getUserDisplayNameSync: (id: string) => id,
  getUserFirstNameSync: (_id: string, fallback: string) => fallback,
}));

import { bindGroupTreeReader, openGroupTreeDraws, unnamedGroupLabelOf } from './groupTreeMembers';

beforeEach(() => openGroupTreeDraws());
afterEach(() => bindGroupTreeReader(null));

const settle = async () => {
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
};

/** A title as a list draws it: a derivation over the label, with no other dependency. */
function drawTitle(groupId: string) {
  let label: string | null = 'unset';
  const stop = $effect.root(() => {
    const l = $derived(unnamedGroupLabelOf(groupId, 'me'));
    $effect(() => {
      label = l;
    });
  });
  flushSync();
  return { label: () => label, stop };
}

describe('a label drawn before the session bound its reader', () => {
  it('is titled by its members once the reader is bound, with nothing else changing', async () => {
    const drawn = drawTitle('g-early');
    await settle();
    expect(drawn.label()).toBeNull();

    const read = vi.fn(async () => ['me:d1', 'alice:d1']);
    bindGroupTreeReader({ holds: () => true, read });
    await settle();

    expect(read).toHaveBeenCalledExactlyOnceWith('g-early');
    expect(drawn.label()).toBe('alice');
    drawn.stop();
  });

  it('forgets what was drawn for the account that signs out, before and after it did', async () => {
    drawTitle('g-gone').stop();
    bindGroupTreeReader(null);
    // Still on screen after the sign-out: it belongs to the account that left.
    drawTitle('g-left-over').stop();
    openGroupTreeDraws();
    drawTitle('g-next').stop();
    const read = vi.fn(async () => ['me:d1']);
    bindGroupTreeReader({ holds: () => true, read });
    await settle();
    expect(read).toHaveBeenCalledExactlyOnceWith('g-next');
  });
});
