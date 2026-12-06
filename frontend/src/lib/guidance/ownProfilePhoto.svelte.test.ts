// @vitest-environment happy-dom
/**
 * THE PROFILE-PHOTO PROMPT MUST NOT NAG A MEMBER WHO CHOSE "AUCUNE PHOTO" (owner, 2026-12-06): an
 * account with no photo is invited to add one, unless the absence is their own decision.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const presence = vi.hoisted(() => vi.fn());
const choice = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/avatarPresence', () => ({ avatarPhotoPresence: presence }));
vi.mock('$lib/avatarChoice/api', () => ({ loadAvatarChoice: choice }));
vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {}, w: () => {} } }));

const { ownProfilePhoto } = await import('./ownProfilePhoto.svelte');

let n = 0;
const fresh = () => `member-${++n}`;

beforeEach(() => vi.clearAllMocks());

describe('ownProfilePhoto.settled', () => {
  it('a member who has a photo is settled', async () => {
    presence.mockResolvedValue(true);
    await ownProfilePhoto.load(fresh());
    expect(ownProfilePhoto.settled).toBe(true);
    expect(choice).not.toHaveBeenCalled();
  });

  it('a member who chose no photo is settled: the invitation is not repeated', async () => {
    presence.mockResolvedValue(false);
    choice.mockResolvedValue({ mode: 'none' });
    await ownProfilePhoto.load(fresh());
    expect(ownProfilePhoto.hasPhoto).toBe(false);
    expect(ownProfilePhoto.settled).toBe(true);
  });

  it('a member with no photo and no choice is still invited', async () => {
    presence.mockResolvedValue(false);
    choice.mockResolvedValue({ mode: 'auto' });
    await ownProfilePhoto.load(fresh());
    expect(ownProfilePhoto.settled).toBe(false);
  });

  it('a choice that cannot be read leaves the invitation as it was', async () => {
    presence.mockResolvedValue(false);
    choice.mockRejectedValue(new Error('503'));
    await ownProfilePhoto.load(fresh());
    expect(ownProfilePhoto.settled).toBe(false);
  });
});
