/**
 * THE RAIL'S AND THE SALON LIST'S DRAG ITEMS ARE REASSIGNED, NEVER MUTATED IN PLACE. The zones take
 * their options through `fromAction`, which does not deep-read them: a `push` or a `sort` on the
 * same array would leave the library holding what it was configured with, until the rows change.
 */
import { describe, expect, it } from 'vitest';
import { shippedSources } from '$lib/styles/markupTree';
import { relativeTo } from '../../../test/sourceTree';

const IN_PLACE =
  /\b(?:orderedWorkspaces|draggedChannels|channelWorkspaces|channels)(?:\?)?(?:\.(?:push|pop|shift|unshift|splice|sort|reverse)\(|\[[^\]]+\]\s*=[^=])/;

describe('the sidebar drag zones', () => {
  it('see a planted in-place mutation, and let a reassignment pass', () => {
    expect(IN_PLACE.test('workspace.channels.push(channel);')).toBe(true);
    expect(IN_PLACE.test('orderedWorkspaces[0] = moved;')).toBe(true);
    expect(IN_PLACE.test('orderedWorkspaces = [...orderedWorkspaces].sort(byName);')).toBe(false);
  });

  it('have no list mutated in place anywhere in the shipped sources', () => {
    const files = shippedSources('src/lib', 'src/routes');
    expect(files.length).toBeGreaterThan(200);
    const offenders = files
      .filter(({ text }) => IN_PLACE.test(text))
      .map(({ path }) => relativeTo(path, 'src'));
    expect(offenders).toEqual([]);
  });
});
