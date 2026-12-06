// @vitest-environment happy-dom
/**
 * WHO IS NUDGED TO ADD A PROFILE PHOTO, through the real guide declarations (owner, 2026-12-06,
 * charter principle 3: one calm prompt, durable dismissal, never repeated): shown to an account
 * whose avatar is initials, hidden once it was shown (the dismissal is the account's `help_seen`),
 * hidden when the member chose "Aucune photo", hidden once a photo exists.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const own = vi.hoisted(() => ({ settled: false as boolean | null }));
const seen = vi.hoisted(() => ({ first: false, offered: true }));
vi.mock('../ownProfilePhoto.svelte', () => ({
  ownProfilePhoto: {
    get settled() {
      return own.settled;
    },
  },
}));
vi.mock('../seenHelps.svelte', () => ({
  seenHelps: {
    get profilePhotoPromptEligible() {
      return seen.offered;
    },
    has: (id: string) => id === 'prompt-profile-photo' && seen.first,
    ageSeconds: () => 0,
  },
}));
vi.mock('$lib/utils/profilePhotoLink', () => ({ openProfilePhotoPage: () => {} }));

const { GUIDES } = await import('./index');
const first = GUIDES.find((g) => g.id === 'prompt-profile-photo')!;

beforeEach(() => {
  // November: never the quiet month. A fake clock, not an assertion on the wall clock.
  vi.useFakeTimers({ now: new Date('2026-11-15T12:00:00Z') });
  own.settled = false;
  seen.first = false;
  seen.offered = true;
});
afterEach(() => vi.useRealTimers());

describe('the profile-photo nudge', () => {
  it('is shown to an account whose avatar is initials', () => {
    expect(first.eligible?.()).toBe(true);
  });

  it('is hidden after it was dismissed (shown once, durable)', () => {
    seen.first = true;
    expect(first.eligible?.()).toBe(false);
  });

  it('is hidden when the member chose "Aucune photo" (settled)', () => {
    own.settled = true;
    expect(first.eligible?.()).toBe(false);
  });

  it('is hidden once a photo exists (settled)', () => {
    own.settled = true;
    seen.first = false;
    expect(first.eligible?.()).toBe(false);
  });

  it('is hidden while nobody could say', () => {
    own.settled = null;
    expect(first.eligible?.()).toBe(false);
  });
});
