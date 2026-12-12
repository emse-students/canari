// @vitest-environment happy-dom
/**
 * A group label is drawn by `$derived` readers, and the first read of a group's tree is asked on
 * sight from inside them. On a brand-new device no group is held yet, and the read's synchronous
 * prefix used to `delete` from a reactive map: Svelte throws `state_unsafe_mutation` for that, even
 * when the key is absent (19 of them on HEAL-NEW-0, dev, 2026-12-10).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';

vi.mock('$lib/utils/users/displayName', () => ({
  resolveUserDisplayName: vi.fn(async () => null),
  getUserDisplayNameSync: (id: string) => id,
  getUserFirstNameSync: (id: string, fallback: string) => fallback,
}));

import {
  bindGroupTreeReader,
  groupTreeMemberIds,
  unnamedGroupFaceIds,
  unnamedGroupLabelOf,
} from './groupTreeMembers';

afterEach(() => bindGroupTreeReader(null));

describe('the first tree read, asked from a derivation', () => {
  it('a group this device does not hold is drawn generic without a state_unsafe_mutation', async () => {
    const holds = vi.fn(() => false);
    bindGroupTreeReader({ holds, read: async () => [] });

    let readLabel: () => string | null = () => 'unset';
    let readFaces: () => string[] = () => ['unset'];
    const stop = $effect.root(() => {
      const asLabel = $derived(unnamedGroupLabelOf('g-new', 'me'));
      const asFaces = $derived(unnamedGroupFaceIds('g-new', 'me'));
      readLabel = () => asLabel;
      readFaces = () => asFaces;
    });
    // Read outside any effect, so a throw from the derivation reaches the test instead of the
    // effect error channel (where it would only surface as an unhandled error of the run).
    let label: string | null = 'unset';
    let faces: string[] = ['unset'];
    expect(() => {
      label = readLabel();
      faces = readFaces();
    }).not.toThrow();
    stop();

    // The read is async, so a write refused during the derivation does not throw here: it becomes an
    // unhandled rejection. What proves nothing was written is that the tree was not even asked yet.
    expect(holds).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(holds).toHaveBeenCalledTimes(1));
    expect(label).toBeNull();
    expect(faces).toEqual([]);
  });

  it('asks the held-group question once, after the draw, and publishes what the tree holds', async () => {
    const holds = vi.fn(() => true);
    bindGroupTreeReader({ holds, read: async () => ['me:d1', 'alice:d1'] });

    const stop = $effect.root(() => {
      const asFaces = $derived(unnamedGroupFaceIds('g-held', 'me'));
      $effect(() => void asFaces.length);
    });
    flushSync();
    expect(holds).not.toHaveBeenCalled(); // deferred: nothing is written during the derivation
    await vi.waitFor(() => expect(groupTreeMemberIds('g-held')).toEqual(['alice', 'me']));
    expect(holds).toHaveBeenCalledTimes(1);
    stop();
  });
});
