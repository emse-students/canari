// @vitest-environment happy-dom
/**
 * A BIO TYPED AND NEVER SAVED SURVIVES A FAILED SAVE AND A KILL (owner, 2026-11-30, offline rule):
 * the editor opens again on it, and the save that lands clears it.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { m } from '$lib/paraglide/messages';
import type { UserProfile } from '$lib/stores/user';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

const updateMyProfile = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  updateMyProfile,
}));

vi.mock('$lib/utils/chat/channelCrypto', () => ({}));
vi.mock('$lib/utils/chat/messaging', () => ({ liveSalonSendIds: () => new Set() }));

import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { resetOwedWritesForTest } from '$lib/utils/chat/owedWrites';
import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';
import { TransportFailureError } from '$lib/utils/transportFailure';
import ProfileBioSection from './ProfileBioSection.svelte';

afterAll(adoptTransitionAnimations());

const DRAFT_KEY = ACCOUNT_KEY.localDraft('user-a', 'profile-bio:');
const mounted: Record<string, unknown>[] = [];
const profile = { id: 'user-a', bio: 'old bio' } as unknown as UserProfile;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('canari_saved_user', 'user-a');
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId('user-a');
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  updateMyProfile.mockReset();
  vi.restoreAllMocks();
});

async function open(onSaved = vi.fn()) {
  const target = document.body.appendChild(document.createElement('div'));
  mounted.push(mount(ProfileBioSection, { target, props: { profile, onSaved } }));
  flushSync();
  await tick();
  return target;
}

const buttons = (t: HTMLElement) => [...t.querySelectorAll<HTMLButtonElement>('button')];

describe('ProfileBioSection - the device copy of a bio', () => {
  it('survives a reload after a failed save, and is cleared once the save lands', async () => {
    const first = await open();
    buttons(first)[0].click(); // the edit button
    flushSync();
    await tick();
    const field = first.querySelector<HTMLElement>('[contenteditable="true"]')!;
    field.textContent = 'new bio typed offline';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    flushSync();
    await tick();
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull();

    // The app is killed and reopened: the editor opens on what was typed.
    unmount(mounted.pop()!);
    document.body.innerHTML = '';
    const onSaved = vi.fn();
    const second = await open(onSaved);
    expect(second.querySelector('[contenteditable="true"]')!.textContent).toBe(
      'new bio typed offline'
    );

    updateMyProfile.mockResolvedValueOnce({ ...profile, bio: 'new bio typed offline' });
    const saveButton = buttons(second).find(
      (b) => b.textContent?.trim() === m.common_save_button()
    );
    expect(saveButton).toBeDefined();
    saveButton!.click();
    for (let i = 0; i < 6; i++) await tick();
    expect(onSaved).toHaveBeenCalledOnce();
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('a bio typed against a profile the server has since changed is dropped, never laid over it', async () => {
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ bio: 'typed on a stale profile', base: 'an older bio' })
    );
    const target = await open();
    expect(target.querySelector('[contenteditable="true"]')).toBeNull();
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('a save with no network is kept: the device copy is cleared, the owner shows the bio as typed', async () => {
    const onSaved = vi.fn();
    const target = await open(onSaved);
    buttons(target)[0].click();
    flushSync();
    await tick();
    const field = target.querySelector<HTMLElement>('[contenteditable="true"]')!;
    field.textContent = 'written offline';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    flushSync();
    await tick();

    updateMyProfile.mockRejectedValueOnce(
      new TransportFailureError(new TypeError('Failed to fetch'))
    );
    buttons(target)
      .find((b) => b.textContent?.trim() === m.common_save_button())!
      .click();
    for (let i = 0; i < 6; i++) await tick();
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ bio: 'written offline' }));
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    // The write is on the device for the next reconnect.
    expect(localStorage.getItem(ACCOUNT_KEY.owedWrites('user-a'))).toContain('written offline');
  });
});
