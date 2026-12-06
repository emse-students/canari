// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);
vi.mock('./api', () => ({
  reloadOwnAvatarInBrowser: async (id: string) => void calls.push(`reload:${id}`),
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  forgetUserAvatar: (id: string) => void calls.push(`forget:${id}`),
}));
const { afterOwnPhotoChange } = await import('./ownPhotoChanged');

beforeEach(() => (calls.length = 0));

describe('afterOwnPhotoChange', () => {
  it('replaces the browser cached answer BEFORE the device forgets its copy (the redraw reads the fresh one)', async () => {
    await afterOwnPhotoChange('me');
    expect(calls).toEqual(['reload:me', 'forget:me']);
  });
});
