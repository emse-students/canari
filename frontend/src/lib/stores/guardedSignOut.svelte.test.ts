import { describe, expect, it, vi } from 'vitest';
import { createGuardedSignOut } from './guardedSignOut.svelte';

const signOutByChoice = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/auth', () => ({ signOutByChoice }));

describe('createGuardedSignOut', () => {
  it('sends one sign-out for a double tap, then frees itself', async () => {
    let finish: () => void = () => {};
    signOutByChoice.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    signOutByChoice.mockClear();
    const guard = createGuardedSignOut('test');

    const first = guard.run();
    expect(guard.busy).toBe(true);
    await guard.run();
    expect(signOutByChoice).toHaveBeenCalledTimes(1);

    finish();
    await first;
    expect(guard.busy).toBe(false);
  });

  it('two surfaces on one screen share the guard: a tap on each sends ONE sign-out', async () => {
    let finish: () => void = () => {};
    signOutByChoice.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    signOutByChoice.mockClear();
    const navbar = createGuardedSignOut('navbar');
    const settings = createGuardedSignOut('settings');

    const first = navbar.run();
    expect(settings.busy).toBe(true);
    await settings.run();
    expect(signOutByChoice).toHaveBeenCalledTimes(1);

    finish();
    await first;
    expect(navbar.busy).toBe(false);
    expect(settings.busy).toBe(false);
  });

  it('a throwing sign-out never rejects, clears the flag, and a retry is possible', async () => {
    signOutByChoice.mockReset().mockRejectedValueOnce(new Error('boom'));
    const guard = createGuardedSignOut('test');
    await expect(guard.run()).resolves.toBeUndefined();
    expect(guard.busy).toBe(false);
    signOutByChoice.mockResolvedValueOnce(undefined);
    await guard.run();
    expect(signOutByChoice).toHaveBeenCalledTimes(2);
  });
});
